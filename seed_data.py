import argparse
import math
import random
import sqlite3
from dataclasses import dataclass
from pathlib import Path


PROJECT_DIR = Path(__file__).resolve().parent
DEFAULT_DB = PROJECT_DIR / "data" / "test_measurements.sqlite3"
SAMPLE_COUNT = 600
STEP_MS = 10
DURATION_SECONDS = SAMPLE_COUNT * STEP_MS / 1000

COLUMNS = (
    "time_ms",
    "position_x", "position_y", "position_z",
    "roll", "pitch", "yaw",
    "acceleration_x", "acceleration_y", "acceleration_z",
)


@dataclass(frozen=True)
class MotionKnot:
    time: float
    position: tuple[float, float, float]
    velocity: tuple[float, float, float]
    angles: tuple[float, float, float]
    angular_velocity: tuple[float, float, float]


@dataclass(frozen=True)
class Stroke:
    knots: tuple[MotionKnot, ...]
    vibration_amplitude: float
    vibration_frequency: float
    vibration_width: float
    direction: float

    @property
    def contact_time(self) -> float:
        return self.knots[2].time


def make_strokes() -> tuple[Stroke, ...]:
    rng = random.Random(20261106)
    strokes = []
    start = 0.12
    zero = (0.0, 0.0, 0.0)
    while start < DURATION_SECONDS:
        direction = 1.0 if len(strokes) % 2 == 0 else -1.0
        durations = [rng.uniform(0.26, 0.34), rng.uniform(0.16, 0.21),
                     rng.uniform(0.20, 0.26), rng.uniform(0.40, 0.50)]
        times = [start]
        for duration in durations:
            times.append(times[-1] + duration)
        if times[-1] > DURATION_SECONDS - 0.05:
            break
        amplitude = rng.uniform(0.85, 1.12)
        positions = [
            zero,
            (-direction * rng.uniform(0.18, 0.25) * amplitude,
             -rng.uniform(0.12, 0.19) * amplitude, rng.uniform(-0.07, 0.01)),
            (direction * rng.uniform(0.03, 0.10) * amplitude,
             rng.uniform(0.08, 0.14) * amplitude, rng.uniform(0.04, 0.10)),
            (direction * rng.uniform(0.23, 0.33) * amplitude,
             rng.uniform(0.20, 0.30) * amplitude, rng.uniform(0.12, 0.23)),
            zero,
        ]
        velocities = [zero, zero,
                      (direction * rng.uniform(1.4, 1.9), rng.uniform(1.1, 1.7), rng.uniform(0.4, 0.8)),
                      (direction * 0.08, -0.04, 0.02), zero]
        angles = [zero,
                  (-direction * rng.uniform(10, 22), rng.uniform(-20, -7), -direction * rng.uniform(23, 38)),
                  (direction * rng.uniform(12, 27), rng.uniform(4, 17), direction * rng.uniform(15, 32)),
                  (direction * rng.uniform(26, 42), rng.uniform(9, 24), direction * rng.uniform(40, 65)), zero]
        angular_velocities = [zero, zero,
                              (direction * rng.uniform(100, 160), rng.uniform(40, 90), direction * rng.uniform(160, 240)),
                              zero, zero]
        knots = tuple(MotionKnot(*values) for values in zip(times, positions, velocities, angles, angular_velocities))
        strokes.append(Stroke(knots, rng.uniform(0.0002, 0.00035), rng.uniform(11, 16),
                              rng.uniform(0.035, 0.05), direction))
        start = times[-1] + rng.uniform(0.16, 0.28)
    return tuple(strokes)


STROKES = make_strokes()


def quintic_at(time: float, start: float, end: float, p0: float, p1: float,
               v0: float, v1: float) -> tuple[float, float]:
    duration = end - start
    u = (time - start) / duration
    delta = p1 - p0
    c1 = v0 * duration
    c3 = 10 * delta - 6 * v0 * duration - 4 * v1 * duration
    c4 = -15 * delta + 8 * v0 * duration + 7 * v1 * duration
    c5 = 6 * delta - 3 * v0 * duration - 3 * v1 * duration
    position = p0 + c1 * u + c3 * u**3 + c4 * u**4 + c5 * u**5
    acceleration = (6 * c3 * u + 12 * c4 * u**2 + 20 * c5 * u**3) / duration**2
    return position, acceleration


def motion_at(time_seconds: float) -> tuple[float, ...]:
    positions = [0.15, 0.45, 1.1]
    angles = [6.0, -12.0, -6.0]
    accelerations = [0.0, 0.0, 0.0]
    for axis in range(3):
        for displacement, frequency in ((0.006, 0.23 + axis * 0.035), (0.00015, 2.2 + axis * 0.3)):
            omega = 2 * math.pi * frequency
            offset = displacement * math.sin(omega * time_seconds + axis * 0.8)
            positions[axis] += offset
            accelerations[axis] -= omega**2 * offset
        angles[axis] += 0.7 * math.sin((1.5 + axis * 0.2) * time_seconds + axis)

    for stroke in STROKES:
        if stroke.knots[0].time <= time_seconds <= stroke.knots[-1].time:
            for left, right in zip(stroke.knots, stroke.knots[1:]):
                if left.time <= time_seconds <= right.time:
                    for axis in range(3):
                        offset, acceleration = quintic_at(time_seconds, left.time, right.time,
                                                         left.position[axis], right.position[axis],
                                                         left.velocity[axis], right.velocity[axis])
                        angle, _ = quintic_at(time_seconds, left.time, right.time,
                                             left.angles[axis], right.angles[axis],
                                             left.angular_velocity[axis], right.angular_velocity[axis])
                        positions[axis] += offset
                        accelerations[axis] += acceleration
                        angles[axis] += angle
                    break
        dt = time_seconds - stroke.contact_time
        sigma2 = stroke.vibration_width**2
        omega = 2 * math.pi * stroke.vibration_frequency
        envelope = math.exp(-dt**2 / sigma2)
        envelope_d = -2 * dt / sigma2 * envelope
        envelope_dd = (4 * dt**2 / sigma2**2 - 2 / sigma2) * envelope
        wave = math.sin(omega * dt)
        offset = stroke.vibration_amplitude * envelope * wave
        acceleration = stroke.vibration_amplitude * (
            envelope_dd * wave + 2 * envelope_d * omega * math.cos(omega * dt) - envelope * omega**2 * wave
        )
        for axis, weight in enumerate((stroke.direction * 0.45, 0.8, 0.25)):
            positions[axis] += weight * offset
            accelerations[axis] += weight * acceleration

    return (*positions, *angles, *accelerations)


def generate_measurements() -> list[tuple[int | float, ...]]:
    return [
        (time_ms, *(round(value, 8) for value in motion_at(time_ms / 1000.0)))
        for time_ms in range(0, SAMPLE_COUNT * STEP_MS, STEP_MS)
    ]


def seed_database(db_path: Path, *, replace: bool = False) -> int:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    schema = (PROJECT_DIR / "schema.sql").read_text(encoding="utf-8")
    rows = generate_measurements()
    connection = sqlite3.connect(db_path)
    try:
        connection.executescript(schema)
        connection.execute("BEGIN IMMEDIATE")
        existing_count = connection.execute("SELECT COUNT(*) FROM measurements").fetchone()[0]
        if existing_count and not replace:
            raise ValueError(
                f"В таблице уже есть {existing_count} записей. "
                "Для замены тестовых данных запустите с --replace."
            )
        if replace:
            connection.execute("DELETE FROM measurements")
        placeholders = ", ".join("?" for _ in COLUMNS)
        connection.executemany(
            f"INSERT INTO measurements ({', '.join(COLUMNS)}) VALUES ({placeholders})",
            rows,
        )
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()
    return len(rows)


def main() -> None:
    parser = argparse.ArgumentParser(description="Создание SQLite-базы с 600 синтетическими измерениями движения руки.")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB, help="Путь к SQLite-базе")
    parser.add_argument(
        "--replace", action="store_true",
        help="Удалить текущие измерения и записать 600 тестовых заново",
    )
    args = parser.parse_args()
    try:
        count = seed_database(args.db, replace=args.replace)
    except (ValueError, sqlite3.Error, OSError) as error:
        parser.exit(1, f"Ошибка: {error}\n")
    print(f"Создано записей: {count}")
    print(f"База: {args.db.resolve()}")
    print(f"Шаг: {STEP_MS} мс; время: 0–{(SAMPLE_COUNT - 1) * STEP_MS} мс")


if __name__ == "__main__":
    main()
