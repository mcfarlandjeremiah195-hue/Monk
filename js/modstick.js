import * as THREE from 'three';
import { audio } from './audio.js';

// GT's mod stick (LBAAK, "Mod Stick Anchor.prefab" in the rip), doing what its prefab does - for the MOD STICK and its
// repaints (the FIRE and SILVER sticks), whoever holds one:
//  - taken from the forearm: SmallWoodTap_0 for everyone, a 0.2 s buzz (0.3) for you; put back: SFX_PlushieImpact02
//    (TransferrableObject OnHeldShared / OnHeldLocal / OnDockedShared, on SFX_OneShots at volume 0.35)
//  - spun: FingerFlexEvent2 on the holding hand's thumb - crossing 0.6 from under 0.01 - sets the SpinPivot animator's
//    Spin trigger: SciFiLaserBlaster_Spin, three turns about the stick's X through SpinPivot (0, 0.0042, 0.073) in 1 s.
//    A trigger set mid-spin waits and spins it again straight after. With it TentacleWhoosh_02 and a 0.75 s buzz (0.4).
//    It's networked: every client runs it from the holder's synced thumb.
//  - bonk: while it's held, its trigger capsule touching another player (CountDrivenEvents.Increment, synced): bonk_0
//    (volume 0.1) for everyone and a 0.2 s buzz (0.3) for the holder. Then it can't bonk again until it has left the
//    player and 0.25 s has gone by (LBAAK_PlayerCollisionExit -> GorillaIntervalTimer -> re-enables the enter trigger).
// Points are in the stick mesh's frame (the prefab's MOD STICK; x mirrored for glTF).

export const isModStick = (id) => String(id).split('~')[0] === 'LBAAK';

// SpinPivot's local x angle (degrees) at 60 fps through the 1 s clip
const SPIN = [0, 0.92, 3.72, 8.47, 15.24, 24.09, 35.07, 48.21, 63.54, 81.06, 100.74, 122.55, 146.39, 172.17, 199.75, 228.96, 259.61, 291.48, 324.33, 357.93, 392.02, 426.37, 460.73, 494.9, 528.68, 561.89, 594.38, 626.02, 656.71, 686.37, 714.92, 742.33, 768.57, 793.6, 817.43, 840.06, 861.49, 881.74, 900.83, 918.77, 935.59, 951.33, 966, 979.64, 992.27, 1003.93, 1014.64, 1024.43, 1033.33, 1041.37, 1048.58, 1054.97, 1060.58, 1065.43, 1069.55, 1072.95, 1075.66, 1077.7, 1079.09, 1079.85, 1080];
const PIVOT = new THREE.Vector3(0, 0.0042, 0.073);
const FLEX_ON = 0.6, FLEX_OFF = 0.01;
const BONK_A = new THREE.Vector3(-0.0008, 0.0025, 0.2692), BONK_B = new THREE.Vector3(0.0081, 0.0254, 0.4173), BONK_R = 0.0345;
const REARM = 0.25;
// another player's body for the bonk: head and torso spheres (the game's tag hitboxes, js/game.js)
const HEAD_R = 0.17, TORSO_R = 0.3, TORSO_DOWN = 0.43;

function play(kind, pos) {
  const m = audio.gt?.modstick;
  if (m?.[kind]) audio.playGT(m[kind], pos, kind === 'bonk' ? m.bonkVol : m.vol);
}
const _p = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _h = new THREE.Vector3(), _t = new THREE.Vector3();
const _seg = new THREE.Line3(), _m = new THREE.Matrix4(), _r = new THREE.Matrix4();

function state(h) {
  if (!h.ms) {
    let mesh = null;
    h.holder.traverse((o) => o.isMesh && !mesh && (mesh = o));
    mesh?.updateMatrix(); // (its matrix may not have been built from its position / rotation yet)
    h.ms = { mesh, base: mesh && mesh.matrix.clone(), spin: -1, queued: false, below: true, bonkArmed: true, touching: false, rearm: 0 };
  }
  return h.ms;
}
function pose(s, deg) {
  s.mesh.matrixAutoUpdate = false;
  if (deg === 0) s.mesh.matrix.copy(s.base);
  else s.mesh.matrix.copy(s.base).multiply(_m.makeTranslation(PIVOT.x, PIVOT.y, PIVOT.z)).multiply(_r.makeRotationX((deg * Math.PI) / 180)).multiply(_m.makeTranslation(-PIVOT.x, -PIVOT.y, -PIVOT.z));
  s.mesh.matrixWorldNeedsUpdate = true;
}
// the bonk capsule in world space (a, b)
function capsule(s) {
  s.mesh.updateWorldMatrix(true, false);
  _a.copy(BONK_A).applyMatrix4(s.mesh.matrixWorld);
  _b.copy(BONK_B).applyMatrix4(s.mesh.matrixWorld);
}

// taken in hand / put back (js/gorilla.js setStickHeld)
export function modStickHeld(av, h, held) {
  const s = state(h);
  h.holder.getWorldPosition(_p);
  play(held ? 'grab' : 'dock', _p);
  if (held) av.onHaptic?.(h.state === 'L' ? 0 : 1, 0.3, 200); // OnHeldLocal: PlayHapticsHeldItem, the holding hand
  else if (s.mesh) {
    // resetOnDocked
    s.spin = -1;
    s.queued = false;
    pose(s, 0);
  }
}
// someone else's stick bonked a player (their synced count changed)
export function modStickBonked(av) {
  for (const h of av.gtWorn?.holdables || []) {
    if (!isModStick(h.id) || h.state === 'dock') continue;
    const s = state(h);
    if (!s.mesh) continue;
    capsule(s);
    play('bonk', _p.addVectors(_a, _b).multiplyScalar(0.5));
  }
}

// every frame for each avatar. thumbs: [left, right] thumbs (0..1) - the holding hand's spins it; bodies: other players'
// heads (local player only - the holder's client finds bonks), each a Vector3
export function updateModSticks(av, dt, thumbs, bodies) {
  for (const h of av.gtWorn?.holdables || []) {
    if (!isModStick(h.id)) continue;
    const s = state(h);
    if (!s.mesh) continue;
    const hand = h.state === 'L' ? 0 : 1;
    const thumb = thumbs[hand];
    if (h.state === 'dock') {
      s.below = true;
      s.touching = false;
      continue;
    }
    // the thumb flick
    if (thumb >= FLEX_ON && s.below) {
      s.below = false;
      if (s.spin < 0) s.spin = 0;
      else s.queued = true;
      s.mesh.getWorldPosition(_p);
      play('spin', _p);
      av.onHaptic?.(hand, 0.4, 750);
    } else if (thumb < FLEX_OFF) s.below = true;
    if (s.spin >= 0) {
      s.spin += dt;
      if (s.spin >= 1) {
        s.spin = s.queued ? 0 : -1;
        s.queued = false;
      }
      const f = Math.max(0, s.spin) * 60, i = Math.min(SPIN.length - 2, Math.floor(f));
      pose(s, s.spin < 0 ? 0 : SPIN[i] + (SPIN[i + 1] - SPIN[i]) * (f - i));
    }
    // bonks (yours only)
    if (!bodies) continue;
    capsule(s);
    _seg.set(_a, _b);
    let hit = null;
    for (const head of bodies) {
      _h.copy(head);
      _t.copy(head).y -= TORSO_DOWN;
      if (_seg.closestPointToPoint(_h, true, _p).distanceTo(_h) < HEAD_R + BONK_R) hit = _p.clone();
      else if (_seg.closestPointToPoint(_t, true, _p).distanceTo(_t) < TORSO_R + BONK_R) hit = _p.clone();
      if (hit) break;
    }
    if (!hit && s.touching) s.rearm = REARM; // left the player: the timer starts
    if (s.rearm > 0 && (s.rearm -= dt) <= 0) {
      // the enter trigger back on: a player it's already in counts as entering
      s.bonkArmed = true;
      s.touching = false;
    }
    if (hit && !s.touching && s.bonkArmed) {
      s.bonkArmed = false;
      av.bonks = (av.bonks || 0) + 1;
      play('bonk', hit);
      av.onHaptic?.(hand, 0.3, 200);
    }
    s.touching = !!hit;
  }
}
