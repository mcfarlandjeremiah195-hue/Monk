import * as THREE from 'three';
import { audio } from './audio.js';
import { buildCosmetic } from './cosmetics.js';
import { FONT } from './util.js';

// The CAMERA holdable (wardrobe HOLD section), working like the camera mods GT players film with:
//   grip near it (either hand) grabs it; let go and it stays floating right where you left it
//   live picture on its back screen
//   trigger (the hand holding it) takes a photo - the PC saves it in monkegame/photos/
//   A/X flips it round to selfie, thumbstick up/down zooms, B/Y brings it back in front of you
//   while it floats, clicking a thumbstick takes the photo (film yourself from anywhere)
//   on PC VR the monitor shows what the camera sees, for recording (the Quest has no monitor)
// Nobody else sees it - it's your camera, like a camera mod.

const VIEW_W = 512, VIEW_H = 288; // back screen
const PHOTO_W = 1920, PHOTO_H = 1080;
const LENS = new THREE.Vector3(0, 0.072, -0.1); // model space: just in front of the glass
const BACK = new THREE.Vector3(0, 0.078, 0.06); // selfie: looks back from the screen side
const BODY = new THREE.Vector3(0, 0.072, -0.012); // middle of the body (grab distance is measured from here)
const GRAB_R = 0.17;
const isQuest = /OculusBrowser|Quest/i.test(navigator.userAgent);

const _v = new THREE.Vector3(), _f = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const TURN = new THREE.Quaternion().setFromAxisAngle(UP, Math.PI);
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class CameraMod {
  // hooks: { haptic(hand, strength, ms), showHead(on) }
  constructor(scene, renderer, hooks = {}) {
    this.scene = scene;
    this.renderer = renderer;
    this.hooks = hooks;
    this.active = false;
    this.model = null;
    this.held = -1; // hand holding it, -1 = floating
    this.selfie = false;
    this.fov = 70;
    this.cam = new THREE.PerspectiveCamera(this.fov, VIEW_W / VIEW_H, 0.05, 600);
    this.photoCam = new THREE.PerspectiveCamera(this.fov, PHOTO_W / PHOTO_H, 0.05, 600);
    this.monitorCam = new THREE.PerspectiveCamera(this.fov, 16 / 9, 0.05, 600);
    // render in linear float when the GPU can (no banding in the shadows), converted to sRGB for the jpeg
    const ext = renderer.extensions;
    this.texType = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.pads = [{}, {}];
    this.frame = 0;
    this.msg = '';
    this.msgT = 0;
    this.flashT = 0;
    this.overlayKey = '';
    flushOutbox();
  }

  // inp: { wanted, head, headQ, hands: [palmL, palmR] (world, or null), quats: [gripL, gripR], pads: [gamepadL, gamepadR] }
  update(dt, inp) {
    if (inp.wanted !== this.active) inp.wanted ? this.spawn(inp) : this.despawn();
    if (!this.active) return;
    this.msgT -= dt;
    this.flashT -= dt;
    for (let h = 0; h < 2; h++) {
      const gp = inp.pads?.[h], b = gp?.buttons || [], st = this.pads[h];
      const grip = b[1]?.value ?? 0, trig = b[0]?.value ?? 0;
      const now = {
        grip: st.grip ? grip > 0.35 : grip > 0.65, // a little hysteresis so it doesn't flicker out of your hand
        trig: st.trig ? trig > 0.3 : trig > 0.75,
        stick: !!b[3]?.pressed,
        a: !!b[4]?.pressed,
        b: !!b[5]?.pressed,
      };
      const pressed = (k) => now[k] && !st[k];
      const palm = inp.hands?.[h];
      if (pressed('grip') && palm && this.held !== h && this.near(palm)) this.grab(h);
      if (!now.grip && st.grip && this.held === h) this.release(h);
      if (this.held === h && pressed('trig')) this.photo(h);
      if (this.held < 0 && pressed('stick')) this.photo(h);
      if ((this.held === h || this.held < 0) && pressed('a')) this.flip(h);
      if (pressed('b')) this.summon(inp, h);
      if (this.held === h && gp?.axes?.length >= 4 && Math.abs(gp.axes[3]) > 0.25) {
        this.fov = clamp(this.fov + gp.axes[3] * 50 * dt, 22, 100); // push up to zoom in
      }
      Object.assign(st, now);
    }
    if (this.held >= 0) {
      const palm = inp.hands?.[this.held];
      if (palm) {
        this.model.position.copy(palm);
        this.model.quaternion.copy(inp.quats[this.held]);
      }
    }
  }

  near(p) {
    this.model.updateMatrixWorld(true);
    return _v.copy(BODY).applyMatrix4(this.model.matrixWorld).distanceTo(p) < GRAB_R;
  }
  grab(h) {
    this.held = h;
    this.hooks.haptic?.(h, 0.5, 40);
    audio.key();
  }
  release(h) {
    this.held = -1;
    this.hooks.haptic?.(h, 0.25, 25);
  }
  flip(h) {
    this.selfie = !this.selfie;
    this.say(this.selfie ? 'SELFIE' : 'BACK CAMERA');
    this.hooks.haptic?.(h, 0.3, 25);
    audio.key();
  }
  // float it in front of you, lens facing away, screen facing you
  place(inp, hand = -1) {
    _f.set(0, 0, -1).applyQuaternion(inp.headQ).setY(0);
    if (_f.lengthSq() < 1e-6) _f.set(0, 0, -1);
    _f.normalize();
    const p = this.model.position.copy(inp.head).addScaledVector(_f, 0.42);
    p.y -= 0.22;
    if (hand >= 0) p.addScaledVector(_v.crossVectors(_f, UP), hand === 1 ? 0.12 : -0.12);
    this.model.quaternion.setFromRotationMatrix(_m.lookAt(p, _v.copy(p).add(_f), UP));
  }
  summon(inp, h) {
    this.held = -1;
    this.place(inp, h);
    this.say('HERE!');
    this.hooks.haptic?.(h, 0.3, 30);
  }

  spawn(inp) {
    const model = buildCosmetic('camera');
    if (!model) return;
    this.model = model;
    this.screen = null;
    model.traverse((o) => o.userData.screen && (this.screen = o));
    this.rt = new THREE.WebGLRenderTarget(VIEW_W, VIEW_H, { type: this.texType });
    this.screen.material = new THREE.MeshBasicMaterial({ map: this.rt.texture, toneMapped: false, fog: false });
    // writing on top of the picture (mode, zoom, messages, the shutter flash)
    this.ovCanvas = document.createElement('canvas');
    this.ovCanvas.width = 512;
    this.ovCanvas.height = 288;
    this.ovTex = new THREE.CanvasTexture(this.ovCanvas);
    this.ovTex.colorSpace = THREE.SRGBColorSpace;
    const ov = new THREE.Mesh(this.screen.geometry, new THREE.MeshBasicMaterial({ map: this.ovTex, transparent: true, depthWrite: false, toneMapped: false, fog: false }));
    ov.position.copy(this.screen.position);
    ov.position.z += 0.0004;
    ov.renderOrder = 2;
    this.screen.parent.add(ov);
    this.overlay = ov;
    this.overlayKey = '';
    this.scene.add(model);
    this.held = -1;
    this.selfie = false;
    this.fov = 70;
    this.place(inp);
    this.active = true;
    this.say('GRIP TO GRAB');
  }
  despawn() {
    if (!this.model) return (this.active = false);
    this.scene.remove(this.model);
    this.model.traverse((o) => o.geometry?.dispose());
    this.screen.material.dispose();
    this.overlay.material.dispose();
    this.ovTex.dispose();
    this.rt.dispose();
    this.model = null;
    this.active = false;
    this.held = -1;
  }

  say(text, t = 1.6) {
    this.msg = text;
    this.msgT = t;
  }

  // point a camera out of the lens (or back out of the screen side for selfies)
  aim(cam, aspect) {
    this.model.updateMatrixWorld(true);
    cam.position.copy(this.selfie ? BACK : LENS).applyMatrix4(this.model.matrixWorld);
    this.model.getWorldQuaternion(cam.quaternion);
    if (this.selfie) cam.quaternion.multiply(TURN);
    cam.fov = this.fov;
    if (aspect) cam.aspect = aspect;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }
  // render the scene from `cam` into `target` (null = the page canvas) without disturbing the VR frame
  draw(target, cam, scene = this.scene) {
    const r = this.renderer, xr = r.xr.enabled, prev = r.getRenderTarget();
    const self = scene === this.scene;
    if (self) {
      this.model.visible = false;
      this.hooks.showHead?.(true); // your own head is normally hidden from you - the camera should see it
    }
    r.xr.enabled = false;
    r.setRenderTarget(target);
    r.render(scene, cam);
    r.setRenderTarget(prev);
    r.xr.enabled = xr;
    if (self) {
      this.model.visible = true;
      this.hooks.showHead?.(false);
    }
  }

  // the back screen (every other frame - plenty for a little screen, and half the cost)
  render() {
    if (!this.active) return;
    if (this.frame++ % 2 === 0) {
      this.aim(this.cam);
      this.draw(this.rt, this.cam);
    }
    this.drawOverlay();
  }
  // PC VR: put the camera's view on the monitor (record it with OBS etc.)
  monitor() {
    if (!this.active || isQuest || !this.renderer.xr.isPresenting) return;
    const c = this.renderer.domElement;
    this.aim(this.monitorCam, (c.clientWidth || innerWidth) / (c.clientHeight || innerHeight));
    this.draw(null, this.monitorCam);
  }

  drawOverlay() {
    const showMsg = this.msgT > 0, flash = Math.max(0, this.flashT);
    const zoom = (70 / this.fov).toFixed(1);
    const key = [this.selfie, zoom, this.held >= 0, showMsg && this.msg, flash > 0 && flash.toFixed(2)].join('|');
    if (key === this.overlayKey) return;
    this.overlayKey = key;
    const g = this.ovCanvas.getContext('2d'), W = 512, H = 288;
    g.clearRect(0, 0, W, H);
    g.font = `700 26px ${FONT}`;
    g.textBaseline = 'middle';
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(0, 0, W, 40);
    g.fillRect(0, H - 34, W, 34);
    g.fillStyle = '#ff4d55';
    g.beginPath();
    g.arc(22, 20, 8, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#ffffff';
    g.fillText(this.selfie ? 'SELFIE' : 'CAM', 38, 21);
    g.textAlign = 'right';
    g.fillText(zoom + 'x', W - 14, 21);
    g.font = `600 18px ${FONT}`;
    g.textAlign = 'center';
    g.fillStyle = '#c9ffe0';
    g.fillText(this.held >= 0 ? 'TRIGGER PHOTO   A/X FLIP   STICK ZOOM' : 'GRIP GRAB   STICK CLICK PHOTO   B/Y CALL', W / 2, H - 17);
    if (showMsg) {
      g.font = `700 34px ${FONT}`;
      const w = g.measureText(this.msg).width + 40;
      g.fillStyle = 'rgba(0,0,0,0.55)';
      g.fillRect((W - w) / 2, H / 2 - 28, w, 56);
      g.fillStyle = '#9ff2c8';
      g.fillText(this.msg, W / 2, H / 2 + 1);
    }
    if (flash > 0) {
      g.fillStyle = `rgba(255,255,255,${Math.min(1, flash / 0.18)})`;
      g.fillRect(0, 0, W, H);
    }
    g.textAlign = 'left';
    this.ovTex.needsUpdate = true;
  }

  // take a picture at 1920x1080 and send it to the PC
  photo(h = -1) {
    if (!this.photoRT) {
      this.photoRT = new THREE.WebGLRenderTarget(PHOTO_W, PHOTO_H, { type: this.texType, samples: 4 });
      this.byteRT = new THREE.WebGLRenderTarget(PHOTO_W, PHOTO_H);
      // linear -> sRGB, into 8 bits
      this.copyMat = new THREE.ShaderMaterial({
        uniforms: { tex: { value: null } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `uniform sampler2D tex; varying vec2 vUv;
          vec3 srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
          void main() { gl_FragColor = vec4(srgb(clamp(texture2D(tex, vUv).rgb, 0.0, 1.0)), 1.0); }`,
        depthTest: false,
        depthWrite: false,
      });
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.copyMat);
      quad.frustumCulled = false;
      this.copyScene = new THREE.Scene();
      this.copyScene.add(quad);
      this.copyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.pixels = new Uint8Array(PHOTO_W * PHOTO_H * 4);
    }
    this.aim(this.photoCam);
    this.draw(this.photoRT, this.photoCam);
    this.copyMat.uniforms.tex.value = this.photoRT.texture;
    this.draw(this.byteRT, this.copyCam, this.copyScene);
    this.renderer.readRenderTargetPixels(this.byteRT, 0, 0, PHOTO_W, PHOTO_H, this.pixels);
    const cv = document.createElement('canvas');
    cv.width = PHOTO_W;
    cv.height = PHOTO_H;
    const g = cv.getContext('2d'), img = g.createImageData(PHOTO_W, PHOTO_H), row = PHOTO_W * 4;
    for (let y = 0; y < PHOTO_H; y++) img.data.set(this.pixels.subarray((PHOTO_H - 1 - y) * row, (PHOTO_H - y) * row), y * row); // GL rows are bottom-up
    g.putImageData(img, 0, 0);
    cv.toBlob((blob) => {
      if (!blob) return this.say('PHOTO FAILED');
      this.lastPhoto = blob;
      savePhoto(blob).then((ok) => this.say(ok ? 'SAVED TO PC' : 'SAVED - SENDS TO PC LATER', 2.2));
    }, 'image/jpeg', 0.92);
    this.flashT = 0.18;
    this.say('CLICK!', 0.6);
    shutter();
    if (h >= 0) this.hooks.haptic?.(h, 0.7, 50);
  }
}

function shutter() {
  const a = audio;
  if (!a.ctx) return;
  const t = a.ctx.currentTime;
  a.noiseBurst(a.sfx, t, { f: 3200, q: 1.2, gain: 0.4, decay: 0.035 });
  a.noiseBurst(a.sfx, t + 0.075, { f: 1900, q: 1.4, gain: 0.3, decay: 0.05 });
}

// ------------------------------------------------------------------ photos -> the PC (server.js saves them)
// If the PC isn't reachable (Quest playing from its offline copy), they wait in IndexedDB and go next time.
function stamp() {
  const d = new Date(), p = (n, w = 2) => String(n).padStart(w, '0');
  return `NosMonke_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}
async function upload(blob, name) {
  try {
    const r = await fetch('photo?name=' + encodeURIComponent(name), { method: 'POST', body: blob, headers: { 'content-type': 'image/jpeg' } });
    return r.ok;
  } catch {
    return false;
  }
}
function photoDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('nosmonke-photos', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('outbox', { autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function savePhoto(blob) {
  const name = stamp();
  if (await upload(blob, name)) {
    flushOutbox();
    return true;
  }
  try {
    const db = await photoDB();
    await new Promise((res) => {
      const t = db.transaction('outbox', 'readwrite');
      t.objectStore('outbox').add({ name, blob });
      t.oncomplete = t.onerror = () => res();
    });
  } catch {}
  return false;
}
let flushing = false;
async function flushOutbox() {
  if (flushing) return;
  flushing = true;
  try {
    const db = await photoDB();
    const items = await new Promise((res) => {
      const out = [];
      const q = db.transaction('outbox').objectStore('outbox').openCursor();
      q.onsuccess = () => {
        const c = q.result;
        if (!c) return res(out);
        out.push({ key: c.key, ...c.value });
        c.continue();
      };
      q.onerror = () => res(out);
    });
    for (const it of items) {
      if (!(await upload(it.blob, it.name))) break;
      await new Promise((res) => {
        const t = db.transaction('outbox', 'readwrite');
        t.objectStore('outbox').delete(it.key);
        t.oncomplete = t.onerror = () => res();
      });
    }
  } catch {}
  flushing = false;
}
