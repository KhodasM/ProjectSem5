// Synthetic XY in scene units, never integrated from acceleration or saved as measurements.
export const DEMO_DURATION_US = 18_000_000;
export const DEMO_SOURCE_START_US = 100_000_000;

function randomSource(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = Math.imul(state ^ state >>> 15, 1 | state);
    value ^= value + Math.imul(value ^ value >>> 7, 61 | value);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function smoothPath(nodes) {
  // Shared velocity and zero acceleration at each node give C2 continuity.
  const velocities = nodes.map((node, i) => [0, 1].map(axis => {
    if (!i || i === nodes.length - 1) return 0;
    const before = (node.p[axis] - nodes[i - 1].p[axis]) / (node.t - nodes[i - 1].t);
    const after = (nodes[i + 1].p[axis] - node.p[axis]) / (nodes[i + 1].t - node.t);
    if (before * after <= 0) return 0;
    return Math.sign(before) * Math.min(Math.abs(before), Math.abs(after));
  }));
  return time => {
    if (time <= nodes[0].t) return nodes[0].p;
    if (time >= nodes.at(-1).t) return nodes.at(-1).p;
    const index = nodes.findIndex((node, i) => i && time < node.t) - 1;
    const start = nodes[index];
    const end = nodes[index + 1];
    const dt = end.t - start.t;
    const u = (time - start.t) / dt;
    return start.p.map((p, axis) => {
      const v0 = velocities[index][axis] * dt;
      const v1 = velocities[index + 1][axis] * dt;
      const d = end.p[axis] - p - v0;
      const e = v1 - v0;
      return p + v0 * u + u ** 3 * ((10 * d - 4 * e) + u * ((-15 * d + 7 * e) + u * (6 * d - 3 * e)));
    });
  };
}

function swingTimes(samples, duration) {
  // Measured angular-speed bursts supply timing cues, not measured XY or stroke labels.
  const bins = Array.from({ length: Math.ceil(duration / 0.1) + 1 }, () => ({ speed: 0, t: 0 }));
  for (const row of samples) {
    const t = row.time_us / 1e6;
    if (t < 0 || t > duration || ![row.wx, row.wy, row.wz].every(Number.isFinite)) continue;
    const bin = bins[Math.floor(t / 0.1)];
    const speed = Math.hypot(row.wx, row.wy, row.wz);
    if (speed > bin.speed) { bin.speed = speed; bin.t = t; }
  }
  const candidates = bins.filter((bin, i) => bin.t > 1.1 && bin.t < duration - 1.3
    && bin.speed > 45 && bin.speed >= (bins[i - 1]?.speed || 0) && bin.speed >= (bins[i + 1]?.speed || 0));
  const selected = [];
  for (const bin of candidates.sort((a, b) => b.speed - a.speed)) {
    if (selected.every(other => Math.abs(bin.t - other.t) >= 2.0)) selected.push(bin);
    if (selected.length >= 7) break;
  }
  return selected.sort((a, b) => a.t - b.t).map(bin => bin.t);
}

export function createDemoTrajectory({ seed = 0x7a1c5e93, durationUs = DEMO_DURATION_US, samples = [] } = {}) {
  const duration = Math.max(0, durationUs / 1e6);
  const random = randomSource(seed);
  const between = (min, max) => min + random() * (max - min);
  const bodyNodes = [{ t: 0, p: [0, -5.3] }];
  for (let t = between(2.8, 4.2); t < duration - 1; t += between(3.1, 4.6)) {
    bodyNodes.push({ t, p: [between(-0.2, 0.2), between(-5.4, -5.2)] });
  }
  if (duration > 0) bodyNodes.push({ t: duration, p: [between(-0.14, 0.14), between(-5.4, -5.22)] });
  const bodyAt = smoothPath(bodyNodes);
  let peaks = swingTimes(samples, duration);
  if (!peaks.length) {
    peaks = [];
    for (let t = between(1.4, 2.0); t < duration - 1.3; t += between(2.1, 3.0)) peaks.push(t);
  }
  const strokes = peaks.map((peak, i) => {
    const side = random() < 0.48 ? -1 : 1;
    const width = between(0.35, 0.8);
    const reach = between(0.8, 1.25);
    const forward = between(0.18, 0.3);
    const windup = between(0.28, 0.47);
    const recovery = Math.min(between(0.85, 1.15), ((peaks[i + 1] ?? duration + 1) - peak) - 0.82);
    const start = peak - forward - windup;
    const end = Math.min(duration, peak + recovery);
    const nodes = [
      { t: start, p: [0, 0] },
      { t: peak - forward, p: [-side * width, -between(0.18, 0.36)] },
      { t: peak, p: [-side * width * between(0.05, 0.25), reach * 0.82] },
      { t: peak + between(0.14, 0.23), p: [side * width * between(0.3, 0.65), reach] },
      { t: peak + recovery * 0.72, p: [side * width * 0.12, between(0.06, 0.15)] },
      { t: end, p: [0, 0] },
    ];
    return { start, end, peak, side, path: smoothPath(nodes) };
  });
  const positionAt = timeUs => {
    const t = Math.max(0, Math.min(duration, timeUs / 1e6));
    const body = bodyAt(t);
    const stroke = strokes.find(item => t >= item.start && t <= item.end);
    const offset = stroke ? stroke.path(t) : [0, 0];
    return { x: body[0] + offset[0], y: body[1] + offset[1] };
  };
  return {
    kind: 'synthetic', seed: seed >>> 0, durationUs,
    strokes: strokes.map(({ start, end, peak, side }) => ({ startUs: start * 1e6, endUs: end * 1e6, peakUs: peak * 1e6, side })),
    positionAt,
  };
}

export function prepareDemoClip(recording, measurements, startUs, durationUs) {
  return {
    duration_us: durationUs,
    source_start_us: startUs,
    measurements: measurements.map(row => ({ ...row, time_us: row.time_us - startUs })),
    gaps: recording.gaps.filter(gap => gap.end_us >= startUs && gap.start_us <= startUs + durationUs)
      .map(gap => ({ ...gap, start_us: gap.start_us - startUs, end_us: gap.end_us - startUs })),
  };
}

const defaultDemo = createDemoTrajectory();
export const demoPositionAt = timeUs => defaultDemo.positionAt(timeUs);

export function trajectoryPoints(positionAt, startUs, endUs, count = 181) {
  return Array.from({ length: count }, (_, i) => {
    const timeUs = startUs + (endUs - startUs) * i / (count - 1);
    return { timeUs, ...positionAt(timeUs) };
  });
}
