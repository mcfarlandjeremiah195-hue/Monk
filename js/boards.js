import * as THREE from 'three';
import { FONT, hexToCss, rgb9ToHex, roundRect, inBox, playerId, cleanId } from './util.js';
import { MODES, MODE_LABEL, REPORT_REASONS } from './game.js';
import { audio } from './audio.js';
import { timeLeft, banSpan } from './ident.js';

const MONO = '"Consolas", "Courier New", monospace';
const P = new THREE.Vector3();

// A canvas texture laid flat on one of the map's screens.
export class ScreenBoard {
  constructor(scene, plane, pxW = 1024) {
    this.plane = plane;
    const aspect = plane.w / plane.h;
    this.canvas = document.createElement('canvas');
    this.canvas.width = pxW;
    this.canvas.height = Math.round(pxW / aspect);
    this.ctx = this.canvas.getContext('2d');
    this.tex = new THREE.CanvasTexture(this.canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(plane.w, plane.h), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false }));
    const m = new THREE.Matrix4().makeBasis(plane.right, plane.up, plane.normal);
    this.mesh.quaternion.setFromRotationMatrix(m);
    this.mesh.position.copy(plane.center).addScaledVector(plane.normal, 0.004);
    (plane.parentOf?.() || scene).add(this.mesh); // (a real GT map's board shows and hides with its zone)
  }
  get W() {
    return this.canvas.width;
  }
  get H() {
    return this.canvas.height;
  }
  flush() {
    this.tex.needsUpdate = true;
  }
  dispose() {
    this.mesh.parent?.remove(this.mesh);
    this.tex.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

const MENU = ['ROOM', 'NAME', 'COLOR', 'TURN', 'GAME', 'ID', 'HELP'];
const STAFF = new Set(['OWNER', 'DEV', 'MOD']); // the staff section's name is your tier's
const ID_ROWS = 4; // players per page on the ID page
const BAN_ROWS = 2; // bans per page on DEV > BANNED PLAYERS
const GIFT_ROWS = 5; // items per page on OWNER TOOLS > GIFT
// OWNER TOOLS > WORLD CHANGERS: each one's settings, in the order a press goes through them (null / 1: normal)
const WORLD = {
  time: [[null, 'LIVE'], [0, 'NIGHT'], [1, 'SUNRISE'], [3, '10 AM'], [4, 'NOON'], [5, '3 PM'], [6, 'SUNSET']],
  rain: [[null, 'LIVE'], [1, 'RAIN'], [0, 'CLEAR']],
  grav: [[null, 'NORMAL'], [0.35, 'LOW'], [0.16, 'MOON'], [2, 'HEAVY']],
  speed: [[null, 'NORMAL'], [2, 'FAST'], [3, 'SUPER']],
  size: [[null, 'NORMAL'], [0.5, 'TINY'], [2, 'BIG'], [3, 'GIANT']],
  fog: [[null, 'OFF'], [1, 'ON']],
  ice: [[null, 'OFF'], [1, 'ON']],
  freeze: [[null, 'OFF'], [1, 'ON']],
};
const WORLD_ROWS = [['time', 'TIME OF DAY'], ['rain', 'WEATHER'], ['grav', 'GRAVITY'], ['speed', 'SPEED'], ['size', 'EVERYONE\'S SIZE'], ['fog', 'THICK FOG'], ['ice', 'ICE WORLD'], ['freeze', 'FREEZE EVERYONE']];
const worldAt = (k, v) => Math.max(0, WORLD[k].findIndex(([x]) => x === (v ?? null)));

function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'JUST NOW';
  if (s < 3600) return Math.floor(s / 60) + 'M AGO';
  if (s < 86400) return Math.floor(s / 3600) + 'H AGO';
  return Math.floor(s / 86400) + 'D AGO';
}

// The tree-room computer: real keys on the map's keyboard, text on the monitor.
export class Terminal {
  constructor(scene, map, api) {
    this.api = api;
    this.keys = map.terminal.keys || [];
    this.board = map.terminal.screen ? new ScreenBoard(scene, map.terminal.screen, 1024) : null;
    this.menu = 0;
    this.roomBuf = '';
    this.nameBuf = api.getName();
    this.channel = 0;
    this.inside = [null, null];
    this.cool = 0;
    this.dirty = true;
    this.msg = '';
    this.msgT = 0;
    this.blink = 0;
    for (const k of this.keys) {
      k.box = k.box.clone();
      k.hit = k.box.clone().expandByScalar(0.012);
      k.rest = k.objs.map((o) => o.position.clone());
      k.down = 0;
    }
    if (this.board) this.draw();
  }
  dispose() {
    this.board?.dispose();
  }

  flash(s) {
    this.msg = s;
    this.msgT = 3;
    this.dirty = true;
  }

  menuItems() {
    // your staff section, named after your tier (OWNER / DEV / MOD)
    const t = this.api.tier?.() || (this.api.isDev() ? 'dev' : '');
    if (t === 'owner') return [...MENU, 'OWNER', 'DEV', 'MOD']; // the owner sees every staff page
    return t ? [...MENU, t.toUpperCase()] : MENU;
  }

  press(name) {
    const k = this.keys.find((x) => x.name === name);
    if (k) k.down = 0.14;
    audio.key();
    const api = this.api;
    if (api.ban?.()) return; // (banned: the screen only shows the ban)
    const items = this.menuItems();
    if (this.menu >= items.length) this.menu = 0;
    const item = items[this.menu];
    const digit = name.startsWith('_') ? +name.slice(1) : null;
    const letter = name.length === 1 ? name.toUpperCase() : digit != null ? String(digit) : null;
    this.dirty = true;
    if (name === 'up') return (this.menu = (this.menu + items.length - 1) % items.length);
    if (name === 'down') return (this.menu = (this.menu + 1) % items.length);
    if (STAFF.has(item)) return this.devPress(name, digit);
    if (item === 'ROOM') {
      if (letter && this.roomBuf.length < 10) this.roomBuf += letter;
      else if (name === 'delete') this.roomBuf = this.roomBuf.slice(0, -1);
      else if (name === 'enter' && this.roomBuf) {
        api.join(this.roomBuf);
        this.flash('JOINING ' + this.roomBuf + '...');
      } else if (name === 'option_1') {
        api.leave();
        this.flash('DISCONNECTED');
      }
    } else if (item === 'NAME') {
      if (letter && this.nameBuf.length < 12) this.nameBuf += letter;
      else if (name === 'delete') this.nameBuf = this.nameBuf.slice(0, -1);
      else if (name === 'enter' && this.nameBuf) {
        api.setName(this.nameBuf);
        this.flash('NAME SAVED');
      }
    } else if (item === 'COLOR') {
      if (name.startsWith('option_')) this.channel = +name.slice(7) - 1;
      else if (digit != null) {
        const c = api.getColor().slice();
        c[this.channel] = digit;
        api.setColor(c);
      }
    } else if (item === 'TURN') {
      const t = api.getTurn();
      if (name === 'option_1') api.setTurn({ ...t, mode: 'snap' });
      else if (name === 'option_2') api.setTurn({ ...t, mode: 'smooth' });
      else if (name === 'option_3') api.setTurn({ ...t, mode: 'none' });
      else if (digit != null) api.setTurn({ ...t, speed: digit });
    } else if (item === 'GAME') {
      if (!api.isHost()) return this.flash('ONLY THE HOST CAN CHANGE THE GAME');
      // OPTION 1 / 2 / 3: CASUAL / INFECTION / BOTS, straight away; 0-9: how many bots
      const pick = name.startsWith('option_') ? MODES[+name.slice(7) - 1] : null;
      if (pick) {
        api.setMode(pick);
        this.flash(MODE_LABEL[pick] + ' STARTED');
      } else if (digit != null) {
        api.setBots(digit);
        if (api.mode() !== 'bots') this.flash('BOTS ONLY PLAY IN BOTS MODE');
      }
    } else if (item === 'ID') {
      const pages = Math.max(1, Math.ceil(this.others().length / ID_ROWS));
      if (name === 'option_1') this.idPage = ((this.idPage || 0) + pages - 1) % pages;
      else if (name === 'option_2') this.idPage = ((this.idPage || 0) + 1) % pages;
    }
  }
  // everyone else in the room, for the ID page
  others() {
    return this.api.players().filter((p) => !p.me);
  }

  // ---------------------------------------------------------------- DEV
  devPress(name, digit) {
    const dev = this.api.dev;
    const view = this.devView || 'main';
    if (view === 'main' && this.api.tier?.() === 'mod') {
      // MOD: reports, muting, back to the stump
      if (digit === 1) {
        this.devView = 'reports';
        this.repPage = 0;
      } else if (digit === 2) {
        this.devView = 'players';
        this.sel = 0;
      } else if (digit === 3) {
        dev.tpStump();
        this.flash('BACK IN THE STUMP');
      }
    } else if (view === 'main') {
      if (digit === 1) {
        this.devView = 'reports';
        this.repPage = 0;
      } else if (digit === 2) {
        dev.setUnlockAll(!dev.unlockAll());
        const own = this.api.tier?.() === 'owner';
        this.flash(dev.unlockAll() ? (own ? 'EVERY COSMETIC UNLOCKED' : 'ALL NORMAL COSMETICS UNLOCKED') : 'UNLOCK ALL OFF');
      } else if (digit === 3) {
        dev.setLowGravity(!dev.lowGravity());
        this.flash(dev.lowGravity() ? 'LOW GRAVITY ON' : 'LOW GRAVITY OFF');
      } else if (digit === 4) this.flash(dev.newRound() ? 'NEW ROUND STARTED' : 'ONLY THE HOST CAN DO THAT');
      else if (digit === 5) this.flash(dev.toggleLava() ? 'LAVA SWITCHED' : 'HOST ONLY (NOT IN CASUAL)');
      else if (digit === 6) {
        this.devView = 'players';
        this.sel = 0;
      } else if (digit === 7) {
        dev.tpStump();
        this.flash('BACK IN THE STUMP');
      } else if ((digit === 8 || digit === 9) && this.api.tier?.() !== 'owner') {
        this.flash('ONLY THE OWNER CAN BAN');
      } else if (digit === 8) {
        this.devView = 'ban';
        this.banBuf = '';
      } else if (digit === 9) {
        this.devView = 'banned';
        this.banPage = this.banSel = 0;
      } else if (digit === 0 && this.api.tier?.() === 'owner') this.devView = 'tools';
    } else if (view === 'tools') {
      // OWNER TOOLS
      if (digit === 1) {
        this.devView = 'gift';
        this.giftStage = 'id';
        this.giftBuf = '';
      } else if (digit === 2) {
        this.devView = 'tier';
        this.tierBuf = '';
      } else if (digit === 3) this.devView = 'world';
      else if (digit === 4) this.flash(this.api.owner.bring());
      else if (digit === 5) {
        this.devView = 'goto';
        this.sel = 0;
      } else if (digit === 6) {
        this.devView = 'ann';
        this.annBuf = '';
      } else if (name === 'delete') this.devView = 'main';
    } else if (view === 'goto') {
      const ps = this.others();
      if (digit != null && digit >= 1 && digit <= ps.length) this.flash(this.api.owner.goTo(ps[digit - 1].id));
      else if (name === 'delete') this.devView = 'tools';
    } else if (view === 'ann') {
      // letters and numbers, OPTION 1 a space; ENTER sends it to everyone in the room
      const ch = name.length === 1 ? name.toUpperCase() : digit != null ? String(digit) : name === 'option_1' ? ' ' : '';
      if (ch && this.annBuf.length < 40) this.annBuf += ch;
      else if (name === 'delete') {
        if (this.annBuf) this.annBuf = this.annBuf.slice(0, -1);
        else this.devView = 'tools';
      } else if (name === 'enter' && this.annBuf.trim()) {
        this.flash(this.api.owner.announce(this.annBuf));
        this.annBuf = '';
      }
    } else if (view === 'world') {
      // 1-8: the next setting of that one, for everyone in the room; 9: all back to normal
      const ow = this.api.owner, w = ow.world();
      if (digit >= 1 && digit <= WORLD_ROWS.length) {
        const [k, label] = WORLD_ROWS[digit - 1], opts = WORLD[k], next = opts[(worldAt(k, w[k]) + 1) % opts.length];
        ow.setWorld({ [k]: next[0] });
        this.flash(`${label}: ${next[1]}`);
      } else if (digit === 9) {
        ow.setWorld(null);
        this.flash('THE WORLD IS BACK TO NORMAL');
      } else if (name === 'delete') this.devView = 'tools';
    } else if (view === 'gift') {
      // type an ID, then find the item by name (letters) and give it
      const own = this.api.owner;
      const letter = name.length === 1 ? name.toUpperCase() : '';
      if (this.giftStage !== 'item') {
        const ch = letter || (digit != null ? String(digit) : '');
        if (ch && cleanId(ch) && this.giftBuf.length < 8) this.giftBuf += ch;
        else if (ch) this.flash('IDS HAVE NO 0, 1, I, L OR O');
        else if (name === 'delete') {
          if (this.giftBuf) this.giftBuf = this.giftBuf.slice(0, -1);
          else this.devView = 'tools';
        } else if (name === 'enter') {
          if (this.giftBuf.length !== 8) return this.flash('AN ID IS 8 CHARACTERS');
          this.giftStage = 'item';
          this.giftQ = '';
          this.giftPage = this.giftSel = 0;
        }
      } else {
        const list = own.search(this.giftQ), pages = Math.max(1, Math.ceil(list.length / GIFT_ROWS));
        if (letter && this.giftQ.length < 20) {
          this.giftQ += letter;
          this.giftPage = this.giftSel = 0;
        } else if (digit === 0) own.gift(this.giftBuf, 'none').then((x) => this.flash(x.msg));
        else if (digit != null && digit <= GIFT_ROWS) this.giftSel = digit - 1;
        else if (name === 'option_1') this.giftPage = (this.giftPage + pages - 1) % pages;
        else if (name === 'option_2') this.giftPage = (this.giftPage + 1) % pages;
        else if (name === 'option_3') own.gift(this.giftBuf, 'all').then((x) => this.flash(x.msg));
        else if (name === 'enter') {
          const it = list[this.giftPage * GIFT_ROWS + this.giftSel];
          if (!it) return this.flash('NOTHING PICKED');
          own.gift(this.giftBuf, it.id).then((x) => this.flash(x.msg));
        } else if (name === 'delete') {
          if (this.giftQ) {
            this.giftQ = this.giftQ.slice(0, -1);
            this.giftPage = this.giftSel = 0;
          } else this.giftStage = 'id';
        }
      }
    } else if (view === 'tier') {
      const ch = name.length === 1 ? name.toUpperCase() : digit != null ? String(digit) : '';
      if (ch && cleanId(ch) && this.tierBuf.length < 8) this.tierBuf += ch;
      else if (ch) this.flash('IDS HAVE NO 0, 1, I, L OR O');
      else if (name === 'delete') {
        if (this.tierBuf) this.tierBuf = this.tierBuf.slice(0, -1);
        else this.devView = 'tools';
      } else if (name.startsWith('option_')) {
        if (this.tierBuf.length !== 8) return this.flash('TYPE AN ID FIRST');
        const t = ['dev', 'mod', 'none'][+name.slice(7) - 1];
        this.api.owner.gift(this.tierBuf, 'tier:' + t).then((x) => this.flash(x.msg));
      }
    } else if (view === 'reports') {
      const pages = Math.max(1, Math.ceil(dev.reports().length / 3));
      if (name === 'option_1') this.repPage = (this.repPage + pages - 1) % pages;
      else if (name === 'option_2') this.repPage = (this.repPage + 1) % pages;
      else if (name === 'option_3') {
        if (this.confirmClear) {
          dev.clearReports();
          this.confirmClear = false;
          this.repPage = 0;
          this.flash('REPORTS CLEARED');
        } else {
          this.confirmClear = true;
          this.flash('OPTION 3 AGAIN TO CLEAR ALL');
        }
        return;
      } else if (name === 'delete') this.devView = 'main';
      this.confirmClear = false;
    } else if (view === 'ban') {
      const letter = name.length === 1 ? name.toUpperCase() : digit != null ? String(digit) : '';
      if (cleanId(letter) && this.banBuf.length < 8) this.banBuf += letter;
      else if (letter) this.flash('IDS HAVE NO 0, 1, I, L OR O');
      else if (name === 'delete') {
        if (this.banBuf) this.banBuf = this.banBuf.slice(0, -1);
        else this.devView = 'main';
      } else if (name === 'enter') {
        if (this.banBuf.length !== 8) return this.flash('AN ID IS 8 CHARACTERS');
        const id = this.banBuf;
        this.banBuf = '';
        dev.ban(id).then((x) => this.flash(x.msg));
      } else if (name === 'option_1') {
        if (!dev.bans().some((b) => b.id === this.banBuf)) return this.flash('TYPE A BANNED ID TO UNBAN IT');
        const id = this.banBuf;
        this.banBuf = '';
        dev.unban(id).then((ok) => this.flash(ok ? 'UNBANNED ' + id : 'COULD NOT UNBAN ' + id));
      }
    } else if (view === 'banned') {
      // every banned player: pick one, unban them (their game goes back to normal within seconds)
      const list = dev.bans(), pages = Math.max(1, Math.ceil(list.length / BAN_ROWS));
      this.banPage = Math.min(this.banPage, pages - 1);
      if (digit != null && digit >= 1 && digit <= BAN_ROWS) this.banSel = digit - 1;
      else if (name === 'option_1') {
        const b = list[this.banPage * BAN_ROWS + this.banSel];
        if (!b) return this.flash('NOBODY TO UNBAN');
        dev.unban(b.id).then((ok) => this.flash(ok ? 'UNBANNED ' + (b.name || b.id) : 'COULD NOT UNBAN ' + b.id));
      } else if (name === 'option_2') this.banPage = (this.banPage + pages - 1) % pages;
      else if (name === 'option_3') this.banPage = (this.banPage + 1) % pages;
      else if (name === 'delete') this.devView = 'main';
    } else if (view === 'players') {
      const ps = dev.players();
      if (digit != null && digit >= 1 && digit <= ps.length) this.sel = digit - 1;
      else if (name === 'option_1') {
        const p = ps[this.sel];
        if (!p) return;
        if (p.me) this.flash("YOU CAN'T KICK YOURSELF");
        else if (p.bot) this.flash('BOTS: USE GAME > 0-9');
        else if (this.api.tier?.() !== 'owner') this.flash('ONLY THE OWNER CAN KICK');
        else this.flash(dev.kick(p.id) ? 'KICKED ' + p.name : 'COULD NOT KICK ' + p.name);
      } else if (name === 'option_2') {
        const p = ps[this.sel];
        if (p && !p.me) this.flash((dev.toggleMute(p.uid) ? 'MUTED ' : 'UNMUTED ') + p.name);
      } else if (name === 'option_3') {
        const p = ps[this.sel];
        if (!p || p.me || p.bot) return this.flash('PICK A PLAYER TO BAN');
        if (this.api.tier?.() !== 'owner') return this.flash('ONLY THE OWNER CAN BAN');
        dev.ban(p.uid, p.name).then((x) => this.flash(x.msg));
      } else if (name === 'delete') this.devView = 'main';
    }
  }

  drawDev(line, g, s, x, yRef) {
    const dev = this.api.dev;
    const view = this.devView || 'main';
    const on = (b) => (b ? 'ON' : 'OFF');
    if (view === 'main' && this.api.tier?.() === 'mod') {
      line(`1 VIEW REPORTS (${dev.reports().length})`, '#ffe9a8');
      line('2 PLAYERS: MUTE');
      line('3 TELEPORT TO STUMP');
      line('YOUR REPORTS ARE HIGH PRIORITY', '#7dffb6');
    } else if (view === 'main') {
      line(`1 VIEW REPORTS (${dev.reports().length})`, '#ffe9a8');
      line(`2 ${this.api.tier?.() === 'owner' ? 'EVERY COSMETIC' : 'UNLOCK ALL COSMETICS'}: ${on(dev.unlockAll())}`);
      line(`3 LOW GRAVITY: ${on(dev.lowGravity())}`);
      line('4 NEW ROUND (HOST)');
      line('5 MAKE ME LAVA / NOT (HOST)');
      const owner = this.api.tier?.() === 'owner';
      line(owner ? '6 PLAYERS: KICK / BAN / MUTE' : '6 PLAYERS: MUTE');
      line('7 TELEPORT TO STUMP');
      if (owner) {
        line('8 BAN BY ID');
        line(`9 BANNED PLAYERS (${dev.bans().length})`);
        line('0 OWNER TOOLS: GIFTS, TIERS', '#ffb347');
      }
    } else if (view === 'tools') {
      line('OWNER TOOLS', '#ffb347');
      line('1 GIFT A COSMETIC TO AN ID');
      line('2 GIVE A TIER TO AN ID (DEV / MOD)');
      line('3 WORLD CHANGERS (EVERYONE SEES THEM)');
      line('4 BRING EVERYONE TO ME');
      line('5 GO TO A PLAYER');
      line('6 ANNOUNCE TO THE ROOM');
      line('DEL: BACK', '#7dffb6');
    } else if (view === 'goto') {
      const ps = this.others();
      line('GO TO WHO?', '#ffb347');
      if (!ps.length) line('NOBODY ELSE IS HERE', '#7dffb6');
      ps.slice(0, 8).forEach((p, i) => line(`${i + 1} ${p.name.padEnd(12)} ${p.bot ? 'BOT' : playerId(p.uid) || ''}`));
      line('1-8: GO   DEL: BACK', '#7dffb6');
    } else if (view === 'ann') {
      line('ANNOUNCE TO THE ROOM:', '#ffb347');
      line(`${this.annBuf}${this.cursor ? '_' : ' '}`, '#ffe9a8');
      line('EVERYONE SEES IT IN FRONT OF THEM', '#7dffb6');
      line('OPTION 1: SPACE   ENTER: SEND', '#7dffb6');
      line('DEL: ERASE / BACK', '#7dffb6');
    } else if (view === 'world') {
      const w = this.api.owner.world();
      WORLD_ROWS.forEach(([k, label], i) => {
        const v = WORLD[k][worldAt(k, w[k])];
        line(`${i + 1} ${label}: ${v[1]}`, v[0] == null ? '#c9ffe0' : '#ffb347');
      });
      line('9 RESET THE WORLD', '#ffe9a8');
      line('EVERYONE IN THE ROOM SEES IT   DEL: BACK', '#7dffb6');
    } else if (view === 'gift') {
      const cur = this.cursor ? '_' : ' ';
      if (this.giftStage !== 'item') {
        line(`GIFT TO ID: ${this.giftBuf}${cur}`, '#ffe9a8');
        line('TYPE THEIR ID, THEN ENTER', '#7dffb6');
        line('THEY GET IT WITHIN 10 SECONDS,', '#7dffb6');
        line('WHEREVER THEY ARE', '#7dffb6');
        line('DEL: ERASE / BACK', '#7dffb6');
      } else {
        const list = this.api.owner.search(this.giftQ), pages = Math.max(1, Math.ceil(list.length / GIFT_ROWS)), page = Math.min(this.giftPage || 0, pages - 1);
        line(`GIFT TO ${this.giftBuf}  SEARCH: ${this.giftQ}${cur}`, '#ffe9a8');
        line(`${list.length} ITEMS   PAGE ${page + 1}/${pages}`, '#7dffb6');
        list.slice(page * GIFT_ROWS, page * GIFT_ROWS + GIFT_ROWS).forEach((it, i) => {
          const sel = i === (this.giftSel || 0);
          line(`${sel ? '>' : ' '}${i + 1} ${it.name.slice(0, 36)}`, sel ? '#ffe9a8' : '#c9ffe0');
        });
        yRef.y = Math.max(yRef.y, 86 * s + (2 + GIFT_ROWS) * 44 * s);
        line('ENTER GIFT  OPT3 EVERY COSMETIC  0 TAKE BACK', '#7dffb6');
        line('A-Z SEARCH  1-5 PICK  OPT1/2 PAGE  DEL BACK', '#7dffb6');
      }
    } else if (view === 'tier') {
      const cur = this.cursor ? '_' : ' ';
      line(`GIVE TIER TO ID: ${this.tierBuf}${cur}`, '#ffe9a8');
      line('OPT1: DEV   OPT2: MOD   OPT3: NO TIER', '#7dffb6');
      const given = this.api.owner.given().filter((x) => x.tier);
      line(given.length ? 'TIERS YOU GAVE:' : 'NO TIERS GIVEN YET', '#7dffb6');
      for (const x of given.slice(0, 5)) line(` ${x.id}  ${x.tier.toUpperCase()}`);
      line('DEL: ERASE / BACK', '#7dffb6');
    } else if (view === 'reports') {
      const reps = dev.reports();
      const pages = Math.max(1, Math.ceil(reps.length / 3));
      line(`REPORTS: ${reps.length}   PAGE ${this.repPage + 1}/${pages}`, '#ffe9a8');
      if (!reps.length) line('NO REPORTS YET', '#7dffb6');
      // a dev's report red, a mod's yellow
      for (const r of reps.slice(this.repPage * 3, this.repPage * 3 + 3)) {
        const c = r.tier === 'dev' ? '#ff5b5b' : r.tier === 'mod' ? '#ffe14d' : null;
        const tag = r.tier === 'dev' || r.tier === 'mod' ? `[${r.tier.toUpperCase()}] ` : '';
        line(`${tag}${r.target} ${playerId(r.targetId) || '?'} - ${r.reason}`, c || '#c9ffe0');
        line(`  BY ${r.reporter} ${r.room} ${ago(r.at)}`, c || '#7dffb6');
      }
      yRef.y = Math.max(yRef.y, 86 * s + 7 * 46 * s);
      line('OPT 1/2: PAGE  OPT 3: CLEAR  DEL: BACK', '#7dffb6');
    } else if (view === 'players') {
      const ps = dev.players();
      for (let i = 0; i < ps.length && i < 8; i++) {
        const p = ps[i];
        const tags = [p.me && 'YOU', p.bot && 'BOT', p.muted && 'MUTED'].filter(Boolean).join(' ');
        line(`${i === this.sel ? '>' : ' '}${i + 1} ${p.name.padEnd(12)} ${playerId(p.uid)} ${tags}`, i === this.sel ? '#ffe9a8' : '#c9ffe0');
      }
      line(this.api.tier?.() === 'owner' ? '0-9 PICK  OPT1 KICK  OPT2 MUTE  OPT3 BAN' : '0-9 PICK  OPT2 MUTE  DEL BACK', '#7dffb6');
    } else if (view === 'ban') {
      const bans = dev.bans();
      line(`BAN ID: ${this.banBuf}${this.cursor ? '_' : ' '}`, '#ffe9a8');
      line('ENTER: BAN   OPT 1: UNBAN THIS ID', '#7dffb6');
      line('1 HOUR, THEN 1 DAY, 2 DAYS, 3 DAYS...', '#7dffb6');
      line(`EVERY BANNED PLAYER: DEV 9 (${bans.length})`, '#7dffb6');
      line('DEL: ERASE / BACK', '#7dffb6');
    } else if (view === 'banned') {
      const list = dev.bans(), pages = Math.max(1, Math.ceil(list.length / BAN_ROWS)), page = Math.min(this.banPage || 0, pages - 1);
      line(`BANNED PLAYERS: ${list.length}   PAGE ${page + 1}/${pages}`, '#ffe9a8');
      if (!list.length) line('NOBODY IS BANNED', '#7dffb6');
      list.slice(page * BAN_ROWS, page * BAN_ROWS + BAN_ROWS).forEach((b, i) => {
        const c = i === (this.banSel || 0) ? '#ffe9a8' : '#c9ffe0';
        line(`${i === (this.banSel || 0) ? '>' : ' '}${i + 1} ${(b.name || '?').padEnd(12)} ${b.id}  BAN #${b.n}`, c);
        line(`   ${banSpan(b.n)} FOR ${b.why}, ${ago(b.at)}`, c);
        line(`   TIME LEFT: ${timeLeft(b.until - Date.now())}   BY ${b.by}`, '#ff9d7a');
      });
      yRef.y = Math.max(yRef.y, 86 * s + (1 + BAN_ROWS * 3) * 44 * s);
      line('1-2 PICK  OPT1 UNBAN  OPT2/3 PAGE  DEL BACK', '#7dffb6');
    }
  }

  // fingers: array of world points (VR fingertips), index = hand
  poke(fingers) {
    for (let h = 0; h < fingers.length; h++) {
      const p = fingers[h];
      let hit = null, best = Infinity;
      if (p) {
        for (const k of this.keys) {
          if (!(k.obb ? inBox(k.obb, p) : k.hit.containsPoint(p))) continue;
          const d = k.center.distanceToSquared(p);
          if (d < best) {
            best = d;
            hit = k;
          }
        }
      }
      if (hit && hit !== this.inside[h] && this.cool <= 0) {
        this.press(hit.name);
        this.cool = 0.12;
        this.onPress?.(h);
      }
      this.inside[h] = hit;
    }
  }
  // desktop: click with a ray
  click(ray, maxDist = 3) {
    let best = null, bd = maxDist;
    for (const k of this.keys) {
      const p = ray.intersectBox(k.box, V);
      if (p) {
        const d = p.distanceTo(ray.origin);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
    }
    if (best) this.press(best.name);
    return !!best;
  }
  hover(ray, maxDist = 3) {
    for (const k of this.keys) {
      const p = ray.intersectBox(k.box, V);
      if (p && p.distanceTo(ray.origin) < maxDist) return true;
    }
    return false;
  }

  update(dt) {
    this.cool -= dt;
    for (const k of this.keys) {
      if (k.down > 0) k.down -= dt;
      const off = k.down > 0 ? 0.004 : 0;
      k.objs.forEach((o, i) => (o.position.y = k.rest[i].y - off));
    }
    if (this.msgT > 0) {
      this.msgT -= dt;
      if (this.msgT <= 0) this.dirty = true;
    }
    this.blink += dt;
    if (this.blink > 0.5) {
      this.blink = 0;
      this.cursor = !this.cursor;
      this.dirty = true;
    }
    if (this.dirty && this.board) this.draw();
  }

  draw() {
    this.dirty = false;
    const b = this.board, g = b.ctx, W = b.W, H = b.H, api = this.api;
    const s = H / 600;
    const ban = api.ban?.();
    if (ban) return this.drawBan(ban, s);
    g.fillStyle = '#071a12';
    g.fillRect(0, 0, W, H);
    g.fillStyle = 'rgba(80,255,170,0.04)';
    for (let y = 0; y < H; y += 6 * s) g.fillRect(0, y, W, 2 * s);
    const fs = Math.round(34 * s);
    g.font = `700 ${fs}px ${MONO}`;
    g.textBaseline = 'top';
    const st = api.status();
    g.fillStyle = '#7dffb6';
    g.fillText('NOS MONKE OS', 24 * s, 18 * s);
    g.textAlign = 'right';
    g.fillText(`${st.room}  ${st.players}P`, W - 24 * s, 18 * s);
    g.textAlign = 'left';
    g.fillStyle = 'rgba(125,255,182,0.35)';
    g.fillRect(24 * s, 64 * s, W - 48 * s, 3 * s);
    // menu column
    const items = this.menuItems();
    if (this.menu >= items.length) this.menu = 0;
    items.forEach((m, i) => {
      const y = 86 * s + i * 50 * s;
      if (i === this.menu) {
        g.fillStyle = '#7dffb6';
        g.fillRect(20 * s, y - 6 * s, 200 * s, 44 * s);
        g.fillStyle = '#071a12';
      } else g.fillStyle = '#7dffb6';
      g.fillText(m, 34 * s, y);
    });
    // body
    const x = 260 * s;
    const yRef = { y: 86 * s };
    const item = items[this.menu];
    const step = (STAFF.has(item) ? 44 * s : 46 * s) * (this.menuItems().length > 8 ? 0.78 : 1);
    const line = (t, c = '#c9ffe0') => {
      g.fillStyle = c;
      g.fillText(t, x, yRef.y);
      yRef.y += step;
    };
    const cur = this.cursor ? '_' : ' ';
    g.font = `700 ${Math.round((STAFF.has(item) ? 26 : 30) * s)}px ${MONO}`;
    if (STAFF.has(item)) this.drawDev(line, g, s, x, yRef);
    if (item === 'ROOM') {
      line(`CURRENT ROOM: ${st.room}`, '#ffe9a8');
      line(`ROOM CODE: ${this.roomBuf}${cur}`);
      line('ENTER: JOIN OR CREATE ROOM', '#7dffb6');
      line('OPTION 1: DISCONNECT', '#7dffb6');
      line('LEAVE THE STUMP TO JOIN', '#7dffb6');
      line('A PUBLIC LOBBY', '#7dffb6');
    } else if (item === 'NAME') {
      line(`NAME: ${this.nameBuf}${cur}`);
      line(`CURRENT: ${api.getName()}`, '#7dffb6');
      line('TYPE, THEN PRESS ENTER', '#7dffb6');
    } else if (item === 'COLOR') {
      const c = api.getColor();
      const lbl = ['RED', 'GREEN', 'BLUE'];
      c.forEach((v, i) => {
        const y = yRef.y;
        g.fillStyle = i === this.channel ? '#ffe9a8' : '#c9ffe0';
        g.fillText(`${i === this.channel ? '>' : ' '} ${lbl[i]}: ${v}`, x, y);
        g.fillStyle = 'rgba(125,255,182,0.25)';
        g.fillRect(x + 300 * s, y + 6 * s, 270 * s, 22 * s);
        g.fillStyle = ['#ff6b6b', '#6bff8e', '#6bb5ff'][i];
        g.fillRect(x + 300 * s, y + 6 * s, (270 * s * v) / 9, 22 * s);
        yRef.y += 46 * s;
      });
      g.fillStyle = hexToCss(rgb9ToHex(c));
      roundRect(g, x, yRef.y + 4 * s, 120 * s, 70 * s, 10 * s);
      g.fill();
      yRef.y += 90 * s;
      line('OPTION 1/2/3: PICK R/G/B', '#7dffb6');
      line('0-9: SET VALUE', '#7dffb6');
    } else if (item === 'TURN') {
      const t = api.getTurn();
      line(`TURN: ${t.mode.toUpperCase()}   SPEED: ${t.speed}`);
      line('OPTION 1: SNAP', '#7dffb6');
      line('OPTION 2: SMOOTH', '#7dffb6');
      line('OPTION 3: NONE', '#7dffb6');
      line('0-9: TURN SPEED', '#7dffb6');
    } else if (item === 'GAME') {
      const mode = api.mode();
      line(`MODE: ${MODE_LABEL[mode]}`, '#ffe9a8');
      const what = { casual: 'NO TAGGERS', infection: 'TAGGED = LAVA', bots: 'INFECTION + BOTS' };
      MODES.forEach((m, i) => line(`${m === mode ? '>' : ' '}OPTION ${i + 1}: ${MODE_LABEL[m]} - ${what[m]}`, m === mode ? '#ffe9a8' : '#c9ffe0'));
      if (!api.isHost()) line('ONLY THE HOST CAN CHANGE THIS', '#ffe9a8');
      else if (mode === 'bots') line(`0-9: NUMBER OF BOTS (${api.bots()})`, '#7dffb6');
    } else if (item === 'ID') {
      // every player has their own; reports to a moderator use it
      line(`YOUR ID: ${api.myId()}${api.tier?.() ? `  (${api.tier().toUpperCase()})` : ''}`, '#ffe9a8');
      if (api.tier?.() === 'owner') {
        line('OWNER: WHOEVER YOU REPORT', '#ff9d7a');
        line('IS BANNED ON THE SPOT', '#ff9d7a');
      } else if (api.tier?.()) {
        line('YOUR REPORTS GO STRAIGHT', '#ff9d7a');
        line('TO THE OWNER', '#ff9d7a');
      } else {
        line('TELL A MODERATOR THE ID OF', '#7dffb6');
        line('ANYONE YOU NEED TO REPORT', '#7dffb6');
      }
      const os = this.others(), pages = Math.max(1, Math.ceil(os.length / ID_ROWS));
      const page = Math.min(this.idPage || 0, pages - 1);
      if (!os.length) line(st.inRoom ? 'NOBODY ELSE IN THIS ROOM' : 'NOT IN A ROOM', '#c9ffe0');
      else {
        line(`IN THIS ROOM${pages > 1 ? ` (${page + 1}/${pages})` : ''}:`, '#ffe9a8');
        for (const p of os.slice(page * ID_ROWS, page * ID_ROWS + ID_ROWS)) line(` ${p.name.padEnd(12)} ${playerId(p.uid) || 'BOT'}`);
        if (pages > 1) line('OPTION 1/2: PAGE', '#7dffb6');
      }
    } else if (item === 'HELP') {
      line('UP/DOWN: CHANGE MENU');
      line('PUSH THE GROUND AND WALLS');
      line('WITH YOUR HANDS TO MOVE.');
      line('NO BUTTONS. NO GRIP.');
      line('RIGHT STICK: TURN');
    }
    if (this.msgT > 0) {
      g.fillStyle = '#ffe9a8';
      g.fillText(this.msg, 24 * s, H - 54 * s);
    }
    b.flush();
  }
  // banned: GT's ban message is all the computer shows (GorillaComputer.GeneralFailureMessage), with the time left
  drawBan(ban, s) {
    const b = this.board, g = b.ctx, W = b.W, H = b.H;
    g.fillStyle = '#240909';
    g.fillRect(0, 0, W, H);
    g.textBaseline = 'top';
    g.textAlign = 'left';
    g.fillStyle = '#ff5050';
    g.font = `700 ${Math.round(64 * s)}px ${MONO}`;
    g.fillText('BANNED', 40 * s, 40 * s);
    g.font = `700 ${Math.round(30 * s)}px ${MONO}`;
    const lines = [
      [`YOUR ACCOUNT ${this.api.myId()} HAS BEEN BANNED.`, '#ffd9d9'],
      ['YOU WILL NOT BE ABLE TO PLAY UNTIL', '#ffd9d9'],
      ['THE BAN EXPIRES.', '#ffd9d9'],
      ['', ''],
      [`REASON: ${ban.why}`, '#ffd9d9'],
      [`TIME LEFT: ${timeLeft(ban.left)}`, '#ffffff'],
    ];
    lines.forEach(([t, c], i) => {
      g.fillStyle = c;
      g.fillText(t, 40 * s, 150 * s + i * 50 * s);
    });
    b.flush();
  }
}
const V = new THREE.Vector3();

// Wall screens: scoreboard, round info, rules.
export class Boards {
  constructor(scene, map, game, api) {
    this.scene = scene;
    this.game = game;
    this.api = api;
    this.items = [];
    const B = map.boards || {};
    if (B.scoreboard) this.items.push({ b: new ScreenBoard(scene, B.scoreboard, 1024), draw: (b) => this.drawScore(b) });
    if (B.info) this.items.push({ b: new ScreenBoard(scene, B.info, 768), draw: (b) => this.drawInfo(b) });
    if (B.forest) this.items.push({ b: new ScreenBoard(scene, B.forest, 1024), draw: (b) => this.drawScore(b) });
    if (B.rules) this.items.push({ b: new ScreenBoard(scene, B.rules, 1024), draw: (b) => this.drawRules(b), once: true });
    for (const [k, t] of [['cave', 'CAVES'], ['canyon', 'CANYON'], ['cosmetics', 'COSMETICS']]) {
      // the cosmetics tunnel leads to City once that part of the map is loaded
      const open = k === 'cosmetics' && map.city;
      if (B[k]) this.items.push({ b: new ScreenBoard(scene, B[k], 512), draw: (b) => this.drawSign(b, open ? 'CITY' : t, open ? 'THIS WAY' : 'COMING SOON'), once: true });
    }
    this.lastV = -1;
    this.t = 0;
    this.reportFor = null; // row showing the report reasons
    this.sent = new Set(); // uid + reason already reported (GT sends each reason once)
    this.inside = new Map();
    this.cool = 0;
    this.update(1); // draw straight away, don't wait for the first frame
  }
  // another leaderboard (City's, once City is in)
  addScore(plane) {
    this.items.push({ b: new ScreenBoard(this.scene, plane, 1024), draw: (b) => this.drawScore(b) });
    this.lastV = -1;
    this.update(1);
  }

  // Poke the MUTE / REPORT buttons on the leaderboards with a fingertip (like GT's leaderboard buttons).
  poke(fingers, dt = 0) {
    this.cool -= dt;
    for (const it of this.items) {
      const b = it.b;
      if (!b.hits?.length) continue;
      const pl = b.plane;
      for (let h = 0; h < fingers.length; h++) {
        const p = fingers[h];
        let hit = null;
        if (p) {
          const d = P.subVectors(p, pl.center);
          const z = d.dot(pl.normal);
          if (z > -0.03 && z < 0.045) {
            const px = (d.dot(pl.right) / pl.w + 0.5) * b.W, py = (0.5 - d.dot(pl.up) / pl.h) * b.H;
            hit = b.hits.find((r) => px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) || null;
          }
        }
        const key = it.b.mesh.uuid + h;
        const was = this.inside.get(key);
        if (hit && (!was || was.id !== hit.id) && this.cool <= 0) {
          this.cool = 0.25;
          audio.key();
          hit.act();
          this.onPress?.(h);
          this.lastV = -1; // redraw now
        }
        this.inside.set(key, hit);
      }
    }
  }
  // draw a pokeable button on a board and remember where it is
  button(b, id, x, y, w, h, label, on, act, dim = false) {
    const g = b.ctx;
    g.fillStyle = dim ? 'rgba(255,255,255,0.08)' : on ? '#e0484f' : '#d9dde3';
    roundRect(g, x, y, w, h, h * 0.22);
    g.fill();
    g.fillStyle = dim ? '#7f8a96' : on ? '#ffffff' : '#1b1f24';
    let fs = h * 0.46;
    g.font = `700 ${fs}px ${FONT}`;
    const tw = g.measureText(label).width;
    if (tw > w * 0.88) g.font = `700 ${(fs = (fs * w * 0.88) / tw)}px ${FONT}`;
    g.textAlign = 'center';
    g.fillText(label, x + w / 2, y + h / 2 + 1);
    g.textAlign = 'left';
    if (act && !dim) b.hits.push({ id, x, y, w, h, act });
  }
  dispose() {
    for (const i of this.items) i.b.dispose();
  }
  update(dt) {
    this.t += dt;
    const v = this.game.version, ban = this.api.ban?.() || null;
    // banned (or the ban just ended): every board redraws
    if (!!ban !== !!this.banned) {
      this.lastV = -1;
      for (const i of this.items) i.done = false;
    }
    this.banned = ban;
    if (v === this.lastV && this.t < 1) return;
    this.t = 0;
    this.lastV = v;
    for (const i of this.items) {
      if (i.once && i.done && !ban) continue;
      if (ban) this.drawBanned(i.b, ban);
      else i.draw(i.b);
      i.b.flush();
      i.done = true;
    }
  }
  // banned: every board and sign says so, and how long is left (GT turns all its screens to the ban message)
  drawBanned(b, ban) {
    const g = b.ctx, W = b.W, H = b.H;
    b.hits = []; // (no REPORT / MUTE buttons)
    g.fillStyle = '#240909';
    g.fillRect(0, 0, W, H);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const fit = (t, size, maxW) => {
      g.font = `700 ${Math.round(size)}px ${FONT}`;
      const w = g.measureText(t).width;
      if (w > maxW) g.font = `700 ${Math.round((size * maxW) / w)}px ${FONT}`;
    };
    const tall = H / W > 0.45; // (room for the reason too)
    g.fillStyle = '#ff5050';
    fit('BANNED', Math.min(H * (tall ? 0.24 : 0.36), W * 0.24), W * 0.9);
    g.fillText('BANNED', W / 2, H * (tall ? 0.32 : 0.36));
    g.fillStyle = '#ffffff';
    const left = 'TIME LEFT: ' + timeLeft(ban.left);
    fit(left, Math.min(H * (tall ? 0.09 : 0.16), W * 0.08), W * 0.92);
    g.fillText(left, W / 2, H * (tall ? 0.56 : 0.74));
    if (tall) {
      g.fillStyle = '#ffb3b3';
      fit('REASON: ' + ban.why, Math.min(H * 0.065, W * 0.06), W * 0.9);
      g.fillText('REASON: ' + ban.why, W / 2, H * 0.72);
    }
    g.textAlign = 'left';
  }
  bg(b) {
    const g = b.ctx;
    g.fillStyle = '#10151c';
    g.fillRect(0, 0, b.W, b.H);
    return g;
  }
  drawScore(b) {
    const g = this.bg(b), W = b.W, H = b.H;
    b.hits = [];
    const st = this.api.status();
    // GT's lines: everyone in the room, bots too, in the order they came in (yours is just one of them)
    const list = this.game.list();
    if (!st.inRoom && !list.some((p) => !p.me)) {
      // not in a room: GT's board shows only this
      this.reportFor = null;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffffff';
      g.font = `700 ${Math.round(Math.min(H * 0.075, W * 0.06))}px ${FONT}`;
      g.fillText('NOT CURRENTLY', W / 2, H * 0.45);
      g.fillText('CONNECTED TO A ROOM', W / 2, H * 0.55);
      g.textAlign = 'left';
      return;
    }
    const rows = Math.max(list.length, 5);
    // GT's heading: the room's code (a private room's stays hidden) and its game mode
    const title = `ROOM ID: ${st.inRoom && st.private ? '-PRIVATE-' : st.room}  ·  ${MODE_LABEL[this.game.mode]}`, count = `${list.length} MONKE`;
    // wide screens: title and count on one line; narrow ones (the square forest board): two lines
    let fs = Math.round(Math.min(H * 0.08, W * 0.06));
    g.font = `700 ${fs}px ${FONT}`;
    const twoLines = g.measureText(title).width + g.measureText(count).width + W * 0.1 > W;
    if (twoLines) fs = Math.round(Math.min(fs, (W * 0.94) / Math.max(1, g.measureText(title).width / fs)));
    const head = twoLines ? fs * 2.6 : H * 0.16;
    const rh = Math.min((H - head - 10) / rows, H * 0.11);
    g.textBaseline = 'middle';
    g.font = `700 ${fs}px ${FONT}`;
    g.fillStyle = '#9ff2c8';
    g.fillText(title, W * 0.03, twoLines ? fs * 0.85 : head * 0.5);
    g.fillStyle = '#ffffff';
    if (twoLines) {
      g.font = `700 ${Math.round(fs * 0.75)}px ${FONT}`;
      g.fillText(count, W * 0.03, fs * 1.95);
    } else {
      g.textAlign = 'right';
      g.fillText(count, W * 0.97, head * 0.5);
    }
    g.textAlign = 'left';
    list.forEach((p, i) => {
      const y = head + i * rh;
      g.fillStyle = i % 2 ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.07)';
      g.fillRect(W * 0.02, y + 2, W * 0.96, rh - 4);
      g.fillStyle = p.tagged ? '#ff6a1f' : hexToCss(p.color);
      roundRect(g, W * 0.035, y + rh * 0.18, rh * 0.64, rh * 0.64, rh * 0.15);
      g.fill();
      let tags = [p.me && 'YOU', p.host && 'HOST', p.bot && 'BOT', p.tagged && 'LAVA'].filter(Boolean).join('  ');
      // buttons first (on everyone else's row), then the name and tags share whatever room is left
      const bh = rh * 0.68, by = y + (rh - bh) / 2, gap = rh * 0.14;
      let right = W * 0.965;
      if (!p.me && this.reportFor === p.id) {
        // GT's report reasons, then cancel; each reason is sent once
        const opts = [...REPORT_REASONS, 'CANCEL'];
        const wTot = W * 0.64, wEach = (wTot - gap * (opts.length - 1)) / opts.length;
        opts.forEach((o, k) => {
          const bx = right - wTot + k * (wEach + gap);
          this.button(b, 'r' + p.id + o, bx, by, wEach, bh, o, false, () => {
            if (o !== 'CANCEL' && !this.sent.has(p.uid + o)) {
              this.sent.add(p.uid + o);
              this.api.report(p.id, p.uid, o);
            }
            this.reportFor = null;
          });
        });
        right -= wTot + gap * 1.5;
        tags = '';
      } else if (!p.me) {
        // every other row gets REPORT + MUTE, bots included (they stand in for players, like GT's rows); REPORT stays
        // lit once you've reported them and can still be pressed (another reason), like GT's
        const reported = this.api.reported(p.uid);
        const wr = Math.min(rh * 2.3, W * 0.2);
        right -= wr;
        this.button(b, 'rep' + p.id, right, by, wr, bh, 'REPORT', reported, () => (this.reportFor = p.id));
        right -= gap;
        const muted = this.api.isMuted(p.uid);
        const w = Math.min(rh * 2.0, W * 0.17);
        right -= w;
        this.button(b, 'mute' + p.id, right, by, w, bh, muted ? 'MUTED' : 'MUTE', muted, () => this.api.toggleMute(p.uid));
        right -= gap * 1.5;
      }
      const nx = W * 0.035 + rh * 0.9, room = right - nx, sep = tags ? rh * 0.3 : 0;
      let nf = rh * 0.5, tf = rh * 0.36;
      g.font = `700 ${nf}px ${FONT}`;
      const nw = g.measureText(p.name).width;
      g.font = `600 ${tf}px ${FONT}`;
      const tw = tags ? g.measureText(tags).width : 0;
      if (nw + sep + tw > room) {
        const k = Math.max(0.62, room / (nw + sep + tw));
        nf *= k;
        tf *= k;
      }
      g.font = `600 ${tf}px ${FONT}`;
      const tagW = tags ? g.measureText(tags).width + sep : 0;
      g.font = `700 ${nf}px ${FONT}`;
      let name = p.name;
      if (g.measureText(name).width > room - tagW) {
        while (name.length > 1 && g.measureText(name + '…').width > room - tagW) name = name.slice(0, -1);
        name += '…';
      }
      g.fillStyle = p.tagged ? '#ffb07a' : '#ffffff';
      g.fillText(name, nx, y + rh / 2);
      g.textAlign = 'right';
      g.fillStyle = '#8ea4b8';
      g.font = `600 ${tf}px ${FONT}`;
      if (tags) g.fillText(tags, right, y + rh / 2);
      g.textAlign = 'left';
    });
  }
  drawInfo(b) {
    const g = this.bg(b), W = b.W, H = b.H, game = this.game;
    const n = game.list().length, t = game.list().filter((p) => p.tagged).length;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.fillStyle = '#9ff2c8';
    g.font = `700 ${Math.round(H * 0.22)}px ${FONT}`;
    g.fillText('FOREST', W / 2, H * 0.22);
    g.fillStyle = '#ffffff';
    g.font = `600 ${Math.round(H * 0.15)}px ${FONT}`;
    const phase = game.phase === 'wait' ? 'WAITING FOR MONKE' : game.phase === 'end' ? 'NEW ROUND SOON' : game.mode === 'casual' ? 'JUST VIBING' : `LAVA ${t} / ${n}`;
    g.fillText(MODE_LABEL[game.mode], W / 2, H * 0.52);
    g.fillStyle = game.phase === 'play' && game.mode !== 'casual' ? '#ffb07a' : '#c8d6e2';
    g.fillText(phase, W / 2, H * 0.78);
    g.textAlign = 'left';
  }
  drawRules(b) {
    const g = this.bg(b), W = b.W, H = b.H;
    const lines = [
      ['NOS MONKE', '#9ff2c8', 0.11],
      ['A Gorilla Tag fan game. Arms only!', '#ffffff', 0.062],
      ['Push the ground and walls with your', '#c8d6e2', 0.055],
      ['hands to move. No grip - push off.', '#c8d6e2', 0.055],
      ['Leave the stump to join a lobby.', '#c8d6e2', 0.055],
      ['The computer: room codes, name,', '#c8d6e2', 0.055],
      ['colour, turning and game mode.', '#c8d6e2', 0.055],
      ['INFECTION: lava monke tag you = you\'re', '#ffb07a', 0.055],
      ['   lava too. Last monke standing wins.', '#ffb07a', 0.055],
      ['Be nice. Have fun.', '#9ff2c8', 0.062],
    ];
    let y = H * 0.06;
    g.textBaseline = 'top';
    for (const [t, c, k] of lines) {
      g.fillStyle = c;
      g.font = `700 ${Math.round(H * k)}px ${FONT}`;
      g.fillText(t, W * 0.05, y);
      y += H * k * 1.45;
    }
  }
  drawSign(b, title, sub) {
    const g = this.bg(b), W = b.W, H = b.H;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#9ff2c8';
    g.font = `700 ${Math.round(H * 0.3)}px ${FONT}`;
    g.fillText(title, W / 2, H * 0.38);
    g.fillStyle = '#c8d6e2';
    g.font = `600 ${Math.round(H * 0.18)}px ${FONT}`;
    g.fillText(sub, W / 2, H * 0.72);
    g.textAlign = 'left';
  }
}
