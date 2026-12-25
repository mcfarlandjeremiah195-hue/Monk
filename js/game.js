import * as THREE from 'three';
import { Gorilla, natGrip } from './gorilla.js';
import { GlideMover } from './locomotion.js';
import { makeHit } from './physics.js';
import { audio } from './audio.js';
import { angleDiff, clamp, lerp, mulberry32 } from './util.js';
import { cleanCos, randomCos } from './cosmetics.js';
import { Guardian, GUARDIAN_SCALE } from './guardian.js';
import { Paintbrawl, TEAMS } from './paintbrawl.js';
import { signChallenge, checkAnswer, isDevId, tierOf, checkBan, checkGift, giftsOf } from './ident.js';

// the modes you can pick (the computer's GAME page): casual = no taggers, infection, bots = infection with bots in the
// lobby (the only mode that has them). The other GT modes below are still in the code, just not offered.
export const MODES = ['casual', 'infection', 'bots'];
export const REPORT_REASONS = ['HATE SPEECH', 'TOXICITY', 'CHEATING']; // (GT's order on the leaderboard)
export const MODE_LABEL = { infection: 'INFECTION', bots: 'BOTS', tag: 'TAG', casual: 'CASUAL', hunt: 'HUNT', freeze: 'FREEZE TAG', ambush: 'AMBUSH', ghost: 'GHOST', guardian: 'GUARDIAN', paintbrawl: 'PAINTBRAWL' };
// GT's timings (ms): the freeze after you're tagged (also classic tag's no-tag-backs), freeze tag's start grace and
// how long you can sit in the ice, hunt's slow
const TAG_FREEZE = 5000, FREEZE_GRACE = 3000, FREEZE_THAW_IT = 10000, HUNT_SLOW = 3000;
// jump speed (limit m/s, hand multiplier): Nos Monke's runner and lava (GT's own 6.5/1.1 and 8.5/1.3 let lava catch
// up too fast here: runners are a bit quicker and lava has a slight edge); the other modes scale GT's off these
export const RUN_LIMIT = 7.2, RUN_MUL = 1.17, LAVA_LIMIT = 7.8, LAVA_MUL = 1.22;
// dev dummies (spawned from the spectator sim's dev panel, js/sim.js)
//   statue: floats exactly where it was put, no physics    idle: stands on the ground
//   wander: walks about, ignores the game    play: a full bot    follow: comes after you (the sim camera)
export const DUMMY_BEHAVIORS = ['statue', 'idle', 'wander', 'play', 'follow'];
export const DUMMY_POSES = ['rest', 'wave', 'tpose', 'handsup', 'point', 'clap'];
const SEND_MS = 50;
const INTERP_MS = 110;
const MAX_HUMANS = 10;
const BOT_NAMES = ['MANGO', 'COCO', 'BONGO', 'KIWI', 'PIP', 'BUBBLES', 'TWIG', 'NUGGET', 'BRAMBLE', 'FIG', 'PEANUT', 'MOSS'];
const BOT_COLORS = [0x8a5a3c, 0x3c6e8a, 0x7a3c8a, 0x3c8a5a, 0x8a3c4a, 0x8a7a3c, 0x4a4a4a, 0xb07040, 0x506090, 0x709050, 0x905070, 0x60a0a0];

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _down = new THREE.Vector3(0, -40, 0);

// state array: [hx,hy,hz, yaw, pitch, lx,ly,lz, rx,ry,rz, flags, left hand quat xyzw, right hand quat xyzw, hands, roll]
// (hand quats are the controllers' pointer-ray world rotations: hands and held items turn with them; hands: GT's
// finger values, 3 bits each - left index / middle / thumb then right - and bit 18 flipped on each mod stick bonk.
// The array is float32: whole numbers are exact only up to 2^24, so bit fields stay under that.)
export const ST = 22;
const FLAGS = 11, HANDS_ST = 20;
function readVec(st, i, out) {
  return out.set(st[i], st[i + 1], st[i + 2]);
}
function round3(x) {
  return Math.round(x * 1000) / 1000;
}

// OWNER > OWNER TOOLS > WORLD CHANGERS: the owner's changes to the world, for everyone in the room - the host keeps them
// and hands them to everyone (newcomers too). time: GT's time-of-day step (none: its own clock); rain: 1 / 0 (none: GT's
// weather); grav, size: multipliers; speed: 2 fast, 3 super; fog, ice, freeze (everyone but the owner): on
export const WORLD_KEYS = { time: [0, 6], rain: [0, 1], grav: [0.1, 3], speed: [1, 3], size: [0.3, 3], fog: [0, 1], ice: [0, 1], freeze: [0, 1] };
// a change ({ key: value, or null to put it back }) onto a world
function worldWith(w, patch) {
  if (!patch || typeof patch !== 'object') return {};
  const out = { ...w };
  for (const [k, [lo, hi]] of Object.entries(WORLD_KEYS)) {
    if (!(k in patch)) continue;
    const v = patch[k];
    if (v == null || !Number.isFinite(+v)) delete out[k];
    else out[k] = Math.min(hi, Math.max(lo, +v));
  }
  return out;
}

const cleanAnn = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9 !?.,'-]/g, '').slice(0, 40).trim();
const isPos = (p) => Array.isArray(p) && p.length === 3 && p.every((x) => Number.isFinite(x) && Math.abs(x) < 1e4);

class Ent {
  constructor(id, name, color, kind) {
    this.id = id;
    this.name = name;
    this.color = color;
    this.kind = kind; // me | human | bot
    this.cos = { hat: null, face: null, badge: null };
    this.uid = ''; // a player's permanent anonymous id (mutes / kicks follow the person, not the name)
    this.dev = false;
    this.tier = ''; // owner | dev | mod | '' (js/ident.js)
    this.st = new Float32Array(ST);
    this.buf = [];
    this.off = null;
    this.avatar = null;
    this.peerId = null;
    this.lastFlags = 0;
    this.groundY = -Infinity;
    this.shadowTick = Math.floor(Math.random() * 3);
    this.has = false;
    this.dummy = null; // dev dummy settings (sim only)
    this.lavaLook = false; // looks like lava without being in the round (sim only)
  }
}

export class Game {
  constructor({ scene, net, me, ui }) {
    this.scene = scene;
    this.net = net;
    this.me = me;
    this.ui = ui;
    this.map = null;
    this.ents = new Map();
    this.selfId = 1;
    this.mode = 'infection';
    this.botCount = 4;
    this.phase = 'wait';
    this.timer = 0;
    this.tagged = new Set();
    this.frozen = new Map(); // id -> until (ms): GT's 5 s freeze after a tag
    this.sub = null; // the rules in play (infection under 4 players plays 'tag', ...)
    this.lastTag = 0;
    this.lastIt = new Set(); // last round's first it (GT avoids picking them again)
    this.ice = new Map(); // freeze tag: id -> since (ms)
    this.dead = new Set(); // hunt: out
    this.order = []; // hunt: the ring
    this.slowed = new Map(); // hunt: id -> until
    this.slowCool = new Map(); // hunt: an out player's next slow
    this.guardian = new Guardian(this); // guardian: the idol, who's the guardian (js/guardian.js)
    this.brawl = new Paintbrawl(this); // paintbrawl: teams, balloons, paintballs (js/paintbrawl.js)
    this.nextId = 2;
    this.sendT = 0;
    this.rng = mulberry32((Math.random() * 1e9) | 0);
    this.claimT = new Map();
    this.hostName = '';
    this._hit = makeHit();
    this.hostGen = 0;
    this.version = 0; // bumps whenever the roster/game state changes (for boards)
    this.banned = new Set(); // uids kicked from the lobby you host (this session)
    this.devBans = new Map(); // a dev's ID -> the bans that dev gave (signed: js/ident.js; main.js keeps it: 'devbans')
    this.botBans = new Map(); // host: a bot a dev reported -> { at (ms) its ban lands, by (the dev's ent) }
    this.lastSnap = 0;
    // spectator sim (sim.html): bots offline too, you can be an invisible ghost, the clock can stop
    this.sim = false;
    this.ghost = false;
    this.maxBots = 9;
    this.botSpeed = 1;
    this.paused = false;
    this.clock = 0; // the `now` of the latest update (ms)

    net.on('host', () => this.becomeHost());
    net.on('client', () => this.becomeClient());
    net.on('offline', () => this.becomeHost(true));
    net.on('hostLost', () => this.ui.toast('Host left - finding a new host...'));
    net.on('failed', () => this.becomeHost(true));
    net.on('peerJoin', (pid) => this.onPeerJoin(pid));
    net.on('peerLeave', (pid) => this.onPeerLeave(pid));
    net.on('peerData', (pid, d) => this.onHostMsg(pid, d));
    net.on('data', (d) => this.onClientMsg(d));
  }

  // offline counts as hosting your own game; while (re)connecting nobody runs the rules
  get isHost() {
    return this.net.role === 'host' || this.net.role === 'offline';
  }
  setMap(map) {
    this.map = map;
    this.guardian.setMap(map);
    for (const e of [...this.ents.values()]) {
      if (e.dummy) this.removeEnt(e.id); // dummies were put somewhere on the old map
      else if (e.kind === 'bot') this.placeBot(e);
    }
  }
  // the real GT maps swap collision when the zone changes (forest / City)
  setPhys(phys) {
    for (const e of this.ents.values()) if (e.mover) e.mover.phys = phys;
  }

  // --------------------------------------------------------------------- roles
  reset() {
    this.world = {};
    for (const e of this.ents.values()) e.avatar?.dispose();
    this.ents.clear();
    this.tagged.clear();
    this.frozen.clear();
    this.ice.clear();
    this.dead.clear();
    this.slowed.clear();
    this.botBans.clear();
    this.order = [];
    this.guardian.reset();
    this.brawl.reset();
    this.brawl.clear();
    this.sub = null;
    this.phase = 'wait';
    this.version++;
  }
  addMe(id) {
    this.selfId = id;
    const e = new Ent(id, this.me.name, this.me.color, 'me');
    e.cos = this.me.cos;
    e.uid = this.me.uid;
    e.dev = this.me.dev;
    e.tier = this.me.tier || '';
    e.gifts = this.me.gifts || new Set();
    this.ents.set(id, e);
    return e;
  }
  becomeHost(offline = false) {
    this.reset();
    this.nextId = 2;
    this.addMe(1);
    this.syncBots();
    this.phase = 'wait';
    if (!offline) {
      this.ui.toast(`You're hosting room ${this.net.code}`);
      audio.jingle('join');
    }
    this.version++;
  }
  becomeClient() {
    this.reset();
    this.lastSnap = performance.now();
    // (your public key: the host checks you hold it, which gives you your ID - js/ident.js)
    this.net.send({ t: 'hi', n: this.me.name, c: this.me.color, cos: this.me.cos, pub: this.me.pub, v: 2 });
  }
  // Bots only fill a lobby you host in BOTS mode; the offline stump is just you, like GT (the sim has them offline).
  syncBots() {
    if (!this.isHost) return;
    const want = (this.net.role === 'host' && this.mode === 'bots') || this.sim ? this.botCount : 0;
    const bots = [...this.ents.values()].filter((e) => e.kind === 'bot' && !e.dummy);
    while (bots.length > want) {
      const b = bots.pop();
      this.removeEnt(b.id);
    }
    let i = bots.length;
    while (bots.length < want) {
      const id = this.nextId++;
      const e = new Ent(id, BOT_NAMES[(id + i) % BOT_NAMES.length], BOT_COLORS[(id * 7) % BOT_COLORS.length], 'bot');
      e.cos = randomCos(this.rng);
      e.uid = 'bot-' + id;
      e.mover = new GlideMover(this.map.phys, { speed: 4.1, sprint: 5.9 });
      e.ai = new BotAI(this.rng);
      this.placeBot(e);
      this.ents.set(id, e);
      bots.push(e);
      i++;
    }
    this.rosterChanged();
  }
  placeBot(e) {
    if (!e.mover || !this.map) return;
    e.mover.phys = this.map.phys;
    if (e.dummy) e.mover.reset(e.dummy.home, e.dummy.yaw);
    else e.mover.reset(this.randomGroundPoint(_v), this.rng() * Math.PI * 2);
  }
  randomGroundPoint(out, area = null) {
    const a = area || this.map.botArea || { center: this.map.spawn.pos, radius: 3 };
    for (let i = 0; i < 12; i++) {
      const ang = this.rng() * Math.PI * 2, d = Math.sqrt(this.rng()) * a.radius;
      _a.set(a.center.x + Math.cos(ang) * d, a.center.y + 14, a.center.z + Math.sin(ang) * d);
      if (this.map.phys.castSphere(_a, 0.2, _down, this._hit) && this._hit.normal.y > 0.6) {
        return out.copy(this._hit.pos).setY(this._hit.pos.y - 0.2 + 0.95);
      }
    }
    return out.copy(this.map.spawn.pos);
  }
  removeEnt(id) {
    const e = this.ents.get(id);
    if (!e) return;
    e.avatar?.dispose();
    this.ents.delete(id);
    this.tagged.delete(id);
    this.frozen.delete(id);
    this.ice.delete(id);
    this.dead.delete(id);
    this.slowed.delete(id);
    this.version++;
  }

  // --------------------------------------------------------------------- host messages
  onPeerJoin(pid) {
    // wait for 'hi'
  }
  onPeerLeave(pid) {
    for (const e of this.ents.values()) {
      if (e.peerId === pid) {
        this.ui.toast(`${e.name} left`);
        audio.jingle('leave');
        this.removeEnt(e.id);
        this.rosterChanged();
      }
    }
  }
  onHostMsg(pid, d) {
    if (!d || typeof d !== 'object') return;
    let e = null;
    for (const x of this.ents.values()) if (x.peerId === pid) e = x;
    if (d.t === 'hi') {
      if (e) return;
      const humans = [...this.ents.values()].filter((x) => x.kind !== 'bot').length;
      if (humans >= MAX_HUMANS) {
        this.net.sendTo(pid, { t: 'full' });
        this.net.kick(pid);
        return;
      }
      const id = this.nextId++;
      e = new Ent(id, cleanName(d.n), toColor(d.c), 'human');
      // no ID (and so no dev) until they prove which is theirs: their answer to the challenge in 'wel' (below)
      e.dev = false;
      e.rawCos = d.cos;
      e.cos = cleanCos(d.cos, false);
      e.uid = '';
      e.pub = d.pub && typeof d.pub.x === 'string' && typeof d.pub.y === 'string' ? { x: d.pub.x.slice(0, 64), y: d.pub.y.slice(0, 64) } : null;
      e.peerId = pid;
      e.lastMsg = performance.now();
      this.ents.set(id, e);
      if (this.phase === 'play' && (this.sub === 'infection' || this.sub === 'freeze')) this.tagged.add(id);
      if (this.phase === 'play' && this.sub === 'hunt') this.dead.add(id);
      e.nonce = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + Date.now().toString(36);
      this.net.sendTo(pid, { t: 'wel', id, m: this.mode, nonce: e.nonce, w: this.world });
      // no proof within 10 s: they can't have an ID here
      setTimeout(() => this.ents.get(id) === e && !e.uid && this.kick(id), 10000);
      this.ui.toast(`${e.name} joined`);
      audio.jingle('join');
      this.rosterChanged();
      return;
    }
    if (!e) return;
    e.lastMsg = performance.now();
    if (d.t === 's' && Array.isArray(d.s) && d.s.length === ST) {
      this.pushState(e, d.ts, d.s);
    } else if (d.t === 'tag') {
      this.claimTag(e.id, d.id, true);
    } else if (d.t === 'shoot' && this.mode === 'paintbrawl') {
      this.brawl.shoot(e.id, d.p, d.v, this.clock || performance.now());
    } else if (d.t === 'pbhit' && this.mode === 'paintbrawl') {
      this.brawl.hit(e.id, d.id, this.clock || performance.now());
    } else if (d.t === 'eject' && this.mode === 'guardian') {
      this.guardian.eject(e.id);
    } else if (d.t === 'idol' || d.t === 'slap' || d.t === 'slam') {
      this.guardianMsg(e, d, this.clock || performance.now());
    } else if (d.t === 'rep') {
      this.fileReport(e, d.id, d.reason);
    } else if (d.t === 'id' && e.nonce) {
      // their answer to the join challenge: it proves which ID is theirs (and so whether they're a dev)
      const nonce = e.nonce;
      e.nonce = null; // one try per join
      checkAnswer(e.pub || {}, nonce, d.sig).then(async (id) => {
        if (this.ents.get(e.id) !== e) return;
        if (!id) return this.kick(e.id);
        e.uid = id;
        // the latest word a dev gave on them, if they have one (an unban gets to hosts this way)
        const own = d.ban && (await checkBan(d.ban));
        if (own && own.id === id) this.fileBan(own);
        if (this.ents.get(e.id) !== e) return;
        // banned: told why and for how long (their game shows it everywhere and keeps them out of rooms), then removed
        const ban = this.banOf(id);
        const last = this.latestBan(id); // they still show a ban that has since been lifted: hand them the unban
        if (!ban && own && last && last.at > own.at) this.net.sendTo(e.peerId, { t: 'banned', r: last });
        if (ban) this.net.sendTo(e.peerId, { t: 'banned', r: ban });
        if (ban || this.banned.has(id)) return this.kick(e.id);
        // the owner's gifts to them (a tier, items): signed, so they can't make them up
        await this.takeGifts(e, d.gifts);
        if (this.ents.get(e.id) !== e) return;
        if (e.tier === 'owner') {
          // the owner brings their (signed) bans: kept out of this lobby, and every lobby this player hosts from now on
          Promise.all((Array.isArray(d.bans) ? d.bans : []).slice(0, 500).map(checkBan)).then((rs) => {
            this.devBans.set(id, rs.filter((r) => r && r.by === id));
            this.onDevBans?.();
            for (const r of this.devBans.get(id)) this.applyBan(r);
          });
        }
        this.rosterChanged();
      });
    } else if (d.t === 'ban' && e.tier === 'owner') {
      checkBan(d.r).then((r) => r && r.by === e.uid && this.applyBan(r, true)); // the owner in this lobby banned a player ID
    } else if (d.t === 'ogift' && e.tier === 'owner') {
      checkGift(d.g).then((x) => x && this.forwardGift(x)); // pass the owner's gift on to that player
    } else if (d.t === 'gifts' && e.uid) {
      this.takeGifts(e, d.gifts).then(() => this.rosterChanged()); // the owner gave them something just now
    } else if (d.t === 'oworld' && e.tier === 'owner') {
      this.setWorld(d.w); // the owner (a player here) changed the world
    } else if (d.t === 'oann' && e.tier === 'owner') {
      this.ann(d.s, e.name); // the owner's announcement
    } else if (d.t === 'obring' && e.tier === 'owner') {
      this.bringAll(d.p, e.id); // the owner brought everyone to them
    } else if (d.t === 'okick' && e.tier === 'owner') {
      this.kick(d.id); // the owner (a player here) kicked someone
    } else if (d.t === 'p') {
      e.name = cleanName(d.n);
      e.color = toColor(d.c);
      e.rawCos = d.cos;
      e.cos = cleanCos(d.cos, { tier: e.tier, gifts: e.gifts });
      e.avatar?.setColor(e.color);
      e.avatar?.setName(e.name);
      e.avatar?.setCosmetics(e.cos);
      this.rosterChanged();
    }
  }
  // their tier (the lists, or one the owner gave them) and the items the owner gave them -> their cosmetics again
  // gifts and tiers go player to player: GitHub Pages has no mailbox to keep them in
  deliverGift(g) {
    if (this.net.role === 'client') this.net.send({ t: 'ogift', g });
    else this.forwardGift(g);
  }
  forwardGift(g) {
    for (const e of this.ents.values()) if (e.kind === 'human' && e.uid === g.id) this.net.sendTo(e.peerId, { t: 'gift', g });
    if (g.id === this.me.uid) this.onGift?.(g);
  }

  async takeGifts(e, raw) {
    const list = (await Promise.all((Array.isArray(raw) ? raw : []).slice(0, 300).map(checkGift))).filter((g) => g && g.id === e.uid);
    const g = giftsOf(list);
    e.tier = tierOf(e.uid, g.tier);
    e.dev = e.tier === 'dev' || e.tier === 'owner';
    e.gifts = g.items;
    e.cos = cleanCos(e.rawCos, { tier: e.tier, gifts: e.gifts });
    e.avatar?.setCosmetics(e.cos);
  }
  rosterChanged() {
    this.version++;
    if (this.net.role !== 'host') return;
    this.net.broadcast({ t: 'ros', l: this.roster() });
  }
  roster() {
    return [...this.ents.values()].map((e) => [e.id, e.name, e.color, e.kind === 'bot' ? 1 : 0, e.kind === 'me' ? 1 : 0, e.kind === 'me' ? this.me.cos : e.cos, e.kind === 'me' ? this.me.uid : e.uid, e.kind === 'me' ? this.me.tier || '' : e.tier || '', [...((e.kind === 'me' ? this.me.gifts : e.gifts) || [])]]);
  }

  // --------------------------------------------------------------------- client messages
  onClientMsg(d) {
    if (!d || typeof d !== 'object') return;
    if (d.t === 'wel') {
      this.reset();
      this.addMe(d.id);
      this.mode = d.m;
      this.world = worldWith({}, d.w);
      // prove your ID to the host (a dev also hands over their ban list)
      if (this.me.ident && d.nonce) signChallenge(this.me.ident, d.nonce).then((sig) => this.net.send({ t: 'id', sig, bans: this.me.tier === 'owner' ? this.me.devBanList?.() || [] : undefined, ban: this.me.ownBan?.() || undefined, gifts: this.me.giftList?.() || [] }));
      this.ui.toast(`Joined room ${this.net.code}`);
      audio.jingle('join');
      this.version++;
    } else if (d.t === 'ann') {
      this.me.onAnnounce?.(cleanAnn(d.s), cleanName(d.n));
    } else if (d.t === 'tp' && isPos(d.p)) {
      this.me.onTeleport?.(d.p); // the owner brought everyone to them
    } else if (d.t === 'world') {
      this.world = worldWith({}, d.w);
      this.version++;
    } else if (d.t === 'full') {
      this.ui.roomFull();
    } else if (d.t === 'ros') {
      const keep = new Set();
      for (const [id, name, color, bot, host, cos, uid, tier, gifts] of d.l) {
        keep.add(id);
        if (id === this.selfId) continue;
        let e = this.ents.get(id);
        if (!e) {
          e = new Ent(id, name, color, bot ? 'bot' : 'human');
          this.ents.set(id, e);
        }
        e.isHost = !!host;
        e.uid = String(uid || ''); // their ID (the host checked it)
        // their tier and the owner's gifts to them (the host checked the owner signed them)
        e.tier = tierOf(e.uid, tier === 'dev' || tier === 'mod' ? tier : '');
        e.dev = e.tier === 'dev' || e.tier === 'owner';
        e.gifts = new Set(Array.isArray(gifts) ? gifts.slice(0, 300).map(String) : []);
        const c = cleanCos(cos, { tier: e.tier, gifts: e.gifts });
        if (JSON.stringify(c) !== JSON.stringify(e.cos)) {
          e.cos = c;
          e.avatar?.setCosmetics(c);
        }
        if (e.name !== name || e.color !== color) {
          e.name = name;
          e.color = color;
          e.avatar?.setColor(color);
          e.avatar?.setName(name);
        }
      }
      for (const id of [...this.ents.keys()]) if (!keep.has(id) && id !== this.selfId) this.removeEnt(id);
      this.version++;
    } else if (d.t === 'snap') {
      this.lastSnap = performance.now();
      for (const row of d.e) {
        const id = row[0];
        if (id === this.selfId) continue;
        const e = this.ents.get(id);
        if (e) this.pushState(e, d.ts, row.slice(1));
      }
      const [mode, phase, tagged, frozen, timer, x] = d.g;
      if (x) {
        if (x.s !== this.sub) this.version++;
        this.sub = x.s;
        this.order = Array.isArray(x.o) ? x.o : [];
        this.dead = new Set(x.d || []);
        this.ice = new Map((x.i || []).map((id) => [id, 0]));
        this.slowed = new Map((x.l || []).map((id) => [id, Infinity]));
        if (x.gd) this.guardian.read(x.gd, performance.now());
        if (x.pb) this.brawl.read(x.pb);
      }
      const wasMeTagged = this.tagged.has(this.selfId);
      if (mode !== this.mode || phase !== this.phase) this.version++;
      this.mode = mode;
      this.phase = phase;
      this.timer = timer;
      const tg = new Set(tagged);
      if (tg.size !== this.tagged.size || [...tg].some((x) => !this.tagged.has(x))) this.version++;
      this.tagged = tg;
      this.frozen = new Map(frozen.map((id) => [id, 1]));
      if (!wasMeTagged && this.tagged.has(this.selfId)) this.me.onTagged?.();
    } else if (d.t === 'ev') {
      this.onEvent(d);
    } else if (d.t === 'rep' && d.r && this.me.tier) {
      this.me.onReport?.(d.r);
    } else if (d.t === 'gift') {
      checkGift(d.g).then((x) => x && this.onGift?.(x));
    } else if (d.t === 'banned') {
      this.me.onBanned?.(d.r); // a dev banned you (main.js checks it's really a dev's)
    } else if (d.t === 'bban' && this.me.tier === 'owner') {
      this.ui.toast(`${cleanName(d.n)} banned`); // a bot you reported, banned by the host's lobby
    } else if (d.t === 'kick') {
      this.me.onKicked?.();
    }
  }

  // ------------------------------------------------------------------ reports / moderation
  // A report goes to the host, who hands it to everyone in the lobby with DEV unlocked (and keeps it if
  // the host has DEV). The reporter's own copy is saved by main.js.
  report(targetId, reason) {
    if (this.net.role === 'client') this.net.send({ t: 'rep', id: targetId, reason });
    else this.fileReport(this.ents.get(this.selfId), targetId, reason);
  }
  fileReport(from, targetId, reason) {
    const t = this.ents.get(targetId);
    if (!from || !t || t === from || !REPORT_REASONS.includes(reason)) return;
    const r = { at: Date.now(), room: this.net.code || 'OFFLINE', reporter: from.kind === 'me' ? this.me.name : from.name, reporterId: from.uid, target: t.kind === 'me' ? this.me.name : t.name, targetId: t.uid, reason, tier: (from.kind === 'me' ? this.me.tier : from.tier) || '' };
    // (a dev's report of a player bans them: their game signs the ban and hands it over - applyBan.) A bot's ban takes
    // 2-16 s to go through, as if the system were loading it
    const owner = (from.kind === 'me' ? this.me.tier : from.tier) === 'owner';
    if (owner && t.kind === 'bot' && !t.dummy && !this.botBans.has(t)) this.botBans.set(t, { at: (this.clock || performance.now()) + 2000 + Math.random() * 14000, by: from });
    if (this.me.tier && from.kind !== 'me') this.me.onReport?.(r);
    for (const e of this.ents.values()) if (e.kind === 'human' && e.tier && e !== from) this.net.sendTo(e.peerId, { t: 'rep', r });
  }
  // the owner's change to the world (null: all back to normal): as the host (or on your own) straight away, as a player
  // through the host
  setWorld(patch) {
    if (this.net.role === 'client') {
      this.net.send({ t: 'oworld', w: patch ?? null });
      return;
    }
    this.world = patch ? worldWith(this.world, patch) : {};
    if (this.net.role === 'host') this.net.broadcast({ t: 'world', w: this.world });
    this.version++;
  }
  // OWNER TOOLS > ANNOUNCE: a message everyone in the room sees in front of them
  announce(s) {
    if (this.net.role === 'client') this.net.send({ t: 'oann', s });
    else this.ann(s, this.me.name);
  }
  ann(s, n) {
    s = cleanAnn(s);
    if (!s) return;
    if (this.net.role === 'host') this.net.broadcast({ t: 'ann', s, n });
    this.me.onAnnounce?.(s, cleanName(n));
  }
  // OWNER TOOLS > BRING EVERYONE: every player to p (the owner's head)
  bring(p) {
    if (this.net.role === 'client') this.net.send({ t: 'obring', p });
    else this.bringAll(p, this.selfId);
  }
  bringAll(p, byId) {
    if (!isPos(p)) return;
    for (const e of this.ents.values()) if (e.kind === 'human' && e.id !== byId) this.net.sendTo(e.peerId, { t: 'tp', p });
    if (byId !== this.selfId) this.me.onTeleport?.(p);
  }
  // the owner as a player: the host kicks them
  ownerKick(id) {
    if (this.net.role !== 'client' || !this.ents.has(id)) return false;
    this.net.send({ t: 'okick', id });
    return true;
  }
  // host only: remove a player and keep them out of this lobby for the session
  kick(id) {
    const e = this.ents.get(id);
    if (this.net.role !== 'host' || !e || e.kind !== 'human') return false;
    if (e.uid) this.banned.add(e.uid);
    this.net.sendTo(e.peerId, { t: 'kick' });
    this.net.kick(e.peerId);
    this.removeEnt(id);
    this.rosterChanged();
    return true;
  }
  // a dev's signed ban (js/ident.js signBan / checkBan; a dev gives one by reporting a player, or DEV 8): the host
  // removes whoever has that ID, telling them first (their game then keeps them out of every room until it's over), and
  // with keep, files it with that dev's bans (kept out of every lobby this player hosts from now on); a dev who isn't the
  // host hands it to the host. Returns how many were removed (-1: handed to the host)
  applyBan(r, keep = false) {
    if (this.net.role === 'client') {
      this.net.send({ t: 'ban', r });
      return -1;
    }
    if (keep) this.fileBan(r);
    if (r.until <= Date.now()) this.banned.delete(r.id); // an unban also lifts the kick's lobby block
    if (r.until <= Date.now()) return 0;
    if (r.id === this.me.uid) {
      this.me.onBanned?.(r); // (the host is the one banned: they leave)
      return 1;
    }
    let n = 0;
    for (const e of [...this.ents.values()])
      if (e.kind === 'human' && e.uid === r.id) {
        this.net.sendTo(e.peerId, { t: 'banned', r });
        if (this.kick(e.id)) n++;
      }
    return n;
  }
  // every dev's bans this player knows: their own (a dev's: main.js S.bans), and the ones devs brought to lobbies it hosted
  banLists() {
    return [this.me.devBanList?.() || [], ...this.devBans.values()];
  }
  // the latest word any dev gave on an ID (a ban, or one ended early), if any
  latestBan(id) {
    let best = null;
    for (const list of this.banLists()) for (const r of list) if (r.id === id && (!best || (r.at || 0) > (best.at || 0))) best = r;
    return best;
  }
  // their ban, if it's running
  banOf(id) {
    const r = this.latestBan(id);
    return r && r.until > Date.now() ? r : null;
  }
  // a dev's signed word on an ID that reached this host some other way (a player shows the one they were given when they
  // join - so an unban gets round): filed with that dev's bans if it's newer than what they had on that ID
  fileBan(r) {
    const list = this.devBans.get(r.by) || [], old = list.find((x) => x.id === r.id);
    if (old && (old.at || 0) >= r.at) return;
    this.devBans.set(r.by, [r, ...list.filter((x) => x !== old)].slice(0, 500));
    this.onDevBans?.();
  }
  // how many times an ID has been banned (the most any list knows of)
  banCount(id) {
    let n = 0;
    for (const list of this.banLists()) for (const r of list) if (r.id === id) n = Math.max(n, r.n);
    return n;
  }
  isBanned(id) {
    return !!id && (this.banned.has(id) || !!this.banOf(id));
  }
  newRound() {
    if (!this.isHost) return false;
    this.startRound();
    return true;
  }
  toggleLava() {
    if (!this.isHost || this.mode === 'casual') return false;
    if (this.tagged.has(this.selfId)) this.tagged.delete(this.selfId);
    else this.tagged.add(this.selfId);
    if (this.phase !== 'play') this.phase = 'play';
    this.version++;
    return true;
  }

  // ------------------------------------------------------------------ dev dummies + sim controls (js/sim.js)
  // o: { name, color, cos, behavior, pose, pos (head, world), yaw, inGame, look }
  addDummy(o) {
    const id = this.nextId++;
    const name = String(o.name || 'DUMMY').toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 16) || 'DUMMY';
    const e = new Ent(id, name, toColor(o.color), 'bot');
    e.dummy = {
      behavior: DUMMY_BEHAVIORS.includes(o.behavior) ? o.behavior : 'idle',
      pose: DUMMY_POSES.includes(o.pose) ? o.pose : 'rest',
      home: o.pos.clone(),
      yaw: o.yaw || 0,
      pitch: 0,
      inGame: o.inGame !== false,
      look: !!o.look,
      area: { center: o.pos.clone(), radius: 10 }, // where a wandering / playing dummy stays
    };
    e.cos = cleanCos(o.cos); // dev: staff items allowed
    e.uid = 'dummy-' + id;
    e.mover = new GlideMover(this.map.phys, { speed: 4.1, sprint: 5.9 });
    e.mover.reset(o.pos, e.dummy.yaw);
    e.ai = new BotAI(this.rng);
    this.ents.set(id, e);
    this.stepDummy(e, 0); // a valid pose straight away, even while paused
    this.rosterChanged();
    return e;
  }
  stepDummy(e, dt) {
    const d = e.dummy, m = e.mover;
    m.frozen = this.frozen.has(e.id);
    const still = d.behavior === 'statue' || d.behavior === 'idle';
    if (still && d.look) this.lookAtMe(e, dt);
    if (d.behavior === 'statue') {
      m.pos.copy(d.home);
      m.vel.set(0, 0, 0);
      m.grounded = false;
    } else if (d.behavior === 'idle') {
      m.update(dt, IDLE_INPUT);
    } else {
      e.ai.update(dt, e, this);
      m.update(dt, e.ai.input);
    }
    if (still) {
      m.yaw = d.yaw;
      m.pitch = d.pitch;
    }
    if (m.pos.y < this.map.killY) m.reset(d.home, d.yaw);
    // idle + rest keeps the mover's own knuckles-on-the-ground stance
    if (d.behavior === 'statue' || (d.behavior === 'idle' && d.pose !== 'rest')) poseHands(m, d.pose, this.clock / 1000);
    writeMover(m, e.st);
  }
  lookAtMe(e, dt) {
    const me = this.ents.get(this.selfId);
    if (!me) return;
    const d = e.dummy;
    readVec(me.st, 0, _a).sub(e.mover.pos);
    const flat = Math.hypot(_a.x, _a.z);
    if (flat < 0.05) return;
    const k = dt ? Math.min(1, dt * 6) : 1;
    d.yaw += angleDiff(d.yaw, Math.atan2(-_a.x, -_a.z)) * k;
    d.pitch += (clamp(Math.atan2(_a.y, flat), -0.9, 0.9) - d.pitch) * k;
  }
  isLava(e) {
    return this.tagged.has(e.id) || !!e.lavaLook;
  }
  // lava for real when it's in a running round, otherwise just the look
  devLava(id, on = null) {
    const e = this.ents.get(id);
    if (!e) return;
    const want = on ?? !this.isLava(e);
    const live = this.players().includes(e) && this.mode !== 'casual' && this.phase === 'play';
    if (want && live) {
      e.lavaLook = false;
      this.tagged.add(id);
    } else if (want) e.lavaLook = true;
    else {
      e.lavaLook = false;
      this.tagged.delete(id);
    }
    this.version++;
  }
  setInGame(id, on) {
    const e = this.ents.get(id);
    if (!e?.dummy) return;
    e.dummy.inGame = on;
    if (!on && this.tagged.delete(id)) e.lavaLook = true; // out of the round, keeps the look
    this.version++;
  }
  setGhost(on) {
    this.ghost = on;
    if (on) this.tagged.delete(this.selfId);
    this.version++;
  }

  pushState(e, ts, s) {
    const now = performance.now();
    if (typeof ts !== 'number') ts = now;
    const o = now - ts;
    if (e.off == null || o < e.off) e.off = o;
    else e.off += (o - e.off) * 0.01;
    const last = e.buf[e.buf.length - 1];
    if (last && ts <= last.ts) return;
    const arr = new Float32Array(ST);
    for (let i = 0; i < ST; i++) arr[i] = +s[i] || 0;
    e.buf.push({ ts, st: arr });
    if (e.buf.length > 40) e.buf.shift();
    if (!e.has) {
      e.st.set(arr);
      e.has = true;
    }
  }
  interp(e, now) {
    const b = e.buf;
    if (!b.length) return;
    const t = now - e.off - INTERP_MS;
    let i = b.length - 1;
    while (i > 0 && b[i - 1].ts > t) i--;
    if (i === 0 || t >= b[b.length - 1].ts) {
      e.st.set(b[t >= b[b.length - 1].ts ? b.length - 1 : 0].st);
    } else {
      const A = b[i - 1], B = b[i];
      const k = clamp((t - A.ts) / Math.max(1, B.ts - A.ts), 0, 1);
      for (let j = 0; j < ST; j++) e.st[j] = j === 3 || j === 21 ? A.st[j] + angleDiff(A.st[j], B.st[j]) * k : j === FLAGS || j === HANDS_ST ? B.st[j] : lerp(A.st[j], B.st[j], k);
    }
    while (b.length > 2 && b[1].ts < t - 500) b.shift();
  }

  // --------------------------------------------------------------------- rules (host)
  // Gorilla Tag's own rules (its GorillaTagManager / HuntManager / FreezeTagManager / AmbushManager, read from the
  // game's code and scene values):
  //   infection  4+ players: one infected (frozen 5 s); a tag infects (frozen 5 s); everyone infected = round over,
  //              5 s later a new one. Under 4 players it plays classic tag. Late joiners start infected.
  //   tag        classic tag: one "it"; a tag passes it on (the new it frozen 5 s, no tag-backs for 5 s)
  //   ambush     infection, but the infected are stealthy: survivors barely see them (no name tag)
  //   ghost      ambush (GT also gives the infected scrying lenses)
  //   freeze     3+ players: 1/2/3 "it" (5+/10+ players); a tag freezes you in ice, a free teammate's touch thaws
  //              you; 10 s in the ice and you're it. All frozen or it = round over (3 s). Under 3: classic tag.
  //   hunt       4+ players: 5 s countdown, then everyone hunts the next player in a shuffled ring; tag your target
  //              and they're out (ice), you take on theirs. The out slow the living (3 s) with a touch. 2 left = over.
  //   casual     no tagging
  setMode(m) {
    if (!MODES.includes(m) || !this.isHost) return;
    this.mode = m;
    this.sub = null;
    this.syncBots(); // in or out with BOTS
    this.startRound();
    this.version++;
  }
  setBots(n) {
    this.botCount = clamp(n | 0, 0, this.maxBots);
    if (this.isHost) this.syncBots();
  }
  // everyone in the round (not the sim's ghost camera, not dummies taken out of the game)
  players() {
    const out = [];
    for (const e of this.ents.values()) {
      if (this.ghost && e.kind === 'me') continue;
      if (e.dummy && !e.dummy.inGame) continue;
      out.push(e);
    }
    return out;
  }
  // the rules actually in play: infection-like modes are classic tag until enough players are in
  rulesFor(n) {
    const m = this.mode;
    if (m === 'casual') return 'casual';
    if (m === 'guardian') return 'guardian';
    if (m === 'paintbrawl') return 'paintbrawl';
    if (m === 'hunt') return 'hunt';
    if (m === 'tag') return 'tag';
    if (m === 'freeze') return n >= 3 ? 'freeze' : 'tag';
    return n >= 4 ? 'infection' : 'tag'; // infection, bots, ambush, ghost
  }
  startRound() {
    const now = this.clock || performance.now();
    this.tagged.clear();
    this.frozen.clear();
    this.ice.clear();
    this.dead.clear();
    this.slowed.clear();
    this.order = [];
    const ps = this.players();
    this.sub = this.rulesFor(ps.length);
    if (this.sub === 'paintbrawl') {
      if (ps.length >= 2) this.brawl.start(ps);
      else {
        this.brawl.reset();
        this.phase = 'wait';
        this.version++;
      }
      return;
    }
    if (this.sub === 'guardian') {
      // no rounds: the idol appears and whoever taps it first is the guardian (even on your own)
      this.guardian.start(now);
      this.phase = 'play';
      this.timer = 0;
      this.version++;
      this.event({ t: 'ev', k: 'start', it: [] });
      return;
    }
    if (this.sub === 'casual' || ps.length < 2) {
      this.phase = this.sub === 'casual' ? 'play' : 'wait';
      this.version++;
      return;
    }
    if (this.sub === 'hunt') {
      if (ps.length < 4) {
        this.phase = 'wait';
        this.version++;
        return;
      }
      this.phase = 'count'; // GT's 5 s countdown before the hunt
      this.timer = 5;
      this.version++;
      this.event({ t: 'ev', k: 'count' });
      return;
    }
    // who starts it: infection 1 (frozen 5 s), freeze 1/2/3 by players, tag 1 (not frozen); not last round's
    const k = this.sub === 'freeze' ? (ps.length >= 10 ? 3 : ps.length >= 5 ? 2 : 1) : 1;
    const pool = ps.filter((p) => ps.length < 3 || !this.lastIt.has(p.id));
    const from = pool.length >= k ? pool : ps.slice();
    this.lastIt.clear();
    for (let i = 0; i < k && from.length; i++) {
      const p = from.splice(Math.floor(this.rng() * from.length), 1)[0];
      this.tagged.add(p.id);
      this.lastIt.add(p.id);
      if (this.sub === 'infection') this.frozen.set(p.id, now + TAG_FREEZE);
    }
    this.lastTag = now; // infection: no tags for 5 s; freeze: 3 s grace
    this.phase = 'play';
    this.timer = 0;
    this.version++;
    this.event({ t: 'ev', k: 'start', it: [...this.tagged] });
  }
  // the hunt's ring: each player's target is the next one still in
  targetOf(id) {
    const o = this.order, i = o.indexOf(id);
    if (i < 0 || this.dead.has(id)) return null;
    for (let k = 1; k < o.length; k++) {
      const t = o[(i + k) % o.length];
      if (!this.dead.has(t) && this.ents.has(t)) return t === id ? null : t;
    }
    return null;
  }
  hunterOf(id) {
    for (const h of this.order) if (this.targetOf(h) === id) return h;
    return null;
  }
  hostRules(dt, now) {
    const ps = this.players();
    for (const [id, until] of this.frozen) if (until < now) this.frozen.delete(id);
    for (const [id, until] of this.slowed) if (until < now) this.slowed.delete(id);
    for (const id of this.tagged) if (!this.ents.has(id)) this.tagged.delete(id);
    if (this.mode === 'casual') {
      if (this.tagged.size) this.tagged.clear();
      this.sub = 'casual';
      this.phase = 'play';
      return;
    }
    if (this.mode === 'paintbrawl') {
      if (this.sub !== 'paintbrawl') return this.startRound();
      if (this.tagged.size) this.tagged.clear();
      this.brawl.host(dt, now, ps);
      return;
    }
    if (this.mode === 'guardian') {
      if (this.sub !== 'guardian' || this.phase !== 'play') return this.startRound();
      if (this.tagged.size) this.tagged.clear();
      this.guardian.host(dt, now);
      return;
    }
    if (ps.length < 2) {
      if (this.phase !== 'wait') {
        this.phase = 'wait';
        this.tagged.clear();
        this.ice.clear();
        this.dead.clear();
        this.version++;
      }
      return;
    }
    // the rules change with the head count (e.g. infection's classic tag under 4 players): start over
    if (this.phase !== 'end' && this.rulesFor(ps.length) !== this.sub) return this.startRound();
    if (this.phase === 'wait') return this.startRound();
    if (this.phase === 'end') {
      this.timer -= dt;
      if (this.timer <= 0) this.startRound();
      return;
    }
    if (this.phase === 'count') {
      this.timer -= dt;
      if (this.timer <= 0) {
        // the hunt starts: up to 10 players in a shuffled ring
        const ring = ps.slice(0, 10).map((p) => p.id);
        for (let i = ring.length - 1; i > 0; i--) {
          const j = Math.floor(this.rng() * (i + 1));
          [ring[i], ring[j]] = [ring[j], ring[i]];
        }
        this.order = ring;
        for (const p of ps) if (!ring.includes(p.id)) this.dead.add(p.id);
        this.phase = 'play';
        this.timer = 0;
        this.version++;
        this.event({ t: 'ev', k: 'start', it: [] });
      }
      return;
    }
    this.timer += dt;
    const sub = this.sub;
    if (sub === 'tag') {
      // exactly one it
      if (this.tagged.size === 0) {
        const p = ps[Math.floor(this.rng() * ps.length)];
        this.tagged.add(p.id);
        this.version++;
      } else if (this.tagged.size > 1) this.tagged = new Set([[...this.tagged][0]]);
    } else if (sub === 'infection') {
      if (this.tagged.size === 0) return this.startRound();
      if (ps.every((p) => this.tagged.has(p.id))) return this.endRound(5);
    } else if (sub === 'freeze') {
      if (this.tagged.size === 0) return this.startRound();
      // 10 s in the ice and you're it
      for (const [id, since] of this.ice)
        if (now - since >= FREEZE_THAW_IT) {
          this.ice.delete(id);
          this.tagged.add(id);
          this.version++;
          this.event({ t: 'ev', k: 'tag', a: id, v: id, x: 'iceit' });
        }
      if (ps.every((p) => this.tagged.has(p.id) || this.ice.has(p.id))) return this.endRound(3);
    } else if (sub === 'hunt') {
      const alive = this.order.filter((id) => !this.dead.has(id) && this.ents.has(id));
      if (alive.length <= 2) {
        for (const p of ps) this.frozen.set(p.id, now + TAG_FREEZE);
        return this.endRound(5, alive);
      }
    }
    // host-side tag detection for everything the host simulates (itself + bots); remote humans claim their own
    for (const a of ps) {
      if (a.kind === 'human') continue;
      for (const v of ps) {
        if (v === a || !this.canTag(a.id, v.id, now)) continue;
        if (touching(a.st, v.st, 0)) this.applyTag(a.id, v.id);
      }
    }
  }
  endRound(wait, winners = null) {
    if (!this.isHost || this.mode === 'casual' || (this.phase !== 'play' && wait == null)) return false;
    this.phase = 'end';
    this.timer = wait ?? 5;
    this.version++;
    this.event({ t: 'ev', k: 'end', s: this.sub, w: winners });
    return true;
  }
  // could a's touch do something to v right now (GT's LocalCanTag + the master's checks)?
  canTag(aId, vId, now) {
    if (this.phase !== 'play' || aId === vId) return false;
    const sub = this.sub, t = this.tagged;
    if (sub === 'tag') return t.has(aId) && !t.has(vId) && now > this.lastTag + TAG_FREEZE && !this.frozen.has(aId);
    if (sub === 'infection') return t.has(aId) && !t.has(vId) && now > this.lastTag + TAG_FREEZE;
    if (sub === 'freeze') {
      if (now <= this.lastTag + FREEZE_GRACE || this.ice.has(aId)) return false;
      if (t.has(aId)) return !t.has(vId) && !this.ice.has(vId); // it freezes the free
      return this.ice.has(vId); // the free thaw the frozen
    }
    if (sub === 'guardian' || sub === 'paintbrawl') return false; // slaps / paintballs, not tags
    if (sub === 'hunt') {
      if (this.frozen.has(aId) || this.dead.has(vId) || !this.order.includes(vId)) return false;
      if (this.dead.has(aId)) return !this.slowed.has(vId) && (this.slowCool.get(aId) || 0) < now; // the out slow the living
      return this.targetOf(aId) === vId;
    }
    return false;
  }
  claimTag(aId, vId, remote) {
    const a = this.ents.get(aId), v = this.ents.get(vId);
    const now = this.clock || performance.now();
    if (!a || !v || !this.canTag(aId, vId, now)) return;
    // be generous: the tagger saw the victim ~100-200 ms in the past
    const latest = (e) => (e.kind === 'human' && e.buf.length ? e.buf[e.buf.length - 1].st : e.st);
    if (touching(latest(a), latest(v), remote ? 0.9 : 0)) this.applyTag(aId, vId);
  }
  applyTag(aId, vId) {
    const now = this.clock || performance.now();
    let x = 'tag';
    if (this.sub === 'tag') {
      this.tagged.delete(aId);
      this.tagged.add(vId);
      this.frozen.set(vId, now + TAG_FREEZE);
      this.lastTag = now;
      x = 'it';
    } else if (this.sub === 'infection') {
      this.tagged.add(vId);
      this.frozen.set(vId, now + TAG_FREEZE);
      x = 'infect';
    } else if (this.sub === 'freeze') {
      if (this.tagged.has(aId)) {
        this.ice.set(vId, now);
        x = 'freeze';
      } else {
        this.ice.delete(vId);
        x = 'thaw';
      }
    } else if (this.sub === 'hunt') {
      if (this.dead.has(aId)) {
        this.slowed.set(vId, now + HUNT_SLOW);
        this.slowCool.set(aId, now + 1000);
        x = 'slow';
      } else {
        this.dead.add(vId);
        this.frozen.set(vId, now + TAG_FREEZE);
        x = 'kill';
      }
    }
    this.version++;
    this.event({ t: 'ev', k: 'tag', a: aId, v: vId, x });
  }
  event(ev) {
    if (this.net.role === 'host') this.net.broadcast(ev);
    this.onEvent(ev);
  }
  onEvent(ev) {
    const name = (id) => (id === this.selfId ? 'You' : this.ents.get(id)?.name || '?');
    const ORANGE = '#ff7a2f', MINT = '#9ff2c8', GOLD = '#ffcf5a', ICE = '#9fdcff';
    if (ev.k === 'tag') {
      const v = this.ents.get(ev.v), me = ev.v === this.selfId;
      const x = ev.x || 'tag';
      if (x === 'freeze' || x === 'thaw' || x === 'iceit') audio.freezeTag?.(x, v ? readVec(v.st, 0, _v) : null, me);
      else if (x === 'slow') audio.tagged(me ? null : v && readVec(v.st, 0, _v), me);
      else if (me) audio.tagged(null, true);
      else if (v) audio.tagged(readVec(v.st, 0, _v));
      if (me) {
        const say = { it: ["YOU'RE IT!", ORANGE], infect: ['YOU GOT TAGGED!', ORANGE], freeze: ['FROZEN! WAIT FOR A FRIEND', ICE], thaw: ['THAWED - RUN!', MINT], iceit: ["TOO LONG IN THE ICE - YOU'RE IT!", ORANGE], kill: ["YOU'RE OUT - TAG OTHERS TO SLOW THEM", ICE], slow: ['SLOWED!', ICE], tag: ['YOU GOT TAGGED!', ORANGE] }[x];
        this.ui.banner(say[0], say[1]);
        if (x !== 'thaw') this.me.onTagged?.();
      } else {
        const verb = { freeze: 'froze', thaw: 'thawed', kill: 'got', slow: 'slowed', iceit: 'is now it' }[x];
        this.ui.toast(x === 'iceit' ? `${name(ev.v)} is it now` : `${name(ev.a)} ${verb || 'tagged'} ${name(ev.v)}`);
      }
    } else if (ev.k === 'shot') {
      this.brawl.spawn(ev);
    } else if (ev.k === 'pop') {
      if (ev.v === this.selfId) {
        this.ui.banner(ev.n > 0 ? `POPPED! ${ev.n} BALLOON${ev.n > 1 ? 'S' : ''} LEFT` : "YOU'RE OUT - YOUR SHOTS SLOW THEM NOW", ev.n > 0 ? ORANGE : ICE);
        this.me.onTagged?.();
      } else this.ui.toast(`${name(ev.a)} popped ${name(ev.v)}${ev.n ? '' : ' - out!'}`);
    } else if (ev.k === 'stun') {
      if (ev.v === this.selfId) this.ui.banner('SLOWED!', ICE);
      audio.tagged(ev.v === this.selfId ? null : readVec(this.ents.get(ev.v)?.st || [0, 0, 0], 0, _b), ev.v === this.selfId);
    } else if (ev.k === 'launch') {
      // a guardian's slap / slam or the idol's knockback: the player's owner sends them flying
      const v = ev.v === this.selfId ? null : this.ents.get(ev.v);
      _a.fromArray(ev.vel || [0, 0, 0]);
      if (ev.v === this.selfId) this.me.launch?.(_a);
      else if (v?.mover && this.isHost) {
        v.mover.vel.copy(_a);
        v.mover.grounded = false;
        v.mover.pos.y += 0.05;
      }
    } else if (ev.k === 'guardian') {
      // GT: the idol explodes where it was; the new guardian hears themselves grow
      const at = Array.isArray(ev.p) ? _b.fromArray(ev.p) : null;
      if (!at || !audio.gtEvent('guardian', 'explode', at, 0.8)) if (ev.g) audio.jingle('start');
      if (ev.g === this.selfId) audio.gtEvent('guardian', 'grow', null, 0.7);
      if (ev.g === this.selfId) this.ui.banner('YOU ARE THE GUARDIAN!', GOLD);
      else if (ev.g) this.ui.toast(`${name(ev.g)} is the guardian`);
      else if (ev.eject) this.ui.toast(ev.eject === this.selfId ? 'You stopped being the guardian' : `${name(ev.eject)} stopped being the guardian`);
      if (!this.isHost) this.guardian.guardian = ev.g || 0;
    } else if (ev.k === 'idol') {
      // each tap: GT's activation stage sound for how far along it is, from the idol
      const at = this.guardian.idolPos(this.clock || performance.now(), _b), list = audio.gt?.guardian?.stage;
      if (!(list?.length && audio.playGT(list[Math.min(list.length - 1, Math.floor(ev.p * list.length))], at, 0.6))) audio.key();
      if (ev.a === this.selfId && ev.p < 1 && ev.p > 0) this.ui.toast(`Guardian idol: ${Math.round(ev.p * 100)}%`);
    } else if (ev.k === 'slap' || ev.k === 'slam') {
      const at = ev.k === 'slam' ? _b.fromArray(ev.p) : readVec(this.ents.get(ev.v)?.st || [0, 0, 0], 0, _b);
      if (!audio.gtEvent('guardian', ev.k, ev.v === this.selfId ? null : at, 0.8)) audio.tagged(at, false);
    } else if (ev.k === 'count') {
      audio.jingle('start');
      this.ui.banner(this.mode === 'paintbrawl' ? 'PAINTBRAWL STARTING IN 5...' : 'HUNT STARTING IN 5...', GOLD);
    } else if (ev.k === 'start') {
      audio.jingle('start');
      const it = (ev.it || []).includes(this.selfId);
      if (this.mode === 'hunt') this.ui.banner('THE HUNT IS ON!', MINT);
      else if (this.mode === 'guardian') this.ui.banner('GUARDIAN - TAP THE IDOL!', GOLD);
      else if (this.mode === 'paintbrawl') {
        const t = this.brawl.team.get(this.selfId);
        this.ui.banner(t != null ? `PAINTBRAWL - YOU'RE ${TEAMS[t].toUpperCase()}!` : 'PAINTBRAWL!', t === 1 ? '#7fb2ff' : ORANGE);
      }
      else this.ui.banner(it ? (this.sub === 'tag' ? "YOU'RE IT!" : "YOU'RE IT! TAG EVERYONE") : `${MODE_LABEL[this.mode === 'bots' ? 'infection' : this.mode]} - RUN!`, it ? ORANGE : MINT);
    } else if (ev.k === 'end') {
      audio.jingle('end');
      const won = (ev.w || []).includes(this.selfId);
      const msg = ev.s === 'paintbrawl' ? (ev.team >= 0 ? `${TEAMS[ev.team].toUpperCase()} TEAM WINS!` : 'NOBODY WINS') : ev.s === 'hunt' ? (won ? 'YOU WON! CONGRATS, HUNTER!' : 'HUNT OVER') : ev.s === 'freeze' ? 'ROUND OVER - EVERYONE IS FROZEN' : 'ROUND OVER - EVERYONE IS LAVA';
      this.ui.banner(msg, GOLD);
    }
  }
  // how this monke looks (GT's skins): lava infected, rock "it" in classic tag, snowflake "it" in freeze tag,
  // ice frozen / out of the hunt, near-invisible infected in ambush and ghost (to the survivors)
  lookOf(e) {
    if (e.lavaLook) return 'lava';
    const it = this.tagged.has(e.id), sub = this.sub;
    if (this.ice.has(e.id) || (sub === 'hunt' && this.dead.has(e.id))) return 'ice';
    if (!it || sub === 'casual') return null;
    if (sub === 'tag') return this.mode === 'freeze' ? 'snow' : 'rock';
    if (sub === 'freeze') return 'snow';
    if ((this.mode === 'ambush' || this.mode === 'ghost') && e.id !== this.selfId && !this.tagged.has(this.selfId)) return 'stealth';
    return 'lava';
  }
  // jump speed limit and multiplier for a player (GT's per-mode speeds, on Nos Monke's runner / lava baseline)
  speedFor(id) {
    const it = this.tagged.has(id), sub = this.sub;
    const runner = { limit: RUN_LIMIT, mul: RUN_MUL }, lava = { limit: LAVA_LIMIT, mul: LAVA_MUL };
    if (this.phase !== 'play' || sub === 'casual' || !sub) return runner;
    if (sub === 'paintbrawl') return this.slowed.has(id) ? { limit: RUN_LIMIT * (5.5 / 6.5), mul: RUN_MUL * (0.9 / 1.1) } : runner;
    if (sub === 'hunt') {
      if (this.dead.has(id)) return lava; // GT 8.5/1.3
      if (this.slowed.has(id)) return { limit: RUN_LIMIT * (5.5 / 6.5), mul: RUN_MUL * (0.9 / 1.1) };
      return runner;
    }
    if (sub === 'freeze' && this.ice.has(id)) {
      // GT: frozen players crawl (4.25 / 0.65 down to 3.25 / 0.55 as more are caught)
      const n = Math.max(2, this.players().length), k = (n - this.tagged.size) / (n - 1);
      return { limit: RUN_LIMIT * ((3.25 + k) / 6.5), mul: RUN_MUL * ((0.55 + 0.1 * k) / 1.1) };
    }
    return it ? lava : runner;
  }

  // GT's size changers: the guardian is 3x
  sizeOf(id) {
    return (this.mode === 'guardian' && id && this.guardian.guardian === id ? GUARDIAN_SCALE : 1) * (this.world?.size || 1);
  }
  // is that player standing on something (their shadow's ground just under them)?
  onGround(e) {
    return isFinite(e.groundY) && e.st[1] - e.groundY < 1.4 * this.sizeOf(e.id);
  }
  // does a hand at h touch v's head or body (scaled to v's size), give or take slack?
  touchingHand(h, v, slack) {
    points(v.st, PV);
    const s = this.sizeOf(v.id);
    PV[1].copy(PV[0]).y -= 0.43 * s;
    for (let k = 0; k < 2; k++) if (h.distanceTo(PV[k]) < RAD[k] * s + slack) return true;
    return false;
  }
  // the local player's hands this frame (main.js): taps on the idol, the guardian's slaps and slams
  localHands(hands, vel, contact) {
    const me = this.ents.get(this.selfId);
    if (!me || this.mode !== 'guardian' || this.phase !== 'play') return;
    const now = this.clock || performance.now();
    this.guardian.local(me, hands, vel, contact, now, (d) => (this.isHost ? this.guardianMsg(me, d, now) : this.net.send(d)));
  }
  // paintbrawl: your slingshot fired (main.js), and what one of your paintballs hit (js/paintbrawl.js)
  brawlFire(p, v) {
    const d = { t: 'shoot', p: p.toArray(), v: v.toArray() };
    if (this.isHost) this.brawl.shoot(this.selfId, d.p, d.v, this.clock || performance.now());
    else this.net.send(d);
  }
  brawlHit(a, v) {
    if (this.isHost) this.brawl.hit(a, v, this.clock || performance.now());
    else if (a === this.selfId) this.net.send({ t: 'pbhit', id: v });
  }
  // the guardian's eject watch (main.js): stop being the guardian
  guardianEject() {
    if (this.isHost) this.guardian.eject(this.selfId);
    else this.net.send({ t: 'eject' });
  }
  // a player's idol tap / slap / slam, on the host
  guardianMsg(e, d, now) {
    if (this.mode !== 'guardian') return;
    if (d.t === 'idol') this.guardian.tap(e.id, now);
    else if (d.t === 'slap' && Array.isArray(d.vel)) {
      const v = this.ents.get(d.id);
      const latest = (x) => (x.kind === 'human' && x.buf.length ? x.buf[x.buf.length - 1].st : x.st);
      // the guardian's reach is long and the victim was seen a little in the past: be generous
      if (v && touching(latest(e), latest(v), e.kind === 'me' ? 0.6 : 1.2)) this.guardian.slap(e.id, v.id, _a.fromArray(d.vel), now);
    } else if (d.t === 'slam' && Array.isArray(d.p)) this.guardian.slam(e.id, _a.fromArray(d.p), +d.s || 0, now);
  }

  // for the bots: who to go after (a test on each player) and who to run from
  botRole(id) {
    const sub = this.sub, t = this.tagged, now = this.clock || performance.now();
    if (this.phase !== 'play' || !sub || sub === 'casual') return {};
    if (sub === 'guardian') return this.guardian.botRole(id, now);
    if (sub === 'paintbrawl') {
      // keep away from the other team (the shooting is js/paintbrawl.js's), and out bots just wander
      if (!this.brawl.alive(id)) return {};
      const mine = this.brawl.team.get(id);
      return { flee: (e) => this.brawl.team.get(e.id) !== mine && this.brawl.alive(e.id) };
    }
    if (sub === 'hunt') {
      if (this.dead.has(id)) return { chase: (e) => this.canTag(id, e.id, now) };
      const tg = this.targetOf(id), hu = this.hunterOf(id);
      return { chase: tg != null ? (e) => e.id === tg : null, flee: hu != null ? (e) => e.id === hu : null };
    }
    if (sub === 'freeze') {
      if (this.ice.has(id)) return {};
      if (t.has(id)) return { chase: (e) => !t.has(e.id) && !this.ice.has(e.id) };
      return { chase: (e) => this.ice.has(e.id), flee: (e) => t.has(e.id) }; // thaw a friend, keep away from it
    }
    if (t.has(id)) return { chase: (e) => !t.has(e.id) };
    return { flee: (e) => t.has(e.id) };
  }

  // --------------------------------------------------------------------- per frame
  update(dt, now) {
    this.clock = now;
    const me = this.ents.get(this.selfId);
    if (me) {
      this.me.writeState(me.st);
      me.name = this.me.name;
      me.color = this.me.color;
    }
    const host = this.isHost;
    if (this.paused) {
      // sim paused: everyone holds still, but edits (outfits, new dummies) still show
      for (const e of this.ents.values()) if (e.kind !== 'me') this.drawEnt(e, 0);
      return;
    }
    for (const e of this.ents.values()) {
      if (e.kind === 'me') continue;
      if (e.dummy && host) this.stepDummy(e, dt);
      else if (e.kind === 'bot' && host && e.mover) {
        e.mover.frozen = this.frozen.has(e.id);
        e.mover.setScale(this.sizeOf(e.id));
        e.ai.update(dt, e, this);
        e.mover.update(dt, e.ai.input);
        if (e.mover.pos.y < this.map.killY) this.placeBot(e);
        writeMover(e.mover, e.st);
      } else this.interp(e, now);
      this.drawEnt(e, dt);
    }
    if (host) {
      this.hostRules(dt, now);
      // a reported bot's ban lands: it leaves the lobby, and the dev who reported it hears the ban went through
      for (const [e, b] of this.botBans) {
        if (now < b.at) continue;
        this.botBans.delete(e);
        if (this.ents.get(e.id) !== e) continue;
        this.removeEnt(e.id);
        this.rosterChanged();
        audio.jingle('leave');
        this.ui.toast(b.by.kind === 'me' ? `${e.name} banned` : `${e.name} left`);
        if (b.by.kind === 'human' && this.ents.get(b.by.id) === b.by) this.net.sendTo(b.by.peerId, { t: 'bban', n: e.name });
      }
      // drop players whose connection went silent
      for (const e of this.ents.values()) {
        if (e.kind === 'human' && now - e.lastMsg > 10000) {
          this.net.kick(e.peerId);
          this.removeEnt(e.id);
          this.rosterChanged();
          break;
        }
      }
    } else {
      this.clientTags(now);
      if (this.net.role === 'client' && now - this.lastSnap > 6000) {
        this.lastSnap = now;
        this.net.dropHost();
      }
    }

    this.sendT += dt * 1000;
    if (this.sendT >= SEND_MS) {
      this.sendT = 0;
      if (this.net.role === 'host') {
        const e = [];
        for (const x of this.ents.values()) {
          const s = x.kind === 'human' && x.buf.length ? x.buf[x.buf.length - 1].st : x.st;
          const row = [x.id];
          for (let i = 0; i < ST; i++) row.push(round3(s[i]));
          e.push(row);
        }
        const x = { s: this.sub, o: this.order, d: [...this.dead], i: [...this.ice.keys()], l: [...this.slowed.keys()] };
        if (this.mode === 'guardian') x.gd = this.guardian.snap(now);
        if (this.mode === 'paintbrawl') x.pb = this.brawl.snap();
        this.net.broadcast({ t: 'snap', ts: now, e, g: [this.mode, this.phase, [...this.tagged], [...this.frozen.keys()], Math.round(this.timer * 10) / 10, x] });
      } else if (this.net.role === 'client' && me) {
        this.net.send({ t: 's', ts: now, s: Array.from(me.st, round3) });
      }
    }
    if (this.mode === 'guardian') this.guardian.draw(dt, now, this.phase === 'play');
    else this.guardian.hide();
    if (this.mode === 'paintbrawl') {
      this.brawl.fly(dt, now);
      this.brawl.endKits();
    } else if (this.brawl.kits.size || this.brawl.balls.length || this.brawl.splats.length) this.brawl.clear();
    this.me.setSize?.(this.sizeOf(this.selfId));
    // (WORLD CHANGERS > FREEZE EVERYONE: all but the owner)
    const meFrozen = this.frozen.has(this.selfId) || (!!this.world?.freeze && this.me.tier !== 'owner');
    if (me) this.me.setStatus?.(this.tagged.has(this.selfId), meFrozen, this.lookOf(me), this.speedFor(this.selfId));
  }

  clientTags(now) {
    if (this.phase !== 'play') return;
    const me = this.ents.get(this.selfId);
    if (!me) return;
    for (const v of this.ents.values()) {
      if (v === me || !this.canTag(this.selfId, v.id, now)) continue;
      if (touching(me.st, v.st, 0.05) && (this.claimT.get(v.id) || 0) < now - 400) {
        this.claimT.set(v.id, now);
        this.net.send({ t: 'tag', id: v.id });
      }
    }
  }

  drawEnt(e, dt) {
    if (!e.has && e.kind !== 'bot') return;
    if (!e.avatar) {
      e.avatar = new Gorilla(this.scene, { color: e.color, name: e.kind === 'bot' && !e.dummy ? e.name + ' (BOT)' : e.name });
      e.avatar.setCosmetics(e.cos);
    }
    const s = e.st;
    readVec(s, 0, HEAD);
    readVec(s, 5, HANDS[0]);
    readVec(s, 8, HANDS[1]);
    if (++e.shadowTick % 3 === 0) {
      _a.copy(HEAD);
      e.groundY = this.map.phys.castSphere(_a, 0.05, _down, this._hit) ? this._hit.pos.y - 0.05 : -Infinity;
    }
    e.avatar.setLook ? e.avatar.setLook(this.lookOf(e)) : e.avatar.setTagged(this.tagged.has(e.id) || e.lavaLook);
    e.avatar.setSize?.(this.sizeOf(e.id));
    const hasQ = s[15] !== 0 || s[12] !== 0 || s[13] !== 0 || s[14] !== 0;
    if (hasQ) {
      HQ[0].set(s[12], s[13], s[14], s[15]).normalize();
      HQ[1].set(s[16], s[17], s[18], s[19]).normalize();
    }
    e.avatar.update(dt, HEAD, s[3], s[4], HANDS, e.groundY, hasQ ? HQ : null, s[21] || 0);
    // paintbrawl: their slingshot (left hand; the pouch in their right while they pull it) and balloons
    if (this.mode === 'paintbrawl' && this.brawl.team.has(e.id)) {
      const lq = hasQ ? HQ[0] : natGrip(HEAD, HANDS[0], s[3], _gq);
      this.brawl.drawKit(e.id, HEAD, s[3], HANDS, lq, s[FLAGS] & 1024 ? HANDS[1] : null, this.sizeOf(e.id));
    }
    // remote hand taps
    const f = s[FLAGS] | 0;
    for (let i = 0; i < 2; i++) {
      if (f & (1 << i) && !(e.lastFlags & (1 << i)) && !this.me.isMuted?.(e.uid)) audio.tapNet(HANDS[i], (f >> (2 + i * 3)) & 7, 0.5);
    }
    if (f & 256 && !(e.lastFlags & 256)) e.avatar.popBalloon(); // their balloon popped
    e.avatar.applyHold(f); // their GT holdables: docked where, or in which hand (js/holdables.js)
    // their fingers, and their mod stick bonking someone (js/modstick.js)
    const hf = s[HANDS_ST] | 0;
    for (let i = 0; i < 2; i++) for (let k = 0; k < 3; k++) e.avatar.fingerT[i][k] = ((hf >> ((i * 3 + k) * 3)) & 7) / 7;
    if (e.lastHands !== undefined && (hf ^ e.lastHands) & (1 << 18)) e.avatar.bonked();
    e.lastHands = hf;
    e.lastFlags = f;
  }

  // info for boards
  list() {
    return [...this.ents.values()].filter((e) => !(this.ghost && e.kind === 'me')).map((e) => ({
      id: e.id,
      name: e.kind === 'me' ? this.me.name : e.name,
      color: e.kind === 'me' ? this.me.color : e.color,
      bot: e.kind === 'bot',
      me: e.kind === 'me',
      tagged: this.tagged.has(e.id),
      out: this.dead.has(e.id) || this.ice.has(e.id) || (this.mode === 'paintbrawl' && this.phase === 'play' && !this.brawl.alive(e.id)),
      team: this.mode === 'paintbrawl' ? this.brawl.team.get(e.id) : undefined,
      host: e.isHost || (e.kind === 'me' && this.isHost),
      uid: e.kind === 'me' ? this.me.uid : e.uid,
    }));
  }
}
const HEAD = new THREE.Vector3();
const HQ = [new THREE.Quaternion(), new THREE.Quaternion()];
const HANDS = [new THREE.Vector3(), new THREE.Vector3()];

const _gq = new THREE.Quaternion(), _gm = new THREE.Matrix4(), _gd = new THREE.Vector3(), _g0 = new THREE.Vector3(), _gup = new THREE.Vector3(0, 1, 0);
function writeMover(m, st) {
  st[0] = m.pos.x; st[1] = m.pos.y; st[2] = m.pos.z;
  st[3] = m.yaw; st[4] = m.pitch;
  st[5] = m.hands[0].x; st[6] = m.hands[0].y; st[7] = m.hands[0].z;
  st[8] = m.hands[1].x; st[9] = m.hands[1].y; st[10] = m.hands[1].z;
  st[11] = (m.handDown[0] ? 1 : 0) | (m.handDown[1] ? 2 : 0) | (audio.netSurf(m.groundSurf) << 2) | (audio.netSurf(m.groundSurf) << 5) | (m.stickHeld ? 512 : 0); // (stickHeld: only the sim sets it)
  // no controllers: hold the hands the way you'd hold VR controllers at rest (held items stand up)
  for (let i = 0; i < 2; i++) {
    natGrip(m.pos, m.hands[i], m.yaw, _gq);
    st[12 + i * 4] = _gq.x; st[13 + i * 4] = _gq.y; st[14 + i * 4] = _gq.z; st[15 + i * 4] = _gq.w;
  }
}
export { writeMover };

// Dummy poses: where each hand goes as [right, up, forward] from the eyes (s = -1 left hand, +1 right hand).
const IDLE_INPUT = { mx: 0, mz: 0, jump: false, sprint: false };
const HANG = (s) => [0.3 * s, -0.72, 0.12];
const POSES = {
  rest: HANG,
  wave: (s, t) => (s > 0 ? [0.42 + Math.sin(t * 9) * 0.12, 0.36, 0.06] : HANG(s)),
  tpose: (s) => [0.95 * s, -0.12, 0],
  handsup: (s, t) => [0.3 * s, 0.55 + Math.sin(t * 6 + s) * 0.04, 0.05],
  point: (s) => (s > 0 ? [0.22, -0.08, 0.92] : HANG(s)),
  clap: (s, t) => [s * (0.05 + 0.11 * (0.5 + 0.5 * Math.sin(t * 11))), -0.3, 0.45],
};
const _pf = new THREE.Vector3(), _pr = new THREE.Vector3();
function poseHands(m, pose, t) {
  const f = m.forward(_pf), r = m.right(_pr);
  for (let i = 0; i < 2; i++) {
    const [x, y, z] = (POSES[pose] || HANG)(i ? 1 : -1, t);
    m.hands[i].copy(m.pos).addScaledVector(r, x).addScaledVector(f, z).y += y;
    m.handDown[i] = false;
  }
}

// Does A's body/hands touch V? (hands vs head/torso/hands, plus body bumps)
const PA = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const PV = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
function points(st, out) {
  readVec(st, 0, out[0]);
  out[1].copy(out[0]).y -= 0.43;
  readVec(st, 5, out[2]);
  readVec(st, 8, out[3]);
}
// radii: head .17, torso .3, hand .06
const RAD = [0.17, 0.3, 0.07, 0.07];
export { RAD as TAG_RADII, points as tagPoints }; // the sim draws these as hitboxes
export function touching(a, v, slack) {
  points(a, PA);
  points(v, PV);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const r = RAD[i] + RAD[j] + 0.03 + slack;
      if (PA[i].distanceToSquared(PV[j]) < r * r) return true;
    }
  }
  return false;
}

function cleanName(s) {
  return String(s || 'MONKE').toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 12) || 'MONKE';
}
function toColor(c) {
  const n = Number(c);
  return Number.isFinite(n) ? n & 0xffffff : 0x6b4a3a;
}

// ---------------------------------------------------------------------------------------------
// Bot brains: chase when lava, flee when not, wander otherwise. They drive a GlideMover.
// ---------------------------------------------------------------------------------------------
class BotAI {
  constructor(rng) {
    this.rng = rng;
    this.input = { mx: 0, mz: 0, jump: false, sprint: false };
    this.think = 0;
    this.target = null;
    this.goal = new THREE.Vector3();
    this.hasGoal = false;
    this.goalT = 0;
    this.stuckT = 0;
    this.lastPos = new THREE.Vector3();
    this.avoid = 0;
    this.avoidDir = 1;
    this.punchT = 0;
    this.hopT = 0;
  }
  update(dt, bot, game) {
    const m = bot.mover;
    const inp = this.input;
    inp.jump = false;
    inp.mx = 0;
    inp.mz = 0;
    inp.sprint = false;
    if (m.frozen) return;
    const role = game.botRole(bot.id);
    const dm = bot.dummy; // a sim dummy: only 'play' ones join in, 'wander' just walks, 'follow' comes after you
    // same balance as players (game.speedFor): runners a touch quicker, lava a slight edge on top
    m.speedMul = 1.04 * (game.speedFor(bot.id).limit / RUN_LIMIT) * game.botSpeed;
    this.think -= dt;
    if (this.think <= 0) {
      this.think = 0.35 + this.rng() * 0.3;
      this.target = null;
      this.chasing = false;
      let best = Infinity;
      for (const e of !dm || dm.behavior === 'play' ? game.players() : []) {
        if (e === bot) continue;
        readVec(e.st, 0, _v);
        const d = _v.distanceTo(m.pos);
        if (role.chase?.(e) && d < best && d < 30) {
          best = d;
          this.target = e;
          this.chasing = true;
        }
        if (!this.chasing && role.flee?.(e) && d < best && d < 10) {
          best = d;
          this.target = e;
        }
      }
    }
    let dir = _w.set(0, 0, 0);
    let urgent = false;
    const follow = dm?.behavior === 'follow' ? game.ents.get(game.selfId) : null;
    if (follow) {
      readVec(follow.st, 0, _v);
      dir.subVectors(_v, m.pos).setY(0);
      const d = dir.length();
      if (d < 1.6) {
        // close enough: just turn to face you
        if (d > 1e-3) m.yaw += angleDiff(m.yaw, Math.atan2(-dir.x, -dir.z)) * Math.min(1, dt * 7);
        return;
      }
      urgent = d > 5;
      if (_v.y > m.pos.y + 1.0 && d < 5) inp.jump = true;
    } else if (this.target && game.ents.has(this.target.id)) {
      readVec(this.target.st, 0, _v);
      dir.subVectors(_v, m.pos).setY(0);
      const d = dir.length();
      if (this.chasing) {
        urgent = true;
        if (_v.y > m.pos.y + 1.0 && d < 5) inp.jump = true;
        this.punchT -= dt;
        if (d < (role.punchAt || 1.6) && this.punchT <= 0) {
          this.punchT = 0.45;
          _a.subVectors(_v, m.pos).normalize();
          m.punch(this.rng() < 0.5 ? 0 : 1, _a);
        }
      } else {
        dir.negate();
        urgent = d < 7;
        this.hopT -= dt;
        if (d < 4 && this.hopT <= 0) {
          this.hopT = 0.6 + this.rng() * 1.2;
          inp.jump = true;
        }
      }
    } else if (role.goal && !dm) {
      // something to go and hit (the guardian idol): run there and punch it
      dir.subVectors(role.goal, m.pos).setY(0);
      const d = dir.length();
      urgent = true;
      if (role.goal.y > m.pos.y + 0.8 && d < 4) inp.jump = true;
      this.punchT -= dt;
      if (d < 1.5 && this.punchT <= 0) {
        this.punchT = 0.45;
        _a.subVectors(role.goal, m.pos).normalize();
        m.punch(this.rng() < 0.5 ? 0 : 1, _a);
      }
      if (d < 0.9) return; // there: stay and keep punching
    } else {
      this.goalT -= dt;
      if (!this.hasGoal || this.goalT <= 0 || _v.copy(this.goal).sub(m.pos).setY(0).length() < 1.5) {
        game.randomGroundPoint(this.goal, dm?.area);
        this.hasGoal = true;
        this.goalT = 6 + this.rng() * 6;
      }
      dir.subVectors(this.goal, m.pos).setY(0);
    }
    if (dir.lengthSq() < 1e-4) return;
    dir.normalize();
    // stay near the play area (a dummy's own, around where it was spawned)
    const area = follow ? null : dm ? dm.area : game.map.botArea;
    if (area) {
      _a.subVectors(area.center, m.pos).setY(0);
      const out = _a.length() - area.radius;
      if (out > 0) dir.addScaledVector(_a.normalize(), Math.min(2, out * 0.3)).normalize();
    }
    // stuck against something? hop and turn away
    this.stuckT += dt;
    if (this.stuckT > 1.5) {
      if (this.lastPos.distanceTo(m.pos) < 0.5) {
        this.avoid = 1.0;
        this.avoidDir = this.rng() < 0.5 ? -1 : 1;
        inp.jump = true;
      }
      this.lastPos.copy(m.pos);
      this.stuckT = 0;
    }
    if (this.avoid > 0) {
      this.avoid -= dt;
      dir.applyAxisAngle(_b.set(0, 1, 0), this.avoidDir * 1.6);
    }
    const yaw = Math.atan2(-dir.x, -dir.z);
    m.yaw += angleDiff(m.yaw, yaw) * Math.min(1, dt * 7);
    inp.mz = 1;
    inp.sprint = urgent;
  }
}
