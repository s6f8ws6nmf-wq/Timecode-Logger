'use strict';
const FPS = 25;
const FRAME_MS = 1000 / FPS;              // 40 ms
const DAY_FRAMES = 24 * 3600 * FPS;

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
  const f = Math.floor((msSinceMidnight() + offsetMs) / FRAME_MS);
  return ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
}
function framesToTc(f) {
  f = ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
  const ff = f % FPS, s = Math.floor(f / FPS);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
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
  return ((h * 60 + m) * 60 + s) * FPS + f;
}
function saveOffset() {
  try { localStorage.setItem('tcOffsetMs', String(offsetMs)); } catch (_) {}
  updateSyncLabel();
  pushState();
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
  if (tag) tag.textContent = (typeof ltc !== 'undefined' && ltc.locked) ? 'LTC' : 'FREERUN';
  if (typeof ltc !== 'undefined') {
    if (ltc.locked) { $('syncMode').textContent = '🔒 TENTACLE LTC'; return; }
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
  $('btnEditQuick').textContent = editQuick ? 'Hotovo' : 'Upraviť tlačidlá';
  $('btnEditQuick').classList.toggle('primary', editQuick);
}

// ---------- Project state ----------
let entries = [];
let filePath = null;
let dirty = false;
let created = new Date().toISOString();
let nextId = 1;

function setDirty(v) {
  dirty = v;
  $('dirtyMark').classList.toggle('on', v);
  const name = projectName();
  document.title = (v ? '• ' : '') + name + ' — Timecode Logger';
  pushState();
}
function projectName() { return $('projectName').value.trim() || 'Bez názvu'; }
function status(msg) { $('status').textContent = msg; }
function safeFileName(s) { return s.replace(/[\/\\:*?"<>|]/g, '-').trim() || 'Projekt'; }
function sequenceName() { return $('sequenceName').value.trim(); }
function shootDay() { return $('shootDay').value.trim(); }
// File name for saving/exports: SEKVENCIA_VYROBNYDEN_PROJEKT (empty parts are skipped)
function exportBase() {
  const parts = [sequenceName(), shootDay(), $('projectName').value.trim()]
    .map((p) => p.replace(/[\/\\:*?"<>|]/g, '-').trim()).filter(Boolean);
  return parts.length ? parts.join('_') : 'Projekt';
}

// ---------- Table ----------
// Re-rendering must not disturb what the user is typing on the Mac (phone updates arrive any time).
function render(newId) {
  const a = document.activeElement;
  let keep = null;
  if (a && a.tagName === 'INPUT') {
    const tr = a.closest('tr[data-id]');
    if (tr) keep = { id: tr.dataset.id, cls: a.className.split(' ')[0], value: a.value, s: a.selectionStart, e: a.selectionEnd };
  }
  renderTable(newId);
  if (keep) {
    const el = document.querySelector(`tr[data-id="${keep.id}"] input.${keep.cls}`);
    if (el) {
      el.value = keep.value;
      el.focus();
      try { el.setSelectionRange(keep.s, keep.e); } catch (_) {}
    }
  }
}
function renderTable(newId) {
  const tbody = $('rows');
  tbody.innerHTML = '';
  entries.forEach((e, i) => {
    const tr = document.createElement('tr');
    tr.dataset.id = e.id;
    if (e.id === newId) tr.classList.add('new');

    const tdN = document.createElement('td'); tdN.className = 'c-n'; tdN.textContent = i + 1;
    if (e.src === 'phone') { tdN.classList.add('from-phone'); tdN.title = 'Zapísané z iPhonu'; }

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
      if (v !== e.tc) { e.tc = v; setDirty(true); status(`Záznam ${i + 1}: timecode upravený na ${v}`); }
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
    labIn.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === 'Escape') labIn.blur(); });
    tdLab.appendChild(labIn);

    const tdNote = document.createElement('td'); tdNote.className = 'c-note';
    const noteIn = document.createElement('input');
    noteIn.className = 'note'; noteIn.value = e.note; noteIn.placeholder = 'Poznámka…';
    noteIn.addEventListener('input', () => { e.note = noteIn.value; setDirty(true); });
    noteIn.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === 'Escape') noteIn.blur();
    });
    tdNote.appendChild(noteIn);

    const tdAct = document.createElement('td'); tdAct.className = 'c-act';
    const del = document.createElement('button');
    del.className = 'del'; del.textContent = '✕'; del.title = 'Vymazať záznam';
    del.addEventListener('click', () => {
      entries = entries.filter((x) => x.id !== e.id);
      setDirty(true); render(); status(`Záznam ${e.tc} vymazaný.`);
    });
    tdAct.appendChild(del);

    tr.append(tdN, tdTc, tdLab, tdNote, tdAct);
    tbody.appendChild(tr);
  });
  $('empty').style.display = entries.length ? 'none' : 'block';
  $('addZone').style.display = entries.length ? 'block' : 'none';
  $('count').textContent = `${entries.length} ${entries.length === 1 ? 'záznam' : (entries.length >= 2 && entries.length <= 4 ? 'záznamy' : 'záznamov')}`;
}

function logTc(label, srcBtn) {
  const tc = framesToTc(currentFrames());   // capture immediately
  if (typeof label !== 'string') label = '';
  const e = { id: nextId++, uid: newUid(), tc, label, note: '' };
  entries.push(e);
  setDirty(true);
  render(e.id);
  const btn = srcBtn || $('btnLog');
  btn.classList.remove('flash'); void btn.offsetWidth; btn.classList.add('flash');
  const row = document.querySelector(`tr[data-id="${e.id}"]`);
  if (row) {
    row.scrollIntoView({ block: 'nearest' });
    row.querySelector('input.note').focus();
  }
  status(`Zapísaný timecode ${tc}` + (label ? ` · ${label}` : ''));
}

// ---------- Project I/O ----------
function projectData() {
  return {
    app: 'TimecodeLogger', version: 1, fps: FPS,
    name: projectName(), sequence: sequenceName(), shootDay: shootDay(), created, modified: new Date().toISOString(),
    entries: entries.map(({ uid, tc, label, note, src }) => ({ uid, tc, label: label || '', note, ...(src ? { src } : {}) }))
  };
}
function buildTxt() {
  const now = new Date();
  const d = `${now.getDate()}.${now.getMonth() + 1}.${now.getFullYear()}`;
  const lines = [
    `Projekt: ${projectName()}`,
    ...(sequenceName() ? [`Sekvencia: ${sequenceName()}`] : []),
    ...(shootDay() ? [`Výrobný deň: ${shootDay()}`] : []),
    `Export: ${d} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    `Timecode: PAL 25 fps`,
    `Počet záznamov: ${entries.length}`,
    '-'.repeat(60)
  ];
  const w = Math.max(0, ...entries.map((e) => (e.label || '').length));
  entries.forEach((e, i) => {
    const parts = [String(i + 1).padStart(3, '0'), e.tc];
    if (w) parts.push((e.label || '').padEnd(w));
    parts.push(e.note);
    lines.push(parts.join('  ').trimEnd());
  });
  return lines.join('\n') + '\n';
}

async function save(saveAs = false, askExport = true) {
  document.activeElement && document.activeElement.blur(); // commit pending edits
  const r = await window.api.saveProject({ data: projectData(), filePath, saveAs, suggestedName: exportBase() });
  if (!r.ok) { status('Uloženie zrušené.'); return false; }
  filePath = r.filePath; setDirty(false);
  status('Uložené: ' + filePath);
  if (askExport) {
    const choice = await window.api.askExport();
    if (choice === 'txt') await exportTxt();
    if (choice === 'avid') await exportAvid();
    if (choice === 'premiere') await exportPremiere();
    if (choice === 'resolve') await exportResolve();
  }
  return true;
}
async function exportTxt() {
  document.activeElement && document.activeElement.blur();
  const r = await window.api.exportTxt({ text: buildTxt(), suggestedName: exportBase() });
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
  return entries.map((e) => {
    const comment = [clean(e.label), clean(e.note)].filter(Boolean).join(' - ') || clean(e.tc);
    return ['TCLogger', e.tc, 'V1', avidColor(e.label), comment, '1'].join('\t');
  }).join('\n') + '\n';
}
async function exportAvid() {
  document.activeElement && document.activeElement.blur();
  if (!entries.length) { status('Žiadne záznamy na export.'); return; }
  const r = await window.api.exportTxt({ text: buildAvid(), suggestedName: exportBase(), title: 'Exportovať Avid markery' });
  if (r.ok) status('Avid markery exportované: ' + r.filePath);
}

// ---------- Adobe Premiere Pro: FCP7 XML (xmeml) sequence with sequence markers ----------
const xmlEsc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const oneLine = (s) => String(s || '').replace(/[\t\r\n]+/g, ' ').trim();
function sortedEntries() {
  return entries.map((e) => ({ ...e, f: parseTc(e.tc) ?? 0 })).sort((a, b) => a.f - b.f);
}
function buildPremiere() {
  const list = sortedEntries();
  const hourF = 3600 * FPS;
  const start = Math.floor(list[0].f / hourF) * hourF;          // sequence starts on the full hour (e.g. 10:00:00:00)
  const dur = list[list.length - 1].f - start + 60 * FPS;       // + 1 min tail
  const rate = '<rate><timebase>25</timebase><ntsc>FALSE</ntsc></rate>';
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
      <displayformat>NDF</displayformat>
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
  const lines = [`TITLE: ${oneLine(exportBase())}`, 'FCM: NON-DROP FRAME', ''];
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
  if (!entries.length) { status('Žiadne záznamy na export.'); return; }
  const cfg = {
    premiere: { text: buildPremiere, ext: 'xml', filterName: 'Premiere Pro XML', suffix: 'Premiere markers', title: 'Exportovať markery pre Premiere Pro', label: 'Premiere Pro' },
    resolve: { text: buildResolve, ext: 'edl', filterName: 'EDL', suffix: 'Resolve markers', title: 'Exportovať markery pre DaVinci Resolve', label: 'DaVinci Resolve' }
  }[kind];
  const r = await window.api.exportTxt({ text: cfg.text(), suggestedName: exportBase(), title: cfg.title, ext: cfg.ext, filterName: cfg.filterName });
  if (r.ok) status(`Markery pre ${cfg.label} exportované: ${r.filePath}`);
}
const exportPremiere = () => exportMarkers('premiere');
const exportResolve = () => exportMarkers('resolve');

async function confirmDiscard() {
  if (!dirty) return true;
  const r = await window.api.confirm({
    message: 'Projekt obsahuje neuložené zmeny.',
    detail: 'Chcete ich uložiť?',
    buttons: ['Uložiť', 'Neukladať', 'Zrušiť']
  });
  if (r === 2) return false;
  if (r === 0) return await save(false, false);
  return true;
}
async function newProject() {
  if (!(await confirmDiscard())) return;
  entries = []; filePath = null; created = new Date().toISOString();
  $('projectName').value = 'Nový projekt';
  $('sequenceName').value = ''; $('shootDay').value = '';
  render(); setDirty(false); status('Nový projekt.');
}
async function openProject() {
  if (!(await confirmDiscard())) return;
  const r = await window.api.openProject();
  if (!r.ok) return;
  const d = r.data || {};
  entries = (d.entries || []).map((e) => ({ id: nextId++, uid: e.uid || newUid(), src: e.src, tc: framesToTc(parseTc(e.tc) ?? 0), label: e.label || '', note: e.note || '' }));
  $('projectName').value = d.name || 'Projekt';
  $('sequenceName').value = d.sequence || ''; $('shootDay').value = d.shootDay || '';
  created = d.created || new Date().toISOString();
  filePath = r.filePath;
  render(); setDirty(false); status('Otvorené: ' + filePath);
}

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
function isTyping() {
  const a = document.activeElement;
  return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');
}
function modalOpen() { return !$('modal').classList.contains('hidden'); }

document.addEventListener('keydown', (ev) => {
  if (!$('phoneModal').classList.contains('hidden')) { if (ev.key === 'Escape') closePhone(); return; }
  if (!$('ltcModal').classList.contains('hidden')) { if (ev.key === 'Escape') closeLtc(); return; }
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
$('btnNew').addEventListener('click', newProject);
$('btnOpen').addEventListener('click', openProject);
$('btnSave').addEventListener('click', () => save(false));
$('btnMarkers').addEventListener('click', async () => {
  const r = $('btnMarkers').getBoundingClientRect();
  const choice = await window.api.markerMenu({ x: r.left, y: r.bottom + 4 });
  if (choice === 'txt') exportTxt();
  if (choice === 'avid') exportAvid();
  if (choice === 'premiere') exportPremiere();
  if (choice === 'resolve') exportResolve();
});
$('btnSetTc').addEventListener('click', openSetTc);
$('btnTod').addEventListener('click', () => { offsetMs = 0; saveOffset(); status('Synchronizované na systémový čas dňa.'); });
$('btnZero').addEventListener('click', () => { setTcNow(0); status('Timecode beží od 00:00:00:00.'); });
$('setTcOk').addEventListener('click', applySetTc);
$('setTcCancel').addEventListener('click', closeSetTc);
$('setTcInput').addEventListener('input', (e) => e.target.classList.toggle('bad', parseTc(e.target.value) === null));
$('modal').addEventListener('mousedown', (e) => { if (e.target.id === 'modal') closeSetTc(); });
['projectName', 'sequenceName', 'shootDay'].forEach((id) => {
  $(id).addEventListener('input', () => setDirty(true));
  $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
});
document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
  offsetMs += Number(b.dataset.nudge) * 1000; saveOffset();
}));
document.querySelectorAll('[data-nudge-f]').forEach((b) => b.addEventListener('click', () => {
  offsetMs += Number(b.dataset.nudgeF) * FRAME_MS; saveOffset();
}));

window.api.onMenu((cmd) => {
  if (modalOpen() && cmd !== 'setTc') return;
  ({
    new: newProject, open: openProject, save: () => save(false), saveAs: () => save(true),
    export: exportTxt, exportAvid, exportPremiere, exportResolve, log: () => logTc(), setTc: openSetTc,
    phone: openPhone,
    ltc: openLtc,
    tod: () => { offsetMs = 0; saveOffset(); status('Synchronizované na systémový čas dňa.'); }
  }[cmd] || (() => {}))();
});

// ---------- iPhone companion ----------
function newUid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 9); }
let pushTimer = null;
function pushState() {
  if (!window.api || !window.api.pushState) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    window.api.pushState({
      offsetMs, labels: labels.slice(),
      project: $('projectName').value.trim(), sequence: sequenceName(), day: shootDay(),
      entries: entries.map(({ uid, tc, label, note, src }) => ({ uid, tc, label: label || '', note: note || '', src: src || 'mac' }))
    });
  }, 80);
}

const earlyUpdates = new Map();   // updates that arrived before their entry (possible over the internet relay)
const deletedUids = new Set();     // deleted on the phone – ignore late/duplicate deliveries
function applyRemoteOps(ops) {
  let changed = false, lastNew = null, delMsg = null;
  for (const op of ops) {
    if (!op || typeof op.uid !== 'string') continue;
    const existing = entries.find((x) => x.uid === op.uid);
    if (op.type === 'delete') {
      deletedUids.add(op.uid);
      if (existing) { entries = entries.filter((x) => x.uid !== op.uid); changed = true; delMsg = `📱 Z iPhonu vymazané: ${existing.tc}` + (existing.note ? ` – ${existing.note}` : ''); }
      continue;
    }
    if (deletedUids.has(op.uid)) continue;
    if (op.type === 'log') {
      if (existing) {                       // re-sent after a lost reply – just merge text
        if (typeof op.note === 'string' && op.note && op.note !== existing.note) { existing.note = op.note; changed = true; }
        continue;
      }
      const f = parseTc(op.tc);
      if (f === null) continue;
      const e = { id: nextId++, uid: op.uid, src: 'phone', tc: framesToTc(f), label: op.label || '', note: op.note || '' };
      // keep table in timecode order around the insertion point (offline notes may arrive late)
      let idx = entries.length;
      while (idx > 0 && (parseTc(entries[idx - 1].tc) ?? 0) > f) idx--;
      const early = earlyUpdates.get(op.uid);
      if (early) {
        if (typeof early.note === 'string') e.note = early.note;
        if (typeof early.label === 'string') e.label = early.label;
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
      if (typeof op.tc === 'string' && parseTc(op.tc) !== null) existing.tc = framesToTc(parseTc(op.tc));
      changed = true;
    }
  }
  if (!changed) return;
  dirty = true; setDirty(true);
  render(lastNew ? lastNew.id : undefined);
  if (lastNew) status(`📱 Z iPhonu: ${lastNew.tc}` + (lastNew.label ? ` · ${lastNew.label}` : '') + (lastNew.note ? ` – ${lastNew.note}` : ''));
  else status(delMsg || '📱 Úprava z iPhonu');
}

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
  if (ind) { ind.textContent = relayState === 'online' ? '🌐' : '🌐✕'; ind.title = txt; ind.className = relayState; }
}
function closePhone() { $('phoneModal').classList.add('hidden'); }
function setPhoneCount(n) {
  const el = $('phoneCount');
  el.textContent = n ? `📱 ${n === 1 ? 'iPhone pripojený' : n + ' zariadenia pripojené'}` : '';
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
  if (m.f >= 25 || m.drop) {
    if (!ltc.warned) setLtcState('Tentacle nevysiela 25 fps – v Tentacle Setup nastavte 25 fps', 'err');
    ltc.warned = true; return;
  }
  ltc.warned = false;
  const f = ((m.h * 60 + m.m) * 60 + m.s) * FPS + m.f;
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
    if (!ltc.locked) { ltc.locked = true; status('🔒 Timecode synchronizovaný z Tentacle: ' + framesToTc(f + 1)); }
    ltc.lastLockAt = Date.now();
    setLtcState('🔒 synchronizované – prijímam LTC 25 fps', 'locked');
  } else if (!ltc.locked) {
    setLtcState('prijímam LTC, overujem…', 'wait');
  }
}
setInterval(() => {
  if (ltc.running && ltc.locked && Date.now() - ltc.lastFrameAt > 1000) {
    ltc.locked = false;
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

window.__isDirty = () => dirty;
window.__saveForClose = () => save(false, false);

updateSyncLabel();
renderQuick();
updateLabelList();
render();
setDirty(false);
requestAnimationFrame(tick);
