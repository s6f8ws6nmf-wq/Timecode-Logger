'use strict';
const LOG = (level, area, msg) => { try { window.api && window.api.log && window.api.log(level, area, msg); } catch (_) {} };
window.addEventListener('error', (e) => LOG('error', 'ui', `${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => LOG('error', 'ui', 'promise: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)));
// ---------- Frame rates (Settings › Language and timecode; stored in the library) ----------
// nom = frames per timecode second, real = frames per wall-clock second, drop = drop-frame timecode
const RATES = {
  '23.976': { label: '23,976 fps', nom: 24, real: 24000 / 1001 },
  '24': { label: '24 fps', nom: 24, real: 24 },
  '25': { label: 'PAL 25 fps', nom: 25, real: 25 },
  '29.97': { label: '29,97 fps NDF', nom: 30, real: 30000 / 1001 },
  '29.97df': { label: '29,97 fps DF', nom: 30, real: 30000 / 1001, drop: true },
  '30': { label: '30 fps', nom: 30, real: 30 },
  '48': { label: '48 fps', nom: 48, real: 48 },
  '50': { label: '50 fps', nom: 50, real: 50 },
  '59.94': { label: '59,94 fps NDF', nom: 60, real: 60000 / 1001 },
  '59.94df': { label: '59,94 fps DF', nom: 60, real: 60000 / 1001, drop: true },
  '60': { label: '60 fps', nom: 60, real: 60 }
};
let RATE_ID = '25', RATE = RATES['25'];
let FPS = 25, FRAME_MS = 40, DROP = 0, DAY_FRAMES = 24 * 3600 * 25;
function setRate(id) {
  RATE_ID = RATES[id] ? id : '25'; RATE = RATES[RATE_ID];
  FPS = RATE.nom; FRAME_MS = 1000 / RATE.real;
  DROP = RATE.drop ? (FPS === 60 ? 4 : 2) : 0;          // frames dropped per minute (except every 10th)
  DAY_FRAMES = FPS * 86400 - DROP * (1440 - 144);
  try { localStorage.setItem('tcRate', RATE_ID); } catch (_) {}
  const el = document.getElementById('rateTag'); if (el) el.textContent = RATE.label;
}
try { setRate(localStorage.getItem('tcRate') || '25'); } catch (_) { setRate('25'); }

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');

// ---------- Timecode engine (freerun) ----------
let offsetMs = 0;
try { offsetMs = Number(localStorage.getItem('tcOffsetMs')) || 0; } catch (_) {}

function msSinceMidnight() {
  const d = new Date();
  return ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
}
function currentFrames() {
  if (window.__pl && window.__pl.on) return window.__pl.frames();       // TC follows the video player
  const f = Math.floor((msSinceMidnight() + offsetMs) / FRAME_MS);
  return ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
}
function framesToTc(f) {
  f = ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
  if (DROP) {                       // drop-frame: label numbers 00 and 01 (and 02, 03 at 59.94) are skipped each minute except every 10th
    const per10 = FPS * 600 - 9 * DROP, perMin = FPS * 60 - DROP;
    const d = Math.floor(f / per10), m = f % per10;
    f += 9 * DROP * d + (m > DROP ? DROP * Math.floor((m - DROP) / perMin) : 0);
  }
  const ff = f % FPS, s = Math.floor(f / FPS);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${DROP ? ';' : ':'}${pad(ff)}`;
}
// label parts → frame number (drop-frame aware)
function tcPartsToFrames(h, m, s, f) {
  if (DROP && s === 0 && f < DROP && m % 10 !== 0) f = DROP;          // labels that do not exist in DF
  const mins = h * 60 + m;
  return ((h * 60 + m) * 60 + s) * FPS + f - DROP * (mins - Math.floor(mins / 10));
}
// lenient: for timecodes from files / another frame rate (frames above the rate are clamped)
function parseTcLoose(str) {
  const p = String(str == null ? '' : str).trim().split(/[:;.,\s]/).filter(Boolean).map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isFinite(x))) return parseTc(str);
  return tcPartsToFrames(Math.min(23, p[0]), Math.min(59, p[1]), Math.min(59, p[2]), Math.min(FPS - 1, p[3]));
}
// Accepts "HH:MM:SS:FF", "HH:MM:SS.FF", "HHMMSSFF", or shorter right-aligned digits.
function parseTc(str) {
  if (str == null) return null;
  str = String(str).trim();
  let parts;
  if (/^\d{1,8}$/.test(str)) {
    const d = str.padStart(8, '0');
    parts = [d.slice(0, 2), d.slice(2, 4), d.slice(4, 6), d.slice(6, 8)];
  } else {
    parts = str.split(/[:;.,\s]/).filter(Boolean);
    if (parts.length !== 4 || !parts.every((p) => /^\d{1,2}$/.test(p))) return null;
  }
  const [h, m, s, f] = parts.map(Number);
  if (h > 23 || m > 59 || s > 59 || f >= FPS) return null;
  return tcPartsToFrames(h, m, s, f);
}
function saveOffset() {
  try { localStorage.setItem('tcOffsetMs', String(offsetMs)); } catch (_) {}
  updateSyncLabel();
  pushState();
  if (typeof twPush === 'function') twPush();
}
// "Čas dňa": timecode = clock. For 23,976 / 29,97 NDF / 59,94 NDF the timecode runs 0.1 % slower than the
// clock (like a camera), so it is lined up with the clock at this moment.
function syncTimeOfDay() {
  if (RATE.real === RATE.nom || RATE.drop) { offsetMs = 0; saveOffset(); return; }
  const d = new Date();
  setTcNow(tcPartsToFrames(d.getHours(), d.getMinutes(), d.getSeconds(), Math.floor(d.getMilliseconds() / 1000 * FPS)));
}
function setTcNow(frames) {
  offsetMs = frames * FRAME_MS - msSinceMidnight();
  // keep offset in a sane range (within one day)
  const day = 24 * 3600 * 1000;
  offsetMs = ((offsetMs % day) + day) % day;
  if (offsetMs > day / 2) offsetMs -= day;
  saveOffset();
}
function updateSyncLabel() {
  const tag = document.getElementById('modeTag');
  if (tag) tag.textContent = window.__pl && window.__pl.on ? 'VIDEO' : (typeof ltc !== 'undefined' && ltc.locked) ? 'LTC' : 'FREERUN';
  if (window.__pl && window.__pl.on) { $('syncMode').textContent = 'timecode z prehrávača'; return; }
  if (typeof ltc !== 'undefined') {
    if (ltc.locked) { $('syncMode').innerHTML = ico('lock') + 'TENTACLE LTC'; return; }
    if (ltc.lastLockAt) {
      const d = new Date(ltc.lastLockAt);
      $('syncMode').textContent = `synchronizované z Tentacle o ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      return;
    }
  }
  if (Math.abs(offsetMs) < 1) { $('syncMode').textContent = 'čas dňa'; return; }
  const sign = offsetMs < 0 ? '−' : '+';
  const absF = Math.round(Math.abs(offsetMs) / FRAME_MS);
  $('syncMode').textContent = `manuálna synchronizácia (${sign}${framesToTc(absF)})`;
}

let lastShown = '';
function tick() {
  const tc = framesToTc(currentFrames());
  if (tc !== lastShown) { $('tc').textContent = tc; lastShown = tc; }
  requestAnimationFrame(tick);
}

// ---------- Quick label buttons ----------
const DEFAULT_LABELS = ['PTZ', 'CAM A', 'CAM B', 'CAM C', 'CAM D', 'IBA ZVUK'];
let labels = DEFAULT_LABELS.slice();
try {
  const saved = JSON.parse(localStorage.getItem('quickLabels') || 'null');
  if (Array.isArray(saved) && saved.every((x) => typeof x === 'string')) labels = saved;
} catch (_) {}
let editQuick = false;
function saveLabels() { try { localStorage.setItem('quickLabels', JSON.stringify(labels)); } catch (_) {} pushState(); }

function renderQuick() {
  const box = $('quick');
  box.innerHTML = '';
  box.classList.toggle('editing', editQuick);
  labels.forEach((lab, i) => {
    if (editQuick) {
      const wrap = document.createElement('div'); wrap.className = 'qedit';
      const inp = document.createElement('input');
      inp.value = lab; inp.maxLength = 24; inp.spellcheck = false;
      inp.addEventListener('input', () => { labels[i] = inp.value; saveLabels(); });
      inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') inp.blur(); });
      const del = document.createElement('button');
      del.className = 'qdel'; del.textContent = '✕'; del.title = 'Odstrániť tlačidlo';
      del.addEventListener('click', () => { labels.splice(i, 1); saveLabels(); renderQuick(); });
      wrap.append(inp, del);
      box.appendChild(wrap);
    } else {
      const b = document.createElement('button');
      b.className = 'qbtn';
      b.innerHTML = '';
      const t = document.createElement('span'); t.textContent = lab || '(bez názvu)';
      b.appendChild(t);
      if (i < 9) { const k = document.createElement('kbd'); k.textContent = i + 1; b.appendChild(k); }
      b.title = `Zapísať TC so štítkom „${lab}“` + (i < 9 ? ` (kláves ${i + 1})` : '');
      b.addEventListener('click', () => logTc(lab, b));
      box.appendChild(b);
    }
  });
  if (editQuick) {
    const add = document.createElement('button'); add.className = 'qadd'; add.textContent = '+ Pridať';
    add.addEventListener('click', () => {
      labels.push('NOVÉ'); saveLabels(); renderQuick();
      const ins = box.querySelectorAll('.qedit input'); const last = ins[ins.length - 1];
      if (last) { last.focus(); last.select(); }
    });
    const reset = document.createElement('button'); reset.className = 'qadd'; reset.textContent = 'Predvolené';
    reset.title = 'Obnoviť PTZ, CAM A–D, IBA ZVUK';
    reset.addEventListener('click', () => { labels = DEFAULT_LABELS.slice(); saveLabels(); renderQuick(); });
    box.append(add, reset);
  }
  setIcoText($('btnEditQuick'), editQuick ? 'check' : 'pencil', editQuick ? 'Hotovo' : '');
  $('btnEditQuick').classList.toggle('primary', editQuick);
  if (typeof layoutQuick === 'function') requestAnimationFrame(layoutQuick);
}

// ---------- Library: one file (.tclib) › sequences (productions) › shoot days › log ----------
let entries = [];          // log of the CURRENT day (working copy)
let filePath = null;       // library file
let dirty = false;
let created = new Date().toISOString();
let nextId = 1;
let lib = null;            // { app, kind:'library', version:2, id, name, created, modified, current:{seq,day}, sequences:[{ id, name, created, days:[{ id, label, date, created, entries, transcript, suggestions }] }] }
let curSeqId = null, curDayId = null;
let changeVer = 0;
const rid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
function fmtDate(iso) { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(iso || ''); return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : ''; }
function curSeq() { return (lib && lib.sequences.find((x) => x.id === curSeqId)) || null; }
function curDay() { const q = curSeq(); return (q && q.days.find((d) => d.id === curDayId)) || null; }
function projectName() { return (lib && lib.name) || 'Bez knižnice'; }      // knižnica
function sequenceName() { const q = curSeq(); return q ? q.name : ''; }    // sekvencia = výroba
function shootDay() { const d = curDay(); return d ? d.label : ''; }      // výrobný deň
function dayDate() { const d = curDay(); return d ? d.date : ''; }
function libPath() { return [projectName(), sequenceName(), shootDay()].filter(Boolean).join(' › '); }

function setDirty(v) {
  dirty = v;
  if (v) { changeVer++; scheduleSave(); }
  $('dirtyMark').classList.toggle('on', v);
  document.title = (v ? '• ' : '') + libPath() + ' — Timecode Logger';
  pushState();
  twPush();
}
function status(msg) { $('status').textContent = msg; }
// ---------- progress + update actions live in the status line ----------
const stProgs = new Map();            // key → { text, pct } (pct null = running without a known percentage)
function stDraw() {
  const last = [...stProgs.values()].pop();
  $('stProg').classList.toggle('hidden', !last);
  if (!last) return;
  const bar = $('stBar');
  bar.parentElement.classList.toggle('ind', last.pct == null);
  bar.style.width = last.pct == null ? '' : Math.max(3, last.pct) + '%';
  $('stTxt').textContent = last.text || '';
}
window.stProgress = (key, text, pct) => {
  if (pct != null && pct < 0) stProgs.delete(key);
  else { const o = stProgs.get(key) || {}; stProgs.delete(key); stProgs.set(key, { text: text != null ? text : o.text, pct: pct === undefined ? null : pct }); }
  stDraw();
};
const stBtns = {};                    // key → [{ label, fn, primary }]
function stActions(key, list, text) {
  if (list) stBtns[key] = { list, text }; else delete stBtns[key];
  const box = $('stAct'); box.textContent = '';
  const k = Object.keys(stBtns).pop(); if (!k) return;
  const { list: l, text: t } = stBtns[k];
  if (t) { const s = document.createElement('span'); s.className = 'st-note'; s.textContent = t.text; if (t.title) s.title = t.title; box.append(s); }
  if (t && t.sub) { const s = document.createElement('span'); s.className = 'st-in'; s.textContent = t.sub; box.append(s); }
  for (const b of l) {
    const x = document.createElement('button'); x.className = 'st-btn' + (b.primary ? ' primary' : ''); x.textContent = b.label; x.onclick = b.fn; box.append(x);
  }
}
function safeFileName(s) { return s.replace(/[\/\\:*?"<>|]/g, '-').trim() || 'Timecode Logger'; }
// File name for exports: SEKVENCIA_DEŇ_KNIŽNICA (empty parts are skipped)
function exportBase() {
  const parts = [sequenceName(), shootDay(), lib ? lib.name : '']
    .map((p) => p.replace(/[\/\\:*?"<>|]/g, '-').trim()).filter(Boolean);
  return parts.length ? parts.join('_') : 'Timecode Logger';
}

// ---------- Table ----------
// Re-rendering must not disturb what the user is typing on the Mac (phone updates arrive any time).
function render(newId) {
  const a = document.activeElement;
  let keep = null;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) {
    const tr = a.closest('tr[data-id]');
    if (tr) keep = { id: tr.dataset.id, cls: a.className.split(' ')[0], value: a.value, s: a.selectionStart, e: a.selectionEnd };
  }
  renderTable(newId);
  if (keep) {
    const el = document.querySelector(`tr[data-id="${keep.id}"] .${keep.cls}`);
    if (el) {
      if (keep.cls === 'tcin') el.value = keep.value;   // note/label are saved on every keystroke – data is current
      el.focus();
      try { el.setSelectionRange(keep.s, keep.e); } catch (_) {}
    }
  }
}
// entries stay in timecode order (stable: equal TCs keep their order)
function sortByTc() {
  const k = new Map(entries.map((x, n) => [x, n]));
  entries.sort((a, b) => ((parseTc(a.tc) ?? 0) - (parseTc(b.tc) ?? 0)) || (k.get(a) - k.get(b)));
}
function renderTable(newId) {
  const tbody = $('rows');
  tbody.innerHTML = '';
  entries.forEach((e, i) => {
    const tr = document.createElement('tr');
    tr.dataset.id = e.id;
    if (e.id === newId) tr.classList.add('new');
    if (/^(KLAPKA|SLATE)$/.test(e.label || '')) tr.classList.add('slate-row');
    if (e.flag) tr.classList.add('flagged');
    if (e.crew && window.rdCrewColor) { tr.classList.add('has-crew'); tr.style.setProperty('--crew', window.rdCrewColor(e.crew)); tr.dataset.crew = e.crew; }

    const tdN = document.createElement('td'); tdN.className = 'c-n'; tdN.textContent = i + 1;
    if (e.src === 'phone') { tdN.classList.add('from-phone'); tdN.title = e.by ? `Zapísal(a): ${e.by}` : 'Zapísané z iPhonu'; if (e.by) tdN.dataset.by = e.by; }
    if (e.src === 'ai') { tdN.classList.add('from-ai'); tdN.title = 'Návrh AI'; }

    const tdTc = document.createElement('td'); tdTc.className = 'c-tc';
    const tcIn = document.createElement('input');
    tcIn.className = 'tcin'; tcIn.value = e.tc; tcIn.spellcheck = false; tcIn.maxLength = 11;
    tcIn.title = 'Kliknite pre úpravu timecodu';
    tcIn.addEventListener('input', () => tcIn.classList.toggle('bad', parseTc(tcIn.value) === null));
    tcIn.addEventListener('change', () => {
      const f = parseTc(tcIn.value);
      if (f === null) { tcIn.value = e.tc; tcIn.classList.remove('bad'); status('Neplatný timecode – ponechaná pôvodná hodnota.'); return; }
      const v = framesToTc(f);
      tcIn.value = v; tcIn.classList.remove('bad');
      if (v !== e.tc) {
        e.tc = v; e.m = Date.now(); setDirty(true);
        sortByTc();
        render(e.id);
        const row = document.querySelector(`tr[data-id="${e.id}"]`);
        if (row) row.scrollIntoView({ block: 'nearest' });
        status(`Záznam ${entries.indexOf(e) + 1}: timecode upravený na ${v}, zoradené podľa času`);
      }
    });
    tcIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { tcIn.blur(); }
      if (ev.key === 'Escape') { tcIn.value = e.tc; tcIn.classList.remove('bad'); tcIn.blur(); }
    });
    tdTc.appendChild(tcIn);

    const tdLab = document.createElement('td'); tdLab.className = 'c-lab';
    const labIn = document.createElement('input');
    labIn.className = 'labin'; labIn.value = e.label || ''; labIn.placeholder = '—'; labIn.spellcheck = false;
    labIn.setAttribute('list', 'labelList');
    labIn.addEventListener('input', () => { e.label = labIn.value; setDirty(true); });
    labIn.addEventListener('change', () => autoLabCol());
    labIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === 'Escape') labIn.blur(); });
    tdLab.appendChild(labIn);

    const tdNote = document.createElement('td'); tdNote.className = 'c-note';
    const noteIn = document.createElement('textarea'); noteIn.rows = 1; noteIn.spellcheck = true;
    noteIn.className = 'note'; noteIn.value = e.note; noteIn.placeholder = 'Poznámka…';
    noteIn.addEventListener('input', () => { e.note = noteIn.value.replace(/\n/g, ' '); setDirty(true); fitNote(noteIn); });
    noteIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === 'Escape') noteIn.blur();
    });
    tdNote.appendChild(noteIn); noteIn._fit = true;

    const tdAct = document.createElement('td'); tdAct.className = 'c-act';
    const del = document.createElement('button');
    del.className = 'del'; del.textContent = '✕'; del.title = 'Vymazať záznam';
    del.addEventListener('click', () => {
      rememberDeleted(e);
      entries = entries.filter((x) => x.id !== e.id);
      setDirty(true); render(); status(`Záznam ${e.tc} vymazaný.`);
    });
    const flg = document.createElement('button');
    flg.className = 'flagbtn' + (e.flag ? ' on' : ''); flg.title = e.flag ? 'Zrušiť vlajočku (poznámka nebude červená v PDF)' : 'Vlajočko – poznámka bude červená a zvýraznená v PDF';
    flg.addEventListener('click', () => {
      if (e.flag) delete e.flag; else e.flag = true;
      e.m = Date.now(); setDirty(true); render(e.id); status(e.flag ? `Vlajočko: ${e.tc}` : `Vlajočko zrušené: ${e.tc}`);
    });
    setIcoText(flg, 'flag', '');
    tdAct.appendChild(flg);
    tdAct.appendChild(del);

    tr.append(tdN, tdTc, tdLab, tdNote, tdAct);
    tbody.appendChild(tr);
  });
  autoLabCol(); fitNotes();
  $('empty').style.display = entries.length ? 'none' : 'block';
  $('addZone').style.display = entries.length ? 'block' : 'none';
  $('count').textContent = `${entries.length} ${entries.length === 1 ? 'záznam' : (entries.length >= 2 && entries.length <= 4 ? 'záznamy' : 'záznamov')}`;
}

function logTc(label, srcBtn, fromOtherWindow) {
  const tc = framesToTc(currentFrames());   // capture immediately
  if (!lib) { showWelcome(); status('Najprv vytvorte alebo otvorte knižnicu.'); return; }
  if (typeof label !== 'string') label = '';
  const e = { id: nextId++, uid: newUid(), tc, label, note: '' };
  const sc = window.rdCurrentScene && window.rdCurrentScene(); if (sc) e.scene = sc;   // Rundown Companion scene
  { const cr = window.rdCurrentCrew && window.rdCurrentCrew(); if (cr) e.crew = cr; }
  entries.push(e);
  activeUid = e.uid;
  setDirty(true);
  render(e.id);
  const btn = srcBtn || $('btnLog');
  btn.classList.remove('flash'); void btn.offsetWidth; btn.classList.add('flash');
  const row = document.querySelector(`tr[data-id="${e.id}"]`);
  if (row) {
    row.scrollIntoView({ block: 'nearest' });
    if (!fromOtherWindow) row.querySelector('.note').focus();
  }
  status(`Zapísaný timecode ${tc}` + (label ? ` · ${label}` : ''));
}

// ---------- Project I/O ----------
const serEntries = (list) => list.map(({ uid, tc, label, note, src, by, m, scene, flag, crew }) => ({ uid, tc, label: label || '', note: note || '', ...(src ? { src } : {}), ...(by ? { by } : {}), ...(scene ? { scene } : {}), ...(flag ? { flag: true } : {}), ...(crew ? { crew } : {}), ...(m ? { m } : {}) }));
// write the working copy of the current day back into the library
function stashDay() {
  const d = curDay(); if (!d) return;
  d.entries = serEntries(entries);
  d.transcript = transcript.map(({ tc, text }) => ({ tc, text }));
  d.suggestions = suggestions.map(({ tc, kind, note, state }) => ({ tc, kind, note, state }));
}
// sync with the iPhone app: every change gets a time stamp (see libsync.js)
let syncCache = new Map();
function libraryData() {
  stashDay();
  if (window.LibSync) LibSync.stamp(lib, syncCache);
  lib.modified = new Date().toISOString();
  lib.current = { seq: curSeqId, day: curDayId };
  return lib;
}
// export filter: everything / only slates (KLAPKA) / only log entries without slates
const isSlate = (e) => /^(KLAPKA|SLATE)$/i.test(String((e && e.label) || '').trim());
let exportFilter = (() => { try { return localStorage.getItem('exportFilter') || 'all'; } catch (_) { return 'all'; } })();
function setExportFilter(f) { exportFilter = ['all', 'slates', 'logs'].includes(f) ? f : 'all'; try { localStorage.setItem('exportFilter', exportFilter); } catch (_) {} }
function expList(list) {
  list = list || entries;
  return exportFilter === 'slates' ? list.filter(isSlate) : exportFilter === 'logs' ? list.filter((e) => !isSlate(e)) : list;
}
const expSuffix = () => (exportFilter === 'slates' ? '_KLAPKY' : exportFilter === 'logs' ? '_BEZ-KLAPIEK' : '');
const expNote = (e) => (isSlate(e) ? String(e.note || '').toUpperCase() : e.note);
function buildTxt() {
  const now = new Date();
  const d = `${now.getDate()}.${now.getMonth() + 1}.${now.getFullYear()}`;
  const lines = [
    `Dátum: ${fmtDate(dayDate()) || d}`,
    `Knižnica: ${projectName()}`,
    `Sekvencia: ${sequenceName()}`,
    `Výrobný deň: ${shootDay()}`,
    `Export: ${d} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    `Timecode: ${RATE.label}`,
    ...(exportFilter !== 'all' ? [`Obsah: ${exportFilter === 'slates' ? 'iba klapky' : 'iba logy bez klapiek'}`] : []),
    `Počet záznamov: ${expList().length}`,
    '-'.repeat(60)
  ];
  const list = expList();
  const w = Math.max(0, ...list.map((e) => (e.label || '').length));
  list.forEach((e, i) => {
    const parts = [String(i + 1).padStart(3, '0'), e.tc];
    if (w) parts.push((e.label || '').padEnd(w));
    parts.push(expNote(e));
    const line = parts.join('  ').trimEnd();
    // slates stand out in the full log: a separator line above and below
    if (isSlate(e) && exportFilter === 'all') { if (lines[lines.length - 1] !== '='.repeat(60)) lines.push('='.repeat(60)); lines.push(line, '='.repeat(60)); }
    else lines.push(line);
  });
  return lines.join('\n') + '\n';
}

// The library is saved automatically (like a Final Cut Pro library) – ⌘S just saves right now.
let saveTimer = null, savePromise = null;
function scheduleSave() { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveLibrary(), 1200); }
async function saveLibrary() {
  clearTimeout(saveTimer);
  if (!lib || !filePath) return false;
  while (savePromise) await savePromise;
  const ver = changeVer;
  savePromise = window.api.writeLibrary({ filePath, data: libraryData() });
  const r = await savePromise; savePromise = null;
  if (!r.ok) { status('⚠️ Knižnicu sa nepodarilo uložiť: ' + (r.error || '')); LOG('error', 'kniznica', 'uloženie zlyhalo: ' + (r.error || '')); return false; }
  if (ver === changeVer && dirty) { dirty = false; $('dirtyMark').classList.remove('on'); document.title = libPath() + ' — Timecode Logger'; }
  return true;
}
async function save() {
  document.activeElement && document.activeElement.blur(); // commit pending edits
  if (!lib) { showWelcome(); return false; }
  const ok = await saveLibrary();
  if (ok) status('Knižnica uložená: ' + filePath);
  return ok;
}
async function exportTxt() {
  document.activeElement && document.activeElement.blur();
  if (!expList().length) { status('Žiadne záznamy na export.'); return; }
  const r = await window.api.exportTxt({ text: buildTxt(), suggestedName: exportBase() + expSuffix() });
  if (r.ok) status('Exportované: ' + r.filePath);
}
// Avid Media Composer marker list (Tools/Markers > Import Markers):
// one marker per line, tab separated: User, Timecode, Track, Color, Comment, Duration
const AVID_COLORS = ['red', 'green', 'blue', 'cyan', 'magenta', 'yellow', 'white', 'black'];
function avidColor(label) {
  const i = labels.findIndex((l) => l.toLowerCase() === (label || '').toLowerCase());
  return i >= 0 ? AVID_COLORS[i % AVID_COLORS.length] : 'red';
}
function buildAvid() {
  const clean = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
  return expList().map((e) => {
    const comment = [clean(e.label), clean(expNote(e))].filter(Boolean).join(' - ') || clean(e.tc);
    return ['TCLogger', e.tc, 'V1', avidColor(e.label), comment, '1'].join('\t');
  }).join('\n') + '\n';
}
async function exportAvid() {
  document.activeElement && document.activeElement.blur();
  if (!expList().length) { status('Žiadne záznamy na export.'); return; }
  const r = await window.api.exportTxt({ text: buildAvid(), suggestedName: exportBase() + expSuffix(), title: 'Exportovať Avid markery' });
  if (r.ok) status('Avid markery exportované: ' + r.filePath);
}

// ---------- Adobe Premiere Pro: FCP7 XML (xmeml) sequence with sequence markers ----------
const xmlEsc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const oneLine = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
function sortedEntries() {
  return expList().map((e) => ({ ...e, note: expNote(e), f: parseTc(e.tc) ?? 0 })).sort((a, b) => a.f - b.f);
}
function buildPremiere() {
  const list = sortedEntries();
  const hourF = 3600 * FPS;
  const start = Math.floor(list[0].f / hourF) * hourF;          // sequence starts on the full hour (e.g. 10:00:00:00)
  const dur = list[list.length - 1].f - start + 60 * FPS;       // + 1 min tail
  const rate = `<rate><timebase>${FPS}</timebase><ntsc>${RATE.real === RATE.nom ? 'FALSE' : 'TRUE'}</ntsc></rate>`;
  const markers = list.map((e) => {
    const name = oneLine(e.label) || oneLine(e.note) || e.tc;
    const comment = oneLine(e.label) ? oneLine(e.note) : '';
    return `    <marker>
      <name>${xmlEsc(name)}</name>
      <comment>${xmlEsc(comment)}</comment>
      <in>${e.f - start}</in>
      <out>-1</out>
    </marker>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="sequence-1">
    <name>${xmlEsc(exportBase())}</name>
    <duration>${dur}</duration>
    ${rate}
    <timecode>
      ${rate}
      <string>${framesToTc(start)}</string>
      <frame>${start}</frame>
      <displayformat>${DROP ? 'DF' : 'NDF'}</displayformat>
    </timecode>
    <in>-1</in>
    <out>-1</out>
    <media>
      <video>
        <format>
          <samplecharacteristics>
            ${rate}
            <width>1920</width>
            <height>1080</height>
            <anamorphic>FALSE</anamorphic>
            <pixelaspectratio>square</pixelaspectratio>
            <fielddominance>none</fielddominance>
          </samplecharacteristics>
        </format>
        <track></track>
      </video>
      <audio>
        <track></track>
      </audio>
    </media>
${markers}
  </sequence>
</xmeml>
`;
}

// ---------- DaVinci Resolve: timeline markers EDL ----------
const RESOLVE_COLORS = { red: 'Red', green: 'Green', blue: 'Blue', cyan: 'Cyan', magenta: 'Fuchsia', yellow: 'Yellow', white: 'Cream', black: 'Cocoa' };
function buildResolve() {
  const lines = [`TITLE: ${oneLine(exportBase())}`, DROP ? 'FCM: DROP FRAME' : 'FCM: NON-DROP FRAME', ''];
  sortedEntries().forEach((e, i) => {
    const n = String(i + 1).padStart(3, '0');
    const tin = framesToTc(e.f), tout = framesToTc(e.f + 1);
    const name = ([oneLine(e.label), oneLine(e.note)].filter(Boolean).join(' - ') || e.tc).replace(/\|/g, '/');
    lines.push(`${n}  001      V     C        ${tin} ${tout} ${tin} ${tout}  `);
    lines.push(` |C:ResolveColor${RESOLVE_COLORS[avidColor(e.label)]} |M:${name} |D:1`);
    lines.push('');
  });
  return lines.join('\n');
}

async function exportMarkers(kind) {
  document.activeElement && document.activeElement.blur();
  if (!expList().length) { status('Žiadne záznamy na export.'); return; }
  const cfg = {
    premiere: { text: buildPremiere, ext: 'xml', filterName: 'Premiere Pro XML', suffix: 'Premiere markers', title: 'Exportovať markery pre Premiere Pro', label: 'Premiere Pro' },
    resolve: { text: buildResolve, ext: 'edl', filterName: 'EDL', suffix: 'Resolve markers', title: 'Exportovať markery pre DaVinci Resolve', label: 'DaVinci Resolve' }
  }[kind];
  const r = await window.api.exportTxt({ text: cfg.text(), suggestedName: exportBase() + expSuffix(), title: cfg.title, ext: cfg.ext, filterName: cfg.filterName });
  if (r.ok) status(`Markery pre ${cfg.label} exportované: ${r.filePath}`);
}
const exportPremiere = () => exportMarkers('premiere');
const exportResolve = () => exportMarkers('resolve');

// ---------- Library: create / open / switch ----------
const mapEntries = (list) => (list || []).map((e) => ({ id: nextId++, uid: e.uid || newUid(), src: e.src, by: e.by || '', tc: framesToTc(parseTcLoose(e.tc) ?? 0), label: e.label || '', note: e.note || '', ...(e.scene ? { scene: e.scene } : {}), ...(e.flag ? { flag: true } : {}), ...(e.crew ? { crew: e.crew } : {}), ...(e.m ? { m: e.m } : {}) }));
const mapTranscript = (list) => (list || []).filter((t) => parseTcLoose(t.tc) !== null).map((t) => ({ id: aiNextId++, f: parseTcLoose(t.tc), tc: framesToTc(parseTcLoose(t.tc)), text: t.text || '' }));
const mapSuggestions = (list) => (list || []).filter((x) => parseTcLoose(x.tc) !== null).map((x) => ({ id: aiNextId++, f: parseTcLoose(x.tc), tc: framesToTc(parseTcLoose(x.tc)), kind: x.kind || 'iné', note: x.note || '', state: x.state || 'new' }));
function nextDayLabel(q) {
  const nums = (q ? q.days : []).map((d) => { const m = /(\d+)\s*$/.exec(d.label || ''); return m ? Number(m[1]) : -1; });
  return (({ en: 'Day', hu: 'Nap', pl: 'Dzień', de: 'Tag', cs: 'Den' })[window.I18N && I18N.lang] || 'Deň') + ' ' + (nums.length ? Math.max(...nums) + 1 : 0);
}
function newDayObj(q, label, date) { return { id: rid(), label: label || nextDayLabel(q), date: date || todayIso(), created: new Date().toISOString(), entries: [], transcript: [], suggestions: [] }; }
function newSeqObj(name) { const q = { id: rid(), name: name || 'Sekvencia', created: new Date().toISOString(), days: [] }; q.days.push(newDayObj(q)); return q; }
function newLibObj(name) { return { app: 'TimecodeLogger', kind: 'library', version: 2, fps: RATE_ID, id: rid(), name: name || 'Knižnica', created: new Date().toISOString(), modified: new Date().toISOString(), current: null, sequences: [] }; }
function normalizeLib(d) {
  d.sequences = Array.isArray(d.sequences) ? d.sequences : [];
  if (!d.id) d.id = rid();
  for (const q of d.sequences) {
    if (!q.id) q.id = rid();
    q.days = Array.isArray(q.days) ? q.days : [];
    if (!q.days.length) q.days.push(newDayObj(q));
    for (const day of q.days) { if (!day.id) day.id = rid(); day.entries = day.entries || []; day.transcript = day.transcript || []; day.suggestions = day.suggestions || []; }
  }
  return d;
}
// old single-project file (.tclog) → one sequence + one day in the library
function importOldProject(d) {
  const name = [d.name, d.sequence].filter(Boolean).join(' – ') || 'Importovaná sekvencia';
  let q = lib.sequences.find((x) => x.name === name);
  if (!q) { q = { id: rid(), name, created: new Date().toISOString(), days: [] }; lib.sequences.push(q); }
  const day = newDayObj(q, d.shootDay || nextDayLabel(q), (d.created || '').slice(0, 10) || todayIso());
  day.entries = d.entries || []; day.transcript = d.transcript || []; day.suggestions = d.suggestions || [];
  q.days.push(day);
  return { q, day };
}
const navHist = []; let navIdx = -1, navBusy = false;
function navUpdate() { const b = $('epPrev'), f = $('epNext'); if (b) b.disabled = navIdx <= 0; if (f) f.disabled = navIdx >= navHist.length - 1; }
function navGo(step) {
  const t = navHist[navIdx + step]; if (!t) return;
  const q = lib && lib.sequences.find((x) => x.id === t.s); if (!q || !q.days.find((d) => d.id === t.d)) { navHist.splice(navIdx + step, 1); if (step < 0) navIdx--; navUpdate(); return; }
  navIdx += step; navBusy = true; try { switchDay(t.s, t.d); } finally { navBusy = false; } navUpdate();
}
function loadDayIntoView(seqId, dayId) {
  if (!navBusy && (!navHist[navIdx] || navHist[navIdx].s !== seqId || navHist[navIdx].d !== dayId)) { navHist.length = navIdx + 1; navHist.push({ s: seqId, d: dayId }); if (navHist.length > 60) navHist.shift(); navIdx = navHist.length - 1; }
  curSeqId = seqId; curDayId = dayId; setTimeout(navUpdate, 0);
  const d = curDay() || {};
  entries = mapEntries(d.entries);
  transcript = mapTranscript(d.transcript);
  suggestions = mapSuggestions(d.suggestions);
  activeUid = null;
  renderTranscript(); renderSuggestions(); renderLibUi(); render();
}
function switchDay(seqId, dayId) {
  if (!lib) return;
  document.activeElement && document.activeElement.blur();
  stashDay();
  loadDayIntoView(seqId, dayId);
  setDirty(true);
  status(`Otvorené: ${libPath()}`);
}
function setLibrary(data, path) {
  lib = normalizeLib(data); filePath = path;
  syncCache = new Map(); if (window.LibSync) LibSync.stamp(lib, syncCache, true);
  setRate(String(lib.fps || '25'));      // every library has its frame rate
  if (!lib.sequences.length) lib.sequences.push(newSeqObj('Sekvencia 1'));
  const c = lib.current || {};
  const q = lib.sequences.find((x) => x.id === c.seq) || lib.sequences[lib.sequences.length - 1];
  const d = q.days.find((x) => x.id === c.day) || q.days[q.days.length - 1];
  loadDayIntoView(q.id, d.id);
  dirty = false; setDirty(false);
  $('welcome').classList.add('hidden');
  status('Knižnica: ' + path);
  LOG('info', 'kniznica', `otvorená (${lib.sequences.length} sekvencií)`);
}


// ---------- log columns: show / hide and resize (saved in localStorage "tcCols") ----------
const COL_DEF = { w: { n: 34, tc: 112, lab: 100 }, vis: { n: true, tc: true, lab: true } };
const COL_NAMES = { n: '#', tc: 'Timecode', lab: 'Štítok' };
let colCfg = (() => { try { const c = JSON.parse(localStorage.getItem('tcCols') || '{}'); for (const ow of [{ n: 48, tc: 150, lab: 130 }, { n: 40, tc: 124, lab: 110 }]) for (const k in ow) if (c.w && c.w[k] === ow[k]) delete c.w[k];   // staré predvolené šírky → nové, užšie
    return { w: { ...COL_DEF.w, ...(c.w || {}) }, vis: { ...COL_DEF.vis, ...(c.vis || {}) } }; } catch (_) { return JSON.parse(JSON.stringify(COL_DEF)); } })();
function fitNote(t) { if (!t) return; t.style.height = 'auto'; t.style.height = Math.max(26, t.scrollHeight) + 'px'; }
function fitNotes() { document.querySelectorAll('#rows textarea.note').forEach(fitNote); }
window.addEventListener('resize', () => requestAnimationFrame(fitNotes));
// stĺpec Štítok sa prispôsobí najdlhšiemu štítku (kým ho používateľ nenatiahne ručne) – žiadne zbytočné prázdne miesto
let labAuto = 0;
function autoLabCol() {
  if (colCfg.w.lab !== COL_DEF.w.lab) return;
  const cx = autoLabCol.ctx || (autoLabCol.ctx = document.createElement('canvas').getContext('2d'));
  const li = document.querySelector('#rows input.labin'), cs = li ? getComputedStyle(li) : null;
  cx.font = cs ? `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` : '600 15px -apple-system, "Helvetica Neue", sans-serif';
  const ls = cs ? parseFloat(cs.letterSpacing) || 0 : 0;
  let mx = cx.measureText('ŠTÍTOK').width + 4;
  for (const e of entries) { const t = String(e.label || ''); if (t) mx = Math.max(mx, cx.measureText(t).width + ls * t.length); }
  const w = Math.round(Math.min(240, Math.max(52, mx * 1.1 + 28)));
  if (w !== labAuto) { labAuto = w; applyCols(); }
}
function applyCols() {
  let css = 'table.log{table-layout:auto}table.log th.c-note,table.log td.c-note{width:100%}';   // Poznámka vyplní všetko voľné miesto
  for (const k of Object.keys(COL_DEF.w)) {
    const wk = k === 'lab' && labAuto && colCfg.w.lab === COL_DEF.w.lab ? labAuto : Math.round(colCfg.w[k]);
    css += colCfg.vis[k] ? `table.log th.c-${k},table.log td.c-${k}{width:${wk}px;min-width:${wk}px;max-width:${wk}px}` : `table.log th.c-${k},table.log td.c-${k}{display:none}`;
  }
  let st = document.getElementById('colStyle');
  if (!st) { st = document.createElement('style'); st.id = 'colStyle'; document.head.appendChild(st); }
  st.textContent = css;
  requestAnimationFrame(fitNotes);
  try { localStorage.setItem('tcCols', JSON.stringify(colCfg)); } catch (_) {}
}
function initColResize() {
  for (const k of Object.keys(COL_DEF.w)) {
    const th = document.querySelector(`thead th.c-${k}`); if (!th) continue;
    const h = document.createElement('span'); h.className = 'col-rs'; h.title = 'Ťahaním zmeníte šírku stĺpca · dvojklik = pôvodná šírka';
    th.appendChild(h);
    h.addEventListener('dblclick', () => { colCfg.w[k] = COL_DEF.w[k]; applyCols(); });
    h.addEventListener('mousedown', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      const x0 = ev.clientX, w0 = th.getBoundingClientRect().width;
      h.classList.add('drag');
      const mv = (e2) => { colCfg.w[k] = Math.max(34, Math.min(600, w0 + e2.clientX - x0)); applyCols(); };
      const up = () => { h.classList.remove('drag'); document.removeEventListener('mousemove', mv); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', mv); document.addEventListener('mouseup', up);
    });
  }
}
function toggleColPop() {
  let pop = document.getElementById('colPop');
  if (pop) { pop.remove(); return; }
  pop = document.createElement('div'); pop.id = 'colPop'; pop.className = 'colpop';
  const t = document.createElement('div'); t.className = 'colpop-t'; t.textContent = 'Stĺpce'; pop.appendChild(t);
  for (const k of Object.keys(COL_DEF.w)) {
    const lab = document.createElement('label'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!colCfg.vis[k];
    cb.addEventListener('change', () => { colCfg.vis[k] = cb.checked; applyCols(); });
    lab.append(cb, document.createTextNode(' ' + COL_NAMES[k])); pop.appendChild(lab);
  }
  const fixed = document.createElement('div'); fixed.className = 'colpop-s'; fixed.textContent = 'Poznámka je vždy zobrazená.'; pop.appendChild(fixed);
  { // všetky logy v jednom zozname podľa času, bez oddeľovačov scén
    const lab = document.createElement('label'); const cb = document.createElement('input'); cb.type = 'checkbox';
    let on = true; try { on = localStorage.getItem('tcSceneSep') !== '0'; } catch (_) {}
    cb.checked = on;
    cb.addEventListener('change', () => { try { localStorage.setItem('tcSceneSep', cb.checked ? '1' : '0'); } catch (_) {} renderTable(); });
    lab.append(cb, document.createTextNode(' Oddeľovače scén')); lab.title = 'Vypnuté = všetky logy v jednom súvislom zozname podľa času, bez rozdelenia po scénach';
    pop.appendChild(lab);
  }
  const r = document.createElement('button'); r.className = 'small'; r.textContent = 'Pôvodné šírky';
  r.addEventListener('click', () => { colCfg = JSON.parse(JSON.stringify(COL_DEF)); applyCols(); pop.remove(); });
  pop.appendChild(r);
  document.body.appendChild(pop);
  const b = $('btnCols').getBoundingClientRect(); pop.style.top = (b.bottom + 6) + 'px'; pop.style.right = Math.max(8, window.innerWidth - b.right) + 'px';
  setTimeout(() => document.addEventListener('click', function off(e) { if (!e.target.closest('#colPop, #btnCols')) { pop.remove(); document.removeEventListener('click', off); } }), 0);
}
applyCols(); initColResize();
$('btnCols').addEventListener('click', (e) => { e.stopPropagation(); toggleColPop(); });
$('btnSettings').addEventListener('click', () => openSettings());

// ---------- header: library name, sequence and day pickers ----------
function renderLibUi() {
  setTimeout(() => window.rdHeader && window.rdHeader(), 0);
  { // title like in the iPhone app: sequence over the day
    const q0 = lib && curSeq(), d0 = q0 && q0.days.find((x) => x.id === curDayId);
    $('ttlSeq').textContent = q0 ? q0.name : '';
    $('ttlDay').textContent = d0 ? d0.label + (d0.date ? ' · ' + fmtDate(d0.date) : '') : (lib ? lib.name : '—');
  }
  { // without Rundown Companion only the show name and the production day / block are typed
    const q1 = lib && curSeq(), d1 = q1 && q1.days.find((x) => x.id === curDayId);
    const a = $('inShow'), b = $('inDay');
    if (document.activeElement !== a) a.value = q1 ? q1.name : '';
    if (document.activeElement !== b) b.value = d1 ? d1.label : '';
  }
  const ss = $('seqSel'), ds = $('daySel');
  ss.innerHTML = ''; ds.innerHTML = '';
  if (!lib) return;
  for (const q of lib.sequences) ss.add(new Option(q.name, q.id, false, q.id === curSeqId));
  ss.add(new Option('＋ Nová relácia…', '__new'));
  const q = curSeq();
  for (const d of (q ? q.days : [])) ds.add(new Option(`${d.label}${d.date ? ' · ' + fmtDate(d.date) : ''}`, d.id, false, d.id === curDayId));
  ds.add(new Option('＋ Nový deň / blok…', '__new'));
  ds.add(new Option('⤓ Importovať TXT do tohto dňa…', '__import'));
}
// popover with library / sequence / day (opened by the title)
function projPop(open) { $('projPop').classList.toggle('hidden', !open); }
$('titleBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  const rc = window.rdLinkOn && window.rdLinkOn() && window.rdPickerToggle;
  $('projPop').classList.toggle('rc', !!rc);
  if (rc && !e.target.closest('#ttlDay, .ttl-chev')) { projPop(false); window.rdPickerToggle(); return; }     // linked with Rundown Companion: click on the name = pick a scenario, click on the day = switch day
  if (rc && window.rdPickerHide) window.rdPickerHide();
  projPop($('projPop').classList.contains('hidden'));
});
document.addEventListener('click', (e) => { if (!e.target.closest('#projPop, #titleBtn, #btnNewLog')) projPop(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') projPop(false); });
$('epPrev').addEventListener('click', () => navGo(-1));
$('epNext').addEventListener('click', () => navGo(1));
// „+“ = nový log: s prepojením na Rundown Companion menu knižnica a scenár, bez neho rovno nový log
$('btnNewLog').addEventListener('click', async (e) => {
  e.stopPropagation(); projPop(false);
  if (window.rdPickerToggle && window.rdLinked && await window.rdLinked()) window.rdPickerToggle(); else newSequence();
});
$('btnNewLog2').addEventListener('click', () => { projPop(false); newSequence(); });
function commitNames() {
  const q = curSeq(), d = curDay(); if (!q || !d) return;
  const s = $('inShow').value.trim(), l = $('inDay').value.trim();
  if (s && s !== q.name) q.name = s;
  if (l && l !== d.label) d.label = l;
  renderLibUi(); setDirty(true);
}
for (const id of ['inShow', 'inDay']) {
  $(id).addEventListener('change', commitNames);
  $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { commitNames(); projPop(false); } });
}
$('seqSel').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v === '__new') { renderLibUi(); newSequence(); return; }
  const q = lib.sequences.find((x) => x.id === v);
  if (q) switchDay(q.id, q.days[q.days.length - 1].id);
});
$('daySel').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v === '__new') { renderLibUi(); newDay(); return; }
  if (v === '__import') { renderLibUi(); importTxt(); return; }
  switchDay(curSeqId, v); projPop(false);
});

// small form dialog (Electron has no prompt())
function askForm(title, fields, okText, extra) {
  return new Promise((resolve) => {
    const m = $('formModal');
    $('formTitle').textContent = title;
    const box = $('formFields'); box.innerHTML = '';
    for (const f of fields) {
      const l = document.createElement('label'); l.className = 'ffld';
      const sp = document.createElement('span'); sp.textContent = f.label;
      const i = document.createElement('input'); i.type = f.type || 'text'; i.value = f.value || ''; i.placeholder = f.placeholder || ''; i.dataset.key = f.key; i.spellcheck = false;
      l.append(sp, i); box.appendChild(l);
    }
    const ex = $('formExtra'); ex.innerHTML = ''; ex.classList.toggle('hidden', !extra);
    if (extra) { const b = document.createElement('button'); b.className = 'danger'; b.textContent = extra.text; b.addEventListener('click', () => done('extra')); ex.appendChild(b); }
    $('formOk').textContent = okText || 'OK';
    m.classList.remove('hidden');
    setTimeout(() => { const i = box.querySelector('input'); if (i) { i.focus(); i.select(); } }, 30);
    function done(v) {
      m.classList.add('hidden');
      $('formOk').onclick = null; $('formCancel').onclick = null; box.onkeydown = null;
      if (v === 'ok') { const o = {}; box.querySelectorAll('input').forEach((i) => { o[i.dataset.key] = i.value.trim(); }); resolve(o); }
      else resolve(v === 'extra' ? 'extra' : null);
    }
    $('formOk').onclick = () => done('ok');
    $('formCancel').onclick = () => done(null);
    box.onkeydown = (e) => { if (e.key === 'Enter') done('ok'); if (e.key === 'Escape') done(null); };
  });
}
function formOpen() { return !$('formModal').classList.contains('hidden'); }

async function newSequence(name, by, date) {
  let dayCnt = 1;
  if (!lib) { showWelcome(); return null; }
  if (name === undefined) {
    const r = await askForm('Nová relácia', [{ key: 'name', label: 'Názov relácie', placeholder: 'napr. HOTEL SK – Epizóda 3' }, { key: 'cnt', label: 'Počet dní / blokov', value: '1' }], 'Vytvoriť');
    if (!r || !r.name) return null;
    name = r.name; date = todayIso(); dayCnt = Math.max(1, Math.min(60, parseInt(r.cnt, 10) || 1));
  }
  stashDay();
  const q = newSeqObj(name);
  if (date) q.days[0].date = date;
  const dl = (({ en: 'DAY', hu: 'NAP', pl: 'DZIEŃ', de: 'TAG', cs: 'DEN' })[window.I18N && I18N.lang] || 'DEŇ');
  q.days[0].label = dl + ' 1';
  for (let i = 2; i <= dayCnt; i++) q.days.push(newDayObj(q, dl + ' ' + i, date));
  lib.sequences.push(q);
  loadDayIntoView(q.id, q.days[0].id); setDirty(true);
  status(`${by ? '📱 ' + by + ': ' : ''}Nová sekvencia: ${q.name} › ${q.days[0].label}`);
  return q;
}
async function newDay(seqId, label, date, by) {
  if (!lib) { showWelcome(); return null; }
  const q = lib.sequences.find((x) => x.id === (seqId || curSeqId));
  if (!q) return null;
  if (seqId === undefined) {
    const r = await askForm(`Nový výrobný deň – ${q.name}`, [{ key: 'label', label: 'Výrobný deň / blok', value: nextDayLabel(q) }], 'Vytvoriť');
    if (!r) return null;
    label = r.label; date = todayIso();
  }
  stashDay();
  const d = newDayObj(q, label, date);
  q.days.push(d);
  loadDayIntoView(q.id, d.id); setDirty(true);
  status(`${by ? '📱 ' + by + ': ' : ''}Nový výrobný deň: ${q.name} › ${d.label} (${fmtDate(d.date)})`);
  return d;
}
async function editNames() {
  if (!lib) { showWelcome(); return; }
  const q = curSeq(), d = curDay();
  const r = await askForm('Premenovať', [
    { key: 'seq', label: 'Názov relácie', value: q ? q.name : '' },
    { key: 'day', label: 'Výrobný deň / blok', value: d ? d.label : '' }
  ], 'Uložiť', q && q.days.length > 1 ? { text: 'Vymazať tento deň' } : (lib.sequences.length > 1 ? { text: 'Vymazať túto sekvenciu' } : null));
  if (r === 'extra') {
    const delDay = q.days.length > 1;
    const ok = await window.api.confirm({ message: delDay ? `Vymazať ${d.label} (${entries.length} zápisov)?` : `Vymazať sekvenciu ${q.name}?`, detail: 'Toto sa nedá vrátiť späť.', buttons: ['Vymazať', 'Zrušiť'] });
    if (ok !== 0) return;
    if (delDay) { q.days = q.days.filter((x) => x.id !== d.id); loadDayIntoView(q.id, q.days[q.days.length - 1].id); }
    else { lib.sequences = lib.sequences.filter((x) => x.id !== q.id); const n = lib.sequences[lib.sequences.length - 1]; loadDayIntoView(n.id, n.days[n.days.length - 1].id); }
    setDirty(true); status('Vymazané.');
    return;
  }
  if (!r) return;
  if (q && r.seq) q.name = r.seq;
  if (d && r.day) d.label = r.day;
  renderLibUi(); setDirty(true); status('Premenované.');
}

async function createLibrary() {
  const r = await askForm('Nová knižnica', [
    { key: 'name', label: 'Názov knižnice', placeholder: 'napr. Markíza 2026' },
    { key: 'seq', label: 'Prvá sekvencia (výroba)', placeholder: 'napr. HOTEL SK – Epizóda 1' }
  ], 'Vytvoriť…');
  if (!r || !r.name) return;
  const data = newLibObj(r.name);
  data.sequences.push(newSeqObj(r.seq || 'Sekvencia 1'));
  const c = await window.api.createLibrary({ name: r.name, data });
  if (!c.ok) return;
  if (lib) await saveLibrary();
  setLibrary(c.data, c.filePath);
}
async function openLibrary() {
  if (lib) await saveLibrary();
  const r = await window.api.openLibrary();
  if (!r.ok) return;
  if (r.txt) {
    if (!lib) { await window.api.confirm({ message: 'Najprv vytvorte alebo otvorte knižnicu.', detail: 'TXT sa importuje do vybraného výrobného dňa.', buttons: ['OK'] }); return; }
    return importTxt(r);
  }
  if (r.rundown) { if (window.rdOpen) window.rdOpen(r); return; }     // a scenario from Rundown Companion
  if (r.old) {                   // an old project file: import it into the open library
    if (!lib) { await window.api.confirm({ message: 'Toto je starý projekt (.tclog).', detail: 'Najprv vytvorte alebo otvorte knižnicu, potom ho importujte (Súbor › Importovať starý projekt).', buttons: ['OK'] }); return; }
    const { q, day } = importOldProject(r.data);
    loadDayIntoView(q.id, day.id); setDirty(true);
    status(`Importované: ${libPath()}`);
    return;
  }
  setLibrary(r.data, r.filePath);
}
// a library made on the iPhone arrived (saved next to the others) – offer to open it
function showLibFromPhone(x) {
  let t = $('libToast');
  if (!t) {
    t = document.createElement('div'); t.id = 'libToast'; t.className = 'undo-toast';
    t.innerHTML = '<span class="ut-text sl-user"></span><button class="ut-btn">Otvoriť</button><button class="ut-x">✕</button>';
    t.querySelector('.ut-x').addEventListener('click', () => t.classList.remove('on'));
    document.body.appendChild(t);
  }
  t.querySelector('.ut-text').textContent = `Z iPhonu prišla knižnica „${x.name}“`;
  t.querySelector('.ut-btn').onclick = async () => {
    t.classList.remove('on');
    if (lib) await saveLibrary();
    const r = await window.api.openLibraryPath(x.path);
    if (r && r.ok) setLibrary(r.data, r.filePath);
  };
  t.classList.add('on');
  status(`📱 ${x.by || 'iPhone'}: knižnica „${x.name}“ uložená do ${x.path}`);
}
function showWelcome() { $('welcome').classList.remove('hidden'); }
$('wCreate').addEventListener('click', createLibrary);
$('wOpen').addEventListener('click', openLibrary);

// work through one day without touching the screen (exports of whole sequences / the library)
function withDay(seqId, dayId, fn) {
  stashDay();
  const keep = { entries, transcript, suggestions, curSeqId, curDayId };
  try {
    curSeqId = seqId; curDayId = dayId;
    const d = curDay() || {};
    entries = mapEntries(d.entries); transcript = mapTranscript(d.transcript); suggestions = mapSuggestions(d.suggestions);
    return fn();
  } finally {
    ({ entries, transcript, suggestions, curSeqId, curDayId } = keep);
  }
}
const EXPORT_KINDS = {
  txt: { build: () => buildTxt(), suffix: '', ext: 'txt', has: () => expList().length },
  transcript: { build: () => buildTranscriptTxt(), suffix: '_PREPIS', ext: 'txt', has: () => transcript.length },
  avid: { build: () => buildAvid(), suffix: '_AVID', ext: 'txt', has: () => expList().length },
  premiere: { build: () => buildPremiere(), suffix: '_PREMIERE', ext: 'xml', has: () => expList().length },
  resolve: { build: () => buildResolve(), suffix: '_RESOLVE', ext: 'edl', has: () => expList().length }
};
async function exportMany(scope, kind) {
  if (!lib) return;
  document.activeElement && document.activeElement.blur();
  const k = EXPORT_KINDS[kind];
  const seqs = scope === 'lib' ? lib.sequences : [curSeq()];
  const files = [];
  for (const q of seqs) for (const d of q.days) {
    withDay(q.id, d.id, () => {
      if (!k.has()) return;
      const name = safeFileName(exportBase()) + (kind === 'transcript' ? '' : expSuffix()) + k.suffix + '.' + k.ext;
      files.push({ path: scope === 'lib' ? safeFileName(q.name) + '/' + name : name, text: k.build() });
    });
  }
  if (!files.length) { status('Žiadne zápisy na export.'); return; }
  const r = await window.api.exportMany({ files, title: scope === 'lib' ? 'Exportovať celú knižnicu – vyberte priečinok' : `Exportovať sekvenciu ${sequenceName()} – vyberte priečinok` });
  if (r.ok) status(`Exportovaných ${files.length} súborov (každý deň zvlášť) do: ${r.dir}`);
}

// ---------- Nastavenia (⌘,): every setting of the app, in tabs ----------
// openSettings('ai', true) = only the live transcript part (button in the transcript column)
let setDraft = [];
function setRenderLabels() {
  const box = $('setLabels'); box.innerHTML = '';
  setDraft.forEach((l, i) => {
    const row = document.createElement('div'); row.className = 'set-lab';
    const n = document.createElement('b'); n.textContent = i < 9 ? String(i + 1) : '';
    const inp = document.createElement('input'); inp.value = l; inp.maxLength = 30; inp.spellcheck = false;
    inp.addEventListener('input', () => { setDraft[i] = inp.value; });
    const del = document.createElement('button'); del.className = 'small'; del.innerHTML = ico('x'); del.title = 'Odstrániť';
    del.addEventListener('click', () => { setDraft.splice(i, 1); setRenderLabels(); });
    row.append(n, inp, del); box.appendChild(row);
  });
}
// okruhy nastavení = sivé karty: nadpis h3 a všetko po ďalší nadpis (HTML ostáva jednoduché, karty sa poskladajú raz)
document.querySelectorAll('#setModal .set-page').forEach((p) => {
  let card = null;
  for (const el of [...p.children]) {
    if (!card || (el.tagName === 'H3' && card.children.length)) { card = document.createElement('div'); card.className = 'set-card'; p.insertBefore(card, el); }
    card.append(el);
  }
});
// hľadanie v nastaveniach: ukáže všetky zhody zo všetkých sekcií pod sebou, každú pod názvom jej sekcie
const setFold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function setSearch() {
  const box = document.querySelector('#setModal .set-box'), words = setFold($('setFind').value).trim().split(/\s+/).filter(Boolean), on = words.length > 0;
  box.classList.toggle('finding', on);
  box.querySelectorAll('.nohit').forEach((x) => x.classList.remove('nohit'));
  box.querySelectorAll('.set-page').forEach((x) => x.classList.remove('hit'));
  if (!on) { setTab(document.querySelector('#setTabs .was') ? document.querySelector('#setTabs .was').dataset.tab : 'gen'); return; }
  document.querySelectorAll('#setTabs button').forEach((b) => { if (b.classList.contains('on')) { document.querySelectorAll('#setTabs .was').forEach((x) => x.classList.remove('was')); b.classList.add('was'); } b.classList.remove('on'); });
  $('setH').textContent = window.I18N ? I18N.t('Výsledky hľadania') : 'Výsledky hľadania';
  let n = 0;
  box.querySelectorAll('.set-page').forEach((p) => {
    const tab = document.querySelector(`#setTabs [data-tab="${p.dataset.page}"] span`).textContent, kids = [...p.querySelectorAll('.set-card > *')];
    p.dataset.name = tab;
    const txt = (el) => setFold(el.textContent + ' ' + [el, ...el.querySelectorAll('[placeholder],[title]')].map((x) => (x.placeholder || '') + ' ' + (x.title || '')).join(' '));
    const has = (t) => words.every((w) => t.includes(w)), whole = has(setFold(tab)), show = new Set();
    let h3 = null, all = false;
    let card = null;
    for (const el of kids) {
      if (el.parentElement !== card) { card = el.parentElement; h3 = null; all = false; }
      if (el.tagName === 'H3') { h3 = el; all = has(txt(el)); if (all) show.add(el); continue; }
      if (whole || all || has(txt(el))) { show.add(el); if (h3) show.add(h3); }
    }
    kids.forEach((el) => el.classList.toggle('nohit', !show.has(el)));
    p.querySelectorAll('.set-card').forEach((c) => c.classList.toggle('nohit', ![...c.children].some((x) => show.has(x))));
    if (show.size) { p.classList.add('hit'); n++; }
  });
  box.classList.toggle('nothing', !n);
}
function setTab(t) {
  if (!document.querySelector(`#setTabs [data-tab="${t}"]`)) t = 'gen';
  document.querySelectorAll('#setTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  $('setH').textContent = document.querySelector(`#setTabs [data-tab="${t}"] span`).textContent;
  document.querySelectorAll('#setModal .set-page').forEach((p) => p.classList.toggle('on', p.dataset.page === t));
  try { localStorage.setItem('setTab', t); } catch (_) {}
}
function setShowFields() {
  const src = $('setSrc').value, eng = $('setEngine').value;
  document.querySelectorAll('#setModal [data-show]').forEach((el) => el.classList.toggle('hidden', !el.dataset.show.split(' ').includes(src)));
  document.querySelectorAll('#setModal [data-show-engine]').forEach((el) => el.classList.toggle('hidden', el.dataset.showEngine !== eng));
}
async function fillDevices(sel, current) {
  sel.innerHTML = '';
  sel.add(new Option('Predvolený vstup systému', ''));
  try {
    for (const d of (await navigator.mediaDevices.enumerateDevices()).filter((x) => x.kind === 'audioinput' && x.deviceId !== 'default' && x.deviceId !== 'communications')) {
      sel.add(new Option(d.label || 'Zvukový vstup', d.deviceId, false, d.deviceId === current));
    }
  } catch (_) {}
  sel.value = current || '';
}
function showSlateMode(m) {
  $('setSlateMode').value = m;
  document.querySelectorAll('.slate-mode').forEach((b) => b.classList.toggle('on', b.dataset.sm === m));
}
document.querySelectorAll('.slate-mode').forEach((b) => b.addEventListener('click', () => showSlateMode(b.dataset.sm)));
let curTheme = (window.api && window.api.theme) || 'auto';   // auto / light / dark (nativeTheme in main.js, CSS follows prefers-color-scheme)
async function openSettings(tab, only) {
  setDraft = labels.slice(); setRenderLabels();
  $('setRdLink').checked = !(window.rdLinkOn && !window.rdLinkOn());
  $('setLang').value = (window.I18N && I18N.lang) || 'sk';
  $('setTheme').value = curTheme;
  $('setCompact').checked = document.body.classList.contains('compact');
  if (window.Slate) showSlateMode(Slate.mode());
  try { $('setTwTop').checked = (await window.api.twCfg()).onTop !== false; } catch (_) {}
  $('setSrc').value = aiPrefs.source || 'mic';
  $('setAiCh').value = aiPrefs.channel || 'mix';
  $('setDanteHost').value = aiPrefs.danteHost || ''; $('setDantePort').value = aiPrefs.dantePort || ''; $('setDanteCh').value = aiPrefs.danteChannel || '1';
  $('setEngine').value = aiPrefs.engine || DEF_ENGINE;
  $('setModel').value = aiPrefs.model || 'base';
  $('setAutoLog').checked = aiPrefs.autoLog === '1';
  $('setSugAmount').value = aiPrefs.sugAmount || 'high';
  $('setFocus').value = aiPrefs.focus || '';
  ['setKeyGroq', 'setKeyOpenAI', 'setKeyAnt'].forEach((id) => { $(id).value = ''; });
  try {
    const st = await window.api.aiStatus();
    $('setKeyGroqS').textContent = st && st.hasGroq ? 'uložený ✓' : '';
    $('setKeyOpenAIS').textContent = st && st.hasOpenAI ? 'uložený ✓' : '';
    $('setKeyAntS').textContent = st && st.hasAnthropic ? 'uložený ✓' : '';
  } catch (_) {}
  $('setFps').value = RATE_ID;
  $('setLtcAuto').checked = !!ltcPrefs.auto;
  fillDevices($('setAiDev'), aiPrefs.deviceId || ''); fillDevices($('setLtcDev'), ltcPrefs.deviceId || '');
  try { const i = await window.api.appInfo(); $('setVer').textContent = 'Verzia ' + i.version; $('setAbout').textContent = `Timecode Logger ${i.version} · © CREATIVISION s. r. o. · info@creativision.sk`; } catch (_) {}
  setShowFields();
  $('setModal').querySelector('.set-box').classList.toggle('only', !!only);
  $('setTitle').lastChild.textContent = only ? 'Nastavenia živého prepisu' : 'Nastavenia';
  let t = tab; if (!t) { try { t = localStorage.getItem('setTab'); } catch (_) {} }
  $('setFind').value = ''; document.querySelector('#setModal .set-box').classList.remove('finding', 'nothing'); document.querySelectorAll('#setModal .nohit').forEach((x) => x.classList.remove('nohit'));
  setTab(t || 'gen');
  $('setModal').classList.remove('hidden');
}
function closeSettings() { $('setModal').classList.add('hidden'); }
document.querySelectorAll('#setTabs button').forEach((b) => b.addEventListener('click', () => { if ($('setFind').value) { document.querySelectorAll('#setTabs .was').forEach((x) => x.classList.remove('was')); b.classList.add('was'); $('setFind').value = ''; setSearch(); } setTab(b.dataset.tab); }));
$('setFind').addEventListener('input', setSearch);
$('setFind').addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('setFind').value) { e.stopPropagation(); e.preventDefault(); $('setFind').value = ''; setSearch(); } });
$('setSrc').addEventListener('change', setShowFields);
$('setEngine').addEventListener('change', setShowFields);
$('setLabelAdd').addEventListener('click', () => { setDraft.push(''); setRenderLabels(); const ins = $('setLabels').querySelectorAll('input'); ins[ins.length - 1].focus(); });
$('setLabelReset').addEventListener('click', () => { setDraft = DEFAULT_LABELS.slice(); setRenderLabels(); });
$('setCancel').addEventListener('click', closeSettings);
$('setModal').addEventListener('mousedown', (e) => { if (e.target.id === 'setModal') closeSettings(); });
$('setMore').addEventListener('click', () => { closeSettings(); window.api.openTranscriptWindow(); setTimeout(() => window.api.twState({ openSettings: true }), 900); });
// buttons that open other windows / dialogs
const setGo = (fn) => () => { closeSettings(); setTimeout(fn, 50); };
$('setLtcOpen').addEventListener('click', setGo(() => $('btnLtc').click()));
$('setTcSet').addEventListener('click', setGo(() => $('btnSetTc').click()));
$('setRdBrowse').addEventListener('click', setGo(() => window.rdBrowse && window.rdBrowse()));
$('setRdLink').addEventListener('change', (e) => { try { localStorage.setItem('rdLinkOff', e.target.checked ? '' : '1'); } catch (_) {} renderLibUi(); status(e.target.checked ? 'Prepojenie s Rundown Companion zapnuté.' : 'Prepojenie s Rundown Companion vypnuté – logujete bez scenára.'); });

$('setGhSave').addEventListener('click', async () => { const r = await window.api.ghTokenSet($('setGhTok').value); $('setGhTok').value = ''; $('setGhTok').placeholder = r.custom ? '•••••••• (vlastný token uložený)' : 'github_pat_… (nepovinné)'; status(r.custom ? 'Token aktualizácií uložený.' : 'Použije sa zabudovaný token.'); });
// ---- Nextcloud: prihlásenie a synchronizácia (Nastavenia › Nextcloud) ----
(() => {
  const st = (t, bad) => { $('ncStatus').textContent = t || ''; $('ncStatus').style.color = bad ? '#ff6b6b' : ''; };
  const fmtSt = (s) => !s || s.state === 'off' ? '' : s.state === 'syncing' ? 'Synchronizujem…'
    : s.state === 'error' ? 'Chyba: ' + (s.msg || '') : `Synchronizované ${new Date(s.at).toLocaleTimeString('sk-SK', { hour: '2-digit', minute: '2-digit' })} · nahrané ${s.up || 0}, stiahnuté ${s.down || 0}, zlúčené ${s.merged || 0}`;
  const show = (i) => {
    $('ncServer').value = i.server || ''; $('ncUser').value = i.user || ''; $('ncPass').value = ''; $('ncPass').placeholder = i.has ? '•••••••• (uložené)' : '';
    $('ncOn').classList.toggle('hidden', !i.has); $('ncLogout').classList.toggle('hidden', !i.has); $('ncLogin').textContent = i.has ? 'Uložiť / otestovať' : 'Prihlásiť';
    $('ncSyncOn').checked = !!i.on; $('ncRoot').textContent = i.root || '–'; st(i.on ? fmtSt(i.status) : '', i.status && i.status.state === 'error');
  };
  window.ncRefresh = async () => show(await window.api.ncGet());
  $('ncLogin').addEventListener('click', async () => {
    st('Overujem prihlásenie…');
    const r = await window.api.ncLogin({ server: $('ncServer').value, user: $('ncUser').value, pass: $('ncPass').value, on: true });
    if (!r.ok) { st(r.error, true); return; }
    show(r.info); st('Prihlásenie funguje – synchronizácia zapnutá.');
  });
  $('ncLogout').addEventListener('click', async () => { show(await window.api.ncLogout()); st('Odhlásené.'); });
  $('ncSyncOn').addEventListener('change', async (e) => show(await window.api.ncSetOn(e.target.checked)));
  $('ncNow').addEventListener('click', async () => { st('Synchronizujem…'); const s = await window.api.ncNow(); st(fmtSt(s), s && s.state === 'error'); });
  window.api.onNcStatus((s) => { st(fmtSt(s), s.state === 'error'); });
  window.api.onNcChanged(() => { if (window.rdWatchReload) window.rdWatchReload(); status('Nextcloud: projekty aktualizované.'); });
  document.querySelector('#setTabs [data-tab="cloud"]').addEventListener('click', () => window.ncRefresh());
})();
$('setTcTod').addEventListener('click', () => { $('btnTod').click(); });
$('setTcZero').addEventListener('click', () => { $('btnZero').click(); });
$('setCamOpen').addEventListener('click', setGo(() => $('btnCam').click()));
$('setVidOpen').addEventListener('click', setGo(() => $('btnPlayer').click()));
$('setPhoneOpen').addEventListener('click', setGo(() => $('btnPhone').click()));
$('setShareOpen').addEventListener('click', setGo(() => $('btnShare').click()));
$('setShareNew').addEventListener('click', () => $('shareNew').click());
$('setUpd').addEventListener('click', () => window.api.helpAction('updates'));
$('setDiag').addEventListener('click', () => window.api.saveDiagnostics());
$('setLogs').addEventListener('click', () => window.api.helpAction('logs'));
$('setGuide').addEventListener('click', () => window.api.helpAction('guide'));
$('setMail').addEventListener('click', () => window.api.helpAction('mail'));
$('setOk').addEventListener('click', async () => {
  const fps = $('setFps').value;
  if (fps !== RATE_ID && !(await changeRate(fps))) return;
  // quick buttons
  const clean = setDraft.map((l) => String(l).trim()).filter(Boolean);
  labels = clean.length ? clean : DEFAULT_LABELS.slice();
  saveLabels(); renderQuick(); updateLabelList();
  if (window.Slate) Slate.setMode($('setSlateMode').value);
  // general
  if ($('setCompact').checked !== document.body.classList.contains('compact')) $('btnCompact').click();
  try { await window.api.twOnTop($('setTwTop').checked); } catch (_) {}
  // Tentacle
  const ltcDev = $('setLtcDev').value;
  const ltcChanged = ltcDev !== (ltcPrefs.deviceId || '');
  ltcPrefs.deviceId = ltcDev; ltcPrefs.auto = $('setLtcAuto').checked; saveLtcPrefs();
  if ($('ltcAuto')) $('ltcAuto').checked = ltcPrefs.auto;
  if (ltcChanged && ltc.running) startLtc();
  // live transcript
  const before = JSON.stringify([aiPrefs.source, aiPrefs.engine, aiPrefs.deviceId, aiPrefs.channel, aiPrefs.model, aiPrefs.danteHost, aiPrefs.dantePort, aiPrefs.danteChannel]);
  aiPrefs.source = $('setSrc').value; aiPrefs.engine = $('setEngine').value;
  aiPrefs.deviceId = $('setAiDev').value; aiPrefs.channel = $('setAiCh').value; aiPrefs.model = $('setModel').value;
  if ($('setDanteHost').value.trim()) aiPrefs.danteHost = $('setDanteHost').value.trim();
  if ($('setDantePort').value.trim()) aiPrefs.dantePort = $('setDantePort').value.trim();
  aiPrefs.danteChannel = $('setDanteCh').value;
  aiPrefs.autoLog = $('setAutoLog').checked ? '1' : ''; aiPrefs.sugAmount = $('setSugAmount').value; aiPrefs.focus = $('setFocus').value.trim();
  saveAiPrefs();
  const keys = {};
  if ($('setKeyGroq').value.trim()) keys.groq = $('setKeyGroq').value.trim();
  if ($('setKeyOpenAI').value.trim()) keys.openai = $('setKeyOpenAI').value.trim();
  if ($('setKeyAnt').value.trim()) keys.anthropic = $('setKeyAnt').value.trim();
  if (Object.keys(keys).length) { await window.api.aiSetKeys(keys); await aiRefreshStatus(); }
  const restart = aiS.running && before !== JSON.stringify([aiPrefs.source, aiPrefs.engine, aiPrefs.deviceId, aiPrefs.channel, aiPrefs.model, aiPrefs.danteHost, aiPrefs.dantePort, aiPrefs.danteChannel]);
  if (window.I18N && $('setLang').value !== I18N.lang) window.api.setLang($('setLang').value);
  if ($('setTheme').value !== curTheme) { curTheme = $('setTheme').value; window.api.setTheme(curTheme); }
  closeSettings(); twPush();
  status('Nastavenia uložené.' + (Object.keys(keys).length ? ' Kľúče uložené.' : ''));
  if (restart) aiStart();
});

// frame rate of the open library; existing entries keep their timecodes (frames above the new rate are clamped)
async function changeRate(id, noAsk) {
  if (!RATES[id]) return false;
  const count = noAsk ? 0 : lib ? lib.sequences.reduce((a, q) => a + q.days.reduce((b, d) => b + (d.entries || []).length, 0), 0) + entries.length : 0;
  if (count) {
    const r = await window.api.confirm({ message: `Zmeniť snímkovú frekvenciu na ${RATES[id].label}?`,
      detail: 'Platí pre celú knižnicu. Zápisy si ponechajú svoje timecody (snímky nad novú frekvenciu sa zaokrúhlia). Rovnakú frekvenciu nastavte aj na kamerách a Tentacle.',
      buttons: ['Zmeniť', 'Zrušiť'] });
    if (r !== 0) return false;
  }
  if (lib) stashDay();
  setRate(id);
  if (lib) { lib.fps = id; loadDayIntoView(curSeqId, curDayId); setDirty(true); }
  updateSyncLabel(); pushState(); twPush();
  LOG('info', 'tc', 'snímková frekvencia ' + RATES[id].label);
  status('Snímková frekvencia: ' + RATES[id].label);
  return true;
}

// ---------- import TXT into the selected shoot day ----------
// Understands: this app's TXT export ("001  10:00:00:00  CAM A  poznámka"), Avid marker lists (tabs),
// the phone's CSV ("Timecode;Štítok;Poznámka;Zapísal") and any text with a timecode followed by a note.
const TC_RE = /(\d{1,2})[:;.,](\d{2})[:;.,](\d{2})[:;.,](\d{2})/;
function splitCsv(line, sep) {
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === sep) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out.map((x) => x.trim());
}
// EDL with markers (DaVinci Resolve "|M:name", Avid "* LOC: tc color name"): the record-in timecode + marker name
function parseEdl(text) {
  const out = []; let cur = null;
  const TC4 = /(\d\d[:;]\d\d[:;]\d\d[:;]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;]\d\d)\s+(\d\d[:;]\d\d[:;]\d\d[:;]\d\d)/;
  for (const line of String(text).split(/\r?\n/)) {
    const m = TC4.exec(line);
    if (m && /^\s*\d+\s/.test(line)) { const f = parseTcLoose(m[3]); cur = f === null ? null : { tc: framesToTc(f), label: '', note: '' }; if (cur) out.push(cur); continue; }
    if (!cur) continue;
    const mk = /\|M:([^|]*)/.exec(line);
    if (mk) { cur.note = mk[1].trim(); continue; }
    const loc = /^\*\s*LOC:\s*(\d\d[:;]\d\d[:;]\d\d[:;]\d\d)\s+\S+\s*(.*)$/.exec(line);
    if (loc) { const f = parseTcLoose(loc[1]); if (f !== null) out.push({ tc: framesToTc(f), label: '', note: loc[2].trim() }); continue; }
    const cl = /^\*\s*(?:FROM CLIP NAME|COMMENT):\s*(.*)$/i.exec(line);
    if (cl && !cur.note) cur.note = cl[1].trim();
  }
  // a marker name "CAM A - text" from this app's own export → label + note
  for (const e of out) { const l = labels.find((x) => x && e.note.toLowerCase().startsWith(x.toLowerCase() + ' - ')); if (l) { e.label = l; e.note = e.note.slice(l.length + 3); } }
  return out;
}
function parseImport(text) {
  if (/^\s*(TITLE:|FCM:)/m.test(text) && /^\s*\d{3,}\s+\S+\s+[VA]/m.test(text)) return parseEdl(text);
  const out = [];
  const known = (s) => labels.find((l) => l && s.toLowerCase().startsWith(l.toLowerCase()) && (s.length === l.length || /[\s\-–:,]/.test(s[l.length])));
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    const m = TC_RE.exec(line);
    if (!m) continue;
    const f = parseTcLoose(`${m[1].padStart(2, '0')}:${m[2]}:${m[3]}:${m[4]}`);
    if (f === null) continue;
    const tc = framesToTc(f);
    let label = '', note = '';
    if (line.includes('\t') && line.split('\t').length >= 5) {            // Avid: user, tc, track, color, comment, duration
      const comment = line.split('\t')[4] || '';
      const l = known(comment);
      if (l) { label = l; note = comment.slice(l.length).replace(/^\s*[-–:]\s*/, ''); } else note = comment;
      if (note === tc) note = '';
    } else if (/;|","/.test(line) && /^\s*"?\d/.test(line)) {             // CSV: tc;label;note;by
      const sep = line.includes(';') ? ';' : ',';
      const c = splitCsv(line, sep);
      const i = c.findIndex((x) => TC_RE.test(x));
      label = c[i + 1] || ''; note = c[i + 2] || '';
    } else {
      const rest = line.slice(m.index + m[0].length).trim().replace(/^[-–:|]\s*/, '');
      const l = known(rest);
      if (l) { label = l; note = rest.slice(l.length).replace(/^\s*[-–:|]?\s*/, ''); }
      else {
        const parts = rest.split(/\s{2,}|\t/).filter(Boolean);
        if (parts.length >= 2 && parts[0].length <= 24) { label = parts[0]; note = parts.slice(1).join(' '); }
        else note = rest.replace(/^[-–:|]\s*/, '');
      }
    }
    out.push({ tc, label: label.trim(), note: note.trim() });
  }
  return out;
}
async function importTxt(given) {
  if (!lib) { showWelcome(); return; }
  document.activeElement && document.activeElement.blur();
  const r = given && given.files ? given : await window.api.importTxt();
  if (!r.ok) return;
  const found = [];
  for (const file of r.files) found.push(...parseImport(file.text));
  if (!found.length) {
    await window.api.confirm({ message: 'V súbore sa nenašli žiadne timecody.', detail: 'Importujú sa riadky, na ktorých je timecode (napr. 10:00:05:12) a za ním poznámka.', buttons: ['OK'] });
    return;
  }
  const key = (e) => `${e.tc}|${(e.label || '').toLowerCase()}|${(e.note || '').trim().toLowerCase()}`;
  const have = new Set(entries.map(key));
  const fresh = []; let dup = 0;
  for (const e of found) { if (have.has(key(e))) { dup++; continue; } have.add(key(e)); fresh.push(e); }
  if (!fresh.length) { status(`Všetkých ${found.length} zápisov už v ${shootDay()} je – nič nové.`); return; }
  const ok = await window.api.confirm({
    message: `Importovať ${fresh.length} ${fresh.length === 1 ? 'zápis' : fresh.length < 5 ? 'zápisy' : 'zápisov'} do ${sequenceName()} › ${shootDay()}?`,
    detail: (r.files.length > 1 ? `Zo ${r.files.length} súborov. ` : `Zo súboru ${r.files[0].name}. `) + (dup ? `${dup} rovnakých zápisov sa preskočí. ` : '') + 'Zápisy sa zaradia podľa timecodu.',
    buttons: ['Importovať', 'Zrušiť']
  });
  if (ok !== 0) return;
  for (const e of fresh) insertEntry({ id: nextId++, uid: newUid(), tc: e.tc, label: e.label, note: e.note });
  render(); setDirty(true); updateLabelList && updateLabelList();
  status(`Importovaných ${fresh.length} zápisov do ${sequenceName()} › ${shootDay()}` + (dup ? ` (${dup} duplicitných preskočených)` : ''));
  LOG('info', 'import', `${fresh.length} zápisov z ${r.files.length} súborov`);
}

// ---------- requests from the phones (iPhone app: whole library, web: one sequence) ----------
function libraryTree() {
  if (!lib) return null;
  stashDay();
  return { id: lib.id, name: lib.name, current: { seq: curSeqId, day: curDayId },
    sequences: lib.sequences.map((q) => ({ id: q.id, name: q.name, days: q.days.map((d) => ({ id: d.id, label: d.label, date: d.date, count: (d.entries || []).length })) })) };
}
async function handleRemoteProject(m) {
  const done = (r) => window.api.remoteProjectDone({ reqId: m.reqId, ...r });
  try {
    if (m.action === 'setLabels') {     // quick buttons reordered / edited on the iPhone
      const l = (m.labels || []).map((x) => String(x).trim()).filter(Boolean);
      if (!l.length) return done({ ok: false, error: 'Prázdny zoznam štítkov.' });
      labels = l; saveLabels(); renderQuick(); updateLabelList(); pushState(true);
      status(`📱 ${m.by || 'iPhone'}: nové poradie rýchlych tlačidiel`);
      return done({ ok: true });
    }
    if (m.action === 'setTc' && m.mode === 'tod') { syncTimeOfDay(); pushState(true); status(`📱 ${m.by || 'iPhone'}: timecode = čas dňa`); return done({ ok: true, tc: framesToTc(currentFrames()) }); }
    if (m.action === 'setTc') {          // timecode from the iPhone (camera, Set TC, nudges) → the whole project follows it
      if (!Number.isFinite(m.frames) || !Number.isFinite(m.at) || m.frames < 0 || m.frames >= DAY_FRAMES) return done({ ok: false, error: 'Neplatný timecode.' });
      const d = new Date(m.at);
      const msMid = ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
      const day = 86400000;
      let off = m.frames * FRAME_MS - msMid; off = ((off % day) + day) % day; if (off > day / 2) off -= day;
      if (window.__pl && window.__pl.on) $('plClose').click();
      offsetMs = off; saveOffset();
      status(`📱 ${m.by || 'iPhone'}: timecode nastavený z iPhonu – ${framesToTc(currentFrames())}`);
      LOG('info', 'tc', `TC z kamery iPhonu (${m.by || '?'})`);
      pushState(true);
      return done({ ok: true, tc: framesToTc(currentFrames()) });
    }
    if (m.action === 'sync') {             // a library from the iPhone app – merge both ways (last change wins)
      const b = m.body || {};
      if (!lib || !b.lib || b.lib.id !== lib.id) return done({ ok: false, notOpen: true });
      libraryData();                          // stash + stamp what changed here first
      const now = Date.now();
      const touched = LibSync.merge(lib, b.changes);
      LibSync.stamp(lib, syncCache, true);
      if (String(lib.fps || '25') !== RATE_ID) setRate(String(lib.fps));
      if (touched.size) {
        if (touched.has(curDayId)) { entries = mapEntries((curDay() || {}).entries); render(); }
        renderLibUi(); setDirty(true);
        status(`📱 ${b.by || 'iPhone'}: synchronizované`);
      }
      return done({ ok: true, now, changes: LibSync.changesSince(lib, Number(b.since) || 0) });
    }
    if (!lib) return done({ ok: false, error: 'Na Macu nie je otvorená žiadna knižnica.' });
    const q = lib.sequences.find((x) => x.id === m.seq);
    if (m.action === 'getDay') {
      stashDay();
      const d = q && q.days.find((x) => x.id === m.day);
      if (!d) return done({ ok: false, error: 'Deň sa nenašiel.' });
      return done({ ok: true, library: lib.name, sequence: q.name, seqId: q.id, id: d.id, label: d.label, date: d.date, current: d.id === curDayId,
        entries: serEntries(mapEntries(d.entries)) });
    }
    if (m.action === 'getScenes') return done({ ok: true, ...(window.rdSceneList ? window.rdSceneList() : { has: false, scene: '', scenes: [] }) });
    if (m.action === 'open') {
      const d = q && q.days.find((x) => x.id === m.day);
      if (!d) return done({ ok: false, error: 'Deň sa nenašiel.' });
      switchDay(q.id, d.id);
      status(`📱 ${m.by || 'Telefón'} otvoril: ${libPath()}`);
    } else if (m.action === 'setScene') {            // scene chosen on the iPhone → new entries (also from the phone) get it
      if (m.crewOp === 'add' && window.rdCrewAdd) window.rdCrewAdd();
      else if (m.crewOp === 'remove' && typeof m.crew === 'string' && window.rdCrewRemove) window.rdCrewRemove(m.crew);
      else if (typeof m.crew === 'string' && window.rdCrewSet) window.rdCrewSet(m.crew);
      if (typeof m.scene === 'string' && (!window.rdSceneSet || !window.rdSceneSet(m.scene))) return done({ ok: false, error: 'Scéna sa nenašla.' });
    } else if (m.action === 'newSeq') {
      if (!m.name) return done({ ok: false, error: 'Zadajte názov sekvencie.' });
      await newSequence(m.name, m.by || 'Telefón', m.date || undefined);
    } else if (m.action === 'newDay') {
      if (!q) return done({ ok: false, error: 'Sekvencia sa nenašla.' });
      await newDay(q.id, m.label || undefined, m.date || undefined, m.by || 'Telefón');
    } else if (m.action === 'setFps') {               // frame rate chosen on the iPhone (asked there)
      if (!RATES[m.fps]) return done({ ok: false, error: 'Neznáma snímková frekvencia.' });
      if (m.fps !== RATE_ID) await changeRate(m.fps, true);
      status(`📱 ${m.by || 'Telefón'}: snímková frekvencia ${RATES[m.fps].label}`);
    } else if (m.action === 'editDay') {             // name / date of a shoot day changed on the iPhone
      const d = q && q.days.find((x) => x.id === m.day);
      if (!d) return done({ ok: false, error: 'Deň sa nenašiel.' });
      if (m.label && m.label.trim()) d.label = m.label.trim();
      if (/^\d{4}-\d\d-\d\d$/.test(m.date || '')) d.date = m.date;
      renderLibUi(); setDirty(true);
      status(`📱 ${m.by || 'Telefón'} upravil deň: ${d.label}${d.date ? ' · ' + fmtDate(d.date) : ''}`);
    } else return done({ ok: false, error: 'unknown' });
    await saveLibrary();
    pushState(true);
    await new Promise((r) => setTimeout(r, 30));      // let the new state reach the phones before answering
    done({ ok: true, seq: curSeqId, day: curDayId });
  } catch (err) { done({ ok: false, error: String(err && err.message || err) }); }
}
if (window.api && window.api.onRemoteProject) window.api.onRemoteProject(handleRemoteProject);

// ---------- Set TC modal ----------
function openSetTc() {
  $('modal').classList.remove('hidden');
  const inp = $('setTcInput');
  inp.value = framesToTc(currentFrames());
  inp.classList.remove('bad');
  inp.focus(); inp.select();
}
function closeSetTc() { $('modal').classList.add('hidden'); }
function applySetTc() {
  const f = parseTc($('setTcInput').value);
  if (f === null) { $('setTcInput').classList.add('bad'); return; }
  setTcNow(f); closeSetTc(); status('Timecode nastavený na ' + framesToTc(f));
}

// ---------- Wiring ----------
// ---------- undo deleted log entries (⌘Z or the Vrátiť button) ----------
const undoStack = [];      // { e, seqId, dayId }
function rememberDeleted(e, fromPhone) {
  undoStack.push({ e: { ...e }, seqId: curSeqId, dayId: curDayId });
  if (undoStack.length > 200) undoStack.shift();
  showUndoToast(`${fromPhone ? 'Z iPhonu vymazaný' : 'Vymazaný'} zápis ${e.tc}${e.label ? ' · ' + e.label : ''}`);
}
let undoToastTimer = null;
function showUndoToast(text) {
  let t = $('undoToast');
  if (!t) {
    t = document.createElement('div'); t.id = 'undoToast'; t.className = 'undo-toast';
    t.innerHTML = '<span class="ut-text"></span><button class="ut-btn">Vrátiť</button><small>⌘Z</small>';
    t.querySelector('.ut-btn').addEventListener('click', () => undoDelete());
    document.body.appendChild(t);
  }
  t.querySelector('.ut-text').textContent = text;
  t.classList.add('on');
  clearTimeout(undoToastTimer); undoToastTimer = setTimeout(() => t.classList.remove('on'), 10000);
}
function undoDelete() {
  const u = undoStack.pop();
  if (!u) { status('Nie je čo vrátiť.'); return false; }
  if (lib && (u.seqId !== curSeqId || u.dayId !== curDayId)) {
    const q = lib.sequences.find((x) => x.id === u.seqId), d = q && q.days.find((x) => x.id === u.dayId);
    if (d) switchDay(u.seqId, u.dayId);
  }
  // a new uid: phones that saw the deletion must not hide the restored entry
  const e = { ...u.e, id: nextId++, uid: newUid() };
  insertEntry(e); activeUid = e.uid; setDirty(true); render(e.id);
  status(`Vrátené: ${e.tc}${e.note ? ' – ' + e.note : ''}`);
  LOG('info', 'log', `vrátený vymazaný zápis ${e.tc}`);
  const t = $('undoToast');
  if (t) { if (undoStack.length) showUndoToast(`Vrátené. Ďalší vymazaný: ${undoStack[undoStack.length - 1].e.tc}`); else t.classList.remove('on'); }
  return true;
}
function isTyping() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}
function modalOpen() { return !$('modal').classList.contains('hidden'); }

document.addEventListener('keydown', (ev) => {
  if (document.getElementById('slSetup') || document.querySelector('.sl-run')) return;     // slate dialog has its own keys
  if (!$('phoneModal').classList.contains('hidden')) { if (ev.key === 'Escape') closePhone(); return; }
  if (!$('ltcModal').classList.contains('hidden')) { if (ev.key === 'Escape') closeLtc(); return; }
  if (!$('aiModal').classList.contains('hidden')) { if (ev.key === 'Escape') closeAiSettings(); return; }
  if (!$('setModal').classList.contains('hidden')) { if (ev.key === 'Escape') closeSettings(); return; }
  if (formOpen() || !$('welcome').classList.contains('hidden')) return;
  if (modalOpen()) {
    if (ev.key === 'Escape') closeSetTc();
    if (ev.key === 'Enter') { ev.preventDefault(); applySetTc(); }
    return;
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') { ev.preventDefault(); logTc(); return; }
  if (ev.code === 'Space' && !isTyping()) { ev.preventDefault(); logTc(); return; }
  if (!isTyping() && !editQuick && !ev.metaKey && !ev.ctrlKey && !ev.altKey && /^Digit[1-9]$/.test(ev.code)) {
    const i = Number(ev.code.slice(5)) - 1;
    if (i < labels.length) {
      ev.preventDefault();
      logTc(labels[i], $('quick').querySelectorAll('.qbtn')[i]);
    }
  }
});

// buttons shouldn't keep focus (so Space never re-clicks them)
document.addEventListener('mouseup', () => {
  const a = document.activeElement;
  if (a && a.tagName === 'BUTTON') a.blur();
});

$('btnLog').addEventListener('click', () => logTc());
$('btnEditQuick').addEventListener('click', () => {
  editQuick = !editQuick;
  if (!editQuick) labels = labels.map((l) => l.trim()).filter(Boolean);
  saveLabels(); renderQuick(); updateLabelList();
});
function updateLabelList() {
  let dl = $('labelList');
  if (!dl) { dl = document.createElement('datalist'); dl.id = 'labelList'; document.body.appendChild(dl); }
  dl.innerHTML = '';
  labels.forEach((l) => { const o = document.createElement('option'); o.value = l; dl.appendChild(o); });
}
$('addZone').addEventListener('click', () => logTc());
$('empty').addEventListener('click', () => logTc());
// "Možnosti TC" – native menu with all timecode actions (they live in hidden buttons)
$('btnTcMenu').addEventListener('click', async () => {
  const r = $('btnTcMenu').getBoundingClientRect();
  const pick = await window.api.tcMenu({ x: r.left, y: r.bottom + 4, ltc: !!(typeof ltc !== 'undefined' && ltc.running), video: !!(window.__pl && window.__pl.on), compact: document.body.classList.contains('compact') });
  if (!pick) return;
  if (pick.startsWith('nudge:')) { const [, kind, v] = pick.split(':'); offsetMs += kind === 'f' ? Number(v) * FRAME_MS : Number(v) * 1000; saveOffset(); return; }
  const btn = { setTc: 'btnSetTc', tod: 'btnTod', zero: 'btnZero', cam: 'btnCam', video: 'btnPlayer', ltc: 'btnLtc', compact: 'btnCompact' }[pick];
  if (btn) $(btn).click();
});
$('btnImport').addEventListener('click', () => importTxt());
$('btnMarkers').addEventListener('click', async () => {
  if (!lib) { showWelcome(); return; }
  const r = $('btnMarkers').getBoundingClientRect();
  let choice;
  // choosing what to include re-opens the menu with the new choice ticked
  while ((choice = await window.api.markerMenu({ x: r.left, y: r.bottom + 4, day: shootDay(), seq: sequenceName(), filter: exportFilter, hasRundown: !!(curSeq() && curSeq().rundown) })) && choice.startsWith('filter:')) setExportFilter(choice.slice(7));
  runExport(choice);
});
// ---------- export preview: shows the file as it would be saved ----------
const PREVIEW_MAX = 400;
let prevSeq = 0, prevUrl = null;
async function renderPreview() {
  const kind = $('prevKind').value;
  const isPdf = kind === 'pdf';
  $('prevFlt').disabled = isPdf; $('prevFlt').parentElement.style.opacity = isPdf ? '.4' : '1';
  $('prevText').classList.toggle('hidden', isPdf);
  $('prevPdf').classList.toggle('hidden', !isPdf);
  if (isPdf) {
    const my = ++prevSeq;
    $('prevCount').textContent = 'Pripravujem náhľad PDF…'; $('prevExport').disabled = true;
    window.stProgress('pdf', 'Pripravujem náhľad PDF…', null);
    $('prevPdf').removeAttribute('src');
    let r = null;
    try { r = window.rdPdfPreview ? await window.rdPdfPreview() : null; } catch (e) { r = { error: e && e.message }; }
    window.stProgress('pdf', null, -1);
    if (my !== prevSeq) return;
    if (prevUrl) { URL.revokeObjectURL(prevUrl); prevUrl = null; }
    if (!r || r.error) { $('prevCount').textContent = (r && r.error) || 'Náhľad PDF sa nepodarilo vytvoriť.'; return; }
    prevUrl = URL.createObjectURL(new Blob([r.bytes], { type: 'application/pdf' }));
    $('prevPdf').src = prevUrl + '#toolbar=0&navpanes=0&view=FitH';
    $('prevCount').textContent = r.n + ' ' + (r.n === 1 ? 'záznam' : r.n >= 2 && r.n <= 4 ? 'záznamy' : 'záznamov') + ' v logu';
    $('prevExport').disabled = false;
    return;
  }
  setExportFilter($('prevFlt').value);
  const n = expList().length;
  let text = '';
  try { text = ({ txt: buildTxt, avid: buildAvid, premiere: buildPremiere, resolve: buildResolve }[kind] || buildTxt)(); } catch (e) { text = 'Náhľad sa nepodarilo vytvoriť: ' + (e && e.message); }
  const lines = text.split('\n');
  $('prevText').textContent = n ? (lines.length > PREVIEW_MAX ? lines.slice(0, PREVIEW_MAX).join('\n') + `\n… (zobrazených prvých ${PREVIEW_MAX} z ${lines.length} riadkov)` : text) : 'Žiadne záznamy na export.';
  $('prevCount').textContent = n + ' ' + (n === 1 ? 'záznam' : n >= 2 && n <= 4 ? 'záznamy' : 'záznamov');
  $('prevExport').disabled = !n;
}
function openPreview() {
  if (!lib) { showWelcome(); return; }
  document.activeElement && document.activeElement.blur();
  $('prevFlt').value = exportFilter;
  $('prevModal').classList.remove('hidden');
  renderPreview();
}
function closePreview() { prevSeq++; $('prevModal').classList.add('hidden'); $('prevPdf').removeAttribute('src'); if (prevUrl) { URL.revokeObjectURL(prevUrl); prevUrl = null; } }
$('btnPreview').addEventListener('click', openPreview);
$('prevClose').addEventListener('click', closePreview);
$('prevKind').addEventListener('change', renderPreview);
$('prevFlt').addEventListener('change', renderPreview);
$('prevExport').addEventListener('click', () => { const k = $('prevKind').value; closePreview(); runExport(k === 'pdf' ? 'rd:pdf' : k); });
$('prevModal').addEventListener('mousedown', (e) => { if (e.target.id === 'prevModal') closePreview(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('prevModal').classList.contains('hidden')) closePreview(); });

function runExport(choice) {
  if (!choice) return;
  if (choice === 'rd:pdf') return window.rdPdf && window.rdPdf();
  if (choice === 'rd:save') return window.rdSave && window.rdSave();
  if (choice === 'rd:archive') return window.rdArchive && window.rdArchive();
  const [scope, kind] = choice.includes(':') ? choice.split(':') : ['day', choice];
  if (scope !== 'day') return exportMany(scope, kind);
  ({ txt: exportTxt, transcript: exportTranscript, avid: exportAvid, premiere: exportPremiere, resolve: exportResolve }[kind] || (() => {}))();
}
$('btnSetTc').addEventListener('click', openSetTc);
$('btnTod').addEventListener('click', () => { syncTimeOfDay(); status('Synchronizované na systémový čas dňa.'); });
$('btnZero').addEventListener('click', () => { setTcNow(0); status('Timecode beží od 00:00:00:00.'); });
$('setTcOk').addEventListener('click', applySetTc);
$('setTcCancel').addEventListener('click', closeSetTc);
$('setTcInput').addEventListener('input', (e) => e.target.classList.toggle('bad', parseTc(e.target.value) === null));
$('modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeSetTc(); });
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
  offsetMs += Number(b.dataset.nudge) * 1000; saveOffset();
}));
document.querySelectorAll('[data-nudge-f]').forEach((b) => b.addEventListener('click', () => {
  offsetMs += Number(b.dataset.nudgeF) * FRAME_MS; saveOffset();
}));

// aktualizácia v stavovom riadku: ponuka (s odpočtom pri automatických aktualizáciách), Čo je nové, reštart
let updTick = null;
const newsBtn = (u) => (u.log ? [{ label: 'Čo je nové', fn: () => showNews(u) }] : []);
function showOffer(a) {
  clearInterval(updTick);
  if (!a) { stActions('avail', null); return; }
  const draw = () => {
    const left = a.until ? Math.max(0, Math.round((a.until - Date.now()) / 1000)) : 0;
    const note = document.querySelector('#stAct .st-in'); if (note && a.until) note.textContent = `aktualizuje sa o ${left} s`;
  };
  stActions('avail', [...newsBtn(a),
    { label: a.canInstall ? 'Aktualizovať teraz' : 'Stiahnuť novú verziu', primary: true, fn: () => window.api.updateInstall() },
    { label: 'Neskôr', fn: () => window.api.updateLater() }
  ], { text: 'Dostupná nová verzia ' + a.version, sub: a.until ? ' ' : '' });
  if (a.until) { draw(); updTick = setInterval(draw, 1000); }
}
function showReady(r) {
  clearInterval(updTick); stActions('avail', null);
  stActions('ready', [...newsBtn(r), { label: 'Reštartovať teraz', primary: true, fn: () => window.api.updateRestart() }, ...(r.auto ? [{ label: 'Neskôr', fn: () => window.api.updateLater() }] : [])],
    { text: 'Verzia ' + r.version + ' je pripravená', sub: r.auto ? 'reštartuje sa, keď nebudete pracovať' : '' });
}
function showNews(u) {
  const box = $('newsBody'); box.textContent = '';
  for (const line of String(u.log || '').split('\n')) {
    const t = line.trim(); if (!t) continue;
    const el = document.createElement(/^\d+\.\d+\.\d+$/.test(t) ? 'h4' : 'p'); el.textContent = t; box.append(el);
  }
  $('newsVer').textContent = u.version; $('newsModal').classList.remove('hidden');
}
$('newsClose').addEventListener('click', () => $('newsModal').classList.add('hidden'));
// pri práci sa appka sama nereštartuje
window.__busy = () => !!((typeof ltc !== 'undefined' && ltc.running) || aiS.running || (typeof cam !== 'undefined' && cam.stream) || (window.__pl && window.__pl.on));

window.api.onMenu((cmd) => {
  if (cmd && typeof cmd === 'object') {
    if (cmd.status) status(cmd.status);
    if (cmd.libFromPhone) showLibFromPhone(cmd.libFromPhone);
    if (cmd.prog) window.stProgress(cmd.prog.key || 'x', cmd.prog.text, cmd.prog.pct);
    if ('avail' in cmd) showOffer(cmd.avail);
    if (cmd.ready) showReady(cmd.ready);
    return;
  }
  if (typeof cmd === 'string' && /^(day|seq|lib):/.test(cmd)) { if (lib) runExport(cmd); else showWelcome(); return; }
  if (cmd === 'undo') { if (isTyping()) document.execCommand('undo'); else undoDelete(); return; }
  if (cmd === 'redo') { if (isTyping()) document.execCommand('redo'); return; }
  if ((modalOpen() || formOpen() || !$('setModal').classList.contains('hidden')) && cmd !== 'setTc') return;
  ({
    newLibrary: createLibrary, importTxt: () => importTxt(), editQuick: () => openSettings('quick'), slateSettings: () => openSettings('slate'), settings: () => openSettings(), newSeq: () => newSequence(), new: () => newDay(), open: openLibrary, importOld: openLibrary, rename: editNames, save: () => save(),
    export: exportTxt, exportAvid, exportPremiere, exportResolve, log: () => logTc(), setTc: openSetTc,
    phone: openPhone,
    ai: () => window.api.openTranscriptWindow(),
    ltc: openLtc,
    tod: () => { syncTimeOfDay(); status('Synchronizované na systémový čas dňa.'); }
  }[cmd] || (() => {}))();
});

// ---------- iPhone companion ----------
function newUid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }
let pushTimer = null;
function pushState(now) {
  if (!window.api || !window.api.pushState) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    window.api.pushState({
      offsetMs, labels: labels.slice(),
      project: lib ? lib.name : '', sequence: sequenceName(), day: shootDay(), date: dayDate(), filePath: filePath || null,
      scene: (window.rdCurrentScene && window.rdCurrentScene()) || '', sceneTitle: (window.rdSceneTitle && window.rdSceneTitle()) || '',
      projectId: lib && curDayId ? lib.id + ':' + curDayId : '', seqId: curSeqId || '', tree: libraryTree(), fps: RATE_ID,
      entries: entries.map(({ uid, tc, label, note, src, by, flag, crew }) => ({ uid, tc, label: label || '', note: note || '', src: src || 'mac', by: by || '', ...(flag ? { flag: true } : {}), ...(crew ? { crew } : {}) }))
    });
  }, now ? 0 : 80);
}

const earlyUpdates = new Map();   // updates that arrived before their entry (possible over the internet relay)
const deletedUids = new Set();     // deleted on the phone – ignore late/duplicate deliveries
function applyRemoteOps(ops) {
  if (!lib) return;
  let changed = false, lastNew = null, delMsg = null;
  for (const op of ops) {
    if (!op || typeof op.uid !== 'string') continue;
    const existing = entries.find((x) => x.uid === op.uid);
    if (op.type === 'delete') {
      deletedUids.add(op.uid);
      if (existing) { rememberDeleted(existing, true); entries = entries.filter((x) => x.uid !== op.uid); changed = true; delMsg = `📱 Z iPhonu vymazané: ${existing.tc}` + (existing.note ? ` – ${existing.note}` : ''); }
      continue;
    }
    if (deletedUids.has(op.uid)) continue;
    if (op.type === 'log') {
      if (existing) {                       // re-sent after a lost reply – just merge text
        if (typeof op.note === 'string' && op.note && op.note !== existing.note) { existing.note = op.note; changed = true; }
        continue;
      }
      // while the video player drives the timecode, the phone cannot know it → use the player position now
      const f = pl.on ? currentFrames() : parseTc(op.tc);
      if (f === null) continue;
      const e = { id: nextId++, uid: op.uid, src: 'phone', by: op.by || '', tc: framesToTc(f), label: op.label || '', note: op.note || '', ...(op.flag ? { flag: true } : {}) };
      const sc = window.rdCurrentScene && window.rdCurrentScene(); if (sc) e.scene = sc;
      { const cr = window.rdCurrentCrew && window.rdCurrentCrew(); if (cr) e.crew = cr; }
      // keep table in timecode order around the insertion point (offline notes may arrive late)
      let idx = entries.length;
      while (idx > 0 && (parseTc(entries[idx - 1].tc) ?? 0) > f) idx--;
      const early = earlyUpdates.get(op.uid);
      if (early) {
        if (typeof early.note === 'string') e.note = early.note;
        if (typeof early.label === 'string') e.label = early.label;
        if (typeof early.flag === 'boolean') { if (early.flag) e.flag = true; else delete e.flag; }
        if (typeof early.tc === 'string' && parseTc(early.tc) !== null) e.tc = framesToTc(parseTc(early.tc));
        earlyUpdates.delete(op.uid);
      }
      entries.splice(idx, 0, e);
      lastNew = e; changed = true;
    } else if (op.type === 'update' && !existing) {
      earlyUpdates.set(op.uid, op);
    } else if (op.type === 'update' && existing) {
      if (typeof op.note === 'string') existing.note = op.note;
      if (typeof op.label === 'string') existing.label = op.label;
      if (typeof op.flag === 'boolean') { if (op.flag) existing.flag = true; else delete existing.flag; existing.m = Date.now(); }
      if (typeof op.tc === 'string' && parseTc(op.tc) !== null) existing.tc = framesToTc(parseTc(op.tc)); if (existing.tc !== undefined) { sortByTc(); }
      changed = true;
    }
  }
  if (!changed) return;
  dirty = true; setDirty(true);
  render(lastNew ? lastNew.id : undefined);
  if (lastNew) status(`📱 ${lastNew.by || 'Z iPhonu'}: ${lastNew.tc}` + (lastNew.label ? ` · ${lastNew.label}` : '') + (lastNew.note ? ` – ${lastNew.note}` : ''));
  else status(delMsg || '📱 Úprava z iPhonu');
}

// a 6-digit code instead of the QR code (also from another network); valid 10 minutes
let pairTimer = null;
$('pairCodeBtn').addEventListener('click', async () => {
  const r = await window.api.pairCode();
  $('pairCode').textContent = r.code.slice(0, 3) + ' ' + r.code.slice(3);
  clearInterval(pairTimer);
  const tick = () => {
    const s = Math.max(0, Math.round((r.until - Date.now()) / 1000));
    $('pairLeft').textContent = s ? `platí ešte ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : 'kód vypršal';
    if (!s) { clearInterval(pairTimer); $('pairCode').textContent = ''; }
  };
  tick(); pairTimer = setInterval(tick, 1000);
});
if (window.api.onPairDone) window.api.onPairDone((n) => {
  clearInterval(pairTimer); $('pairCode').textContent = ''; $('pairLeft').textContent = `✓ ${n} je pripojený`;
  status(`📱 ${n} sa pripojil kódom`);
});
async function openPhone() {
  $('phoneModal').classList.remove('hidden');
  const box = $('phoneBody');
  box.innerHTML = '<p>Načítavam…</p>';
  const info = await window.api.phoneInfo();
  if (!info || !info.ok) {
    box.innerHTML = '<p class="warn">Server pre iPhone sa nepodarilo spustiť. Skúste aplikáciu reštartovať.</p>';
    return;
  }
  if (!info.urls.length) {
    box.innerHTML = '<p class="warn">Mac nie je pripojený k žiadnej sieti. Pripojte ho k Wi‑Fi (alebo k osobnému hotspotu iPhonu) a otvorte toto okno znova.</p>';
    return;
  }
  box.innerHTML = '';
  const sel = document.createElement('div'); sel.className = 'phone-nets';
  const img = document.createElement('img'); img.className = 'qr';
  const link = document.createElement('div'); link.className = 'phone-url';
  const show = (u) => {
    img.src = u.qr; link.textContent = u.url;
    sel.querySelectorAll('button').forEach((b) => b.classList.toggle('primary', b.dataset.addr === u.address));
  };
  if (info.urls.length > 1) {
    info.urls.forEach((u) => {
      const b = document.createElement('button'); b.dataset.addr = u.address;
      b.textContent = `${u.name === 'en0' ? 'Wi‑Fi' : u.name} · ${u.address}`;
      b.addEventListener('click', () => show(u));
      sel.appendChild(b);
    });
  }
  const net = document.createElement('div'); net.className = 'phone-status';
  net.id = 'phoneRelayLine';
  box.append(img, link);
  if (info.urls.length > 1) box.append(sel);
  box.append(net);
  show(info.urls[0]);
  setRelayStatus(info.relay);
}
let relayState = 'offline';
function setRelayStatus(s) {
  relayState = s || 'offline';
  const txt = relayState === 'online' ? '🌐 Internet: pripojené – iPhone môže posielať poznámky odkiaľkoľvek'
    : relayState === 'connecting' ? '🌐 Internet: pripájam…'
    : '🌐 Internet: nedostupné – poznámky prídu cez Wi‑Fi alebo po obnovení internetu';
  const line = document.getElementById('phoneRelayLine');
  if (line) { line.textContent = txt; line.className = 'phone-status ' + relayState; }
  const ind = $('netState');
  if (ind) { ind.innerHTML = ico('globe') + (relayState === 'online' ? '' : '✕'); ind.title = txt; ind.className = relayState; }
}
function closePhone() { $('phoneModal').classList.add('hidden'); }
function setPhoneCount(n) {
  const el = $('phoneCount');
  el.innerHTML = n ? ico('phone') + (n === 1 ? 'iPhone pripojený' : n + ' zariadenia pripojené') : '';
  $('btnPhone').classList.toggle('connected', n > 0);
}

if (window.api && window.api.onRemoteOps) {
  window.api.onRemoteOps(applyRemoteOps);
  window.api.onPhoneClients(setPhoneCount);
  if (window.api.onRelayStatus) {
    window.api.onRelayStatus(setRelayStatus);
    window.api.relayStatus().then(setRelayStatus).catch(() => {});
  }
}
$('btnPhone').addEventListener('click', openPhone);
$('phoneClose').addEventListener('click', closePhone);
$('phoneModal').addEventListener('mousedown', (e) => { if (e.target.id === 'phoneModal') closePhone(); });

// ---------- Tentacle / LTC input ----------
const ltc = { ctx: null, node: null, stream: null, running: false, locked: false, lastFrameAt: 0, lastLockAt: 0,
  prevF: null, prevT: 0, good: 0, offsets: [], warned: false };
const ltcPrefs = (() => { try { return JSON.parse(localStorage.getItem('ltcPrefs') || '{}'); } catch (_) { return {}; } })();
function saveLtcPrefs() { try { localStorage.setItem('ltcPrefs', JSON.stringify(ltcPrefs)); } catch (_) {} }

function setLtcState(text, cls) {
  $('ltcState').textContent = text;
  $('ltcDot').className = 'dot ' + (cls || '');
  $('btnLtc').classList.toggle('locked', cls === 'locked');
  updateSyncLabel();
}

async function listInputs() {
  const sel = $('ltcDevice');
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch (_) {}
  sel.innerHTML = '';
  devs.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId; o.textContent = d.label || `Vstup ${i + 1}`;
    if (d.deviceId === ltcPrefs.deviceId) o.selected = true;
    sel.appendChild(o);
  });
  if (!devs.length) { const o = document.createElement('option'); o.textContent = 'Žiadny zvukový vstup'; sel.appendChild(o); }
}

async function startLtc() {
  stopLtc();
  if (window.api && window.api.micAccess && !(await window.api.micAccess())) {
    setLtcState('macOS nepovolil prístup k zvukovému vstupu – Systémové nastavenia → Súkromie → Mikrofón → Timecode Logger', 'err');
    return false;
  }
  try {
    const deviceId = ltcPrefs.deviceId;
    ltc.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } });
  } catch (err) {
    try {   // remembered device gone → default input
      ltc.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e2) { setLtcState('Zvukový vstup sa nepodarilo otvoriť: ' + e2.message, 'err'); return false; }
  }
  await listInputs();
  ltc.ctx = new AudioContext({ latencyHint: 'interactive' });
  await ltc.ctx.audioWorklet.addModule('ltc-worklet.js');
  const src = ltc.ctx.createMediaStreamSource(ltc.stream);
  ltc.node = new AudioWorkletNode(ltc.ctx, 'ltc-decoder', { numberOfInputs: 1, numberOfOutputs: 0 });
  ltc.node.port.onmessage = (ev) => onLtcMessage(ev.data);
  src.connect(ltc.node);
  ltc.running = true; ltc.good = 0; ltc.prevF = null; ltc.offsets = [];
  $('ltcToggle').textContent = 'Zastaviť čítanie';
  setLtcState('čakám na signál z Tentacle…', 'wait');
  return true;
}
function stopLtc() {
  if (ltc.stream) ltc.stream.getTracks().forEach((t) => t.stop());
  if (ltc.ctx) ltc.ctx.close().catch(() => {});
  ltc.stream = ltc.ctx = ltc.node = null;
  ltc.running = false; ltc.locked = false;
  $('ltcToggle').textContent = 'Spustiť čítanie';
  $('ltcMeter').style.width = '0%';
  setLtcState('vypnuté', '');
}

function onLtcMessage(m) {
  if (m.type === 'level') {
    const db = 20 * Math.log10(Math.max(m.peak, 1e-6));
    $('ltcMeter').style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
    $('ltcMeter').className = m.peak > 0.95 ? 'clip' : (m.peak < 0.01 ? 'low' : '');
    return;
  }
  if (m.type !== 'frame' || !ltc.ctx) return;
  if (m.f >= FPS || !!m.drop !== !!DROP) {
    if (!ltc.warned) setLtcState(`Tentacle vysiela inú snímkovú frekvenciu – v Tentacle Setup nastavte ${RATE.label} (alebo ju zmeňte v Nastaveniach)`, 'err');
    ltc.warned = true; return;
  }
  ltc.warned = false;
  const f = tcPartsToFrames(m.h, m.m, m.s, m.f);
  // audio-clock time of the frame end → wall clock
  const ts = ltc.ctx.getOutputTimestamp();
  const perfAt = ts.performanceTime + (m.time - ts.contextTime) * 1000;
  const epochAt = performance.timeOrigin + perfAt;
  const d = new Date(epochAt);
  const msMid = ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
  // at epochAt the NEXT frame starts
  let off = (f + 1) * FRAME_MS - msMid;
  const day = 86400000;
  off = ((off % day) + day) % day; if (off > day / 2) off -= day;

  const continuous = ltc.prevF !== null && (f === ltc.prevF + 1 || (ltc.prevF === DAY_FRAMES - 1 && f === 0)) && epochAt - ltc.prevT < 80;
  ltc.good = continuous ? ltc.good + 1 : 1;
  ltc.prevF = f; ltc.prevT = epochAt; ltc.lastFrameAt = Date.now();
  $('ltcTc').textContent = framesToTc(f);
  ltc.offsets.push(off); if (ltc.offsets.length > 25) ltc.offsets.shift();
  if (ltc.good >= 5) {
    const sorted = ltc.offsets.slice().sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1];
    if (Math.abs(med - offsetMs) > 12) { offsetMs = med; saveOffset(); }   // re-jam only on real drift (< ⅓ frame otherwise)
    if (!ltc.locked) { ltc.locked = true; LOG('info', 'ltc', 'zamknuté na LTC'); status('🔒 Timecode synchronizovaný z Tentacle: ' + framesToTc(f + 1)); }
    ltc.lastLockAt = Date.now();
    setLtcState(`🔒 synchronizované – prijímam LTC ${RATE.label}`, 'locked');
  } else if (!ltc.locked) {
    setLtcState('prijímam LTC, overujem…', 'wait');
  }
}
setInterval(() => {
  if (ltc.running && ltc.locked && Date.now() - ltc.lastFrameAt > 1000) {
    ltc.locked = false;
    LOG('warn', 'ltc', 'LTC signál stratený');
    setLtcState('signál stratený – timecode beží ďalej sám (freerun)', 'lost');
    status('Tentacle odpojený – freerun od poslednej synchronizácie');
  }
}, 300);

function openLtc() { $('ltcModal').classList.remove('hidden'); listInputs(); }
function closeLtc() { $('ltcModal').classList.add('hidden'); }
$('btnLtc').addEventListener('click', openLtc);
$('ltcClose').addEventListener('click', closeLtc);
$('ltcModal').addEventListener('mousedown', (e) => { if (e.target.id === 'ltcModal') closeLtc(); });
$('ltcToggle').addEventListener('click', () => { if (ltc.running) { stopLtc(); } else { startLtc(); } });
$('ltcDevice').addEventListener('change', (e) => { ltcPrefs.deviceId = e.target.value; saveLtcPrefs(); if (ltc.running) startLtc(); });
$('ltcAuto').checked = !!ltcPrefs.auto;
$('ltcAuto').addEventListener('change', (e) => { ltcPrefs.auto = e.target.checked; saveLtcPrefs(); });
if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => { if (!$('ltcModal').classList.contains('hidden')) listInputs(); });
if (ltcPrefs.auto) setTimeout(() => startLtc(), 600);

// ---------- AI: speech-to-text of the programme mix + suggested log entries ----------
const IS_WIN = /Windows/.test(navigator.userAgent);
const DEF_ENGINE = IS_WIN ? 'groq' : 'apple';   // Apple prepis je len na Macu
const aiPrefs = (() => { try { return JSON.parse(localStorage.getItem('aiPrefs') || '{}'); } catch (_) { return {}; } })();
// 1.13: the free Apple engine replaces the slow offline one as the default (once; the user can switch back in ⚙)
if (!aiPrefs.appleDefault || (IS_WIN && aiPrefs.engine === 'apple')) {
  if (!aiPrefs.engine || aiPrefs.engine === 'local' || (IS_WIN && aiPrefs.engine === 'apple')) aiPrefs.engine = DEF_ENGINE;
  aiPrefs.appleDefault = true;
}
// 1.14: the built-in microphone with sentences written straight into the log (once; changeable in Nastavenia)
if (!aiPrefs.autoLogOff) { aiPrefs.autoLog = ''; aiPrefs.autoLogOff = true; try { localStorage.setItem('aiPrefs', JSON.stringify(aiPrefs)); } catch (_) {} }
if (!aiPrefs.micDefault) {
  if (!aiPrefs.source || aiPrefs.source === 'input') aiPrefs.source = 'mic';
  aiPrefs.micDefault = true;
  try { localStorage.setItem('aiPrefs', JSON.stringify(aiPrefs)); } catch (_) {}
}
// jazyk, ktorý má živý prepis počúvať (predvolene slovenčina)
const speechAuto = () => aiPrefs.speechLang === 'auto';
const speechLocale = () => (/^[a-z]{2}-[A-Z]{2}$/.test(aiPrefs.speechLang || '') ? aiPrefs.speechLang : 'sk-SK');   // Apple nevie rozpoznať jazyk sám → pri „automaticky“ slovenčina
function initSpeechLang() {
  const sel = $('aiLang'); if (!sel) return;
  sel.value = speechAuto() ? 'auto' : speechLocale();
  sel.addEventListener('change', () => {
    aiPrefs.speechLang = sel.value; saveAiPrefs();
    status(`Jazyk živého prepisu: ${sel.options[sel.selectedIndex].text}` + (speechAuto() && (aiS.engine || aiPrefs.engine || DEF_ENGINE) === 'apple' ? ' – Apple prepis jazyk nerozpozná, používa slovenčinu (automatika funguje pri Groq, OpenAI a offline)' : ''));
    if (aiS.running && aiS.engine === 'apple') window.api.applePrepare(speechLocale()).then((r) => { if (!r.ok) setAiState(r.error, 'err'); });
  });
}
initSpeechLang();
function saveAiPrefs() { try { localStorage.setItem('aiPrefs', JSON.stringify(aiPrefs)); } catch (_) {} }
let transcript = [];    // { id, f, tc, text, isNew, logged }
let suggestions = [];   // { id, f, tc, kind, note, state: 'new'|'accepted'|'dismissed' }
let aiNextId = 1;
const aiS = { ctx: null, node: null, stream: null, running: false, chunk: [], chunkStart: 0, chunkLen: 0,
  speech: 0, silence: 0, noise: 0.01, queue: [], busy: 0, suggestBusy: false, lastSuggestAt: 0, newLines: 0, lastErr: '' };

function framesAtEpoch(epoch) {
  const d = new Date(epoch);
  const ms = ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
  const f = Math.floor((ms + offsetMs) / FRAME_MS);
  return ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
}
function setAiState(text, cls) {
  $('aiState').textContent = text; $('aiState').title = text;
  $('aiDot').className = 'dot ' + (cls || '');
  if ($('colSugList')) setTimeout(renderColSug, 0);
  if (cls === 'err' && text !== aiS.stateText) LOG('warn', 'prepis', text);
  aiS.stateText = text; aiS.stateCls = cls || '';
  twPush();
  setIcoText($('aiStartStop'), aiS.running ? 'stop' : 'play', aiS.running ? 'Zastaviť' : 'Spustiť');
  $('aiStartStop').classList.toggle('primary', !aiS.running);
  $('aiToggle').textContent = aiS.running ? 'Zastaviť počúvanie' : 'Spustiť počúvanie';
}

async function aiListInputs() {
  const sel = $('aiDevice');
  let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch (_) {}
  sel.innerHTML = '';
  devs.forEach((d, i) => {
    const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `Vstup ${i + 1}`;
    if (d.deviceId === aiPrefs.deviceId) o.selected = true; sel.appendChild(o);
  });
  if (!devs.length) { const o = document.createElement('option'); o.textContent = 'Žiadny zvukový vstup'; sel.appendChild(o); }
}

let aiKeyState = { openai: false, anthropic: false, usage: '' };
let aiLocal = null;
if (window.api && window.api.onLocalProgress) window.api.onLocalProgress((p) => {
  window.stProgress('model', p.starting ? 'Spúšťam offline prepis…' : `Sťahujem model prepisu… ${p.pct} %`, p.starting || p.pct >= 100 ? -1 : p.pct);
  setAiState(p.starting ? 'Spúšťam offline prepis (načítavam model)…' : `Sťahujem model prepisu (jednorazovo, ${p.model === 'small' ? '190' : '60'} MB)… ${p.pct} %`, 'wait');
});
async function aiRefreshStatus() {
  const st = window.api.aiStatus ? await window.api.aiStatus() : null;
  if (!st) return null;
  aiKeyState = { openai: st.hasOpenAI, groq: st.hasGroq, anthropic: st.hasAnthropic, keyErr: !!st.keyErr, usage: '' };
  if ($('colSugList')) setTimeout(renderColSug, 0);
  if (window.api.localStatus) aiLocal = await window.api.localStatus();
  $('aiKeyOpenAIState').textContent = st.hasOpenAI ? 'uložený ✓' : '';
  $('aiKeyAnthropicState').textContent = st.hasAnthropic ? 'uložený ✓' : '';
  const u = st.usage;
  $('aiUsage').textContent = u ? ` Táto relácia: prepis ${Math.round(u.audioSeconds / 60)} min, návrhy ${u.claudeCalls}× (${Math.round((u.inTokens + u.outTokens) / 1000)} tis. tokenov).` : '';
  aiKeyState.usage = $('aiUsage').textContent.trim();
  return st;
}

if (IS_WIN) document.querySelectorAll('#setEngine option[value=apple],#setEngine option[value=local]').forEach((o) => o.remove());
async function aiStart() {
  aiStop(true);
  const st = await aiRefreshStatus();
  let engine = aiPrefs.engine || DEF_ENGINE;
  // a missing key never blocks the live transcript: fall back to the free Apple engine for this run
  if ((engine === 'groq' && (!st || !st.hasGroq)) || (engine === 'openai' && (!st || !st.hasOpenAI))) {
    const who = engine === 'groq' ? 'Groq' : 'OpenAI';
    engine = IS_WIN ? 'groq' : 'apple';
    status(`Chýba ${who} kľúč (po aktualizácii ho zadajte znova v ⚙) – zatiaľ prepisujem zadarmo cez Apple.`);
    LOG('warn', 'prepis', `chýba ${who} kľúč – prepis cez Apple`);
  }
  aiS.engine = engine;
  if (engine === 'apple') {
    setAiState('Pripravujem prepis od Apple… (prvýkrát sa macOS opýta na povolenie)', 'wait');
    const r = await window.api.applePrepare(speechLocale());
    if (!r.ok) { setAiState(r.error, 'err'); return; }
  }
  if (engine === 'local') {
    const model = aiPrefs.model || 'base';
    setAiState('Pripravujem offline prepis…', 'wait');
    const r = await window.api.localPrepare(model);
    if (!r.ok) { setAiState(r.error, 'err'); return; }
  }
  LOG('info', 'prepis', `štart: zdroj=${aiPrefs.source || 'input'} prepis=${aiPrefs.engine || DEF_ENGINE} model=${aiPrefs.model || 'base'}` + (aiPrefs.source === 'inferno' ? ` dante=${aiPrefs.danteHost || '192.168.10.122'}:${aiPrefs.dantePort || 5100} kanál ${aiPrefs.danteChannel || 1}` : ''));
  aiS.sent = 0; aiS.done = 0; aiS.lastAudioAt = Date.now(); aiS.lastSpeechAt = Date.now(); aiS.startedAt = Date.now();
  if (aiPrefs.source === 'inferno') {
    const host = aiPrefs.danteHost || '192.168.10.122', port = Number(aiPrefs.dantePort) || 5100;
    aiS.running = true; aiS.chunk = []; aiS.chunkLen = 0; aiS.speech = 0; aiS.silence = 0; aiS.noise = 0.01;
    await window.api.danteStart({ host, port, channel: Number(aiPrefs.danteChannel) || 1 });
    setAiState(`Počúvam Dante (Inferno ${host}), kanál ${aiPrefs.danteChannel || 1}`, 'locked');
    return;
  }
  if (aiPrefs.source === 'aes67') {
    const s = aiPrefs.aes;
    if (!s || !s.group) { setAiState('Vyberte Dante/AES67 stream v ⚙', 'err'); return; }
    aiS.running = true; aiS.chunk = []; aiS.chunkLen = 0; aiS.speech = 0; aiS.silence = 0; aiS.noise = 0.01;
    await window.api.aes67Start({ ...s, channel: Number(aiPrefs.aesChannel) || 1 });
    setAiState(`Počúvam Dante/AES67 – ${s.name || s.group}, kanál ${aiPrefs.aesChannel || 1}`, 'locked');
      return;
  }
  if (window.api.micAccess && !(await window.api.micAccess())) { setAiState('macOS nepovolil prístup k zvukovému vstupu', 'err'); return; }
  try {
    aiS.stream = await navigator.mediaDevices.getUserMedia({ audio: {
      deviceId: aiPrefs.source === 'mic' ? ((await builtInMicId()) ? { exact: await builtInMicId() } : undefined) : (aiPrefs.deviceId ? { exact: aiPrefs.deviceId } : undefined),
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } });
  } catch (_) {
    try { aiS.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
    catch (e2) { setAiState('Zvukový vstup sa nedá otvoriť: ' + e2.message, 'err'); return; }
  }
  aiListInputs();
  aiS.ctx = new AudioContext({ latencyHint: 'interactive' });
  await aiS.ctx.audioWorklet.addModule('capture-worklet.js');
  aiS.node = new AudioWorkletNode(aiS.ctx, 'tc-capture', { numberOfInputs: 1, numberOfOutputs: 0, processorOptions: { channel: aiPrefs.channel || 'mix' } });
  aiS.node.port.onmessage = (ev) => aiOnBlock(ev.data);
  aiS.ctx.createMediaStreamSource(aiS.stream).connect(aiS.node);
  aiS.running = true; aiS.chunk = []; aiS.chunkLen = 0; aiS.speech = 0; aiS.silence = 0;
  setAiState(st.canSuggest ? 'Počúvam… (prepis + návrhy)' : 'Počúvam… (len prepis – na návrhy zadajte bezplatný Groq kľúč v ⚙)', 'locked');
}
function aiStop(silent) {
  if (aiS.running && !silent) LOG('info', 'prepis', `stop: odoslané ${aiS.sent || 0}, prepísané ${aiS.done || 0}, viet ${transcript.length}`);
  if (aiS.running && aiS.chunkLen) aiCut();           // send what was said last
  if (window.api.aes67Stop) window.api.aes67Stop();
  if (window.api.danteStop) window.api.danteStop();
  if (!silent && window.api.localStop) window.api.localStop();
  if (aiS.stream) aiS.stream.getTracks().forEach((t) => t.stop());
  if (aiS.ctx) aiS.ctx.close().catch(() => {});
  aiS.stream = aiS.ctx = aiS.node = null; aiS.running = false;
  $('aiMeter').style.width = '0%';
  $('colMeter').style.width = '0%'; $('colDb').textContent = 'vypnuté'; $('colDb').classList.remove('low');
  if (!silent) setAiState('AI zastavené', '');
}

// cut the stream into ~6–20 s chunks at pauses in speech
function aiOnBlock(m) {
  if (!aiS.running) return;
  const db = 20 * Math.log10(Math.max(m.rms * 1.414, 1e-6));
  const lvl = Math.max(0, Math.min(100, (db + 60) / 60 * 100));
  $('aiMeter').style.width = lvl + '%';
  if (!aiS.colAt || Date.now() - aiS.colAt > 60) {        // level meter in the transcript column
    aiS.colAt = Date.now();
    $('colMeter').style.width = lvl + '%';
    $('colMeter').style.background = db > -3 ? '#ff453a' : db > -12 ? '#ffd60a' : '#30d158';
    $('colDb').textContent = db <= -59 ? 'ticho' : Math.round(db) + ' dB';
    $('colDb').classList.toggle('low', db < -45);
  }
  if (window.api.twState && (!aiS.lvlAt || Date.now() - aiS.lvlAt > 200)) { aiS.lvlAt = Date.now(); window.api.twState({ levelOnly: true, level: lvl }); }
  if (!aiS.chunkLen) {
    if (typeof m.epoch === 'number') aiS.chunkStart = m.epoch;
    else if (aiS.ctx) { const ts = aiS.ctx.getOutputTimestamp(); aiS.chunkStart = performance.timeOrigin + ts.performanceTime + (m.time - ts.contextTime) * 1000; }
    else aiS.chunkStart = Date.now();
  }
  if (m.rms > 0.0008) aiS.lastAudioAt = Date.now();
  aiS.chunk.push(m.samples); aiS.chunkLen += m.samples.length;
  aiS.noise = m.rms < aiS.noise ? aiS.noise * 0.9 + m.rms * 0.1 : aiS.noise * 0.999 + m.rms * 0.001;
  const speaking = m.rms > Math.max(0.0025, aiS.noise * 3);   // low floor: mic-level jack / quiet desk feeds
  if (speaking) { aiS.speech += 100; aiS.silence = 0; aiS.lastSpeechAt = Date.now(); } else aiS.silence += 100;
  const dur = aiS.chunkLen / 16;   // ms
  const groq = (aiS.engine || aiPrefs.engine || DEF_ENGINE) !== 'local';   // per-request limits → longer chunks
  if ((dur >= (groq ? 8000 : 4000) && aiS.silence >= 300) || dur >= (groq ? 15000 : 12000)) aiCut();
  else if (!aiS.speech && dur >= 3000) { aiS.chunk = []; aiS.chunkLen = 0; }   // drop leading silence
}
function aiCut() {
  const parts = aiS.chunk, len = aiS.chunkLen, startEpoch = aiS.chunkStart, speech = aiS.speech;
  aiS.chunk = []; aiS.chunkLen = 0; aiS.speech = 0; aiS.silence = 0;
  if (speech < 600) return;                            // nothing said – avoid hallucinated text
  const pcm = new Float32Array(len); let o = 0;
  for (const p of parts) { pcm.set(p, o); o += p.length; }
  aiS.queue.push({ wav: encodeWav16k(pcm), startF: framesAtEpoch(startEpoch), tries: 0 });
  aiPump();
}
function encodeWav16k(pcm) {
  const buf = new ArrayBuffer(44 + pcm.length * 2), v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, pcm[i])) * 32767, true);
  return buf;
}
async function aiPump() {
  while (aiS.queue.length && aiS.busy < 2) {
    const job = aiS.queue.shift(); aiS.busy++; aiS.sent = (aiS.sent || 0) + 1; aiShowCounts();
    const prompt = [projectName(), sequenceName(), ...transcript.slice(-4).map((t) => t.text)].filter(Boolean).join(' ');
    window.api.aiTranscribe({ wav: job.wav, prompt, language: speechAuto() && (aiS.engine || aiPrefs.engine) !== 'apple' ? 'auto' : speechLocale().slice(0, 2), locale: speechLocale(), engine: aiS.engine || aiPrefs.engine || DEF_ENGINE }).then((r) => {
      if (r && r.rtf) aiS.rtf = r.rtf;
      aiS.busy--;
      if (!r.ok) {
        aiS.lastErr = r.error; setAiState(r.error, 'err'); setTimeout(() => { aiS.lastErr = ''; }, 15000);
        if (r.retry && job.tries < 3) { job.tries++; setTimeout(() => { aiS.queue.unshift(job); aiPump(); }, 5000 * job.tries); }
      } else {
        aiS.done = (aiS.done || 0) + 1;
        if (aiS.done % 25 === 1) LOG('info', 'prepis', `prepísané úseky: ${aiS.done}, rýchlosť ${r.rtf ? r.rtf.toFixed(2) + '× real-time' : '-'}`);
        aiAddTranscript(job.startF, r.segments);
        aiShowCounts();
      }
      aiPump();
    });
  }
}
// the Mac's own microphone (not a USB / Bluetooth / jack input)
async function builtInMicId() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
    const d = devs.find((x) => /built-?in|intern|vstavan|macbook.*(mic|mikro)/i.test(x.label));
    return d ? d.deviceId : null;
  } catch (_) { return null; }
}
function aiAddTranscript(startF, segs) {
  let logged = 0, lastE = null;
  for (const s of segs) {
    const f = startF + Math.round(s.start * FPS);
    const t = { id: aiNextId++, f, tc: framesToTc(f), text: s.text, isNew: true };
    transcript.push(t);
    aiS.newLines++;
    if (aiPrefs.autoLog === '1' && lib) {           // write what the microphone hears straight into the log
      const e = { id: nextId++, uid: newUid(), src: 'ai', tc: t.tc, label: '', note: trTag(s.text) };
      insertEntry(e); t.logged = true; lastE = e; logged++;
    }
  }
  if (logged) { render(lastE.id); status(`🎙 Zapísané z prepisu: ${lastE.tc} – ${lastE.note}`); }
  transcript.sort((a, b) => a.f - b.f);
  if (transcript.length > 5000) transcript = transcript.slice(-5000);
  if (segs.length) { setDirty(true); renderTranscript(); }
}

// ask Claude for suggestions every ~45 s of new speech
setInterval(async () => {
  if (aiS.suggestBusy || !aiS.newLines) return;
  // how often: Veľa = every ~15 s or 3 new sentences, Stredne = 25 s / 5, Málo = 45 s / 10
  const amt = aiPrefs.sugAmount || 'high';
  const [waitMs, lines] = { low: [45000, 10], mid: [25000, 5], high: [15000, 3] }[amt] || [15000, 3];
  if (Date.now() - aiS.lastSuggestAt < waitMs && aiS.newLines < lines) return;
  const st = await window.api.aiStatus(); if (!st || !st.canSuggest) return;
  aiS.suggestBusy = true; aiS.lastSuggestAt = Date.now(); aiS.newLines = 0;
  const last = transcript.length ? transcript[transcript.length - 1].f : 0;
  const win = transcript.filter((t) => t.f >= last - 5 * 60 * FPS);
  const fromF = win.length ? win[0].f : 0;
  const already = [
    ...entries.filter((e) => (parseTc(e.tc) ?? 0) >= fromF && e.note).map((e) => ({ tc: e.tc, note: e.note })),
    ...suggestions.filter((s) => s.f >= fromF).map((s) => ({ tc: s.tc, note: s.note }))
  ];
  const r = await window.api.aiSuggest({
    transcript: win.map((t) => ({ tc: t.tc, text: t.text, isNew: t.isNew })), already,
    context: { project: projectName(), sequence: sequenceName(), day: shootDay(), labels },
    focus: aiPrefs.focus || '', amount: aiPrefs.sugAmount || 'high'
  });
  win.forEach((t) => { t.isNew = false; });
  aiS.suggestBusy = false;
  if (!r.ok) { setAiState(r.error, 'err'); if (r.retry) aiS.newLines = Math.max(aiS.newLines, 1); return; }
  let added = 0;
  for (const s of r.suggestions) {
    const f = parseTc(s.tc); if (f === null) continue;
    if (suggestions.some((x) => Math.abs(x.f - f) < 3 * FPS && x.kind === s.kind)) continue;
    suggestions.push({ id: aiNextId++, f, tc: framesToTc(f), kind: s.kind, note: s.note.trim(), state: 'new' }); added++;
  }
  if (added) { setDirty(true); renderSuggestions(); status(`✨ AI navrhuje ${added} ${added === 1 ? 'zápis' : added < 5 ? 'zápisy' : 'zápisov'}`); }
  aiShowCounts();
}, 5000);

function aiShowCounts() {
  if (!aiS.running) return;
  const src = aiPrefs.source === 'aes67' ? 'Dante/AES67' : aiPrefs.source === 'inferno' ? 'Dante' : aiPrefs.source === 'mic' ? 'vstavaný mikrofón' : 'zvukový vstup';
  const eng = { apple: 'Apple', local: 'offline', groq: 'Groq', openai: 'OpenAI' }[aiS.engine || aiPrefs.engine || DEF_ENGINE] || 'Apple';
  const slow = (aiPrefs.engine || DEF_ENGINE) === 'local' && aiS.rtf && aiS.rtf > 0.9 && (aiS.sent - aiS.done) > 1 ? ' · ⚠ Mac nestíha – v ⚙ zvoľte prepis „Zadarmo – Apple“' : '';
  setAiState(`Počúvam (${src}, prepis ${eng}) · odoslané ${aiS.sent || 0} · prepísané ${aiS.done || 0} · viet ${transcript.length}${slow}`, slow ? 'wait' : 'locked');
}
// watchdog: tell the user why nothing appears
setInterval(async () => {
  if (!aiS.running) return;
  const now = Date.now();
  if (aiPrefs.source === 'inferno') {
    const st = await window.api.danteStats();
    if (!st || !st.connected) { setAiState(`Nie je spojenie s Dante prijímačom ${aiPrefs.danteHost || '192.168.10.122'} – skúšam znova…`, 'err'); return; }
    if (!st.receiving) { setAiState((st.last && st.last.msg) || 'Z Dante neprichádza zvuk – nasmerujte mix v Dante Controlleri', 'err'); return; }
  }
  if (aiPrefs.source === 'aes67') {
    const st = await window.api.aes67Stats();
    if (!st || !st.lastPacket || now - st.lastPacket > 3000) {
      setAiState('Z Dante/AES67 neprichádzajú žiadne dáta – je Mac v tej istej sieti (kábel/VLAN) a je stream zapnutý?', 'err'); return;
    }
  }
  if (now - aiS.lastAudioAt > 8000) { setAiState('Na vstupe nie je žiadny zvuk – skontrolujte zdroj a úroveň (⚙)', 'err'); return; }
  if (now - aiS.lastSpeechAt > 20000) { setAiState('Zvuk prichádza, ale nerozpoznávam reč – je signál príliš tichý alebo je to len hudba?', 'err'); return; }
  if (aiS.stateCls === 'err' && !aiS.lastErr) aiShowCounts();
}, 3000);

function insertEntry(e) {
  // live entries (slate, transcript / AI) belong to the scene being shot, like ZAPÍSAŤ TC; imports do not (no src)
  if (e.src && !e.scene) { const sc = window.rdCurrentScene && window.rdCurrentScene(); if (sc) e.scene = sc; }
  if (e.src && !e.crew) { const cr = window.rdCurrentCrew && window.rdCurrentCrew(); if (cr) e.crew = cr; }
  const f = parseTc(e.tc) ?? 0;
  let idx = entries.length;
  while (idx > 0 && (parseTc(entries[idx - 1].tc) ?? 0) > f) idx--;
  entries.splice(idx, 0, e);
}
// one AI suggestion inside the transcript column: ✨ kind · note · [Zapísať] [✕]
function sugRow(sg) {
  const d = document.createElement('div'); d.className = 'tr sug-in';
  const a = document.createElement('span'); a.className = 't'; a.textContent = sg.tc;
  const b = document.createElement('span'); b.className = 'tx';
  b.innerHTML = ico('sparkles') + `<span class="sug-kind">${String(sg.kind).replace(/[<>&]/g, '')}</span> `;
  b.append(sg.note);
  const ok = document.createElement('button'); ok.className = 'small primary sug-ok'; ok.textContent = 'Zapísať'; ok.title = 'Zapísať návrh do logu';
  ok.addEventListener('click', (ev) => { ev.stopPropagation(); acceptSuggestion(sg); renderColSug(); });
  const no = document.createElement('button'); no.className = 'tr-del'; no.title = 'Zahodiť návrh'; no.innerHTML = ico('x');
  no.addEventListener('click', (ev) => { ev.stopPropagation(); sg.state = 'dismissed'; setDirty(true); renderSuggestions(); });
  d.append(a, b, ok, no);
  return d;
}
// delete the whole transcript: this day or every day of the library (the log stays untouched)
$('trClearBtn').addEventListener('click', async () => {
  if (!lib) return;
  stashDay();
  const c = trCounts();
  if (!transcript.length && !suggestions.length && !c.tr && !c.sug) { status('Prepis je prázdny.'); return; }
  const r = await window.api.confirm({
    message: 'Vymazať živý prepis a návrhy AI?',
    detail: `Tento deň: ${transcript.length} viet, ${suggestions.length} návrhov AI · celá knižnica: ${c.tr} viet, ${c.sug} návrhov AI. Zápisy v logu sa nezmenia. Vymazanie sa nedá vrátiť.`,
    buttons: ['Tento deň', 'Všetky dni v knižnici', 'Zrušiť']
  });
  if (r === 2 || r == null) return;
  if (r === 1) clearAllTranscripts();
  else { transcript = []; suggestions = []; const d = curDay(); if (d) { d.transcript = []; d.suggestions = []; } }
  setDirty(true); renderTranscript(); renderSuggestions();
  status(r === 1 ? 'Prepis a návrhy AI vymazané vo všetkých dňoch knižnice.' : 'Prepis a návrhy AI tohto dňa vymazané.');
  LOG('info', 'prepis', r === 1 ? 'vymazaný celý prepis a návrhy knižnice' : 'vymazaný prepis a návrhy dňa');
});
// live transcript + AI suggestions across the whole library (asked about when the app closes)
function trCounts() {
  if (!lib) return { tr: 0, sug: 0 };
  stashDay();
  let tr = 0, sug = 0;
  for (const q of lib.sequences) for (const d of q.days) { tr += (d.transcript || []).length; sug += (d.suggestions || []).length; }
  return { tr, sug };
}
function clearAllTranscripts() {
  if (!lib) return;
  for (const q of lib.sequences) for (const d of q.days) { d.transcript = []; d.suggestions = []; }
  transcript = []; suggestions = [];
}
window.__trCounts = () => trCounts();
window.__clearTranscripts = async () => { clearAllTranscripts(); setDirty(true); renderTranscript(); renderSuggestions(); await saveLibrary(); return true; };
// ---------- resizable transcript panel ----------
(() => {
  const panel = $('aiPanel'), work = document.querySelector('.work'), split = $('aiSplit');
  const get = (k) => { try { return Number(localStorage.getItem(k)) || 0; } catch (_) { return 0; } };
  const put = (k, v) => { try { if (v) localStorage.setItem(k, String(Math.round(v))); else localStorage.removeItem(k); } catch (_) {} };
  const stacked = () => getComputedStyle(work).flexDirection === 'column';
  function apply() {
    const st = stacked();
    work.classList.toggle('stacked', st);
    const w = get('aiPanelW'), h = get('aiPanelH');
    if (st) { panel.style.width = ''; panel.style.height = h ? Math.max(120, Math.min(work.clientHeight * 0.75, h)) + 'px' : ''; }
    else { panel.style.height = ''; panel.style.width = w ? Math.max(260, Math.min(window.innerWidth * 0.65, w)) + 'px' : ''; }
  }
  let drag = null;
  split.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const r = panel.getBoundingClientRect();
    drag = { st: stacked(), x: e.clientX, y: e.clientY, w: r.width, h: r.height };
    split.classList.add('drag'); document.body.classList.add('resizing'); document.body.classList.toggle('rows', drag.st);
  });
  window.addEventListener('mousemove', (e) => {
    if (!drag) return;
    if (drag.st) put('aiPanelH', drag.h - (e.clientY - drag.y)); else put('aiPanelW', drag.w - (e.clientX - drag.x));
    apply(); if (typeof fitTc === 'function') fitTc();
  });
  window.addEventListener('mouseup', () => { if (!drag) return; drag = null; split.classList.remove('drag'); document.body.classList.remove('resizing', 'rows'); });
  split.addEventListener('dblclick', () => { put(stacked() ? 'aiPanelH' : 'aiPanelW', 0); apply(); });
  window.addEventListener('resize', apply);
  apply();
})();
function renderColSug() {
  const list = suggestions.filter((x) => x.state === 'new').sort((a, b) => b.f - a.f);
  $('colSug').classList.remove('hidden');
  $('colSugN').textContent = list.length ? String(list.length) : '';
  const box = $('colSugList'); box.innerHTML = '';
  for (const sg of list.slice(0, 50)) box.appendChild(sugRow(sg));
  if (!list.length) {                    // what the AI (Groq) is doing right now
    const k = typeof aiKeyState !== 'undefined' ? aiKeyState : {};
    const msg = !(k.groq || k.anthropic) ? 'Návrhy AI (zadarmo cez Groq): zadajte Groq kľúč v nastaveniach prepisu.'
      : aiS.running ? 'AI počúva prepis – návrhy zápisov sa objavia tu.' : 'Spustite živý prepis – AI (Groq) bude navrhovať zápisy.';
    const d = document.createElement('div'); d.className = 'col-sug-empty'; d.textContent = msg; box.appendChild(d);
  }
}
// quick buttons: same size, rows balanced (6 → 3 + 3, 8 → 4 + 4), filling the width
function layoutQuick() {
  const box = $('quick'); if (!box || box.classList.contains('editing')) { if (box) box.style.gridTemplateColumns = ''; return; }
  const n = box.children.length; if (!n) return;
  const narrow = window.innerWidth <= 900;      // small buttons under the timecode → more per row
  // columns from the widest label (it must fit without "…"); many labels → "dense" smaller buttons
  const ctx = layoutQuick.ctx || (layoutQuick.ctx = document.createElement('canvas').getContext('2d'));
  const fit = (px, pad, min) => {
    ctx.font = `700 ${px}px -apple-system, "Helvetica Neue", sans-serif`;
    const longest = Math.max(...labels.map((l) => ctx.measureText(String(l || '')).width));
    const minW = Math.max(min, Math.ceil(longest) + pad);
    const maxCols = Math.max(2, Math.floor((box.clientWidth - 26 + 4) / (minW + 4)));   // never a single tall column
    const rows = Math.ceil(n / maxCols);
    return { rows, cols: Math.ceil(n / rows) };
  };
  let r = narrow ? fit(12, 22, 60) : fit(15, 28, 84);
  const dense = !narrow && r.rows >= 3;
  if (dense) r = fit(11, 18, 60);
  box.classList.toggle('dense', dense);
  const rows = r.rows, cols = r.cols;
  box.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
}
new ResizeObserver(layoutQuick).observe($('quick'));
// Entries taken from the live transcript / AI suggestions get a warning at the end of the note.
const TR_TAGS = [/\s*\((AI )?LIVE PREPIS – nemusí byť presné\)/g, /\s*\((AI )?LIVE TRANSCRIPT – may be inaccurate\)/g];
function trTag(text, ai) {
  let t = String(text || '');
  for (const r of TR_TAGS) t = t.replace(r, '');
  const en = window.I18N && I18N.lang !== 'sk';
  const tag = en ? `(${ai ? 'AI ' : ''}LIVE TRANSCRIPT – may be inaccurate)` : `(${ai ? 'AI ' : ''}LIVE PREPIS – nemusí byť presné)`;
  return (t ? t + ' ' : '') + tag;
}
function acceptSuggestion(s, edit) {
  const e = { id: nextId++, uid: newUid(), src: 'ai', tc: s.tc, label: '', note: trTag(s.note, true) };
  insertEntry(e); s.state = 'accepted'; activeUid = e.uid;
  setDirty(true); render(e.id); renderSuggestions();
  const row = document.querySelector(`tr[data-id="${e.id}"]`);
  if (row) { row.scrollIntoView({ block: 'nearest' }); if (edit) { const n = row.querySelector('.note'); n.focus(); n.select(); } }
  status(`✨ Zapísaný návrh ${s.tc} – ${s.note}`);
}
function renderSuggestions() {
  const box = $('sugList');
  const list = suggestions.filter((s) => s.state !== 'dismissed').sort((a, b) => b.f - a.f);
  const fresh = list.filter((s) => s.state === 'new').length;
  if ($('colSugList')) setTimeout(renderColSug, 0);
  twPush();
  $('sugCount').textContent = fresh ? String(fresh) : '';
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="ai-empty">Návrhy zápisov sa objavia tu, keď AI počúva programový zvuk.</div>'; return; }
  for (const s of list.slice(0, 200)) {
    const d = document.createElement('div'); d.className = 'sug ' + s.state;
    const top = document.createElement('div'); top.className = 'sug-top';
    const tc = document.createElement('span'); tc.className = 'sug-tc'; tc.textContent = s.tc;
    const k = document.createElement('span'); k.className = 'sug-kind'; k.textContent = s.kind;
    top.append(tc, k);
    const n = document.createElement('div'); n.className = 'sug-note'; n.textContent = s.note;
    d.append(top, n);
    if (s.state === 'new') {
      const b = document.createElement('div'); b.className = 'sug-btns';
      const ok = document.createElement('button'); ok.className = 'ok'; ok.textContent = '✓ Zapísať';
      ok.addEventListener('click', () => acceptSuggestion(s, false));
      const ed = document.createElement('button'); ed.textContent = '✎ Upraviť';
      ed.addEventListener('click', () => acceptSuggestion(s, true));
      const no = document.createElement('button'); no.textContent = '✕';  no.title = 'Zahodiť';
      no.addEventListener('click', () => { s.state = 'dismissed'; setDirty(true); renderSuggestions(); });
      b.append(ok, ed, no); d.append(b);
    }
    box.appendChild(d);
  }
}
function renderTranscript() {
  const box = $('trList');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  box.innerHTML = '';
  const sugs = [];                       // suggestions have their own section (renderColSug)
  if (!transcript.length && !sugs.length) { box.innerHTML = '<div class="ai-empty">Prepis reči s timecodmi. Kliknutím na vetu ju zapíšete do tabuľky.</div>'; return; }
  const act = entries.find((x) => x.uid === activeUid);
  const af = act ? parseTc(act.tc) : null;
  // AI suggestions (e.g. from Groq) are shown between the sentences, at their timecode
  const items = transcript.slice(-600).map((t) => ({ t })).concat(sugs.map((sg) => ({ sg })))
    .sort((a, b) => (a.t ? a.t.f : a.sg.f) - (b.t ? b.t.f : b.sg.f) || (a.sg ? 1 : -1));
  for (const it of items) {
    if (it.sg) { box.appendChild(sugRow(it.sg)); continue; }
    const t = it.t;
    const near = af !== null && t.f >= af - 15 * FPS && t.f <= af + 10 * FPS;
    const d = document.createElement('div'); d.className = 'tr' + (t.logged ? ' logged' : '') + (near ? ' near' : '');
    const a = document.createElement('span'); a.className = 't'; a.textContent = t.tc;
    const b = document.createElement('span'); b.className = 'tx'; b.textContent = t.text;
    const del = document.createElement('button'); del.className = 'tr-del'; del.title = 'Zmazať túto vetu z prepisu'; del.innerHTML = ico('x');
    del.addEventListener('click', (ev) => {
      ev.stopPropagation();
      transcript = transcript.filter((x) => x !== t);
      setDirty(true); renderTranscript();
    });
    d.append(a, b, del); d.title = 'Klik = zapísať do logu s timecodom vety · ⌥+klik = vložiť do poznámky vybraného zápisu (⌥⇧ = pripojiť)';
    d.addEventListener('click', (ev) => {
      const cur = ev.altKey && entries.find((x) => x.uid === activeUid);
      if (cur) {
        cur.note = trTag(ev.shiftKey && cur.note ? `${cur.note} ${t.text}` : t.text, ev.shiftKey && /\(AI LIVE/.test(cur.note));
        t.logged = true; d.classList.add('logged', 'flash');
        setDirty(true); render(); colRender(true); status(`Poznámka ${cur.tc}: ${cur.note}`);
        return;
      }
      const e = { id: nextId++, uid: newUid(), src: 'ai', tc: t.tc, label: '', note: trTag(t.text) };
      insertEntry(e); t.logged = true; activeUid = e.uid; setDirty(true); render(e.id); renderTranscript();
      status(`Zapísaná veta z prepisu ${t.tc}`);
    });
    box.appendChild(d);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
  twPush();
}
function buildTranscriptTxt() {
  return [`Prepis: ${libPath()}${dayDate() ? ' (' + fmtDate(dayDate()) + ')' : ''}`,
    `Timecode: ${RATE.label} (automatický prepis – môže obsahovať chyby)`, '-'.repeat(60),
    ...transcript.map((t) => `[${t.tc}] ${t.text}`)].join('\n') + '\n';
}
async function exportTranscript() {
  if (!transcript.length) { status('Prepis je prázdny.'); return; }
  const r = await window.api.exportTxt({ text: buildTranscriptTxt(), suggestedName: exportBase() + '_PREPIS', title: 'Exportovať prepis' });
  if (r.ok) status('Prepis exportovaný: ' + r.filePath);
}

async function openAiSettings() {
  $('aiModal').classList.remove('hidden');
  $('aiChannel').value = aiPrefs.channel || 'mix';
  $('aiFocus').value = aiPrefs.focus || '';
  $('aiKeyOpenAI').value = ''; $('aiKeyAnthropic').value = '';
  aiListInputs(); aiRefreshStatus();
}
function closeAiSettings() { $('aiModal').classList.add('hidden'); }
function setColumn(show) {
  $('aiPanel').classList.toggle('hidden', !show);
  $('btnAi').classList.toggle('on', show);
  aiPrefs.col = show ? 1 : 0; saveAiPrefs();
}
$('btnAi').addEventListener('click', () => setColumn($('aiPanel').classList.contains('hidden')));
setColumn(aiPrefs.col !== 0);
$('aiStartStop').addEventListener('click', () => (aiS.running ? aiStop() : aiStart()));
$('aiToggle').addEventListener('click', () => (aiS.running ? aiStop() : aiStart()));
// header of the transcript column: settings (in this window), separate window, hide the column
$('aiSettingsBtn').addEventListener('click', () => openSettings('ai', true));
$('aiHideBtn').addEventListener('click', () => { setColumn(false); status('Panel Živý prepis je skrytý – zobrazíte ho tlačidlom Živý prepis hore.'); });
$('aiClose').addEventListener('click', closeAiSettings);
$('aiModal').addEventListener('mousedown', (e) => { if (e.target.id === 'aiModal') closeAiSettings(); });
$('aiSaveKeys').addEventListener('click', async () => {
  const k = {};
  if ($('aiKeyOpenAI').value.trim()) k.openai = $('aiKeyOpenAI').value.trim();
  if ($('aiKeyAnthropic').value.trim()) k.anthropic = $('aiKeyAnthropic').value.trim();
  await window.api.aiSetKeys(k);
  $('aiKeyOpenAI').value = ''; $('aiKeyAnthropic').value = '';
  await aiRefreshStatus(); status('API kľúče uložené.');
});
$('aiDevice').addEventListener('change', (e) => { aiPrefs.deviceId = e.target.value; saveAiPrefs(); if (aiS.running) aiStart(); });
$('aiChannel').addEventListener('change', (e) => { aiPrefs.channel = e.target.value; saveAiPrefs(); if (aiS.node) aiS.node.port.postMessage({ channel: e.target.value }); });
$('aiFocus').addEventListener('input', (e) => { aiPrefs.focus = e.target.value; saveAiPrefs(); });
$('tabSug').addEventListener('click', () => { $('tabSug').classList.add('on'); $('tabTr').classList.remove('on'); $('sugList').classList.remove('hidden'); $('trList').classList.add('hidden'); });
$('tabTr').addEventListener('click', () => { $('tabTr').classList.add('on'); $('tabSug').classList.remove('on'); $('trList').classList.remove('hidden'); $('sugList').classList.add('hidden'); renderTranscript(); });

// ---------- live transcript window (separate window, talks to this one through the main process) ----------
let activeUid = null;
let twTimer = null;
function twPush() {
  if (!window.api || !window.api.twState) return;
  if (twTimer) return;                    // throttle: at most every 80 ms, never starved by audio updates
  twTimer = setTimeout(() => {
    twTimer = null;
    colRender();
    const act = entries.find((e) => e.uid === activeUid) || null;
    window.api.twState({
      offsetMs, labels: labels.slice(), rate: { nom: RATE.nom, real: RATE.real, drop: !!RATE.drop },
      names: libPath(),
      ai: { running: aiS.running, text: aiS.stateText || 'AI vypnuté', cls: aiS.stateCls || '' },
      transcript: transcript.slice(-500).map((t) => ({ f: t.f, tc: t.tc, text: t.text })),
      active: act ? { uid: act.uid, tc: act.tc, label: act.label || '', note: act.note || '' } : null,
      recent: entries.slice(-8).reverse().map((e) => ({ uid: e.uid, tc: e.tc, label: e.label || '', note: e.note || '' })),
      suggestions: suggestions.filter((s) => s.state !== 'dismissed').slice(-150).map(({ id, tc, f, kind, note, state }) => ({ id, tc, f, kind, note, state })),
      keys: aiKeyState, prefs: { deviceId: aiPrefs.deviceId || '', channel: aiPrefs.channel || 'mix', focus: aiPrefs.focus || '', source: aiPrefs.source || 'mic', autoLog: aiPrefs.autoLog || '', aes: aiPrefs.aes || null, aesChannel: aiPrefs.aesChannel || '1', danteHost: aiPrefs.danteHost || '192.168.10.122', dantePort: aiPrefs.dantePort || '5100', danteChannel: aiPrefs.danteChannel || '1', engine: aiPrefs.engine || DEF_ENGINE, model: aiPrefs.model || 'base' }, local: aiLocal
    });
  }, 80);
}
if (window.api && window.api.onAes67Block) {
  window.api.onAes67Block((b) => aiOnBlock(b));
  window.api.onAes67Status((s) => { if (s.error) setAiState(s.error, 'err'); });
}
if (window.api && window.api.onTwCmd) window.api.onTwCmd((c) => {
  if (!c) return;
  if (c.type === 'hello') aiRefreshStatus().then(twPush);
  if (c.type === 'log') { logTc(typeof c.label === 'string' ? c.label : '', null, true); }
  if (c.type === 'activate') { activeUid = c.uid; twPush(); }
  if (c.type === 'trDelete') { transcript = transcript.filter((x) => !(x.f === c.f && x.text === c.text)); setDirty(true); renderTranscript(); }
  if (c.type === 'logAt' && parseTc(c.tc) !== null) {
    const e = { id: nextId++, uid: newUid(), src: 'ai', tc: framesToTc(parseTc(c.tc)), label: '', note: trTag(c.note || '') };
    insertEntry(e); activeUid = e.uid; setDirty(true); render(e.id); status(`Zapísaná veta z prepisu ${e.tc}`);
  }
  if (c.type === 'setNote' || c.type === 'setTc') {
    const e = entries.find((x) => x.uid === c.uid); if (!e) return;
    if (c.type === 'setNote') e.note = c.mode === 'append' && e.note ? `${e.note} ${c.note}` : c.note;
    if (c.type === 'setNote' && c.fromTr) { e.note = trTag(e.note, /\(AI LIVE/.test(c.note)); twPush(); }
    if (c.type === 'setTc' && parseTc(c.tc) !== null) e.tc = framesToTc(parseTc(c.tc));
    if (typeof c.label === 'string') e.label = c.label;
    setDirty(true); render(); status(`Poznámka z okna prepisu: ${e.tc} – ${e.note}`);
  }
  if (c.type === 'aiStart') aiStart();
  if (c.type === 'aiStop') aiStop();
  if (c.type === 'aiPrefs') {
    const devChanged = typeof c.deviceId === 'string' && c.deviceId !== aiPrefs.deviceId;
    ['deviceId', 'channel', 'focus', 'source', 'aesChannel', 'engine', 'model', 'danteHost', 'dantePort', 'danteChannel', 'autoLog'].forEach((k) => { if (typeof c[k] === 'string') aiPrefs[k] = c[k]; });
    if (c.aes && typeof c.aes === 'object') aiPrefs.aes = c.aes;
    const srcChanged = (typeof c.source === 'string') || c.aes || typeof c.aesChannel === 'string' || typeof c.engine === 'string' || typeof c.model === 'string' || typeof c.danteHost === 'string' || typeof c.danteChannel === 'string';
    if (srcChanged && aiS.running) { saveAiPrefs(); aiStart(); }
    saveAiPrefs();
    if (aiS.node && c.channel) aiS.node.port.postMessage({ channel: aiPrefs.channel });
    if (devChanged && aiS.running) aiStart();
    twPush();
  }
  if (c.type === 'aiKeys') window.api.aiSetKeys({ openai: c.openai, anthropic: c.anthropic, groq: c.groq }).then(() => aiRefreshStatus()).then(() => { status('API kľúče uložené.'); twPush(); });
  if (c.type === 'aiRefresh') aiRefreshStatus().then(twPush);
  const sg = suggestions.find((x) => x.id === c.id);
  if (c.type === 'sugAccept' && sg) acceptSuggestion(sg, false);
  if (c.type === 'sugDismiss' && sg) { sg.state = 'dismissed'; setDirty(true); renderSuggestions(); }
  if (c.type === 'sugToNote' && sg) {
    const e = entries.find((x) => x.uid === activeUid);
    if (e) { e.note = trTag(c.mode === 'append' && e.note ? `${e.note} ${sg.note}` : sg.note, true); sg.state = 'accepted'; setDirty(true); render(); renderSuggestions(); }
  }
});
$('aiTwBtn').addEventListener('click', () => window.api.openTranscriptWindow());

// note box at the bottom of the column – always edits the active (last logged / clicked) entry
let colUid = null, colTranscriptLen = -1;
function colRender(force) {
  const e = entries.find((x) => x.uid === activeUid);
  const n = $('colNote');
  $('colTc').textContent = e ? e.tc : '—';
  $('colLab').textContent = e && e.label ? e.label : '';
  n.disabled = !e;
  n.placeholder = e ? 'Vlastná poznámka – alebo kliknite na vetu v prepise…' : 'Najprv zapíšte timecode…';
  if (e && (force || colUid !== e.uid || document.activeElement !== n)) n.value = e.note || '';
  if (colUid !== activeUid) { colUid = activeUid; renderTranscript(); }
}
$('colNote').addEventListener('input', () => {
  const e = entries.find((x) => x.uid === activeUid); if (!e) return;
  e.note = $('colNote').value; setDirty(true); render();
});
$('colNote').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); $('colNote').blur(); } if (ev.key === 'Escape') $('colNote').blur(); });
document.addEventListener('focusin', (ev) => {   // clicking a row in the table makes it the active entry
  const tr = ev.target.closest && ev.target.closest('tr[data-id]');
  if (tr) { const e = entries.find((x) => String(x.id) === tr.dataset.id); if (e && e.uid !== activeUid) { activeUid = e.uid; twPush(); } }
});



// ---------- dynamic timecode size ----------
// The timecode always fills the width of its panel – it grows and shrinks with the window.
let tcRatio = 0;      // text width / font size of "00:00:00:00", measured once in the real font
function fitTc() {
  const wrap = document.querySelector('.tc-wrap'); if (!wrap) return;
  const el = $('tc');
  if (!tcRatio) {
    const probe = el.cloneNode(true); probe.removeAttribute('id');
    Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', fontSize: '100px', width: 'auto', transition: 'none' });
    probe.textContent = '00:00:00:00'; wrap.appendChild(probe);
    tcRatio = probe.getBoundingClientRect().width / 100 || 6.2; probe.remove();
  }
  const cs = getComputedStyle(wrap);
  const w = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 4;
  // compact: the timecode is the size of ordinary text and its box hugs it (CSS: body.compact .tc)
  if (document.body.classList.contains('compact')) { el.style.fontSize = ''; return; }
  // the timecode fills the width of its box; the box is widened by dragging its right edge (tcGrip)
  const narrow = window.innerWidth <= 900;
  const size = Math.max(20, Math.min(w / tcRatio, narrow ? Math.min(40, window.innerWidth * 0.065) : 220));
  el.style.fontSize = Math.floor(size) + 'px';
}
// widen the timecode box by dragging its right edge (remembered; double-click = default)
(() => {
  const wrap = document.querySelector('.tc-wrap'), grip = $('tcGrip');
  const DEF = 320;
  const getW = () => { try { return Number(localStorage.getItem('tcBoxW')) || DEF; } catch (_) { return DEF; } };
  const apply = (w) => {
    const max = Math.max(DEF, window.innerWidth - 170 - 400);     // leave room for ZAPÍSAŤ TC and the quick buttons
    wrap.style.setProperty('--tcw', Math.round(Math.max(220, Math.min(max, w))) + 'px');
    fitTc();
  };
  let d = null;
  grip.addEventListener('mousedown', (e) => { e.preventDefault(); d = { x: e.clientX, w: wrap.getBoundingClientRect().width }; grip.classList.add('drag'); document.body.classList.add('resizing'); });
  window.addEventListener('mousemove', (e) => { if (!d) return; const w = d.w + (e.clientX - d.x); try { localStorage.setItem('tcBoxW', String(Math.round(w))); } catch (_) {} apply(w); });
  window.addEventListener('mouseup', () => { if (!d) return; d = null; grip.classList.remove('drag'); document.body.classList.remove('resizing'); if (typeof layoutQuick === 'function') layoutQuick(); });
  grip.addEventListener('dblclick', () => { try { localStorage.removeItem('tcBoxW'); } catch (_) {} apply(DEF); if (typeof layoutQuick === 'function') layoutQuick(); });
  window.addEventListener('resize', () => apply(getW()));
  apply(getW());
})();
try { if (localStorage.getItem('tcCompact') === '1') document.body.classList.add('compact'); } catch (_) {}
$('btnCompact').addEventListener('click', () => {
  document.body.classList.toggle('compact');
  try { localStorage.setItem('tcCompact', document.body.classList.contains('compact') ? '1' : '0'); } catch (_) {}
  fitTc();
});
new ResizeObserver(fitTc).observe(document.querySelector('.tc-wrap'));
window.addEventListener('resize', fitTc);
fitTc();

// ---------- TC from a video played in the app (file from the Mac or an online link) ----------
// The app timecode = start TC of the video + playback position (it stops when the video is paused).
const pl = window.__pl = {
  on: false, kind: '', startF: 0, yt: { t: 0, at: 0, playing: false, rate: 1 },
  pos() {                                     // seconds
    if (this.kind === 'yt' || this.kind === 'web') return this.yt.t + (this.yt.playing ? (performance.now() - this.yt.at) / 1000 * this.yt.rate : 0);
    return $('plVideo').currentTime || 0;
  },
  frames() { const f = this.startF + Math.floor(this.pos() * RATE.real + 1e-4); return ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES; }
};
function plSetOn(on) {
  pl.on = !!on && !!pl.kind && $('plUse').checked;
  updateSyncLabel(); lastShown = '';
}
function plStartFromInput() {
  const f = parseTc($('plStart').value);
  $('plStart').classList.toggle('bad', f === null);
  if (f !== null) { pl.startF = f; lastShown = ''; }
}
function plShow(kind) {
  pl.kind = kind;
  $('plVideo').classList.toggle('hidden', kind !== 'video');
  $('plYt').classList.toggle('hidden', kind !== 'yt');
  $('plEmpty').classList.toggle('hidden', !!kind && kind !== 'web');
  if (kind === 'web') $('plEmpty').innerHTML = 'Video sa prehráva v samostatnom okne „Prehrávač“.<br>Ovládajte ho tam – timecode ide podľa neho.';
  plSetOn(true);
}
// start timecode stored in a QuickTime / MP4 "tmcd" track (cameras, Avid/Premiere/Resolve exports)
async function readFileTimecode(file) {
  const rd = async (o, n) => new DataView(await file.slice(o, o + n).arrayBuffer());
  let off = 0, moov = null;
  while (off + 8 <= file.size) {
    const h = await rd(off, 16);
    let size = h.getUint32(0), hdr = 8;
    const type = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; } else if (size === 0) size = file.size - off;
    if (size < 8) return null;
    if (type === 'moov') { moov = { off, size }; break; }
    off += size;
  }
  if (!moov || moov.size > 80e6) return null;
  const buf = new DataView(await file.slice(moov.off, moov.off + moov.size).arrayBuffer());
  const s4 = (p) => String.fromCharCode(buf.getUint8(p), buf.getUint8(p + 1), buf.getUint8(p + 2), buf.getUint8(p + 3));
  const boxes = (start, end) => {
    const out = []; let p = start;
    while (p + 8 <= end) {
      let size = buf.getUint32(p), hdr = 8;
      if (size === 1) { size = Number(buf.getBigUint64(p + 8)); hdr = 16; } else if (size === 0) size = end - p;
      if (size < 8 || p + size > end) break;
      out.push({ type: s4(p + 4), start: p + hdr, end: p + size }); p += size;
    }
    return out;
  };
  const find = (list, t) => list.find((b) => b.type === t);
  for (const trak of boxes(8, buf.byteLength).filter((b) => b.type === 'trak')) {
    const mdia = find(boxes(trak.start, trak.end), 'mdia'); if (!mdia) continue;
    const mb = boxes(mdia.start, mdia.end);
    const hdlr = find(mb, 'hdlr'); if (!hdlr || s4(hdlr.start + 8) !== 'tmcd') continue;
    const minf = find(mb, 'minf'); const stbl = minf && find(boxes(minf.start, minf.end), 'stbl'); if (!stbl) continue;
    const sb = boxes(stbl.start, stbl.end);
    const stsd = find(sb, 'stsd'); const co = find(sb, 'stco') || find(sb, 'co64'); if (!stsd || !co) continue;
    const e = stsd.start + 8;                                  // first sample description
    // entry: size, type, reserved[6], dataRefIndex[2], reserved[4], flags, timescale, frameDuration, numberOfFrames
    const flags = buf.getUint32(e + 20), timescale = buf.getUint32(e + 24), frameDur = buf.getUint32(e + 28), nf = buf.getUint8(e + 32);
    const chunk = co.type === 'stco' ? buf.getUint32(co.start + 8) : Number(buf.getBigUint64(co.start + 8));
    const frame = (await rd(chunk, 4)).getUint32(0);
    return { frame, nf, drop: !!(flags & 1), fps: frameDur ? timescale / frameDur : nf };
  }
  return null;
}
// frame count of the file's own timecode → label → frame number in the library's rate
function fileTcToFrames(t) {
  let f = t.frame;
  if (t.drop && t.nf >= 30) {
    const D = t.nf >= 60 ? 4 : 2, per10 = t.nf * 600 - 9 * D, perMin = t.nf * 60 - D, d = Math.floor(f / per10), m = f % per10;
    f += 9 * D * d + (m > D ? D * Math.floor((m - D) / perMin) : 0);
  }
  const ff = f % t.nf, sec = Math.floor(f / t.nf);
  return { label: `${pad(Math.floor(sec / 3600) % 24)}:${pad(Math.floor(sec / 60) % 60)}:${pad(sec % 60)}${t.drop ? ';' : ':'}${pad(ff)}`, frames: tcPartsToFrames(Math.floor(sec / 3600) % 24, Math.floor(sec / 60) % 60, sec % 60, Math.min(ff, FPS - 1)) };
}
async function plOpenFile(file) {
  if (!file) return;
  const v = $('plVideo');
  if (v.src && v.src.startsWith('blob:')) URL.revokeObjectURL(v.src);
  $('plYt').src = 'about:blank';
  v.src = URL.createObjectURL(file);
  plShow('video');
  $('plInfo').textContent = file.name;
  try {
    const t = await readFileTimecode(file);
    if (t) {
      const c = fileTcToFrames(t);
      $('plStart').value = framesToTc(c.frames); plStartFromInput();
      const rateNote = Math.round(t.fps * 100) / 100 !== Math.round(RATE.real * 100) / 100 ? ` · ⚠ video má ${Math.round(t.fps * 1000) / 1000} fps, knižnica ${RATE.label}` : '';
      $('plInfo').textContent = `TC zo súboru: ${c.label}${rateNote}`;
      LOG('info', 'video', `súbor s TC ${c.label} (${t.fps} fps)`);
    } else { $('plInfo').textContent = `${file.name} – bez timecodu v súbore, zadajte začiatok ručne`; }
  } catch (err) { $('plInfo').textContent = 'Timecode zo súboru sa nedal prečítať – zadajte ho ručne.'; }
  status('Timecode ide podľa prehrávača.');
}
function ytId(u) {
  const m = /(?:youtube\.com\/(?:watch\?.*?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(u);
  return m ? m[1] : null;
}
function plOpenUrl(u) {
  u = String(u || '').trim(); if (!u) return;
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  const v = $('plVideo');
  // a direct video file plays here; any web page (Vimeo, YouTube, news site…) opens in the player window,
  // where the app reads the position of the video on the page
  if (!/\.(mp4|m4v|mov|webm|ogv)(\?|#|$)/i.test(u)) {
    v.pause(); v.removeAttribute('src'); v.load(); $('plYt').src = 'about:blank';
    pl.yt = { t: 0, at: performance.now(), playing: false, rate: 1 };
    plShow('web');
    $('plInfo').textContent = 'Načítavam stránku s videom… začiatok TC zadajte ručne';
    window.api.webPlayerOpen(u);
    status('Timecode ide podľa prehrávača.');
    return;
  }
  const id = ytId(u);
  if (id) {
    v.pause(); v.removeAttribute('src'); v.load();
    pl.yt = { t: 0, at: performance.now(), playing: false, rate: 1 };
    $('plYt').src = `https://www.youtube.com/embed/${id}?enablejsapi=1&playsinline=1&rel=0`;
    plShow('yt');
    $('plInfo').textContent = 'YouTube – začiatok TC zadajte ručne';
  } else {
    $('plYt').src = 'about:blank';
    v.src = u; plShow('video');
    $('plInfo').textContent = 'Online video – začiatok TC zadajte ručne';
  }
  status('Timecode ide podľa prehrávača.');
}
// position of the video in the player window (sent by the main process ~8× per second)
if (window.api && window.api.onWebPlayer) window.api.onWebPlayer((m) => {
  if (pl.kind !== 'web') return;
  if (m.closed) { $('plInfo').textContent = 'Okno prehrávača je zatvorené.'; pl.yt.playing = false; return; }
  if (m.found === false) { $('plInfo').textContent = 'Na stránke zatiaľ nevidím video – spustite ho v okne prehrávača.'; return; }
  pl.yt = { t: m.t, at: performance.now() - (Date.now() - m.at), playing: m.playing, rate: m.rate || 1 };
  $('plInfo').textContent = `Video na stránke: ${m.playing ? 'prehráva sa' : 'pauza'} · ${Math.floor(m.t / 60)}:${String(Math.floor(m.t % 60)).padStart(2, '0')}${m.duration ? ' / ' + Math.floor(m.duration / 60) + ':' + String(Math.floor(m.duration % 60)).padStart(2, '0') : ''}`;
});
// YouTube player state via its postMessage API (no external script needed)
$('plYt').addEventListener('load', () => {
  const w = $('plYt').contentWindow; if (!w || pl.kind !== 'yt') return;
  const say = () => w.postMessage(JSON.stringify({ event: 'listening', id: 'tcl', channel: 'widget' }), '*');
  say(); setTimeout(say, 500); setTimeout(say, 1500);
});
window.addEventListener('message', (e) => {
  if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin) || pl.kind !== 'yt') return;
  let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (_) { return; }
  const info = d && d.info; if (!info) return;
  if (typeof info.currentTime === 'number') { pl.yt.t = info.currentTime; pl.yt.at = performance.now(); }
  if (typeof info.playbackRate === 'number') pl.yt.rate = info.playbackRate;
  if (typeof info.playerState === 'number') pl.yt.playing = info.playerState === 1;
});
$('btnPlayer').addEventListener('click', () => { $('player').classList.remove('hidden'); if (pl.kind) plSetOn(true); });
$('plClose').addEventListener('click', () => { $('player').classList.add('hidden'); $('plVideo').pause(); if (pl.kind === 'web') window.api.webPlayerClose(); plSetOn(false); status('Prehrávač zatvorený – timecode beží sám (freerun).'); });
$('plFile').addEventListener('click', () => $('plInput').click());
$('plInput').addEventListener('change', (e) => { plOpenFile(e.target.files[0]); e.target.value = ''; });
$('plGo').addEventListener('click', () => plOpenUrl($('plUrl').value));
$('plUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') plOpenUrl($('plUrl').value); });
$('plStart').addEventListener('input', plStartFromInput);
$('plUse').addEventListener('change', () => plSetOn(true));
$('player').addEventListener('dragover', (e) => e.preventDefault());
$('player').addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) plOpenFile(f); });
// drag the panel by its header
(() => {
  let d = null;
  $('plHead').addEventListener('mousedown', (e) => { if (e.target.closest('button')) return; const r = $('player').getBoundingClientRect(); d = { x: e.clientX - r.left, y: e.clientY - r.top }; e.preventDefault(); });
  window.addEventListener('mousemove', (e) => {
    if (!d) return; const p = $('player');
    p.style.left = Math.max(0, Math.min(window.innerWidth - 120, e.clientX - d.x)) + 'px';
    p.style.top = Math.max(0, Math.min(window.innerHeight - 60, e.clientY - d.y)) + 'px';
    p.style.right = 'auto'; p.style.bottom = 'auto';
  });
  window.addEventListener('mouseup', () => { d = null; });
})();

// ---------- TC sync from a camera (OCR of Tentacle Timebar / TC display) ----------
const cam = { stream: null, busy: false, reads: [], lo: -Infinity, hi: Infinity, fr: [], running: false, canvas: document.createElement('canvas') };
const msOfDay = (epoch) => { const d = new Date(epoch); return ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds(); };
function parseOcrTc(t) {
  // LED / 7-segment digits: colons are often missed and some digits read as letters
  const x = String(t || '').replace(/[Oo]/g, '0').replace(/[Il|!]/g, '1').replace(/[Ss]/g, '5').replace(/B/g, '8').replace(/Z/g, '2');
  const m = /(\d{1,2})\s*[:;.,'’]\s*(\d{2})\s*[:;.,'’]\s*(\d{2})(?:\s*[:;.,'’]\s*(\d{2}))?/.exec(x)
    || /(?<!\d)(\d{2})\s?(\d{2})\s?(\d{2})(?:\s?(\d{2}))?(?!\d)/.exec(x);
  if (!m) return null;
  const h = +m[1], mi = +m[2], s = +m[3], f = m[4] !== undefined ? +m[4] : null;
  if (h > 23 || mi > 59 || s > 59 || (f !== null && f >= FPS)) return null;
  return { h, mi, s, f };
}
function camReset() { cam.reads = []; cam.lo = -Infinity; cam.hi = Infinity; cam.fr = []; cam.miss = 0; cam.flip = false; }
// each read says: at capture time t the display showed second S → offset ∈ [S − t, S + 1 s − t)
function camAdd(r, epoch) {
  const day = 86400000;
  const S = ((r.h * 60 + r.mi) * 60 + r.s) * 1000;
  let lo = S - msOfDay(epoch), hi = lo + 1000;
  // keep in the same day-wrap as the current window
  if (isFinite(cam.lo)) { while (lo - cam.lo > day / 2) { lo -= day; hi -= day; } while (cam.lo - lo > day / 2) { lo += day; hi += day; } }
  const nlo = Math.max(cam.lo, lo), nhi = Math.min(cam.hi, hi);
  if (nlo >= nhi) {             // contradiction → misread or display jumped: start over from this read
    camReset(); cam.lo = lo; cam.hi = hi; cam.reads.push(r); return;
  }
  cam.lo = nlo; cam.hi = nhi; cam.reads.push(r);
  if (r.f !== null) cam.fr.push(S + r.f * FRAME_MS + FRAME_MS / 2 - msOfDay(epoch));
}
function camEstimate() {
  if (!isFinite(cam.lo)) return null;
  let off = (cam.lo + cam.hi) / 2;
  const inWin = cam.fr.filter((x) => x >= cam.lo - 60 && x <= cam.hi + 60).sort((a, b) => a - b);
  if (inWin.length >= 3) off = Math.min(cam.hi, Math.max(cam.lo, inWin[inWin.length >> 1]));   // frames digits refine it
  const width = cam.hi - cam.lo;
  return { off, width, n: cam.reads.length, framesUsed: inWin.length >= 3 };
}
async function camOpen() {
  $('camModal').classList.remove('hidden'); $('camApply').disabled = true; camReset();
  $('camTc').textContent = '--:--:--:--'; $('camBar').style.width = '0%';
  if (window.api.camAccess && !(await window.api.camAccess())) { $('camInfo').textContent = 'macOS nepovolil kameru – Systémové nastavenia → Súkromie → Kamera → Timecode Logger'; return; }
  try { cam.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }); }
  catch (e) { $('camInfo').textContent = 'Kamera sa nedá otvoriť: ' + e.message; LOG('error', 'kamera', e.message); return; }
  const v = $('camVideo'); v.srcObject = cam.stream; await v.play().catch(() => {});
  cam.running = true; LOG('info', 'kamera', 'synchronizácia z kamery spustená');
  $('camInfo').textContent = 'načítavam rozpoznávanie čísel…';
  const loop = () => {
    if (!cam.running) return;
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback((now, meta) => { camFrame(v, meta && meta.captureTime ? performance.timeOrigin + meta.captureTime : performance.timeOrigin + now - 60); loop(); });
    else setTimeout(() => { camFrame(v, Date.now() - 80); loop(); }, 100);
  };
  loop();
}
async function camFrame(v, epoch) {
  if (cam.busy || !v.videoWidth) return;
  cam.busy = true;
  try {
    // crop exactly what is inside the green guide box (the preview uses object-fit: cover)
    const wrap = v.parentElement.getBoundingClientRect(), gb = v.parentElement.querySelector('.cam-guide').getBoundingClientRect();
    const k = Math.max(wrap.width / v.videoWidth, wrap.height / v.videoHeight);
    const ox = (wrap.width - v.videoWidth * k) / 2, oy = (wrap.height - v.videoHeight * k) / 2;
    const sx = Math.max(0, (gb.left - wrap.left - ox) / k), sy = Math.max(0, (gb.top - wrap.top - oy) / k);
    const sw = Math.min(v.videoWidth - sx, gb.width / k), sh = Math.min(v.videoHeight - sy, gb.height / k);
    const scale = Math.min(3, Math.max(1, 240 / sh)), c = cam.canvas;
    c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.save();
    if (cam.flip) { g.translate(c.width, 0); g.scale(-1, 1); }       // Tesseract fallback: some cameras deliver a mirrored picture
    g.drawImage(v, sx, sy, sw, sh, 0, 0, c.width, c.height);
    g.restore();
    const img = g.getImageData(0, 0, c.width, c.height), d = img.data;
    let sum = 0; for (let i = 0; i < d.length; i += 4) { const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; d[i] = d[i + 1] = d[i + 2] = y; sum += y; }
    g.putImageData(img, 0, 0);
    const raw = c.toDataURL('image/png');
    const mean = sum / (d.length / 4), invert = mean < 110;          // light digits on dark screen → invert
    for (let i = 0; i < d.length; i += 4) { let y = invert ? 255 - d[i] : d[i]; y = y < (invert ? 255 - mean : mean) * 0.85 ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = y; }
    g.putImageData(img, 0, 0);
    // Apple Vision reads the whole picture (holding the phone exactly in the box is not needed); Tesseract the box
    const fc = cam.full || (cam.full = document.createElement('canvas'));
    const fk = Math.min(1, 1280 / v.videoWidth);
    fc.width = Math.round(v.videoWidth * fk); fc.height = Math.round(v.videoHeight * fk);
    fc.getContext('2d').drawImage(v, 0, 0, fc.width, fc.height);
    const r = await window.api.ocrRead({ raw: fc.toDataURL('image/jpeg', 0.92), bw: c.toDataURL('image/png') });
    if (r.ok && !parseOcrTc(r.text) && (cam.diag = (cam.diag || 0) + 1) <= 5) LOG('info', 'kamera', `OCR (${r.engine}) nenašlo TC v: "${(r.text || '').slice(0, 80)}"`);
    if (r.ok && r.engine === 'tesseract' && !parseOcrTc(r.text) && ++cam.miss % 6 === 0) cam.flip = !cam.flip;
    if (!cam.running) return;
    const tc = r.ok ? parseOcrTc(r.text) : null;
    if (!tc) { $('camInfo').textContent = r.ok ? (r.text ? `hľadám timecode… (vidím: ${r.text.slice(0, 40)})` : 'hľadám timecode v rámčeku…') : ('OCR chyba: ' + r.error); return; }
    $('camTc').textContent = `${pad(tc.h)}:${pad(tc.mi)}:${pad(tc.s)}:${tc.f === null ? '--' : pad(tc.f)}`;
    camAdd(tc, epoch);
    const est = camEstimate();
    if (!est) return;
    const pct = Math.max(0, Math.min(100, (1000 - est.width) / (1000 - 40) * 100));
    $('camBar').style.width = pct + '%';
    const ready = est.n >= 6 && est.width <= 80;
    $('camInfo').textContent = ready ? `✓ presnosť ±${Math.round(est.width / 2)} ms (${est.n} čítaní) – kliknite Použiť`
      : `prečítané ${est.n}×, presnosť ±${Math.round(est.width / 2)} ms – držte pokojne…`;
    $('camApply').disabled = !(est.n >= 4 && est.width <= 200);
  } finally { cam.busy = false; }
}
function camClose() {
  cam.running = false;
  if (cam.stream) cam.stream.getTracks().forEach((t) => t.stop());
  cam.stream = null; $('camModal').classList.add('hidden');
  window.api.ocrStop && window.api.ocrStop();
}
$('btnCam').addEventListener('click', camOpen);
$('camCancel').addEventListener('click', camClose);
$('camApply').addEventListener('click', () => {
  const est = camEstimate(); if (!est) return;
  const day = 86400000; let off = ((est.off % day) + day) % day; if (off > day / 2) off -= day;
  offsetMs = off; saveOffset();
  LOG('info', 'kamera', `TC z kamery použitý: offset ${Math.round(off)} ms, presnosť ±${Math.round(est.width / 2)} ms, ${est.n} čítaní`);
  status(`📷 Timecode zosynchronizovaný z kamery (presnosť ±${Math.round(est.width / 2)} ms): ${framesToTc(currentFrames())}`);
  camClose();
});

// ---------- share the live log on the internet ----------
let shareInfoNow = { state: 'off' };
async function renderShare(s) {
  shareInfoNow = s || shareInfoNow;
  const st = shareInfoNow, box = $('shareState');
  const txt = { off: 'Zdieľanie je vypnuté.', starting: '⏳ Vytváram zabezpečený odkaz cez Cloudflare…', connecting: '⏳ Pripájam sa…', online: '● Zdieľanie beží – odkaz funguje.', error: '⚠ ' + (st.error || 'chyba'), stopping: 'Vypínam…' }[st.state] || st.state;
  box.textContent = txt; box.className = 'share-state ' + (st.state === 'online' ? 'online' : st.state === 'error' ? 'err' : '');
  $('btnShare').classList.toggle('on', st.state === 'online');
  const on = st.state === 'online' || st.state === 'connecting';
  $('shareToggle').textContent = on || st.state === 'starting' ? 'Zastaviť zdieľanie' : 'Vytvoriť odkaz';
  if (st.link && on) {
    $('shareLinkBox').classList.remove('hidden');
    if ($('shareLink').textContent !== st.link) { $('shareLink').textContent = st.link; $('shareQr').src = await window.api.shareQr(st.link); }
  } else $('shareLinkBox').classList.add('hidden');
}
if (window.api && window.api.onShareStatus) window.api.onShareStatus((s) => { renderShare(s); if (s.state === 'online') LOG('info', 'share', 'zdieľanie beží'); });
$('btnShare').addEventListener('click', async () => { $('shareModal').classList.remove('hidden'); renderShare(await window.api.shareStatus()); });
$('shareClose').addEventListener('click', () => $('shareModal').classList.add('hidden'));
$('shareModal').addEventListener('mousedown', (e) => { if (e.target.id === 'shareModal') $('shareModal').classList.add('hidden'); });
$('shareToggle').addEventListener('click', async () => {
  const st = shareInfoNow.state;
  renderShare(st === 'online' || st === 'connecting' || st === 'starting' ? await window.api.shareStop() : await window.api.shareStart());
});
$('shareNew').addEventListener('click', async () => {
  const r = await window.api.confirm({ message: 'Vytvoriť nový odkaz?', detail: 'Všetci, ktorí majú starý odkaz, sa odpoja.', buttons: ['Nový odkaz', 'Zrušiť'] });
  if (r !== 0) return;
  await window.api.shareNew();
  const was = shareInfoNow.state;
  if (was === 'online' || was === 'connecting') { await window.api.shareStop(); renderShare(await window.api.shareStart()); }
  else renderShare(await window.api.shareStatus());
  status('Nový odkaz – staré odkazy už nefungujú.');
});
$('shareCopy').addEventListener('click', async () => { await window.api.copyText($('shareLink').textContent); setIcoText($('shareCopy'), 'check', 'Skopírované'); setTimeout(() => { setIcoText($('shareCopy'), 'copy', 'Kopírovať odkaz'); }, 1500); });

// closing / updating: the library saves itself – just flush pending changes
// ---------- digital slate (klapka) ----------
if (window.Slate) {
  Slate.defaultMode = 'log';               // the Mac on the desk: just note that there was a slate
  Slate.host = {
    exactFrames: () => (window.__pl && window.__pl.on ? window.__pl.frames() + 0.5 : (msSinceMidnight() + offsetMs) / FRAME_MS),
    fps: () => FPS, frameMs: () => FRAME_MS, tc: (f) => framesToTc(f),
    meta: () => ({ project: lib ? lib.name : '', sequence: sequenceName(), day: shootDay(), date: fmtDate(dayDate()) }),
    log: (tc, label, note) => {
      const e = { id: nextId++, uid: newUid(), src: 'slate', tc, label, note };
      insertEntry(e); activeUid = e.uid; setDirty(true); render(e.id);
      status(`${label} ${tc} – ${note}`); LOG('info', 'klapka', `${tc} ${note}`);
      return e.uid;
    },
    update: (uid, note) => {
      const e = entries.find((x) => x.uid === uid); if (!e) return;
      e.note = note; setDirty(true); render(e.id);
    },
    remove: (uid) => {
      const e = entries.find((x) => x.uid === uid); if (!e) return;
      rememberDeleted(e); entries = entries.filter((x) => x.uid !== uid); setDirty(true); render();
    },
    setVolume: () => (window.api.setVolume ? window.api.setVolume(100) : Promise.resolve(null)),
    restoreVolume: (v) => { if (window.api.setVolume && v != null) window.api.setVolume(v); }
  };
  $('btnSlate').addEventListener('click', () => Slate.open());
  $('btnSlate').addEventListener('contextmenu', (ev) => { ev.preventDefault(); openSettings('slate'); });
  const slateTip = () => { $('btnSlate').title = (Slate.mode() === 'log' ? 'Klapka: zapíše KLAPKA do logu' : 'Klapka: digitálna klapka (pípne 3× a blikne)') + ' · pravé tlačidlo = nastavenia klapky'; };
  slateTip(); $('setOk').addEventListener('click', () => setTimeout(slateTip, 50));
}
window.__isDirty = async () => { if (lib) await saveLibrary(); return false; };
window.__saveForClose = () => saveLibrary();

updateSyncLabel();
renderQuick();
updateLabelList();
render();
setDirty(false);
requestAnimationFrame(tick);
// open the last library, or offer to create one
(async () => {
  const r = await window.api.lastLibrary();
  if (r && r.ok) setLibrary(r.data, r.filePath); else { renderLibUi(); showWelcome(); }
  // scenarios opened from the Finder / command line before the window was ready
  // the scenario module (rundown.js) loads after this file – wait for it before asking for files from the Finder
  for (let i = 0; i < 100 && !window.rdOpen; i++) await new Promise((r) => setTimeout(r, 50));
  if (window.api.pendingRundown) for (const f of await window.api.pendingRundown()) {
    try { if (window.rdOpen) await window.rdOpen(f); } catch (e) { status('Scenár sa nedá otvoriť: ' + e.message); LOG('error', 'rundown', e.stack || e.message); }
  }
})();
