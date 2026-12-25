// GT's music posts' mute buttons (SoundPostMuteButton): the white MUTE button on the forest's music post. Poke it and
// that post's music (its SynchedMusicController: the day song and the campfire song at night) goes quiet for you only -
// the button turns red ("pressed") and reads UNMUTE - and poke it again for the music back. Kept between visits.
// GT's own button is part of the map (plastic, its text MUTE); pressed, its red face goes over it.
import * as THREE from 'three';
import { inBox, store } from './util.js';
import { audio } from './audio.js';
import { loadGTFont } from './gtfont.js';

// the buttons, from the rip (scenes/GorillaTag.json): Unity's world matrix (column-major, Unity's axes) and the zone
// whose music it mutes
const POSTS = [{ tag: 'Forest', m: [-0.00773, 0, 0.08502, 0, -0.0492, 0.06962, -0.00447, 0, -0.08227, -0.05863, -0.00748, 0, -69.36425, 3.39365, -70.25447, 1] }];
const DEBOUNCE = 0.25; // s (GT's debounceTime)
const FLIP = new THREE.Matrix4().makeScale(-1, 1, 1); // Unity -> glTF: x mirrored

export class SoundPosts {
  constructor(scene, map) {
    this.buttons = POSTS.map((b) => this.make(scene, map, b));
  }
  make(scene, map, b) {
    const M = FLIP.clone().multiply(new THREE.Matrix4().fromArray(b.m)).multiply(FLIP);
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    M.decompose(p, q, s);
    const ax = [0, 1, 2].map((i) => new THREE.Vector3().setFromMatrixColumn(new THREE.Matrix4().makeRotationFromQuaternion(q), i));
    // its face is the cube's -z side (where GT's MUTE text is)
    const n = ax[2].clone().negate();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(s.x, s.y), new THREE.MeshBasicMaterial({ map: null, toneMapped: false }));
    face.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax[1].clone().cross(n), ax[1], n));
    face.position.copy(p).addScaledVector(n, s.z / 2 + 0.0015);
    face.visible = false;
    (map.pieces?.get(b.tag) || scene).add(face);
    const btn = { tag: b.tag, face, muted: !!store.get('gt.musicMuted.' + b.tag, false), inside: [false, false], cool: 0 };
    btn.obb = { c: p.toArray(), ax: ax.map((v) => v.toArray()), h: [s.x / 2, s.y / 2, s.z / 2] };
    this.paint(btn);
    if (btn.muted) audio.setMusicMuted(b.tag, true);
    return btn;
  }
  // pressed: GT's red, UNMUTE in GT's font (unpressed: GT's own white MUTE button shows)
  async paint(btn) {
    btn.face.visible = btn.muted;
    if (!btn.muted || btn.face.material.map) return;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#ff0000';
    g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    btn.face.material.map = tex;
    btn.face.material.needsUpdate = true;
    const F = await loadGTFont();
    if (!F) return;
    const { info, img } = F, glyph = (ch) => info.chars[ch.codePointAt(0)] || info.chars[63];
    const word = 'UNMUTE', w = [...word].reduce((a, ch) => a + glyph(ch)[6], 0), k = 96 / w;
    g.imageSmoothingEnabled = false;
    // the letters in black: drawn as a mask, then filled
    const m = document.createElement('canvas');
    m.width = m.height = 128;
    const mg = m.getContext('2d');
    mg.imageSmoothingEnabled = false;
    let x = (128 - w * k) / 2;
    for (const ch of word) {
      const [gx, gy, gw, gh, bx, by, adv] = glyph(ch);
      if (gw > 1) mg.drawImage(img, gx, gy, gw, gh, x + bx * k, 64 + (info.cap / 2 - by) * k, gw * k, gh * k);
      x += adv * k;
    }
    mg.globalCompositeOperation = 'source-in';
    mg.fillStyle = '#000';
    mg.fillRect(0, 0, 128, 128);
    g.drawImage(m, 0, 0);
    tex.needsUpdate = true;
  }
  toggle(btn) {
    btn.muted = !btn.muted;
    store.set('gt.musicMuted.' + btn.tag, btn.muted);
    audio.setMusicMuted(btn.tag, btn.muted);
    audio.bloop(btn.muted ? 0.9 : 1.1);
    this.paint(btn);
  }
  // fingertips (world points, by hand): a press when one goes in (GT's trigger box), once per DEBOUNCE
  poke(fingers, dt = 0, shown = null) {
    for (const btn of this.buttons) {
      btn.cool -= dt;
      if (shown && !shown.has(btn.tag)) continue;
      for (let h = 0; h < fingers.length; h++) {
        const p = fingers[h], inside = !!p && inBox(btn.obb, p);
        if (inside && !btn.inside[h] && btn.cool <= 0) {
          this.toggle(btn);
          btn.cool = DEBOUNCE;
          this.onPress?.(h);
        }
        btn.inside[h] = inside;
      }
    }
  }
}
