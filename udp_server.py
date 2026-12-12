"""Receive one UTF-8 stroke JSON per UDP datagram and commit it to SQLite."""

import argparse
import json
import logging
import math
import socket
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from socketserver import BaseRequestHandler, UDPServer


DEFAULT_STROKES_DB = Path(__file__).resolve().parent / "data" / "strokes.sqlite3"
LOGGER = logging.getLogger(__name__)
REQUIRED_FIELDS = {
    "type", "n", "t_start", "t_peak", "t_end", "t_contact", "contact_source",
    "duration_s", "prep_s", "follow_s", "peak_omega_dps", "peak_pronation_dps",
    "omega_vertical_at_peak_dps", "peak_acc_g", "impact_jerk_gps",
    "impact_detected_imu", "forearm_euler_deg", "wrist_pos_m", "wrist_speed_mps",
    "wrist_velocity_mps", "swing_elevation_deg", "head_speed_est_mps",
    "head_speed_rot_only_mps", "side", "vertical", "saturated", "max_gap_ms",
}
SCHEMA = """
CREATE TABLE IF NOT EXISTS strokes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    received_at TEXT NOT NULL,
    sender_ip TEXT NOT NULL,
    sender_port INTEGER NOT NULL,
    n INTEGER NOT NULL,
    t_start REAL NOT NULL,
    t_peak REAL NOT NULL,
    t_end REAL NOT NULL,
    side TEXT NOT NULL,
    payload_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS strokes_n ON strokes(n);
"""


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Повторяющийся ключ JSON: {key}.")
        result[key] = value
    return result


def _reject_constant(value):
    raise ValueError(f"Недопустимое число JSON: {value}.")


def parse_stroke(data: bytes) -> dict:
    """Validate the sender's values without fabricating missing measurements."""
    try:
        stroke = json.loads(data.decode("utf-8"), object_pairs_hook=_unique_object,
                            parse_constant=_reject_constant)
        # Also rejects infinity from exponent overflow, including extension fields.
        json.dumps(stroke, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (ValueError, RecursionError) as error:
        raise ValueError("Ожидается корректный JSON в UTF-8 с конечными числами.") from error
    if not isinstance(stroke, dict):
        raise ValueError("Ожидается один JSON-объект на UDP-датаграмму.")
    missing = REQUIRED_FIELDS - stroke.keys()
    if missing:
        raise ValueError("Отсутствуют поля: " + ", ".join(sorted(missing)) + ".")
    if stroke["type"] != "stroke":
        raise ValueError('Поле type должно быть "stroke".')
    if type(stroke["n"]) is not int or not 0 <= stroke["n"] <= 2**63 - 1:
        raise ValueError("Поле n должно быть целым числом от 0 до 2^63−1.")

    def number(key, *, nullable=False, nonnegative=False):
        value = stroke[key]
        if nullable and value is None:
            return
        try:
            valid = type(value) in (int, float) and math.isfinite(value)
        except OverflowError:
            valid = False
        if not valid or (nonnegative and value < 0):
            raise ValueError(f"Некорректное число в поле {key}.")

    for key in ("t_start", "t_peak", "t_end", "duration_s", "prep_s", "follow_s",
                "peak_omega_dps", "peak_acc_g", "impact_jerk_gps", "max_gap_ms"):
        number(key, nonnegative=True)
    for key in ("peak_pronation_dps", "omega_vertical_at_peak_dps"):
        number(key)
    for key in ("wrist_speed_mps", "head_speed_est_mps", "head_speed_rot_only_mps"):
        number(key, nullable=True, nonnegative=True)
    for key in ("t_contact", "swing_elevation_deg"):
        number(key, nullable=True)
    if not stroke["t_start"] <= stroke["t_peak"] <= stroke["t_end"]:
        raise ValueError("Нужно t_start ≤ t_peak ≤ t_end.")
    if stroke["t_contact"] is not None and not stroke["t_start"] <= stroke["t_contact"] <= stroke["t_end"]:
        raise ValueError("t_contact должен находиться между t_start и t_end.")
    for key in ("impact_detected_imu", "saturated"):
        if type(stroke[key]) is not bool:
            raise ValueError(f"Поле {key} должно быть true или false.")
    for key in ("side", "contact_source", "vertical"):
        value = stroke[key]
        if value is None and key != "side":
            continue
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"Поле {key} должно быть непустой строкой" + (" или null." if key != "side" else "."))
    for key in ("forearm_euler_deg", "wrist_pos_m", "wrist_velocity_mps"):
        value = stroke[key]
        if value is None:
            continue
        if not isinstance(value, list) or len(value) != 3:
            raise ValueError(f"Поле {key} должно содержать три числа или null.")
        try:
            valid = all(type(item) in (int, float) and math.isfinite(item) for item in value)
        except OverflowError:
            valid = False
        if not valid:
            raise ValueError(f"Поле {key} должно содержать три конечных числа.")
    return stroke


class StrokeStore:
    def __init__(self, database_path: Path):
        self.database_path = Path(database_path).resolve()
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(self.database_path, timeout=5)) as connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.executescript(SCHEMA)

    def save(self, stroke: dict, sender: tuple[str, int], received_at: str) -> int:
        # Each commit finishes before reporting success; connections belong to their worker.
        with closing(sqlite3.connect(self.database_path, timeout=5)) as connection, connection:
            cursor = connection.execute(
                "INSERT INTO strokes (received_at, sender_ip, sender_port, n, t_start, t_peak, "
                "t_end, side, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (received_at, sender[0], sender[1], stroke["n"], float(stroke["t_start"]),
                 float(stroke["t_peak"]), float(stroke["t_end"]), stroke["side"],
                 json.dumps(stroke, ensure_ascii=False, allow_nan=False, separators=(",", ":"))),
            )
            return cursor.lastrowid


class StrokeHandler(BaseRequestHandler):
    def handle(self):
        received_at = datetime.now(timezone.utc).isoformat(timespec="microseconds")
        data, _socket = self.request
        try:
            stroke = parse_stroke(data)
        except ValueError as error:
            LOGGER.warning("Пакет от %s:%s отклонён: %s", *self.client_address, error)
            return
        try:
            row_id = self.server.store.save(stroke, self.client_address, received_at)
        except (sqlite3.Error, OSError):
            LOGGER.exception("Не удалось сохранить удар n=%s от %s:%s", stroke["n"], *self.client_address)
            return
        LOGGER.info("Сохранён удар id=%s n=%s side=%s от %s:%s", row_id, stroke["n"],
                    stroke["side"], *self.client_address)


class StrokeUDPServer(UDPServer):
    # UDPServer defaults to 8192; read a complete IPv4 UDP datagram instead.
    max_packet_size = 65535

    def __init__(self, address: tuple[str, int], database_path: Path):
        super().__init__(address, StrokeHandler)
        try:
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1024 * 1024)
            self.store = StrokeStore(database_path)
        except Exception:
            self.server_close()
            raise


def port_number(value: str) -> int:
    try:
        port = int(value)
    except ValueError as error:
        raise argparse.ArgumentTypeError("Порт должен быть целым числом от 0 до 65535.") from error
    if not 0 <= port <= 65535:
        raise argparse.ArgumentTypeError("Порт должен быть от 0 до 65535.")
    return port


def main():
    parser = argparse.ArgumentParser(description="Приём JSON-событий stroke по UDP и сохранение в SQLite.")
    parser.add_argument("--host", default="0.0.0.0", help="Адрес UDP, по умолчанию все IPv4-интерфейсы.")
    parser.add_argument("--port", type=port_number, default=9999)
    parser.add_argument("--db", type=Path, default=DEFAULT_STROKES_DB)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    try:
        server = StrokeUDPServer((args.host, args.port), args.db)
    except (OSError, sqlite3.Error) as error:
        parser.exit(1, f"Не удалось запустить UDP-сервер: {error}\n")
    print(f"UDP: {args.host}:{server.server_address[1]}", flush=True)
    print(f"SQLite (strokes): {server.store.database_path}", flush=True)
    try:
        server.serve_forever(poll_interval=0.1)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
