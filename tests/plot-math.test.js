import test from 'node:test';
import assert from 'node:assert/strict';
import { axisTicks, axisCoordinate, gridSegments, niceDomain, sampleAtTime, curveSegments, isRecordingGap } from '../web/plot-math.js';

test('time ticks have useful intervals for both the new and old recording lengths', () => {
  assert.deepEqual(axisTicks({ domain: [0, 6] }), [0, 1.5, 3, 4.5, 6]);
  assert.deepEqual(axisTicks({ domain: [0, 60] }), [0, 15, 30, 45, 60]);
});

test('floor grid lines occupy exactly the same positions as time tick labels', () => {
  const axes = [{ domain: [0, 6] }, { domain: [-50, 50] }, { domain: [0, 2], categories: ['X', 'Y', 'Z'] }];
  const dimensions = [9.2, 4, 4.5];
  const ticks = axes.map(axis => axisTicks(axis));
  const segments = gridSegments(axes, dimensions, ticks);
  const floorTimeLines = segments.filter(s => s[0] === s[3] && s[1] === -2 && s[4] === -2 && s[2] === -2.25 && s[5] === 2.25);
  assert.deepEqual([...new Set(floorTimeLines.map(s => s[0]))], ticks[0].map(value => axisCoordinate(value, axes[0], 9.2)));
  const horizontalLines = segments.filter(s => s[0] === -4.6 && s[3] === 4.6 && s[2] === -2.25 && s[5] === -2.25);
  assert.deepEqual([...new Set(horizontalLines.map(s => s[1]))], ticks[1].map(value => axisCoordinate(value, axes[1], 4)));
});

test('reversed physical Y uses the same scale for data and labels', () => {
  const axis = { domain: [0.2, 0.8], reverse: true };
  assert.equal(axisCoordinate(0.2, axis, 6), 3);
  assert.equal(axisCoordinate(0.8, axis, 6), -3);
  assert.ok(Math.abs(axisCoordinate(0.5, axis, 6)) < 1e-12);
  assert.deepEqual(axisTicks(axis, true), [0.2, 0.8]);
});

test('constant signals still produce a finite, nonzero plot domain', () => {
  for (const value of [0, -1, 1.1]) {
    const domain = niceDomain([value, value]);
    assert.ok(domain[0] < value && domain[1] > value);
    assert.ok(Number.isFinite(axisCoordinate(value, { domain }, 5)));
  }
});

test('full MPU recording domains do not exceed the JavaScript argument limit', () => {
  const values = Array.from({ length: 220000 }, (_, i) => i - 100000);
  const domain = niceDomain(values);
  assert.ok(domain[0] <= -100000 && domain[1] >= 119999);
});

test('playback follows actual microseconds across uneven intervals and gaps', () => {
  const rows = [0, 2790, 5438, 31276047].map(time_us => ({ time_us }));
  assert.equal(sampleAtTime(rows, 2789), 0);
  assert.equal(sampleAtTime(rows, 2790), 1);
  assert.equal(sampleAtTime(rows, 30000000), 2);
  assert.equal(sampleAtTime(rows, 31276047), 3);
  assert.equal(sampleAtTime([], 0), -1);
});

test('display geometry does not connect through a source gap after reduction', () => {
  const points = [0, 1, 100, 101].map(x => ({ toArray: () => [x, 0, 0] }));
  const result = curveSegments(points, [0, 0, 7, 7]);
  assert.deepEqual(result.indices, [0, 1, 2, 3]);
  assert.deepEqual(result.positions, [0, 0, 0, 1, 0, 0, 100, 0, 0, 101, 0, 0]);
  assert.deepEqual(curveSegments([points[0]], [0]).positions, []);
});

test('only source gaps hide playback values, including after display reduction', () => {
  const gaps = [{ start_us: 1000000, end_us: 2000000 }, { start_us: 3000000, end_us: 4000000 }];
  assert.equal(isRecordingGap(gaps, 900000), false);
  assert.equal(isRecordingGap(gaps, 1003000), false);
  assert.equal(isRecordingGap(gaps, 1500000), true);
  assert.equal(isRecordingGap(gaps, 2000000), false);
  assert.equal(isRecordingGap(gaps, 2500000), false);
  assert.equal(isRecordingGap(gaps, 3500000), true);
  assert.equal(isRecordingGap([], 3500000), false);
});
