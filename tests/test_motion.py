import math
import unittest

from seed_data import STROKES, generate_measurements, motion_at


class MotionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = generate_measurements()

    def test_600_samples_at_100_hz(self):
        self.assertEqual(len(self.rows), 600)
        self.assertEqual([row[0] for row in self.rows], list(range(0, 6000, 10)))
        self.assertTrue(all(math.isfinite(value) for row in self.rows for value in row))
        self.assertEqual(self.rows, generate_measurements())

    def test_acceleration_is_second_derivative_of_position(self):
        h = 0.00001
        boundaries = [knot.time for stroke in STROKES for knot in stroke.knots]
        for row in self.rows:
            time = row[0] / 1000
            if min(abs(time - boundary) for boundary in boundaries) <= 3 * h:
                continue
            before, center, after = motion_at(time - h), motion_at(time), motion_at(time + h)
            for axis in range(3):
                numerical = (after[axis] - 2 * center[axis] + before[axis]) / h**2
                self.assertAlmostEqual(numerical, row[7 + axis], delta=0.001)

    def test_phase_joins_are_continuous_in_position_velocity_and_acceleration(self):
        epsilon = 0.000001
        h = epsilon / 10
        for stroke in STROKES:
            for knot in stroke.knots:
                left, right = motion_at(knot.time - epsilon), motion_at(knot.time + epsilon)
                for axis in range(3):
                    self.assertAlmostEqual(left[axis], right[axis], delta=0.0001)
                    self.assertAlmostEqual(left[6 + axis], right[6 + axis], delta=0.03)
                left_v = [(a - b) / (2 * h) for a, b in zip(
                    motion_at(knot.time - epsilon + h), motion_at(knot.time - epsilon - h))]
                right_v = [(a - b) / (2 * h) for a, b in zip(
                    motion_at(knot.time + epsilon + h), motion_at(knot.time + epsilon - h))]
                for axis in range(6):
                    self.assertAlmostEqual(left_v[axis], right_v[axis], delta=0.002)

    def test_hand_is_moving_at_contact_and_stroke_timings_vary(self):
        h = 0.00001
        durations = set()
        self.assertGreaterEqual(len(STROKES), 3)
        for stroke in STROKES:
            before, after = motion_at(stroke.contact_time - h), motion_at(stroke.contact_time + h)
            speed = math.sqrt(sum(((after[axis] - before[axis]) / (2 * h))**2 for axis in range(3)))
            self.assertGreater(speed, 1.0)
            durations.add(round(stroke.knots[-1].time - stroke.knots[0].time, 3))
        self.assertGreater(len(durations), 1)

    def test_angles_do_not_collapse_into_one_plane(self):
        values = [row[4:7] for row in self.rows]
        means = [sum(row[axis] for row in values) / len(values) for axis in range(3)]
        covariance = [[sum((row[a] - means[a]) * (row[b] - means[b]) for row in values)
                       / len(values) for b in range(3)] for a in range(3)]
        correlation = [[covariance[a][b] / math.sqrt(covariance[a][a] * covariance[b][b])
                        for b in range(3)] for a in range(3)]
        a, b, c = correlation
        determinant = a[0] * (b[1]*c[2] - b[2]*c[1]) - a[1] * (b[0]*c[2] - b[2]*c[0]) + a[2] * (b[0]*c[1] - b[1]*c[0])
        self.assertGreater(determinant, 0.001)


if __name__ == "__main__":
    unittest.main()
