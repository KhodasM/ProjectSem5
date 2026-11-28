import test from 'node:test';
import assert from 'node:assert/strict';
import { Euler, MathUtils, Quaternion } from 'three';
import { poseQuaternion } from '../web/orientation-math.js';

function row(time_us, yaw, orientation_segment = 0, segment = 0) {
  const q = new Quaternion().setFromEuler(new Euler(0, 0, MathUtils.degToRad(yaw), 'ZYX'));
  return { time_us, qx: q.x, qy: q.y, qz: q.z, qw: q.w, orientation_valid: true, orientation_segment, segment };
}

test('the model interpolates rotation in quaternion space at the playback time', () => {
  const q = poseQuaternion(row(0, 0), row(10000, 90), 5000);
  assert.ok(Math.abs(MathUtils.radToDeg(new Euler().setFromQuaternion(q, 'ZYX').z) - 45) < 1e-8);
  assert.ok(Math.abs(q.length() - 1) < 1e-10);
});

test('orientation never blends across a restart or a missing-data interval', () => {
  const first = row(0, 25);
  for (const next of [row(200000, 0, 1), row(50000, 100, 0, 1)]) {
    const q = poseQuaternion(first, next, 25000);
    assert.ok(Math.abs(MathUtils.radToDeg(new Euler().setFromQuaternion(q, 'ZYX').z) - 25) < 1e-8);
  }
});

test('invalid or absent orientation is not displayed as a real pose', () => {
  assert.equal(poseQuaternion(null, null, 0), null);
  assert.equal(poseQuaternion({ ...row(0, 0), orientation_valid: false }, null, 0), null);
  assert.equal(poseQuaternion({ ...row(0, 0), qx: NaN }, null, 0), null);
});
