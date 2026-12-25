import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Gorilla Tag's permanent City cosmetics (from the user's pack, cut out by tools/city-cosmetics.mjs into
// models/gt/citycos/ - kept out of anything published). One list for everything: what each one is called,
// its wardrobe slot, how it's worn, and where City sells it (the Gorilla Tag wiki's "location" for each).
//
// Item frame (metres): hats and face items are placed as they sit on a City display head - origin at the
// bottom middle of the display bust, its face looking +Z. Body items (pins, bowtie, scarves, tees) are in GT's
// body frame, front +Z. js/gorilla.js maps both onto the player model (the City display head IS the GT head,
// so hats and face items fit exactly).
//
// kind: head (hat/face), body (badge), tee (badge with sleeves that ride the upper arms), flag, balloon
export const GT_CITY = [
  // ---- hats
  { node: 'baseballcap', name: 'Baseball Cap', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'basicbeanie', name: 'Basic Beanie', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'chefshat', name: 'Chefs Hat', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'flowercrown', name: 'Flower Crown', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'PARTY_HAT', name: 'Party Hat', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'sweatband', name: 'Sweatband', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'ushanka', name: 'Ushanka', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'whitefedora', name: 'White Fedora', slot: 'hat', kind: 'head', where: 'store' },
  { node: 'goldenhead', name: 'Golden Head', slot: 'hat', kind: 'head', where: 'store3' },
  { node: 'TruckerHat_2', name: 'Monke Cap', slot: 'hat', kind: 'head', where: 'merch' },
  { node: 'TruckerHat', name: 'Gorilla Face Cap', slot: 'hat', kind: 'head', where: 'merch' },
  { node: 'TruckerHat_1', name: 'Banana Logo Cap', slot: 'hat', kind: 'head', where: 'merch' },
  { node: 'sunhat', name: 'Sunhat', slot: 'hat', kind: 'head', where: 'earlyaccess' },
  { node: 'tophat', name: 'Top Hat', slot: 'hat', kind: 'head', where: 'earlyaccess' },
  { node: 'cowboyhat', name: 'Cowboy Hat', slot: 'hat', kind: 'head', where: 'earlyaccess' },
  { node: 'fez', name: 'Fez', slot: 'hat', kind: 'head', where: 'earlyaccess' },
  { node: 'cloche', name: 'Cloche', slot: 'hat', kind: 'head', where: 'earlyaccess' },
  { node: 'catears', name: 'Cat Ears', slot: 'hat', kind: 'head', where: 'halloween' },
  { node: 'WITCH_HAT', name: 'Witch Hat', slot: 'hat', kind: 'head', where: 'halloween' },
  { node: 'pineapplehat', name: 'Pineapple Hat', slot: 'hat', kind: 'head', where: 'fruit' },
  { node: 'bananahat', name: 'Banana Hat', slot: 'hat', kind: 'head', where: 'fruit' },
  { node: 'coconut', name: 'Coconut', slot: 'hat', kind: 'head', where: 'fruit' },
  { node: 'foreheadmirror', name: 'Forehead Mirror', slot: 'hat', kind: 'head', where: 'medical' },
  // ---- face
  { node: 'sunglasses', name: 'Tortoiseshell Sunglasses', slot: 'face', kind: 'head', where: 'earlyaccess' },
  { node: 'skullmask', name: 'Skull Mask', slot: 'face', kind: 'head', where: 'halloween' },
  { node: 'basicearrings', name: 'Basic Earrings', slot: 'face', kind: 'head', where: 'piercings' },
  { node: 'tripleearrings', name: 'Triple Earrings', slot: 'face', kind: 'head', where: 'piercings' },
  { node: 'eyebrowstud', name: 'Eyebrow Stud', slot: 'face', kind: 'head', where: 'piercings' },
  { node: 'nosering', name: 'Nose Ring', slot: 'face', kind: 'head', where: 'piercings' },
  { node: 'eyepatchleft', name: 'Left Eyepatch', slot: 'face', kind: 'head', where: 'eyepatch' },
  { node: 'eyepatchdouble', name: 'Double Eyepatch', slot: 'face', kind: 'head', where: 'eyepatch' },
  { node: 'eyepatchright', name: 'Right Eyepatch', slot: 'face', kind: 'head', where: 'eyepatch' },
  { node: 'boxyglasses', name: 'Boxy Sunglasses', slot: 'face', kind: 'head', where: 'sunglasses' },
  { node: 'roundsunglasses', name: 'Round Sunglasses', slot: 'face', kind: 'head', where: 'sunglasses' },
  { node: 'trianglesunglasses', name: 'Triangle Sunglasses', slot: 'face', kind: 'head', where: 'sunglasses' },
  { node: 'sunglasses_1', name: 'Aviators', slot: 'face', kind: 'head', where: 'sunglasses' },
  { node: 'goggles', name: 'Goggles', slot: 'face', kind: 'head', where: 'goggles' },
  { node: 'SURGICAL_MASK', name: 'Surgical Mask', slot: 'face', kind: 'head', where: 'medical' },
  { node: 'bigeyebrows', name: 'Big Eyebrows', slot: 'face', kind: 'head', where: 'eyebrows' },
  // ---- badges (all sold in the Nice Gorilla Store, each on its own display - not at the checkout)
  { node: 'canyonpin', name: 'Canyon Pin', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'citypin', name: 'City Pin', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'crystalspin', name: 'Crystals Pin', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'gorillapin', name: 'Gorilla Pin', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'mountain_pin', name: 'Mountain Pin', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'treepin', name: 'Tree Pin', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'bowtie', name: 'Bowtie', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'neckscarf', name: 'Neck Scarf', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'basicscarf', name: 'Basic Scarf', slot: 'badge', kind: 'body', where: 'badges' },
  { node: 'Tshirt_1', name: 'Banana Logo Tee', slot: 'badge', kind: 'tee', where: 'merch' },
  { node: 'Tshirt', name: 'I Love GT Tee', slot: 'badge', kind: 'tee', where: 'merch' },
  // ---- holdables
  { node: 'FlagB', name: 'Gorilla Tag Flag', slot: 'hold', kind: 'flag', where: 'merch' },
  { node: 'BalloonStar', name: 'Star Balloon', slot: 'hold', kind: 'balloon', where: 'balloons' },
  { node: 'Balloon_diamond', name: 'Diamond Balloon', slot: 'hold', kind: 'balloon', where: 'balloons' },
  { node: 'Balloon_donut_1', name: 'Chocolate Donut Balloon', slot: 'hold', kind: 'balloon', where: 'balloons' },
  { node: 'BalloonHeart', name: 'Heart Balloon', slot: 'hold', kind: 'balloon', where: 'balloons' },
  { node: 'Balloon_donut', name: 'Pink Donut Balloon', slot: 'hold', kind: 'balloon', where: 'balloons' },
];
export const GT_BY_NODE = Object.fromEntries(GT_CITY.map((c) => [c.node, c]));

const DIR = 'models/gt/citycos/';
const ATLAS = {
  hatlas: 'hatlas.png',
  hatlasmetal: 'hatlasmetal.png',
  Release2022CosmeticsAtlas_mat__MainTex_atlas_0: 'release2022.png',
  paintballAtlas_mat__MainTex_atlas_0_1: 'paintball.png',
};

// load the items + their atlas textures once; resolves to { items: {node: Group}, mats } or null if the files
// aren't on this copy of the game
let loading = null;
export function loadGTCity() {
  if (!loading) loading = load().catch(() => null);
  return loading;
}
async function load() {
  const gltf = await new GLTFLoader().loadAsync(DIR + 'city_cosmetics.glb');
  const tl = new THREE.TextureLoader();
  const mats = {};
  await Promise.all(Object.entries(ATLAS).map(async ([name, file]) => {
    const t = await tl.loadAsync(DIR + file);
    t.colorSpace = THREE.SRGBColorSpace;
    t.flipY = true; // the uvs came from the FBX untouched (three's usual convention, not glTF's)
    t.anisotropy = 4;
    mats[name] = new THREE.MeshLambertMaterial({ map: t, alphaTest: 0.4, side: THREE.DoubleSide });
  }));
  gltf.scene.updateMatrixWorld(true);
  const items = {};
  for (const g of gltf.scene.children) {
    g.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      o.material = mats[o.material.name] || o.material;
    });
    items[g.name] = g;
  }
  return { items, mats };
}
let cache = null;
loadGTCity().then((r) => (cache = r));

// Fit fixes, measured against the head (the City display head and the player's head are the same mesh): how
// far each hat sat above the head before it touched it (cm), lowered so it rests on the head with 2 mm to
// spare. The pack's cloche is oversized (25 cm of crown for an 18 cm head - dropped on it at full size the brim
// covered the eyes): 90% puts it snug with the brim at the brow.
//   drop: metres down; fwd: metres towards the face's front (+Z); scale: about the top middle of the item
const FIX = {
  chefshat: { drop: 0.007 },
  ushanka: { drop: 0.016 },
  whitefedora: { drop: 0.007 },
  tophat: { drop: 0.007 },
  fez: { drop: 0.013 },
  WITCH_HAT: { drop: 0.019 },
  pineapplehat: { drop: 0.004 },
  bananahat: { drop: 0.012 },
  TruckerHat: { drop: 0.003 },
  TruckerHat_1: { drop: 0.003 },
  TruckerHat_2: { drop: 0.003 },
  cloche: { scale: 0.9, drop: 0.071 },
  // Eye items: the pack sits them 5-6 cm above where the player model's eyes are painted (on the brow), so
  // each is lowered to centre its lenses / patch on the eyes (measured lens centres -> eye centre), then brought
  // forward (fwd) until the lenses clear the face there by 4 mm (the face bulges out around the eyes)
  sunglasses: { drop: 0.06, fwd: 0.019 },
  sunglasses_1: { drop: 0.059, fwd: 0.018 },
  boxyglasses: { drop: 0.048, fwd: 0.024 },
  roundsunglasses: { drop: 0.05, fwd: 0.019 },
  trianglesunglasses: { drop: 0.05, fwd: 0.022 },
  goggles: { drop: 0.048, fwd: 0.024 },
  eyepatchleft: { drop: 0.057, fwd: 0.025 },
  eyepatchright: { drop: 0.057, fwd: 0.025 },
  eyepatchdouble: { drop: 0.057, fwd: 0.025 },
  skullmask: { drop: 0.035, fwd: 0.016 }, // its eye holes over the eyes
  bigeyebrows: { drop: 0.03, fwd: 0.022 }, // just above the eyes
  eyebrowstud: { drop: 0.03, fwd: 0.022 }, // stays on the eyebrow
  SURGICAL_MASK: { fwd: 0.026 }, // the muzzle poked through it: out until it clears the snout by 3 mm
};

// a copy of an item (meshes share geometry and materials), or null if it isn't loaded
export function gtItem(node) {
  const src = cache?.items[node];
  if (!src) return null;
  const g = new THREE.Group();
  src.traverse((o) => {
    if (!o.isMesh) return;
    const mm = new THREE.Mesh(o.geometry, o.material);
    o.matrixWorld.decompose(mm.position, mm.quaternion, mm.scale);
    mm.name = o.name;
    g.add(mm);
  });
  const fix = FIX[node];
  if (fix) {
    const box = new THREE.Box3().setFromObject(g);
    const top = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2);
    const s = fix.scale || 1;
    const m = new THREE.Matrix4().makeTranslation(0, -(fix.drop || 0), fix.fwd || 0)
      .multiply(new THREE.Matrix4().makeTranslation(top.x, top.y, top.z))
      .multiply(new THREE.Matrix4().makeScale(s, s, s))
      .multiply(new THREE.Matrix4().makeTranslation(-top.x, -top.y, -top.z));
    for (const c of g.children) c.applyMatrix4(m);
  }
  return g;
}
