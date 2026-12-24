# Jungle Pals — WebXR Gorilla-style browser game

## Publish from an Android phone
1. Download and extract `jungle-pals-webxr.zip` on your phone.
2. Open GitHub in Chrome and sign in.
3. Tap **+ → New repository**, name it `jungle-pals`, and create it as Public.
4. Open the repository → **Add file → Upload files**.
5. Upload `index.html`, `style.css`, and `game.js` (not the ZIP).
6. Tap **Commit changes**.
7. Open **Settings → Pages**. Under Build and deployment choose **Deploy from a branch**, select `main` and `/ (root)`, then Save.
8. Wait for deployment. Your site will appear at `https://YOUR-USERNAME.github.io/jungle-pals/`.

## Controls
- Phone: left virtual stick moves, right stick looks, arm buttons push, jump button jumps.
- Desktop: WASD moves, mouse looks (click game to lock pointer), Space jumps, mouse click gives an arm push.
- VR: press Start VR in a WebXR-compatible browser/headset. WebXR requires HTTPS; GitHub Pages provides HTTPS.
- Shop purchases and daily bananas save in this browser's localStorage.

## Multiplayer and security notes
The demo uses PeerJS public signaling and peer-to-peer WebRTC data/audio connections. It is a lightweight mesh prototype, not a dedicated authoritative game server. The room creator's browser is the host for room controls; peers must be reachable through their network/NAT configuration. Voice requires microphone permission and HTTPS.

The requested owner username/password are included in client-side code. Anyone can inspect a static site's JavaScript, so these credentials are not secret and must never be used for real accounts. The ban list is local to each browser; room moderation messages are session-level and can be bypassed by modified clients. Global bans, reliable kick/ban enforcement, forced mute, secure owner authentication, persistent rooms, and authoritative infection/tag gameplay require a trusted backend server and database. Do not treat this static demo as a secure moderation system.

The game is an original Gorilla Tag-inspired prototype, not an official Gorilla Tag product.
