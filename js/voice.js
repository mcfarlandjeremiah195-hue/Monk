// Voice chat: everyone in a lobby who turns MIC on calls each other directly (PeerJS).
export function setupVoice(room) {
  const btn = document.createElement('button');
  btn.style.cssText = 'position:fixed;right:8px;top:56px;z-index:80;padding:10px 14px;border:0;border-radius:8px;background:#0f6e56;color:#fff;font:700 14px sans-serif';
  btn.textContent = 'MIC: OFF';
  document.body.append(btn);
  let mic = null, on = false, peer = null, joined = null;
  const calls = new Map();
  const drop = (id) => { calls.get(id)?.audio.remove(); calls.delete(id); };
  const leave = () => {
    for (const id of [...calls.keys()]) drop(id);
    peer?.destroy();
    peer = joined = null;
  };
  const hear = (call) => {
    call.on('stream', (stream) => {
      drop(call.peer);
      const audio = document.createElement('audio');
      audio.autoplay = true;
      audio.srcObject = stream;
      document.body.append(audio);
      audio.play().catch(() => {});
      calls.set(call.peer, { audio });
    });
    call.on('close', () => drop(call.peer));
  };
  // take the first free seat in this lobby's voice room, then call the other seats
  const join = (code, seat = 0) => {
    if (seat >= 12) return;
    const id = (s) => `jjmonk-voice-${code}-${s}`;
    const p = (peer = new window.Peer(id(seat), { debug: 0 }));
    p.on('open', () => {
      for (let s = 0; s < 12; s++) if (s !== seat) { const c = p.call(id(s), mic); if (c) hear(c); }
    });
    p.on('call', (c) => { c.answer(mic); hear(c); });
    p.on('error', (e) => {
      if (e.type === 'unavailable-id' && peer === p) { p.destroy(); join(code, seat + 1); }
    });
  };
  btn.onclick = async () => {
    if (!mic) {
      try {
        mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch {
        btn.textContent = 'MIC BLOCKED';
        return;
      }
    }
    on = !on;
    for (const t of mic.getAudioTracks()) t.enabled = on;
    btn.textContent = on ? 'MIC: ON' : 'MIC: MUTED';
  };
  btn.onclick(); // mic on as soon as the game opens (the browser asks permission the first time)
  setInterval(() => {
    const code = mic ? room() : null;
    if (code === joined) return;
    leave();
    if (code) { joined = code; join(code); }
  }, 1500);
}
