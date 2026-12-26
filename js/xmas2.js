// presents, candy canes, lights and snowmen at the stump and City; treasure chests at the Canyons entrance
export function setupXmas2(THREE, scene, camera, map) {
  const mat = (color) => new THREE.MeshBasicMaterial({ color });
  const part = (g, geo, color, x, y, z) => { const m = new THREE.Mesh(geo, mat(color)); m.position.set(x, y, z); g.add(m); return m; };
  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
  const ball = (r) => new THREE.SphereGeometry(r, 8, 6);
  const present = (color) => { const g = new THREE.Group(); part(g, box(0.3, 0.24, 0.3), color, 0, 0.12, 0); part(g, box(0.31, 0.25, 0.06), 0xffd700, 0, 0.12, 0); part(g, box(0.06, 0.25, 0.31), 0xffd700, 0, 0.12, 0); return g; };
  const cane = () => { const g = new THREE.Group(); for (let i = 0; i < 9; i++) part(g, new THREE.CylinderGeometry(0.04, 0.04, 0.1), i % 2 ? 0xffffff : 0xd5121f, 0, 0.05 + i * 0.1, 0); part(g, ball(0.06), 0xd5121f, 0.08, 0.92, 0); return g; };
  const snowman = () => { const g = new THREE.Group(); [[0.28, 0.26], [0.2, 0.66], [0.14, 0.96]].forEach(([r, y]) => part(g, ball(r), 0xffffff, 0, y, 0)); part(g, new THREE.CylinderGeometry(0.1, 0.1, 0.18), 0x111111, 0, 1.14, 0); part(g, new THREE.ConeGeometry(0.03, 0.14), 0xff7a00, 0, 0.96, 0.18).rotation.x = Math.PI / 2; return g; };
  const tree = () => { const g = new THREE.Group(); [[0.7, 0.7], [0.55, 1.15], [0.4, 1.55]].forEach(([r, y]) => part(g, new THREE.ConeGeometry(r, 0.75, 12), 0x14703a, 0, y, 0)); part(g, new THREE.CylinderGeometry(0.1, 0.1, 0.4), 0x6b3f1d, 0, 0.2, 0); part(g, new THREE.OctahedronGeometry(0.16), 0xffd700, 0, 2.05, 0); for (let i = 0; i < 30; i++) { const r = 0.68 - i * 0.018, a = i * 2.4; part(g, ball(0.045), [0xff2b2b, 0xffd23f, 0x3fa9ff][i % 3], Math.cos(a) * r, 0.45 + i * 0.044, Math.sin(a) * r); } return g; };
  const lights = (x, y, z, r) => { for (let i = 0; i < 36; i++) { const a = (i / 36) * Math.PI * 2; part(scene, ball(0.045), [0xff2b2b, 0x2bff5a, 0x3fa9ff, 0xffd23f][i % 4], x + Math.cos(a) * r, y + Math.sin(i * 1.3) * 0.08, z + Math.sin(a) * r); } };
  const chests = [];
  const chest = () => { const g = new THREE.Group(); part(g, box(0.55, 0.3, 0.38), 0x7a4a1c, 0, 0.15, 0); part(g, box(0.57, 0.05, 0.4), 0xd9a520, 0, 0.29, 0); const lid = new THREE.Group(); lid.position.set(0, 0.31, -0.19); part(lid, box(0.55, 0.12, 0.38), 0x93591f, 0, 0.06, 0.19); part(lid, box(0.08, 0.1, 0.03), 0xffd700, 0, 0.02, 0.39); g.add(lid); const loot = new THREE.Group(); for (let i = 0; i < 7; i++) part(loot, new THREE.OctahedronGeometry(0.06), i % 2 ? 0x55e0ff : 0xffd700, -0.18 + i * 0.06, 0.34, (i % 3) * 0.07 - 0.07); loot.visible = false; g.add(loot); chests.push({ g, lid, loot }); return g; };

  const ray = new THREE.Raycaster();
  const place = (obj, x, y, z) => {
    ray.set(new THREE.Vector3(x, y + 0.6, z), new THREE.Vector3(0, -1, 0));
    ray.far = 5;
    ray.camera = camera;
    const hit = ray.intersectObjects(scene.children, true).find((h) => h.object.isMesh);
    obj.position.set(x, hit ? hit.point.y : y - 1.2, z);
    scene.add(obj);
  };

  const wait = setInterval(() => {
    const s = map()?.spawn?.pos;
    if (!s) return;
    clearInterval(wait);
    // stump
    [[-1.2, 0.8, 0xd5121f], [-0.8, 1.2, 0x1f6fd5], [1.3, 0.7, 0x2e9e4f]].forEach(([x, z, c]) => place(present(c), s.x + x, s.y, s.z + z));
    place(cane(), s.x + 1.5, s.y, s.z); place(cane(), s.x - 1.5, s.y, s.z - 0.3);
    place(snowman(), s.x - 1.1, s.y, s.z - 1.3);
    lights(s.x, s.y + 1.7, s.z, 1.9);
    // City, by the shop
    const cx = 47, cy = 16.4, cz = -110;
    place(tree(), cx, cy, cz);
    [[1, 0.3, 0xd5121f], [-0.9, 0.5, 0x1f6fd5], [0.2, 1.1, 0x8a2bd5], [-0.4, -1, 0x2e9e4f]].forEach(([x, z, c]) => place(present(c), cx + x, cy, cz + z));
    place(snowman(), cx + 2, cy, cz - 1); place(cane(), cx - 1.8, cy, cz); place(cane(), cx + 1.8, cy, cz + 1);
    lights(cx, cy + 2.2, cz, 3);
    // chest area at the Canyons entrance
    [[0, 0], [0.9, -0.5], [-0.9, 0.5], [0.5, 0.9], [-0.5, -0.9]].forEach(([x, z]) => place(chest(), 81.4 + x, 13.1, -97.3 + z));
    lights(81.4, 14.6, -97.3, 1.6);
    // a chest opens when you walk up to it
    const eye = new THREE.Vector3();
    setInterval(() => {
      camera.getWorldPosition(eye);
      for (const c of chests) {
        const near = eye.distanceTo(c.g.position) < 1.6;
        c.lid.rotation.x = near ? -1.9 : 0;
        c.loot.visible = near;
      }
    }, 150);
  }, 1000);
}
