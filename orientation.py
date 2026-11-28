"""Relative IMU attitude, body XYZ -> fixed XYZ with Z up.

Quaternion complementary observer: gyro integration with gravity-direction
feedback (Mahony-style proportional correction). No magnetometer or absolute yaw.
The acceleration scale is assumed to be g and gyro scale degrees per second.
Reference: https://ahrs.readthedocs.io/en/stable/filters/mahony.html
"""

import math
from collections.abc import Iterable, Mapping


ORIENTATION_GAP_US = 100_000
QUATERNION_KEYS = ("qx", "qy", "qz", "qw")


def initial_tilt(acceleration):
    ax, ay, az = acceleration
    if math.hypot(ax, ay, az) < 1e-9:
        return None
    # Rz(0) Ry(pitch) Rx(roll): heading is deliberately arbitrary at each restart.
    roll = math.atan2(ay, az)
    pitch = math.atan2(-ax, math.hypot(ay, az))
    sr, cr = math.sin(roll / 2), math.cos(roll / 2)
    sp, cp = math.sin(pitch / 2), math.cos(pitch / 2)
    return (sr * cp, cr * sp, -sr * sp, cr * cp)


def advance_quaternion(quaternion, angular_rate, dt):
    """Right multiply by a body-frame rotation, using an exact axis-angle step."""
    rate = math.hypot(*angular_rate)
    if rate < 1e-12:
        return quaternion
    half_angle = rate * dt / 2
    factor = math.sin(half_angle) / rate
    dx, dy, dz = (value * factor for value in angular_rate)
    dw = math.cos(half_angle)
    x, y, z, w = quaternion
    updated = (
        w * dx + x * dw + y * dz - z * dy,
        w * dy - x * dz + y * dw + z * dx,
        w * dz + x * dy - y * dx + z * dw,
        w * dw - x * dx - y * dy - z * dz,
    )
    norm = math.hypot(*updated)
    return tuple(value / norm for value in updated)


def estimate_orientation(samples: Iterable[Mapping], *, gap_us=ORIENTATION_GAP_US, gain=2.0):
    estimates = []
    quaternion = None
    previous_time = None
    previous_rate = None
    segment = -1
    for row in samples:
        time_us = row["time_us"]
        acceleration = (row["ax"], row["ay"], row["az"])
        angular_rate = tuple(math.radians(row[key]) for key in ("wx", "wy", "wz"))
        if previous_time is not None and time_us <= previous_time:
            raise ValueError("Для ориентации нужны строго возрастающие временные метки.")
        restart = previous_time is None or time_us - previous_time > gap_us
        if restart:
            segment += 1
            quaternion = initial_tilt(acceleration)
        elif quaternion is None:
            quaternion = initial_tilt(acceleration)
        else:
            dt = (time_us - previous_time) / 1_000_000
            rate = [(a + b) / 2 for a, b in zip(previous_rate, angular_rate)]
            magnitude = math.hypot(*acceleration)
            # Downweight accelerometer correction during impacts / strong acceleration.
            weight = max(0.0, 1.0 - abs(magnitude - 1.0) / 0.2)
            if magnitude > 1e-9 and weight > 0:
                ax, ay, az = (v / magnitude for v in acceleration)
                x, y, z, w = quaternion
                # Predicted fixed-frame up direction expressed in sensor coordinates.
                ux = 2 * (x * z - w * y)
                uy = 2 * (y * z + w * x)
                uz = 1 - 2 * (x * x + y * y)
                error = (ay * uz - az * uy, az * ux - ax * uz, ax * uy - ay * ux)
                rate = [value + gain * weight * correction for value, correction in zip(rate, error)]
            quaternion = advance_quaternion(quaternion, rate, dt)
        valid = quaternion is not None
        values = quaternion if valid else (0.0, 0.0, 0.0, 1.0)
        estimates.append({"time_us": time_us, "orientation_segment": segment,
                          "orientation_valid": valid,
                          **{key: round(value, 10) for key, value in zip(QUATERNION_KEYS, values)}})
        previous_time = time_us
        previous_rate = angular_rate
    return estimates
