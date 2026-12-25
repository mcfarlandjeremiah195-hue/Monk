import * as THREE from 'three';

// GT's particle effects on the real maps (tools/unity-particles.mjs -> gt.json scenes.<forest|city>.fx): the fires
// (GT's are little plain coloured squares rising), falling leaves, goo drips, torches, embers... A small CPU particle
// engine running each Unity emitter's settings (shape, rate / bursts, lifetime, speed, size and colour over life,
// gravity, spin, a sprite sheet) and drawing every particle as a camera-facing square, one draw per sprite.
// Stretched particles (Unity's render mode 1: rain, sparks) are drawn as streaks along their velocity instead.
// Only the emitters in the zone you're in and near you run. Weather emitters (GT's rain over the forest) only rain
// near you, and each drop stops on the first thing under it.

const NEAR = 45; // m: emitters further than this sleep (and drop their particles)
const CAP = 6000; // particles per sprite batch
const G = 9.81;

const VERT = /* glsl */ `
attribute vec4 color4;
attribute float size;
attribute float angle;
attribute float frame;
uniform float screenH;
varying vec4 vColor;
varying float vAngle;
varying float vFrame;
#include <fog_pars_vertex>
void main() {
  vColor = vec4(pow(color4.rgb, vec3(2.2)), color4.a); // Unity's colours are gamma
  vAngle = angle;
  vFrame = frame;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  gl_PointSize = max(1.0, size * screenH * 0.5 * projectionMatrix[1][1] / max(0.05, -mvPosition.z));
  #include <fog_vertex>
}`;
const FRAG = /* glsl */ `
uniform sampler2D map;
uniform float hasMap;
uniform float cut;
uniform vec2 tiles;
varying vec4 vColor;
varying float vAngle;
varying float vFrame;
#include <fog_pars_fragment>
void main() {
  vec4 c = vColor;
  if (hasMap > 0.5) {
    vec2 p = gl_PointCoord - 0.5;
    float s = sin(vAngle), k = cos(vAngle);
    p = vec2(k * p.x - s * p.y, s * p.x + k * p.y) + 0.5;
    if (p.x < 0.0 || p.y < 0.0 || p.x > 1.0 || p.y > 1.0) discard;
    float f = floor(vFrame + 0.5);
    vec2 cell = vec2(mod(f, tiles.x), tiles.y - 1.0 - floor(f / tiles.x));
    c *= texture2D(map, (cell + vec2(p.x, 1.0 - p.y)) / tiles);
  }
  if (c.a < cut) discard;
  gl_FragColor = c;
  #include <fog_fragment>
  #include <colorspace_fragment>
}`;

const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _e = new THREE.Euler(), _m3 = new THREE.Matrix3(), _r = new THREE.Matrix4();

export class GTFx {
  constructor(scene, base) {
    this.scene = scene;
    this.base = base;
    this.emitters = [];
    this.batches = new Map();
    this.loader = new THREE.TextureLoader();
    this.tex = new Map();
    this.weather = { from: false, to: false, lerp: 0 }; // GT's weather now (main.js, from the day / night cycle)
  }
  // how much a weather emitter emits (1 = its full rate): GT's TimeOfDayDependentAudio for "raining" particles
  weatherRate(e) {
    const w = this.weather;
    if (e.weather !== 'rain') return 1;
    if (w.from && w.to) return 1;
    if (w.to) return Math.min(1, Math.max(0, w.lerp * 2 - 1));
    if (w.from) return 1 - Math.min(1, Math.max(0, w.lerp * 2));
    return 0;
  }
  // a zone's emitters (gt.json scenes.<zone>.fx)
  add(fx) {
    if (!fx?.emitters?.length) return;
    for (const e of fx.emitters) {
      const s = fx.specs[e.s];
      if (!s) continue;
      const M = new THREE.Matrix4().fromArray(e.m);
      const scale = new THREE.Vector3().setFromMatrixScale(M);
      const sh = s.shape;
      const R = sh ? new THREE.Matrix4().makeRotationFromEuler(_e.set(...sh.rot.map((d) => (d * Math.PI) / 180), 'YXZ')) : null;
      this.emitters.push({ weather: e.weather || null, s, tag: e.tag, M, N: new THREE.Matrix3().setFromMatrix4(M), pos: new THREE.Vector3().setFromMatrixPosition(M), scale: (Math.abs(scale.x) + Math.abs(scale.y) + Math.abs(scale.z)) / 3, R, batch: this.batchFor(s), ps: [], acc: 0, t: 0, age: 0, on: false, done: false, name: e.name });
    }
  }
  batchFor(s) {
    const tiles = s.uv ? [s.uv.x, s.uv.y] : [1, 1];
    if (s.render.mode === 1) return this.lineBatch(s);
    const key = (s.tex || '-') + '|' + s.blend + '|' + tiles.join('x');
    let b = this.batches.get(key);
    if (b) return b;
    const geo = new THREE.BufferGeometry();
    const attr = (name, n) => {
      const a = new THREE.BufferAttribute(new Float32Array(CAP * n), n);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    const pos = attr('position', 3), col = attr('color4', 4), size = attr('size', 1), angle = attr('angle', 1), frame = attr('frame', 1);
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { map: { value: null }, hasMap: { value: 0 }, cut: { value: s.blend === 'cut' ? 0.5 : 0.01 }, tiles: { value: new THREE.Vector2(...tiles) }, screenH: { value: 1000 } }]),
      vertexShader: VERT,
      fragmentShader: FRAG,
      fog: true,
      transparent: s.blend === 'alpha' || s.blend === 'add',
      depthWrite: s.blend === 'opaque' || s.blend === 'cut',
      blending: s.blend === 'add' ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    if (s.tex) {
      const t = this.tex.get(s.tex) || this.loader.load(this.base + s.tex);
      t.colorSpace = THREE.SRGBColorSpace;
      t.magFilter = THREE.NearestFilter; // GT's pixel look
      this.tex.set(s.tex, t);
      mat.uniforms.map.value = t;
      mat.uniforms.hasMap.value = 1;
    }
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = s.blend === 'add' || s.blend === 'alpha' ? 3 : 0;
    // the point size is in metres: needs the viewport's height (per eye in VR)
    const vp = new THREE.Vector4();
    points.onBeforeRender = (renderer) => {
      renderer.getCurrentViewport(vp);
      mat.uniforms.screenH.value = vp.w || renderer.domElement.height;
    };
    this.scene.add(points);
    b = { points, geo, pos, col, size, angle, frame, n: 0 };
    this.batches.set(key, b);
    return b;
  }

  // streaks: two points per particle, coloured, along its velocity
  lineBatch(s) {
    const key = 'line|' + (s.blend === 'add' ? 'add' : 'n');
    let b = this.batches.get(key);
    if (b) return b;
    const geo = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(CAP * 6), 3).setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.BufferAttribute(new Float32Array(CAP * 8), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', pos);
    geo.setAttribute('color', col);
    geo.setDrawRange(0, 0);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: s.blend === 'add' ? THREE.AdditiveBlending : THREE.NormalBlending, fog: true });
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    lines.renderOrder = 3;
    this.scene.add(lines);
    b = { lines: true, points: lines, geo, pos, col, n: 0 };
    this.batches.set(key, b);
    return b;
  }
  update(dt, cam, shown) {
    this.cam = cam;
    dt = Math.min(dt, 0.1);
    for (const b of this.batches.values()) b.n = 0;
    for (const e of this.emitters) {
      const want = (!shown || shown.has(e.tag)) && (!!e.weather || e.pos.distanceToSquared(cam) < NEAR * NEAR); // (the rain covers the forest)
      if (want !== e.on) {
        e.on = want;
        e.ps.length = 0;
        e.acc = 0;
        e.t = 0;
        e.age = 0;
        e.done = false;
        if (want && e.s.prewarm) for (let k = 0; k < Math.min(30, e.s.dur * 10); k++) this.step(e, 0.1);
      }
      if (!e.on) continue;
      this.step(e, dt);
      this.draw(e);
    }
    for (const b of this.batches.values()) {
      b.geo.setDrawRange(0, b.lines ? b.n * 2 : b.n);
      for (const a of b.lines ? [b.pos, b.col] : [b.pos, b.col, b.size, b.angle, b.frame]) {
        a.clearUpdateRanges?.();
        a.needsUpdate = true;
      }
      b.points.visible = b.n > 0;
    }
  }
  step(e, dt) {
    const s = e.s, sd = dt * s.speedMul;
    e.age += sd;
    // emission: the rate, and bursts each cycle of the system's duration
    if (!e.done && e.age >= s.delay) {
      const t0 = e.t;
      e.t += sd;
      e.acc += s.rate * sd * this.weatherRate(e);
      let n = Math.floor(e.acc);
      e.acc -= n;
      for (const b of s.bursts) if (b.t >= t0 && b.t < e.t) n += b.n;
      if (e.t >= s.dur) {
        if (s.loop) e.t -= s.dur;
        else e.done = true;
      }
      for (let k = 0; k < n && e.ps.length < Math.min(s.max, e.weather ? 3000 : 600); k++) this.emit(e);
    }
    // move
    const grav = G * s.grav;
    for (let i = e.ps.length - 1; i >= 0; i--) {
      const p = e.ps[i];
      p.age += sd;
      if (p.age >= p.life) {
        e.ps[i] = e.ps[e.ps.length - 1];
        e.ps.pop();
        continue;
      }
      p.v.y -= grav * sd;
      if (s.force) p.v.addScaledVector(p.force, sd);
      if (s.noise) p.v.set(p.v.x + (Math.random() - 0.5) * s.noise * sd * 4, p.v.y + (Math.random() - 0.5) * s.noise * sd * 4, p.v.z + (Math.random() - 0.5) * s.noise * sd * 4);
      p.p.addScaledVector(p.v, sd).addScaledVector(p.cv, sd);
      p.rot += p.spin * sd;
    }
  }
  emit(e) {
    const s = e.s, sh = s.shape, r = Math.random;
    const pos = new THREE.Vector3(), dir = new THREE.Vector3(0, 0, 1);
    if (sh) {
      const rad = sh.radius, th = sh.thick;
      switch (sh.type) {
        case 0:
        case 2: {
          dir.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
          if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
          dir.normalize();
          if (sh.type === 2) dir.z = Math.abs(dir.z);
          pos.copy(dir).multiplyScalar(rad * (1 - th * (1 - Math.cbrt(r()))));
          break;
        }
        case 4:
        case 7:
        case 8:
        case 9: {
          const a = r() * ((sh.arc * Math.PI) / 180), f = 1 - th * (1 - Math.sqrt(r())), tan = Math.tan((sh.angle * Math.PI) / 180);
          pos.set(Math.cos(a) * f * rad, Math.sin(a) * f * rad, 0);
          dir.set(Math.cos(a) * f * tan, Math.sin(a) * f * tan, 1).normalize();
          if (sh.type === 8 || sh.type === 9) pos.addScaledVector(dir, r() * sh.len);
          break;
        }
        case 5:
        case 15:
        case 16:
          pos.set(r() - 0.5, r() - 0.5, r() - 0.5);
          break;
        case 10:
        case 11: {
          const a = r() * ((sh.arc * Math.PI) / 180), f = sh.type === 11 ? 1 : 1 - th * (1 - Math.sqrt(r()));
          pos.set(Math.cos(a) * f * rad, Math.sin(a) * f * rad, 0);
          dir.set(Math.cos(a), Math.sin(a), 0);
          break;
        }
        case 12:
          pos.set((r() * 2 - 1) * rad, 0, 0);
          dir.set(0, 1, 0);
          break;
        case 6:
        case 13:
          if (sh.meshBox) {
            const [lo, hi] = sh.meshBox;
            pos.set(lo[0] + r() * (hi[0] - lo[0]), lo[1] + r() * (hi[1] - lo[1]), lo[2] + r() * (hi[2] - lo[2]));
          }
          dir.set(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
          break;
      }
      pos.multiply(_w.set(...sh.box)); // the shape's own scale (a box's size)
      pos.applyMatrix4(e.R).add(_w.set(...sh.pos));
      dir.applyMatrix4(_r.extractRotation(e.R));
    }
    // Unity space -> game space (x mirrored), then the emitter's place in the world
    pos.x = -pos.x;
    dir.x = -dir.x;
    pos.applyMatrix4(e.M);
    dir.applyMatrix3(e.N).normalize();
    // weather: only near you (it's a 75 x 100 m sheet of rain)
    if (e.weather && this.cam && Math.hypot(pos.x - this.cam.x, pos.z - this.cam.z) > 28) return;
    const k = s.scaling === 0 ? e.scale : 1;
    const speed = lerp(s.speed, r()) * k;
    const v = dir.multiplyScalar(speed);
    const cv = new THREE.Vector3();
    if (s.vel) {
      cv.set(-s.vel[0], s.vel[1], s.vel[2]);
      if (!s.velWorld) cv.applyMatrix3(e.N);
    }
    const c0 = s.color[0], c1 = s.color[1], u = r();
    let life = Math.max(0.05, lerp(s.life, r()));
    // a raindrop ends on the first roof / canopy / ground under it
    if (e.weather && this.phys && speed > 0) {
      const d = this.phys.ray(pos, _v.copy(v).normalize(), speed * life, this.hit || (this.hit = { pos: new THREE.Vector3(), normal: new THREE.Vector3() }));
      if (d < Infinity) life = Math.max(0.02, d / speed);
    }
    e.ps.push({
      p: pos,
      v,
      cv,
      force: s.force ? new THREE.Vector3(-s.force[0], s.force[1], s.force[2]) : null,
      age: 0,
      life,
      size: lerp(s.size, r()) * k,
      c: [0, 1, 2, 3].map((j) => (c0[j] + (c1[j] - c0[j]) * u) * s.tint[j]),
      rot: lerp(s.rot, r()),
      spin: s.spin * (r() < 0.5 ? -1 : 1),
    });
  }
  draw(e) {
    const s = e.s, b = e.batch;
    if (b.lines) return this.drawLines(e);
    for (const p of e.ps) {
      if (b.n >= CAP) return;
      const t = p.age / p.life, i = b.n++;
      const sz = s.sizeLife ? sample(s.sizeLife, t) : 1;
      b.pos.array[i * 3] = p.p.x;
      b.pos.array[i * 3 + 1] = p.p.y;
      b.pos.array[i * 3 + 2] = p.p.z;
      b.size.array[i] = p.size * sz;
      b.angle.array[i] = p.rot;
      const cl = s.colorLife;
      for (let j = 0; j < 4; j++) b.col.array[i * 4 + j] = p.c[j] * (cl ? sample4(cl, t, j) : 1);
      b.frame.array[i] = s.uv ? Math.floor(t * s.uv.cycles * s.uv.x * s.uv.y) % (s.uv.x * s.uv.y) : 0;
    }
  }
  // Unity's stretched billboards: as long as size x lengthScale + speed x velocityScale, trailing behind
  drawLines(e) {
    const s = e.s, b = e.batch, cl = s.colorLife;
    for (const p of e.ps) {
      if (b.n >= CAP) return;
      const t = p.age / p.life, i = b.n++;
      _w.copy(p.v).add(p.cv);
      const sp = _w.length() || 1;
      const len = p.size * (s.sizeLife ? sample(s.sizeLife, t) : 1) * s.render.lengthScale + sp * s.render.velScale;
      b.pos.array.set([p.p.x, p.p.y, p.p.z, p.p.x - (_w.x / sp) * len, p.p.y - (_w.y / sp) * len, p.p.z - (_w.z / sp) * len], i * 6);
      for (let k = 0; k < 2; k++)
        for (let j = 0; j < 4; j++) b.col.array[i * 8 + k * 4 + j] = (j < 3 ? Math.pow(p.c[j] * (cl ? sample4(cl, t, j) : 1), 2.2) : p.c[3] * (cl ? sample4(cl, t, 3) : 1) * (k ? 0.35 : 1));
    }
  }
  dispose() {
    for (const b of this.batches.values()) {
      this.scene.remove(b.points);
      b.geo.dispose();
      b.points.material.dispose();
    }
    for (const t of this.tex.values()) t.dispose();
    this.batches.clear();
    this.emitters = [];
  }
}
const lerp = (r, u) => r[0] + (r[1] - r[0]) * u;
// a curve of 6 samples over life (0, .2 ... 1)
function sample(a, t) {
  const f = Math.min(4.999, Math.max(0, t * 5)), i = Math.floor(f);
  return a[i] + (a[i + 1] - a[i]) * (f - i);
}
function sample4(a, t, j) {
  const f = Math.min(4.999, Math.max(0, t * 5)), i = Math.floor(f);
  return a[i][j] + (a[i + 1][j] - a[i][j]) * (f - i);
}
