import * as THREE from 'three';

// GT's holdables (its TransferrableObjects: the mod stick and every other item you take off your body) worn on GT's
// model, the way GT's own code moves them (EquipmentInteractor, InteractionPoint, TransferrableObject, DropZone - read
// from the rip's scripts, numbers from its scene):
//  - each hand grabs with the greater of grip and trigger: pressed past 0.75, let go under 0.65 (grabThreshold 0.7,
//    grabHysteresis 0.05); a grab needs that press while the CONTROLLER is inside one of the item's grab zones (its
//    InteractionPoints' collider bounds), and a hand that's already holding something can't grab
//  - either hand can take it, except the hand on the arm it's docked on; the other hand can take it straight out of
//    the holding hand (disableStealing is off)
//  - letting go: inside a body drop zone the item may dock on (its dockPositions) that isn't the releasing hand's own
//    arm and has nothing stored there, it moves there; otherwise it goes back where it was docked
//  - every move between dock and hand glides 0.2 s (interpTime): straight lines, linear in time
//  - a little buzz (tapHapticStrength / 8 for half of tapHapticDuration) when a free hand first hovers over it and
//    when it's grabbed
// State per item: h.state 'dock' | 'L' | 'R' (in that hand), h.zone the dock it's stored on (starts as its slot).

export const GRAB_ON = 0.75, GRAB_OFF = 0.65;
const INTERP = 0.2;
const TAP_BUZZ = [0.5 / 8, 25]; // strength, ms
// where each dock is on GT's body (BodyDockPositions' stow slots) and its flag in dockPositions
const STOW = { armLeft: 'forearm.L', armRight: 'forearm.R', chest: 'body_AnchorFront_StowSlot', backLeft: 'body_AnchorBackLeft_StowSlot', backRight: 'body_AnchorBackRight_StowSlot' };
const FLAG = { armLeft: 1, armRight: 2, chest: 4, backLeft: 8, backRight: 16 };
// the body's drop zones (DropZone capsules on GT's local rig: bone space, x mirrored; radius 0.5 / height 2 along the
// bone's y at their scale)
const DROP_ZONES = [
  { zone: 'armLeft', bone: 'forearm.L', c: [-0.0039, 0.206, -0.0407], half: 0.0964, r: 0.0964 },
  { zone: 'armRight', bone: 'forearm.R', c: [-0.0055, 0.206, -0.0407], half: 0.0964, r: 0.0964 },
  { zone: 'chest', bone: 'body', c: [-0.003, 0.462, 0.162], half: 0.0659, r: 0.0659 },
];
// the order items go out in over the network (by the slot they're worn in), and their zones' codes
const NET_SLOTS = ['armLeft', 'armRight', 'backLeft', 'backRight', 'chest'];
const NET_ZONES = [null, 'armLeft', 'armRight', 'chest'];

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3();
const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _box = new THREE.Box3();
const _tp = new THREE.Vector3(), _tq = new THREE.Quaternion(), _ts = new THREE.Vector3();

// a new holdable on an outfit (js/gtitems.js wearOutfit): docked on the slot it's worn in
export function newHoldable(id, slot, holder, anchors, hold) {
  return { id, slot, holder, anchors, zones: hold?.zones || [], dock: hold?.dock || FLAG[slot] || 0, state: 'dock', zone: slot, interp: 0, from: null, hover: false, wasHover: false };
}

// the anchor for where an item is now: its dock's stow slot, or the holding hand (GT's slot transforms where the rig
// has them: "slot:forearm.L", "slot:hand.R")
function anchorOf(h) {
  const bone = h.state === 'L' ? 'hand.L' : h.state === 'R' ? 'hand.R' : STOW[h.zone] || STOW[h.slot];
  return h.anchors.find((x) => x.bone === bone) || h.anchors.find((x) => x.bone === STOW[h.slot]) || h.anchors[0] || null;
}
export function place(worn, h, glide = true) {
  const holder = h.holder;
  if (glide && holder.parent) {
    holder.updateWorldMatrix(true, false);
    h.from = holder.matrixWorld.clone();
    h.interp = INTERP;
  } else h.interp = 0;
  const a = anchorOf(h);
  h.local = { pos: a?.pos || [0, 0, 0], rot: a?.rot || [0, 0, 0, 1], scale: a?.scale || [1, 1, 1] };
  const parent = worn.bones['slot:' + a?.bone] || worn.bones[a?.bone] || worn.bones.body;
  if (holder.parent !== parent) parent.add(holder);
  holder.position.fromArray(h.local.pos);
  holder.quaternion.fromArray(h.local.rot);
  holder.scale.fromArray(h.local.scale);
}
// move an item (state 'dock' | 'L' | 'R', zone): returns true if it changed. onChange(h, wasInHand) fires when it
// goes between hand and dock (GT's OnHeld / OnDocked: not when it only changes hands)
export function setHold(worn, h, state, zone = h.zone, onChange) {
  if (h.state === state && h.zone === zone) return false;
  const wasInHand = h.state !== 'dock';
  // one item per hand
  if (state !== 'dock') for (const o of worn.holdables) if (o !== h && o.state === state) setHold(worn, o, 'dock', o.zone, onChange);
  h.state = state;
  h.zone = zone;
  place(worn, h);
  if (wasInHand !== (state !== 'dock')) onChange?.(h, wasInHand);
  return true;
}
// every frame, after the bones have moved: the glides
export function updateHoldables(worn, dt) {
  for (const h of worn?.holdables || []) {
    if (h.interp <= 0) continue;
    h.interp = Math.max(0, h.interp - dt);
    const holder = h.holder, t = 1 - h.interp / INTERP;
    holder.position.fromArray(h.local.pos);
    holder.quaternion.fromArray(h.local.rot);
    holder.scale.fromArray(h.local.scale);
    if (h.interp <= 0) continue;
    // where it's going (in the world) and where it set off from: positions in a straight line, rotations slerped
    holder.parent.updateWorldMatrix(true, false);
    holder.updateMatrix();
    _m.multiplyMatrices(holder.parent.matrixWorld, holder.matrix).decompose(_tp, _tq, _ts);
    h.from.decompose(_p, _q, _s);
    _p.lerp(_tp, t);
    _q.slerp(_tq, t);
    _s.lerp(_ts, t);
    _inv.copy(holder.parent.matrixWorld).invert();
    _m.compose(_p, _q, _s).premultiply(_inv).decompose(holder.position, holder.quaternion, holder.scale);
  }
}

// is a point inside an item's grab zone (any of its InteractionPoints' world bounds)? Items without any: within 15 cm of
// the item
function inGrabZone(h, p) {
  h.holder.updateWorldMatrix(true, true);
  if (!h.zones.length) return _box.setFromObject(h.holder).distanceToPoint(p) < 0.15;
  // the zones are in the item's own space: its node (the holder's child), which its meshes sit in
  const node = h.holder.children[0] || h.holder;
  for (const z of h.zones) {
    _box.makeEmpty();
    if (z.sphere) {
      _a.fromArray(z.sphere).applyMatrix4(node.matrixWorld);
      _box.expandByPoint(_a);
      _box.expandByScalar(z.r * scaleOf(node));
    } else if (z.capsule) {
      _box.expandByPoint(_a.fromArray(z.capsule[0]).applyMatrix4(node.matrixWorld));
      _box.expandByPoint(_a.fromArray(z.capsule[1]).applyMatrix4(node.matrixWorld));
      _box.expandByScalar(z.r * scaleOf(node));
    } else if (z.box) for (const c of z.box) _box.expandByPoint(_a.fromArray(c).applyMatrix4(node.matrixWorld));
    if (_box.containsPoint(p)) return true;
  }
  return false;
}
const scaleOf = (o) => _s.setFromMatrixScale(o.matrixWorld).x;
// which body drop zone a point is in (the zone's capsule bounds), or null
function dropZoneAt(bones, p) {
  for (const z of DROP_ZONES) {
    const bone = bones[z.bone];
    if (!bone) continue;
    bone.updateWorldMatrix(true, false);
    _box.makeEmpty();
    _box.expandByPoint(_a.set(z.c[0], z.c[1] - z.half, z.c[2]).applyMatrix4(bone.matrixWorld));
    _box.expandByPoint(_a.set(z.c[0], z.c[1] + z.half, z.c[2]).applyMatrix4(bone.matrixWorld));
    _box.expandByScalar(z.r * scaleOf(bone));
    if (_box.containsPoint(p)) return z.zone;
  }
  return null;
}

// Your hands, every frame (local player only). hand 0 left / 1 right; pos: that controller's world position; value:
// max(grip, trigger); busy: the hand holds something else (the camera, a balloon). Returns the hand's grab state.
// buzz(hand, strength, ms); onChange as for setHold.
export function interact(worn, hand, pos, value, was, busy, buzz, onChange) {
  const grabbing = was ? value > GRAB_OFF : value > GRAB_ON;
  if (!worn?.holdables.length) return grabbing;
  const me = hand ? 'R' : 'L';
  const held = worn.holdables.find((h) => h.state === me);
  const justGrabbed = grabbing && !was, justReleased = !!held && !grabbing && was;
  const free = !held && !busy;
  if (free)
    for (const h of worn.holdables) {
      // not with the hand on the arm it's docked on (GT: OnGrab), and only while that hand's inside its grab zone
      if (h.state === 'dock' && h.zone === (hand ? 'armRight' : 'armLeft')) continue;
      if (!inGrabZone(h, pos)) continue;
      if (justGrabbed) {
        setHold(worn, h, me, h.zone, onChange);
        buzz?.(hand, ...TAP_BUZZ);
        break;
      }
      if (!h.wasHover) buzz?.(hand, ...TAP_BUZZ);
      h.hover = true;
    }
  if (justReleased) {
    // into a drop zone it may go on (not its own hand's arm, nothing else stored there), else back where it was
    const z = dropZoneAt(worn.bones, pos);
    let zone = held.zone;
    if (z && !(me === 'L' && z === 'armLeft') && !(me === 'R' && z === 'armRight') && held.dock & FLAG[z] && !worn.holdables.some((o) => o !== held && o.zone === z)) zone = z;
    setHold(worn, held, 'dock', zone, onChange);
  }
  return grabbing;
}
// end of a frame of interact() calls: hover is per frame (GT: wasHover = isHover; isHover = false)
export function endInteract(worn) {
  for (const h of worn?.holdables || []) {
    h.wasHover = h.hover;
    h.hover = false;
  }
}

// over the network: up to three items (in NET_SLOTS order), 4 bits each from bit 11 of the state's flags: where it is
// (0 docked, 1 left hand, 2 right hand) and the dock it's stored on (0 its own slot, then NET_ZONES)
function netOrder(worn) {
  return NET_SLOTS.map((s) => worn?.holdables.find((h) => h.slot === s)).filter(Boolean).slice(0, 3);
}
export function holdBits(worn) {
  let f = 0;
  netOrder(worn).forEach((h, i) => {
    const st = h.state === 'L' ? 1 : h.state === 'R' ? 2 : 0;
    const z = h.zone === h.slot ? 0 : Math.max(0, NET_ZONES.indexOf(h.zone));
    f |= (st | (z << 2)) << (11 + i * 4);
  });
  return f;
}
// someone else's: from their flags (bit 9 alone, from the sim's dummies: the first item in the right hand)
export function applyHoldBits(worn, flags, onChange) {
  const list = netOrder(worn);
  const any = (flags >> 11) & 0xfff;
  list.forEach((h, i) => {
    const b = (flags >> (11 + i * 4)) & 15;
    let state = ['dock', 'L', 'R', 'dock'][b & 3], zone = NET_ZONES[b >> 2] || h.slot;
    if (!any && flags & 512 && i === 0) (state = 'R'), (zone = h.slot);
    setHold(worn, h, state, zone, onChange);
  });
}
