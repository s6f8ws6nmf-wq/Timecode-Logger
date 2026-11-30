'use strict';
// Timecode Logger – iPhone companion (served by the Mac app on the local network)
const FPS = 25, FRAME_MS = 40, DAY_MS = 86400000, DAY_FRAMES = 86400 * FPS;
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');

// ---------- storage helpers (private mode safe) ----------
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
};

const qs = new URLSearchParams(location.search);
let token = qs.get('t') || store.get('tcl_token', '');
if (qs.get('t')) store.set('tcl_token', token);

let state = store.get('tcl_state', { offsetMs: 0, labels: ['PTZ', 'CAM A', 'CAM B', 'CAM C', 'CAM D', 'IBA ZVUK'], entries: [], project: '', sequence: '', day: '', tzOffsetMin: new Date().getTimezoneOffset() });
let clockDelta = store.get('tcl_delta', 0);     // Mac clock − iPhone clock (ms)
let synced = false;
let queue = store.get('tcl_queue', []);        // ops waiting to be delivered to the Mac
let online = false;
let inflight = false;
let lastNewUid = null;
let sentLogs = store.get('tcl_sent', {});   // delivered phone entries not yet confirmed by the Mac's state

const api = (p) => `${p}${p.includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`;

// ---------- timecode ----------
function framesToTc(f) {
  f = ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
  const ff = f % FPS, s = Math.floor(f / FPS);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
}
function tcToFrames(tc) {
  const m = /^(\d\d):(\d\d):(\d\d):(\d\d)$/.exec(tc || '');
  return m ? ((+m[1] * 60 + +m[2]) * 60 + +m[3]) * FPS + +m[4] : 0;
}
// Same formula as the Mac app: Mac local time of day + manual offset.
function currentFrames() {
  const macNow = Date.now() + clockDelta;
  const local = macNow - (state.tzOffsetMin || 0) * 60000;
  const ms = ((local % DAY_MS) + DAY_MS) % DAY_MS;
  const f = Math.floor((ms + (state.offsetMs || 0)) / FRAME_MS);
  return ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
}
let lastShown = '';
function tick() {
  const tc = framesToTc(currentFrames());
  if (tc !== lastShown) { $('tc').textContent = tc; lastShown = tc; }
  requestAnimationFrame(tick);
}

async function syncTime() {
  let best = null;
  for (let i = 0; i < 6; i++) {
    try {
      const t0 = Date.now();
      const r = await fetch(api('/api/time'), { cache: 'no-store' });
      const t1 = Date.now();
      if (!r.ok) return;
      const d = await r.json();
      const rtt = t1 - t0;
      if (!best || rtt < best.rtt) best = { rtt, delta: d.now - (t0 + t1) / 2, tz: d.tzOffsetMin };
    } catch (_) { return; }
  }
  if (!best) return;
  clockDelta = best.delta; state.tzOffsetMin = best.tz; synced = true;
  store.set('tcl_delta', clockDelta);
  const off = Math.round(Math.abs(clockDelta));
  $('syncInfo').textContent = `zosynchronizované s Macom (±${Math.max(1, Math.round(best.rtt / 2))} ms)`;
  if (off > 2000) $('syncInfo').textContent += ` · hodiny iPhonu sa líšia o ${(clockDelta / 1000).toFixed(1)} s`;
}

// ---------- queue / delivery ----------
function saveQueue() { store.set('tcl_queue', queue); updateConn(); }
function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

async function flush() {
  if (inflight || !queue.length) return;
  inflight = true;
  const sent = JSON.stringify(queue);
  const ops = JSON.parse(sent);
  try {
    const r = await fetch(api('/api/ops'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops }), cache: 'no-store'
    });
    if (r.status === 403) { showFatal(); return; }
    if (r.ok) {
      if (!online) { online = true; }
      // drop exactly what was delivered; ops edited meanwhile stay and are re-sent (idempotent on the Mac)
      const sentStr = ops.map((o) => JSON.stringify(o));
      for (const o of ops) if (o.type === 'log') sentLogs[o.uid] = { uid: o.uid, tc: o.tc, label: o.label, note: o.note, src: 'phone' };
      store.set('tcl_sent', sentLogs);
      queue = queue.filter((o) => !sentStr.includes(JSON.stringify(o)));
      saveQueue();
    }
  } catch (_) { online = false; updateConn(); }   // offline – retry later
  finally { inflight = false; }
  if (queue.length && online) setTimeout(flush, 0);   // something changed while sending → send right away
}
setInterval(flush, 3000);

function enqueue(op) { queue.push(op); saveQueue(); renderList(); flush(); }

function logNow(label, btn) {
  const tc = framesToTc(currentFrames());          // capture before anything else
  const op = { type: 'log', uid: uid(), tc, label: label || '', note: '' };
  lastNewUid = op.uid;
  enqueue(op);
  if (navigator.vibrate) navigator.vibrate(30);
  if (btn) { btn.classList.remove('flash'); void btn.offsetWidth; btn.classList.add('flash'); }
  openSheet(op.uid, true);                          // focus happens inside this tap → keyboard opens
}

function setNote(u, note, label) {
  const pending = queue.find((o) => o.type === 'log' && o.uid === u);
  if (pending) {                                    // not delivered yet – just amend it
    pending.note = note;
    if (label !== undefined) pending.label = label;
    saveQueue(); renderList(); flush();
    return;
  }
  const upd = { type: 'update', uid: u, note };
  if (label !== undefined) upd.label = label;
  queue = queue.filter((o) => !(o.type === 'update' && o.uid === u));   // keep only the latest edit
  enqueue(upd);
}

// ---------- merged view: Mac entries + not yet delivered ----------
function viewEntries() {
  const map = new Map();
  for (const e of state.entries || []) map.set(e.uid, { ...e, pending: false });
  for (const e of Object.values(sentLogs)) if (!map.has(e.uid)) map.set(e.uid, { ...e, pending: false });
  for (const o of queue) {
    if (o.type === 'log' && !map.has(o.uid)) map.set(o.uid, { uid: o.uid, tc: o.tc, label: o.label, note: o.note, src: 'phone', pending: true });
    else if (o.type === 'log') { const e = map.get(o.uid); e.note = o.note || e.note; e.label = o.label; e.pending = true; }
    if (o.type === 'update' && map.has(o.uid)) {
      const e = map.get(o.uid);
      if (o.note !== undefined) e.note = o.note;
      if (o.label !== undefined) e.label = o.label;
      e.pending = true;
    }
  }
  return [...map.values()].sort((a, b) => tcToFrames(b.tc) - tcToFrames(a.tc));
}

function renderList() {
  const list = viewEntries();
  const box = $('rows');
  box.innerHTML = '';
  $('count').textContent = list.length ? `${list.length}` : '';
  if (!list.length) {
    box.innerHTML = '<div class="emptylist">Zatiaľ žiadne zápisy. Ťuknite na ZAPÍSAŤ TC alebo na tlačidlo kamery.</div>';
    return;
  }
  for (const e of list.slice(0, 300)) {
    const row = document.createElement('div');
    row.className = 'row' + (e.pending ? ' pending' : '') + (e.uid === lastNewUid ? ' new' : '');
    const a = document.createElement('div'); a.className = 'rtc'; a.textContent = e.tc;
    const b = document.createElement('div'); b.className = 'rlab'; b.textContent = e.label || '';
    const c = document.createElement('div'); c.className = 'rnote' + (e.note ? '' : ' empty'); c.textContent = e.note || 'ťuknite pre poznámku';
    row.append(a, b, c);
    if (e.pending || e.src === 'phone') {
      const d = document.createElement('div'); d.className = 'rsrc';
      d.textContent = e.pending ? '⏳ čaká na odoslanie do Macu' : '📱 z iPhonu';
      row.append(d);
    }
    row.addEventListener('click', () => openSheet(e.uid, false));
    box.appendChild(row);
  }
  lastNewUid = null;
}

// ---------- note sheet ----------
let sheetUid = null, sheetLabel;
function openSheet(u, isNew) {
  const e = viewEntries().find((x) => x.uid === u);
  if (!e) return;
  sheetUid = u; sheetLabel = e.label || '';
  $('sheetTc').textContent = e.tc;
  $('sheetState').textContent = isNew ? 'nový zápis' : (e.src === 'phone' ? '📱 z iPhonu' : '💻 z Macu');
  const lb = $('sheetLabels'); lb.innerHTML = '';
  const opts = ['', ...(state.labels || [])];
  if (sheetLabel && !opts.includes(sheetLabel)) opts.push(sheetLabel);
  for (const l of opts) {
    const b = document.createElement('button');
    b.textContent = l || 'bez štítka';
    b.className = l === sheetLabel ? 'sel' : '';
    b.addEventListener('click', () => { sheetLabel = l; lb.querySelectorAll('button').forEach((x) => x.classList.toggle('sel', x === b)); });
    lb.appendChild(b);
  }
  $('sheetNote').value = e.note || '';
  $('sheet').classList.remove('hidden');
  $('sheetNote').focus();
}
function closeSheet() { $('sheet').classList.add('hidden'); $('sheetNote').blur(); sheetUid = null; }
$('sheetSave').addEventListener('click', () => {
  if (sheetUid) {
    const e = viewEntries().find((x) => x.uid === sheetUid) || {};
    const note = $('sheetNote').value.trim();
    if ((note !== (e.note || '') || sheetLabel !== (e.label || ''))) setNote(sheetUid, note, sheetLabel);
  }
  closeSheet();
});
$('sheetCancel').addEventListener('click', closeSheet);
$('sheet').addEventListener('click', (ev) => { if (ev.target.id === 'sheet') $('sheetSave').click(); });

// ---------- UI ----------
function renderQuick() {
  const box = $('quick'); box.innerHTML = '';
  (state.labels || []).forEach((l) => {
    const b = document.createElement('button'); b.className = 'qb'; b.textContent = l;
    b.addEventListener('click', () => logNow(l, b));
    box.appendChild(b);
  });
}
function renderNames() {
  const parts = [state.sequence, state.day, state.project].filter(Boolean);
  $('names').textContent = parts.length ? parts.join(' · ') : 'Timecode Logger';
}
function updateConn() {
  const el = $('conn');
  const n = queue.length;
  if (online) { el.className = 'conn on'; el.textContent = n ? `Odosielam… (${n})` : '● Pripojené k Macu'; }
  else { el.className = 'conn off'; el.textContent = n ? `Offline · ${n} čaká` : 'Offline'; }
}
function showFatal() {
  const f = $('fatal');
  f.innerHTML = '<b>Neplatný alebo starý odkaz.</b><br><br>V aplikácii Timecode Logger na Macu kliknite na <b>📱 iPhone</b> a naskenujte QR kód znova.';
  f.classList.remove('hidden');
}
$('logBtn').addEventListener('click', () => logNow('', $('logBtn')));

// ---------- live connection to the Mac ----------
let es = null;
function connect() {
  if (!token) { showFatal(); return; }
  if (es) es.close();
  es = new EventSource(api('/api/events'));
  es.addEventListener('state', (ev) => {
    try {
      const s = JSON.parse(ev.data);
      const labelsChanged = JSON.stringify(s.labels) !== JSON.stringify(state.labels);
      state = s;
      const known = new Set((s.entries || []).map((e) => e.uid));
      for (const k of Object.keys(sentLogs)) if (known.has(k)) delete sentLogs[k];
      store.set('tcl_sent', sentLogs);
      store.set('tcl_state', { ...s, entries: (s.entries || []).slice(-300) });
      if (!synced) clockDelta = s.now - Date.now();   // rough until the precise sync finishes
      renderNames(); if (labelsChanged) renderQuick(); renderList();
    } catch (_) {}
  });
  es.onopen = () => { online = true; updateConn(); syncTime(); flush(); };
  es.onerror = () => { online = false; updateConn(); };
}
setInterval(() => { if (online) syncTime(); }, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { if (!es || es.readyState === 2) connect(); flush(); }
});

renderNames(); renderQuick(); renderList(); updateConn();
requestAnimationFrame(tick);
connect();
