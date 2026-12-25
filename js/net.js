// Online play. Each room has one host (the first one in) that runs the game (js/game.js); everyone else talks to the
// host. Two ways to get there:
//   - our own relay (relay.js on the game server: ws://localhost:PORT/net, or the live site's RELAY_URL): players
//     talk through it like GT's Photon; it picks the host, hands hosting on at once when the host leaves or goes
//     quiet, and a dropped connection comes straight back;
//   - PeerJS (WebRTC through its free public servers), when there's no relay to reach.
// Net is the same either way for the rest of the game: role, code, send / sendTo / broadcast / kick and the events
// host, client, hostLost, peerJoin, peerLeave, peerData, data, offline, failed, status.
const Peer = window.Peer;
const VERSION = 'v5'; // bump when the state format changes so old and new copies don't share lobbies
const RELAY_URL = ''; // the live site's relay once it has one, e.g. 'wss://<your relay>/net'
// playing from your PC, or from it through a Cloudflare tunnel (a quick tunnel's *.trycloudflare.com, linked from
// neontag.xyz/nos-monke/): its own game server is the relay
function relayUrl() {
  if (location.port === '8723') return RELAY_URL || null; // the Quest app (android/): no relay of its own, PeerJS
  if (/^(localhost|127\.0\.0\.1|\[::1\]|monke\.neontag\.xyz|[a-z0-9-]+\.trycloudflare\.com)$/.test(location.hostname)) return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/net`;
  return RELAY_URL || null;
}

export class Net {
  constructor() {
    this.handlers = {};
    this.status = 'Offline';
    const url = relayUrl();
    this.relay = url ? new RelayNet(this, url) : null;
    this.p2p = new PeerNet(this);
    this.b = this.relay || this.p2p; // the one in use
    this.relayDown = false;
  }
  on(evt, fn) {
    this.handlers[evt] = fn;
  }
  emit(evt, ...a) {
    this.handlers[evt]?.(...a);
  }
  setStatus(s) {
    this.status = s;
    this.emit('status', s);
  }
  get role() {
    return this.b.role; // offline | connecting | host | client
  }
  get code() {
    return this.b.code;
  }
  get online() {
    return this.role === 'host' || this.role === 'client';
  }
  get relayed() {
    return this.b === this.relay;
  }
  join(code, mapId) {
    this.b.leave(true);
    this.b = this.relay && !this.relayDown ? this.relay : this.p2p;
    this.b.join(code, mapId);
  }
  // the relay couldn't be reached: PeerJS for the next minute
  fallback(code, mapId) {
    this.relay.leave(true);
    this.relayDown = true;
    setTimeout(() => (this.relayDown = false), 60000);
    this.b = this.p2p;
    this.p2p.join(code, mapId);
  }
  leave(silent = false) {
    this.b.leave(silent);
  }
  dropHost() {
    this.b.dropHost();
  }
  send(msg) {
    this.b.send(msg);
  }
  sendTo(peerId, msg) {
    this.b.sendTo(peerId, msg);
  }
  broadcast(msg) {
    this.b.broadcast(msg);
  }
  kick(peerId) {
    this.b.kick(peerId);
  }
}

// ------------------------------------------------------------------------------------------- our own relay
class RelayNet {
  constructor(owner, url) {
    this.o = owner;
    this.url = url;
    this.role = 'offline';
    this.code = '';
    this.mapId = '';
    this.ws = null;
    this.hostPeer = null;
    this._gen = 0;
    this.tries = 0;
    this.reached = false; // got through to the relay since join()
  }
  join(code, mapId) {
    this.leave(true);
    this.code = code;
    this.mapId = mapId;
    this.role = 'connecting';
    this.tries = 0;
    this.reached = false;
    this._open();
  }
  _open() {
    const gen = ++this._gen;
    this.o.setStatus(this.reached ? 'Reconnecting...' : `Connecting to ${this.code}...`);
    let ws;
    try {
      ws = new WebSocket(`${this.url}?room=${encodeURIComponent(`${VERSION}-${this.mapId}-${this.code}`.toLowerCase())}`);
    } catch {
      return this._closed(gen);
    }
    this.ws = ws;
    const timer = setTimeout(() => ws.readyState !== 1 && ws.close(), 5000);
    ws.onopen = () => {
      clearTimeout(timer);
      this.reached = true;
      this.tries = 0;
    };
    ws.onmessage = (ev) => gen === this._gen && this._msg(ev.data);
    ws.onclose = () => {
      clearTimeout(timer);
      if (gen === this._gen) this._closed(gen);
    };
  }
  _closed(gen) {
    // never got through this time: PeerJS instead
    if (!this.reached) return this.o.fallback(this.code, this.mapId);
    // dropped (Wi-Fi blip, server restart): straight back in - the relay has handed hosting on if it was ours
    const was = this.role;
    this.role = 'connecting';
    this.ws = null;
    if (was === 'client') this.o.emit('hostLost');
    if (++this.tries > 12) {
      this.leave(true);
      this.o.setStatus('Lost the connection - check your internet and try again');
      this.o.emit('failed');
      return;
    }
    this._timer = setTimeout(() => gen === this._gen && this._open(), Math.min(4000, 250 * 2 ** this.tries));
  }
  _msg(text) {
    let o;
    try {
      o = JSON.parse(text);
    } catch {
      return;
    }
    if (o.f != null) {
      if (this.role === 'host') this.o.emit('peerData', o.f, o.d);
      else if (this.role === 'client') this.o.emit('data', o.d);
    } else if (o.r === 'host') {
      const was = this.role;
      this.role = 'host';
      this.hostPeer = o.id;
      if (was === 'client') this.o.emit('hostLost');
      this.o.setStatus(`Hosting ${this.code}`);
      this.o.emit('host');
    } else if (o.r === 'client') {
      const was = this.role, moved = this.hostPeer !== o.host;
      this.role = 'client';
      this.hostPeer = o.host;
      if (was === 'host' || (was === 'client' && moved)) this.o.emit('hostLost');
      this.o.setStatus(`In room ${this.code}`);
      this.o.emit('client');
    } else if (o.r === 'join') {
      if (this.role === 'host') this.o.emit('peerJoin', o.id);
    } else if (o.r === 'leave') {
      if (this.role === 'host') this.o.emit('peerLeave', o.id);
    }
  }
  leave(silent = false) {
    this._gen++;
    clearTimeout(this._timer);
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
    const was = this.role;
    this.role = 'offline';
    if (!silent) {
      this.o.setStatus('Offline');
      if (was !== 'offline') this.o.emit('offline');
    }
  }
  dropHost() {} // the relay notices a quiet host itself
  _send(o) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(o));
  }
  send(msg) {
    if (this.role === 'client') this._send({ d: msg });
  }
  sendTo(peerId, msg) {
    this._send({ to: peerId, d: msg });
  }
  broadcast(msg) {
    this._send({ to: '*', d: msg });
  }
  kick(peerId) {
    this._send({ k: peerId });
  }
}

// ------------------------------------------------------------------------------------------- PeerJS
// The first player to claim a room's id on PeerJS's signaling server becomes its host; everyone else connects to the
// host. If the host leaves, the others race to take over.
class PeerNet {
  constructor(owner) {
    this.o = owner;
    this.role = 'offline';
    this.peer = null;
    this.hostConn = null;
    this.conns = new Map(); // host: peerId -> conn
    this.code = '';
    this.mapId = '';
    this.attempt = 0;
    this._gen = 0;
  }
  emit(...a) {
    this.o.emit(...a);
  }
  setStatus(s) {
    this.o.setStatus(s);
  }
  hostId() {
    return `nosmonke-${VERSION}-${this.mapId}-${this.code}`.toLowerCase();
  }

  join(code, mapId) {
    if (!Peer) {
      this.setStatus('Online play unavailable (PeerJS failed to load)');
      return;
    }
    this.leave(true);
    this.code = code;
    this.mapId = mapId;
    this.attempt = 0;
    this.maxAttempts = 8;
    this.role = 'connecting';
    this._claim();
  }

  leave(silent = false) {
    this._gen++;
    clearTimeout(this._timer);
    for (const c of this.conns.values()) try { c.close(); } catch {}
    this.conns.clear();
    try { this.hostConn?.close(); } catch {}
    this.hostConn = null;
    try { this.peer?.destroy(); } catch {}
    this.peer = null;
    const was = this.role;
    this.role = 'offline';
    if (!silent) {
      this.setStatus('Offline');
      if (was !== 'offline') this.emit('offline');
    }
  }

  _retry(delay) {
    const gen = this._gen;
    this.attempt++;
    if (this.attempt > (this.maxAttempts || 8)) {
      this.setStatus("Couldn't connect - check your internet and try again");
      this.leave(true);
      this.emit('failed');
      return;
    }
    this._timer = setTimeout(() => gen === this._gen && this._claim(), delay);
  }

  // Step 1: try to become the host of this room.
  _claim() {
    const gen = ++this._gen;
    this.setStatus(`Connecting to ${this.code}...`);
    const peer = new Peer(this.hostId(), { debug: 0 });
    this.peer = peer;
    let opened = false;
    peer.on('open', () => {
      if (gen !== this._gen) return;
      opened = true;
      this._becomeHost(peer, gen);
    });
    peer.on('error', (err) => {
      if (gen !== this._gen) return;
      if (err.type === 'unavailable-id') {
        // someone already hosts this room -> join them
        peer.destroy();
        this._joinAsClient(gen);
      } else if (!opened) {
        peer.destroy();
        this.setStatus(`Network problem (${err.type}), retrying...`);
        this._retry(1500 + Math.random() * 1500);
      } else if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') {
        // signaling server hiccup while hosting; existing players stay connected
      }
    });
    peer.on('disconnected', () => {
      if (gen === this._gen && this.role === 'host' && !peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 1500);
    });
  }

  _becomeHost(peer, gen) {
    this.role = 'host';
    this.attempt = 0;
    this.setStatus(`Hosting ${this.code}`);
    peer.on('connection', (conn) => {
      conn.on('open', () => {
        if (gen !== this._gen) return conn.close();
        this.conns.set(conn.peer, conn);
        this.emit('peerJoin', conn.peer);
      });
      conn.on('data', (d) => gen === this._gen && this.emit('peerData', conn.peer, d));
      const gone = () => {
        if (this.conns.get(conn.peer) === conn) {
          this.conns.delete(conn.peer);
          if (gen === this._gen) this.emit('peerLeave', conn.peer);
        }
      };
      conn.on('close', gone);
      conn.on('error', gone);
      conn.peerConnection?.addEventListener?.('connectionstatechange', () => {
        const s = conn.peerConnection.connectionState;
        if (s === 'failed' || s === 'closed') gone();
      });
    });
    this.emit('host');
  }

  // Step 2: connect to the existing host.
  _joinAsClient(gen0) {
    const gen = ++this._gen;
    const peer = new Peer({ debug: 0 });
    this.peer = peer;
    peer.on('open', () => {
      if (gen !== this._gen) return;
      const conn = peer.connect(this.hostId(), { reliable: true, serialization: 'json' });
      this.hostConn = conn;
      const timeout = setTimeout(() => {
        if (gen !== this._gen || conn.open) return;
        // host id is registered but nobody answers (crashed host); try again
        peer.destroy();
        this.setStatus('Host not answering, retrying...');
        this._retry(800 + Math.random() * 1200);
      }, 9000);
      conn.on('open', () => {
        if (gen !== this._gen) return;
        clearTimeout(timeout);
        this.role = 'client';
        this.attempt = 0;
        this.setStatus(`In room ${this.code}`);
        this.emit('client');
      });
      conn.on('data', (d) => gen === this._gen && this.emit('data', d));
      const lost = () => {
        if (gen !== this._gen || this.role !== 'client') return;
        clearTimeout(timeout);
        this.role = 'connecting';
        this.hostConn = null;
        try { peer.destroy(); } catch {}
        this.emit('hostLost');
        this.setStatus('Host left - reconnecting...');
        this.attempt = 0;
        // a crashed host keeps the room id on the signaling server for up to ~a minute; keep trying
        this.maxAttempts = 20;
        // random delay so one player becomes the new host and the rest join them
        this._retry(150 + Math.random() * 1200);
      };
      this._lost = lost;
      conn.on('close', lost);
      conn.on('error', lost);
      conn.peerConnection?.addEventListener?.('connectionstatechange', () => {
        const s = conn.peerConnection?.connectionState;
        if (s === 'failed') lost();
      });
    });
    peer.on('error', (err) => {
      if (gen !== this._gen) return;
      peer.destroy();
      if (err.type === 'peer-unavailable') {
        // host vanished between our claim and connect -> try to claim it ourselves
        this._retry(200 + Math.random() * 600);
      } else {
        this.setStatus(`Network problem (${err.type}), retrying...`);
        this._retry(1500 + Math.random() * 1500);
      }
    });
  }

  // host went silent without closing (e.g. their headset went to sleep)
  dropHost() {
    if (this.role === 'client') this._lost?.();
  }

  send(msg) {
    if (this.hostConn?.open) this.hostConn.send(msg);
  }
  sendTo(peerId, msg) {
    const c = this.conns.get(peerId);
    if (c?.open) c.send(msg);
  }
  broadcast(msg) {
    for (const c of this.conns.values()) if (c.open) c.send(msg);
  }
  kick(peerId) {
    const c = this.conns.get(peerId);
    if (c) setTimeout(() => c.close(), 300);
  }
}
