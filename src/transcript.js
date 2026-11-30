'use strict';
// Live transcript window: shows the running speech-to-text with timecodes; the user logs a TC
// and then clicks a line (or types) to fill the note of that entry. All data lives in the main window.
const FPS = 25, FRAME_MS = 40, DAY_FRAMES = 86400 * FPS;
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const tcStr = (f) => { f = ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES; const s = Math.floor(f / FPS); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f % FPS)}`; };
const tcF = (tc) => { const p = String(tc).split(':').map(Number); return p.length === 4 ? ((p[0] * 60 + p[1]) * 60 + p[2]) * FPS + p[3] : 0; };

let st = { offsetMs: 0, labels: [], transcript: [], active: null, recent: [], suggestions: [], keys: {}, prefs: {}, ai: { running: false, text: 'Prepis vypnutý', cls: '' }, names: '' };
let follow = true;
let editingUid = null;      // entry whose note is being typed (do not overwrite while typing)
const used = new Set();

function frames() {
  const d = new Date();
  const ms = ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();
  const f = Math.floor((ms + st.offsetMs) / FRAME_MS);
  return ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
}
let last = '';
(function tick() { const t = tcStr(frames()); if (t !== last) { $('tc').textContent = t; last = t; } requestAnimationFrame(tick); })();

function send(cmd) { window.api.twSend(cmd); }

function renderLines() {
  const box = $('lines');
  const list = st.transcript;
  if (!list.length) return;
  const af = st.active ? tcF(st.active.tc) : null;
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
  box.innerHTML = '';
  for (const t of list) {
    const d = document.createElement('div');
    const near = af !== null && t.f >= af - 15 * FPS && t.f <= af + 10 * FPS;
    d.className = 'ln' + (near ? ' near' : '') + (used.has(t.f + t.text) ? ' used' : '');
    const a = document.createElement('span'); a.className = 't'; a.textContent = t.tc;
    const b = document.createElement('span'); b.textContent = t.text;
    d.append(a, b);
    d.addEventListener('click', (ev) => useLine(t, ev.shiftKey, d));
    box.appendChild(d);
  }
  if (follow || atBottom) box.scrollTop = box.scrollHeight;
}

function useLine(t, append, el) {
  if (!st.active) {   // nothing logged yet → log at the line's own timecode
    send({ type: 'logAt', tc: t.tc, note: t.text });
    return;
  }
  const cur = $('note').value.trim();
  const note = append && cur ? `${cur} ${t.text}` : t.text;
  $('note').value = note;
  send({ type: 'setNote', uid: st.active.uid, note, mode: 'set' });
  used.add(t.f + t.text);
  el.classList.add('used', 'flash');
}

function renderActive() {
  const a = st.active;
  $('atc').textContent = a ? a.tc : '—';
  $('alab').textContent = a && a.label ? a.label : '';
  const n = $('note');
  n.disabled = !a;
  n.placeholder = a ? 'Napíšte poznámku alebo kliknite na vetu v prepise…' : 'Najprv zapíšte timecode…';
  if (a && (editingUid !== a.uid || document.activeElement !== n)) { n.value = a.note; editingUid = a.uid; }
  const sel = $('pick'); sel.innerHTML = '';
  for (const e of st.recent) {
    const o = document.createElement('option'); o.value = e.uid;
    o.textContent = `${e.tc} ${e.label ? '· ' + e.label + ' ' : ''}${e.note ? '– ' + e.note.slice(0, 30) : ''}`;
    if (a && e.uid === a.uid) o.selected = true;
    sel.appendChild(o);
  }
}
function renderQuick() {
  const q = $('quick'); q.innerHTML = '';
  st.labels.forEach((l, i) => {
    const b = document.createElement('button'); b.textContent = l; b.title = `Zapísať TC so štítkom ${l}` + (i < 9 ? ` (kláves ${i + 1})` : '');
    b.addEventListener('click', () => doLog(l)); q.appendChild(b);
  });
}
function renderAi() {
  $('aiText').textContent = st.ai.text; $('aiDot').className = 'dot ' + st.ai.cls;
  $('aiBtn').textContent = st.ai.running ? '■ Zastaviť prepis' : '▶ Spustiť prepis';
}
let lastSug = '';
function renderSugs() {
  const key = JSON.stringify(st.suggestions) + (st.active ? st.active.uid : '');
  if (key === lastSug) return; lastSug = key;
  const box = $('sugs');
  const list = (st.suggestions || []).slice().sort((a, b) => b.f - a.f);
  $('sideBtn').textContent = '✨' + (list.filter((x) => x.state === 'new').length ? ' ' + list.filter((x) => x.state === 'new').length : '');
  if (!list.length) return;
  box.innerHTML = '';
  for (const g of list) {
    const d = document.createElement('div'); d.className = 'sug ' + g.state;
    d.innerHTML = '<div class="h"><span class="st"></span><span class="k"></span></div><div class="n"></div>';
    d.querySelector('.st').textContent = g.tc; d.querySelector('.k').textContent = g.kind; d.querySelector('.n').textContent = g.note;
    if (g.state === 'new') {
      const b = document.createElement('div'); b.className = 'b';
      const mk = (t, title, fn) => { const x = document.createElement('button'); x.textContent = t; x.title = title; x.addEventListener('click', fn); b.appendChild(x); };
      mk('+ Zápis', 'Nový zápis s týmto timecodom a textom', () => send({ type: 'sugAccept', id: g.id }));
      if (st.active) mk('→ Do poznámky', 'Vložiť text do poznámky aktívneho zápisu', () => send({ type: 'sugToNote', id: g.id }));
      mk('✕', 'Zahodiť', () => send({ type: 'sugDismiss', id: g.id }));
      d.appendChild(b);
    }
    box.appendChild(d);
  }
}
function renderSettings() {
  $('kOpenS').textContent = st.keys && st.keys.openai ? 'uložený ✓' : '';
  $('kAntS').textContent = st.keys && st.keys.anthropic ? 'uložený ✓' : '';
  $('usage').textContent = (st.keys && st.keys.usage) || '';
  if (document.activeElement !== $('chan')) $('chan').value = (st.prefs && st.prefs.channel) || 'mix';
  if (document.activeElement !== $('focus')) $('focus').value = (st.prefs && st.prefs.focus) || '';
}
async function listDevices() {
  const sel = $('dev'); let devs = [];
  try { devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch (_) {}
  sel.innerHTML = '';
  devs.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `Vstup ${i + 1}`; if (st.prefs && d.deviceId === st.prefs.deviceId) o.selected = true; sel.appendChild(o); });
  if (!devs.length) sel.innerHTML = '<option>Žiadny zvukový vstup</option>';
}

let lastLabels = '';
window.api.onTwState((s) => {
  if (s.levelOnly) { $('lvl').style.width = s.level + '%'; return; }
  const prevLen = st.transcript.length, prevActive = st.active && st.active.uid;
  st = s;
  $('names').textContent = s.names || 'Živý prepis';
  if (JSON.stringify(s.labels) !== lastLabels) { lastLabels = JSON.stringify(s.labels); renderQuick(); }
  renderAi();
  renderActive();
  renderSugs();
  renderSettings();
  if (s.transcript.length !== prevLen || (s.active && s.active.uid) !== prevActive) renderLines();
  if (s.active && s.active.uid !== prevActive && justLogged) { justLogged = false; $('note').focus(); }
});

let justLogged = false;
function doLog(label) { justLogged = true; send({ type: 'log', label: label || '' }); }
$('logBtn').addEventListener('click', () => doLog(''));
$('aiBtn').addEventListener('click', () => {
  if (!st.ai.running && !(st.keys && st.keys.openai)) { openSettings(); return; }
  send({ type: st.ai.running ? 'aiStop' : 'aiStart' });
});
function openSettings() { $('settings').classList.remove('hidden'); send({ type: 'aiRefresh' }); listDevices(); }
$('setBtn').addEventListener('click', openSettings);
$('closeSet').addEventListener('click', () => $('settings').classList.add('hidden'));
$('settings').addEventListener('mousedown', (e) => { if (e.target.id === 'settings') $('settings').classList.add('hidden'); });
$('dev').addEventListener('change', (e) => send({ type: 'aiPrefs', deviceId: e.target.value }));
$('chan').addEventListener('change', (e) => send({ type: 'aiPrefs', channel: e.target.value }));
$('focus').addEventListener('input', (e) => send({ type: 'aiPrefs', focus: e.target.value }));
$('saveKeys').addEventListener('click', () => {
  const k = { type: 'aiKeys' };
  if ($('kOpen').value.trim()) k.openai = $('kOpen').value.trim();
  if ($('kAnt').value.trim()) k.anthropic = $('kAnt').value.trim();
  send(k); $('kOpen').value = ''; $('kAnt').value = '';
});
$('sideBtn').addEventListener('click', () => {
  const sd = $('side'); sd.classList.toggle('hidden'); $('sideBtn').classList.toggle('on', !sd.classList.contains('hidden'));
  try { localStorage.setItem('twSide', sd.classList.contains('hidden') ? '0' : '1'); } catch (_) {}
});
try { if (localStorage.getItem('twSide') === '0') { $('side').classList.add('hidden'); $('sideBtn').classList.remove('on'); } } catch (_) {}
$('pinBtn').addEventListener('click', async () => {
  const on = await window.api.twOnTop(!$('pinBtn').classList.contains('on'));
  $('pinBtn').classList.toggle('on', on);
});
window.api.twCfg().then((c) => $('pinBtn').classList.toggle('on', c.onTop !== false));
$('pick').addEventListener('change', (e) => send({ type: 'activate', uid: e.target.value }));
$('note').addEventListener('input', () => { if (st.active) send({ type: 'setNote', uid: st.active.uid, note: $('note').value, mode: 'set' }); });
$('note').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('note').blur(); }
  if (e.key === 'Escape') $('note').blur();
});
document.addEventListener('mouseup', () => { const a = document.activeElement; if (a && a.tagName === 'BUTTON') a.blur(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { $('settings').classList.add('hidden'); }
  const typing = document.activeElement && ['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement.tagName);
  if (typing || !$('settings').classList.contains('hidden')) return;
  if (e.code === 'Space') { e.preventDefault(); doLog(''); }
  if (/^Digit[1-9]$/.test(e.code) && !e.metaKey && !e.ctrlKey) {
    const i = Number(e.code.slice(5)) - 1; if (i < st.labels.length) { e.preventDefault(); doLog(st.labels[i]); }
  }
});
const box = $('lines');
box.addEventListener('scroll', () => {
  follow = box.scrollTop + box.clientHeight >= box.scrollHeight - 40;
  $('follow').style.display = follow ? 'none' : 'block';
});
$('follow').addEventListener('click', () => { follow = true; box.scrollTop = box.scrollHeight; $('follow').style.display = 'none'; });

send({ type: 'hello' });
