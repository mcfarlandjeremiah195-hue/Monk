// Christmas update: snow around you, a tree and a sign at spawn
export function setupXmas(THREE, scene, camera, map) {
  const N = 1500, pos = new Float32Array(N * 3), eye = new THREE.Vector3();
  for (let i = 0; i < pos.length; i++) pos[i] = Math.random() * 24;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const snow = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.06 }));
  snow.frustumCulled = false;
  let last = performance.now();
  snow.onBeforeRender = () => {
    const now = performance.now(), dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    for (let i = 1; i < pos.length; i += 3) pos[i] = (pos[i] - dt * 1.2 + 24) % 24;
    geo.attributes.position.needsUpdate = true;
    camera.getWorldPosition(eye);
    snow.position.set(eye.x - 12, eye.y - 8, eye.z - 12);
    snow.updateMatrixWorld();
  };
  scene.add(snow);

  const tree = new THREE.Group();
  const add = (g, color, x, y, z) => {
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color }));
    m.position.set(x, y, z);
    tree.add(m);
  };
  add(new THREE.CylinderGeometry(0.07, 0.07, 0.25), 0x6b3f1d, 0, 0.12, 0);
  [[0.45, 0.5], [0.35, 0.8], [0.25, 1.08]].forEach(([r, y]) => add(new THREE.ConeGeometry(r, 0.5, 12), 0x14703a, 0, y, 0));
  const colors = [0xff2b2b, 0xffd23f, 0x3fa9ff, 0xffffff];
  for (let i = 0; i < 24; i++) {
    const y = 0.35 + i * 0.038, r = 0.44 - i * 0.015, a = i * 2.4;
    add(new THREE.SphereGeometry(0.035, 8, 6), colors[i % 4], Math.cos(a) * r, y, Math.sin(a) * r);
  }
  add(new THREE.OctahedronGeometry(0.11), 0xffd700, 0, 1.45, 0);

  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#b3121d'; g.fillRect(0, 0, 512, 128);
  g.fillStyle = '#fff'; g.font = 'bold 48px sans-serif'; g.textAlign = 'center';
  g.fillText('MERRY CHRISTMAS', 256, 80);
  const sign = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c) }));
  sign.scale.set(1.2, 0.3, 1);
  sign.position.set(0, 1.85, 0);
  tree.add(sign);

  const wait = setInterval(() => {
    const s = map()?.spawn?.pos;
    if (!s) return;
    clearInterval(wait);
    tree.position.set(s.x + 1.2, s.y - 0.1, s.z - 1.2);
    scene.add(tree);
  }, 500);
}
