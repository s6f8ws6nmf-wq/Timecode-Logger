'use strict';
// Timecode Logger – iPhone companion (served by the Mac app on the local network)
const DAY_MS = 86400000;
// frame rate of the Mac library (state.fps): 23.976 … 60, drop-frame for 29.97/59.94 DF
const RATES = { '23.976': [24, 24000 / 1001, 0, '23,976 fps'], '24': [24, 24, 0, '24 fps'], '25': [25, 25, 0, 'PAL 25 fps'], '29.97': [30, 30000 / 1001, 0, '29,97 fps NDF'],
  '29.97df': [30, 30000 / 1001, 2, '29,97 fps DF'], '30': [30, 30, 0, '30 fps'], '48': [48, 48, 0, '48 fps'], '50': [50, 50, 0, '50 fps'],
  '59.94': [60, 60000 / 1001, 0, '59,94 fps NDF'], '59.94df': [60, 60000 / 1001, 4, '59,94 fps DF'], '60': [60, 60, 0, '60 fps'] };
let FPS = 25, FRAME_MS = 40, DROP = 0, DAY_FRAMES = 86400 * 25, RATE_LABEL = 'PAL 25 fps', rateId = '';
function setRate(id) {
  const r = RATES[id] || RATES['25']; if (id === rateId) return; rateId = id;
  [FPS, , DROP, RATE_LABEL] = r; FRAME_MS = 1000 / r[1]; DAY_FRAMES = FPS * 86400 - DROP * (1440 - 144);
  const el = document.getElementById('rateTag'); if (el) el.textContent = RATE_LABEL;
}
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
setRate(state.fps || '25');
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
  if (DROP) { const per10 = FPS * 600 - 9 * DROP, perMin = FPS * 60 - DROP, d = Math.floor(f / per10), m = f % per10; f += 9 * DROP * d + (m > DROP ? DROP * Math.floor((m - DROP) / perMin) : 0); }
  const ff = f % FPS, s = Math.floor(f / FPS);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${DROP ? ';' : ':'}${pad(ff)}`;
}
function partsToFrames(h, m, s, f) {
  if (DROP && s === 0 && f < DROP && m % 10 !== 0) f = DROP;
  const mins = h * 60 + m;
  return (mins * 60 + s) * FPS + f - DROP * (mins - Math.floor(mins / 10));
}
function tcToFrames(tc) {
  const m = /^(\d\d):(\d\d):(\d\d)[:;](\d\d)$/.exec(tc || '');
  return m ? partsToFrames(+m[1], +m[2], +m[3], +m[4]) : 0;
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
  const n = prompt(T('Vaše meno (uvidia ho ostatní pri vašich zápisoch):'), myName || '');
  if (n !== null) { myName = n.trim().slice(0, 30); store.set('tcl_name', myName); renderWho(); }
  return myName;
}
function renderWho() { $('who').innerHTML = ico('sliders'); $('who').title = (myName ? myName + ' · ' : '') + T('Nastavenia'); }
const T = (s) => (window.I18N ? I18N.t(s) : s);
// settings: name + language
function openSettings() {
  $('setName').value = myName || '';
  $('setLang').value = (window.I18N && I18N.lang) || 'sk';
  $('setTheme').value = store.get('tcl_theme', 'auto');
  if (window.Slate) $('setSlate').value = Slate.mode();
  $('setSheet').classList.remove('hidden');
}
$('setCancel').addEventListener('click', () => $('setSheet').classList.add('hidden'));
$('setSave').addEventListener('click', () => {
  myName = $('setName').value.trim().slice(0, 30); store.set('tcl_name', myName);
  if (window.I18N) I18N.setLang($('setLang').value);
  { const t = $('setTheme').value; store.set('tcl_theme', t); if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme'); }
  if (window.Slate) Slate.setMode($('setSlate').value);
  $('setSheet').classList.add('hidden'); renderWho(); renderList(); renderNames(); updateConn();
});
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
  return partsToFrames(h, m, sec, f);
}
// undo: deleted entries can be brought back (as a new entry with the same timecode, label and note)
const undoStack = [];
let undoTimer = null;
function showUndo(e) {
  let t = $('undoToast');
  if (!t) {
    t = document.createElement('div'); t.id = 'undoToast'; t.className = 'undo-toast';
    t.innerHTML = '<span class="ut-text"></span><button class="ut-btn">Vrátiť</button>';
    t.querySelector('.ut-btn').addEventListener('click', undoDelete);
    document.body.appendChild(t);
  }
  t.querySelector('.ut-text').textContent = T('Vymazaný zápis') + ' ' + e.tc;
  t.classList.add('on');
  clearTimeout(undoTimer); undoTimer = setTimeout(() => t.classList.remove('on'), 10000);
}
function undoDelete() {
  const e = undoStack.pop(); if (!e) return;
  enqueue({ type: 'log', uid: uid(), tc: e.tc, label: e.label || '', note: e.note || '', by: myName });
  if (navigator.vibrate) navigator.vibrate(30);
  const t = $('undoToast');
  if (undoStack.length) showUndo(undoStack[undoStack.length - 1]); else if (t) t.classList.remove('on');
}
function deleteEntry(u) {
  const old = viewEntries().find((x) => x.uid === u);
  if (old) { undoStack.push({ tc: old.tc, label: old.label, note: old.note }); showUndo(old); }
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
    row.className = 'row' + (e.pending ? ' pending' : '') + (e.uid === lastNewUid ? ' new' : '') + (isSlate(e) ? ' slate' : '');
    const a = document.createElement('div'); a.className = 'rtc'; a.textContent = e.tc;
    const b = document.createElement('div'); b.className = 'rlab'; b.textContent = e.label || '';
    const c = document.createElement('div'); c.className = 'rnote' + (e.note ? '' : ' empty'); c.textContent = e.note || 'ťuknite pre poznámku';
    const ed = document.createElement('span'); ed.className = 'redit'; ed.innerHTML = ico('pencil'); b.prepend(ed);
    row.append(a, b, c);
    if (e.pending || e.src === 'phone') {
      const d = document.createElement('div'); d.className = 'rsrc';
      d.innerHTML = ico(e.pending ? 'clock' : 'phone'); d.append(e.pending ? 'čaká na odoslanie do Macu' : (e.by || 'z telefónu'));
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
  $('sheetState').innerHTML = isNew ? '' : ico(e.src === 'phone' ? 'phone' : 'laptop'); $('sheetState').append(isNew ? 'nový zápis' : (e.src === 'phone' ? 'z iPhonu' : 'z Macu'));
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
  if (!confirm(T(`Vymazať zápis ${e.tc || ''}?`) + (e.src === 'phone' ? '' : '\n' + T('Zmaže sa aj na Macu.')))) return;
  deleteEntry(sheetUid); closeSheet();
});
$('sheetTc').addEventListener('input', (ev) => ev.target.classList.toggle('bad', parseTcIn(ev.target.value) === null));
document.querySelectorAll('.nudges button').forEach((b) => b.addEventListener('click', () => {
  const f = parseTcIn($('sheetTc').value); if (f === null) return;
  const n = Number(b.dataset.n); $('sheetTc').value = framesToTc(f + (Math.abs(n) === 25 ? Math.sign(n) * FPS : n)); $('sheetTc').classList.remove('bad');
}));
$('sheet').addEventListener('click', (ev) => { if (ev.target.id === 'sheet') $('sheetSave').click(); });

// ---------- export (same formats as the Mac app) ----------
// what to export: everything / only slates (KLAPKA) / only log entries without slates
function isSlate(e) { return /^(KLAPKA|SLATE)$/i.test(String((e && e.label) || '').trim()); }
let expFlt = store.get('tcl_expflt', 'all');
function fltOptions() {
  return [['all', 'Všetko'], ['slates', 'Iba klapky'], ['logs', 'Bez klapiek']]
    .map(([v, t]) => `<option value="${v}"${v === expFlt ? ' selected' : ''}>${T(t)}</option>`).join('');
}
function bindFlt(root) {
  (root || document).querySelectorAll('select.expflt').forEach((s) => {
    s.innerHTML = fltOptions();
    s.onchange = () => { expFlt = s.value; store.set('tcl_expflt', expFlt); document.querySelectorAll('select.expflt').forEach((x) => { x.value = expFlt; }); };
  });
}
bindFlt();
function exportFile(kind, entriesIn, meta) { const f = buildExport(kind, entriesIn, meta); if (f) shareFiles([f]); else alert(T('Žiadne zápisy na export.')); }
function buildExport(kind, entriesIn, meta) {
  const P = meta || { project: state.project, sequence: state.sequence, day: state.day, date: state.date };
  const list = (entriesIn || viewEntries()).slice().sort((a, b) => tcToFrames(a.tc) - tcToFrames(b.tc))
    .filter((e) => (expFlt === 'slates' ? isSlate(e) : expFlt === 'logs' ? !isSlate(e) : true))
    .map((e) => (isSlate(e) ? { ...e, note: String(e.note || '').toUpperCase() } : e));
  if (!list.length) return null;
  const clean = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  const base = ([P.sequence, P.day, P.project].filter(Boolean).join('_').replace(/[\/\\:*?"<>|]/g, '-') || 'TC Logger') + (expFlt === 'slates' ? '_KLAPKY' : expFlt === 'logs' ? '_BEZ-KLAPIEK' : '');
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
    text = [...(P.date ? [`Dátum: ${fmtDate(P.date)}`] : []), `Knižnica: ${P.project || ''}`, `Sekvencia: ${P.sequence || ''}`, `Výrobný deň: ${P.day || ''}`,
      `Timecode: ${RATE_LABEL}`, `Počet záznamov: ${list.length}`, '-'.repeat(60),
      ...list.flatMap((e, i) => {
        const line = [String(i + 1).padStart(3, '0'), e.tc, ...(w ? [(e.label || '').padEnd(w)] : []), clean(e.note)].join('  ').trimEnd();
        const prevSlate = i > 0 && isSlate(list[i - 1]);
        return isSlate(e) && expFlt === 'all' ? [...(prevSlate ? [] : ['='.repeat(60)]), line, '='.repeat(60)] : [line];      // slates stand out
      })].join('\n') + '\n';
    name += '.txt';
  }
  return new File([text], name, { type });
}
function fmtDate(iso) { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(iso || ''); return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : ''; }
// iPhone: share sheet (AirDrop, Mail, Súbory…); computer: download each file
function shareFiles(files) {
  if (navigator.canShare && navigator.canShare({ files })) { navigator.share({ files, title: files.length === 1 ? files[0].name : `${files.length} súborov` }).catch(() => {}); return; }
  files.forEach((file, i) => setTimeout(() => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }, i * 400));
}
document.querySelectorAll('.exp button').forEach((b) => b.addEventListener('click', () => { $('expMenu').classList.add('hidden'); exportFile(b.dataset.x); }));
$('expBtn').addEventListener('click', () => $('expMenu').classList.toggle('hidden'));
$('libBtn').addEventListener('click', () => pLoad());
document.addEventListener('click', (e) => { if (!e.target.closest('#expMenu, #expBtn')) $('expMenu').classList.add('hidden'); });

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
  const parts = [state.sequence, state.day].filter(Boolean);
  const dayTxt = [state.day].filter(Boolean).join('') + (state.date ? ' · ' + fmtDate(state.date).replace(/\.\d{4}$/, '.') : '');
  $('namesSeq').textContent = state.sequence || '';
  $('namesDay').textContent = parts.length ? (dayTxt || state.sequence) : 'Timecode Logger';
  if (!state.day && !state.date && state.sequence) $('namesSeq').textContent = '';
}
function updateConn() {
  const el = $('conn');
  const n = queue.length;
  if (online) { el.className = 'conn on'; el.textContent = n ? `Odosielam… (${n})` : '● Pripojené k Macu'; }
  else { el.className = 'conn off'; el.textContent = n ? `Offline · ${n} čaká` : 'Offline'; }
}
function showFatal() {
  const f = $('fatal');
  f.innerHTML = '<b>Neplatný alebo starý odkaz.</b><br><br>V aplikácii Timecode Logger na Macu kliknite na <b>iPhone</b> a naskenujte QR kód znova.';
  f.classList.remove('hidden');
}
$('logBtn').addEventListener('click', () => logNow('', $('logBtn')));
// digital slate (klapka): shared module /m/slate.js
if (window.Slate) {
  Slate.host = {
    exactFrames: () => {
      const local = Date.now() + clockDelta - (state.tzOffsetMin || 0) * 60000;
      return ((((local % DAY_MS) + DAY_MS) % DAY_MS) + (state.offsetMs || 0)) / FRAME_MS;
    },
    fps: () => FPS, frameMs: () => FRAME_MS, tc: (f) => framesToTc(Math.floor(f)),
    meta: () => ({ project: state.project || '', sequence: state.sequence || '', day: state.day || '', date: fmtDate(state.date) }),
    log: (tc, label, note) => {
      const u = uid();
      enqueue({ type: 'log', uid: u, tc, label, note, by: myName });
      if (navigator.vibrate) navigator.vibrate(60);
      return u;
    },
    update: (u, note) => setNote(u, note),
    remove: (u) => deleteEntry(u)
  };
  $('slateBtn').addEventListener('click', () => Slate.open());
}

// ---------- live connection to the Mac ----------
// one state from the Mac (live event or poll) → view
let lastStateAt = 0, lastSig = '';
function applyState(s) {
  lastStateAt = Date.now();
  const labelsChanged = JSON.stringify(s.labels) !== JSON.stringify(state.labels);
  if (s.projectId && state.projectId && s.projectId !== state.projectId) { sentLogs = {}; deleted = []; store.set('tcl_deleted', deleted); }
  state = s;
  setRate(s.fps || '25');
  const known = new Set((s.entries || []).map((e) => e.uid));
  for (const k of Object.keys(sentLogs)) if (known.has(k)) delete sentLogs[k];
  store.set('tcl_sent', sentLogs);
  store.set('tcl_state', { ...s, entries: (s.entries || []).slice(-300) });
  if (!synced) clockDelta = s.now - Date.now();   // rough until the precise sync finishes
  renderNames(); if (labelsChanged) renderQuick(); renderList();
}
// the share link goes through the internet (tunnel / proxies can hold back the live stream): also ask for the state every few seconds
async function pollState() {
  if (document.visibilityState !== 'visible' || !token) return;
  try {
    const r = await fetch(api('/api/state'), { cache: 'no-store' });
    if (!r.ok) return;
    const s = await r.json();
    const sig = JSON.stringify([s.project, s.sequence, s.day, s.projectId, s.labels, s.fps, (s.entries || []).map((e) => [e.uid, e.tc, e.label, e.note, e.flag, e.crew])]);
    if (sig === lastSig) return;
    lastSig = sig; applyState(s);
  } catch (_) {}
}
setInterval(pollState, 4000);
let es = null;
function connect() {
  if (!token) { showFatal(); return; }
  if (es) es.close();
  es = new EventSource(api('/api/events'));
  es.addEventListener('state', (ev) => { try { applyState(JSON.parse(ev.data)); } catch (_) {} });
  es.onopen = () => { online = true; updateConn(); syncTime(); flush(); };
  es.onerror = () => { online = false; updateConn(); };
}
setInterval(() => { if (online) syncTime(); }, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { if (!es || es.readyState === 2) connect(); flush(); }
});

// ---------- days of the sequence open on the Mac (view + export; logging always goes to the current day) ----------
const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nEntries = (n) => n === 1 ? '1 zápis' : (n >= 2 && n <= 4 ? `${n} zápisy` : `${n} zápisov`);
async function papi(path) {
  const r = await fetch(api(path));
  let j = {}; try { j = await r.json(); } catch (_) {}
  if (r.status === 404 && j.error === 'unknown') throw new Error('Potrebná je novšia aplikácia na Macu (1.12 alebo novšia).');
  if (!r.ok) throw new Error(j.error || ('Chyba ' + r.status));
  return j;
}
let pSeq = null, pLeaf = false;
function pShow(title, html, back) {
  $('projTitle').textContent = title;
  $('projBack').classList.toggle('hidden', !back);
  $('projBack').textContent = back ? '‹ ' + back : '';
  $('projBody').innerHTML = html; $('proj').classList.remove('hidden');
}
function pClose() { $('proj').classList.add('hidden'); }
const dayMeta = (d) => ({ project: pSeq.lib, sequence: pSeq.name, day: d.label, date: d.date });
async function pLoad() {
  pShow('Výrobné dni', '<div class="pmsg">Načítavam z Macu…</div>', null);
  try {
    const t = await papi('/api/library');
    const q = t.sequences.find((x) => x.id === t.current.seq);
    if (!q) throw new Error('Na Macu nie je otvorená sekvencia.');
    pSeq = { ...q, lib: t.name, currentDay: t.current.day };
    pDays();
  } catch (err) { pShow('Výrobné dni', `<div class="pmsg err">${esc(err.message)}</div>`, null); }
}
function pDays() {
  pLeaf = false;
  pShow(pSeq.name, `<div class="pmsg">${esc(pSeq.lib)} › ${esc(pSeq.name)}</div>` + pSeq.days.map((d) => `<button class="prow" data-id="${esc(d.id)}"><span class="pt">${esc(d.label)}</span>` +
      `<span class="ps">${esc(fmtDate(d.date))} · ${nEntries(d.count || 0)}</span>${d.id === pSeq.currentDay ? '<span class="pcur">NA MACU</span>' : ''}</button>`).join('') +
    '<div class="pexp">Celá sekvencia (súbor za každý deň): <select class="expflt"></select><button data-k="txt">TXT</button><button data-k="avid">Avid</button><button data-k="csv">CSV</button></div>' +
    '<div class="pmsg">Zapisuje sa vždy do dňa, ktorý je otvorený na Macu. Deň prepnete na Macu alebo v iPhone aplikácii.</div>', null);
  document.querySelectorAll('.prow').forEach((b) => b.addEventListener('click', () => pDay(pSeq.days.find((d) => d.id === b.dataset.id))));
  document.querySelectorAll('.pexp button').forEach((b) => b.addEventListener('click', () => exportSequence(b.dataset.k, b)));
  bindFlt();
}
async function exportSequence(kind, btn) {
  const was = btn.textContent; btn.textContent = '…'; btn.disabled = true;
  try {
    const files = [];
    for (const d of pSeq.days) {
      const r = await papi(`/api/day/${pSeq.id}/${d.id}`);
      const f = r.entries.length ? buildExport(kind, r.entries, dayMeta(d)) : null; if (f) files.push(f);
    }
    if (!files.length) alert(T('Žiadne zápisy na export.')); else shareFiles(files);
  } catch (err) { alert(err.message); }
  btn.textContent = was; btn.disabled = false;
}
async function pDay(d) {
  pLeaf = true;
  pShow(d.label, '<div class="pmsg">Načítavam…</div>', pSeq.name);
  try {
    const r = await papi(`/api/day/${pSeq.id}/${d.id}`);
    const list = r.entries.slice().sort((a, b) => tcToFrames(a.tc) - tcToFrames(b.tc));
    pShow(d.label, `<div class="pmsg">${esc(pSeq.name)} › ${esc(d.label)} · ${esc(fmtDate(d.date))}</div>` +
      (d.id === pSeq.currentDay ? '<div class="pmsg ok">✓ Tento deň je otvorený na Macu – sem idú nové zápisy</div>' : '') +
      '<div class="pexp">Export dňa: <select class="expflt"></select><button data-k="txt">TXT</button><button data-k="avid">Avid</button><button data-k="csv">CSV</button></div>' +
      `<div class="listhead"><span>Zápisy · ${nEntries(list.length)}</span></div>` +
      (list.length ? list.map((e) => `<div class="row${isSlate(e) ? ' slate' : ''}"><span class="rtc">${esc(e.tc)}</span><span class="rlab">${esc(e.label)}</span>` +
        (e.note ? `<span class="rnote">${esc(e.note)}</span>` : '') + (e.by ? `<span class="rsrc">${ico('phone')}${esc(e.by)}</span>` : '') + '</div>').join('') : '<div class="pmsg">Žiadne zápisy.</div>'), pSeq.name);
    document.querySelectorAll('.pexp button').forEach((b) => b.addEventListener('click', () => exportFile(b.dataset.k, list, dayMeta(d))));
    bindFlt();
  } catch (err) { pShow(d.label, `<div class="pmsg err">${esc(err.message)}</div>`, pSeq.name); }
}
$('names').addEventListener('click', pLoad);
$('projClose').addEventListener('click', pClose);
$('projBack').addEventListener('click', () => { if (pLeaf) pDays(); });

renderNames(); renderQuick(); renderList(); updateConn(); renderWho();
$('who').addEventListener('click', openSettings);
requestAnimationFrame(tick);
connect();
