import * as THREE from 'three';
import { FONT } from './util.js';

// Repaints: our custom staff items are GT's real items with their texture redone (js/gtitems.js, "<GT id>~<look>").
// A look gets one of the item's meshes (its geometry + GT's material, the texture being GT's shared atlas) and returns
// what to draw instead: [{ geometry, material }, ...more meshes drawn with it]. The geometry gets uvs into the look's
// own texture: a copy of the item's corner of the atlas recoloured (gold, silver), or a texture of its own laid on by
// the mesh's shape (the fire stick's flame, the TRUSTED card, the VIP hat's band).
//   silver  - LBAAK, the mod stick: the TRUSTED booth's SILVER STICK
//   fire    - LBAAK: the FIRE STICK, dark at the grip burning up to yellow at the tips
//   gold    - LBADE, the finger painter badge: the GOLDEN FINGER PAINTER
//   trusted - LBAAD, the administrator badge's card: the TRUSTED BADGE (green tick, TRUSTED; its "A" taken off)
//   vip     - LHAAP, GT's top hat: the VIP TOP HAT, gold with a black band, TRUSTED in green on the front

const GREEN = '#22d660', DARK_GREEN = '#0f7a35';

// the atlas's pixels (one read per atlas image)
const pixelCache = new WeakMap();
function pixels(image) {
  if (!pixelCache.has(image)) {
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(image, 0, 0);
    pixelCache.set(image, { data: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height });
  }
  return pixelCache.get(image);
}
// colour at a uv (glTF's: v from the image's top), 0..1
function texel(px, u, v) {
  const x = Math.min(px.w - 1, Math.max(0, Math.floor(u * px.w))), y = Math.min(px.h - 1, Math.max(0, Math.floor(v * px.h)));
  const i = (y * px.w + x) * 4;
  return [px.data[i] / 255, px.data[i + 1] / 255, px.data[i + 2] / 255, px.data[i + 3] / 255];
}
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
function canvasTex(w, h, draw, nearest = false) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.flipY = false; // the meshes' uvs are glTF's, top down
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (nearest) t.magFilter = THREE.NearestFilter;
  return t;
}
// the biggest bold font size that fits `text` in `width`
function fit(g, text, width, max) {
  let s = max;
  for (; s > 8; s -= 2) {
    g.font = `700 ${s}px ${FONT}`;
    if (g.measureText(text).width <= width) break;
  }
  return s;
}
function hex(c) {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// colour at t along a ramp of [t, '#rrggbb'] stops
function ramp(stops, t) {
  let i = 1;
  while (i < stops.length - 1 && t > stops[i][0]) i++;
  const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
  const k = Math.min(1, Math.max(0, (t - t0) / (t1 - t0))), a = hex(c0), b = hex(c1);
  return a.map((x, j) => Math.round(x + (b[j] - x) * k));
}

// Recolour: the item's corner of the atlas copied out and every texel put on the ramp by its brightness (stretched
// over the brightness range the item really uses, so a dark stick and a pale badge both get the whole ramp; an item
// of one flat colour sits mid-ramp). uvs move into the copy.
function recolour(stops, matOpts) {
  return (geometry, material) => {
    const img = material.map?.image;
    if (!img) return [{ geometry, material: new THREE.MeshPhongMaterial({ color: new THREE.Color(`rgb(${ramp(stops, 0.5).join(',')})`), ...matOpts }) }];
    const px = pixels(img), uv = geometry.attributes.uv;
    let u0 = 1, u1 = 0, v0 = 1, v1 = 0;
    for (let i = 0; i < uv.count; i++) (u0 = Math.min(u0, uv.getX(i))), (u1 = Math.max(u1, uv.getX(i))), (v0 = Math.min(v0, uv.getY(i))), (v1 = Math.max(v1, uv.getY(i)));
    const x0 = Math.max(0, Math.floor(u0 * px.w) - 1), y0 = Math.max(0, Math.floor(v0 * px.h) - 1);
    const w = Math.min(px.w, Math.ceil(u1 * px.w) + 1) - x0, h = Math.min(px.h, Math.ceil(v1 * px.h) + 1) - y0;
    // the brightness range the item uses (sampled where its vertices and triangles are)
    const ls = [];
    for (let i = 0; i < uv.count; i++) ls.push(lum(texel(px, uv.getX(i), uv.getY(i))));
    ls.sort((a, b) => a - b);
    const lo = ls[Math.floor(ls.length * 0.03)], hi = ls[Math.floor(ls.length * 0.97)];
    const flat = hi - lo < 0.12;
    const tex = canvasTex(w, h, (g) => {
      const out = g.createImageData(w, h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = ((y0 + y) * px.w + x0 + x) * 4, o = (y * w + x) * 4;
          const l = (0.299 * px.data[i] + 0.587 * px.data[i + 1] + 0.114 * px.data[i + 2]) / 255;
          const t = flat ? 0.5 + (l - (lo + hi) / 2) * 2 : 0.1 + (0.85 * (l - lo)) / (hi - lo);
          const c = ramp(stops, Math.min(1, Math.max(0, t)));
          out.data.set([c[0], c[1], c[2], px.data[i + 3]], o);
        }
      g.putImageData(out, 0, 0);
    }, true);
    const geo = geometry.clone();
    const nu = geo.attributes.uv;
    for (let i = 0; i < nu.count; i++) nu.setXY(i, (nu.getX(i) * px.w - x0) / w, (nu.getY(i) * px.h - y0) / h);
    nu.needsUpdate = true;
    return [{ geometry: geo, material: new THREE.MeshPhongMaterial({ map: tex, alphaTest: material.alphaTest, side: material.side, ...matOpts }) }];
  };
}

// the fire stick: a flame up the stick's length (its longest side, from the grip end)
function fire(geometry) {
  geometry.computeBoundingBox();
  const b = geometry.boundingBox, size = b.getSize(new THREE.Vector3());
  const ax = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
  // the grip is the end nearest the item's origin (GT's holdables hang off the hand there)
  const fromMin = Math.abs(b.min[ax]) <= Math.abs(b.max[ax]);
  const geo = geometry.clone(), p = geo.attributes.position, nu = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) {
    const t = (p.getComponent(i, 'xyz'.indexOf(ax)) - b.min[ax]) / size[ax];
    nu.setXY(i, 0.5, fromMin ? t : 1 - t);
  }
  nu.needsUpdate = true;
  const tex = canvasTex(4, 128, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, '#1b0d08');
    grd.addColorStop(0.22, '#5a1408');
    grd.addColorStop(0.45, '#c8230c');
    grd.addColorStop(0.7, '#f27410');
    grd.addColorStop(0.9, '#ffc21e');
    grd.addColorStop(1, '#fff07a');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
  });
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return [{ geometry: geo, material: new THREE.MeshLambertMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.35 }) }];
}

// triangles of a geometry: [a, b, c] vertex indices
function tris(geometry) {
  const idx = geometry.index, n = idx ? idx.count : geometry.attributes.position.count, out = [];
  for (let t = 0; t < n; t += 3) out.push(idx ? [idx.getX(t), idx.getX(t + 1), idx.getX(t + 2)] : [t, t + 1, t + 2]);
  return out;
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3();
function triNormal(p, [a, b, c]) {
  _a.fromBufferAttribute(p, a);
  _b.fromBufferAttribute(p, b).sub(_a);
  _c.fromBufferAttribute(p, c).sub(_a);
  return _n.crossVectors(_b, _c);
}
function uvArea(uv, [a, b, c]) {
  return Math.abs((uv.getX(b) - uv.getX(a)) * (uv.getY(c) - uv.getY(a)) - (uv.getX(c) - uv.getX(a)) * (uv.getY(b) - uv.getY(a))) / 2;
}
// a geometry of some of `geometry`'s triangles (non-indexed), uvs set per corner by uvOf(vertex index, triangle)
function subset(geometry, list, uvOf) {
  const p = geometry.attributes.position, nr = geometry.attributes.normal;
  const pos = new Float32Array(list.length * 9), nor = new Float32Array(list.length * 9), uv = new Float32Array(list.length * 6);
  list.forEach((tri, t) => {
    const uvs = uvOf(tri);
    tri.forEach((v, k) => {
      const o = t * 3 + k;
      pos.set([p.getX(v), p.getY(v), p.getZ(v)], o * 3);
      if (nr) nor.set([nr.getX(v), nr.getY(v), nr.getZ(v)], o * 3);
      uv.set(uvs[k], o * 2);
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (!nr) g.computeVertexNormals();
  return g;
}

// the TRUSTED card: GT's administrator badge (a white card, "Admin" printed on it, the A raised) with the TRUSTED
// print laid over its front - the side whose print takes the most room in the atlas - and its edges green. The raised
// A is pressed flat into the card (the card's face has an A-shaped hole where it stands) so the print covers it too.
const CARD_W = 512, CARD_H = 358, EDGE_H = 32;
function trusted(source, material) {
  const geometry = source.clone(), p = geometry.attributes.position, uv = geometry.attributes.uv;
  const all = tris(geometry);
  // which way the front faces: the face direction with the most texture on it
  const bins = new Map();
  for (const t of all) {
    const n = triNormal(p, t).normalize(), ax = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)], i = ax.indexOf(Math.max(...ax));
    const key = 'xyz'[i] + (n.getComponent(i) > 0 ? '+' : '-');
    bins.set(key, (bins.get(key) || 0) + uvArea(uv, t));
  }
  const front = [...bins].sort((a, b) => b[1] - a[1])[0][0];
  const fi = 'xyz'.indexOf(front[0]), fs = front[1] === '+' ? 1 : -1;
  const facing = (t) => {
    const n = triNormal(p, t).normalize();
    return n.getComponent(fi) * fs > 0.7;
  };
  // the raised letter: everything standing proud of the card's face (its biggest front triangle's plane - the card is
  // tilted) goes down onto it; its top fills the hole, its sides end up flat (and unseen)
  let big = null, bigA = 0;
  for (const t of all) if (facing(t) && triNormal(p, t).length() > bigA) [bigA, big] = [_n.length(), t];
  const N = triNormal(p, big).normalize().clone(), plane = N.dot(_a.fromBufferAttribute(p, big[0]));
  for (let v = 0; v < p.count; v++) {
    const out = N.dot(_b.fromBufferAttribute(p, v)) - plane;
    if (out > 0.0005) p.setXYZ(v, _b.x - N.x * out, _b.y - N.y * out, _b.z - N.z * out);
  }
  const keep = all.filter((t) => triNormal(p, t).length() > 1e-10);
  // the print's axes: the card's two other axes, turned the way the old print read (from its uvs)
  const others = [0, 1, 2].filter((i) => i !== fi);
  const fr = keep.filter(facing), verts = [...new Set(fr.flat())];
  const corr = (i, uvc) => {
    let s = 0;
    const m = verts.reduce((a, v) => a + p.getComponent(v, i), 0) / verts.length, mu = verts.reduce((a, v) => a + (uvc ? uv.getY(v) : uv.getX(v)), 0) / verts.length;
    for (const v of verts) s += (p.getComponent(v, i) - m) * ((uvc ? uv.getY(v) : uv.getX(v)) - mu);
    return s;
  };
  // u follows whichever card axis tracked the old u most closely; v the other
  const [ia, ib] = Math.abs(corr(others[0], 0)) >= Math.abs(corr(others[1], 0)) ? others : [others[1], others[0]];
  const su = Math.sign(corr(ia, 0)) || 1, sv = Math.sign(corr(ib, 1)) || 1;
  const range = (i) => {
    let lo = Infinity, hi = -Infinity;
    for (const v of verts) (lo = Math.min(lo, p.getComponent(v, i))), (hi = Math.max(hi, p.getComponent(v, i)));
    return [lo, hi];
  };
  const [a0, a1] = range(ia), [b0, b1] = range(ib), TH = CARD_H + EDGE_H;
  const tex = canvasTex(CARD_W, TH, (g, w) => paintTrustedCard(g, w, CARD_H, TH));
  const geo = subset(geometry, keep, (t) =>
    facing(t)
      ? t.map((v) => {
          let a = (p.getComponent(v, ia) - a0) / (a1 - a0), b = (p.getComponent(v, ib) - b0) / (b1 - b0);
          if (su < 0) a = 1 - a;
          if (sv < 0) b = 1 - b;
          return [a, (b * CARD_H) / TH];
        })
      : t.map(() => [0.5, (CARD_H + EDGE_H / 2) / TH]),
  );
  return [{ geometry: geo, material: new THREE.MeshLambertMaterial({ map: tex }) }];
}
function centroidUV(uv, [a, b, c]) {
  return [(uv.getX(a) + uv.getX(b) + uv.getX(c)) / 3, (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3];
}
function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
// the card's print: a green rim, a white face, a green tick in a circle and TRUSTED; under it the edge colour
function paintTrustedCard(g, w, h, th) {
  g.fillStyle = DARK_GREEN;
  g.fillRect(0, 0, w, th);
  roundRect(g, 18, 18, w - 36, h - 36, 30);
  g.fillStyle = '#f4fff6';
  g.fill();
  g.fillStyle = GREEN;
  g.beginPath();
  g.arc(w / 2, 122, 66, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#fff';
  g.lineWidth = 21;
  g.lineCap = g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(w / 2 - 32, 124);
  g.lineTo(w / 2 - 8, 148);
  g.lineTo(w / 2 + 34, 98);
  g.stroke();
  fit(g, 'TRUSTED', w - 90, 104);
  g.fillStyle = '#11833b';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('TRUSTED', w / 2, 266);
}

// the VIP hat: GT's top hat recoloured gold, and its band (the paler strip round the crown) painted on its own: black
// with gold edges and TRUSTED in green on the front
const GOLD_RAMP = [[0, '#5e3f06'], [0.3, '#b48114'], [0.55, '#e8b632'], [0.8, '#f9dc76'], [1, '#fff7d2']];
const GOLD_MAT = { specular: 0x8a6d28, shininess: 50, emissive: 0x2b1c00 };
const goldRecolour = recolour(GOLD_RAMP, GOLD_MAT);
// the top hat's own up and front in its mesh's frame (it sits tilted in it): measured worn on GT's head (world up, and
// -Z, where GT's face looks, brought into the mesh)
const HAT_UP = new THREE.Vector3(0.091, 0.359, 0.929).normalize(), HAT_FRONT = new THREE.Vector3(-0.025, 0.933, -0.358).normalize();
const HAT_SIDE = new THREE.Vector3().crossVectors(HAT_UP, HAT_FRONT); // the right as you look at the hat's front
function vip(geometry, material) {
  const px = pixels(material.map.image), p = geometry.attributes.position, uv = geometry.attributes.uv;
  const all = tris(geometry);
  const h = (v) => HAT_UP.dot(_a.fromBufferAttribute(p, v));
  // the band: the paler texels, in a short strip round the crown (not the tall crown sides that brush the pale column)
  const isBand = (t) => lum(texel(px, ...centroidUV(uv, t))) > 0.16 && Math.max(...t.map(h)) - Math.min(...t.map(h)) < 0.06;
  const band = all.filter(isBand), rest = all.filter((t) => !isBand(t));
  if (!band.length) return goldRecolour(geometry, material);
  const bv = [...new Set(band.flat())], c = new THREE.Vector3();
  for (const v of bv) c.add(_a.fromBufferAttribute(p, v));
  c.divideScalar(bv.length);
  // across the band: GT's own unwrap lays the band along a thin column of the atlas, its width (atlas u) across the
  // band - which edge is the top: whichever way that u climbs with height
  let lo = Infinity, hi = -Infinity, mu = 0, mh = 0, cov = 0;
  for (const v of bv) (lo = Math.min(lo, uv.getX(v))), (hi = Math.max(hi, uv.getX(v))), (mu += uv.getX(v)), (mh += h(v));
  mu /= bv.length;
  mh /= bv.length;
  for (const v of bv) cov += (uv.getX(v) - mu) * (h(v) - mh);
  const across = (v) => (cov > 0 ? hi - uv.getX(v) : uv.getX(v) - lo) / (hi - lo);
  // u round the band from the back, 0.5 at the front, growing to your right as you face it; v down from its top
  const u = (v) => {
    _b.fromBufferAttribute(p, v).sub(c);
    return 0.5 + Math.atan2(HAT_SIDE.dot(_b), HAT_FRONT.dot(_b)) / (2 * Math.PI);
  };
  const bandGeo = subset(geometry, band, (t) => {
    const us = t.map(u);
    // a triangle across the seam (at the back): keep its corners together
    if (Math.max(...us) - Math.min(...us) > 0.5) for (let k = 0; k < 3; k++) if (us[k] < 0.5) us[k] += 1;
    return t.map((v, k) => [us[k], across(v)]);
  });
  const bandTex = canvasTex(1024, 96, (g, w, h) => {
    g.fillStyle = '#121212';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#e2b33c';
    g.fillRect(0, 0, w, 7);
    g.fillRect(0, h - 7, w, 7);
    fit(g, 'TRUSTED', 300, 66);
    g.fillStyle = GREEN;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('TRUSTED', w / 2, h / 2 + 3);
  });
  bandTex.wrapS = THREE.RepeatWrapping;
  // the rest of the hat in gold (its own triangles only)
  const restIdx = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(geometry.attributes)) restIdx.setAttribute(k, a);
  restIdx.setIndex(rest.flat());
  const [gold] = goldRecolour(restIdx, material);
  return [gold, { geometry: bandGeo, material: new THREE.MeshLambertMaterial({ map: bandTex }) }];
}

// Custom badge models (tools/obj-badge.mjs -> models/custom/: geometry, its texture and its frame), loaded before any
// item is put on (js/gtitems.js loadGTItems)
const CUSTOM = {};
export async function loadLookAssets() {
  try {
    const j = await fetch('models/custom/commentary_badge.json').then((r) => (r.ok ? r.json() : null));
    if (!j) return;
    const tex = await new THREE.TextureLoader().loadAsync('models/custom/' + j.texture);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    CUSTOM.commentary = { ...j, tex };
  } catch {}
}
// a card's frame in its mesh: its front (the face direction with the most texture on it), the print's right and up (the
// card axes its uvs follow: u right, v down), its middle and its print's size
function cardFrame(geometry) {
  const p = geometry.attributes.position, uv = geometry.attributes.uv, all = tris(geometry);
  const bins = new Map();
  for (const t of all) {
    const n = triNormal(p, t).normalize(), ax = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)], i = ax.indexOf(Math.max(...ax));
    const key = 'xyz'[i] + (n.getComponent(i) > 0 ? '+' : '-');
    bins.set(key, (bins.get(key) || 0) + uvArea(uv, t));
  }
  const front = [...bins].sort((a, b) => b[1] - a[1])[0][0];
  const fi = 'xyz'.indexOf(front[0]), fs = front[1] === '+' ? 1 : -1;
  const verts = [...new Set(all.filter((t) => triNormal(p, t).normalize().getComponent(fi) * fs > 0.7).flat())];
  const corr = (i, w) => {
    const m = verts.reduce((a, v) => a + p.getComponent(v, i), 0) / verts.length, mu = verts.reduce((a, v) => a + (w ? uv.getY(v) : uv.getX(v)), 0) / verts.length;
    return verts.reduce((s, v) => s + (p.getComponent(v, i) - m) * ((w ? uv.getY(v) : uv.getX(v)) - mu), 0);
  };
  const others = [0, 1, 2].filter((i) => i !== fi);
  const [ia, ib] = Math.abs(corr(others[0], 0)) >= Math.abs(corr(others[1], 0)) ? others : [others[1], others[0]];
  const range = (i, vs) => vs.reduce(([lo, hi], v) => [Math.min(lo, p.getComponent(v, i)), Math.max(hi, p.getComponent(v, i))], [Infinity, -Infinity]);
  const axis = (i, s) => new THREE.Vector3().setComponent(i, s);
  const F = axis(fi, fs), R = axis(ia, Math.sign(corr(ia, 0)) || 1), U = axis(ib, -(Math.sign(corr(ib, 1)) || 1));
  if (new THREE.Vector3().crossVectors(R, U).dot(F) < 0) R.negate(); // (the picture reads right from the front)
  const [a0, a1] = range(ia, verts), [b0, b1] = range(ib, verts), [f0, f1] = range(fi, [...Array(p.count).keys()]);
  const center = new THREE.Vector3().setComponent(ia, (a0 + a1) / 2).setComponent(ib, (b0 + b1) / 2).setComponent(fi, (f0 + f1) / 2);
  return { F, R, U, center, w: a1 - a0, h: b1 - b0 };
}
// the COMMENTARY BADGE: GT's administrator badge's card swapped for the commentary badge (models/custom/: a speech
// bubble with RGB slime dripping over it) - its picture facing out where the card's print does, as wide as the card
function commentary(source, material) {
  const C = CUSTOM.commentary;
  if (!C) return [{ geometry: source, material }];
  const K = cardFrame(source);
  const mr = new THREE.Vector3(...C.right), mu = new THREE.Vector3(...C.up), mf = new THREE.Vector3(...C.front), mc = new THREE.Vector3(...C.center);
  const s = K.w / C.size[0], P = C.position, N = C.normal;
  const pos = new Float32Array(P.length), nor = new Float32Array(N.length);
  for (let i = 0; i < P.length; i += 3) {
    _a.set(P[i], P[i + 1], P[i + 2]).sub(mc);
    _b.copy(K.center).addScaledVector(K.R, _a.dot(mr) * s).addScaledVector(K.U, _a.dot(mu) * s).addScaledVector(K.F, _a.dot(mf) * s);
    pos.set([_b.x, _b.y, _b.z], i);
    _a.set(N[i], N[i + 1], N[i + 2]);
    _b.set(0, 0, 0).addScaledVector(K.R, _a.dot(mr)).addScaledVector(K.U, _a.dot(mu)).addScaledVector(K.F, _a.dot(mf));
    nor.set([_b.x, _b.y, _b.z], i);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(C.uv, 2));
  return [{ geometry: g, material: new THREE.MeshLambertMaterial({ map: C.tex }) }];
}

// ------------------------------------------------------------------ our own badge shapes
// A badge of our own: an outline extruded with a bevelled rim, a picture painted on its front, the rim in a material of
// its own - laid where GT's administrator badge card is (its print's front, right and up), widthK x the card's width.
// Outlines and pictures share one frame: a 0..1 square, x right, y down (the picture's 512 x 512 canvas).
const BADGE_DEPTH = 0.06, BEVEL = { bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.022, bevelSegments: 3, curveSegments: 24 };
function shapedBadge({ outline, paint, rim, face = {}, widthK = 1 }) {
  let built = null;
  return (source) => {
    if (!built) {
      const shape = new THREE.Shape(outline().map(([x, y]) => new THREE.Vector2(x, 1 - y)));
      const geo = new THREE.ExtrudeGeometry(shape, { depth: BADGE_DEPTH, ...BEVEL });
      geo.translate(-0.5, -0.5, -BADGE_DEPTH / 2);
      const c = document.createElement('canvas');
      c.width = c.height = 512;
      paint(c.getContext('2d'), 512);
      const tex = new THREE.CanvasTexture(c); // (the caps' uvs are the shape's x, y: v up, as a canvas texture reads)
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      built = {
        caps: groupPart(geo, 0),
        sides: groupPart(geo, 1),
        face: new THREE.MeshPhongMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: face.glow ?? 0.25, shininess: 40, specular: 0x333333 }),
        rim: new THREE.MeshPhongMaterial(rim),
      };
    }
    const K = cardFrame(source), s = K.w * widthK;
    const M = new THREE.Matrix4().makeBasis(K.R.clone().multiplyScalar(s), K.U.clone().multiplyScalar(s), K.F.clone().multiplyScalar(s)).setPosition(K.center);
    return [
      { geometry: built.caps.clone().applyMatrix4(M), material: built.face },
      { geometry: built.sides.clone().applyMatrix4(M), material: built.rim },
    ];
  };
}
// one material group of a (non-indexed) geometry as a geometry of its own
function groupPart(geo, i) {
  const gr = geo.groups.find((x) => x.materialIndex === i), out = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(geo.attributes)) out.setAttribute(k, new THREE.BufferAttribute(a.array.slice(gr.start * a.itemSize, (gr.start + gr.count) * a.itemSize), a.itemSize));
  return out;
}
// outlines
const ring = (cx, cy, r, from, to, n) => Array.from({ length: n + 1 }, (_, k) => {
  const a = from + ((to - from) * k) / n;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
});
const HEX = () => [0, 1, 2, 3, 4, 5].map((k) => [0.5 + 0.48 * Math.cos(-Math.PI / 2 + (k * Math.PI) / 3), 0.5 + 0.48 * Math.sin(-Math.PI / 2 + (k * Math.PI) / 3)]);
const SHIELD = () => [
  [0.1, 0.06], [0.5, 0.12], [0.9, 0.06], // the top, dipping in the middle
  [0.92, 0.5],
  ...ring(0.5, 0.5, 0.42, 0, Math.PI / 2, 12).map(([x, y]) => [x, 0.5 + (y - 0.5) * 1.12]).slice(1), // down to the point
  ...ring(0.5, 0.5, 0.42, Math.PI / 2, Math.PI, 12).map(([x, y]) => [x, 0.5 + (y - 0.5) * 1.12]).slice(1),
  [0.08, 0.5],
];
// a crown standing on a medallion: the crown's points, then round the circle under it
const CROWN_CIRCLE = [0.5, 0.6, 0.38];
const CROWN = () => {
  const [cx, cy, r] = CROWN_CIRCLE, a0 = Math.atan2(0.3 - cy, 0.733 - cx), a1 = Math.atan2(0.3 - cy, 0.267 - cx) + Math.PI * 2;
  return [[0.267, 0.3], [0.17, 0.05], [0.36, 0.2], [0.5, 0.0], [0.64, 0.2], [0.83, 0.05], [0.733, 0.3], ...ring(cx, cy, r, a0, a1, 40).slice(1, -1)];
};
const pathOf = (g, pts, S) => {
  g.beginPath();
  pts.forEach(([x, y], k) => (k ? g.lineTo(x * S, y * S) : g.moveTo(x * S, y * S)));
  g.closePath();
};
const glowText = (g, text, x, y, size, fill, glow, stroke) => {
  g.font = `700 ${size}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  if (stroke) {
    g.lineWidth = size * 0.14;
    g.strokeStyle = stroke;
    g.lineJoin = 'round';
    g.strokeText(text, x, y);
  }
  g.shadowColor = glow || 'transparent';
  g.shadowBlur = glow ? size * 0.35 : 0;
  g.fillStyle = fill;
  g.fillText(text, x, y);
  g.shadowBlur = 0;
};
const sparkle = (g, x, y, r, col) => {
  g.fillStyle = col;
  g.beginPath();
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4, rr = k % 2 ? r * 0.28 : r;
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
  g.fill();
};

// DEV: a neon hexagon - deep navy to purple, faint circuit traces, a glowing </> and DEV, a cyan neon rim
const devBadge = shapedBadge({
  outline: HEX,
  widthK: 1.05,
  face: { glow: 0.45 },
  rim: { color: 0x2ee6ff, emissive: 0x0f8fb0, shininess: 80, specular: 0xffffff },
  paint(g, S) {
    const bg = g.createLinearGradient(0, 0, S, S);
    bg.addColorStop(0, '#0a1033');
    bg.addColorStop(1, '#2b0b52');
    g.fillStyle = bg;
    g.fillRect(0, 0, S, S);
    g.globalAlpha = 0.28;
    g.strokeStyle = '#3ff0ff';
    g.lineWidth = 5;
    for (const [x0, y0, x1, y1, x2] of [[60, 150, 140, 150, 170], [452, 330, 380, 330, 350], [90, 360, 150, 360, 180], [420, 180, 360, 180, 330]]) {
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x1, y1);
      g.lineTo(x2, y1 + (y1 < 256 ? 30 : -30));
      g.stroke();
      g.beginPath();
      g.arc(x0, y0, 9, 0, Math.PI * 2);
      g.fillStyle = '#3ff0ff';
      g.fill();
    }
    g.globalAlpha = 1;
    // the neon hexagon edge
    const edge = g.createLinearGradient(0, 0, S, S);
    edge.addColorStop(0, '#3ff0ff');
    edge.addColorStop(1, '#ff4fd8');
    pathOf(g, HEX().map(([x, y]) => [0.5 + (x - 0.5) * 0.86, 0.5 + (y - 0.5) * 0.86]), S);
    g.strokeStyle = edge;
    g.lineWidth = 16;
    g.shadowColor = '#3ff0ff';
    g.shadowBlur = 24;
    g.stroke();
    g.shadowBlur = 0;
    const code = g.createLinearGradient(130, 0, 382, 0);
    code.addColorStop(0, '#3ff0ff');
    code.addColorStop(1, '#ff4fd8');
    g.font = `700 150px "Consolas", "Courier New", monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = '#7af6ff';
    g.shadowBlur = 30;
    g.fillStyle = code;
    g.fillText('</>', S / 2, 200);
    g.shadowBlur = 0;
    glowText(g, 'DEV', S / 2, 345, 132, '#ffffff', '#3ff0ff', '#0a1033');
  },
});

// MOD: a royal blue shield with a silver rim, a silver gavel and MOD
const modBadge = shapedBadge({
  outline: SHIELD,
  widthK: 1.05,
  rim: { color: 0xdfe6ef, emissive: 0x1d222a, shininess: 110, specular: 0xffffff },
  paint(g, S) {
    const bg = g.createLinearGradient(0, 0, 0, S);
    bg.addColorStop(0, '#1d5fd6');
    bg.addColorStop(1, '#071c4f');
    g.fillStyle = bg;
    g.fillRect(0, 0, S, S);
    pathOf(g, SHIELD().map(([x, y]) => [0.5 + (x - 0.5) * 0.84, 0.47 + (y - 0.5) * 0.84]), S);
    g.strokeStyle = '#e8eef6';
    g.lineWidth = 12;
    g.stroke();
    // the gavel, tilted
    g.save();
    g.translate(S / 2, 195);
    g.rotate(-0.6);
    const metal = g.createLinearGradient(-90, -40, 90, 40);
    metal.addColorStop(0, '#ffffff');
    metal.addColorStop(0.5, '#c7d0db');
    metal.addColorStop(1, '#8e9aa8');
    g.fillStyle = '#7a4b22';
    roundRect(g, -14, -10, 28, 150, 10);
    g.fill();
    g.fillStyle = metal;
    roundRect(g, -88, -62, 176, 66, 18);
    g.fill();
    g.fillStyle = '#9aa6b4';
    g.fillRect(-60, -62, 10, 66);
    g.fillRect(50, -62, 10, 66);
    g.restore();
    glowText(g, 'MOD', S / 2, 360, 128, '#ffffff', '#7fb2ff', '#071c4f');
  },
});

// OWNER: a gold crown with red gems rising out of a crimson-purple medallion, a gold ring, sparkles and OWNER in gold
const ownerBadge = shapedBadge({
  outline: CROWN,
  widthK: 1.15,
  face: { glow: 0.3 },
  rim: { color: 0xe8b632, emissive: 0x3a2400, shininess: 70, specular: 0xfff2b0 },
  paint(g, S) {
    const [cx, cy, r] = CROWN_CIRCLE;
    g.fillStyle = '#d9a72a';
    g.fillRect(0, 0, S, S);
    // the crown (everything above the medallion is crown)
    const gold = g.createLinearGradient(0, 0, 0, 0.32 * S);
    gold.addColorStop(0, '#fff2a6');
    gold.addColorStop(0.6, '#f1c443');
    gold.addColorStop(1, '#b8861b');
    g.fillStyle = gold;
    g.fillRect(0, 0, S, 0.36 * S);
    // a gem on each of the crown's points (ruby in the middle, sapphire and emerald either side)
    for (const [x, y, rr, col] of [[0.5, 0.13, 15, '#e0192f'], [0.275, 0.205, 11, '#1f6bff'], [0.725, 0.205, 11, '#1fbf5a']]) {
      g.beginPath();
      g.arc(x * S, y * S, rr, 0, Math.PI * 2);
      g.fillStyle = col;
      g.fill();
      g.beginPath();
      g.arc(x * S - rr * 0.35, y * S - rr * 0.35, rr * 0.33, 0, Math.PI * 2);
      g.fillStyle = 'rgba(255,255,255,0.75)';
      g.fill();
    }
    // the medallion
    const med = g.createRadialGradient(cx * S, cy * S, 10, cx * S, cy * S, r * S);
    med.addColorStop(0, '#9c1546');
    med.addColorStop(1, '#3a0640');
    g.beginPath();
    g.arc(cx * S, cy * S, r * S, 0, Math.PI * 2);
    g.fillStyle = med;
    g.fill();
    g.beginPath();
    g.arc(cx * S, cy * S, r * S * 0.88, 0, Math.PI * 2);
    g.strokeStyle = '#f1c443';
    g.lineWidth = 12;
    g.stroke();
    for (const [x, y, s] of [[0.32, 0.47, 22], [0.7, 0.5, 16], [0.36, 0.78, 14], [0.66, 0.8, 20]]) sparkle(g, x * S, y * S, s, '#fff1b5');
    glowText(g, 'OWNER', S / 2, cy * S + 10, 78, '#ffd75a', '#ffb000', '#2a0430');
  },
});

export const LOOKS = {
  silver: recolour([[0, '#4a5058'], [0.4, '#8d949e'], [0.7, '#c9ced6'], [1, '#ffffff']], { specular: 0xffffff, shininess: 90, emissive: 0x16191d }),
  gold: goldRecolour,
  fire,
  trusted,
  vip,
  commentary,
  dev: devBadge,
  mod: modBadge,
  owner: ownerBadge,
};
