import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { TIME_COLORS, niceDomain, axisTicks, axisCoordinate, gridSegments } from './plot-math.js';

const CHANNEL_COLORS = [0x16866c, 0x4b7fe0, 0xe99851];
const POSITION_KEYS = ['position_x', 'position_y', 'position_z'];
const ACCELERATION_KEYS = ['acceleration_x', 'acceleration_y', 'acceleration_z'];
const ANGLE_KEYS = ['roll', 'pitch', 'yaw'];
const REQUIRED_KEYS = ['time_ms', ...POSITION_KEYS, ...ANGLE_KEYS, ...ACCELERATION_KEYS];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const number = (value, digits = 2) => value.toLocaleString('ru-RU', {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
});
const accelerationMagnitude = row => Math.hypot(...ACCELERATION_KEYS.map(key => row[key]));
const element = id => document.getElementById(id);

function tickText(value) {
  if (Math.abs(value) < 1e-8) return '0';
  return value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

function makeLabel(text, size = 0.38, color = '#728578') {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  context.font = '500 30px "Segoe UI", Arial, sans-serif';
  canvas.width = Math.ceil(context.measureText(text).width) + 16;
  canvas.height = 50;
  context.font = '500 30px "Segoe UI", Arial, sans-serif';
  context.fillStyle = color;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, canvas.width / 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
  sprite.scale.set(size * canvas.width / canvas.height, size, 1);
  sprite.renderOrder = 5;
  return sprite;
}

function makeMarker(color) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  context.beginPath();
  context.arc(32, 32, 21, 0, Math.PI * 2);
  context.fillStyle = '#ffffff';
  context.shadowColor = '#213b3240';
  context.shadowBlur = 5;
  context.fill();
  context.shadowBlur = 0;
  context.beginPath();
  context.arc(32, 32, 14, 0, Math.PI * 2);
  context.fillStyle = `#${new THREE.Color(color).getHexString()}`;
  context.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
  marker.scale.setScalar(0.38);
  marker.renderOrder = 10;
  return marker;
}

class Plot3D {
  constructor(container, axes, { equalScale = false, onSelect }) {
    this.container = container;
    this.axes = axes;
    this.markers = [];
    this.lines = [];
    this.pickTargets = [];
    this.dirty = true;
    this.inView = true;
    this.hasRendered = false;
    if (equalScale) {
      const spans = axes.map(axis => axis.domain[1] - axis.domain[0]);
      const scale = 8.4 / Math.max(...spans);
      this.dimensions = spans.map(span => span * scale);
    } else {
      this.dimensions = [9.2, 4.1, 4.5];
    }
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-7, 7, 4, -4, 0.1, 150);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.title = 'Вращение: левая кнопка · сдвиг: правая · масштаб: колесо · выбор точки: клик';
    container.append(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !reducedMotion;
    this.controls.dampingFactor = 0.09;
    this.controls.minZoom = 0.35;
    this.controls.maxZoom = 6;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.makeFrame();
    this.reset();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);

    const raycaster = new THREE.Raycaster();
    raycaster.params.Points.threshold = 0.16;
    let pointerStart;
    this.renderer.domElement.addEventListener('pointerdown', event => {
      pointerStart = [event.clientX, event.clientY];
    });
    this.renderer.domElement.addEventListener('pointerup', event => {
      if (event.button !== 0 || !pointerStart || Math.hypot(
        event.clientX - pointerStart[0], event.clientY - pointerStart[1],
      ) > 5) return;
      const bounds = this.renderer.domElement.getBoundingClientRect();
      const pointer = new THREE.Vector2(
        (event.clientX - bounds.left) / bounds.width * 2 - 1,
        -(event.clientY - bounds.top) / bounds.height * 2 + 1,
      );
      raycaster.setFromCamera(pointer, this.camera);
      const hit = raycaster.intersectObjects(this.pickTargets, false)[0];
      if (hit) onSelect(hit.index);
    });
  }

  scaled(axisIndex, value) {
    return axisCoordinate(value, this.axes[axisIndex], this.dimensions[axisIndex]);
  }

  point(values) {
    return new THREE.Vector3(...values.map((value, index) => this.scaled(index, value)));
  }

  makeFrame() {
    const [width, height, depth] = this.dimensions;
    const left = -width / 2;
    const right = width / 2;
    const bottom = -height / 2;
    const back = -depth / 2;
    const front = depth / 2;
    const ticks = this.axes.map((axis, index) => axisTicks(axis, index === 2 && depth < 3));
    const segments = gridSegments(this.axes, this.dimensions, ticks).flat();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
    this.scene.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
      color: 0xcfdad2, transparent: true, opacity: 0.58,
    })));

    const edges = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(left, bottom, front), new THREE.Vector3(right, bottom, front),
      new THREE.Vector3(left, bottom, front), new THREE.Vector3(left, height / 2, front),
      new THREE.Vector3(right, bottom, front), new THREE.Vector3(right, bottom, back),
    ]);
    this.scene.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x9dac9f })));

    if (this.axes[2].categories && this.axes[1].domain[0] <= 0 && this.axes[1].domain[1] >= 0) {
      const y = this.scaled(1, 0);
      const zeroPoints = ticks[2].flatMap(value => {
        const z = this.scaled(2, value);
        return [new THREE.Vector3(left, y, z), new THREE.Vector3(right, y, z)];
      });
      const zeroLines = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(zeroPoints),
        new THREE.LineDashedMaterial({ color: 0x8b9e93, dashSize: 0.12, gapSize: 0.09, transparent: true, opacity: 0.65 }),
      );
      zeroLines.computeLineDistances();
      this.scene.add(zeroLines);
    }

    this.axes.forEach((axis, axisIndex) => {
      ticks[axisIndex].forEach((value, index) => {
        const label = makeLabel(axis.categories ? axis.categories[index] : tickText(value), 0.38);
        const coordinate = this.scaled(axisIndex, value);
        if (axisIndex === 0) label.position.set(coordinate, bottom - 0.30, front + 0.15);
        if (axisIndex === 1) label.position.set(left - 0.43, coordinate, front + 0.09);
        if (axisIndex === 2) label.position.set(right + 0.35, bottom - 0.04, coordinate);
        this.scene.add(label);
      });
      const title = makeLabel(axis.label, 0.44, '#4d6555');
      if (axisIndex === 0) title.position.set(0, bottom - 0.78, front + 0.20);
      if (axisIndex === 1) title.position.set(left - 0.15, height / 2 + 0.43, front + 0.09);
      if (axisIndex === 2) title.position.set(right + 0.82, bottom - 0.20, -0.08);
      this.scene.add(title);
    });
  }

  addCurve(values, { color = CHANNEL_COLORS[0], gradient = false } = {}) {
    const points = values.map(value => this.point(value));
    const geometry = new LineGeometry();
    geometry.setPositions(points.flatMap(point => point.toArray()));
    if (gradient) {
      const colors = TIME_COLORS.map(color => new THREE.Color(color));
      geometry.setColors(points.flatMap((_, index) => {
        const position = index / Math.max(1, points.length - 1) * (colors.length - 1);
        const segment = Math.min(Math.floor(position), colors.length - 2);
        return colors[segment].clone().lerp(colors[segment + 1], position - segment).toArray();
      }));
    }
    const material = new LineMaterial({
      color: gradient ? 0xffffff : color,
      linewidth: gradient ? 2.5 : 1.8,
      vertexColors: gradient,
      transparent: !gradient,
      opacity: gradient ? 1 : 0.9,
    });
    const line = new Line2(geometry, material);
    this.scene.add(line);
    this.lines.push(line);
    const marker = makeMarker(gradient ? 0x273342 : color);
    this.scene.add(marker);
    this.markers.push({ marker, points });

    const picking = new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(points),
      new THREE.PointsMaterial({ size: 0.01, transparent: true, opacity: 0, depthWrite: false }),
    );
    this.scene.add(picking);
    this.pickTargets.push(picking);
    if (gradient) {
      for (const [point, endpointColor] of [
        [points[0], TIME_COLORS[0]],
        [points.at(-1), TIME_COLORS.at(-1)],
      ]) {
        const endpoint = makeMarker(endpointColor);
        endpoint.scale.setScalar(0.24);
        endpoint.position.copy(point);
        endpoint.renderOrder = 8;
        this.scene.add(endpoint);
      }
    }
    return marker;
  }

  setIndex(index) {
    this.markers.forEach(({ marker, points }) => marker.position.copy(points[index]));
    this.dirty = true;
  }

  resize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.lines.forEach(line => line.material.resolution.set(width, height));
    this.camera.updateMatrixWorld();
    let horizontal = 0;
    let vertical = 0;
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      const corner = new THREE.Vector3(
        x * (this.dimensions[0] / 2 + 1.0),
        y * (this.dimensions[1] / 2 + 0.8),
        z * (this.dimensions[2] / 2 + 0.6),
      ).applyMatrix4(this.camera.matrixWorldInverse);
      horizontal = Math.max(horizontal, Math.abs(corner.x));
      vertical = Math.max(vertical, Math.abs(corner.y));
    }
    const aspect = width / height;
    const halfHeight = Math.max(vertical, horizontal / aspect) * 1.02;
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  reset() {
    this.controls.reset();
    this.camera.position.set(11, 6.5, 13);
    this.camera.zoom = 1;
    this.controls.target.set(0, -0.1, 0);
    this.controls.update();
    this.resize();
  }

  render() {
    this.controls.update();
    if ((this.inView || !this.hasRendered) && this.dirty) {
      this.renderer.render(this.scene, this.camera);
      this.hasRendered = true;
      this.dirty = false;
    }
  }

  dispose() {
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.scene.traverse(object => {
      object.geometry?.dispose();
      const materials = object.material ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
      materials.forEach(material => { material.map?.dispose(); material.dispose(); });
    });
    this.renderer.dispose();
  }
}

async function main() {
  const response = await fetch('/api/measurements', { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'Сервер не вернул измерения.');
  const rows = payload.measurements;
  if (!Array.isArray(rows) || !rows.length) throw new Error('В базе нет измерений. Заполните её и обновите страницу.');
  if (rows.some((row, index) => REQUIRED_KEYS.some(key => !Number.isFinite(row[key])) || (
    index > 0 && row.time_ms <= rows[index - 1].time_ms
  ))) throw new Error('Проверьте данные: нужны числовые измерения и строго возрастающее время.');

  const firstTime = rows[0].time_ms;
  const lastTime = rows.at(-1).time_ms;
  const duration = (lastTime - firstTime) / 1000;
  const timeDigits = (payload.meta.sample_interval_ms ?? 100) < 100 ? 2 : 1;

  const plots = [];
  let playing = false;
  let selectedIndex = -1;
  let playhead = firstTime;
  const slider = element('time-slider');
  const playButton = element('play');
  const speedSelect = element('speed');
  slider.max = rows.length - 1;

  function setPlaying(value) {
    playing = value;
    playButton.setAttribute('aria-label', value ? 'Приостановить воспроизведение' : 'Начать воспроизведение');
    element('play-icon').setAttribute('d', value ? 'M7 5h4v14H7zm7 0h4v14h-4z' : 'm9 5 11 7-11 7z');
  }

  function setIndex(index) {
    if (index === selectedIndex) return;
    selectedIndex = index;
    const row = rows[index];
    plots.forEach(plot => plot.setIndex(index));
    slider.value = index;
    slider.style.setProperty('--progress', `${rows.length > 1 ? index / (rows.length - 1) * 100 : 0}%`);
    element('current-time').textContent = `${number((row.time_ms - firstTime) / 1000, timeDigits)} / ${number(duration, timeDigits)} с`;
    element('current-x').textContent = number(row.position_x, 2);
    element('current-y').textContent = number(row.position_y, 2);
    element('current-z').textContent = number(row.position_z, 2);
    element('current-acceleration').textContent = number(accelerationMagnitude(row), 2);
    const values = keys => keys.map(key => number(row[key], 2)).join(' / ');
    element('value-trajectory').textContent = `${values(POSITION_KEYS)} м`;
    element('value-position').textContent = `X / Y / Z: ${values(POSITION_KEYS)} м`;
    element('value-acceleration').textContent = `X / Y / Z: ${values(ACCELERATION_KEYS)} м/с²`;
    element('value-orientation').textContent = `${values(ANGLE_KEYS)} °`;
  }

  function seek(index) {
    setPlaying(false);
    playhead = rows[index].time_ms;
    setIndex(index);
  }

  function makePlot(id, axes, options = {}) {
    const plot = new Plot3D(element(`plot-${id}`), axes, { ...options, onSelect: seek });
    plots.push(plot);
    return plot;
  }
  const domain = keys => niceDomain(rows.flatMap(row => keys.map(key => row[key])));
  const trajectory = makePlot('trajectory', [
    { label: 'X, м', domain: domain(['position_x']) },
    { label: 'Z, м', domain: domain(['position_z']) },
    { label: 'Y, м', domain: domain(['position_y']), reverse: true },
  ], { equalScale: true });
  trajectory.addCurve(rows.map(row => [row.position_x, row.position_z, row.position_y]), { gradient: true });

  const timeDomain = [firstTime / 1000, Math.max(firstTime / 1000 + 0.1, Math.ceil(lastTime / 1000))];
  const channelAxis = { label: 'Канал', domain: [0, 2], categories: ['X', 'Y', 'Z'] };
  const position = makePlot('position', [
    { label: 'Время, с', domain: timeDomain },
    { label: 'Координата, м', domain: domain(POSITION_KEYS) },
    channelAxis,
  ]);
  POSITION_KEYS.forEach((key, channel) => position.addCurve(
    rows.map(row => [row.time_ms / 1000, row[key], channel]), { color: CHANNEL_COLORS[channel] },
  ));
  const acceleration = makePlot('acceleration', [
    { label: 'Время, с', domain: timeDomain },
    { label: 'a (без g), м/с²', domain: niceDomain(rows.flatMap(row => ACCELERATION_KEYS.map(key => row[key])), true) },
    channelAxis,
  ]);
  ACCELERATION_KEYS.forEach((key, channel) => acceleration.addCurve(
    rows.map(row => [row.time_ms / 1000, row[key], channel]), { color: CHANNEL_COLORS[channel] },
  ));
  const orientation = makePlot('orientation', [
    { label: 'Roll, °', domain: domain(['roll']) },
    { label: 'Pitch, °', domain: domain(['pitch']) },
    { label: 'Yaw, °', domain: domain(['yaw']) },
  ], { equalScale: true });
  orientation.addCurve(rows.map(row => [row.roll, row.pitch, row.yaw]), { gradient: true });

  const visibilityObserver = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      const plot = plots.find(item => item.container === entry.target);
      plot.inView = entry.isIntersecting;
      plot.dirty = true;
    });
  });
  plots.forEach(plot => visibilityObserver.observe(plot.container));
  seek(0);
  for (const id of ['play', 'time-slider', 'speed']) element(id).disabled = false;
  element('status').hidden = true;

  slider.addEventListener('input', () => seek(Number(slider.value)));
  playButton.addEventListener('click', () => {
    if (!playing && selectedIndex === rows.length - 1) seek(0);
    setPlaying(!playing);
  });

  let previous = performance.now();
  let animationFrame;
  function animate(now) {
    const delta = Math.min((now - previous) / 1000, 0.1);
    previous = now;
    if (playing) {
      playhead = Math.min(lastTime, playhead + delta * 1000 * Number(speedSelect.value));
      let low = 0;
      let high = rows.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (rows[middle].time_ms <= playhead) low = middle;
        else high = middle - 1;
      }
      setIndex(low);
      if (playhead >= lastTime) setPlaying(false);
    }
    plots.forEach(plot => plot.render());
    animationFrame = requestAnimationFrame(animate);
  }
  animationFrame = requestAnimationFrame(animate);
  addEventListener('pagehide', () => {
    cancelAnimationFrame(animationFrame);
    visibilityObserver.disconnect();
    plots.forEach(plot => plot.dispose());
  }, { once: true });
}

main().catch(error => {
  console.error(error);
  const status = element('status');
  status.hidden = false;
  status.classList.add('error');
  status.textContent = `Не удалось построить графики. ${error.message} Если браузер сообщает об ошибке WebGL, включите аппаратное ускорение и обновите страницу.`;
});
