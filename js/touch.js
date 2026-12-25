// Phone controls: left side = move stick, right side = drag to look, JUMP button.
export const touch = { on: false, mx: 0, mz: 0, jump: false, sprint: false, lookX: 0, lookY: 0 };

export function setupTouch(onStart) {
  if (!matchMedia('(pointer: coarse)').matches || /OculusBrowser|Quest/.test(navigator.userAgent)) return;
  const make = (css, text = '', parent = document.body) => {
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;touch-action:none;user-select:none;font:700 20px sans-serif;color:#fff;' + css;
    el.textContent = text;
    parent.append(el);
    return el;
  };
  const start = make('z-index:50;left:50%;bottom:12%;transform:translateX(-50%);padding:16px 28px;border-radius:30px;background:#0f6e56;white-space:nowrap', 'PLAY ON PHONE');
  start.onclick = () => {
    start.remove();
    const overlay = document.getElementById('overlay');
    if (overlay) overlay.style.display = 'none';
    touch.on = true;
    onStart?.();
    const pad = make('z-index:40;inset:0');
    const jump = make('z-index:41;right:28px;bottom:40px;width:90px;height:90px;border-radius:50%;background:#fff4;text-align:center;line-height:90px', 'JUMP');
    let move = null, look = null;
    pad.onpointerdown = (e) => {
      pad.setPointerCapture(e.pointerId);
      const p = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() };
      if (e.clientX < innerWidth / 2) move ||= p; else look ||= p;
    };
    pad.onpointermove = (e) => {
      if (move?.id === e.pointerId) {
        touch.mx = Math.max(-1, Math.min(1, (e.clientX - move.x) / 60));
        touch.mz = Math.max(-1, Math.min(1, (move.y - e.clientY) / 60));
        touch.sprint = touch.mz > 0.9;
      } else if (look?.id === e.pointerId) {
        touch.lookX += e.clientX - look.x;
        touch.lookY += e.clientY - look.y;
        look.x = e.clientX; look.y = e.clientY;
      }
    };
    pad.onpointerup = pad.onpointercancel = (e) => {
      // a quick tap that didn't drag presses whatever button is under the finger
      const f = move?.id === e.pointerId ? move : look?.id === e.pointerId ? look : null;
      if (f && e.type === 'pointerup' && performance.now() - f.t < 300 && Math.hypot(e.clientX - f.sx, e.clientY - f.sy) < 12) touch.tap = { x: e.clientX, y: e.clientY };
      if (move?.id === e.pointerId) { move = null; touch.mx = touch.mz = 0; touch.sprint = false; }
      if (look?.id === e.pointerId) look = null;
    };
    jump.onpointerdown = () => { touch.jump = true; };
    jump.onpointerup = jump.onpointercancel = jump.onpointerleave = () => { touch.jump = false; };
  };
}
