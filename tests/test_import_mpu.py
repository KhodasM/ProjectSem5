import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from import_mpu import CSV_HEADER, PROJECT_DIR, import_recordings, read_docx_samples
from mpu_fixture import write_docx


class ImportTests(unittest.TestCase):
    def setUp(self):
        work = PROJECT_DIR / "work"
        work.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(dir=work)
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.database = self.root / "test.sqlite3"

    def test_both_formats_preserve_values_and_microseconds(self):
        short = write_docx(self.root / "short.docx", [
            "[0] t=1299119 мкс | Acc: (-0.06, 0.23, 1.11) | Gyr: (44.80, -31.68, 78.55)",
            "[1] t=1301909 мкс | Acc: (-0.03, 0.24, 1.10) | Gyr: (44.19, -35.03, 75.81)",
        ])
        extended = write_docx(self.root / "extended.docx", [CSV_HEADER,
            "0,1300120,0.1152,-0.1626,1.0688,-1.0986,-1.2817,35.0342",
            "1,1300121,0.1079,-0.1436,1.0464,-1.5259,-1.7090,35.1562",
        ])
        import_recordings([short, extended], self.database)
        with closing(sqlite3.connect(self.database)) as connection:
            values = connection.execute("SELECT time_us, ax, wz FROM measurements WHERE recording_id='extended' ORDER BY time_us").fetchall()
            self.assertEqual(values, [(0, 0.1152, 35.0342), (1, 0.1079, 35.1562)])
            self.assertEqual(connection.execute("SELECT COUNT(*) FROM recordings").fetchone()[0], 2)

    def test_sorting_and_missing_numbers_do_not_fabricate_samples(self):
        source = write_docx(self.root / "source.docx", [CSV_HEADER,
            "0,1000000,0,0,1,0,0,0", "3,1008000,0,0,1,0,0,0",
            "1,1002675,0,0,1,0,0,0", "2,1005350,0,0,1,0,0,0",
            "10,1100000,0,0,1,0,0,0",
        ])
        samples, meta = read_docx_samples(source)
        self.assertEqual([r[0] for r in samples], [0, 1, 2, 3, 10])
        self.assertEqual(meta["missing_packets"], 6)
        self.assertEqual(meta["out_of_order_transitions"], 1)
        self.assertEqual(meta["gaps"][0]["start_us"], 8000)
        self.assertFalse(meta["units_confirmed"])
        self.assertAlmostEqual(meta["typical_frequency_hz"], 375, places=5)

    def test_invalid_second_file_leaves_existing_database_untouched(self):
        valid = write_docx(self.root / "valid.docx", [CSV_HEADER, "0,100,0,0,1,0,0,0"])
        invalid = write_docx(self.root / "invalid.docx", [CSV_HEADER, "0,200,NaN,0,1,0,0,0"])
        import_recordings([valid], self.database)
        original = self.database.read_bytes()
        with self.assertRaises(ValueError):
            import_recordings([valid, invalid], self.database, replace=True)
        self.assertEqual(self.database.read_bytes(), original)

    def test_refuses_unrequested_replacement(self):
        valid = write_docx(self.root / "valid.docx", [CSV_HEADER, "0,100,0,0,1,0,0,0"])
        import_recordings([valid], self.database)
        with self.assertRaises(ValueError):
            import_recordings([valid], self.database)

    def test_replaces_legacy_schema_with_backup_and_preserves_other_tables(self):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE measurements (time_ms INTEGER PRIMARY KEY)")
            connection.execute("INSERT INTO measurements VALUES (10)")
            connection.execute("CREATE TABLE notes (text TEXT)")
            connection.execute("INSERT INTO notes VALUES ('retain')")
        source = write_docx(self.root / "source.docx", [CSV_HEADER, "0,100,0,0,1,0,0,0"])
        result = import_recordings([source], self.database, replace=True)
        with closing(sqlite3.connect(result["backup"])) as backup:
            self.assertEqual(backup.execute("SELECT * FROM measurements").fetchall(), [(10,)])
        with closing(sqlite3.connect(self.database)) as connection:
            self.assertEqual(connection.execute("SELECT * FROM notes").fetchall(), [('retain',)])
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")

    def test_duplicate_packet_and_nonfinite_values_are_rejected(self):
        for lines in (["0,100,0,0,1,0,0,0", "0,200,0,0,1,0,0,0"],
                      ["0,100,inf,0,1,0,0,0"]):
            source = write_docx(self.root / "bad.docx", [CSV_HEADER, *lines])
            with self.assertRaises(ValueError):
                read_docx_samples(source)
