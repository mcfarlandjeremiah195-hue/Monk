// Keeps a copy of the whole game on the device, so the Quest can play it with the PC unplugged.
// Network first (so updates show up while the PC is serving), cache when it can't be reached.
const CACHE = 'nosmonke-v115';
const FILES = [
  './',
  'index.html',
  'style.css',
  'manifest.webmanifest',
  'icon-192.png',
  'icon-512.png',
  'js/audio.js', 'js/touch.js', 'js/touch.js',
  'js/boards.js',
  'js/camera.js',
  'js/ident.js',
  'js/citycos.js', 'js/trusted.js', 'js/repaint.js', 'js/modstick.js', 'js/holdables.js',
  'js/gtcos.js',
  'js/gtitems.js',
  'js/gtstore.js',
  'js/cosmetics.js',
  'js/game.js',
  'js/gorilla.js',
  'js/locomotion.js',
  'js/main.js',
  'js/maps.js',
  'js/realgt.js',
  'js/guardian.js',
  'js/paintbrawl.js',
  'js/gtfx.js',
  'js/net.js',
  'js/physics.js',
  'js/ui.js',
  'js/util.js',
  'js/wardrobe.js',
  'js/modeselect.js',
  'js/mirror.js',
  'js/mods.js',
  'js/soundpost.js',
  'js/gtfont.js',
  'vendor/three.module.min.js',
  'vendor/three-mesh-bvh.module.js',
  'vendor/peerjs.min.js',
  'vendor/jsm/loaders/GLTFLoader.js',
  'vendor/jsm/utils/BufferGeometryUtils.js',
  'vendor/jsm/utils/SkeletonUtils.js',
  'models/monke.glb',
];
const OPTIONAL = ['maps/gt-forest.glb', 'maps/gt-city.glb', 'models/gt/player.glb', 'models/gt/player.json', 'models/gt/citycos/city_cosmetics.glb', 'models/gt/citycos/hatlas.png', 'models/gt/citycos/hatlasmetal.png', 'models/gt/citycos/release2022.png', 'models/gt/citycos/paintball.png', 'models/gt/gtplayer.glb', 'models/gt/gtplayer.json', 'models/gt/font/utopium.json', 'models/gt/font/utopium.png', 'models/custom/commentary_badge.json', 'models/custom/commentary_badge.png', 'models/gt/cos/index.json', 'models/gt/golden_finger_painter_badge.glb', 'models/gt/golden_finger_painter_badge.png', 'models/gt/fire_stick.glb', 'models/gt/fire_stick.png']; // only on your own copy

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then(async (c) => {
      await c.addAll(FILES);
      for (const f of OPTIONAL) await c.add(f).catch(() => {});
    }).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  const fonts = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (url.origin !== location.origin && !fonts) return; // PeerJS signaling etc. stay live
  if (url.pathname.includes('/maps/gt-real/') || url.pathname.includes('/maps/gt-game/')) return; // the real GT maps: 100s of MB, never copied into the cache
  if (url.pathname === '/__version') return; // live updates (server.js): always the server's answer, never cached
  if (/\/(bans|reports|gifts)(\/|$)/.test(url.pathname)) return; // the mailboxes (bans.js): live too

  if (req.method === 'HEAD') {
    // the game asks "is the GT map here?" with a HEAD request
    e.respondWith(fetch(req).catch(async () => {
      const hit = await caches.match(url.href, { ignoreSearch: true });
      return hit ? new Response(null, { status: 200, headers: hit.headers }) : new Response(null, { status: 404 });
    }));
    return;
  }
  if (req.method !== 'GET') return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (res.type === 'basic' || fonts)) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(async () => (await caches.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? caches.match('index.html') : Response.error())),
  );
});
