// Who you are. Every copy of the game (each headset / browser) makes its own key pair (ECDSA P-256, kept in this
// browser) the first time it runs. Your ID is 8 characters made from the public half, and when you join a room the host
// sends you a fresh challenge that only your private half can sign - so nobody can take someone else's ID, even though
// everyone in a room sees everyone's. Dev is just a list of those IDs.
import { store, cleanId } from './util.js';

// tiers: tell me your ID (computer > ID) and it goes on a list. OWNER can do everything (and is the only one who bans);
// DEV has the DEV section; MOD has the MOD badge and high-priority reports. The owner can also give a tier to an ID from
// the computer (OWNER > GIVE TIER: a signed gift, below), which counts the same as being on a list.
export const OWNER_IDS = [
  '6KDB3A6A',
  'JSY24EM2', 'WH9HVV78',
  '5D2WG25V', // the owner's Quest (http://localhost:8080)
  'A5J2RMP2', // the owner's Quest in the Nos Monke app (http://127.0.0.1:8723)
];
export const DEV_IDS = [];
export const MOD_IDS = [];
export const TIER_RANK = { '': 0, mod: 1, dev: 2, owner: 3 };
// an ID's tier from the lists (given = a tier the owner gave it, or '')
export function tierOf(id, given = '') {
  const t = !id ? '' : OWNER_IDS.includes(id) ? 'owner' : DEV_IDS.includes(id) ? 'dev' : MOD_IDS.includes(id) ? 'mod' : '';
  return TIER_RANK[given] > TIER_RANK[t] ? given : t;
}
export const isOwnerId = (id) => !!id && OWNER_IDS.includes(id);
// dev powers: DEVs and the OWNER
export const isDevId = (id) => !!id && (OWNER_IDS.includes(id) || DEV_IDS.includes(id));

const ALG = { name: 'ECDSA', namedCurve: 'P-256' }, SIG = { name: 'ECDSA', hash: 'SHA-256' };
const ID_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O or 1/I/L to misread
const enc = (s) => new TextEncoder().encode(s);
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const said = (nonce) => enc('nosmonke-id|' + nonce);

// a public key -> its ID: SHA-256, first 5 bytes as 8 base-31 digits
export async function idOf(pub) {
  if (!pub || typeof pub.x !== 'string' || typeof pub.y !== 'string') return '';
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc(pub.x + '.' + pub.y)));
  let n = 0;
  for (let i = 0; i < 5; i++) n = n * 256 + h[i];
  let id = '';
  for (let i = 0; i < 8; i++) {
    id += ID_CHARS[n % 31];
    n = Math.floor(n / 31);
  }
  return id;
}

// yours: { id, pub: { x, y }, key } - made once, then kept (store 'idkey'). Null without WebCrypto (not a secure page).
export async function loadIdentity() {
  if (!globalThis.crypto?.subtle) return null;
  try {
    let jwk = store.get('idkey', null);
    if (!jwk?.d) {
      const kp = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
      jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
      store.set('idkey', jwk);
    }
    const pub = { x: jwk.x, y: jwk.y };
    return { id: await idOf(pub), pub, key: await crypto.subtle.importKey('jwk', jwk, ALG, false, ['sign']) };
  } catch (e) {
    console.warn('no player ID', e);
    return null;
  }
}
export async function signChallenge(me, nonce) {
  return b64(await crypto.subtle.sign(SIG, me.key, said(nonce)));
}
// the host: does this answer prove they hold that public key? -> their ID, or '' if not
export async function checkAnswer(pub, nonce, sig) {
  return nonce ? signedBy(pub, said(nonce), sig) : '';
}
// whose key signed these bytes -> that key's ID, or '' if it didn't
async function signedBy(pub, bytes, sig) {
  if (!globalThis.crypto?.subtle || typeof sig !== 'string' || typeof pub?.x !== 'string' || typeof pub?.y !== 'string') return '';
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: pub.x, y: pub.y }, ALG, false, ['verify']);
    return (await crypto.subtle.verify(SIG, key, unb64(sig), bytes)) ? await idOf(pub) : '';
  } catch {
    return '';
  }
}

// ------------------------------------------------------------------ bans
// A dev's ban on a player ID gets longer each time they're banned: the first 1 hour, then 1 day, 2 days, 3 days... It's
// signed with the dev's key, so the banned player's game (and every host it reaches) can check that a dev really gave it -
// a host passing one on can't make one up. { id, name, n (their how-many-th ban), until (ms since 1970), why, by (the
// dev's ID), at (when the dev gave it), pub, sig }. An unban is the same ban signed again, over (until = at): the latest
// word a dev gave on an ID (by at) is the one that counts.
export const banLength = (n) => (n <= 1 ? 3600e3 : (n - 1) * 86400e3);
export const banSpan = (n) => (n <= 1 ? '1 HOUR' : n === 2 ? '1 DAY' : n - 1 + ' DAYS');
// the time left on a ban, as the boards show it
export function timeLeft(ms) {
  const m = Math.max(1, Math.ceil(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  if (d) return `${d} DAY${d > 1 ? 'S' : ''}, ${h} HR`;
  if (h) return `${h} HR, ${mm} MIN`;
  return `${mm} MIN`;
}
const banSaid = (r) => enc(`nosmonke-ban|${r.id}|${r.n}|${r.until}|${r.why}|${r.by}|${r.at}`);
export async function signBan(me, r) {
  const b = { id: r.id, name: r.name || '', n: r.n, until: r.until, why: r.why, by: me.id, at: r.at ?? Date.now(), pub: me.pub };
  b.sig = b64(await crypto.subtle.sign(SIG, me.key, banSaid(b)));
  return b;
}
// a ban someone handed over -> a clean copy if the owner really signed it, else null
export async function checkBan(r) {
  if (+r?.at < 1798312827000) return null; // old bans cleared
  if (!r || typeof r !== 'object') return null;
  const b = {
    id: cleanId(r.id), name: String(r.name || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 12), n: Math.floor(+r.n), until: +r.until,
    why: String(r.why || '').slice(0, 24), by: String(r.by || ''), at: +r.at, pub: r.pub && { x: String(r.pub.x).slice(0, 64), y: String(r.pub.y).slice(0, 64) }, sig: String(r.sig || ''),
  };
  if (b.id.length !== 8 || !(b.n >= 1 && b.n < 10000) || !Number.isFinite(b.until) || !Number.isFinite(b.at) || !isOwnerId(b.by) || !b.pub) return null;
  return (await signedBy(b.pub, banSaid(b), b.sig)) === b.by ? b : null;
}

// ------------------------------------------------------------------ gifts
// The owner's gift to an ID (OWNER > GIFT / GIVE TIER): a cosmetic id, 'all' (every cosmetic) or 'tier:dev' /
// 'tier:mod' / 'tier:none'. Signed like a ban; it waits in the mailbox for that ID and goes with them to every host.
const giftSaid = (r) => enc(`nosmonke-gift|${r.id}|${r.item}|${r.by}|${r.at}`);
export async function signGift(me, id, item) {
  const g = { id, item: String(item).slice(0, 64), by: me.id, at: Date.now(), pub: me.pub };
  g.sig = b64(await crypto.subtle.sign(SIG, me.key, giftSaid(g)));
  return g;
}
export async function checkGift(r) {
  if (!r || typeof r !== 'object') return null;
  const g = { id: cleanId(r.id), item: String(r.item || '').slice(0, 64), by: String(r.by || ''), at: +r.at, pub: r.pub && { x: String(r.pub.x).slice(0, 64), y: String(r.pub.y).slice(0, 64) }, sig: String(r.sig || '') };
  if (g.id.length !== 8 || !g.item || !Number.isFinite(g.at) || !isOwnerId(g.by) || !g.pub) return null;
  return (await signedBy(g.pub, giftSaid(g), g.sig)) === g.by ? g : null;
}
// a list of gifts -> { tier (the latest tier gift), items: Set }
export function giftsOf(list) {
  let tier = '', tierAt = -1;
  const items = new Set();
  for (const g of [...(list || [])].sort((a, b) => a.at - b.at)) {
    if (g.item === 'none') items.clear(); // (taken back)
    else if (g.item.startsWith('tier:')) {
      if (g.at > tierAt) {
        tierAt = g.at;
        tier = g.item.slice(5) === 'none' ? '' : g.item.slice(5);
      }
    } else items.add(g.item);
  }
  if (!(tier in TIER_RANK) || tier === 'owner') tier = '';
  return { tier, items };
}

// ------------------------------------------------------------------ reports
// Every report goes to the game server's mailbox too (bans.js), signed by whoever sent it, so the owner gets it from any
// lobby - and knows a mod's or dev's report really is theirs.
const repSaid = (r) => enc(`nosmonke-rep|${r.at}|${r.room}|${r.reporter}|${r.reporterId}|${r.target}|${r.targetId}|${r.reason}`);
export async function signReport(me, r) {
  const x = { at: r.at, room: r.room, reporter: r.reporter, reporterId: me.id, target: r.target, targetId: r.targetId || '', reason: r.reason, pub: me.pub };
  x.sig = b64(await crypto.subtle.sign(SIG, me.key, repSaid(x)));
  return x;
}
export async function checkReport(r) {
  if (!r || typeof r !== 'object') return null;
  const s = (v, n) => String(v ?? '').slice(0, n);
  const x = { at: +r.at, room: s(r.room, 16), reporter: s(r.reporter, 12), reporterId: s(r.reporterId, 8), target: s(r.target, 12), targetId: s(r.targetId, 16), reason: s(r.reason, 24), pub: r.pub && { x: s(r.pub.x, 64), y: s(r.pub.y, 64) }, sig: s(r.sig, 200) };
  if (!Number.isFinite(x.at) || !x.pub) return null;
  return (await signedBy(x.pub, repSaid(x), x.sig)) === x.reporterId ? x : null;
}
