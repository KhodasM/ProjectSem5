import test from 'node:test';
import assert from 'node:assert/strict';
import { Euler, MathUtils, Quaternion, Vector3 } from 'three';
import { MovingRacket } from '../web/racket-motion.js';
import { createDemoTrajectory, prepareDemoClip, demoPositionAt, trajectoryPoints, DEMO_DURATION_US } from '../web/trajectory-math.js';
import { isRecordingGap } from '../web/plot-math.js';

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

test('different random trajectories stay in the lower player zone without jumps', () => {
  for (let seed = 0; seed < 48; seed++) {
    const demo = createDemoTrajectory({ seed });
    let previous = demo.positionAt(0);
    for (let t = 10_000; t <= DEMO_DURATION_US; t += 10_000) {
      const point = demo.positionAt(t);
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
      assert.ok(Math.abs(point.x) < 1.2 && point.y >= -5.9 && point.y <= -3.85);
      assert.ok(Math.hypot(point.x - previous.x, point.y - previous.y) < 0.18);
      previous = point;
    }
  }
});

test('a short demo is repeatable when seeking, varies by seed and ends instead of looping', () => {
  const demo = createDemoTrajectory({ seed: 812 });
  const replay = createDemoTrajectory({ seed: 812 });
  const other = createDemoTrajectory({ seed: 913 });
  const times = [500_000, 3_000_000, 8_000_000, 11_000_000, 17_000_000];
  assert.deepEqual(times.map(demo.positionAt), times.map(replay.positionAt));
  assert.notDeepEqual(times.map(demo.positionAt), times.map(other.positionAt));
  assert.notDeepEqual(demo.positionAt(2_000_000), demo.positionAt(10_000_000));
  assert.deepEqual(demo.positionAt(DEMO_DURATION_US + 1_000_000), demo.positionAt(DEMO_DURATION_US));
  assert.ok(demo.strokes.length >= 5 && demo.strokes.length <= 7);
  const intervals = demo.strokes.slice(1).map((stroke, i) => stroke.peakUs - demo.strokes[i].peakUs);
  assert.ok(Math.max(...intervals) - Math.min(...intervals) > 50_000);
});

test('translation connects smoothly to the approach and recovery of each stroke', () => {
  const demo = createDemoTrajectory({ seed: 141 });
  const h = 100;
  const velocity = t => {
    const a = demo.positionAt(t - h);
    const b = demo.positionAt(t + h);
    return { x: (b.x - a.x) / (2 * h / 1e6), y: (b.y - a.y) / (2 * h / 1e6) };
  };
  for (const stroke of demo.strokes) for (const t of [stroke.startUs, stroke.endUs]) {
    const before = velocity(t - h);
    const after = velocity(t + h);
    assert.ok(Math.hypot(after.x - before.x, after.y - before.y) < 0.01);
  }
});

test('synthetic strokes use measured activity times while their XY remains synthetic', () => {
  const peaks = [3_400_000, 6_100_000, 10_800_000, 14_200_000];
  const samples = peaks.map(time_us => ({ time_us, wx: 0, wy: 0, wz: 180 }));
  const demo = createDemoTrajectory({ seed: 5, samples });
  assert.equal(demo.kind, 'synthetic');
  assert.equal(demo.strokes.length, peaks.length);
  demo.strokes.forEach((stroke, i) => assert.ok(Math.abs(stroke.peakUs - peaks[i]) < 1));
});

test('short-clip time rebasing preserves real quaternions and source gap boundaries', () => {
  const measurements = [orientationRow(100_000_000, 10, 20, 30), orientationRow(100_300_000, 20, 30, 40)];
  const original = structuredClone(measurements);
  const recording = { gaps: [{ start_us: 99_900_000, end_us: 100_250_000 }, { start_us: 130_000_000, end_us: 131_000_000 }] };
  const clip = prepareDemoClip(recording, measurements, 100_000_000, DEMO_DURATION_US);
  assert.deepEqual(measurements, original);
  assert.deepEqual(clip.measurements.map(row => row.time_us), [0, 300_000]);
  for (let i = 0; i < measurements.length; i++) {
    for (const key of ['qx', 'qy', 'qz', 'qw', 'orientation_segment']) assert.equal(clip.measurements[i][key], original[i][key]);
  }
  assert.equal(clip.gaps.length, 1);
  assert.ok(isRecordingGap(clip.gaps, 0));
  assert.ok(!isRecordingGap(clip.gaps, 300_000));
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

