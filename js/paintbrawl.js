import * as THREE from 'three';
import { audio } from './audio.js';

// GT's Paintbrawl (GorillaPaintbrawlManager, PaintbrawlBalloons, Slingshot), with its values: two teams (orange and
// blue, shuffled each round), 3 balloons each over your head, a slingshot in your left hand. Pull its pouch back
// with your right hand (grip near the pouch), let go to fire a paintball: speed = spring x draw (capped), plus how
// you're moving. A hit on someone from the other team pops one of their balloons (then 3 s before they can lose
// another); once your balloons are gone your hits only slow people down (2 s grace between). A team wins when the
// other has no balloons left; 5 s later a 5 s countdown starts the next round. Needs 2 players.
// The host runs the rules; every client flies every paintball (the shooter's own client - or the host, for bots -
// says what it hit).

export const TEAMS = ['orange', 'blue'];
export const TEAM_COLORS = [0xff7a1a, 0x2f7bff];
const LIVES = 3, HIT_COOL = 3000, STUN_GRACE = 2000, SLOW_MS = 3000, COUNT = 5, END_WAIT = 5;
export const SPRING = 52, MAX_DRAW = 0.4, MIN_DRAW = 0.08; // (the slingshot prefab isn't in the rip: about GT's feel)
const G = 9.81, BALL_R = 0.04, LIFE = 20, MAX_SPLATS = 80;

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _s = new THREE.Vector3(), _q = new THREE.Quaternion();
const UP = new THREE.Vector3(0, 1, 0);

export class Paintbrawl {
  constructor(game) {
    this.game = game;
    this.team = new Map(); // id -> 0 orange / 1 blue
    this.lives = new Map(); // id -> balloons left
    this.hitAt = new Map(); // id -> ms of the last balloon lost
    this.stunAt = new Map();
    this.balls = [];
    this.splats = [];
    this.kits = new Map(); // id -> the slingshot + balloons drawn on that monke
    this.lastShot = new Map();
  }
  reset() {
    this.team.clear();
    this.lives.clear();
    this.hitAt.clear();
    this.stunAt.clear();
  }
  alive(id) {
    return (this.lives.get(id) || 0) > 0;
  }

  // ---------------------------------------------------------------- host
  // a new round: fresh teams (shuffled, even), everyone back to 3 balloons, then GT's 5 s countdown
  start(ps) {
    const g = this.game;
    this.reset();
    const ids = ps.map((p) => p.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(g.rng() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    ids.forEach((id, i) => {
      this.team.set(id, i % 2);
      this.lives.set(id, LIVES);
    });
    g.phase = 'count';
    g.timer = COUNT;
    g.version++;
    g.event({ t: 'ev', k: 'count' });
  }
  host(dt, now, ps) {
    const g = this.game;
    if (ps.length < 2) {
      if (g.phase !== 'wait') {
        g.phase = 'wait';
        this.reset();
        g.version++;
      }
      return;
    }
    if (g.phase === 'wait') return this.start(ps);
    // late joiners: on the smaller team, out until the next round (GT: no lives in its table yet)
    for (const p of ps)
      if (!this.team.has(p.id)) {
        let n0 = 0;
        for (const t of this.team.values()) n0 += t === 0 ? 1 : -1;
        this.team.set(p.id, n0 > 0 ? 1 : 0);
        this.lives.set(p.id, g.phase === 'play' ? 0 : LIVES);
        g.version++;
      }
    if (g.phase === 'count') {
      g.timer -= dt;
      for (const p of ps) this.lives.set(p.id, LIVES);
      if (g.timer <= 0) {
        g.phase = 'play';
        g.timer = 0;
        g.version++;
        g.event({ t: 'ev', k: 'start', it: [] });
      }
      return;
    }
    if (g.phase === 'end') {
      g.timer -= dt;
      if (g.timer <= 0) this.start(ps);
      return;
    }
    // a team with nobody left holding a balloon has lost
    const left = [0, 0];
    for (const p of ps) if (this.alive(p.id)) left[this.team.get(p.id)]++;
    if (left[0] === 0 || left[1] === 0) {
      const win = left[0] > 0 ? 0 : left[1] > 0 ? 1 : -1;
      g.phase = 'end';
      g.timer = END_WAIT;
      g.version++;
      g.event({ t: 'ev', k: 'end', s: 'paintbrawl', w: ps.filter((p) => this.team.get(p.id) === win).map((p) => p.id), team: win });
      return;
    }
    // the host's bots: aim, fire
    for (const e of ps) if (e.kind === 'bot' && e.mover && e.ai) this.botShoot(e, now, ps);
  }
  // someone fired (the host checks they're allowed and passes it to everyone)
  shoot(id, p, v, now) {
    const g = this.game;
    if (g.phase !== 'play' || !g.ents.has(id) || now - (this.lastShot.get(id) || 0) < 250) return;
    if (!Array.isArray(p) || !Array.isArray(v) || p.length !== 3 || v.length !== 3 || v.some((x) => !isFinite(x)) || Math.hypot(...v) > 45) return;
    this.lastShot.set(id, now);
    g.event({ t: 'ev', k: 'shot', a: id, p: p.map(r2), v: v.map(r2) });
  }
  // a paintball from a hit v
  hit(a, v, now) {
    const g = this.game;
    if (g.phase !== 'play' || a === v || !g.ents.has(v) || this.team.get(a) === this.team.get(v)) return;
    if (this.alive(v) && this.alive(a) && now - (this.hitAt.get(v) || -1e9) >= HIT_COOL) {
      this.hitAt.set(v, now);
      this.lives.set(v, this.lives.get(v) - 1);
      g.version++;
      g.event({ t: 'ev', k: 'pop', a, v, n: this.lives.get(v) });
    } else if (!this.alive(a) && this.alive(v) && now - (this.hitAt.get(v) || -1e9) >= HIT_COOL && now - (this.stunAt.get(v) || -1e9) >= STUN_GRACE + SLOW_MS) {
      // the eliminated slow the living down
      this.stunAt.set(v, now);
      g.slowed.set(v, now + SLOW_MS);
      g.event({ t: 'ev', k: 'stun', a, v });
    }
  }
  // a bot with a clear-ish shot at someone on the other team takes it, every second or two
  botShoot(e, now, ps) {
    if ((e.nextShot || 0) > now) return;
    e.nextShot = now + 1100 + this.game.rng() * 1500;
    const m = e.mover, my = this.team.get(e.id);
    let best = null, bd = 22;
    for (const v of ps) {
      if (v === e || this.team.get(v.id) === my || !this.alive(v.id)) continue;
      const d = _v.set(v.st[0], v.st[1], v.st[2]).distanceTo(m.pos);
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    if (!best) return;
    const from = _a.copy(m.pos).add(_w.set(0, 0.05, 0));
    const to = _v.set(best.st[0], best.st[1] - 0.25, best.st[2]);
    const vel = aim(from, to, 17 + this.game.rng() * 3, this.game.rng);
    if (!vel) return;
    // something solid in the way (straight line): don't waste it
    const d = to.clone().sub(from), len = d.length();
    if (this.game.map.phys.ray(from, d.divideScalar(len), len * 0.9, this.game._hit) < len * 0.9) return;
    m.yaw = Math.atan2(-vel.x, -vel.z);
    this.shoot(e.id, from.toArray(), vel.toArray(), now);
  }

  // ---------------------------------------------------------------- everyone: paintballs and splats
  spawn(ev) {
    const team = this.team.get(ev.a) ?? 0;
    const mesh = new THREE.Mesh(BALL_GEO, BALL_MATS[team]);
    mesh.position.fromArray(ev.p);
    this.game.scene.add(mesh);
    this.balls.push({ a: ev.a, team, mesh, vel: new THREE.Vector3().fromArray(ev.v), life: LIFE, mine: ev.a === this.game.selfId || (this.game.isHost && this.game.ents.get(ev.a)?.kind === 'bot') });
    audio.gtEvent('paintbrawl', 'fire', ev.a === this.game.selfId ? null : mesh.position, 0.5) || audio.key();
  }
  fly(dt, now) {
    const g = this.game, phys = g.map.phys, hit = g._hit;
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const b = this.balls[i];
      b.life -= dt;
      b.vel.y -= G * dt;
      const step = _v.copy(b.vel).multiplyScalar(dt), len = step.length();
      let done = b.life <= 0;
      // into someone? (only the shooter's side decides)
      if (!done)
        for (const e of g.ents.values()) {
          if (e.id === b.a || !e.st) continue;
          _w.set(e.st[0], e.st[1], e.st[2]);
          const near = segPointDist(b.mesh.position, step, _w);
          const body = segPointDist(b.mesh.position, step, _b.copy(_w).setY(_w.y - 0.43));
          if (near > 0.2 + BALL_R && body > 0.3 + BALL_R) continue;
          if (b.mine) g.brawlHit(b.a, e.id);
          this.splat(b.mesh.position.clone().add(step.clone().multiplyScalar(0.5)), null, b.team);
          done = true;
          break;
        }
      // into the world
      if (!done && len > 1e-6 && phys.castSphere(b.mesh.position, BALL_R, step, hit)) {
        this.splat(hit.pos.clone().addScaledVector(hit.normal, -BALL_R + 0.005), hit.normal.clone(), b.team);
        done = true;
      }
      if (done) {
        g.scene.remove(b.mesh);
        this.balls.splice(i, 1);
      } else b.mesh.position.add(step);
    }
    // splats fade after a while
    for (let i = this.splats.length - 1; i >= 0; i--) {
      const s = this.splats[i];
      s.age += dt;
      if (s.age > 14) s.mesh.material.opacity = Math.max(0, 1 - (s.age - 14) / 2);
      if (s.age > 16) {
        g.scene.remove(s.mesh);
        s.mesh.material.dispose();
        this.splats.splice(i, 1);
      }
    }
  }
  splat(at, normal, team) {
    audio.gtEvent('paintbrawl', 'splat', at, 0.45);
    if (!normal) return; // on a monke: just the sound (their balloon says the rest)
    const r = 0.14 + Math.random() * 0.12;
    const mesh = new THREE.Mesh(SPLAT_GEO, new THREE.MeshBasicMaterial({ color: TEAM_COLORS[team], transparent: true, opacity: 1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    mesh.scale.setScalar(r);
    mesh.position.copy(at).addScaledVector(normal, 0.01);
    mesh.quaternion.setFromUnitVectors(Z, normal);
    mesh.rotateZ(Math.random() * Math.PI * 2);
    this.game.scene.add(mesh);
    this.splats.push({ mesh, age: 0 });
    if (this.splats.length > MAX_SPLATS) {
      const s = this.splats.shift();
      this.game.scene.remove(s.mesh);
      s.mesh.material.dispose();
    }
  }
  clear() {
    for (const b of this.balls) this.game.scene.remove(b.mesh);
    for (const s of this.splats) {
      this.game.scene.remove(s.mesh);
      s.mesh.material.dispose();
    }
    this.balls = [];
    this.splats = [];
    for (const k of this.kits.values()) k.dispose();
    this.kits.clear();
  }

  // ---------------------------------------------------------------- the kit on each monke
  // head, yaw, hands as drawn; leftQ the left hand's frame (a controller's: -Z forward, +Y up); pull: where the pouch
  // is pulled to (null = resting)
  drawKit(id, head, yaw, hands, leftQ, pull, size = 1) {
    let k = this.kits.get(id);
    if (!k) this.kits.set(id, (k = new Kit(this.game.scene)));
    k.update(head, yaw, hands[0], leftQ, pull, this.team.get(id) ?? 0, this.lives.get(id) ?? 0, size);
    k.seen = true;
  }
  endKits() {
    for (const [id, k] of this.kits) {
      if (!k.seen) {
        k.dispose();
        this.kits.delete(id);
      }
      k.seen = false;
    }
  }
  // the slingshot's pouch at rest (world), for grabbing it
  pouchOf(id) {
    return this.kits.get(id)?.rest || null;
  }
  forkOf(id) {
    return this.kits.get(id)?.fork || null;
  }

  // ---------------------------------------------------------------- network
  snap() {
    return { t: [...this.team], l: [...this.lives] };
  }
  read(x) {
    if (!x) return;
    const was = new Map(this.lives);
    this.team = new Map(x.t || []);
    this.lives = new Map(x.l || []);
    for (const [id, n] of this.lives) if (was.has(id) && n !== was.get(id)) this.game.version++;
  }
}

// slingshot + balloons
const WOOD = new THREE.MeshLambertMaterial({ color: 0x7a4a26 });
const DARK = new THREE.MeshLambertMaterial({ color: 0x2a1c14 });
const BAND = new THREE.LineBasicMaterial({ color: 0x3a2a20 });
const STR = new THREE.LineBasicMaterial({ color: 0xe8e8e8, transparent: true, opacity: 0.8 });
const BALL_GEO = new THREE.SphereGeometry(BALL_R, 10, 8);
const BALL_MATS = TEAM_COLORS.map((c) => new THREE.MeshBasicMaterial({ color: c }));
const BALLOON_GEO = new THREE.SphereGeometry(1, 14, 10).scale(1, 1.18, 1);
const BALLOON_MATS = TEAM_COLORS.map((c) => new THREE.MeshLambertMaterial({ color: c, emissive: c, emissiveIntensity: 0.25 }));
const SPLAT_GEO = (() => {
  // a blob with a few drips: a circle with a wobbly rim
  const s = new THREE.Shape(), n = 18;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2, r = 1 + (i % 3 === 0 ? 0.35 : 0) * Math.random() + 0.12 * Math.sin(a * 5);
    if (i === 0) s.moveTo(r, 0);
    else s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  return new THREE.ShapeGeometry(s);
})();
const Z = new THREE.Vector3(0, 0, 1);
// where the slingshot's parts sit in the hand's frame
const FORK_Y = 0.165, PRONG_X = 0.04, POUCH_REST = new THREE.Vector3(0, FORK_Y - 0.005, 0.02);
const BALLOON_AT = [new THREE.Vector3(-0.15, 0.42, 0.12), new THREE.Vector3(0, 0.52, 0.16), new THREE.Vector3(0.15, 0.42, 0.12)];

class Kit {
  constructor(scene) {
    this.scene = scene;
    this.g = new THREE.Group();
    // the slingshot: a Y of wood, two bands to a leather pouch
    const sling = (this.sling = new THREE.Group());
    sling.add(new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.014, 0.11, 8).translate(0, 0.055, 0), WOOD));
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.011, 0.075, 8).translate(0, 0.0375, 0), WOOD);
      p.position.set(0, 0.105, 0);
      p.rotation.z = -s * 0.5;
      sling.add(p);
    }
    this.g.add(sling);
    this.pouch = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.02, 0.012), DARK);
    this.g.add(this.pouch);
    this.bands = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3)), BAND);
    this.bands.frustumCulled = false;
    this.g.add(this.bands);
    // three balloons on strings over the head
    this.balloons = BALLOON_AT.map(() => {
      const m = new THREE.Mesh(BALLOON_GEO, BALLOON_MATS[0]);
      m.scale.setScalar(0.085);
      this.g.add(m);
      return m;
    });
    this.strings = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(18), 3)), STR);
    this.strings.frustumCulled = false;
    this.g.add(this.strings);
    this.shown = -1; // balloons last frame (-1: new, no pops)
    this.rest = new THREE.Vector3();
    this.fork = new THREE.Vector3();
    scene.add(this.g);
  }
  update(head, yaw, hand, q, pull, team, lives, size) {
    // the slingshot in the left hand
    this.sling.position.copy(hand);
    this.sling.quaternion.copy(q);
    this.sling.scale.setScalar(size);
    const tip = (s, out) => out.set(s * PRONG_X, FORK_Y, 0).multiplyScalar(size).applyQuaternion(q).add(hand);
    this.fork.set(0, FORK_Y, 0).multiplyScalar(size).applyQuaternion(q).add(hand);
    this.rest.copy(POUCH_REST).multiplyScalar(size).applyQuaternion(q).add(hand);
    this.pouch.position.copy(pull || this.rest);
    this.pouch.quaternion.copy(q);
    const bp = this.bands.geometry.attributes.position;
    tip(-1, _v);
    bp.setXYZ(0, _v.x, _v.y, _v.z);
    bp.setXYZ(1, this.pouch.position.x, this.pouch.position.y, this.pouch.position.z);
    tip(1, _v);
    bp.setXYZ(2, _v.x, _v.y, _v.z);
    bp.setXYZ(3, this.pouch.position.x, this.pouch.position.y, this.pouch.position.z);
    bp.needsUpdate = true;
    // balloons: behind and over the head, bobbing; popped ones gone (with GT's pop)
    const t = performance.now() / 1000, sp = this.strings.geometry.attributes.position;
    _q.setFromAxisAngle(UP, yaw);
    const knot = _a.set(0, 0.1, 0.1).multiplyScalar(size).applyQuaternion(_q).add(head);
    for (let i = 0; i < 3; i++) {
      const m = this.balloons[i], on = i < lives;
      if (!on && m.visible && this.shown > lives && this.shown >= 0) popFx(m.position);
      m.visible = on;
      m.material = BALLOON_MATS[team];
      m.position.copy(BALLOON_AT[i]).multiplyScalar(size).applyQuaternion(_q).add(head);
      m.position.y += Math.sin(t * 2 + i * 2.1) * 0.015;
      m.scale.setScalar(0.085 * size);
      sp.setXYZ(i * 2, knot.x, knot.y, knot.z);
      sp.setXYZ(i * 2 + 1, m.position.x, on ? m.position.y - 0.09 * size : knot.y, m.position.z);
    }
    this.shown = lives;
    sp.needsUpdate = true;
  }
  dispose() {
    this.scene.remove(this.g);
    this.bands.geometry.dispose();
    this.strings.geometry.dispose();
  }
}
function popFx(at) {
  audio.gtEvent('paintbrawl', 'pop', at, 0.7);
}

// a launch velocity (speed s) from a to b with gravity: the flatter of the two arcs, a little off for a bot's aim
function aim(a, b, s, rng) {
  const d = _w.subVectors(b, a), h = d.y;
  const x = Math.hypot(d.x, d.z);
  const disc = s ** 4 - G * (G * x * x + 2 * h * s * s);
  if (disc < 0 || x < 0.1) return null;
  const ang = Math.atan((s * s - Math.sqrt(disc)) / (G * x)) + (rng() - 0.5) * 0.06;
  const yaw = Math.atan2(d.x, d.z) + (rng() - 0.5) * 0.06;
  return new THREE.Vector3(Math.sin(yaw) * Math.cos(ang) * s, Math.sin(ang) * s, Math.cos(yaw) * Math.cos(ang) * s);
}
// distance from p to the segment o..o+d
function segPointDist(o, d, p) {
  const l2 = d.lengthSq();
  const t = l2 > 0 ? Math.max(0, Math.min(1, _s.subVectors(p, o).dot(d) / l2)) : 0;
  return _s.copy(o).addScaledVector(d, t).distanceTo(p);
}
const r2 = (x) => Math.round(x * 1000) / 1000;
