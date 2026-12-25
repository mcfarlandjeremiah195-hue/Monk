import * as THREE from 'three';
import { buildCosmetic } from './cosmetics.js';
import { audio } from './audio.js';
import { FONT, store } from './util.js';

// The TRUSTED booth. On the old (Sketchfab) City: its empty "Temp_Cosmetics_Hut" (the concrete hut by the scaffolding
// in the cosmetics room), a green barrier closing the hut's door and windows. On GT's own City (the real map, where
// that hut is gone): the empty long hut under the ledge up to the Mountains door (Hut_1H, by the teleporter plaza),
// the items on GT's own long shelf at its end wall behind a green glass case.
// The TRUSTED set (GT items repainted, js/repaint.js) stands on the shelf, each item with its own CLAIM button hung on the shelf's front
// edge below it. Pressing one (fingertip in VR, the PRESS tool in the sim) calls onClaim(id), which unlocks that item
// for you (main.js saves it).
// The number on the barrier counts down from 10000 (seconds) only while you're in the game, saving as it goes, and the
// barrier goes when it reaches 0. A secret button, pressed 3 times within 5 s of each other, opens it straight away: a
// tiny disc the colour of the wall round it. Old City: low on the back of the table in the empty top-level hut
// (hut__7__1), facing the wall through a 30 cm gap. GT's City: in the same hut as the booth, at the far end (by the
// door), low on the end wall in the corner with the back wall.

export const TRUSTED_SET = ['silverstick', 'trustedbadge', 'viphat'];

const UP = new THREE.Vector3(0, 1, 0);
// Each layout's shelf frame: O, U along the shelf (left -> right as you face it), F out of the shelf's front (where the
// items face); at(u, d, y) = O + u U + d F. spots: where along the shelf each item stands. panes: the barrier (centre
// [u, d, y], width, height, facing F or U, where its number goes).
const LAYOUTS = {
  // The old City's hut, measured in the rip: O on its back wall, U along its front, F out through the windows. The
  // front wall sits at d = 2.2..2.4: a door at u = -2.7..-1.9 (sill 16.2) and one long window at u = -1.6..2.9 (sill
  // 16.40), both up to 17.42; the roof is at 17.68. The back shelf (hutshelf__1__2) runs u = -1.0..1.05,
  // d = -0.15..0.35, top 16.422, on legs (its front is open). One pane through the front wall, over the door and window.
  old: {
    O: new THREE.Vector3(45.65, 0, -111.5), U: new THREE.Vector3(0.516, 0, -0.856), F: new THREE.Vector3(0.856, 0, 0.516),
    top: 16.422, itemD: 0.1, edgeD: 0.36,
    spots: [{ id: 'silverstick', u: -0.62 }, { id: 'trustedbadge', u: 0.03 }, { id: 'viphat', u: 0.68 }],
    panes: [{ c: [0.1, 2.3, 16.81], w: 5.8, h: 1.42, face: 'F', text: [1.95, 0.17], textW: 1.2 }],
  },
  // GT's empty long hut under the Mountains ledge (City_Pretty/.../OutsideBuildings/Hut_1H/sunglasses hutlong), measured
  // on the real map. O = the middle of the line of stand mounts on GT's long shelf (HutShelf_Long, its 5 stands off),
  // which stands against the hut's left end wall; F runs from that wall along the hut, U across it toward the front.
  // The end wall is at d = -0.25, the back wall at u = -1.29, the front wall at u = 1.12 with a counter-height window
  // from the shelf to d ~ 3.6 and a doorway near the far end (d ~ 4.4..5.2); the far end wall is at d = 5.5. The floor
  // slopes up the hut (14.85 at the shelf, 15.26 at the far end) under a 1.7 m roof. The glass case: a pane across the
  // hut at d = 0.8, one in the window beside the shelf. The secret disc: low on the far end wall, by the back wall.
  mountain: {
    O: new THREE.Vector3(29.7, 0, -106.97), U: new THREE.Vector3(0.5111, 0, -0.8595), F: new THREE.Vector3(0.8595, 0, 0.5111),
    top: 15.2, itemD: 0, edgeD: 0.2,
    spots: [{ id: 'silverstick', u: -0.6 }, { id: 'trustedbadge', u: 0 }, { id: 'viphat', u: 0.6 }],
    panes: [
      { c: [-0.085, 0.8, 15.74], w: 2.41, h: 1.62, face: 'F', text: [0.085, 0.42], textW: 0.85 },
      { c: [1.1, 0.275, 15.7], w: 1.05, h: 1.62, face: 'U' },
    ],
    secret: { pos: new THREE.Vector3(33.943, 15.481, -103.342), normal: new THREE.Vector3(-0.856, -0.088, -0.509).normalize(), r: 0.012, color: 0x89999d },
  },
};
let L = LAYOUTS.old;
const at = (u, d, y) => L.O.clone().addScaledVector(L.U, u).addScaledVector(L.F, d).setY(y);
const yawOf = (v) => Math.atan2(v.x, v.z); // turns +Z to face v
// each CLAIM button: a dark plate hung from the shelf's front edge, a round green button on its face
const PLATE_W = 0.2, PLATE_H = 0.13, PLATE_D = 0.03, BTN_R = 0.045, BTN_D = 0.022;
const BAR_T = 0.08; // the barrier's thickness
const COUNT_FROM = 10000;
// the old City's secret button: on the wall side of huttable_9 in hut__7__1 (measured on the rip's mesh), just off the
// floor (a layout can have its own: L.secret, in a flat colour)
const OLD_SECRET = { pos: new THREE.Vector3(44.784, 25.92, -106.8), normal: new THREE.Vector3(-0.987, 0, -0.16).normalize(), uv: [0.644, 0.202], r: 0.012 };
const SECRET_PRESSES = 3, SECRET_WINDOW = 5; // presses, seconds allowed between them

const DARK = new THREE.MeshLambertMaterial({ color: 0x252a31 });

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.redraw = (...a) => {
    draw(c.getContext('2d'), w, h, ...a);
    t.needsUpdate = true;
  };
  return t;
}
function label(g, w, h, text, sub, fg, y = 0.5) {
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  let s = Math.round(h * (sub ? 0.4 : 0.55));
  for (; s > 10; s -= 2) {
    g.font = `700 ${s}px ${FONT}`;
    if (g.measureText(text).width <= w * 0.86) break;
  }
  g.fillStyle = fg;
  g.fillText(text, w / 2, sub ? h * (y - 0.1) : h * y);
  if (sub) {
    g.font = `700 ${Math.round(s * 0.42)}px ${FONT}`;
    g.fillText(sub, w / 2, h * (y + 0.26));
  }
}

// each item as it's shown: in its own frame, base at the origin, front +Z. They're GT's items (js/gtitems.js), facing
// -Z on their own: laid out once the model has loaded.
function display(id, city) {
  const item = buildCosmetic(id);
  if (!item) return null;
  const holder = new THREE.Group();
  Promise.resolve(item.userData.ready).then(() => holder.add(layout(id, item, city)));
  return holder;
}
function layout(id, item, city) {
  const g = new THREE.Group();
  if (id === 'silverstick') {
    // stood up on its butt, the fork spread sideways so you see its shape
    item.rotation.set(Math.PI / 2, Math.PI / 2, 0, 'YXZ');
    g.add(item);
  } else if (id === 'trustedbadge') {
    // on a little stand, print out, shown bigger than worn
    item.rotation.y = Math.PI;
    item.scale.setScalar(1.8);
    item.position.set(0, 0.075, 0.01);
    item.rotation.x = -0.12;
    g.add(item, new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, 0.012).translate(0, 0.06, -0.012), DARK));
  } else if (city.bust) {
    // on GT's display bust, sized to the hat and the hat sat on its head
    item.rotation.y = Math.PI;
    item.updateMatrixWorld(true);
    const hb = new THREE.Box3().setFromObject(item), hs = hb.getSize(new THREE.Vector3());
    const bust = city.bust.clone();
    const k = (Math.max(hs.x, hs.z) * 0.8) / city.bustWidth;
    bust.scale.setScalar(k);
    g.add(bust);
    item.position.set(-(hb.min.x + hb.max.x) / 2, city.bustHeight * k * 0.93 - hb.min.y, -(hb.min.z + hb.max.z) / 2);
    g.add(item);
  } else {
    // on a display head, like the shop's hats
    for (const p of city.headParts || []) g.add(new THREE.Mesh(p.geo, p.material));
    g.add(item);
  }
  g.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(g);
  g.position.y = -box.min.y; // sat on the shelf
  return g;
}

// one CLAIM button under a shelf item; press() is wired up by the booth
function claimButton(u) {
  const face = new THREE.Group(); // origin = the middle of the button's front, +Z out into the hut
  face.position.copy(at(u, L.edgeD + PLATE_D + BTN_D, L.top - 0.012 - PLATE_H / 2));
  face.rotation.y = yawOf(L.F);
  const plate = new THREE.Mesh(new THREE.BoxGeometry(PLATE_W, PLATE_H, PLATE_D).translate(0, 0, -BTN_D - PLATE_D / 2), DARK);
  face.add(plate);
  const side = new THREE.MeshLambertMaterial({ color: 0x23a957 });
  const tex = canvasTex(256, 256, (g, w, h, done) => {
    g.clearRect(0, 0, w, h);
    g.fillStyle = done ? '#7d8790' : '#2ed46a';
    g.beginPath();
    g.arc(w / 2, h / 2, w / 2, 0, Math.PI * 2);
    g.fill();
    label(g, w, h, done ? 'CLAIMED' : 'CLAIM', null, '#fff');
  });
  const knob = new THREE.Group();
  knob.add(new THREE.Mesh(new THREE.CylinderGeometry(BTN_R, BTN_R, BTN_D, 32).rotateX(Math.PI / 2).translate(0, 0, -BTN_D / 2), side));
  const top = new THREE.Mesh(new THREE.CircleGeometry(BTN_R, 32), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  top.position.z = 0.0008;
  knob.add(top);
  face.add(knob);
  const set = (done) => {
    tex.redraw(done);
    side.color.set(done ? 0x6c7680 : 0x23a957);
  };
  face.updateMatrixWorld(true);
  const centre = face.getWorldPosition(new THREE.Vector3());
  const box = new THREE.Box3().setFromCenterAndSize(centre.clone().addScaledVector(L.F, -BTN_D / 2), new THREE.Vector3(BTN_R * 2.2, BTN_R * 2.2, BTN_R * 2.2));
  return { face, knob, set, centre, box, pushed: 0, armed: true };
}

// the countdown panes: translucent green, the number on both sides of the one that has it. Returns the group, the
// number's texture and each pane's box (centre, axes, half sizes) for the physics
function barrier() {
  const g = new THREE.Group();
  const glass = new THREE.MeshBasicMaterial({ color: 0x27e36a, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
  const tex = canvasTex(1024, 384, (c, cw, ch, n) => {
    c.clearRect(0, 0, cw, ch);
    c.fillStyle = 'rgba(6, 40, 18, 0.55)';
    c.beginPath();
    c.roundRect(8, 8, cw - 16, ch - 16, 40);
    c.fill();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillStyle = '#b8ffd0';
    c.font = `700 52px ${FONT}`;
    c.fillText('TRUSTED', cw / 2, ch * 0.2);
    c.fillStyle = '#ffffff';
    c.font = `800 210px ${FONT}`;
    c.fillText(String(n), cw / 2, ch * 0.62);
  });
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false });
  const boxes = [];
  for (const pane of L.panes) {
    // its frame: z out of its face, x across (w), y up it (h); a lid ('UP') lies flat, w along U
    const z = pane.face === 'UP' ? UP : pane.face === 'U' ? L.U : L.F;
    const x = pane.face === 'UP' ? L.U.clone() : new THREE.Vector3().crossVectors(UP, z).normalize();
    const y = new THREE.Vector3().crossVectors(z, x);
    const pg = new THREE.Group();
    pg.position.copy(at(...pane.c));
    pg.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    pg.add(new THREE.Mesh(new THREE.BoxGeometry(pane.w, pane.h, BAR_T), glass));
    // the number: clear of the shelf so the items show through
    if (pane.text)
      for (const s of [1, -1]) {
        const p = new THREE.Mesh(new THREE.PlaneGeometry(pane.textW, pane.textW * 0.375), mat);
        p.position.set(pane.text[0], pane.text[1], s * (BAR_T / 2 + 0.004));
        if (s < 0) p.rotation.y = Math.PI; // reads right way round from inside too
        p.renderOrder = 2;
        pg.add(p);
      }
    g.add(pg);
    boxes.push({ c: pg.position.clone(), ax: [x, y, z], h: [pane.w / 2, pane.h / 2, BAR_T / 2] });
  }
  return { group: g, tex, boxes };
}

// the secret button: a 2.4 cm disc in the table's own material, its uvs squeezed onto the patch of texture right
// where it sits, so it's the same flat colour as the table round it
// (on GT's City, whose walls are drawn from its texture array: unlit, in the wall's colour there as it shows on screen)
function secretDisc(city) {
  const SECRET = L.secret || OLD_SECRET;
  let mat = SECRET.color != null ? new THREE.MeshBasicMaterial({ color: SECRET.color, toneMapped: false }) : null;
  if (!mat) city.hall.traverse((o) => o.isMesh && !mat && /Cosmetics Room Textures/i.test(o.material?.name || '') && (mat = o.material));
  if (!mat) mat = new THREE.MeshLambertMaterial({ color: 0x8a8f94 });
  const geo = new THREE.CylinderGeometry(SECRET.r, SECRET.r, 0.002, 16);
  const uv = geo.attributes.uv;
  if (SECRET.uv) for (let i = 0; i < uv.count; i++) uv.setXY(i, SECRET.uv[0] + (uv.getX(i) - 0.5) * 0.002, SECRET.uv[1] + (uv.getY(i) - 0.5) * 0.002);
  const disc = new THREE.Mesh(geo, mat);
  disc.quaternion.setFromUnitVectors(UP, SECRET.normal);
  disc.position.copy(SECRET.pos).addScaledVector(SECRET.normal, 0.001);
  return disc;
}

// GT's display bust (tools/gt-bust.mjs: models/gt/display_bust.glb, from the player's own rip) for the real City's
// booth: { bust, bustWidth, bustHeight }, or {} when it isn't there
export async function loadBust(url = 'models/gt/display_bust.glb') {
  try {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const bust = (await new GLTFLoader().loadAsync(url)).scene;
    bust.traverse((o) => {
      if (!o.isMesh) return;
      const s = o.material;
      o.material = new THREE.MeshLambertMaterial({ map: s.map, color: s.color });
      if (s.map) s.map.magFilter = THREE.NearestFilter; // GT's pixel look
      s.dispose();
    });
    const size = new THREE.Box3().setFromObject(bust).getSize(new THREE.Vector3());
    return { bust, bustWidth: size.x, bustHeight: size.y };
  } catch {
    return {};
  }
}

// city: { hall (the group it's drawn with), headParts or bust (display heads) }; layout: 'old' or 'mountain'
export function addTrustedBooth(city, { phys, onClaim, onOpen, layout = 'old' }) {
  L = LAYOUTS[layout] || LAYOUTS.old;
  const SECRET = L.secret || OLD_SECRET;
  const group = new THREE.Group();
  group.name = 'trusted-booth';

  const buttons = [];
  for (const s of L.spots) {
    const item = display(s.id, city);
    if (item) {
      item.position.copy(at(s.u, L.itemD, L.top));
      item.rotation.y = yawOf(L.F);
      group.add(item);
    }
    const b = claimButton(s.u);
    b.id = s.id;
    group.add(b.face);
    b.press = () => {
      b.pushed = 0.18;
      audio.key();
      if (onClaim(s.id)) {
        b.set(true);
        audio.jingle('start');
      }
    };
    buttons.push(b);
  }

  // the barrier, solid until it opens (a box in the physics world that can be switched off)
  const bar = barrier();
  group.add(bar.group);
  const blockers = phys ? bar.boxes.map((b) => phys.addBlocker(b.c, b.ax, b.h)) : [];

  let left = Math.max(0, +store.get('trustedLeft', COUNT_FROM) || 0);
  let open = !!store.get('trustedOpen', false) || left <= 0;
  let shown = -1, lastTick = performance.now();
  const draw = () => {
    const n = Math.ceil(left);
    if (n !== shown) bar.tex.redraw((shown = n));
  };
  const saveLeft = () => store.set('trustedLeft', Math.ceil(left));
  const setOpen = (why) => {
    open = true;
    left = 0;
    store.set('trustedOpen', true);
    saveLeft();
    bar.group.visible = false;
    for (const b of blockers) b.on = false;
    if (why) {
      audio.jingle('start');
      onOpen?.(why);
    }
  };
  if (open) setOpen(null);
  else draw();
  // the tab closing or going to the background: keep the count where it got to
  const onHide = () => !open && saveLeft();
  addEventListener('pagehide', onHide);
  document.addEventListener('visibilitychange', onHide);

  const disc = secretDisc(city);
  group.add(disc);
  let secretCount = 0, secretAt = -1e9, secretArmed = true;
  const pressSecret = () => {
    const now = performance.now() / 1000;
    if (now - secretAt > SECRET_WINDOW) secretCount = 0;
    secretAt = now;
    secretCount++;
    audio.key();
    if (secretCount >= SECRET_PRESSES && !open) setOpen('secret');
  };

  city.hall.add(group); // drawn with the halls (only when you're in or near them)

  const secretBox = new THREE.Box3().setFromCenterAndSize(SECRET.pos, new THREE.Vector3(0.05, 0.05, 0.05));
  return {
    group,
    // for the sim's PRESS tool
    buttons: [
      ...buttons.map((b) => ({ name: 'CLAIM ' + b.id.toUpperCase(), box: b.box, press: b.press })),
      { name: 'SECRET', box: secretBox, press: pressSecret },
    ],
    get open() {
      return open;
    },
    get left() {
      return left;
    },
    setClaimed(ids) {
      for (const b of buttons) b.set(ids.includes(b.id));
    },
    // VR: a fingertip pushing into a button presses it once (pull back to press again)
    poke(tips) {
      for (const b of buttons) {
        let touching = false;
        for (const p of tips) {
          if (!p) continue;
          const d = _v.subVectors(p, b.centre);
          const out = d.dot(L.F), side = Math.hypot(d.dot(L.U), d.y);
          if (side < BTN_R + 0.015 && out < 0.012 && out > -BTN_D - 0.03) touching = true;
        }
        if (touching && b.armed) b.press();
        b.armed = !touching;
      }
      let touching = false;
      for (const p of tips) if (p && p.distanceTo(SECRET.pos) < 0.03) touching = true;
      if (touching && secretArmed) pressSecret();
      secretArmed = !touching;
    },
    // playing: the countdown only runs while you're in the game
    update(dt, playing) {
      for (const b of buttons) {
        b.pushed = Math.max(0, b.pushed - dt);
        b.knob.position.z = b.pushed > 0 ? -0.012 : 0;
      }
      // real time (the frame dt is clamped), but not across a pause
      const now = performance.now(), real = Math.min(0.5, (now - lastTick) / 1000);
      lastTick = now;
      if (open || !playing) return;
      const was = Math.ceil(left);
      left = Math.max(0, left - real);
      if (left <= 0) return setOpen('countdown');
      draw();
      if (Math.ceil(left) !== was) saveLeft();
    },
    // DEV/sim: put the countdown back to the start
    reset() {
      left = COUNT_FROM;
      open = false;
      store.set('trustedOpen', false);
      saveLeft();
      bar.group.visible = true;
      for (const b of blockers) b.on = true;
      shown = -1;
      draw();
    },
  };
}
const _v = new THREE.Vector3();
