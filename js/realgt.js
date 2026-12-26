import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshBVH } from 'three-mesh-bvh';
import { CollisionBuilder, PhysicsWorld } from './physics.js';
import { GTFx } from './gtfx.js';
import { GT_ITEMS } from './gtitems.js';

// The real Gorilla Tag maps, ripped from the player's own copy of the game (tools/gt-game-map.mjs -> maps/gt-game/,
// kept local, never published): the forest with the stump, and City.
// GT keeps them in one world and shows one "zone" at a time: each zone is a list of root pieces ("Forest",
// "TreeRoom", the tunnels, "City"), and trigger boxes in the tunnels switch zones. Same here: every mesh and collider
// is tagged with its root; the active zone decides what's drawn and what you can touch (one collision tree per zone).
// Drawing: GT's texture slices all live in one texture array; each map cell is one draw (texture layer, colour,
// tiling and GT's baked lightmap per vertex), so the whole forest is a few hundred draws at most, culled by cell.
// Returns the same map object the game's other maps do (group, phys, spawn, stump, terminal, wardrobe, boards...),
// plus zones: { name, update(head) -> zone name when it changes }.

const LM_GAIN = 2 ** 2.2; // the lightmap is stored at half brightness in gamma space
// a standalone headset's browser (Quest): the biggest textures shrunk to fit its memory
const LOW_MEMORY = /OculusBrowser|Quest|Pico|Android|iPhone|iPad/i.test(navigator.userAgent) || new URLSearchParams(location.search).has('lowmem');
const LOW_MAX = 1024; // there: no texture-array layer over this many px
const LOW_BUDGET = 192 * 2 ** 20; // and a part's arrays in at most this many bytes (with mips)
// ...unless its GPU reads ETC2 (Quest's does): then GT's textures at full size, compressed like GT's own Quest build
// (tools/etc2.mjs). ?etc / ?noetc force it on / off.
const ETC = (() => {
  const q = new URLSearchParams(location.search);
  if (q.has('noetc')) return false; // the files only carry compressed textures
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ok = !!gl?.getExtension('WEBGL_compressed_texture_etc');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  } catch {
    return false;
  }
})();

// City's stands: GT baked the preview item its editor had on each stand into the map (tools/gt-game-map.mjs bakedDrop
// marks it _stand = the stand's number + 1). While the shop shows a stand's live item (js/gtstore.js) its baked copy
// folds away, else the two flicker in each other; further off, where the shop shows nothing, the baked one stays.
export const LIVE_STANDS = new THREE.DataTexture(new Uint8Array(1024), 1024, 1, THREE.RedFormat);
LIVE_STANDS.needsUpdate = true;
export function setStandLive(i, on) {
  LIVE_STANDS.image.data[i] = on ? 255 : 0;
  LIVE_STANDS.needsUpdate = true;
}

const VERT = /* glsl */ `
in float _layer;
in float _stand;
uniform sampler2D liveStands;
out vec2 vUv;
out vec2 vUv1;
out vec4 vCol;
flat out float vLayer;
#include <fog_pars_vertex>
void main() {
  vUv = uv;
  vUv1 = uv1;
  vCol = color;
  vLayer = _layer;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  // a stand's baked item while its live one shows: past the far plane, so it's never drawn
  if (_stand > 0.5 && texelFetch(liveStands, ivec2(int(_stand + 0.5) - 1, 0), 0).r > 0.5) gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  #include <fog_vertex>
}`;
// for a part with n texture arrays (one per texture size; _layer = array x 4096 + layer in it)
const fragFor = (n) => /* glsl */ `
${Array.from({ length: n }, (_, i) => `uniform highp sampler2DArray arr${i};`).join('\n')}
uniform sampler2D lm;
uniform sampler2D lm2;
uniform float lmLerp;
uniform float unlitK;
uniform float lmGain;
uniform float lmOn;
uniform vec3 tint;
in vec2 vUv;
in vec2 vUv1;
in vec4 vCol;
flat in float vLayer;
#include <fog_pars_fragment>
// this triangle's GT texture: its array and layer (the mip level's gradients taken outside the branches)
vec4 gtTexel() {
  vec2 dx = dFdx(vUv), dy = dFdy(vUv);
  float a = floor((vLayer + 0.5) / 4096.0), l = vLayer - a * 4096.0;
  ${Array.from({ length: n }, (_, i) => `if (a < ${i}.5) return textureGrad(arr${i}, vec3(vUv, l), dx, dy);`).join('\n  ')}
  return vec4(1.0);
}
void main() {
  vec4 col = gtTexel() * vec4(pow(vCol.rgb, vec3(2.2)), vCol.a);
  #ifdef CUTOUT
  if (col.a < 0.5) discard;
  #endif
  vec3 light = vec3(unlitK);
  if (vUv1.x > -5.0 && lmOn > 0.5) light = mix(texture(lm, vUv1).rgb, texture(lm2, vUv1).rgb, lmLerp) * lmGain;
  gl_FragColor = vec4(col.rgb * light * tint, col.a);
  #ifndef BLEND
  gl_FragColor.a = 1.0;
  #endif
  #include <fog_fragment>
  #include <colorspace_fragment>
}`;

// .color is the tint (the wardrobe lights its buttons up); makeOwn() gives a copy to tint on its own that shares the
// texture array (cloning would copy the array's texture, i.e. upload it again)
class ArrayMaterial extends THREE.ShaderMaterial {
  get color() {
    return this.uniforms.tint.value;
  }
}
// arrs: the part's texture arrays; u: its shared lighting uniforms (lm, lm2, lmLerp, unlitK), so the day / night cycle
// changes every material at once
function arrayMaterial(arrs, u, mode, double) {
  const m = new ArrayMaterial({
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { lmGain: { value: LM_GAIN }, lmOn: { value: u.lm.value ? 1 : 0 }, tint: { value: new THREE.Color(1, 1, 1) } }]),
    vertexShader: VERT,
    fragmentShader: fragFor(arrs.length),
    defines: { USE_UV1: '', ...(mode === 'blend' ? { BLEND: '' } : {}), ...(mode === 'cut' ? { CUTOUT: '' } : {}) },
    vertexColors: true,
    fog: true,
    side: double ? THREE.DoubleSide : THREE.FrontSide,
    transparent: mode === 'blend',
    depthWrite: mode !== 'blend',
  });
  arrs.forEach((a, i) => (m.uniforms['arr' + i] = { value: a }));
  for (const k of ['lm', 'lm2', 'lmLerp', 'unlitK']) m.uniforms[k] = u[k];
  m.uniforms.liveStands = { value: LIVE_STANDS }; // (after the merge, which would copy the texture)
  m.name = 'gt ' + mode + (double ? ' double' : '');
  m.userData.makeOwn = () => arrayMaterial(arrs, u, mode, double);
  return m;
}

// one texture array from its PNG strips (the layers stacked top to bottom), shrunk by f (a power of two) on the way
async function arrayTexture(parser, a, f) {
  const W = a.w / f, H = a.h / f, total = a.strips.reduce((s, st) => s + st.layers, 0), k = f * f;
  const data = new Uint8Array(W * H * 4 * total);
  let at = 0;
  for (const st of a.strips) {
    const { data: px, bmp } = await pngPixels(parser, st.image);
    if (f === 1) data.set(px, at);
    else {
      // f x f average, the strip as one image (a layer's height divides by f, so no box spans two layers)
      const rows = px.length / (a.w * 4) / f, rw = a.w * 4;
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < W; x++) {
          const d = at + (y * W + x) * 4, o = y * f * rw + x * f * 4;
          for (let c = 0; c < 4; c++) {
            let s = 0;
            for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) s += px[o + yy * rw + xx * 4 + c];
            data[d + c] = (s + (k >> 1)) / k;
          }
        }
    }
    at += (px.length / k) | 0;
    bmp.close?.();
  }
  const t = new THREE.DataArrayTexture(data, W, H, total);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.colorSpace = THREE.SRGBColorSpace;
  // GT's own filtering: point (its pixel look) or bilinear
  t.magFilter = a.linear ? THREE.LinearFilter : THREE.NearestFilter;
  t.minFilter = a.linear ? THREE.LinearMipmapLinearFilter : THREE.NearestMipmapLinearFilter;
  t.generateMipmaps = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  t.onUpdate = () => (t.image.data = null); // on the GPU now: don't keep a second copy
  return t;
}

// the same array ETC2-compressed (<scene>-etc.bin: each mip level's layers one after another), mips included
function etcTexture(a, e, buf) {
  const depth = a.strips.reduce((s, st) => s + st.layers, 0);
  const mips = e.levels.map((l) => ({ data: new Uint8Array(buf, l.offset, l.bytes), width: l.w, height: l.h }));
  const t = new THREE.CompressedArrayTexture(mips, a.w, a.h, depth, e.format === 'rgba' ? THREE.RGBA_ETC2_EAC_Format : THREE.RGB_ETC2_Format);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = a.linear ? THREE.LinearFilter : THREE.NearestFilter;
  t.minFilter = a.linear ? THREE.LinearMipmapLinearFilter : THREE.NearestMipmapLinearFilter;
  t.generateMipmaps = false;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  t.onUpdate = () => t.mipmaps.forEach((m) => (m.data = null)); // on the GPU now
  return t;
}

async function pngPixels(parser, imageIndex) {
  const def = parser.json.images[imageIndex];
  const buf = await parser.getDependency('bufferView', def.bufferView);
  const bmp = await createImageBitmap(new Blob([buf], { type: def.mimeType || 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(bmp.width, bmp.height) : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  return { bmp, data };
}

// The website copy (tools/pack-site.mjs --split) has the files over its host's 25 MiB limit in pieces - <name>.part0,
// .part1... listed in split.json beside them ({ name: { parts, size } }) - and this puts them back together. From the
// game server there's no split.json: a plain fetch. -> the file's bytes (onProgress: 0..1 as they come in). The bytes
// go straight into one buffer of the right size: no second copy of a 100 MB map on a headset.
const splitLists = new Map();
async function fetchBuffer(url, onProgress) {
  const u = new URL(url, location.href);
  const dir = u.href.slice(0, u.href.lastIndexOf('/') + 1), name = u.pathname.slice(u.pathname.lastIndexOf('/') + 1);
  if (!splitLists.has(dir)) splitLists.set(dir, fetch(dir + 'split.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
  const split = (await splitLists.get(dir))[name];
  const urls = split ? Array.from({ length: split.parts }, (_, i) => `${dir}${name}.part${i}`) : [u.href];
  let out = null, got = 0, total = split?.size || 0;
  const room = (n) => {
    if (out && got + n <= out.length) return;
    const bigger = new Uint8Array(Math.max(got + n, (out?.length || 0) * 2));
    if (out) bigger.set(out.subarray(0, got));
    out = bigger;
  };
  for (const part of urls) {
    const r = await fetch(part);
    if (!r.ok) throw new Error(part + ' ' + r.status);
    // (a compressed answer's content-length isn't the file's size)
    if (!total && !r.headers.get('content-encoding')) total = +r.headers.get('content-length') || 0;
    if (!out && total) out = new Uint8Array(total);
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      room(value.length);
      out.set(value, got);
      got += value.length;
      if (total) onProgress?.(Math.min(1, got / total));
    }
  }
  onProgress?.(1);
  if (!out) return new ArrayBuffer(0);
  return got === out.length ? out.buffer : out.buffer.slice(0, got);
}

// a prebuilt collision tree (gt-game-map.mjs): 'NMBV', header length, JSON header, positions, surfaces, index, roots
async function loadTree(url) {
  const buf = await fetchBuffer(url);
  const dv = new DataView(buf);
  if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'NMBV') throw new Error('not a collision file: ' + url);
  const hl = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)).replace(/[\u0000\s]+$/, '')); // padded with zero bytes
  let at = 8 + hl;
  const take = (bytes) => {
    const o = at;
    at += bytes + ((4 - (bytes % 4)) % 4);
    return o;
  };
  const pos = new Float32Array(buf, take(head.verts * 12), head.verts * 3);
  // GT's own surface index per vertex (its MaterialDatasSO: sound + slipperiness)
  const surf = head.surf16 ? new Uint16Array(buf, take(head.verts * 2), head.verts) : new Uint8Array(buf, take(head.verts), head.verts);
  const index = head.index32 ? new Uint32Array(buf, take(head.indexCount * 4), head.indexCount) : new Uint16Array(buf, take(head.indexCount * 2), head.indexCount);
  const roots = head.roots.map((n) => buf.slice(take(n), at - ((4 - (n % 4)) % 4)));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('surf', new THREE.BufferAttribute(surf, 1));
  const bvh = MeshBVH.deserialize({ roots, index }, geometry, { setIndex: true });
  return { geometry, bvh };
}

// one GLB: the texture array + lightmap, meshes sorted by tag (etc: gt.json's scenes.<scene>.etc, the compressed copy)
async function loadPart(url, onProgress, etc = null) {
  const buf = await fetchBuffer(url, onProgress);
  const gltf = await new GLTFLoader().parseAsync(buf, new URL('.', new URL(url, location.href)).href);
  const parser = gltf.parser, info = parser.json.extras?.array;
  let arr = null, lm = null;
  if (info) {
    // GT's textures at their own sizes, one array per size (older builds: one array of info.size layers)
    const list = info.arrays || [{ w: info.size, h: info.size, linear: false, strips: info.strips }];
    // a standalone headset: nothing over LOW_MAX, then the arrays with the biggest layers halved (most bytes first)
    // until the part fits LOW_BUDGET, none under 256 px
    const f = list.map((a) => (LOW_MEMORY ? Math.max(1, Math.max(a.w, a.h) / LOW_MAX) : 1));
    const bytes = (a, i) => ((a.w / f[i]) * (a.h / f[i]) * 4 * a.strips.reduce((s, st) => s + st.layers, 0) * 4) / 3;
    const side = (i) => Math.max(list[i].w, list[i].h) / f[i];
    while (LOW_MEMORY && list.reduce((s, a, i) => s + bytes(a, i), 0) > LOW_BUDGET) {
      const i = list.reduce((b, a, j) => (Math.min(a.w, a.h) / f[j] > 256 && (b < 0 || side(j) > side(b) || (side(j) === side(b) && bytes(a, j) > bytes(list[b], b))) ? j : b), -1);
      if (i < 0) break;
      f[i] *= 2;
    }
    arr = [];
    let etcBuf = null;
    if (ETC && etc?.arrays.length === list.length)
      etcBuf = await fetchBuffer(new URL(etc.file, new URL(url, location.href)).href).catch(() => null);
    for (let i = 0; i < list.length; i++) arr.push(etcBuf ? etcTexture(list[i], etc.arrays[i], etcBuf) : await arrayTexture(parser, list[i], f[i]));
    if (info.lightmap != null) {
      const { bmp } = await pngPixels(parser, info.lightmap);
      lm = new THREE.Texture(bmp);
      lm.flipY = false;
      lm.colorSpace = THREE.SRGBColorSpace;
      lm.magFilter = THREE.LinearFilter;
      lm.minFilter = THREE.LinearMipmapLinearFilter;
      lm.needsUpdate = true;
    }
  }
  const u = { lm: { value: lm }, lm2: { value: lm }, lmLerp: { value: 0 }, unlitK: { value: 1 } };
  const mats = new Map();
  const matFor = (mode, double) => {
    const k = mode + double;
    if (!mats.has(k)) mats.set(k, arrayMaterial(arr, u, mode, double));
    return mats.get(k);
  };
  let sky = null;
  const byTag = new Map(), seps = new Map();
  const meshes = [];
  gltf.scene.traverse((o) => o.isMesh && meshes.push(o));
  for (const m of meshes) {
    // GLTFLoader keeps a node's own name (unsanitized) and extras in userData
    const node = m.userData?.name ? m : m.parent;
    const ex = node.userData || {};
    const name = ex.name || node.name || m.name;
    if (ex.kind === 'cell' || ex.kind === 'sep') {
      m.geometry.deleteAttribute('normal');
      m.material.dispose();
      m.material = matFor(ex.mode, !!ex.double);
    } else if (ex.kind === 'ui') {
      const s = m.material;
      m.material = new THREE.MeshBasicMaterial({ map: s.map, color: s.color, transparent: s.transparent, opacity: s.opacity, alphaTest: s.alphaTest, side: s.side, vertexColors: !!m.geometry.attributes.color });
      if (m.material.map) {
        m.material.map.magFilter = THREE.NearestFilter;
        m.material.map.anisotropy = 4;
      }
      s.dispose();
    } else if (ex.kind === 'sky') {
      // GT's sky dome: drawn behind everything, its material set by the day / night cycle
      m.geometry.deleteAttribute('normal');
      m.material.dispose();
      m.frustumCulled = false;
      m.renderOrder = -9;
      sky = m;
    }
    // the keys and buttons move (they press in); everything else stays put
    m.matrixAutoUpdate = ex.kind === 'sep';
    m.updateMatrix();
    if (ex.kind === 'sep' || ex.own) seps.set(name, m); // (own: a text the game switches on and off)
    const tag = ex.tag || 'none';
    if (!byTag.has(tag)) byTag.set(tag, []);
    byTag.get(tag).push(m);
  }
  return { scene: gltf.scene, byTag, seps, arr, lm, u, sky };
}

// a flat screen mesh -> its plane (centre, normal toward `toward`, right/up axes, size)
function screenPlane(mesh, toward) {
  mesh.updateWorldMatrix(true, false);
  const g = mesh.geometry, p = g.attributes.position, ix = g.index;
  const pts = [];
  for (let i = 0; i < p.count; i++) pts.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld));
  return planeOf(pts, ix ? Array.from(ix.array) : null, toward);
}
// points (+ their triangles; without, any three of them) -> a plane facing `toward`
function planeOf(pts, index, toward) {
  const n = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3(), tri = new THREE.Triangle();
  const triCount = index ? index.length / 3 : Math.max(0, pts.length - 2);
  let best = 0;
  for (let t = 0; t < triCount; t++) {
    const [i0, i1, i2] = index ? [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]] : [0, t + 1, t + 2];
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

// The forest (with the stump) loads first and you can play; City (the other half of the files) follows in the
// background, like GT loading a scene when you head for it. Until it's in, the City zones wait (you stay in the
// forest zone, with its collision, in the tunnel).
export async function loadRealGT(base, onProgress) {
  const meta = await fetch(base + 'gt.json', { cache: 'no-store' }).then((r) => r.json());
  const forest = await loadPart(base + 'forest.glb', (p) => onProgress?.(p * 0.9), meta.scenes.forest?.etc);
  let city = null;
  const fm = meta.scenes.forest;
  const group = new THREE.Group();
  group.name = 'gt-real';
  // one group per root piece, so a zone change just flips visibility
  const pieces = new Map();
  const addPart = (part) => {
    for (const [tag, list] of part.byTag) {
      let g = pieces.get(tag);
      if (!g) {
        pieces.set(tag, (g = new THREE.Group()));
        g.name = tag;
        g.visible = !!zones.name && meta.zones[zones.name].show.includes(tag);
        group.add(g);
      }
      for (const m of list) g.add(m);
    }
  };
  // collision: GT's own colliders, one prebuilt tree per zone (tools/gt-game-map.mjs); "forest with City" is both
  const trees = {};
  const loadTrees = async (zones) => {
    for (const zone of zones) {
      const file = meta.collision?.[zone];
      if (!file) continue;
      try {
        trees[zone] = await loadTree(base + file);
      } catch (e) {
        console.warn('collision for ' + zone + ' not loaded', e);
      }
    }
  };
  await loadTrees(['forest']);
  onProgress?.(1);
  let cityReady = false, disposed = false;
  const physCache = new Map();
  // switchable solid boxes (the TRUSTED booth's barrier): one list every zone's world shares
  const blockers = [];
  // GT's load blocker across the tunnel to City (gt-game-map): a wall until City has loaded, like GT's
  for (const b of fm.loadBlockers || [])
    blockers.push({ c: new THREE.Vector3(...b.c), ax: b.ax.map((a) => new THREE.Vector3(...a)), h: [...b.h], surf: 0, on: true, until: b.until, name: b.name });
  const physFor = (zone) => {
    if (physCache.has(zone)) return physCache.get(zone);
    const parts = (zone === 'forestWithCity' ? ['forest', 'city'] : [zone]).map((z) => trees[z]).filter(Boolean);
    const w = parts.length ? new PhysicsWorld(parts[0].geometry, parts[0].bvh, parts.slice(1)) : new CollisionBuilder().build();
    w.blockers = blockers;
    // GT's slippery surfaces (ice, metal slides, rock walls): the hand slides this much of the way along them
    const slides = meta.slides || [];
    w.slideOf = (surf) => slides[surf] ?? null;
    physCache.set(zone, w);
    return w;
  };

  // the stump computer: its keys (kept as their own meshes, they press in) and screen
  const stumpC = new THREE.Vector3(...(fm.stumpComputer || [68.5, 11.7, -82.2]));
  // screens face the middle of the stump, where GT puts you
  const spawnP = new THREE.Vector3(...(fm.spawn?.pos || [68.6, 12.3, -84]));
  const keys = [];
  for (const k of fm.keys) {
    const m = forest.seps.get(k.node);
    if (!m) continue;
    const box = new THREE.Box3().setFromObject(m);
    keys.push({ name: keyName(k), label: keyLabel(k), box, center: box.getCenter(new THREE.Vector3()), objs: [m], obb: k.box || null });
  }
  const screens = {};
  for (const [name, m] of forest.seps) if (name.startsWith('screen:')) screens[name.slice(7)] = screenPlane(m, spawnP);
  for (const [name, pts] of Object.entries(fm.screenPts || {})) if (!screens[name]) screens[name] = planeOf(pts.map((p) => new THREE.Vector3(...p)), null, spawnP);
  // GT's leaderboards (the forest's under the picnic shelter, City's on the shop counter): the game's board goes on
  // their green face, in their zone's piece so it shows and hides with it
  const leaderboard = (lb) => {
    const pl = planeOf(lb.pts.map((p) => new THREE.Vector3(...p)), null, new THREE.Vector3(...lb.toward));
    pl.parentOf = () => pieces.get(lb.tag) || null;
    return pl;
  };
  const wardrobe = wardrobeData(fm, forest.seps);
  // GT's game mode selector by the stump computer (js/modeselect.js): a button per mode, and its CURRENT MODE lines
  const ms = fm.modeSelect;
  const modeSelect = ms && {
    buttons: ms.buttons.flatMap((b) => {
      const mesh = forest.seps.get(b.node);
      return mesh ? [{ mode: b.mode, mesh, obb: b.box }] : [];
    }),
    current: Object.fromEntries(Object.entries(ms.current || {}).flatMap(([k, n]) => (forest.seps.get(n) ? [[k, forest.seps.get(n)]] : []))),
  };
  // GT's guardian idol (js/guardian.js): where it can land, and its three looks, baked where the scene saved it
  const gd = fm.guardian;
  const guardian = gd ? { origin: new THREE.Vector3(...gd.origin), spots: gd.spots.map((p) => new THREE.Vector3(...p)), nodes: {} } : null;
  if (guardian)
    for (const k of gd.looks) {
      const n = forest.seps.get('idol:' + k);
      if (!n) continue;
      n.visible = false;
      guardian.nodes[k] = n;
    }

  // the stump: GT's tree room, a cylinder around its middle
  const stumpCenter = new THREE.Vector3(spawnP.x, 0, spawnP.z); // GT starts you in the middle of the stump

  // each zone's own map pieces, for zones.locate
  const OWN = { forest: ['Forest', 'TreeRoom'], city: ['City'] };
  const locHit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), dist: 0, surf: 0 };
  const zones = {
    name: null,
    meta,
    pending: null,
    set(z) {
      if (!meta.zones[z] || z === this.name) return false;
      if (z !== 'forest' && !cityReady) {
        this.pending = z; // City isn't in yet: switch once it is
        return false;
      }
      this.pending = null;
      this.name = z;
      const show = new Set(meta.zones[z].show);
      this.shown = show;
      for (const [tag, g] of pieces) g.visible = show.has(tag) || tag === 'none';
      map.phys = physFor(z);
      this.onChange?.(z, show);
      return true;
    },
    // GT's zone triggers: walking through one switches zone (returns the new zone, or null). A spectator (the sim's
    // flying camera) skips the tunnels, so for one the zone also follows the map it's in (unless a trigger's zone
    // already shows that map); spectator = a zone name forces that zone.
    update(head, spectator = false) {
      if (typeof spectator === 'string') {
        this.byTrigger = false;
        return this.set(spectator) ? spectator : null;
      }
      if (this.pending && cityReady && this.set(this.pending)) return this.name;
      for (const t of meta.triggers) {
        if (!t.zones.length) continue;
        const z = t.zones.includes(this.name) ? null : t.zones[0];
        if (!z || !inBox(t, head)) continue;
        if (this.set(z)) {
          this.byTrigger = true;
          return z;
        }
      }
      if (spectator) {
        const z = this.locate(head);
        if (!z || z === this.name || z === this.pending || (this.byTrigger && OWN[z].every((tag) => this.shown?.has(tag)))) return null;
        this.byTrigger = false;
        if (this.set(z)) return z;
      }
      return null;
    },
    // the zone whose own map's surfaces are nearest p (its bounds are no use: every map reaches out hundreds of metres
    // with far scenery, and City sits right behind the stump), or null; the current zone keeps it unless another's
    // is 1 m nearer, and where nothing is within 80 m (high over everything) it stays too
    locate(p) {
      let best = null, bd = Infinity, cur = Infinity;
      for (const z of Object.keys(OWN)) {
        if (!trees[z]) continue;
        const d = physFor(z).closest(p, 80, locHit) ? locHit.dist : Infinity;
        if (z === this.name) cur = d;
        if (d < bd) [best, bd] = [z, d];
      }
      return best && cur > bd + 1 ? best : null;
    },
  };

  const sp = fm.spawn || { pos: [68.6, 12.3, -84], yaw: 0 };
  const map = {
    id: 'gtreal',
    name: 'GT Forest (real)',
    group,
    forestGroup: pieces.get('Forest') || group,
    pieces,
    zones,
    real: true,
    city: null, // the old Sketchfab City's hall/tunnel logic doesn't apply: GT's own zones do it
    phys: null,
    // solid boxes in every zone's physics (PhysicsWorld.addBlocker's)
    solids: { addBlocker: (c, ax, h, surf) => PhysicsWorld.prototype.addBlocker.call({ blockers }, c, ax, h, surf) },
    spawn: { pos: new THREE.Vector3(sp.pos[0], sp.pos[1], sp.pos[2]), yaw: sp.yaw, radius: 0.5 },
    stump: { center: stumpCenter, radius: 4, minY: spawnP.y - 2, maxY: spawnP.y + 4 },
    // the DEV button: same as on the old map - a ~1.4 cm disc on the underside of the highest canopy platform (GT's
    // FlatPlatform at y 19.2), 6 cm in from its rim on the side facing away from the stump, in the wood's colour
    secret: { pos: new THREE.Vector3(70.59, 20.675, -58.14), normal: new THREE.Vector3(0, -1, 0), color: 0x6e4b2f },
    killY: -60,
    terminal: { screen: screens.terminal || null, keys },
    wardrobe,
    modeSelect,
    guardian,
    boards: {
      forest: fm.leaderboards?.[0] ? leaderboard(fm.leaderboards[0]) : null,
      info: screens.info || null,
      cosmetics: screens.stone_city || null,
      canyon: screens.stone_canyon || null,
      cave: screens.stone_cave || null,
    },
    sky: { top: 0x5fb4ef, bottom: 0xcfeaf2, fog: 0xbfe0e6, fogNear: 80, fogFar: 420 },
    sun: new THREE.Vector3(-40, 80, 30),
    dispose() {
      disposed = true;
      map.dayNight?.dispose();
      map.fx?.dispose();
      for (const part of [forest, city]) {
        part?.arr?.forEach((t) => t.dispose());
        part?.lm?.dispose();
      }
    },
  };
  map.dayNight = meta.dayNight?.steps?.length ? dayNight(base, meta.dayNight, forest) : null;
  // GT's particle effects (fires, falling leaves, drips...): the forest's now, City's when it's in
  map.fx = new GTFx(group, base);
  map.fx.add(fm.fx);
  addPart(forest);
  zones.set('forest');
  // City, in the background
  map.cityLoading = (async () => {
    try {
      const part = await loadPart(base + 'city.glb', null, meta.scenes.city?.etc);
      await loadTrees(['city']);
      if (disposed) {
        part.arr?.forEach((t) => t.dispose());
        part.lm?.dispose();
        return;
      }
      city = part;
      addPart(part);
      // GT's shop (js/gtstore.js): its stands, checkout, ATMs... and their buttons' own nodes
      if (meta.scenes.city?.store) map.shop = { data: meta.scenes.city.store, seps: part.seps };
      // GT's mirrors (js/mirror.js): the glass and the camera behind it
      map.mirrors = (meta.scenes.city?.mirrors || []).flatMap((m) => (part.seps.get(m.node) ? [{ ...m, mesh: part.seps.get(m.node) }] : []));
      map.cityBoards = (meta.scenes.city?.leaderboards || []).map(leaderboard);
      // City's wardrobe in the Wardrobe Hut (GT's inventory there): shows and hides with City
      map.cityWardrobes = (meta.scenes.city?.wardrobes || []).map((w) => wardrobeData(w, part.seps, pieces.get('City') || null)).filter(Boolean);
      map.fx.add(meta.scenes.city?.fx);
      physCache.clear();
      if (zones.name) map.phys = physFor(zones.name);
      cityReady = true;
      for (const b of blockers) if (b.until === 'city') b.on = false; // City's in: its tunnel opens
    } catch (e) {
      console.warn('real GT City not loaded', e);
    }
  })();
  return map;
}

// GT's day and night (BetterDayNightManager): ten steps (night, sunrise, sunrise, 10am, noon, 3pm, sunset, sunset,
// night, night) on a 7.5 hour cycle of the world clock, so everyone sees the same time of day. Through each step the
// forest's lightmap and the sky blend into the next step's; what has no lightmap gets GT's "unlit" brightness.
// ?time=<step name or index> holds one step (for testing).
const DAY_RANGE = [0.65, 0.3, 0.9, 1, 1, 0.9, 0.3, 0.65, 0.3, 1.5]; // hours per step (GT's summer set)
const DAY_UNLIT = [0.3, 0.7, 0.7, 1, 1, 1, 0.7, 0.7, 0.3, 0.3]; // GT's standardUnlitColor
const SKY_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const SKY_FRAG = /* glsl */ `
uniform sampler2D sky1;
uniform sampler2D sky2;
uniform float lerp;
in vec2 vUv;
void main() {
  gl_FragColor = vec4(mix(texture(sky1, vUv).rgb, texture(sky2, vUv).rgb, lerp), 1.0);
  #include <colorspace_fragment>
}`;
// GT's weather (BetterDayNightManager.GenerateWeatherEventTimes): .NET's System.Random(mySeed) rolls rain for 100 days
// of steps; a roll under rainChance x 2 / maxRainDuration starts 1..maxRainDuration rainy steps. Everyone's game
// looks it up by the world clock, so it rains for everyone at once - here too.
class NetRandom {
  // .NET Framework's Random(int seed) (Knuth's subtractive generator), as Unity's Mono runs it
  constructor(seed) {
    const MBIG = 2147483647, a = (this.a = new Array(56).fill(0));
    let mj = 161803398 - Math.abs(seed), mk = 1;
    a[55] = mj;
    for (let i = 1; i < 55; i++) {
      const ii = (21 * i) % 55;
      a[ii] = mk;
      mk = mj - mk;
      if (mk < 0) mk += MBIG;
      mj = a[ii];
    }
    for (let k = 1; k < 5; k++)
      for (let i = 1; i < 56; i++) {
        a[i] -= a[1 + ((i + 30) % 55)];
        if (a[i] < 0) a[i] += MBIG;
      }
    this.i = 0;
    this.j = 21;
  }
  sample() {
    const a = this.a, MBIG = 2147483647;
    if (++this.i >= 56) this.i = 1;
    if (++this.j >= 56) this.j = 1;
    let r = a[this.i] - a[this.j];
    if (r === MBIG) r--;
    if (r < 0) r += MBIG;
    a[this.i] = r;
    return r * (1 / MBIG);
  }
  next(max) {
    return Math.floor(this.sample() * max);
  }
  nextRange(min, max) {
    return Math.floor(this.sample() * (max - min)) + min;
  }
}
function weatherCycle(w) {
  const len = 100 * w.n, cyc = new Uint8Array(len), rng = new NetRandom(w.seed), f = Math.fround;
  const chance = f(f(f(f(w.chance) * 2) / w.max) * 100);
  for (let i = 1; i < len; i++) {
    cyc[i] = rng.next(100) < chance ? 1 : 0;
    if (!cyc[i]) continue;
    const d = rng.nextRange(1, w.max + 1);
    for (let j = 1; j < d; j++) if (i + j < len) cyc[i + j] = 1;
    i += d - 1;
  }
  return cyc;
}

function dayNight(base, info, part) {
  const steps = info.steps, n = steps.length;
  // rainy steps take GT's rain lightmap + sky; ?weather=rain / clear holds it (testing)
  const rainSteps = info.rain?.length >= n ? info.rain.slice(0, n) : null; // (GT's list has an 11th: lightning)
  const cycle = rainSteps && info.weather ? weatherCycle(info.weather) : null;
  const wq = new URLSearchParams(location.search).get('weather');
  const range = info.range || DAY_RANGE, unlit = info.unlit || DAY_UNLIT;
  const total = range.reduce((a, b) => a + b, 0) * 3600;
  const u = part.u;
  const skyU = { sky1: { value: null }, sky2: { value: null }, lerp: { value: 0 } };
  if (part.sky) {
    part.sky.material = new THREE.ShaderMaterial({ uniforms: skyU, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.DoubleSide, depthWrite: false, fog: false });
    part.sky.visible = false; // until its textures are in
  }
  // textures by file, loaded when a step needs them, dropped when no step near now does
  const tex = new Map();
  const load = (file, isSky) => {
    if (!file) return null;
    let t = tex.get(file);
    if (!t) {
      t = { ready: false, texture: null };
      tex.set(file, t);
      fetch(base + file)
        .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(file + ' ' + r.status))))
        .then((b) => createImageBitmap(b, { premultiplyAlpha: 'none', colorSpaceConversion: 'none', ...(LOW_MEMORY && !isSky ? { resizeWidth: 1024, resizeHeight: 1024, resizeQuality: 'high' } : {}) }))
        .then((bmp) => {
          const x = new THREE.Texture(bmp);
          x.flipY = false; // glTF's way up, like the sky's uvs and the forest's own lightmap
          x.colorSpace = THREE.SRGBColorSpace;
          x.magFilter = THREE.LinearFilter;
          x.minFilter = THREE.LinearMipmapLinearFilter;
          x.needsUpdate = true;
          if (isSky) {
            // its average colour round the edge (GT's horizon): the fog's colour at this time
            const c = document.createElement('canvas');
            c.width = c.height = 32;
            const g = c.getContext('2d');
            g.drawImage(bmp, 0, 0, 32, 32);
            const d = g.getImageData(0, 0, 32, 32).data;
            let r = 0, gg = 0, bb = 0, k = 0;
            for (let y = 0; y < 32; y++)
              for (let x2 = 0; x2 < 32; x2++) {
                const q = Math.hypot(x2 - 15.5, y - 15.5) / 16;
                if (q < 0.8 || q > 1) continue;
                const o = (y * 32 + x2) * 4;
                r += d[o];
                gg += d[o + 1];
                bb += d[o + 2];
                k++;
              }
            x.userData.horizon = new THREE.Color().setRGB(r / k / 255, gg / k / 255, bb / k / 255, THREE.SRGBColorSpace);
          }
          t.texture = x;
          t.ready = true;
        })
        .catch((e) => {
          console.warn('day / night: ' + file + ' not loaded', e.message);
          t.failed = true;
        });
    }
    return t;
  };
  for (const st of steps) load(st.sky, true); // the four skies are small: all of them, up front
  const q = new URLSearchParams(location.search).get('time');
  const hold = q == null ? null : /^\d+$/.test(q) ? Math.min(n - 1, +q) : steps.findIndex((x) => x.name === q);
  const state = { index: -1, lerp: 0, unlit: 1, fog: new THREE.Color(0xbfe0e6), name: '', changed: false, rainFrom: false, rainTo: false };
  let shownFrom = null, shownTo = null;
  const dn = {
    state,
    override: hold != null && hold >= 0 ? { index: hold, lerp: 0 } : null,
    weather: wq === 'rain' ? 1 : wq === 'clear' ? 0 : null, // forced (sim), or null = GT's cycle
    // is GT's step k steps on from the one at ms rainy? (its index: the day x the lightmap list's length + the step)
    rainy(ms, index, k = 0) {
      if (this.weather != null) return !!this.weather;
      if (!cycle) return false;
      const day = Math.floor(ms / 1000 / total);
      return !!cycle[(((day * info.weather.n) % cycle.length) + index + k) % cycle.length];
    },
    // the step and how far into it at this moment (GT: the world clock's seconds, wrapped to the cycle)
    timeAt(ms) {
      const t = (ms / 1000) % total;
      let end = 0;
      for (let i = 0; i < n; i++) {
        end += range[i] * 3600;
        if (end > t) return { index: i, lerp: 1 - (end - t) / (range[i] * 3600) };
      }
      return { index: n - 1, lerp: 1 };
    },
    update(ms = Date.now()) {
      const { index, lerp } = this.override || this.timeAt(ms);
      const next = (index + 1) % n;
      state.rainFrom = this.rainy(ms, index);
      state.rainTo = this.rainy(ms, index, 1);
      const from = (state.rainFrom ? rainSteps : steps)[index], to = (state.rainTo ? rainSteps : steps)[next];
      // lightmaps: blend from this step's to the next one's (keep what's shown until both are in)
      const a = load(from.lm), b = load(to.lm);
      if (a?.ready && b?.ready) {
        u.lm.value = a.texture;
        u.lm2.value = b.texture;
        u.lmLerp.value = lerp;
        shownFrom = from.lm;
        shownTo = to.lm;
        // the lightmap the map came with (noon) isn't needed any more
        if (part.lm) {
          part.lm.dispose();
          part.lm = null;
        }
      }
      // and the one after, ready for when the step changes
      load(steps[(next + 1) % n].lm);
      const s1 = load(from.sky, true), s2 = load(to.sky, true);
      if (s1?.ready && s2?.ready) {
        skyU.sky1.value = s1.texture;
        skyU.sky2.value = s2.texture;
        skyU.lerp.value = lerp;
        if (part.sky) part.sky.visible = true;
        state.fog.copy(s1.texture.userData.horizon).lerp(s2.texture.userData.horizon, lerp);
      }
      u.unlitK.value = THREE.MathUtils.lerp(unlit[index], unlit[next], lerp);
      state.changed = index !== state.index;
      state.index = index;
      state.lerp = lerp;
      state.unlit = u.unlitK.value;
      state.name = from.name;
      // drop lightmaps no step near now uses
      const keep = new Set([shownFrom, shownTo, from.lm, to.lm, steps[(next + 1) % n].lm]);
      for (const [file, t] of tex)
        if (t.ready && !keep.has(file) && !steps.some((x) => x.sky === file) && !rainSteps?.some((x) => x.sky === file)) {
          t.texture.dispose();
          t.texture.image?.close?.();
          tex.delete(file);
        }
      return state;
    },
    dispose() {
      for (const t of tex.values()) t.texture?.dispose();
      tex.clear();
    },
  };
  return dn;
}

function inBox(b, p) {
  const dx = p.x - b.c[0], dy = p.y - b.c[1], dz = p.z - b.c[2];
  for (let i = 0; i < 3; i++) if (Math.abs(dx * b.ax[i][0] + dy * b.ax[i][1] + dz * b.ax[i][2]) > b.h[i]) return false;
  return true;
}
// the terminal's names for GT's keys: letters, _0.._9, enter, delete, up, down, option_1..3
// GT's satellite wardrobe -> the game's (js/wardrobe.js): the stump's, and City's in the Wardrobe Hut. Categories
// (GT's HAT / FACE / BADGE, ARMS = holdables...), the five PUT ON buttons under the five display heads, the scroll
// arrows, the big head = what you wear. Outfit and banana buttons do nothing yet. GT's categories list what you own in
// each; with no GT cosmetics converted, our own four (hat, face, badge, hold) on GT's buttons as before.
// w: gt.json's { buttons, heads }, seps: its part's own nodes, parent: what it shows and hides with -> data, or null
function wardrobeData(w, seps, parent = null) {
  const CAT = GT_ITEMS.ready
    ? { Hat: 'gt:hat', Face: 'gt:face', Badge: 'gt:badge', Paw: 'gt:paw', Chest: 'gt:chest', Fur: 'gt:fur', Shirt: 'gt:shirt', Back: 'gt:back', Arms: 'gt:arms', Pants: 'gt:pants', Tag_Effects: 'gt:tagEffect' }
    : { Hat: 'hat', Face: 'face', Badge: 'badge', Arms: 'hold' };
  const wbuttons = [];
  for (const b of w.buttons || []) {
    const mesh = seps.get(b.node);
    if (!mesh) continue;
    const cm = b.name.match(/^CategoryButton_(.+)$/), sm = b.name.match(/^SelectionButton_(\d)/);
    const name = cm ? CAT[cm[1]] || 'gt:' + cm[1].toLowerCase() : sm ? 'item' + (+sm[1] - 1) : b.group === 'ScrollButtons' ? (/Prev/.test(b.name) ? 'left' : 'right') : 'x:' + b.name;
    const box = new THREE.Box3().setFromObject(mesh);
    wbuttons.push({ name, box, center: box.getCenter(new THREE.Vector3()), objs: [mesh], obb: b.box || null });
  }
  const wheads = {};
  let wfront = null;
  for (const h of w.heads || []) {
    const d = h.path.match(/DisplayHead_(\d)\//);
    const key = d ? 'item' + (+d[1] - 1) : /DisplayHead_Equipped/.test(h.path) ? 'top' : null;
    if (!key) continue;
    const H = 0.4156 * h.size; // GT's display bust: 0.4156 tall at scale 1, its base at its origin, facing +Z
    wheads[key] = { center: new THREE.Vector3(h.pos[0], h.pos[1] + H / 2, h.pos[2]), size: new THREE.Vector3(H * 0.8, H, H * 0.8), m: h.m || null, mannequin: (h.mannequin && seps.get(h.mannequin)) || null };
    if (d && h.fwd) {
      // GT's busts stand Z-up, so their forward axis is nearly straight up: what's left of it level is where the
      // wardrobe faces - and where nothing is (City's stand exactly upright), their X axis, which points the same way
      const f = new THREE.Vector3(...h.fwd).setY(0);
      if (f.lengthSq() < 1e-8 && h.m) f.set(h.m[0], 0, h.m[2]);
      wfront = f.normalize();
    }
  }
  return wbuttons.length && wfront ? { front: wfront, buttons: wbuttons, heads: wheads, perPage: 5, realLabels: true, gtInventory: GT_ITEMS.ready, parent } : null;
}

function keyName(k) {
  const c = (k.char || '').toLowerCase(), n = k.name.toLowerCase();
  if (/^[a-z]$/.test(c)) return c;
  if (/^[0-9]$/.test(c)) return '_' + c;
  if (/enter/.test(n)) return 'enter';
  if (/delete/.test(n)) return 'delete';
  if (/^up/.test(n)) return 'up';
  if (/^down/.test(n)) return 'down';
  const o = n.match(/option ?(\d)/);
  if (o) return 'option_' + o[1];
  return n.replace(/\W+/g, '_');
}
function keyLabel(k) {
  const n = keyName(k);
  if (n.startsWith('_')) return n.slice(1);
  if (n.startsWith('option_')) return 'OPT' + n.slice(7);
  return n.toUpperCase();
}
