import * as THREE from 'three';
import { COSMETICS, BY_ID, SLOTS, SLOT_LABEL, buildCosmetic, cleanCos, randomCos } from './cosmetics.js';
import { GRAVITY } from './locomotion.js';
import { MODES, MODE_LABEL, TAG_RADII, tagPoints } from './game.js';
import { SURF } from './physics.js';
import { Gorilla } from './gorilla.js';
import { audio } from './audio.js';
import { store, rgb9ToHex, hexToCss, clamp, damp } from './util.js';
import { RealMaps } from './realmaps.js';
import { GT_ITEMS, GT_CATEGORIES, GT_CAT_LABEL, GT_SLOT_LABEL, GT_STAFF, gtItem, gtIcon, toggleItem, seasonLabel, randomOutfit as randomGTOutfit } from './gtitems.js';

// Spectator sim (sim.html): the real game - bots, rounds, boards, wardrobe, City - running offline on the PC,
// watched from a free-flying camera. P opens the dev panel (spawn dummies wearing anything, edit any monke,
// game / world / camera / debug switches) and the number keys pick what a left click does. None of this
// loads in the VR game (index.html).

const UP = new THREE.Vector3(0, 1, 0);
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
const _push = new THREE.Vector3();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _ray = new THREE.Ray(), _sph = new THREE.Sphere();
const PTS = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const CAM_SPHERE = [{ off: new THREE.Vector3(), r: 0.2 }];

const TOOLS = [
  { id: 'interact', name: 'PRESS', tip: 'Press computer keys, wardrobe and leaderboard buttons, the DEV button' },
  { id: 'spawn', name: 'SPAWN', tip: 'Drop a dummy where you aim (uses the SPAWN tab)' },
  { id: 'select', name: 'SELECT', tip: 'Pick a monke to edit (right click does this with any tool)' },
  { id: 'lava', name: 'LAVA', tip: 'Turn a monke into lava or back' },
  { id: 'fling', name: 'FLING', tip: 'Launch a monke the way you are looking' },
  { id: 'freeze', name: 'FREEZE', tip: 'Freeze a monke in place, or let it go' },
  { id: 'delete', name: 'DELETE', tip: 'Remove a monke' },
  { id: 'teleport', name: 'GO', tip: 'Fly straight to where you aim' },
];
const BEHAVIORS = [
  ['statue', 'STATUE', 'Floats exactly where you put it. No physics.'],
  ['idle', 'IDLE', 'Stands on the ground where it lands.'],
  ['wander', 'WANDER', 'Walks around near where it was spawned and ignores the game.'],
  ['play', 'PLAY', 'A full bot: chases when lava, runs when not.'],
  ['follow', 'FOLLOW ME', 'Runs after the camera.'],
];
const POSES = [['rest', 'REST'], ['wave', 'WAVE'], ['tpose', 'T-POSE'], ['handsup', 'HANDS UP'], ['point', 'POINT'], ['clap', 'CLAP']];
const FUN_NAMES = ['BANANA', 'COCONUT', 'MANGO', 'SNICKERS', 'TOFFEE', 'GIZMO', 'PICKLE', 'NOODLE', 'BISCUIT', 'WAFFLE', 'SPROUT', 'ROCKY', 'BEANS', 'TURBO', 'CHUNK', 'BLIP'];
const SURF_COLORS = { wood: 0xc08a50, grass: 0x5fc05a, stone: 0x9aa4ae, metal: 0x4f9fe0, leaf: 0x2f9a40, plastic: 0xe070c0, snow: 0xf2f8ff };
const SKIES = {
  sunset: { top: 0x3d5f9e, bottom: 0xffb27a, fog: 0xf2b48c, fogNear: 40, fogFar: 240, sun: 0xffa060, sunI: 1.5, hemi: 1.4, cloud: 0.35 },
  night: { top: 0x070c1e, bottom: 0x1b2747, fog: 0x141d36, fogNear: 25, fogFar: 160, sun: 0x8fa8ff, sunI: 0.35, hemi: 0.45, cloud: 0.03 },
  overcast: { top: 0x8e9aa2, bottom: 0xc9d0d3, fog: 0xb9c1c5, fogNear: 20, fogFar: 150, sun: 0xffffff, sunI: 0.6, hemi: 1.7, cloud: 0.45 },
};
const MOVE = { fwd: ['KeyW', 'ArrowUp'], back: ['KeyS', 'ArrowDown'], left: ['KeyA', 'ArrowLeft'], right: ['KeyD', 'ArrowRight'], up: ['Space', 'KeyE'], down: ['KeyQ', 'KeyC'] };
const MOVE_CODES = new Set(Object.values(MOVE).flat());

const rnd9 = () => Math.floor(Math.random() * 10);
const hexTo9 = (hex) => [16, 8, 0].map((s) => Math.round((((hex >> s) & 255) / 255) * 9));
const faceYaw = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));
const camForward = (cam, out) => out.set(0, 0, -1).applyQuaternion(cam.quaternion);
const fixed = (x, n = 1) => (Math.round(x * 10 ** n) / 10 ** n).toFixed(n);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// items a dummy can wear (the CAMERA is a real object only its owner holds, so it's left out)
const wearable = (slot) => COSMETICS.filter((c) => c.slot === slot && c.available && !c.grab);
function randomOutfit() {
  const pick = (slot, p) => {
    const list = wearable(slot);
    return list.length && Math.random() < p ? list[Math.floor(Math.random() * list.length)].id : null;
  };
  return { hat: pick('hat', 0.85), face: pick('face', 0.5), badge: pick('badge', 0.6), hold: pick('hold', 0.25) };
}

// tiny DOM builder: h('div', { class, onclick, ...props }, ...children)
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || (v === false && !(k in el))) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

// Little pictures of every cosmetic for the dev panel, drawn once with a throwaway renderer.
function makeThumbs(list = COSMETICS) {
  const out = {};
  let r;
  try {
    r = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  } catch {
    return out;
  }
  const SIZE = 112, FOV = 28;
  r.setPixelRatio(1);
  r.setSize(SIZE, SIZE, false);
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8aa89a, 2.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(1.5, 2.5, -2);
  scene.add(sun);
  const cam = new THREE.PerspectiveCamera(FOV, 1, 0.002, 50);
  const box = new THREE.Box3(), c = new THREE.Vector3(), sz = new THREE.Vector3(), dir = new THREE.Vector3();
  for (const item of list) {
    if (!item.available || item.grab) continue;
    const g = buildCosmetic(item.id);
    if (!g) continue;
    scene.add(g);
    g.updateMatrixWorld(true);
    box.setFromObject(g).getCenter(c);
    box.getSize(sz);
    const rad = Math.max(sz.length() / 2, 0.01);
    // from the front (cosmetics face -Z), up and to one side; holdables from the side
    if (item.slot === 'hold') dir.set(1, 0.45, -0.2);
    else dir.set(0.5, 0.35, -1);
    cam.position.copy(c).addScaledVector(dir.normalize(), (rad / Math.sin(((FOV / 2) * Math.PI) / 180)) * 1.02);
    cam.lookAt(c);
    r.render(scene, cam);
    out[item.id] = r.domElement.toDataURL('image/png');
    scene.remove(g);
  }
  r.dispose();
  r.forceContextLoss();
  return out;
}

export function startSim(ctx) {
  return new Sim(ctx);
}

class Sim {
  constructor(ctx) {
    this.ctx = ctx;
    this.canvas = ctx.renderer.domElement;
    this.keys = new Set();
    this.locked = false;
    this.unlockAt = 0;
    this.panelOpen = false;
    this.tab = store.get('sim.tab', 'spawn');
    this.tool = 'interact';
    this.selected = null;
    this.paused = false;
    this.stepOnce = false;
    this.timeScale = 1;
    this.gravity = 1;
    this.clock = performance.now();
    this.zoom = false;
    this.hudHidden = false;
    this.drawAll = false;
    this.real = new RealMaps(ctx); // the real GT maps, ripped from the player's own game (js/realmaps.js)
    this.sky = 'day';
    this.fog = true;
    this.fogScale = 1;
    this.sunK = 1;
    this.ambK = 1;
    this.leaves = true;
    this.wire = false;
    this.coll = 'off';
    this.dummyN = 0;
    this.syncers = [];
    this.inspSyncers = [];
    this.syncT = 0;
    this.hudT = 0;
    this.fps = 60;
    this.frames = 0;
    this.fpsT = 0;
    this.qps = 0;
    this.lastQ = 0;
    this.rs = { calls: 0, tris: 0, geos: 0, tex: 0 };
    this.aim = { world: null, monke: null, press: null };
    this.dbg = Object.assign({ hitboxes: false, brains: false, areas: false, contacts: false, buttons: false, stats: false }, store.get('sim.debug', {}));
    this.spawn = Object.assign(
      { name: '', color: [5, 3, 2], cos: { hat: null, face: null, badge: null, hold: null }, behavior: 'idle', pose: 'rest', lava: false, inGame: true, look: true, where: 'aim' },
      store.get('sim.spawn', {}),
    );
    this.spawn.cos = cleanCos(this.spawn.cos); // drop items that aren't in the game any more
    this.cam = {
      pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: 0, pitch: 0,
      speed: store.get('sim.speed', 8), sensK: store.get('sim.sens', 1), fov: store.get('sim.fov', 75),
      noclip: true, smooth: true, mode: 'free', target: null, orbYaw: 0, orbPitch: 0.35, orbDist: 3.2, autoOrbit: false,
    };
    const cloud = [];
    ctx.sky.traverse((o) => o.isMesh && o.material.emissive && cloud.push(o.material));
    this.cloudMat = cloud[0] || null;
    this.leafMeshes = [];
    ctx.map.group.traverse((o) => o.isMesh && /leaves/i.test(o.material?.name || '') && this.leafMeshes.push(o));

    this.buildHud();
    this.buildPanel();
    this.buildDebug();
    this.bindInput();
    this.startView();
    // the game's toasts and banners (tags, rounds) show on the HUD here
    ctx.ui.toast = (t) => this.feed(t);
    ctx.ui.banner = (t, c) => this.banner(t, c);
    this.feed('Click to fly · P opens the dev panel');
    this.loadCity();
    globalThis.nosSim = this; // for poking at it from the browser console
    // sim.html?gt=City (&all=1) opens straight into a real GT map
    const q = new URLSearchParams(location.search);
    if (q.get('gt')) this.showReal(q.get('gt'), q.get('all') === '1');
  }

  // GT's City cosmetics: the game itself makes them wearable (js/gtcos.js, fitted in js/gorilla.js) and puts them on
  // display in City (js/citycos.js); here bots dress up in them like a real City lobby
  loadCity() {
    const city = COSMETICS.filter((c) => c.gt && !c.custom && c.available);
    this.cityCount = city.length;
    if (!city.length) return;
    for (const e of this.ctx.game.ents.values()) {
      if (e.kind !== 'bot' || e.dummy) continue;
      e.cos = randomCos();
      e.avatar?.setCosmetics(e.cos);
    }
    this.feed(`${city.length} City cosmetics ready to wear`);
  }

  // ------------------------------------------------------------------------------------------ called by main.js
  // the spectator's "body" for the game: the camera (bots only care when BOTS SEE ME is on)
  writeState(st) {
    const cam = this.ctx.camera;
    st[0] = cam.position.x; st[1] = cam.position.y; st[2] = cam.position.z;
    _e.setFromQuaternion(cam.quaternion, 'YXZ');
    st[3] = _e.y; st[4] = _e.x;
    const s = Math.sin(_e.y), c = Math.cos(_e.y);
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      st[5 + i * 3] = cam.position.x + c * 0.3 * side - s * 0.2;
      st[6 + i * 3] = cam.position.y - 0.5;
      st[7 + i * 3] = cam.position.z - s * 0.3 * side - c * 0.2;
    }
    for (let i = 11; i < 20; i++) st[i] = 0;
  }
  // camera, aim, debug views, HUD (real time - keeps going while the game is paused)
  frame(dt) {
    const map = this.ctx.map;
    this.frames++;
    this.fpsT += dt;
    if (this.fpsT >= 0.5) {
      this.fps = this.frames / this.fpsT;
      const q = map.phys.queries;
      this.qps = (q - this.lastQ) / this.fpsT;
      this.lastQ = q;
      this.frames = 0;
      this.fpsT = 0;
    }
    this.moveCamera(dt);
    if (this.real.current) {
      // looking round a real GT map: Nos Monke's own stays hidden
    } else if (this.drawAll) {
      if (map.city) map.city.hall.visible = map.city.entrance.visible = true;
      if (map.forestGroup) map.forestGroup.visible = true;
      if (map.zones?.meta.zones.forestWithCity) this.ctx.zoneCheck(this.ctx.camera.position, 'forestWithCity'); // GT's forest + City zone
    } else this.ctx.zoneCheck(this.ctx.camera.position, true); // what a player here would see (zone = the map it's in)
    this.updateAim();
    this.updateDebug();
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.drawHud();
    }
    if (this.panelOpen) {
      this.syncT -= dt;
      if (this.syncT <= 0) {
        this.syncT = 0.25;
        this.syncNow();
      }
    }
  }
  // the game itself, with pause / single step / time scale
  step(dt, now) {
    const g = this.ctx.game;
    for (const e of g.ents.values()) if (e.mover) e.mover.p.g = GRAVITY * this.gravity;
    if (this.paused && !this.stepOnce) {
      g.paused = true;
      g.update(0, this.clock);
      return;
    }
    g.paused = false;
    const total = this.stepOnce ? 1 / 60 : dt * this.timeScale;
    this.stepOnce = false;
    const n = clamp(Math.ceil(total / (1 / 50)), 1, 8);
    for (let i = 0; i < n; i++) {
      this.clock += (total / n) * 1000;
      g.update(total / n, this.clock);
    }
  }
  afterRender() {
    const info = this.ctx.renderer.info;
    this.rs = { calls: info.render.calls, tris: info.render.triangles, geos: info.memory.geometries, tex: info.memory.textures };
    if (this.photoReq) {
      this.photoReq = false;
      this.savePhoto(this.canvas.toDataURL('image/jpeg', 0.92)); // straight after the render, before the buffer clears
    }
  }

  // ------------------------------------------------------------------------------------------ camera
  // a spot `dist` away from target (and `up` higher) with nothing in between - the forest is hilly and full of trees
  clearView(target, dist, up) {
    const t = target.clone(), turn = Math.random() * Math.PI * 2;
    for (let i = 0; i < 16; i++) {
      const a = turn + (i * Math.PI) / 8;
      const eye = t.clone().add(_v.set(Math.sin(a) * dist, up, Math.cos(a) * dist));
      const to = t.clone().sub(eye);
      const len = to.length();
      if (!this.worldHit(new THREE.Ray(eye.clone(), to.normalize()), len)) return eye;
    }
    return null;
  }
  // start looking at a monke near the middle of the play area
  startView() {
    const { game: g, map } = this.ctx;
    const a = map.botArea || { center: map.spawn.pos, radius: 6 };
    let best = null, bd = Infinity;
    for (const e of g.ents.values()) {
      if (e.kind === 'me' || !e.mover) continue;
      const d = e.mover.pos.distanceTo(a.center);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    const eye = best && this.clearView(best.mover.pos, 4.5, 1.4);
    if (eye) this.viewFrom(eye, best.mover.pos);
    else this.viewFrom(_a.copy(a.center).add(_b.set(0, 7, a.radius * 0.75 + 6)), a.center);
  }
  // a real GT map (js/realmaps.js): load it, hide ours, fly there
  async showReal(name, all) {
    this.feed(`Loading ${name}${all ? ' (everything)' : ''}...`);
    try {
      let shown = 0;
      await this.real.show(name, all, (k) => {
        this.realLoad = k;
        const pct = Math.floor(k * 4) * 25; // a line every quarter
        if (pct > shown) this.feed(`Loading ${name}... ${(shown = pct)}%`);
      });
    } catch (e) {
      this.feed(`Couldn't load ${name}: ${e.message || e}`);
      return;
    }
    this.realLoad = null;
    this.cam.noclip = true; // our collision is for our map, not this one
    const [eye, look] = this.real.startView();
    this.viewFrom(eye, look);
    this.feed(`${name}${all ? ' - everything' : ' - as saved'} (real GT map)`);
    if (this.panelOpen && this.tab === 'world') this.showTab('world');
  }
  backFromReal() {
    this.real.back();
    this.startView();
    this.feed('Back in Nos Monke');
    if (this.panelOpen && this.tab === 'world') this.showTab('world');
  }
  viewFrom(pos, look) {
    this.setMode('free');
    const c = this.cam;
    c.pos.copy(pos);
    c.vel.set(0, 0, 0);
    _v.subVectors(look, pos);
    c.yaw = Math.atan2(-_v.x, -_v.z);
    c.pitch = Math.atan2(_v.y, Math.hypot(_v.x, _v.z));
    this.ctx.camera.position.copy(c.pos);
    this.ctx.camera.quaternion.setFromEuler(_e.set(c.pitch, c.yaw, 0, 'YXZ'));
  }
  setMode(mode) {
    const c = this.cam, g = this.ctx.game, cam = this.ctx.camera;
    if (c.mode === 'pov' && c.target != null) g.ents.get(c.target)?.avatar?.setFirstPerson(false); // give its head back
    if (mode !== 'free') {
      const e = g.ents.get(this.selected);
      if (!e || e.kind === 'me') {
        this.feed('Select a monke first (right-click one)');
        mode = 'free';
      } else {
        c.target = e.id;
        if (mode === 'pov') e.avatar?.setFirstPerson(true);
        if (mode === 'follow' && c.mode !== 'follow') {
          c.orbYaw = e.st[3];
          c.orbPitch = 0.35;
        }
      }
    }
    if (mode === 'free') {
      // carry on from wherever the camera is now
      c.pos.copy(cam.position);
      _e.setFromQuaternion(cam.quaternion, 'YXZ');
      c.yaw = _e.y;
      c.pitch = _e.x;
      c.vel.set(0, 0, 0);
      c.target = null;
    }
    c.mode = mode;
  }
  cycleMode() {
    const next = { free: 'follow', follow: 'pov', pov: 'free' }[this.cam.mode];
    this.setMode(next);
    this.feed(next === 'free' ? 'Free camera' : `${next === 'pov' ? 'Seeing through' : 'Following'} ${this.ctx.game.ents.get(this.cam.target)?.name || ''}`);
  }
  moveCamera(dt) {
    const c = this.cam, cam = this.ctx.camera, k = this.keys, g = this.ctx.game;
    const held = (list) => list.some((x) => k.has(x));
    const f = (held(MOVE.fwd) ? 1 : 0) - (held(MOVE.back) ? 1 : 0);
    const s = (held(MOVE.right) ? 1 : 0) - (held(MOVE.left) ? 1 : 0);
    const u = (held(MOVE.up) ? 1 : 0) - (held(MOVE.down) ? 1 : 0);
    if (c.mode !== 'free' && (f || s || u)) this.setMode('free'); // flying off breaks a follow / POV
    if (c.mode === 'free') {
      _v.set(-Math.sin(c.yaw) * Math.cos(c.pitch), Math.sin(c.pitch), -Math.cos(c.yaw) * Math.cos(c.pitch));
      _w.set(Math.cos(c.yaw), 0, -Math.sin(c.yaw));
      _a.set(0, 0, 0).addScaledVector(_v, f).addScaledVector(_w, s).addScaledVector(UP, u);
      if (_a.lengthSq() > 1) _a.normalize();
      const sp = c.speed * (k.has('ShiftLeft') || k.has('ShiftRight') ? 3.5 : 1);
      const lam = c.smooth ? 9 : 60;
      c.vel.set(damp(c.vel.x, _a.x * sp, lam, dt), damp(c.vel.y, _a.y * sp, lam, dt), damp(c.vel.z, _a.z * sp, lam, dt));
      _b.copy(c.vel).multiplyScalar(dt);
      const phys = this.ctx.map.phys;
      if (c.noclip) c.pos.add(_b);
      else {
        phys.slideMove(c.pos, CAM_SPHERE, _b, c.vel);
        phys.depenetrate(c.pos, 0.2, _push);
      }
      cam.position.copy(c.pos);
      cam.quaternion.setFromEuler(_e.set(c.pitch, c.yaw, 0, 'YXZ'));
    } else {
      const e = g.ents.get(c.target);
      if (!e) {
        this.setMode('free');
        return;
      }
      _v.set(e.st[0], e.st[1], e.st[2]);
      if (c.mode === 'pov') {
        cam.position.copy(_v);
        cam.quaternion.setFromEuler(_e.set(e.st[4], e.st[3], 0, 'YXZ'));
      } else {
        if (c.autoOrbit) c.orbYaw += dt * 0.35;
        const cp = Math.cos(c.orbPitch);
        _w.set(Math.sin(c.orbYaw) * cp, Math.sin(c.orbPitch), Math.cos(c.orbYaw) * cp).multiplyScalar(c.orbDist).add(_v);
        cam.position.lerp(_w, 1 - Math.exp(-12 * dt));
        cam.lookAt(_v);
      }
    }
    const fov = this.zoom ? c.fov / 3.5 : c.fov;
    if (Math.abs(cam.fov - fov) > 0.01) {
      cam.fov = damp(cam.fov, fov, 14, dt);
      cam.updateProjectionMatrix();
    }
  }
  onLook(e) {
    if (!this.locked) return;
    const c = this.cam, s = 0.0022 * c.sensK * (this.zoom ? 0.3 : 1);
    if (c.mode === 'follow') {
      c.orbYaw -= e.movementX * s;
      c.orbPitch = clamp(c.orbPitch + e.movementY * s, -1.2, 1.45);
    } else if (c.mode === 'free') {
      c.yaw -= e.movementX * s;
      c.pitch = clamp(c.pitch - e.movementY * s, -1.55, 1.55);
    }
  }

  // ------------------------------------------------------------------------------------------ aiming
  aimRay() {
    const cam = this.ctx.camera;
    _ray.origin.copy(cam.position);
    camForward(cam, _ray.direction);
    return _ray;
  }
  worldHit(ray, far = 600) {
    const phys = this.ctx.map.phys;
    const r = phys.bvh?.raycastFirst(ray, THREE.DoubleSide, 0, far);
    if (!r) return null;
    const n = phys.faceNormal(r.faceIndex, new THREE.Vector3());
    if (n.dot(ray.direction) > 0) n.negate();
    return { point: r.point.clone(), normal: n, dist: r.distance, surf: phys.faceSurf(r.faceIndex) };
  }
  groundBelow(p, down = 8) {
    const r = new THREE.Ray(_a.copy(p).addScaledVector(UP, 1), _b.set(0, -1, 0));
    const hit = this.worldHit(r, down + 1);
    return hit && hit.normal.y > 0.5 ? hit.point : null;
  }
  pickMonke(ray, maxDist) {
    const g = this.ctx.game;
    let best = null, bd = maxDist;
    for (const e of g.ents.values()) {
      if (e.kind === 'me' || !e.avatar || (this.cam.mode === 'pov' && this.cam.target === e.id)) continue;
      tagPoints(e.st, PTS);
      for (let i = 0; i < 4; i++) {
        _sph.set(PTS[i], i === 0 ? 0.24 : i === 1 ? 0.34 : 0.11);
        if (ray.intersectSphere(_sph, _v)) {
          const d = _v.distanceTo(ray.origin);
          if (d < bd) {
            bd = d;
            best = e;
          }
        }
      }
    }
    return best && { e: best, dist: bd };
  }
  // the nearest pressable thing on the ray: computer keys, wardrobe buttons, leaderboard buttons, the DEV disc
  findPress(ray, maxDist) {
    const { terminal, wardrobe, boards, secret, S } = this.ctx;
    let best = null;
    const take = (dist, label, act) => {
      if (dist < maxDist && (!best || dist < best.dist)) best = { dist, label, act };
    };
    for (const k of terminal?.keys || []) {
      const p = ray.intersectBox(k.box, _v);
      if (p) take(p.distanceTo(ray.origin), 'KEY ' + (k.label || k.name).toUpperCase(), () => terminal.press(k.name));
    }
    for (const b of wardrobe?.buttons || []) {
      const p = ray.intersectBox(b.box, _v);
      if (p) take(p.distanceTo(ray.origin), 'WARDROBE ' + b.name.toUpperCase(), () => wardrobe.press(b.name));
    }
    const mod = this.ctx.mods?.click(ray, maxDist);
    if (mod) take(mod.dist, mod.label, mod.act);
    for (const b of this.ctx.modeSel?.buttons || []) {
      const p = ray.intersectBox(new THREE.Box3().setFromObject(b.mesh), _v);
      if (p) take(p.distanceTo(ray.origin), 'GAME MODE ' + b.mode.toUpperCase(), () => this.ctx.modeSel.press(b.mode));
    }
    for (const b of this.ctx.booth?.buttons || []) {
      const p = ray.intersectBox(b.box, _v);
      if (p) take(p.distanceTo(ray.origin), 'TRUSTED ' + b.name, () => b.press());
    }
    for (const it of boards?.items || []) {
      const sb = it.b, pl = sb.plane;
      if (!sb.hits?.length) continue;
      const den = ray.direction.dot(pl.normal);
      if (Math.abs(den) < 1e-4) continue;
      const t = _a.subVectors(pl.center, ray.origin).dot(pl.normal) / den;
      if (t < 0) continue;
      _b.copy(ray.origin).addScaledVector(ray.direction, t).sub(pl.center);
      const px = (_b.dot(pl.right) / pl.w + 0.5) * sb.W, py = (0.5 - _b.dot(pl.up) / pl.h) * sb.H;
      const hit = sb.hits.find((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h);
      if (hit) take(t, 'BOARD BUTTON', () => {
        audio.key();
        hit.act();
        boards.lastV = -1; // redraw now
      });
    }
    if (secret && !this.ctx.termApi.isDev() && ray.distanceSqToPoint(secret) < 0.04 * 0.04) take(ray.origin.distanceTo(secret), 'DEV BUTTON', () => this.ctx.unlockDev());
    return best;
  }
  updateAim() {
    const ray = this.aimRay();
    const a = this.aim;
    a.world = this.worldHit(ray);
    const wd = a.world ? a.world.dist : 600;
    a.monke = this.pickMonke(ray, wd + 0.1);
    a.press = this.tool === 'interact' ? this.findPress(ray, Math.min(wd + 0.15, 80)) : null;
  }

  // ------------------------------------------------------------------------------------------ tools
  setTool(id) {
    this.tool = id;
    audio.bloop(1.05);
    this.drawHud();
  }
  useTool(button = 0) {
    const g = this.ctx.game, a = this.aim, m = a.monke?.e;
    if (button === 2) return this.select(m ? m.id : null, true);
    const needMonke = () => (m ? true : (this.feed('Aim at a monke'), false));
    switch (this.tool) {
      case 'interact':
        if (a.press) a.press.act();
        else this.feed('Nothing to press there');
        break;
      case 'spawn':
        this.spawnDummy(this.spawn, this.aimSpawnPos());
        break;
      case 'select':
        this.select(m ? m.id : null, true);
        break;
      case 'lava':
        if (!needMonke()) break;
        g.devLava(m.id);
        this.feed(`${m.name} ${g.isLava(m) ? 'is lava' : 'is not lava'}`);
        break;
      case 'fling':
        if (needMonke()) this.fling(m);
        break;
      case 'freeze':
        if (needMonke()) this.toggleFreeze(m);
        break;
      case 'delete':
        if (needMonke()) this.remove(m);
        break;
      case 'teleport':
        if (!a.world) {
          this.feed('Aim at the map');
          break;
        }
        this.setMode('free');
        this.cam.pos.copy(a.world.point).addScaledVector(a.world.normal, 1.2);
        this.cam.vel.set(0, 0, 0);
        break;
    }
  }
  select(id, announce = false) {
    this.selected = id;
    const e = this.ctx.game.ents.get(id);
    if (announce) this.feed(e ? `Selected ${e.name}` : 'Nothing selected');
    if (e) audio.bloop(1.25);
    this.listKey = null;
    this.refreshList();
    this.refreshInspector();
  }
  fling(e) {
    const m = e.mover;
    if (!m) return;
    if (e.dummy?.behavior === 'statue') e.dummy.behavior = 'idle'; // statues have no physics
    camForward(this.ctx.camera, _v);
    m.vel.addScaledVector(_v, 9);
    m.vel.y += 4.5;
    m.grounded = false;
    audio.jump();
    this.feed(`Flung ${e.name}`);
  }
  toggleFreeze(e) {
    const g = this.ctx.game;
    if (g.frozen.has(e.id)) g.frozen.delete(e.id);
    else g.frozen.set(e.id, Infinity);
    g.version++;
    this.feed(`${e.name} ${g.frozen.has(e.id) ? 'frozen' : 'unfrozen'}`);
  }
  remove(e) {
    const g = this.ctx.game;
    if (!e || e.kind === 'me') return;
    if (e.kind === 'bot' && !e.dummy) g.botCount = Math.max(0, g.botCount - 1);
    g.removeEnt(e.id);
    g.rosterChanged();
    if (this.selected === e.id) this.select(null);
    this.feed(`Removed ${e.name}`);
  }
  rename(e, name) {
    const n = String(name).toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 16);
    if (!n || e.kind === 'me') return;
    e.name = n;
    e.avatar?.setName(e.kind === 'bot' && !e.dummy ? n + ' (BOT)' : n);
    this.ctx.game.version++;
  }
  recolor(e, c9) {
    e.color = rgb9ToHex(c9);
    e.avatar?.setColor(e.color);
    this.ctx.game.version++;
  }
  dress(e, slot, id) {
    e.cos = { ...e.cos, [slot]: id || null };
    e.avatar?.setCosmetics(e.cos);
    this.ctx.game.version++;
  }
  goTo(e) {
    const cam = this.ctx.camera;
    _a.set(e.st[0], e.st[1], e.st[2]);
    _b.subVectors(cam.position, _a).setY(0);
    if (_b.lengthSq() < 1e-4) _b.set(0, 0, 1);
    _b.normalize().multiplyScalar(2.6);
    this.viewFrom(_w.copy(_a).add(_b).addScaledVector(UP, 0.6), _a);
  }
  bringHere(e) {
    const p = this.spawnPos('front');
    const yaw = faceYaw(p, this.ctx.camera.position);
    if (e.dummy) {
      e.dummy.home.copy(p);
      e.dummy.area.center.copy(p);
      e.dummy.yaw = yaw;
    }
    e.mover?.reset(p, yaw);
  }

  // ------------------------------------------------------------------------------------------ dummies
  aimSpawnPos() {
    const a = this.aim.world;
    if (!a) return this.spawnPos('front');
    const p = a.point.clone().addScaledVector(a.normal, 0.3);
    if (a.normal.y > 0.5) p.y = a.point.y + 1.0;
    else p.y += 0.6;
    return p;
  }
  spawnPos(where) {
    const { camera, map, game } = this.ctx;
    if (where === 'aim') return this.aimSpawnPos();
    if (where === 'stump') {
      const r = Math.random() * map.spawn.radius, t = Math.random() * Math.PI * 2;
      return map.spawn.pos.clone().add(_v.set(Math.cos(t) * r, 0.05, Math.sin(t) * r));
    }
    if (where === 'area') return game.randomGroundPoint(new THREE.Vector3());
    camForward(camera, _v).setY(0);
    if (_v.lengthSq() < 1e-4) _v.set(0, 0, -1);
    return camera.position.clone().addScaledVector(_v.normalize(), 2.2).addScaledVector(UP, -0.15);
  }
  spawnDummy(o = this.spawn, pos = null, quiet = false) {
    const g = this.ctx.game;
    pos = pos || this.spawnPos(o.where);
    const name = o.name && o.name.trim() ? o.name : 'DUMMY ' + ++this.dummyN;
    const e = g.addDummy({ name, color: rgb9ToHex(o.color), cos: { ...o.cos }, behavior: o.behavior, pose: o.pose, pos, yaw: faceYaw(pos, this.ctx.camera.position), inGame: o.inGame, look: o.look });
    if (o.lava) g.devLava(e.id, true);
    if (!quiet) {
      audio.bloop(1.3);
      this.feed(`Spawned ${e.name}`);
    }
    this.listKey = null;
    return e;
  }
  spawnRandom(n) {
    for (let i = 0; i < n; i++) {
      const o = { ...this.spawn, name: FUN_NAMES[Math.floor(Math.random() * FUN_NAMES.length)], color: [rnd9(), rnd9(), rnd9()], cos: randomOutfit() };
      const p = this.spawnPos(this.spawn.where === 'aim' ? 'aim' : this.spawn.where);
      if (this.spawn.where === 'aim' || this.spawn.where === 'front') p.add(_v.set((Math.random() - 0.5) * 3, 0, (Math.random() - 0.5) * 3));
      this.spawnDummy(o, p, true);
    }
    audio.bloop(1.3);
    this.feed(`Spawned ${n} random dummies`);
  }
  // one dummy per item, in rows of 10 in front of you, all facing you: a cosmetics showroom.
  // The camera then drops to their eye level, far enough back to see the whole front row.
  lineup(slots, cityOnly = false) {
    const g = this.ctx.game, cam = this.ctx.camera;
    const items = COSMETICS.filter((c) => slots.includes(c.slot) && c.available && !c.grab && (!cityOnly || (c.gt && !c.custom)));
    if (!items.length) return;
    const fwd = camForward(cam, new THREE.Vector3()).setY(0);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const PER = 10, GAP = 0.9, width = Math.min(PER, items.length) * GAP;
    const aspect = cam.aspect > 0 ? cam.aspect : 16 / 9; // (NaN while the window has no size)
    const halfFov = Math.atan(Math.tan(((cam.fov / 2) * Math.PI) / 180) * aspect);
    const dist = Math.max(2.6, width / 2 / Math.tan(halfFov) + 0.8);
    const base = cam.position.clone().addScaledVector(fwd, dist);
    const yaw = Math.atan2(fwd.x, fwd.z); // facing back along the camera's view
    let groundY = -Infinity;
    items.forEach((c, i) => {
      const row = Math.floor(i / PER), col = i % PER, inRow = Math.min(PER, items.length - row * PER);
      const p = base.clone().addScaledVector(right, (col - (inRow - 1) / 2) * GAP).addScaledVector(fwd, row * 1.4);
      const ground = this.groundBelow(p, 8);
      if (ground) {
        p.y = ground.y + 0.95;
        if (row === 0) groundY = Math.max(groundY, ground.y);
      }
      g.addDummy({ name: c.name, color: rgb9ToHex(this.spawn.color), cos: { [c.slot]: c.id }, behavior: ground ? 'idle' : 'statue', pose: 'rest', pos: p, yaw, inGame: false, look: false });
    });
    if (isFinite(groundY)) {
      // drop to their eye level if nothing's in the way (a branch, a hill), otherwise just look at them
      const center = base.clone().setY(groundY + 0.8);
      const eye = cam.position.clone().setY(groundY + 1.35);
      const to = center.clone().sub(eye);
      const len = to.length();
      const blocked = this.worldHit(new THREE.Ray(eye.clone(), to.normalize()), len);
      this.viewFrom(blocked ? cam.position.clone() : eye, center);
    }
    audio.bloop(1.3);
    this.feed(`Lined up ${items.length} cosmetics`);
    this.listKey = null;
  }
  saveScene() {
    const g = this.ctx.game, list = [];
    for (const e of g.ents.values()) {
      if (!e.dummy) continue;
      const d = e.dummy, at = d.behavior === 'statue' ? d.home : e.mover.pos;
      list.push({ name: e.name, color: e.color, cos: e.cos, behavior: d.behavior, pose: d.pose, inGame: d.inGame, look: d.look, pos: at.toArray(), yaw: d.yaw, lava: g.isLava(e) });
    }
    store.set('sim.scene.' + this.ctx.map.id, list);
    this.feed(`Saved ${list.length} dummies`);
  }
  loadScene() {
    const g = this.ctx.game, list = store.get('sim.scene.' + this.ctx.map.id, []);
    if (!list.length) return this.feed('No saved scene for this map');
    for (const e of [...g.ents.values()]) if (e.dummy) g.removeEnt(e.id);
    for (const s of list) {
      const e = g.addDummy({ ...s, pos: new THREE.Vector3().fromArray(s.pos) });
      if (s.lava) g.devLava(e.id, true);
    }
    g.rosterChanged();
    this.feed(`Loaded ${list.length} dummies`);
    this.listKey = null;
  }

  // ------------------------------------------------------------------------------------------ world
  setSky(name) {
    const { map, applySky, sun, hemi, scene } = this.ctx;
    this.sky = name;
    const s = SKIES[name] || { ...map.sky, sun: 0xfff0d6, sunI: 1.7, hemi: 1.9, cloud: 0.6 };
    applySky({ ...s, fogNear: s.fogNear * this.fogScale, fogFar: s.fogFar * this.fogScale });
    if (!this.fog) scene.fog = null;
    sun.color.setHex(s.sun);
    sun.intensity = s.sunI * this.sunK;
    hemi.intensity = s.hemi * this.ambK;
    if (this.cloudMat) this.cloudMat.emissiveIntensity = s.cloud;
  }
  places() {
    const { map, BOT_AREAS, secret } = this.ctx;
    const out = [];
    const add = (name, pos, look) => out.push({ name, pos: pos.clone(), look: look.clone() });
    const sp = map.spawn;
    add('STUMP', sp.pos.clone().addScaledVector(UP, 0.4), sp.pos.clone().add(_v.set(-Math.sin(sp.yaw) * 3, 0, -Math.cos(sp.yaw) * 3)));
    const ts = map.terminal?.screen;
    if (ts) add('COMPUTER', ts.center.clone().addScaledVector(ts.normal, 1.3).addScaledVector(UP, -0.25), ts.center);
    if (map.wardrobe) {
      const c = new THREE.Vector3();
      for (const b of map.wardrobe.buttons) c.add(b.center);
      c.divideScalar(map.wardrobe.buttons.length);
      add('WARDROBE', c.clone().addScaledVector(map.wardrobe.front, 1.0).addScaledVector(UP, 0.35), c);
    }
    for (const [k, label] of [['scoreboard', 'SCOREBOARD'], ['forest', 'FOREST BOARD'], ['rules', 'RULES BOARD']]) {
      const pl = map.boards?.[k];
      if (pl) add(label, pl.center.clone().addScaledVector(pl.normal, pl.w * 1.1 + 0.5), pl.center);
    }
    const areas = map.id === 'gtforest' ? [['FOREST', BOT_AREAS.gtforest], map.city && ['CITY', BOT_AREAS.gtcity]] : [['PLAY AREA', BOT_AREAS[map.id]]];
    for (const a of areas) {
      if (!a || !a[1]) continue;
      // the floor at its middle, found from where bots drop in (14 m up, like Game.randomGroundPoint)
      const c = a[1].center, look = this.groundBelow(c.clone().setY(c.y + 14), 20) || c.clone();
      look.y += 1.5;
      add(a[0], this.clearView(look, Math.min(14, a[1].radius * 0.7), 3) || c.clone().add(_v.set(0, 9, a[1].radius * 0.8 + 6)), look);
    }
    if (secret) add('DEV BUTTON', secret.clone().add(_v.set(0, -0.9, 0.6)), secret);
    if (map.city) {
      // inside: stand on the floor under the middle of each part, looking back at it from a clear spot
      const inside = (name, box, dist) => {
        const c = box.getCenter(new THREE.Vector3());
        const floor = this.groundBelow(c, 40);
        if (!floor) return add(name, c, c.clone().add(_v.set(0, 0, -1)));
        floor.y += 1.4;
        add(name, this.clearView(floor, dist, 0.4) || floor.clone().add(_v.set(0, 0.3, 0.5)), floor);
      };
      inside('CITY TUNNEL', map.city.tunnel, 2.5);
      const names = map.city.halls.length === 2 ? ['COSMETICS ROOM', 'SHOPPING CENTRE'] : map.city.halls.map((_, i) => 'CITY ROOM ' + (i + 1));
      map.city.halls.forEach((hb, i) => {
        const sz = hb.getSize(new THREE.Vector3());
        inside(names[i], hb, Math.min(sz.x, sz.z) * 0.3);
      });
    }
    // the City shop's displays (js/citycos.js): the hat shelf, the badge shelf by the checkout, the face-item huts
    if (map.city?.displayHeads?.length) {
      const shelf = new THREE.Box3();
      for (const p of map.city.displayHeads) {
        p.geo.computeBoundingBox();
        shelf.union(p.geo.boundingBox);
      }
      const c = shelf.getCenter(new THREE.Vector3());
      add('HAT SHELF', this.clearView(c, 2.4, 0.4) || c.clone().add(_v.set(0, 0.4, 2.4)), c);
      for (const [name, x, y, z] of [['BADGE SHELF', 65.4, 17.6, -113.6], ['FACE HUTS', 45.4, 26.8, -96.4]]) {
        const p = new THREE.Vector3(x, y, z);
        add(name, this.clearView(p, 2.6, 0.7) || p.clone().add(_v.set(0, 0.7, 2.6)), p);
      }
    }
    const box = new THREE.Box3().setFromObject(map.forestGroup || map.group);
    if (!box.isEmpty()) {
      const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
      add('MAP OVERVIEW', c.clone().add(_v.set(0, sz.y * 0.5 + Math.max(sz.x, sz.z) * 0.45, Math.max(sz.x, sz.z) * 0.45)), c);
    }
    return out;
  }
  setWire(on) {
    this.wire = on;
    this.ctx.map.group.traverse((o) => {
      if (o.isMesh && o.material) for (const m of [].concat(o.material)) m.wireframe = on;
    });
  }
  setCollision(mode) {
    this.coll = mode;
    if (mode !== 'off' && !this.collView) {
      const pg = this.ctx.map.phys.geometry;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', pg.attributes.position);
      geo.setIndex(pg.index);
      const surf = pg.attributes.surf, col = new Float32Array(surf.count * 3), c = new THREE.Color();
      for (let i = 0; i < surf.count; i++) {
        c.setHex(SURF_COLORS[SURF[surf.getX(i)]] ?? 0xffffff);
        col[i * 3] = c.r;
        col[i * 3 + 1] = c.g;
        col[i * 3 + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      this.collSolid = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, fog: false });
      this.collWire = new THREE.MeshBasicMaterial({ vertexColors: true, wireframe: true, transparent: true, opacity: 0.7, fog: false });
      this.collView = new THREE.Mesh(geo, this.collSolid);
      this.collView.frustumCulled = false;
      this.collView.renderOrder = 2;
      this.ctx.scene.add(this.collView);
    }
    if (this.collView) {
      this.collView.visible = mode !== 'off';
      this.collView.material = mode === 'wire' ? this.collWire : this.collSolid;
    }
  }

  // ------------------------------------------------------------------------------------------ debug views
  buildDebug() {
    const scene = this.ctx.scene;
    this.dbgGroup = new THREE.Group();
    scene.add(this.dbgGroup);
    this.sphereGeo = new THREE.SphereGeometry(1, 14, 9);
    const wire = (color) => new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.55, depthWrite: false, fog: false });
    this.hitMat = wire(0x7dffb6);
    this.hitLava = wire(0xff7a2f);
    this.contactMat = new THREE.MeshBasicMaterial({ color: 0xffd84d, fog: false });
    this.hitPool = [];
    this.contactPool = [];
    this.ringPool = [];
    const ringPts = [];
    for (let i = 0; i < 64; i++) ringPts.push(new THREE.Vector3(Math.cos((i / 64) * Math.PI * 2), 0, Math.sin((i / 64) * Math.PI * 2)));
    this.ringGeo = new THREE.BufferGeometry().setFromPoints(ringPts);
    this.ringMat = new THREE.LineBasicMaterial({ color: 0x7dffb6, fog: false });
    this.ringDummyMat = new THREE.LineBasicMaterial({ color: 0xffd84d, fog: false });
    // bot brains: one line per bot to whatever it's after
    const MAXL = 128;
    this.brainGeo = new THREE.BufferGeometry();
    this.brainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXL * 6), 3));
    this.brainGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAXL * 6), 3));
    this.brains = new THREE.LineSegments(this.brainGeo, new THREE.LineBasicMaterial({ vertexColors: true, fog: false, depthTest: false, transparent: true }));
    this.brains.frustumCulled = false;
    this.brains.renderOrder = 5;
    this.dbgGroup.add(this.brains);
    // the selected monke: a mint arrow over its head, visible through walls
    const mk = new THREE.MeshBasicMaterial({ color: 0x7dffb6, depthTest: false, transparent: true, fog: false });
    this.marker = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.2, 4).rotateX(Math.PI), mk);
    this.marker.renderOrder = 6;
    this.dbgGroup.add(this.marker);
    this.buttonsView = null;
  }
  pooled(pool, i, make) {
    if (!pool[i]) {
      pool[i] = make();
      this.dbgGroup.add(pool[i]);
    }
    pool[i].visible = true;
    return pool[i];
  }
  updateDebug() {
    const g = this.ctx.game, d = this.dbg;
    let hi = 0, ci = 0, ri = 0;
    for (const e of g.ents.values()) {
      if (e.kind === 'me' && g.ghost) continue;
      tagPoints(e.st, PTS);
      if (d.hitboxes) {
        const lava = g.isLava(e);
        for (let i = 0; i < 4; i++) {
          const m = this.pooled(this.hitPool, hi++, () => new THREE.Mesh(this.sphereGeo, this.hitMat));
          m.material = lava ? this.hitLava : this.hitMat;
          m.position.copy(PTS[i]);
          m.scale.setScalar(TAG_RADII[i]);
        }
      }
      if (d.contacts) {
        const f = e.st[11] | 0;
        for (let i = 0; i < 2; i++) {
          if (!(f & (1 << i))) continue;
          const m = this.pooled(this.contactPool, ci++, () => new THREE.Mesh(this.sphereGeo, this.contactMat));
          m.position.copy(PTS[2 + i]);
          m.scale.setScalar(0.045);
        }
      }
      if (d.areas && e.dummy && (e.dummy.behavior === 'wander' || e.dummy.behavior === 'play')) {
        const r = this.pooled(this.ringPool, ri++, () => new THREE.LineLoop(this.ringGeo, this.ringMat));
        r.material = this.ringDummyMat;
        r.position.copy(e.dummy.area.center).y -= 0.85;
        r.scale.set(e.dummy.area.radius, 1, e.dummy.area.radius);
      }
    }
    if (d.areas && this.ctx.map.botArea) {
      const a = this.ctx.map.botArea;
      const r = this.pooled(this.ringPool, ri++, () => new THREE.LineLoop(this.ringGeo, this.ringMat));
      r.material = this.ringMat;
      r.position.copy(a.center).y += 0.1;
      r.scale.set(a.radius, 1, a.radius);
    }
    for (let i = hi; i < this.hitPool.length; i++) this.hitPool[i].visible = false;
    for (let i = ci; i < this.contactPool.length; i++) this.contactPool[i].visible = false;
    for (let i = ri; i < this.ringPool.length; i++) this.ringPool[i].visible = false;

    // bot brains: red = chasing (lava), blue = running away, green = following you, grey = wandering to a spot
    let n = 0;
    if (d.brains) {
      const pos = this.brainGeo.attributes.position, col = this.brainGeo.attributes.color;
      const line = (a, b, c) => {
        if (n >= pos.count / 2) return;
        pos.setXYZ(n * 2, a.x, a.y, a.z);
        pos.setXYZ(n * 2 + 1, b.x, b.y, b.z);
        const k = new THREE.Color(c);
        col.setXYZ(n * 2, k.r, k.g, k.b);
        col.setXYZ(n * 2 + 1, k.r, k.g, k.b);
        n++;
      };
      for (const e of g.ents.values()) {
        if (!e.ai || !e.mover) continue;
        const dm = e.dummy;
        if (dm && (dm.behavior === 'statue' || dm.behavior === 'idle')) continue;
        _a.set(e.st[0], e.st[1], e.st[2]);
        if (dm?.behavior === 'follow') {
          const me = g.ents.get(g.selfId);
          if (me) line(_a, _b.set(me.st[0], me.st[1], me.st[2]), 0x5fe07a);
        } else if (e.ai.target && g.ents.has(e.ai.target.id)) {
          const t = e.ai.target.st;
          line(_a, _b.set(t[0], t[1], t[2]), g.tagged.has(e.id) ? 0xff5a3a : 0x4fa8ff);
        } else if (e.ai.hasGoal) line(_a, e.ai.goal, 0xb8c2c8);
      }
      pos.needsUpdate = col.needsUpdate = true;
    }
    this.brainGeo.setDrawRange(0, n * 2);
    this.brains.visible = n > 0;

    if (this.buttonsView) this.buttonsView.visible = d.buttons;
    else if (d.buttons) this.buildButtonsView();

    const sel = g.ents.get(this.selected);
    const showMarker = sel && !(this.cam.mode === 'pov' && this.cam.target === sel.id);
    this.marker.visible = !!showMarker;
    if (showMarker) {
      this.marker.position.set(sel.st[0], sel.st[1] + 0.78 + Math.sin(performance.now() / 250) * 0.04, sel.st[2]);
      this.marker.rotation.y += 0.04;
    }
  }
  buildButtonsView() {
    const { terminal, wardrobe, boards, secret } = this.ctx;
    const grp = new THREE.Group();
    for (const k of terminal?.keys || []) grp.add(new THREE.Box3Helper(k.box, 0x7dffb6));
    for (const b of wardrobe?.buttons || []) grp.add(new THREE.Box3Helper(b.box, 0xffd84d));
    for (const it of boards?.items || []) {
      const pl = it.b.plane, pts = [];
      for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pts.push(pl.center.clone().addScaledVector(pl.right, (x * pl.w) / 2).addScaledVector(pl.up, (y * pl.h) / 2).addScaledVector(pl.normal, 0.01));
      grp.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x5fd4ff })));
    }
    if (secret) {
      const m = new THREE.Mesh(this.sphereGeo, new THREE.MeshBasicMaterial({ color: 0xff5fa8, wireframe: true, depthTest: false, transparent: true }));
      m.position.copy(secret);
      m.scale.setScalar(0.05);
      m.renderOrder = 6;
      grp.add(m);
    }
    this.buttonsView = grp;
    this.dbgGroup.add(grp);
  }

  // ------------------------------------------------------------------------------------------ HUD
  buildHud() {
    this.info = h('div', { class: 'sim-box sim-info' });
    this.feedEl = h('div', { class: 'sim-feed' });
    this.hoverEl = h('div', { class: 'sim-hover' });
    this.bannerEl = h('div', { class: 'sim-banner' });
    this.flashEl = h('div', { class: 'sim-flash' });
    this.toolEls = TOOLS.map((t, i) => h('div', { title: t.tip, onclick: () => this.setTool(t.id) }, h('b', {}, i + 1), t.name));
    const keys = [
      ['CLICK', 'fly'], ['WASD', 'move'], ['SPACE/E', 'up'], ['Q/C', 'down'], ['SHIFT', 'fast'], ['WHEEL', 'speed'],
      ['1-8', 'tool'], ['LMB', 'use tool'], ['RMB', 'select'], ['F', 'follow / POV'], ['G', 'go to selected'], ['Z', 'zoom'],
      ['B', 'drop dummy'], ['DEL', 'remove selected'], ['K', 'pause'], ['.', 'step'], ['N', 'noclip'], ['R', 'start view'],
      ['O', 'photo'], ['H', 'hide HUD'], ['P', 'dev panel'],
    ];
    this.keysEl = h('div', { class: 'sim-box sim-keys' }, keys.map(([k, v]) => h('span', {}, h('kbd', {}, k), v)));
    this.clickEl = h('div', { class: 'sim-click' }, h('div', {}, h('b', {}, 'CLICK TO FLY'), h('span', {}, 'P opens the dev panel · Esc lets go of the mouse')));
    this.hud = h('div', { id: 'sim-hud' },
      this.info, this.feedEl, h('div', { class: 'sim-cross' }), this.hoverEl, this.bannerEl,
      h('div', { class: 'sim-tools' }, this.toolEls), this.keysEl, this.clickEl, this.flashEl);
    document.body.append(this.hud);
    this.drawHud();
  }
  hudState() {
    const c = this.hud.classList;
    c.toggle('locked', this.locked);
    c.toggle('panel-open', this.panelOpen);
    c.toggle('hidden', this.hudHidden);
  }
  roundText() {
    const g = this.ctx.game, ps = g.players();
    const lava = ps.filter((p) => g.tagged.has(p.id)).length;
    const t = Math.floor(g.timer), clock = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
    const phase = g.mode === 'casual' ? 'NO TAGGING' : g.phase === 'play' ? `PLAYING ${clock}` : g.phase === 'end' ? `ROUND OVER (${Math.ceil(g.timer)})` : 'WAITING FOR 2+ MONKES';
    return `${MODE_LABEL[g.mode]} · ${phase} · ${lava}/${ps.length} LAVA`;
  }
  statsText() {
    const g = this.ctx.game, cam = this.ctx.camera, p = cam.position;
    const bots = [...g.ents.values()].filter((e) => e.kind === 'bot' && !e.dummy).length, dum = [...g.ents.values()].filter((e) => e.dummy).length;
    _e.setFromQuaternion(cam.quaternion, 'YXZ');
    return [
      `FPS         ${Math.round(this.fps)}`,
      `DRAW CALLS  ${this.rs.calls}`,
      `TRIANGLES   ${(this.rs.tris / 1000).toFixed(1)}k`,
      `GPU MEMORY  ${this.rs.geos} geometries · ${this.rs.tex} textures`,
      `PHYSICS     ${Math.round(this.qps)} queries/s`,
      `MONKES      ${bots} bots · ${dum} dummies`,
      `CAMERA      ${fixed(p.x, 2)}, ${fixed(p.y, 2)}, ${fixed(p.z, 2)}`,
      `LOOKING     yaw ${Math.round((_e.y * 180) / Math.PI)}°  pitch ${Math.round((_e.x * 180) / Math.PI)}°`,
      `SIM CLOCK   ${this.paused ? 'PAUSED' : '×' + this.timeScale.toFixed(2)}  ·  gravity ×${this.gravity.toFixed(2)}`,
    ].join('\n');
  }
  drawHud() {
    const g = this.ctx.game, c = this.cam, p = this.ctx.camera.position, map = this.ctx.map;
    const sel = g.ents.get(this.selected);
    const camLine = c.mode === 'free'
      ? `FREE CAM · ${c.noclip ? 'NOCLIP' : 'SOLID'} · ${fixed(c.speed)} m/s`
      : `${c.mode === 'pov' ? 'POV' : 'FOLLOW'} · ${esc(g.ents.get(c.target)?.name || '')}`;
    const tags = [this.paused && '<i class="warn">PAUSED</i>', this.timeScale !== 1 && `<i>×${this.timeScale.toFixed(2)} TIME</i>`, this.gravity !== 1 && `<i>×${this.gravity.toFixed(2)} GRAVITY</i>`, !g.ghost && '<i>BOTS SEE YOU</i>'].filter(Boolean).join(' ');
    this.info.innerHTML = [
      `<b>NOS MONKE SIM</b> · ${esc(map.name.toUpperCase())}`,
      esc(this.roundText()),
      camLine,
      `X ${fixed(p.x)}  Y ${fixed(p.y)}  Z ${fixed(p.z)}`,
      sel && `SELECTED <b>${esc(sel.name)}</b>`,
      tags,
      this.dbg.stats && `<pre>${esc(this.statsText())}</pre>`,
    ].filter(Boolean).map((l) => `<div>${l}</div>`).join('');
    const a = this.aim;
    let hover = '';
    if (a.press) hover = '▸ ' + a.press.label;
    else if (a.monke) {
      const e = a.monke.e;
      hover = `${e.name} · ${e.dummy ? 'DUMMY' : 'BOT'}${g.isLava(e) ? ' · LAVA' : ''}${g.frozen.has(e.id) ? ' · FROZEN' : ''} · ${fixed(a.monke.dist)} m`;
    } else if (a.world) hover = `${(SURF[a.world.surf] || 'surface').toUpperCase()} · ${fixed(a.world.dist)} m`;
    this.hoverEl.textContent = hover;
    this.toolEls.forEach((el, i) => el.classList.toggle('on', TOOLS[i].id === this.tool));
    this.hudState();
  }
  feed(text) {
    const el = h('div', { class: 'sim-box' }, text);
    this.feedEl.prepend(el);
    while (this.feedEl.children.length > 6) this.feedEl.lastChild.remove();
    setTimeout(() => el.classList.add('gone'), 4500);
    setTimeout(() => el.remove(), 5200);
  }
  banner(text, color = '#9ff2c8') {
    const el = this.bannerEl;
    el.textContent = text;
    el.style.color = color;
    el.classList.remove('show');
    void el.offsetWidth;
    el.classList.add('show');
  }
  setHud(on) {
    this.hudHidden = !on;
    this.hudState();
  }
  photo() {
    this.photoReq = true;
  }
  async savePhoto(url) {
    this.flashEl.classList.remove('go');
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('go');
    const name = 'sim-' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
    try {
      const blob = await (await fetch(url)).blob();
      const r = await fetch('photo?name=' + name, { method: 'POST', body: blob });
      if (!r.ok) throw new Error('server said ' + r.status);
      this.feed('Photo saved: photos/' + (await r.json()).saved);
    } catch {
      h('a', { href: url, download: name + '.jpg' }).click();
      this.feed('Photo downloaded');
    }
  }

  // ------------------------------------------------------------------------------------------ input
  lock() {
    try {
      const p = this.canvas.requestPointerLock();
      p?.catch?.(() => {});
    } catch {}
  }
  bindInput() {
    const cv = this.canvas;
    cv.addEventListener('mousedown', (e) => {
      audio.init();
      if (!this.locked) return this.lock();
      if (e.button === 0) this.useTool(0);
      else if (e.button === 2) this.useTool(2);
    });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === cv;
      if (!this.locked) {
        this.zoom = false;
        this.unlockAt = performance.now();
      }
      this.hudState();
    });
    document.addEventListener('mousemove', (e) => this.onLook(e));
    addEventListener('wheel', (e) => {
      if (e.target instanceof Node && this.panel.contains(e.target)) return; // scrolling the panel
      e.preventDefault();
      const k = Math.pow(1.15, -Math.sign(e.deltaY));
      if (this.cam.mode === 'follow') this.cam.orbDist = clamp(this.cam.orbDist / k, 0.8, 30);
      else {
        this.cam.speed = clamp(this.cam.speed * k, 0.5, 80);
        store.set('sim.speed', this.cam.speed);
      }
    }, { passive: false });
    addEventListener('keydown', (e) => this.onKey(e, true));
    addEventListener('keyup', (e) => this.onKey(e, false));
    addEventListener('blur', () => this.keys.clear());
  }
  onKey(e, down) {
    const t = e.target;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && t.type !== 'range') {
      if (down && e.code === 'Escape') t.blur();
      return; // typing in the panel
    }
    if (MOVE_CODES.has(e.code) || e.code === 'Space') e.preventDefault();
    if (!down) {
      this.keys.delete(e.code);
      if (e.code === 'KeyZ') this.zoom = false;
      return;
    }
    this.keys.add(e.code);
    if (e.repeat) return;
    audio.init();
    const g = this.ctx.game, sel = g.ents.get(this.selected);
    const digit = /^Digit([1-8])$/.exec(e.code);
    if (digit) return this.setTool(TOOLS[+digit[1] - 1].id);
    switch (e.code) {
      case 'KeyP': this.togglePanel(); break;
      case 'Escape': if (this.panelOpen && !this.locked && performance.now() - this.unlockAt > 300) this.togglePanel(false); break;
      case 'KeyF': this.cycleMode(); break;
      case 'KeyG': if (sel) this.goTo(sel); break;
      case 'KeyN':
        this.cam.noclip = !this.cam.noclip;
        this.feed(this.cam.noclip ? 'Noclip on: fly through anything' : 'Noclip off: the camera bumps into the map');
        break;
      case 'KeyK': case 'Pause': this.setPaused(!this.paused); break;
      case 'Period': this.stepFrame(); break;
      case 'KeyH': this.setHud(this.hudHidden); break;
      case 'KeyZ': this.zoom = true; break;
      case 'KeyB': this.spawnDummy(this.spawn, this.aimSpawnPos()); break;
      case 'Delete': case 'Backspace': if (sel) this.remove(sel); break;
      case 'KeyR': this.startView(); break;
      case 'KeyO': this.photo(); break;
    }
    this.syncNow();
  }
  setPaused(on) {
    this.paused = on;
    this.feed(on ? 'Paused (K again to carry on, . steps one frame)' : 'Running');
  }
  stepFrame() {
    if (!this.paused) this.setPaused(true);
    this.stepOnce = true;
  }

  // ------------------------------------------------------------------------------------------ dev panel
  togglePanel(open = !this.panelOpen) {
    if (open === this.panelOpen) return;
    this.panelOpen = open;
    const p = this.panel;
    if (open) {
      if (!this.thumbs) this.thumbs = makeThumbs();
      if (this.locked) document.exitPointerLock();
      p.hidden = false;
      p.classList.remove('closing');
      void p.offsetWidth;
      p.classList.add('opening');
      this.showTab(this.tab);
    } else {
      p.classList.remove('opening');
      p.classList.add('closing');
      setTimeout(() => !this.panelOpen && (p.hidden = true), 190);
      this.lock();
    }
    audio.bloop(open ? 1.15 : 0.85);
    this.hudState();
  }
  buildPanel() {
    const tabs = [['spawn', 'SPAWN'], ['monkes', 'MONKES'], ['gt', 'GT ITEMS'], ['game', 'GAME'], ['world', 'WORLD'], ['camera', 'CAMERA'], ['debug', 'DEBUG']];
    this.tabBtns = {};
    this.body = h('div', { class: 'p-body' });
    this.panel = h('div', { id: 'sim-panel', hidden: true },
      h('div', { class: 'p-head' },
        h('div', {}, h('div', { class: 'p-title' }, 'DEV PANEL'), h('div', { class: 'p-sub' }, 'NOS MONKE SIM · ' + this.ctx.map.name.toUpperCase())),
        h('button', { class: 'p-x', title: 'Close (P)', onclick: () => this.togglePanel(false) }, '✕')),
      h('div', { class: 'p-tabs' }, tabs.map(([id, label]) => (this.tabBtns[id] = h('button', { class: 'p-tab', onclick: () => {
        audio.bloop(1.1);
        this.showTab(id);
      } }, label)))),
      this.body);
    // a clicked button keeps focus, and SPACE (fly up) would click it again
    this.panel.addEventListener('click', (e) => e.target.closest?.('button')?.blur());
    this.panel.addEventListener('change', (e) => e.target.type === 'range' && e.target.blur());
    document.body.append(this.panel);
  }
  showTab(id) {
    if (!this['tab_' + id]) id = 'spawn';
    this.tab = id;
    store.set('sim.tab', id);
    for (const [k, b] of Object.entries(this.tabBtns)) b.classList.toggle('on', k === id);
    this.syncers = [];
    this.inspSyncers = [];
    this.listEl = this.inspEl = null;
    this.body.replaceChildren(...this['tab_' + id]().filter(Boolean));
    this.body.scrollTop = 0;
  }
  syncNow() {
    if (!this.panelOpen) return;
    for (const f of this.syncers) f();
    for (const f of this.inspSyncers) f();
    this.refreshList();
  }

  // panel parts ------------------------------------------------------------
  sec(title, ...kids) {
    return h('div', { class: 'sec' }, title && h('h3', {}, title), ...kids);
  }
  row(...kids) {
    return h('div', { class: 'row' }, ...kids);
  }
  hint(text) {
    return h('div', { class: 'hint' }, text);
  }
  btn(label, act, cls = '', title = null) {
    return h('button', { class: 'btn ' + cls, title, onclick: () => {
      audio.bloop(1);
      act();
      this.syncNow();
    } }, label);
  }
  toggle(label, get, set, title = null) {
    const b = h('button', { class: 'btn tgl', title }, label);
    const sync = () => b.classList.toggle('on', !!get());
    b.addEventListener('click', () => {
      const v = !get();
      set(v);
      audio.bloop(v ? 1.2 : 0.8);
      this.syncNow();
    });
    this.syncers.push(sync);
    sync();
    return b;
  }
  seg(options, get, set) {
    const row = h('div', { class: 'seg' });
    const bs = options.map(([v, label, title]) => {
      const b = h('button', { class: 'btn', title }, label);
      b.addEventListener('click', () => {
        set(v);
        audio.bloop(1.1);
        this.syncNow();
      });
      row.append(b);
      return [v, b];
    });
    const sync = () => {
      const cur = get();
      for (const [v, b] of bs) b.classList.toggle('on', v === cur);
    };
    this.syncers.push(sync);
    sync();
    return row;
  }
  slider(label, min, max, step, get, set, fmt = (v) => String(v)) {
    const val = h('span', { class: 'sl-v' });
    const inp = h('input', { type: 'range', min, max, step });
    inp.value = get();
    inp.addEventListener('input', () => {
      set(+inp.value);
      val.textContent = fmt(+inp.value);
    });
    const sync = () => {
      if (document.activeElement !== inp) inp.value = get();
      val.textContent = fmt(+get());
    };
    this.syncers.push(sync);
    sync();
    return h('label', { class: 'slider' }, h('span', {}, label), inp, val);
  }
  colorSliders(get, set) {
    const swatch = h('span', { class: 'swatch' });
    const sync = () => (swatch.style.background = hexToCss(rgb9ToHex(get())));
    this.syncers.push(sync);
    sync();
    const parts = ['RED', 'GREEN', 'BLUE'].map((n, i) => this.slider(n, 0, 9, 1, () => get()[i], (v) => {
      const c = get().slice();
      c[i] = v;
      set(c);
      sync();
    }));
    return [...parts, this.row(swatch, this.btn('RANDOM COLOUR', () => set([rnd9(), rnd9(), rnd9()])))];
  }
  chips(slot, get, set) {
    const grid = h('div', { class: 'chips' });
    const els = [null, ...wearable(slot)].map((c) => {
      const pic = c && this.thumbs?.[c.id] ? h('img', { src: this.thumbs[c.id], alt: '' }) : h('div', { class: 'noimg' }, c ? '?' : '∅');
      const el = h('button', { class: 'chip', title: c ? c.name + (c.exclusive ? ' (GT staff item)' : c.claim ? ' (claimed at the TRUSTED booth)' : c.gt ? ' (sold in City)' : '') : 'Nothing' },
        pic, h('span', {}, c ? c.name : 'NONE'), c?.exclusive && h('i', { class: 'staff' }, 'STAFF'), c?.gt && !c.custom && h('i', { class: 'staff city' }, 'CITY'));
      el.addEventListener('click', () => {
        set(c ? c.id : null);
        audio.bloop(c ? 1.2 : 0.8);
        this.syncNow();
      });
      grid.append(el);
      return [c ? c.id : null, el];
    });
    const sync = () => {
      const cur = get() || null;
      for (const [id, el] of els) el.classList.toggle('on', id === cur);
    };
    this.syncers.push(sync);
    sync();
    return grid;
  }

  // SPAWN ------------------------------------------------------------------
  tab_spawn() {
    const sp = this.spawn, save = () => store.set('sim.spawn', sp);
    const nameIn = h('input', { type: 'text', placeholder: 'NAME (blank = DUMMY 1, 2, 3...)', maxLength: 16, value: sp.name, spellcheck: false });
    nameIn.addEventListener('input', () => {
      sp.name = nameIn.value.toUpperCase().replace(/[^A-Z0-9 ]/g, '');
      save();
    });
    const desc = h('div', { class: 'hint' });
    this.syncers.push(() => (desc.textContent = BEHAVIORS.find((b) => b[0] === sp.behavior)?.[2] || ''));
    // only the slots that have something in them (the list is whatever js/cosmetics.js has right now)
    const slots = SLOTS.filter((s) => wearable(s).length);
    const empty = SLOTS.filter((s) => !wearable(s).length).map((s) => SLOT_LABEL[s]);
    return [
      this.sec('MONKE', this.row(nameIn), ...this.colorSliders(() => sp.color, (c) => {
        sp.color = c;
        save();
      })),
      this.sec('COSMETICS',
        slots.map((slot) => [h('div', { class: 'lbl' }, SLOT_LABEL[slot]), this.chips(slot, () => sp.cos[slot], (id) => {
          sp.cos = { ...sp.cos, [slot]: id };
          save();
        })]),
        empty.length > 0 && this.hint(`No ${empty.join(' / ')} items in the game right now. New ones show up here by themselves.`),
        this.row(this.btn('RANDOM OUTFIT', () => {
          sp.cos = randomOutfit();
          save();
        }), this.btn('TAKE ALL OFF', () => {
          sp.cos = { hat: null, face: null, badge: null, hold: null };
          save();
        }))),
      this.sec('BEHAVIOUR',
        this.seg(BEHAVIORS.map(([v, l, t]) => [v, l, t]), () => sp.behavior, (v) => {
          sp.behavior = v;
          save();
        }),
        desc,
        h('div', { class: 'lbl' }, 'POSE (STATUE / IDLE)'),
        this.seg(POSES, () => sp.pose, (v) => {
          sp.pose = v;
          save();
        }),
        h('div', { class: 'grid3' },
          this.toggle('LAVA', () => sp.lava, (v) => ((sp.lava = v), save())),
          this.toggle('IN THE GAME', () => sp.inGame, (v) => ((sp.inGame = v), save()), 'Counts as a player: bots chase it and it can be tagged'),
          this.toggle('LOOKS AT YOU', () => sp.look, (v) => ((sp.look = v), save()), 'Statues and idle dummies turn to face the camera'))),
      this.sec('WHERE',
        this.seg([['aim', 'WHERE I AIM'], ['front', 'IN FRONT'], ['stump', 'STUMP'], ['area', 'PLAY AREA']], () => sp.where, (v) => {
          sp.where = v;
          save();
        })),
      h('div', { class: 'sec' },
        this.btn('SPAWN DUMMY', () => this.spawnDummy(), 'primary', 'B drops one where you aim'),
        h('div', { class: 'grid2' },
          this.btn('SPAWN 5 RANDOM', () => this.spawnRandom(5)),
          this.btn('USE SPAWN TOOL (2)', () => {
            this.setTool('spawn');
            this.togglePanel(false);
          }))),
      slots.length > 0 && this.sec('COSMETIC LINEUP',
        this.hint('One dummy per item, in rows in front of the camera - a showroom of everything.'),
        h('div', { class: 'grid2' },
          ...(slots.length > 1 ? slots.map((s) => this.btn('EVERY ' + SLOT_LABEL[s], () => this.lineup([s]))) : []),
          this.cityCount > 0 && this.btn('CITY SHOP ITEMS', () => this.lineup(SLOTS, true)),
          this.btn('EVERYTHING', () => this.lineup(SLOTS), this.cityCount > 0 ? '' : 'span2')),
        this.cityCount > 0 && this.hint("CITY items are GT's City shop cosmetics, on display in City and wearable in the game.")),
    ];
  }

  // GT ITEMS ----------------------------------------------------------------
  // Every GT cosmetic from the rip (js/gtitems.js): find one, and put it on the selected monke or on the dummies
  // SPAWN makes. Clicking a worn item takes it off; each item goes in GT's own slot for it.
  tab_gt() {
    if (!GT_ITEMS.ready) return [this.sec("GT'S COSMETICS", this.hint("GT's cosmetics aren't converted on this PC (tools/gt-cosmetics.mjs -> models/gt/cos)."))];
    const g = this.ctx.game;
    const st = (this.gtUi ||= { q: '', cat: 'all', season: 'all', target: 'selected', shown: 120 });
    const sel = () => g.ents.get(this.selected);
    const outfit = () => (st.target === 'spawn' ? this.spawn.cos.gt : sel()?.kind !== 'me' && sel()?.cos?.gt) || {};
    const setOutfit = (o) => {
      if (st.target === 'spawn') {
        this.spawn.cos = { ...this.spawn.cos, gt: o };
        store.set('sim.spawn', this.spawn);
      } else {
        const e = sel();
        if (!e || e.kind === 'me') return this.feed('Pick a monke first (MONKES tab, or right-click one)');
        e.cos = { ...e.cos, gt: o };
        e.avatar?.setCosmetics(e.cos);
        g.version++;
      }
      drawWorn();
      drawGrid();
    };
    const who = h('div', { class: 'readout' });
    const worn = h('div', { class: 'chips' });
    const chip = (e, on, title) => {
      const el = h('button', { class: 'chip' + (on ? ' on' : ''), title },
        h('img', { src: gtIcon(e.id) || '', alt: '', loading: 'lazy' }), h('span', {}, e.name),
        GT_STAFF.has(e.id) && h('i', { class: 'staff' }, 'STAFF'));
      el.addEventListener('click', () => {
        audio.bloop(on ? 0.8 : 1.2);
        setOutfit(toggleItem(outfit(), e.id));
      });
      return el;
    };
    const drawWorn = () => {
      const o = outfit(), e = sel();
      who.textContent = st.target === 'spawn' ? 'NEW DUMMIES (SPAWN TAB)' : e && e.kind !== 'me' ? 'WEARING: ' + (e.name || 'MONKE') : 'NO MONKE PICKED - right-click one, or pick it in MONKES';
      const items = Object.entries(o).map(([slot, id]) => [slot, gtItem(id)]).filter(([, e]) => e);
      worn.replaceChildren(...(items.length ? items.map(([slot, e]) => chip(e, true, GT_SLOT_LABEL[slot] + ': ' + e.name + ' (click to take off)')) : [h('div', { class: 'hint' }, 'Nothing on.')]));
    };
    // the catalogue: search, category, season
    const q = h('input', { type: 'text', placeholder: 'SEARCH ' + GT_ITEMS.list.length + ' ITEMS', value: st.q, spellcheck: false });
    q.addEventListener('input', () => {
      st.q = q.value.toUpperCase();
      st.shown = 120;
      drawGrid();
    });
    const seasons = [...new Set(GT_ITEMS.list.map((e) => e.season))].sort().reverse();
    const ss = h('select', {}, h('option', { value: 'all' }, 'EVERY SEASON'), ...seasons.map((s) => h('option', { value: s || '' }, seasonLabel(s))));
    ss.value = st.season;
    ss.addEventListener('change', () => {
      st.season = ss.value;
      st.shown = 120;
      drawGrid();
    });
    const count = h('div', { class: 'hint' });
    const grid = h('div', { class: 'chips' });
    const more = h('div');
    const drawGrid = () => {
      const o = outfit(), wornIds = new Set(Object.values(o));
      const list = GT_ITEMS.list.filter((e) => (st.cat === 'all' || e.cat === st.cat) && (st.season === 'all' || (e.season || '') === st.season) && (!st.q || e.name.includes(st.q) || e.id.includes(st.q)));
      count.textContent = list.length + ' ITEM' + (list.length === 1 ? '' : 'S') + (list.length > st.shown ? ' - showing ' + st.shown : '');
      grid.replaceChildren(...list.slice(0, st.shown).map((e) => chip(e, wornIds.has(e.id), e.name + ' (' + (GT_CAT_LABEL[e.cat] || e.cat) + ', ' + seasonLabel(e.season) + ')' + (e.glb ? '' : ' - no model in the rip'))));
      more.replaceChildren(...(list.length > st.shown ? [this.btn('SHOW MORE', () => {
        st.shown += 240;
        drawGrid();
      }, 'wide')] : []));
    };
    const cats = [['all', 'ALL'], ...GT_CATEGORIES.map((c) => [c, GT_CAT_LABEL[c]])];
    this.syncers.push(drawWorn);
    drawWorn();
    drawGrid();
    return [
      this.sec('WEAR ON',
        this.seg([['selected', 'SELECTED MONKE'], ['spawn', 'NEW DUMMIES']], () => st.target, (v) => {
          st.target = v;
          drawWorn();
          drawGrid();
        }),
        who, worn,
        h('div', { class: 'grid2' },
          this.btn('RANDOM OUTFIT', () => setOutfit(randomGTOutfit())),
          this.btn('TAKE ALL OFF', () => setOutfit({})))),
      this.sec("GT'S COSMETICS",
        this.row(q),
        this.seg(cats, () => st.cat, (v) => {
          st.cat = v;
          st.shown = 120;
          drawGrid();
        }),
        h('div', { class: 'lbl' }, 'SEASON'), ss,
        count, grid, more,
        this.hint('Every cosmetic in GT, ripped from your copy (this update\'s Halloween items are the 2026-10 seasons). Each goes in its GT slot: a second hat replaces the first.')),
    ];
  }

  // MONKES -----------------------------------------------------------------
  tab_monkes() {
    const g = this.ctx.game;
    this.listEl = h('div', { class: 'mlist' });
    this.inspEl = h('div');
    this.listKey = null;
    this.refreshList();
    this.refreshInspector();
    const all = (fn) => () => {
      for (const e of [...g.ents.values()]) if (e.kind !== 'me') fn(e);
      g.version++;
    };
    return [
      this.sec('EVERY MONKE', this.listEl),
      this.sec('SELECTED', this.inspEl),
      this.sec('ALL AT ONCE', h('div', { class: 'grid2' },
        this.btn('REMOVE DUMMIES', () => {
          for (const e of [...g.ents.values()]) if (e.dummy) g.removeEnt(e.id);
          g.rosterChanged();
        }),
        this.btn('REMOVE BOTS', () => g.setBots(0)),
        this.btn('RANDOM OUTFITS', all((e) => {
          e.cos = randomOutfit();
          e.avatar?.setCosmetics(e.cos);
        })),
        this.btn('TAKE OUTFITS OFF', all((e) => {
          e.cos = { hat: null, face: null, badge: null, hold: null };
          e.avatar?.setCosmetics(e.cos);
        })),
        this.btn('FREEZE ALL', all((e) => g.frozen.set(e.id, Infinity))),
        this.btn('UNFREEZE ALL', () => g.frozen.clear()),
        this.btn('ALL LOOK AT ME', all((e) => e.dummy && (e.dummy.look = true))),
        this.btn('ALL WAVE', all((e) => e.dummy && (e.dummy.pose = 'wave'))),
        this.btn('SAVE SCENE', () => this.saveScene(), '', 'Remembers every dummy on this map (this browser)'),
        this.btn('LOAD SCENE', () => this.loadScene()))),
    ];
  }
  refreshList() {
    if (!this.listEl) return;
    const g = this.ctx.game;
    if (this.selected != null && !g.ents.has(this.selected)) {
      this.selected = null;
      this.refreshInspector();
    }
    const ents = [...g.ents.values()].filter((e) => !(e.kind === 'me' && g.ghost));
    const key = [g.version, this.selected, ...ents.map((e) => e.id + (g.isLava(e) ? 'L' : '') + (g.frozen.has(e.id) ? 'F' : ''))].join(',');
    if (key === this.listKey) return;
    this.listKey = key;
    if (!ents.length) {
      this.listEl.replaceChildren(this.hint('No monkes yet. Spawn a dummy, or add bots in GAME.'));
      return;
    }
    this.listEl.replaceChildren(...ents.map((e) => {
      const lava = g.isLava(e);
      const kind = e.kind === 'me' ? 'YOU (CAMERA)' : e.dummy ? e.dummy.behavior.toUpperCase() : 'BOT';
      return h('div', { class: 'm-row' + (e.id === this.selected ? ' sel' : ''), onclick: () => this.select(e.id) },
        h('span', { class: 'dot', style: `background:${lava ? '#ff6a1f' : hexToCss(e.color)}` }),
        h('span', { class: 'm-name' }, e.name),
        h('span', { class: 'tag' }, kind),
        lava && h('span', { class: 'tag lava' }, 'LAVA'),
        g.frozen.has(e.id) && h('span', { class: 'tag' }, 'FROZEN'),
        e.kind !== 'me' && h('button', { class: 'mini', title: 'Fly to it', onclick: (ev) => {
          ev.stopPropagation();
          this.goTo(e);
        } }, 'GO'),
        e.kind !== 'me' && h('button', { class: 'mini x', title: 'Remove', onclick: (ev) => {
          ev.stopPropagation();
          audio.bloop(0.8);
          this.remove(e);
        } }, '✕'));
    }));
  }
  refreshInspector() {
    if (!this.inspEl) return;
    const g = this.ctx.game, e = g.ents.get(this.selected);
    const keep = this.syncers;
    this.syncers = this.inspSyncers = [];
    let kids;
    if (!e) kids = [this.hint('Right-click a monke in the world (or pick one above) to edit it here.')];
    else if (e.kind === 'me') kids = [this.hint('This is you - the camera. Bots chase or run from it while GAME > BOTS SEE ME is on.')];
    else kids = this.inspector(e);
    this.syncers = keep;
    this.inspEl.replaceChildren(...kids);
  }
  inspector(e) {
    const g = this.ctx.game, d = e.dummy;
    const nameIn = h('input', { type: 'text', maxLength: 16, value: e.name, spellcheck: false });
    nameIn.addEventListener('change', () => this.rename(e, nameIn.value));
    const brain = h('div', { class: 'readout' });
    this.syncers.push(() => {
      const t = e.ai?.target && g.ents.get(e.ai.target.id);
      const doing = d && (d.behavior === 'statue' || d.behavior === 'idle') ? `${d.behavior === 'statue' ? 'Floating' : 'Standing'} still`
        : d?.behavior === 'follow' ? 'Following you'
        : t ? (g.tagged.has(e.id) ? `Chasing ${t.name}` : `Running from ${t.name}`) : 'Wandering';
      brain.textContent = `${doing} · ${fixed(e.st[0])}, ${fixed(e.st[1])}, ${fixed(e.st[2])}`;
    });
    const cosSelect = (slot) => {
      const s = h('select', {}, h('option', { value: '' }, '- none -'), wearable(slot).map((c) => h('option', { value: c.id }, c.name + (c.exclusive ? ' ★' : ''))));
      s.value = e.cos?.[slot] || '';
      s.addEventListener('change', () => {
        this.dress(e, slot, s.value || null);
        audio.bloop(1.2);
      });
      return h('label', { class: 'pick' }, h('span', {}, SLOT_LABEL[slot]), s);
    };
    const out = [
      this.row(nameIn),
      brain,
      ...this.colorSliders(() => hexTo9(e.color), (c) => this.recolor(e, c)),
      h('div', { class: 'grid2 picks' }, SLOTS.filter((s) => wearable(s).length).map(cosSelect)),
    ];
    if (d) {
      out.push(
        h('div', { class: 'lbl' }, 'BEHAVIOUR'),
        this.seg(BEHAVIORS, () => d.behavior, (v) => {
          if (v === 'statue') d.home.copy(e.mover.pos); // freeze where it is now
          if (v === 'statue' || v === 'idle') d.yaw = e.mover.yaw;
          if (v === 'wander' || v === 'play') d.area.center.copy(e.mover.pos);
          d.behavior = v;
          g.version++;
        }),
        h('div', { class: 'lbl' }, 'POSE (STATUE / IDLE)'),
        this.seg(POSES, () => d.pose, (v) => (d.pose = v)),
        h('div', { class: 'grid2' },
          this.toggle('IN THE GAME', () => d.inGame, (v) => g.setInGame(e.id, v)),
          this.toggle('LOOKS AT YOU', () => d.look, (v) => (d.look = v))),
      );
    }
    out.push(
      h('div', { class: 'grid2' },
        this.toggle('LAVA', () => g.isLava(e), (v) => g.devLava(e.id, v)),
        this.toggle('FROZEN', () => g.frozen.has(e.id), () => this.toggleFreeze(e))),
      // a stick on its left forearm (MOD / FIRE STICK): what a player's grab does - into the right fist and back
      BY_ID[e.cos?.hold]?.dock === 'forearm' && e.avatar && e.mover &&
        h('div', { class: 'grid2' }, this.toggle('STICK IN HAND', () => !!e.mover?.stickHeld, (v) => {
          if (e.mover) e.mover.stickHeld = v; // goes out in its state like a player's grip (js/game.js writeMover)
          e.avatar.setStickHeld(v);
        }, 'Takes the stick off its forearm into the right fist, like a player gripping it')),
      h('div', { class: 'grid3' },
        this.btn('FOLLOW', () => {
          this.setMode('follow');
          this.togglePanel(false);
        }, '', 'Orbit camera around it (F)'),
        this.btn('POV', () => {
          this.setMode('pov');
          this.togglePanel(false);
        }, '', 'See through its eyes'),
        this.btn('GO TO', () => this.goTo(e)),
        this.btn('BRING HERE', () => this.bringHere(e)),
        this.btn('FLING', () => this.fling(e)),
        this.btn('RANDOM FIT', () => {
          e.cos = randomOutfit();
          e.avatar?.setCosmetics(e.cos);
          this.refreshInspector();
        }),
        d && this.btn('DUPLICATE', () => {
          const p = e.mover.pos.clone().add(_v.set(Math.cos(d.yaw) * 0.9, 0, -Math.sin(d.yaw) * 0.9));
          const c = g.addDummy({ name: e.name, color: e.color, cos: e.cos, behavior: d.behavior, pose: d.pose, pos: p, yaw: d.yaw, inGame: d.inGame, look: d.look });
          if (g.isLava(e)) g.devLava(c.id, true);
        }),
        this.btn('DELETE', () => this.remove(e), 'danger')),
    );
    return out;
  }

  // GAME -------------------------------------------------------------------
  tab_game() {
    const { game: g, S, termApi } = this.ctx;
    const status = h('div', { class: 'readout' });
    this.syncers.push(() => (status.textContent = this.roundText()));
    const players = () => g.players();
    return [
      this.sec('ROUND',
        this.seg(MODES.map((m) => [m, MODE_LABEL[m]]), () => g.mode, (m) => g.setMode(m)),
        status,
        h('div', { class: 'grid2' },
          this.btn('NEW ROUND', () => g.newRound()),
          this.btn('END ROUND', () => g.endRound() || this.feed('No round running')),
          this.btn('RANDOM LAVA', () => {
            const ps = players().filter((p) => !g.isLava(p));
            if (ps.length) g.devLava(ps[Math.floor(Math.random() * ps.length)].id, true);
          }),
          this.btn('EVERYONE LAVA', () => players().forEach((p) => g.devLava(p.id, true))),
          this.btn('CLEAR LAVA', () => {
            for (const e of g.ents.values()) e.lavaLook = false;
            g.tagged.clear();
            g.version++;
          }, 'span2'))),
      this.sec('BOTS',
        this.slider('BOTS', 0, g.maxBots, 1, () => g.botCount, (v) => g.setBots(v)),
        this.slider('BOT SPEED', 0.25, 2.5, 0.05, () => g.botSpeed, (v) => (g.botSpeed = v), (v) => '×' + v.toFixed(2)),
        this.toggle('BOTS SEE ME', () => !g.ghost, (v) => g.setGhost(!v), 'You (the camera) count as a player: bots chase or run from you and can tag you'),
        this.hint('Bots only play near the forest play area (WORLD > FOREST). Dummies set to PLAY stay near where they were spawned.')),
      this.sec('TIME',
        h('div', { class: 'grid2' },
          this.toggle('PAUSE (K)', () => this.paused, (v) => this.setPaused(v)),
          this.btn('STEP ONE FRAME (.)', () => this.stepFrame())),
        this.slider('SPEED', 0.1, 4, 0.05, () => this.timeScale, (v) => (this.timeScale = v), (v) => '×' + v.toFixed(2)),
        this.row(this.btn('×0.25', () => (this.timeScale = 0.25)), this.btn('×0.5', () => (this.timeScale = 0.5)), this.btn('×1', () => (this.timeScale = 1)), this.btn('×2', () => (this.timeScale = 2)), this.btn('×4', () => (this.timeScale = 4)))),
      this.sec('PHYSICS',
        this.slider('GRAVITY', 0.1, 2, 0.05, () => this.gravity, (v) => (this.gravity = v), (v) => '×' + v.toFixed(2)),
        this.hint('For bots and dummies (normal is 8.8 m/s², a bit floatier than Earth).')),
      this.sec('YOUR SAVE ON THIS PC',
        this.hint("Same switches as the stump computer's DEV menu. They're saved in this browser only (PC VR from this PC), not on the Quest."),
        h('div', { class: 'grid2' },
          this.seg([['none', 'NO TIER'], ['mod', 'MOD'], ['dev', 'DEV'], ['owner', 'OWNER']], () => termApi.tier() || 'none', (v) => (v === 'none' ? termApi.dev.lock() : this.ctx.unlockDev(v))),
          this.toggle('STAFF COSMETICS', () => termApi.dev.unlockAll(), (v) => termApi.dev.setUnlockAll(v), 'Shows the GT staff items in the stump wardrobe (needs DEV)'))),
    ];
  }

  // WORLD ------------------------------------------------------------------
  // the REAL GT MAPS section: pick a map, see it as saved or with everything switched on
  realSection() {
    const r = this.real;
    const pick = h('select', {}, h('option', { value: '' }, 'loading the list...'));
    r.list().then((maps) => {
      pick.replaceChildren(...(maps.length ? maps.map((m) => h('option', { value: m.name }, `${m.label || m.name}  (${m.mb} MB / everything ${m.allMb} MB)`)) : [h('option', { value: '' }, 'none converted yet')]));
      if (r.name) pick.value = r.name;
    });
    return this.sec('REAL GT MAPS (FROM YOUR GAME FILES)',
      pick,
      h('div', { class: 'grid2' },
        this.btn('AS SAVED', () => pick.value && this.showReal(pick.value, false), '', 'What the game file has switched on'),
        this.btn('EVERYTHING', () => pick.value && this.showReal(pick.value, true), '', 'Also the store departments, zones and seasonal sets GT switches on while you play')),
      r.current && h('div', { class: 'grid2' },
        this.toggle('FLAT LIGHT', () => r.flat, (v) => {
          r.flat = v;
          r.applyLook();
        }, 'On: textures as they are (GT bakes its lighting in). Off: lit by this sky'),
        this.btn('BACK TO NOS MONKE', () => this.backFromReal())),
      this.hint(r.current ? `Showing ${r.name}${r.all ? ' (everything)' : ''}. Fly with WASD; it's GT's real map, ripped from your copy of the game.` : "GT's own maps, converted from your game install. Big maps take a few seconds to load."));
  }
  tab_world() {
    const map = this.ctx.map;
    const viewsKey = 'sim.views.' + map.id;
    const views = store.get(viewsKey, []);
    const cam = this.ctx.camera;
    const fogRow = this.slider('FOG DISTANCE', 0.3, 4, 0.05, () => this.fogScale, (v) => {
      this.fogScale = v;
      this.setSky(this.sky);
    }, (v) => '×' + v.toFixed(2));
    return [
      this.realSection(),
      this.sec('TELEPORT',
        h('div', { class: 'grid2' }, this.places().map((p) => this.btn(p.name, () => this.viewFrom(p.pos, p.look)))),
        views.length > 0 && h('div', { class: 'lbl' }, 'SAVED VIEWS'),
        views.length > 0 && h('div', { class: 'grid2' }, views.map((v, i) => h('div', { class: 'view' },
          this.btn(v.name, () => {
            this.setMode('free');
            this.cam.pos.fromArray(v.pos);
            this.cam.yaw = v.yaw;
            this.cam.pitch = v.pitch;
          }),
          h('button', { class: 'mini x', title: 'Forget this view', onclick: () => {
            views.splice(i, 1);
            store.set(viewsKey, views);
            this.showTab('world');
          } }, '✕')))),
        this.btn('SAVE THIS VIEW', () => {
          _e.setFromQuaternion(cam.quaternion, 'YXZ');
          views.push({ name: 'VIEW ' + (views.length + 1), pos: cam.position.toArray(), yaw: _e.y, pitch: _e.x });
          store.set(viewsKey, views);
          this.showTab('world');
        }, 'wide')),
      map.dayNight && this.sec("GT'S TIME OF DAY",
        this.seg([['live', 'LIVE'], ...[['0', 'NIGHT'], ['1', 'SUNRISE'], ['3', '10AM'], ['4', 'NOON'], ['5', '3PM'], ['6', 'SUNSET']]], () => (map.dayNight.override ? String(map.dayNight.override.index) : 'live'), (v) => {
          map.dayNight.override = v === 'live' ? null : { index: +v, lerp: 0 };
          this.showTab('world');
        }),
        this.seg([['live', 'GT WEATHER'], ['1', 'RAIN'], ['0', 'CLEAR']], () => (map.dayNight.weather == null ? 'live' : String(map.dayNight.weather)), (v) => {
          map.dayNight.weather = v === 'live' ? null : +v;
          this.showTab('world');
        }),
        this.hint(`LIVE: GT's own clock (a 7.5 hour cycle on world time, the same for everyone) and its seeded rain. Now: ${map.dayNight.state.name || '...'}${map.dayNight.state.rainFrom ? ', raining' : ''}`)),
      !map.dayNight && this.sec('SKY',
        this.seg([['day', 'DAY'], ['sunset', 'SUNSET'], ['night', 'NIGHT'], ['overcast', 'OVERCAST']], () => this.sky, (v) => this.setSky(v)),
        this.toggle('FOG', () => this.fog, (v) => {
          this.fog = v;
          this.setSky(this.sky);
        }),
        fogRow,
        this.slider('SUN', 0, 3, 0.05, () => this.sunK, (v) => {
          this.sunK = v;
          this.setSky(this.sky);
        }, (v) => '×' + v.toFixed(2)),
        this.slider('AMBIENT', 0, 3, 0.05, () => this.ambK, (v) => {
          this.ambK = v;
          this.setSky(this.sky);
        }, (v) => '×' + v.toFixed(2))),
      this.sec('MAP',
        h('div', { class: 'grid2' },
          this.toggle('DRAW EVERYTHING', () => this.drawAll, (v) => (this.drawAll = v), 'Normally City only draws from its tunnel, and the forest hides inside City - like for a player'),
          this.leafMeshes.length > 0 && this.toggle('LEAVES', () => this.leaves, (v) => {
            this.leaves = v;
            for (const m of this.leafMeshes) m.visible = v;
          }),
          this.toggle('WIREFRAME', () => this.wire, (v) => this.setWire(v))),
        h('div', { class: 'lbl' }, 'COLLISION (WHAT HANDS AND BOTS BUMP INTO)'),
        this.seg([['off', 'OFF'], ['solid', 'SOLID'], ['wire', 'WIRE']], () => this.coll, (v) => this.setCollision(v)),
        h('div', { class: 'legend' }, SURF.map((s) => h('span', {}, h('i', { style: `background:${hexToCss(SURF_COLORS[s])}` }), s.toUpperCase())))),
    ];
  }

  // CAMERA -----------------------------------------------------------------
  tab_camera() {
    const c = this.cam;
    return [
      this.sec('FLYING',
        this.slider('SPEED', 0, 1, 0.005, () => Math.log(c.speed / 0.5) / Math.log(160), (v) => {
          c.speed = 0.5 * Math.pow(160, v);
          store.set('sim.speed', c.speed);
        }, () => fixed(c.speed) + ' m/s'),
        this.slider('MOUSE', 0.2, 3, 0.05, () => c.sensK, (v) => {
          c.sensK = v;
          store.set('sim.sens', v);
        }, (v) => '×' + v.toFixed(2)),
        this.slider('FOV', 30, 115, 1, () => c.fov, (v) => {
          c.fov = v;
          store.set('sim.fov', v);
        }, (v) => v + '°'),
        h('div', { class: 'grid2' },
          this.toggle('NOCLIP (N)', () => c.noclip, (v) => (c.noclip = v), 'Off: the camera bumps into the map like a head would'),
          this.toggle('SMOOTH', () => c.smooth, (v) => (c.smooth = v), 'Glide to a stop instead of stopping dead'))),
      this.sec('VIEW',
        this.seg([['free', 'FREE'], ['follow', 'FOLLOW'], ['pov', 'POV']], () => c.mode, (v) => this.setMode(v)),
        this.hint('FOLLOW orbits the selected monke (mouse turns around it, wheel zooms). POV sees through its eyes. F cycles them; moving flies off.'),
        h('div', { class: 'grid2' },
          this.toggle('AUTO ORBIT', () => c.autoOrbit, (v) => {
            c.autoOrbit = v;
            if (v && c.mode !== 'follow') this.setMode('follow');
          }),
          this.btn('TOP VIEW', () => {
            this.setMode('free');
            c.pos.y += 25;
            c.pitch = -Math.PI / 2 + 0.01;
          }),
          this.btn('LEVEL THE VIEW', () => {
            this.setMode('free');
            c.pitch = 0;
          }),
          this.btn('START VIEW (R)', () => this.startView()))),
      this.sec('PHOTO',
        h('div', { class: 'grid2' },
          this.btn('TAKE PHOTO (O)', () => this.photo()),
          this.toggle('HIDE HUD (H)', () => this.hudHidden, (v) => this.setHud(!v))),
        this.hint("Photos are the 3D view only (no HUD) and save to monkegame/photos/ while server.js is serving the game.")),
    ];
  }

  // DEBUG ------------------------------------------------------------------
  tab_debug() {
    const d = this.dbg;
    const set = (k) => (v) => {
      d[k] = v;
      store.set('sim.debug', d);
    };
    const stats = h('pre', { class: 'stats' });
    this.syncers.push(() => (stats.textContent = this.statsText()));
    const keyRows = [...this.keysEl.children].map((s) => s.cloneNode(true));
    return [
      this.sec('SHOW',
        h('div', { class: 'grid2' },
          this.toggle('TAG HITBOXES', () => d.hitboxes, set('hitboxes'), 'The spheres the game uses to decide a tag (head, body, hands)'),
          this.toggle('BOT BRAINS', () => d.brains, set('brains'), 'Red = chasing, blue = running away, green = following you, grey = walking to a spot'),
          this.toggle('PLAY AREAS', () => d.areas, set('areas'), 'Where bots (mint) and wandering / playing dummies (yellow) stay'),
          this.toggle('HAND CONTACTS', () => d.contacts, set('contacts'), 'Yellow dots where hands are on a surface'),
          this.toggle('BUTTONS', () => d.buttons, set('buttons'), 'Outlines of everything you can press'),
          this.toggle('NAME TAGS', () => Gorilla.showNames, (v) => (Gorilla.showNames = v)),
          this.toggle('STATS ON HUD', () => d.stats, set('stats')))),
      this.sec('NUMBERS', stats,
        h('div', { class: 'grid2' },
          this.btn('COPY POSITION', () => {
            const p = this.ctx.camera.position;
            navigator.clipboard?.writeText(`${fixed(p.x, 2)}, ${fixed(p.y, 2)}, ${fixed(p.z, 2)}`).then(() => this.feed('Position copied'), () => this.feed('Clipboard blocked'));
          }),
          this.btn('LOG GAME STATE', () => {
            console.log('[sim] game', this.ctx.game, 'players', this.ctx.game.list());
            this.feed('Logged to the console (F12)');
          }))),
      this.sec('KEYS', h('div', { class: 'keylist' }, keyRows)),
    ];
  }
}
