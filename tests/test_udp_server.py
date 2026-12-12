import json
import socket
import sqlite3
import tempfile
import threading
import time
import unittest
from contextlib import closing
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from udp_server import StrokeStore, StrokeUDPServer, parse_stroke


PROJECT_DIR = Path(__file__).resolve().parents[1]
EXAMPLE = (PROJECT_DIR / "examples" / "stroke.json").read_bytes()


class StrokeValidationTests(unittest.TestCase):
    def test_exact_example_preserves_all_values_and_nulls(self):
        stroke = parse_stroke(EXAMPLE)
        self.assertEqual(stroke, json.loads(EXAMPLE))
        self.assertEqual(stroke["peak_pronation_dps"], -330.9)
        self.assertIsNone(stroke["wrist_pos_m"])

    def test_optional_measurements_and_extension_fields_are_preserved(self):
        stroke = json.loads(EXAMPLE)
        stroke.update(t_contact=None, contact_source=None, forearm_euler_deg=None,
                      wrist_pos_m=[1, 2, 3], wrist_velocity_mps=[-1.5, 0, 3],
                      wrist_speed_mps=3.35, swing_elevation_deg=-25,
                      head_speed_est_mps=4.2, vertical="up", label="Удар справа")
        self.assertEqual(parse_stroke(json.dumps(stroke, ensure_ascii=False).encode()), stroke)

    def test_invalid_field_values_are_rejected(self):
        for key, value in (("type", "sample"), ("n", True), ("n", 3.0), ("n", -1),
                           ("n", 2**63), ("n", 10**400), ("t_peak", 0), ("t_contact", 2000),
                           ("t_start", "1316"), ("duration_s", -1), ("prep_s", True),
                           ("peak_acc_g", 10**400), ("saturated", 0),
                           ("impact_detected_imu", "true"), ("side", None),
                           ("contact_source", 5), ("vertical", []),
                           ("forearm_euler_deg", [1, 2]), ("forearm_euler_deg", [1, 2, True]),
                           ("wrist_pos_m", [1, 2, 10**400]), ("wrist_speed_mps", -1)):
            with self.subTest(key=key, value=str(value)[:50]):
                stroke = json.loads(EXAMPLE)
                stroke[key] = value
                with self.assertRaises(ValueError):
                    parse_stroke(json.dumps(stroke).encode())
        stroke = json.loads(EXAMPLE)
        del stroke["t_start"]
        with self.assertRaises(ValueError):
            parse_stroke(json.dumps(stroke).encode())

    def test_malformed_and_nonfinite_json_are_rejected(self):
        for data in (b"", b"{", b"[]", b"null", b"{}{}", b"\xff", b'{"n":NaN}',
                     b'{"x":Infinity}', b'{"x":1e400}', b'{"x":{"v":-1e400}}',
                     b'{"n":3,"n":4}', br'{"x":"\uD800"}', b"[" * 1100 + b"]" * 1100):
            with self.subTest(data=data[:60]), self.assertRaises(ValueError):
                parse_stroke(data)


class StrokeUDPTests(unittest.TestCase):
    def setUp(self):
        work = PROJECT_DIR / "work"
        work.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=work)
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name) / "nested" / "strokes.sqlite3"
        self.server = StrokeUDPServer(("127.0.0.1", 0), self.database)
        self.thread = threading.Thread(target=self.server.serve_forever,
                                       kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)
        self.sender = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sender.bind(("127.0.0.1", 0))
        self.addCleanup(self.sender.close)

    def stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)
        self.assertFalse(self.thread.is_alive())

    def rows(self):
        with closing(sqlite3.connect(self.database)) as connection:
            connection.row_factory = sqlite3.Row
            return [dict(row) for row in connection.execute("SELECT * FROM strokes ORDER BY id")]

    def wait_rows(self, expected):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            rows = self.rows()
            if len(rows) >= expected:
                return rows
            time.sleep(0.01)
        self.fail(f"Ожидалось {expected} записей, получено {len(self.rows())}.")

    def send(self, data=EXAMPLE):
        self.sender.sendto(data, self.server.server_address)

    def test_udp_datagram_is_committed_with_sender_and_utc_timestamp(self):
        self.send()
        row, = self.wait_rows(1)
        self.assertEqual(json.loads(row["payload_json"]), json.loads(EXAMPLE))
        self.assertEqual((row["sender_ip"], row["sender_port"]), self.sender.getsockname())
        self.assertEqual(row["n"], 3)
        self.assertEqual(row["side"], "forehand")
        self.assertEqual(row["t_start"], 1316.2863)
        self.assertEqual(datetime.fromisoformat(row["received_at"]).utcoffset().total_seconds(), 0)
        # A new store, as on restart, retains committed events and unrelated tables.
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE notes (text TEXT)")
            connection.execute("INSERT INTO notes VALUES ('keep')")
        StrokeStore(self.database)
        self.assertEqual(len(self.rows()), 1)
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual(connection.execute("SELECT text FROM notes").fetchone()[0], "keep")

    def test_bad_packets_do_not_stop_the_receiver_or_create_rows(self):
        with self.assertLogs("udp_server", level="WARNING") as logs:
            for data in (b"not json", b"\xff", b"[]", b'{"type":"other"}',
                         b'{"value":NaN}', b'{"x":1e400}'):
                self.send(data)
            self.send()
            self.wait_rows(1)
        self.assertEqual(len(self.rows()), 1)
        self.assertEqual(len(logs.records), 6)
        self.assertTrue(self.thread.is_alive())

    def test_datagrams_larger_than_socketserver_default_are_not_truncated(self):
        stroke = json.loads(EXAMPLE)
        stroke["extra"] = "я" * 10000
        data = json.dumps(stroke, ensure_ascii=False).encode()
        self.assertGreater(len(data), 8192)
        self.send(data)
        row, = self.wait_rows(1)
        self.assertEqual(json.loads(row["payload_json"]), stroke)

    def test_burst_repeats_and_out_of_order_numbers_are_all_saved(self):
        for n in list(range(40)) + [3, 1, 0]:
            stroke = json.loads(EXAMPLE)
            stroke["n"] = n
            self.send(json.dumps(stroke).encode())
        rows = self.wait_rows(43)
        self.assertEqual([row["n"] for row in rows], list(range(40)) + [3, 1, 0])
        self.assertEqual(len({row["id"] for row in rows}), 43)

    def test_database_error_is_logged_and_next_packet_can_be_saved(self):
        original_save = self.server.store.save
        attempts = 0

        def save(*args):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise sqlite3.OperationalError("simulated write failure")
            return original_save(*args)

        with self.assertLogs("udp_server", level="ERROR") as logs, patch.object(self.server.store, "save", save):
            self.send()
            self.send()
            self.wait_rows(1)
        self.assertEqual(len(logs.records), 1)
        self.assertEqual(attempts, 2)
        self.assertTrue(self.thread.is_alive())

    def test_second_listener_cannot_silently_share_the_same_port(self):
        other_database = Path(self.temp.name) / "other.sqlite3"
        with self.assertRaises(OSError):
            StrokeUDPServer(self.server.server_address, other_database)
        self.assertFalse(other_database.exists())


if __name__ == "__main__":
    unittest.main()
