import * as THREE from 'three';
import { UP, clamp, damp } from './util.js';
import { makeHit } from './physics.js';

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _h = new THREE.Vector3();
const _m = new THREE.Vector3();
const _push = new THREE.Vector3();
export const GRAVITY = 8.8; // a touch floatier than Earth's 9.8
// GT's body collider (GTPlayer: CapsuleCollider radius 0.0924, height 0.5; its top bodyOffset 0.066 under the head)
const BODY_R = 0.0924, BODY_H = 0.5, BODY_TOP = 0.0662;
// lying on your body stops you sliding once your hands have been off everything this long (s): a glide between
// strokes is shorter
const BODY_GRACE = 0.3;
const _bt = new THREE.Vector3(), _bd = new THREE.Vector3();
const _s = new THREE.Vector3();
const _t = new THREE.Vector3();
const _u = new THREE.Vector3();

// ---------------------------------------------------------------------------------------------
// VR arm locomotion - a port of the open-source GorillaLocomotion algorithm (Another Axiom, MIT):
// your hands can't pass through surfaces, so pushing a hand against the world moves your body
// the other way, and letting go keeps the averaged velocity (that's the jump).
// ---------------------------------------------------------------------------------------------
export class HandLocomotion {
  constructor(phys) {
    this.phys = phys;
    this.P = new THREE.Vector3(); // rig origin (tracking-space floor) in world
    this.yaw = 0;
    this.vel = new THREE.Vector3();
    this.headLocal = new THREE.Vector3(0, 1.2, 0);
    this.handLocal = [new THREE.Vector3(-0.25, 0.8, -0.2), new THREE.Vector3(0.25, 0.8, -0.2)];
    this.lastHand = [new THREE.Vector3(), new THREE.Vector3()];
    this.wasTouching = [false, false];
    this.touching = [false, false];
    this.newContact = [false, false];
    this.contactSurf = [0, 0];
    this.contactSpeed = [0, 0];
    this.lastP = new THREE.Vector3();
    this.hist = Array.from({ length: 8 }, () => new THREE.Vector3());
    this.hi = 0;
    this.avg = new THREE.Vector3();
    this.disableMovement = false;
    this.speedMul = 1;
    this.scale = 1; // GT's size changers (the guardian is 3x): reach, hands, head and speeds all scale with it
    // Steam's world scale (NOS MODS' STEAM LONG ARMS): only where your tracked head and hands land - your real moves
    // count this much more, the rig (and so your eyes) scales with it (js/main.js) - your colliders and speeds don't
    this.track = 1;
    this.launchT = 0; // just launched (a guardian's slap): hands on the ground don't cancel the flight
    this.slide = null; // every surface's slide share, if set (js/mods.js), else each surface's own
    this.mods = { jumpMul: 1, maxJump: 1 }; // the mods' multipliers (js/mods.js), on top of the game's own numbers
    this.headSphere = [{ off: new THREE.Vector3(), r: 0.15 }];
    // GT's body collider (GTPlayer.BodyCollider): a 0.5 m capsule, radius 0.092, hanging from just under your head,
    // cut short where something's under it - so you land and rest on your body, your torso never in the floor, and
    // crouching (your real head going down) only shortens it. Two spheres stand in for it: its middle and its bottom.
    this.body = [this.headSphere[0], { off: new THREE.Vector3(), r: BODY_R }, { off: new THREE.Vector3(), r: BODY_R }];
    this.bodyLen = 0;
    this.bodyRest = false; // lying on it on the ground
    this.freeT = 0; // how long your hands have been off everything (s)
    this.p = { maxArm: 1.5, handR: 0.055, headR: 0.15, unstick: 1.0, velLimit: 0.3, jumpMul: 1.1, maxJump: 6.5, g: GRAVITY, precision: 0.995 };
    this._hit = makeHit();
    this._hit2 = makeHit();
    this._near = { point: new THREE.Vector3(), normal: new THREE.Vector3(), dist: 0, surf: 0, back: false };
  }

  headWorld(out) {
    return out.copy(this.headLocal).multiplyScalar(this.scale * this.track).applyAxisAngle(UP, this.yaw).add(this.P);
  }
  handTarget(i, out) {
    out.copy(this.handLocal[i]).multiplyScalar(this.scale * this.track).applyAxisAngle(UP, this.yaw).add(this.P);
    this.headWorld(_h);
    _w.subVectors(out, _h);
    const d = _w.length(), max = this.p.maxArm * this.scale * this.track;
    if (d > max) out.copy(_h).addScaledVector(_w, max / d);
    return out;
  }
  // grow / shrink round the feet (the tracking-space floor stays put)
  setScale(s) {
    if (s === this.scale) return;
    this.scale = s;
    this.headSphere[0].r = 0.15 * s;
    for (let i = 0; i < 2; i++) this.handTarget(i, this.lastHand[i]);
  }

  // Steam's world scale: your head stays where it is, your tracked moves count `t` times over from now on
  setTrack(t) {
    if (t === this.track) return;
    this.headWorld(_h);
    this.track = t;
    this.P.copy(_h).sub(_v.copy(this.headLocal).multiplyScalar(this.scale * t).applyAxisAngle(UP, this.yaw));
    this.lastP.copy(this.P);
    for (let i = 0; i < 2; i++) this.handTarget(i, this.lastHand[i]);
  }

  // Put the player so the head sits at `head` (world).
  reset(head, yaw = this.yaw) {
    this.yaw = yaw;
    this.P.copy(head).sub(_v.copy(this.headLocal).multiplyScalar(this.scale * this.track).applyAxisAngle(UP, this.yaw));
    this.vel.set(0, 0, 0);
    this.bodyRest = false;
    this.freeT = 0;
    this.lastP.copy(this.P);
    for (const h of this.hist) h.set(0, 0, 0);
    this.avg.set(0, 0, 0);
    for (let i = 0; i < 2; i++) {
      this.handTarget(i, this.lastHand[i]);
      this.wasTouching[i] = this.touching[i] = false;
    }
  }

  turn(delta) {
    this.headWorld(_h);
    this.yaw += delta;
    this.P.copy(_h).sub(_v.copy(this.headLocal).multiplyScalar(this.scale * this.track).applyAxisAngle(UP, this.yaw));
    this.vel.applyAxisAngle(UP, delta);
    this.avg.applyAxisAngle(UP, delta);
    for (const h of this.hist) h.applyAxisAngle(UP, delta);
    this.lastP.copy(this.P);
    for (let i = 0; i < 2; i++) {
      _v.subVectors(this.lastHand[i], _h).applyAxisAngle(UP, delta);
      this.lastHand[i].copy(_h).add(_v);
    }
  }

  // GorillaLocomotion's IterativeCollisionSphereCast: stop at the surface, then slide a tiny bit
  // along it (almost nothing for one hand, 3% with both hands down - GT's defaultSlideFactor). On the real GT maps a
  // slippery surface sets its own share (GT's surface table: ice 0.995, metal slides 0.75+, rock walls 0.55).
  handCast(start, move, out, singleHand) {
    const p = this.p, R = p.handR * this.scale, r = R * p.precision, h = this._hit, h2 = this._hit2;
    if (!this.phys.castSphere(start, r, move, h)) return false;
    out.copy(h.pos).addScaledVector(h.normal, R - h.dist);
    _s.copy(start).add(move).sub(out);
    const own = this.slide ?? this.phys.slideOf?.(h.surf); // (slide: the mods' ICE MONKE / NO SLIP, js/mods.js)
    _s.addScaledVector(h.normal, -_s.dot(h.normal)).multiplyScalar(own != null ? own : singleHand ? 0.001 : 0.03);
    if (_s.lengthSq() > 1e-12) {
      if (this.phys.castSphere(out, r, _s, h2)) {
        out.copy(h2.pos).addScaledVector(h2.normal, R - h2.dist);
      } else {
        _t.copy(out).add(_s);
        _u.copy(start).add(move).sub(_t);
        if (this.phys.castSphere(_t, r, _u, h2)) out.copy(h2.pos).addScaledVector(h2.normal, R - h2.dist);
      }
    }
    return true;
  }

  // the spheres that move you: your head, and your body under it as long as it fits (GT's BodyCollider: a sphere cast
  // down from its top, the capsule's length cut to where that stops; already in something there, no body this time)
  bodySpheres(head) {
    const s = this.scale, r = BODY_R * s, h = this._hit2;
    _bt.copy(head).y -= BODY_TOP * s;
    if (this.phys.closest?.(_bt, r, this._near)) return this.headSphere;
    const reach = (BODY_H - BODY_R) * s;
    const len = this.phys.castSphere(_bt, r, _bd.set(0, -reach, 0), h) ? h.t : reach;
    this.bodyLen = len;
    this.body[1].off.set(0, -BODY_TOP * s - len / 2, 0);
    this.body[2].off.set(0, -BODY_TOP * s - len, 0);
    this.body[1].r = this.body[2].r = r;
    return this.body;
  }

  // Is this hand inside something? Behind the surface it's nearest (as the mesh faces) and with a wall between it and
  // your head - both, so a hand round the back of a branch or a pole (nearest surface facing it) never counts.
  handInside(i, head) {
    const c = this._near, h = this.lastHand[i];
    if (!this.phys.closest?.(h, 0.5 * this.scale, c, true) || !c.back) return false;
    _t.subVectors(h, head);
    const d = _t.length();
    return d > 1e-4 && this.phys.ray(head, _t.divideScalar(d), d, this._hit2) < d;
  }
  // ...then it goes where the line from your head to your controller first meets something (as if you'd just reached
  // there), or all the way if nothing's in the way
  freeHand(i, head, cur) {
    const R = this.p.handR * this.scale;
    this.handTarget(i, cur);
    _u.subVectors(cur, head);
    if (this.phys.castSphere(head, R * this.p.precision, _u, this._hit2)) this.lastHand[i].copy(this._hit2.pos).addScaledVector(this._hit2.normal, R - this._hit2.dist);
    else this.lastHand[i].copy(cur);
    this.wasTouching[i] = false;
  }

  step(dt) {
    const p = this.p, phys = this.phys;
    dt = Math.min(dt, 1 / 30);
    if (this.launchT > 0) this.launchT -= dt;

    // rigidbody: gravity + head and body collision. Your body always holds you up (you never sink into the floor), but
    // it only stops you moving once your hands have been off everything a while (BODY_GRACE): between strokes - your
    // head low, short arms - you glide on as from a push, never dragged to a stop by your torso on the floor. Lying on
    // it you don't slide: it holds you still until your hands (or a launch) move you again
    const handsDown = this.wasTouching[0] || this.wasTouching[1];
    this.freeT = handsDown ? 0 : (this.freeT || 0) + dt;
    if (this.bodyRest && this.freeT > BODY_GRACE && this.launchT <= 0) this.vel.set(0, Math.max(0, this.vel.y), 0);
    else this.vel.y -= p.g * dt;
    this.headWorld(_h);
    const before = _w.copy(_h), spheres = this.bodySpheres(_h);
    phys.slideMove(_h, spheres, _m.copy(this.vel).multiplyScalar(dt), this.vel);
    this.P.add(_v.subVectors(_h, before));
    _bt.copy(_h).add(this.body[2].off);
    this.bodyRest = spheres !== this.headSphere && !!phys.closest?.(_bt, this.body[2].r + 0.004, this._near) && this._near.normal.y > 0.6;

    // a hand that got inside something comes straight back out (GT's casts skip whatever they start inside)
    const cur = [CUR0, CUR1];
    this.headWorld(_h);
    for (let i = 0; i < 2; i++) if (this.handInside(i, _h)) this.freeHand(i, _h, cur[i]);

    // first pass: where do the hands want to be, and do they hit anything on the way?
    const first = [FIRST0.set(0, 0, 0), FIRST1.set(0, 0, 0)];
    const coll = [false, false];
    for (let i = 0; i < 2; i++) {
      this.handTarget(i, cur[i]);
      _m.subVectors(cur[i], this.lastHand[i]);
      _m.y -= 2 * p.g * dt * dt;
      if (this.handCast(this.lastHand[i], _m, _v, true)) {
        first[i].subVectors(this.wasTouching[i] ? this.lastHand[i] : _v, cur[i]);
        if (this.launchT <= 0) this.vel.set(0, 0, 0);
        coll[i] = true;
        this.contactSurf[i] = this._hit.surf;
      }
    }
    const both = (coll[0] || this.wasTouching[0]) && (coll[1] || this.wasTouching[1]);
    const rb = _m.copy(first[0]).add(first[1]);
    if (both) rb.multiplyScalar(0.5);

    // the head can't be dragged through walls
    if (rb.lengthSq() > 1e-12) {
      this.headWorld(_h);
      if (phys.castSphere(_h, p.headR * this.scale, rb, this._hit2)) {
        rb.multiplyScalar(this._hit2.t / rb.length());
      }
      this.P.add(rb);
    }

    // second pass: final hand positions after the body moved
    for (let i = 0; i < 2; i++) {
      this.handTarget(i, cur[i]);
      _m.subVectors(cur[i], this.lastHand[i]);
      if (this.handCast(this.lastHand[i], _m, _v, !both)) {
        this.lastHand[i].copy(_v);
        if (!coll[i]) this.contactSurf[i] = this._hit.surf;
        coll[i] = true;
      } else this.lastHand[i].copy(cur[i]);
    }

    // velocity history -> jump
    _v.subVectors(this.P, this.lastP).divideScalar(dt);
    this.hi = (this.hi + 1) % this.hist.length;
    this.avg.addScaledVector(this.hist[this.hi], -1 / this.hist.length);
    this.hist[this.hi].copy(_v);
    this.avg.addScaledVector(_v, 1 / this.hist.length);
    this.lastP.copy(this.P);

    if ((coll[0] || coll[1]) && !this.disableMovement && this.launchT <= 0) {
      const s = this.avg.length();
      if (s > p.velLimit * this.scale) {
        const max = p.maxJump * this.speedMul * this.scale * this.mods.maxJump, mul = p.jumpMul * this.mods.jumpMul;
        if (s * mul > max) this.vel.copy(this.avg).multiplyScalar(max / s);
        else this.vel.copy(this.avg).multiplyScalar(mul);
      }
    }

    // unstick a hand that is far from where the controller really is
    this.headWorld(_h);
    for (let i = 0; i < 2; i++) {
      if (!coll[i]) continue;
      this.handTarget(i, cur[i]);
      if (cur[i].distanceTo(this.lastHand[i]) > p.unstick * this.scale) {
        _m.subVectors(cur[i], _h);
        const len = _m.length(), R = p.handR * this.scale;
        _m.multiplyScalar(Math.max(0, len - R) / Math.max(len, 1e-6));
        if (!phys.castSphere(_h, R * p.precision, _m, this._hit)) {
          this.lastHand[i].copy(cur[i]);
          coll[i] = false;
        }
      }
    }

    // real head pushed into a wall -> push the whole player back out
    this.headWorld(_h);
    phys.depenetrate(_h, p.headR * this.scale, _push);
    this.P.add(_push);

    for (let i = 0; i < 2; i++) {
      this.newContact[i] = coll[i] && !this.wasTouching[i];
      this.wasTouching[i] = this.touching[i] = coll[i];
    }
  }
}
const FIRST0 = new THREE.Vector3(), FIRST1 = new THREE.Vector3();
const CUR0 = new THREE.Vector3(), CUR1 = new THREE.Vector3();

// ---------------------------------------------------------------------------------------------
// Bot movement (and parking your monke in the stump while you're out of VR): run along the ground
// and hop. No climbing - bots don't get anything players don't have. Hands are animated so the
// arms swing like a running monke.
// ---------------------------------------------------------------------------------------------
export class GlideMover {
  constructor(phys, opts = {}) {
    this.phys = phys;
    this.pos = new THREE.Vector3(); // head centre
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.grounded = false;
    this.groundSurf = 1;
    this.coyote = 0;
    this.frozen = false;
    this.speedMul = 1;
    this.p = Object.assign(
      { hover: 0.95, speed: 4.6, sprint: 6.6, accel: 34, airAccel: 9, jump: 6.0, g: GRAVITY, headR: 0.15 },
      opts,
    );
    this.spheres = [
      { off: new THREE.Vector3(0, 0, 0), r: this.p.headR },
      { off: new THREE.Vector3(0, -0.42, 0), r: 0.24 },
    ];
    this.scale = 1;
    this.base = { hover: this.p.hover, headR: this.p.headR, speed: this.p.speed, sprint: this.p.sprint, jump: this.p.jump };
    // procedural hands
    this.hands = [new THREE.Vector3(), new THREE.Vector3()];
    this.handDown = [false, false];
    this.newContact = [false, false];
    this.phase = 0;
    this.reach = [0, 0];
    this.reachDir = [new THREE.Vector3(), new THREE.Vector3()];
    this.landed = false;
    this._hit = makeHit();
    this._contact = { normal: new THREE.Vector3(), surf: 0 };
    this.groundY = 0;
  }

  reset(head, yaw = this.yaw) {
    this.pos.copy(head);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    for (let i = 0; i < 2; i++) this.hands[i].copy(head).y -= 0.6;
  }

  // GT's size changers: everything scales round the feet (a 3x guardian stands 3x as tall and strides faster)
  setScale(s) {
    if (s === this.scale) return;
    const b = this.base, p = this.p;
    this.pos.y += b.hover * s - p.hover; // keep the feet on the ground
    this.scale = s;
    p.hover = b.hover * s;
    p.headR = b.headR * s;
    p.speed = b.speed * Math.sqrt(s);
    p.sprint = b.sprint * Math.sqrt(s);
    p.jump = b.jump * Math.sqrt(s);
    this.spheres[0].r = p.headR;
    this.spheres[1].off.set(0, -0.42 * s, 0);
    this.spheres[1].r = 0.24 * s;
  }
  forward(out) {
    return out.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
  }
  right(out) {
    return out.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
  }
  lookDir(out) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp);
  }

  update(dt, inp) {
    const p = this.p;
    dt = Math.min(dt, 1 / 30);
    const fwd = this.forward(F), right = this.right(R);
    let mx = inp.mx || 0, mz = inp.mz || 0;
    if (this.frozen) mx = mz = 0;
    const wish = W.set(0, 0, 0).addScaledVector(fwd, mz).addScaledVector(right, mx);
    if (wish.lengthSq() > 1) wish.normalize();
    const sprint = inp.sprint && mz > 0.2;
    const maxSpeed = (sprint ? p.sprint : p.speed) * this.speedMul;
    const jump = inp.jump && !this.frozen;

    // ground probe
    _m.set(0, -(p.hover + 0.3), 0);
    const wasGrounded = this.grounded;
    this.grounded = false;
    if (this.vel.y < 1.5 && this.phys.castSphere(this.pos, p.headR, _m, this._hit) && this._hit.normal.y > 0.55) {
      const gd = this._hit.t + p.headR;
      if (gd < p.hover + 0.15) {
        this.grounded = true;
        this.groundSurf = this._hit.surf;
        this.groundY = this.pos.y - gd;
        this.pos.y = damp(this.pos.y, this.pos.y + (p.hover - gd), 20, dt);
        if (this.vel.y < 0) this.vel.y = 0;
      }
    }
    this.landed = this.grounded && !wasGrounded;
    if (this.grounded) this.coyote = 0.12;
    else this.coyote -= dt;

    {
      const a = (this.grounded ? p.accel : p.airAccel) * dt;
      const tx = wish.x * maxSpeed, tz = wish.z * maxSpeed;
      const dx = tx - this.vel.x, dz = tz - this.vel.z;
      const dl = Math.hypot(dx, dz);
      if (this.grounded || wish.lengthSq() > 0.01) {
        const k = dl > a ? a / dl : 1;
        this.vel.x += dx * k;
        this.vel.z += dz * k;
      }
      if (!this.grounded) this.vel.y -= p.g * dt;
      if (jump && (this.grounded || this.coyote > 0)) {
        this.vel.y = p.jump * Math.sqrt(this.speedMul);
        this.grounded = false;
        this.coyote = 0;
        this.jumped = true;
      }
    }

    this.phys.slideMove(this.pos, this.spheres, _m.copy(this.vel).multiplyScalar(dt), this.vel, this._contact);
    phys_depen(this);
    this.animateHands(dt);
  }

  animateHands(dt) {
    const fwd = this.forward(F), right = this.right(R);
    const hs = Math.hypot(this.vel.x, this.vel.z), k = this.scale;
    const groundY = this.groundY + 0.06 * k;
    for (let i = 0; i < 2; i++) {
      const s = i === 0 ? -1 : 1;
      const t = T[i];
      let down = false;
      if (this.grounded) {
        if (hs > 0.3) {
          this.phase += (dt * hs * 1.25) / k;
          const ph = (this.phase + i * 0.5) % 1;
          _v.copy(this.vel).setY(0).normalize();
          if (ph < 0.5) {
            // planted: slides back under the body
            const kk = ph / 0.5;
            t.copy(this.pos).addScaledVector(_v, (0.55 - kk * 0.8) * k).addScaledVector(right, s * 0.3 * k);
            t.y = groundY;
            down = true;
          } else {
            const kk = (ph - 0.5) / 0.5;
            t.copy(this.pos).addScaledVector(_v, (-0.25 + kk * 0.8) * k).addScaledVector(right, s * 0.32 * k);
            t.y = groundY + Math.sin(kk * Math.PI) * 0.3 * k;
          }
        } else {
          t.copy(this.pos).addScaledVector(fwd, 0.32 * k).addScaledVector(right, s * 0.3 * k);
          t.y = groundY;
          down = true;
        }
      } else {
        this.phase += dt * 3;
        t.copy(this.pos).addScaledVector(right, s * 0.55 * k).addScaledVector(fwd, 0.15 * k);
        t.y += (0.05 + Math.sin(this.phase * 4 + i) * 0.08 + (this.vel.y > 0 ? -0.25 : 0.1)) * k;
      }
      if (this.reach[i] > 0) {
        this.reach[i] -= dt;
        const kr = Math.min(1, Math.sin(Math.min(1, (0.3 - this.reach[i]) / 0.3) * Math.PI) * 1.4);
        _w.copy(this.pos).addScaledVector(right, s * 0.22 * k).addScaledVector(this.reachDir[i], 1.25 * k);
        t.lerp(_w, kr);
        down = false;
      }
      this.hands[i].x = damp(this.hands[i].x, t.x, 22, dt);
      this.hands[i].y = damp(this.hands[i].y, t.y, 22, dt);
      this.hands[i].z = damp(this.hands[i].z, t.z, 22, dt);
      this.newContact[i] = down && !this.handDown[i];
      this.handDown[i] = down;
    }
  }

  punch(i, dir) {
    this.reach[i] = 0.3;
    this.reachDir[i].copy(dir);
  }
}
const F = new THREE.Vector3(), R = new THREE.Vector3(), W = new THREE.Vector3();
const T = [new THREE.Vector3(), new THREE.Vector3()];

function phys_depen(m) {
  for (const s of m.spheres) {
    _w.copy(m.pos).add(s.off);
    m.phys.depenetrate(_w, s.r, _push);
    m.pos.add(_push);
  }
}

export { clamp };
