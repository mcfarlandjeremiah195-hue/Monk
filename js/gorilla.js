import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { FONT, angleDiff } from './util.js';
import { SLOTS, buildCosmetic, BADGE_POS, BADGE_TILT, BY_ID } from './cosmetics.js';
import { wearOutfit, loadSkin } from './gtitems.js';
import { audio } from './audio.js';
import { isModStick, modStickHeld, modStickBonked, updateModSticks } from './modstick.js';
import { setHold, updateHoldables, applyHoldBits, holdBits } from './holdables.js';

// The monke is one skinned mesh in Gorilla Tag's style (models/monke.glb, made by tools/make_gorilla.py in
// Blender): low-poly and flat shaded, fur in the player's colour, a grey face mask and chest patch, white
// eyes with dark pupils. Rigged with Hips/Spine/Chest/Head and Shoulder/UpperArm/ForeArm/Hand per side.
// The head bone pivots at the eyes, like the headset. With the rip there, GT's own player model is used instead
// (models/gt/gtplayer.glb from tools/gt-player.mjs: GT's rig and bone names, which GT's cosmetics hang off).

let TEMPLATE = null;
// overall monke size (1 = the size modelled in Blender); the model is anchored at the eyes, so it shrinks toward the head.
// GT's own model is used at GT's own size.
export let MODEL_SCALE = 0.85;
// GT proportions: a big head on the broad body (scaled at the head bone, so hats and glasses still fit)
const HEAD_SCALE = 1.28;
// your own body (first person only) hangs this far further back and down, so looking down you see the
// ground in front of you and just your tummy at the bottom - everyone else sees you normally
const FP_BACK = 0.17, FP_DOWN = 0.05;
// the hand (tools/make_gorilla.py): it hangs straight down in the rest pose, thumb and index finger at the
// front; the palm's middle sits PALM_DIST below the wrist, and INDEX_TIP (model space, right hand; the left
// is mirrored) is the tip of the index finger - the point that clicks buttons in game
const PALM_DIST = 0.045;
const INDEX_TIP = new THREE.Vector3(0.365, -1.0114, -0.027);
// How the model fits the game. The player is GT's own model (models/gt/gtplayer.glb + .json from tools/gt-player.mjs,
// kept out of anything published); BUILTIN is our own monke (models/monke.glb, tools/make_gorilla.py), only used
// where the rip isn't there (the published site).
const BUILTIN = {
  headScale: HEAD_SCALE, // the head bone's scale
  cosScale: 1, cosOffset: [0, 0, 0], // hats/face items: scale + offset in head space, to fit this head
  badgePos: [BADGE_POS.x, BADGE_POS.y, BADGE_POS.z], badgeTilt: BADGE_TILT,
  palmDist: PALM_DIST, tagY: 0.42 * HEAD_SCALE, fpBack: FP_BACK, fpDown: FP_DOWN, furGain: 1, furMap: null,
  thumbOut: true, // this monke's 3-digit hands lie flat with the thumbs out to the sides (else: thumbs up, palms in)
  hands: {
    R: { indexTip: INDEX_TIP.toArray(), restDown: [0, -1, 0], restThumb: [0, 0, -1] },
    L: { indexTip: [-INDEX_TIP.x, INDEX_TIP.y, INDEX_TIP.z], restDown: [0, -1, 0], restThumb: [0, 0, -1] },
  },
  mats: {},
  // GT's City cosmetics (js/gtcos.js) on our own monke: a rough fit (the player model below is exact)
  gtHead: gtFit(0, -0.22, 0.045),
  gtBody: gtFit(0, -0.3, 0.0),
};
let MODEL = BUILTIN;
// GT item frames (front +Z) -> this model (front -Z): turn half way round, then move into place
function gtFit(x, y, z) {
  return new THREE.Matrix4().makeTranslation(x, y, z).multiply(new THREE.Matrix4().makeRotationY(Math.PI));
}
// Held things are gripped like GT's (its first-person view of the lava stick): the right hand (already thumb-up, palm
// in) closes into a fist and the item runs up through the fist and out past the thumb, leaning forward. All of it is
// fixed in the hand frame (the controller's pointer ray, see update: -Z where it points, +Y up), so the item turns
// with the hand and stays in the fingers.
const FIST_CURL = 1.75, THUMB_CURL = 1.35; // radians the fingers / thumb close by
// GT's own model: its fingers move the way GT's VRRig moves them (VRMapIndex / Middle / Thumb): the index with the
// trigger (0.1 for touching it + 0.9 x pulled), the middle finger with the grip, the thumb shut on A / B (X / Y) and a
// little on touching them; each joint turns from its rest towards its closed angle. GT's own angles aren't in the
// rip (NosDump's rig.json has them: tools/gt-player.mjs puts them in gtplayer.json as fingers) - until then these:
// closed = the joint bent about its own Z (index / middle; the left hand +, the right -) or X (thumb) by these
const GT_FINGERS = {
  index: { bones: ['f_index.01', 'f_index.02', 'f_index.03'], axis: 'z', deg: [62, 78, 58] },
  middle: { bones: ['f_middle.01', 'f_middle.02', 'f_middle.03'], axis: 'z', deg: [66, 80, 60] },
  thumb: { bones: ['thumb.02', 'thumb.03'], axis: 'x', deg: [38, 52] },
};
const FINGER_RATE = 18; // how fast fingers follow (GT lerps them a bit each frame)
const _fq = new THREE.Quaternion(), _fax = new THREE.Vector3();
const FIST_TILT = 0.45; // held items lean forward out of the fist this much (a real grip isn't square to the forearm)
// where the fist's hole is from the palm point, in the hand frame (the right palm faces -X)
const FIST_AT = new THREE.Vector3(-0.03, 0, -0.025);
// The mod stick: shaft (-Z) -> up (+Y), fork (+Y) -> inward (-X), the top leaned out 8 deg, then forward
const STICK_HOLD = new THREE.Matrix4().makeRotationX(-FIST_TILT).multiply(new THREE.Matrix4().makeRotationZ(-0.14)).multiply(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, 1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, -1, 0)));
export async function loadGorillaModel() {
  const loader = new GLTFLoader();
  // GT's own model
  try {
    const [gltf, info] = await Promise.all([
      loader.loadAsync('models/gt/gtplayer.glb'),
      fetch('models/gt/gtplayer.json').then((r) => (r.ok ? r.json() : Promise.reject(new Error('no gtplayer.json')))),
    ]);
    TEMPLATE = gltf.scene;
    MODEL = fitGTModel(info, gltf.scene);
    MODEL_SCALE = 1;
    return;
  } catch {}
  TEMPLATE = (await loader.loadAsync('models/monke.glb')).scene;
  MODEL = BUILTIN;
}
// cosmetics were made for our monke's head (eyes x +-0.062, eye surface z -0.105, crest top y 0.20): scale and
// shift them onto the converted head; the badge pins where the chest really is
function fitPlayerModel(info, scene) {
  const ex = Math.abs(info.eyes[0][0]);
  const top = info.headTop ? info.headTop[1] : 0.2;
  const f = (ex / 0.062 + top / 0.2) / 2;
  const face = info.faceFront ? info.faceFront[2] : 0;
  const mats = {};
  let furMap = null;
  scene.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (m.name === 'Fur') furMap = m.map || null;
    else if (!mats[m.name]) mats[m.name] = new THREE.MeshLambertMaterial({ map: m.map || null, color: m.map ? 0xffffff : m.color, flatShading: true });
  });
  if (furMap) furMap.colorSpace = THREE.SRGBColorSpace;
  return {
    headScale: 1,
    cosScale: f,
    cosOffset: [0, top - 0.2 * f, face + 0.105 * f],
    badgePos: info.badge ? [info.badge[0], info.badge[1], info.badge[2] - 0.004] : BUILTIN.badgePos,
    badgeTilt: 0.12,
    palmDist: info.handR.palmDist,
    tagY: top + 0.22,
    fpBack: 0.12,
    fpDown: 0.04,
    // GT City cosmetics. The City display head is the very same mesh as this model's head (same slice widths
    // to the millimetre): hats/face items sit 0.2396 lower and 0.149 further back once turned round. GT's tees
    // are this torso's size; the body frame sits 0.30 below the eyes.
    gtHead: gtFit(0.007, -0.2396, 0.149),
    gtBody: gtFit(0.011, -0.3, 0.136),
    furGain: 1.9, // the model's fur texture is a mid grey; brighten it so the player's colour reads true
    furMap,
    thumbOut: false, // thumbs up, palms facing each other (user: "palms facing in towards each other")
    hands: { R: info.handR, L: info.handL },
    mats,
  };
}

// GT's own player model: measured by tools/gt-player.mjs (fitPlayerModel above reads that), plus the bone aliases (our names ->
// GT's) and GT's look - smooth shading, its own fur texture at its own brightness, point filtered like GT's arrays
function fitGTModel(info, scene) {
  const m = fitPlayerModel(info, scene);
  for (const k of Object.keys(m.mats)) {
    const src = m.mats[k];
    m.mats[k] = new THREE.MeshLambertMaterial({ map: src.map, color: src.color, alphaTest: k === 'FaceTex' ? 0.5 : 0 });
    if (src.map) src.map.magFilter = THREE.NearestFilter;
    src.dispose();
  }
  if (m.furMap) m.furMap.magFilter = THREE.NearestFilter;
  const mouth = info.mouth ? { ...info.mouth, map: gtTexture('models/gt/' + info.mouth.tex) } : null;
  // in first person GT's body stays where it is under the head - no pushing it back out of view (the old model's)
  return { ...m, gt: true, alias: info.alias, furGain: 1, flat: false, tagY: (info.headTop?.[1] ?? 0.06) + 0.25, faceSheet: info.faceSheet, faceST: info.faceST || [1, 1, 0, 0], mouth, fingers: info.fingers, fpBack: 0, fpDown: 0 };
}

// Each GT gorilla's own face: GT's face material plus its mouth (the face shader's _MOUTHCOMP): a cell of the mouth sheet
// over the face at the face's own uvs (Unity's, v up) * the sheet's scale + the cell's offset - the first flap level's
// while quiet (there's no voice chat to flap it with). A face swap item puts its own face texture and / or mouth sheet
// on (setFaceSwap).
function makeFace(src) {
  const mat = src.clone();
  const [fsx, fsy, fox, foy] = MODEL.faceST, mo = MODEL.mouth;
  const u = (mat.userData.face = {
    mouthMap: { value: mo?.map || null },
    mouthScale: { value: new THREE.Vector2(...(mo?.scale || [0.5, 0.5])) },
    mouthCell: { value: new THREE.Vector2(...(mo?.levels[0]?.faces[0] || [0, 0])) },
    faceST: { value: new THREE.Vector4(fsx, fsy, fox, foy) },
  });
  if (!mo) return mat;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <uv_pars_vertex>', '#include <uv_pars_vertex>\nvarying vec2 vFaceUv;').replace('#include <uv_vertex>', '#include <uv_vertex>\nvFaceUv = uv;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <map_pars_fragment>', '#include <map_pars_fragment>\nvarying vec2 vFaceUv;\nuniform sampler2D mouthMap;\nuniform vec2 mouthScale, mouthCell;\nuniform vec4 faceST;')
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // the face mesh's uvs are glTF's (top down) with the face's tiling baked in: back to Unity's, then into the sheet
        vec2 uv0 = vec2((vFaceUv.x - faceST.z) / faceST.x, (1.0 - vFaceUv.y - faceST.w) / faceST.y);
        vec4 mouth = texture2D(mouthMap, vec2(uv0.x * mouthScale.x + mouthCell.x, 1.0 - (uv0.y * mouthScale.y + mouthCell.y)));
        diffuseColor.rgb = mix(diffuseColor.rgb, mouth.rgb, mouth.a);
        diffuseColor.a = max(diffuseColor.a, mouth.a);`,
      );
  };
  return mat;
}
// a GT texture (top down, sRGB, point filtered like GT's), loaded once
const GT_TEX = 'models/gt/cos/tex/'; // the cosmetics' textures (tools/gt-cosmetics.mjs)
const gtTextures = new Map();
function gtTexture(url) {
  if (!gtTextures.has(url)) {
    const t = new THREE.TextureLoader().load(url);
    t.flipY = false;
    t.colorSpace = THREE.SRGBColorSpace;
    t.magFilter = THREE.NearestFilter;
    gtTextures.set(url, t);
  }
  return gtTextures.get(url);
}

// GT's fur: a soft, blotchy grey camo noise that the player's colour tints.
function makeFurTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#e4e4e4';
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 260; i++) {
    const x = Math.random() * 128, y = Math.random() * 128, r = 3 + Math.random() * 12;
    const v = Math.random() < 0.5 ? 255 : 175 + Math.random() * 40;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, `rgba(${v},${v},${v},0.35)`);
    grd.addColorStop(1, `rgba(${v},${v},${v},0)`);
    g.fillStyle = grd;
    for (const dx of [-128, 0, 128]) for (const dy of [-128, 0, 128]) {
      g.beginPath();
      g.arc(x + dx, y + dy, r, 0, Math.PI * 2);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(2, 2);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
const FUR_TEX = makeFurTexture();

// Procedural lava skin for tagged players.
function makeLavaTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#7a1405';
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 70; i++) {
    const x = Math.random() * 128, y = Math.random() * 128, r = 4 + Math.random() * 14;
    const grd = g.createRadialGradient(x, y, 0, x, y, r);
    grd.addColorStop(0, 'rgba(255,214,90,0.95)');
    grd.addColorStop(0.45, 'rgba(255,110,20,0.7)');
    grd.addColorStop(1, 'rgba(255,60,0,0)');
    g.fillStyle = grd;
    for (const dx of [-128, 0, 128]) for (const dy of [-128, 0, 128]) {
      g.beginPath();
      g.arc(x + dx, y + dy, r, 0, Math.PI * 2);
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const lavaTex = makeLavaTexture();
export const LAVA = new THREE.MeshLambertMaterial({ map: lavaTex, emissive: 0xff4a10, emissiveMap: lavaTex, emissiveIntensity: 0.9, flatShading: true });
// GT's other skins: rock ("it" in classic tag), ice (frozen / out of the hunt), snow (freeze tag's it), and
// stealth (ambush / ghost infected, as the survivors see them: a faint dark shimmer)
function speckleTexture(base, dots, n, r0, r1) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, 128, 128);
  for (let i = 0; i < n; i++) {
    g.fillStyle = dots[i % dots.length];
    const x = Math.random() * 128, y = Math.random() * 128, r = r0 + Math.random() * (r1 - r0);
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
export const LOOKS = {
  rock: new THREE.MeshLambertMaterial({ map: speckleTexture('#6f6a63', ['#57534d', '#8a857c', '#4a4743'], 90, 2, 7), flatShading: true }),
  ice: new THREE.MeshLambertMaterial({ map: speckleTexture('#9fdcff', ['#d8f3ff', '#7cc6f2', '#ffffff'], 70, 1, 5), emissive: 0x2a6f9a, emissiveIntensity: 0.35, transparent: true, opacity: 0.85, flatShading: true }),
  snow: new THREE.MeshLambertMaterial({ map: speckleTexture('#e9f6ff', ['#ffffff', '#b9dcf5', '#cfe9ff'], 120, 1, 3), emissive: 0x6fa8d0, emissiveIntensity: 0.25, flatShading: true }),
  stealth: new THREE.MeshBasicMaterial({ color: 0x0a0a10, transparent: true, opacity: 0.12, depthWrite: false }),
};
export function animateLava(t) {
  lavaTex.offset.set(t * 0.03, t * 0.05);
  LAVA.emissiveIntensity = 0.75 + Math.sin(t * 3) * 0.2;
}
// GT's grey face mask and chest patch (the same on every monke, whatever colour they pick)
const FACE = new THREE.MeshLambertMaterial({ color: 0x6c6c72, map: FUR_TEX, flatShading: true });
const SOCKET = new THREE.MeshLambertMaterial({ color: 0x232327, flatShading: true });
const EYE = new THREE.MeshLambertMaterial({ color: 0xf2f2ee, emissive: 0x2a2a2a, flatShading: true });
const PUPIL = new THREE.MeshBasicMaterial({ color: 0x0b0b0b });

const SHADOW = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.28, depthWrite: false });
const SHADOW_GEO = new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2);

function nameTexture(name, color) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  g.font = `700 64px ${FONT}`;
  const tw = g.measureText(name).width;
  if (tw > 480) g.font = `700 ${Math.floor((64 * 480) / tw)}px ${FONT}`; // long dummy names
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 12;
  g.strokeStyle = 'rgba(0,0,0,0.75)';
  g.strokeText(name, 256, 66);
  g.fillStyle = color;
  g.fillText(name, 256, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _a = new THREE.Vector3();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const Y = new THREE.Vector3(0, 1, 0);

export class Gorilla {
  constructor(scene, { color = 0x6b4a3a, name = '', local = false } = {}) {
    this.scene = scene;
    this.local = local;
    this.root = new THREE.Group();
    scene.add(this.root);
    // GT's camera frame (its CosmeticsHeadTarget): your own first-person cosmetic parts ride it (js/gtitems.js)
    this.fpvHead = new THREE.Object3D();
    this.root.add(this.fpvHead);
    this.model = SkeletonUtils.clone(TEMPLATE);
    this.model.scale.setScalar(MODEL_SCALE);
    this.root.add(this.model);
    this.fur = new THREE.MeshLambertMaterial({ color, map: MODEL.furMap || FUR_TEX, flatShading: MODEL.flat !== false });
    this.fur.color.multiplyScalar(MODEL.furGain);
    this.furMeshes = [];
    this.bodyMeshes = []; // GT's gorilla body (fur + chest): a fur cosmetic swaps it for its own (applySkin)
    this.skinParts = [];
    this.model.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false; // stretched arms leave the bind-pose bounds
      const n = o.material.name;
      if (o.isSkinnedMesh && (n === 'Fur' || n === 'ChestTex')) this.bodyMeshes.push(o);
      if (n === 'Fur') {
        o.material = this.fur;
        this.furMeshes.push(o);
      } else if (MODEL.gt && n === 'FaceTex') o.material = this.face = makeFace(MODEL.mats[n]);
      else if (MODEL.mats[n]) o.material = MODEL.mats[n]; // a converted model's own textures (face, chest)
      else if (n === 'Eye') o.material = EYE;
      else if (n === 'Pupil') o.material = PUPIL;
      else if (n === 'Socket') o.material = SOCKET;
      else o.material = FACE;
    });
    this.bones = {};
    if (MODEL.gt) {
      // GT's rig: every node by its own name (three strips the dots from .name), and our names for the bones we move
      this.model.traverse((o) => !o.isMesh && (this.bones[o.userData.name || o.name] ||= o));
      for (const [ours, gt] of Object.entries(MODEL.alias || {})) if (this.bones[gt]) this.bones[ours] = this.bones[gt];
    } else this.model.traverse((o) => o.isBone && (this.bones[o.name] = o));
    this.rest = new Map();
    for (const b of Object.values(this.bones)) this.rest.set(b, { q: b.quaternion.clone(), p: b.position.clone() });
    this.model.updateMatrixWorld(true);
    // rest data in model space
    const headRestWorld = this.bones.Head.getWorldQuaternion(new THREE.Quaternion());
    this.headRest = headRestWorld;
    // cosmetics: hats/face items ride the head bone (axes reset to model space), badges pin to the chest
    this.headSlot = new THREE.Group();
    this.headSlot.quaternion.copy(headRestWorld).invert();
    this.bones.Head.add(this.headSlot);
    this.bones.Head.scale.setScalar(MODEL.headScale);
    // hats and face items sit in here, fitted to this model's head
    this.cosRoot = new THREE.Group();
    this.cosRoot.scale.setScalar(MODEL.cosScale);
    this.cosRoot.position.fromArray(MODEL.cosOffset);
    this.headSlot.add(this.cosRoot);
    this.chestSlot = new THREE.Group();
    this.model.add(this.chestSlot);
    // holdables live in world space at the right palm and turn with the controller (the wrist)
    this.holdSlot = new THREE.Group();
    scene.add(this.holdSlot);
    this.holdQ = new THREE.Quaternion(); // the right hand's frame this update (before it turns into a fist)
    // items docked on the left forearm (the sticks): world space, laid along the arm every update
    this.armSlot = new THREE.Group();
    scene.add(this.armSlot);
    // a forearm stick (our own, not a GT item) slides between the arm and the right hand by stickBlend
    this.stickBlend = 0;
    // a GT holdable going between hand and dock (js/holdables.js): its own sounds / buzzes (GT's OnHeld / OnDocked)
    this.onHoldChange = (h, wasInHand) => isModStick(h.id) && modStickHeld(this, h, !wasInHand);
    this.cosParts = [];
    this.cosAnim = [];
    this.cosKey = '';
    this.arms = ['L', 'R'].map((s) => {
      const up = this.bones['UpperArm_' + s], fore = this.bones['ForeArm_' + s], hand = this.bones['Hand_' + s];
      const side = s === 'R' ? 1 : -1;
      const hi = MODEL.hands[s];
      // a marker riding the hand bone at the index fingertip
      const tip = new THREE.Object3D();
      tip.position.copy(hand.worldToLocal(new THREE.Vector3().fromArray(hi.indexTip).multiplyScalar(MODEL_SCALE)));
      hand.add(tip);
      // the hand's rest axes (fingers' direction, thumb side) for turning it with the controller. With finger bones
      // they come from the mesh itself: wrist -> between the fingertips, and the line across the fingertips (pinky ->
      // index, the thumb's side). The thumb sticks out of the palm's plane, so levelling the hand by it tilted the
      // whole hand 40 deg; levelling it by the fingertips makes it lie flat.
      const ax = hi.axes || (hi.axes = this.handAxes(s));
      const rd = new THREE.Vector3().fromArray(ax ? ax.down : hi.restDown).normalize();
      const rt = new THREE.Vector3().fromArray(ax ? ax.thumb : hi.restThumb);
      rt.addScaledVector(rd, -rt.dot(rd)).normalize();
      const restBasis = new THREE.Matrix4().makeBasis(rd, rt, new THREE.Vector3().crossVectors(rd, rt)).transpose();
      // bone lengths in world units; the hand's rest rotation (model space) for turning it with the controller
      const fingers = ['Index_', 'Pinky_'].map((n) => this.bones[n + s]).filter(Boolean);
      // GT's finger chains, each joint with its rest and closed local rotations
      const gtF = MODEL.gt
        ? Object.entries(MODEL.fingers || GT_FINGERS).map(([k, f]) => ({
            k,
            joints: f.bones.map((n, j) => {
              const b = this.bones[n + '.' + s];
              if (!b) return null;
              const rest = b.quaternion.clone();
              let closed;
              if (f.closed) closed = new THREE.Quaternion().fromArray(f.closed[s][j]);
              else {
                const sign = f.axis === 'z' ? (s === 'L' ? 1 : -1) : 1;
                closed = rest.clone().multiply(_fq.setFromAxisAngle(_fax.set(f.axis === 'x' ? 1 : 0, 0, f.axis === 'z' ? 1 : 0), (sign * f.deg[j] * Math.PI) / 180));
              }
              const open = f.start ? new THREE.Quaternion().fromArray(f.start[s][j]) : rest;
              return { b, open, closed };
            }).filter(Boolean),
            t: 0,
          }))
        : null;
      return { gtF, up, fore, hand, tip, fingers, palm: new THREE.Vector3(0, -1, 0), thumbSide: new THREE.Vector3(0, 1, 0), foreP: hi.foreP || (hi.foreP = this.foreProfile(s)), thumb: this.bones['Thumb_' + s], restBasis, rest0: hand.getWorldQuaternion(new THREE.Quaternion()), L1: fore.position.length() * MODEL_SCALE, L2: hand.position.length() * MODEL_SCALE, side };
    });

    // the upper arms' rest pose in model space (tee sleeves ride them)
    const invModel = new THREE.Matrix4().copy(this.model.matrixWorld).invert();
    this.boneRest = {};
    for (const n of ['UpperArm_L', 'UpperArm_R']) if (this.bones[n]) this.boneRest[n] = invModel.clone().multiply(this.bones[n].matrixWorld);
    this.balloon = null;
    // GT's finger inputs per hand: [index, middle, thumb], 0..1 (main.js from your controllers, game.js from the network)
    this.fingerT = [[0, 0, 0], [0, 0, 0]];
    // GT's mod stick (js/modstick.js): bonks counts this player's bonks (synced); onHaptic(hand, strength, ms) and
    // bonkBodies() (the other players' heads) are set on your own monke only
    this.bonks = 0;
    this.onHaptic = null;
    this.bonkBodies = null;

    this.shadow = new THREE.Mesh(SHADOW_GEO, SHADOW);
    this.shadow.renderOrder = 1;
    scene.add(this.shadow);
    this.tag = null;
    this.bodyYaw = 0;
    this.size = 1; // GT's size changers (setSize)
    this.tagged = false;
    this.firstPerson = false;
    this.setName(name, color);
  }

  setCosmetics(cos) {
    const key = JSON.stringify(cos || {});
    if (key === this.cosKey) return;
    this.cosKey = key;
    this.lastCos = cos;
    // GT's own cosmetics (cos.gt: GT slot -> item id) on GT's rig, with the real GT staff items picked in our own
    // slots (BY_ID[..].gtid: the admin badge, the mod stick...) in their GT slots
    this.gtWorn?.dispose();
    const outfit = { ...(cos?.gt || {}) };
    for (const slot of SLOTS) if (BY_ID[cos?.[slot]]?.gtid) outfit[BY_ID[cos[slot]].gtSlot] = BY_ID[cos[slot]].gtid;
    this.gtWorn = MODEL.gt && Object.keys(outfit).length ? wearOutfit(outfit, this.bones, this.root, null, this.firstPerson ? this.fpvHead : null) : null;
    this.gtWorn?.setColor(this.color); // (items in the wearer's colour)
    this.applySkin(MODEL.gt ? outfit.fur : null);
    this.setFaceSwap(this.gtWorn?.face, this.gtWorn?.mouth);
    for (const g of this.cosParts) {
      g.parent?.remove(g);
      if (!g.userData.fromModel) g.traverse((o) => o.geometry?.dispose()); // model items share their geometry
    }
    this.cosParts = [];
    this.cosAnim = [];
    this.dropBalloon();
    this.stickBlend = 0;
    for (const slot of SLOTS) {
      if (BY_ID[cos?.[slot]]?.grab) continue; // a real object (the camera) - js/camera.js handles it
      if (BY_ID[cos?.[slot]]?.gtid) continue; // a real GT item: on GT's rig, above
      const g = cos?.[slot] && buildCosmetic(cos[slot]);
      if (!g) continue;
      const gt = g.userData.gt;
      if (gt === 'head') {
        // GT hats and face items: placed as on a City display head, which is this head
        g.applyMatrix4(MODEL.gtHead);
        this.headSlot.add(g);
      } else if (gt === 'body' || gt === 'tee') {
        g.applyMatrix4(MODEL.gtBody);
        this.chestSlot.add(g);
        if (gt === 'tee') this.sleeves(g);
      } else if (gt === 'flag') {
        // the pole stands up out of the fist, gripped a little way up from its foot, the flag out to the side
        g.applyMatrix4(new THREE.Matrix4().makeRotationX(-FIST_TILT).multiply(new THREE.Matrix4().makeTranslation(0, -0.15, 0)));
        this.holdSlot.add(g);
      } else if (gt === 'balloon') {
        this.addBalloon(g);
        continue;
      } else if (slot === 'badge') {
        g.position.fromArray(MODEL.badgePos);
        g.rotation.x = MODEL.badgeTilt;
        // model badges are real-size; the chest slot is inside the scaled model, so undo that
        g.scale.setScalar(g.userData.fromModel ? 1 / MODEL_SCALE : 1.5);
        this.chestSlot.add(g);
      } else if (slot === 'hold' && BY_ID[cos[slot]]?.dock === 'forearm') {
        // lies along the top of the left forearm, fork towards the hand
        const b = new THREE.Box3().setFromObject(g);
        this.armSlot.userData = { tip: b.min.z, len: b.max.z - b.min.z, under: -b.min.x };
        this.armSlot.add(g);
      } else if (slot === 'hold') {
        // stick-like model items (files: grip at the origin ~10% up from the butt, shaft along -Z, fork towards
        // +Y), held the way GT players hold the mod stick: straight up through the palm, the butt poking out
        // under the fist, the top leaning out a touch, the forked branch towards the body
        g.applyMatrix4(STICK_HOLD);
        this.holdSlot.add(g);
      } else this.cosRoot.add(g);
      this.cosParts.push(g);
      g.traverse((o) => (o.userData.spin || o.userData.bob) && this.cosAnim.push(o));
    }
  }

  // rest-pose hand axes measured off the skinned mesh (model space directions), or null without finger bones
  handAxes(s) {
    const hand = this.bones['Hand_' + s], wrist = hand.getWorldPosition(new THREE.Vector3());
    const tips = {};
    this.model.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      const sw = o.geometry.attributes.skinWeight, si = o.geometry.attributes.skinIndex, v = new THREE.Vector3();
      for (const n of ['Index_', 'Pinky_']) {
        const bi = o.skeleton.bones.indexOf(this.bones[n + s]);
        if (bi < 0) continue;
        for (let i = 0; i < si.count; i++) {
          let w = 0;
          for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bi) w += sw.getComponent(i, k);
          if (w < 0.5) continue;
          o.getVertexPosition(i, v).applyMatrix4(o.matrixWorld);
          if (!tips[n] || v.distanceTo(wrist) > tips[n].distanceTo(wrist)) tips[n] = v.clone();
        }
      }
    });
    if (!tips.Index_ || !tips.Pinky_) return null;
    const down = tips.Index_.clone().add(tips.Pinky_).multiplyScalar(0.5).sub(wrist).normalize();
    const thumb = tips.Index_.clone().sub(tips.Pinky_).normalize();
    return { down: down.toArray(), thumb: thumb.toArray() };
  }

  // How far the forearm's skin reaches out from its bone, in each of PROF_N directions round it (measured from the
  // bone's own X axis towards its Z), at stations PROF_T0, +PROF_DT, ... up to the wrist (fractions of the elbow ->
  // wrist length). Rest pose, world units, found by casting rays in at the forearm's own triangles: it's low-poly, oval
  // and tapers, so the sticks need the real surface to lie on it. 0 = no skin there.
  foreProfile(s) {
    const fore = this.bones['ForeArm_' + s], hand = this.bones['Hand_' + s];
    const E = fore.getWorldPosition(new THREE.Vector3()), W = hand.getWorldPosition(new THREE.Vector3());
    const A = W.clone().sub(E), L = A.length();
    A.divideScalar(L);
    const q = fore.getWorldQuaternion(new THREE.Quaternion());
    const bx = new THREE.Vector3(1, 0, 0).applyQuaternion(q), bz = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    // the forearm's (and wrist's) skin triangles - the upper arm swings away as the elbow bends
    const tris = [];
    this.model.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      const bones = [fore, hand].map((bn) => o.skeleton.bones.indexOf(bn));
      if (bones[0] < 0) return;
      const sw = o.geometry.attributes.skinWeight, si = o.geometry.attributes.skinIndex, idx = o.geometry.index;
      const on = (i) => {
        let w = 0;
        for (let k = 0; k < 4; k++) if (bones.includes(si.getComponent(i, k))) w += sw.getComponent(i, k);
        return w >= 0.5;
      };
      const n = idx ? idx.count : si.count, v = new THREE.Vector3();
      for (let t = 0; t < n; t += 3) {
        const vs = [0, 1, 2].map((j) => (idx ? idx.getX(t + j) : t + j));
        if (!vs.some(on)) continue;
        for (const i of vs) tris.push(...o.getVertexPosition(i, v).applyMatrix4(o.matrixWorld).toArray());
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(tris, 3));
    const skin = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const rc = new THREE.Raycaster(), c = new THREE.Vector3(), dir = new THREE.Vector3(), from = new THREE.Vector3();
    const h = Array.from({ length: PROF_S }, () => new Float32Array(PROF_N));
    for (let st = 0; st < PROF_S; st++) {
      c.copy(E).addScaledVector(A, (PROF_T0 + st * PROF_DT) * L);
      for (let k = 0; k < PROF_N; k++) {
        const ang = (k / PROF_N) * Math.PI * 2;
        dir.copy(bx).multiplyScalar(Math.cos(ang)).addScaledVector(bz, Math.sin(ang));
        rc.set(from.copy(c).addScaledVector(dir, 0.3), dir.negate());
        rc.far = 0.3;
        const hit = rc.intersectObject(skin, false)[0];
        h[st][k] = hit ? 0.3 - hit.distance : 0;
      }
    }
    geo.dispose();
    skin.material.dispose();
    return h;
  }
  // the sticks' dock: on top of the forearm (its thumb side; the forearm turns with the wrist),
  // the fork end just short of the wrist, the rest running back towards the elbow, resting on the highest skin under
  // it, flat to the arm
  dockOnForearm(arm) {
    const E = arm.fore.getWorldPosition(_dE), W = arm.hand.getWorldPosition(_dW);
    const A = _dA.subVectors(W, E), L = A.length() || 1;
    A.divideScalar(L);
    // the forearm's top: its thumb side (up with the controller held straight), turning with the wrist
    const U = _dU.copy(arm.thumbSide).addScaledVector(A, -arm.thumbSide.dot(A)).normalize();
    // skin height that way at each station, from the profile
    arm.fore.getWorldQuaternion(_dq).invert();
    _dv.copy(U).applyQuaternion(_dq);
    const k = (((Math.atan2(_dv.z, _dv.x) / (Math.PI * 2)) * PROF_N) % PROF_N + PROF_N) % PROF_N, i0 = Math.floor(k), f = k - i0, i1 = (i0 + 1) % PROF_N;
    const d = this.armSlot.userData;
    // measured along the forearm's real length: when the arm stretches to reach, the forearm's skin stays near the
    // elbow and the stretch opens up past it, so the stick stays on the forearm
    const Lr = arm.L2;
    const tEnd = PROF_END, tStart = tEnd - d.len / Lr;
    let n = 0;
    for (let s = 0; s < PROF_S; s++) {
      const t = PROF_T0 + s * PROF_DT;
      if (t < tStart - PROF_DT / 2 || t > tEnd + PROF_DT / 2) continue;
      _st[n] = t * Lr;
      _sh[n++] = arm.foreP[s][i0] * (1 - f) + arm.foreP[s][i1] * f;
    }
    // the line the stick lies along: follows the forearm's taper (least squares through the skin under it), then
    // raised until it rests on the skin, sinking at most STICK_SINK into the fur
    let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
    for (let i = 0; i < n; i++) {
      if (_sh[i] <= 0) continue; // no skin there
      sx += _st[i];
      sy += _sh[i];
      sxx += _st[i] * _st[i];
      sxy += _st[i] * _sh[i];
      m++;
    }
    const den = m * sxx - sx * sx;
    const bestB = m > 1 && Math.abs(den) > 1e-9 ? (m * sxy - sx * sy) / den : 0;
    let bestA = m ? (sy - bestB * sx) / m : 0.05, lift = -Infinity;
    for (let i = 0; i < n; i++) if (_sh[i] > 0) lift = Math.max(lift, _sh[i] - (bestA + bestB * _st[i]));
    if (isFinite(lift)) bestA += lift - STICK_SINK;
    // the line (h = bestA + bestB * distance from the elbow along A): butt -> fork along it, the fork's tip at tEnd
    const U0 = _dU2.copy(U), xEnd = tEnd * Lr;
    const tipPt = _dW.copy(E).addScaledVector(A, xEnd).addScaledVector(U0, bestA + bestB * xEnd);
    const S = _dZ.copy(A).addScaledVector(U0, bestB).normalize();
    U.addScaledVector(S, -U.dot(S)).normalize();
    _dm.makeBasis(U, _dY.crossVectors(S, U).negate(), _dm2.copy(S).negate()); // item X (thin side) -> U, -Z -> S
    this.armSlot.quaternion.setFromRotationMatrix(_dm);
    // the item's tip (z = d.tip) on the line, its underside on the skin
    this.armSlot.position.copy(tipPt).addScaledVector(U, d.under).addScaledVector(S, d.tip);
  }

  // the GT holdable in hand 0 (left) / 1 (right), if any (js/holdables.js)
  heldIn(hand) {
    return this.gtWorn?.holdables.find((h) => h.state === (hand ? 'R' : 'L')) || null;
  }
  // is a GT holdable in either hand? (goes out in the state's flags as bit 9 too)
  get stickHeld() {
    return !!this.gtWorn?.holdables.some((h) => h.state !== 'dock');
  }
  // is the right hand holding something (a held item, a balloon's string, a GT holdable)?
  holding() {
    return this.holdSlot.children.length > 0 || !!this.balloon || !!this.heldIn(1);
  }
  // the sim's dummies: the first GT holdable into the right hand (true) or back on its dock
  setStickHeld(on) {
    const h = this.gtWorn?.holdables[0];
    if (h) setHold(this.gtWorn, h, on ? 'R' : 'dock', h.zone, this.onHoldChange);
  }
  // where this monke's GT holdables are, to send / as received (js/holdables.js)
  holdBits() {
    return holdBits(this.gtWorn);
  }
  applyHold(flags) {
    if (this.gtWorn) applyHoldBits(this.gtWorn, flags, this.onHoldChange);
  }
  // someone else's mod stick bonked a player (their synced bonk count changed)
  bonked() {
    modStickBonked(this);
  }
  // how far a point is from our own stick lying on the forearm (Infinity if there's none there to take)
  stickGrabDist(p) {
    if (!this.armSlot.children.length || this.stickHeld || this.stickBlend > 0) return Infinity;
    const d = this.armSlot.userData;
    this.armSlot.updateMatrixWorld();
    _sa.set(0, 0, d.tip).applyMatrix4(this.armSlot.matrixWorld);
    _sb.set(0, 0, d.tip + d.len).applyMatrix4(this.armSlot.matrixWorld);
    return _sl.set(_sa, _sb).closestPointToPoint(p, true, _sc).distanceTo(p);
  }
  // GT's fingers: each finger towards its input, joint by joint from open to closed. Holding something is gripping, so
  // the middle finger (the grip's) is shut then even without inputs (a dummy, a bot); index and thumb stay free (GT's
  // mod stick spins on the thumb)
  gtFingers(arm, t, fist, dt) {
    const k = 1 - Math.exp(-FINGER_RATE * Math.min(dt, 0.1));
    for (const f of arm.gtF) {
      const want = f.k === 'index' ? t[0] : f.k === 'middle' ? (fist ? 1 : t[1]) : t[2];
      f.t += (want - f.t) * k;
      for (const j of f.joints) j.b.quaternion.slerpQuaternions(j.open, j.closed, f.t);
    }
  }
  // fingers and thumb at rest, or closed into a fist: each turns about its own base towards the palm. HD / HT (the
  // hand's finger and thumb directions, world space) are this frame's, set just before
  curl(arm, closed) {
    for (const b of [...arm.fingers, arm.thumb]) if (b) b.quaternion.copy(this.rest.get(b).q);
    if (!closed) {
      for (const b of [...arm.fingers, arm.thumb]) b?.updateMatrixWorld(true);
      return;
    }
    // the palm faces thumb x fingers on a right hand, fingers x thumb on a left one
    if (arm.side > 0) HV.crossVectors(HT, HD);
    else HV.crossVectors(HD, HT);
    for (const b of [...arm.fingers, arm.thumb]) {
      if (!b) continue;
      // (in its parent's space: the hand, or GT's palm bones)
      b.parent.getWorldQuaternion(_q);
      const toLocal = _q2.copy(_q).invert();
      const along = b === arm.thumb ? HT : HD;
      _cv.crossVectors(along, HV).normalize();
      _cq.setFromAxisAngle(_cv, b === arm.thumb ? THUMB_CURL : FIST_CURL);
      // world rotation = curl * (parent * rest local); back into the parent's space
      b.quaternion.premultiply(_q).premultiply(_cq).premultiply(toLocal);
      b.updateMatrixWorld(true);
    }
  }

  // A tee's sleeves ride the upper arms: move each from the tee onto its arm bone, keeping where it sits at rest
  sleeves(tee) {
    for (const m of [...tee.children]) {
      const side = /Larm/.test(m.name) ? 'L' : /Rarm/.test(m.name) ? 'R' : null;
      const bone = side && this.bones['UpperArm_' + side];
      if (!bone || !this.boneRest['UpperArm_' + side]) continue;
      m.updateMatrix();
      const local = this.boneRest['UpperArm_' + side].clone().invert().multiply(MODEL.gtBody).multiply(m.matrix);
      tee.remove(m);
      local.decompose(m.position, m.quaternion, m.scale);
      m.userData.fromModel = true;
      bone.add(m);
      this.cosParts.push(m);
    }
  }

  // GT balloons: on a string from the fist, floating up and bobbing behind your hand; popBalloon() bursts it and
  // a new one grows back a few seconds later
  addBalloon(g) {
    const box = new THREE.Box3().setFromObject(g);
    const string = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), STRING);
    string.frustumCulled = false;
    g.traverse((o) => (o.frustumCulled = false));
    this.scene.add(g, string);
    this.balloon = { g, string, knot: box.min.y + 0.01, r: Math.max(0.12, box.getSize(_v).length() * 0.3), p: null, vel: new THREE.Vector3(), popped: 0, grow: 1 };
  }
  dropBalloon() {
    const b = this.balloon;
    if (!b) return;
    this.scene.remove(b.g, b.string);
    b.string.geometry.dispose();
    this.balloon = null;
  }
  // world position of the balloon (null while it's popped) and how close counts as touching it
  balloonAt() {
    const b = this.balloon;
    return b && !b.popped && b.p ? { pos: b.p, r: b.r } : null;
  }
  popBalloon() {
    const b = this.balloon;
    if (!b || b.popped || !b.p) return false;
    b.popped = 3; // seconds until the new one
    b.g.visible = b.string.visible = false;
    popSound(b.p);
    return true;
  }
  updateBalloon(dt, hand, yaw) {
    const b = this.balloon;
    if (b.popped) {
      b.popped = Math.max(0, b.popped - dt);
      if (b.popped) return;
      b.p = null; // grow a new one
      b.grow = 0;
    }
    const L = 1.0; // string length: floats just above your head when your hand hangs down
    if (!b.p) {
      b.p = hand.clone().add(_v.set(0, L * 0.6, 0));
      b.vel.set(0, 0, 0);
      b.hand = hand.clone();
    }
    // the hand's speed: the balloon's sway is damped relative to it, so it rides along above a running monke
    // instead of being dragged down behind it
    const hv = _b.subVectors(hand, b.hand).divideScalar(Math.max(dt, 1e-3));
    if (hv.lengthSq() > 400) hv.set(0, 0, 0); // teleported
    b.hand.copy(hand);
    // floats up to the end of its string: a strong pull up there, a little bob, a slight trail when moving
    _w.copy(hand).add(_v.set(0, L, 0));
    b.vel.addScaledVector(_a.subVectors(_w, b.p), 40 * dt);
    _v.subVectors(b.vel, hv).multiplyScalar(Math.exp(-4 * dt));
    b.vel.copy(hv).add(_v).multiplyScalar(Math.exp(-0.6 * dt));
    b.p.addScaledVector(b.vel, dt);
    _a.subVectors(b.p, hand);
    const d = _a.length();
    if (d > L) {
      b.p.copy(hand).addScaledVector(_a, L / d);
      b.vel.addScaledVector(_a, -b.vel.dot(_a) / (d * d)); // the taut string takes out the outward speed
    }
    b.grow = Math.min(1, b.grow + dt * 2.5);
    const sc = b.grow < 1 ? 0.3 + 0.7 * b.grow : 1;
    // leans along the string, faces where you face
    _a.subVectors(b.p, hand).normalize();
    _q.setFromUnitVectors(Y, _a);
    _q2.setFromAxisAngle(Y, yaw + Math.PI);
    b.g.quaternion.copy(_q).multiply(_q2);
    b.g.position.copy(b.p);
    b.g.scale.setScalar(sc);
    b.g.visible = b.string.visible = this.root.visible;
    const pos = b.string.geometry.attributes.position;
    pos.setXYZ(0, hand.x, hand.y, hand.z);
    _w.set(0, b.knot * sc, 0).applyQuaternion(b.g.quaternion).add(b.p);
    pos.setXYZ(1, _w.x, _w.y, _w.z);
    pos.needsUpdate = true;
  }

  setColor(color) {
    this.fur.color.setHex(color).multiplyScalar(MODEL.furGain);
    this.color = color;
    this.gtWorn?.setColor(color);
    if (this.name != null) this.setName(this.name, color);
  }
  setName(name, color = this.color) {
    this.name = name;
    this.color = color;
    if (this.local) return;
    if (!this.tag) {
      this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ depthWrite: false, transparent: true }));
      this.tag.scale.set(0.62, 0.155, 1);
      this.scene.add(this.tag);
    }
    this.tag.material.map?.dispose();
    this.tag.material.map = nameTexture(name, this.tagged ? '#ffb36b' : '#ffffff');
    this.tag.material.needsUpdate = true;
  }
  setTagged(on) {
    this.setLook(on ? 'lava' : null);
  }
  // null (your colour), 'lava', 'rock', 'ice', 'snow' or 'stealth' (GT's game-mode skins)
  // a fur (GT's GorillaSkin): its own body mesh and materials instead of GT's gorilla in your colour. A game mode's
  // look (lava, ice...) goes over it, as GT's mode skins do.
  applySkin(id) {
    id = id || null;
    if (id === this.skinId) return;
    this.skinId = id;
    for (const m of this.skinParts) m.parent?.remove(m);
    this.skinParts = [];
    this.showSkin();
    if (!id) return;
    loadSkin(id).then((sk) => {
      if (!sk || this.skinId !== id || !sk.skin) return;
      const bones = sk.skin.bones.map((n) => this.bones[n] || this.bones.body);
      const skeleton = new THREE.Skeleton(bones, sk.skin.bind.map((m) => new THREE.Matrix4().fromArray(m)));
      for (const p of sk.parts) {
        const m = new THREE.SkinnedMesh(p.geometry, p.chest ? sk.chest : sk.body);
        m.bindMode = 'detached';
        m.bind(skeleton, new THREE.Matrix4());
        m.frustumCulled = false;
        this.root.add(m);
        this.skinParts.push(m);
      }
      this.showSkin();
    });
  }
  // a face swap item's own face texture and / or sheet of mouths (GT's GorillaFace/MouthTextureReplacement), else GT's
  setFaceSwap(face, mouth) {
    if (!this.face) return;
    if (face) {
      // its tiling against the one baked into the face mesh's uvs (Unity's scale + offset, v up)
      const t = gtTexture(GT_TEX + face.tex), [dsx, dsy, dox, doy] = MODEL.faceST, [sx, sy, ox, oy] = face.st;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(sx / dsx, sy / dsy);
      t.offset.set(ox - (dox * sx) / dsx, 1 - ((1 - doy) * sy) / dsy - oy);
      this.face.map = t;
    } else this.face.map = MODEL.mats.FaceTex.map;
    this.face.userData.face.mouthMap.value = mouth ? gtTexture(GT_TEX + mouth) : MODEL.mouth?.map || null;
  }
  showSkin() {
    const on = this.skinParts.length > 0 && !this.look;
    for (const m of this.skinParts) m.visible = on;
    for (const m of this.bodyMeshes) m.visible = !on;
  }
  setLook(look) {
    if (look === this.look) return;
    this.look = look;
    this.showSkin();
    const was = this.tagged;
    this.tagged = look === 'lava' || look === 'rock' || look === 'snow';
    const mat = look === 'lava' ? LAVA : LOOKS[look] || this.fur;
    for (const m of this.furMeshes) m.material = mat;
    // the stealthy are hard to see: no name tag, nothing worn shows
    if (this.tag) this.tag.visible = look !== 'stealth';
    if (this.cosRoot) this.cosRoot.visible = look !== 'stealth';
    if (this.tag && was !== this.tagged) this.setName(this.name);
  }
  // your own head is hidden (the camera sits inside it)
  // GT's size changers: the whole monke s times as big round its head (the guardian is 3x)
  setSize(s) {
    if (s === this.size) return;
    this.size = s;
    this.model.scale.setScalar(MODEL_SCALE * s);
    this.holdSlot.scale.setScalar(s);
    this.armSlot.scale.setScalar(s);
  }
  // your head for a moment (a mirror's view: js/mirror.js) - in first person it's hidden from you; no dressing again
  peekHead(on) {
    if (this.firstPerson) this.bones.Head.scale.setScalar(on ? MODEL.headScale : 0.001);
  }
  setFirstPerson(on) {
    const was = !!this.firstPerson;
    this.firstPerson = on;
    this.bones.Head.scale.setScalar(on ? 0.001 : MODEL.headScale);
    // first-person cosmetic parts come and go with it: dress again
    if (was !== !!on && this.lastCos) {
      this.cosKey = '';
      this.setCosmetics(this.lastCos);
    }
  }

  // world position of the index fingertip (0 = left hand, 1 = right) - where this monke clicks. GT's model: GT's own
  // press point, its index finger's last joint (f_index.03 - GorillaTagger's hand trigger colliders follow it)
  fingertip(i, out) {
    const joint = MODEL.gt && this.bones['f_index.03.' + (i ? 'R' : 'L')];
    return (joint || this.arms[i].tip).getWorldPosition(out);
  }

  setVisible(on) {
    this.root.visible = on;
    this.holdSlot.visible = on;
    this.armSlot.visible = on;
    if (this.balloon) this.balloon.g.visible = this.balloon.string.visible = on && !this.balloon.popped;
    this.shadow.visible = on;
    if (this.tag) this.tag.visible = on;
  }
  dispose() {
    this.dropBalloon();
    this.scene.remove(this.root);
    this.scene.remove(this.shadow);
    this.scene.remove(this.holdSlot);
    this.scene.remove(this.armSlot);
    if (this.tag) {
      this.scene.remove(this.tag);
      this.tag.material.map?.dispose();
      this.tag.material.dispose();
    }
    this.gtWorn?.dispose();
    for (const m of this.skinParts) m.parent?.remove(m);
    this.fur.dispose();
  }

  // Point `bone` at a world target, turning as little as possible from its rest pose.
  aim(bone, target, axis = Y) {
    const r = this.rest.get(bone);
    bone.quaternion.copy(r.q);
    bone.updateMatrixWorld(true);
    bone.getWorldPosition(_v);
    bone.getWorldQuaternion(_q);
    _w.copy(axis).applyQuaternion(_q); // current direction of the bone
    _a.subVectors(target, _v);
    if (_a.lengthSq() < 1e-10) return;
    _a.normalize();
    _q2.setFromUnitVectors(_w, _a).multiply(_q); // new world rotation
    bone.parent.getWorldQuaternion(_q);
    bone.quaternion.copy(_q.invert().multiply(_q2));
    bone.updateMatrixWorld(true);
  }

  // head: world pos of the eyes; yaw/pitch: where they look; hands: [left, right] world palm positions
  // handQuats: [left, right] hand frames - the controllers' pointer rays (-Z where it points, +Y up out of its top) -
  // or null for a natural rest pose (natGrip)
  update(dt, head, yaw, pitch, hands, groundY, handQuats, roll = 0) {
    // GT's body faces where the head does, at once (GTPlayer: the head's rotation with its tilt taken out - the minimal
    // turn that stands its up axis upright); the built-in monke turns after it, a little lazily
    if (MODEL.gt) {
      _q2.setFromEuler(_e.set(pitch, yaw, roll, 'YXZ'));
      _q.setFromUnitVectors(_v.set(0, 1, 0).applyQuaternion(_q2), UP).multiply(_q2);
      _v.set(0, 0, -1).applyQuaternion(_q);
      this.bodyYaw = Math.atan2(-_v.x, -_v.z);
    } else this.bodyYaw += angleDiff(this.bodyYaw, yaw) * Math.min(1, dt * 8);
    this.model.position.copy(head); // head bone sits at the model origin
    if (this.firstPerson) this.model.position.add(_v.set(Math.sin(this.bodyYaw) * MODEL.fpBack, -MODEL.fpDown, Math.cos(this.bodyYaw) * MODEL.fpBack).multiplyScalar(this.size));
    this.model.rotation.set(0, this.bodyYaw, 0);
    this.model.updateMatrixWorld(true);

    // GT's camera frame for first-person cosmetic parts: the headset itself
    if (this.firstPerson) {
      this.fpvHead.position.copy(head);
      this.fpvHead.quaternion.setFromEuler(_e.set(pitch, yaw, roll, 'YXZ'));
      this.fpvHead.scale.setScalar(this.size);
    }
    // head follows the headset exactly (GT's: tilt too)
    const hb = this.bones.Head;
    _q2.setFromEuler(_e.set(pitch, yaw, MODEL.gt ? roll : 0, 'YXZ')).multiply(this.headRest);
    hb.parent.getWorldQuaternion(_q);
    hb.quaternion.copy(_q.invert().multiply(_q2));

    // arms: two-bone IK from the shoulder to the wrist (GT's own on GT's model); the hand itself points the way
    // the controller does: fingers along its -Z and the thumb up its +Y, so controllers held straight give upright
    // hands, palms facing each other (the built-in monke's flat 3-digit hands lie across X, thumbs out)
    const by = this.bodyYaw;
    for (const arm of this.arms) {
      const i = arm.side > 0 ? 1 : 0;
      const H = hands[i];
      let hq = handQuats?.[i] || natGrip(head, H, yaw, _hq);
      // holding something: the right hand closes round it
      const fist = i === 1 ? this.holding() : !!this.heldIn(0);
      if (i === 1) this.holdQ.copy(hq);
      HD.set(0, 0, -1).applyQuaternion(hq);
      if (MODEL.thumbOut) HT.set(arm.side, 0, 0);
      else HT.set(0, 1, 0);
      HT.applyQuaternion(hq).addScaledVector(HD, -HT.dot(HD)).normalize();
      for (const b of [arm.up, arm.fore, arm.hand]) b.position.copy(this.rest.get(b).p);
      arm.up.updateMatrixWorld(true);
      const S = arm.up.getWorldPosition(SV);
      // the IK chain ends at the wrist, just behind the palm
      const W = WV.copy(H).addScaledVector(HD, -MODEL.palmDist * MODEL_SCALE * this.size);
      if (MODEL.gt) this.gtArmIK(arm, W);
      else this.monkeArmIK(arm, S, W, by);
      // hand rotation: rest (hanging down, thumb forward) -> (pointing HD, thumb HT)
      _hm.makeBasis(HD, HT, HV.crossVectors(HD, HT)).multiply(arm.restBasis);
      _hw.setFromRotationMatrix(_hm).multiply(arm.rest0);
      arm.hand.parent.getWorldQuaternion(_q);
      arm.hand.quaternion.copy(_q.invert().multiply(_hw));
      arm.hand.updateMatrixWorld(true);
      // the palm faces thumb x fingers on a right hand, fingers x thumb on a left one
      if (arm.side > 0) arm.palm.crossVectors(HT, HD);
      else arm.palm.crossVectors(HD, HT);
      arm.thumbSide.copy(HT);
      if (arm.gtF) this.gtFingers(arm, this.fingerT[i], fist, dt);
      else this.curl(arm, fist);
    }
    this.afterArms(dt, hands, head, groundY);
  }
  // the built-in monke's arms: two-bone IK from the shoulder to the wrist, elbows out and back, stretching when the
  // hand is further than they reach
  monkeArmIK(arm, S, W, by) {
    const d = W.distanceTo(S);
    let L1 = arm.L1 * this.size, L2 = arm.L2 * this.size;
    if (d > L1 + L2) {
      // stretchy monke arms: lengthen both bones instead of leaving the hand behind
      const k = d / (L1 + L2);
      arm.fore.position.copy(this.rest.get(arm.fore).p).multiplyScalar(k);
      arm.hand.position.copy(this.rest.get(arm.hand).p).multiplyScalar(k);
      L1 *= k;
      L2 *= k;
    }
    const E = solveElbow(S, W, L1, L2, arm.side, by, EV);
    this.aim(arm.up, E);
    this.aim(arm.fore, W);
  }
  // GT's arm IK (GorillaIKMgr's IKJob, the standard one - "updated IK" is body tracking): in the shoulder's space the
  // rest arm (GorillaIK.initialUpper / initialLower, which is this model's rest pose) is swung round to point at the
  // target, then bent in its own rest plane until it reaches it. Arms never stretch: out of reach, the hand stops at
  // full length on the line to the target.
  gtArmIK(arm, target) {
    const ik = (arm.ik ||= this.gtArmRest(arm));
    const sh = arm.up.parent;
    sh.updateWorldMatrix(true, false);
    const t = _ikT.copy(target);
    sh.worldToLocal(t);
    const d4 = t.sub(ik.v);
    const dist = Math.min(Math.max(d4.length(), 0.001), ik.L1 + ik.L2 - 0.001);
    const n4 = d4.normalize();
    const num5 = Math.acos(THREE.MathUtils.clamp(ik.n.dot(n4), -1, 1));
    const num6 = Math.acos(THREE.MathUtils.clamp((ik.L2 * ik.L2 - ik.L1 * ik.L1 - dist * dist) / (-2 * ik.L1 * dist), -1, 1));
    const num7 = Math.acos(THREE.MathUtils.clamp((dist * dist - ik.L1 * ik.L1 - ik.L2 * ik.L2) / (-2 * ik.L1 * ik.L2), -1, 1));
    const n6 = _ikA.crossVectors(ik.n, n4);
    if (n6.lengthSq() < 1e-12) n6.copy(ik.n5);
    n6.normalize();
    _ikQ2.setFromAxisAngle(ik.axisUp, num6 - ik.num3);
    _ikQ3.setFromAxisAngle(ik.axisLow, num7 - ik.num4);
    _ikQ4.setFromAxisAngle(n6.applyQuaternion(ik.invU), num5);
    arm.up.quaternion.copy(ik.qU).multiply(_ikQ4).multiply(_ikQ2);
    arm.fore.quaternion.copy(ik.qL).multiply(_ikQ3);
    arm.up.updateMatrixWorld(true);
  }
  // the rest arm, in the shoulder's space: where the upper arm starts, its two lengths, the shoulder -> wrist line and
  // the rest bend
  gtArmRest(arm) {
    const qU = this.rest.get(arm.up).q.clone(), qL = this.rest.get(arm.fore).q.clone();
    const v = this.rest.get(arm.up).p.clone();
    const v2 = this.rest.get(arm.fore).p.clone().applyQuaternion(qU).add(v);
    const v3 = this.rest.get(arm.hand).p.clone().applyQuaternion(qU.clone().multiply(qL)).add(v2);
    const n = v3.clone().sub(v).normalize(), n2 = v2.clone().sub(v).normalize(), n3 = v3.clone().sub(v2).normalize();
    const n5 = new THREE.Vector3().crossVectors(n, n2).normalize();
    const invU = qU.clone().invert(), invUL = qU.clone().multiply(qL).invert();
    return {
      qU, qL, v, invU, n, n5,
      L1: v.distanceTo(v2), L2: v2.distanceTo(v3),
      num3: Math.acos(THREE.MathUtils.clamp(n.dot(n2), -1, 1)),
      num4: Math.acos(THREE.MathUtils.clamp(n2.clone().negate().dot(n3), -1, 1)),
      axisUp: n5.clone().applyQuaternion(invU),
      axisLow: n5.clone().applyQuaternion(invUL),
    };
  }
  afterArms(dt, hands, head, groundY) {
    if (this.armSlot.children.length) {
      this.dockOnForearm(this.arms[0]);
      // taken in hand: slide from the arm into the right fist (held like any stick) and back again on letting go
      const want = this.stickHeld ? 1 : 0;
      this.stickBlend += THREE.MathUtils.clamp(want - this.stickBlend, -dt * STICK_SLIDE, dt * STICK_SLIDE);
      if (this.stickBlend > 0) {
        _sp.copy(hands[1]).add(_v.copy(FIST_AT).applyQuaternion(this.holdQ));
        _smat.compose(_sp, this.holdQ, _one).multiply(STICK_HOLD).decompose(_sp, _sq, _ss);
        const k = THREE.MathUtils.smoothstep(this.stickBlend, 0, 1);
        this.armSlot.position.lerp(_sp, k);
        this.armSlot.quaternion.slerp(_sq, k);
      }
    }
    // GT holdables gliding between dock and hand; a held mod stick spins on its hand's thumb, and bonks
    if (this.gtWorn?.holdables.length) {
      updateHoldables(this.gtWorn, dt);
      const thumb = (i) => this.arms[i].gtF?.find((f) => f.k === 'thumb')?.t ?? this.fingerT[i][2];
      updateModSticks(this, dt, [thumb(0), thumb(1)], this.bonkBodies?.());
    }
    if (this.holdSlot.children.length) {
      // in the fist: fixed in the right hand's frame, like the hand itself
      this.holdSlot.quaternion.copy(this.holdQ);
      this.holdSlot.position.copy(hands[1]).add(_v.copy(FIST_AT).applyQuaternion(this.holdQ));
    }
    if (this.balloon) this.updateBalloon(Math.min(dt, 0.05), hands[1], this.bodyYaw);
    if (this.cosAnim.length) {
      const t = performance.now() / 1000;
      for (const o of this.cosAnim) {
        if (o.userData.spin) o.rotation.y = t * o.userData.spin;
        if (o.userData.bob) o.position.y = 0.2 + Math.sin(t * 2.5) * 0.008;
      }
    }
    if (this.tag) {
      this.tag.position.copy(head);
      this.tag.position.y += (MODEL.tagY * MODEL_SCALE + 0.03) * this.size;
      this.tag.visible = this.root.visible && Gorilla.showNames;
    }
    if (groundY != null && isFinite(groundY)) {
      const bodyY = head.y - 0.45 * MODEL_SCALE * this.size;
      const h = Math.max(0, bodyY - groundY);
      this.shadow.visible = this.root.visible && h < 6;
      this.shadow.position.set(head.x, groundY + 0.015, head.z);
      const s = 0.45 * MODEL_SCALE * this.size * Math.max(0.3, 1 - h / 6);
      this.shadow.scale.set(s, 1, s);
    } else this.shadow.visible = false;
  }
}
Gorilla.showNames = true; // the sim's dev panel can hide the floating name tags

// A hand with no controller (bots, PC): a hand frame like a VR controller held at rest - pointing (-Z) forward
// where the body faces, splayed out a little to the hand's side and tipped down, its top (+Y) up. The hand then
// lies flat, palm down, and held items stand up out of it like GT's.
const _gm = new THREE.Matrix4(), _gd = new THREE.Vector3(), _gs = new THREE.Vector3(), _g0 = new THREE.Vector3(), _gup = new THREE.Vector3(0, 1, 0);
export function natGrip(head, hand, yaw, out) {
  _gs.set(hand.x - head.x, 0, hand.z - head.z);
  if (_gs.lengthSq() > 1e-8) _gs.normalize();
  _gd.set(-Math.sin(yaw), 0, -Math.cos(yaw)).addScaledVector(_gs, 0.35).normalize();
  _gd.y = -0.2;
  _gm.lookAt(_g0, _gd.normalize(), _gup);
  return out.setFromRotationMatrix(_gm);
}
const STRING = new THREE.LineBasicMaterial({ color: 0xf2f2f2 });
function popSound(pos) {
  if (!audio.ctx) return;
  const t = audio.ctx.currentTime, out = audio.out(pos);
  audio.noiseBurst(out, t, { type: 'highpass', f: 1400, q: 0.7, gain: 0.7, decay: 0.07 });
  audio.tone(out, t, { f: 260, to: 90, gain: 0.25, decay: 0.08 });
}
const SV = new THREE.Vector3(), DV = new THREE.Vector3(), WV = new THREE.Vector3(), EV = new THREE.Vector3(), HV = new THREE.Vector3();
const HD = new THREE.Vector3(), HT = new THREE.Vector3(), _hq = new THREE.Quaternion(), _hw = new THREE.Quaternion(), _hm = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const _ikT = new THREE.Vector3(), _ikA = new THREE.Vector3(), _ikQ2 = new THREE.Quaternion(), _ikQ3 = new THREE.Quaternion(), _ikQ4 = new THREE.Quaternion();
const _cq = new THREE.Quaternion(), _cv = new THREE.Vector3();
const _dE = new THREE.Vector3(), _dW = new THREE.Vector3(), _dA = new THREE.Vector3(), _dU = new THREE.Vector3(), _dY = new THREE.Vector3(), _dZ = new THREE.Vector3(), _dm = new THREE.Matrix4();
const _dm2 = new THREE.Vector3(), _dq = new THREE.Quaternion(), _dv = new THREE.Vector3();
// forearm profile: directions round the bone; stations from PROF_T0 every PROF_DT (PROF_S of them); the sticks' fork
// end sits at PROF_END of the way from elbow to wrist
const PROF_N = 24, PROF_T0 = -0.3, PROF_DT = 0.05, PROF_S = 27, PROF_END = 0.97;
const STICK_SINK = 0.004; // how far a docked stick may sink into the forearm's fur
const STICK_SLIDE = 8; // a taken / put back stick slides between arm and hand in 1/8 s
const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _sc = new THREE.Vector3(), _sl = new THREE.Line3();
const _sp = new THREE.Vector3(), _sq = new THREE.Quaternion(), _ss = new THREE.Vector3(), _one = new THREE.Vector3(1, 1, 1), _smat = new THREE.Matrix4();
const _st = new Float32Array(PROF_S), _sh = new Float32Array(PROF_S), _dU2 = new THREE.Vector3();

const _d = new THREE.Vector3(), _pole = new THREE.Vector3(), _b = new THREE.Vector3();
function solveElbow(S, W, L1, L2, side, yaw, out) {
  _d.subVectors(W, S);
  const d = Math.max(_d.length(), 1e-4);
  _d.divideScalar(d);
  if (d >= L1 + L2 - 1e-4) return out.copy(S).addScaledVector(_d, L1);
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(L1 * L1 - a * a, 0));
  // elbows point out to the side, down and a bit back
  _pole.set(Math.cos(yaw) * side, -0.6, -Math.sin(yaw) * side).addScaledVector(_b.set(Math.sin(yaw), 0, Math.cos(yaw)), 0.5);
  _pole.addScaledVector(_d, -_pole.dot(_d));
  if (_pole.lengthSq() < 1e-6) _pole.set(0, -1, 0);
  _pole.normalize();
  return out.copy(S).addScaledVector(_d, a).addScaledVector(_pole, h);
}
