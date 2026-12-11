// Demo coordinates in arbitrary units. Replace this provider when measured XY arrives.
// Absolute recording time keeps position identical when seeking or changing windows.
export const DEMO_PERIOD_US = 8_000_000;

const READY = [-5.35, 0];
const BACKSWING = [-5.65, -0.85];
const FOLLOW_THROUGH = [-3.85, 0.3];

function bezier(points, fraction) {
  // Ease the change of direction at the backswing, follow-through and recovery.
  const t = fraction * fraction * (3 - 2 * fraction);
  const u = 1 - t;
  const weights = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3];
  return points[0].map((_, axis) => points.reduce((sum, point, i) => sum + point[axis] * weights[i], 0));
}

export function demoPositionAt(timeUs) {
  const cycle = ((timeUs % DEMO_PERIOD_US) + DEMO_PERIOD_US) % DEMO_PERIOD_US;
  const stroke = cycle / (DEMO_PERIOD_US / 2);
  const side = stroke < 1 ? 1 : -1;
  const phase = stroke % 1;
  let point;
  if (phase < 0.18) {
    point = bezier([READY, [-5.6, -0.15], [-5.75, -0.6], BACKSWING], phase / 0.18);
  } else if (phase < 0.32) {
    point = bezier([BACKSWING, [-5.2, -1], [-4.15, -0.55], FOLLOW_THROUGH], (phase - 0.18) / 0.14);
  } else if (phase < 0.72) {
    point = bezier([FOLLOW_THROUGH, [-4.3, 0.85], [-5.2, 0.55], READY], (phase - 0.32) / 0.4);
  } else {
    point = READY;
  }
  // The player is below the table: X is lateral, positive Y points towards the net.
  return { x: -side * point[1] || 0, y: point[0] };
}

export function trajectoryPoints(positionAt, startUs, endUs, count = 181) {
  return Array.from({ length: count }, (_, i) => {
    const timeUs = startUs + (endUs - startUs) * i / (count - 1);
    return { timeUs, ...positionAt(timeUs) };
  });
}
