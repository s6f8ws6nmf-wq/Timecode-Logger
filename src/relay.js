// Internet relay between the Mac app and the iPhone companion, via the free ntfy.sh pub/sub service.
// Everything is end-to-end encrypted (AES-256-GCM) with a key that exists only on the Mac and in the
// pairing QR code, so the relay service only ever sees random bytes.
//
// Message format (ntfy message body): base64( nonce[12] || ciphertext || tag[16] )
// Plaintext JSON: { from: 'mac'|'phone', kind: 'ops'|'state', ... }
'use strict';
const https = require('https');
const http = require('http');
const crypto = require('crypto');

const RELAY_BASE = process.env.TCL_RELAY || 'https://ntfy.sh';

function encrypt(keyBuf, obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64');
}
function decrypt(keyBuf, b64) {
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 29) throw new Error('short');
  const iv = buf.subarray(0, 12), tag = buf.subarray(buf.length - 16), ct = buf.subarray(12, buf.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', keyBuf, iv);
  d.setAuthTag(tag);
  return JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
}

function createRelay({ topic, keyB64, lastId, onOps, onStatus, onLastId, onRequest }) {
  const key = Buffer.from(keyB64, 'base64');
  const base = new URL(RELAY_BASE);
  const lib = base.protocol === 'http:' ? http : https;
  let req = null, stopped = false, retry = 2000, status = 'connecting', buf = '';
  let since = lastId || '12h';
  let lastStateHash = '';
  let pendingState = null, stateTimer = null;

  function setStatus(s) { if (s !== status) { status = s; onStatus && onStatus(s); } }

  function handleLine(line) {
    if (!line.trim()) return;
    let m; try { m = JSON.parse(line); } catch (_) { return; }
    if (m.event === 'open') { setStatus('online'); retry = 2000; return; }
    if (m.event !== 'message' || typeof m.message !== 'string') return;
    since = m.id; onLastId && onLastId(m.id);
    let msg; try { msg = decrypt(key, m.message); } catch (_) { return; }   // not ours / tampered
    if (msg.from === 'phone' && msg.kind === 'ops' && Array.isArray(msg.ops)) onOps(msg.ops, 'relay');
    // request/response (project browser). Old requests replayed after a restart are ignored.
    if (msg.from === 'phone' && msg.kind === 'req' && onRequest && typeof msg.id === 'string' && typeof msg.path === 'string' &&
        (!m.time || Math.abs(Date.now() / 1000 - m.time) < 90)) {
      handleRequest(msg);
    }
    // big requests (library sync) come in parts: base64 of the UTF-8 JSON {method, path, body}
    if (msg.from === 'phone' && msg.kind === 'reqpart' && onRequest && typeof msg.id === 'string' && Number.isInteger(msg.part) && Number.isInteger(msg.parts) &&
        msg.parts > 0 && msg.parts <= 400 && typeof msg.data === 'string' && (!m.time || Math.abs(Date.now() / 1000 - m.time) < 180)) {
      const id = msg.id.slice(0, 40);
      const p = reqParts.get(id) || { parts: msg.parts, got: new Map(), t: Date.now() };
      p.got.set(msg.part, msg.data); reqParts.set(id, p);
      for (const [k, v] of reqParts) if (Date.now() - v.t > 300000) reqParts.delete(k);
      if (p.got.size === p.parts) {
        reqParts.delete(id);
        try {
          const whole = JSON.parse(Buffer.from([...Array(p.parts).keys()].map((i) => p.got.get(i)).join(''), 'base64').toString('utf8'));
          if (typeof whole.path === 'string') handleRequest({ id, method: whole.method, path: whole.path, body: whole.body });
        } catch (_) {}
      }
    }
  }
  const reqParts = new Map();

  async function handleRequest(msg) {
    let r;
    try { r = await onRequest(msg.method === 'POST' ? 'POST' : 'GET', msg.path, msg.body || {}); } catch (err) { r = { code: 500, obj: { error: String(err) } }; }
    // ntfy keeps messages under 4 KB inline – split bigger answers into parts
    const text = Buffer.from(JSON.stringify(r.obj), 'utf8').toString('base64');   // data parts are base64 of UTF-8 JSON
    const CH = 2000, parts = Math.max(1, Math.ceil(text.length / CH));
    for (let i = 0; i < parts; i++) {
      await publish({ from: 'mac', kind: 'res', id: msg.id.slice(0, 40), code: r.code, part: i, parts, data: text.slice(i * CH, (i + 1) * CH) });
    }
  }

  function subscribe() {
    if (stopped) return;
    setStatus(status === 'online' ? 'online' : 'connecting');
    const url = new URL(`${base.pathname.replace(/\/$/, '')}/${topic}/json?since=${encodeURIComponent(since)}`, base);
    req = lib.get(url, { headers: { 'User-Agent': 'TimecodeLogger' }, timeout: 75000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return fail(); }
      setStatus('online');
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); handleLine(line); }
      });
      res.on('end', fail);
      res.on('error', fail);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));   // ntfy sends keepalives every ~45 s
    req.on('error', fail);
  }
  let failing = false;
  function fail() {
    if (stopped || failing) return;
    failing = true; buf = '';
    setStatus('offline');
    setTimeout(() => { failing = false; subscribe(); }, retry);
    retry = Math.min(retry * 2, 60000);
  }

  function publish(obj) {
    return new Promise((resolve) => {
      const body = encrypt(key, obj);
      const url = new URL(`${base.pathname.replace(/\/$/, '')}/${topic}`, base);
      const r = lib.request(url, { method: 'POST', headers: { 'User-Agent': 'TimecodeLogger', 'Content-Type': 'text/plain' }, timeout: 15000 }, (res) => {
        res.resume(); resolve(res.statusCode === 200);
      });
      r.on('timeout', () => r.destroy());
      r.on('error', () => resolve(false));
      r.end(body);
    });
  }

  // Small state for the phone (TC sync, buttons, names, LAN addresses). Sent only when it changes,
  // debounced, to stay well within the free service's limits.
  function publishState(s) {
    const hash = JSON.stringify(s);
    if (hash === lastStateHash) return;
    pendingState = s;
    clearTimeout(stateTimer);
    stateTimer = setTimeout(async () => {
      const st = pendingState; const h = JSON.stringify(st);
      const ok = await publish({ from: 'mac', kind: 'state', ...st, now: Date.now() });
      if (ok) lastStateHash = h; else setTimeout(() => publishState(st), 30000);
    }, 2500);
  }

  subscribe();
  return {
    publishState,
    get status() { return status; },
    stop() { stopped = true; try { req && req.destroy(); } catch (_) {} }
  };
}

module.exports = { createRelay, encrypt, decrypt, RELAY_BASE };
