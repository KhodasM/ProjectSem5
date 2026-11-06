export const TIME_COLORS = [0xea580c, 0xc026d3, 0x2563eb, 0x123aa0];

export function niceDomain(values, includeZero = false) {
  let min = Math.min(...values);
  let max = Math.max(...values);
  if (includeZero) { min = Math.min(0, min); max = Math.max(0, max); }
  const span = max - min || Math.max(Math.abs(max) * 0.2, 0.1);
  min -= span * 0.09;
  max += span * 0.09;
  const rawStep = (max - min) / 4;
  const power = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].find(value => value >= rawStep / power) * power;
  return [Math.floor(min / step) * step, Math.ceil(max / step) * step];
}

export function axisTicks(axis, endpointsOnly = false) {
  if (axis.categories) return axis.categories.map((_, index) => index);
  if (endpointsOnly) return [...axis.domain];
  const rawStep = (axis.domain[1] - axis.domain[0]) / 4;
  const power = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 1.5, 2, 2.5, 5, 10].find(value => value >= rawStep / power) * power;
  const ticks = [];
  for (let value = Math.ceil(axis.domain[0] / step) * step; value <= axis.domain[1] + step * 1e-6; value += step) {
    ticks.push(Math.abs(value) < step * 1e-8 ? 0 : value);
  }
  return ticks;
}

export function axisCoordinate(value, axis, length) {
  let fraction = (value - axis.domain[0]) / (axis.domain[1] - axis.domain[0]);
  if (axis.reverse) fraction = 1 - fraction;
  return (fraction - 0.5) * length;
}

export function gridSegments(axes, dimensions, ticks) {
  const [width, height, depth] = dimensions;
  const left = -width / 2, right = width / 2, bottom = -height / 2;
  const back = -depth / 2, front = depth / 2;
  const segments = [];
  for (const value of ticks[0]) {
    const x = axisCoordinate(value, axes[0], width);
    segments.push([x, bottom, back, x, bottom, front], [x, bottom, back, x, height / 2, back]);
  }
  for (const value of ticks[1]) {
    const y = axisCoordinate(value, axes[1], height);
    segments.push([left, y, back, right, y, back], [left, y, back, left, y, front]);
  }
  for (const value of ticks[2]) {
    const z = axisCoordinate(value, axes[2], depth);
    segments.push([left, bottom, z, right, bottom, z]);
  }
  return segments;
}
