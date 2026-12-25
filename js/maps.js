import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CollisionBuilder, surfFromName, SURF_ID } from './physics.js';
import { mulberry32, FONT } from './util.js';

const _v = new THREE.Vector3();
const _box = new THREE.Box3();

// Name of the glTF node a mesh came from (multi-material meshes are split into child meshes).
function nodeName(o) {
  let x = o;
  while (x && !(x.userData && x.userData.name)) x = x.parent;
  return x ? x.userData.name : o.name;
}

// Fit a plane to a flat screen mesh: centre, normal facing `toward`, right/up axes and size.
function screenPlane(mesh, toward) {
  mesh.updateWorldMatrix(true, false);
  const g = mesh.geometry, p = g.attributes.position, ix = g.index;
  const pts = [];
  for (let i = 0; i < p.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld));
  const n = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), tri = new THREE.Triangle();
  const triCount = ix ? ix.count / 3 : p.count / 3;
  let best = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = ix ? ix.getX(t * 3) : t * 3, i1 = ix ? ix.getX(t * 3 + 1) : t * 3 + 1, i2 = ix ? ix.getX(t * 3 + 2) : t * 3 + 2;
    tri.set(pts[i0], pts[i1], pts[i2]);
    const area = tri.getArea();
    if (area > best) {
      best = area;
      tri.getNormal(n);
    }
  }
  const centroid = new THREE.Vector3();
  for (const q of pts) centroid.add(q);
  centroid.divideScalar(pts.length);
  if (n.dot(a.subVectors(toward, centroid)) < 0) n.negate();
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), n);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(n, right).normalize();
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const q of pts) {
    b.subVectors(q, centroid);
    const x = b.dot(right), y = b.dot(up), z = b.dot(n);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    z1 = Math.max(z1, z);
  }
  const center = centroid.clone().addScaledVector(right, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2).addScaledVector(n, z1);
  return { center, normal: n, right, up, w: x1 - x0, h: y1 - y0 };
}

function toLambert(m, glow = false) {
  const l = new THREE.MeshLambertMaterial({
    name: m.name,
    map: m.map || null,
    color: m.color ? m.color.clone() : new THREE.Color(1, 1, 1),
    transparent: m.transparent,
    opacity: m.opacity,
    alphaTest: m.alphaTest || (m.transparent && m.map ? 0.4 : 0),
    side: m.side,
    vertexColors: false,
  });
  if (l.alphaTest > 0) l.transparent = false;
  if (m.emissive && m.emissiveMap) {
    l.emissive = m.emissive.clone();
    l.emissiveMap = m.emissiveMap;
  } else if (glow && m.emissive && m.emissive.getHex() !== 0) l.emissive = m.emissive.clone(); // neon signs
  return l;
}

// one merged mesh per material (draw calls = materials, not objects)
function mergeInto(group, buckets, glow = false) {
  for (const { mat, geos } of buckets.values()) {
    const g = mergeGeometries(geos, false);
    for (const x of geos) x.dispose();
    if (!g) continue;
    const mesh = new THREE.Mesh(g, toLambert(mat, glow));
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
}
function normalizeGeo(mesh) {
  let g = mesh.geometry.clone();
  g.applyMatrix4(mesh.matrixWorld);
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.index) {
    const n = g.attributes.position.count;
    const idx = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  g.morphAttributes = {};
  return g;
}

const KEY_RE = /^(_[0-9]|[a-z]|enter|delete|up|down|option_[123])(?:_1)?$/;
// GT's wardrobe parts (note GT's own "Wardobe" typo on the hat button)
function wardrobeButton(nn) {
  if (/^Wardr?obeHatButton/.test(nn)) return 'hat';
  if (/^WardrobeFaceButton/.test(nn)) return 'face';
  if (/^WardrobeBadgeButton/.test(nn)) return 'badge';
  if (/^WardrobeLeftButton/.test(nn)) return 'left';
  if (/^WardrobeRight/.test(nn)) return 'right';
  if (/^WardrobeItemButton/.test(nn)) return 'item';
  return null;
}
// separate, pressable copies of a part's meshes (world space)
function pressable(meshes, group) {
  return meshes.map((m) => {
    const mm = new THREE.Mesh(m.geometry, toLambert(m.material));
    m.matrixWorld.decompose(mm.position, mm.quaternion, mm.scale);
    group.add(mm);
    return mm;
  });
}

// ---------------------------------------------------------------------------------------------
// The user's converted Gorilla Tag forest (maps/gt-forest.glb, made by tools/export_forest.py).
// ---------------------------------------------------------------------------------------------
// cityUrl: GT's City (the cosmetics shopping centre), through the tunnel in the tree room's back wall. It's a
// separate, optional file (tools/export_forest.py ... "City Map"); without it that tunnel is a dead end.
export async function loadGTForest(url, onProgress, cityUrl = null) {
  const gltf = await new GLTFLoader().loadAsync(url, (e) => onProgress?.((e.total ? e.loaded / e.total : 0) * (cityUrl ? 0.4 : 1)));
  const root = gltf.scene;
  root.updateMatrixWorld(true);

  const meshes = [];
  root.traverse((o) => o.isMesh && meshes.push(o));
  let keyboard = null;
  for (const m of meshes) if (/^keyboard/.test(nodeName(m))) keyboard = keyboard || m;
  const kbCenter = new THREE.Vector3();
  if (keyboard) _box.setFromObject(keyboard).getCenter(kbCenter);
  const roomCenter = new THREE.Vector3(67.0, 12.2, -82.6);

  const coll = new CollisionBuilder();
  const buckets = new Map();
  const keys = [];
  const screens = [];
  const wbuttons = [];
  const heads = {};
  const cabinet = new THREE.Box3();
  const group = new THREE.Group();
  group.name = 'gt-forest';

  for (const m of meshes) {
    const nn = nodeName(m);
    const km = KEY_RE.exec(nn);
    const matName = m.material.name || '';
    const leaf = /leaves/i.test(matName);
    const isKey = km && keyboard && _box.setFromObject(m).getCenter(_v).distanceTo(kbCenter) < 1.0;
    if (isKey) {
      const kn = km[1];
      let k = keys.find((x) => x.name === kn);
      if (!k) keys.push((k = { name: kn, box: new THREE.Box3(), meshes: [] }));
      k.box.expandByObject(m);
      k.meshes.push(m);
      continue; // keys stay separate (they press down) and don't collide
    }
    const wb = wardrobeButton(nn);
    if (wb) {
      let b = wbuttons.find((x) => x.node === nn);
      if (!b) wbuttons.push((b = { node: nn, name: wb, box: new THREE.Box3(), meshes: [] }));
      b.box.expandByObject(m);
      b.meshes.push(m);
      continue; // wardrobe buttons press in too
    }
    if (/^wardrobe/i.test(nn)) cabinet.expandByObject(m);
    const hm = /^Head_Model_(Left|Center|Right|Top)/.exec(nn);
    if (hm) {
      const k = hm[1].toLowerCase();
      (heads[k] = heads[k] || new THREE.Box3()).expandByObject(m);
    }
    if (/^screen/i.test(matName)) {
      // screens in the tree room face its middle; others (the forest board) face away from their own frame
      const sc = _box.setFromObject(m).getCenter(new THREE.Vector3());
      let toward = roomCenter;
      if (sc.distanceTo(roomCenter) > 12) {
        const frame = new THREE.Vector3();
        let n = 0;
        for (const o of m.parent.children) if (o.isMesh && o !== m) {
          frame.add(_box.setFromObject(o).getCenter(_v));
          n++;
        }
        toward = n ? sc.clone().multiplyScalar(2).sub(frame.divideScalar(n)) : roomCenter;
      }
      screens.push({ owner: nn, ...screenPlane(m, toward) });
    }
    if (!leaf && !/lightsphere|head_model/i.test(nn)) coll.addMesh(m, surfFromName(matName + ' ' + nn));
    const mat = m.material;
    if (!buckets.has(mat.uuid)) buckets.set(mat.uuid, { mat, geos: [] });
    buckets.get(mat.uuid).geos.push(normalizeGeo(m));
  }

  const forestGroup = new THREE.Group();
  forestGroup.name = 'forest';
  group.add(forestGroup);
  mergeInto(forestGroup, buckets);

  let city = null;
  if (cityUrl) {
    try {
      const cg = await new GLTFLoader().loadAsync(cityUrl, (e) => onProgress?.(0.4 + (e.total ? e.loaded / e.total : 0) * 0.6));
      cg.scene.updateMatrixWorld(true);
      const cityGroup = new THREE.Group();
      cityGroup.name = 'city';
      // the tunnel from the tree room is drawn whenever you're around the stump; the two big halls (the
      // cosmetics room and the shopping centre) only once you're in the tunnel or inside them
      const tb = new Map(), hb = new Map(), seen = new Set(), box = new THREE.Box3();
      const tunnel = new THREE.Box3(), halls = [new THREE.Box3(), new THREE.Box3()];
      const displayHeads = []; // the shop's display heads (js/citycos.js puts hats on them, and copies them into the huts)
      const cms = [];
      cg.scene.traverse((o) => o.isMesh && cms.push(o));
      for (const m of cms) {
        _box.setFromObject(m);
        const tris = (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
        // the rip has some pieces twice (a textured copy and an atlas copy) - both drawn would flicker
        const key = tris + ':' + [..._box.min.toArray(), ..._box.max.toArray()].map((v) => v.toFixed(2)).join(',');
        if (seen.has(key)) continue;
        seen.add(key);
        box.union(_box);
        const nn = nodeName(m), matName = m.material.name || '';
        const isTunnel = /^cosmetics_room_entrance/i.test(nn);
        if (isTunnel) tunnel.union(_box);
        else if (/^cosmetics_room$/i.test(nn)) halls[0].union(_box);
        else if (/^shoppingcenter/i.test(nn)) halls[1].union(_box);
        if (!/leaves/i.test(matName)) coll.addMesh(m, surfFromName(matName + ' ' + nn));
        if (/^Head_Model/i.test(nn)) displayHeads.push({ name: nn, geo: normalizeGeo(m), material: toLambert(m.material, true) }); // one per material part
        const b = isTunnel ? tb : hb;
        if (!b.has(m.material.uuid)) b.set(m.material.uuid, { mat: m.material, geos: [] });
        b.get(m.material.uuid).geos.push(normalizeGeo(m));
      }
      const entrance = new THREE.Group(), hall = new THREE.Group();
      mergeInto(entrance, tb, true);
      mergeInto(hall, hb, true);
      cityGroup.add(entrance, hall);
      group.add(cityGroup);
      city = { group: cityGroup, entrance, hall, box, tunnel, halls: halls.filter((h) => !h.isEmpty()), displayHeads };
    } catch (e) {
      console.warn('GT City not loaded', e);
    }
  }
  // keys keep their own meshes, re-parented in world space
  const keyMat = new Map();
  for (const k of keys) {
    k.objs = k.meshes.map((m) => {
      const mm = new THREE.Mesh(m.geometry, keyMat.get(m.material.uuid) || keyMat.set(m.material.uuid, toLambert(m.material)).get(m.material.uuid));
      m.matrixWorld.decompose(mm.position, mm.quaternion, mm.scale);
      group.add(mm);
      return mm;
    });
    k.label = keyLabel(k.name);
    k.center = k.box.getCenter(new THREE.Vector3());
    delete k.meshes;
  }

  // wardrobe: items numbered left to right as you face it (it faces +Z, so left to right is +X)
  let wardrobe = null;
  if (wbuttons.length) {
    const items = wbuttons.filter((x) => x.name.startsWith('item')).sort((a, b) => a.box.min.x - b.box.min.x);
    items.forEach((b, i) => (b.name = 'item' + i));
    const buttons = wbuttons.map((b) => ({ name: b.name, box: b.box, center: b.box.getCenter(new THREE.Vector3()), objs: pressable(b.meshes, group) }));
    // GT's later wardrobes added a HOLD category for holdables: a fourth button in the category column, under
    // HAT / FACE / BADGE. All four are shrunk to the same size and spread evenly down the column so they fit
    // in the space the three used to take.
    const cat = ['hat', 'face', 'badge'].map((n) => buttons.find((x) => x.name === n));
    if (cat.every(Boolean)) {
      const hold = {
        name: 'hold',
        center: cat[0].center.clone(),
        objs: cat[0].objs.map((o) => {
          const c = new THREE.Mesh(o.geometry, o.material.clone());
          c.position.copy(o.position);
          c.quaternion.copy(o.quaternion);
          c.scale.copy(o.scale);
          group.add(c);
          return c;
        }),
      };
      const c0 = cat[0].center, dir = cat[2].center.clone().sub(c0);
      const s3 = dir.length() / 2; // centre-to-centre spacing of the original three
      dir.normalize();
      // the HAT button's extent along the column (from its real shape, it's a tilted block)
      let lo = Infinity, hi = -Infinity;
      for (const o of cat[0].objs) {
        o.updateMatrixWorld();
        const p = o.geometry.attributes.position;
        for (let i = 0; i < p.count; i++) {
          const d = _v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).sub(c0).dot(dir);
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
      }
      const h = hi - lo;
      // same top and bottom as before, four buttons, same gap-to-button ratio
      const k = (2 * s3 + h) / (h + 3 * s3), s4 = h * k * (s3 / h);
      const top = c0.clone().addScaledVector(dir, lo);
      [...cat, hold].forEach((btn, i) => {
        const oldC = btn.center.clone();
        const newC = top.clone().addScaledVector(dir, -lo * k + i * s4);
        for (const o of btn.objs) {
          o.position.sub(oldC).multiplyScalar(k).add(newC);
          o.scale.multiplyScalar(k);
          o.updateMatrixWorld();
        }
        btn.box = new THREE.Box3();
        for (const o of btn.objs) btn.box.expandByObject(o);
        btn.center = btn.box.getCenter(new THREE.Vector3());
      });
      buttons.push(hold);
    }
    wardrobe = {
      front: new THREE.Vector3(0, 0, 1),
      buttons,
      heads: Object.fromEntries(Object.entries(heads).map(([k, bx]) => [k, { center: bx.getCenter(new THREE.Vector3()), size: bx.getSize(new THREE.Vector3()) }])),
    };
  }

  const phys = coll.build();
  const byOwner = (re) => screens.find((s) => re.test(s.owner));
  return {
    id: 'gtforest',
    name: 'GT Forest',
    group,
    forestGroup,
    city,
    phys,
    spawn: { pos: new THREE.Vector3(67.0, 12.3, -82.4), yaw: -Math.PI / 2, radius: 0.6 },
    // leaving this zone (out a doorway or down the hole in the floor) joins a public lobby
    stump: { center: new THREE.Vector3(67.0, 0, -82.6), radius: 3.6, minY: 10.4, maxY: 16 },
    // the DEV button: a ~1.4 cm disc on the underside of the highest canopy platform, 6 cm in from its rim,
    // on the side facing away from the stump, wearing the platform's own wood texture
    secret: { pos: new THREE.Vector3(70.59, 20.671, -58.14), normal: new THREE.Vector3(0, -1, 0), material: 'Dark Brown Panel' },
    killY: -25,
    terminal: { screen: byOwner(/^monitor/), keys },
    wardrobe,
    boards: {
      scoreboard: byOwner(/^wallmonitorlong/),
      info: byOwner(/^wallmonitorforest/),
      rules: byOwner(/^board.002|^board$/),
      forest: byOwner(/^board_2/), // the leaderboard out in the forest, under the shelter
      cave: byOwner(/^wallmonitorcave/),
      canyon: byOwner(/^wallmonitorcanyon/),
      cosmetics: byOwner(/^wallmonitorcosmetics/),
    },
    sky: { top: 0x5fb4ef, bottom: 0xcfeaf2, fog: 0xbfe0e6, fogNear: 40, fogFar: 260 },
    sun: new THREE.Vector3(-40, 80, 30),
  };
}

function keyLabel(n) {
  if (n.startsWith('_')) return n.slice(1);
  if (n.startsWith('option_')) return 'OPT' + n.slice(7);
  return n.toUpperCase();
}

// ---------------------------------------------------------------------------------------------
// "Nos Woods": an original low-poly map built in code. Used when the GT map file isn't present
// (e.g. the public build), so anyone can play.
// ---------------------------------------------------------------------------------------------
class Batch {
  constructor(rng) {
    this.rng = rng;
    this.pos = [];
    this.nor = [];
    this.col = [];
  }
  add(geo, matrix, color, vary = 0.08) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.applyMatrix4(matrix);
    g.computeVertexNormals();
    const p = g.attributes.position.array, n = g.attributes.normal.array;
    const c = new THREE.Color(color);
    for (let i = 0; i < p.length; i += 9) {
      const k = 1 + (this.rng() - 0.5) * vary * 2;
      for (let j = 0; j < 3; j++) this.col.push(c.r * k, c.g * k, c.b * k);
    }
    for (let i = 0; i < p.length; i++) {
      this.pos.push(p[i]);
      this.nor.push(n[i]);
    }
    g.dispose();
  }
  mesh(material) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    const m = new THREE.Mesh(g, material);
    m.matrixAutoUpdate = false;
    return m;
  }
}

export function buildNosWoods() {
  const rng = mulberry32(20261009);
  const batch = new Batch(rng);
  const leafBatch = new Batch(rng);
  const coll = new CollisionBuilder();
  const M = new THREE.Matrix4();
  const Q = new THREE.Quaternion();
  const S = new THREE.Vector3(1, 1, 1);
  const P = new THREE.Vector3();
  const C_WOOD_DARK = 0x6e4a2c;
  const C = {
    grass: 0x5d9b3c, dirt: 0x7a5a3a, bark: 0x5b3d28, wood: 0xa8774c, cut: 0xd3a26b, plank: 0x8d5a34,
    leaf: [0x3f8f3a, 0x2f7a34, 0x58a845, 0x4c9a3f], rock: 0x8b9197, cliff: 0x77808a, moss: 0x4f7f39,
  };
  // solid piece: drawn + collides
  const solid = (geo, mat4, color, surf, vary) => {
    batch.add(geo, mat4, color, vary);
    coll.addGeometry(geo, mat4, surf);
  };
  const cyl = (a, b, r0, r1, seg, color, surf, draw = true) => {
    const d = _v.subVectors(b, a);
    const len = d.length();
    const g = new THREE.CylinderGeometry(r1, r0, len, seg);
    Q.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    P.addVectors(a, b).multiplyScalar(0.5);
    M.compose(P, Q, S);
    if (draw) solid(g, M, color, surf);
    else coll.addGeometry(g, M, surf);
    g.dispose();
  };
  const box = (center, size, rotY, color, surf, rotX = 0) => {
    const g = new THREE.BoxGeometry(size.x, size.y, size.z);
    Q.setFromEuler(new THREE.Euler(rotX, rotY, 0, 'YXZ'));
    M.compose(center, Q, S);
    solid(g, M, color, surf);
    g.dispose();
  };

  // ground
  {
    const g = new THREE.CircleGeometry(80, 48).rotateX(-Math.PI / 2);
    M.identity();
    solid(g, M, C.grass, SURF_ID.grass, 0.12);
    g.dispose();
  }
  // boundary cliffs
  const R = 38;
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    const h = 9 + rng() * 8, w = 8.5;
    const c = new THREE.Vector3(Math.cos(a) * (R + 2), h / 2 - 0.5, Math.sin(a) * (R + 2));
    const g = new THREE.BoxGeometry(4, h, w, 1, 2, 2);
    const pa = g.attributes.position;
    for (let k = 0; k < pa.count; k++) pa.setXYZ(k, pa.getX(k) + (rng() - 0.5) * 1.2, pa.getY(k) + (pa.getY(k) > 0 ? rng() * 2 : 0), pa.getZ(k) + (rng() - 0.5) * 0.8);
    Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a);
    M.compose(c, Q, S);
    solid(g, M, i % 3 ? C.cliff : C.rock, SURF_ID.stone, 0.15);
    g.dispose();
  }

  // the stump: a hollow, climbable tree stump with three doorways and the computer inside
  const SR = 4.6, ST = 0.6, SEG = 18, SH = 3.3;
  const doors = [0, 6, 12];
  const segLen = 2 * SR * Math.sin(Math.PI / SEG) + 0.12;
  for (let i = 0; i < SEG; i++) {
    const a = (i / SEG) * Math.PI * 2;
    const h = SH + (rng() - 0.5) * 0.7;
    const radial = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const at = (y, hh) => radial.clone().multiplyScalar(SR - ST / 2).setY(y + hh / 2);
    if (doors.includes(i)) {
      box(at(2.3, h - 2.3), new THREE.Vector3(ST, h - 2.3, segLen), -a, C.bark, SURF_ID.wood);
    } else {
      box(at(0, h), new THREE.Vector3(ST, h, segLen), -a, C.bark, SURF_ID.wood);
      // pale inner wood
      const inner = radial.clone().multiplyScalar(SR - ST - 0.01).setY(h / 2);
      batch.add(new THREE.BoxGeometry(0.02, h, segLen), M.compose(inner, Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a), S), C.wood, 0.05);
    }
    batch.add(new THREE.BoxGeometry(ST + 0.04, 0.05, segLen), M.compose(at(h, 0.05), Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -a), S), C.cut, 0.05);
  }
  {
    const g = new THREE.CylinderGeometry(SR - ST, SR - ST, 0.04, SEG).translate(0, 0.02, 0);
    batch.add(g, M.identity(), C.wood, 0.06);
  }

  // computer inside the stump (between doors 0 and 6), keys are real boxes you can poke
  const keys = [];
  const compA = (3 / SEG) * Math.PI * 2;
  const inward = new THREE.Vector3(-Math.cos(compA), 0, -Math.sin(compA));
  const wallPt = new THREE.Vector3(Math.cos(compA), 0, Math.sin(compA)).multiplyScalar(SR - ST);
  const rightV = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), inward).normalize();
  const deskTop = 0.62;
  const deskC = wallPt.clone().addScaledVector(inward, 0.45).setY(deskTop / 2);
  box(deskC, new THREE.Vector3(1.6, deskTop, 0.9), -compA + Math.PI / 2, C.plank, SURF_ID.wood);
  const keyGroup = new THREE.Group();
  const rows = ['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
  const keyGeo = new THREE.BoxGeometry(0.075, 0.03, 0.075);
  const keyTexCache = {};
  const keyMat = (label) => keyTexCache[label] || (keyTexCache[label] = new THREE.MeshLambertMaterial({ map: labelTexture(label) }));
  const yawK = Math.atan2(inward.x, inward.z);
  const addKey = (name, label, u, v, w = 1) => {
    const c = wallPt.clone().addScaledVector(inward, 0.25 + v * 0.085).addScaledVector(rightV, u * 0.085);
    c.y = deskTop + 0.015;
    const m = new THREE.Mesh(w === 1 ? keyGeo : new THREE.BoxGeometry(0.075 * w + 0.01 * (w - 1), 0.03, 0.075), keyMat(label));
    m.position.copy(c);
    m.rotation.y = yawK;
    keyGroup.add(m);
    m.updateMatrixWorld();
    keys.push({ name, label, box: new THREE.Box3().setFromObject(m), objs: [m], center: c.clone() });
  };
  rows.forEach((r, ri) => {
    for (let i = 0; i < r.length; i++) {
      const ch = r[i];
      addKey(/\d/.test(ch) ? '_' + ch : ch.toLowerCase(), ch, -4.5 + i + ri * 0.35, 1 + ri);
    }
  });
  addKey('option_1', 'OPT1', -4.5, 5.2, 1.5);
  addKey('option_2', 'OPT2', -2.6, 5.2, 1.5);
  addKey('option_3', 'OPT3', -0.7, 5.2, 1.5);
  addKey('up', '▲', 1.6, 5.2);
  addKey('down', '▼', 2.6, 5.2);
  addKey('delete', 'DEL', 6.0, 1, 1.6);
  addKey('enter', 'ENTER', 5.6, 3, 1.8);
  // monitor on the wall above the desk
  const screen = {
    center: wallPt.clone().addScaledVector(inward, 0.03).setY(1.35),
    normal: inward.clone(),
    right: rightV.clone(),
    up: new THREE.Vector3(0, 1, 0),
    w: 1.25,
    h: 0.8,
  };
  box(screen.center.clone().addScaledVector(inward, -0.02), new THREE.Vector3(1.4, 0.95, 0.04), -compA + Math.PI / 2, 0x2b2b30, SURF_ID.plastic);
  const wallBoard = (segIndex, y, w, h) => {
    const a = (segIndex / SEG) * Math.PI * 2;
    const n = new THREE.Vector3(-Math.cos(a), 0, -Math.sin(a));
    const c = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(SR - ST - 0.035).setY(y);
    box(c.clone().addScaledVector(n, -0.015), new THREE.Vector3(w + 0.12, h + 0.12, 0.04), -a + Math.PI / 2, 0x3a2a1e, SURF_ID.wood);
    return { center: c, normal: n, right: new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), n).normalize(), up: new THREE.Vector3(0, 1, 0), w, h };
  };
  const scoreboard = wallBoard(9, 1.5, 1.7, 1.15);
  const rules = wallBoard(15, 1.5, 1.5, 1.1);

  // wardrobe under the rules board: same layout as GT's (offsets measured from the GT map, relative to
  // the cabinet centre: x = to the right as you face it, y = up, z = out towards you)
  const wardrobe = (() => {
    const a = (15 / SEG) * Math.PI * 2;
    const n = new THREE.Vector3(-Math.cos(a), 0, -Math.sin(a));
    const right = new THREE.Vector3(n.z, 0, -n.x);
    const yaw = Math.atan2(n.x, n.z);
    const C = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(SR - ST - 0.31).setY(0.309);
    const at = (x, y, z) => C.clone().addScaledVector(right, x).addScaledVector(n, z).setY(C.y + y);
    box(C, new THREE.Vector3(0.787, 0.386, 0.583), yaw, C_WOOD_DARK, SURF_ID.wood);
    const buttonMat = new THREE.MeshLambertMaterial({ color: 0xd9d9d9 });
    const buttons = [];
    const addButton = (name, x, y, z, w, h, d) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), buttonMat);
      m.position.copy(at(x, y, z));
      m.rotation.y = yaw;
      keyGroup.add(m);
      m.updateMatrixWorld();
      const bx = new THREE.Box3().setFromObject(m);
      buttons.push({ name, box: bx, center: bx.getCenter(new THREE.Vector3()), objs: [m] });
    };
    // category column: HAT / FACE / BADGE / HOLD, four same-size buttons in the space GT's three use
    addButton('hat', -0.271, 0.142, 0.262, 0.069, 0.06, 0.07);
    addButton('face', -0.271, 0.053, 0.262, 0.069, 0.06, 0.07);
    addButton('badge', -0.271, -0.036, 0.262, 0.069, 0.06, 0.07);
    addButton('hold', -0.271, -0.125, 0.262, 0.069, 0.06, 0.07);
    addButton('left', -0.135, -0.059, 0.194, 0.071, 0.094, 0.097);
    addButton('item0', -0.034, -0.059, 0.195, 0.089, 0.117, 0.121);
    addButton('item1', 0.085, -0.059, 0.196, 0.089, 0.117, 0.121);
    addButton('item2', 0.201, -0.059, 0.197, 0.089, 0.117, 0.121);
    addButton('right', 0.324, -0.06, 0.199, 0.071, 0.094, 0.097);
    // little grey display heads
    const heads = {};
    const headMat = new THREE.MeshLambertMaterial({ color: 0xe8e8e8, flatShading: true });
    for (const [k, x, y, z] of [['left', -0.039, 0.052, 0.107], ['center', 0.083, 0.052, 0.102], ['right', 0.202, 0.052, 0.096], ['top', 0.081, 0.241, -0.106]]) {
      const hg = new THREE.Group();
      const skull = new THREE.Mesh(new THREE.IcosahedronGeometry(0.045, 1), headMat);
      skull.scale.set(0.95, 1.15, 1);
      const muzzle = new THREE.Mesh(new THREE.IcosahedronGeometry(0.026, 1), headMat);
      muzzle.position.set(0, -0.022, 0.03);
      hg.add(skull, muzzle);
      hg.position.copy(at(x, y, z));
      hg.rotation.y = yaw;
      keyGroup.add(hg);
      hg.updateMatrixWorld(true);
      const bx = new THREE.Box3().setFromObject(skull);
      heads[k] = { center: bx.getCenter(new THREE.Vector3()), size: new THREE.Vector3(0.085, 0.104, 0.092) };
    }
    return { front: n, buttons, heads };
  })();

  // trees
  const trees = [];
  const platforms = [];
  const free = (x, z, r) => trees.every((t) => Math.hypot(t.x - x, t.z - z) > t.r + r) && Math.hypot(x, z) > 9 && Math.hypot(x, z) < R - 4;
  for (let tries = 0; trees.length < 16 && tries < 500; tries++) {
    const a = rng() * Math.PI * 2, d = 10 + rng() * 24;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (free(x, z, 5)) trees.push({ x, z, r: 5 });
  }
  trees.forEach((t, ti) => {
    const H = 11 + rng() * 5, r = 0.7 + rng() * 0.35;
    cyl(new THREE.Vector3(t.x, -0.5, t.z), new THREE.Vector3(t.x, H, t.z), r * 1.15, r * 0.7, 10, C.bark, SURF_ID.wood);
    const nb = 3 + Math.floor(rng() * 3);
    for (let i = 0; i < nb; i++) {
      const a = rng() * Math.PI * 2;
      const y = 3 + (i / nb) * (H - 5) + rng() * 1.2;
      const len = 2.2 + rng() * 2;
      const dir = new THREE.Vector3(Math.cos(a), 0.25 + rng() * 0.35, Math.sin(a)).normalize();
      const a0 = new THREE.Vector3(t.x, y, t.z);
      const b0 = a0.clone().addScaledVector(dir, len + r);
      cyl(a0, b0, 0.26, 0.16, 7, C.bark, SURF_ID.wood);
      const lg = new THREE.IcosahedronGeometry(0.9 + rng() * 0.6, 1);
      leafBatch.add(lg, M.compose(b0, Q.identity(), S), C.leaf[i % 4], 0.12);
    }
    for (let i = 0; i < 5; i++) {
      const lg = new THREE.IcosahedronGeometry(2.4 + rng() * 1.4, 1);
      P.set(t.x + (rng() - 0.5) * 4, H + (rng() - 0.3) * 2, t.z + (rng() - 0.5) * 4);
      leafBatch.add(lg, M.compose(P, Q.identity(), S), C.leaf[(i + ti) % 4], 0.12);
    }
    if (ti % 3 === 0) {
      const py = 5 + rng() * 2.5;
      const rot = rng() * Math.PI;
      box(new THREE.Vector3(t.x, py, t.z), new THREE.Vector3(4, 0.22, 4), rot, C.plank, SURF_ID.wood);
      platforms.push({ x: t.x, y: py, z: t.z, rot });
    }
  });
  // logs + rocks + small stumps
  for (let i = 0; i < 6; i++) {
    const a = rng() * Math.PI * 2, d = 8 + rng() * 26, r = 0.4 + rng() * 0.2, len = 3.5 + rng() * 3;
    const x = Math.cos(a) * d, z = Math.sin(a) * d, ang = rng() * Math.PI;
    if (!free(x, z, 2)) continue;
    const dd = new THREE.Vector3(Math.cos(ang), 0, Math.sin(ang)).multiplyScalar(len / 2);
    cyl(new THREE.Vector3(x, r, z).sub(dd), new THREE.Vector3(x, r, z).add(dd), r, r, 9, C.bark, SURF_ID.wood);
  }
  for (let i = 0; i < 12; i++) {
    const a = rng() * Math.PI * 2, d = 7 + rng() * 28, r = 0.7 + rng() * 1.2;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (!free(x, z, r)) continue;
    const g = new THREE.IcosahedronGeometry(r, 1);
    M.compose(P.set(x, r * 0.35, z), Q.identity(), S.set(1, 0.8, 1));
    solid(g, M, i % 2 ? C.rock : C.moss, SURF_ID.stone, 0.12);
    S.set(1, 1, 1);
    g.dispose();
  }
  // grass tufts (visual only)
  for (let i = 0; i < 500; i++) {
    const a = rng() * Math.PI * 2, d = 5 + rng() * 32;
    const g = new THREE.ConeGeometry(0.05, 0.28 + rng() * 0.2, 3, 1, true);
    M.compose(P.set(Math.cos(a) * d, 0.12, Math.sin(a) * d), Q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rng() * 6), S);
    leafBatch.add(g, M, 0x6fb24a, 0.2);
    g.dispose();
  }

  const group = new THREE.Group();
  group.name = 'nos-woods';
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  group.add(batch.mesh(mat));
  group.add(leafBatch.mesh(mat));
  group.add(keyGroup);
  return {
    id: 'noswoods',
    name: 'Nos Woods',
    group,
    phys: coll.build(),
    spawn: { pos: new THREE.Vector3(-1.2, 0.95, 0), yaw: -Math.PI / 2, radius: 1.6 },
    stump: { center: new THREE.Vector3(0, 0, 0), radius: 4.7, minY: -1, maxY: 3.9 },
    secret: platforms[0] && {
      pos: new THREE.Vector3(1.75, 0, 1.6).applyAxisAngle(new THREE.Vector3(0, 1, 0), platforms[0].rot).add(new THREE.Vector3(platforms[0].x, platforms[0].y - 0.11, platforms[0].z)),
      normal: new THREE.Vector3(0, -1, 0),
      color: C.plank,
    },
    killY: -20,
    terminal: { screen, keys },
    wardrobe,
    boards: { scoreboard, rules },
    sky: { top: 0x6cbcf0, bottom: 0xd8f0e8, fog: 0xc5e3da, fogNear: 25, fogFar: 110 },
    sun: new THREE.Vector3(30, 60, 20),
  };
}

function labelTexture(label) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#e9e4d8';
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#2b2b2b';
  g.font = `700 ${label.length > 2 ? 16 : 34}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(label, 32, 34);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
