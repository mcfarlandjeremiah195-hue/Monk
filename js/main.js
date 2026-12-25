import { setupVoice } from './voice.js';
import { SHOP as OWNER_SHOP } from './gtstore.js';
import { touch, setupTouch } from './touch.js';
import * as THREE from 'three';
import { loadGTForest, buildNosWoods } from './maps.js';
import { loadRealGT } from './realgt.js';
import { HandLocomotion, GlideMover, GRAVITY } from './locomotion.js';
import { Gorilla, animateLava, loadGorillaModel } from './gorilla.js';
import { loadGTItems, toggleItem, gtItem, slotsFor, GT_ITEMS } from './gtitems.js';
import { CityShop, loadShop, unlock } from './gtstore.js';
import { Game, MODES, MODE_LABEL, writeMover } from './game.js';
import { Net } from './net.js';
import { UI } from './ui.js';
import { Terminal, Boards } from './boards.js';
import { Wardrobe } from './wardrobe.js';
import { ModeSelector } from './modeselect.js';
import { Mirrors } from './mirror.js';
import { Mods } from './mods.js';
import { SoundPosts } from './soundpost.js';
import { rainbowSign } from './gtfont.js';
import { CameraMod } from './camera.js';
import { addCityCosmetics } from './citycos.js';
import { addTrustedBooth, loadBust } from './trusted.js';
import { SPRING, MAX_DRAW, MIN_DRAW } from './paintbrawl.js';
const BRAWL = { SPRING, MAX_DRAW, MIN_DRAW };
import { COSMETICS, BY_ID, cleanCos, loadCosmeticModels, setUnlockAll, setClaimed, isLocked, setWearTier, setGifted, gtLocked } from './cosmetics.js';
import { audio } from './audio.js';
import { loadIdentity, isDevId, isOwnerId, tierOf, signBan, checkBan, signReport, checkReport, signGift, checkGift, giftsOf, banLength, banSpan } from './ident.js';
import { interact, endInteract } from './holdables.js';
import { store, rgb9ToHex, cleanName, cleanCode, clamp, FONT, sleep, playerId, roundRect } from './util.js';

// sim.html: the same game, offline on the PC, watched from a free-flying spectator camera with a dev panel
// (js/sim.js, loaded only there). index.html stays the VR game.
const SIM = document.documentElement.dataset.mode === 'sim';
// the mailboxes (bans, gifts, reports): the game server's (bans.js), or neontag.xyz's API Worker's (neontag
// worker/src/monke-mail.js) - on the site, and in the Quest app (android/: its own server on 127.0.0.1:8723)
const APP = location.port === '8723';
const MAIL = location.hostname === 'neontag.xyz' ? '/api/monke/' : APP ? 'https://neontag.xyz/api/monke/' : '';
let sim = null;

// ------------------------------------------------------------------ settings (changed on the stump computer)
const rnd9 = () => Math.floor(Math.random() * 10);
const S = {
  name: cleanName(store.get('name', 'MONKE' + Math.floor(1000 + Math.random() * 9000))),
  color: store.get('color', [rnd9(), rnd9(), rnd9()]),
  mode: store.get('mode', 'infection'),
  bots: store.get('bots', 3),
  turn: store.get('turn', { mode: 'snap', speed: 4 }),
  cos: cleanCos(store.get('cos', null)), // what you're wearing: { hat, face, badge, hold }
  unlockAll: store.get('unlockAll', false),
  muted: store.get('muted', []), // uids
  reports: store.get('reports', []), // newest first
  // a dev's bans (signed: js/ident.js), newest first: handed to every host you join, who keeps them out of its lobbies
  bans: store.get('bans', []).map(oldBan).filter((b) => b && b.at > 1798192999538), // older bans are pardoned
  ban: store.get('ban', null)?.at > 1798192999538 ? store.get('ban', null) : null,
  claimed: store.get('claimed', []), // items claimed at the TRUSTED booth in City (js/trusted.js)
  gifts: store.get('gifts', []), // the owner's gifts to you (signed: js/ident.js): items, or a tier
};
const save = (k) => store.set(k, S[k]);
// (bans were plain player IDs once: those count as one ban, over)
function oldBan(b) {
  if (typeof b === 'string') return playerId(b) ? { id: b, name: '', n: 1, until: 0, why: 'DEV BAN' } : null;
  return b && typeof b === 'object' && playerId(b.id) ? b : null;
}
if (!MODES.includes(S.mode)) S.mode = 'infection';
save('name');
save('color');
setClaimed(S.claimed);
let lowGravity = false;

// ------------------------------------------------------------------ renderer / scene
const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFoveation?.(1);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, innerWidth / innerHeight, 0.03, 900);
scene.add(camera);
const rig = new THREE.Group();
scene.add(rig);

const hemi = new THREE.HemisphereLight(0xeaf6ff, 0x5d6b45, 1.9);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0d6, 1.7);
scene.add(sun);
scene.add(sun.target);

// sky dome + clouds (follow the camera so they feel infinitely far away)
const sky = new THREE.Group();
scene.add(sky);
const skyGeo = new THREE.SphereGeometry(700, 32, 16);
skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(skyGeo.attributes.position.count * 3), 3));
const skyMesh = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
skyMesh.renderOrder = -10;
sky.add(skyMesh);
{
  const cloudMat = new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0xd8e8f0, emissiveIntensity: 0.6, fog: false, flatShading: true });
  const g = new THREE.IcosahedronGeometry(1, 1);
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + Math.random() * 0.3, r = 380 + Math.random() * 180, y = 120 + Math.random() * 90;
    for (let j = 0; j < 4; j++) {
      const m = new THREE.Mesh(g, cloudMat);
      m.position.set(Math.cos(a) * r + (j - 1.5) * 28, y + Math.random() * 10, Math.sin(a) * r + Math.random() * 20);
      m.scale.set(30 + Math.random() * 20, 12 + Math.random() * 8, 22 + Math.random() * 12);
      sky.add(m);
    }
  }
}
function applySky(s) {
  const top = new THREE.Color(s.top), bot = new THREE.Color(s.bottom), c = new THREE.Color();
  const p = skyGeo.attributes.position, col = skyGeo.attributes.color;
  for (let i = 0; i < p.count; i++) {
    const k = THREE.MathUtils.clamp(p.getY(i) / 700, -0.2, 1);
    c.copy(bot).lerp(top, Math.pow(Math.max(0, k), 0.6));
    col.setXYZ(i, c.r, c.g, c.b);
  }
  col.needsUpdate = true;
  scene.fog = new THREE.Fog(s.fog, s.fogNear, s.fogFar);
  scene.background = new THREE.Color(s.bottom);
}

// ------------------------------------------------------------------ local player
const BOT_AREAS = {
  gtforest: { center: new THREE.Vector3(56, 2, -60), radius: 22 },
  gtcity: { center: new THREE.Vector3(44, 4, -106), radius: 11 }, // low centre: bots drop in from y 18, under the huts' upper decks
  noswoods: { center: new THREE.Vector3(0, 0, 0), radius: 26 },
  // the real GT maps: the forest floor around the stump tree, City's shop floor
  gtreal: { center: new THREE.Vector3(60, 3, -64), radius: 16 },
  gtrealcity: { center: new THREE.Vector3(66, 16.5, -128), radius: 8 },
};
const mover = new GlideMover(null); // only parks you in the stump while you're out of VR
const loco = new HandLocomotion(null);
let avatar = null; // your own monke, created once the model has loaded
let vr = false, vrReady = false;
const headQ = new THREE.Quaternion();
const _v = new THREE.Vector3(), _w = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _shopEye = new THREE.Vector3();

const me = {
  name: S.name,
  color: rgb9ToHex(S.color),
  cos: S.cos,
  // your ID (js/ident.js, set at start): made once on this device, proven to every host you join; dev = an ID on the
  // dev list, nothing else (a dev's reports ban on the spot)
  uid: '',
  pub: null,
  ident: null,
  dev: false,
  tier: '', // owner | dev | mod | '' (js/ident.js tierOf)
  devBanList: () => S.bans,
  gifts: new Set(), // items the owner gave you
  giftList: () => S.gifts,
  isMuted: (uid) => !!uid && S.muted.includes(uid),
  // a report: from the host of your lobby (staff get everyone's), the mailbox (the owner: every lobby's) or your own
  onReport(r) {
    // (the same one from the lobby and the mailbox: once)
    if (S.reports.some((x) => x.reporterId === r.reporterId && x.targetId === r.targetId && x.reason === r.reason && Math.abs(x.at - r.at) < 120e3)) return;
    r.tier = tierOf(r.reporterId, givenTiers.get(r.reporterId)) || r.tier || '';
    S.reports.unshift(r);
    S.reports.length = Math.min(S.reports.length, 300);
    save('reports');
    if (terminal) terminal.dirty = true;
    // the owner hears a mod's report (1 ding) and a dev's (2)
    if (me.tier === 'owner' && r.reporterId !== me.uid && (r.tier === 'mod' || r.tier === 'dev')) {
      audio.ding(r.tier === 'dev' ? 2 : 1);
      ui.toast?.(`${r.tier.toUpperCase()} REPORT: ${r.target} - ${r.reason}`);
      terminal?.flash(`${r.tier.toUpperCase()} REPORT FROM ${r.reporter}`);
      notice.show(`${r.tier.toUpperCase()} REPORT FROM ${r.reporter}`, `${r.target}: ${r.reason}`, r.tier === 'dev' ? '#ff5b5b' : '#ffe14d');
    }
  },
  onKicked() {
    leaveRoom();
    terminal?.flash('YOU WERE KICKED');
  },
  tagged: false,
  frozen: false,
  writeState(st) {
    if (sim) return sim.writeState(st);
    if (vr && vrReady) {
      loco.headWorld(_v);
      _q.setFromAxisAngle(_w.set(0, 1, 0), loco.yaw).multiply(headQ);
      _e.setFromQuaternion(_q, 'YXZ');
      st[0] = _v.x; st[1] = _v.y; st[2] = _v.z;
      st[3] = _e.y; st[4] = _e.x;
      const L = loco.lastHand[0], R = loco.lastHand[1];
      st[5] = L.x; st[6] = L.y; st[7] = L.z;
      st[8] = R.x; st[9] = R.y; st[10] = R.z;
      st[11] = (loco.touching[0] ? 1 : 0) | (loco.touching[1] ? 2 : 0) | (audio.netSurf(loco.contactSurf[0]) << 2) | (audio.netSurf(loco.contactSurf[1]) << 5) | (avatar?.balloon?.popped ? 256 : 0) | (avatar?.stickHeld ? 512 : 0) | (brawlPull ? 1024 : 0) | (avatar ? avatar.holdBits() : 0);
      for (let i = 0; i < 2; i++) {
        const q = handWorld[i];
        st[12 + i * 4] = q.x; st[13 + i * 4] = q.y; st[14 + i * 4] = q.z; st[15 + i * 4] = q.w;
      }
      st[20] = avatar ? fingerBits(avatar.fingerT) | ((avatar.bonks & 1) << 18) : 0;
      st[21] = _e.z; // head tilt (roll): GT turns the head with the headset fully
    } else writeMover(mover, st);
  },
  onTagged() {
    haptic(0, 1, 120);
    haptic(1, 1, 120);
  },
  // speed: the game's per-mode jump limit / multiplier (game.speedFor); look: GT's skin for your mode role
  setStatus(tagged, frozen, look, speed) {
    this.tagged = tagged;
    this.frozen = frozen;
    loco.disableMovement = frozen;
    loco.p.maxJump = speed?.limit ?? 7.2;
    loco.p.jumpMul = speed?.mul ?? 1.17;
    // your own body never goes stealthy for you
    avatar?.setLook(look === 'stealth' ? null : look);
  },
  size: 1,
  world: 1,
  // GT's size changers (the guardian is 3x): your reach, your view and your body. NOS MODS' LONG ARMS makes you bigger
  // the same way (js/mods.js armScale). STEAM LONG ARMS is SteamVR's world scale instead (mods.worldScale): only the
  // rig - your tracked head, hands and eyes - scales, so the world looks smaller and your arms reach further, while
  // your gorilla stays its size
  setSize(s) {
    s *= mods?.armScale ?? 1;
    const w = mods?.worldScale ?? 1;
    if (s === this.size && w === this.world) return;
    this.size = s;
    this.world = w;
    loco.setScale(s);
    loco.setTrack(w);
    rig.scale.setScalar(s * w);
    mover.setScale(s);
    avatar?.setSize(s);
  },
  // a guardian's slap / slam or the guardian idol's knockback sends you flying
  launch(vel) {
    if (vr && vrReady) {
      loco.vel.copy(vel);
      loco.launchT = 0.35; // hands still on the ground don't stop it
    } else {
      mover.vel.copy(vel);
      mover.grounded = false;
      mover.pos.y += 0.05;
    }
    haptic(0, 0.8, 90);
    haptic(1, 0.8, 90);
  },
};

// ------------------------------------------------------------------ systems
const ui = new UI();
const net = new Net();
const game = new Game({ scene, net, me, ui });
// bans devs brought to lobbies you hosted: kept out of every lobby you host
game.devBans = new Map(Object.entries(store.get('devbans', {})).filter(([, l]) => Array.isArray(l)).map(([k, l]) => [k, l.map(oldBan).filter((b) => b && b.at > 1798192999538)]));
game.onDevBans = () => store.set('devbans', Object.fromEntries(game.devBans));
game.mode = myBan() ? 'casual' : S.mode;
game.botCount = S.bots;
if (SIM) {
  game.sim = true; // bots offline
  game.ghost = true; // the spectator isn't a player until the dev panel says so
  game.maxBots = 30;
}
let map = null, terminal = null, boards = null, wardrobe = null, modeSel = null, mods = null, soundPosts = null;
let cityWardrobes = []; // City's wardrobe in the Wardrobe Hut (the stump's is `wardrobe`)
// every wardrobe shows what you own and wear: after a change, all of them again
const refreshWardrobes = () => {
  wardrobe?.refresh();
  for (const w of cityWardrobes) w.refresh();
};
let secret = null; // where the hidden DEV button is
const cosApi = {
  get: () => S.cos,
  set: (slot, id) => {
    S.cos = { ...S.cos, [slot]: id };
    save('cos');
    me.cos = wornCos(); // (with anything you're trying on in City over it)
    avatar?.setCosmetics(me.cos);
    sendProfile();
    refreshWardrobes();
  },
  // one GT item on / off in its GT slot (the wardrobe's PUT ON / TAKE OFF)
  toggleGT: (id) => cosApi.setGT(toggleItem(S.cos.gt || {}, id)),
  // GT's own cosmetics: the whole outfit (GT slot -> item id, js/gtitems.js)
  setGT: (outfit) => {
    S.cos = { ...S.cos, gt: outfit };
    save('cos');
    me.cos = wornCos(); // (with anything you're trying on in City over it)
    avatar?.setCosmetics(me.cos);
    sendProfile();
    refreshWardrobes();
  },
};
let roomKind = null; // public | private while in (or joining) a room
// GT forest + City: which part you're in, and which part your public lobby belongs to (they have separate
// lobbies, like GT - walking into City moves you to a City lobby and back again; private codes stay put)
let zone = 'forest', roomZone = 'forest';
let publicIndex = 1;
let insideStump = true;

const termApi = {
  status: () => ({ room: roomLabel(), players: game.ents.size, net: net.status, inRoom: net.role === 'host' || net.role === 'client', private: !/^PUBLIC\d*$/.test(net.code || '') }),
  // the ID page: yours, and everyone's in the room (game.list rows have their uid)
  myId: () => me.uid || 'NONE',
  isDevId: () => me.dev,
  tier: () => me.tier,
  // your ban, while it runs: every board says BANNED and how long is left
  ban: () => myBan() && { left: myBan().until - Date.now(), why: myBan().why, n: myBan().n },
  players: () => game.list(),
  join: (code) => joinCode(cleanCode(code)),
  leave: () => leaveRoom(),
  getName: () => S.name,
  setName: (n) => setName(n),
  getColor: () => S.color,
  setColor: (c) => setColor(c),
  getTurn: () => S.turn,
  setTurn: (t) => {
    S.turn = { mode: t.mode, speed: clamp(t.speed | 0, 0, 9) };
    save('turn');
  },
  isHost: () => game.isHost,
  mode: () => game.mode,
  bots: () => game.botCount,
  setMode: (m) => {
    S.mode = m;
    save('mode');
    game.setMode(m);
  },
  setBots: (n) => {
    S.bots = clamp(n | 0, 0, 9);
    save('bots');
    game.setBots(S.bots);
  },
  // leaderboard buttons
  isMuted: (uid) => me.isMuted(uid),
  toggleMute: (uid) => toggleMute(uid),
  reported: (uid) => reportedThisSession.has(uid),
  report: (id, uid, reason) => {
    const t = game.ents.get(id);
    reportedThisSession.add(uid);
    // the owner's report of a player is a ban (1 hour the first time, then 1 day, 2 days...)
    if (me.tier === 'owner' && playerId(uid) && t?.kind === 'human') banPlayer(uid, t.name, reason);
    // your own copy (DEV players also get everyone else's via the host)
    const r = { at: Date.now(), room: net.code || 'OFFLINE', reporter: me.name, reporterId: me.uid, target: t?.name || '?', targetId: uid || '', reason, tier: me.tier };
    me.onReport(r);
    // the mailbox: the owner gets it wherever they are
    if (me.ident) signReport(me.ident, r).then((x) => fetch(MAIL + 'reports', { method: 'POST', body: JSON.stringify(x) })).catch(() => {});
    game.report(id, reason);
  },
  // the DEV section: devs only (an ID on js/ident.js DEV_IDS)
  isDev: () => me.dev,
  dev: {
    reports: () => S.reports,
    clearReports: () => {
      S.reports = [];
      save('reports');
    },
    unlockAll: () => S.unlockAll,
    setUnlockAll: (on) => {
      S.unlockAll = on;
      save('unlockAll');
      setUnlockAll(me.dev && on);
      // take off staff items that just got locked again
      if (!on) for (const k of Object.keys(S.cos)) if (S.cos[k] && isLocked(S.cos[k])) cosApi.set(k, null);
      refreshWardrobes();
    },
    lowGravity: () => lowGravity,
    setLowGravity: (on) => {
      lowGravity = on;
      loco.p.g = on ? GRAVITY * 0.35 : GRAVITY;
    },
    newRound: () => game.newRound(),
    toggleLava: () => game.toggleLava(),
    players: () => game.list().map((p) => ({ ...p, muted: me.isMuted(p.uid) })),
    // (the owner only: as the host straight away, as a player through the host)
    kick: (id) => me.tier === 'owner' && (game.isHost ? game.kick(id) : game.ownerKick(id)),
    toggleMute: (uid) => toggleMute(uid),
    // DEV 8 (ban by ID) and 9 (every banned player): bans running, newest first; ban -> a message for the screen
    bans: () => banList(),
    ban: (id, name = '') => banPlayer(id, name, 'OWNER BAN'),
    unban: (id) => unbanPlayer(id),
    tpStump: () => respawn(),
    // (the spectator sim's dev panel can switch DEV off and on for testing - the game itself can't)
    lock: () => {
      if (!SIM) return;
      me.dev = false;
      me.tier = '';
      setWearTier('');
      termApi.dev.setLowGravity(false);
      setUnlockAll(false);
      for (const k of Object.keys(S.cos)) if (S.cos[k] && isLocked(S.cos[k])) cosApi.set(k, null);
      refreshWardrobes();
      sendProfile();
    },
  },
};
// OWNER > OWNER TOOLS (js/boards.js)
const ownerApi = {
  gift: (id, item) => giveGift(id, item),
  given: () => givenList,
  // every cosmetic you can give, by name (letters typed on the computer)
  search: (q) => giftCatalog().filter((x) => !q || x.name.includes(q)),
  world: () => game.world || {},
  setWorld: (patch) => me.tier === 'owner' && game.setWorld(patch),
  // everyone in the room to you
  bring: () => {
    if (me.tier !== 'owner') return 'ONLY THE OWNER CAN DO THAT';
    if (net.role !== 'host' && net.role !== 'client') return 'NOT IN A ROOM';
    myHead(_v);
    game.bring([_v.x, _v.y, _v.z]);
    return 'BROUGHT EVERYONE TO YOU';
  },
  // you to a player (anyone in the room, bots too)
  goTo: (id) => {
    const e = game.ents.get(id);
    if (me.tier !== 'owner' || !e || e.kind === 'me') return 'NOBODY TO GO TO';
    // where they last said their head was (a bot's: where it is now)
    const st = e.buf?.length ? e.buf[e.buf.length - 1].st : e.st;
    teleportTo(_v.set(st[0] + 0.9, st[1] + 0.1, st[2]));
    return 'WENT TO ' + e.name;
  },
  announce: (s) => {
    if (me.tier !== 'owner') return 'ONLY THE OWNER CAN DO THAT';
    game.announce(s);
    return 'ANNOUNCED';
  },
};
termApi.owner = ownerApi;
// A message in front of your eyes for a few seconds (in VR too: it rides on the camera) - the owner's announcements and
// news about you (a tier, a gift, a ban)
const notice = (() => {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.14), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false }));
  mesh.renderOrder = 999;
  mesh.frustumCulled = false;
  mesh.position.set(0, -0.06, -0.7);
  mesh.visible = false;
  camera.add(mesh);
  let t = 0;
  return {
    show(title, text, color = '#ffb347') {
      g.clearRect(0, 0, 1024, 256);
      g.fillStyle = 'rgba(8,20,16,0.88)';
      roundRect(g, 8, 8, 1008, 240, 36);
      g.fill();
      g.lineWidth = 8;
      g.strokeStyle = color;
      g.stroke();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = color;
      g.font = `700 44px ${FONT}`;
      g.fillText(title, 512, 70, 960);
      g.fillStyle = '#ffffff';
      let fs = 84;
      do g.font = `700 ${fs}px ${FONT}`;
      while (g.measureText(text).width > 950 && (fs -= 4) > 30);
      g.fillText(text, 512, 165, 960);
      tex.needsUpdate = true;
      if (!camera.parent) scene.add(camera); // (outside VR the camera isn't in the scene)
      mesh.visible = true;
      t = 6;
    },
    update(dt) {
      if (t <= 0) return;
      t -= dt;
      mesh.material.opacity = Math.min(1, t * 2);
      if (t <= 0) mesh.visible = false;
    },
  };
})();
// somewhere else in the world (the owner's GO TO / BRING EVERYONE): your head there, then the zone you're in now
function teleportTo(p) {
  if (vr && vrReady) loco.reset(p, loco.yaw);
  else mover.reset(p, mover.yaw);
  insideStump = inStump(p);
  zoneCheck(p, true);
  haptic(0, 0.6, 80);
  haptic(1, 0.6, 80);
}
const myHead = (out) => (vr && vrReady ? loco.headWorld(out) : out.copy(mover.pos));
me.onAnnounce = (s, n) => {
  notice.show(`ANNOUNCEMENT FROM ${n}`, s);
  audio.jingle('start');
  terminal?.flash(`${n}: ${s}`);
};
// brought to the owner: next to them (a metre or so round, so nobody lands inside anybody)
me.onTeleport = (p) => {
  const a = Math.random() * Math.PI * 2;
  teleportTo(new THREE.Vector3(p[0] + Math.cos(a) * 1.2, p[1] + 0.2, p[2] + Math.sin(a) * 1.2));
  notice.show('THE OWNER', 'BROUGHT YOU TO THEM');
};
const reportedThisSession = new Set();
// GT's game mode buttons by the stump computer (js/modeselect.js): the same as OPTION 1-3 on its GAME page
const modeApi = {
  mode: () => game.mode,
  inRoom: () => net.role === 'host' || net.role === 'client',
  press: (m) => {
    if (myBan()) return terminal?.flash('YOU ARE BANNED');
    if (!game.isHost) return terminal?.flash('ONLY THE HOST CAN CHANGE THE GAME');
    if (m === game.mode) return;
    termApi.setMode(m);
    terminal?.flash(MODE_LABEL[m] + ' STARTED');
  },
};
// NOS MODS (js/mods.js): what they need from the game
const modsApi = {
  baseGravity: () => (lowGravity ? GRAVITY * 0.35 : GRAVITY) * (game.world?.grav || 1),
  // RAINBOW MONKE: a colour everyone sees, never saved (null: yours again)
  setColor: (hex) => {
    me.color = hex ?? rgb9ToHex(S.color);
    avatar?.setColor(me.color);
    sendProfile();
  },
  map: () => map,
  game,
  haptic: (h, s, ms) => haptic(h, s, ms),
};
// their part of each VR frame, before GorillaLocomotion moves you: both controllers, where you look, your hands' aim
const modPads = [null, null], modQ = [new THREE.Quaternion(), new THREE.Quaternion()], modDir = new THREE.Vector3(), modRight = new THREE.Vector3();
const _yawQ = new THREE.Quaternion(), Y_AXIS = new THREE.Vector3(0, 1, 0);
function modsStep(dt) {
  if (!mods) return;
  modPads[0] = modPads[1] = null;
  for (const g of grips) if (g.userData.hand === 'left' || g.userData.hand === 'right') modPads[g.userData.hand === 'left' ? 0 : 1] = g.userData.source?.gamepad || null;
  _yawQ.setFromAxisAngle(Y_AXIS, loco.yaw);
  modDir.set(0, 0, -1).applyQuaternion(headQ).applyQuaternion(_yawQ);
  modRight.set(1, 0, 0).applyQuaternion(headQ).applyQuaternion(_yawQ);
  for (let i = 0; i < 2; i++) modQ[i].copy(_yawQ).multiply(aimLocal[i]);
  mods.preStep(dt, { loco, pads: modPads, headDir: modDir, headRight: modRight, handQ: modQ, phys: map.phys, solids: map.solids || map.phys });
  // the owner's WORLD CHANGERS: everyone faster, everything ice
  const w = game.world || {};
  if (w.speed > 1) {
    const sp = w.speed >= 3 ? [1.5, 2.2] : [1.25, 1.45];
    loco.mods.jumpMul *= sp[0];
    loco.mods.maxJump *= sp[1];
  }
  if (w.ice) loco.slide = 0.995;
}
// the owner's WORLD CHANGERS (js/game.js world): the time of day, the weather and the fog, the same for everyone
const worldHeld = { time: false, rain: false };
let fogWas = null;
function applyWorld() {
  const w = game.world || {}, dn = map.dayNight;
  if (dn) {
    if (w.time != null) {
      dn.override = { index: w.time, lerp: 0 };
      worldHeld.time = true;
    } else if (worldHeld.time) {
      dn.override = null;
      worldHeld.time = false;
    }
    if (w.rain != null) {
      dn.weather = w.rain;
      worldHeld.rain = true;
    } else if (worldHeld.rain) {
      dn.weather = null;
      worldHeld.rain = false;
    }
  }
  if (scene.fog && w.fog && !fogWas) {
    fogWas = { near: scene.fog.near, far: scene.fog.far };
    scene.fog.near = 1;
    scene.fog.far = 16;
  } else if (scene.fog && !w.fog && fogWas) {
    scene.fog.near = fogWas.near;
    scene.fog.far = fogWas.far;
    fogWas = null;
  }
}

// ------------------------------------------------------------------ bans
// A dev's ban (js/ident.js): signed with your key, kept in your list (S.bans, which every host you join gets), posted to
// the game server's ban mailbox (bans.js: it reaches them wherever they are) and given to the host now, who removes
// them - telling their game, which keeps them out of every room until it's over. Each ban on the same ID is longer than
// the last: 1 hour, then 1 day, 2 days, 3 days... -> { msg } for the computer screen
async function banPlayer(id, name, why) {
  if (me.tier !== 'owner' || !me.ident) return { msg: 'ONLY THE OWNER CAN BAN' };
  if (!playerId(id)) return { msg: 'AN ID IS 8 CHARACTERS' };
  if (isOwnerId(id)) return { msg: "THE OWNER CAN'T BE BANNED" };
  const n = game.banCount(id) + 1, t = Date.now();
  const r = await signBan(me.ident, { id, name: name ? cleanName(name) : '', n, until: t + banLength(n), why, at: t });
  S.bans = [r, ...S.bans.filter((b) => b.id !== id)].slice(0, 500);
  save('bans');
  mailBan(r);
  const out = game.applyBan(r);
  ui.toast?.(`${name || id} banned for ${banSpan(n).toLowerCase()}`);
  if (terminal) terminal.dirty = true;
  return { r, msg: `BANNED ${id} FOR ${banSpan(n)}` + (out > 0 ? ', REMOVED' : out === -1 ? ', SENT TO HOST' : '') };
}
// a dev's unban: the ban signed again, over now (it still counts, so a next ban is longer). Through the mailbox their game
// gets it within seconds and goes back to normal, and it shows it to every host it joins (who'd kept them out)
async function unbanPlayer(id) {
  const b = banList().find((x) => x.id === id);
  if (!b || me.tier !== 'owner' || !me.ident) return null;
  const t = Date.now();
  const r = await signBan(me.ident, { ...b, until: t, at: t });
  S.bans = [r, ...S.bans.filter((x) => x.id !== id)].slice(0, 500);
  save('bans');
  mailBan(r);
  game.banned.delete(id);
  game.applyBan(r); // (the host you're with has it now)
  if (terminal) terminal.dirty = true;
  return r;
}
const mailBan = (r) => fetch(MAIL + 'bans', { method: 'POST', body: JSON.stringify(r) }).catch(() => {});
// every ban running that you know of, newest first: yours, ones devs brought to lobbies you hosted, and the mailbox's
// (every dev's: fetched again every 8 s while you look)
let mailBans = [], mailT = -1e9;
function banList() {
  if (me.tier === 'owner' && performance.now() - mailT > 8000) {
    mailT = performance.now();
    fetch(MAIL + 'bans', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : []))
      .then((l) => Promise.all(l.map(checkBan)))
      .then((l) => {
        mailBans = l.filter(Boolean);
        if (terminal) terminal.dirty = true;
      })
      .catch(() => {});
  }
  const latest = new Map();
  for (const r of [...mailBans, ...S.bans, ...[...game.devBans.values()].flat()]) {
    const o = latest.get(r.id);
    if (!o || (r.at || 0) > (o.at || 0)) latest.set(r.id, r);
  }
  return [...latest.values()].filter((r) => r.until > Date.now()).sort((a, b) => (b.at || 0) - (a.at || 0));
}

// Your own: the latest word a dev gave on you (S.ban - kept when it's over, so an older one can't come back). While it
// runs: no rooms (joinPublic / joinCode), no game modes (offline, casual), BANNED on every board.
function myBan() {
  return null; // no lock-out on their own device (GitHub Pages has no mailbox to deliver an unban): the host decides
}
me.ownBan = () => S.ban; // (shown to every host you join: an unban gets round that way)
// a dev's word on you, from a host or the mailbox
async function takeBan(raw) {
  const r = await checkBan(raw);
  if (!r || r.id !== me.uid || (S.ban && (S.ban.at || 0) >= r.at)) return;
  S.ban = r;
  save('ban');
  banChanged(r.until <= r.at ? 'unbanned' : '');
}
me.onBanned = takeBan;
// a ban starting or ending (given, run out, or a dev unbanned you): the game, the boards and the computer go with it
let banOn = !!myBan();
function banChanged(why = '') {
  const on = !!myBan();
  if (on === banOn) return;
  banOn = on;
  if (on) {
    rejoin = null;
    if (net.role === 'offline') game.setMode('casual');
    else leaveRoom(); // (offline then: casual)
    terminal?.flash('YOU HAVE BEEN BANNED');
  } else {
    if (net.role === 'offline') game.setMode(S.mode);
    ui.toast?.(why === 'unbanned' ? 'You have been unbanned' : 'Your ban is over');
    terminal?.flash(why === 'unbanned' ? 'YOU HAVE BEEN UNBANNED' : 'YOUR BAN IS OVER');
  }
  game.version++;
  if (terminal) terminal.dirty = true;
}
setInterval(() => banChanged(), 1000);
// the mailbox (bans.js): your own ID's latest, every 20 s - every 5 s while you're banned, so an unban shows at once
// ------------------------------------------------------------------ gifts
// The owner's gift to an ID (js/ident.js signGift): a cosmetic, 'all' (every cosmetic), 'none' (takes back the items given
// before) or 'tier:dev' / 'tier:mod' / 'tier:none'. Kept in the mailbox (bans.js) - their game picks it up within 10 s,
// wherever they are, and shows it to every host it joins. -> { msg } for the computer screen
async function giveGift(id, item) {
  if (me.tier !== 'owner' || !me.ident) return { msg: 'ONLY THE OWNER CAN GIVE GIFTS' };
  if (!playerId(id)) return { msg: 'AN ID IS 8 CHARACTERS' };
  const g = await signGift(me.ident, id, item);
  givenStore = [...givenStore, g].slice(-200);
  store.set('given', givenStore);
  game.deliverGift(g);
  fetchGiven();
  const what = item === 'all' ? 'EVERY COSMETIC' : item === 'none' ? 'GIFTS TAKEN BACK' : item.startsWith('tier:') ? (item === 'tier:none' ? 'NO TIER' : item.slice(5).toUpperCase() + ' TIER') : giftName(item);
  return { msg: `${id}: ${what}` };
}
// everything you've given (the mailbox's list, every 10 s while you're the owner) -> [{ id, tier, items }]
let givenList = [];
let givenStore = store.get('given', []); // what the owner has handed out
const givenTiers = new Map();
function fetchGiven() {
  const by = new Map();
  for (const g of givenStore) if (g && playerId(g.id)) (by.get(g.id) || by.set(g.id, []).get(g.id)).push(g);
  givenList = [...by].map(([id, l]) => ({ id, ...giftsOf(l) })).sort((a, b) => (b.tier ? 1 : 0) - (a.tier ? 1 : 0));
  givenTiers.clear();
  for (const x of givenList) if (x.tier) givenTiers.set(x.id, x.tier);
  if (terminal) terminal.dirty = true;
}
// what can be given: the staff / TRUSTED items and every GT item
let catalog = null;
function giftCatalog() {
  if (catalog) return catalog;
  const own = COSMETICS.filter((c) => c.available && (c.exclusive || c.claim) && (!c.gtid || c.gtid.includes('~'))).map((c) => ({ id: c.id, name: c.name }));
  const gt = GT_ITEMS.list.filter((e) => e.name).map((e) => ({ id: e.id, name: String(e.name).toUpperCase() }));
  return (catalog = [...own, ...gt]);
}
const giftName = (id) => giftCatalog().find((x) => x.id === id)?.name || id;
// your gifts changed (or the game started): your tier, what you can wear
function applyGifts(announce = false) {
  const g = giftsOf(S.gifts), wasTier = me.tier, hadItems = me.gifts.size;
  me.gifts = g.items;
  setGifted(g.items);
  if (!SIM || !simTier) {
    me.tier = tierOf(me.uid, g.tier);
    me.dev = me.tier === 'dev' || me.tier === 'owner';
    setWearTier(me.tier);
    setUnlockAll(me.dev && S.unlockAll);
  }
  // take off what isn't yours any more
  for (const k of Object.keys(S.cos)) if (k !== 'gt' && S.cos[k] && isLocked(S.cos[k])) cosApi.set(k, null);
  const gt = Object.fromEntries(Object.entries(S.cos.gt || {}).filter(([, id]) => !gtLocked(id)));
  if (Object.keys(gt).length !== Object.keys(S.cos.gt || {}).length) cosApi.setGT(gt);
  refreshWardrobes();
  if (terminal) terminal.dirty = true;
  // the host (you, or whoever it is) knows straight away
  if (net.role === 'client') net.send({ t: 'gifts', gifts: S.gifts });
  else {
    const mine = game.ents.get(game.selfId);
    if (mine) Object.assign(mine, { tier: me.tier, dev: me.dev, gifts: me.gifts });
  }
  sendProfile();
  if (!announce) return;
  if (me.tier !== wasTier) {
    const t = me.tier ? `YOU ARE NOW ${me.tier === 'mod' ? 'A MOD' : 'A ' + me.tier.toUpperCase()}` : 'YOUR TIER WAS TAKEN AWAY';
    ui.toast?.(t);
    terminal?.flash(t);
    notice.show('FROM THE OWNER', t);
    audio.jingle(me.tier ? 'start' : 'end');
  } else if (me.gifts.size > hadItems) {
    ui.toast?.('You got a gift from the owner!');
    terminal?.flash('YOU GOT A GIFT FROM THE OWNER');
    notice.show('FROM THE OWNER', 'YOU GOT A GIFT!');
    audio.jingle('start');
  }
}
let simTier = false; // (the sim's tier switch wins over gifts)

// the owner: every report in the mailbox, every 10 s (new ones ding)
const seenReports = new Set();
async function checkReports() {
  if (me.tier === 'owner') {
    fetchGiven();
    try {
      const res = await fetch(MAIL + 'reports', { cache: 'no-store' });
      if (res.ok)
        for (const raw of (await res.json()).slice(0, 100).reverse()) {
          if (seenReports.has(raw?.sig)) continue;
          seenReports.add(raw?.sig);
          const r = await checkReport(raw);
          if (r) me.onReport(r);
        }
    } catch {}
  }
  setTimeout(checkReports, MAIL ? 30000 : 10000);
}
async function checkMail() {
  try {
    const res = await fetch(MAIL + 'bans/' + me.uid, { cache: 'no-store' });
    if (res.ok) for (const r of await res.json()) await takeBan(r);
  } catch {}
  // the owner's gifts: items and tiers
  try {
    const res = await fetch(MAIL + 'gifts/' + me.uid, { cache: 'no-store' });
    if (res.ok) {
      const list = (await Promise.all((await res.json()).map(checkGift))).filter((g) => g && g.id === me.uid);
      const sigs = (l) => l.map((g) => g.sig).sort().join();
      if (sigs(list) !== sigs(S.gifts)) {
        S.gifts = list;
        save('gifts');
        applyGifts(true);
      }
    }
  } catch {}
  setTimeout(checkMail, myBan() ? 5000 : MAIL ? 30000 : 10000); // (the site's mailbox: every 30 s, inside Cloudflare's free plan)
}

function toggleMute(uid) {
  if (!uid) return false;
  const i = S.muted.indexOf(uid);
  if (i >= 0) S.muted.splice(i, 1);
  else S.muted.push(uid);
  save('muted');
  game.version++;
  return i < 0;
}
// the spectator sim's dev panel only: DEV for this session (in the game, dev is only by ID)
function unlockDev(tier = 'dev') {
  if (!SIM || me.tier === tier) return;
  simTier = true;
  me.tier = tier;
  me.dev = tier === 'dev' || tier === 'owner';
  setWearTier(tier);
  setUnlockAll(me.dev && S.unlockAll);
  for (const k of Object.keys(S.cos)) if (S.cos[k] && isLocked(S.cos[k])) cosApi.set(k, null);
  refreshWardrobes();
  sendProfile();
  audio.jingle('start');
  haptic(0, 1, 200);
  haptic(1, 1, 200);
  terminal?.flash(tier.toUpperCase() + ' UNLOCKED');
  if (terminal) terminal.dirty = true;
}

function roomLabel() {
  if (net.role === 'host' || net.role === 'client') return net.code;
  if (net.role === 'connecting') return 'JOINING';
  return 'NOT IN ROOM';
}
function setName(n) {
  S.name = me.name = cleanName(n);
  save('name');
  sendProfile();
}
function setColor(c) {
  S.color = c.map((x) => clamp(x | 0, 0, 9));
  save('color');
  me.color = rgb9ToHex(S.color);
  avatar?.setColor(me.color);
  sendProfile();
}
let profileT = null;
function sendProfile() {
  clearTimeout(profileT);
  profileT = setTimeout(() => {
    if (net.role === 'client') net.send({ t: 'p', n: me.name, c: me.color, cos: me.cos });
    else game.rosterChanged();
  }, 250);
}

// Like GT: walking out of the stump puts you in a public lobby; the computer joins codes.
function joinPublic() {
  if (myBan()) return void terminal?.flash('YOU ARE BANNED');
  roomKind = 'public';
  roomZone = (map.city || map.zones) && zone === 'city' ? 'city' : 'forest';
  const cityId = map.real ? 'gtrealcity' : 'gtcity';
  map.botArea = BOT_AREAS[roomZone === 'city' ? cityId : map.id];
  net.join('PUBLIC' + publicIndex, roomZone === 'city' ? cityId : map.id);
}
function joinCode(code) {
  if (!code) return;
  if (myBan()) return void terminal?.flash('YOU ARE BANNED');
  roomKind = 'private';
  publicIndex = 1;
  map.botArea = BOT_AREAS[map.id];
  net.join(code, map.id);
}
function leaveRoom() {
  roomKind = null;
  publicIndex = 1;
  if (net.role !== 'offline') net.leave();
}
net.on('status', () => terminal && (terminal.dirty = true));
ui.on('roomFull', () => {
  if (roomKind === 'public' && publicIndex < 20) {
    publicIndex++;
    joinPublic();
  } else {
    leaveRoom();
    terminal?.flash('ROOM FULL');
  }
});
const _hostEvt = net.handlers.host;
net.on('host', () => {
  game.mode = myBan() ? 'casual' : S.mode;
  game.botCount = S.bots;
  _hostEvt();
});
const _offEvt = net.handlers.offline;
net.on('offline', () => {
  roomKind = null;
  game.mode = myBan() ? 'casual' : S.mode;
  _offEvt();
});

// ------------------------------------------------------------------ maps
let gtSource = null, citySource = null, realSource = null;
async function hasFile(f) {
  try {
    const r = await fetch(f, { method: 'HEAD', cache: 'no-store' });
    return r.ok && (r.headers.get('content-type') || '').indexOf('html') < 0;
  } catch {
    return false;
  }
}
async function detectGT() {
  const want = new URLSearchParams(location.search).get('map');
  if (want === 'noswoods') return; // force the original map
  // the real GT maps (tools/gt-game-map.mjs), unless ?map=old asks for the earlier Sketchfab forest
  if (want !== 'old' && (await hasFile('maps/gt-game/gt.json'))) realSource = 'maps/gt-game/';
  if (await hasFile('maps/gt-forest.glb')) gtSource = 'maps/gt-forest.glb';
  if (await hasFile('maps/gt-city.glb')) citySource = 'maps/gt-city.glb';
  if (!gtSource) {
    const blob = await idbGet('gt-forest');
    if (blob) gtSource = URL.createObjectURL(blob);
  }
}
function disposeGroup(g) {
  g.traverse((o) => {
    if (o.isMesh) {
      o.geometry?.dispose();
      const ms = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of ms) {
        m.map?.dispose();
        m.dispose();
      }
    }
  });
}
async function loadMap() {
  ui.setLoading('Loading map...');
  await sleep(30);
  let m = null;
  if (realSource) {
    try {
      m = await loadRealGT(realSource, (p) => ui.setLoading(`Loading map ${Math.round(p * 100)}%`));
    } catch (e) {
      console.error('real GT map failed to load', e);
    }
  }
  if (!m && gtSource) {
    try {
      m = await loadGTForest(gtSource, (p) => ui.setLoading(`Loading map ${Math.round(p * 100)}%`), citySource);
    } catch (e) {
      console.error('GT map failed to load', e);
    }
  }
  if (!m) m = buildNosWoods();
  if (map) {
    leaveRoom(); // rooms are per map
    scene.remove(map.group);
    disposeGroup(map.group);
    map.dispose?.();
    terminal?.dispose();
    boards?.dispose();
    wardrobe?.dispose();
    for (const w of cityWardrobes) w.dispose();
    cityWardrobes = [];
  }
  map = m;
  map.botArea = BOT_AREAS[map.id];
  scene.add(map.group);
  applySky(map.sky);
  sky.visible = !map.dayNight; // GT's own sky dome instead
  sun.position.copy(map.sun);
  mover.phys = map.phys;
  loco.phys = map.phys;
  game.setMap(map);
  terminal = new Terminal(scene, map, termApi);
  terminal.onPress = (h) => haptic(h, 0.35, 25);
  boards = new Boards(scene, map, game, termApi);
  wardrobe = map.wardrobe ? new Wardrobe(scene, map.wardrobe, cosApi) : null;
  if (wardrobe) wardrobe.onPress = (h) => haptic(h, 0.35, 25);
  modeSel = map.modeSelect?.buttons.length ? new ModeSelector(map.modeSelect, modeApi) : null;
  // NOS MODS (js/mods.js): its board goes on GT's stump wall by the hallway to City
  mods?.dispose();
  mods = new Mods(scene, modsApi);
  if (map.real) mods.addBoard();
  // GT's music post in the forest and its MUTE button (js/soundpost.js)
  soundPosts = map.real ? new SoundPosts(scene, map) : null;
  if (soundPosts) soundPosts.onPress = (h) => haptic(h, 0.35, 25);
  if (modeSel) modeSel.onPress = (h) => haptic(h, 0.35, 25);
  boards.onPress = (h) => haptic(h, 0.35, 25);
  secret = null; // (the hidden DEV button is gone: dev is only by ID)
  zone = roomZone = 'forest';
  // GT's permanent City cosmetics on display in the shop (only if their files are on this copy)
  booth = null;
  if (map.city && !map.real) {
    const city = map.city;
    addCityCosmetics(city, map.phys)
      .catch((e) => console.warn('City cosmetics not shown', e.message))
      .then(() => {
        if (map.city !== city) return; // the map changed meanwhile
        booth = addTrustedBooth(city, { phys: map.phys, onClaim: claimTrusted, onOpen: trustedOpened });
        booth.setClaimed(S.claimed);
      });
  }
  // GT's own City: the booth in GT's empty hut under the Mountains ledge, once City is in; and GT's shop
  shop?.dispose();
  shop = null;
  mirrors?.dispose();
  mirrors = null;
  if (map.real && map.cityLoading) {
    const m = map;
    m.cityLoading.then(() => {
      if (map !== m) return;
      for (const pl of m.cityBoards || []) boards.addScore(pl); // City's leaderboard
      // City's wardrobe (the Wardrobe Hut): the same as the stump's
      cityWardrobes = (m.cityWardrobes || []).map((d) => {
        const w = new Wardrobe(scene, d, cosApi);
        w.onPress = (h) => haptic(h, 0.35, 25);
        return w;
      });
      // GT's mirrors (the dressing room's): a camera behind the glass (js/mirror.js)
      if (m.mirrors?.length) mirrors = new Mirrors(renderer, scene, m.mirrors, { showHead: (on) => avatar?.peekHead(on) });
      // above it, in GT's font and in rainbow (js/gtfont.js): who made this
      if (m.mirrors?.[0]) {
        const mr = m.mirrors[0], box = new THREE.Box3().setFromObject(mr.mesh);
        const n = new THREE.Vector3().setFromMatrixColumn(new THREE.Matrix4().fromArray(mr.cam), 2).setY(0).normalize(); // (out of the glass, into the room)
        const center = box.getCenter(new THREE.Vector3()).setY(box.max.y + 0.1);
        rainbowSign(m.pieces.get('City') || scene, ['GAME MADE BY JJ'], { center, right: new THREE.Vector3().crossVectors(Y_AXIS, n).normalize(), up: Y_AXIS.clone(), normal: n, bottom: true });
      }
      if (!m.shop) return;
      shop = new CityShop(scene, m.shop.data, m.shop.seps, shopApi);
      shop.onPress = (h) => haptic(h, 0.35, 25);
    });
    Promise.all([m.cityLoading, loadBust()]).then(([, bust]) => {
      const hall = m.pieces.get('City');
      if (map !== m || !hall) return;
      // the secret disc: the colour of hut (7)'s table where it sits (GT's texture there, lit by City's lightmap)
      booth = addTrustedBooth({ hall, ...bust }, { phys: m.solids, onClaim: claimTrusted, onOpen: trustedOpened, layout: 'mountain' });
      booth.setClaimed(S.claimed);
    });
  }
  // Gorilla Tag's own sounds on the real maps (surface taps, clicks, ambience, the zone's sound sources)
  audio.gtSurf = !!map.real;
  audio.useGT(map.real ? 'sounds/gt/' : null).then(() => map.zones && audio.zoneLoops(new Set(map.zones.meta.zones[map.zones.name || 'forest'].show)));
  if (map.zones) {
    map.zones.onChange = (z, show) => audio.zoneLoops(show);
    map.zones.set('forest');
  }
  if (map.city) {
    map.city.hall.visible = false; // until you head down the tunnel
    map.forestGroup.visible = true;
  }
  respawn();
  ui.setMapPicker(map.id !== 'gtforest');
  ui.setLoading(null);
}

function respawn() {
  const sp = map.spawn;
  const a = Math.random() * Math.PI * 2, d = Math.random() * sp.radius;
  const p = sp.pos.clone().add(_v.set(Math.cos(a) * d, 0, Math.sin(a) * d));
  mover.reset(p, sp.yaw);
  mover.pitch = 0;
  if (vr && vrReady) loco.reset(p, sp.yaw - yawOf(headQ));
  insideStump = true;
}
function yawOf(q) {
  _e.setFromQuaternion(q, 'YXZ');
  return _e.y;
}
function inStump(p) {
  const s = map.stump;
  return Math.hypot(p.x - s.center.x, p.z - s.center.z) < s.radius && p.y > s.minY && p.y < s.maxY;
}

// ------------------------------------------------------------------ IndexedDB (for a map file picked by the player)
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('nosmonke', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbGet(k) {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const q = db.transaction('files').objectStore('files').get(k);
      q.onsuccess = () => res(q.result || null);
      q.onerror = () => res(null);
    });
  } catch {
    return null;
  }
}
async function idbSet(k, v) {
  try {
    const db = await idb();
    await new Promise((res) => {
      const t = db.transaction('files', 'readwrite');
      t.objectStore('files').put(v, k);
      t.oncomplete = t.onerror = () => res();
    });
  } catch {}
}

// ------------------------------------------------------------------ XR
const HAND_OFF = new THREE.Vector3(0, -0.01, -0.035);
const grips = [0, 1].map((i) => {
  const g = renderer.xr.getControllerGrip(i);
  g.addEventListener('connected', (e) => {
    g.userData.hand = e.data.handedness;
    g.userData.source = e.data;
  });
  g.addEventListener('disconnected', () => {
    g.userData.hand = null;
    g.userData.source = null;
  });
  rig.add(g);
  return g;
});
// the same controllers' pointer rays (target ray space: -Z where the controller points, +Y up out of its top). Your
// monke's hands follow these, so a controller held straight gives a flat hand, palm down, fingers where it points.
const aims = [0, 1].map((i) => {
  const a = renderer.xr.getController(i);
  rig.add(a);
  return a;
});
const fingers = [new THREE.Vector3(), new THREE.Vector3()];
// the CAMERA holdable (js/camera.js)
const camMod = new CameraMod(scene, renderer, {
  haptic: (h, s, ms) => haptic(h, s, ms),
  showHead: (on) => avatar?.setFirstPerson(!on),
});
const _ch = new THREE.Vector3(), _cq = new THREE.Quaternion(), pads = [null, null];
function camInput() {
  const wanted = S.cos.hold === 'camera';
  if (vr && vrReady) {
    pads[0] = pads[1] = null;
    for (const g of grips) if (g.userData.hand === 'left' || g.userData.hand === 'right') pads[g.userData.hand === 'left' ? 0 : 1] = g.userData.source?.gamepad || null;
    loco.headWorld(_ch);
    _cq.setFromAxisAngle(_w.set(0, 1, 0), loco.yaw).multiply(headQ);
    return { wanted, head: _ch, headQ: _cq, hands: loco.lastHand, quats: gripWorld, pads };
  }
  return { wanted, head: camera.position, headQ: camera.quaternion, hands: [null, null], quats: gripWorld, pads: [null, null] };
}
// controllers' world rotations (WebXR grip space: -Z runs up the handle towards the thumb, +X out of the back of the
// right hand, +Y back along the arm) - the camera mod holds its camera by these
const gripWorld = [new THREE.Quaternion(), new THREE.Quaternion()];
const gripLocal = [new THREE.Quaternion(), new THREE.Quaternion()];
// hand frames: the pointer rays' world rotations. They drive your hands and held items and go over the network
const handWorld = [new THREE.Quaternion(), new THREE.Quaternion()];
const aimLocal = [new THREE.Quaternion(), new THREE.Quaternion()];
const fingerOn = [false, false];
let snapArmed = true;
// GT's finger inputs (VRMapIndex / Middle / Thumb): index = 0.1 x trigger touched + 0.9 x trigger, middle = grip,
// thumb = 1 on A / B (X / Y), 0.1 just touching them. They go out in the state's hands slot, 3 bits each.
function readFingers() {
  for (const g of grips) {
    const i = g.userData.hand === 'left' ? 0 : g.userData.hand === 'right' ? 1 : -1, b = g.userData.source?.gamepad?.buttons;
    if (i < 0 || !b) continue;
    const t = avatar.fingerT[i];
    t[0] = 0.1 * (b[0]?.touched ? 1 : 0) + 0.9 * (b[0]?.value || 0);
    t[1] = b[1]?.value || 0;
    t[2] = b[4]?.pressed || b[5]?.pressed ? 1 : b[4]?.touched || b[5]?.touched ? 0.1 : 0;
  }
}
function fingerBits(t) {
  let f = 0;
  for (let i = 0; i < 2; i++) for (let k = 0; k < 3; k++) f |= Math.min(7, Math.round(t[i][k] * 7)) << ((i * 3 + k) * 3);
  return f;
}

function haptic(hand, intensity, ms) {
  if (!vr) return;
  for (const g of grips) {
    const s = g.userData.source;
    if (!s || (hand === 0) !== (g.userData.hand === 'left')) continue;
    try {
      s.gamepad?.hapticActuators?.[0]?.pulse?.(intensity, ms);
    } catch {}
  }
}

renderer.xr.addEventListener('sessionstart', () => {
  vr = true;
  vrReady = false;
  awaySince = 0;
  rig.add(camera);
  camera.position.set(0, 0, 0);
  camera.quaternion.identity();
  ui.showOverlay(false);
});
renderer.xr.addEventListener('sessionend', () => {
  vr = false;
  scene.add(camera);
  camera.fov = 75;
  onResize();
  // like closing GT: you drop out of the lobby and start back in the stump next time
  leaveRoom();
  rejoin = null;
  respawn();
  ui.showOverlay(true);
});

// Headset off / Quest menu open: after 10 s leave the room so the lobby doesn't freeze on you,
// and go straight back in when you return.
let awaySince = 0, rejoin = null;
setInterval(() => {
  const session = renderer.xr.getSession();
  const away = vr && session && session.visibilityState === 'hidden';
  const now = performance.now();
  if (!away) {
    awaySince = 0;
    if (rejoin && vr) {
      const r = rejoin;
      rejoin = null;
      if (r.kind === 'public') joinPublic();
      else joinCode(r.code);
    }
    return;
  }
  if (!awaySince) awaySince = now;
  if (now - awaySince > 10000 && net.role !== 'offline' && roomKind) {
    rejoin = { kind: roomKind, code: net.code };
    leaveRoom();
  }
}, 1000);

// Browsers stop animation frames for hidden tabs/windows; a worker timer keeps the game and the
// network ticking so a backgrounded player doesn't freeze everyone else.
const tickWorker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 50)'], { type: 'text/javascript' })));
tickWorker.onmessage = () => {
  const now = performance.now();
  if (vr || !map || now - lastLoop < 150) return; // the render loop is running, nothing to do
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (sim) return sim.step(dt, now);
  idleFrame(dt);
  game.update(dt, now);
};

async function enterVR() {
  if (!navigator.xr) return;
  try {
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor'] });
    await renderer.xr.setSession(session);
  } catch (e) {
    console.error("Couldn't start VR", e);
  }
}

function vrFrame(dt, frame) {
  const ref = renderer.xr.getReferenceSpace();
  const pose = frame.getViewerPose(ref);
  if (!pose) return;
  const p = pose.transform.position, o = pose.transform.orientation;
  loco.headLocal.set(p.x, p.y, p.z);
  headQ.set(o.x, o.y, o.z, o.w);
  let stickX = 0;
  grips.forEach((g, k) => {
    const h = g.userData.hand;
    if (h !== 'left' && h !== 'right') return;
    const i = h === 'left' ? 0 : 1;
    loco.handLocal[i].copy(HAND_OFF).applyQuaternion(g.quaternion).add(g.position);
    fingerOn[i] = true;
    gripLocal[i].copy(g.quaternion);
    aimLocal[i].copy(aims[k].quaternion);
    if (i === 1) {
      const ax = g.userData.source?.gamepad?.axes;
      if (ax && ax.length >= 4) stickX = ax[2];
    }
  });
  if (!vrReady) {
    loco.reset(mover.pos, mover.yaw - yawOf(headQ));
    vrReady = true;
  }
  // turning (set on the computer: snap / smooth / none)
  const t = S.turn;
  if (t.mode === 'snap') {
    if (Math.abs(stickX) > 0.7 && snapArmed) {
      loco.turn((-Math.sign(stickX) * (15 + t.speed * 7.5) * Math.PI) / 180);
      snapArmed = false;
    } else if (Math.abs(stickX) < 0.3) snapArmed = true;
  } else if (t.mode === 'smooth' && Math.abs(stickX) > 0.15) {
    loco.turn((-stickX * (30 + t.speed * 30) * Math.PI * dt) / 180);
  }
  modsStep(dt);
  loco.step(dt);
  rig.position.copy(loco.P);
  rig.rotation.set(0, loco.yaw, 0);
  rig.updateMatrixWorld();
  for (let i = 0; i < 2; i++) {
    gripWorld[i].copy(rig.quaternion).multiply(gripLocal[i]);
    handWorld[i].copy(rig.quaternion).multiply(aimLocal[i]);
  }
  for (let i = 0; i < 2; i++) {
    if (loco.newContact[i]) {
      const sp = Math.min(1, loco.avg.length() / 5 + 0.3);
      audio.tap(loco.lastHand[i], loco.contactSurf[i], sp);
      haptic(i, 0.15 + sp * 0.4, 25);
    }
  }

  loco.headWorld(_v);
  if (_v.y < map.killY) return respawn();
  zoneCheck(_v);
  stumpCheck(_v);
}
// City: what to draw from where, and GT's join trigger between the forest's and City's public lobbies
const _zb = new THREE.Box3();
// (spectator: the sim's flying camera, which also gets the zone of the map it's over - it skips the tunnels)
function zoneCheck(head, spectator = false) {
  if (map.zones) {
    const nz = map.zones.update(head, spectator);
    if (nz) {
      // a new zone: its own collision, and maybe a different public lobby (forest / City)
      mover.phys = loco.phys = map.phys;
      game.setPhys?.(map.phys);
      const z = nz.startsWith('city') ? 'city' : 'forest';
      if (z !== zone) {
        zone = z;
        if (z !== 'city') shop?.leave(); // what you were trying on comes off when you leave City
        if (roomKind === 'public' && roomZone !== zone) {
          publicIndex = 1;
          terminal?.flash(zone === 'city' ? 'JOINING CITY' : 'JOINING FOREST');
          joinPublic();
        }
      }
    }
    return;
  }
  const c = map.city;
  if (!c) return;
  const nearStump = Math.hypot(head.x - map.stump.center.x, head.z - map.stump.center.z) < 4.5 && head.y > map.stump.minY - 1;
  const inHall = (grow) => c.halls.some((b) => _zb.copy(b).expandByScalar(grow).containsPoint(head));
  const inTunnel = !nearStump && c.tunnel.containsPoint(head);
  c.hall.visible = inTunnel || inHall(4);
  c.entrance.visible = true;
  map.forestGroup.visible = !inHall(-1.5); // the halls are closed rooms: no forest to see from in there
  const z = inHall(-1) ? 'city' : nearStump || !_zb.copy(c.box).expandByScalar(1).containsPoint(head) ? 'forest' : null;
  if (!z || z === zone) return;
  zone = z;
  if (roomKind === 'public' && roomZone !== zone) {
    publicIndex = 1;
    terminal?.flash(zone === 'city' ? 'JOINING CITY' : 'JOINING FOREST');
    joinPublic();
  }
}
// Clicking: the tip of your monke's index finger is the click point - exactly where you see it - for the
// computer keys, the wardrobe, the shop and the leaderboard buttons.
function pokeWithFingers(dt) {
  for (let i = 0; i < 2; i++) if (fingerOn[i]) avatar.fingertip(i, fingers[i]);
  const tips = [fingerOn[0] ? fingers[0] : null, fingerOn[1] ? fingers[1] : null];
  terminal?.poke(tips);
  wardrobe?.poke(tips);
  if (map.zones?.shown?.has('City')) for (const w of cityWardrobes) w.poke(tips);
  modeSel?.poke(tips);
  mods?.poke(tips, dt);
  soundPosts?.poke(tips, dt, map.zones?.shown);
  shop?.poke(tips);
  boards?.poke(tips, dt);
  popCheck();
  if (game.mode === 'paintbrawl') slingshot();
  else equipment();
  booth?.poke(tips);
}
// Paintbrawl's slingshot (js/paintbrawl.js), in your left hand: put your right hand on its pouch and squeeze grip to
// pull it back, let go to fire - the further you pulled, the faster (GT: spring x draw, capped, plus your own speed)
let brawlPull = null, brawlGrip = false, brawlBuzz = 0;
function slingshot() {
  const rest = game.brawl.pouchOf(game.selfId), fork = game.brawl.forkOf(game.selfId);
  let pad = null;
  for (const g of grips) if (g.userData.hand === 'right') pad = g.userData.source?.gamepad;
  const grip = pad?.buttons?.[1]?.value ?? 0, was = brawlGrip;
  brawlGrip = brawlGrip ? grip > 0.35 : grip > 0.65;
  const hand = loco.lastHand[1];
  if (!rest || game.phase !== 'play') return (brawlPull = null);
  if (!brawlPull && brawlGrip && !was && hand.distanceTo(rest) < 0.14 * me.size) {
    brawlPull = new THREE.Vector3().copy(hand);
    haptic(1, 0.3, 30);
  }
  if (!brawlPull) return;
  const draw = hand.distanceTo(fork) / me.size;
  if (brawlGrip) {
    brawlPull.copy(hand);
    // the band creaks tighter in your hands as you pull
    brawlBuzz -= 1;
    if (brawlBuzz <= 0) {
      brawlBuzz = 6;
      haptic(1, Math.min(0.5, draw * 1.2), 12);
      haptic(0, Math.min(0.3, draw * 0.7), 12);
    }
    return;
  }
  if (draw > BRAWL.MIN_DRAW) {
    _v.subVectors(fork, brawlPull).normalize();
    const vel = _v.multiplyScalar(Math.min(BRAWL.SPRING * BRAWL.MAX_DRAW, draw * BRAWL.SPRING)).add(loco.avg);
    game.brawlFire(brawlPull.clone(), vel.clone());
    haptic(0, 0.7, 40);
    haptic(1, 0.4, 25);
  }
  brawlPull = null;
}
// A CLAIM button in the TRUSTED booth: unlocks that item for you and saves it; true if it was new
let booth = null;
// The stump's little moving parts (the computer's keys, the wardrobe's buttons: ~60 separate draws) only show near it -
// from City you can't see them anyway, but they'd still be drawn
let stumpNear = true;
function stumpDetail(eye) {
  const st = map?.stump;
  if (!st || !map.real) return;
  const near = Math.hypot(eye.x - st.center.x, eye.z - st.center.z) < 25;
  if (near === stumpNear) return;
  stumpNear = near;
  for (const k of map.terminal?.keys || []) for (const o of k.objs || []) o.visible = near;
  for (const b of map.wardrobe?.buttons || []) for (const o of b.objs || []) o.visible = near;
}
// GT's shop in City (js/gtstore.js), and what you're trying on there (worn over your outfit until you buy or leave)
let shop = null, tryOn = null, mirrors = null;
function wornCos() {
  return tryOn ? { ...S.cos, gt: { ...(S.cos.gt || {}), ...tryOn } } : S.cos;
}
const shopApi = {
  tryOn(outfit) {
    tryOn = outfit && Object.keys(outfit).length ? { ...outfit } : null;
    me.cos = wornCos();
    avatar?.setCosmetics(me.cos);
    sendProfile();
  },
  // just bought: put it on (a set: all of it), like GT
  wear(id) {
    let o = { ...(S.cos.gt || {}) };
    for (const m of gtItem(id)?.set || [id]) if (!Object.values(o).includes(m) && slotsFor(gtItem(m)).length) o = toggleItem(o, m);
    cosApi.setGT(o);
  },
};
function claimTrusted(id) {
  const name = COSMETICS.find((c) => c.id === id)?.name || id;
  if (S.claimed.includes(id)) {
    ui.toast?.(`Already claimed - ${name} is in your wardrobe`);
    return false;
  }
  S.claimed = [...S.claimed, id];
  save('claimed');
  setClaimed(S.claimed);
  refreshWardrobes();
  ui.toast?.(`Claimed ${name} - it's in your wardrobe`);
  return true;
}
function trustedOpened(why) {
  ui.toast?.(why === 'secret' ? 'Secret button found - the TRUSTED booth is open!' : 'The TRUSTED booth is open!');
}
// GT's EquipmentInteractor: each hand takes GT holdables (the mod stick...) off your body with the greater of its grip
// and trigger, at the controller itself, and lets go of them the same way (js/holdables.js)
const grabbing = [false, false];
const _ctl = new THREE.Vector3();
function equipment() {
  const worn = avatar.gtWorn;
  for (const g of grips) {
    const i = g.userData.hand === 'left' ? 0 : g.userData.hand === 'right' ? 1 : -1, b = g.userData.source?.gamepad?.buttons;
    if (i < 0 || !b) continue;
    const busy = i === 1 && (avatar.holdSlot.children.length > 0 || !!avatar.balloon); // the camera, a balloon's string
    grabbing[i] = interact(worn, i, g.getWorldPosition(_ctl), Math.max(b[1]?.value || 0, b[0]?.value || 0), grabbing[i], busy, haptic, avatar.onHoldChange);
  }
  endInteract(worn);
}
// GT balloons pop when something touches them: your other hand, or anyone else's hands
function popCheck() {
  const b = avatar.balloonAt();
  if (!b) return;
  const near = (p) => p && p.distanceTo(b.pos) < b.r;
  let pop = near(loco.lastHand[0]) || near(fingerOn[0] ? fingers[0] : null);
  for (const e of game.ents.values()) {
    if (pop || e.kind === 'me' || !e.st) continue;
    pop = near(_w.set(e.st[5], e.st[6], e.st[7])) || near(_w.set(e.st[8], e.st[9], e.st[10]));
  }
  if (pop && avatar.popBalloon()) {
    haptic(0, 0.8, 60);
    haptic(1, 0.8, 60);
  }
}
function stumpCheck(head) {
  const inside = inStump(head);
  if (insideStump && !inside && net.role === 'offline') joinPublic();
  insideStump = inside;
}

// Outside VR the page just shows the stump behind the ENTER VR button.
const NO_INPUT = { mx: 0, mz: 0, jump: false, sprint: false };
function idleFrame(dt) {
  mover.update(dt, touch.on ? touch : NO_INPUT);
  if (mover.pos.y < map.killY) respawn();
  if (touch.on) {
    mover.yaw -= touch.lookX * 0.006;
    mover.pitch = Math.max(-1.3, Math.min(1.3, mover.pitch - touch.lookY * 0.006));
    touch.lookX = touch.lookY = 0;
  } else {
    mover.yaw += dt * 0.08;
    mover.pitch = -0.08;
  }
  camera.quaternion.setFromEuler(_e.set(mover.pitch, mover.yaw, 0, 'YXZ'));
  camera.position.copy(mover.pos);
  if (touch.on && scene.fog) { scene.fog.near = 9000; scene.fog.far = 10000; } // phone: fog off
  // phone: join the public lobby on PLAY, and try again if it drops
  if (touch.on && net.role === 'offline' && performance.now() - phoneJoinAt > 6000) {
    phoneJoinAt = performance.now();
    safe(joinPublic);
  }
  if (touch.on) { safe(() => zoneCheck(mover.pos)); safe(() => stumpCheck(mover.pos)); safe(pressTap); }
  if (touch.on && !ownerBtn) makeOwnerPanel();
}
// a screen tap presses the in-game button under it (what a monke's finger does in VR)
const tapRay = new THREE.Raycaster();
function pressTap() {
  const t = touch.tap;
  if (!t) return;
  touch.tap = null;
  camera.updateMatrixWorld();
  tapRay.setFromCamera({ x: (t.x / innerWidth) * 2 - 1, y: 1 - (t.y / innerHeight) * 2 }, camera);
  for (const b of [boards, terminal, modeSel, wardrobe, mods, booth, shop]) if (b?.click?.(tapRay.ray, 8)) break;
}
// owner tools for phones (tap OWNER)
let ownerBtn = null;
function makeOwnerPanel() {
  const el = (tag, text, css, parent) => {
    const n = document.createElement(tag);
    n.textContent = text;
    n.style.cssText = css;
    parent.append(n);
    return n;
  };
  const btnCss = 'margin:3px;padding:8px 10px;border:0;border-radius:8px;background:#0f6e56;color:#fff;font:700 14px sans-serif';
  ownerBtn = el('button', 'OWNER', btnCss + ';position:fixed;right:8px;top:8px;z-index:71', document.body);
  const box = el('div', '', 'position:fixed;inset:52px 8px 8px;z-index:70;overflow:auto;background:#000d;color:#fff;font:14px sans-serif;padding:10px;display:none', document.body);
  const say = (r) => ui.toast?.(r?.msg || 'Done');
  const draw = () => {
    box.textContent = '';
    el('div', 'This phone’s ID: ' + me.uid, 'font-weight:700;margin-bottom:8px', box);
    el('div', 'Server: ' + net.role + ' | Last error: ' + lastErr, 'font-size:11px;white-space:pre-wrap;margin-bottom:8px', box);
    if (me.tier !== 'owner') return void el('div', 'This ID is not an owner yet.', '', box);
    const act = (parent, label, fn) => { el('button', label, btnCss, parent).onclick = async () => { say(await fn()); draw(); }; };
    for (const p of game.list()) {
      if (p.kind !== 'human' || p.uid === me.uid) continue;
      const row = el('div', (p.name || 'PLAYER') + ' ' + (p.uid || ''), 'margin:6px 0', box);
      act(row, 'KICK', () => ({ msg: (game.isHost ? game.kick(p.id) : game.ownerKick(p.id)) ? 'Kicked' : 'Could not kick' }));
      act(row, 'BAN', () => banPlayer(p.uid, p.name, 'OWNER BAN'));
      act(row, 'GIVE ALL COSMETICS', () => giveGift(p.uid, 'all'));
      act(row, 'MAKE MOD', () => giveGift(p.uid, 'tier:mod'));
      act(row, 'MAKE DEV', () => giveGift(p.uid, 'tier:dev'));
      act(row, 'REMOVE TIER', () => giveGift(p.uid, 'tier:none'));
    }
    el('div', 'Banned:', 'margin-top:10px', box);
    for (const b of banList()) {
      const row = el('div', (b.name || '') + ' ' + b.id, 'margin:6px 0', box);
      act(row, 'UNBAN', async () => ({ msg: (await unbanPlayer(b.id)) ? 'Unbanned' : 'Could not unban' }));
    }
    act(el('div', '', '', box), 'UNBAN ALL', async () => {
      let n = 0;
      for (const b of [...banList()]) if (await unbanPlayer(b.id)) n++;
      return { msg: 'Unbanned ' + n };
    });
    const row = el('div', '', 'margin-top:10px', box);
    act(row, 'LAVA', () => { game.toggleLava(); });
    act(row, 'NEW ROUND', () => { game.newRound(); });
    act(row, 'REFRESH', () => ({ msg: 'Refreshed' }));
  };
  ownerBtn.onclick = () => {
    const open = box.style.display === 'none';
    box.style.display = open ? 'block' : 'none';
    if (open) draw();
  };
}
// keeps one failing part from stopping the whole frame; the latest failure shows in the OWNER menu
let lastErr = 'none', phoneJoinAt = -1e9;
function safe(fn) {
  try { fn(); } catch (e) {
    const t = String(e?.stack || e).slice(0, 400);
    if (t !== lastErr) console.warn(lastErr = t);
  }
}

// ------------------------------------------------------------------ loop
let last = performance.now();
let lastLoop = 0;
// GT's hunt watch: your target and how far, over your left wrist (or a countdown / 'you are dead')
let watch = null;
function huntWatch(hand) {
  const guardianMe = game.mode === 'guardian' && game.guardian.guardian === game.selfId;
  const on = (game.mode === 'hunt' || guardianMe) && !!hand;
  if (!on) {
    if (watch) watch.mesh.visible = false;
    return;
  }
  if (!watch) {
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 160;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.08), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false }));
    mesh.renderOrder = 5;
    scene.add(mesh);
    watch = { c, tex, mesh, text: '' };
  }
  const me = game.selfId, t = game.targetOf(me), te = t != null && game.ents.get(t);
  let lines;
  if (guardianMe) lines = ['GUARDIAN', 'TOUCH TO', 'EJECT'];
  else if (game.phase === 'count') lines = ['GAME STARTING IN:', Math.max(1, Math.ceil(game.timer)) + '...'];
  else if (game.phase !== 'play') lines = game.phase === 'end' && !game.dead.has(me) && game.order.includes(me) ? ['YOU WON! CONGRATS,', 'HUNTER!'] : ['WAITING TO START'];
  else if (game.dead.has(me) || !te) lines = ['YOU ARE DEAD', 'TAG OTHERS', 'TO SLOW THEM'];
  else {
    _w.set(te.st[0], te.st[1], te.st[2]);
    lines = ['TARGET:', te.name, 'DISTANCE: ' + Math.ceil(_w.distanceTo(hand)) + 'M'];
  }
  const text = lines.join('|');
  if (text !== watch.text) {
    watch.text = text;
    const g = watch.c.getContext('2d');
    g.clearRect(0, 0, 320, 160);
    g.fillStyle = 'rgba(12, 18, 16, 0.85)';
    g.fillRect(0, 0, 320, 160);
    g.fillStyle = '#9ff2c8';
    g.font = '700 30px ' + FONT;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    lines.forEach((l, i) => g.fillText(l, 160, 80 + (i - (lines.length - 1) / 2) * 36));
    watch.tex.needsUpdate = true;
  }
  watch.mesh.visible = true;
  watch.mesh.scale.setScalar(me === game.selfId ? game.sizeOf(me) : 1);
  watch.mesh.position.copy(hand).y += 0.1 * game.sizeOf(me);
  watch.mesh.lookAt(camera.getWorldPosition(_v));
  // GT's guardian eject watch: your right fingertip on it and you're back to normal
  if (guardianMe && fingerOn[1] && fingers[1].distanceTo(watch.mesh.position) < 0.06 * game.sizeOf(me)) {
    if (!watch.pressed) game.guardianEject();
    watch.pressed = true;
  } else watch.pressed = false;
}

// your hands' world speeds (GT's hand velocity trackers, ~40 ms average) and new touches, for the game's hand-driven
// rules: tapping the guardian idol, the guardian's slaps and slams
const handPrev = [new THREE.Vector3(), new THREE.Vector3()], handVel = [new THREE.Vector3(), new THREE.Vector3()];
let handsInit = false;
function localHands(dt) {
  const onVR = vr && vrReady;
  const hands = onVR ? loco.lastHand : mover.hands, contact = onVR ? loco.newContact : mover.newContact;
  for (let i = 0; i < 2; i++) {
    if (!handsInit) handPrev[i].copy(hands[i]);
    _v.subVectors(hands[i], handPrev[i]).divideScalar(Math.max(dt, 1e-3));
    handVel[i].lerp(_v, Math.min(1, dt * 25));
    handPrev[i].copy(hands[i]);
  }
  handsInit = true;
  game.localHands(hands, handVel, contact);
}

// GT's day and night on the real maps: realgt.js does its sky dome and lightmaps, this the fog, the light on the
// players and the time-of-day sounds (birds by day, crickets and campfires at night)
let dnTick = 0;
function dayNight(now) {
  const dn = map.dayNight;
  if (!dn) return;
  const st = dn.update();
  if (scene.fog) scene.fog.color.copy(st.fog);
  if (scene.background?.isColor) scene.background.copy(st.fog);
  hemi.intensity = 1.9 * (0.35 + 0.65 * st.unlit) * (sim?.ambK ?? 1);
  sun.intensity = 1.7 * st.unlit * (sim?.sunK ?? 1);
  if (map.fx) Object.assign(map.fx.weather, { from: st.rainFrom, to: st.rainTo, lerp: st.lerp });
  if (st.changed || now - dnTick > 1000) {
    dnTick = now;
    audio.setTime(st.index, st.lerp, st.rainFrom, st.rainTo);
  }
}

function loop(time, frame) {
  const now = performance.now();
  lastLoop = now;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!map) return renderer.render(scene, camera);
  safe(() => {
    if (vr && frame) vrFrame(dt, frame);
    else if (sim) sim.frame(dt);
    else idleFrame(dt);
  });
  safe(() => {
    if (sim) sim.step(dt, now); // pause / time scale
    else game.update(dt, now);
  });
  safe(() => {
    if (vr && vrReady) {
      loco.headWorld(_v);
      _q.setFromAxisAngle(_w.set(0, 1, 0), loco.yaw).multiply(headQ);
      _e.setFromQuaternion(_q, 'YXZ');
      readFingers();
      avatar.update(dt, _v, _e.y, _e.x, loco.lastHand, null, handWorld, _e.z);
      if (game.mode === 'paintbrawl' && game.brawl.team.has(game.selfId)) game.brawl.drawKit(game.selfId, _v, _e.y, loco.lastHand, handWorld[0], brawlPull, me.size);
      pokeWithFingers(dt);
      huntWatch(loco.lastHand[0]);
    } else {
      avatar.update(dt, mover.pos, mover.yaw, mover.pitch, mover.hands, mover.grounded ? mover.groundY : null);
    }
  });
  safe(() => {
    if (!sim) localHands(dt);
  });
  safe(() => {
    terminal?.update(dt);
  });
  safe(() => {
    notice.update(dt);
  });
  safe(() => {
    stumpDetail(camera.getWorldPosition(_shopEye));
  });
  safe(() => {
    booth?.update(dt, vr && vrReady); // its countdown only runs while you're in the game
  });
  safe(() => {
    boards?.update(dt);
  });
  safe(() => {
    wardrobe?.update(dt);
  });
  safe(() => {
    if (map.zones?.shown?.has('City')) for (const w of cityWardrobes) w.update(dt);
  });
  safe(() => {
    modeSel?.update(dt);
  });
  safe(() => {
    mods?.update(dt, { hands: vr && vrReady ? loco.lastHand : null, self: game.selfId });
  });
  safe(() => {
    if (shop) {
      shop.root.visible = !!map.zones?.shown?.has('City');
      if (shop.root.visible) shop.update(dt, camera.getWorldPosition(_shopEye));
    }
  });
  safe(() => {
    if (mirrors && map.zones?.shown?.has('City')) mirrors.update(camera.getWorldPosition(_shopEye));
  });
  safe(() => {
    animateLava(now / 1000);
  });
  safe(() => {
    applyWorld();
  });
  safe(() => {
    dayNight(now);
  });
  safe(() => {
    camera.getWorldPosition(sky.position);
  });
  safe(() => {
    if (map.fx) map.fx.phys = map.phys; // (raindrops stop on what's under them)
  });
  safe(() => {
    map.fx?.update(dt, sky.position, map.zones?.shown);
  });
  safe(() => {
    audio.listen(camera);
  });
  safe(() => {
    if (!sim) {
      camMod.update(dt, camInput());
      camMod.render();
    }
  });
  renderer.render(scene, camera);
  if (sim) sim.afterRender(); // photos, render stats
  else camMod.monitor(); // PC VR: the monitor shows the camera's view
}

function onResize() {
  if (vr) return;
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', onResize);

// ------------------------------------------------------------------ boot
ui.bind();
setupTouch(() => audio.init());
ui.on('enter', () => {
  enterVR(); // must run straight from the tap
  audio.init();
});
ui.on('mapfile', async (file) => {
  if (!/\.glb$/i.test(file.name)) return;
  await idbSet('gt-forest', file);
  if (gtSource?.startsWith('blob:')) URL.revokeObjectURL(gtSource);
  gtSource = URL.createObjectURL(file);
  loadMap();
});

(async () => {
  ui.setLoading('Loading...');
  await Promise.race([document.fonts?.load?.(`700 40px ${FONT}`), sleep(2500)]).catch(() => {});
  await Promise.all([loadGorillaModel(), loadCosmeticModels(), loadGTItems().then(() => loadShop())]);
  // your ID (js/ident.js): made the first time on this device, then kept; dev is only by ID
  const ident = await loadIdentity();
  if (ident) Object.assign(me, { ident, uid: ident.id, pub: ident.pub });
  me.dev = isDevId(me.uid);
  me.tier = tierOf(me.uid, giftsOf(S.gifts).tier);
  me.dev = me.tier === 'dev' || me.tier === 'owner';
  me.gifts = giftsOf(S.gifts).items;
  setGifted(me.gifts);
  if (me.uid) checkMail(); // (a ban or unban waiting for you in the mailbox)
  if (me.uid) checkReports();
  setUnlockAll(me.dev && S.unlockAll);
  setWearTier(me.tier);
  // everyone starts with just the made-for-the-game cosmetics; staff items only for devs (and each tier's badge)
  S.cos = cleanCos(S.cos, (id) => !isLocked(id));
  save('cos');
  me.cos = S.cos;
  // the old City-pack copies of GT's items (js/gtcos.js) -> GT's own items of the same name, in their GT slots
  if (GT_ITEMS.ready) {
    let gt = { ...(S.cos.gt || {}) }, moved = false;
    for (const slot of ['hat', 'face', 'badge', 'hold']) {
      const c = BY_ID[S.cos[slot]];
      if (!c?.gt || c.custom) continue;
      const e = GT_ITEMS.list.find((x) => x.name === c.name && x.glb);
      if (e && slotsFor(e).length) {
        gt = toggleItem(gt, e.id);
        unlock(e.id); // you had it: it's yours
      }
      S.cos = { ...S.cos, [slot]: null };
      moved = true;
    }
    if (moved) {
      S.cos = { ...S.cos, gt };
      save('cos');
    }
  }
  avatar = new Gorilla(scene, { color: rgb9ToHex(S.color), local: true });
  avatar.setFirstPerson(true);
  // GT's mod stick: its buzzes in your controllers, and the players it can bonk (everyone else's head)
  avatar.onHaptic = haptic;
  const bonkHeads = [];
  avatar.bonkBodies = () => {
    let n = 0;
    for (const e of game.ents.values()) if (e.id !== game.selfId && e.st) (bonkHeads[n++] ||= new THREE.Vector3()).set(e.st[0], e.st[1], e.st[2]);
    bonkHeads.length = n;
    return bonkHeads;
  };
  avatar.setCosmetics(S.cos);
  await detectGT();
  await loadMap();
  game.becomeHost(true); // offline in the stump until you walk out
  if (SIM) {
    avatar.setVisible(false); // the spectator has no body
    const { startSim } = await import('./sim.js');
    sim = startSim({
      scene, camera, renderer, game, ui, S, sky, sun, hemi, applySky, zoneCheck, unlockDev, termApi, BOT_AREAS,
      get map() { return map; },
      get terminal() { return terminal; },
      get wardrobe() { return wardrobe; },
      get mods() { return mods; },
  get soundPosts() { return soundPosts; },
  get cityWardrobes() { return cityWardrobes; },
      get modeSel() { return modeSel; },
      get shop() { return shop; },
      get boards() { return boards; },
      get secret() { return secret; },
      get booth() { return booth; },
    });
    window.__monke.sim = sim;
    window.__monke.loop = loop; // dev tools: step frames by hand when the window isn't on screen (no animation frames)
    renderer.setAnimationLoop(loop);
    return;
  }
  renderer.setAnimationLoop(loop);
  if (!navigator.xr) ui.setVR(false);
  else navigator.xr.isSessionSupported('immersive-vr').then((ok) => ui.setVR(ok)).catch(() => ui.setVR(false));
})();

// keep a copy of the game on the device so it runs without the PC (see sw.js)
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((e) => console.warn('offline cache unavailable', e));

// Live updates when it's played off the PC (server.js on localhost - the Quest over USB too): the page asks the server
// every 2 s when the game's files last changed and reloads itself when they do - the open tab keeps up, no new pages.
// In VR it waits till you leave VR or take the headset off (a reload ends the VR session), and says so. If the PC
// can't be reached (the Quest's USB link drops when it sleeps) the page is the offline copy - possibly an old one - so
// it reloads as soon as the PC answers again.
if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  let seen = null, pending = false, missed = 0;
  const apply = () => pending && location.reload();
  setInterval(async () => {
    const v = await fetch('/__version', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    if (!v) {
      if (++missed === 3) ui.toast?.("Can't reach the PC - playing the saved copy");
      return;
    }
    if (pending) return;
    if (seen === null && missed) seen = 'offline copy'; // loaded while the PC was away: take the PC's version now
    else if (seen === null) seen = v;
    missed = 0;
    if (v !== seen) {
      pending = true;
      if (renderer.xr.isPresenting) ui.toast?.('Game updated - it loads when you leave VR or take the headset off');
      else location.reload();
    }
  }, 2000);
  renderer.xr.addEventListener('sessionend', apply);
  document.addEventListener('visibilitychange', () => document.hidden && apply());
}

// debug handle for the console
window.__monke = {
  THREE, game, net, mover, loco, scene, camera, renderer, HandLocomotion, respawn, stumpCheck,
  get avatar() { return avatar; },
  get map() { return map; },
  get terminal() { return terminal; },
  get wardrobe() { return wardrobe; },
  get modeSel() { return modeSel; },
  get mirrors() { return mirrors; },
  get mods() { return mods; },
  get soundPosts() { return soundPosts; },
  get cityWardrobes() { return cityWardrobes; },
  get shop() { return shop; },
  get boards() { return boards; },
  unlockDev,
  get secret() { return secret; },
  S,
  get insideStump() { return insideStump; },
  camMod,
  zoneCheck,
  get zone() { return { zone, roomZone, roomKind }; },
};

// the owner never runs out of Shiny Rocks
setInterval(() => { if (me.tier === 'owner') OWNER_SHOP.rocks = 999999999; }, 1000);
setupVoice(() => (net.online ? net.code : null));

// a gift or tier arriving from the owner
game.onGift = (g) => {
  if (g.id !== me.uid || S.gifts.some((x) => x.at === g.at && x.item === g.item)) return;
  S.gifts = [...S.gifts, g].slice(-300);
  store.set('gifts', S.gifts);
  applyGifts(true);
};
// the owner hands everything out again now and then, for players who weren't in the lobby before
setInterval(() => { if (me.tier === 'owner' && net.online) for (const g of givenStore) game.deliverGift(g); }, 10000);
// staff get their rank's badge and stick put on once when the rank arrives; the owner has everything unlocked
setInterval(() => {
  if (!map || !GT_ITEMS.ready) return;
  if (me.tier === 'mod') { setUnlockAll(true); }
  if ((me.tier === 'owner' || me.tier === 'dev') && !S.unlockAll) { S.unlockAll = true; save('unlockAll'); setUnlockAll(true); refreshWardrobes(); }
  if (!me.tier || store.get('kitTier', '') === me.tier) return;
  store.set('kitTier', me.tier);
  cosApi.set('badge', `${me.tier}badge`);
  cosApi.set('hold', me.tier === 'owner' ? 'modstick' : 'forestguidestick');
}, 2000);

// the owner repeats every ban and unban to whoever hosts the lobby they're in (there's no mailbox to keep them)
setInterval(() => { if (me.tier === 'owner' && net.online) for (const r of S.bans.slice(0, 100)) game.applyBan(r, true); }, 8000);
// a banned player may try to join (that's how an unban reaches them) but never hosts a lobby
setInterval(() => { if (net.role === 'host' && S.ban && S.ban.until > Date.now()) { net.leave(); ui.toast?.('YOU ARE BANNED'); } }, 1000);
