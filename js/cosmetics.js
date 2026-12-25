import * as THREE from 'three';
import { GT_CITY, gtItem, loadGTCity } from './gtcos.js';
import { GT_ITEMS, GT_STAFF, cleanOutfit, randomOutfit, loadGTItems, gtItem as gtRealItem, gtDisplay } from './gtitems.js';

// Cosmetics: Gorilla Tag's own items (the GT staff badges and the mod stick, from files - DEV only) and the
// CAMERA holdable. Head items live in "head space": metres on the unscaled monke, origin at the eyes, +Y up,
// -Z the way the face looks (js/gorilla.js fits that to the player model's head). Badges are in "badge
// space": origin on the chest surface, facing -Z.

export const SLOTS = ['hat', 'face', 'badge', 'hold'];

const matCache = new Map();
function M(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  if (!matCache.has(key)) matCache.set(key, new THREE.MeshLambertMaterial({ color, flatShading: true, ...opts }));
  return matCache.get(key);
}
function mesh(geo, mat, p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1]) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(...p);
  m.rotation.set(...r);
  m.scale.set(...s);
  return m;
}
function group(...children) {
  const g = new THREE.Group();
  for (const c of children) g.add(c);
  return g;
}
// The CAMERA (HOLD): a little vlog camera held by its handle. Grip space: origin in the fist, lens along -Z,
// screen on the back facing you. js/camera.js makes it work; this is just how it looks.
function cameraModel() {
  const body = M(0x2b3038), dark = M(0x15181d), mint = M(0x7fe0b4);
  const red = M(0xe0484f, { emissive: 0x6a1015 }), glass = M(0x23406b, { emissive: 0x0b1a33 });
  const along = [Math.PI / 2, 0, 0]; // cylinders lie along Z
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.05625), new THREE.MeshBasicMaterial({ color: 0x0c1218 }));
  screen.position.set(0, 0.078, 0.0505);
  screen.userData.screen = true;
  return group(
    mesh(new THREE.BoxGeometry(0.03, 0.085, 0.036), dark, [0, 0, 0.004]), // handle, in your fist
    mesh(new THREE.BoxGeometry(0.078, 0.062, 0.1), body, [0, 0.072, -0.012]),
    mesh(new THREE.BoxGeometry(0.0786, 0.008, 0.1006), mint, [0, 0.058, -0.012]),
    mesh(new THREE.BoxGeometry(0.07, 0.006, 0.09), dark, [0, 0.106, -0.012]),
    mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.032, 20), dark, [0, 0.072, -0.078], along),
    mesh(new THREE.CylinderGeometry(0.028, 0.028, 0.006, 20), body, [0, 0.072, -0.093], along),
    mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.002, 20), glass, [0, 0.072, -0.0965], along),
    mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.006, 14), red, [0.02, 0.111, -0.02]), // shutter
    mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.007, 14), dark, [-0.02, 0.1115, 0]), // dial
    mesh(new THREE.SphereGeometry(0.004, 8, 6), red, [0.03, 0.095, -0.0625]), // tally light
    mesh(new THREE.BoxGeometry(0.112, 0.07, 0.012), dark, [0, 0.078, 0.044]), // screen bezel
    screen,
  );
}

// ------------------------------------------------------------------------------------------ catalogue
// The staff items are GT's real items, ripped (js/gtitems.js): gtid = the GT item, gtSlot = where it goes on GT's rig.
// Our own custom ones are GT items repainted (gtid "<GT id>~<look>", js/repaint.js), so they're worn, held and
// displayed exactly like GT's. They keep the ids the old hand-made copies had, so saved outfits still work.
// exclusive: staff items - OWNER (every cosmetic) or a gift only (tier: that tier's badge - always theirs, and the OWNER's; unlock all doesn't open it); claim: locked until claimed at the TRUSTED booth in City (js/trusted.js).
// The sticks are GT holdables: stowed on the left forearm, the right hand takes them (js/gorilla.js), and they do what
// GT's mod stick does (js/modstick.js).
const GT_STAFF_COSMETICS = [
  { id: 'adminbadge', slot: 'badge', name: 'ADMINISTRATOR BADGE', gtid: 'LBAAD', gtSlot: 'badge', exclusive: true },
  { id: 'aabadge', slot: 'badge', name: 'AA CREATOR BADGE', gtid: 'LBANI', gtSlot: 'badge', exclusive: true },
  { id: 'illustratorbadge', slot: 'badge', name: 'ILLUSTRATOR BADGE', gtid: 'LBAGS', gtSlot: 'badge', exclusive: true },
  { id: 'fingerpainterbadge', slot: 'badge', name: 'FINGER PAINTER BADGE', gtid: 'LBADE', gtSlot: 'badge', exclusive: true },
  { id: 'goldfingerpainter', slot: 'badge', name: 'GOLDEN FINGER PAINTER', gtid: 'LBADE~gold', gtSlot: 'badge', exclusive: true },
  { id: 'commentarybadge', slot: 'badge', name: 'COMMENTARY BADGE', gtid: 'LBAAD~commentary', gtSlot: 'badge', exclusive: true },
  { id: 'devbadge', slot: 'badge', name: 'DEV BADGE', gtid: 'LBAAD~dev', gtSlot: 'badge', exclusive: true, tier: 'dev' },
  { id: 'modbadge', slot: 'badge', name: 'MOD BADGE', gtid: 'LBAAD~mod', gtSlot: 'badge', exclusive: true, tier: 'mod' },
  { id: 'ownerbadge', slot: 'badge', name: 'OWNER BADGE', gtid: 'LBAAD~owner', gtSlot: 'badge', exclusive: true, tier: 'owner' },
  // the normal mod stick (and its fire repaint) is the OWNER's; DEVs and MODs get GT's FOREST GUIDE MOD STICK instead
  { id: 'modstick', slot: 'hold', name: 'MOD STICK', gtid: 'LBAAK', gtSlot: 'armLeft', dock: 'forearm', exclusive: true, tier: 'owner' },
  { id: 'firestick', slot: 'hold', name: 'FIRE STICK', gtid: 'LBAAK~fire', gtSlot: 'armLeft', dock: 'forearm', exclusive: true, tier: 'owner' },
  { id: 'forestguidestick', slot: 'hold', name: 'FOREST GUIDE STICK', gtid: 'LMAPY', gtSlot: 'armLeft', dock: 'forearm', exclusive: true, tier: ['dev', 'mod'] },
  // the TRUSTED set
  { id: 'silverstick', slot: 'hold', name: 'SILVER STICK', gtid: 'LBAAK~silver', gtSlot: 'armLeft', dock: 'forearm', claim: true },
  { id: 'trustedbadge', slot: 'badge', name: 'TRUSTED BADGE', gtid: 'LBAAD~trusted', gtSlot: 'badge', claim: true },
  { id: 'viphat', slot: 'hat', name: 'VIP TOP HAT', gtid: 'LHAAP~vip', gtSlot: 'hat', claim: true },
];
export async function loadCosmeticModels() {
  const city = loadGTCity().then((r) => {
    for (const c of COSMETICS) if (c.gt) c.available = !!r?.items[c.node];
  });
  // the staff items: there when the rip's cosmetics are
  const real = loadGTItems().then(() => {
    for (const c of GT_STAFF_COSMETICS) c.available = !!gtRealItem(c.gtid)?.glb;
  });
  await Promise.all([city, real]);
}

export const COSMETICS = [
  // ---------------------------------------------------------------- holdables
  // grab: a real object you pick up (js/camera.js), not something glued to your hand; only you see it.
  // display: how the wardrobe shows it beside the little head (lens towards you)
  { id: 'camera', slot: 'hold', name: 'CAMERA', grab: true, build: cameraModel, display: { pos: [-0.16, -0.17, -0.15], rot: [0, 0.45, 0], scale: 1.8 } },
];

for (const c of GT_STAFF_COSMETICS) {
  c.available = false; // set by loadCosmeticModels()
  c.build = () => gtDisplay(c.gtid); // on its own (wardrobe stands, thumbnails); worn, it goes on GT's rig
  COSMETICS.push(c);
}
// Gorilla Tag's permanent City cosmetics (js/gtcos.js): worn the way GT wears them (js/gorilla.js), and on
// display where City sells them (js/citycos.js)
for (const g of GT_CITY) {
  COSMETICS.push({ id: 'gt_' + g.node.toLowerCase(), slot: g.slot, name: g.name.toUpperCase(), gt: g.kind, node: g.node, where: g.where, available: false, build: () => gtItem(g.node) });
}
for (const c of COSMETICS) if (!('available' in c)) c.available = true;
export const BY_ID = Object.fromEntries(COSMETICS.map((c) => [c.id, c]));
// GT staff items (exclusive) stay locked unless DEV's "unlock all cosmetics" is on, which opens the TRUSTED set too
let unlockAll = false;
export function setUnlockAll(on) {
  unlockAll = !!on;
}
export const unlockedAll = () => unlockAll || gifted.has('all');
// claimable items you've claimed (main.js keeps the list saved)
const claimed = new Set();
export function setClaimed(ids) {
  claimed.clear();
  for (const id of ids || []) claimed.add(id);
}
// your tier (js/ident.js tierOf): its badge is yours without unlock all
let wearTier = '';
export function setWearTier(t) {
  wearTier = t || '';
}
// can someone of this tier wear it? (all: with unlock all on - DEV's opens every normal cosmetic, the OWNER's everything)
export function canWear(id, tier, all = true) {
  const c = BY_ID[id];
  if (!c?.exclusive) return true;
  if ((tier === 'dev' || tier === 'mod') && c.tier !== 'owner') return true; // staff: everything but the owner's things
  if (c.tier) return tier === 'owner' || [].concat(c.tier).includes(tier);
  return all && tier === 'owner'; // (DEV's unlock all opens the normal cosmetics only, not the staff items)
}
// GT's own staff items worn as GT items (the wardrobe's GT categories: 'LBAAK', 'LMAPY'...): the same rules as the
// cosmetic made from them, else the OWNER's every cosmetic
let BY_GTID = null;
export function canWearGT(gtid, tier, all = true) {
  BY_GTID ??= Object.fromEntries(COSMETICS.filter((c) => c.gtid).map((c) => [c.gtid, c]));
  const c = BY_GTID[gtid];
  if (c) return canWear(c.id, tier, all);
  if (tier === 'dev' || tier === 'mod') return true;
  return !GT_STAFF.has(String(gtid).split('~')[0]) || (all && tier === 'owner');
}
// items the owner gave you (js/ident.js gifts): yours whatever your tier. 'all': every one but the tier items
let gifted = new Set();
export function setGifted(items) {
  gifted = new Set(items || []);
}
const isTierItem = (id) => {
  BY_GTID ??= Object.fromEntries(COSMETICS.filter((c) => c.gtid).map((c) => [c.gtid, c]));
  return !!(BY_ID[id]?.tier || BY_GTID[id]?.tier);
};
export const giftOk = (id, gifts) => !!gifts && (gifts.has(id) || (gifts.has('all') && !isTierItem(id)));
export const isGifted = (id) => giftOk(id, gifted);
export const gtLocked = (gtid) => !giftOk(gtid, gifted) && !canWearGT(gtid, wearTier, unlockAll);
export function isLocked(id) {
  const c = BY_ID[id];
  if (giftOk(id, gifted)) return false;
  if (c?.exclusive) return !canWear(id, wearTier, unlockAll);
  return !unlockAll && !!c?.claim && !claimed.has(id);
}
// items you can pick in a slot right now (model items only once their files have loaded)
export function itemsFor(slot) {
  return COSMETICS.filter((c) => c.slot === slot && c.available && !isLocked(c.id));
}
export const SLOT_LABEL = { hat: 'HAT', face: 'FACE', badge: 'BADGE', hold: 'HOLD' };

export function buildCosmetic(id) {
  const c = BY_ID[id];
  if (!c || !c.available) return null;
  const g = c.build();
  if (!g) return null;
  g.userData.cosmetic = id;
  g.userData.fromModel = !!c.gt || !!c.gtid; // shared geometry: don't dispose it
  g.userData.gt = c.gt || null;
  return g;
}

// Where badges pin on (unscaled model space): upper-left chest, tilted with the slope of the chest.
export const BADGE_POS = new THREE.Vector3(-0.1, -0.235, -0.128);
export const BADGE_TILT = 0.48;

// Keep only known ids in the right slots. Without staff, the GT staff items (AA / admin badge, mod stick) are dropped.
// staff: true (everything), false / '' (no staff items), a tier ('mod' | 'dev' | 'owner': what that tier can wear) or a
// function (id -> ok)
export function cleanCos(c, staff = true) {
  const out = { hat: null, face: null, badge: null, hold: null };
  // ({ tier, gifts }: someone else - their tier and the owner's gifts to them)
  const obj = staff && typeof staff === 'object';
  const ok = staff === true ? () => true : !staff ? (id) => !BY_ID[id].exclusive : typeof staff === 'function' ? staff : obj ? (id) => canWear(id, staff.tier) || giftOk(id, staff.gifts) : (id) => canWear(id, staff);
  if (c && typeof c === 'object') for (const s of SLOTS) if (BY_ID[c[s]]?.slot === s && ok(c[s])) out[s] = c[s];
  // GT's own cosmetics (js/gtitems.js): GT slot -> item id
  const gt = cleanOutfit(c?.gt);
  const okGT = staff === true ? () => true : !staff ? (g) => canWearGT(g, '', false) : typeof staff === 'function' ? (g) => !gtLocked(g) : obj ? (g) => canWearGT(g, staff.tier) || giftOk(g, staff.gifts) : (g) => canWearGT(g, staff);
  for (const [s, g] of Object.entries(gt)) if (!okGT(g)) delete gt[s];
  if (Object.keys(gt).length) out.gt = gt;
  return out;
}
// bots wear City's cosmetics now and then (never the GT staff items or holdables)
export function randomCos(rng = Math.random) {
  const pick = (slot, p) => {
    const list = COSMETICS.filter((c) => c.slot === slot && c.available && !c.exclusive && !c.claim && !c.grab);
    return list.length && rng() < p ? list[Math.floor(rng() * list.length)].id : null;
  };
  // with GT's own cosmetics there, bots dress like GT players instead
  if (GT_ITEMS.ready) return { hat: null, face: null, badge: null, hold: null, gt: randomOutfit(rng) };
  return { hat: pick('hat', 0.7), face: pick('face', 0.35), badge: pick('badge', 0.5), hold: null };
}
