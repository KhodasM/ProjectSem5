"""Import both MPU text log formats from DOCX using only the standard library."""

import argparse
import json
import math
import re
import sqlite3
import statistics
from contextlib import closing
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


PROJECT_DIR = Path(__file__).resolve().parent
DEFAULT_DB = PROJECT_DIR / "data" / "test_measurements.sqlite3"
CHANNELS = ("ax", "ay", "az", "wx", "wy", "wz")
CSV_HEADER = "pack_num,pack_time,ax,ay,az,wx,wy,wz"
NUMBER = r"[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?"
LOG_PATTERN = re.compile(
    rf"\[(\d+)\]\s+t=(\d+)\s+мкс\s*\|\s*Acc:\s*"
    rf"\(\s*({NUMBER}),\s*({NUMBER}),\s*({NUMBER})\s*\)\s*\|\s*Gyr:\s*"
    rf"\(\s*({NUMBER}),\s*({NUMBER}),\s*({NUMBER})\s*\)"
)
WORD_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def read_docx_samples(path: Path) -> tuple[list[tuple], dict]:
    samples = []
    with ZipFile(path) as archive, archive.open("word/document.xml") as document:
        for _, paragraph in ET.iterparse(document, events=("end",)):
            if paragraph.tag != WORD_NS + "p":
                continue
            text = "".join(node.text or "" for node in paragraph.iter(WORD_NS + "t"))
            for line in text.splitlines():
                line = line.strip()
                if not line or line == CSV_HEADER:
                    continue
                match = LOG_PATTERN.fullmatch(line)
                values = match.groups() if match else line.split(",")
                try:
                    if len(values) != 8:
                        raise ValueError("Ожидалось 8 полей")
                    sample = (int(values[0]), int(values[1]), *(float(v) for v in values[2:]))
                    if min(sample[:2]) < 0 or not all(math.isfinite(v) for v in sample):
                        raise ValueError("Некорректное число")
                except ValueError as error:
                    raise ValueError(f"{path.name}: некорректная строка {line[:100]!r}") from error
                samples.append(sample)
            paragraph.clear()
    if not samples:
        raise ValueError(f"{path.name}: измерения не найдены")
    reordered = sum(b[1] <= a[1] for a, b in zip(samples, samples[1:]))
    samples.sort(key=lambda sample: sample[1])
    if len({row[0] for row in samples}) != len(samples):
        raise ValueError(f"{path.name}: повторяющиеся номера пакетов")
    if any(b[1] <= a[1] or b[0] <= a[0] for a, b in zip(samples, samples[1:])):
        raise ValueError(f"{path.name}: противоречие между номерами пакетов и временем")
    start_us = samples[0][1]
    duration_us = samples[-1][1] - start_us
    consecutive = [b[1] - a[1] for a, b in zip(samples, samples[1:]) if b[0] == a[0] + 1]
    missing = samples[-1][0] - samples[0][0] + 1 - len(samples)
    gaps = [
        {"start_us": a[1] - start_us, "end_us": b[1] - start_us, "missing_packets": b[0] - a[0] - 1}
        for a, b in zip(samples, samples[1:]) if b[1] - a[1] > 20_000
    ]
    metadata = {
        "count": len(samples), "duration_us": duration_us,
        "source_start_us": start_us, "first_pack_num": samples[0][0], "last_pack_num": samples[-1][0],
        "missing_packets": missing,
        "missing_percent": 100 * missing / (len(samples) + missing),
        "out_of_order_transitions": reordered,
        "typical_frequency_hz": 1_000_000 / statistics.mean(consecutive) if consecutive else None,
        "saved_records_per_second": (len(samples) - 1) * 1_000_000 / duration_us if duration_us else None,
        "max_gap_us": max((b[1] - a[1] for a, b in zip(samples, samples[1:])), default=0),
        "gap_threshold_us": 20_000, "gaps": gaps,
        "nominal_frequency_hz": 500, "nominal_frequency_source": "user",
        "sensor_frame": "sensor_xyz", "acceleration_includes_gravity": True,
        "units": {"time": "µs", "acceleration": "g", "angular_velocity": "°/s"},
        "units_confirmed": False,
        "units_note": "Шкалы g и °/с предполагаются по значениям; проверьте преобразование в прошивке.",
        "channel_ranges": {key: [min(r[i] for r in samples), max(r[i] for r in samples)]
                           for i, key in enumerate(CHANNELS, 2)},
    }
    return samples, metadata


def import_recordings(paths: list[Path], database: Path = DEFAULT_DB, *, replace: bool = False) -> dict:
    # Parse and validate every source before modifying the database.
    recordings = [(path, *read_docx_samples(path)) for path in paths]
    identifiers = [path.stem for path in paths]
    if len(set(identifiers)) != len(identifiers):
        raise ValueError("Имена файлов без расширения должны различаться")
    database.parent.mkdir(parents=True, exist_ok=True)
    backup = None
    with closing(sqlite3.connect(database)) as connection:
        tables = {r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
        if tables.intersection({"measurements", "recordings"}):
            if not replace:
                raise ValueError("База уже содержит данные. Для замены укажите --replace.")
            backup_dir = PROJECT_DIR / "work" / "backups"
            backup_dir.mkdir(parents=True, exist_ok=True)
            backup = backup_dir / f"{database.stem}-before-import-{datetime.now():%Y%m%dT%H%M%S%f}.sqlite3"
            with closing(sqlite3.connect(backup)) as target:
                connection.backup(target)
        connection.execute("PRAGMA foreign_keys = ON")
        with connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute("DROP TABLE IF EXISTS measurements")
            connection.execute("DROP TABLE IF EXISTS recordings")
            # executescript commits implicitly; execute individual statements to keep replacement atomic.
            for statement in (PROJECT_DIR / "schema.sql").read_text(encoding="utf-8").split(";"):
                if statement.strip():
                    connection.execute(statement)
            for path, samples, metadata in recordings:
                identifier = path.stem
                connection.execute("INSERT INTO recordings VALUES (?, ?, ?)",
                                   (identifier, path.name, json.dumps(metadata, ensure_ascii=False)))
                start_us = samples[0][1]
                connection.executemany(
                    "INSERT INTO measurements VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    ((identifier, row[1] - start_us, row[0], *row[2:]) for row in samples),
                )
    return {"database": str(database.resolve()), "backup": str(backup) if backup else None,
            "recordings": {path.stem: metadata for path, _, metadata in recordings}}


def main():
    parser = argparse.ArgumentParser(description="Импорт реальных логов MPU из DOCX в SQLite.")
    parser.add_argument("files", nargs="+", type=Path)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--replace", action="store_true")
    args = parser.parse_args()
    try:
        result = import_recordings(args.files, args.db, replace=args.replace)
    except (ValueError, OSError, sqlite3.Error) as error:
        parser.exit(1, f"Ошибка: {error}\n")
    for identifier, metadata in result["recordings"].items():
        print(f"{identifier}: {metadata['count']} samples; {metadata['duration_us'] / 1e6:.3f} s; "
              f"missing {metadata['missing_packets']} packets")
    print(f"Database: {result['database']}")
    if result["backup"]:
        print(f"Backup: {result['backup']}")


if __name__ == "__main__":
    main()
