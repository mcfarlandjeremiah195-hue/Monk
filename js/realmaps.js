import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Spectator sim only: fly round the real Gorilla Tag maps, ripped from the player's own copy of the game
// (tools/unity-scene.mjs + tools/unity-to-glb.mjs -> maps/gt-real/, kept out of git and never published).
// Each map comes "as saved" (<name>.glb: what's switched on in the game's scene file) and "everything"
// (<name>-all.glb: also the store departments, zones and seasonal sets GT switches on at runtime).
// A map is shown far above Nos Monke's own world (OFFSET) with ours hidden, so the running game doesn't show
// through; positions inside it are GT's own (x mirrored into glTF).

const OFFSET = new THREE.Vector3(0, 5000, 0);
// the lightmap is stored at half brightness in gamma space: 2^2.2 undoes that once three has made it linear
const LM_GAIN = 2 ** 2.2;
// where to start in each map (GT's own coordinates, Unity: x as in the game): [eye, look at]
const SPOTS = {
  GorillaTag: [[-67.7, 12.5, -82.2], [-69.0, 11.9, -82.2]], // in the stump, at the computer
  City: [[-56, 17.9, -108.5], [-64, 16.6, -114]], // the store entrance
};

function dispose(root) {
  const seen = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry?.dispose();
    for (const m of [o.userData.lit, o.userData.flat, o.material]) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      m.map?.dispose();
      m.dispose();
    }
  });
}

export class RealMaps {
  constructor(ctx) {
    this.ctx = ctx;
    this.loader = new GLTFLoader();
    this.cache = new Map();
    this.current = null;
    this.name = null;
    this.all = false;
    this.flat = true; // unlit look: GT's own lighting is baked into its maps, ours would only darken them
  }
  async list() {
    if (!this.index) this.index = await fetch('maps/gt-real/index.json').then((r) => (r.ok ? r.json() : { maps: [] })).catch(() => ({ maps: [] }));
    return this.index.maps;
  }
  // GT's coordinates (Unity) -> world here
  at(x, y, z) {
    return new THREE.Vector3(-x, y, z).add(OFFSET);
  }
  async show(name, all, onProgress) {
    const file = `maps/gt-real/${name}${all ? '-all' : ''}.glb`;
    let g = this.cache.get(file);
    if (!g) {
      // one map in memory at a time: they're big (hundreds of MB of geometry and textures once loaded)
      this.hide();
      for (const [, old] of this.cache) dispose(old);
      this.cache.clear();
      const gl = await this.loader.loadAsync(file, (e) => onProgress?.(e.total ? e.loaded / e.total : 0));
      g = gl.scene;
      g.traverse((o) => {
        if (!o.isMesh) return;
        if (o.name === 'collision') {
          o.visible = false;
          return;
        }
        const m = o.material;
        if (m.map) {
          m.map.magFilter = THREE.NearestFilter;
          m.map.anisotropy = 4;
        }
        // GT's baked lighting: the converter stores the map's lightmap as the occlusion texture (uv set 2), halved
        let lightMap = null;
        if (m.userData.lightmap && m.aoMap) {
          lightMap = m.aoMap;
          lightMap.colorSpace = THREE.SRGBColorSpace;
          m.aoMap = null;
          m.lightMap = lightMap;
          m.lightMapIntensity = LM_GAIN * Math.PI;
          m.needsUpdate = true;
        }
        o.userData.lit = m;
        o.userData.flat = new THREE.MeshBasicMaterial({ map: m.map, color: m.color, transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest, side: m.side, vertexColors: !!o.geometry.attributes.color, lightMap, lightMapIntensity: LM_GAIN * Math.PI });
      });
      g.position.copy(OFFSET);
      this.cache.set(file, g);
    }
    this.hide();
    this.current = g;
    this.name = name;
    this.all = all;
    this.applyLook();
    this.ctx.scene.add(g);
    this.setOwnMap(false);
    return g;
  }
  applyLook() {
    this.current?.traverse((o) => {
      if (o.isMesh && o.userData.lit) o.material = this.flat ? o.userData.flat : o.userData.lit;
    });
  }
  hide() {
    if (this.current) this.ctx.scene.remove(this.current);
    this.current = null;
    this.name = null;
  }
  back() {
    this.hide();
    this.setOwnMap(true);
  }
  setOwnMap(on) {
    const map = this.ctx.map;
    if (map.group) map.group.visible = on;
    if (map.forestGroup) map.forestGroup.visible = on;
    if (map.city?.hall) map.city.hall.visible = on;
    if (map.city?.entrance) map.city.entrance.visible = on;
    this.ctx.camera.far = on ? this.far ?? this.ctx.camera.far : Math.max(this.ctx.camera.far, 4000);
    if (!on) this.far ??= this.ctx.camera.far;
    this.ctx.camera.updateProjectionMatrix();
  }
  // a good first view: the map's own start spot, else looking down over its middle
  startView() {
    const s = SPOTS[this.name] || this.index?.maps.find((m) => m.name === this.name)?.spot;
    if (s) return [this.at(...s[0]), this.at(...s[1])];
    const box = new THREE.Box3();
    this.current.traverse((o) => o.isMesh && o.visible && box.expandByObject(o));
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    return [c.clone().add(new THREE.Vector3(0, Math.min(size.y, 60) + 15, Math.min(size.z, 120) * 0.5)), c];
  }
}
