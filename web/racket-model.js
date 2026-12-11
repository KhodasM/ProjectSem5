import * as THREE from 'three';

// Sensor and model use the same local XYZ frame; the blade centre is the origin.
export function makeRacket({ showDirection = false } = {}) {
  const racket = new THREE.Group();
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
  body.add(new THREE.Mesh(handleGeometry, wood));
  for (const x of [-0.11, 0.11]) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.065, 1.22, 0.014), black);
    stripe.position.set(x, -1.64, 0.135);
    body.add(stripe);
  }
  if (showDirection) {
    // Keep an asymmetric direction mark on both faces so real yaw is visible.
    const paint = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    const arrow = new THREE.Shape();
    arrow.moveTo(-0.045, 0.18);
    arrow.lineTo(0.045, 0.18);
    arrow.lineTo(0.045, 0.68);
    arrow.lineTo(0.18, 0.68);
    arrow.lineTo(0, 0.94);
    arrow.lineTo(-0.18, 0.68);
    arrow.lineTo(-0.045, 0.68);
    arrow.closePath();
    for (const z of [-0.094, 0.094]) {
      const direction = new THREE.Mesh(new THREE.ShapeGeometry(arrow), paint);
      direction.position.z = z;
      racket.add(direction);
      const pivot = new THREE.Mesh(new THREE.RingGeometry(0.075, 0.115, 32), paint);
      pivot.position.z = z;
      racket.add(pivot);
    }
  }
  return racket;
}
