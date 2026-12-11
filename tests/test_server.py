import gzip
import json
import math
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from import_mpu import CSV_HEADER, PROJECT_DIR, import_recordings
from mpu_fixture import write_docx
from server import create_server, read_measurements, reduce_samples


class DashboardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = PROJECT_DIR / "work"
        work.mkdir(exist_ok=True)
        cls.temp = tempfile.TemporaryDirectory(dir=work)
        cls.database = Path(cls.temp.name) / "test.sqlite3"
        source = write_docx(Path(cls.temp.name) / "extended.docx", [CSV_HEADER, *[
            f"{i},{1300120 + i * 2675 + (1000000 if i >= 500 else 0)},0.1152,-0.1626,1.0688,-1.0986,-1.2817,35.0342"
            for i in range(1000)
        ]])
        short = write_docx(Path(cls.temp.name) / "short.docx", [CSV_HEADER, "0,1300120,0,0,1,0,0,0"])
        import_recordings([source, short], cls.database)
        cls.server = create_server("127.0.0.1", 0, cls.database)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)
        cls.temp.cleanup()

    def get_json(self, path="/api/measurements"):
        with urlopen(self.url + path, timeout=5) as response:
            self.assertEqual(response.headers.get_content_type(), "application/json")
            return json.load(response)

    def test_recordings_and_real_sensor_metadata(self):
        recordings = self.get_json('/api/recordings')["recordings"]
        self.assertEqual([r["id"] for r in recordings], ["extended", "short"])
        payload = self.get_json()
        self.assertEqual(payload["meta"]["source_count"], 1000)
        self.assertEqual(payload["meta"]["acceleration_frame"], "sensor_xyz")
        self.assertTrue(payload["meta"]["acceleration_includes_gravity"])
        self.assertFalse(payload["meta"]["units_confirmed"])
        self.assertNotIn("position_x", payload["measurements"][0])

    def test_indexed_time_window_and_recording_selection(self):
        payload = self.get_json('/api/measurements?recording=extended&start_us=2675&end_us=8025')
        self.assertEqual([r["time_us"] for r in payload["measurements"]], [2675, 5350, 8025])
        self.assertEqual(self.get_json('/api/measurements?recording=short')["meta"]["window_count"], 1)

    def test_empty_window_inside_gap(self):
        payload = self.get_json('/api/measurements?start_us=1400000&end_us=1500000')
        self.assertEqual(payload["measurements"], [])
        self.assertEqual(payload["meta"]["window_count"], 0)

    def test_gaps_survive_display_reduction(self):
        payload = self.get_json('/api/measurements?max_points=32')
        self.assertLessEqual(len(payload["measurements"]), 32)
        self.assertTrue(payload["meta"]["decimated"])
        self.assertEqual({r["segment"] for r in payload["measurements"]}, {0, 1})
        self.assertEqual(payload["measurements"][0]["pack_num"], 0)
        self.assertEqual(payload["measurements"][-1]["pack_num"], 999)

    def test_reduction_preserves_impacts_in_all_six_channels(self):
        keys = ('ax', 'ay', 'az', 'wx', 'wy', 'wz')
        rows = [dict(time_us=i * 2675, pack_num=i, segment=0, **{k: 0.0 for k in keys}) for i in range(1000)]
        for i, key in enumerate(keys):
            rows[13 + i * 7][key] = 100 + i
            rows[701 + i * 11][key] = -100 - i
        reduced = reduce_samples(rows, 32)
        self.assertLessEqual(len(reduced), 32)
        for key in keys:
            self.assertEqual(min(r[key] for r in reduced), min(r[key] for r in rows))
            self.assertEqual(max(r[key] for r in reduced), max(r[key] for r in rows))

    def test_api_reads_sqlite_updates(self):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("UPDATE measurements SET ax=123.456 WHERE recording_id='short'")
        try:
            self.assertEqual(self.get_json('/api/measurements?recording=short')["measurements"][0]["ax"], 123.456)
        finally:
            with closing(sqlite3.connect(self.database)) as connection, connection:
                connection.execute("UPDATE measurements SET ax=0 WHERE recording_id='short'")

    def test_orientation_is_identical_for_overlapping_windows_and_display_limits(self):
        full = self.get_json('/api/measurements?include_orientation=1')
        row = full['measurements'][100]
        subset = self.get_json(f'/api/measurements?include_orientation=1&start_us={row["time_us"]}&end_us={row["time_us"]}')
        for key in ('qx', 'qy', 'qz', 'qw', 'orientation_segment'):
            self.assertEqual(row[key], subset['measurements'][0][key])
        reduced = self.get_json('/api/measurements?include_orientation=1&max_points=32')
        lookup = {r['time_us']: r for r in full['measurements']}
        for estimate in reduced['measurements']:
            self.assertAlmostEqual(math.hypot(*(estimate[k] for k in ('qx', 'qy', 'qz', 'qw'))), 1, places=8)
            self.assertEqual(estimate['qw'], lookup[estimate['time_us']]['qw'])
        self.assertTrue(full['meta']['orientation']['uses_full_resolution'])
        self.assertEqual(full['meta']['orientation']['gap_reset_us'], 100000)

    def test_orientation_restarts_after_source_gap(self):
        rows = self.get_json('/api/measurements?include_orientation=1')['measurements']
        self.assertEqual(rows[499]['orientation_segment'], 0)
        self.assertEqual(rows[500]['orientation_segment'], 1)

    def test_gzip_json_response(self):
        request = Request(self.url + '/api/measurements', headers={"Accept-Encoding": "gzip"})
        with urlopen(request, timeout=5) as response:
            self.assertEqual(response.headers["Content-Encoding"], "gzip")
            self.assertEqual(len(json.loads(gzip.decompress(response.read()))["measurements"]), 1000)

    def test_bad_ranges_and_unknown_recording(self):
        for query, status in [('start_us=-1', 400), ('start_us=10&end_us=0', 400),
                              ('max_points=abc', 400), ('max_points=1', 400), ('recording=missing', 404)]:
            with self.subTest(query=query), self.assertRaises(HTTPError) as caught:
                self.get_json('/api/measurements?' + query)
            self.assertEqual(caught.exception.code, status)

    def test_serves_local_modules_and_protects_project_files(self):
        for path in ('/', '/app.js', '/dashboard.js', '/plot-math.js', '/styles.css', '/orientation-view.js', '/orientation-math.js',
                     '/racket-model.js', '/trajectory.html', '/trajectory.js', '/trajectory-view.js', '/trajectory-math.js',
                     '/racket-motion.js', '/table-model.js',
                     '/vendor/three/build/three.module.js',
                     '/vendor/three/examples/jsm/lines/LineSegments2.js'):
            with self.subTest(path=path), urlopen(self.url + path, timeout=5) as response:
                self.assertEqual(response.status, 200)
                self.assertTrue(response.read())
        for path in ('/schema.sql', '/data/test_measurements.sqlite3', '/api/unknown',
                     '/vendor/three/%2e%2e/%2e%2e/import_mpu.py'):
            with self.subTest(path=path), self.assertRaises(HTTPError) as caught:
                urlopen(self.url + path, timeout=5)
            self.assertEqual(caught.exception.code, 404)

    def test_missing_database_is_not_created(self):
        missing = Path(self.temp.name) / "missing.sqlite3"
        with self.assertRaises(sqlite3.OperationalError):
            read_measurements(missing)
        self.assertFalse(missing.exists())
