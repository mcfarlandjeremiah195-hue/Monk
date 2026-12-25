import * as THREE from 'three';
import { audio } from './audio.js';

// GT's Guardian mode (GorillaGuardianManager, GorillaGuardianZoneManager, TappableGuardianIdol), with its scene values.
// An idol sits at one of the zone's spots (the forest has 6). Tap it to become the guardian: the first tap of the round
// is enough, after that a challenger needs 10 s of tapping (each tap counts the time since the last, at most 1 s; the
// progress never runs down). The guardian is 3x as big, and their slaps (a hand moving 6+ m/s) launch whoever they hit
// at that speed (up to 20, plus a 3 m/s kick up off the ground); slamming a hand down at 7+ m/s launches everyone
// within 2.4 m away from it (3..10 m/s). When the idol is claimed it knocks everyone near it away (6 m, 8 out / 10 up),
// vanishes, falls as a comet from 50 m onto another spot over 10.2 s (knockback again on landing), lies cracked for
// 3 s, then rises 1.5 m and can be tapped again.
// The host runs it; clients send their taps / slaps / slams; a launch is applied by whoever owns that player.

export const GUARDIAN_SCALE = 3;
const REQUIRED = 10, PER_TAP = 1, TAP_DIST = 3;
const KNOCK_R = 6, KNOCK_OUT = 8, KNOCK_UP = 10;
const FLOAT = 3, FALL = 10.2, REST = 3, RISE = 2, ACTIVE_H = 1.5, FALL_FROM = 50;
const SLAP_MIN = 6, LAUNCH_MAX = 20, KICKUP = 3, SLAM_MIN = 7, SLAM_MAX = 16, SLAM_R = 2.4, SLAM_K0 = 3, SLAM_K1 = 10;
const RETRIGGER = 1000; // ms before the same player can be launched again
export const IDOL_R = 0.75; // the idol's tap sphere
const TRANSITION = FLOAT + FALL + REST + RISE;

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _p = new THREE.Vector3();
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export class Guardian {
  constructor(game) {
    this.game = game;
    this.view = null; // the idol's meshes on this map
    this.blocker = null;
    this.reset();
  }
  reset() {
    this.guardian = 0; // id, 0 = none
    this.prev = 0;
    this.act = -1; // activation seconds so far (-1 = nobody tapping)
    this.lastTap = 0; // ms
    this.spot = -1;
    this.moves = 0;
    this.moveAt = -1e9; // ms (host clock) the idol last left its spot
    this.landed = true;
    this.launchedAt = new Map();
    this.stage = -1;
    this.bulge = 0;
  }
  get spots() {
    return this.game.map?.guardian?.spots || this.ownSpots || [];
  }
  // the map's idol meshes (realgt.js map.guardian: origin + open / cracked / comet nodes); maps without GT's idol get
  // a stand-in orb at a few spots round the play area
  setMap(map) {
    this.ownSpots = null;
    if (map && !map.guardian?.nodes) {
      const a = map.botArea || { center: map.spawn.pos, radius: 6 }, P = new THREE.Vector3();
      this.ownSpots = [0, 1, 2, 3].map((i) => {
        const ang = (i / 4) * Math.PI * 2 + 0.4;
        P.set(a.center.x + Math.cos(ang) * a.radius * 0.5, a.center.y, a.center.z + Math.sin(ang) * a.radius * 0.5);
        const g = this.game.randomGroundPoint(new THREE.Vector3(), { center: P, radius: 0.5 });
        g.y -= 0.95; // (that's a head's height over the ground)
        return g;
      });
      if (!this.orb) {
        const orb = new THREE.Mesh(new THREE.SphereGeometry(IDOL_R, 24, 16), new THREE.MeshLambertMaterial({ color: 0x1a1024, emissive: 0x6a2bbd, emissiveIntensity: 0.6 }));
        orb.visible = false;
        this.game.scene.add(orb);
        this.orb = orb;
      }
    }
    this.view = map?.guardian?.nodes ? { origin: map.guardian.origin, nodes: map.guardian.nodes } : this.orb ? { origin: new THREE.Vector3(), nodes: { open: this.orb } } : null;
    if (this.view) for (const n of Object.values(this.view.nodes)) n.visible = false;
    if (this.blocker) this.blocker.on = false;
    this.blocker = null;
    this.solids = map?.solids || map?.phys || null;
  }

  // ---------------------------------------------------------------- host
  start(now) {
    this.reset();
    const n = this.spots.length;
    if (n) this.spot = Math.floor(this.game.rng() * n);
    this.moveAt = now - TRANSITION * 1000; // already up: GT's first idol just appears
    this.landed = true;
  }
  // where the idol is (null while it's away), and whether it can be tapped
  idolPos(now, out) {
    const s = this.spots[this.spot];
    if (!s) return null;
    const t = (now - this.moveAt) / 1000;
    if (t < FLOAT) return null;
    if (t < FLOAT + FALL) return out.copy(s).setY(s.y + FALL_FROM * (1 - (t - FLOAT) / FALL));
    if (t < FLOAT + FALL + REST) return out.copy(s);
    if (t < TRANSITION) return out.copy(s).setY(s.y + ACTIVE_H * ease((t - FLOAT - FALL - REST) / RISE));
    return out.copy(s).setY(s.y + ACTIVE_H);
  }
  ready(now) {
    return this.spot >= 0 && now - this.moveAt >= TRANSITION * 1000;
  }
  tap(id, now) {
    const g = this.game;
    if (!this.ready(now) || id === this.guardian) return;
    const e = g.ents.get(id), idol = this.idolPos(now, _p);
    if (!e || !idol || headOf(e, _v).distanceTo(idol) > TAP_DIST * g.sizeOf(id) + IDOL_R) return;
    let done = !this.guardian && !this.prev;
    if (!done) {
      if (this.act < 0) {
        this.act = 0;
        this.lastTap = now;
      }
      const dt = Math.min((now - this.lastTap) / 1000, PER_TAP);
      this.lastTap = now;
      if (this.act + dt >= REQUIRED) done = true;
      else this.act += dt;
    }
    g.event({ t: 'ev', k: 'idol', a: id, p: done ? 1 : Math.max(0, this.act) / REQUIRED });
    if (done) this.activate(id, now);
  }
  activate(id, now) {
    const g = this.game;
    this.act = -1;
    this.prev = this.guardian;
    this.guardian = id;
    const was = this.idolPos(now, _w)?.toArray().map((x) => Math.round(x * 100) / 100) || null;
    this.knockback(this.idolPos(now, _p), now); // (not the new guardian)
    const n = this.spots.length;
    if (n > 1) this.spot = (this.spot + 1 + Math.floor(g.rng() * (n - 1))) % n;
    this.moves++;
    this.moveAt = now;
    this.landed = false;
    g.version++;
    g.event({ t: 'ev', k: 'guardian', g: id, p: was });
  }
  // the guardian pressed their eject watch: back to normal size, the idol needs a full activation again
  eject(id) {
    if (!id || id !== this.guardian) return;
    this.prev = this.guardian;
    this.guardian = 0;
    this.game.version++;
    this.game.event({ t: 'ev', k: 'guardian', g: 0, eject: id });
  }
  // everyone near the idol (bar the guardian) flies off it
  knockback(at, now) {
    if (!at) return;
    for (const e of this.game.players()) {
      if (e.id === this.guardian) continue;
      _v.subVectors(headOf(e, _w), at);
      if (_v.lengthSq() > KNOCK_R * KNOCK_R) continue;
      _v.y = 0;
      if (_v.lengthSq() < 1e-6) _v.set(1, 0, 0);
      _v.normalize().multiplyScalar(KNOCK_OUT).setY(KNOCK_UP);
      this.launch(e.id, _v, now, true);
    }
  }
  launch(id, vel, now, force = false) {
    if (!force && now - (this.launchedAt.get(id) || -1e9) < RETRIGGER) return false;
    this.launchedAt.set(id, now);
    if (vel.length() > LAUNCH_MAX) vel.setLength(LAUNCH_MAX);
    this.game.event({ t: 'ev', k: 'launch', v: id, vel: [vel.x, vel.y, vel.z].map((x) => Math.round(x * 100) / 100) });
    return true;
  }
  // the guardian's hand hit someone at `vel`
  slap(aId, vId, vel, now) {
    const g = this.game;
    if (aId !== this.guardian || vId === aId || !g.ents.has(vId) || vel.length() < SLAP_MIN) return;
    _v.copy(vel);
    const v = g.ents.get(vId);
    if (g.onGround(v)) _v.y += KICKUP * Math.max(0, 1 - _v.clone().normalize().y);
    if (this.launch(vId, _v, now)) g.event({ t: 'ev', k: 'slap', a: aId, v: vId });
  }
  // the guardian's hand came down hard at `at`
  slam(aId, at, speed, now) {
    if (aId !== this.guardian || speed < SLAM_MIN) return;
    const k = SLAM_K0 + (SLAM_K1 - SLAM_K0) * Math.min(1, (speed - SLAM_MIN) / (SLAM_MAX - SLAM_MIN));
    let any = false;
    for (const e of this.game.players()) {
      if (e.id === aId) continue;
      _v.subVectors(headOf(e, _w), at);
      if (_v.lengthSq() > SLAM_R * SLAM_R) continue;
      if (_v.lengthSq() < 1e-6) _v.set(0, 1, 0);
      if (this.launch(e.id, _v.normalize().multiplyScalar(k), now)) any = true;
    }
    this.game.event({ t: 'ev', k: 'slam', a: aId, p: [at.x, at.y, at.z], hit: any });
  }
  host(dt, now) {
    const g = this.game;
    if (this.guardian && !g.ents.has(this.guardian)) {
      // the guardian left: the next one has to earn it (GT keeps the last guardian as "previous")
      this.prev = this.guardian;
      this.guardian = 0;
      g.version++;
      g.event({ t: 'ev', k: 'guardian', g: 0 });
    }
    // knockback on landing
    if (!this.landed && now - this.moveAt >= (FLOAT + FALL) * 1000) {
      this.landed = true;
      const s = this.spots[this.spot];
      if (s) this.knockback(s, now);
    }
    // the host's own players: bots tap the idol when a hand gets there, the guardian bot slaps
    const idol = this.idolPos(now, _p);
    for (const e of g.players()) {
      if (e.kind !== 'bot' || !e.mover) continue;
      const m = e.mover;
      for (let i = 0; i < 2; i++) {
        if (!(m.reach[i] > 0.12)) continue;
        if (idol && e.id !== this.guardian && m.hands[i].distanceTo(idol) < IDOL_R + 0.12 && (e.tapT || 0) < now - 300) {
          e.tapT = now;
          this.tap(e.id, now);
        }
        if (e.id === this.guardian)
          for (const v of g.players()) {
            if (v === e || !g.touchingHand(m.hands[i], v, 0.12 * GUARDIAN_SCALE)) continue;
            _v.copy(m.reachDir[i]).setY(0).normalize().multiplyScalar(11).setY(5);
            this.slap(e.id, v.id, _v, now);
          }
      }
    }
  }
  // for the bots: the idol to tap, the guardian to keep away from (or, as the guardian, everyone to go after)
  botRole(id, now) {
    if (id === this.guardian) return { chase: (e) => e.id !== id, punchAt: 1.6 * GUARDIAN_SCALE };
    const out = {};
    if (this.ready(now) && this.idolPos(now, _p)) out.goal = _p.clone();
    if (this.guardian) out.flee = (e) => e.id === this.guardian;
    return out;
  }

  // ---------------------------------------------------------------- network
  snap(now) {
    return { g: this.guardian, a: Math.round(this.act * 100) / 100, i: this.spot, n: this.moves, t: Math.round(now - this.moveAt) };
  }
  read(x, now) {
    if (!x) return;
    if (x.g !== this.guardian) this.game.version++;
    this.guardian = x.g || 0;
    this.act = x.a;
    this.spot = x.i;
    if (x.n !== this.moves) {
      this.moves = x.n;
      this.moveAt = now - (x.t || 0);
    } else if (Math.abs(now - x.t - this.moveAt) > 500) this.moveAt = now - x.t; // late joiners, drift
  }

  // ---------------------------------------------------------------- everyone: the idol
  draw(dt, now, show) {
    const v = this.view;
    if (!v) return;
    const pos = show && this.spot >= 0 ? this.idolPos(now, _p) : null;
    const t = (now - this.moveAt) / 1000;
    const look = !pos ? null : t < FLOAT + FALL ? 'comet' : t < TRANSITION || this.act >= 0 ? 'cracked' : 'open';
    // GT's idol sounds: the comet's descent (from where it'll land), rising up ready
    const phase = !pos ? 'away' : t < FLOAT + FALL ? 'fall' : t < FLOAT + FALL + REST ? 'rest' : t < TRANSITION ? 'rise' : 'up';
    if (phase !== this.soundPhase) {
      const spot = this.spots[this.spot];
      if (this.soundPhase && spot && phase === 'fall') audio.gtEvent('guardian', 'descent', spot, 0.8);
      if (this.soundPhase && spot && phase === 'rise') audio.gtEvent('guardian', 'activate', spot, 0.7);
      this.soundPhase = phase;
    }
    // a little bulge each time a tap moves the activation on a stage
    const stage = this.act >= 0 ? Math.floor(this.act) : -1;
    if (stage !== this.stage) {
      if (stage > this.stage) this.bulge = 1;
      this.stage = stage;
    }
    this.bulge = Math.max(0, this.bulge - dt);
    const k = 1 + 0.1 * Math.sin(Math.min(1, 1 - this.bulge) * Math.PI);
    // the falling comet's trail (GT's trailFX): a glowing streak above it
    if (!this.trail) {
      const geo = new THREE.ConeGeometry(0.55, 9, 16, 1, true).translate(0, 4.5, 0);
      this.trail = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0xb46cff, transparent: true, opacity: 0.45, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }));
      this.trail.frustumCulled = false;
      this.game.scene.add(this.trail);
    }
    this.trail.visible = look === 'comet';
    if (this.trail.visible) this.trail.position.copy(pos);
    const shown = look && (v.nodes[look] ? look : 'open'); // the stand-in orb has one look
    for (const [name, node] of Object.entries(v.nodes)) {
      node.visible = name === shown;
      if (!node.visible) continue;
      // the meshes were baked where the idol was saved: move them by the difference, bulge round the idol's centre
      node.scale.setScalar(k);
      node.position.copy(pos).addScaledVector(v.origin, -k);
      node.updateMatrix();
    }
    // the idol is solid where it stands (GT: a 0.75 m sphere)
    if (!this.blocker && this.solids?.addBlocker) this.blocker = this.solids.addBlocker(new THREE.Vector3(), [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)], [0.55, 0.55, 0.55]);
    if (this.blocker) {
      this.blocker.on = !!pos && t >= FLOAT + FALL;
      if (pos) this.blocker.c.copy(pos);
    }
  }
  hide() {
    if (this.view) for (const n of Object.values(this.view.nodes)) n.visible = false;
    if (this.trail) this.trail.visible = false;
    if (this.blocker) this.blocker.on = false;
  }

  // ---------------------------------------------------------------- the local player's hands
  // hands: world positions, vel: their velocities, contact: a new touch this frame; send(msg) goes to the host
  local(me, hands, vel, contact, now, send) {
    const g = this.game, idol = this.idolPos(now, _p), mine = me.id === this.guardian;
    for (let i = 0; i < 2; i++) {
      // tapping the idol: a hand reaching it (a new touch, or moving into it fast)
      if (idol && !mine && this.ready(now) && hands[i].distanceTo(idol) < IDOL_R + 0.1 * g.sizeOf(me.id) && (contact[i] || vel[i].length() > 1.2)) {
        if ((this.tapT?.[i] || 0) < now - 250) {
          (this.tapT ||= [0, 0])[i] = now;
          send({ t: 'idol' });
        }
      }
      if (!mine) continue;
      // slaps: a fast hand into someone
      if (vel[i].length() >= SLAP_MIN)
        for (const v of g.ents.values()) {
          if (v === me || !g.touchingHand(hands[i], v, 0.06 * GUARDIAN_SCALE) || (this.slapT?.get(v.id) || 0) > now - 400) continue;
          (this.slapT ||= new Map()).set(v.id, now);
          send({ t: 'slap', id: v.id, vel: [vel[i].x, vel[i].y, vel[i].z] });
        }
      // slams: a hand coming down hard onto something
      if (contact[i] && -vel[i].y >= SLAM_MIN && -vel[i].y / vel[i].length() >= 0.7) send({ t: 'slam', p: [hands[i].x, hands[i].y, hands[i].z], s: -vel[i].y });
    }
  }
}

// a player's head from its network state
function headOf(e, out) {
  return out.set(e.st[0], e.st[1], e.st[2]);
}
