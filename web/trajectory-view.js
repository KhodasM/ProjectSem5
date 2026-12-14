import * as THREE from 'three';
import { MovingRacket } from './racket-motion.js';
import { makeTable } from './table-model.js';
import { createDemoTrajectory, trajectoryPoints } from './trajectory-math.js';

export class TrajectoryView {
  constructor(container, trajectory = createDemoTrajectory()) {
    this.container = container;
    this.trajectory = trajectory;
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-6, 6, 4, -4, 0.1, 60);
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(0, -1, 30);
    this.camera.lookAt(0, -1, 0);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    container.prepend(this.renderer.domElement);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb4c5bb, 2.4));
    const light = new THREE.DirectionalLight(0xffffff, 3);
    light.position.set(-4, 5, 10);
    this.scene.add(light);
    this.scene.add(makeTable());
    this.trailGeometry = new THREE.BufferGeometry();
    this.trailGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(181 * 3), 3).setUsage(THREE.DynamicDrawUsage));
    this.trail = new THREE.Line(this.trailGeometry, new THREE.LineBasicMaterial({ color: 0xc38327 }));
    // The preallocated buffer is populated as playback moves; it has no fixed bounds.
    this.trail.frustumCulled = false;
    this.scene.add(this.trail);
    this.anchor = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.64, 64), new THREE.MeshBasicMaterial({ color: 0x79b09b, transparent: true, opacity: 0.7 }));
    this.scene.add(this.anchor);
    this.motion = new MovingRacket();
    this.scene.add(this.motion);
    this.dirty = true;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  setTime(timeUs, windowStart, row, next, available) {
    const position = this.trajectory.positionAt(timeUs);
    this.anchor.position.set(position.x, position.y, -1.4);
    const trail = trajectoryPoints(this.trajectory.positionAt, Math.max(windowStart, timeUs - 1_100_000), timeUs);
    const attribute = this.trailGeometry.getAttribute('position');
    trail.forEach((point, i) => attribute.setXYZ(i, point.x, point.y, -1.5));
    attribute.needsUpdate = true;
    const angles = this.motion.setPose(position, row, next, timeUs, available);
    this.dirty = true;
    return { ...position, angles };
  }

  resize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    const halfHeight = Math.max(6.3, 3.55 / aspect);
    this.camera.left = -halfHeight * aspect;
    this.camera.right = halfHeight * aspect;
    this.camera.top = halfHeight;
    this.camera.bottom = -halfHeight;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  render() {
    if (!this.dirty) return;
    this.renderer.render(this.scene, this.camera);
    this.dirty = false;
  }

  dispose() {
    this.resizeObserver.disconnect();
    this.scene.traverse(object => {
      object.geometry?.dispose();
      const materials = object.material ? (Array.isArray(object.material) ? object.material : [object.material]) : [];
      materials.forEach(material => { material.map?.dispose(); material.dispose(); });
    });
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
