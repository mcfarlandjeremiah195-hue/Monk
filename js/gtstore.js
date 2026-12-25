// GT's shop, the way GT runs it (CosmeticsController, its stands, checkout, fitting rooms, ATMs, currency board):
//   - Shiny Rocks: your balance (saved), 100 more each day (a new UTC date), and the ATMs' packs (1000 / 2200 / 5000 /
//     11000 - GT sells them; here they're free)
//   - City's stands show their item (on the stand type's display, placed GT's way) with its price and ADD TO CART
//   - the cart (12 at most, newest first) shows on the fitting room's TRY ON buttons and the checkout's cart buttons;
//     TRY ON wears it for a while; at the checkout, pick a cart item and buy it: GT's own screens and answers
//   - what you own is the wardrobe's (js/wardrobe.js) to wear
// Prices: GT's own from NosDump's catalog (maps/gt-game/gt-catalog.json, tools/gt-game-map.mjs copies it in); without
// it, a guess by category (shown as such). That catalog also carries your real GT items + rocks, brought in once.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FONT, store, inBox } from './util.js';
import { audio } from './audio.js';
import { GT_ITEMS, gtItem, slotsFor, gtDisplayInto } from './gtitems.js';
import { setStandLive } from './realgt.js';

const DAILY = 100;
const START = 10000; // everyone starts with this many Shiny Rocks
const CART_MAX = 12;
// what a cosmetic costs without GT's catalog (a rough guess by category)
const GUESS = { hat: 750, face: 500, badge: 500, paw: 750, chest: 750, fur: 1500, shirt: 600, back: 1000, arms: 1000, pants: 600, tagEffect: 1250, set: 3000 };

export const SHOP = {
  rocks: store.get('gt.rocks', START),
  owned: new Set(store.get('gt.owned', [])),
  catalog: null, // GT's (id -> { cost, name, ... }) or null
  standItems: null, // stand name -> the item GT had on it when NosDump looked
  onChange: new Set(),
};
// players from before the starting rocks: topped up to them, once
if (!store.get('gt.started', false)) {
  SHOP.rocks = Math.max(SHOP.rocks, START);
  store.set('gt.rocks', SHOP.rocks);
  store.set('gt.started', true);
}
const save = () => {
  store.set('gt.rocks', SHOP.rocks);
  store.set('gt.owned', [...SHOP.owned]);
  for (const f of SHOP.onChange) f();
};
export const priceOf = (id) => {
  const c = SHOP.catalog?.get(id);
  if (c && c.cost > 0) return c.cost;
  return GUESS[gtItem(id)?.cat] ?? 750;
};
export const pricesAreGT = () => !!SHOP.catalog;
export const owns = (id) => SHOP.owned.has(id);
export function addRocks(n) {
  SHOP.rocks = Math.max(0, SHOP.rocks + n);
  save();
}
// every item a set bundles comes with it
export function unlock(id) {
  SHOP.owned.add(id);
  for (const m of gtItem(id)?.set || []) SHOP.owned.add(m);
  save();
}
export function setOwned(ids) {
  SHOP.owned = new Set(ids);
  save();
}

// GT's catalog (NosDump), once
let loading = null;
export function loadShop(base = 'maps/gt-game/') {
  return (loading ||= (async () => {
    const cat = await fetch(base + 'gt-catalog.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (cat?.items?.length) {
      SHOP.catalog = new Map(cat.items.map((i) => [String(i.id).replace(/\.$/, ''), i]));
      // what GT's stands hold right now - by stand name, but City reuses names (Stand1 x56), so only names used once
      const city = (cat.stands || []).filter((s) => s.scene === 'City');
      const uses = new Map();
      for (const s of city) uses.set(s.stand, (uses.get(s.stand) || 0) + 1);
      SHOP.standItems = new Map(city.filter((s) => s.item && uses.get(s.stand) === 1).map((s) => [s.stand, String(s.item).replace(/\.$/, '')]));
      // your own GT items and rocks, brought over the first time (after that the rocks are this game's)
      if (!store.get('gt.imported', false)) {
        for (const id of cat.owned || []) SHOP.owned.add(String(id).replace(/\.$/, ''));
        if (cat.currency > 0) SHOP.rocks = Math.max(SHOP.rocks, cat.currency);
        store.set('gt.imported', true);
        save();
      }
    }
    daily();
    return SHOP;
  })());
}

// GT's daily rocks: once per (UTC) day
export function daily() {
  const today = new Date().toISOString().slice(0, 10);
  if (store.get('gt.lastDaily', '') === today) return false;
  store.set('gt.lastDaily', today);
  addRocks(DAILY);
  return true;
}
export function secondsToTomorrow() {
  const now = new Date();
  return Math.floor((Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - now.getTime()) / 1000);
}

// ------------------------------------------------------------------ text on GT's text objects
// A canvas on a quad where GT had a TMP text: m = its game-space matrix, w x h its rect (UI units, pivot in the
// middle); front = where Unity shows it. Drawn when changed.
class TextQuad {
  constructor(parent, t, px = 256) {
    this.t = t;
    const aspect = Math.max(0.05, t.w / Math.max(1e-6, t.h));
    this.canvas = document.createElement('canvas');
    this.canvas.width = px;
    this.canvas.height = Math.max(8, Math.round(px / aspect));
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    const M = new THREE.Matrix4().fromArray(t.m);
    const g = new THREE.BufferGeometry();
    const corner = (u, v) => new THREE.Vector3(-(u - 0.5) * t.w, (v - 0.5) * t.h, 0).applyMatrix4(M);
    const P = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
    g.setAttribute('position', new THREE.Float32BufferAttribute(P.flatMap((p) => p.toArray()), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: true }));
    this.mesh.renderOrder = 3;
    parent.add(this.mesh);
    this.text = null;
  }
  // GT's look: its colour, centred (or left for the purchase / ATM screens), the size fitted to the rect
  set(text, { align = this.t.align === 1 ? 'left' : 'center', color = this.t.color, size = null } = {}) {
    text = String(text ?? '');
    if (text === this.text) return;
    this.text = text;
    const c = this.ctx, W = this.canvas.width, H = this.canvas.height;
    c.clearRect(0, 0, W, H);
    // GT's own font size (rect units, like the rect), shrunk if the text needs it
    const lines = wrap(c, text, W, H, size, this.t.size > 0 && this.t.h > 0 ? (this.t.size / this.t.h) * H : null);
    c.fillStyle = color ? `rgba(${Math.round(color[0] * 255)},${Math.round(color[1] * 255)},${Math.round(color[2] * 255)},${color[3] ?? 1})` : '#111';
    c.textBaseline = 'middle';
    c.textAlign = align;
    const lh = lines.size * 1.12, top = H / 2 - ((lines.list.length - 1) * lh) / 2;
    lines.list.forEach((l, i) => c.fillText(l, align === 'left' ? W * 0.03 : W / 2, top + i * lh));
    this.tex.needsUpdate = true;
  }
  set visible(v) {
    this.mesh.visible = v;
  }
  dispose() {
    this.mesh.parent?.remove(this.mesh);
    this.tex.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
// Several of GT's texts in one draw: each its own quad, each drawing into its own band of one canvas (a City stand's
// button label + its price)
class TextQuads {
  constructor(parent, ts, px = 128) {
    this.ts = ts;
    this.bandH = Math.max(8, Math.round(px / Math.max(0.05, ...ts.map((t) => t.w / Math.max(1e-6, t.h)).map((a) => Math.min(a, 8)))));
    this.canvas = document.createElement('canvas');
    this.canvas.width = px;
    this.canvas.height = this.bandH * ts.length;
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    const pos = [], uv = [], idx = [];
    ts.forEach((t, i) => {
      const M = new THREE.Matrix4().fromArray(t.m), v0 = 1 - (i + 1) / ts.length, v1 = 1 - i / ts.length, b = pos.length / 3;
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        pos.push(...new THREE.Vector3(-(u - 0.5) * t.w, (v - 0.5) * t.h, 0).applyMatrix4(M).toArray());
        uv.push(u, v ? v1 : v0);
      }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false, fog: true }));
    this.mesh.renderOrder = 3;
    parent.add(this.mesh);
    this.texts = ts.map(() => null);
  }
  set(i, text) {
    text = String(text ?? '');
    if (text === this.texts[i]) return;
    this.texts[i] = text;
    const t = this.ts[i], c = this.ctx, W = this.canvas.width, H = this.bandH, y0 = i * H;
    c.clearRect(0, y0, W, H);
    c.save();
    c.beginPath();
    c.rect(0, y0, W, H);
    c.clip();
    const lines = wrap(c, text, W, H, null, t.size > 0 && t.h > 0 ? (t.size / t.h) * H : null);
    const col = t.color;
    c.fillStyle = col ? `rgba(${Math.round(col[0] * 255)},${Math.round(col[1] * 255)},${Math.round(col[2] * 255)},${col[3] ?? 1})` : '#111';
    c.textBaseline = 'middle';
    c.textAlign = 'center';
    const lh = lines.size * 1.12, top = y0 + H / 2 - ((lines.list.length - 1) * lh) / 2;
    lines.list.forEach((l, k) => c.fillText(l, W / 2, top + k * lh));
    c.restore();
    this.tex.needsUpdate = true;
  }
  set visible(v) {
    this.mesh.visible = v;
  }
}

// the biggest font that fits: words wrapped to the width, all the lines into the height
function wrap(c, text, W, H, fixed, start) {
  for (let size = fixed || Math.floor(Math.min(H * 0.42, start || Infinity)); size >= 6; size -= 2) {
    c.font = `700 ${size}px ${FONT}`;
    const list = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (const word of para.split(' ')) {
        const tryLine = line ? line + ' ' + word : word;
        if (c.measureText(tryLine).width > W * 0.94 && line) {
          list.push(line);
          line = word;
        } else line = tryLine;
      }
      list.push(line);
    }
    if (fixed || (list.length * size * 1.12 <= H * 0.96 && list.every((l) => c.measureText(l).width <= W * 0.96))) return { list, size };
  }
  return { list: [text], size: 6 };
}


// ------------------------------------------------------------------ City's shop in the world
const LIT = new THREE.Color(0xe0484f); // a pressed / selected GT button
const LIT_RGB = [0xe0 / 255, 0x48 / 255, 0x4f / 255]; // (as a vertex colour: the array shader takes those as sRGB)
const SHOW_DIST = 8; // stands this near you show their item (the rest wait, for the Quest's draw calls)
const TEXT_DIST = 6; // and their price / button text
const NEAR_MAX = 18; // at most this many at once
const ATM_PACKS = [[1000, '$4.99'], [2200, '$9.99'], [5000, '$19.99'], [11000, '$39.99']];
const CLAIMED_DOWN = 0.52, CLAIMED_H = 0.24; // the board's CLAIMED strip: how far below the timer rect's middle, how tall (x its height)

export class CityShop {
  // data: gt.json scenes.city.store; seps: the City part's separate nodes; api: { tryOn(outfit|null), outfit() }
  constructor(scene, data, seps, api) {
    this.scene = scene;
    this.data = data;
    this.api = api;
    this.root = new THREE.Group();
    this.root.name = 'gt-shop';
    scene.add(this.root);
    this.cart = [];
    this.tryOn = {};
    this.stage = 'start';
    this.toBuy = null;
    this.line = 'SELECT AN ITEM FROM YOUR CART TO PURCHASE!';
    this.leftText = '-';
    this.rightText = '-';
    this.atm = data.atms.map(() => ({ stage: 'begin', pack: null }));
    this.inside = [null, null];
    this.cool = 0;
    // every shop button is one draw: they're merged (by material) into one mesh, and a lit button is its vertices
    // recoloured (the array material multiplies by vertex colour)
    const merge = new Map(); // material -> [{ b, mesh }]
    const btn = (b, noQuad = false) => {
      if (!b) return null;
      const mesh = b.node && seps.get(b.node);
      const out = { ...b, mesh, quad: b.text && !noQuad ? new TextQuad(this.root, b.text, 128) : null, down: 0, range: null };
      if (mesh?.geometry?.attributes.color) (merge.get(mesh.material) || merge.set(mesh.material, []).get(mesh.material)).push(out);
      return out;
    };
    this.stands = data.stands.filter((s) => s.on).map((s) => {
      const ts = [s.button?.text, s.price].filter(Boolean);
      return { ...s, item: SHOP.standItems?.get(s.name) || s.item, btn: btn(s.button, true), labels: ts.length ? new TextQuads(this.root, ts) : null, priceAt: s.button?.text ? 1 : 0, display: null, near: false, close: true };
    });
    this.cartBtns = data.cart.map(btn);
    this.fitBtns = data.fitting.map(btn);
    this.checkouts = data.checkouts.map((c) => ({ ...c, quad: c.text ? new TextQuad(this.root, c.text, 512) : null, left: btn(c.left), right: btn(c.right), display: null }));
    this.atms = data.atms.map((a) => ({ ...a, quad: a.text ? new TextQuad(this.root, a.text, 512) : null, buttons: a.buttons.map(btn) }));
    this.merged = [];
    for (const [mat, list] of merge) {
      const geos = list.map((x) => {
        x.mesh.updateWorldMatrix(true, false);
        // (in the City part's space: the merged mesh goes where the buttons were)
        return x.mesh.geometry.clone().applyMatrix4(new THREE.Matrix4().copy(x.mesh.parent.matrixWorld).invert().multiply(x.mesh.matrixWorld));
      });
      const geo = mergeGeometries(geos);
      if (!geo) continue;
      let at = 0;
      list.forEach((x, i) => {
        const n = geos[i].attributes.position.count;
        x.range = { geo, start: at, count: n };
        at += n;
      });
      const m = new THREE.Mesh(geo, mat);
      list[0].mesh.parent.add(m);
      for (const x of list) x.mesh.parent?.remove(x.mesh);
      geo.userData.base = geo.attributes.color.array.slice();
      this.merged.push(m);
    }
    // (GT's own daily text, "WAITING TO GET DAILY ROCKS...", covers the whole board: a little CLAIMED goes under the
    // timer instead, in a strip of the timer's rect moved down below it)
    const t = data.board?.text, under = t && { ...t, m: t.m.map((v, i) => (i >= 12 && i <= 14 ? v - t.m[i - 8] * CLAIMED_DOWN * t.h : v)), h: CLAIMED_H * t.h };
    this.board = t && { text: new TextQuad(this.root, t, 256), claimed: new TextQuad(this.root, under, 256) };
    this.boardT = 0;
    SHOP.onChange.add((this.onShop = () => this.refresh()));
    this.refresh();
  }
  dispose() {
    SHOP.onChange.delete(this.onShop);
    this.scene.remove(this.root);
    for (const s of this.stands) setStandLive(s.i, false);
  }

  // every button the shop has, for poking (and the sim's PRESS tool): [{ box, press() }]
  get buttons() {
    const out = [];
    for (const s of this.stands) if (s.btn?.box && s.near) out.push({ box: s.btn.box, b: s.btn, press: () => this.pressStand(s) });
    this.cartBtns.forEach((b, i) => b?.box && out.push({ box: b.box, b, press: () => this.pressCart(i) }));
    this.fitBtns.forEach((b, i) => b?.box && out.push({ box: b.box, b, press: () => this.pressFit(i) }));
    for (const c of this.checkouts) for (const side of ['left', 'right']) c[side]?.box && out.push({ box: c[side].box, b: c[side], press: () => this.pressBuy(side) });
    this.atms.forEach((a, i) => a.buttons.forEach((b) => b?.box && out.push({ box: b.box, b, press: () => this.pressAtm(i, b.size) })));
    return out;
  }
  poke(fingers) {
    const list = this.buttons;
    for (let h = 0; h < fingers.length; h++) {
      const p = fingers[h];
      const hit = p ? list.find((x) => inBox(x.box, p)) : null;
      const key = hit?.b || null;
      if (key && key !== this.inside[h] && this.cool <= 0) {
        hit.b.down = 0.15;
        hit.press();
        audio.key();
        this.cool = 0.15;
        this.onPress?.(h);
      }
      this.inside[h] = key;
    }
  }

  // ---------------------------------------------------------------- GT's rules
  // a stand's button: in or out of the cart (newest first, the oldest drops off past 12)
  pressStand(s) {
    if (!s.item) return;
    const i = this.cart.indexOf(s.item);
    if (i >= 0) {
      this.cart.splice(i, 1);
      for (const [slot, id] of Object.entries(this.tryOn)) if (id === s.item) delete this.tryOn[slot];
      this.api.tryOn(this.tryOn);
    } else {
      this.cart.unshift(s.item);
      if (this.cart.length > CART_MAX) this.cart.length = CART_MAX;
    }
    this.refresh();
  }
  // a TRY ON button: that cart item on (or off) you for now
  pressFit(i) {
    const id = this.cart[i];
    if (!id) return;
    const on = Object.values(this.tryOn).includes(id) || (gtItem(id)?.set || []).some((m) => Object.values(this.tryOn).includes(m));
    if (on) {
      for (const [slot, x] of Object.entries(this.tryOn)) if (x === id || gtItem(id)?.set?.includes(x)) delete this.tryOn[slot];
    } else for (const m of gtItem(id)?.set || [id]) for (const slot of slotsFor(gtItem(m)).slice(0, 1)) this.tryOn[slot] = m;
    this.api.tryOn(Object.keys(this.tryOn).length ? this.tryOn : null);
    this.refresh();
  }
  // a checkout cart button: that item is the one to buy
  pressCart(i) {
    const id = this.cart[i];
    if (!id || this.stage === 'buying') return;
    this.toBuy = id;
    this.stage = 'checkout';
    this.process(null);
  }
  pressBuy(side) {
    this.process(side);
  }
  // CosmeticsController.ProcessPurchaseItemState
  process(side) {
    const id = this.toBuy;
    const say = (line, l, r) => {
      this.line = line;
      if (l != null) this.leftText = l;
      if (r != null) this.rightText = r;
    };
    switch (this.stage) {
      case 'start':
        this.toBuy = null;
        say('SELECT AN ITEM FROM YOUR CART TO PURCHASE!', '-', '-');
        break;
      case 'checkout':
        if (owns(id)) {
          say('YOU ALREADY OWN THIS ITEM!', '-', '-');
          this.stage = 'owned';
        } else if (priceOf(id) <= SHOP.rocks) {
          say('DO YOU WANT TO BUY THIS ITEM?', 'NO!', 'YES!');
          this.stage = 'selected';
        } else {
          say('INSUFFICIENT SHINY ROCKS FOR THIS ITEM!', '-', '-');
          this.stage = 'start';
        }
        break;
      case 'selected':
        if (side === 'right') {
          say('ARE YOU REALLY SURE?', 'YES! I NEED IT!', 'LET ME THINK ABOUT IT');
          this.stage = 'final';
        } else if (side === 'left') {
          this.stage = 'checkout';
          return this.process(null);
        }
        break;
      case 'final':
        if (side === 'left') {
          // bought: rocks off, the item (a set: everything in it) yours, and on you
          SHOP.rocks -= priceOf(id);
          unlock(id);
          say('SUCCESS! ENJOY YOUR NEW ITEM!', '-', '-');
          this.stage = 'success';
          this.tryOn = {};
          this.api.tryOn(null);
          this.api.wear?.(id);
          audio.bloop(1.4);
        } else if (side === 'right') {
          this.stage = 'checkout';
          return this.process(null);
        }
        break;
    }
    this.refresh();
  }
  // ATM_Manager: BEGIN -> BALANCE / PURCHASE -> a pack -> CONFIRM (free here), BACK to go back
  pressAtm(i, size) {
    const a = this.atm[i];
    const opt = { one: 0, two: 1, three: 2, four: 3 }[size];
    if (size === 'back') a.stage = a.stage === 'begin' || a.stage === 'menu' ? 'begin' : 'menu';
    else if (a.stage === 'begin') a.stage = 'menu';
    else if (a.stage === 'menu') a.stage = opt === 0 ? 'balance' : opt === 1 ? 'choose' : 'menu';
    else if (a.stage === 'choose' && opt != null) {
      a.pack = ATM_PACKS[opt];
      a.stage = 'confirm';
    } else if (a.stage === 'confirm' && opt === 0) {
      addRocks(a.pack[0]);
      a.stage = 'success';
      audio.bloop(1.5);
    } else if (a.stage === 'success' || a.stage === 'balance') a.stage = 'menu';
    this.refresh();
  }

  // ---------------------------------------------------------------- drawing
  refresh() {
    const lit = (b, on) => {
      const r = b?.range;
      if (!r || b.lit === !!on) return;
      b.lit = !!on;
      const col = r.geo.attributes.color, base = r.geo.userData.base, k = col.normalized && col.array instanceof Uint8Array ? 255 : 1;
      for (let i = r.start; i < r.start + r.count; i++)
        for (let c = 0; c < 3; c++) col.array[i * col.itemSize + c] = on ? LIT_RGB[c] * k : base[i * col.itemSize + c];
      col.needsUpdate = true;
    };
    for (const s of this.stands) {
      const inCart = s.item && this.cart.includes(s.item);
      lit(s.btn, inCart);
      if (s.button?.text) s.labels?.set(0, s.item ? (inCart ? s.btn.on || 'REMOVE FROM CART' : s.btn.off || 'ADD TO CART') : '');
      if (s.price) s.labels?.set(s.priceAt, s.item ? (owns(s.item) ? 'OWNED' : 'PRICE: ' + priceOf(s.item) + (pricesAreGT() ? '' : '*')) : '');
    }
    const name = (id) => gtItem(id)?.name || '';
    this.fitBtns.forEach((b, i) => {
      const id = this.cart[i], on = !!id && (Object.values(this.tryOn).includes(id) || (gtItem(id)?.set || []).some((m) => Object.values(this.tryOn).includes(m)));
      lit(b, on);
      b?.quad?.set(id ? name(id) + '\n' + (on ? b.on || 'TAKE OFF' : b.off || 'TRY ON') : b?.off ? '' : '');
    });
    this.cartBtns.forEach((b, i) => {
      const id = this.cart[i];
      lit(b, !!id && id === this.toBuy);
      b?.quad?.set(id ? name(id) + '\n' + (id === this.toBuy ? b.on || 'DESELECT' : b.off || 'SELECT') : '');
    });
    const sel = this.toBuy;
    for (const c of this.checkouts) {
      c.quad?.set('SELECTION: ' + (sel ? name(sel) : '') + '\nITEM COST: ' + (sel ? priceOf(sel) : 0) + '\nYOU HAVE: ' + SHOP.rocks + '\n\n' + this.line);
      c.left?.quad?.set(this.leftText);
      c.right?.quad?.set(this.rightText);
      // the item you picked, on the checkout's head
      if (c.head && c.shown !== sel) {
        c.shown = sel;
        if (c.display) this.root.remove(c.display);
        c.display = sel ? this.place(sel, c.head, 1) : null;
      }
    }
    this.atms.forEach((a, i) => {
      const st = this.atm[i];
      const text = {
        begin: 'WELCOME! PRESS ANY BUTTON TO BEGIN.',
        menu: 'CHECK YOUR BALANCE OR PURCHASE MORE SHINY ROCKS.',
        balance: 'CURRENT BALANCE:\n\n' + SHOP.rocks,
        choose: 'CHOOSE AN AMOUNT OF SHINY ROCKS TO PURCHASE.',
        confirm: st.pack ? `YOU HAVE CHOSEN TO PURCHASE ${st.pack[0]} SHINY ROCKS. IN NOS MONKE THEY'RE FREE: CONFIRM TO GET THEM.` : '',
        success: 'SUCCESS! YOUR SHINY ROCKS HAVE BEEN ADDED.\n\nCURRENT BALANCE: ' + SHOP.rocks,
      }[st.stage];
      a.quad?.set(text);
      // the buttons' labels follow the screen (GT's right column)
      const labels = {
        begin: { one: '', two: '', three: '', four: 'BEGIN' },
        menu: { one: 'BALANCE', two: 'PURCHASE', three: '', four: '' },
        balance: { one: '', two: '', three: '', four: '' },
        choose: Object.fromEntries(['one', 'two', 'three', 'four'].map((k, j) => [k, ATM_PACKS[j][0] + ' - FREE' + (j ? ` (${[0, 10, 25, 37][j]}% BONUS!)` : '')])),
        confirm: { one: 'CONFIRM', two: '', three: '', four: '' },
        success: { one: '', two: '', three: '', four: '' },
      }[st.stage];
      for (const b of a.buttons) b?.quad?.set(b.size === 'back' ? 'BACK' : labels?.[b.size] ?? '');
    });
    this.drawBoard();
  }
  drawBoard() {
    if (!this.board) return;
    const s = secondsToTomorrow();
    this.board.text?.set(SHOP.rocks + '\n\n' + Math.floor(s / 3600) + ' HR, ' + Math.floor((s % 3600) / 60) + 'MIN', { color: [1, 1, 1, 1] });
    this.board.claimed.set(store.get('gt.lastDaily', '') === new Date().toISOString().slice(0, 10) ? 'CLAIMED' : '', { color: [1, 1, 1, 0.85] });
  }
  // an item shown the way a stand of this type shows it (HeadModel_CosmeticStand): its store (else wardrobe) parts at
  // the stand's display, by the part's Mount_<type> if it has one, else where the type says
  place(id, headMatrix, bust) {
    const g = new THREE.Group();
    g.matrixAutoUpdate = false;
    g.matrix.fromArray(headMatrix);
    g.matrixWorldNeedsUpdate = true;
    this.root.add(g);
    gtDisplayInto(g, id, bust);
    return g;
  }

  update(dt, head) {
    this.cool -= dt;
    for (const b of [...this.cartBtns, ...this.fitBtns, ...this.stands.map((s) => s.btn), ...this.checkouts.flatMap((c) => [c.left, c.right]), ...this.atms.flatMap((a) => a.buttons)])
      if (b?.down > 0) b.down -= dt;
    // stands near you show their item (and their price / button text)
    if (head) {
      // (the nearest NEAR_MAX of them in a crowded department)
      for (const s of this.stands) s.d = Math.hypot(s.head[12] - head.x, s.head[13] - head.y, s.head[14] - head.z);
      const cut = this.stands.filter((s) => s.d < SHOW_DIST).sort((a, b) => a.d - b.d)[NEAR_MAX]?.d ?? Infinity;
      for (const s of this.stands) {
        const d = s.d;
        const near = d < SHOW_DIST && d < cut, close = d < TEXT_DIST && d < cut;
        if (near !== s.near) {
          s.near = near;
          if (near && !s.display && s.item) s.display = this.place(s.item, s.head, s.bust);
          if (s.display) s.display.visible = near;
          setStandLive(s.i, !!s.display && near); // (GT's baked copy of the stand's item gives way: js/realgt.js)
        }
        if (close !== s.close) {
          s.close = close;
          if (s.labels) s.labels.visible = close;
        }
      }
    }
    this.boardT -= dt;
    if (this.boardT <= 0) {
      this.boardT = 20;
      if (daily()) this.refresh();
      else this.drawBoard();
    }
  }
  // leaving City: what you were trying on comes off (GT clears its try-on set)
  leave() {
    if (!Object.keys(this.tryOn).length) return;
    this.tryOn = {};
    this.api.tryOn(null);
    this.refresh();
  }
}
