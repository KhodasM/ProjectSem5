import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { TIME_COLORS, niceDomain, axisTicks, axisCoordinate, gridSegments, curveSegments } from './plot-math.js';

const CHANNEL_COLORS = [0x16866c, 0x4b7fe0, 0xe99851];
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
function tickText(value) {
  if (Math.abs(value) < 1e-8) return '0';
  return value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}

export function makeLabel(text, size = 0.38, color = '#728578') {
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

export class Plot3D {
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
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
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

  addCurve(values, { color = CHANNEL_COLORS[0], gradient = false, segments, fractions } = {}) {
    const points = values.map(value => this.point(value));
    const { positions, indices } = curveSegments(points, segments);
    if (positions.length) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(positions);
      if (gradient) {
        const colors = TIME_COLORS.map(color => new THREE.Color(color));
        geometry.setColors(indices.flatMap(index => {
          const position = fractions[index] * (colors.length - 1);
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
      const line = new LineSegments2(geometry, material);
      this.scene.add(line);
      this.lines.push(line);
    }
    // Individual samples remain visible even when separated by a gap.
    this.scene.add(new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(points),
      new THREE.PointsMaterial({ color: gradient ? 0x78908b : color, size: 0.035, transparent: true, opacity: 0.5 }),
    ));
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
    this.markers.forEach(({ marker, points }) => {
      marker.visible = index >= 0;
      if (index >= 0) marker.position.copy(points[index]);
    });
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
    this.renderer.domElement.remove();
  }
}

