---
name: share-server
description: Zdieľací server v Mac appke (Electron) – odkaz pre iPhone/iPad a prehliadač cez Wi‑Fi aj internet (Cloudflare quick tunnel bez účtu), s vlastným kľúčom a rozsahom (celý dokument na úpravy, iba čítanie, jedna časť – deň, scéna), živé zmeny cez SSE, QR kód. Použiť, keď používateľ chce „zdieľať“, „poslať odkaz“, „otvoriť na iPhone/v prehliadači“, „web appku“ pre Rundown Companion, Timecode Logger alebo novú appku.
---

# Zdieľací server (Rundown Companion, Timecode Logger)

Používateľ nechce platiť ani účty → **žiadny cloud backend**. Server beží v Mac appke, dáta ostávajú na Macu.
Hotové riešenia na skopírovanie:
- Rundown Companion: `share.js` (server + tunel), ipc `rd:share*` v `main.js`, UI `openShare()` v `web/app.js`,
  `web/share.html` + `web/viewer.js` (iba čítanie), vzdialený `Host` v `web/host.js` (`?t=` → editor cez API).
- Timecode Logger: `src/phone-server.js` (LAN HTTP + SSE, `token` / `shareToken`), `src/share.js` (cloudflared),
  `src/relay.js` (ntfy.sh + AES-256-GCM pre iPhone appku mimo Wi‑Fi).

## Architektúra
1. **HTTP server v main procese** (`http.createServer`, `0.0.0.0`, pevný port – RC 8790, pri obsadení náhodný).
   Spustí sa pri prvom zdieľaní a pri štarte appky, ak existujú odkazy (aby staré odkazy fungovali po reštarte).
2. **Odkazy** = záznamy v `userData/shares.json`: `{token (12 B base64url), file, scope: all|day|scene, id, edit, title, created}`.
   Každý odkaz má vlastný kľúč a dá sa zrušiť (revoke). Pri presune súboru (`moveToLibrary`) prepísať cestu (`moved(from,to)`).
3. **Routy**:
   - `GET /s/<token>` → presmerovanie: úpravy → `/app/index.html?t=…` (celý editor), inak `/app/share.html?t=…` (prehliadač).
   - `GET /app/*` → statické súbory z `web/` (kontrola, že cesta neopustí priečinok).
   - `GET /api/doc?t=` → JSON `{scope,id,edit,title,text}`; pre deň/scénu server pošle **iba tú časť** (orezaný projekt:
     bez úvodu/hlavičky, len použité postavy; pri scéne štábu pridať aj blok DELENIE ŠTÁBU kvôli farbe).
   - `POST /api/doc?t=` (len `scope all` + `edit`) → `RD.merge(disk, prijaté)` (novší `m` vyhráva) → atomický zápis.
     Mac okno to načíta cez existujúci `watchFile` → udalosť `external` → zlúčenie v editore.
   - `GET /api/events?t=` → SSE (`event: change`) pri zmene súboru (`fs.watchFile` 1,5 s), keep-alive každých 20 s.
4. **Internet**: `cloudflared tunnel --no-autoupdate --url http://127.0.0.1:<port>` → z výstupu URL
   `https://*.trycloudflare.com`; stav off/starting/connecting/online/error posielať do okien. Odkaz = tunel URL + `/s/<token>`.
   Binárka: release workflow stiahne `cloudflared-darwin-{amd64,arm64}.tgz` z GitHub releases cloudflare/cloudflared do
   `vendor/cloudflared/cloudflared-{x64,arm64}` (v .gitignore), `scripts/pack.js` ju pribalí `--extra-resource`
   (→ `process.resourcesPath`). TC Logger ju má v repozitári (`vendor/cloudflared`). Tunel sa zapína iba tlačidlom.
5. **Web strana**:
   - Editor: `Host` v režime `remote` (prehliadač + `?t=`): `load` = GET, `save` = POST, `EventSource` → `external`
     (ignorovať vlastný zápis podľa `m`). Na `body.remote` skryť, čo tam nefunguje (Import, Archív, Claude, Zdieľať).
   - Prehliadač dňa/scény: `RDPrint.html(p, { only: true })` do `iframe srcdoc` + mobilné CSS (stĺpce pod seba),
     znovu načítať pri SSE `change`, zachovať scroll, indikátor „naživo“.
6. **UI na Macu** (dialóg Zdieľať): Celý scenár / Deň / Scéna (segment + výber), „Povoliť úpravy“ len pre celý scenár,
   Vytvoriť odkaz (hneď skopírovať + QR z `web/vendor/qrcode.js`), prepínač Cez internet, zoznam odkazov
   (Kopírovať Wi‑Fi / Internet, QR, Zrušiť). Neuložený scenár (bez súboru) zdieľať nejde – povedať prečo.

## Úskalia
- Odkaz na Wi‑Fi = prvá IPv4 adresa (prednostne 192.168.*). macOS sa pri prvom spustení servera opýta na prichádzajúce
  pripojenia – treba Povoliť.
- Tunel URL sa pri každom zapnutí zmení (quick tunnel) – odkazy cez internet poslať znova; kľúč (`token`) ostáva.
- Odkazy cez internet fungujú, len kým je Mac zapnutý a appka otvorená (povedať používateľovi).
- `[hidden]{display:none!important}` v CSS – inak tlačidlá s `display:flex` ignorujú `hidden`.
- Nikdy neposielať cez server cestu k súboru ani iné scenáre; token porovnávať presne; POST obmedziť veľkosťou.
- Test bez Macu: Electron pod xvfb (CDP 9333) vytvorí odkaz cez `Host.shareCreate`, druhý Chromium (390×844) otvorí
  `http://127.0.0.1:8790/s/<token>`, upraví názov a overí, že sa zmena objaví v Mac okne.
