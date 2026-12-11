import * as THREE from 'three';

export function makeTable() {
  const table = new THREE.Group();
  // Build in local XY, then put the playing ends at the top and bottom of the view.
  const width = 9.6;
  const depth = 5.34;
  const surfaceZ = -2;
  function panel(w, h, color, x, y, z, opacity = 1) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({
      color, transparent: opacity < 1, opacity,
    }));
    mesh.position.set(x, y, z);
    table.add(mesh);
  }
  panel(width + 0.4, depth + 0.4, 0x233d3b, 0.1, -0.13, surfaceZ - 0.06, 0.09);
  panel(width + 0.14, depth + 0.14, 0x164248, 0, 0, surfaceZ - 0.03);
  panel(width / 2, depth, 0x167780, -width / 4, 0, surfaceZ);
  panel(width / 2, depth, 0x197e86, width / 4, 0, surfaceZ);
  const line = 0.045;
  for (const y of [-depth / 2 + line / 2, depth / 2 - line / 2]) {
    panel(width, line, 0xf0f7f2, 0, y, surfaceZ + 0.01);
  }
  for (const x of [-width / 2 + line / 2, width / 2 - line / 2]) {
    panel(line, depth, 0xf0f7f2, x, 0, surfaceZ + 0.01);
  }
  // Doubles centre line and the net's tape and posts, seen from above.
  panel(width, 0.025, 0xe6f1ec, 0, 0, surfaceZ + 0.01);
  panel(0.12, depth + 0.3, 0x0c3f49, 0.09, -0.04, surfaceZ + 0.02, 0.5);
  panel(0.08, depth + 0.26, 0x244b50, 0, 0, -1.25);
  panel(0.025, depth + 0.26, 0xe3f0ee, -0.005, 0, -1.24);
  for (const y of [-depth / 2 - 0.12, depth / 2 + 0.12]) {
    panel(0.2, 0.14, 0x173e46, 0, y, -1.23);
  }
  table.rotation.z = Math.PI / 2;
  return table;
}
