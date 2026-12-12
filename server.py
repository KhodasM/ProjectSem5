import argparse
import gzip
import json
import logging
import sqlite3
import threading
from contextlib import ExitStack, closing
from functools import lru_cache, partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from import_mpu import CHANNELS, DEFAULT_DB
from orientation import ORIENTATION_GAP_US, estimate_orientation
from udp_server import DEFAULT_STROKES_DB, StrokeUDPServer, port_number


PROJECT_DIR = Path(__file__).resolve().parent
WEB_DIR = PROJECT_DIR / "web"
THREE_DIR = PROJECT_DIR / "node_modules" / "three"


def read_recordings(database_path: Path) -> list[dict]:
    with closing(sqlite3.connect(database_path.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        return [{"id": row["id"], "source_name": row["source_name"], **json.loads(row["metadata_json"])}
                for row in connection.execute("SELECT * FROM recordings ORDER BY id")]


def reduce_samples(rows: list[dict], max_points: int) -> list[dict]:
    """Keep real samples, including six-channel extrema; never average away impact peaks."""
    if len(rows) <= max_points:
        return rows
    bucket_count = max(1, (max_points - 2) // 14)
    selected = {0, len(rows) - 1}
    for bucket in range(bucket_count):
        start = bucket * len(rows) // bucket_count
        end = (bucket + 1) * len(rows) // bucket_count
        indices = range(start, end)
        selected.update((start, end - 1))
        for key in CHANNELS:
            selected.add(min(indices, key=lambda i: rows[i][key]))
            selected.add(max(indices, key=lambda i: rows[i][key]))
    return [rows[index] for index in sorted(selected)]


@lru_cache(maxsize=4)
def cached_orientation(database_name: str, recording_id: str, fingerprint: tuple) -> dict:
    # Integrate the complete original stream once, never the decimated display window.
    database = Path(database_name)
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        samples = connection.execute(
            "SELECT time_us, ax, ay, az, wx, wy, wz FROM measurements "
            "WHERE recording_id = ? ORDER BY time_us", (recording_id,),
        )
        return {row["time_us"]: row for row in estimate_orientation(samples)}


def read_measurements(database_path: Path, recording_id: str | None = None, *,
                      start_us: int = 0, end_us: int | None = None, max_points: int = 6000,
                      include_orientation: bool = False) -> dict:
    if start_us < 0 or (end_us is not None and end_us < start_us) or not 32 <= max_points <= 20000:
        raise ValueError("Нужен диапазон 0 ≤ start_us ≤ end_us и max_points от 32 до 20000.")
    recordings = read_recordings(database_path)
    if not recordings:
        raise ValueError("В базе нет записей MPU.")
    if recording_id is None:
        recording_id = max(recordings, key=lambda row: row["count"])["id"]
    recording = next((row for row in recordings if row["id"] == recording_id), None)
    if recording is None:
        raise KeyError("Запись не найдена.")
    if end_us is None:
        end_us = min(recording["duration_us"], start_us + 10_000_000)
        end_us = max(start_us, end_us)
    with closing(sqlite3.connect(database_path.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        rows = [dict(row) for row in connection.execute(
            "SELECT time_us, pack_num, ax, ay, az, wx, wy, wz FROM measurements "
            "WHERE recording_id = ? AND time_us >= ? AND time_us <= ? ORDER BY time_us",
            (recording_id, start_us, end_us),
        )]
    segment = 0
    for i, row in enumerate(rows):
        if i and row["time_us"] - rows[i - 1]["time_us"] > recording["gap_threshold_us"]:
            segment += 1
        row["segment"] = segment
    displayed = reduce_samples(rows, max_points)
    if include_orientation and displayed:
        resolved = database_path.resolve()
        stat = resolved.stat()
        estimates = cached_orientation(str(resolved), recording_id, (stat.st_mtime_ns, stat.st_size))
        for row in displayed:
            row.update(estimates[row["time_us"]])
    return {"measurements": displayed, "meta": {
        "recording_id": recording_id, "source_count": recording["count"],
        "window_count": len(rows), "returned_count": len(displayed),
        "decimated": len(displayed) < len(rows), "start_us": start_us, "end_us": end_us,
        "gap_threshold_us": recording["gap_threshold_us"],
        "units": recording["units"], "units_confirmed": recording["units_confirmed"],
        "acceleration_frame": "sensor_xyz", "acceleration_includes_gravity": True,
        "orientation": {"algorithm": "quaternion_complementary_imu", "frame": "world_xyz_z_up",
                        "gap_reset_us": ORIENTATION_GAP_US, "yaw_reference": "segment_start",
                        "uses_full_resolution": True} if include_orientation else None,
    }}


class DashboardHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".css": "text/css"}

    def __init__(self, *args, database_path=DEFAULT_DB, **kwargs):
        self.database_path = database_path
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def end_headers(self):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, payload: dict, status: int = 200):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
        compressed = len(body) > 2048 and "gzip" in self.headers.get("Accept-Encoding", "")
        if compressed:
            body = gzip.compress(body, compresslevel=1)
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Vary", "Accept-Encoding")
        if compressed:
            self.send_header("Content-Encoding", "gzip")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urlsplit(self.path)
        path = unquote(parsed.path)
        if path in ("/api/measurements", "/api/recordings"):
            try:
                if path == "/api/recordings":
                    payload = {"recordings": read_recordings(self.database_path)}
                else:
                    query = parse_qs(parsed.query)
                    def value(key, default):
                        return query.get(key, [default])[0]
                    payload = read_measurements(
                        self.database_path, value("recording", None),
                        start_us=int(value("start_us", 0)),
                        end_us=int(value("end_us", 0)) if "end_us" in query else None,
                        max_points=int(value("max_points", 6000)),
                        include_orientation=value("include_orientation", "0") == "1",
                    )
                self.send_json(payload)
            except ValueError as error:
                self.send_json({"error": str(error)}, 400)
            except KeyError:
                self.send_json({"error": "Запись не найдена."}, 404)
            except (sqlite3.Error, OSError):
                self.send_json({"error": "Не удалось прочитать измерения из базы. Проверьте путь и схему БД."}, 503)
            return
        if path.startswith("/api/"):
            self.send_json({"error": "Такого API-маршрута нет."}, 404)
            return
        if path.startswith("/vendor/three/"):
            target = (THREE_DIR / path.removeprefix("/vendor/three/")).resolve()
            if not target.is_relative_to(THREE_DIR.resolve()) or not target.is_file() or target.suffix != ".js":
                self.send_error(404)
                return
            body = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()


def create_server(host: str, port: int, database_path: Path = DEFAULT_DB) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), partial(DashboardHandler, database_path=database_path))


def main():
    parser = argparse.ArgumentParser(description="Графики Three.js, API SQLite и UDP-приёмник ударов.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=port_number, default=8000)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--udp-host", default="0.0.0.0")
    parser.add_argument("--udp-port", type=port_number, default=9999)
    parser.add_argument("--strokes-db", type=Path, default=DEFAULT_STROKES_DB)
    parser.add_argument("--no-udp", action="store_true", help="Запустить только веб-сервер.")
    args = parser.parse_args()
    if not (THREE_DIR / "build" / "three.module.js").is_file():
        parser.exit(1, "Three.js is missing. Run: npm install\n")
    if not args.db.is_file():
        parser.exit(1, "Database is missing. Run: python import_mpu.py FILE.docx\n")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    with ExitStack() as stack:
        try:
            server = stack.enter_context(create_server(args.host, args.port, args.db))
            udp = None if args.no_udp else stack.enter_context(
                StrokeUDPServer((args.udp_host, args.udp_port), args.strokes_db))
        except (OSError, sqlite3.Error) as error:
            parser.exit(1, f"Could not start server: {error}\n"
                        "Check --port / --udp-port and database paths.\n")
        print(f"testRaketka: http://{args.host}:{server.server_port}", flush=True)
        print(f"SQLite (MPU): {args.db.resolve()}", flush=True)
        if udp is not None:
            thread = threading.Thread(target=udp.serve_forever, kwargs={"poll_interval": 0.1},
                                      name="stroke-udp", daemon=True)
            thread.start()
            print(f"UDP: {args.udp_host}:{udp.server_address[1]}", flush=True)
            print(f"SQLite (strokes): {udp.store.database_path}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if udp is not None:
                udp.shutdown()
                thread.join()


if __name__ == "__main__":
    main()
