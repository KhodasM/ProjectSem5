import argparse
import json
import sqlite3
from contextlib import closing
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

from seed_data import COLUMNS, DEFAULT_DB


PROJECT_DIR = Path(__file__).resolve().parent
WEB_DIR = PROJECT_DIR / "web"
THREE_DIR = PROJECT_DIR / "node_modules" / "three"


def read_measurements(database_path: Path) -> dict:
    with closing(sqlite3.connect(database_path.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
        connection.row_factory = sqlite3.Row
        rows = [dict(row) for row in connection.execute(
            f"SELECT {', '.join(COLUMNS)} FROM measurements ORDER BY time_ms"
        )]
    intervals = {rows[i]["time_ms"] - rows[i - 1]["time_ms"] for i in range(1, len(rows))}
    return {
        "measurements": rows,
        "meta": {
            "count": len(rows),
            "first_time_ms": rows[0]["time_ms"] if rows else None,
            "last_time_ms": rows[-1]["time_ms"] if rows else None,
            "sample_interval_ms": next(iter(intervals)) if len(intervals) == 1 else None,
            "position_frame": "world_xyz_z_up",
            "acceleration_frame": "world_xyz_z_up",
            "acceleration_includes_gravity": False,
            "orientation_convention": "Rz(yaw) Ry(pitch) Rx(roll)",
            "units": {"time": "ms", "position": "m", "orientation": "deg", "acceleration": "m/s²"},
        },
    }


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
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/api/measurements":
            try:
                payload = read_measurements(self.database_path)
                self.send_json(payload)
            except (sqlite3.Error, ValueError, OSError):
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
    parser = argparse.ArgumentParser(description="Локальный сервер графиков Three.js и API чтения SQLite.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    args = parser.parse_args()
    if not (THREE_DIR / "build" / "three.module.js").is_file():
        parser.exit(1, "Three.js is missing. Run: npm install\n")
    if not args.db.is_file():
        parser.exit(1, "Database is missing. Run: python seed_data.py\n")
    try:
        server = create_server(args.host, args.port, args.db)
    except OSError as error:
        parser.exit(1, f"Could not start server: {error}\nTry another port: python server.py --port 8001\n")
    print(f"testRaketka: http://{args.host}:{server.server_port}", flush=True)
    print(f"SQLite: {args.db.resolve()}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
