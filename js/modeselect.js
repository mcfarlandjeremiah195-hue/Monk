// GT's game mode selector by the stump computer (GameModeSelectorButtonLayout + ModeSelectButton), as the map has it
// (tools/gt-game-map.mjs stumpModeButtons): a button per mode - casual, infection, bots - with the mode being played lit
// in GT's pressed material, and its CURRENT MODE line: "-NOT IN ROOM-" until you're in a room, then the room's mode
// (GorillaComputer.UpdateGameModeText). Pressing one picks that mode, like OPTION 1-3 on the computer's GAME page.
import * as THREE from 'three';
import { inBox } from './util.js';
import { audio } from './audio.js';

const PRESSED = new THREE.Color(1, 0, 0); // GT's pressed.mat

export class ModeSelector {
  // data: map.modeSelect { buttons: [{ mode, mesh, obb }], current: { none | <mode>: mesh } }
  // api: { mode(), inRoom(), press(mode) }
  constructor(data, api) {
    this.api = api;
    this.current = data.current;
    this.buttons = data.buttons.map((b) => {
      const m = b.mesh.material;
      b.mesh.material = m.userData.makeOwn ? m.userData.makeOwn() : m.clone();
      return { ...b, color: b.mesh.material.color.clone() };
    });
    this.inside = [null, null];
    this.cool = 0;
    this.shown = null;
    this.update(0);
  }

  poke(fingers) {
    for (let h = 0; h < fingers.length; h++) {
      const p = fingers[h];
      const hit = p ? this.buttons.find((b) => inBox(b.obb, p)) || null : null;
      if (hit && hit !== this.inside[h] && this.cool <= 0) {
        this.cool = 0.25; // (GT's debounceTime)
        this.onPress?.(h);
        this.press(hit.mode);
      }
      this.inside[h] = hit;
    }
  }
  press(mode) {
    audio.key();
    this.api.press(mode);
  }

  update(dt) {
    this.cool -= dt;
    const mode = this.api.mode();
    for (const b of this.buttons) b.mesh.material.color.copy(b.mode === mode ? PRESSED : b.color);
    const line = this.api.inRoom() && this.current[mode] ? mode : 'none';
    if (line === this.shown) return;
    this.shown = line;
    for (const [k, m] of Object.entries(this.current)) m.visible = k === line;
  }
}
