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
let sentLogs = store.get('tcl_sent', {});
let deleted = store.get('tcl_deleted', []);   // uids deleted on this phone   // delivered phone entries not yet confirmed by the Mac's state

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
      for (const o of ops) if (o.type === 'log') sentLogs[o.uid] = { uid: o.uid, tc: o.tc, label: o.label, note: o.note, src: 'phone', by: o.by };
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

let myName = store.get('tcl_name', '');
function askName(force) {
  if (myName && !force) return myName;
  const n = prompt('Vaše meno (uvidia ho ostatní pri vašich zápisoch):', myName || '');
  if (n !== null) { myName = n.trim().slice(0, 30); store.set('tcl_name', myName); renderWho(); }
  return myName;
}
function renderWho() { $('who').textContent = '👤 ' + (myName || 'meno'); }
function logNow(label, btn) {
  const tc = framesToTc(currentFrames());          // capture before anything else
  if (!myName) askName();
  const op = { type: 'log', uid: uid(), tc, label: label || '', note: '', by: myName };
  lastNewUid = op.uid;
  enqueue(op);
  if (navigator.vibrate) navigator.vibrate(30);
  if (btn) { btn.classList.remove('flash'); void btn.offsetWidth; btn.classList.add('flash'); }
  openSheet(op.uid, true);                          // focus happens inside this tap → keyboard opens
}

function parseTcIn(s) {
  s = String(s || '').trim();
  let p;
  if (/^\d{1,8}$/.test(s)) { const d = s.padStart(8, '0'); p = [d.slice(0, 2), d.slice(2, 4), d.slice(4, 6), d.slice(6, 8)]; }
  else { p = s.split(/[:;.,\s]/).filter(Boolean); if (p.length !== 4 || !p.every((x) => /^\d{1,2}$/.test(x))) return null; }
  const [h, m, sec, f] = p.map(Number);
  if (h > 23 || m > 59 || sec > 59 || f >= FPS) return null;
  return ((h * 60 + m) * 60 + sec) * FPS + f;
}
function deleteEntry(u) {
  const pendingLog = queue.some((o) => o.type === 'log' && o.uid === u);
  queue = queue.filter((o) => o.uid !== u);
  if (!pendingLog) queue.push({ type: 'delete', uid: u });     // the Mac has it → tell it to delete
  delete sentLogs[u]; store.set('tcl_sent', sentLogs);
  deleted.push(u); if (deleted.length > 500) deleted = deleted.slice(-500); store.set('tcl_deleted', deleted);
  saveQueue(); renderList(); flush();
}
function setNote(u, note, label, tc) {
  const pending = queue.find((o) => o.type === 'log' && o.uid === u);
  if (pending) {                                    // not delivered yet – just amend it
    pending.note = note;
    if (label !== undefined) pending.label = label;
    if (tc) pending.tc = tc;
    saveQueue(); renderList(); flush();
    return;
  }
  const upd = { type: 'update', uid: u, note, by: myName };
  if (label !== undefined) upd.label = label;
  if (tc) upd.tc = tc;
  queue = queue.filter((o) => !(o.type === 'update' && o.uid === u));   // keep only the latest edit
  enqueue(upd);
}

// ---------- merged view: Mac entries + not yet delivered ----------
function viewEntries() {
  const map = new Map();
  for (const e of state.entries || []) map.set(e.uid, { ...e, pending: false });
  for (const e of Object.values(sentLogs)) if (!map.has(e.uid)) map.set(e.uid, { ...e, pending: false });
  for (const o of queue) {
    if (o.type === 'log' && !map.has(o.uid)) map.set(o.uid, { uid: o.uid, tc: o.tc, label: o.label, note: o.note, src: 'phone', by: o.by, pending: true });
    else if (o.type === 'log') { const e = map.get(o.uid); e.note = o.note || e.note; e.label = o.label; e.tc = o.tc || e.tc; e.pending = true; }
    if (o.type === 'update' && map.has(o.uid)) {
      const e = map.get(o.uid);
      if (o.note !== undefined) e.note = o.note;
      if (o.label !== undefined) e.label = o.label;
      if (o.tc) e.tc = o.tc;
      e.pending = true;
    }
  }
  for (const u of deleted) map.delete(u);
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
    const ed = document.createElement('span'); ed.className = 'redit'; ed.textContent = '✎'; b.prepend(ed);
    row.append(a, b, c);
    if (e.pending || e.src === 'phone') {
      const d = document.createElement('div'); d.className = 'rsrc';
      d.textContent = e.pending ? '⏳ čaká na odoslanie do Macu' : ('📱 ' + (e.by || 'z telefónu'));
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
  $('sheetTc').value = e.tc; $('sheetTc').classList.remove('bad');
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
    const f = parseTcIn($('sheetTc').value);
    if (f === null) { $('sheetTc').classList.add('bad'); $('sheetTc').focus(); return; }
    const tc = framesToTc(f);
    if (note !== (e.note || '') || sheetLabel !== (e.label || '') || tc !== e.tc) setNote(sheetUid, note, sheetLabel, tc !== e.tc ? tc : undefined);
  }
  closeSheet();
});
$('sheetCancel').addEventListener('click', closeSheet);
$('sheetDelete').addEventListener('click', () => {
  if (!sheetUid) return;
  const e = viewEntries().find((x) => x.uid === sheetUid) || {};
  if (!confirm(`Vymazať zápis ${e.tc || ''}?` + (e.src === 'phone' ? '' : '\nZmaže sa aj na Macu.'))) return;
  deleteEntry(sheetUid); closeSheet();
});
$('sheetTc').addEventListener('input', (ev) => ev.target.classList.toggle('bad', parseTcIn(ev.target.value) === null));
document.querySelectorAll('.nudges button').forEach((b) => b.addEventListener('click', () => {
  const f = parseTcIn($('sheetTc').value); if (f === null) return;
  $('sheetTc').value = framesToTc(f + Number(b.dataset.n)); $('sheetTc').classList.remove('bad');
}));
$('sheet').addEventListener('click', (ev) => { if (ev.target.id === 'sheet') $('sheetSave').click(); });

// ---------- export (same formats as the Mac app) ----------
function exportFile(kind, entriesIn, meta) {
  const P = meta || { project: state.project, sequence: state.sequence, day: state.day };
  const list = (entriesIn || viewEntries()).slice().sort((a, b) => tcToFrames(a.tc) - tcToFrames(b.tc));
  const clean = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  const base = [P.sequence, P.day, P.project].filter(Boolean).join('_').replace(/[\/\\:*?"<>|]/g, '-') || 'TC Logger';
  let text, name = base, type = 'text/plain';
  if (kind === 'avid') {
    const colors = ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'white', 'black'];
    text = list.map((e) => {
      const i = (state.labels || []).findIndex((l) => l.toLowerCase() === (e.label || '').toLowerCase());
      const comment = [clean(e.label), clean(e.note)].filter(Boolean).join(' - ') || e.tc;
      return ['TCLogger', e.tc, 'V1', i >= 0 ? colors[i % colors.length] : 'red', comment, '1'].join('\t');
    }).join('\n') + '\n';
    name += '_AVID.txt';
  } else if (kind === 'csv') {
    const q = (s) => '"' + String(s || '').replace(/"/g, '""') + '"';
    text = '﻿Timecode;Štítok;Poznámka;Zapísal\n' + list.map((e) => [q(e.tc), q(e.label), q(e.note), q(e.by)].join(';')).join('\n') + '\n';
    name += '.csv'; type = 'text/csv';
  } else {
    const w = Math.max(0, ...list.map((e) => (e.label || '').length));
    text = [`Knižnica: ${P.project || ''}`, ...(P.sequence ? [`Projekt: ${P.sequence}`] : []), ...(P.day ? [`Sekvencia: ${P.day}`] : []),
      'Timecode: PAL 25 fps', `Počet záznamov: ${list.length}`, '-'.repeat(60),
      ...list.map((e, i) => [String(i + 1).padStart(3, '0'), e.tc, ...(w ? [(e.label || '').padEnd(w)] : []), clean(e.note)].join('  ').trimEnd())].join('\n') + '\n';
    name += '.txt';
  }
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => {}); return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
document.querySelectorAll('.exp button').forEach((b) => b.addEventListener('click', () => exportFile(b.dataset.x)));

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
  const parts = [state.project, state.sequence, state.day].filter(Boolean);
  $('names').textContent = parts.length ? parts.join(' › ') : 'Timecode Logger';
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
      if (s.projectId && state.projectId && s.projectId !== state.projectId) { sentLogs = {}; deleted = []; store.set('tcl_deleted', deleted); }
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

// ---------- library browser: Knižnica › Projekt › Sekvencia (saved on the Mac) ----------
// Mac fields: name = knižnica, sequence = projekt, day = sekvencia
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nEntries = (n) => n === 1 ? '1 zápis' : (n >= 2 && n <= 4 ? `${n} zápisy` : `${n} zápisov`);
const NOLIB = '(bez knižnice)', NOPROJ = '(bez projektu)', NOSEQ = '(bez sekvencie)';
const libOf = (p) => p.name || NOLIB, projOf = (p) => p.sequence || NOPROJ, seqOf = (p) => p.day || NOSEQ;
const fmtDate = (iso) => { try { return new Date(iso).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } };
async function papi(method, path, body) {
  const r = await fetch(api(path), { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (_) {}
  if (r.status === 404 && j.error === 'unknown') throw new Error('Knižnica potrebuje aplikáciu na Macu 1.11 alebo novšiu.');
  if (!r.ok) throw new Error(j.error || ('Chyba ' + r.status));
  return j;
}
let pAll = [], pNav = [], pLeaf = false;   // pLeaf: detail / form is shown (Späť → back to the list)          // pNav: [] = knižnice, [lib] = projekty, [lib, proj] = sekvencie
function pShow(title, html, back) {
  $('projTitle').textContent = title;
  $('projBack').classList.toggle('hidden', !back);
  $('projBack').textContent = back ? '‹ ' + back : '';
  $('projBody').innerHTML = html; $('proj').classList.remove('hidden');
}
function pClose() { $('proj').classList.add('hidden'); }
const curMark = (has) => has ? '<span class="pcur">NA MACU</span>' : '';
const plural = (n, a, b, c) => `${n} ${n === 1 ? a : (n >= 2 && n <= 4 ? b : c)}`;
function groupRow(key, title, items, isLib) {
  const latest = items.map((p) => p.modified || '').sort().pop();
  const what = isLib ? plural(new Set(items.map(projOf)).size, 'projekt', 'projekty', 'projektov') : plural(items.length, 'sekvencia', 'sekvencie', 'sekvencií');
  return `<button class="prow" data-k="${esc(key)}"><span class="pt">${esc(title)}</span>` +
    `<span class="ps">${what}${latest ? ' · ' + esc(fmtDate(latest)) : ''}</span>${curMark(items.some((p) => p.current))}</button>`;
}
function uniq(list, f) { const m = new Map(); for (const p of list) { const k = f(p); if (!m.has(k)) m.set(k, []); m.get(k).push(p); } return m; }
async function pLoad() {
  pShow('Knižnica', '<div class="pmsg">Načítavam z Macu…</div>', null);
  try { pAll = (await papi('GET', '/api/projects')).projects; pRender(); }
  catch (err) { pShow('Knižnica', `<div class="pmsg err">${esc(err.message)}</div>`, null); }
}
function pRender() {
  pLeaf = false;
  const [lib, proj] = pNav;
  if (pNav.length === 0) {
    const libs = uniq(pAll, libOf);
    pShow('Knižnice', (libs.size ? [...libs].map(([k, v]) => groupRow(k, k, v, true)).join('') : '<div class="pmsg">Na Macu zatiaľ nie je nič uložené.</div>') +
      '<button class="pnew primary" id="pNewBtn">＋ Nová knižnica</button>', null);
    document.querySelectorAll('.prow').forEach((b) => b.addEventListener('click', () => { pNav = [b.dataset.k]; pRender(); }));
    $('pNewBtn').addEventListener('click', () => pNewForm('', ''));
  } else if (pNav.length === 1) {
    const projs = uniq(pAll.filter((p) => libOf(p) === lib), projOf);
    pShow(lib, [...projs].map(([k, v]) => groupRow(k, k, v, false)).join('') + '<button class="pnew primary" id="pNewBtn">＋ Nový projekt</button>', 'Knižnice');
    document.querySelectorAll('.prow').forEach((b) => b.addEventListener('click', () => { pNav = [lib, b.dataset.k]; pRender(); }));
    $('pNewBtn').addEventListener('click', () => pNewForm(lib === NOLIB ? '' : lib, ''));
  } else {
    const seqs = pAll.filter((p) => libOf(p) === lib && projOf(p) === proj).sort((a, b) => seqOf(a).localeCompare(seqOf(b), 'sk', { numeric: true }));
    pShow(proj, seqs.map((p) => `<button class="prow" data-id="${esc(p.id)}"><span class="pt">${esc(seqOf(p))}</span>` +
      `<span class="ps">${nEntries(p.count || 0)}${p.unsaved ? ' · zatiaľ neuložená' : (p.modified ? ' · ' + esc(fmtDate(p.modified)) : '')}</span>${curMark(p.current)}</button>`).join('') +
      '<button class="pnew primary" id="pNewBtn">＋ Nová sekvencia</button>', lib);
    document.querySelectorAll('.prow').forEach((b) => b.addEventListener('click', () => pDetail(pAll.find((p) => p.id === b.dataset.id))));
    $('pNewBtn').addEventListener('click', () => pNewForm(lib === NOLIB ? '' : lib, proj === NOPROJ ? '' : proj));
  }
}
async function pDetail(p) {
  pNav = [libOf(p), projOf(p)];
  pShow(seqOf(p), '<div class="pmsg">Načítavam…</div>', projOf(p)); pLeaf = true;
  try {
    const d = await papi('GET', '/api/projects/' + encodeURIComponent(p.id));
    const list = d.entries.slice().sort((a, b) => tcToFrames(a.tc) - tcToFrames(b.tc));
    pShow(seqOf(p), `<div class="pmsg">${esc([libOf(p), projOf(p), seqOf(p)].join(' › '))}</div>` +
      (p.current ? '<div class="pmsg ok">✓ Táto sekvencia je otvorená na Macu</div>' : '<button class="pnew primary" id="pOpen">Otvoriť na Macu</button>') +
      '<div class="pexp">Export: <button data-k="txt">TXT</button><button data-k="avid">Avid</button><button data-k="csv">CSV</button></div>' +
      `<div class="listhead"><span>Zápisy · ${nEntries(list.length)}</span></div>` +
      (list.length ? list.map((e) => `<div class="row"><span class="rtc">${esc(e.tc)}</span><span class="rlab">${esc(e.label)}</span>` +
        (e.note ? `<span class="rnote">${esc(e.note)}</span>` : '') + (e.by ? `<span class="rsrc">📱 ${esc(e.by)}</span>` : '') + '</div>').join('') : '<div class="pmsg">Žiadne zápisy.</div>'), projOf(p));
    document.querySelectorAll('.pexp button').forEach((b) => b.addEventListener('click', () => exportFile(b.dataset.k, list, { project: d.name, sequence: d.sequence, day: d.day })));
    if ($('pOpen')) $('pOpen').addEventListener('click', async () => {
      if (!confirm('Otvoriť túto sekvenciu na Macu?\n\nMac najprv automaticky uloží to, čo má teraz otvorené.')) return;
      $('pOpen').disabled = true; $('pOpen').textContent = 'Otváram…';
      try { const r = await papi('POST', '/api/projects/open', { id: p.id, by: myName || '' }); if (!r.ok) throw new Error(r.error || 'Nepodarilo sa.'); pClose(); }
      catch (err) { alert(err.message); $('pOpen').disabled = false; $('pOpen').textContent = 'Otvoriť na Macu'; }
    });
  } catch (err) { pShow(seqOf(p), `<div class="pmsg err">${esc(err.message)}</div>`, projOf(p)); }
}
function pNewForm(lib, proj) {
  const what = !lib ? 'Nová knižnica' : (!proj ? 'Nový projekt' : 'Nová sekvencia');
  pShow(what, `<label class="pl">Knižnica<input id="npLib" value="${esc(lib)}" placeholder="napr. HOTEL SK"></label>` +
    `<label class="pl">Projekt<input id="npProj" value="${esc(proj)}" placeholder="napr. Epizóda 3"></label>` +
    '<label class="pl">Sekvencia<input id="npSeq" placeholder="napr. SEQ01"></label>' +
    '<div class="pmsg">Mac najprv uloží to, čo má otvorené, potom založí a otvorí novú sekvenciu.</div><button class="pnew primary" id="npGo">Založiť</button>', 'Späť');
  pLeaf = true;
  setTimeout(() => { const f = !lib ? 'npLib' : (!proj ? 'npProj' : 'npSeq'); $(f).focus(); }, 50);
  $('npGo').addEventListener('click', async () => {
    const body = { project: $('npLib').value.trim(), sequence: $('npProj').value.trim(), day: $('npSeq').value.trim(), by: myName || '' };
    if (!body.project) { alert('Zadajte knižnicu.'); return; }
    $('npGo').disabled = true; $('npGo').textContent = 'Zakladám…';
    try { const r = await papi('POST', '/api/projects/new', body); if (!r.ok) throw new Error(r.error || 'Nepodarilo sa.'); pClose(); }
    catch (err) { alert(err.message); $('npGo').disabled = false; $('npGo').textContent = 'Založiť'; }
  });
}
$('names').addEventListener('click', () => { pNav = []; const s = state; if (s.project) pNav = s.sequence ? [s.project, s.sequence] : [s.project]; pLoad(); });
$('projClose').addEventListener('click', pClose);
$('projBack').addEventListener('click', () => { if (!pLeaf) pNav = pNav.slice(0, -1); pRender(); });

renderNames(); renderQuick(); renderList(); updateConn(); renderWho();
$('who').addEventListener('click', () => askName(true));
requestAnimationFrame(tick);
connect();
