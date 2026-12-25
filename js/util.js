import * as THREE from 'three';

export const UP = new THREE.Vector3(0, 1, 0);
export const FONT = '"Fredoka", "Trebuchet MS", "Segoe UI", sans-serif';

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

export function angleDiff(a, b) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// Deterministic RNG so every player builds the exact same map.
export function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// localStorage can throw (private windows, blocked storage) - never let that break the game.
export const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem('nosmonke.' + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('nosmonke.' + k, JSON.stringify(v));
    } catch {}
  },
};

// GT-style colour: each channel 0-9.
export function rgb9ToHex([r, g, b]) {
  const c = (v) => Math.round((clamp(v, 0, 9) / 9) * 255);
  return (c(r) << 16) | (c(g) << 8) | c(b);
}
export function hexToCss(hex) {
  return '#' + hex.toString(16).padStart(6, '0');
}

export function cleanName(s) {
  return (s || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 12) || 'MONKE';
}
export function cleanCode(s) {
  return (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

// A player's ID (js/ident.js: 8 characters, proven with their own key when they join a room) - the "uid" the game keeps
// for each player. Bots and the sim's dummies have none.
export const playerId = (uid) => (/^[23456789A-HJKMNP-Z]{8}$/.test(uid || '') ? uid : '');
export const cleanId = (s) => String(s || '').toUpperCase().replace(/[^23456789A-HJKMNP-Z]/g, '').slice(0, 8);

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// GT's fingertip is a 1 cm sphere on the index finger's last joint (GorillaTagger's hand trigger colliders follow
// f_index.03): it presses a button when it touches the button's own box - { c, ax, h } (centre, unit axes, half sizes:
// gt.json's GT BoxColliders, turned with the button)
export const FINGER_R = 0.01;
export function inBox(b, p, slack = FINGER_R) {
  if (!b) return false;
  const dx = p.x - b.c[0], dy = p.y - b.c[1], dz = p.z - b.c[2];
  for (let i = 0; i < 3; i++) if (Math.abs(dx * b.ax[i][0] + dy * b.ax[i][1] + dz * b.ax[i][2]) > b.h[i] + slack) return false;
  return true;
}
