import * as THREE from 'three';
import { SURF } from './physics.js';
import { clamp } from './util.js';

// Synthesized with WebAudio - no sound files to download. On the real GT maps it plays Gorilla Tag's own sounds
// instead (sounds/gt/ from tools/gt-sounds.mjs, local only): each surface's hand tap by GT's surface index (the
// collision carries it), the keyboard / button clicks, the forest's bird ambience, and the looping sound sources GT
// placed around the active zone (fires, ...).
const TAP = {
  wood: { f: 180, nf: 950, q: 2.2, d: 0.07, ng: 0.55 },
  grass: { f: 95, nf: 420, q: 0.7, d: 0.1, ng: 0.7 },
  stone: { f: 240, nf: 1900, q: 3, d: 0.05, ng: 0.6 },
  metal: { f: 520, nf: 2600, q: 9, d: 0.16, ng: 0.35 },
  leaf: { f: 0, nf: 3200, q: 0.6, d: 0.16, ng: 0.5 },
  plastic: { f: 330, nf: 1500, q: 4, d: 0.05, ng: 0.45 },
  snow: { f: 70, nf: 900, q: 0.5, d: 0.14, ng: 0.8 },
};

class GameAudio {
  constructor() {
    this.ctx = null;
    this.volume = 0.8;
    this._m = new THREE.Matrix4();
    this._p = new THREE.Vector3();
    this._f = new THREE.Vector3();
    this._u = new THREE.Vector3();
    this.mutedPosts = new Set(); // zones whose music posts are muted (js/soundpost.js)
  }
  init() {
    if (this.ctx) return this.resume();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
    this.sfx = this.ctx.createGain();
    this.sfx.connect(this.master);
    this.amb = this.ctx.createGain();
    this.amb.gain.value = 0.22;
    this.amb.connect(this.master);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.startAmbience();
    if (this.gt) this.preloadGT();
  }
  resume() {
    if (this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }
  setVolume(v) {
    this.volume = v;
    if (this.master) this.master.gain.value = v;
  }

  listen(camera) {
    if (!this.ctx) return;
    const L = this.ctx.listener;
    camera.matrixWorld.decompose(this._p, Q, S);
    this._f.set(0, 0, -1).applyQuaternion(Q);
    this._u.set(0, 1, 0).applyQuaternion(Q);
    if (L.positionX) {
      const t = this.ctx.currentTime;
      L.positionX.setValueAtTime(this._p.x, t);
      L.positionY.setValueAtTime(this._p.y, t);
      L.positionZ.setValueAtTime(this._p.z, t);
      L.forwardX.setValueAtTime(this._f.x, t);
      L.forwardY.setValueAtTime(this._f.y, t);
      L.forwardZ.setValueAtTime(this._f.z, t);
      L.upX.setValueAtTime(this._u.x, t);
      L.upY.setValueAtTime(this._u.y, t);
      L.upZ.setValueAtTime(this._u.z, t);
    } else {
      L.setPosition(this._p.x, this._p.y, this._p.z);
      L.setOrientation(this._f.x, this._f.y, this._f.z, this._u.x, this._u.y, this._u.z);
    }
  }

  out(pos) {
    if (!pos) return this.sfx;
    const p = this.ctx.createPanner();
    p.panningModel = 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = 1.2;
    p.maxDistance = 60;
    p.rolloffFactor = 1.3;
    if (p.positionX) {
      p.positionX.value = pos.x;
      p.positionY.value = pos.y;
      p.positionZ.value = pos.z;
    } else p.setPosition(pos.x, pos.y, pos.z);
    p.connect(this.sfx);
    return p;
  }

  env(g, t, peak, attack, decay) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }
  noiseBurst(out, t, { type = 'bandpass', f = 1000, q = 1, gain = 0.5, attack = 0.002, decay = 0.08, sweepTo = 0 }) {
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const flt = c.createBiquadFilter();
    flt.type = type;
    flt.frequency.setValueAtTime(f, t);
    if (sweepTo) flt.frequency.exponentialRampToValueAtTime(sweepTo, t + attack + decay);
    flt.Q.value = q;
    const g = c.createGain();
    this.env(g, t, gain, attack, decay);
    src.connect(flt).connect(g).connect(out);
    src.start(t, Math.random() * 0.8, attack + decay + 0.05);
  }
  tone(out, t, { f = 440, to = 0, type = 'sine', gain = 0.3, attack = 0.005, decay = 0.2 }) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + attack + decay);
    const g = c.createGain();
    this.env(g, t, gain, attack, decay);
    o.connect(g).connect(out);
    o.start(t);
    o.stop(t + attack + decay + 0.05);
  }

  // ---------------------------------------------------------------- Gorilla Tag's own sounds
  async useGT(base) {
    this.gtKind = null;
    if (base === this.gtBase) return;
    this.gtBase = base;
    this.gt = null;
    this.gtBuf = new Map();
    this.setLoops([]);
    if (!base) return this.setAmbient('synth');
    try {
      this.gt = await fetch(base + 'index.json').then((r) => (r.ok ? r.json() : null));
    } catch {
      this.gt = null;
    }
    if (this.ctx && this.gt) this.preloadGT();
  }
  preloadGT() {
    const g = this.gt;
    for (const c of new Set([...g.surfaces.map((x) => x.clip), g.ui.key, g.ui.button, ...g.tag.freeze, g.tag.unfreeze])) this.gtClip(c);
    for (const v of [...Object.values(g.guardian || {}), ...Object.values(g.paintbrawl || {})]) for (const c of [v].flat()) this.gtClip(c);
    for (const c of Object.values(g.modstick || {})) if (typeof c === 'string') this.gtClip(c);
    this.gtClip(g.ambient.day, () => this.setAmbient('gt'));
    if (this.pendingLoops) this.setLoops(this.pendingLoops);
    this.pendingLoops = null;
  }
  // the zone you're in (its root pieces): GT's sound sources there
  zoneLoops(show) {
    this.zoneShow = show;
    if (!this.gt) return;
    // (a SoundPost* source is a music post - GT's SynchedMusicController - which its mute button can silence)
    const tod = (this.gt.tod || []).filter((t) => show.has(t.tag)).flatMap((t) => t.sources.map((s) => ({ ...s, tod: t.volumes, weather: t.weather ?? 2, post: /^SoundPost/.test(t.name) ? t.tag : null })));
    this.setLoops([...this.gt.loops.filter((l) => show.has(l.tag)), ...tod]);
  }
  // a decoded clip, null while it loads (then onReady), false if it can't be had
  gtClip(name, onReady) {
    if (!name || !this.ctx || !this.gtBase) return false;
    const b = this.gtBuf.get(name);
    if (b || b === false) return b;
    if (b === undefined) {
      this.gtBuf.set(name, null);
      const base = this.gtBase;
      fetch(base + name)
        .then((r) => r.arrayBuffer())
        .then((a) => this.ctx.decodeAudioData(a))
        .then((buf) => {
          if (base !== this.gtBase) return;
          this.gtBuf.set(name, buf);
          onReady?.(buf);
        })
        .catch(() => base === this.gtBase && this.gtBuf.set(name, false));
    }
    return null;
  }
  playGT(name, pos, gain, rate = 1) {
    const buf = this.gtClip(name);
    if (!buf) return false;
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g).connect(this.out(pos));
    src.start();
    return true;
  }
  // the ambient bed: 'synth' (wind noise + chirps) or 'gt' (GT's forest birds loop; none when the rip has GT's own
  // time-of-day sources: the birds are three of those)
  setAmbient(kind) {
    if (!this.ctx || kind === this.ambKind) return;
    this.ambKind = kind;
    this.gtAmb?.stop();
    this.gtAmb = null;
    if (kind === 'gt' && this.gt && !this.gt.tod?.length) {
      const buf = this.gtClip(this.gt.ambient.day);
      if (!buf) return;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = this.ctx.createGain();
      g.gain.value = 1.6;
      src.connect(g).connect(this.amb);
      src.start();
      this.gtAmb = src;
    }
    if (this.synthAmb) this.synthAmb.gain.value = kind === 'gt' ? 0 : 0.35;
  }
  // one of GT's clips for a game event (sounds/gt/index.json, e.g. guardian.slap = a list to pick from) at pos (null:
  // in your head); false if there's none (or it's still loading)
  gtEvent(group, kind, pos, gain = 0.6) {
    const list = this.gt?.[group]?.[kind];
    const clip = Array.isArray(list) ? list[Math.floor(Math.random() * list.length)] : list;
    return !!clip && this.playGT(clip, pos, gain);
  }
  // GT's time of day (step index, 0..1 into it): the time-of-day sources follow it
  // (rainFrom / rainTo: GT's weather this step and the next)
  setTime(index, lerp, rainFrom = false, rainTo = false) {
    this.time = { index, lerp, rainFrom, rainTo };
    for (const l of this.loops || []) if (l.tod) l.gain.gain.value = this.loopVol(l);
  }
  // a loop's volume now: its time-of-day volume (or its own), none while its music post is muted
  loopVol(l) {
    if (l.post && this.mutedPosts.has(l.post)) return 0;
    return l.tod ? this.todVolume(l.tod, l.weather) : l.vol;
  }
  // a music post's mute button (js/soundpost.js): that zone's music off (or on again), for you only
  setMusicMuted(tag, on) {
    if (on) this.mutedPosts.add(tag);
    else this.mutedPosts.delete(tag);
    for (const l of this.loops || []) if (l.post === tag) l.gain.gain.value = this.loopVol(l);
  }
  // TimeOfDayDependentAudio: from the last step's volume to this one's over the first 5% of the step; a set for one
  // weather (0 clear, 1 rain; 2 any) fades in / out over a step when the weather changes, silent in the other
  todVolume(v, weather = 2) {
    const n = v.length, t = this.time;
    if (!t || !n) return 0;
    const i = t.index % n;
    const cur = t.rainFrom ? 1 : 0, nxt = t.rainTo ? 1 : 0;
    if (weather !== 2 && weather !== cur && weather !== nxt) return 0;
    if (weather === 2 || cur === nxt) return THREE.MathUtils.lerp(v[(i - 1 + n) % n], v[i], clamp(t.lerp * 20, 0, 1));
    if (weather === nxt) return THREE.MathUtils.lerp(0, v[(i + 1) % n], t.lerp);
    return THREE.MathUtils.lerp(v[i], 0, t.lerp);
  }
  // GT's looping sound sources for the zone you're in: [{clip, pos, vol, min, max, spatial, tod?}] (tod: a volume
  // per day / night step instead of vol)
  setLoops(list) {
    for (const l of this.loops || []) l.src?.stop();
    this.loops = [];
    if (!this.ctx) return (this.pendingLoops = list);
    clearTimeout(this.loopRetry);
    let waiting = false;
    for (const l of list) {
      const buf = this.gtClip(l.clip);
      if (buf === false) continue;
      if (!buf) {
        waiting = true; // still loading: try the whole set again in a moment
        continue;
      }
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = this.ctx.createGain();
      g.gain.value = this.loopVol(l);
      // Unity's spatial blend: that much through the panner, the rest heard the same everywhere
      const s = l.spatial ?? 1, flat = s < 1 ? this.ctx.createGain() : null;
      if (flat) {
        flat.gain.value = 1 - s;
        g.connect(flat).connect(this.sfx);
      }
      const p = this.ctx.createPanner();
      p.panningModel = 'equalpower';
      p.distanceModel = 'linear'; // Unity's linear rolloff: full at min, silent at max
      p.refDistance = Math.max(0.1, l.min);
      p.maxDistance = Math.max(l.min + 0.1, l.max);
      p.rolloffFactor = 1;
      if (p.positionX) {
        p.positionX.value = l.pos[0];
        p.positionY.value = l.pos[1];
        p.positionZ.value = l.pos[2];
      } else p.setPosition(...l.pos);
      src.connect(g);
      if (s < 1) {
        const sp = this.ctx.createGain();
        sp.gain.value = s;
        g.connect(sp).connect(p).connect(this.sfx);
      } else g.connect(p).connect(this.sfx);
      src.start(this.ctx.currentTime, Math.random() * buf.duration);
      this.loops.push({ ...l, src, gain: g });
    }
    if (waiting) this.loopRetry = setTimeout(() => this.setLoops(list), 1000);
  }

  // other players' taps arrive as one of the 7 sound kinds (3 bits): a GT surface index -> its kind, and back to a
  // GT clip of that kind on the real maps
  netSurf(surf) {
    if (!this.gtSurf || !this.gt) return surf & 7;
    if (!this.gtKind) {
      const kind = (n) => {
        n = n.toLowerCase();
        if (/leaf|leaves|bush|hay|plant|vine/.test(n)) return 4;
        if (/snow|ice/.test(n)) return 6;
        if (/ground|grass|dirt|pit|cactus|tree/.test(n)) return 1;
        if (/metal|rusty|slide|pipe|bronze|cymbal|drum|tire/.test(n)) return 3;
        if (/plastic|block|button|key|pillow|crystal|window|light|mirror|holiday|shiny/.test(n)) return 5;
        if (/rock|cave|canyon|cement|stone|wall|mine|tomb/.test(n)) return 2;
        return 0;
      };
      this.gtKind = this.gt.surfaces.map((x) => kind(x.name));
    }
    return this.gtKind[surf] ?? 0;
  }
  tapNet(pos, kind, strength) {
    if (this.gtSurf && this.gt) {
      const CLIP = ['woodhandtap.ogg', 'grassrockhandtap.ogg', this.gt.surfaces[0].clip, 'metalhandtap.ogg', 'leafcrunch.ogg', 'crystalhandtap.ogg', 'snowstep.ogg'];
      if (this.playGT(CLIP[kind] || CLIP[0], pos, clamp(0.1 + strength * 0.55, 0.06, 0.7), 0.95 + Math.random() * 0.1)) return;
    }
    this.tap(pos, kind, strength);
  }
  // freeze tag: GT's winter tag sounds
  freezeTag(kind, pos, self) {
    if (!this.ctx) return;
    const g = this.gt?.tag;
    if (this.gt && g) {
      const clip = kind === 'thaw' ? g.unfreeze : g.freeze[Math.floor(Math.random() * g.freeze.length)];
      if (this.playGT(clip, self ? null : pos, self ? 0.6 : 0.45)) return;
    }
    if (kind === 'thaw') this.jingle('join');
    else this.tagged(pos, self);
  }

  // hand hitting a surface
  tap(pos, surf, strength = 0.6) {
    if (!this.ctx) return;
    if (this.gtSurf && this.gt) {
      const s = this.gt.surfaces[surf] || this.gt.surfaces[0];
      if (this.playGT(s.clip, pos, clamp(0.1 + strength * 0.55, 0.06, 0.7), 0.95 + Math.random() * 0.1)) return;
    }
    const m = TAP[typeof surf === 'number' ? SURF[surf] : surf] || TAP.wood;
    const t = this.ctx.currentTime;
    const out = this.out(pos);
    const v = clamp(0.12 + strength * 0.5, 0.08, 0.85);
    const j = 0.9 + Math.random() * 0.2;
    if (m.f) this.tone(out, t, { f: m.f * j, to: m.f * 0.55 * j, gain: v, decay: m.d * 1.4 });
    this.noiseBurst(out, t, { f: m.nf * j, q: m.q, gain: v * m.ng, decay: m.d });
  }
  // you got tagged / someone got tagged near you
  tagged(pos, self = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const out = this.out(self ? null : pos);
    this.tone(out, t, { f: 160, to: 55, gain: self ? 0.6 : 0.45, decay: 0.45 });
    this.noiseBurst(out, t, { type: 'lowpass', f: 3000, sweepTo: 300, q: 0.8, gain: self ? 0.45 : 0.35, decay: 0.6 });
    this.noiseBurst(out, t + 0.05, { type: 'highpass', f: 4000, q: 0.5, gain: 0.12, decay: 0.5 });
  }
  // soft "jelly" sine bloop for buttons
  bloop(pitch = 1) {
    if (!this.ctx) return;
    if (this.gtSurf && this.gt && this.playGT(this.gt.ui.button, null, 0.5, pitch)) return;
    const t = this.ctx.currentTime;
    this.tone(this.sfx, t, { f: 520 * pitch, to: 780 * pitch, gain: 0.22, attack: 0.008, decay: 0.16 });
    this.tone(this.sfx, t + 0.02, { f: 1040 * pitch, to: 1300 * pitch, gain: 0.05, attack: 0.01, decay: 0.1 });
  }
  key() {
    if (!this.ctx) return;
    if (this.gtSurf && this.gt && this.playGT(this.gt.ui.key, null, 0.6)) return;
    const t = this.ctx.currentTime;
    this.noiseBurst(this.sfx, t, { f: 2400, q: 3, gain: 0.25, decay: 0.03 });
    this.tone(this.sfx, t, { f: 900, to: 700, gain: 0.08, decay: 0.04 });
  }
  jingle(kind) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const notes = { start: [523, 659, 784, 1047], end: [784, 659, 523, 392], join: [523, 784], leave: [659, 440] }[kind] || [600];
    notes.forEach((f, i) => this.tone(this.sfx, t + i * 0.11, { f, to: f * 1.02, gain: 0.18, attack: 0.01, decay: 0.28 }));
  }
  // a report for the owner: n dings (a mod's 1, a dev's 2)
  ding(n = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (let i = 0; i < n; i++) {
      this.tone(this.sfx, t + i * 0.4, { f: 1318, to: 1310, gain: 0.35, attack: 0.004, decay: 0.9 });
      this.tone(this.sfx, t + i * 0.4, { f: 2637, to: 2630, gain: 0.12, attack: 0.004, decay: 0.5 });
    }
  }
  jump() {
    if (!this.ctx) return;
    this.noiseBurst(this.sfx, this.ctx.currentTime, { type: 'lowpass', f: 600, q: 0.7, gain: 0.12, decay: 0.12 });
  }

  startAmbience() {
    const c = this.ctx;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const flt = c.createBiquadFilter();
    flt.type = 'lowpass';
    flt.frequency.value = 380;
    const g = c.createGain();
    g.gain.value = this.ambKind === 'gt' ? 0 : 0.35;
    this.synthAmb = g;
    const lfo = c.createOscillator();
    lfo.frequency.value = 0.07;
    const lg = c.createGain();
    lg.gain.value = 0.2;
    lfo.connect(lg).connect(g.gain);
    src.connect(flt).connect(g).connect(this.amb);
    src.start();
    lfo.start();
    const bird = () => {
      if (!this.ctx) return;
      if (this.ambKind === 'gt') return setTimeout(bird, 4000); // GT's own birds are playing
      const t = c.currentTime;
      const base = 2200 + Math.random() * 1800;
      const n = 2 + Math.floor(Math.random() * 4);
      for (let i = 0; i < n; i++) this.tone(this.amb, t + i * 0.13, { f: base, to: base * (1.2 + Math.random() * 0.4), gain: 0.05, attack: 0.01, decay: 0.07 });
      setTimeout(bird, 2500 + Math.random() * 7000);
    };
    setTimeout(bird, 3000);
  }
}
const Q = new THREE.Quaternion();
const S = new THREE.Vector3();

export const audio = new GameAudio();
