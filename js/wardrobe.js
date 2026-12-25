import * as THREE from 'three';
import { itemsFor, SLOTS, SLOT_LABEL, buildCosmetic, BY_ID, unlockedAll, gtLocked, isGifted } from './cosmetics.js';
import { GT_ITEMS, GT_STAFF, gtDisplayInto, gtItem } from './gtitems.js';
import { owns, SHOP } from './gtstore.js';
import { FONT, inBox } from './util.js';
import { audio } from './audio.js';

// The stump wardrobe, like Gorilla Tag's: HAT / FACE / BADGE pick a category, the arrows page through
// it a page of items at a time (3 on the old map, 5 on GT's real satellite wardrobe), the little heads show that
// page, and the button under a head equips (or takes off) that item. The top head shows what you're wearing.
// Buttons are poked with a finger. On the real map GT's own buttons already say HAT, FACE, <, > ...: only the item
// buttons get labels, and GT categories Nos Monke has no items for (PANTS, BACK, ...) just show empty pages.
// With GT's cosmetics converted (data.gtInventory), it's GT's: each category lists the GT items you own (bought in City's
// shop, js/gtstore.js; DEV's unlock all lists everything), shown on the little heads the way GT shows them (their
// wardrobe parts on each head), plus our own items that belong there (the camera, the TRUSTED set...). PUT ON / TAKE OFF
// wears them in GT's slots (api.gt / api.setGT).

const ON = new THREE.Color(0xe0484f); // lit button (selected category / equipped item)
const MONKE_HEAD = { center: new THREE.Vector3(0, -0.004, -0.007), height: 0.415 }; // head bounds of models/monke.glb
// GT's City cosmetics (js/gtcos.js) are made for a City display head - the same bust as these little heads, at
// full size: 0.4156 tall, its base the bottom middle, facing +Z
const GT_BUST = 0.4156;
const STRING = new THREE.LineBasicMaterial({ color: 0xf2f2f2 });
// scale a GT item so its biggest side is `size` and centre it on `at` (display-head units)
function fitTo(g, size, at) {
  const box = new THREE.Box3().setFromObject(g);
  const k = size / Math.max(...box.getSize(new THREE.Vector3()).toArray(), 1e-4);
  const c = box.getCenter(new THREE.Vector3()).multiplyScalar(k);
  g.scale.setScalar(k);
  g.position.set(at[0] - c.x, at[1] - c.y, at[2] - c.z);
  return g;
}

function labelMesh(text, w, h, sub) {
  const c = document.createElement('canvas');
  const px = 256;
  c.width = px;
  c.height = Math.round((px * h) / w);
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = '#1b1b1b';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const lines = text.split('\n');
  // biggest font that fits both the height and the widest line
  let size = c.height / (lines.length + 0.4);
  g.font = `700 ${size}px ${FONT}`;
  const widest = Math.max(...lines.map((l) => g.measureText(l).width), 1);
  size = Math.min(size, (size * c.width * 0.86) / widest);
  g.font = `700 ${size}px ${FONT}`;
  lines.forEach((l, i) => g.fillText(l, c.width / 2, c.height / 2 + (i - (lines.length - 1) / 2) * size * 1.05));
  if (sub) {
    g.font = `600 ${size * 0.6}px ${FONT}`;
    g.fillText(sub, c.width / 2, c.height - size * 0.45);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
  m.renderOrder = 2;
  return m;
}

export class Wardrobe {
  // data: { buttons:[{name, box, center, objs}], heads:{item0..,top:{center,size}} (or left/center/right),
  //         front:Vector3, perPage (3), realLabels (GT's own labels on the category / arrow buttons),
  //         parent (what it shows and hides with; the scene if none) }
  // api: { get() -> {hat,face,badge}, set(slot, id|null) }
  constructor(scene, data, api) {
    this.scene = scene;
    this.data = data;
    this.api = api;
    this.cat = data.gtInventory ? 'gt:hat' : 'hat';
    this.page = 0;
    this.cool = 0;
    this.inside = [null, null];
    this.front = data.front.clone().normalize();
    this.perPage = data.perPage || 3;
    const heads = { ...data.heads };
    ['left', 'center', 'right'].forEach((k, i) => heads[k] && !heads['item' + i] && (heads['item' + i] = heads[k]));
    this.headKeys = [...Array.from({ length: this.perPage }, (_, i) => 'item' + i), 'top'];
    this.yaw = Math.atan2(-this.front.x, -this.front.z); // turns a cosmetic's -Z face to look out of the wardrobe
    this.root = new THREE.Group();
    (data.parent || scene).add(this.root); // (City's shows and hides with City)
    this.buttons = data.buttons.map((b) => {
      const size = b.box.getSize(new THREE.Vector3());
      const btn = { ...b, size, hit: b.box.clone().expandByScalar(0.012), rest: b.objs.map((o) => o.position.clone()), down: 0, mats: [] };
      for (const o of b.objs) {
        o.material = o.material.userData.makeOwn ? o.material.userData.makeOwn() : o.material.clone();
        btn.mats.push({ m: o.material, color: o.material.color.clone() });
      }
      return btn;
    });
    this.displays = {};
    for (const k of this.headKeys) {
      const h = heads[k];
      if (!h) continue;
      const g = new THREE.Group();
      const s = h.size.y / MONKE_HEAD.height;
      g.scale.setScalar(s);
      g.rotation.y = this.yaw;
      g.position.copy(h.center).sub(MONKE_HEAD.center.clone().multiplyScalar(s).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw));
      this.root.add(g);
      this.displays[k] = g;
    }
    // GT items: one frame per little head, set up like a City display head
    this.gtDisplays = {};
    for (const k of this.headKeys) {
      const h = heads[k];
      if (!h) continue;
      const g = new THREE.Group();
      g.position.set(h.center.x, h.center.y - h.size.y / 2, h.center.z);
      g.rotation.y = Math.atan2(this.front.x, this.front.z); // the bust's +Z face looks out of the wardrobe
      g.scale.setScalar(h.size.y / GT_BUST);
      this.root.add(g);
      this.gtDisplays[k] = g;
    }
    this.anim = [];
    this.refresh();
    // bought something in City: it's in here now
    SHOP.onChange.add((this.onShop = () => this.refresh()));
  }

  // a GT City item on a little head, the way the City shows it
  gtShow(k, item) {
    const d = this.gtDisplays[k];
    const g = d && buildCosmetic(item.id);
    if (!g) return;
    const kind = item.gt;
    if (kind === 'head') d.add(g); // worn exactly as on a City display head
    else if (kind === 'body' || kind === 'tee') d.add(fitTo(g, kind === 'tee' ? 0.3 : 0.16, [0, 0.09, 0.2])); // held up in front of it
    else if (kind === 'flag') d.add(fitTo(g, 0.42, [0.22, 0.21, 0.06])); // stood up beside it
    else if (kind === 'balloon') {
      // floating beside the head on its string
      fitTo(g, 0.24, [0.24, 0.36, 0.06]);
      const box = new THREE.Box3().setFromObject(g);
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0.24, 0, 0.06), new THREE.Vector3(0.24, box.min.y, 0.06)]), STRING);
      d.add(g, line);
    }
  }
  clearGT() {
    for (const d of Object.values(this.gtDisplays)) {
      for (const c of [...d.children]) {
        d.remove(c);
        if (!c.userData.fromModel) c.traverse((o) => o.geometry?.dispose());
      }
    }
  }

  dispose() {
    SHOP.onChange.delete(this.onShop);
    this.root.parent?.remove(this.root);
    this.root.traverse((o) => {
      o.geometry?.dispose();
      if (o.material?.map) o.material.map.dispose();
    });
  }

  items() {
    if (this.data.gtInventory && this.cat.startsWith('gt:')) {
      const cat = this.cat.slice(3), all = unlockedAll();
      // (every one, model or not: the fireballs and the rainbow river mouth are only effects)
      const gt = GT_ITEMS.list.filter((e) => e.cat === cat && (GT_STAFF.has(e.id) ? !gtLocked(e.id) : all || owns(e.id) || isGifted(e.id))).map((e) => ({ gtid: e.id, id: 'gt:' + e.id, name: e.name, slot: 'gt' }));
      // our own items in this GT category: the repainted staff items (GT items with a look, js/repaint.js), not the
      // plain GT staff items nor the old City-pack copies of GT's items (GT's own are above)
      const own = { hat: 'hat', face: 'face', badge: 'badge', arms: 'hold' }[cat];
      return [...(own ? itemsFor(own).filter((c) => (!c.gtid || c.gtid.includes('~')) && !c.gt) : []), ...gt];
    }
    return SLOTS.includes(this.cat) ? itemsFor(this.cat) : [];
  }
  pages() {
    return Math.max(1, Math.ceil(this.items().length / this.perPage));
  }

  setLabel(btn, text, sub) {
    if (btn.labelText === text + '|' + sub) return;
    btn.labelText = text + '|' + sub;
    if (btn.label) {
      this.root.remove(btn.label);
      btn.label.material.map.dispose();
      btn.label.geometry.dispose();
    }
    if (!text) return (btn.label = null);
    const f = btn.face || (btn.face = this.faceOf(btn));
    const m = labelMesh(text, f.w * 0.9, f.h * 0.8, sub);
    // printed flat on the button's visible face
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(f.right, f.up, f.normal));
    m.position.copy(f.center).addScaledVector(f.normal, 0.0015);
    btn.labelRest = m.position.clone();
    this.root.add(m);
    btn.label = m;
  }

  // The side of the button you actually see: GT's item buttons are tilted blocks, so it isn't simply the
  // "front". Group the button's triangles by facing and take the biggest face pointing at someone
  // kneeling in front of the wardrobe (looking down at it).
  faceOf(btn) {
    const toEye = this.front.clone().add(new THREE.Vector3(0, 0.7, 0)).normalize();
    const faces = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), tri = new THREE.Triangle(), n = new THREE.Vector3();
    for (const o of btn.objs) {
      o.updateMatrixWorld(true);
      const pos = o.geometry.attributes.position, ix = o.geometry.index;
      const count = ix ? ix.count / 3 : pos.count / 3;
      for (let t = 0; t < count; t++) {
        const i0 = ix ? ix.getX(t * 3) : t * 3, i1 = ix ? ix.getX(t * 3 + 1) : t * 3 + 1, i2 = ix ? ix.getX(t * 3 + 2) : t * 3 + 2;
        a.fromBufferAttribute(pos, i0).applyMatrix4(o.matrixWorld);
        b.fromBufferAttribute(pos, i1).applyMatrix4(o.matrixWorld);
        c.fromBufferAttribute(pos, i2).applyMatrix4(o.matrixWorld);
        tri.set(a, b, c);
        const area = tri.getArea();
        if (area < 1e-7) continue;
        tri.getNormal(n);
        let f = faces.find((x) => x.normal.dot(n) > 0.98);
        if (!f) faces.push((f = { normal: n.clone(), area: 0, pts: [], centre: new THREE.Vector3() }));
        f.area += area;
        f.centre.addScaledVector(tri.getMidpoint(new THREE.Vector3()), area);
        f.pts.push(a.clone(), b.clone(), c.clone());
      }
    }
    const biggest = Math.max(...faces.map((f) => f.area));
    let best = null;
    for (const f of faces) if (f.area > biggest * 0.3 && (!best || f.normal.dot(toEye) > best.normal.dot(toEye))) best = f;
    const normal = best.normal.normalize();
    const centre = best.centre.divideScalar(best.area);
    // keep the text upright: "up" on the face is world up laid onto it (or away from you if the face is flat)
    const up = new THREE.Vector3(0, 1, 0).addScaledVector(normal, -normal.y);
    if (up.lengthSq() < 0.01) up.copy(this.front).negate().addScaledVector(normal, this.front.dot(normal));
    up.normalize();
    const right = new THREE.Vector3().crossVectors(up, normal).normalize();
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of best.pts) {
      const d = p.clone().sub(centre);
      x0 = Math.min(x0, d.dot(right)); x1 = Math.max(x1, d.dot(right));
      y0 = Math.min(y0, d.dot(up)); y1 = Math.max(y1, d.dot(up));
    }
    centre.addScaledVector(right, (x0 + x1) / 2).addScaledVector(up, (y0 + y1) / 2);
    return { normal, up, right, centre, center: centre, w: x1 - x0, h: y1 - y0 };
  }

  showOn(display, ids) {
    for (const c of [...display.children]) {
      display.remove(c);
      if (!c.userData.fromModel) c.traverse((o) => o.geometry?.dispose()); // model items share their geometry
    }
    for (const id of ids) {
      if (BY_ID[id]?.gt || BY_ID[id]?.gtid) continue; // GT items go on the GT frames (gtShow / gtOn)
      const g = id && buildCosmetic(id);
      if (!g) continue;
      display.add(g);
      g.traverse((o) => (o.userData.spin || o.userData.bob) && this.anim.push(o));
    }
  }

  // a GT item on a little head, GT's way (HeadModel: its wardrobe parts at the head's own transform)
  gtOn(k, id, forRightSide = false) {
    const h = this.data.heads[k] || this.data.heads[{ item0: 'left', item1: 'center', item2: 'right' }[k]];
    if (!h?.m) return;
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    g.matrix.fromArray(h.m);
    this.root.add(g);
    gtDisplayInto(g, id, 0, forRightSide);
    (this.gtShown ||= []).push(g);
  }
  isWorn(item, worn) {
    // GT's items go in GT's slots; ours (the staff items too) in our own
    return item.slot === 'gt' ? Object.values(worn.gt || {}).includes(item.gtid) : worn[item.slot] === item.id;
  }

  refresh() {
    const items = this.items();
    this.page = Math.min(this.page, this.pages() - 1);
    const worn = this.api.get();
    this.anim = [];
    this.clearGT();
    for (const g of this.gtShown || []) this.root.remove(g);
    this.gtShown = [];
    this.headKeys.slice(0, -1).forEach((k, i) => {
      const item = items[this.page * this.perPage + i];
      if (item?.gtid) {
        if (this.displays[k]) this.showOn(this.displays[k], []);
        return this.gtOn(k, item.gtid);
      }
      if (this.displays[k]) this.showOn(this.displays[k], item && (item.slot === 'hat' || item.slot === 'face') ? [item.id] : []);
      if (item?.gt) return this.gtShow(k, item);
      // holdables stand up beside the little head
      if (item && item.slot === 'hold' && this.displays[k]) {
        const g = buildCosmetic(item.id);
        const d = BY_ID[item.id]?.display;
        if (g && d) {
          g.position.set(...d.pos);
          g.rotation.set(...d.rot);
          if (d.scale) g.scale.setScalar(d.scale); // small things are hard to see on the little stands
          this.displays[k].add(g);
        } else if (g) {
          g.rotation.x = Math.PI / 2; // shaft (-Z) points up
          g.position.set(-0.19, -0.24, -0.16); // in front of the head, off to one side
          this.displays[k].add(g);
        }
      }
      // badges have no head to sit on: pin them to the front of the little head instead
      if (item && item.slot === 'badge' && this.displays[k]) {
        const g = buildCosmetic(item.id);
        if (g) {
          g.position.set(0, -0.06, -0.2);
          g.scale.setScalar(g.userData.fromModel ? 1.3 : 2.2);
          this.displays[k].add(g);
        }
      }
    });
    if (this.displays.top) this.showOn(this.displays.top, [worn.hat, worn.face]);
    // your outfit on the equipped head, GT's way (its whole worn set, each item's right side for the right-hand slots),
    // with our staff items (GT items, js/cosmetics.js) in their GT slots
    const outfit = { ...(worn.gt || {}) };
    for (const slot of SLOTS) if (BY_ID[worn[slot]]?.gtid) outfit[BY_ID[worn[slot]].gtSlot] = BY_ID[worn[slot]].gtid;
    for (const [slot, id] of Object.entries(outfit)) this.gtOn('top', id, /Right$/.test(slot));
    // its mannequin goes while something worn covers it (CosmeticSO.hideWardrobeMannequin: furs, the music tapes...)
    const mq = this.data.heads.top?.mannequin;
    if (mq) mq.visible = !Object.values(outfit).some((id) => gtItem(id)?.hideMannequin);
    for (const id of [worn.hat, worn.face]) if (BY_ID[id]?.gt) this.gtShow('top', BY_ID[id]); // your outfit
    const real = this.data.realLabels;
    for (const b of this.buttons) {
      let on = false;
      if (SLOTS.includes(b.name) || b.name.startsWith('gt:')) {
        on = this.cat === b.name;
        if (!real) this.setLabel(b, SLOT_LABEL[b.name]);
      } else if (b.name === 'left') !real && this.setLabel(b, '<');
      else if (b.name === 'right') !real && this.setLabel(b, '>');
      else if (b.name.startsWith('item')) {
        const item = items[this.page * this.perPage + +b.name.slice(4)];
        on = !!item && this.isWorn(item, worn);
        if (real) this.setLabel(b, item ? (on ? 'TAKE OFF' : 'PUT ON') : '', item ? item.name : null);
        else this.setLabel(b, item ? item.name.replace(' ', '\n') : '', null);
      }
      for (const { m, color } of b.mats) m.color.copy(on ? ON : color);
    }
  }

  press(name) {
    const b = this.buttons.find((x) => x.name === name);
    if (b) b.down = 0.15;
    audio.key();
    if (SLOTS.includes(name) || name.startsWith('gt:')) {
      if (this.cat !== name) this.page = 0;
      this.cat = name;
    } else if (name === 'left') this.page = (this.page + this.pages() - 1) % this.pages();
    else if (name === 'right') this.page = (this.page + 1) % this.pages();
    else if (name.startsWith('item')) {
      const item = this.items()[this.page * this.perPage + +name.slice(4)];
      if (!item) return;
      const worn = this.api.get(), was = this.isWorn(item, worn);
      if (item.slot === 'gt') this.api.toggleGT(item.gtid);
      else this.api.set(item.slot, was ? null : item.id);
      audio.bloop(was ? 0.8 : 1.2);
    }
    this.refresh();
  }

  poke(fingers) {
    for (let h = 0; h < fingers.length; h++) {
      const p = fingers[h];
      let hit = null, best = Infinity;
      if (p) {
        for (const b of this.buttons) {
          if (!(b.obb ? inBox(b.obb, p) : b.hit.containsPoint(p))) continue;
          const d = b.center.distanceToSquared(p);
          if (d < best) {
            best = d;
            hit = b;
          }
        }
      }
      if (hit && hit !== this.inside[h] && this.cool <= 0) {
        this.press(hit.name);
        this.cool = 0.15;
        this.onPress?.(h);
      }
      this.inside[h] = hit;
    }
  }

  update(dt) {
    this.cool -= dt;
    for (const b of this.buttons) {
      if (b.down > 0) b.down -= dt;
      const off = b.down > 0 ? 0.006 : 0;
      b.objs.forEach((o, i) => o.position.copy(b.rest[i]).addScaledVector(this.front, -off));
      if (b.label && b.labelRest) b.label.position.copy(b.labelRest).addScaledVector(this.front, -off);
    }
    const t = performance.now() / 1000;
    for (const o of this.anim) {
      if (o.userData.spin) o.rotation.y = t * o.userData.spin;
      if (o.userData.bob) o.position.y = 0.2 + Math.sin(t * 2.5) * 0.008;
    }
  }
}
