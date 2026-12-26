const { app, BrowserWindow, ipcMain, dialog, Menu, shell, net, systemPreferences, screen, nativeTheme, powerMonitor } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const QRCode = require('qrcode');
const os = require('os');
const { createLogger } = require('./logger');
const { createOcr } = require('./ocr');
const { createShare } = require('./share');
let share = null;
let ocr = null;
// no macOS keychain: an ad-hoc signed app would ask for the keychain password after every update
// (Chromium's cookie storage of the player window and the saved keys used it)
app.commandLine.appendSwitch('use-mock-keychain');
const log = createLogger(app.getPath('logs'));
process.on('uncaughtException', (e) => { log.error('main', 'uncaughtException: ' + (e && e.stack || e)); });
process.on('unhandledRejection', (e) => { log.error('main', 'unhandledRejection: ' + (e && e.stack || e)); });
const I18N = require('./i18n-dict');
for (const l of ['hu', 'pl', 'de', 'cs']) { try { require('./i18n-' + l + '.js'); } catch (_) {} }
// ---- app language (sk / en): saved in userData, menus and native dialogs follow it ----
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) || {}; } catch (_) {}
const savePrefs = () => { try { fs.writeFileSync(prefsFile(), JSON.stringify(prefs)); } catch (_) {} };
const L = () => I18N.valid(prefs.lang);
const tr = (s) => (L() === 'sk' ? s : I18N.tr(s, L()));
function trOpts(o) {
  if (!o || typeof o !== 'object') return o;
  const c = { ...o };
  for (const k of ['title', 'message', 'detail', 'buttonLabel']) if (typeof c[k] === 'string') c[k] = tr(c[k]);
  if (Array.isArray(c.buttons)) c.buttons = c.buttons.map(tr);
  if (Array.isArray(c.filters)) c.filters = c.filters.map((f) => ({ ...f, name: tr(f.name) }));
  return c;
}
for (const fn of ['showMessageBox', 'showSaveDialog', 'showOpenDialog']) {
  const orig = dialog[fn].bind(dialog);
  dialog[fn] = (a, b) => (b === undefined ? orig(trOpts(a)) : orig(a, trOpts(b)));
}
{ const orig = dialog.showErrorBox.bind(dialog); dialog.showErrorBox = (t, c) => orig(tr(t), tr(c)); }
const autoItem = () => ({ label: 'Automatické aktualizácie', type: 'checkbox', checked: autoUpdate(), click: (it) => { prefs.autoUpdate = it.checked; savePrefs(); if (readyVersion) { if (it.checked) updateReady(readyVersion); else { autoStop(); sendReady(); } } else if (pendingUpdate && !updating) offerUpdate(); } });
function trMenu(items) {
  return items.map((it) => {
    const c = { ...it };
    if (typeof c.label === 'string') c.label = tr(c.label);
    if (Array.isArray(c.submenu)) c.submenu = trMenu(c.submenu);
    return c;
  });
}
function setAboutPanel() {   // menu Timecode Logger › O aplikácii
  app.setAboutPanelOptions({
    applicationName: 'Timecode Logger',
    applicationVersion: app.getVersion(),
    version: '',
    copyright: `© ${new Date().getFullYear()} CREATIVISION s. r. o.`,
    credits: (({ sk: 'Vývojár', hu: 'Fejlesztő', pl: 'Twórca', de: 'Entwickler', cs: 'Vývojář' })[L()] || 'Developer') + ': CREATIVISION s. r. o.\ninfo@creativision.sk',
    authors: ['CREATIVISION s. r. o.'],
    website: 'mailto:info@creativision.sk'
  });
}
const THEMES = ['auto', 'light', 'dark'];
const themeOf = () => (THEMES.includes(prefs.theme) ? prefs.theme : 'auto');
function applyTheme() { nativeTheme.themeSource = themeOf() === 'auto' ? 'system' : themeOf(); }
ipcMain.on('get-theme', (e) => { e.returnValue = themeOf(); });
ipcMain.handle('set-theme', (_e, t) => {
  prefs.theme = THEMES.includes(t) ? t : 'auto'; savePrefs(); applyTheme();
  return themeOf();
});
ipcMain.on('get-lang', (e) => { e.returnValue = L(); });
ipcMain.handle('set-lang', (_e, l) => {
  prefs.lang = I18N.valid(l); savePrefs();
  buildMenu(); setAboutPanel();
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('lang', L());
  return L();
});
const { createPhoneServer } = require('./phone-server');
const { createAppleSpeech } = require('./apple-speech');
const { createRelay, encrypt: relayEncrypt, decrypt: relayDecrypt, RELAY_BASE } = require('./relay');
const { createAI } = require('./ai');
const { createAes67 } = require('./aes67');
const { createDanteClient } = require('./dante-client');

let dante = null;
const { createLocalWhisper } = require('./whisper-local');

let lw = null;

let aes = null;

let ai = null;

let relay = null;
let relayStatus = 'offline';

let phone = null;

let win = null;
let tw = null;   // live transcript window
let forceClose = false;

function send(cmd) { if (win) win.webContents.send('menu', cmd); }

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about', label: 'O aplikácii Timecode Logger' },
        { label: 'Skontrolovať aktualizácie…', click: () => checkForUpdates(true) },
        autoItem(),
        { type: 'separator' },
        { label: 'Nastavenia…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { role: 'hide', label: 'Skryť Timecode Logger' },
        { role: 'hideOthers', label: 'Skryť ostatné' },
        { type: 'separator' },
        { role: 'quit', label: 'Ukončiť Timecode Logger' }
      ]
    }] : []),
    {
      label: 'Súbor',
      submenu: [
        { label: 'Nová knižnica…', click: () => send('newLibrary') },
        { label: 'Otvoriť knižnicu…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { label: 'Importovať starý projekt (.tclog)…', click: () => send('importOld') },
        { type: 'separator' },
        { label: 'Nová sekvencia…', accelerator: 'CmdOrCtrl+Shift+N', click: () => send('newSeq') },
        { label: 'Nový výrobný deň…', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Premenovať / dátum…', click: () => send('rename') },
        { label: 'Importovať TXT do tohto dňa…', accelerator: 'CmdOrCtrl+I', click: () => send('importTxt') },
        { type: 'separator' },
        { label: 'Natiahnuť scenár (Rundown Companion)…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('rundownOpen') },
        { label: 'Prehliadač scenárov…', accelerator: 'CmdOrCtrl+Shift+B', click: () => send('rundownBrowse') },
        { label: 'Nová scéna…', accelerator: 'CmdOrCtrl+Alt+N', click: () => send('rundownNewScene') },
        { label: 'Exportovať scenár s logmi do PDF…', click: () => send('rundownPdf') },
        { label: 'Uložiť scenár s logmi z výroby (.rundown)…', click: () => send('rundownSave') },
        { label: 'Archivovať scenár s logmi (archív Rundown Companion)…', click: () => send('rundownArchive') },
        { type: 'separator' },
        { label: 'Uložiť teraz (ukladá sa aj samo)', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { type: 'separator' },
        { label: 'Exportovať tento deň', submenu: [
          { label: 'Poznámky (TXT)…', accelerator: 'CmdOrCtrl+E', click: () => send('day:txt') },
          { label: 'Prepis (TXT)…', click: () => send('day:transcript') },
          { label: 'Avid Media Composer (.txt)…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('day:avid') },
          { label: 'Adobe Premiere Pro (.xml)…', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('day:premiere') },
          { label: 'DaVinci Resolve (.edl)…', accelerator: 'CmdOrCtrl+Shift+R', click: () => send('day:resolve') }
        ] },
        { label: 'Exportovať celú sekvenciu (súbor za každý deň)', submenu: EXPORT_FORMATS.filter(Boolean).map((f) => ({ label: f[1] + '…', click: () => send('seq:' + f[0]) })) },
        { label: 'Exportovať celú knižnicu', submenu: EXPORT_FORMATS.filter(Boolean).map((f) => ({ label: f[1] + '…', click: () => send('lib:' + f[0]) })) },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Koniec' }])
      ]
    },
    {
      label: 'Upraviť',
      submenu: [
        // ⌘Z: in a text field = undo typing, otherwise = bring back the last deleted log entry
        { label: 'Späť (vrátiť vymazaný zápis)', accelerator: 'CmdOrCtrl+Z', click: (_i, w) => { if (w && win && w === win) send('undo'); else if (w) w.webContents.undo(); } },
        { label: 'Znova', accelerator: isMac ? 'Shift+CmdOrCtrl+Z' : 'CmdOrCtrl+Y', click: (_i, w) => { if (w && win && w === win) send('redo'); else if (w) w.webContents.redo(); } },
        { type: 'separator' },
        { role: 'cut', label: 'Vystrihnúť' }, { role: 'copy', label: 'Kopírovať' }, { role: 'paste', label: 'Vložiť' },
        { role: 'selectAll', label: 'Vybrať všetko' }
      ]
    },
    {
      label: 'Timecode',
      submenu: [
        { label: 'Nastavenia (štítky, živý prepis)…', accelerator: isMac ? undefined : 'CmdOrCtrl+,', click: () => send('settings') },
        { type: 'separator' },
        { label: 'Zapísať timecode', accelerator: 'CmdOrCtrl+Enter', click: () => send('log') },
        { label: 'Nastavenia klapky…', click: () => send('slateSettings') },
        { label: 'Nastaviť timecode…', accelerator: 'CmdOrCtrl+T', click: () => send('setTc') },
        { type: 'separator' },
        { label: 'Synchronizovať na čas dňa', click: () => send('tod') },
        { label: 'Tentacle / LTC vstup…', accelerator: 'CmdOrCtrl+L', click: () => send('ltc') },
        { label: 'AI prepis a návrhy…', accelerator: 'CmdOrCtrl+Shift+A', click: () => send('ai') },
        { label: 'Okno Živý prepis', accelerator: 'CmdOrCtrl+Shift+T', click: () => openTranscriptWindow() },
        { type: 'separator' },
        { label: 'Pripojiť iPhone…', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('phone') }
      ]
    },
    {
      label: 'Okno',
      submenu: [
        { label: 'Rozložiť: hlavné okno vľavo, Živý prepis vpravo', accelerator: 'CmdOrCtrl+Alt+Right', click: () => tileWindows('mainLeft') },
        { label: 'Rozložiť: Živý prepis vľavo, hlavné okno vpravo', accelerator: 'CmdOrCtrl+Alt+Left', click: () => tileWindows('mainRight') },
        { type: 'separator' },
        { label: 'Hlavné okno na ľavú polovicu', click: () => halfWin(win, 'left') },
        { label: 'Hlavné okno na pravú polovicu', click: () => halfWin(win, 'right') },
        { label: 'Hlavné okno na celú plochu', click: () => halfWin(win, 'full') },
        { type: 'separator' },
        { role: 'minimize', label: 'Minimalizovať' },
        { role: 'zoom', label: 'Zväčšiť' },
        { type: 'separator' },
        { role: 'front', label: 'Všetky okná dopredu' }
      ]
    },
    {
      label: 'Pomoc',
      submenu: [
        { label: 'Uložiť diagnostiku na plochu…', click: () => saveDiagnostics() },
        { label: 'Zobraziť logy vo Finderi', click: () => shell.openPath(log.dir) },
        { type: 'separator' },
        ...(isMac ? [] : [{ label: 'Skontrolovať aktualizácie…', click: () => checkForUpdates(true) }, autoItem()]),
        { label: 'Aktualizovať iPhone appku (Sideloadly)…', click: () => iosUpdateFromMenu() },
        { type: 'separator' },
        { label: 'Návod (INSTALACIA.txt)', click: () => shell.openExternal('https://github.com/s6f8ws6nmf-wq/Timecode-Logger/blob/main/download/INSTALACIA.txt') },
        { type: 'separator' },
        { label: 'Napísať vývojárovi (CREATIVISION s. r. o.)…', click: () => shell.openExternal('mailto:info@creativision.sk?subject=' + encodeURIComponent('Timecode Logger ' + app.getVersion())) }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(trMenu(template)));
}

// poloha a veľkosť hlavného okna sa pamätá po poslednom zatvorení
function savedBounds() {
  const b = prefs.winBounds;
  if (!b || !(b.width >= 560) || !(b.height >= 480)) return {};
  try {
    const ok = screen.getAllDisplays().some((d) => { const a = d.workArea;
      return b.x + 80 < a.x + a.width && b.x + b.width - 80 > a.x && b.y >= a.y - 20 && b.y + 60 < a.y + a.height; });
    return ok ? { x: b.x, y: b.y, width: b.width, height: b.height } : { width: b.width, height: b.height };
  } catch (_) { return {}; }
}
function createWindow() {
  const sb = savedBounds();
  win = new BrowserWindow({
    width: 1380,
    height: 860,
    ...sb,
    minWidth: 560,
    minHeight: 480,
    title: 'Timecode Logger',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111317' : '#f5f6f8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  if (prefs.winBounds && prefs.winBounds.max) win.maximize();
  const keepBounds = () => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    prefs.winBounds = { ...win.getNormalBounds(), max: win.isMaximized() }; savePrefs();
  };
  let bt = null;
  const keepSoon = () => { clearTimeout(bt); bt = setTimeout(keepBounds, 600); };
  win.on('resize', keepSoon); win.on('move', keepSoon);

  win.on('close', async (e) => {
    keepBounds();
    if (forceClose) return;
    e.preventDefault();
    // ask whether to keep the live transcript and AI suggestions
    const tc = await win.webContents.executeJavaScript('window.__trCounts && window.__trCounts()').catch(() => null);
    if (tc && (tc.tr || tc.sug)) {
      const q = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['Zachovať', 'Vymazať', 'Zrušiť'],
        defaultId: 0, cancelId: 2,
        message: 'Zachovať živý prepis a návrhy AI?',
        detail: `V knižnici je ${tc.tr} viet živého prepisu a ${tc.sug} návrhov AI. Zápisy v logu ostanú v oboch prípadoch.`
      });
      if (q.response === 2) return;
      if (q.response === 1) await win.webContents.executeJavaScript('window.__clearTranscripts()').catch(() => false);
    }
    const dirty = await win.webContents.executeJavaScript('window.__isDirty && window.__isDirty()').catch(() => false);
    if (!dirty) { forceClose = true; win.close(); return; }
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: ['Uložiť', 'Neukladať', 'Zrušiť'],
      defaultId: 0, cancelId: 2,
      message: 'Projekt obsahuje neuložené zmeny.',
      detail: 'Chcete ich pred zatvorením uložiť?'
    });
    if (r.response === 2) return;
    if (r.response === 0) {
      const ok = await win.webContents.executeJavaScript('window.__saveForClose()').catch(() => false);
      if (!ok) return;
    }
    forceClose = true;
    win.close();
  });
  win.on('closed', () => { win = null; forceClose = false; rendererReady = false; });
}

// ---- IPC ----
// ---- Library file (.tclib): one JSON file with all sequences, days and logs ----
const lastLibFile = () => path.join(app.getPath('userData'), 'last-library.json');
const rememberLib = (p) => { try { fs.writeFileSync(lastLibFile(), JSON.stringify({ path: p })); } catch (_) {} };
function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
// atomic write: never leaves a half-written library behind; keeps one backup per session
const backedUp = new Set();
function writeLibraryFile(p, data) {
  if (!backedUp.has(p) && fs.existsSync(p)) { try { fs.copyFileSync(p, p + '.bak'); } catch (_) {} backedUp.add(p); }
  const tmp = p + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1), 'utf8');
  fs.renameSync(tmp, p);
}
// library id → file, so the iPhone app can sync a library that is not open right now
const libIndexFile = () => path.join(app.getPath('userData'), 'library-index.json');
let libIndex = null;
function registerLib(data, p) {
  if (!data || !data.id || !p) return;
  if (!libIndex) { try { libIndex = readJson(libIndexFile()); } catch (_) { libIndex = {}; } }
  if (libIndex[data.id] === p) return;
  libIndex[data.id] = p;
  try { fs.writeFileSync(libIndexFile(), JSON.stringify(libIndex, null, 1)); } catch (_) {}
}
function libPathFor(id) {
  if (!libIndex) { try { libIndex = readJson(libIndexFile()); } catch (_) { libIndex = {}; } }
  const p = libIndex[id];
  return p && fs.existsSync(p) ? p : null;
}
const LibSync = require('./libsync');
async function syncLibraryFile(b) {
  const now = Date.now();
  let p = libPathFor(b.lib.id), lib, created = false;
  if (p) {
    lib = readJson(p);
    LibSync.merge(lib, b.changes);
  } else {                                     // first sync of a library made on the iPhone: new file next to the others
    lib = LibSync.fromChanges(b.changes && b.changes.lib ? b.changes : { ...(b.changes || {}), lib: b.lib });
    const dir = path.join(app.getPath('documents'), 'Timecode Logger');
    fs.mkdirSync(dir, { recursive: true });
    const base = String(lib.name || 'Knižnica').replace(/[\/\\:*?"<>|]/g, '-').trim() || 'Knižnica';
    p = path.join(dir, base + '.tclib');
    for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} ${i}.tclib`);
    created = true;
  }
  lib.modified = new Date().toISOString();
  writeLibraryFile(p, lib);
  registerLib(lib, p);
  if (created) {
    log.info('kniznica', `z iPhonu prišla nová knižnica (${b.by || '?'})`);
    if (win) win.webContents.send('menu', { libFromPhone: { name: lib.name, path: p, by: b.by || '' } });
  }
  return { ok: true, now, created, changes: LibSync.changesSince(lib, Number(b.since) || 0) };
}
ipcMain.handle('lib-open-path', (_e, p) => {
  try { const data = readJson(p); if (data.kind !== 'library') throw new Error('Toto nie je knižnica.'); rememberLib(p); registerLib(data, p); return { ok: true, data, filePath: p }; }
  catch (err) { dialog.showErrorBox('Chyba', 'Knižnicu sa nepodarilo otvoriť:\n' + err.message); return { ok: false }; }
});
ipcMain.handle('lib-last', () => {
  try {
    const p = readJson(lastLibFile()).path;
    if (p && fs.existsSync(p)) { const data = readJson(p); if (data.kind === 'library') { registerLib(data, p); return { ok: true, data, filePath: p }; } }
  } catch (_) {}
  return { ok: false };
});
ipcMain.handle('lib-create', async (_e, { name, data }) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Kam uložiť novú knižnicu?',
    defaultPath: path.join(app.getPath('documents'), String(name || 'Knižnica').replace(/[\/\\:*?"<>|]/g, '-') + '.tclib'),
    filters: [{ name: 'Knižnica Timecode Logger', extensions: ['tclib'] }]
  });
  if (r.canceled || !r.filePath) return { ok: false };
  try { writeLibraryFile(r.filePath, data); rememberLib(r.filePath); registerLib(data, r.filePath); log.info('kniznica', 'vytvorená'); return { ok: true, data, filePath: r.filePath }; }
  catch (err) { dialog.showErrorBox('Chyba', 'Knižnicu sa nepodarilo vytvoriť:\n' + err.message); return { ok: false }; }
});
ipcMain.handle('lib-open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Otvoriť knižnicu (alebo importovať starý projekt .tclog / TXT)',
    properties: ['openFile'],
    filters: [{ name: 'Knižnica, scenár (Rundown Companion), starý projekt alebo TXT', extensions: ['tclib', 'rundown', 'tclog', 'json', 'txt', 'csv', 'tsv', 'edl'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  if (isRundownFile(r.filePaths[0])) return { ok: true, rundown: true, path: r.filePaths[0], text: fs.readFileSync(r.filePaths[0], 'utf8') };
  if (/\.(txt|csv|tsv|edl)$/i.test(r.filePaths[0])) {             // text files are imported into the selected shoot day
    const buf = fs.readFileSync(r.filePaths[0]);
    let text = new TextDecoder('utf-8').decode(buf);
    if (text.includes('\uFFFD')) { try { text = new TextDecoder('windows-1250').decode(buf); } catch (_) {} }
    return { ok: true, txt: true, files: [{ name: path.basename(r.filePaths[0]), text: text.replace(/^\uFEFF/, '') }] };
  }
  try {
    const data = readJson(r.filePaths[0]);
    if (data.kind === 'library') { rememberLib(r.filePaths[0]); registerLib(data, r.filePaths[0]); return { ok: true, data, filePath: r.filePaths[0] }; }
    if (Array.isArray(data.entries)) return { ok: true, old: true, data };
    throw new Error('Toto nie je súbor Timecode Logger.');
  } catch (err) {
    dialog.showErrorBox('Chyba', 'Súbor sa nepodarilo načítať:\n' + err.message);
    return { ok: false };
  }
});
ipcMain.handle('lib-write', (_e, { filePath, data }) => {
  try { writeLibraryFile(filePath, data); rememberLib(filePath); registerLib(data, filePath); return { ok: true }; }
  catch (err) { log.error('kniznica', 'zápis zlyhal: ' + err.message); return { ok: false, error: err.message }; }
});
// several export files at once (one per shoot day; sub-folders per sequence for the whole library)
// TXT / CSV files to import into the selected shoot day (UTF‑8, or Windows‑1250 from older PCs)
ipcMain.handle('import-txt', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Importovať TXT do vybraného výrobného dňa',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Textové súbory', extensions: ['txt', 'csv', 'tsv', 'text', 'log', 'edl'] }, { name: 'Všetky súbory', extensions: ['*'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  const files = [];
  for (const p of r.filePaths.slice(0, 50)) {
    try {
      const buf = fs.readFileSync(p);
      if (buf.length > 20e6) continue;
      let text = new TextDecoder('utf-8').decode(buf);
      if (text.includes('\uFFFD')) { try { text = new TextDecoder('windows-1250').decode(buf); } catch (_) {} }
      files.push({ name: path.basename(p), text: text.replace(/^\uFEFF/, '') });
    } catch (err) { log.warn('import', path.basename(p) + ': ' + err.message); }
  }
  return { ok: true, files };
});
// Rundown Companion scenario (.rundown, JSON) – default folder = iCloud Drive › Rundown Companion
// Nová štruktúra RUNDOWN APPS: 00 SYSTEM · 01 LIBRARY/<knižnica>/<scenár>/{scenár.rundown, EXPORT} (+ ARCHIVE, CASTING) · 02 LOCATIONS · 03 CREW · 04 STARS.
// Koreň: pref rundownRoot (Súbor › Priečinok RUNDOWN APPS), inak zistený z nastavení Rundown Companion, iCloudu a bežných miest.
const ICLOUD_DIR = path.join(os.homedir(), 'Library', 'Mobile Documents', 'com~apple~CloudDocs');
function appsRoot() {
  const c = [];
  if (prefs.rundownRoot) c.push(prefs.rundownRoot);
  try { const rc = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'Rundown Companion', 'prefs.json'), 'utf8')); if (rc.projectsDir) c.push(rc.projectsDir); } catch (_) {}
  c.push(path.join(ICLOUD_DIR, 'RUNDOWN APPS'), path.join(os.homedir(), 'RUNDOWN APPS'), path.join(app.getPath('documents'), 'RUNDOWN APPS'));
  const ex = c.filter((d) => d && fs.existsSync(d));
  return ex.find((d) => fs.existsSync(path.join(d, '01 LIBRARY'))) || ex[0] || '';
}
const rundownDir = () => {
  const r = appsRoot(); if (r && fs.existsSync(path.join(r, '01 LIBRARY'))) return path.join(r, '01 LIBRARY');
  const ic = path.join(ICLOUD_DIR, 'Rundown Companion'); return r || (fs.existsSync(ic) ? ic : app.getPath('documents'));
};
// exporty a logy patria do zložky scenára: <scenár>/EXPORT (iba keď je scenár vo vlastnej zložke v RUNDOWN APPS)
let rundownCtx = '';
function exportDirFor(file) {
  try {
    const f = file || rundownCtx, r = appsRoot(); if (!f || !r) return '';
    const rel = path.relative(r, f); if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).length < 2) return '';
    const d = path.join(path.dirname(f), 'EXPORT'); fs.mkdirSync(d, { recursive: true }); return d;
  } catch (_) { return ''; }
}
ipcMain.handle('rundown-ctx', (_e, { file }) => { rundownCtx = String(file || ''); return exportDirFor(rundownCtx) || ''; });
ipcMain.handle('rundown-root', () => ({ root: appsRoot(), picked: prefs.rundownRoot || '' }));
ipcMain.handle('rundown-root-pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Priečinok RUNDOWN APPS', defaultPath: appsRoot() || app.getPath('home'), properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  prefs.rundownRoot = r.filePaths[0]; savePrefs(); return prefs.rundownRoot;
});
ipcMain.handle('rundown-open', async () => {
  const r = process.env.TCL_RUNDOWN_OPEN ? { filePaths: [process.env.TCL_RUNDOWN_OPEN] }   // tests: no dialog
    : await dialog.showOpenDialog(win, { title: 'Natiahnuť scenár z Rundown Companion', defaultPath: rundownDir(), properties: ['openFile'], filters: [{ name: 'Scenár (.rundown)', extensions: ['rundown', 'json'] }] });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  try { return { ok: true, path: r.filePaths[0], text: fs.readFileSync(r.filePaths[0], 'utf8') }; } catch (err) { return { ok: false, error: err.message }; }
});
// Saving the log back into a .rundown never drops anything the scenario has: the file is read again from disk and
// only log / prod / status (+ m) of its blocks are written into its raw JSON (by block id), plus the scenes added
// during the shoot. Every other field – also ones this app does not know – stays as it is.
function patchRundownJson(raw, patch) {
  if (!raw || !Array.isArray(raw.days)) throw new Error('Súbor nie je scenár Rundown Companion.');
  const where = new Map();
  for (const d of raw.days) for (const b of (Array.isArray(d.blocks) ? d.blocks : [])) if (b && b.id) where.set(b.id, b);
  let changed = 0;
  const empty = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  for (const [id, p] of Object.entries(patch.blocks || {})) {
    const b = where.get(id); if (!b) continue;
    let diff = false;
    const set = (k, v) => { if (empty(v) && empty(b[k])) return; if (JSON.stringify(v) !== JSON.stringify(b[k])) { if (empty(v)) delete b[k]; else b[k] = v; diff = true; } };
    if ('log' in p) set('log', p.log);                       // the log belongs to the logger
    // what both apps can edit: written only when the logger's change is the newer one
    const ours = !b.m || (p.m || 0) >= b.m;
    if (ours) {
      for (const k of ['prod', 'status', 'title', 'time']) if (k in p) set(k, p[k]);
      if ('chg' in p) {                                     // the "ZMENA NA VÝROBE" field (id tcl-chg); other fields stay
        const fields = Array.isArray(b.fields) ? b.fields.slice() : [];
        const k = fields.findIndex((x) => x && x.id === 'tcl-chg');
        if (p.chg) { if (k < 0) fields.push(p.chg); else fields[k] = p.chg; } else if (k >= 0) fields.splice(k, 1);
        if (JSON.stringify(fields) !== JSON.stringify(b.fields || [])) { b.fields = fields; diff = true; }
      }
      if (p.fromLogger && !b.fromLogger) { b.fromLogger = true; diff = true; }
    }
    if (diff) { if (p.m) b.m = Math.max(b.m || 0, p.m); changed++; }
  }
  // scenes moved during the shoot: their days follow the logger's order (blocks it does not know keep their place)
  for (const [dayId, ids] of Object.entries(patch.order || {})) {
    const day = raw.days.find((d) => d.id === dayId); if (!day || !Array.isArray(day.blocks)) continue;
    const known = new Set(ids);
    const mine = ids.map((id) => day.blocks.find((b) => b && b.id === id)).filter(Boolean);
    const out = []; let k = 0;
    for (const b of day.blocks) { if (b && known.has(b.id)) { if (mine[k]) out.push(mine[k++]); } else out.push(b); }
    while (k < mine.length) out.push(mine[k++]);
    if (out.map((b) => b.id).join() !== day.blocks.map((b) => b && b.id).join()) { day.blocks = out; changed++; }
  }
  for (const nb of patch.newBlocks || []) {           // scenes added during the shoot (TC Logger)
    if (!nb || !nb.block || !nb.block.id || where.has(nb.block.id)) continue;
    let day = raw.days.find((d) => d.id === nb.day);
    if (!day) { day = nb.dayObj ? { ...nb.dayObj, blocks: [] } : null; if (!day) continue; raw.days.push(day); }
    if (!Array.isArray(day.blocks)) day.blocks = [];
    const i = nb.after ? day.blocks.findIndex((b) => b && b.id === nb.after) : -1;
    day.blocks.splice(i >= 0 ? i + 1 : day.blocks.length, 0, nb.block);
    where.set(nb.block.id, nb.block);
    changed++;
  }
  // KLAPKA blocks (type slate) made from this sequence's slates: replaced as a whole – a deleted slate disappears,
  // a changed one is rewritten; the ones of other sequences / made in Rundown Companion stay
  if (patch.slates && patch.slates.seq) {
    const pre = patch.slates.seq + ':', list = patch.slates.list || [], keep = new Set(list.map((x) => x.block.id));
    const ours = (b) => b && b.type === 'slate' && b.fromLogger && /^tcl-sl-/.test(b.id || '') && String(b.src || '').startsWith(pre);
    for (const d of raw.days) {
      if (!Array.isArray(d.blocks)) continue;
      const before = d.blocks.length;
      d.blocks = d.blocks.filter((b) => { if (ours(b) && !keep.has(b.id)) { (raw.gone = raw.gone && typeof raw.gone === 'object' ? raw.gone : {})[b.id] = Date.now(); where.delete(b.id); return false; } return true; });
      if (d.blocks.length !== before) changed++;
    }
    for (const x of list) {
      const nb = x.block, old = where.get(nb.id);
      if (old) {
        let diff = false;
        for (const k of ['tc', 'title', 'text', 'src']) if ((old[k] || '') !== (nb[k] || '')) { old[k] = nb[k]; diff = true; }
        if (diff) { old.m = Date.now(); changed++; }
        continue;
      }
      const day = raw.days.find((d) => d.id === x.day); if (!day) continue;
      if (!Array.isArray(day.blocks)) day.blocks = [];
      const i = x.after ? day.blocks.findIndex((b) => b && b.id === x.after) : -1;
      day.blocks.splice(i >= 0 ? i + 1 : day.blocks.length, 0, Object.assign({}, nb, { m: Date.now() }));
      where.set(nb.id, nb);
      if (raw.gone && raw.gone[nb.id]) delete raw.gone[nb.id];
      changed++;
    }
  }
  return changed;
}
function writeAtomic(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  fs.renameSync(tmp, file);
}
ipcMain.handle('rundown-save', async (_e, { text, patch, defaultPath, name }) => {
  const r = process.env.TCL_RUNDOWN_SAVE ? { filePath: process.env.TCL_RUNDOWN_SAVE } : await dialog.showSaveDialog(win, { title: 'Uložiť scenár s logmi', defaultPath: defaultPath || path.join(rundownDir(), name || 'scenar.rundown'), filters: [{ name: 'Scenár (.rundown)', extensions: ['rundown'] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  try {
    let out = text, mode = 'new';
    if (patch && fs.existsSync(r.filePath)) {
      let raw = null; try { raw = JSON.parse(fs.readFileSync(r.filePath, 'utf8')); } catch (_) {}
      if (raw && Array.isArray(raw.days) && (!patch.id || !raw.id || raw.id === patch.id)) {
        const n = patchRundownJson(raw, patch);
        out = JSON.stringify(raw, null, 1); mode = 'patch:' + n;
      }
    }
    writeAtomic(r.filePath, out); ncSoon();
    log.info('rundown', `uložené (${mode}): ${r.filePath}`);
    return { ok: true, path: r.filePath, mode };
  } catch (err) { return { ok: false, error: err.message }; }
});
// .rundown from the Finder (double-click, Open With, the Dock), the command line or dropped into the window
const isRundownFile = (p) => {
  if (typeof p !== 'string' || !fs.existsSync(p)) return false;
  if (/\.rundown$/i.test(p)) return true;
  if (!/\.json$/i.test(p)) return false;
  try { return readJson(p).format === 'rundown-companion'; } catch (_) { return false; }
};
const pendingRundown = [];
let rendererReady = false;
function deliverRundown(p) {
  if (!isRundownFile(p)) return;
  if (win && !win.isDestroyed() && rendererReady) {
    try { win.webContents.send('rundown-file', { path: p, text: fs.readFileSync(p, 'utf8') }); if (win.isMinimized()) win.restore(); win.show(); } catch (_) {}
  } else pendingRundown.push(p);
}
app.on('open-file', (e, p) => { e.preventDefault(); deliverRundown(p); });       // registered before 'ready'
for (const a of process.argv.slice(1)) if (!a.startsWith('-') && /\.rundown$/i.test(a)) { const p = path.resolve(a); if (isRundownFile(p)) pendingRundown.push(p); }
ipcMain.handle('rundown-pending', () => {
  rendererReady = true;
  if (pendingRundown.length) log.info('rundown', 'otvorené z Findera / príkazového riadka: ' + pendingRundown.join(', '));
  return pendingRundown.splice(0).filter((p) => fs.existsSync(p)).map((p) => ({ path: p, text: fs.readFileSync(p, 'utf8') }));
});
ipcMain.handle('rundown-read', (_e, p) => { try { if (!isRundownFile(p)) return { ok: false, error: 'Toto nie je scenár (.rundown).' }; return { ok: true, path: p, text: fs.readFileSync(p, 'utf8') }; } catch (err) { return { ok: false, error: err.message }; } });
// the scenario files changed (edited in Rundown Companion, synced by iCloud) → the scene panel updates
const rundownWatched = new Set();
ipcMain.handle('rundown-watch', (_e, { path: f, paths }) => {
  const want = new Set((paths || [f]).filter((p) => p && fs.existsSync(p)));
  for (const p of rundownWatched) if (!want.has(p)) { fs.unwatchFile(p); rundownWatched.delete(p); }
  for (const p of want) {
    if (rundownWatched.has(p)) continue;
    rundownWatched.add(p);
    fs.watchFile(p, { interval: 2000 }, (cur, prev) => {
      if (cur.mtimeMs === prev.mtimeMs || !win || win.isDestroyed()) return;
      try { win.webContents.send('rundown-changed', { path: p, text: fs.readFileSync(p, 'utf8') }); } catch (_) {}
    });
  }
  return true;
});
// library linked with a folder of scenarios: every .rundown in it (and its sub-folders) for the scenario browser
ipcMain.handle('rundown-list', (_e, { dir }) => {
  const root = dir && fs.existsSync(dir) ? dir : rundownDir();
  const out = [], libs = new Map();
  const SKIP = /^(\.|00 SYSTEM$|04 SYSTEM$|EXPORT$|CASTING$|02 LOCATIONS$|03 CREW$|04 STARS$|02 ADDRESSBOOK$|Nextcloud-kos$|iCloud-kos$)/i;
  const ARC = /(^|[\\/])(ARCHIVE|Archív|Archiv|03 Archive)([\\/]|$)/i;
  const libColor = (n) => { try { return JSON.parse(fs.readFileSync(path.join(fs.existsSync(path.join(root, '01 LIBRARY')) ? path.join(root, '01 LIBRARY') : root, n, 'library.json'), 'utf8')).color || ''; } catch (_) { return ''; } };
  // logo knižnice ako v Rundown Companion: library.json {logo: 'logo.png'} = súbor v priečinku knižnice; inak zo spoločných nastavení 00 SYSTEM/kniznice.json
  const inLib = fs.existsSync(path.join(root, '01 LIBRARY')) ? path.join(root, '01 LIBRARY') : root;
  const dataImg = (x) => (typeof x === 'string' && x.startsWith('data:image/') ? x : '');
  const libKey = (x) => String(x || '').normalize('NFC').toUpperCase().trim();
  let shared = null;
  const libLogo = (n) => {
    try {
      const d = path.join(inLib, n), l = JSON.parse(fs.readFileSync(path.join(d, 'library.json'), 'utf8')).logo;
      if (dataImg(l)) return l;
      if (l && path.basename(l) === l) return `data:image/${/\.png$/i.test(l) ? 'png' : 'jpeg'};base64,` + fs.readFileSync(path.join(d, l)).toString('base64');
    } catch (_) {}
    if (!shared) { shared = {}; for (const f of [path.join(inLib, '..', '00 SYSTEM', 'kniznice.json'), path.join(root, '00 SYSTEM', 'kniznice.json')]) { try { shared = JSON.parse(fs.readFileSync(f, 'utf8')).libs || {}; break; } catch (_) {} } }
    return dataImg((shared[libKey(n)] || {}).logo);
  };
  const walk = (d, depth) => {
    let items = []; try { items = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const it of items) {
      const p = path.join(d, it.name);
      if (it.isDirectory() && depth < 6 && !SKIP.test(it.name)) walk(p, depth + 1);
      else if (it.isFile() && /\.rundown$/i.test(it.name)) {
        try {
          const j = JSON.parse(fs.readFileSync(p, 'utf8')), st = fs.statSync(p);
          const days = Array.isArray(j.days) ? j.days : [];
          const rel = path.relative(root, p), seg = rel.split(path.sep);
          const lib = (seg[0] === '01 LIBRARY' && seg.length > 2 ? seg[1] : (seg.length > 1 && !/^(ARCHIVE|Archív|Archiv|03 Archive)$/i.test(seg[0]) ? seg[0] : '')) || j.show || 'Bez relácie';
          const pad = (v) => (String(v).length < 2 ? '0' + v : String(v));
          const ep = j.season || j.episode ? `S${j.season ? pad(j.season) : 'xx'}E${j.episode ? pad(j.episode) : 'xx'}` : '';
          const logs = days.some((x) => (x.blocks || []).some((b) => b && Array.isArray(b.log) && b.log.length));
          const L = libs.get(lib) || { name: lib, color: libColor(lib), logo: libLogo(lib), count: 0 }; L.count++; libs.set(lib, L);
          out.push({ path: p, rel, lib, archived: ARC.test(rel), ep, logs, kind: j.kind || '', work: !!j.work, final: !!j.final, id: j.id || '', show: j.show || '', title: j.title || it.name.replace(/\.rundown$/i, ''),
            days: days.map((x) => [x.label, x.date].filter(Boolean).join(' · ')), dayIds: days.map((x) => x.id || ''), dayLogs: days.map((x) => (x.blocks || []).reduce((a, b) => a + (b && Array.isArray(b.log) ? b.log.length : 0), 0)), scenes: days.reduce((a, x) => a + (x.blocks || []).filter((b) => b && (b.type === 'scene' || b.type === 'tmz')).length, 0), mtime: st.mtimeMs });
        } catch (_) {}
      }
    }
  };
  walk(root, 0);
  out.sort((a, b) => b.mtime - a.mtime);
  return { dir: root, items: out, libs: [...libs.values()].sort((a, b) => a.name.localeCompare(b.name, 'sk')), icloud: root.startsWith(ICLOUD_DIR) };
});
ipcMain.handle('rundown-pick-dir', async (_e, { dir }) => {
  const r = await dialog.showOpenDialog(win, { title: 'Priečinok so scenármi (Rundown Companion)', defaultPath: dir || rundownDir(), properties: ['openDirectory'] });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});
ipcMain.handle('rundown-default-dir', () => rundownDir());
// ---- Nextcloud (WebDAV) synchronizácia priečinka RUNDOWN APPS – rovnaká ako v Rundown Companion (ETag, zlúčenie, nič sa nestratí) ----
// prefs.nc = { server, user, key (zašifrované ai.js), on }.  Heslo aplikácie (Nextcloud › Nastavenia › Zabezpečenie) – bez kľúčenky macOS.
let syncSrv = null, ncLast = { state: 'off', at: 0, msg: '' };
const ncRoot = () => { let r = appsRoot(); if (!r) { r = path.join(fs.existsSync(ICLOUD_DIR) ? ICLOUD_DIR : app.getPath('documents'), 'RUNDOWN APPS'); fs.mkdirSync(r, { recursive: true }); prefs.rundownRoot = r; savePrefs(); } return r; };
const ncCreds = () => { const n = prefs.nc; if (!n || !n.server || !n.user || !n.key) return null; const pass = ai ? ai.open(n.key) : ''; return pass ? { server: n.server, user: n.user, pass } : null; };
function getSync() {
  if (!syncSrv) syncSrv = require('./sync.js').createSync({
    RD: require('./rundown-model.js'), fetch: (u, o) => net.fetch(u, o), writeAtomic,
    getConf: () => (prefs.nc && prefs.nc.on && ncCreds() ? { on: true, root: '/RUNDOWN APPS', libs: [] } : null),
    getCreds: ncCreds, localRoot: ncRoot,
    stateFile: path.join(app.getPath('userData'), 'ncsync-state.json'), trashDir: path.join(app.getPath('userData'), 'Nextcloud-kos'),
    onLocalWrite: () => {},
    onStatus: (s) => { ncLast = s; if (win && !win.isDestroyed()) win.webContents.send('nc-status', s); if (s.state === 'ok' && (s.down || s.merged || s.del) && win && !win.isDestroyed()) win.webContents.send('nc-changed', s); },
  });
  return syncSrv;
}
let ncTimer = null;
const ncSoon = () => { if (prefs.nc && prefs.nc.on) getSync().soon(); };
const ncSchedule = () => { clearInterval(ncTimer); if (prefs.nc && prefs.nc.on) { ncTimer = setInterval(() => getSync().now(), 120000); getSync().soon(1500); } };
const ncInfo = () => ({ server: (prefs.nc && prefs.nc.server) || '', user: (prefs.nc && prefs.nc.user) || '', has: !!ncCreds(), on: !!(prefs.nc && prefs.nc.on), root: appsRoot(), status: ncLast });
ipcMain.handle('nc-get', () => ncInfo());
// test of the login (PROPFIND on the user's WebDAV root); saves only when it works
ipcMain.handle('nc-login', async (_e, { server, user, pass, on }) => {
  server = String(server || '').trim(); user = String(user || '').trim();
  if (!/^https?:\/\//i.test(server)) server = 'https://' + server;
  const old = prefs.nc || {}, password = pass || (old.key && ai ? ai.open(old.key) : '');
  if (!server || !user || !password) return { ok: false, error: 'Vyplňte adresu servera, meno a heslo aplikácie.' };
  try {
    const base = server.replace(/\/+$/, '').replace(/\/index\.php$/, '') + '/remote.php/dav/files/' + encodeURIComponent(user) + '/';
    const r = await net.fetch(base, { method: 'PROPFIND', headers: { Authorization: 'Basic ' + Buffer.from(user + ':' + password).toString('base64'), Depth: '0', 'OCS-APIRequest': 'true' } });
    if (r.status === 401 || r.status === 403) return { ok: false, error: 'Nextcloud odmietol prihlásenie – použite heslo aplikácie (Nextcloud › Nastavenia › Zabezpečenie › Vytvoriť nové heslo aplikácie).' };
    if (r.status !== 207) return { ok: false, error: `Server odpovedal HTTP ${r.status} – skontrolujte adresu (napr. https://cloud.firma.sk).` };
  } catch (err) { return { ok: false, error: 'Server sa nedá dosiahnuť: ' + err.message }; }
  prefs.nc = { server: server.replace(/\/+$/, ''), user, key: ai.seal(password), on: !!on }; savePrefs(); ncRoot(); ncSchedule();
  return { ok: true, info: ncInfo() };
});
ipcMain.handle('nc-set-on', (_e, on) => { if (!prefs.nc) return ncInfo(); prefs.nc.on = !!on; savePrefs(); if (!on) { ncLast = { state: 'off', at: 0, msg: '' }; } ncSchedule(); return ncInfo(); });
ipcMain.handle('nc-logout', () => { delete prefs.nc; savePrefs(); clearInterval(ncTimer); ncLast = { state: 'off', at: 0, msg: '' }; try { getSync().reset(); } catch (_) {} return ncInfo(); });
ipcMain.handle('nc-now', () => (prefs.nc && prefs.nc.on ? getSync().now() : ncLast));

// linked library: the log goes into the scenario file by itself (same safe patch as Uložiť, no dialog)
ipcMain.handle('rundown-patch', (_e, { path: f, patch }) => {
  try {
    if (!f || !fs.existsSync(f)) return { ok: false, error: 'Súbor scenára sa nenašiel.' };
    const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (patch.id && raw.id && raw.id !== patch.id) return { ok: false, error: 'V súbore je iný scenár.' };
    const n = patchRundownJson(raw, patch);
    if (n) { writeAtomic(f, JSON.stringify(raw, null, 1)); ncSoon(); }
    return { ok: true, changed: n };
  } catch (err) { return { ok: false, error: err.message }; }
});
// scenario with logs → PDF (the same print layout as Rundown Companion: print.js)
async function pdfOfHtml(html, watermark, footer) {
  const tmp = path.join(os.tmpdir(), 'tcl-rundown-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6) + '.html');
  fs.writeFileSync(tmp, html);
  const pw = new BrowserWindow({ show: false });
  try {
    await pw.loadFile(tmp);
    await new Promise((r) => setTimeout(r, 400));
    const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return await pw.webContents.printToPDF({
      pageSize: 'A4', printBackground: true, displayHeaderFooter: true,
      margins: { top: 0.55, bottom: 0.55, left: 0.39, right: 0.39 },
      headerTemplate: `<div style="width:100%;font-family:Arial,Helvetica;font-size:8px;font-weight:bold;color:#B01C1C;padding-left:10mm">${esc(watermark)}</div>`,
      footerTemplate: `<div style="width:100%;box-sizing:border-box;font-family:Arial,Helvetica;font-size:8px;color:#888;padding:0 10mm;display:flex;justify-content:space-between"><span>${esc(footer)}</span><span>STRANA <span class="pageNumber"></span> z <span class="totalPages"></span></span></div>`,
    });
  } finally { pw.destroy(); fs.unlink(tmp, () => {}); }
}
// parts = [{ html, footer }] – every part (title block, each day, props) is printed with its own footer (scenario · day) and merged
function toWin(o) { try { if (win && !win.isDestroyed()) win.webContents.send('menu', o); } catch (_) {} }
async function makeRundownPdf(html, watermark, parts) {
  if (!Array.isArray(parts) || !parts.length) return pdfOfHtml(html, watermark, '');
  const { PDFDocument } = require('pdf-lib');
  const out = await PDFDocument.create();
  try {
    let i = 0;
    for (const pt of parts) {
      toWin({ prog: { key: 'pdf', text: `Pripravujem PDF… ${i + 1} / ${parts.length}`, pct: Math.round(i / parts.length * 100) } });
      const src = await PDFDocument.load(await pdfOfHtml(pt.html, watermark, pt.footer));
      for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
      i++;
    }
    toWin({ prog: { key: 'pdf', text: 'Skladám PDF…', pct: 100 } });
    return Buffer.from(await out.save());
  } finally { toWin({ prog: { key: 'pdf', pct: -1 } }); }
}
// preview: the same PDF as the export, returned as bytes (shown in the "Náhľad exportu" window)
ipcMain.handle('rundown-pdf-bytes', async (_e, { html, watermark, parts }) => {
  try { return { ok: true, bytes: await makeRundownPdf(html, watermark, parts) }; } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('rundown-pdf', async (_e, { html, name, watermark, dir, parts }) => {
  try {
    const pdf = await makeRundownPdf(html, watermark, parts);
    const r = process.env.TCL_RUNDOWN_PDF ? { filePath: process.env.TCL_RUNDOWN_PDF }
      : await dialog.showSaveDialog(win, { title: 'Exportovať scenár s logmi (PDF)', defaultPath: path.join(exportDirFor() || (dir && fs.existsSync(dir) ? dir : rundownDir()), name || 'scenar.pdf'), filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, pdf); ncSoon();
    if (!process.env.TCL_RUNDOWN_PDF) shell.openPath(r.filePath);
    return { ok: true, path: r.filePath };
  } catch (err) { return { ok: false, error: err.message }; }
});
// Export do archívu Rundown Companion: <RUNDOWN APPS>/01 LIBRARY/<knižnica>/ARCHIVE/<scenár>/<scenár>.rundown (+ EXPORT/<scenár>.pdf)
ipcMain.handle('rundown-archive', async (_e, { text, html, name, show, watermark, parts }) => {
  try {
    const root = appsRoot();
    if (!root) return { ok: false, error: 'Nenašiel som priečinok RUNDOWN APPS – nastavte ho v Nastaveniach › Scenáre.' };
    const safe = (s) => String(s || '').replace(/[\/\\:*?"<>|]/g, '-').replace(/^\.+/, '_').trim();
    const clean = safe(name) || 'Scenar';
    const dir = path.join(root, '01 LIBRARY', safe(show) || 'Bez relácie', 'ARCHIVE', clean);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, clean + '.rundown');
    writeAtomic(file, text);
    let pdf = '';
    if (html) {
      fs.mkdirSync(path.join(dir, 'EXPORT'), { recursive: true });
      pdf = path.join(dir, 'EXPORT', clean + '.pdf');
      fs.writeFileSync(pdf, await makeRundownPdf(html, watermark, parts));
    }
    ncSoon();
    log.info('rundown', `archív: ${file}`);
    if (!process.env.TCL_RUNDOWN_ARCHIVE_TEST) shell.showItemInFolder(file);
    return { ok: true, path: file, pdf, dir };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('rundown-url', (_e, { url: u }) => { if (/^(https?|mailto):/i.test(String(u))) shell.openExternal(String(u)); });
ipcMain.handle('export-many', async (_e, { files, title }) => {
  const r = await dialog.showOpenDialog(win, { title: title || 'Vyberte priečinok', properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Exportovať sem' });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  const dir = r.filePaths[0];
  try {
    for (const f of files) {
      const rel = String(f.path).split('/').map((x) => x.replace(/[\\:*?"<>|]/g, '-').replace(/^\.+/, '_')).join(path.sep);
      const target = path.join(dir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.text, 'utf8');
    }
    return { ok: true, dir };
  } catch (err) { dialog.showErrorBox('Chyba', 'Export zlyhal:\n' + err.message); return { ok: false }; }
});

ipcMain.handle('ask-export', async () => {
  const r = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Poznámky (TXT)', 'Avid Media Composer', 'Adobe Premiere Pro', 'DaVinci Resolve', 'Neexportovať'],
    defaultId: 0, cancelId: 4,
    message: 'Projekt bol uložený.',
    detail: 'Chcete vyexportovať poznámky (.txt) alebo markery pre strižňu?'
  });
  return ['txt', 'avid', 'premiere', 'resolve', null][r.response];
});

// native drop-down menu under the "Export markerov" button
const EXPORT_FORMATS = [
  ['txt', 'Poznámky – textový súbor (.txt)'], ['transcript', 'Prepis reči s timecodmi (.txt)'], null,
  ['avid', 'Markery: Avid Media Composer (.txt)'], ['premiere', 'Markery: Adobe Premiere Pro (.xml)'], ['resolve', 'Markery: DaVinci Resolve (.edl)']
];
const exportItems = (scope, pick) => EXPORT_FORMATS.map((f) => (f ? { label: f[1], click: () => pick(scope + ':' + f[0]) } : { type: 'separator' }));
ipcMain.handle('marker-menu', (_e, { x, y, day, seq, filter, hasRundown }) => new Promise((resolve) => {
  let picked = null;
  const pick = (v) => { picked = v; };
  const flt = (id, label) => ({ label, type: 'radio', checked: (filter || 'all') === id, click: () => pick('filter:' + id) });
  const m = Menu.buildFromTemplate(trMenu([
    { label: 'Čo exportovať', enabled: false },
    flt('all', 'Všetko'), flt('slates', 'Iba klapky'), flt('logs', 'Iba logy bez klapiek'),
    { type: 'separator' },
    { label: `Tento deň${day ? ' (' + day + ')' : ''}`, enabled: false },
    ...exportItems('day', pick),
    { type: 'separator' },
    { label: `Celá sekvencia${seq ? ' (' + seq + ')' : ''} – súbor za každý deň`, submenu: exportItems('seq', pick) },
    { label: 'Celá knižnica – priečinok za každú sekvenciu', submenu: exportItems('lib', pick) },
    { type: 'separator' },
    { label: hasRundown ? 'Scenár s logmi – PDF…' : 'Log ako scenár – PDF…', click: () => pick('rd:pdf') },
    { label: hasRundown ? 'Scenár s logmi – súbor pre Rundown Companion (.rundown)…' : 'Log ako scenár – súbor pre Rundown Companion (.rundown)…', click: () => pick('rd:save') },
    { label: 'Archivovať scenár s logmi – archív Rundown Companion…', click: () => pick('rd:archive') }
  ]));
  m.popup({ window: win, x: Math.round(x), y: Math.round(y), callback: () => setTimeout(() => resolve(picked), 0) });
}));

// ---- Player window: any web page with a video (Vimeo, YouTube, …); the app follows the video position ----
let pw = null, pwTimer = null;
const FIND_VIDEO = `(() => {
  const vs = [...document.querySelectorAll('video')].filter((v) => v.readyState > 0 || v.currentTime > 0);
  if (!vs.length) return null;
  vs.sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight));
  const v = vs.find((x) => !x.paused) || vs[0];
  return { t: v.currentTime, playing: !v.paused && !v.ended && v.readyState > 2, rate: v.playbackRate, duration: isFinite(v.duration) ? v.duration : 0 };
})()`;
async function pollPlayer() {
  if (!pw || pw.isDestroyed() || !win) return;
  let res = null;
  try {
    const frames = pw.webContents.mainFrame.framesInSubtree;
    for (const f of frames) {
      try { const r = await f.executeJavaScript(FIND_VIDEO); if (r && (!res || (r.playing && !res.playing))) res = r; } catch (_) {}
    }
  } catch (_) {}
  if (win && !win.isDestroyed()) win.webContents.send('web-player', res ? { ...res, at: Date.now() } : { found: false });
}
ipcMain.on('web-player-open', (_e, url) => {
  if (!/^https?:\/\//i.test(url)) return;
  if (!pw || pw.isDestroyed()) {
    pw = new BrowserWindow({ width: 960, height: 600, title: 'Prehrávač – Timecode Logger', backgroundColor: '#000',
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    pw.webContents.setWindowOpenHandler(({ url: u }) => { pw.loadURL(u); return { action: 'deny' }; });
    pw.on('closed', () => { clearInterval(pwTimer); pwTimer = null; pw = null; if (win && !win.isDestroyed()) win.webContents.send('web-player', { closed: true }); });
  }
  pw.loadURL(url).catch((err) => log.warn('video', 'stránka sa nenačítala: ' + err.message));
  pw.show();
  clearInterval(pwTimer); pwTimer = setInterval(pollPlayer, 120);
  log.info('video', 'prehrávač – webová stránka');
});
ipcMain.on('web-player-close', () => { if (pw && !pw.isDestroyed()) pw.close(); });

// actions from Settings › Pomoc / Všeobecné
ipcMain.handle('app-info', () => ({ version: app.getVersion() }));
// slate: output volume to the given level (macOS), returns the previous level
ipcMain.handle('set-volume', async (_e, v) => {
  if (process.platform !== 'darwin') return null;
  const { execFile } = require('child_process');
  const osa = (script) => new Promise((res) => execFile('osascript', ['-e', script], (err, out) => res(err ? null : String(out).trim())));
  const prev = await osa('output volume of (get volume settings)');
  const lvl = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  await osa(`set volume output volume ${lvl}` + (lvl > 0 ? ' without output muted' : ''));
  return prev != null && prev !== '' && !isNaN(Number(prev)) ? Number(prev) : null;
});
ipcMain.handle('help-action', (_e, what) => {
  if (what === 'updates') return checkForUpdates(true);
  if (what === 'logs') return shell.openPath(log.dir);
  if (what === 'guide') return shell.openExternal('https://github.com/s6f8ws6nmf-wq/Timecode-Logger/blob/main/download/INSTALACIA.txt');
  if (what === 'mail') return shell.openExternal('mailto:info@creativision.sk?subject=' + encodeURIComponent('Timecode Logger ' + app.getVersion()));
  return null;
});

ipcMain.handle('tc-menu', (_e, { x, y, ltc, video, compact }) => new Promise((resolve) => {
  let picked = null;
  const p = (v) => () => { picked = v; };
  const nud = (label, kind, v) => ({ label, click: p(`nudge:${kind}:${v}`) });
  const m = Menu.buildFromTemplate(trMenu([
    { label: 'Nastaviť TC…', click: p('setTc') },
    { label: 'Čas dňa', click: p('tod') },
    { label: 'Od nuly', click: p('zero') },
    { type: 'separator' },
    { label: 'Z kamery…', click: p('cam') },
    { label: 'Z videa…', type: 'checkbox', checked: !!video, click: p('video') },
    { label: 'Tentacle (LTC)…', type: 'checkbox', checked: !!ltc, click: p('ltc') },
    { type: 'separator' },
    { label: 'Posunúť timecode', submenu: [
      nud('+1 snímka', 'f', 1), nud('−1 snímka', 'f', -1), { type: 'separator' },
      nud('+1 s', 's', 1), nud('−1 s', 's', -1), nud('+1 min', 's', 60), nud('−1 min', 's', -60), nud('+1 h', 's', 3600), nud('−1 h', 's', -3600)
    ] },
    { type: 'separator' },
    { label: 'Kompaktné zobrazenie', type: 'checkbox', checked: !!compact, click: p('compact') }
  ]));
  m.popup({ window: win, x: Math.round(x), y: Math.round(y), callback: () => setTimeout(() => resolve(picked), 0) });
}));

ipcMain.handle('export-txt', async (_e, { text, suggestedName, title, ext, filterName }) => {
  ext = ext || 'txt';
  const r = await dialog.showSaveDialog(win, {
    title: title || 'Exportovať poznámky',
    defaultPath: path.join(exportDirFor() || '', (suggestedName || 'Poznamky') + '.' + ext).replace(/^[\/\\]/, ''),
    filters: [{ name: filterName || 'Textový súbor', extensions: [ext] }]
  });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.writeFileSync(r.filePath, text, 'utf8');
  return { ok: true, filePath: r.filePath };
});

ipcMain.handle('confirm', async (_e, { message, detail, buttons }) => {
  if (process.env.TCL_TEST_CONFIRM) return Number(process.env.TCL_TEST_CONFIRM);      // tests: no dialog
  const r = await dialog.showMessageBox(win, {
    type: 'question', buttons: buttons || ['OK', 'Zrušiť'],
    defaultId: 0, cancelId: (buttons || [1, 1]).length - 1, message, detail
  });
  return r.response;
});

// ---- window tiling without Split View (works even when 'Displays have separate Spaces' is off) ----
function halfWin(w, side, display) {
  if (!w) return;
  if (w.isFullScreen()) w.setFullScreen(false);
  if (w.isMaximized()) w.unmaximize();
  const wa = (display || screen.getDisplayMatching(w.getBounds())).workArea;
  const half = Math.floor(wa.width / 2);
  const b = side === 'left' ? { x: wa.x, y: wa.y, width: half, height: wa.height }
    : side === 'right' ? { x: wa.x + half, y: wa.y, width: wa.width - half, height: wa.height }
    : { x: wa.x, y: wa.y, width: wa.width, height: wa.height };
  w.setBounds(b, true);
}
function tileWindows(mode) {
  if (!win) return;
  const display = screen.getDisplayMatching(win.getBounds());
  openTranscriptWindow();
  setTimeout(() => {
    halfWin(win, mode === 'mainRight' ? 'right' : 'left', display);
    if (tw) { halfWin(tw, mode === 'mainRight' ? 'left' : 'right', display); tw.show(); }
    log.info('okno', 'rozloženie okien: ' + mode);
  }, tw ? 0 : 400);
}
ipcMain.on('tile-windows', (_e, mode) => tileWindows(mode || 'mainLeft'));

// ---- live transcript window ----
const twFile = () => path.join(app.getPath('userData'), 'transcript-window.json');
function twCfg() { try { return JSON.parse(fs.readFileSync(twFile(), 'utf8')) || {}; } catch (_) { return {}; } }
function saveTwCfg(patch) { try { fs.writeFileSync(twFile(), JSON.stringify({ ...twCfg(), ...patch })); } catch (_) {} }
function openTranscriptWindow() {
  if (tw) { tw.show(); tw.focus(); return; }
  const c = twCfg();
  const b = c.bounds || {};
  tw = new BrowserWindow({
    x: b.x, y: b.y, width: b.width || 820, height: b.height || 820, minWidth: 420, minHeight: 380,
    title: 'Živý prepis – Timecode Logger', backgroundColor: nativeTheme.shouldUseDarkColors ? '#0d0f13' : '#f5f6f8',
    alwaysOnTop: c.onTop !== false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  if (c.onTop !== false) tw.setAlwaysOnTop(true, 'floating');
  tw.loadFile(path.join(__dirname, 'transcript.html'));
  const keep = () => { if (tw && !tw.isMinimized()) saveTwCfg({ bounds: tw.getBounds() }); };
  tw.on('resize', keep); tw.on('move', keep);
  // macOS will not tile / full-screen a floating window → drop "always on top" while tiled or full screen
  tw.on('enter-full-screen', () => { if (tw) tw.setAlwaysOnTop(false); });
  tw.on('leave-full-screen', () => { if (tw && twCfg().onTop !== false) tw.setAlwaysOnTop(true, 'floating'); });
  tw.on('close', () => { if (!quitting) saveTwCfg({ open: false }); });
  tw.on('closed', () => { tw = null; });
  saveTwCfg({ open: true });
}
let quitting = false;
app.on('before-quit', () => { quitting = true; });
ipcMain.handle('tw-ontop', (_e, on) => { if (tw) tw.setAlwaysOnTop(!!on, 'floating'); saveTwCfg({ onTop: !!on }); return !!on; });
ipcMain.handle('tw-cfg', () => twCfg());
ipcMain.on('tw-cmd', (_e, cmd) => { if (win) win.webContents.send('tw-cmd', cmd); if (cmd && cmd.type === 'focusMain' && win) win.focus(); });
ipcMain.on('tw-state', (_e, st) => { if (tw) tw.webContents.send('tw-state', st); });
ipcMain.on('open-tw', () => openTranscriptWindow());

// ---- Project browser (phone) ----
const remoteWaits = new Map();
function askRenderer(msg) {
  return new Promise((resolve) => {
    if (!win) return resolve({ ok: false, error: 'Okno aplikácie nie je otvorené.' });
    const reqId = crypto.randomBytes(6).toString('hex');
    const t = setTimeout(() => { remoteWaits.delete(reqId); resolve({ ok: false, error: 'Mac neodpovedal.' }); }, 20000);
    remoteWaits.set(reqId, ({ reqId: _id, ...r }) => { clearTimeout(t); resolve(r); });
    win.webContents.send('remote-project', { ...msg, reqId });
  });
}
ipcMain.on('remote-project-done', (_e, r) => { const f = r && remoteWaits.get(r.reqId); if (f) { remoteWaits.delete(r.reqId); f(r); } });
// Library for the phones. iPhone app (pairing token): the whole library, switching moves the Mac too.
// Web / share link: only the sequence that is open on the Mac (view + export of its days).
const libraryForPhone = {
  tree(scope) {
    const t = liveState.tree;
    if (!t) return { error: 'Na Macu nie je otvorená žiadna knižnica.' };
    if (scope === 'library') return t;
    return { ...t, sequences: t.sequences.filter((q) => q.id === t.current.seq) };
  },
  async day(seq, day, scope) {
    const t = liveState.tree;
    if (!t) return { ok: false, error: 'Na Macu nie je otvorená žiadna knižnica.' };
    if (scope !== 'library' && seq !== t.current.seq) return { ok: false, error: 'Táto sekvencia nie je otvorená na Macu.' };
    return askRenderer({ action: 'getDay', seq, day });
  },
  // a library from the iPhone app: the open one is merged live, any other library file directly
  async sync(b, scope) {
    if (scope !== 'library') return { ok: false, error: 'Synchronizácia je len pre spárovaný iPhone.' };
    if (!b || !b.lib || typeof b.lib.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(b.lib.id)) return { ok: false, error: 'Neplatná knižnica.' };
    const openId = String(liveState.projectId || '').split(':')[0];
    if (openId && openId === b.lib.id) {
      const r = await askRenderer({ action: 'sync', body: b });
      if (!r.notOpen) return r;
    }
    try { return await syncLibraryFile(b); } catch (err) { log.error('kniznica', 'synchronizácia zlyhala: ' + err.message); return { ok: false, error: err.message }; }
  },
  // the iPhone asks the Mac to get its update ready in Sideloadly
  async iosUpdate(b, scope) {
    if (scope !== 'library') return { ok: false, error: 'Len pre spárovaný iPhone.' };
    try {
      const r = await prepareIosUpdate();
      if (win) { win.webContents.send('menu', { status: `📱 ${b.by || 'iPhone'}: aktualizácia iPhone appky ${r.version} je pripravená v Sideloadly` }); dialog.showMessageBox(win, iosUpdateMessage(r)); }
      return r;
    } catch (err) { return { ok: false, error: String(err.message || err) }; }
  },
  async act(action, b, scope) {
    if (scope !== 'library') return { ok: false, error: 'Na prepínanie použite aplikáciu na Macu alebo iPhone aplikáciu.' };
    log.info('kniznica', `telefón (${b.by || '?'}): ${action}`);
    return askRenderer({ action, seq: b.seq, day: b.day, name: b.name, label: b.label, date: b.date, by: b.by, frames: b.frames, at: b.at, mode: b.mode, labels: b.labels, fps: b.fps, scene: b.scene, crew: b.crew, crewOp: b.crewOp });
  }
};

// ---- iPhone companion ----
let liveState = {};
ipcMain.on('push-state', (_e, s) => {
  liveState = s;
  // the phones never get the local file path; the library tree only through the API
  const { filePath: _fp, tree: _tree, ...pub } = s;
  if (phone) phone.setState(pub);
  if (relay && phone) {
    const { offsetMs, labels, project, sequence, day, date, projectId, seqId, fps } = s;
    relay.publishState({ offsetMs, labels, project, sequence, day, date, projectId, seqId, fps, tzOffsetMin: new Date().getTimezoneOffset(), addrs: phone.addresses() });
  }
});
ipcMain.handle('relay-status', () => relayStatus);
function getShare() {
  if (!share) share = createShare({ resourcesPath: process.resourcesPath, devVendorDir: path.join(__dirname, '..', 'vendor', 'cloudflared'), log,
    onStatus: (s) => { if (win) win.webContents.send('share-status', shareInfo()); } });
  return share;
}
function shareInfo() {
  const s = share ? share.status() : { state: 'off' };
  return { ...s, link: s.url && phone ? `${s.url}/m?t=${phone.shareToken}` : null };
}
ipcMain.handle('share-start', () => { if (phone && phone.port) getShare().start(phone.port); return shareInfo(); });
ipcMain.handle('share-stop', () => { if (share) share.stop(); return shareInfo(); });
ipcMain.handle('share-new', () => { if (phone) phone.newShareToken(); log.info('share', 'nový odkaz – starý je neplatný'); return shareInfo(); });
ipcMain.handle('share-status', () => shareInfo());
ipcMain.handle('share-qr', async (_e, text) => QRCode.toDataURL(text, { margin: 1, width: 300, errorCorrectionLevel: 'M' }));
ipcMain.handle('copy-text', (_e, text) => { require('electron').clipboard.writeText(String(text || '')); return true; });
ipcMain.handle('ai-status', () => (ai ? ai.status() : null));
function getAes() {
  if (!aes) aes = createAes67({
    onBlock: (b) => { if (win) win.webContents.send('aes67-block', b); },
    onStatus: (s) => { log.write(s.error ? 'warn' : 'info', 'aes67', s.error || s.info); if (win) win.webContents.send('aes67-status', s); }
  });
  return aes;
}
function getDante() {
  if (!dante) dante = createDanteClient({
    onBlock: (b) => { if (win) win.webContents.send('aes67-block', b); },
    onStatus: (s) => { log.write(s.error ? 'warn' : 'info', 'dante', s.error || s.info); if (win) win.webContents.send('aes67-status', s); }
  });
  return dante;
}
ipcMain.handle('dante-start', (_e, cfg) => { getDante().start(cfg); return true; });
ipcMain.handle('dante-stop', () => { if (dante) dante.stop(); return true; });
ipcMain.handle('dante-probe', async (_e, cfg) => { const r = await getDante().probe(cfg); log.info('dante', `test ${cfg.host}:${cfg.port} → spojené=${r.connected} chyba=${r.error || '-'} hlavička=${r.header ? r.header.name + '/' + r.header.channels + 'ch' : '-'} inferno=${r.status ? r.status.inferno : '-'} audio=${r.audioBytes}B peak=${r.peak.toFixed(4)}`); return r; });
ipcMain.handle('dante-stats', () => (dante ? dante.stats() : null));
ipcMain.handle('dante-ctl', async (_e, { host, port, path: p, body }) => {
  const url = `http://${host}:${(Number(port) || 5100) + 2}${p}`;
  try {
    const r = await net.fetch(url, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {});
    const j = await r.json();
    log.info('dante', `${body ? 'POST' : 'GET'} ${p} → ${r.status} ${JSON.stringify(j).slice(0, 300)}`);
    return { ok: r.ok, ...j };
  } catch (err) { log.warn('dante', `${p} zlyhalo: ${err.message}`); return { ok: false, error: err.message }; }
});
ipcMain.handle('aes67-list', () => getAes().list());
ipcMain.handle('aes67-add', (_e, s) => { getAes().addManual(s); return getAes().list(); });
ipcMain.handle('aes67-find', async (_e, ip, ms) => { const r = await getAes().findByIp(String(ip || '').trim(), ms); if (r.length) log.info('aes67', `zariadenie ${ip}: ${r.length} stream(y) ${r.map((s) => s.group + ':' + s.port).join(', ')}`); return r; });
ipcMain.handle('aes67-net', (_e, ip) => getAes().netInfo(ip));
ipcMain.handle('aes67-reach', (_e, ip) => getAes().reach(ip));
ipcMain.handle('aes67-sap', () => getAes().sapStats());
ipcMain.handle('aes67-probe', async (_e, cfg, ms) => { const r = await getAes().probe(cfg, ms); log.info('aes67', `test ${cfg.group}:${cfg.port} → ${r.packets} paketov, peak ${r.peak.toFixed(4)}`); return r; });
ipcMain.handle('aes67-start', (_e, cfg) => { getAes().start(cfg); return true; });
ipcMain.handle('aes67-stop', () => { if (aes) aes.stop(); return true; });
ipcMain.handle('aes67-stats', () => (aes ? aes.stats() : null));
ipcMain.handle('ai-set-keys', (_e, keys) => { if (ai) ai.setKeys(keys || {}); return ai ? ai.status() : null; });
let appleSpeech = null;
ipcMain.handle('ai-transcribe', (_e, args) => {
  if (args && args.engine === 'apple') return appleSpeech ? appleSpeech.transcribe(args) : { ok: false, error: 'Apple prepis nie je pripravený' };
  if (args && args.engine === 'local') return lw ? lw.transcribe(args) : { ok: false, error: 'Offline prepis nie je pripravený' };
  return ai ? ai.transcribe(args) : { ok: false, error: 'AI nie je pripravené' };
});
ipcMain.handle('local-status', () => (lw ? lw.status() : null));
ipcMain.handle('apple-prepare', async (_e, locale) => {
  const r = await appleSpeech.start(typeof locale === 'string' && /^[a-z]{2}-[A-Z]{2}$/.test(locale) ? locale : 'sk-SK');
  if (!r.ok) log.error('prepis', 'Apple prepis: ' + r.error);
  return r;
});
ipcMain.handle('local-prepare', async (_e, model) => {
  try {
    const m = lw.MODELS[model] ? model : 'base';
    if (!lw.hasModel(m)) await lw.ensureModel(m, (pct) => { if (win) win.webContents.send('local-progress', { model: m, pct }); });
    if (win) win.webContents.send('local-progress', { model: m, pct: 100, starting: true });
    await lw.start(m);
    log.info('prepis', `offline prepis beží, model ${m}`);
    return { ok: true };
  } catch (err) { log.error('prepis', 'offline prepis: ' + err.message); return { ok: false, error: err.message }; }
});
ipcMain.handle('local-stop', () => { if (lw) lw.stop(); return true; });
ipcMain.handle('ai-suggest', (_e, args) => (ai ? ai.suggest(args) : { ok: false, error: 'AI nie je pripravené' }));
ipcMain.handle('ocr-read', async (_e, png) => {
  if (!ocr) ocr = createOcr({ cachePath: path.join(app.getPath('userData'), 'ocr'), log,
    visionBin: [process.env.TCL_SPEECH_BIN, path.join(process.resourcesPath, 'tcl-speech'), path.join(__dirname, '..', 'vendor', 'speech', 'tcl-speech')].filter(Boolean).find((p) => fs.existsSync(p)) });
  try { return { ok: true, ...(await ocr.read(png)) }; } catch (err) { log.error('ocr', err.message); return { ok: false, error: err.message }; }
});
ipcMain.handle('ocr-stop', async () => { if (ocr) await ocr.stop(); ocr = null; return true; });
ipcMain.handle('cam-access', async () => {
  if (process.platform !== 'darwin') return true;
  try { return await systemPreferences.askForMediaAccess('camera'); } catch (_) { return false; }
});
ipcMain.handle('mic-access', async () => {
  if (process.platform !== 'darwin') return true;
  try { return await systemPreferences.askForMediaAccess('microphone'); } catch (_) { return false; }
});
// ---- pairing with a 6-digit code (works from any network): both sides derive topic + key from the code ----
let pairing = null;    // { code, until, req, timer }
function pairTopicKey(code) {
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return { topic: 'tclpair-' + h('tcl-pair-topic:' + code).toString('hex').slice(0, 24), key: h('tcl-pair-key:' + code) };
}
function stopPairing() { if (pairing) { try { pairing.req && pairing.req.destroy(); } catch (_) {} clearTimeout(pairing.timer); pairing = null; } }
function startPairing() {
  stopPairing();
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const { topic, key } = pairTopicKey(code);
  const base = new URL(RELAY_BASE);
  const lib = base.protocol === 'http:' ? require('http') : require('https');
  const p = { code, until: Date.now() + 10 * 60000 };
  pairing = p;
  p.timer = setTimeout(() => { if (pairing === p) stopPairing(); }, 10 * 60000);
  const publish = (obj) => new Promise((resolve) => {
    const u = new URL(`${base.pathname.replace(/\/$/, '')}/${topic}`, base);
    const r = lib.request(u, { method: 'POST', headers: { 'User-Agent': 'TimecodeLogger', 'Content-Type': 'text/plain' }, timeout: 15000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    r.on('error', () => resolve(false)); r.on('timeout', () => r.destroy()); r.end(relayEncrypt(key, obj));
  });
  let busy = false, buf = '';
  const listen = () => {
    if (pairing !== p) return;
    const u = new URL(`${base.pathname.replace(/\/$/, '')}/${topic}/json?since=${Math.floor(Date.now() / 1000) - 5}`, base);
    p.req = lib.get(u, { headers: { 'User-Agent': 'TimecodeLogger' }, timeout: 75000 }, (res) => {
      res.setEncoding('utf8');
      res.on('data', async (chunk) => {
        buf += chunk; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m, msg; try { m = JSON.parse(line); if (m.event !== 'message') continue; msg = relayDecrypt(key, m.message); } catch (_) { continue; }
          if (msg.from !== 'phone' || msg.kind !== 'pair' || busy || pairing !== p) continue;
          busy = true;
          const name = String(msg.name || 'iPhone').slice(0, 40), device = String(msg.device || 'iPhone').slice(0, 30);
          if (win) { if (win.isMinimized()) win.restore(); win.show(); app.focus({ steal: true }); }
          const r = process.env.TCL_TEST_PAIR_ALLOW ? { response: 0 } : await dialog.showMessageBox(win, { type: 'question', buttons: ['Povoliť', 'Odmietnuť'], defaultId: 0, cancelId: 1,
            message: `${device} „${name}“ sa chce pripojiť k tomuto Macu.`,
            detail: `Pripája sa kódom ${code}.\n\nPo povolení bude zapisovať do Timecode Loggeru a synchronizovať knižnice (Wi‑Fi aj internet).` });
          const ok = r.response === 0;
          const urls = phone ? phone.urls() : [];
          log.info('phone', `párovanie kódom (${name}): ${ok ? 'povolené' : 'odmietnuté'}`);
          await publish(ok && urls.length ? { from: 'mac', kind: 'pairok', nonce: msg.nonce, link: urls[0].url } : { from: 'mac', kind: 'pairno', nonce: msg.nonce });
          busy = false;
          if (ok) { stopPairing(); if (win) win.webContents.send('pair-done', name); }
        }
      });
      res.on('end', () => setTimeout(listen, 1000));
      res.on('error', () => setTimeout(listen, 3000));
    });
    p.req.on('timeout', () => p.req.destroy());
    p.req.on('error', () => setTimeout(listen, 3000));
  };
  listen();
  return { code, until: p.until };
}
ipcMain.handle('pair-code', () => startPairing());
ipcMain.handle('pair-stop', () => { stopPairing(); return true; });
ipcMain.handle('phone-info', async () => {
  if (!phone || !phone.port) return { ok: false };
  const urls = phone.urls();
  const qrs = await Promise.all(urls.map((u) => QRCode.toDataURL(u.url, { margin: 1, width: 320, errorCorrectionLevel: 'M' })));
  return { ok: true, port: phone.port, urls: urls.map((u, i) => ({ ...u, qr: qrs[i] })), clients: phone.clientCount, relay: relayStatus };
});

// ---- logs & diagnostics ----
ipcMain.on('log', (_e, { level, area, msg }) => log.write(['info', 'warn', 'error'].includes(level) ? level : 'info', String(area || 'ui').slice(0, 20), String(msg || '').slice(0, 2000)));
ipcMain.handle('save-diagnostics', () => saveDiagnostics());
async function saveDiagnostics() {
  const lines = [];
  const add = (k, v) => lines.push(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
  add('Timecode Logger', app.getVersion());
  add('Electron', process.versions.electron);
  add('macOS', (process.getSystemVersion ? process.getSystemVersion() : '') + ` (kernel ${os.release()})`);
  add('CPU', `${os.cpus()[0] ? os.cpus()[0].model : '?'} × ${os.cpus().length}, arch ${process.arch}`);
  add('RAM', `${Math.round(os.totalmem() / 1e9)} GB, voľné ${Math.round(os.freemem() / 1e9)} GB`);
  add('Sieť', Object.entries(os.networkInterfaces()).flatMap(([n, l]) => (l || []).filter((a) => a.family === 'IPv4' || a.family === 4).map((a) => `${n} ${a.address}/${a.netmask}`)));
  try { add('Nastavenia prepisu', await win.webContents.executeJavaScript('JSON.stringify({ source: aiPrefs.source, engine: aiPrefs.engine, model: aiPrefs.model, danteHost: aiPrefs.danteHost, dantePort: aiPrefs.dantePort, danteChannel: aiPrefs.danteChannel, aes: aiPrefs.aes && (aiPrefs.aes.group + ":" + aiPrefs.aes.port), aesChannel: aiPrefs.aesChannel, channel: aiPrefs.channel, running: aiS.running, sent: aiS.sent, done: aiS.done, lines: transcript.length, state: aiS.stateText })')); } catch (e) { add('Nastavenia prepisu', 'nedostupné: ' + e.message); }
  try { add('Offline prepis', lw ? lw.status() : null); } catch (_) {}
  try { add('Dante (Inferno)', dante ? dante.stats() : 'nepoužité'); } catch (_) {}
  try { add('AES67', aes ? aes.stats() : 'nepoužité'); } catch (_) {}
  add('Internet (iPhone relay)', relayStatus);
  try { add('API kľúče uložené', ai ? { openai: ai.status().hasOpenAI, anthropic: ai.status().hasAnthropic } : null); } catch (_) {}
  const body = lines.join('\n') + '\n\n================ LOG ================\n' + log.tail(3000);
  const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
  const file = path.join(app.getPath('desktop'), `TimecodeLogger-diagnostika-${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}.txt`);
  fs.writeFileSync(file, body, 'utf8');
  log.info('diag', 'diagnostika uložená: ' + file);
  shell.showItemInFolder(file);
  if (win) dialog.showMessageBox(win, { type: 'info', message: 'Diagnostika je uložená na ploche.', detail: path.basename(file) + '\n\nPošlite tento súbor – je v ňom log aplikácie a nastavenia (bez API kľúčov a bez textu prepisu).' });
  return file;
}

app.whenReady().then(async () => {
  applyTheme();
  setAboutPanel();
  log.info('app', `štart ${app.getVersion()} · macOS ${process.getSystemVersion ? process.getSystemVersion() : os.release()} · ${process.arch} · ${os.cpus()[0] ? os.cpus()[0].model : ''}`);
  app.setName('Timecode Logger');
  buildMenu();
  createWindow();
  ncSchedule();
  if (twCfg().open) setTimeout(openTranscriptWindow, 800);
  ai = createAI({ file: path.join(app.getPath('userData'), 'ai.json') });
  appleSpeech = createAppleSpeech({ resourcesPath: process.resourcesPath, devVendorDir: path.join(__dirname, '..', 'vendor', 'speech'), log });
  lw = createLocalWhisper({ userData: app.getPath('userData'), resourcesPath: process.resourcesPath, devVendorDir: path.join(__dirname, '..', 'vendor', 'whisper'), fetchImpl: (u, o) => net.fetch(u, o), log });
  phone = createPhoneServer({
    tokenFile: path.join(app.getPath('userData'), 'phone.json'),
    library: libraryForPhone,
    onOps: (ops) => { if (win) win.webContents.send('remote-ops', ops); },
    onClients: (n) => { log.info('phone', 'pripojené zariadenia: ' + n); if (win) win.webContents.send('phone-clients', n); },
    onPairRequest: async ({ name, code, device }) => {
      if (!win) return false;
      if (win.isMinimized()) win.restore();
      win.show(); app.focus({ steal: true });
      const r = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Povoliť', 'Odmietnuť'], defaultId: 0, cancelId: 1,
        message: `${device || 'iPhone'} „${name}“ sa chce pripojiť k tomuto Macu.`,
        detail: (code ? `Kód na iPhone: ${code}\n\n` : '') + 'Po povolení bude zapisovať do Timecode Loggeru a synchronizovať knižnice (Wi‑Fi aj internet).'
      });
      log.info('phone', `párovanie bez QR (${name}): ${r.response === 0 ? 'povolené' : 'odmietnuté'}`);
      return r.response === 0;
    }
  });
  const port = await phone.start();
  if (!port) console.error('Phone server could not start');
  else startBonjour(port);
  const rc = phone.relayConfig;
  relay = createRelay({
    topic: rc.topic, keyB64: rc.key, lastId: rc.lastId,
    onOps: (ops) => { if (win) win.webContents.send('remote-ops', ops); },
    onStatus: (st) => { relayStatus = st; log.info('relay', 'internet: ' + st); if (win) win.webContents.send('relay-status', st); },
    onLastId: (id) => phone.saveLastId(id),
    onRequest: (method, p, body) => phone.libraryApi(method, String(p).split('?')[0], body, 'library')   // only the paired iPhone app has the relay key
  });
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 3600 * 1000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (share) share.stop(); if (phone) phone.stop(); if (relay) relay.stop(); if (lw) lw.stop(); if (appleSpeech) appleSpeech.stop(); app.quit(); });
app.on('will-quit', () => { if (lw) lw.stop(); if (share) share.stop(); });

// ---- Bonjour: the iPhone app finds this Mac on the Wi‑Fi by itself (no QR code needed) ----
let bonjour = null, bonjourKey = '';
function startBonjour(port) {
  if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/dns-sd')) return;
  const { execFile, spawn } = require('child_process');
  const run = () => execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], (err, out) => {
    const name = (!err && String(out).trim()) || os.hostname().replace(/\.local$/, '');
    const addrs = phone ? phone.addresses().join(',') : '';
    const key = name + '|' + addrs;
    if (key === bonjourKey && bonjour) return;
    bonjourKey = key;
    if (bonjour) { try { bonjour.kill(); } catch (_) {} }
    bonjour = spawn('/usr/bin/dns-sd', ['-R', name, '_tclogger._tcp', 'local', String(port), 'id=' + phone.relayConfig.topic, 'addrs=' + addrs, 'v=1'], { stdio: 'ignore' });
    bonjour.on('exit', () => { bonjour = null; });
    log.info('phone', 'Bonjour: ' + name + ' ' + addrs);
  });
  run();
  setInterval(run, 30000);          // new Wi‑Fi / IP address → announce again
  app.on('will-quit', () => { if (bonjour) try { bonjour.kill(); } catch (_) {} });
}

// ---- private GitHub repository: updates and downloads go through the REST API with a built-in read-only token ----
// (raw.githubusercontent / media.githubusercontent answer 404 for a private repo). The contents API returns the file
// (JSON) or a download_url with a temporary token (also for Git LFS files: .dmg / .zip / .ipa).
const GH_TOKEN_BUILTIN = Buffer.from(["SUpPTFBOQWZKQUJPR0g3REcz", "dVh4Z25aRTlHdGV6MzRpM2V0", "Y2ZFMkNXVFdYMmZsQVpnVHdn", "Z1hNb1dfcmEyS2FnSjQ2dG9P", "MElNTkM3VkMxMV90YXBfYnVo", "dGln"].join(''), 'base64').toString().split('').reverse().join('');
const GH_RE = /^https:\/\/(?:raw\.githubusercontent\.com|media\.githubusercontent\.com\/media)\/([^/]+)\/([^/]+)\/([^/]+)\/([^?#]+)/;
const GH_REL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/(?:latest\/download|download\/([^/]+))\/([^?#]+)/;
// token entered in Settings (encrypted by ai.js) wins over the built-in one – the built-in token can expire
const ghToken = () => { try { const t = prefs.ghToken && ai ? ai.open(prefs.ghToken) : ''; return t || GH_TOKEN_BUILTIN; } catch (_) { return GH_TOKEN_BUILTIN; } };
// repositories are public: every call goes first WITHOUT Authorization (an expired token makes GitHub answer 401 even for public repos), the token is only the fallback
const ghHeaders = (accept, auth) => Object.assign({ Accept: accept || 'application/vnd.github+json', 'User-Agent': 'TimecodeLogger' }, auth ? { Authorization: 'Bearer ' + ghToken() } : {});
ipcMain.handle('gh-token-get', () => ({ custom: !!prefs.ghToken }));
ipcMain.handle('gh-token-set', (_e, t) => { t = String(t || '').trim(); if (t) prefs.ghToken = ai.seal(t); else delete prefs.ghToken; savePrefs(); return { custom: !!prefs.ghToken }; });
async function ghApi(pathname) {
  let r = await net.fetch('https://api.github.com' + pathname, { headers: ghHeaders(), cache: 'no-store' });
  if (!r.ok && ghToken()) r = await net.fetch('https://api.github.com' + pathname, { headers: ghHeaders('', true), cache: 'no-store' });
  if (!r.ok) throw new Error('GitHub HTTP ' + r.status);
  return r.json();
}
// a release asset → its short-lived signed download URL (the API answers with a redirect; it needs no token)
function ghAssetUrl(apiUrl, auth) {
  return new Promise((resolve, reject) => {
    const req = net.request({ url: apiUrl, redirect: 'manual' });
    for (const [k, v] of Object.entries(ghHeaders('application/octet-stream', auth))) req.setHeader(k, v);
    req.on('redirect', (_code, _method, url) => { resolve(url); try { req.abort(); } catch (_) {} });
    req.on('response', (res) => reject(new Error('GitHub HTTP ' + res.statusCode)));
    req.on('error', reject);
    req.end();
  }).catch((err) => { if (!auth && ghToken()) return ghAssetUrl(apiUrl, true); throw err; });
}
async function ghUrl(url) {        // → a URL that downloads without further auth (or the original one)
  let m = GH_REL.exec(String(url));
  if (m) {
    const rel = await ghApi(`/repos/${m[1]}/${m[2]}/releases/${m[3] ? 'tags/' + m[3] : 'latest'}`);
    const a = (rel.assets || []).find((x) => x.name === decodeURIComponent(m[4]));
    if (!a) throw new Error('Súbor ' + m[4] + ' ešte nie je vo vydaní ' + rel.tag_name);
    return ghAssetUrl(a.url);
  }
  m = GH_RE.exec(String(url)); if (!m) return url;
  const j = await ghApi(`/repos/${m[1]}/${m[2]}/contents/${m[4]}?ref=${m[3]}`);
  return j.download_url || url;
}
async function ghFetch(url, opts) { return net.fetch(await ghUrl(url), opts); }
async function openGh(url) { try { shell.openExternal(await ghUrl(url)); } catch (_) { shell.openExternal(url); } }

// ---- iPhone app update for Sideloadly: download the newest .ipa and open it in Sideloadly ----
const IOS_SOURCE = 'https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/sidestore.json';
async function prepareIosUpdate() {
  const r = await ghFetch(IOS_SOURCE, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const src = await r.json();
  const a = src.apps[0], v = (a.versions && a.versions[0]) || a;
  const ver = v.version || a.version, url = v.downloadURL || a.downloadURL;
  const dest = path.join(app.getPath('downloads'), `TCLogger-${ver}.ipa`);
  if (!fs.existsSync(dest) || fs.statSync(dest).size !== (v.size || a.size)) {
    const res = await ghFetch(url);
    if (!res.ok) throw new Error('Sťahovanie zlyhalo (HTTP ' + res.status + ').');
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  }
  const sl = process.platform !== 'darwin' ? null : ['/Applications/Sideloadly.app', path.join(os.homedir(), 'Applications', 'Sideloadly.app')].find((p) => fs.existsSync(p));
  if (sl) require('child_process').execFile('/usr/bin/open', ['-a', sl, dest], () => {});
  else shell.showItemInFolder(dest);
  log.info('ios', `iPhone appka ${ver} pripravená: ${dest}`);
  return { ok: true, version: ver, path: dest, sideloadly: !!sl };
}
function iosUpdateMessage(r) {
  return {
    type: 'info', buttons: ['OK'],
    message: `iPhone appka ${r.version} je stiahnutá.`,
    detail: (r.sideloadly ? 'Otvoril sa Sideloadly. ' : (process.platform === 'win32' ? 'Súbor je v priečinku Stiahnuté – otvorte ho v Sideloadly. ' : 'Sideloadly sa nenašiel v Aplikáciách – súbor je vo Finderi. ')) +
      `Pripojte iPhone (kábel alebo Wi‑Fi), v Sideloadly vyberte súbor ${path.basename(r.path)} (ak tam ešte nie je – pretiahnite ho z priečinka Stiahnuté), vyberte iPhone a kliknite Start. Zápisy v iPhone ostanú.`
  };
}
async function iosUpdateFromMenu() {
  try { const r = await prepareIosUpdate(); dialog.showMessageBox(win, iosUpdateMessage(r)); }
  catch (err) { dialog.showMessageBox(win, { type: 'warning', message: 'iPhone appku sa nepodarilo stiahnuť.', detail: String(err.message || err) }); }
}

// ---- update check (GitHub) ----
const UPDATE_URL = 'https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/version.json';
const WIN_URL = 'https://github.com/s6f8ws6nmf-wq/Timecode-Logger/releases/latest/download/Timecode-Logger-Windows-Setup.exe';
const DMG_URL = (arch) => process.platform === 'win32' ? WIN_URL : `https://github.com/s6f8ws6nmf-wq/Timecode-Logger/releases/latest/download/Timecode-Logger-${arch === 'arm64' ? 'AppleSilicon' : 'Intel'}.dmg`;
function newer(a, b) {   // is version a newer than b
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
let updateShown = '';     // ktorá verzia už bola ponúknutá
let updating = false;
// najnovšie vydané vydanie (vyhodí chybu, keď sa nedá zistiť)
async function latestInfo() {
  let info;
    // the published release (its DMG/ZIP exist), not version.json – that changes minutes before the build is done
    try {
      const rel = await ghApi('/repos/s6f8ws6nmf-wq/Timecode-Logger/releases/latest');
      const zip = (n) => ((rel.assets || []).find((x) => x.name === `Timecode-Logger-${n}.zip`) || {}).browser_download_url;
      info = { version: String(rel.tag_name || '').replace(/^v/, ''), notes: rel.body || '', zip: { x64: zip('Intel'), arm64: zip('AppleSilicon'), win: zip('Windows') } };
      if (!info.version) throw new Error('bez vydania');
    } catch (e) {
      log.warn('update', 'releases: ' + e.message);
      const r = await ghFetch(UPDATE_URL, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      info = await r.json();
    }
  return info;
}
const zipFor = (info) => (info.zip && (process.platform === 'win32' ? info.zip.win : process.platform === 'darwin' ? info.zip[process.arch === 'arm64' ? 'arm64' : 'x64'] : null)) || null;
async function checkForUpdates(manual) {
  if (updating && !readyVersion) return;
  let info;
  try {
    info = await latestInfo();
  } catch (err) {
    log.warn('update', 'kontrola zlyhala: ' + err.message);
    if (manual) {
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Otvoriť stránku s vydaniami', 'Zavrieť'], defaultId: 0, cancelId: 1, message: 'Aktualizácie sa nepodarilo skontrolovať.',
        detail: `Chyba: ${err.message}\n\nAk ste pripojený na internet, repozitár je súkromný a prístup appky (token) nestačí. Najnovšiu verziu si stiahnete na stránke vydaní (musíte byť prihlásený na GitHube).` });
      if (r.response === 0) shell.openExternal('https://github.com/s6f8ws6nmf-wq/Timecode-Logger/releases/latest');
    }
    return;
  }
  const current = app.getVersion();
  log.info('update', `kontrola: ${current} → dostupná ${info.version}`);
  // stiahnutá verzia čaká na reštart: novšia ju nahradí, inak sa ukáže tá stiahnutá
  if (readyVersion) {
    if (!newer(info.version, readyVersion)) { if (manual) sendReady(); return; }
    dropReady();
  }
  if (!newer(info.version, current)) {
    if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Máte najnovšiu verziu.', detail: `Timecode Logger ${current}` });
    return;
  }
  if (updateShown === info.version && !manual) return;
  updateShown = info.version;
  pendingUpdate = { info, zipUrl: zipFor(info), log: await changesOf(info) };
  offerUpdate();
}
// the offer lives in the status bar (buttons „Aktualizovať teraz“ / „Neskôr“), no dialog
let pendingUpdate = null, restartResolve = null, readyVersion = '';
// „Automatické aktualizácie“: po chvíli sa verzia stiahne sama; reštart až keď dlho nepracujete a nič nebeží (LTC, prepis, kamera, video)
const UPD_WAIT = Number(process.env.TCL_UPD_WAIT) || 60;      // s do samočinného stiahnutia
const UPD_IDLE = Number(process.env.TCL_UPD_IDLE) || 600;     // s nečinnosti pred samočinným reštartom
let updTimer = null, updUntil = 0;
const autoUpdate = () => prefs.autoUpdate !== false;
const autoStop = () => { clearTimeout(updTimer); clearInterval(updTimer); updTimer = null; updUntil = 0; };
function sendAvail(off) {
  const p = pendingUpdate;
  toWin({ avail: off || !p ? null : { version: p.info.version, log: p.log || '', canInstall: !!p.zipUrl, until: updUntil } });
}
const sendReady = () => toWin({ ready: { version: readyVersion, log: (pendingUpdate && pendingUpdate.log) || '', auto: !!updTimer } });
function offerUpdate() {
  autoStop();
  if (autoUpdate() && pendingUpdate && pendingUpdate.zipUrl) { updUntil = Date.now() + UPD_WAIT * 1000; updTimer = setTimeout(() => startUpdate(), UPD_WAIT * 1000); }
  sendAvail();
}
function updateReady(version) {
  autoStop(); readyVersion = version;
  if (autoUpdate()) updTimer = setInterval(async () => {
    if (!autoUpdate() || !restartResolve || powerMonitor.getSystemIdleTime() < UPD_IDLE) return;
    const busy = await win.webContents.executeJavaScript('window.__busy && window.__busy()').catch(() => true);
    if (!busy && restartResolve) restartNewest();
  }, Math.min(15, UPD_IDLE) * 1000);
  sendReady();
}
// čo je nové: poznámky všetkých vydaní medzi nainštalovanou a ponúkanou verziou
async function changesOf(info) {
  try {
    const list = await ghApi('/repos/s6f8ws6nmf-wq/Timecode-Logger/releases?per_page=30');
    const out = list.map((r) => ({ v: String(r.tag_name || ''), body: String(r.body || '').trim() }))
      .filter((r) => /^v\d+\.\d+\.\d+$/.test(r.v) && newer(r.v.slice(1), app.getVersion()) && !newer(r.v.slice(1), info.version) && r.body)
      .map((r) => `${r.v.slice(1)}\n${r.body}`);
    return out.join('\n') || String(info.notes || '');
  } catch (e) { log.warn('update', 'novinky: ' + e.message); return String(info.notes || ''); }
}
// stiahnutá, ale nenainštalovaná verzia sa zahodí (vyšla novšia)
function dropReady() {
  autoStop(); readyVersion = ''; updating = false;
  const r = restartResolve; restartResolve = null; if (r) r(false);
  toWin({ ready: null });
}
// pred reštartom: ak medzitým vyšla novšia než stiahnutá, stiahne sa rovno tá
let restarting = false, restartWhenReady = false;
async function restartNewest() {
  if (restarting || !restartResolve) return;
  restarting = true;
  try {
    const info = await latestInfo().catch(() => null);
    if (info && zipFor(info) && newer(info.version, readyVersion)) {
      dropReady();
      pendingUpdate = { info, zipUrl: zipFor(info), log: await changesOf(info) };
      updateShown = info.version; restartWhenReady = true; startUpdate(); return;
    }
    const r = restartResolve; restartResolve = null; if (r) r(true);
  } finally { restarting = false; }
}
let starting = false;
async function startUpdate() {
  let p = pendingUpdate; if (!p || updating || starting) return;
  autoStop();
  // sťahuje sa vždy najnovšia, aj keď medzi ponukou a stiahnutím vyšla ďalšia – medziverzie sa preskočia
  starting = true;
  const latest = await latestInfo().catch(() => null);
  starting = false;
  if (latest && zipFor(latest) && newer(latest.version, p.info.version)) { p = pendingUpdate = { info: latest, zipUrl: zipFor(latest), log: await changesOf(latest) }; updateShown = latest.version; }
  if (!p.zipUrl) { openGh(DMG_URL(process.arch)); return; }
  sendAvail(true);
  log.info('update', `aktualizujem ${app.getVersion()} → ${p.info.version}`);
  installUpdate(p.info, p.zipUrl).catch((err) => {
    restartWhenReady = false;
    log.error('update', 'zlyhala: ' + (err.message || err));
    updating = false; if (win) win.setProgressBar(-1); sendStatus('', -1); sendAvail();
    dialog.showMessageBox(win, { type: 'warning', buttons: [process.platform === 'win32' ? 'Stiahnuť inštalátor' : 'Stiahnuť DMG', 'Zrušiť'], defaultId: 0, cancelId: 1,
      message: 'Automatická aktualizácia sa nepodarila.', detail: String(err.message || err) + (process.platform === 'win32' ? '\n\nMôžete si stiahnuť inštalátor a nainštalovať ho ručne.' : '\n\nMôžete si stiahnuť DMG a nainštalovať ho ručne.') })
      .then((x) => { if (x.response === 0) openGh(DMG_URL(process.arch)); });
  });
}
ipcMain.handle('update-install', () => startUpdate());
ipcMain.handle('update-restart', () => { restartNewest(); });
ipcMain.handle('update-state', () => { if (readyVersion) sendReady(); else if (!updating) sendAvail(); return true; });
ipcMain.handle('update-later', () => { autoStop(); if (readyVersion) sendReady(); else sendAvail(true); return true; });

function sendStatus(text, pct) { toWin({ prog: { key: 'upd', text, pct } }); }

async function installUpdate(info, zipUrl) {
  const { execFile, spawn } = require('child_process');
  const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true }, (e, so, se) => (e ? rej(new Error(se || e.message)) : res(so))));
  const WIN = process.platform === 'win32';
  // Windows: the app folder itself (Timecode Logger.exe + resources) is replaced; Mac: the .app bundle
  const appPath = WIN ? path.dirname(app.getPath('exe')) : path.resolve(app.getPath('exe'), '..', '..', '..');
  if (!app.isPackaged && WIN) throw new Error('Aplikácia nebeží z inštalácie.');
  if (!WIN) {
    if (process.platform !== 'darwin' || !appPath.endsWith('.app')) throw new Error('Aplikácia nebeží z balíka .app.');
    if (appPath.startsWith('/Volumes/')) throw new Error('Aplikácia beží priamo z DMG. Najprv ju presuňte do priečinka Aplikácie.');
  }
  try { fs.accessSync(WIN ? appPath : path.dirname(appPath), fs.constants.W_OK); } catch (_) { throw new Error(`Nemám oprávnenie zapisovať do ${WIN ? appPath : path.dirname(appPath)}.`); }

  updating = true;
  sendStatus(`Pripájam sa na GitHub, sťahujem verziu ${info.version}…`, 0);
  const work = fs.mkdtempSync(path.join(app.getPath('temp'), 'tcl-update-'));
  const zipFile = path.join(work, 'update.zip');
  const res = await ghFetch(zipUrl);
  if (!res.ok || !res.body) throw new Error('Sťahovanie zlyhalo (HTTP ' + res.status + ').');
  const total = Number(res.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(zipFile);
  let got = 0, lastPct = -1;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    if (total) {
      const pct = Math.floor(got / total * 100);
      if (pct !== lastPct) { lastPct = pct; win.setProgressBar(got / total); sendStatus(`Sťahujem verziu ${info.version}… ${pct} % (${Math.round(got / 1e6)} / ${Math.round(total / 1e6)} MB)`, pct); }
    }
  }
  await new Promise((r) => out.end(r));
  if (total && got < total) throw new Error('Sťahovanie sa prerušilo.');
  sendStatus('Rozbaľujem a pripravujem novú verziu…', 100);
  const dest = path.join(work, 'new');
  fs.mkdirSync(dest);
  let newApp, script;
  const q = (p) => "'" + p.replace(/'/g, "'\\''") + "'";
  const qp = (p) => "'" + p.replace(/'/g, "''") + "'";
  if (WIN) {
    try { await run('tar', ['-xf', zipFile, '-C', dest]); }
    catch (_) { await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath ${qp(zipFile)} -DestinationPath ${qp(dest)} -Force`]); }
    newApp = path.join(dest, 'Timecode Logger');
    if (!fs.existsSync(path.join(newApp, 'Timecode Logger.exe'))) throw new Error('Stiahnutý balík je neúplný.');
    try { fs.unlinkSync(zipFile); } catch (_) {}
    win.setProgressBar(-1);
    // after we quit, a PowerShell script copies the new files over the app folder and starts it again
    script = path.join(work, 'install.ps1');
    const logf = path.join(app.getPath('userData'), 'update.log');
    fs.writeFileSync(script, ['$ErrorActionPreference = "Continue"', `Start-Transcript -Path ${qp(logf)} -Force | Out-Null`,
      `$n = 0; while (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300; $n++; if ($n -gt 200) { Stop-Process -Id ${process.pid} -Force -ErrorAction SilentlyContinue } }`,
      'Start-Sleep -Milliseconds 500',
      `robocopy ${qp(newApp)} ${qp(appPath)} /E /R:10 /W:1 /NFL /NDL /NP`, 'if ($LASTEXITCODE -lt 8) { "OK" } else { "FAILED $LASTEXITCODE" }',
      `Start-Process -FilePath ${qp(path.join(appPath, 'Timecode Logger.exe'))}`, 'Stop-Transcript | Out-Null',
      `Remove-Item -Recurse -Force ${qp(work)} -ErrorAction SilentlyContinue`].join('\r\n') + '\r\n');
  } else {
    try { await run('/usr/bin/ditto', ['-x', '-k', zipFile, dest]); }
    catch (_) { await run('/usr/bin/unzip', ['-q', '-o', zipFile, '-d', dest]); }
    newApp = path.join(dest, 'Timecode Logger.app');
    if (!fs.existsSync(path.join(newApp, 'Contents', 'MacOS', 'Timecode Logger'))) throw new Error('Stiahnutý balík je neúplný.');
    await run('/usr/bin/xattr', ['-cr', newApp]).catch(() => {});
    win.setProgressBar(-1);

    // replace the app after we quit, then start the new one
    script = path.join(work, 'install.sh');
    fs.writeFileSync(script, [
      '#!/bin/sh',
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.3; done`,
      `rm -rf ${q(appPath + '.old')}`,
      `if mv ${q(appPath)} ${q(appPath + '.old')} && mv ${q(newApp)} ${q(appPath)}; then`,
      `  rm -rf ${q(appPath + '.old')}`,
      'else',
      `  [ -d ${q(appPath)} ] || mv ${q(appPath + '.old')} ${q(appPath)}`,
      'fi',
      `open ${q(appPath)}`,
      `rm -rf ${q(work)}`
    ].join('\n') + '\n', { mode: 0o755 });
  }
  // the new version is ready: the status bar shows „Reštartovať“; work goes on until the user presses it
  toWin({ prog: { key: 'upd', pct: -1 }, status: `Verzia ${info.version} je pripravená.` });
  updateReady(info.version);
  for (;;) {
    const go = await new Promise((res) => { restartResolve = res; if (restartWhenReady) { restartWhenReady = false; res(true); } });
    if (go === false) { fs.rm(work, { recursive: true, force: true }, () => {}); return; }          // nahradila ju novšia verzia
    restartResolve = null;
    // unsaved changes are saved only just before the restart
    const dirty = await win.webContents.executeJavaScript('window.__isDirty && window.__isDirty()').catch(() => false);
    if (!dirty) break;
    const a = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Uložiť a aktualizovať', 'Zrušiť'], defaultId: 0, cancelId: 1,
      message: 'Projekt má neuložené zmeny.', detail: 'Pred aktualizáciou ho uložte.' });
    if (a.response !== 0) continue;
    const ok = await win.webContents.executeJavaScript('window.__saveForClose()').catch(() => false);
    if (ok) break;
  }

  if (WIN) spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  else spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
  forceClose = true;
  if (relay) relay.stop();
  if (phone) phone.stop();
  app.quit();
}
