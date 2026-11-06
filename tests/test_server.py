import json
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import urlopen

from seed_data import COLUMNS, seed_database
from server import PROJECT_DIR, create_server, read_measurements


class DashboardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work_dir = (PROJECT_DIR / "work").resolve()
        work_dir.mkdir(exist_ok=True)
        cls.temp_dir = tempfile.TemporaryDirectory(dir=work_dir)
        assert Path(cls.temp_dir.name).resolve().is_relative_to(work_dir)
        cls.database = Path(cls.temp_dir.name) / "test.sqlite3"
        seed_database(cls.database)
        cls.server = create_server("127.0.0.1", 0, cls.database)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)
        cls.temp_dir.cleanup()

    def get_json(self, path="/api/measurements"):
        with urlopen(self.url + path, timeout=5) as response:
            self.assertEqual(response.headers.get_content_type(), "application/json")
            return json.load(response)

    def test_api_returns_all_database_measurements_in_time_order(self):
        payload = self.get_json()
        self.assertEqual(payload["meta"]["count"], 600)
        self.assertEqual(payload["meta"]["sample_interval_ms"], 10)
        self.assertEqual(payload["meta"]["last_time_ms"], 5990)
        self.assertEqual(payload["meta"]["acceleration_frame"], "world_xyz_z_up")
        self.assertFalse(payload["meta"]["acceleration_includes_gravity"])
        self.assertEqual([row["time_ms"] for row in payload["measurements"]], list(range(0, 6000, 10)))
        self.assertEqual(set(payload["measurements"][0]), set(COLUMNS))

    def test_api_reads_changes_from_sqlite(self):
        original = read_measurements(self.database)["measurements"][0]["position_x"]
        with closing(sqlite3.connect(self.database)) as connection:
            with connection:
                connection.execute("UPDATE measurements SET position_x = 123.456 WHERE time_ms = 0")
        try:
            self.assertEqual(self.get_json()["measurements"][0]["position_x"], 123.456)
        finally:
            with closing(sqlite3.connect(self.database)) as connection:
                with connection:
                    connection.execute("UPDATE measurements SET position_x = ? WHERE time_ms = 0", (original,))

    def test_serves_page_and_local_threejs_modules(self):
        for path, mime in (
            ("/", "text/html"),
            ("/app.js", "text/javascript"),
            ("/plot-math.js", "text/javascript"),
            ("/styles.css", "text/css"),
            ("/vendor/three/build/three.module.js", "text/javascript"),
            ("/vendor/three/build/three.core.js", "text/javascript"),
            ("/vendor/three/examples/jsm/controls/OrbitControls.js", "text/javascript"),
            ("/vendor/three/examples/jsm/lines/Line2.js", "text/javascript"),
        ):
            with self.subTest(path=path), urlopen(self.url + path, timeout=5) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.headers.get_content_type(), mime)
                self.assertTrue(response.read())

    def test_unknown_api_returns_json_error(self):
        with self.assertRaises(HTTPError) as caught:
            self.get_json("/api/unknown")
        with caught.exception as response:
            self.assertEqual(response.code, 404)
            self.assertIn("error", json.load(response))

    def test_server_does_not_expose_project_files_or_vendor_parent(self):
        for path in ("/schema.sql", "/data/test_measurements.sqlite3", "/vendor/three/%2e%2e/%2e%2e/seed_data.py"):
            with self.subTest(path=path), self.assertRaises(HTTPError) as caught:
                urlopen(self.url + path, timeout=5)
            with caught.exception as response:
                self.assertEqual(response.code, 404)

    def test_missing_database_is_not_created(self):
        missing = Path(self.temp_dir.name) / "missing.sqlite3"
        with self.assertRaises(sqlite3.OperationalError):
            read_measurements(missing)
        self.assertFalse(missing.exists())


if __name__ == "__main__":
    unittest.main()
