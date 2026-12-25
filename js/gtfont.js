// GT's pixel font (models/gt/font/ from tools/gt-font.mjs: UtopiumPixel, the font of GT's signs and screens), and
// rainbow signs written in it: every letter in colour, the colours running along the words.
import * as THREE from 'three';

let FONT = null;
// -> { info, img } or null (no font on this copy)
export function loadGTFont(base = 'models/gt/font/') {
  return (FONT ||= (async () => {
    const info = await (await fetch(base + 'utopium.json')).json();
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = base + info.atlas;
    });
    return { info, img };
  })().catch(() => null));
}

// lines -> a canvas in font units (one pixel each): the letters in red, a one-pixel black edge round them (alpha)
function textCanvas(F, lines) {
  const { info, img } = F, glyph = (c) => info.chars[c.codePointAt(0)] || info.chars[63];
  const widths = lines.map((l) => [...l].reduce((w, c) => w + glyph(c)[6], 0));
  const pad = 6, W = Math.max(...widths) + pad * 2, H = lines.length * info.line + pad * 2;
  const mask = document.createElement('canvas');
  mask.width = W;
  mask.height = H;
  const m = mask.getContext('2d');
  lines.forEach((l, i) => {
    let x = pad + (W - pad * 2 - widths[i]) / 2; // (centred)
    const base = pad + i * info.line + info.asc;
    for (const c of l) {
      const [gx, gy, gw, gh, bx, by, adv] = glyph(c);
      if (gw > 1) m.drawImage(img, gx, gy, gw, gh, Math.round(x + bx), base - by, gw, gh);
      x += adv;
    }
  });
  const out = document.createElement('canvas');
  out.width = W;
  out.height = H;
  const g = out.getContext('2d');
  const step = 4; // (one of GT's font pixels is 4 of the atlas's)
  for (const [dx, dy] of [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) g.drawImage(mask, dx * step, dy * step);
  // the letters themselves in red (the shader colours red, keeps the black edge dark)
  m.globalCompositeOperation = 'source-in';
  m.fillStyle = '#ff0000';
  m.fillRect(0, 0, W, H);
  g.drawImage(mask, 0, 0);
  return out;
}

// A rainbow sign in GT's font on its own plane: { center, right, up, normal } (world; with bottom, center is the middle
// of its bottom edge), unit = metres per font unit (GT's capitals are 20 tall). -> the mesh, or null without the font
export async function rainbowSign(parent, lines, place, unit = 0.0065) {
  const F = await loadGTFont();
  if (!F) return null;
  const cv = textCanvas(F, lines);
  const tex = new THREE.CanvasTexture(cv);
  tex.magFilter = THREE.NearestFilter;
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: tex }, t: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D map; uniform float t; varying vec2 vUv;
      vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
      void main() {
        vec4 c = texture2D(map, vUv);
        if (c.a < 0.5) discard;
        gl_FragColor = vec4(mix(vec3(0.03), hue(fract(vUv.x * 0.9 + vUv.y * 0.25 - t * 0.3)), c.r), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(cv.width * unit, cv.height * unit), mat);
  mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(place.right, place.up, place.normal));
  mesh.position.copy(place.center);
  if (place.bottom) mesh.position.addScaledVector(place.up, (cv.height * unit) / 2);
  mesh.onBeforeRender = () => (mat.uniforms.t.value = performance.now() / 1000);
  parent.add(mesh);
  return mesh;
}
