import test from 'node:test';
import assert from 'node:assert/strict';
import { axisTicks, axisCoordinate, gridSegments, niceDomain } from '../web/plot-math.js';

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
