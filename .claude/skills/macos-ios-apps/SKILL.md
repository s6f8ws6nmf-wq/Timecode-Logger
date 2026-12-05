---
name: macos-ios-apps
description: Tvorba a vydávanie aplikácií pre macOS (Electron, musí ísť na Big Sur 11) a iOS/iPadOS (SwiftUI, sideload cez Sideloadly) pre CREATIVISION – postupy z Timecode Loggera a Rundown Companion. Použiť pri každej novej Mac/iPhone appke, pri úprave TC Loggera alebo Rundown Companion, pri builde .dmg/.ipa, vydaní verzie a testovaní bez Macu.
---

# macOS + iOS aplikácie (CREATIVISION) – postup

Používateľ píše po slovensky, UI aj odpovede sú po slovensky. Je to TV produkcia (skriptka, producent reality TV).
Vývoj prebieha v cloude **bez Macu** – nič sa nedá spustiť na Macu ani v simulátore. Všetko, čo sa dá, sa overí
v Linuxe (Electron pod xvfb, Chromium/Playwright), Swift sa skompiluje až v GitHub Actions.

## 1. Cieľové zariadenia (nemeniť bez opýtania)
- Mac používateľa: **12" MacBook, Intel Core M, macOS 11.7 Big Sur**. Všetko musí ísť na Big Sur.
  → **Electron 32.3.3** (novšie Electrony Big Sur nepodporujú), natívne binárky s `minos 11.0`.
  → Okno musí fungovať od **~560 px** šírky (Split View), horná časť kompaktná.
- Vydávať **dve verzie Mac appky**: Apple Silicon (arm64) aj Intel (x64).
- iPhone/iPad: **iOS 16+**, SwiftUI, projekt cez **XcodeGen** (`project.yml`), build bez podpisu v GitHub Actions,
  inštalácia cez **Sideloadly** (nie SideStore; podpis na 7 dní). Žiadne entitlementy, ktoré free účet nemá
  (vlastný iCloud kontajner, push, App Groups) – iCloud Drive sa používa cez dokumenty (Files / DocumentGroup).

## 2. Architektúra, ktorá sa osvedčila
- **Jedno jadro v HTML/JS pre všetky platformy**: Mac = Electron okno, iPhone/iPad = `WKWebView` v SwiftUI,
  prehliadač = záloha a testy. Platformové veci (súbory, export, sieť, nastavenia) idú cez jeden most `Host`:
  - Electron: `preload.js` → `contextBridge.exposeInMainWorld('rdHost', …)` → `ipcMain.handle`.
  - iOS: `window.webkit.messageHandlers.host.postMessage({id, cmd, args})`, odpoveď Swift →
    `evaluateJavaScript("Host._reply(id, ok, value)")`. Hodnoty posielať ako JSON (`JSONSerialization`).
  - Všetky metódy mostu berú **jeden objekt** (`save({text})`, `http({url, method, headers, base64})`).
- **Sieťové volania (Groq, Nextcloud, WebDAV) robí natívna strana** (Electron `net`/`fetch` v main, iOS `URLSession`) –
  vo WebView by narazili na CORS.
- **Dátový súbor = JSON** s poľom `format` a `version`, každý objekt má `id` a `m` (čas poslednej zmeny v ms).
  Zlučovanie z dvoch zariadení: novší `m` vyhráva, vymazané = tombstone. Zápis **atomicky** (tmp + rename) a `.bak`.
  Spoločný JS modul písať ako UMD (`module.exports` aj `window.X`), aby ho vedel použiť aj iný projekt (TC Logger).
- **iCloud**: Mac – priečinok `~/Library/Mobile Documents/com~apple~CloudDocs/<Appka>/` (bez entitlementov);
  iOS – `DocumentGroup` + vlastný UTType (`UTExportedTypeDeclarations` + `CFBundleDocumentTypes`,
  `LSSupportsOpeningDocumentsInPlace`, `UISupportsDocumentBrowser`) → súbory z iCloud Drive priamo.
- **AI**: používateľ nechce platiť. Claude **nie cez API** – integrácia cez textový formát (kopírovať/vložiť)
  a skill, ktorý Claude naučí formát. **Groq** je povolený (API kľúč v nastaveniach, OpenAI-kompatibilné
  `https://api.groq.com/openai/v1/chat/completions`, `response_format: {type:"json_object"}`).
  Kľúče nedávať do macOS kľúčenky (ad-hoc podpis → otázka na heslo po každej aktualizácii):
  `app.commandLine.appendSwitch('use-mock-keychain')`, kľúč šifrovať vlastným kľúčom v `userData`.

## 3. UI pravidlá používateľa
- Jednoduché a prehľadné, **žiadny neporiadok**; tlačidlá rovnako veľké; **žiadne emoji na tlačidlách** –
  monochromatické SVG ikony (iOS: SF Symbols).
- Texty po slovensky, správna diakritika a úvodzovky „…“. Dátumy `27. 11. 2026`, dni po slovensky.
- Vrátenie zmien (⌘Z) a toast „Vrátiť“ pri mazaní. Nič sa nezapisuje/neodosiela samo bez kliknutia.
- Názvy exportov podľa projektu, dátum bez pomlčiek: `NANOZE_Penzion_Pod_Lesom_20261205_1548.pdf`
  (čas Europe/Bratislava).
- Export pre Apple Pages = **.docx** (Pages ho otvorí); PDF musí vyzerať ako vzor (A4, okraje ~10 mm).

## 4. Mac – build a vydanie (Electron)
- `package.json`: `electron` 32.3.3 a `@electron/packager` v devDependencies; `main` = `main.js`.
- `electron-packager . "<Názov>" --platform=darwin --arch=x64|arm64 --app-bundle-id=sk.<app> --icon=build/icon.icns
  --extend-info=build/Info.extra.plist --ignore=…` (Info.extra.plist: `CFBundleDocumentTypes`, usage texty).
- Vydanie v **GitHub Actions** na macOS runneri (`macos-15-intel`; ARM runnery často nemajú kapacitu,
  `macos-14` už nie je): `codesign --force --deep -s -` (ad-hoc), `hdiutil create -format UDZO` → DMG,
  `ditto -c -k --keepParent` → ZIP; súbory ako **GitHub Release** (bez Git LFS):
  `https://github.com/<owner>/<repo>/releases/latest/download/<súbor>`.
  (TC Logger to robí inak – z Linuxu `scripts/release-mac.sh`: rcodesign + xorriso, súbory v `download/` v LFS.)
- Prvé spustenie neznámej appky: pravý klik → Otvoriť; ak „je poškodená“: `xattr -cr "/Applications/<App>.app"`.
- Kontrola aktualizácií: `version.json` v repozitári (raw.githubusercontent.com), porovnať verziu, ponúknuť stiahnutie.

## 5. iOS – build a vydanie
- `ios/project.yml` (XcodeGen): `deploymentTarget iOS 16.0`, `CODE_SIGNING_ALLOWED: NO`, `MARKETING_VERSION`,
  `CURRENT_PROJECT_VERSION`, Info.plist vlastnosti priamo v `info.properties`. Zdieľané web súbory pridať ako
  `- path: ../web` s `type: folder` (zachová štruktúru v bundli → `Bundle.main.url(forResource:"web"…)`).
- Workflow: `brew install xcodegen` → `xcodegen generate` → `xcodebuild … -sdk iphoneos CODE_SIGNING_ALLOWED=NO build`
  → `Payload/<App>.app` → `zip -qry <App>.ipa Payload` → upload artifact + GitHub Release.
- Swift sa lokálne skompilovať nedá – po pushi **pozrieť log buildu** (`** BUILD SUCCEEDED **`), chyby opraviť a znova.
  Bez prístupu k Actions logom: `gh run view --log-failed` (ak gh funguje), inak požiadať používateľa o screenshot.
- Pri každej iOS verzii zvýšiť `MARKETING_VERSION`/`CURRENT_PROJECT_VERSION` a napísať `ios/NOVINKY.txt`.
- Opatrne so Swift API novšími ako iOS 16 (`#available`); `WKWebView.isInspectable` je až iOS 16.4.
- WebView: `loadFileURL(index, allowingReadAccessTo: webDir)`; klávesnica a `contenteditable` fungujú;
  `<input type=file accept="image/*">` otvorí fotky; PDF cez `UIPrintPageRenderer` + `viewPrintFormatter()`
  (stránkovanie A4 595×842 pt, hlavička/päta kreslená v `drawHeaderForPage`/`drawFooterForPage`).
  Export súborov: dočasný súbor → `UIActivityViewController` (Uložiť do Súborov, Otvoriť v Pages).

## 6. Testovanie bez Macu
- Web jadro: statický server + Playwright Chromium (predinštalovaný, `require('playwright')`), screenshoty pri šírke
  560 px aj 1280 px a pri šírke iPhonu (390 px), kontrola chýb v konzole.
- Electron: `xvfb-run electron . --remote-debugging-port=9333`, Playwright `chromium.connectOverCDP`.
  Natívne dialógy (confirm, save dialog) test zablokujú – testovať cesty bez nich alebo cez env premenné.
- DOCX: previesť LibreOffice (`soffice --headless --convert-to pdf`) a pozrieť všetky strany; PDF vykresliť
  `pdftoppm -r 70 -png` a skontrolovať vizuálne (osamotené nadpisy, orezané obrázky, prázdne strany).
- Pred odovzdaním: všetky texty po slovensky, žiadne `console.error`, súbor sa po uložení dá znovu otvoriť.

## 7. Git a odovzdanie
- Repozitáre: `s6f8ws6nmf-wq/Timecode-Logger`, `s6f8ws6nmf-wq/Rundown-Companion`.
- Do `CLAUDE.md` v repozitári zapisovať architektúru, úskalia a želania používateľa (ako v TC Loggeri).
- Na konci povedať: čo je hotové a overené, čo nie (napr. iOS build čaká na Actions), odkazy na stiahnutie,
  a ako nainštalovať (Mac: DMG → Aplikácie; iPhone: .ipa cez Sideloadly).
