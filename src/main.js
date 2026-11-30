const { app, BrowserWindow, ipcMain, dialog, Menu, shell, net, systemPreferences, screen } = require('electron');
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
const log = createLogger(app.getPath('logs'));
process.on('uncaughtException', (e) => { log.error('main', 'uncaughtException: ' + (e && e.stack || e)); });
process.on('unhandledRejection', (e) => { log.error('main', 'unhandledRejection: ' + (e && e.stack || e)); });
const { createPhoneServer } = require('./phone-server');
const { createProjects } = require('./projects');
const { createRelay } = require('./relay');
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
        { label: 'Nová sekvencia', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
        { label: 'Otvoriť projekt…', accelerator: 'CmdOrCtrl+O', click: () => send('open') },
        { type: 'separator' },
        { label: 'Uložiť projekt', accelerator: 'CmdOrCtrl+S', click: () => send('save') },
        { label: 'Uložiť projekt ako…', accelerator: 'CmdOrCtrl+Shift+S', click: () => send('saveAs') },
        { type: 'separator' },
        { label: 'Exportovať poznámky (TXT)…', accelerator: 'CmdOrCtrl+E', click: () => send('export') },
        {
          label: 'Exportovať markery',
          submenu: [
            { label: 'Avid Media Composer (.txt)…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('exportAvid') },
            { label: 'Adobe Premiere Pro (.xml)…', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('exportPremiere') },
            { label: 'DaVinci Resolve (.edl)…', accelerator: 'CmdOrCtrl+Shift+R', click: () => send('exportResolve') }
          ]
        },
        ...(isMac ? [] : [{ type: 'separator' }, { role: 'quit', label: 'Koniec' }])
      ]
    },
    { role: 'editMenu', label: 'Upraviť' },
    {
      label: 'Timecode',
      submenu: [
        { label: 'Zapísať timecode', accelerator: 'CmdOrCtrl+Enter', click: () => send('log') },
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
        { label: 'Návod (INSTALACIA.txt)', click: () => shell.openExternal('https://github.com/s6f8ws6nmf-wq/Timecode-Logger/blob/main/download/INSTALACIA.txt') }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 560,
    minHeight: 480,
    title: 'Timecode Logger',
    backgroundColor: '#111317',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));

  win.on('close', async (e) => {
    if (forceClose) return;
    e.preventDefault();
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
  win.on('closed', () => { win = null; forceClose = false; });
}

// ---- IPC ----
ipcMain.handle('save-project', async (_e, { data, filePath, saveAs, suggestedName }) => {
  let target = filePath;
  if (!target || saveAs) {
    const r = await dialog.showSaveDialog(win, {
      title: 'Uložiť projekt',
      defaultPath: (suggestedName || 'Projekt') + '.tclog',
      filters: [{ name: 'Timecode Logger projekt', extensions: ['tclog'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false };
    target = r.filePath;
  }
  fs.writeFileSync(target, JSON.stringify(data, null, 2), 'utf8');
  if (projects) projects.remember(target, data);
  return { ok: true, filePath: target };
});

ipcMain.handle('open-project', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Otvoriť projekt',
    properties: ['openFile'],
    filters: [{ name: 'Timecode Logger projekt', extensions: ['tclog', 'json'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false };
  try {
    const data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    if (projects) projects.remember(r.filePaths[0], data);
    return { ok: true, data, filePath: r.filePaths[0] };
  } catch (err) {
    dialog.showErrorBox('Chyba', 'Súbor sa nepodarilo načítať:\n' + err.message);
    return { ok: false };
  }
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
ipcMain.handle('marker-menu', (_e, { x, y }) => new Promise((resolve) => {
  let picked = null;
  const m = Menu.buildFromTemplate([
    { label: 'Poznámky – textový súbor (.txt)', click: () => { picked = 'txt'; } },
    { label: 'Prepis reči s timecodmi (.txt)', click: () => { picked = 'transcript'; } },
    { type: 'separator' },
    { label: 'Markery: Avid Media Composer (.txt)', click: () => { picked = 'avid'; } },
    { label: 'Markery: Adobe Premiere Pro (.xml)', click: () => { picked = 'premiere'; } },
    { label: 'Markery: DaVinci Resolve (.edl)', click: () => { picked = 'resolve'; } }
  ]);
  m.popup({ window: win, x: Math.round(x), y: Math.round(y), callback: () => setTimeout(() => resolve(picked), 0) });
}));

ipcMain.handle('export-txt', async (_e, { text, suggestedName, title, ext, filterName }) => {
  ext = ext || 'txt';
  const r = await dialog.showSaveDialog(win, {
    title: title || 'Exportovať poznámky',
    defaultPath: (suggestedName || 'Poznamky') + '.' + ext,
    filters: [{ name: filterName || 'Textový súbor', extensions: [ext] }]
  });
  if (r.canceled || !r.filePath) return { ok: false };
  fs.writeFileSync(r.filePath, text, 'utf8');
  return { ok: true, filePath: r.filePath };
});

ipcMain.handle('confirm', async (_e, { message, detail, buttons }) => {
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
    title: 'Živý prepis – Timecode Logger', backgroundColor: '#0d0f13',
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
let projects = null;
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
ipcMain.handle('default-project-path', (_e, base) => projects.defaultPath(base));
const liveEntries = () => (liveState.entries || []).map(({ uid, tc, label, note, src, by }) => ({ uid, tc, label, note, src, by }));
const projectsForPhone = {
  async list() {
    const cur = liveState.filePath ? projects.idOf(liveState.filePath) : null;
    const list = projects.all().map(({ path: _p, ...x }) => (x.id === cur ? { ...x, current: true, count: (liveState.entries || []).length } : x));
    const out = { current: cur || 'current', projects: list };
    if (!cur) {
      out.projects.unshift({ id: 'current', name: liveState.project || 'Knižnica', sequence: liveState.sequence || '', day: liveState.day || '',
        modified: new Date().toISOString(), count: (liveState.entries || []).length, current: true, unsaved: true });
    }
    return out;
  },
  async detail(id) {
    const curId = liveState.filePath ? projects.idOf(liveState.filePath) : 'current';
    if (id === 'current' || id === curId) {
      return { id: curId, name: liveState.project || '', sequence: liveState.sequence || '', day: liveState.day || '', current: true, entries: liveEntries() };
    }
    const p = projects.byId(id);
    if (!p) return null;
    const d = projects.read(p.path);
    return { id, name: d.name || p.name, sequence: d.sequence || '', day: d.shootDay || '', current: false,
      entries: (d.entries || []).map(({ uid, tc, label, note, src, by }, i) => ({ uid: uid || 'f' + i, tc: tc || '00:00:00:00', label: label || '', note: note || '', src: src || 'mac', by: by || '' })) };
  },
  async open(id, by) {
    const p = projects.byId(id);
    if (!p) return { ok: false, error: 'Projekt sa nenašiel.' };
    let data; try { data = projects.read(p.path); } catch (err) { return { ok: false, error: 'Súbor sa nedá načítať.' }; }
    log.info('projekt', `telefón (${by || '?'}) otvára projekt ${p.name}`);
    return askRenderer({ action: 'open', filePath: p.path, data, by });
  },
  async create(fields, by) {
    if (!fields.project && !fields.sequence && !fields.day) return { ok: false, error: 'Zadajte názov.' };
    log.info('projekt', `telefón (${by || '?'}) zakladá nový projekt`);
    return askRenderer({ action: 'new', fields, by });
  }
};

// ---- iPhone companion ----
let liveState = {};
ipcMain.on('push-state', (_e, s) => {
  liveState = s;
  // the phone gets a project id, never the local file path
  const { filePath: fp, ...pub } = s;
  if (phone) phone.setState({ ...pub, projectId: fp && projects ? projects.idOf(fp) : 'current' });
  if (relay && phone) {
    const { offsetMs, labels, project, sequence, day } = s;
    relay.publishState({ offsetMs, labels, project, sequence, day, projectId: s.filePath && projects ? projects.idOf(s.filePath) : 'current', tzOffsetMin: new Date().getTimezoneOffset(), addrs: phone.addresses() });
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
ipcMain.handle('ai-transcribe', (_e, args) => {
  if (args && args.engine === 'local') return lw ? lw.transcribe(args) : { ok: false, error: 'Offline prepis nie je pripravený' };
  return ai ? ai.transcribe(args) : { ok: false, error: 'AI nie je pripravené' };
});
ipcMain.handle('local-status', () => (lw ? lw.status() : null));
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
  if (!ocr) ocr = createOcr({ cachePath: path.join(app.getPath('userData'), 'ocr'), log });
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
  log.info('app', `štart ${app.getVersion()} · macOS ${process.getSystemVersion ? process.getSystemVersion() : os.release()} · ${process.arch} · ${os.cpus()[0] ? os.cpus()[0].model : ''}`);
  app.setName('Timecode Logger');
  buildMenu();
  createWindow();
  if (twCfg().open) setTimeout(openTranscriptWindow, 800);
  ai = createAI({ file: path.join(app.getPath('userData'), 'ai.json') });
  lw = createLocalWhisper({ userData: app.getPath('userData'), resourcesPath: process.resourcesPath, devVendorDir: path.join(__dirname, '..', 'vendor', 'whisper'), fetchImpl: (u, o) => net.fetch(u, o), log });
  projects = createProjects({ file: path.join(app.getPath('userData'), 'recent-projects.json'), docsDir: path.join(app.getPath('documents'), 'Timecode Logger'), log });
  phone = createPhoneServer({
    tokenFile: path.join(app.getPath('userData'), 'phone.json'),
    projects: projectsForPhone,
    onOps: (ops) => { if (win) win.webContents.send('remote-ops', ops); },
    onClients: (n) => { log.info('phone', 'pripojené zariadenia: ' + n); if (win) win.webContents.send('phone-clients', n); }
  });
  const port = await phone.start();
  if (!port) console.error('Phone server could not start');
  const rc = phone.relayConfig;
  relay = createRelay({
    topic: rc.topic, keyB64: rc.key, lastId: rc.lastId,
    onOps: (ops) => { if (win) win.webContents.send('remote-ops', ops); },
    onStatus: (st) => { relayStatus = st; log.info('relay', 'internet: ' + st); if (win) win.webContents.send('relay-status', st); },
    onLastId: (id) => phone.saveLastId(id),
    onRequest: (method, p, body) => phone.projectsApi(method, p, body)
  });
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 3600 * 1000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (share) share.stop(); if (phone) phone.stop(); if (relay) relay.stop(); if (lw) lw.stop(); app.quit(); });
app.on('will-quit', () => { if (lw) lw.stop(); if (share) share.stop(); });

// ---- update check (GitHub) ----
const UPDATE_URL = 'https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/version.json';
const DMG_URL = (arch) => `https://media.githubusercontent.com/media/s6f8ws6nmf-wq/Timecode-Logger/main/download/Timecode-Logger-${arch === 'arm64' ? 'AppleSilicon' : 'Intel'}.dmg`;
function newer(a, b) {   // is version a newer than b
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
let updateShown = false;
let updating = false;
async function checkForUpdates(manual) {
  if (updating) return;
  let info;
  try {
    const r = await net.fetch(UPDATE_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    info = await r.json();
  } catch (err) {
    log.warn('update', 'kontrola zlyhala: ' + err.message);
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'Aktualizácie sa nepodarilo skontrolovať.', detail: 'Skontrolujte pripojenie na internet a skúste to znova.' });
    return;
  }
  const current = app.getVersion();
  log.info('update', `kontrola: ${current} → dostupná ${info.version}`);
  if (!newer(info.version, current)) {
    if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Máte najnovšiu verziu.', detail: `Timecode Logger ${current}` });
    return;
  }
  if (updateShown && !manual) return;
  updateShown = true;
  const zipUrl = info.zip && info.zip[process.arch === 'arm64' ? 'arm64' : 'x64'];
  const r = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: zipUrl ? ['Aktualizovať teraz', 'Neskôr'] : ['Stiahnuť novú verziu', 'Neskôr'],
    defaultId: 0, cancelId: 1,
    message: `Je dostupná nová verzia ${info.version}`,
    detail: `Máte verziu ${current}.` + (info.notes ? `\n\nNovinky:\n${info.notes}` : '') +
      (zipUrl ? '\n\nAplikácia sa sama stiahne, nainštaluje a znova spustí (asi 100 MB).' : '')
  });
  if (r.response !== 0) return;
  if (!zipUrl) { shell.openExternal(DMG_URL(process.arch)); return; }
  log.info('update', `aktualizujem ${app.getVersion()} → ${info.version}`);
  installUpdate(info, zipUrl).catch((err) => {
    log.error('update', 'zlyhala: ' + (err.message || err));
    updating = false; if (win) win.setProgressBar(-1); sendStatus('', -1);
    dialog.showMessageBox(win, { type: 'warning', buttons: ['Stiahnuť DMG', 'Zrušiť'], defaultId: 0, cancelId: 1,
      message: 'Automatická aktualizácia sa nepodarila.', detail: String(err.message || err) + '\n\nMôžete si stiahnuť DMG a nainštalovať ho ručne.' })
      .then((x) => { if (x.response === 0) shell.openExternal(DMG_URL(process.arch)); });
  });
}

function sendStatus(text, pct) { if (win) win.webContents.send('menu', { status: text, update: { text, pct } }); }

async function installUpdate(info, zipUrl) {
  const { execFile, spawn } = require('child_process');
  const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (e, so, se) => (e ? rej(new Error(se || e.message)) : res(so))));
  const appPath = path.resolve(app.getPath('exe'), '..', '..', '..');
  if (process.platform !== 'darwin' || !appPath.endsWith('.app')) throw new Error('Aplikácia nebeží z balíka .app.');
  if (appPath.startsWith('/Volumes/')) throw new Error('Aplikácia beží priamo z DMG. Najprv ju presuňte do priečinka Aplikácie.');
  try { fs.accessSync(path.dirname(appPath), fs.constants.W_OK); } catch (_) { throw new Error(`Nemám oprávnenie zapisovať do ${path.dirname(appPath)}.`); }

  // unsaved work first
  const dirty = await win.webContents.executeJavaScript('window.__isDirty && window.__isDirty()').catch(() => false);
  if (dirty) {
    const a = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Uložiť a aktualizovať', 'Zrušiť'], defaultId: 0, cancelId: 1,
      message: 'Projekt má neuložené zmeny.', detail: 'Pred aktualizáciou ho uložte.' });
    if (a.response !== 0) return;
    const ok = await win.webContents.executeJavaScript('window.__saveForClose()').catch(() => false);
    if (!ok) return;
  }

  updating = true;
  sendStatus(`Pripájam sa na GitHub, sťahujem verziu ${info.version}…`, 0);
  const work = fs.mkdtempSync(path.join(app.getPath('temp'), 'tcl-update-'));
  const zipFile = path.join(work, 'update.zip');
  const res = await net.fetch(zipUrl + (zipUrl.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(info.version));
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
  try { await run('/usr/bin/ditto', ['-x', '-k', zipFile, dest]); }
  catch (_) { await run('/usr/bin/unzip', ['-q', '-o', zipFile, '-d', dest]); }
  const newApp = path.join(dest, 'Timecode Logger.app');
  if (!fs.existsSync(path.join(newApp, 'Contents', 'MacOS', 'Timecode Logger'))) throw new Error('Stiahnutý balík je neúplný.');
  await run('/usr/bin/xattr', ['-cr', newApp]).catch(() => {});
  win.setProgressBar(-1);

  // replace the app after we quit, then start the new one
  const script = path.join(work, 'install.sh');
  const q = (p) => "'" + p.replace(/'/g, "'\\''") + "'";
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
  await dialog.showMessageBox(win, { type: 'info', buttons: ['Reštartovať'], message: `Verzia ${info.version} je pripravená.`, detail: 'Aplikácia sa teraz zavrie a o chvíľu sa spustí nová verzia.' });
  spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' }).unref();
  forceClose = true;
  if (relay) relay.stop();
  if (phone) phone.stop();
  app.quit();
}
