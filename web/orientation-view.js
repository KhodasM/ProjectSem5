import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeLabel } from './app.js';
import { poseQuaternion } from './orientation-math.js';

const AXIS_COLORS = [0x16866c, 0x4b7fe0, 0xe99851];
const angleFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export class OrientationView {
  constructor(container) {
    this.container = container;
    this.inView = true;
    this.dirty = true;
    this.hasRendered = false;
    this.frameSize = 6.4;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-7, 7, 5, -5, 0.1, 80);
    this.camera.up.set(0, 0, 1);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.title = 'Вращение вида: левая кнопка · сдвиг: правая · масштаб: колесо';
    container.prepend(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.controls.dampingFactor = 0.09;
    this.controls.minZoom = 0.4;
    this.controls.maxZoom = 3;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xaebeb5, 2.4));
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.set(4, -4, 8);
    this.scene.add(light);
    const fill = new THREE.DirectionalLight(0xc5ddff, 1.2);
    fill.position.set(-5, 3, 2);
    this.scene.add(fill);
    this.makeFrame();
    this.racket = this.makeRacket();
  makeRacket() {
    const racket = new THREE.Group();
    // The blade centre is the rotation origin inside the fixed coordinate frame.
    const body = new THREE.Group();
    body.position.y = -0.25;
    racket.add(body);
    const wood = new THREE.MeshStandardMaterial({ color: 0xd4b28c, roughness: 0.76 });
    const red = new THREE.MeshStandardMaterial({ color: 0xb92636, roughness: 0.82 });
    const black = new THREE.MeshStandardMaterial({ color: 0x253b39, roughness: 0.88 });
    function head(radius, thickness, material, z) {
      const geometry = new THREE.CylinderGeometry(radius, radius, thickness, 96);
      geometry.rotateX(Math.PI / 2);
      geometry.scale(1, 1.12, 1);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(0, 0.25, z);
      body.add(mesh);
    }
    head(1.17, 0.12, wood, 0);
    head(1.145, 0.024, red, 0.075);
    head(1.145, 0.024, black, -0.075);

    const shape = new THREE.Shape();
    shape.moveTo(-0.16, -0.68);
    shape.lineTo(0.16, -0.68);
    shape.lineTo(0.25, -2.25);
    shape.quadraticCurveTo(0.25, -2.36, 0.13, -2.36);
    shape.lineTo(-0.13, -2.36);
    shape.quadraticCurveTo(-0.25, -2.36, -0.25, -2.25);
    shape.closePath();
    const handleGeometry = new THREE.ExtrudeGeometry(shape, {
      depth: 0.2, bevelEnabled: true, bevelSegments: 3, steps: 1, bevelSize: 0.035, bevelThickness: 0.03,
    });
    handleGeometry.translate(0, 0, -0.1);
    const handle = new THREE.Mesh(handleGeometry, wood);
    body.add(handle);
    for (const x of [-0.11, 0.11]) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.065, 1.22, 0.014), black);
      stripe.position.set(x, -1.64, 0.135);
      body.add(stripe);
    }
    return racket;
  }

    this.racket.visible = false;
    this.scene.add(this.racket);
    this.quaternion = new THREE.Quaternion();
    this.euler = new THREE.Euler(0, 0, 0, 'ZYX');
    this.readout = document.getElementById('value-orientation');
    this.empty = document.getElementById('orientation-empty');
    this.camera.position.set(7.2, -10, 7.2);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  makeFrame() {
    const half = this.frameSize / 2;
    // Leave the three edges meeting at the front upper corner open.
    const edges = new THREE.BufferGeometry();
    edges.setAttribute('position', new THREE.Float32BufferAttribute([
      -half, -half, -half, half, -half, -half,
      half, -half, -half, half, half, -half,
      half, half, -half, -half, half, -half,
      -half, half, -half, -half, -half, -half,
      -half, -half, -half, -half, -half, half,
      -half, half, -half, -half, half, half,
      half, half, -half, half, half, half,
      -half, -half, half, -half, half, half,
      -half, half, half, half, half, half,
    ], 3));
    // This frame belongs to the scene, independently of the rotating racket.
    this.scene.add(new THREE.LineSegments(edges, new THREE.LineBasicMaterial({
      color: 0xaabcb0, transparent: true, opacity: 0.85,
    })));

    const grid = [];
    for (let i = 1; i < 4; i++) {
      const value = -half + this.frameSize * i / 4;
      grid.push(
        -half, value, -half, half, value, -half,
        value, -half, -half, value, half, -half,
        -half, half, value, half, half, value,
        value, half, -half, value, half, half,
        -half, -half, value, -half, half, value,
        -half, value, -half, -half, value, half,
      );
    }
    const gridGeometry = new THREE.BufferGeometry();
    gridGeometry.setAttribute('position', new THREE.Float32BufferAttribute(grid, 3));
    this.scene.add(new THREE.LineSegments(gridGeometry, new THREE.LineBasicMaterial({
      color: 0xcfdad2, transparent: true, opacity: 0.5,
    })));

    const origin = new THREE.Vector3(-half, -half, -half);
    const labelPositions = [
      new THREE.Vector3(0, -half - 0.25, -half - 0.3),
      new THREE.Vector3(-half - 0.35, 0, -half - 0.2),
      new THREE.Vector3(-half - 0.3, -half, 0),
    ];
    for (let axis = 0; axis < 3; axis++) {
      const direction = new THREE.Vector3().setComponent(axis, 1);
      this.scene.add(new THREE.ArrowHelper(direction, origin, this.frameSize, AXIS_COLORS[axis], 0.16, 0.075));
      const label = makeLabel(['X', 'Y', 'Z'][axis], 0.3, `#${AXIS_COLORS[axis].toString(16).padStart(6, '0')}`);
      label.position.copy(labelPositions[axis]);
      this.scene.add(label);
    }
  }

  setTime(row, next, timeUs, available) {
    // In a gap, use the last sample before the playhead without interpolating.
    // If the loaded window has no such sample, retain the last displayed pose.
    const previous = row && row.time_us <= timeUs ? row : null;
    const quaternion = available
      ? poseQuaternion(row, next, timeUs, this.quaternion)
      : poseQuaternion(previous, null, timeUs, this.quaternion);
    if (quaternion) {
      this.racket.visible = true;
      this.racket.quaternion.copy(quaternion);
      this.euler.setFromQuaternion(quaternion, 'ZYX');
      const angles = [this.euler.x, this.euler.y, this.euler.z].map(value =>
        angleFormat.format(Math.abs(value) < THREE.MathUtils.degToRad(0.05) ? 0 : THREE.MathUtils.radToDeg(value)));
      this.readout.textContent = `Roll ${angles[0]}° · Pitch ${angles[1]}° · Yaw ${angles[2]}°`;
    } else if (!this.racket.visible) {
      this.readout.textContent = 'Roll — · Pitch — · Yaw —';
    }
    this.empty.hidden = this.racket.visible;
    this.dirty = true;
  }

  resize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.camera.updateMatrixWorld();
    let horizontal = 0;
    let vertical = 0;
    const half = this.frameSize / 2 + 0.45;
    for (const x of [-half, half]) for (const y of [-half, half]) for (const z of [-half, half]) {
      const corner = new THREE.Vector3(x, y, z).applyMatrix4(this.camera.matrixWorldInverse);
      horizontal = Math.max(horizontal, Math.abs(corner.x));
      vertical = Math.max(vertical, Math.abs(corner.y));
    }
    const aspect = width / height;
    const halfHeight = Math.max(vertical, horizontal / aspect) * 1.05;
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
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
