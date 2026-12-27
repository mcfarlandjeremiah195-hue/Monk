// NOS MODS: a mod board on the stump's wall where the hallway to City starts, just above its little step - an RGB
// board with a button for every mod and its name (and controls) next to it; poke one to switch it on or off. The
// movement mods change what GorillaLocomotion does (js/locomotion.js) for you only: longer arms, flying, platforms,
// noclip... Red ones are "illegal" (they'd get you punished in GT): the board says to use them in private lobbies only.
import * as THREE from 'three';
import { FONT, UP, roundRect } from './util.js';
import { GRAVITY } from './locomotion.js';
import { audio } from './audio.js';

// id, name, illegal, controls, group (one on at a time)
const MODS = [
  ['steamArms', 'STEAM LONG ARMS', 0, 'WORLD SCALE 1.1X', 'arms'],
  ['longArms', 'LONG ARMS', 0, 'BIGGER MONKE 1.3X', 'arms'],
  ['bigMonke', 'BIG MONKE', 0, '2X SIZE', 'arms'],
  ['smallMonke', 'SMALL MONKE', 0, 'HALF SIZE', 'arms'],
  ['platforms', 'PLATFORMS', 1, 'HOLD GRIP'],
  ['fly', 'FLY', 1, 'HOLD RIGHT A'],
  ['noclip', 'NOCLIP FLY', 1, 'HOLD RIGHT B'],
  ['stickFly', 'JOYSTICK FLY', 1, 'LEFT STICK'],
  ['iron', 'IRON MONKE', 1, 'HOLD GRIPS'],
  ['speed', 'SPEED BOOST', 1, '', 'speed'],
  ['superSpeed', 'SUPER SPEED', 1, '', 'speed'],
  ['lowGrav', 'LOW GRAVITY', 1, '', 'grav'],
  ['zeroGrav', 'ZERO GRAVITY', 1, '', 'grav'],
  ['highGrav', 'HIGH GRAVITY', 0, '', 'grav'],
  ['spider', 'SPIDER MONKE', 1, 'WALLS ARE FLOORS'],
  ['tpGun', 'TELEPORT GUN', 1, 'RIGHT TRIGGER'],
  ['checkpoint', 'CHECKPOINT', 1, 'LEFT X SET, Y GO'],
  ['hover', 'HOVER', 1, 'HOLD LEFT TRIGGER'],
  ['noSlip', 'NO SLIP', 1, '', 'slide'],
  ['ice', 'ICE MONKE', 0, '', 'slide'],
  ['esp', 'ESP', 1, 'MONKES THROUGH WALLS'],
  ['tracers', 'TRACERS', 1, ''],
  ['rainbow', 'RAINBOW MONKE', 0, ''],
  ['trails', 'HAND TRAILS', 0, ''],
  ['day', 'ALWAYS DAY', 0, '', 'time'],
  ['night', 'ALWAYS NIGHT', 0, '', 'time'],
  ['noRain', 'NO RAIN', 0, ''],
  ['allOff', 'ALL OFF', 0, 'TURNS EVERY MOD OFF'],
].map(([id, name, illegal, how, group]) => ({ id, name, illegal: !!illegal, how, group: group || null }));

const COLS = 3, ROWS = 10;
const PX = 1400; // canvas pixels across
// where it goes on the real GT map: the wall at the start of the stump's hallway to City (up its little step), left of
// GT's arrow sign - the wall's own plane (fitted to its collision: it leans out at the top), the board 5 cm off it
const SPOT = { at: new THREE.Vector3(62.715, 12.58, -82.68), normal: new THREE.Vector3(0.9833, -0.1442, -0.1114), w: 1.35, h: 0.85, off: 0.05 };
const FLY_SPEED = 15, STICK_SPEED = 10, IRON_PUSH = 22, TRAIL_N = 40;

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _d = new THREE.Vector3();
const FWD = new THREE.Vector3(0, 0, -1), RIGHT = new THREE.Vector3(1, 0, 0);
const hit = () => ({ pos: new THREE.Vector3(), normal: new THREE.Vector3(), t: 0, dist: 0, surf: 0 });
// no collision at all (NOCLIP FLY)
const NOCLIP = {
  castSphere: () => false,
  closest: () => false,
  slideMove: (pos, spheres, move) => (pos.add(move), false),
  depenetrate: (p, r, out) => out.set(0, 0, 0),
  ray: () => Infinity,
};

export class Mods {
  // api: { baseGravity(), setColor(hex | null: your own again), map(), game, haptic(hand, strength, ms) }
  constructor(scene, api) {
    this.scene = scene;
    this.api = api;
    this.on = {};
    this.root = new THREE.Group();
    this.root.name = 'mods';
    scene.add(this.root);
    this.t = 0;
    this.inside = [null, null];
    this.cool = 0;
    this.was = { grip: [false, false], trig: [false, false], x: false, y: false };
    this.plat = [null, null]; // a platform under each hand (a physics box + its mesh)
    this.spiderN = UP.clone();
    this.spiderT = 0;
    this.near = { point: new THREE.Vector3(), normal: new THREE.Vector3(), dist: 0, surf: 0 }; // (PhysicsWorld.closest's)
    this.check = null; // CHECKPOINT: { head, yaw }
    this.tpHit = hit();
    this.tpOk = false;
    this.board = null;
    this.makeVisuals();
  }

  // ---------------------------------------------------------------- the board
  // only on the real GT map (its wall); place: { at (on the wall), normal (out of it), w, h (metres), off } (else SPOT)
  addBoard(place = SPOT) {
    const n = place.normal.clone().normalize(), right = new THREE.Vector3().crossVectors(UP, n).normalize(), up = new THREE.Vector3().crossVectors(n, right);
    const center = place.at.clone().addScaledVector(n, place.off);
    const W = PX, H = Math.round((PX * place.h) / place.w);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    // the RGB: wherever the canvas is see-through (the frame, the title, the buttons that are on), a rainbow runs
    const mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, t: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `uniform sampler2D map; uniform float t; varying vec2 vUv;
        vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
        void main() {
          vec4 c = texture2D(map, vUv);
          gl_FragColor = vec4(mix(hue(fract(vUv.x * 0.7 - vUv.y * 0.35 - t * 0.15)), c.rgb, c.a), 1.0);
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(place.w, place.h), mat);
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, n));
    mesh.position.copy(center);
    this.root.add(mesh);
    this.board = { mesh, mat, canvas, ctx: canvas.getContext('2d'), tex, W, H, hits: [], plane: { center, normal: n, right, up, w: place.w, h: place.h } };
    this.draw();
  }
  draw() {
    const b = this.board;
    if (!b) return;
    const g = b.ctx, W = b.W, H = b.H, F = W * 0.022; // F: the frame's width
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#0b0d14';
    roundRect(g, F, F, W - 2 * F, H - 2 * F, F);
    g.fill();
    // title, cut out of the panel (the rainbow shows through it)
    g.save();
    g.globalCompositeOperation = 'destination-out';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `700 ${Math.round(H * 0.085)}px ${FONT}`;
    g.fillText('NOS MODS', W / 2, H * 0.09);
    g.restore();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffd34d';
    const warn = '⚠ RED MODS ARE ILLEGAL (PLATFORMS, FLY...): ONLY USE THEM IN PRIVATE LOBBIES TO AVOID PUNISHMENTS ⚠';
    let wf = H * 0.032;
    g.font = `700 ${Math.round(wf)}px ${FONT}`;
    if (g.measureText(warn).width > W - 6 * F) g.font = `700 ${Math.round((wf *= (W - 6 * F) / g.measureText(warn).width))}px ${FONT}`;
    g.fillText(warn, W / 2, H * 0.165);
    // the buttons: a square, the name and its controls beside it
    b.hits = [];
    const top = H * 0.205, cw = (W - 4 * F) / COLS, rh = (H - top - 2.2 * F) / ROWS, sq = rh * 0.62;
    MODS.forEach((m, k) => {
      const col = Math.floor(k / ROWS), row = k % ROWS;
      const x = 2 * F + col * cw, y = top + row * rh, on = !!this.on[m.id];
      const bx = x + rh * 0.12, by = y + (rh - sq) / 2;
      roundRect(g, bx, by, sq, sq, sq * 0.2);
      if (on) {
        g.save();
        g.globalCompositeOperation = 'destination-out';
        g.fill();
        g.restore();
      } else {
        g.fillStyle = '#2a2f3d';
        g.fill();
      }
      g.lineWidth = sq * 0.08;
      g.strokeStyle = on ? '#ffffff' : '#6c7590';
      g.stroke();
      g.textAlign = 'left';
      g.fillStyle = m.id === 'allOff' ? '#9ff2c8' : m.illegal ? '#ff5f5f' : '#ffffff';
      const tx = bx + sq + rh * 0.22, tw = cw - (tx - x) - rh * 0.1;
      let fs = rh * (m.how ? 0.4 : 0.46);
      g.font = `700 ${Math.round(fs)}px ${FONT}`;
      if (g.measureText(m.name).width > tw) g.font = `700 ${Math.round((fs *= tw / g.measureText(m.name).width))}px ${FONT}`;
      g.fillText(m.name, tx, y + rh * (m.how ? 0.38 : 0.52));
      if (m.how) {
        g.fillStyle = '#8f9ab4';
        g.font = `600 ${Math.round(rh * 0.26)}px ${FONT}`;
        g.fillText(m.how, tx, y + rh * 0.76);
      }
      b.hits.push({ id: m.id, x, y, w: cw, h: rh });
    });
    b.tex.needsUpdate = true;
  }

  // poke a button with a fingertip (like the leaderboards)
  poke(fingers, dt = 0) {
    const b = this.board;
    this.cool -= dt;
    if (!b) return;
    const pl = b.plane;
    for (let h = 0; h < fingers.length; h++) {
      const p = fingers[h];
      let hitId = null;
      if (p) {
        _d.subVectors(p, pl.center);
        const z = _d.dot(pl.normal);
        if (z > -0.03 && z < 0.045) {
          const px = (_d.dot(pl.right) / pl.w + 0.5) * b.W, py = (0.5 - _d.dot(pl.up) / pl.h) * b.H;
          hitId = b.hits.find((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h)?.id || null;
        }
      }
      if (hitId && hitId !== this.inside[h] && this.cool <= 0) {
        this.cool = 0.25;
        this.press(hitId);
        this.api.haptic?.(h, 0.35, 25);
      }
      this.inside[h] = hitId;
    }
  }
  // the board's button under a ray (the PC sim's PRESS tool): { dist, label, act } or null
  click(ray, maxDist = 3) {
    const b = this.board;
    if (!b) return null;
    const pl = b.plane, den = ray.direction.dot(pl.normal);
    if (Math.abs(den) < 1e-4) return null;
    const t = _v.subVectors(pl.center, ray.origin).dot(pl.normal) / den;
    if (t < 0 || t > maxDist) return null;
    _w.copy(ray.origin).addScaledVector(ray.direction, t).sub(pl.center);
    const px = (_w.dot(pl.right) / pl.w + 0.5) * b.W, py = (0.5 - _w.dot(pl.up) / pl.h) * b.H;
    const r = b.hits.find((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h);
    return r ? { dist: t, label: 'MOD ' + MODS.find((m) => m.id === r.id).name, act: () => this.press(r.id) } : null;
  }
  press(id) {
    audio.key();
    if (id === 'allOff') {
      for (const k of Object.keys(this.on)) this.set(k, false);
    } else {
      const m = MODS.find((x) => x.id === id);
      const on = !this.on[id];
      if (on && m.group) for (const o of MODS) if (o.group === m.group && o.id !== id) this.set(o.id, false);
      this.set(id, on);
    }
    this.draw();
  }
  set(id, on) {
    if (!!this.on[id] === on) return;
    this.on[id] = on;
    const map = this.api.map();
    // the ones that change something once
    if (id === 'day' || id === 'night') {
      if (map?.dayNight) map.dayNight.override = on ? { index: id === 'day' ? 4 : 0, lerp: 0 } : null;
    } else if (id === 'noRain') {
      if (map?.dayNight) map.dayNight.weather = on ? 0 : null;
    } else if (id === 'rainbow' && !on) this.api.setColor(null);
    else if (id === 'checkpoint' && !on) {
      this.check = null;
      this.vis.check.visible = false;
    } else if (id === 'platforms' && !on) for (let i = 0; i < 2; i++) this.dropPlatform(i);
  }
  isOn(id) {
    return !!this.on[id];
  }
  // LONG ARMS: you're this much bigger (js/main.js me.setSize), the world scaled round you
  get armScale() {
    return this.on.bigMonke ? 2 : this.on.smallMonke ? 0.5 : this.on.longArms ? 1.3 : 1;
  }
  // STEAM LONG ARMS: SteamVR's world scale (js/main.js me.setSize -> loco.setTrack, the rig): your real moves count
  // this much more and your eyes are that much further apart, so the world looks a little smaller and your hands stay
  // right where your real ones are - your gorilla, its hitboxes and its speeds stay the same size
  get worldScale() {
    return this.on.steamArms ? 1.1 : 1;
  }

  // ---------------------------------------------------------------- what they do
  // Before GorillaLocomotion's step, every VR frame. c: { loco, pads [left, right gamepad], headDir, headRight,
  // handQ [left, right world aim rotations], phys (this zone's), solids (where boxes go), dt }
  preStep(dt, c) {
    const L = c.loco, p = L.p, on = this.on;
    const btn = (i, k) => !!c.pads[i]?.buttons?.[k]?.pressed;
    const val = (i, k) => c.pads[i]?.buttons?.[k]?.value || 0;
    let gScale = on.zeroGrav ? 0 : on.lowGrav ? 0.35 : on.highGrav ? 2 : 1;

    // speed: GT's jump multiplier and top speed (on top of the game's own, which changes with your role)
    const sp = on.superSpeed ? [1.5, 2.2] : on.speed ? [1.25, 1.45] : [1, 1];
    L.mods.jumpMul = sp[0];
    L.mods.maxJump = sp[1];
    // every surface slippery, or none
    L.slide = on.ice ? 0.995 : on.noSlip ? 0 : null;

    // flying: where you look
    let through = false;
    if ((on.fly && btn(1, 4)) || (on.noclip && btn(1, 5))) {
      L.vel.copy(c.headDir).multiplyScalar(FLY_SPEED);
      gScale = 0;
      through = on.noclip && btn(1, 5);
    }
    if (on.stickFly) {
      const ax = c.pads[0]?.axes || [], sx = ax[2] || 0, sy = ax[3] || 0;
      gScale = 0;
      if (Math.hypot(sx, sy) > 0.15) L.vel.copy(c.headDir).multiplyScalar(-sy * STICK_SPEED).addScaledVector(c.headRight, sx * STICK_SPEED);
      else L.vel.multiplyScalar(Math.max(0, 1 - 4 * dt));
    }
    if (on.hover && val(0, 0) > 0.5) {
      L.vel.set(0, 0, 0);
      gScale = 0;
    }
    // iron monke: jets out of your palms (the right palm faces the controller's -X, the left's +X)
    if (on.iron)
      for (let i = 0; i < 2; i++) {
        const gr = val(i, 1);
        if (gr > 0.3) L.vel.addScaledVector(_v.copy(RIGHT).multiplyScalar(i ? 1 : -1).applyQuaternion(c.handQ[i]), IRON_PUSH * gr * dt);
      }
    // spider monke: down is into the last surface your hands touched
    if (on.spider) {
      for (let i = 0; i < 2; i++)
        if (L.touching[i]) {
          if (c.phys.closest?.(L.lastHand[i], 0.25, this.near)) {
            this.spiderN.copy(this.near.normal);
            this.spiderT = 1.5;
          }
        }
      this.spiderT -= dt;
      if (this.spiderT <= 0) this.spiderN.copy(UP);
      if (gScale) L.vel.addScaledVector(this.spiderN, -this.api.baseGravity() * gScale * dt);
      gScale = 0;
    }
    p.g = this.api.baseGravity() * gScale;
    L.phys = through ? NOCLIP : c.phys;

    // platforms: hold grip and one appears under that hand, where it is; let go and it's gone
    for (let i = 0; i < 2; i++) {
      const grip = val(i, 1) > 0.5;
      if (on.platforms && grip && !this.was.grip[i]) this.placePlatform(i, L.lastHand[i], L.p.handR * L.scale, c.solids, L.yaw);
      if (!grip && this.was.grip[i]) this.dropPlatform(i);
      this.was.grip[i] = grip;
    }
    // teleport gun: aim with your right hand, let go of the trigger to go there
    if (on.tpGun) {
      const tr = val(1, 0) > 0.6;
      _v.copy(FWD).applyQuaternion(c.handQ[1]);
      this.tpOk = tr && c.phys.ray?.(L.lastHand[1], _v, 80, this.tpHit) < Infinity;
      this.aimFrom = L.lastHand[1];
      if (!tr && this.was.trig[1] && this.tpLast) this.teleport(L, this.tpLast);
      this.tpLast = this.tpOk ? { pos: this.tpHit.pos.clone(), normal: this.tpHit.normal.clone() } : tr ? this.tpLast : null;
      this.was.trig[1] = tr;
    } else this.tpOk = false;
    // checkpoint: left X saves where you are, left Y takes you back
    if (on.checkpoint) {
      const x = btn(0, 4), y = btn(0, 5);
      if (x && !this.was.x) {
        L.headWorld(_v);
        this.check = { head: _v.clone(), yaw: L.yaw };
        this.vis.check.position.copy(_v);
        this.vis.check.visible = true;
        this.api.haptic?.(0, 0.6, 60);
      }
      if (y && !this.was.y && this.check) L.reset(this.check.head, this.check.yaw);
      this.was.x = x;
      this.was.y = y;
    }
  }
  teleport(L, t) {
    _v.copy(t.pos).addScaledVector(t.normal, 0.45);
    if (t.normal.y > 0.5) _v.y += 1.0; // (standing on a floor: your head goes above it)
    L.reset(_v, L.yaw);
    this.api.haptic?.(1, 0.8, 80);
  }
  placePlatform(i, hand, r, solids, yaw) {
    const c = _v.copy(hand).addScaledVector(UP, -(r + 0.017));
    const ax = [new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw)), UP.clone(), new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw))];
    let pl = this.plat[i];
    if (!pl || pl.solids !== solids) {
      if (pl) pl.box.on = false;
      pl = this.plat[i] = { solids, box: solids.addBlocker(c, ax, [0.15, 0.012, 0.15], 0), mesh: this.vis.plat[i] };
    }
    pl.box.c.copy(c);
    pl.box.ax.forEach((a, k) => a.copy(ax[k]));
    pl.box.on = true;
    pl.mesh.position.copy(c);
    pl.mesh.rotation.set(0, yaw, 0);
    pl.mesh.visible = true;
  }
  dropPlatform(i) {
    const pl = this.plat[i];
    if (!pl) return;
    pl.box.on = false;
    pl.mesh.visible = false;
  }

  // ---------------------------------------------------------------- what you see (every frame, VR or not)
  makeVisuals() {
    const rgb = () => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
    const plat = [0, 1].map(() => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.024, 0.3), rgb());
      m.visible = false;
      this.root.add(m);
      return m;
    });
    const check = new THREE.Mesh(new THREE.SphereGeometry(0.08, 16, 12), new THREE.MeshBasicMaterial({ color: 0x7dffb6, transparent: true, opacity: 0.8 }));
    check.visible = false;
    const tpDot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 12), new THREE.MeshBasicMaterial({ color: 0xb06bff, transparent: true, opacity: 0.85, depthTest: false }));
    tpDot.renderOrder = 10;
    tpDot.visible = false;
    const line = (n) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      return g;
    };
    const tpLine = new THREE.Line(line(2), new THREE.LineBasicMaterial({ color: 0xb06bff, depthTest: false }));
    tpLine.renderOrder = 10;
    tpLine.frustumCulled = false;
    tpLine.visible = false;
    const tracers = new THREE.LineSegments(line(64), new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }));
    tracers.renderOrder = 10;
    tracers.frustumCulled = false;
    tracers.visible = false;
    const trails = [0, 1].map(() => {
      const l = new THREE.Line(line(TRAIL_N), new THREE.LineBasicMaterial({ vertexColors: true }));
      l.frustumCulled = false;
      l.visible = false;
      l.userData.n = 0;
      return l;
    });
    this.root.add(check, tpDot, tpLine, tracers, ...trails);
    this.vis = { plat, check, tpDot, tpLine, tracers, trails, esp: new Map() };
  }
  // c: { hands [left, right world positions] (null: not in VR), self (your game id) }
  update(dt, c) {
    this.t += dt;
    if (this.board) this.board.mat.uniforms.t.value = this.t;
    const on = this.on, V = this.vis, game = this.api.game;
    const col = new THREE.Color().setHSL((this.t * 0.25) % 1, 1, 0.55);
    for (const m of V.plat) m.material.color.copy(col);
    // teleport gun's aim
    V.tpDot.visible = V.tpLine.visible = !!(on.tpGun && this.tpOk);
    if (V.tpDot.visible) {
      V.tpDot.position.copy(this.tpHit.pos);
      const a = V.tpLine.geometry.attributes.position;
      a.setXYZ(0, this.aimFrom.x, this.aimFrom.y, this.aimFrom.z);
      a.setXYZ(1, this.tpHit.pos.x, this.tpHit.pos.y, this.tpHit.pos.z);
      a.needsUpdate = true;
    }
    // rainbow monke: your colour goes round (everyone sees it)
    if (on.rainbow) {
      this.rainT = (this.rainT || 0) - dt;
      if (this.rainT <= 0) {
        this.rainT = 0.3;
        this.api.setColor(col.getHex());
      }
    }
    // the other monkes: boxes you see through walls (ESP), lines from your hand (TRACERS)
    const others = [];
    if (on.esp || on.tracers)
      for (const e of game.ents.values()) {
        if (e.id === c.self || !e.avatar?.bones?.Head) continue;
        others.push({ e, head: e.avatar.bones.Head.getWorldPosition(new THREE.Vector3()), lava: game.tagged?.has(e.id) });
      }
    const seen = new Set();
    if (on.esp)
      for (const o of others) {
        let box = V.esp.get(o.e.id);
        if (!box) {
          box = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.9, 0.55), new THREE.MeshBasicMaterial({ wireframe: true, depthTest: false, transparent: true }));
          box.renderOrder = 10;
          this.root.add(box);
          V.esp.set(o.e.id, box);
        }
        box.position.copy(o.head).y -= 0.3;
        box.material.color.set(o.lava ? 0xff5a1f : o.e.color ?? 0xffffff);
        box.visible = true;
        seen.add(o.e.id);
      }
    for (const [id, box] of V.esp)
      if (!seen.has(id)) {
        box.visible = false;
        if (!game.ents.has(id)) {
          this.root.remove(box);
          V.esp.delete(id);
        }
      }
    V.tracers.visible = !!(on.tracers && c.hands?.[1] && others.length);
    if (V.tracers.visible) {
      const a = V.tracers.geometry.attributes.position, cl = V.tracers.geometry.attributes.color, h = c.hands[1], tc = new THREE.Color();
      let k = 0;
      for (const o of others.slice(0, 32)) {
        tc.set(o.lava ? 0xff5a1f : o.e.color ?? 0xffffff);
        a.setXYZ(k, h.x, h.y, h.z);
        a.setXYZ(k + 1, o.head.x, o.head.y, o.head.z);
        cl.setXYZ(k, tc.r, tc.g, tc.b);
        cl.setXYZ(k + 1, tc.r, tc.g, tc.b);
        k += 2;
      }
      V.tracers.geometry.setDrawRange(0, k);
      a.needsUpdate = cl.needsUpdate = true;
    }
    // hand trails: a rainbow ribbon behind each hand
    V.trails.forEach((l, i) => {
      const h = c.hands?.[i];
      l.visible = !!(on.trails && h);
      if (!l.visible) return (l.userData.n = 0);
      const a = l.geometry.attributes.position, cl = l.geometry.attributes.color;
      for (let k = TRAIL_N - 1; k > 0; k--) {
        a.setXYZ(k, a.getX(k - 1), a.getY(k - 1), a.getZ(k - 1));
        cl.setXYZ(k, cl.getX(k - 1), cl.getY(k - 1), cl.getZ(k - 1));
      }
      a.setXYZ(0, h.x, h.y, h.z);
      cl.setXYZ(0, col.r, col.g, col.b);
      l.userData.n = Math.min(TRAIL_N, l.userData.n + 1);
      l.geometry.setDrawRange(0, l.userData.n);
      a.needsUpdate = cl.needsUpdate = true;
    });
  }
  dispose() {
    for (let i = 0; i < 2; i++) this.dropPlatform(i);
    this.scene.remove(this.root);
    if (this.board) {
      this.board.tex.dispose();
      this.board.mat.dispose();
    }
  }
}
