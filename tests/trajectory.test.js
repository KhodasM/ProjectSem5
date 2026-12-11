import test from 'node:test';
import assert from 'node:assert/strict';
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { MovingRacket } from '../web/racket-motion.js';
import { demoPositionAt, trajectoryPoints, DEMO_PERIOD_US } from '../web/trajectory-math.js';

test('seeking and overlapping windows give identical XY positions at the same recording time', () => {
  const first = trajectoryPoints(demoPositionAt, 0, 10_000_000, 11);
  const next = trajectoryPoints(demoPositionAt, 5_000_000, 15_000_000, 11);
  for (const point of first.filter(p => p.timeUs >= 5_000_000)) {
    assert.deepEqual(next.find(p => p.timeUs === point.timeUs), point);
    const { x, y } = demoPositionAt(point.timeUs);
    assert.equal(x, point.x);
    assert.equal(y, point.y);
  }
});

function orientationRow(time_us, roll, pitch, yaw) {
  const q = new Quaternion().setFromEuler(new Euler(...[roll, pitch, yaw].map(MathUtils.degToRad), 'ZYX'));
  return { time_us, orientation_valid: true, orientation_segment: 0, segment: 0, qx: q.x, qy: q.y, qz: q.z, qw: q.w };
}

function disposeMotion(motion) {
  motion.traverse(object => { object.geometry?.dispose(); object.material?.dispose(); });
}

test('MPU rotation turns the racket about its own centre independently of its XY route', () => {
  const motion = new MovingRacket();
  motion.setPose({ x: 0, y: 0 }, orientationRow(0, 0, 0, 0), null, 0, true);
  const mount = motion.racket.getWorldQuaternion(new Quaternion());
  const start = orientationRow(0, 0, 0, 0);
  const end = orientationRow(1_000_000, 30, -20, 90);
  const position = demoPositionAt(1_000_000);
  motion.setPose(position, start, end, 500_000, true);
  const actual = motion.racket.getWorldQuaternion(new Quaternion());
  const expected = new Quaternion(start.qx, start.qy, start.qz, start.qw)
    .slerp(new Quaternion(end.qx, end.qy, end.qz, end.qw), 0.5).multiply(mount);
  assert.ok(actual.angleTo(expected) < 1e-7);
  assert.deepEqual(motion.racket.getWorldPosition(new Vector3()).toArray(), [position.x, position.y, 0]);
  // Moving within the lower player zone must preserve the measured rotation.
  const nextPosition = demoPositionAt(5_000_000);
  motion.setPose(nextPosition, start, end, 500_000, true);
  assert.ok(motion.racket.getWorldQuaternion(new Quaternion()).angleTo(expected) < 1e-7);
  assert.deepEqual(motion.racket.getWorldPosition(new Vector3()).toArray(), [nextPosition.x, nextPosition.y, 0]);
  disposeMotion(motion);
});

test('test translation continues during an MPU gap while the last actual rotation is retained', () => {
  const motion = new MovingRacket();
  const row = orientationRow(0, 15, -25, 70);
  motion.setPose({ x: 0, y: 0 }, row, null, 0, true);
  const rotation = motion.racket.getWorldQuaternion(new Quaternion());
  motion.setPose({ x: 3, y: 1 }, null, null, 1_000_000, false);
  assert.ok(motion.racket.visible);
  assert.ok(motion.racket.getWorldQuaternion(new Quaternion()).angleTo(rotation) < 1e-7);
  assert.deepEqual(motion.racket.getWorldPosition(new Vector3()).toArray(), [3, 1, 0]);
  disposeMotion(motion);
});

test('demo strokes stay at the lower end and recover without crossing the table', () => {
  const points = trajectoryPoints(demoPositionAt, 0, 438_100_630, 4000);
  assert.ok(points.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)
    && p.y >= -5.75 && p.y <= -3.85 && Math.abs(p.x) <= 1));
  assert.ok(points.some(p => p.y < -5.6) && points.some(p => p.y > -4));
  assert.ok(points.some(p => p.x > 0.7) && points.some(p => p.x < -0.7));
  assert.deepEqual(demoPositionAt(0), { x: 0, y: -5.35 });
  assert.deepEqual(demoPositionAt(3_500_000), demoPositionAt(7_500_000));
  assert.deepEqual(demoPositionAt(DEMO_PERIOD_US), demoPositionAt(0));
  const before = demoPositionAt(DEMO_PERIOD_US - 1000);
  const after = demoPositionAt(DEMO_PERIOD_US + 1000);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 0.01);
});

test('the ready grip is edge-on from above and real MPU tilt opens the blade face', () => {
  const motion = new MovingRacket();
  const position = { x: 0, y: -5.35 };
  motion.setPose(position, orientationRow(0, 0, 0, 0), null, 0, true);
  const normal = new Vector3(0, 0, 1).applyQuaternion(motion.racket.getWorldQuaternion(new Quaternion()));
  assert.ok(Math.abs(normal.z) < 1e-10);
  const handle = new Vector3(0, -1, 0).applyQuaternion(motion.racket.getWorldQuaternion(new Quaternion()));
  assert.ok(handle.y < -0.99 && Math.abs(handle.x) < 1e-10);
  motion.setPose(position, orientationRow(1_000_000, 0, 45, 0), null, 1_000_000, true);
  const tiltedNormal = new Vector3(0, 0, 1).applyQuaternion(motion.racket.getWorldQuaternion(new Quaternion()));
  assert.ok(Math.abs(Math.abs(tiltedNormal.z) - Math.SQRT1_2) < 1e-10);
  assert.deepEqual(motion.racket.getWorldPosition(new Vector3()).toArray(), [position.x, position.y, 0]);
  disposeMotion(motion);
});

