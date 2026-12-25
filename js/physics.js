import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';

// Surface types drive tap sounds.
export const SURF = ['wood', 'grass', 'stone', 'metal', 'leaf', 'plastic', 'snow'];
export const SURF_ID = Object.fromEntries(SURF.map((s, i) => [s, i]));

export function surfFromName(name = '') {
  const n = name.toLowerCase();
  if (/leaf|leaves|bush/.test(n)) return SURF_ID.leaf;
  if (/snow|ice/.test(n)) return SURF_ID.snow;
  if (/ground|grass|dirt|riverbed/.test(n)) return SURF_ID.grass;
  if (/metal|rusty|slide|pipe/.test(n)) return SURF_ID.metal;
  if (/plastic|block|button|screen/.test(n)) return SURF_ID.plastic;
  if (/rock|cave|canyon|cement|stone|wall|mine/.test(n)) return SURF_ID.stone;
  return SURF_ID.wood;
}

const EPS = 1e-4;
const MIN_STEP = 0.001;
const SKIN = 0.002;

const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _rem = new THREE.Vector3();
const _tri = new THREE.Triangle();
const _fa = new THREE.Vector3(), _fb = new THREE.Vector3(), _fc = new THREE.Vector3(), _fb2 = new THREE.Vector3();

// Collects world-space triangles, then builds one BVH for fast closest-point queries.
export class CollisionBuilder {
  constructor() {
    this.pos = [];
    this.idx = [];
    this.surf = [];
  }
  addGeometry(geometry, matrixWorld, surf) {
    const p = geometry.attributes.position;
    const base = this.pos.length / 3;
    for (let i = 0; i < p.count; i++) {
      _a.fromBufferAttribute(p, i).applyMatrix4(matrixWorld);
      this.pos.push(_a.x, _a.y, _a.z);
      this.surf.push(surf);
    }
    if (geometry.index) {
      const ix = geometry.index.array;
      for (let i = 0; i < ix.length; i++) this.idx.push(ix[i] + base);
    } else {
      for (let i = 0; i < p.count; i++) this.idx.push(base + i);
    }
  }
  addMesh(mesh, surf) {
    mesh.updateWorldMatrix(true, false);
    this.addGeometry(mesh.geometry, mesh.matrixWorld, surf);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('surf', new THREE.Uint8BufferAttribute(this.surf, 1));
    const vCount = this.pos.length / 3;
    g.setIndex(vCount > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    return new PhysicsWorld(g);
  }
}

export class PhysicsWorld {
  // bvh: a ready-made tree for geometry (the real GT maps ship theirs prebuilt); more: other {geometry, bvh} parts
  // searched too (GT's "forest with City" zone is both maps' collision at once)
  constructor(geometry, bvh = null, more = []) {
    this.geometry = geometry;
    this.bvh = bvh || (geometry.index.count ? new MeshBVH(geometry, { maxLeafTris: 8 }) : null);
    this.parts = [{ geometry, bvh: this.bvh }, ...more].filter((p) => p.bvh);
    this._q = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };
    this.queries = 0;
    this.blockers = []; // solid boxes that can be switched off (addBlocker)
  }

  // A solid box outside the BVH, so it can come and go (the TRUSTED booth's barrier). c = centre, ax = 3 unit
  // axes, h = half sizes along them; set .on = false to let things through.
  addBlocker(c, ax, h, surf = 0) {
    const b = { c: c.clone(), ax: ax.map((a) => a.clone().normalize()), h: [...h], surf, on: true };
    this.blockers.push(b);
    return b;
  }
  removeBlocker(b) {
    const i = this.blockers.indexOf(b);
    if (i >= 0) this.blockers.splice(i, 1);
  }

  faceNormal(face, out, geometry = this.geometry) {
    const ix = geometry.index, pos = geometry.attributes.position;
    _fa.fromBufferAttribute(pos, ix.getX(face * 3));
    _fb.fromBufferAttribute(pos, ix.getX(face * 3 + 1));
    _fc.fromBufferAttribute(pos, ix.getX(face * 3 + 2));
    _tri.set(_fa, _fb, _fc);
    return _tri.getNormal(out);
  }
  faceSurf(face, geometry = this.geometry) {
    return geometry.attributes.surf.getX(geometry.index.getX(face * 3));
  }

  // Closest surface within maxDist. Fills out {dist, point, normal (points from surface to p), surf}; false if nothing.
  // Inside a blocker, dist is minus the depth and normal points out the nearest face. faces: out.back too - whether p is
  // behind the face it's nearest (inside something, as the mesh's winding has it)
  closest(p, maxDist, out, faces = false) {
    let found = false;
    for (const part of this.parts) {
      this.queries++;
      const limit = found ? Math.min(maxDist, out.dist) : maxDist;
      const q = part.bvh.closestPointToPoint(p, this._q, 0, limit);
      // the BVH can hand back a farther triangle than maxDist; treat that as "nothing in range"
      if (q && q.distance <= limit) {
        out.dist = q.distance;
        out.point.copy(q.point);
        if (q.distance > 1e-6) out.normal.subVectors(p, q.point).divideScalar(q.distance);
        else this.faceNormal(q.faceIndex, out.normal, part.geometry);
        out.surf = this.faceSurf(q.faceIndex, part.geometry);
        if (faces) out.back = q.distance > 1e-6 && this.faceNormal(q.faceIndex, _fb2, part.geometry).dot(out.normal) < 0;
        found = true;
      }
    }
    for (const b of this.blockers)
      if (b.on && boxClosest(b, p, found ? out.dist : maxDist, out)) {
        found = true;
        out.back = false;
      }
    return found;
  }

  // Sphere cast by sphere tracing the unsigned distance field of the mesh.
  // hit: {t, pos (sphere centre at contact), normal, dist (surface distance at pos), surf}
  castSphere(start, r, move, hit) {
    let len = move.length();
    if (len < 1e-9) {
      _d.set(0, -1, 0);
      len = 0;
    } else _d.copy(move).divideScalar(len);
    const c = hit._c || (hit._c = { point: new THREE.Vector3(), normal: new THREE.Vector3(), dist: 0, surf: 0 });
    let t = 0;
    for (let i = 0; i < 64; i++) {
      _p.copy(start).addScaledVector(_d, t);
      const remaining = len - t;
      if (!this.closest(_p, r + remaining + 0.01, c)) return false;
      const gap = c.dist - r;
      if (gap < EPS) {
        const dn = _d.dot(c.normal);
        const into = dn < -0.02 || (gap < -0.004 && dn < 0.05);
        if (into) {
          hit.t = t;
          hit.pos.copy(_p);
          hit.normal.copy(c.normal);
          hit.dist = c.dist;
          hit.surf = c.surf;
          return true;
        }
        t += MIN_STEP;
      } else t += Math.max(gap, MIN_STEP);
      if (t > len) return false;
    }
    return false;
  }

  // Push a sphere out of geometry. Returns the push vector (added to p in place).
  depenetrate(p, r, outPush) {
    outPush.set(0, 0, 0);
    const c = this._dep || (this._dep = { point: new THREE.Vector3(), normal: new THREE.Vector3(), dist: 0, surf: 0 });
    for (let i = 0; i < 4; i++) {
      if (!this.closest(p, r, c)) break;
      const k = r - c.dist + SKIN * 0.5;
      p.addScaledVector(c.normal, k);
      outPush.addScaledVector(c.normal, k);
    }
    return outPush;
  }

  // Move a set of spheres (offsets from pos) by `move`, sliding along surfaces. Adjusts vel on contact.
  // Returns the last contact normal (or null).
  slideMove(pos, spheres, move, vel, contact) {
    _rem.copy(move);
    let touched = false;
    const h = this._sh || (this._sh = { pos: new THREE.Vector3(), normal: new THREE.Vector3(), t: 0, dist: 0, surf: 0 });
    const best = this._sb || (this._sb = { pos: new THREE.Vector3(), normal: new THREE.Vector3(), t: 0, dist: 0, surf: 0, r: 0 });
    for (let iter = 0; iter < 4; iter++) {
      const len = _rem.length();
      if (len < 1e-7) break;
      let found = false;
      best.t = Infinity;
      for (const s of spheres) {
        _b.copy(pos).add(s.off);
        if (this.castSphere(_b, s.r, _rem, h) && h.t < best.t) {
          found = true;
          best.t = h.t;
          best.normal.copy(h.normal);
          best.dist = h.dist;
          best.r = s.r;
          best.surf = h.surf;
        }
      }
      if (!found) {
        pos.add(_rem);
        break;
      }
      touched = true;
      // advance to contact, then sit exactly SKIN off the surface
      pos.addScaledVector(_rem, best.t / len);
      pos.addScaledVector(best.normal, best.r + SKIN - best.dist);
      _rem.multiplyScalar(1 - best.t / len);
      const rn = _rem.dot(best.normal);
      if (rn < 0) _rem.addScaledVector(best.normal, -rn);
      if (vel) {
        const vn = vel.dot(best.normal);
        if (vn < 0) vel.addScaledVector(best.normal, -vn);
      }
      if (contact) {
        contact.normal.copy(best.normal);
        contact.surf = best.surf;
      }
    }
    return touched;
  }

  // Thin ray as a tiny sphere cast. Returns distance or Infinity.
  ray(origin, dir, maxDist, hit) {
    _n.copy(dir).multiplyScalar(maxDist);
    return this.castSphere(origin, 0.01, _n, hit) ? hit.t : Infinity;
  }
}

// closest point on an oriented box, if nearer than limit (fills out like PhysicsWorld.closest)
const _l = [0, 0, 0];
function boxClosest(b, p, limit, out) {
  _a.subVectors(p, b.c);
  let d2 = 0, inside = true;
  for (let i = 0; i < 3; i++) {
    const l = _a.dot(b.ax[i]);
    _l[i] = l;
    if (Math.abs(l) > b.h[i]) {
      inside = false;
      const e = Math.abs(l) - b.h[i];
      d2 += e * e;
    }
  }
  if (!inside) {
    const d = Math.sqrt(d2);
    if (d >= limit) return false;
    out.point.copy(b.c);
    for (let i = 0; i < 3; i++) out.point.addScaledVector(b.ax[i], Math.max(-b.h[i], Math.min(b.h[i], _l[i])));
    out.dist = d;
    out.normal.subVectors(p, out.point).divideScalar(Math.max(d, 1e-9));
  } else {
    let k = 0;
    for (let i = 1; i < 3; i++) if (b.h[i] - Math.abs(_l[i]) < b.h[k] - Math.abs(_l[k])) k = i;
    const depth = b.h[k] - Math.abs(_l[k]);
    out.normal.copy(b.ax[k]).multiplyScalar(_l[k] < 0 ? -1 : 1);
    out.point.copy(p).addScaledVector(out.normal, depth);
    out.dist = -depth;
  }
  out.surf = b.surf;
  return true;
}

export function makeHit() {
  return { pos: new THREE.Vector3(), normal: new THREE.Vector3(), t: 0, dist: 0, surf: 0 };
}
