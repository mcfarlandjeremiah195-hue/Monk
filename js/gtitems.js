// GT's own cosmetics - every one of them, from the rip (tools/gt-cosmetics.mjs -> models/gt/cos/, kept local) - worn
// the way GT wears them: an item's "functional" parts hang off GT's rig (js/gorilla.js with GT's player model,
// tools/gt-player.mjs) at the bone + offset its CosmeticSO gives, and skinned parts (shirts, pants, mittens) are bound
// to the wearer's own bones by name. Holdables (back / chest / forearm items) sit in their stow slot.
// Outfits are GT's slots (CosmeticsController.CosmeticSlots) -> item ids (GT's PlayFab ids, e.g. LHANQ).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LOOKS, loadLookAssets } from './repaint.js';
import { newHoldable, place as placeHoldable } from './holdables.js';

const BASE = 'models/gt/cos/';
export const GT_SLOTS = ['hat', 'badge', 'face', 'armLeft', 'armRight', 'backLeft', 'backRight', 'handLeft', 'handRight', 'chest', 'fur', 'shirt', 'pants', 'back', 'arms', 'tagEffect'];
export const GT_SLOT_LABEL = { hat: 'HAT', badge: 'BADGE', face: 'FACE', armLeft: 'LEFT ARM', armRight: 'RIGHT ARM', backLeft: 'BACK LEFT', backRight: 'BACK RIGHT', handLeft: 'LEFT HAND', handRight: 'RIGHT HAND', chest: 'CHEST', fur: 'FUR', shirt: 'SHIRT', pants: 'PANTS', back: 'BACK', arms: 'ARMS', tagEffect: 'TAG FX' };
// GT's categories as the wardrobe shows them, in GT's order
export const GT_CATEGORIES = ['hat', 'face', 'badge', 'paw', 'chest', 'fur', 'shirt', 'back', 'arms', 'pants', 'tagEffect', 'set'];
export const GT_CAT_LABEL = { hat: 'HAT', face: 'FACE', badge: 'BADGE', paw: 'HAND', chest: 'CHEST', fur: 'FUR', shirt: 'SHIRT', back: 'BACK', arms: 'ARMS', pants: 'PANTS', tagEffect: 'TAG FX', set: 'SET', collectable: 'COLLECT' };
// the stow slot a holdable sits in, by GT slot (GTHardCodedBones / BodyDockPositions)
const STOW = { backLeft: 'body_AnchorBackLeft_StowSlot', backRight: 'body_AnchorBackRight_StowSlot', chest: 'body_AnchorFront_StowSlot', armLeft: 'forearm.L', armRight: 'forearm.R', handLeft: 'hand.L', handRight: 'hand.R' };

// GT's staff / creator items: nobody gets these by buying them (DEV + unlock all only, like the old staff items)
export const GT_STAFF = new Set(['LBAAD', 'LBAAK', 'LMAPY', 'LBANI', 'LBADE', 'LBAGS', 'LBASS', 'LBAOT']);
// "2026-10-16_October16th2026_SeasonSO" -> "2026-10-16 OCTOBER 16TH 2026"
export const seasonLabel = (s) => (s ? s.replace(/_SeasonSO$/, '').replace(/^(\d{4}-\d\d-\d\d)_/, '$1 ').replace(/([a-z])([A-Z0-9])/g, '$1 $2').toUpperCase() : 'NO SEASON');

export const GT_ITEMS = { list: [], byId: new Map(), ready: false };
const loader = new GLTFLoader();
const templates = new Map(); // id -> Promise of the loaded GLB scene

// the index (all of GT's cosmetics); quietly empty without the rip
let loading = null;
export function loadGTItems() {
  return (loading ||= (async () => {
    try {
      const [j] = await Promise.all([fetch(BASE + 'index.json').then((r) => (r.ok ? r.json() : null)), loadLookAssets()]); // (custom badge models too)
      if (!j) return GT_ITEMS;
      GT_ITEMS.list = j.items;
      // GT's FOREST GUIDE MOD STICK is held like the mod stick (GT's catalog: holdable; the rip only marks its parts)
      for (const e of j.items) if (e.id === 'LMAPY' && e.parts?.holdable) e.holdable = true;
      GT_ITEMS.byId = new Map(j.items.map((e) => [e.id, e]));
      GT_ITEMS.ready = true;
    } catch {}
    return GT_ITEMS;
  })());
}
// an id can carry a look after a ~ ("LBAAK~silver": GT's mod stick in silver, the TRUSTED booth's SILVER STICK)
export const gtItem = (id) => GT_ITEMS.byId.get(String(id).split('~')[0]) || null;

// Our custom staff items are GT's real items repainted (js/repaint.js): "LBADE~gold" is GT's finger painter badge with
// its texture redone in gold. Each mesh is repainted once; every copy of the item shares that.
const lookCache = new Map(); // look|geometry uuid -> [{ geometry, material }]
function applyLook(scene, id) {
  const look = String(id).split('~')[1];
  if (!look || !LOOKS[look]) return scene;
  const meshes = [];
  scene.traverse((o) => o.isMesh && meshes.push(o));
  for (const o of meshes) {
    const key = look + '|' + o.geometry.uuid;
    if (!lookCache.has(key)) lookCache.set(key, LOOKS[look](o.geometry, o.material));
    const [first, ...more] = lookCache.get(key);
    o.geometry = first.geometry;
    o.material = first.material;
    for (const m of more) o.add(new THREE.Mesh(m.geometry, m.material)); // a part painted on its own (the VIP band)
  }
  return scene;
}
export const gtIcon = (id) => (gtItem(id)?.icon ? BASE + gtItem(id).icon : null);

// the slots an item can go in (CosmeticsController.CompareCategoryToSavedCosmeticSlots)
export function slotsFor(e) {
  switch (e?.cat) {
    case 'hat': case 'badge': case 'face': case 'fur': case 'shirt': case 'chest': case 'pants': case 'tagEffect':
      return [e.cat];
    case 'paw':
      return ['handRight', 'handLeft'];
    case 'back':
      return e.holdable ? ['backLeft', 'backRight'] : ['back'];
    case 'arms':
      return e.holdable ? ['armLeft', 'armRight'] : ['arms'];
    default:
      return [];
  }
}
// an outfit with this item put on (in its first free slot, else the first one; same item elsewhere taken off) or off
export function toggleItem(outfit, id) {
  // a set: all its items on (or, if they're all on already, all off)
  const set = gtItem(id)?.set;
  if (set) {
    const worn = new Set(Object.values(outfit || {}));
    const allOn = set.every((m) => worn.has(m));
    let out = { ...(outfit || {}) };
    for (const m of set) if (allOn === worn.has(m)) out = toggleItem(out, m);
    return out;
  }
  const out = { ...(outfit || {}) };
  const on = Object.keys(out).find((s) => out[s] === id);
  if (on) {
    delete out[on];
    return out;
  }
  const slots = slotsFor(gtItem(id));
  if (!slots.length) return out;
  const slot = slots.find((s) => !out[s]) || slots[0];
  out[slot] = id;
  return out;
}
// only real items in slots they fit
export function cleanOutfit(o) {
  const out = {};
  if (o && typeof o === 'object') for (const s of GT_SLOTS) if (typeof o[s] === 'string' && (!GT_ITEMS.ready || slotsFor(gtItem(o[s])).includes(s))) out[s] = o[s];
  return out;
}

// a GT player's look for a bot: a few worn items, like people wear in GT's lobbies (no holdables)
const BOT_ODDS = { hat: 0.6, face: 0.3, badge: 0.35, shirt: 0.4, pants: 0.25, paw: 0.1, back: 0.1, chest: 0.08 };
export function randomOutfit(rng = Math.random) {
  const out = {};
  for (const [cat, p] of Object.entries(BOT_ODDS)) {
    if (rng() >= p) continue;
    const list = GT_ITEMS.list.filter((e) => e.cat === cat && e.glb && e.parts.functional && !e.holdable && !GT_STAFF.has(e.id));
    if (!list.length) continue;
    const e = list[Math.floor(rng() * list.length)];
    out[slotsFor(e)[0]] = e.id;
  }
  return out;
}

function template(id) {
  const e = gtItem(id);
  if (!e) return Promise.resolve(null);
  if (!templates.has(e.id)) templates.set(e.id, e.glb ? loader.loadAsync(BASE + e.glb).then((g) => prep(g.scene)).catch(() => null) : Promise.resolve(null));
  return templates.get(e.id);
}
// GT's look on our renderer: unlit-ish lambert with the item's texture, point filtered like GT's arrays
function prep(scene) {
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    const lam = new THREE.MeshLambertMaterial({ map: m.map, color: m.color, transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest, side: m.side, vertexColors: !!o.geometry.attributes.color, emissive: m.emissive, emissiveMap: m.emissiveMap });
    if (lam.map) {
      lam.map.magFilter = THREE.NearestFilter;
      lam.map.anisotropy = 4;
    }
    lam.userData = m.userData; // (its marks: tint)
    o.material = lam;
    m.dispose();
  });
  return scene;
}
const nameOf = (o) => o.userData.name || o.name;
function findPart(scene, node) {
  let hit = null;
  scene.traverse((o) => !hit && nameOf(o) === node && (hit = o));
  return hit;
}

// Puts an outfit on a monke. bones: GT bone name -> Object3D (the avatar's); root: where skinned parts live (an
// untransformed group). Returns { parts, dispose() }; items load in the background and appear when ready.
// worn.holdables: the GT holdables, docked or in a hand - js/holdables.js moves them GT's way.
// fpv (your own monke in first person): GT's camera frame (its CosmeticsHeadTarget); items with first-person parts
// put those on it instead of showing their worn parts to you (CosmeticsV2Spawner: FirstPerson parts, the local rig's
// overrides) - a hat's brim at the top of your view, glasses' frames round it.
export function wearOutfit(outfit, bones, root, onReady, fpv = null) {
  const worn = { parts: [], holdables: [], disposed: false, bones, tinted: [], color: null };
  // GT's PlayerColoredCosmetic: these materials take the wearer's colour, lerped toward their own by k
  const _c = new THREE.Color();
  const tint = (t) => {
    if (worn.color == null) return;
    _c.setHex(worn.color).lerp(new THREE.Color().setRGB(...t.tint.to, THREE.SRGBColorSpace), t.tint.k);
    if (/Emission/i.test(t.tint.prop)) t.mat.emissive?.copy(_c);
    else t.mat.color.copy(_c);
  };
  worn.setColor = (hex) => {
    worn.color = hex;
    for (const t of worn.tinted) tint(t);
  };
  worn.dispose = () => {
    worn.disposed = true;
    for (const p of worn.parts) p.parent?.remove(p);
    worn.parts = [];
    worn.holdables = [];
  };
  // GT's face swaps (makeup, face paint, grillz: tools/gt-cosmetics.mjs faceSwapIn) - the wearer's gorilla puts them on
  for (const id of Object.values(outfit || {})) {
    worn.face ||= gtItem(id)?.face || null;
    worn.mouth ||= gtItem(id)?.mouth || null;
  }
  const place = (holder, a) => {
    holder.position.fromArray(a?.pos || [0, 0, 0]);
    holder.quaternion.fromArray(a?.rot || [0, 0, 0, 1]);
    holder.scale.fromArray(a?.scale || [1, 1, 1]);
    (bones[a?.bone] || bones.body).add(holder);
  };
  for (const [slot, id] of Object.entries(outfit || {})) {
    const e = gtItem(id);
    if (!e) continue;
    template(id).then((tpl) => {
      if (!tpl || worn.disposed) return;
      const scene = applyLook(tpl.clone(true), id);
      // (each wearer's own copy of a material that takes their colour)
      scene.traverse((o) => {
        if (!o.isMesh) return;
        const own = (m) => {
          if (!m?.userData.tint) return m;
          const c = m.clone();
          const t = { mat: c, tint: m.userData.tint };
          worn.tinted.push(t);
          tint(t);
          return c;
        };
        o.material = Array.isArray(o.material) ? o.material.map(own) : own(o.material);
      });
      const kinds = e.parts.functional ? ['functional'] : e.parts.holdable ? ['holdable'] : [];
      for (const kind of kinds)
        for (const part of e.parts[kind]) {
          const node = findPart(scene, part.node);
          if (!node) continue;
          // skinned meshes: onto the wearer's own bones
          const skinned = [];
          node.traverse((o) => o.isMesh && (o.userData.skin || o.parent?.userData.skin) && skinned.push(o));
          // a bone GT glues to one of the wearer's (GTPosRotConstraints, tools/gt-cosmetics.mjs): { follow, m } - a
          // point on that bone at the glue's offset; the rest are the wearer's bones by name
          const onBone = (follow, m) => {
            const p = new THREE.Object3D();
            p.matrixAutoUpdate = false;
            p.matrix.fromArray(m);
            (bones[follow] || bones[follow.replace(/_end$/, '')] || bones.body).add(p);
            worn.parts.push(p);
            return p;
          };
          for (const o of skinned) {
            const sk = o.userData.skin || o.parent.userData.skin;
            const bs = sk.bones.map((n) => (typeof n === 'string' ? bones[n] || bones.body : onBone(n.follow, n.m)));
            const sm = new THREE.SkinnedMesh(o.geometry, o.material);
            sm.bindMode = 'detached';
            sm.bind(new THREE.Skeleton(bs, sk.bind.map((m) => new THREE.Matrix4().fromArray(m))), new THREE.Matrix4());
            sm.frustumCulled = false;
            sm.userData.gtItem = id;
            root.add(sm);
            worn.parts.push(sm);
            o.parent.remove(o);
          }
          // rigid pieces GT glues to a bone (claws, sleeves, a shield...): onto that bone
          const glued = [];
          node.traverse((o) => o.userData.follow && glued.push(o));
          for (const o of glued) {
            const g = onBone(o.userData.follow, o.userData.m);
            o.parent.remove(o);
            g.add(o);
            g.userData.gtItem = id;
            g.traverse((x) => x.isMesh && (x.frustumCulled = false));
          }
          // the rest rides its anchor: for a holdable the slot it's stowed in, else the side the slot is on
          const side = /Left$/.test(slot) ? 'left' : /Right$/.test(slot) ? 'right' : null;
          const anchors = part.anchors || [];
          const a = (kind === 'holdable' && anchors.find((x) => x.bone === STOW[slot])) || anchors.find((x) => x.side === side) || anchors.find((x) => x.side === 'both') || anchors[0];
          let hasRigid = false;
          node.traverse((o) => o.isMesh && (hasRigid = true));
          if (!hasRigid) continue;
          const holder = new THREE.Group();
          holder.add(node);
          holder.userData.gtItem = id;
          worn.parts.push(holder);
          holder.traverse((o) => o.isMesh && (o.frustumCulled = false));
          if (kind === 'holdable') {
            const h = newHoldable(id, slot, holder, anchors, part.hold);
            worn.holdables.push(h);
            placeHoldable(worn, h, false);
          } else place(holder, a);
        }
      // first person: the item's first-person parts on the camera (at their anchor's offset - GT parents them to its
      // head target whatever bone the anchor names), and its worn parts hidden from you
      if (fpv && e.parts.firstPersonView) {
        for (const p of worn.parts) if (p.userData.gtItem === id) p.visible = false;
        for (const part of e.parts.firstPersonView) {
          const node = findPart(scene, part.node);
          if (!node) continue;
          const a = part.anchors?.[0];
          const holder = new THREE.Group();
          holder.add(node);
          holder.userData.gtItem = id;
          holder.userData.fpv = true;
          holder.position.fromArray(a?.pos || [0, 0, 0]);
          holder.quaternion.fromArray(a?.rot || [0, 0, 0, 1]);
          holder.scale.fromArray(a?.scale || [1, 1, 1]);
          holder.traverse((o) => o.isMesh && (o.frustumCulled = false));
          fpv.add(holder);
          worn.parts.push(holder);
        }
      }
      onReady?.(id);
    });
  }
  return worn;
}

// A fur (GT's GorillaSkin): its body + chest materials and its own body mesh, bound to GT's gorilla bones like the
// player's. -> Promise of { body, chest, parts: [{ geometry, chest }], skin: { bones, bind } } or null
const skinCache = new Map();
const texLoader = new THREE.TextureLoader();
function skinMat(m) {
  if (!m) return new THREE.MeshLambertMaterial({ color: 0x808080 });
  const mat = new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace), alphaTest: m.cutoff ?? 0 });
  if (m.tex)
    texLoader.loadAsync(BASE + m.tex).then((t) => {
      t.flipY = false; // (the meshes' uvs are glTF's, top down)
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      // Unity tiles v up from the bottom: v' = v * s + o, seen top down that's (1 - v) * s + (1 - s - o)
      t.repeat.set(m.scale[0], m.scale[1]);
      t.offset.set(m.offset[0], 1 - m.scale[1] - m.offset[1]);
      t.magFilter = m.linear ? THREE.LinearFilter : THREE.NearestFilter;
      t.anisotropy = 4;
      mat.map = t;
      mat.needsUpdate = true;
    });
  return mat;
}
export function loadSkin(id) {
  const e = gtItem(id);
  if (!e?.skin) return Promise.resolve(null);
  if (!skinCache.has(e.id))
    skinCache.set(e.id, (async () => {
      const out = { body: skinMat(e.skin.body), chest: skinMat(e.skin.chest), parts: [], skin: null };
      if (e.skin.mesh) {
        const g = await loader.loadAsync(BASE + e.skin.mesh).catch(() => null);
        g?.scene.traverse((o) => {
          if (o.userData.skin && !out.skin) out.skin = o.userData.skin;
          if (o.isMesh) out.parts.push({ geometry: o.geometry, chest: o.material.name === 'ChestTex' });
          if (o.isMesh && o.parent?.userData.skin && !out.skin) out.skin = o.parent.userData.skin;
        });
      }
      return out;
    })());
  return skinCache.get(e.id);
}

// An item on a display, GT's way: into group g (at the display's transform) go - on the wardrobe's little heads (bust
// 0, HeadModel) its wardrobe parts only, each at its anchor's offset (an item without any shows nothing there, as in
// GT); on City's stands (HeadModel_CosmeticStand) its store parts, else its wardrobe parts, each placed by the part's
// "Mount_<stand type>" when it has one, at the display itself on guitar stands / jewellery boxes / tables / tag effect
// displays, else by its anchor's offset. A set shows everything in it. forRightSide: one-sided items' other side.
const BUST = { 1: 'GorillaHead', 2: 'GorillaTorso', 3: 'GorillaTorsoPost', 4: 'GorillaMannequin', 5: 'GuitarStand', 6: 'JewelryBox', 7: 'Table', 8: 'PinDisplay', 9: 'TagEffectDisplay' };
export function gtDisplayInto(g, id, bust = 0, forRightSide = false) {
  const e = gtItem(id);
  if (!e) return g;
  if (e.set) {
    for (const m of e.set) gtDisplayInto(g, m, bust, forRightSide);
    return g;
  }
  const added = [];
  template(id).then((tpl) => {
    if (!tpl) return;
    const kind = bust === 0 ? 'wardrobe' : e.parts.store ? 'store' : e.parts.wardrobe ? 'wardrobe' : e.parts.functional ? 'functional' : 'holdable';
    for (const part of e.parts[kind] || []) {
      for (const a of part.anchors?.length ? part.anchors : [null]) {
        if (a && (forRightSide ? a.side === 'left' : a.side === 'right')) continue;
        const node = findPart(applyLook(tpl.clone(true), id), part.node);
        if (!node) continue;
        const holder = new THREE.Group();
        const mount = part.mounts?.[BUST[bust]];
        if (mount) {
          holder.position.fromArray(mount.pos);
          holder.quaternion.fromArray(mount.rot);
        } else if (![5, 6, 7, 9].includes(bust) && a) {
          holder.position.fromArray(a.pos);
          holder.quaternion.fromArray(a.rot);
          holder.scale.fromArray(a.scale);
        }
        holder.add(node);
        g.add(holder);
        added.push(holder);
      }
    }
    mergeByMaterial(g, added);
  });
  return g;
}
// one draw per material for a displayed item (City shows dozens of them at once): the holders' meshes baked into g's
// space and merged where they share a material (and the same attributes)
const _inv = new THREE.Matrix4(), _rel = new THREE.Matrix4();
function mergeByMaterial(g, holders) {
  g.updateWorldMatrix(true, true);
  _inv.copy(g.matrixWorld).invert();
  const groups = new Map();
  for (const h of holders)
    h.traverse((o) => {
      if (!o.isMesh || o.isSkinnedMesh) return;
      const key = o.material.uuid + '|' + Object.keys(o.geometry.attributes).sort().join(',') + '|' + !!o.geometry.index;
      (groups.get(key) || groups.set(key, []).get(key)).push(o);
    });
  for (const list of groups.values()) {
    const geos = list.map((o) => o.geometry.clone().applyMatrix4(_rel.copy(_inv).multiply(o.matrixWorld)));
    const geo = geos.length > 1 ? mergeGeometries(geos) : geos[0];
    if (!geo) continue;
    const m = new THREE.Mesh(geo, list[0].material);
    g.add(m);
    for (const o of list) o.parent?.remove(o);
  }
  for (const h of holders) g.remove(h);
}

// An item on its own, for showing it (wardrobe stands, thumbnails): its worn part, centred and facing -Z the way the
// old hand-made items did. Returns a group at once; the model drops in when it has loaded (g.userData.ready).
export function gtDisplay(id) {
  const g = new THREE.Group();
  const e = gtItem(id);
  g.userData.ready = Promise.resolve();
  if (!e) return g;
  g.userData.fromModel = true;
  g.userData.ready = template(id).then((tpl) => {
    if (!tpl) return;
    const scene = applyLook(tpl.clone(true), id);
    const part = ['functional', 'holdable', 'wardrobe'].map((k) => e.parts[k]?.[0]).find(Boolean);
    const node = part && findPart(scene, part.node);
    if (!node) return;
    const inner = new THREE.Group();
    inner.add(node);
    node.traverse((o) => o.isMesh && (o.frustumCulled = false));
    const box = new THREE.Box3().setFromObject(inner), c = box.getCenter(new THREE.Vector3());
    inner.position.sub(c);
    const wrap = new THREE.Group();
    wrap.rotation.y = Math.PI;
    wrap.add(inner);
    g.add(wrap);
  });
  return g;
}
