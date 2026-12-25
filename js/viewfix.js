// Phone only: finds whatever is painting over the view, by hiding things and reading the pixels back.
export const viewFix = { report: 'not run yet', hidden: new Set() };

export function runViewFix(THREE, renderer, scene, camera) {
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  let sky = null;
  // how many of 96 sample points show something other than the flat sky colour
  const score = () => {
    renderer.render(scene, camera);
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, all = [];
    for (let x = 0; x < 12; x++) for (let y = 0; y < 8; y++) {
      gl.readPixels(Math.floor((w * (x + 0.5)) / 12), Math.floor((h * (y + 0.5)) / 8), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      all.push([px[0], px[1], px[2]]);
    }
    if (!sky) {
      const n = {};
      for (const c of all) n[c] = (n[c] || 0) + 1;
      sky = Object.entries(n).sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number);
    }
    return all.filter((c) => Math.abs(c[0] - sky[0]) + Math.abs(c[1] - sky[1]) + Math.abs(c[2] - sky[2]) > 12).length;
  };
  const before = score(), found = [];
  // does hiding this uncover a lot? then narrow down to the part inside it that does
  const search = (parent, base) => {
    for (const o of [...parent.children]) {
      if (!o.visible || o === camera) continue;
      o.visible = false;
      const gain = score() - base;
      o.visible = true;
      if (gain < 15) continue;
      if (o.children.length && search(o, base)) return true;
      o.visible = false;
      viewFix.hidden.add(o);
      const m = [o.material].flat()[0];
      found.push(`${o.name || o.type} (${m?.type || 'group'} ${m?.name || ''})`);
      return true;
    }
    return false;
  };
  for (let i = 0; i < 3; i++) if (!search(scene, score())) break;
  const after = score();
  scene.overrideMaterial = new THREE.MeshNormalMaterial({ flatShading: true, side: THREE.DoubleSide });
  const shapes = score();
  scene.overrideMaterial = null;
  viewFix.report = `sky ${sky} | seen before ${before}, after ${after}, shapes only ${shapes} (of 96) | hid: ${found.join('; ') || 'nothing'}`;
}
