import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeHit } from './physics.js';
import { GT_CITY, loadGTCity } from './gtcos.js';

// Gorilla Tag's permanent City cosmetics on display where City sells them (each item's place is the Gorilla Tag
// wiki's "location"; js/gtcos.js lists them). This City is GT's original one, a hall of themed totes (huts) next
// to the Nice Gorilla Store:
//   Nice Gorilla Store: the Early Access originals on the 12 heads under the Early Access sign; the other store
//     hats on display heads on the stepped stands; the Golden Head alone on the third floor; the merch (tees,
//     caps, flag) on the front stand; pins, bowtie and scarves stood up along the wall shelf by the checkout (each
//     badge had its own display there; the checkout counter itself stays clear)
//   totes, each item on a display head on the tote's shelf: Piercings, Eyepatch, Sunglasses, Goggles, Medical,
//     Eyebrows, Halloween, Fruit; the Balloon Tote's balloons float on strings over its shelf
// The rip lost the Fruit and Balloon totes' signs, so those two are the unnamed huts picked for them below.
// Files: models/gt/citycos/ (made from the user's pack; kept out of anything published).

const HALL = new THREE.Vector3(44, 0, -106); // middle of the cosmetics hall: tote displays face it

// shelves/tables/stands in the City rip: [x0, x1, z0, z1, top]; `n` items each, in js/gtcos.js order, facing
// `face` (the middle of their tote, where you'd stand - or the store floor)
const STORE_FLOOR = [58, -115];
const SHELVES = {
  store: [{ box: [60.27, 64.46, -130.01, -124.59, 16.88], n: 4, face: STORE_FLOOR }, { box: [65.41, 69.6, -126.86, -121.44, 16.88], n: 4, face: STORE_FLOOR }], // Stand_2 / Stand_3, top step
  piercings: [{ box: [44.13, 46.64, -97.29, -95.49, 26.37], n: 4, face: [45.62, -97.35] }],
  eyepatch: [{ box: [39.33, 40.99, -100.11, -98.81, 26.37], n: 3, face: [40.47, -100.39] }],
  sunglasses: [{ box: [28.85, 30.34, -107.9, -105.87, 15.22], n: 4, face: [31.88, -105.58] }],
  goggles: [{ box: [44.24, 45.33, -105.49, -104.37, 26.17], n: 1, face: [44.28, -104.06] }],
  // forehead mirror, surgical mask
  medical: [{ box: [52.14, 53.28, -101.4, -100.26, 26.18], n: 1, face: [52.96, -100.1] }, { box: [51.15, 52.29, -100.48, -99.35, 26.18], n: 1, face: [52.96, -100.1] }],
  eyebrows: [{ box: [51.34, 52.34, -96.4, -95.75, 16.56], n: 1, face: [51.58, -94.8] }],
  halloween: [{ box: [56.11, 57.41, -100.16, -98.39, 31.14], n: 2, face: [55.71, -99.56] }, { box: [54.34, 55.45, -99.04, -98.05, 31.12], n: 1, face: [55.71, -99.56] }],
  // unnamed hut (hut__6_) picked for the Fruit Tote: its shelf holds two heads, the coconut goes on its table
  fruit: [{ box: [47.04, 48.04, -103.28, -102.18, 16.67], n: 2, face: [48.54, -101.9] }, { box: [48.27, 49.26, -101.46, -100.56, 16.46], n: 1, face: [48.54, -102.5] }],
};
// unnamed hut (hut__7_) picked for the Balloon Tote
const BALLOON_SHELF = [44.04, 45.05, -105.13, -104.03, 16.62], BALLOON_FACE = [45.5, -103.7];
// the wall shelf next to the checkout (shelves__2_), middle tier: the badges stand up along it facing into the store
const BADGE_SHELF = [63.92, 66.92, -115.68, -111.49, 17.52], STORE_MIDDLE = [61.5, -116.5];
const MERCH = [59.52, 64.94, -122.43, -118.24, 16.88]; // Stand_1, top step
const THIRD_FLOOR = new THREE.Vector3(58, 23.62, -120); // the Golden Head, on a plinth
// the Early Access shelf: 5 heads on top, 7 below; the originals City still sells
const EARLY_ACCESS_HEADS = { sunhat: 0, tophat: 1, cowboyhat: 2, fez: 3, cloche: 4, sunglasses: 8 };

const _v = new THREE.Vector3(), _w = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const yawOf = (dir) => Math.atan2(dir.x, dir.z); // rotation about Y that turns +Z to face dir
const faceHall = (p) => yawOf(_w.subVectors(HALL, p).setY(0));

// a display head's base (bottom centre) and the way its face points, from its world-space geometry
function headInfo(geo) {
  geo.computeBoundingBox();
  const b = geo.boundingBox, c = b.getCenter(new THREE.Vector3());
  const p = geo.attributes.position, h = b.max.y - b.min.y, d = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < b.min.y + h * 0.6) d.add(_v.set(p.getX(i) - c.x, 0, p.getZ(i) - c.z)); // the muzzle sticks out front
  }
  return { base: new THREE.Vector3(c.x, b.min.y, c.z), facing: d.lengthSq() > 1e-8 ? d.normalize() : new THREE.Vector3(0, 0, 1), height: h };
}

export async function addCityCosmetics(city, phys) {
  const lib = await loadGTCity();
  if (!lib) return null;
  const items = lib.items;
  const byWhere = {};
  for (const c of GT_CITY) (byWhere[c.where] = byWhere[c.where] || []).push(c.node);

  // everything gets baked into world space and merged per material: a handful of draw calls for 56 items
  const buckets = new Map();
  const add = (geo, mat) => {
    if (geo.index) geo = geo.toNonIndexed(); // merging needs them all alike
    if (!geo.attributes.normal) geo.computeVertexNormals();
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv'].includes(k)) geo.deleteAttribute(k);
    if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
    if (!buckets.has(mat)) buckets.set(mat, []);
    buckets.get(mat).push(geo);
  };
  const put = (obj, pos, yaw) => {
    const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(1, 1, 1));
    obj.traverse((o) => o.isMesh && add(o.geometry.clone().applyMatrix4(o.matrixWorld).applyMatrix4(m), o.material));
  };
  // how high the surface really is under (x, z), close to the expected top
  const hit = makeHit();
  const surfaceY = (x, z, top) => {
    const d = phys.ray(_v.set(x, top + 0.25, z), _w.set(0, -1, 0), 0.6, hit);
    return isFinite(d) ? top + 0.25 - d - 0.01 : top;
  };
  // an item sat on a surface: its lowest point on the top, centred on the spot
  const lay = (id, spot, top, yaw) => {
    const it = items[id];
    if (!it) return;
    const b = new THREE.Box3().setFromObject(it), c = b.getCenter(new THREE.Vector3());
    const off = c.setY(0).applyAxisAngle(UP, yaw);
    put(it, new THREE.Vector3(spot.x - off.x, surfaceY(spot.x, spot.z, top) - b.min.y + 0.003, spot.z - off.z), yaw);
  };

  // n spots in a row along a shelf/counter top. The rip's shelves sit at all angles, so their boxes are bigger than
  // they are: probe where the top really is, find which way it runs, and space the spots along it (facing out
  // the side towards the hall)
  const spotsOn = (box, n, margin = 0.24, face = [HALL.x, HALL.z]) => {
    const [x0, x1, z0, z1, top] = box, pts = [], N = 18;
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const x = x0 - 0.2 + ((x1 - x0 + 0.4) * i) / N, z = z0 - 0.2 + ((z1 - z0 + 0.4) * j) / N;
      const d = phys.ray(_v.set(x, top + 0.25, z), _w.set(0, -1, 0), 0.6, hit);
      if (isFinite(d) && Math.abs(top + 0.25 - d - top) < 0.05) pts.push([x, z]);
    }
    if (pts.length < 3) pts.push([(x0 + x1) / 2, (z0 + z1) / 2], [x0, z0], [x1, z1]);
    let cx = 0, cz = 0;
    for (const [x, z] of pts) {
      cx += x / pts.length;
      cz += z / pts.length;
    }
    let sxx = 0, sxz = 0, szz = 0;
    for (const [x, z] of pts) {
      sxx += (x - cx) ** 2;
      sxz += (x - cx) * (z - cz);
      szz += (z - cz) ** 2;
    }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz), ax = Math.cos(ang), az = Math.sin(ang);
    let t0 = Infinity, t1 = -Infinity;
    for (const [x, z] of pts) {
      const t = (x - cx) * ax + (z - cz) * az;
      t0 = Math.min(t0, t);
      t1 = Math.max(t1, t);
    }
    t0 = Math.min(t0 + margin, 0);
    t1 = Math.max(t1 - margin, 0);
    // out the side that faces `face`
    let nx = -az, nz = ax;
    if ((face[0] - cx) * nx + (face[1] - cz) * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const yaw = Math.atan2(nx, nz);
    const out = [];
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? (t0 + t1) / 2 : t0 + ((t1 - t0) * i) / (n - 1);
      const p = new THREE.Vector3(cx + ax * t, 0, cz + az * t);
      p.y = surfaceY(p.x, p.z, top);
      out.push({ p, yaw });
    }
    return out;
  };

  // the store's display heads (from the map; each comes in a few parts, one per material) + a copy of one,
  // facing +Z with its base at the origin, for the totes
  const byName = new Map();
  for (const p of city.displayHeads || []) {
    if (!byName.has(p.name)) byName.set(p.name, []);
    byName.get(p.name).push(p);
  }
  const heads = [...byName.values()].map((parts) => {
    const all = mergeGeometries(parts.map((p) => (p.geo.index ? p.geo.toNonIndexed() : p.geo.clone())), false);
    const info = headInfo(all);
    all.dispose();
    return { ...info, parts };
  });
  let headParts = null;
  if (heads.length) {
    const h0 = heads[0], to = new THREE.Matrix4().makeRotationY(-yawOf(h0.facing)).multiply(new THREE.Matrix4().makeTranslation(-h0.base.x, -h0.base.y, -h0.base.z));
    headParts = h0.parts.map((p) => ({ geo: p.geo.clone().applyMatrix4(to), material: p.material }));
  }
  city.headParts = headParts; // (js/trusted.js shows the VIP hat on one too)
  const headAt = (pos, yaw) => {
    if (!headParts) return;
    const m = new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(1, 1, 1));
    for (const p of headParts) add(p.geo.clone().applyMatrix4(m), p.material);
  };
  // an item on a display head on a shelf spot
  const onHead = (id, { p, yaw }) => {
    headAt(p, yaw);
    if (items[id]) put(items[id], p, yaw);
  };

  // Early Access shelf: the store's own heads, top row then bottom row
  const shelf = heads.slice().sort((a, b) => b.base.y - a.base.y || b.base.z - a.base.z);
  for (const [id, i] of Object.entries(EARLY_ACCESS_HEADS)) if (shelf[i] && items[id]) put(items[id], shelf[i].base, yawOf(shelf[i].facing));
  // shelves of display heads: the store stands and the totes
  for (const [where, list] of Object.entries(SHELVES)) {
    const ids = [...(byWhere[where] || [])];
    for (const s of list) for (const spot of spotsOn(s.box, s.n, 0.24, s.face)) if (ids.length) onHead(ids.shift(), spot);
  }
  // the Golden Head, on its own on the third floor, on a plinth
  if (items.goldenhead) {
    const plinth = new THREE.BoxGeometry(0.5, 0.9, 0.5).translate(THIRD_FLOOR.x, THIRD_FLOOR.y + 0.45, THIRD_FLOOR.z);
    add(plinth, PLINTH);
    onHead('goldenhead', { p: THIRD_FLOOR.clone().setY(THIRD_FLOOR.y + 0.9), yaw: faceHall(THIRD_FLOOR) });
  }
  // badges: pins, bowtie, scarves stood up in a row along the shelf, facing into the store
  const badges = byWhere.badges || [];
  spotsOn(BADGE_SHELF, badges.length, 0.18, STORE_MIDDLE).forEach(({ p, yaw }, i) => lay(badges[i], p, BADGE_SHELF[4], yaw));
  // the merch stand: tees and the flag stand on it, the caps on display heads
  const merch = byWhere.merch || [];
  spotsOn(MERCH, merch.length, 0.3, STORE_FLOOR).forEach((spot, i) => {
    const id = merch[i];
    if (/^TruckerHat/.test(id)) onHead(id, spot);
    else lay(id, spot.p, MERCH[4], spot.yaw);
  });
  // Balloon Tote: the balloons float over its shelf, tied down by their strings
  const balloons = byWhere.balloons || [];
  const strings = [];
  spotsOn(BALLOON_SHELF, balloons.length, 0.15, BALLOON_FACE).forEach(({ p, yaw }, i) => {
    const it = items[balloons[i]];
    if (!it) return;
    const b = new THREE.Box3().setFromObject(it), c = b.getCenter(new THREE.Vector3());
    const at = p.clone().add(_v.set(0, 0.72 + (i % 2) * 0.2, 0));
    put(it, at.clone().sub(c.applyAxisAngle(UP, yaw)), yaw);
    strings.push(p.clone(), at.clone().setY(at.y + b.min.y - c.y + 0.01));
  });

  const group = new THREE.Group();
  group.name = 'city-cosmetics';
  for (const [mat, geos] of buckets) {
    const g = mergeGeometries(geos, false);
    for (const x of geos) x.dispose();
    if (!g) continue;
    const mesh = new THREE.Mesh(g, mat);
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  if (strings.length) group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(strings), STRING));
  city.hall.add(group); // drawn with the halls (only when you're in or near them)
  city.cosmetics = group;
  return group;
}
const PLINTH = new THREE.MeshLambertMaterial({ color: 0xe9e6dd });
const STRING = new THREE.LineBasicMaterial({ color: 0xf2f2f2 });
