const { app, BrowserWindow, ipcMain, dialog, Menu, shell, net, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { createPhoneServer } = require('./phone-server');
const { createRelay } = require('./relay');

let relay = null;
let relayStatus = 'offline';

let phone = null;

let win = null;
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
        { label: 'Nový projekt', accelerator: 'CmdOrCtrl+N', click: () => send('new') },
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
        { type: 'separator' },
        { label: 'Pripojiť iPhone…', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('phone') }
      ]
    },
    { role: 'windowMenu', label: 'Okno' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1000,
    height: 840,
    minWidth: 720,
    minHeight: 600,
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

// ---- iPhone companion ----
ipcMain.on('push-state', (_e, s) => {
  if (phone) phone.setState(s);
  if (relay && phone) {
    const { offsetMs, labels, project, sequence, day } = s;
    relay.publishState({ offsetMs, labels, project, sequence, day, tzOffsetMin: new Date().getTimezoneOffset(), addrs: phone.addresses() });
  }
});
ipcMain.handle('relay-status', () => relayStatus);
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

app.whenReady().then(async () => {
  app.setName('Timecode Logger');
  buildMenu();
  createWindow();
  phone = createPhoneServer({
    tokenFile: path.join(app.getPath('userData'), 'phone.json'),
    onOps: (ops) => { if (win) win.webContents.send('remote-ops', ops); },
    onClients: (n) => { if (win) win.webContents.send('phone-clients', n); }
  });
  const port = await phone.start();
  if (!port) console.error('Phone server could not start');
  const rc = phone.relayConfig;
  relay = createRelay({
    topic: rc.topic, keyB64: rc.key, lastId: rc.lastId,
    onOps: (ops) => { if (win) win.webContents.send('remote-ops', ops); },
    onStatus: (st) => { relayStatus = st; if (win) win.webContents.send('relay-status', st); },
    onLastId: (id) => phone.saveLastId(id)
  });
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 3600 * 1000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (phone) phone.stop(); if (relay) relay.stop(); app.quit(); });

// ---- update check (GitHub) ----
const UPDATE_URL = 'https://raw.githubusercontent.com/s6f8ws6nmf-wq/Timecode-Logger/main/version.json';
const DMG_URL = (arch) => `https://media.githubusercontent.com/media/s6f8ws6nmf-wq/Timecode-Logger/main/download/Timecode-Logger-${arch === 'arm64' ? 'AppleSilicon' : 'Intel'}.dmg`;
function newer(a, b) {   // is version a newer than b
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return false;
}
let updateShown = false;
async function checkForUpdates(manual) {
  let info;
  try {
    const r = await net.fetch(UPDATE_URL + '?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    info = await r.json();
  } catch (err) {
    if (manual) dialog.showMessageBox(win, { type: 'warning', message: 'Aktualizácie sa nepodarilo skontrolovať.', detail: 'Skontrolujte pripojenie na internet a skúste to znova.' });
    return;
  }
  const current = app.getVersion();
  if (!newer(info.version, current)) {
    if (manual) dialog.showMessageBox(win, { type: 'info', message: 'Máte najnovšiu verziu.', detail: `Timecode Logger ${current}` });
    return;
  }
  if (updateShown && !manual) return;
  updateShown = true;
  const r = await dialog.showMessageBox(win, {
    type: 'info',
    buttons: ['Stiahnuť novú verziu', 'Neskôr'],
    defaultId: 0, cancelId: 1,
    message: `Je dostupná nová verzia ${info.version}`,
    detail: `Máte verziu ${current}.` + (info.notes ? `\n\nNovinky:\n${info.notes}` : '') +
      '\n\nPo stiahnutí otvorte DMG, aplikáciu ukončite a novú pretiahnite do Aplikácií (nahradiť).'
  });
  if (r.response === 0) shell.openExternal(DMG_URL(process.arch));
}
