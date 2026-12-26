# Timecode Logger – poznámky pre vývoj

**Inštalácia iOS a tvOS (od 26. 12. 2026):** používateľ aktualizuje .ipa cez vlastnú aplikáciu **ipaLoader** (nie Sideloadly/SideStore) – platí pre iPhone aj Apple TV. Staršie zmienky o Sideloadly neplatia.

Používateľ píše po slovensky; odpovedaj po slovensky. Aplikácia je pre TV skriptku (logovanie timecodu).
Cieľový Mac používateľa: 12" MacBook (Intel Core M, macOS 11.7 Big Sur) – všetko musí ísť na Big Sur.

## Časti
- **Mac app** (Electron 32, `src/`): `main.js` (menu, dialógy, IPC, aktualizácie), `renderer.js` (UI, TC jadro,
  knižnica, exporty, živý prepis), `index.html`/`style.css`, `transcript.*` (okno prepisu), `preload.js`.
- **Web pre telefón** (`src/mobile/`), servuje ho `phone-server.js` (LAN HTTP + SSE, token / shareToken).
- **iPhone app** (`ios/`, SwiftUI, iOS 16+, XcodeGen) – stavia GitHub Actions `.github/workflows/ios.yml`,
  .ipa ide do pre-release `ios` (GitHub Release, `gh release upload --clobber`), `sidestore.json` ide ako príloha toho istého vydania (nič sa necommituje; appka ho číta z `releases/download/ios/`, verzie ≤ 1.43 čítali raw z repozitára). Sideload cez SideStore/Sideloadly (7 dní).
- **Relay** (`relay.js`): ntfy.sh, AES-256-GCM, request/response po častiach < 4 KB (projekty cez internet).
- **Apple prepis** (`tools/speech/main.swift` → `vendor/speech/tcl-speech`, workflow `speech.yml`),
  whisper.cpp (`vendor/whisper`, workflow `whisper.yml`), cloudflared (`vendor/cloudflared`).

## Dátový model
- Knižnica = jeden súbor `.tclib` (JSON, ukladá sa sám, atomický zápis + `.bak`):
  `sequences[] → days[] → entries[]/transcript[]/suggestions[]`, `fps` (id frekvencie), `current`.
- TC jadro: `RATES` (23.976 … 60, DF), `setRate`, `framesToTc` (DF so stredníkom), `tcPartsToFrames`,
  `parseTc` (prísne) / `parseTcLoose` (dáta). Freerun = `msSinceMidnight + offsetMs` pri reálnej rýchlosti.
- Telefón: `pushState` (projectId = `libId:dayId`, fps, date) → SSE; API `/api/library`, `/api/day/:s/:d`,
  `/api/open`, `/api/sequence/new`, `/api/day/new`, `/api/settc` (scope=library len s párovacím tokenom).

- **Knižnice v iPhone** (`ios/Sources/Local.swift`, `Documents/libraries.json`): iPhone funguje aj bez Macu
  (`store.localLibId` = zapisuje sa do iPhone knižnice, inak do dňa otvoreného na Macu). Prepojená knižnica (`link` =
  id spárovaného Macu) sa synchronizuje cez `POST /api/sync` (Wi‑Fi priamo alebo relay; veľké požiadavky `reqpart`).
  Zlučovanie = `src/libsync.js` (Mac renderer + main) / `LLib.merge` (iOS): každá sekvencia/deň/zápis má `m`
  (čas zmeny), vymazané `day.tomb {uid:m}`, vyhráva novší. Mac: otvorená knižnica sa zlučuje živo, iná cez
  `library-index.json` (id → súbor), nová z iPhonu sa uloží do `~/Documents/Timecode Logger/` a ponúkne „Otvoriť“.

- **Párovanie bez QR**: Mac sa ohlasuje cez Bonjour (`dns-sd -R … _tclogger._tcp`, TXT `id`=relay topic, `addrs`),
  iPhone (`Discovery.swift`, NWBrowser) → `POST /api/pair` → dialóg Povoliť na Macu → odkaz ako z QR. Z inej siete:
  6-miestny kód (Mac okno iPhone › Zobraziť kód) → ntfy téma/kľúč z SHA256 kódu (`startPairing`, `store.pair(code:)`).

## Preklady a ikony
- Jazyky Mac/web: sk, en, hu, pl, de, cs. `i18n-dict.js` má `LANGS`/`add(lang,map)`/`valid`/`tr(s,lang)`; `src/i18n-hu|pl|de|cs.js` = kľúč (SK text) → preklad. Nový text: pridaj do DICT (EN) aj do štyroch súborov, inak sa zobrazí EN. RULES (regexy) sú len EN. iOS: `Lang.swift` (`Lang.code`, SK + EN tabuľka) a `LangExtra.swift` (`TR` hu/pl/de/cs, kľúč = SK text; chýbajúce → EN).
- `i18n-dict.js` (SK→EN slovník + RULES s regexmi) zdieľa Mac, okno prepisu aj web; `i18n.js` prekladá
  DOM cez MutationObserver (SKIP = používateľský obsah). Menu a dialógy prekladá `main.js` (trMenu, trOpts).
- iOS: `Lang.swift` (`L()`, `LK()`, slovník `EN`). Nové texty pridávaj do slovníkov.
- Ikony: `icons.js` (monochromatické SVG, `data-i="..."`, `setIcoText`), v iOS SF Symbols. Žiadne emoji na tlačidlách.

- **Vzhľad (svetlý/tmavý/automaticky)**: Mac `prefs.theme` → `nativeTheme.themeSource` (main.js `applyTheme`, IPC `get-theme`/`set-theme`, Nastavenia › Vzhľad); CSS ide podľa `prefers-color-scheme`,
  svetlé premenné a záplaty sú na konci `style.css`, `mobile/style.css` a v `transcript.html` (blok „Svetlý režim“, aj pre `html[data-theme=light|dark]` = web, `localStorage tcl_theme`). Čierny panel TC ostáva tmavý v oboch režimoch.
  iOS: `@AppStorage("tcl.theme")` + `.themed()` (Views.swift), farby `Color.bg/panel/panel2/tag/tcGreen` sú dynamické; na čiernom (TC panel, kamera, klapka) `tcBright`, žlté výplne `tagFill`.
  Pri novom CSS používaj premenné (`--bg`, `--panel`, `--text`…), nie pevné tmavé farby; inak pridaj záplatu do bloku svetlého režimu.
- **Horná lišta** (Mac 2.0.14, iOS 1.45, web): sekvencia (modrý nadpis) nad dňom + ▾; Mac: panel `#projPop` (knižnica, sekvencia, deň) sa otvorí tlačidlom `#titleBtn`; iOS/web: ikony Knižnica / Export / Nastavenia, zriedkavé veci sú v Nastaveniach.

## Vydanie
- **Windows** (2.0.41): `.github/workflows/windows.yml` (windows-latest, pri zmene version.json) → `scripts/pack-win.js` (electron-packager win32 x64 + cloudflared.exe), `build/windows.iss` (Inno Setup, inštalácia pre používateľa bez admina) → `Timecode-Logger-Windows-Setup.exe` + `Timecode-Logger-Windows.zip` sa nahrajú do vydania `v<ver>` (čaká, kým ho vytvorí Mac workflow). Na Windows nie je Apple prepis, offline whisper, Bonjour párovanie ani samoinštalácia – predvolený prepis Groq (`IS_WIN`/`DEF_ENGINE` v renderer.js), samoaktualizácia ako v Rundown Companion: `installUpdate` stiahne `Timecode-Logger-Windows.zip`, po ukončení PowerShell `install.ps1` (robocopy) prepíše priečinok appky a spustí ju (log `userData/update.log`); pri zlyhaní ponúkne stiahnutie inštalátora (`WIN_URL`). Lokálne sa Windows build otestovať nedá – skontroluj beh (`gh run list --workflow windows.yml`).
- Mac: `scripts/release-mac.sh 2.x.y "• novinky"` zvýši verziu (package.json, version.json) a pushne. **Repozitár je súkromný
  a prekročil Git LFS limit** → DMG/ZIP sa necommitujú: `.github/workflows/mac.yml` (ubuntu, pri zmene version.json) ich zostaví
  cez `scripts/build-mac.sh` (pack per arch, rcodesign ad-hoc, DMG cez xorriso, ZIP) a vydá GitHub Release `v<ver>`. Release sa
  z tejto session vytvoriť nedá (403) – iba workflow. Po pushi skontroluj beh (`gh run list`).
  Appka hľadá aktualizáciu v `releases/latest` cez API so zabudovaným read-only tokenom (`GH_TOKEN` v main.js, zakódovaný –
  base64 z otočeného reťazca kvôli secret scanningu); `ghUrl`/`ghFetch`: release asset → `net.request` s `redirect:'manual'` →
  podpísaná URL (bez tokenu), raw/media súbory → contents API `download_url`. Verzie ≤ 2.0.4 sa samy neaktualizujú (404).
  Stiahnutie pre človeka: https://github.com/s6f8ws6nmf-wq/Timecode-Logger/releases/latest (prihlásený na GitHube).
- iOS: zvýš `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` v `ios/project.yml`, push → workflow.
  Runner `macos-15-intel` (ARM macOS runnery často nemajú kapacitu, `macos-14` už nie je).
  Swift sa lokálne nedá skompilovať – po builde skontroluj log (`** BUILD SUCCEEDED **`).
  Pri každej iOS verzii prepíš `ios/NOVINKY.txt` – workflow z neho a z `project.yml` vyrobí `sidestore.json`
  (zdroj pre SideStore, `scripts/ios-source.py`); appka ho číta (`Update.swift`) a ponúkne „Aktualizovať“ (`sidestore://install?url=`).
  Používateľ má **Sideloadly** (nie SideStore): „Aktualizovať“ v iPhone → `POST /api/iosupdate` → Mac stiahne .ipa do Stiahnuté
  a otvorí Sideloadly (`prepareIosUpdate`, aj Pomoc › Aktualizovať iPhone appku).

## Testovanie (bez Macu)
- Electron pod xvfb s `--remote-debugging-port=9333`, Playwright `connectOverCDP`; mocky ntfy/AI/whisper/
  cloudflared/tcl-speech cez env (`TCL_RELAY`, `TCL_GROQ_BASE`, `TCL_SPEECH_BIN`, …).
- Natívne dialógy (confirm) v teste zablokujú – testuj cesty bez nich.
- `electron-packager` beží len v `scripts/pack.js`; po zmenách HTML skontroluj, že prvky sú pred `<script>`.

## Úskalia
- Tlačidlo klapky: biele, hneď za ZAPÍSAŤ TC (používateľ to tak chce). Režim tlačidla: Mac Nastavenia › záložka Klapka (dve karty `.slate-mode`), pravý klik na tlačidlo / Timecode › Nastavenia klapky; každé zariadenie zvlášť (`Slate.mode()`, Mac predvolene `log` = hneď zápis + živá úprava kamier; v okne zaklikávacie „Približná klapka – bez syncu“ → poznámka končí PRIBLIŽNÁ KLAPKA – BEZ SYNCU (predvolene zakliknuté, dá sa odkliknúť), iPhone/web `slate`).
- Klapka: `src/mobile/slate.js` (Mac + web, `Slate.host`), iOS `Slate.swift`; 3× záblesk+1000 Hz na celých TC sekundách, klapka o 3 s, zápis KLAPKA (poznámka VEĽKÝMI). Zvuky = štvorec plnou úrovňou: pípnutia 1 snímka 1 kHz, klapka 3 snímky 3 kHz (sync = prvá vzorka), nie „tlesk“. Používateľ chce maximálnu hlasitosť.
  Export filter všetko/iba klapky/bez klapiek (Mac `exportFilter`+menu Export, web `select.expflt`, iOS `store.exportFilter`); v TXT klapka medzi čiarami `=`.
- Kamera TC (Mac): náhľad nezrkadlený, OCR = Apple Vision (`tcl-speech --ocr`, skúsi aj zrkadlový obraz), záloha Tesseract.
- Big Sur: binárky s `minos 11.0`, whisper bez BLAS, cloudflared 2026.3.0 z Go 1.24.
- Mac s 12" displejom: okno musí fungovať od ~560 px (Split View), horná časť kompaktná; log musí byť dobre vidieť.
  Rýchle tlačidlá: rovnaká veľkosť, `layoutQuick()` vyvažuje riadky podľa najdlhšieho štítka (bez „…“),
  pri ≥3 riadkoch „dense“; v úzkom okne (≤900 px) sú malé pod timecodom. Používateľ neznáša neporiadok v UI.
  Okno s TC sa rozširuje ťahaním pravého okraja (`#tcGrip`, localStorage `tcBoxW`), `fitTc()` zväčší TC na šírku;
  možnosti TC = malá ikonka `#btnTcMenu` v rohu + Nastavenia › Timecode.
- Používateľ nechce nič platiť (Anthropic/OpenAI len voliteľne); prepis zadarmo = Apple (tcl-speech), Groq voliteľne.
  Predvolený Groq kľúč je zabudovaný v `ai.js` (`DEFAULT_GROQ`, zakódovaný; súkromný repozitár, používateľ to chce) – kľúč z Nastavení alebo `TCL_GROQ_KEY` ho prebije.
- Na Dante zariadení sa nesmie nič meniť.
- Žiadna kľúčenka macOS (ad-hoc podpis → otázka na heslo po každej aktualizácii): `use-mock-keychain`,
  API kľúče šifruje `ai.js` vlastným kľúčom (`userData/ai.key`, formát `k:`).
- Vrátenie vymazaného zápisu: Mac ⌘Z/Upraviť›Späť + toast (`undoStack`, `undoDelete`, obnoví s novým uid), web toast, iOS banner + menu (`store.undoStack`).
- Živý prepis nič nezapisuje sám – zápis až kliknutím na vetu (⌥+klik = do poznámky).
  Zápis z prepisu dostane na koniec poznámky `(LIVE PREPIS – nemusí byť presné)`, z AI návrhu `(AI LIVE PREPIS – …)` (`trTag`).
  Kôš v paneli prepisu maže prepis aj návrhy AI; pri zatvorení okna otázka Zachovať/Vymazať (`__trCounts`, `__clearTranscripts`).

## Rundown Companion (scenár)
- `src/rundown-model.js` = kópia `web/model.js` z repozitára Rundown-Companion (formát `.rundown`) – pri zmene formátu skopírovať.
- `src/rundown.js`: Súbor › Natiahnuť scenár (⇧⌘O) → `q.rundown` + `q.rundownFile`, dni scenára = výrobné dni (`d.rd`).
  Panel scény vľavo od logu (`#scenePanel`): celá aktuálna scéna (text, produkčné poznámky, fotky, odkazy, technika,
  delený štáb), NAKRÚTENÉ, „Nakrútené a ďalej“, poznámka Z VÝROBY, náhľad ďalšej scény, filter štábu, ⌥↑/⌥↓, šírka ťahaním,
  zbalenie «. Nové zápisy dostanú `entry.scene`; v logu oddeľovače scén. Zmena súboru v iCloude (Rundown Companion)
  sa zlúči živo (`rundown-watch`). Súbor › Uložiť scenár s logmi → `block.log/prod/status`.
- Nová prázdna scéna priamo na výrobe (+ Scéna, ⌥⌘N, funguje aj bez scenára – vytvorí `q.rundown`), dvojklik = premenovať,
  `b.fromLogger`. Panel sa dá zbaliť « (bez scenára sa nezobrazuje vôbec).
- Export PDF „Scenár s logmi“ (Export › …, Súbor › Exportovať scenár s logmi do PDF): `src/rundown-print.js` = kópia
  `web/print.js` (s `logs:true` má tretí stĺpec LOG Z VÝROBY), `rundown-qrcode.js`, IPC `rundown-pdf` (printToPDF).
  Zápisy bez scény idú do bloku ZÁPISY BEZ SCÉNY.
- Otvorenie `.rundown`: dvojklik/Otvoriť v programe (`build/Info.extra.plist` CFBundleDocumentTypes + UTImportedType
  `sk.creativision.rundown`, `app.on('open-file')` aj pred ready, `.rundown` v argv → `rundown-pending` po načítaní
  knižnice; renderer čaká na `window.rdOpen`), Súbor › Otvoriť… (`lib-open` vráti `{rundown:true}`), pretiahnutie do okna
  (`webUtils.getPathForFile`). Ak je otvorená neprázdna sekvencia: „Pripojiť k otvorenej“ / „Nová sekvencia“.
- Pás/poznámka sa zobrazí ako scéna, keď `RD.sceneLike(b)`.
- Uloženie späť (`rundown-save` s `patch`): súbor sa znova prečíta z disku a do surového JSON sa podľa id bloku zapíše
  iba log/prod/status (+ m) a nové scény z výroby (`fromLogger`); ostatné aj neznáme polia ostanú. Atomicky + `.bak`.
- Testy bez dialógov: `TCL_RUNDOWN_OPEN`, `TCL_RUNDOWN_SAVE`, `TCL_RUNDOWN_PDF`, `TCL_TEST_CONFIRM` (index tlačidla).
- Zmeny scenára na výrobe (nič zo starého sa nestratí): ↑/↓ presun, Zmeniť (čas/názov), Zrušiť scénu (`status:'cut'`, sivá,
  ostáva), Obnoviť, + Poznámka k zmene, nová scéna (`fromLogger`). Záznam = vlastné pole bloku `{id:'tcl-chg', label:'ZMENA NA VÝROBE'}`
  (Rundown Companion zachová pole, status aj fromLogger a ukáže ich v editore aj PDF). Druhy sa čítajú z poľa (`chgKinds`).
- Uloženie/patch zapisuje: log vždy; prod/status/title/time/pole tcl-chg len ak je `m` loggera ≥ `m` v súbore; poradie dňa
  (`patch.order`) pri presunutých scénach; nové scény. 
- Čas: scéna s časom sa prepína sama (`autoTick` každých 15 s, posledná scéna s časom ≤ teraz − posun). Posun dňa / ručné prepínanie
  = malé rozbaľovacie menu pod čipom s ikonou hodín v hlavičke panela (`shiftMenu`, `d.rdShift` min) – žiadny veľký box;
  ručný výber scény vypne auto (`d.rdAuto=false`).
- Klapky do scenára: zápisy KLAPKA/SLATE sa pri uložení/patchi vložia ako blok `slate` (KLAPKA, žltý v Rundown Companion)
  hneď za scénu (`buildDoc` → `slates`, id `tcl-sl-<uid>`, `src` = `seqId:uid`); v logu scény nie sú. `patch.slates` v main.js
  nahradí klapky tejto sekvencie (vymazaná zmizne + `gone`, zmenená sa prepíše). V Rundown Companion je typ `slate` od 1.4.17.
  Scénu dostane každý „živý“ zápis (`insertEntry` pri `e.src` – klapka, prepis, AI); klapka bez scény ide za scénu
  predchádzajúceho zápisu.
- Export bez scenára (Export › „Log ako scenár – súbor pre Rundown Companion (.rundown)…“ / PDF): `logOnlySeq` urobí scenár z logu
  (deň = výrobný deň, blok ZÁPISY Z VÝROBY s logom + klapky), id podľa sekvencie (`tcl-<seqId>`) → ďalší export patchne ten istý súbor;
  sekvencia sa s ním neprepojí.
- Fotky scény: klik = zväčšenie v appke (`showPhoto`, fotka je v `thumb`, `url` je stránka Nextcloudu → tlačidlo Originál).
- Knižnica ↔ priečinok scenárov: `lib.rundownDir` (predvolene iCloud › Rundown Companion), `lib.rundownAuto` = logy sa samy
  zapisujú (`rundown-patch`, 2,5 s po zmene) a sledujú sa všetky prepojené súbory. Prehliadač scenárov ⇧⌘B (`rundown-list`),
  aj Nastavenia › Scenáre.
- `RD.merge` v Rundown Companion je opravené od 1.4.13; `rundown.js` ho volá s `mine.m = 0` (súbor ako základ, o bloku rozhoduje jeho `m`) – neškodí.
- Od podpory Rundown Companion je Mac verzia **2.x** (2.0.0).
- 2.0.7 RUNDOWN APPS: `appsRoot()` (pref `rundownRoot`, prefs Rundown Companion `projectsDir`, iCloud/~/Documents `RUNDOWN APPS`) → `rundownDir()` = `<root>/01 LIBRARY`.
  Prehliadač scenárov je zoskupený podľa knižnice (`rundown-list` vráti `lib`, preskakuje ARCHIVE/CASTING/EXPORT). Exporty (PDF, TXT/XLSX cez `export-txt`) sa ukladajú
  do `<scenár>/EXPORT` (`exportDirFor`, kontext cez `rundown-ctx` z `watch()` v rundown.js). Staré rozloženie funguje ďalej, nič sa nepresúva.
- **Nextcloud** (2.0.8, Nastavenia › Nextcloud): `src/sync.js` = kópia `sync.js` z Rundown Companion (WebDAV `remote.php/dav/files/<user>`, ETag, zlúčenie `RD.merge`, kôš `userData/Nextcloud-kos`),
  synchronizuje strom `RUNDOWN APPS` (00–04, vrátane `EXPORT` s PDF) s `appsRoot()`. `prefs.nc {server,user,key,on}`, heslo aplikácie šifruje `ai.seal` (vlastný kľúč, žiadna kľúčenka).
  IPC `nc-login` (overí PROPFIND-om a uloží), `nc-set-on`, `nc-logout`, `nc-now`; synchronizuje sa po uložení scenára/PDF, každé 2 min a pri štarte. Test: mock WebDAV (scratchpad `mock-dav.js`).
- **Scéna v iPhone** (Mac 2.0.9, iOS 1.41): pushState nesie `scene`; API `GET /api/scenes` (zoznam scén otvoreného dňa + aktuálna) a `POST /api/scene {scene}` (aj cez relay),
  Mac `rdSceneList`/`rdSceneSet` (rundown.js), iOS `SceneBar.swift` nad logom (len pri pripojení k Macu). Krok 2 (iOS 1.42, `Rundown.swift`): .rundown z Súborov (bookmark), scény dňa, `LocalSceneBar`, zápis logov a klapiek späť do súboru (re-read, iba `log` a naše slate bloky), bez Macu.
- **Náhľad exportu** (Mac 2.0.18, `#btnPreview` → `#prevModal`): formáty PDF „Scenár s logmi“ (predvolený; `rdPdfPreview` v rundown.js → IPC `rundown-pdf-bytes` → Blob v `<iframe id="prevPdf">`, CSP `frame-src blob:`) a textové TXT/Avid/Premiere/Resolve (`<pre>`). Stĺpce logu: `COL_DEF`/`colCfg` (localStorage `tcCols`), výber `#btnCols`, šírky ťahaním `.col-rs`.
- **Vlajočko** (Mac 2.0.19): `entry.flag` (tlačidlo vlajky v riadku logu) → riadok červený/zvýraznený; `rundown.js` ho prenáša do `block.log[].flag`, `rundown-print.js` ho v stĺpci LOG vykreslí červeno so svetločerveným pozadím.
- **Aktualizácia / priebeh** (2.0.55): všetko v stavovom riadku (`footer.status`, `.st-left`): priebeh `window.stProgress(key,text,pct)` (pct `null` = beží bez percent, `<0` = skryť; kľúče `upd`, `pdf`, `model`), tlačidlá `stActions(key,list,{text,title})`. Main posiela `menu` správy `{prog}`, `{avail}` (Aktualizovať teraz / Neskôr), `{ready}` (Reštartovať teraz); IPC `update-install`, `update-restart`; žiadne dialógy ani panel v rohu (`#updModal` zrušený). Pri neuložených zmenách sa pred reštartom ešte opýta dialóg.
- Nastavenia: `.set-check`/`.ltc-check` zaškrtávačky sú posuvníky (iOS prepínače) – CSS na konci `style.css`.
- **Delený štáb** (2.0.25): ak má deň blok `split`, v paneli scény je prepínač ŠTÁB [Všetky][A][B] (`.sc-crewseg`, `LS rdCrew`); nové zápisy dostanú `entry.crew` (farebný pásik v logu, v PDF „A ·“ pred zápisom). Prepnutie štábu nevypne automatiku scén (`crewChanged`).
- Log: poznámka = `textarea.note` (zalamuje sa, `fitNote`), stĺpec Poznámka vyplní voľné miesto (table-layout:auto). Panel scény má malé tlačidlá bez zalamovania (používateľ chcel malé; väčšie ich v úzkom paneli lámali).
- iOS 1.47 / Mac 2.0.28: vlajočko (`Entry.flag`, `Op.flag`, `LEntry/WEntry.flag|crew`, EditSheet Toggle) a štáb (`SceneBar` ŠTÁB, `/api/scene {crew}`, `rdCrewSet`); `serEntries` musí niesť `flag`/`crew` (inak sa pri ukladaní stratia).
- **Jazyk živého prepisu** (2.0.32): `#aiLang` v paneli Živý prepis, `aiPrefs.speechLang` (locale `sk-SK`…), `speechLocale()`; Apple: `apple-prepare`/`ai-transcribe` nesú locale (rozpoznávač sa pri zmene reštartuje), Groq/OpenAI/offline dostanú `language` = prvé 2 znaky.
- Log: Stĺpce › „Oddeľovače scén“ (localStorage `tcSceneSep`=0 → všetky logy v jednom zozname podľa času). `pushState` nesie `flag`/`crew` aj pre iPhone.
- **Archív Rundown Companion** (2.0.36): Súbor/Export › „Archivovať scenár s logmi…“ (`rdArchive`, IPC `rundown-archive`) uloží kópiu scenára s logmi + PDF do `<RUNDOWN APPS>/01 LIBRARY/<knižnica>/ARCHIVE/<scenár>/` (`EXPORT/` pre PDF); pôvodný súbor ostáva.
- **Drag & drop zápisov do scén** (2.0.45): číslo riadku (`td.c-n`, draggable) sa dá presunúť na oddeľovač scény v logu (`tr.scene-sep`, `dataset.scene`) alebo na panel scény (`#scenePanel .sp-head` = aktuálna scéna). Mení `entry.scene` + `e.m`, `setDirty`. Obsluha v `rundown.js` (delegácia na document); drag handle sa nastavuje vo wrapperi `renderTable` pred kontrolou `tcSceneSep`.
- **Scenár z Rundown Companion v iPhone** (iOS 1.53): schéma `tclogger://scenario?n=&d=base64url(zlib(JSON))` (`RundownStore.receive` → otázka, ku ktorej sekvencii → `accept`), súbor je v Documents/Rundown (`RLink.own`). `ioscheck.yml` = iba kompilácia iOS na vetvách claude/** (nič nevydáva).
- 2.0.53 Nastavenia ako v macOS 27: bočný panel `#setTabs` cez celú výšku okna (jednofarebné ikony `.set-ic` – farebné používateľ odmietol), obsah vpravo; poradie Všeobecné, Scenáre, Nextcloud, Živý prepis, Telefón, Timecode, Klapka, Rýchle tlačidlá, Pomoc (vždy posledná). `openSettings(tab, true)` = iba jedna sekcia bez panelu. iPhone: matné sklo `ios/Sources/Glass.swift`.
- 2.0.53 Rozbaľovacie menu = `src/selectmenu.js/.css` (v oboch oknách): vlastná ponuka v štýle macOS nad natívnym `<select>` (hodnota aj udalosti `input/change` ostávajú; klávesnica, písanie, zatvorenie pri posune). Nové `<select>` netreba nijako zapájať.
- 2.0.53 Nastavenia › hľadanie `#setFind` (`setSearch`): bez diakritiky, zhody zo všetkých sekcií pod sebou s názvom sekcie.
- 2.0.53 Okruhy nastavení = sivé karty `.set-card` (skladá ich renderer.js podľa `h3` v každej `.set-page`; želanie používateľa – ako v Rundown Companion).
- **Cloud v iPhone + automatický scenár na Macu** (iOS 1.56, Mac 2.0.54): `ios/Sources/Cloud.swift` = ten istý QR ako Rundown Companion (`rundownapp://pair?s&u&k&l`, WebDAV `remote.php/dav/files/<user>`, Keychain `sk.creativision.tclogger.cloud`), prehliadač `CloudBrowserView` (01 LIBRARY › knižnica › scenáre, iba kind scen), výber → `RIncoming.cloud` → rovnaký dialóg ako pri tclogger:// (pripojiť / nová sekvencia). `RLink.cloud` = cesta súboru v cloude; `RundownStore.saveNow` stiahne čerstvú kópiu, zapíše log (`save`) a PUT-ne späť (offline → lokálna kópia, pri ďalšom uložení sa dorovná). iPhone bez knižnice a Mac pripojenie ostali. Nenetestované na skutočnom cloude ani iPhone.
  Mac: `suggestScenario` v `rundown.js` – sekvencia bez scenára (kontrola raz za sekvenciu, každé 3 s) → zhoda názvu s `.rundown` v `lib.rundownDir` (presná = 3, obsahuje = 2, iba jediný víťaz, nie archív/iný kind, nie už prepojený) → malý toast „Našiel som scenár … [Natiahnuť] ✕“ (`rdSugNo:<seqId>` pamätá odmietnutie); `openRundown({…, attach:true})` pripojí k otvorenej sekvencii bez dialógu.
- Aktualizácie (Mac 2.0.56): `prefs.autoUpdate` (menu „Automatické aktualizácie“, predvolene zapnuté) → po 60 s samo stiahne, reštart až po 10 min nečinnosti a iba keď `window.__busy()` je false (LTC, živý prepis, kamera, video). „Neskôr“ (`update-later`) to zastaví. „Čo je nové“ = poznámky vydaní medzi verziami (`changesOf`).
- **Horná lišta a Rundown Companion** (Mac 2.0.56): kliknutie na názov (`#titleBtn`) pri zapnutom prepojení (Nastavenia › Scenáre › „Prepojenie s Rundown Companion“, localStorage `rdLinkOff`=1 = vypnuté, `window.rdLinkOn()`) otvorí `#rdPick` (rundown.js, `pickDraw`): riadok Deň (dni otvorenej sekvencie), Knižnica (relácie z RC priečinka `lib.rundownDir`), hľadanie, zoznam scenárov (iba kind scen, nie archív); klik = existujúca sekvencia sa otvorí, inak `openRundown({…, fresh:true})` vytvorí novú sekvenciu zo scenára (dni zo scenára). Pri vypnutom prepojení ostáva `#projPop` iba s dvoma poliami: Názov relácie (= `seq.name`) a Výrobný deň / blok (= `day.label`) + malé prepínače; dátum dňa = dnes, názov knižnice sa nezadáva (dialóg Premenovať má len tieto dve polia). `suggestScenario` beží len pri zapnutom prepojení.
- 2.0.67 lišta: ‹ › · prepínač knižnice `#libSw` (iba keď je prepojenie s Rundown Companion a sú knižnice) · „+“ `#btnNewLog` (s RC menu „Nový log – knižnica a scenár“, bez RC rovno nový log) · názov. V menu sú pod každým scenárom jeho dni; štítok LOG iba pri dni so zápismi. Logá: `library.json.logo` = názov súboru v priečinku knižnice, záloha `00 SYSTEM/kniznice.json`.
