// Local network server that lets an iPhone (Safari / home-screen web app) log timecodes
// and notes into the running Mac app. No internet needed – only the same Wi-Fi / hotspot.
'use strict';
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MOBILE_DIR = path.join(__dirname, 'mobile');
const STATIC = {
  '/m': ['index.html', 'text/html; charset=utf-8'],
  '/m/': ['index.html', 'text/html; charset=utf-8'],
  '/m/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/m/slate.js': ['slate.js', 'application/javascript; charset=utf-8'],
  '/m/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/m/icon.png': ['icon.png', 'image/png'],
  '/m/manifest.json': ['manifest.json', 'application/manifest+json'],
  // shared with the Mac windows: translations and icons
  '/m/i18n-dict.js': ['../i18n-dict.js', 'application/javascript; charset=utf-8'],
  '/m/i18n-hu.js': ['../i18n-hu.js', 'application/javascript; charset=utf-8'],
  '/m/i18n-pl.js': ['../i18n-pl.js', 'application/javascript; charset=utf-8'],
  '/m/i18n-de.js': ['../i18n-de.js', 'application/javascript; charset=utf-8'],
  '/m/i18n-cs.js': ['../i18n-cs.js', 'application/javascript; charset=utf-8'],
  '/m/i18n.js': ['../i18n.js', 'application/javascript; charset=utf-8'],
  '/m/icons.js': ['../icons.js', 'application/javascript; charset=utf-8']
};

function createPhoneServer({ tokenFile, onOps, onClients, library, onPairRequest }) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(tokenFile, 'utf8')) || {}; } catch (_) {}
  let changed = false;
  if (!cfg.token || !/^[a-f0-9]{16,}$/.test(cfg.token)) { cfg.token = crypto.randomBytes(12).toString('hex'); changed = true; }
  if (!cfg.topic || !/^tclog-[a-f0-9]{24}$/.test(cfg.topic)) { cfg.topic = 'tclog-' + crypto.randomBytes(12).toString('hex'); changed = true; }
  if (!cfg.key || Buffer.from(cfg.key, 'base64').length !== 32) { cfg.key = crypto.randomBytes(32).toString('base64'); changed = true; }
  const saveCfg = () => { try { fs.mkdirSync(path.dirname(tokenFile), { recursive: true }); fs.writeFileSync(tokenFile, JSON.stringify(cfg)); } catch (_) {} };
  if (!cfg.shareToken) { cfg.shareToken = crypto.randomBytes(12).toString('hex'); changed = true; }
  if (changed) saveCfg();
  const token = cfg.token;
  const keyUrl = Buffer.from(cfg.key, 'base64').toString('base64url');

  let state = { offsetMs: 0, labels: [], entries: [], project: '', sequence: '', day: '' };
  const clients = new Set();
  let port = null;

  const tzOffsetMin = () => new Date().getTimezoneOffset();
  const fullState = () => ({ ...state, tzOffsetMin: tzOffsetMin(), now: Date.now() });

  function broadcast() {
    const msg = `event: state\ndata: ${JSON.stringify(fullState())}\n\n`;
    for (const res of clients) { try { res.write(msg); } catch (_) {} }
  }
  // keep connections alive through Wi-Fi power saving / proxies
  setInterval(() => { for (const res of clients) { try { res.write(': ping\n\n'); } catch (_) {} } }, 15000).unref();

  let pairBusy = false;
  function authorized(req, url) {
    const t = url.searchParams.get('t') || req.headers['x-token'];
    return t === token || (cfg.shareToken && t === cfg.shareToken);
  }
  function json(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  const server = http.createServer((req, res) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch (_) { res.writeHead(400); return res.end(); }
    const p = url.pathname;

    if (p === '/' ) { res.writeHead(302, { Location: '/m' + url.search }); return res.end(); }

    if (STATIC[p] && req.method === 'GET') {
      const [file, type] = STATIC[p];
      fs.readFile(path.join(MOBILE_DIR, file), (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        res.end(buf);
      });
      return;
    }

    if (!p.startsWith('/api/')) { res.writeHead(404); return res.end('Not found'); }
    // pairing without the QR code: an iPhone on the same Wi‑Fi asks, the person at the Mac allows it
    if (p === '/api/pair' && req.method === 'POST') {
      const ra = req.socket.remoteAddress || '';
      if (req.headers['cf-connecting-ip'] || /^(::ffff:)?127\./.test(ra) || ra === '::1') return json(res, 403, { ok: false, error: 'Párovanie funguje len v rovnakej Wi‑Fi.' });
      if (pairBusy) return json(res, 429, { ok: false, error: 'Na Macu už čaká iná žiadosť o pripojenie.' });
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2000) req.destroy(); });
      req.on('end', async () => {
        let b = {}; try { b = JSON.parse(body || '{}'); } catch (_) {}
        const name = String(b.name || 'iPhone').slice(0, 40), code = String(b.code || '').replace(/\D/g, '').slice(0, 6);
        pairBusy = true;
        try {
          const ok = onPairRequest ? await onPairRequest({ name, code, device: String(b.device || '').slice(0, 30) }) : false;
          if (!ok) return json(res, 403, { ok: false, error: 'Na Macu odmietnuté.' });
          const host = String(req.headers.host || '').replace(/[^a-zA-Z0-9.:\[\]-]/g, '');
          json(res, 200, { ok: true, link: `http://${host}/m?t=${token}#r=${cfg.topic}&k=${keyUrl}` });
        } finally { pairBusy = false; }
      });
      return;
    }
    if (!authorized(req, url)) return json(res, 403, { error: 'Neplatný kľúč – naskenujte QR kód z Macu znova.' });

    if (p === '/api/time' && req.method === 'GET') return json(res, 200, { now: Date.now(), tzOffsetMin: tzOffsetMin() });
    if (p === '/api/state' && req.method === 'GET') return json(res, 200, fullState());

    if (p === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write('retry: 2000\n\n');
      res.write(`event: state\ndata: ${JSON.stringify(fullState())}\n\n`);
      clients.add(res);
      onClients && onClients(clients.size);
      req.on('close', () => { clients.delete(res); onClients && onClients(clients.size); });
      return;
    }

    if (p === '/api/ops' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        let ops;
        try { ops = JSON.parse(body).ops; } catch (_) { return json(res, 400, { error: 'bad json' }); }
        if (!Array.isArray(ops)) return json(res, 400, { error: 'ops missing' });
        const clean = ops.filter((o) => o && typeof o.uid === 'string' && o.uid.length < 64 &&
          (o.type === 'log' || o.type === 'update' || o.type === 'delete')).map((o) => ({
          type: o.type,
          uid: o.uid,
          tc: typeof o.tc === 'string' ? o.tc.slice(0, 11) : undefined,
          label: typeof o.label === 'string' ? o.label.slice(0, 40) : undefined,
          note: typeof o.note === 'string' ? o.note.slice(0, 2000) : undefined,
          flag: typeof o.flag === 'boolean' ? o.flag : undefined,
          by: typeof o.by === 'string' ? o.by.slice(0, 40) : undefined
        }));
        onOps(clean);
        json(res, 200, { ok: true, accepted: clean.map((o) => o.uid) });
      });
      return;
    }
    if (p.startsWith('/api/library') || p.startsWith('/api/day') || p.startsWith('/api/open') || p.startsWith('/api/sequence') || p === '/api/settc' || p === '/api/scene' || p === '/api/scenes' || p === '/api/labels' || p === '/api/sync' || p === '/api/iosupdate' || p === '/api/fps') {
      let body = '';
      const max = p === '/api/sync' ? 2e7 : 1e5;
      req.on('data', (c) => { body += c; if (body.length > max) req.destroy(); });
      req.on('end', async () => {
        let b = {};
        if (body) { try { b = JSON.parse(body); } catch (_) { return json(res, 400, { error: 'bad json' }); } }
        // the pairing token (iPhone app) sees the whole library; share links only the open sequence
        const t = url.searchParams.get('t') || req.headers['x-token'];
        const scope = t === token && url.searchParams.get('scope') === 'library' ? 'library' : 'sequence';
        const r = await libraryApi(req.method, p, b, scope);
        json(res, r.code, r.obj);
      });
      return;
    }
    json(res, 404, { error: 'unknown' });
  });

  // Library API – shared by HTTP and the encrypted internet relay.
  async function libraryApi(method, p, b, scope) {
    if (!library) return { code: 404, obj: { error: 'unknown' } };
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    try {
      if (p === '/api/library' && method === 'GET') {
        const t = library.tree(scope);
        return t.error ? { code: 409, obj: t } : { code: 200, obj: t };
      }
      const m = p.match(/^\/api\/day\/([a-z0-9]{1,40})\/([a-z0-9]{1,40})$/);
      if (m && method === 'GET') {
        const d = await library.day(m[1], m[2], scope);
        return d.ok ? { code: 200, obj: d } : { code: 404, obj: { error: d.error || 'Deň sa nenašiel.' } };
      }
      if (p === '/api/scenes' && method === 'GET') return { code: 200, obj: await library.act('getScenes', { by: '' }, scope) };
      if (p === '/api/sync' && method === 'POST' && library.sync) return { code: 200, obj: await library.sync(b, scope) };
      if (p === '/api/iosupdate' && method === 'POST' && library.iosUpdate) return { code: 200, obj: await library.iosUpdate({ by: str(b.by, 40) }, scope) };
      const body = { seq: str(b.seq, 40), day: str(b.day, 40), name: str(b.name, 120), label: str(b.label, 60), date: str(b.date, 10), by: str(b.by, 40), frames: Number(b.frames), at: Number(b.at), mode: str(b.mode, 10), fps: str(b.fps, 10), scene: typeof b.scene === 'string' ? str(b.scene, 60) : undefined, crew: typeof b.crew === 'string' ? str(b.crew, 2) : undefined, crewOp: b.crewOp === 'add' || b.crewOp === 'remove' ? b.crewOp : undefined,
        labels: (Array.isArray(b.labels) ? b.labels : typeof b.labels === 'string' ? b.labels.split('\u001f') : null)?.filter((x) => typeof x === 'string').map((x) => x.slice(0, 30)).slice(0, 30) || null };
      if (method === 'POST') {
        const action = { '/api/open': 'open', '/api/sequence/new': 'newSeq', '/api/day/new': 'newDay', '/api/day/edit': 'editDay', '/api/fps': 'setFps', '/api/settc': 'setTc', '/api/scene': 'setScene', '/api/labels': 'setLabels' }[p];
        if (action) return { code: 200, obj: await library.act(action, body, scope) };
      }
    } catch (err) { return { code: 500, obj: { error: String(err && err.message || err) } }; }
    return { code: 404, obj: { error: 'unknown' } };
  }

  function listen(p, tries = 0) {
    return new Promise((resolve) => {
      server.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && tries < 15) resolve(listen(p + 1, tries + 1));
        else resolve(null);
      });
      server.listen(p, '0.0.0.0', () => { port = p; resolve(p); });
    });
  }

  function addresses() {
    const out = [];
    const ifs = os.networkInterfaces();
    for (const [name, list] of Object.entries(ifs)) {
      for (const a of list || []) {
        if ((a.family === 'IPv4' || a.family === 4) && !a.internal && !a.address.startsWith('169.254.')) {
          out.push({ name, address: a.address });
        }
      }
    }
    // Wi-Fi (en0) first, then hotspot / other interfaces
    out.sort((x, y) => (x.name === 'en0' ? -1 : 0) - (y.name === 'en0' ? -1 : 0));
    return out;
  }

  return {
    start: () => listen(8765),
    get port() { return port; },
    get token() { return token; },
    get shareToken() { return cfg.shareToken; },
    newShareToken() { cfg.shareToken = crypto.randomBytes(12).toString('hex'); saveCfg(); return cfg.shareToken; },
    get relayConfig() { return { topic: cfg.topic, key: cfg.key, lastId: cfg.lastId }; },
    saveLastId(id) { cfg.lastId = id; clearTimeout(this._t); this._t = setTimeout(saveCfg, 2000); },
    addresses: () => (port ? addresses().map((a) => `${a.address}:${port}`) : []),
    get clientCount() { return clients.size; },
    libraryApi,
    setState(s) { state = { ...state, ...s }; broadcast(); },
    urls() { return port ? addresses().map((a) => ({ ...a, url: `http://${a.address}:${port}/m?t=${token}#r=${cfg.topic}&k=${keyUrl}` })) : []; },
    stop() { try { server.close(); } catch (_) {} for (const r of clients) { try { r.end(); } catch (_) {} } }
  };
}

module.exports = { createPhoneServer };
