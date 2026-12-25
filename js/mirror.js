// GT's mirrors (City's dressing room), made the way GT makes them: not a reflection - a camera stands behind the glass
// and draws into a 1024 x 1024 texture that the glass shows (tools/gt-game-map.mjs: its pose, field of view, clip
// planes; the glass keeps GT's UVs, which turn and flip the picture). It's only drawn while you're near it (GT switches
// the camera off when nobody's there: CosmeticCameraDisableNotifier), every other frame, with your own head in it (it's
// normally hidden from you).
import * as THREE from 'three';

const NEAR = 10; // metres from the glass: drawn while you're this close
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();

export class Mirrors {
  // list: [{ mesh, cam (GT's camera matrix, game space), fov, near, far, size }]; hooks.showHead(on)
  constructor(renderer, scene, list, hooks = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.hooks = hooks;
    const ext = renderer.extensions;
    const type = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.list = list.map((m) => {
      const rt = new THREE.WebGLRenderTarget(m.size[0], m.size[1], { type });
      // (GT's UVs read a texture bottom-up, as the glass's glTF UVs don't)
      rt.texture.repeat.set(1, -1);
      rt.texture.offset.set(0, 1);
      m.mesh.material = new THREE.MeshBasicMaterial({ map: rt.texture, toneMapped: false, fog: false });
      // GT's camera looks down its +Z; three's down -Z
      const M = new THREE.Matrix4().fromArray(m.cam);
      M.extractBasis(_x, _y, _z);
      const cam = new THREE.PerspectiveCamera(m.fov, m.size[0] / m.size[1], m.near, m.far);
      cam.matrixAutoUpdate = false;
      cam.matrix.makeBasis(_x.crossVectors(_y.normalize(), _z.normalize().negate()), _y, _z).setPosition(m.cam[12], m.cam[13], m.cam[14]);
      cam.matrixWorld.copy(cam.matrix);
      cam.matrixWorldInverse.copy(cam.matrix).invert();
      m.mesh.updateWorldMatrix(true, false);
      m.mesh.geometry.computeBoundingSphere();
      return { ...m, rt, cam, center: m.mesh.geometry.boundingSphere.center.clone().applyMatrix4(m.mesh.matrixWorld) };
    });
    this.frame = 0;
  }

  // eye: where you're looking from (world)
  update(eye) {
    if (this.frame++ % 2) return;
    const r = this.renderer;
    for (const m of this.list) {
      if (!m.mesh.visible || eye.distanceTo(m.center) > NEAR) continue;
      const xr = r.xr.enabled, prev = r.getRenderTarget();
      this.hooks.showHead?.(true);
      r.xr.enabled = false;
      r.setRenderTarget(m.rt);
      r.render(this.scene, m.cam);
      r.setRenderTarget(prev);
      r.xr.enabled = xr;
      this.hooks.showHead?.(false);
    }
  }
  dispose() {
    for (const m of this.list) m.rt.dispose();
  }
}
