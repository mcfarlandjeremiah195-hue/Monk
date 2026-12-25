const $ = (id) => document.getElementById(id);

// The page itself is just the ENTER VR button. Everything else happens in the headset,
// like Gorilla Tag: no HUD, the computer in the stump shows room/name/colour.
// (sim.html has none of these elements - js/sim.js draws its own HUD - so every lookup is optional.)
export class UI {
  constructor() {
    this.handlers = {};
  }
  on(evt, fn) {
    this.handlers[evt] = fn;
  }
  emit(evt, ...a) {
    return this.handlers[evt]?.(...a);
  }
  bind() {
    $('enter')?.addEventListener('click', () => this.emit('enter'));
    $('mapfile')?.addEventListener('change', (e) => e.target.files[0] && this.emit('mapfile', e.target.files[0]));
  }
  setVR(supported) {
    if ($('enter')) $('enter').disabled = !supported;
    if ($('novr')) $('novr').hidden = supported;
  }
  showOverlay(on) {
    $('overlay')?.classList.toggle('hidden', !on);
  }
  setMapPicker(show) {
    if ($('mappick')) $('mappick').hidden = !show;
  }
  setLoading(t) {
    const el = $('loading');
    if (!el) return;
    el.hidden = !t;
    if (t) el.textContent = t;
  }
  // Game events. GT has no on-screen text, so these only go to the console.
  toast(text) {
    console.log('[monke]', text);
  }
  banner(text) {
    console.log('[monke]', text);
  }
  roomFull() {
    this.emit('roomFull');
  }
}
