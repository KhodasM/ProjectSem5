import math
import unittest

from orientation import estimate_orientation


def sample(time_us, acceleration=(0, 0, 1), gyro=(0, 0, 0)):
    return dict(zip(('time_us', 'ax', 'ay', 'az', 'wx', 'wy', 'wz'), (time_us, *acceleration, *gyro)))


def angles(row):
    x, y, z, w = (row[key] for key in ('qx', 'qy', 'qz', 'qw'))
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1, min(1, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return tuple(math.degrees(value) for value in (roll, pitch, yaw))


class OrientationTests(unittest.TestCase):
    def test_stationary_sensor_stays_level_and_quaternion_is_normalized(self):
        rows = estimate_orientation(sample(i * 2675) for i in range(1000))
        for row in rows:
            self.assertTrue(row['orientation_valid'])
            self.assertAlmostEqual(math.hypot(*(row[k] for k in ('qx', 'qy', 'qz', 'qw'))), 1, places=8)
            self.assertEqual(angles(row), (0, 0, 0))

    def test_initial_tilt_matches_measured_gravity_and_yaw_starts_at_zero(self):
        roll, pitch = math.radians(30), math.radians(-20)
        acceleration = (-math.sin(pitch), math.sin(roll) * math.cos(pitch), math.cos(roll) * math.cos(pitch))
        row = estimate_orientation([sample(0, acceleration)])[0]
        for actual, expected in zip(angles(row), (30, -20, 0)):
            self.assertAlmostEqual(actual, expected, places=6)

    def test_rotation_uses_actual_irregular_microsecond_intervals(self):
        times = [0]
        while times[-1] < 1_000_000:
            times.append(min(1_000_000, times[-1] + (2790, 7500, 12000)[len(times) % 3]))
        rows = estimate_orientation(sample(t, gyro=(0, 0, 90)) for t in times)
        self.assertAlmostEqual(angles(rows[-1])[2], 90, places=6)

    def test_each_rotation_axis_is_integrated_as_a_quaternion(self):
        for axis in range(3):
            gyro = [0, 0, 0]
            gyro[axis] = 45
            rows = estimate_orientation((sample(i * 10000, gyro=gyro) for i in range(101)), gain=0)
            self.assertAlmostEqual(angles(rows[-1])[axis], 45, places=6)

    def test_gravity_feedback_corrects_tilt_even_with_zero_gyro(self):
        acceleration = (0, math.sin(math.pi / 4), math.cos(math.pi / 4))
        rows = estimate_orientation([sample(0), *[sample(i * 10000, acceleration) for i in range(1, 501)]])
        self.assertAlmostEqual(angles(rows[-1])[0], 45, delta=0.01)

    def test_large_gap_restarts_heading_instead_of_rotating_through_missing_data(self):
        rows = estimate_orientation([sample(0, gyro=(0, 0, 90)), sample(10000, gyro=(0, 0, 90)),
                                     sample(31_000_000, gyro=(0, 0, 90))])
        self.assertAlmostEqual(angles(rows[1])[2], 0.9, places=6)
        self.assertEqual(rows[2]['orientation_segment'], 1)
        self.assertEqual(angles(rows[2]), (0, 0, 0))

    def test_initial_freefall_does_not_claim_a_known_tilt(self):
        rows = estimate_orientation([sample(0, (0, 0, 0)), sample(10000)])
        self.assertFalse(rows[0]['orientation_valid'])
        self.assertTrue(rows[1]['orientation_valid'])

    def test_time_reversal_is_rejected(self):
        with self.assertRaises(ValueError):
            estimate_orientation([sample(100), sample(99)])
