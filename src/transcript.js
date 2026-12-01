'use strict';
const LOG = (level, area, msg) => { try { window.api.log(level, area, msg); } catch (_) {} };
window.addEventListener('error', (e) => LOG('error', 'okno', `${e.message} @ ${(e.filename || '').split('/').pop()}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => LOG('error', 'okno', 'promise: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)));
// Live transcript window: shows the running speech-to-text with timecodes; the user logs a TC
// and then clicks a line (or types) to fill the note of that entry. All data lives in the main window.
// frame rate comes from the main window (st.rate = { nom, real, drop })
let FPS = 25, FRAME_MS = 40, DROP = 0, DAY_FRAMES = 86400 * 25;
function setRate(r) {
  if (!r) return;
  FPS = r.nom; FRAME_MS = 1000 / r.real; DROP = r.drop ? (r.nom === 60 ? 4 : 2) : 0;
  DAY_FRAMES = FPS * 86400 - DROP * (1440 - 144);
}
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const tcStr = (f) => {
  f = ((f % DAY_FRAMES) + DAY_FRAMES) % DAY_FRAMES;
  if (DROP) { const per10 = FPS * 600 - 9 * DROP, perMin = FPS * 60 - DROP, d = Math.floor(f / per10), m = f % per10; f += 9 * DROP * d + (m > DROP ? DROP * Math.floor((m - DROP) / perMin) : 0); }
  const s = Math.floor(f / FPS);
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${DROP ? ';' : ':'}${pad(f % FPS)}`;
};
const tcF = (tc) => {
  const p = String(tc).split(/[:;]/).map(Number);
  if (p.length !== 4) return 0;
  const mins = p[0] * 60 + p[1];
  return (mins * 60 + p[2]) * FPS + p[3] - DROP * (mins - Math.floor(mins / 10));
};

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
    const del = document.createElement('button'); del.className = 'ln-del'; del.title = 'Zmazať túto vetu z prepisu'; del.innerHTML = ico('x');
    del.addEventListener('click', (ev) => { ev.stopPropagation(); send({ type: 'trDelete', f: t.f, text: t.text }); d.remove(); });
    d.append(a, b, del);
    d.title = 'Klik = zapísať do logu s timecodom vety · ⌥+klik = vložiť do poznámky vybraného zápisu (⌥⇧ = pripojiť)';
    d.addEventListener('click', (ev) => useLine(t, ev, d));
    box.appendChild(d);
  }
  if (follow || atBottom) box.scrollTop = box.scrollHeight;
}

// click = a new log entry at the sentence's timecode; ⌥+click = into the note of the selected entry (⌥⇧ appends)
function useLine(t, ev, el) {
  if (!ev.altKey || !st.active) {
    send({ type: 'logAt', tc: t.tc, note: t.text });
    used.add(t.f + t.text); el.classList.add('used', 'flash');
    return;
  }
  const append = ev.shiftKey;
  const cur = $('note').value.trim();
  const note = append && cur ? `${cur} ${t.text}` : t.text;
  $('note').value = note;
  send({ type: 'setNote', uid: st.active.uid, note, mode: 'set', fromTr: true });
  $('note').blur();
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
  setIcoText($('aiBtn'), st.ai.running ? 'stop' : 'play', st.ai.running ? 'Zastaviť prepis' : 'Spustiť prepis');
}
let lastSug = '';
function renderSugs() {
  const key = JSON.stringify(st.suggestions) + (st.active ? st.active.uid : '');
  if (key === lastSug) return; lastSug = key;
  const box = $('sugs');
  const list = (st.suggestions || []).slice().sort((a, b) => b.f - a.f);
  setIcoText($('sideBtn'), 'sparkles', list.filter((x) => x.state === 'new').length ? String(list.filter((x) => x.state === 'new').length) : '');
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
let aesList = [];
async function loadAes() {
  aesList = await window.api.aes67List();
  const sel = $('aesStream'); sel.innerHTML = '';
  const cur = st.prefs && st.prefs.aes;
  if (!aesList.length) sel.innerHTML = '<option value="">Hľadám Dante/AES67 streamy v sieti…</option>';
  aesList.forEach((s) => {
    const o = document.createElement('option'); o.value = s.key;
    o.textContent = `${s.name || 'Stream'} – ${s.group}:${s.port} · ${s.channels} kan. · ${s.encoding}/${Math.round(s.rate / 1000)} kHz`;
    if (cur && cur.group === s.group && cur.port === s.port) o.selected = true;
    sel.appendChild(o);
  });
  renderAesChannels();
}
function renderAesChannels() {
  const s = aesList.find((x) => x.key === $('aesStream').value) || (st.prefs && st.prefs.aes);
  const sel = $('aesChan'); sel.innerHTML = '';
  const n = (s && s.channels) || 2;
  for (let i = 1; i <= n; i++) {
    const o = document.createElement('option'); o.value = String(i);
    o.textContent = `Kanál ${i}` + (s && s.labels && s.labels[i - 1] ? ` – ${s.labels[i - 1]}` : '');
    if (String((st.prefs && st.prefs.aesChannel) || '1') === String(i)) o.selected = true;
    sel.appendChild(o);
  }
}
function showSrc() {
  const v = $('src').value;
  $('srcInput').style.display = v === 'input' ? '' : 'none';
  $('srcAes').style.display = v === 'aes67' ? '' : 'none';
  $('srcInferno').style.display = v === 'inferno' ? '' : 'none';
  if (v === 'inferno' && st.prefs) { if (!$('infIp').value) $('infIp').value = st.prefs.danteHost || '192.168.10.122'; if (!$('infPort').value) $('infPort').value = st.prefs.dantePort || '5100'; $('infChan').value = st.prefs.danteChannel || '1'; }
  if (v === 'aes67') loadAes();
}
function showEngine() {
  const paid = $('engine').value === 'openai', groq = $('engine').value === 'groq', apple = $('engine').value === 'apple';
  $('paidKeys').style.display = paid ? '' : 'none';
  $('groqKey').style.display = ''; $('groqHelp').style.display = '';   // Groq key also powers the free suggestions
  $('modelRow').style.display = paid || groq || apple ? 'none' : '';
  $('privacy').firstChild.textContent = apple
    ? 'Prepis robí rozpoznávanie reči od Apple (ako diktovanie v Macu) – zadarmo, bez účtu. Zvuk sa posiela na servery Apple. Prvýkrát sa macOS opýta na povolenie. '
    : groq
    ? 'Zvuk sa posiela na prepis do služby Groq (bezplatný účet). Kľúč sa ukladá šifrovane v aplikácii. '
    : paid
    ? 'Zvuk sa posiela na prepis do OpenAI (platené). Kľúče sa ukladajú šifrovane v aplikácii. '
    : 'Bezplatný prepis beží celý vo vašom Macu – nič sa neposiela na internet. Model sa pri prvom spustení raz stiahne. ';
}
function renderSettings() {
  if (st.prefs) {
    if (document.activeElement !== $('engine')) $('engine').value = st.prefs.engine || 'apple';
    if (document.activeElement !== $('model')) $('model').value = st.prefs.model || 'base';
    showEngine();
  }
  if (st.local && st.local.models) $('modelS').textContent = st.local.models[$('model').value] ? 'stiahnutý ✓' : '';
  if (document.activeElement !== $('src') && st.prefs) { $('src').value = st.prefs.source || 'mic'; }
  if (st.prefs) $('autoLog').checked = st.prefs.autoLog === '1';
  if (st.keys && st.keys.keyErr) $('kOpenS').textContent = 'zadajte znova';
  $('kOpenS').textContent = st.keys && st.keys.openai ? 'uložený ✓' : '';
  $('kGroqS').textContent = st.keys && st.keys.groq ? 'uložený ✓' : '';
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
  if (s.openSettings) { openSettings(); return; }
  const prevLen = st.transcript.length, prevActive = st.active && st.active.uid;
  st = s;
  if (s.rate) setRate(s.rate);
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
  if (!st.ai.running && st.prefs && st.prefs.engine === 'openai' && !(st.keys && st.keys.openai)) { openSettings(); return; }
  if (!st.ai.running && st.prefs && st.prefs.engine === 'groq' && !(st.keys && st.keys.groq)) { openSettings(); return; }
  if (!st.ai.running && st.prefs && st.prefs.source === 'aes67' && !(st.prefs.aes && st.prefs.aes.group)) { openSettings(); return; }
  send({ type: st.ai.running ? 'aiStop' : 'aiStart' });
});
function openSettings() { $('settings').classList.remove('hidden'); send({ type: 'aiRefresh' }); listDevices(); setTimeout(showSrc, 100); }
$('src').addEventListener('change', (e) => { send({ type: 'aiPrefs', source: e.target.value }); showSrc(); });
$('engine').addEventListener('change', (e) => { send({ type: 'aiPrefs', engine: e.target.value }); showEngine(); });
$('model').addEventListener('change', (e) => send({ type: 'aiPrefs', model: e.target.value }));
$('aesRefresh').addEventListener('click', loadAes);
// connect by the Dante device's IP address – step by step with a progress bar and diagnosis
const conn = { steps: [] };
function cStart() {
  $('conn').classList.remove('hidden'); $('csteps').innerHTML = ''; conn.steps = [];
  $('cbarFill').className = ''; $('cbarFill').style.width = '0%'; $('devIpState').textContent = '';
}
function cProgress(pct, text) { $('cbarFill').style.width = pct + '%'; if (text) $('cstep').textContent = text; }
function cStep(kind, title, detail) {   // kind: run | ok | warn | err
  if (kind !== 'run') LOG(kind === 'err' ? 'error' : kind === 'warn' ? 'warn' : 'info', 'aes67', `${title} ${detail || ''}`);
  const li = document.createElement('li'); li.className = kind;
  li.innerHTML = '<span class="i"></span><span><b></b> <span class="d"></span></span>';
  li.querySelector('.i').textContent = { run: '⏳', ok: '✓', warn: '⚠', err: '✗' }[kind];
  li.querySelector('b').textContent = title; li.querySelector('.d').textContent = detail || '';
  $('csteps').appendChild(li); return li;
}
function cUpdate(li, kind, detail) { if (kind !== 'run') LOG(kind === 'err' ? 'error' : kind === 'warn' ? 'warn' : 'info', 'aes67', `${li.querySelector('b').textContent} ${detail || ''}`); li.className = kind; li.querySelector('.i').textContent = { run: '⏳', ok: '✓', warn: '⚠', err: '✗' }[kind]; if (detail !== undefined) li.querySelector('.d').textContent = detail; }
function cEnd(ok, text) { $('cbarFill').style.width = '100%'; $('cbarFill').className = ok ? 'ok' : 'err'; $('cstep').textContent = text; $('devIpGo').disabled = false; }

async function connectIp() {
  const ip = $('devIp').value.trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { $('devIpState').className = 'ipstate err'; $('devIpState').textContent = 'Zadajte IP adresu v tvare 192.168.1.50'; return; }
  try { localStorage.setItem('danteIp', ip); } catch (_) {}
  $('devIpGo').disabled = true;
  cStart();
  const first = Number(ip.split('.')[0]);
  if (first >= 224 && first <= 239) {   // multicast stream address typed directly → skip device checks
    cProgress(30, 'Nastavujem multicast stream…');
    await window.api.aes67Add({ group: ip, port: 5004, channels: 2, encoding: 'L24', rate: 48000, name: `Stream ${ip}` });
    await loadAes(); $('aesStream').value = `${ip}:5004`; $('aesStream').dispatchEvent(new Event('change'));
    return testAudio({ group: ip, port: 5004, encoding: 'L24' }, 60);
  }

  // 1) network of this Mac
  cProgress(5, '1/4 Kontrolujem sieť Macu…');
  const nets = await window.api.aes67Net(ip);
  const same = nets.filter((n) => n.same);
  if (!nets.length) {
    cStep('err', 'Sieť Macu:', 'Mac nie je pripojený k žiadnej sieti. Zapojte sieťový kábel do switchu Dante siete.');
    return cEnd(false, 'Nepripojené – Mac nemá sieť');
  }
  if (same.length) cStep('ok', 'Sieť Macu:', `${same[0].address} (${same[0].name}) je v rovnakej sieti ako ${ip}.`);
  else cStep('warn', 'Sieť Macu:', `Mac má adresu ${nets.map((n) => n.address).join(', ')} – nie je v sieti zariadenia ${ip}. Pripojte Mac káblom do switchu Dante siete (alebo do rovnakej VLAN).`);

  // 2) is the device there?
  cProgress(15, '2/4 Overujem, či zariadenie odpovedá…');
  const r = await window.api.aes67Reach(ip);
  if (r === 'yes') cStep('ok', 'Zariadenie:', `${ip} odpovedá.`);
  else if (r === 'unreachable') cStep('err', 'Zariadenie:', `${ip} je z tohto Macu nedostupné (iná sieť). Skontrolujte kábel a IP adresu.`);
  else cStep('warn', 'Zariadenie:', `${ip} neodpovedá na test – to pri Dante zariadeniach nemusí byť chyba, pokračujem.`);

  // 3) SAP announcements – up to 30 s with a moving bar
  cProgress(25, '3/4 Hľadám AES67 stream zo zariadenia…');
  const li = cStep('run', 'Ohlásenia streamov:', 'čakám na ohlásenie (zariadenia ho posielajú každých pár sekúnd)…');
  const t0 = Date.now(); let found = [];
  while (Date.now() - t0 < 30000) {
    found = await window.api.aes67Find(ip, 1000);
    if (found.length) break;
    const sec = Math.round((Date.now() - t0) / 1000);
    cProgress(25 + sec * 1.5, `3/4 Hľadám AES67 stream zo zariadenia… ${sec} / 30 s`);
    const sap = await window.api.aes67Sap();
    cUpdate(li, 'run', sap.total ? `do Macu prichádzajú ohlásenia z ${sap.sources.join(', ')}, zatiaľ nie z ${ip}…` : 'zatiaľ žiadne ohlásenie nedorazilo…');
  }
  if (!found.length) {
    const sap = await window.api.aes67Sap();
    if (sap.total) {
      cUpdate(li, 'err', `Mac vidí AES67 streamy z ${sap.sources.join(', ')}, ale nie z ${ip}. Na tomto zariadení chýba AES67 stream: v Dante Controlleri zapnite AES67 Config: Enabled (reštart) a vytvorte Multicast Flow so zaškrtnutým AES67. Alebo vyberte stream zo zoznamu nižšie.`);
      await loadAes();
    } else {
      cUpdate(li, 'err', `Do Macu nedorazilo žiadne AES67 ohlásenie. Buď Mac nie je v Dante sieti, alebo na zariadení nie je zapnutý AES67 / vytvorený Multicast Flow (Dante Controller → Device View → AES67 Config → Enabled, potom Create Multicast Flow s AES67).`);
    }
    return cEnd(false, 'Nepripojené – stream sa nenašiel');
  }
  await loadAes();
  const best = found.slice().sort((a, b) => b.channels - a.channels)[0];
  $('aesStream').value = best.key; $('aesStream').dispatchEvent(new Event('change'));
  cUpdate(li, 'ok', `nájdený „${best.name || best.group}“ – ${best.channels} kanálov, ${best.encoding}/${Math.round(best.rate / 1000)} kHz (${best.group}:${best.port}).`);
  return testAudio(best, 70);
}

// 4) do audio packets really arrive?
async function testAudio(s, startPct) {
  cProgress(startPct, '4/4 Overujem, či prichádza zvuk…');
  const li = cStep('run', 'Zvuk:', 'počúvam 3 sekundy…');
  let tick = startPct; const iv = setInterval(() => { tick = Math.min(97, tick + 4); cProgress(tick); }, 300);
  const p = await window.api.aes67Probe({ group: s.group, port: s.port, encoding: s.encoding }, 3000);
  clearInterval(iv);
  if (!p.packets) {
    cUpdate(li, 'err', 'Stream je ohlásený, ale zvukové dáta do Macu neprichádzajú. Väčšinou ide o sieť: multicast blokuje switch alebo Wi‑Fi (IGMP snooping / iná VLAN). Pripojte Mac káblom priamo do switchu Dante siete.');
    return cEnd(false, 'Nepripojené – neprichádzajú zvukové dáta');
  }
  const db = p.peak > 0 ? Math.round(20 * Math.log10(p.peak)) : -99;
  if (p.peak < 0.001) cUpdate(li, 'warn', `dáta prichádzajú (${p.perSec} paketov/s), ale je ticho. Skontrolujte, či je na vybranom kanáli mix.`);
  else cUpdate(li, 'ok', `prichádza ${p.perSec} paketov/s, úroveň ${db} dBFS.`);
  cEnd(true, '✓ Pripojené k Dante – vyberte kanál s mixom a kliknite Hotovo → ▶ Spustiť');
}
$('devIpGo').addEventListener('click', connectIp);

// ---- Dante via the Inferno receiver on Linux ----
function iStep(kind, title, detail) {
  LOG(kind === 'err' ? 'error' : kind === 'warn' ? 'warn' : 'info', 'dante', `${title} ${detail || ''}`);
  const li = document.createElement('li'); li.className = kind;
  li.innerHTML = '<span class="i"></span><span><b></b> <span class="d"></span></span>';
  li.querySelector('.i').textContent = { run: '⏳', ok: '✓', warn: '⚠', err: '✗' }[kind];
  li.querySelector('b').textContent = title; li.querySelector('.d').textContent = detail || '';
  $('isteps').appendChild(li); return li;
}
function iSet(li, kind, detail) { if (kind !== 'run') LOG(kind === 'err' ? 'error' : kind === 'warn' ? 'warn' : 'info', 'dante', `${li.querySelector('b').textContent} ${detail || ''}`); li.className = kind; li.querySelector('.i').textContent = { run: '⏳', ok: '✓', warn: '⚠', err: '✗' }[kind]; if (detail !== undefined) li.querySelector('.d').textContent = detail; }
function iBar(pct, text, cls) { $('ibarFill').style.width = pct + '%'; if (text) $('istep').textContent = text; if (cls !== undefined) $('ibarFill').className = cls; }
async function connectInferno() {
  const ip = $('infIp').value.trim() || '192.168.10.122', port = $('infPort').value.trim() || '5100';
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { $('iconn').classList.remove('hidden'); $('isteps').innerHTML = ''; iBar(100, 'Zadajte IP adresu v tvare 192.168.10.122', 'err'); return; }
  send({ type: 'aiPrefs', danteHost: ip, dantePort: port });
  $('infGo').disabled = true; $('iconn').classList.remove('hidden'); $('isteps').innerHTML = ''; iBar(5, '1/4 Kontrolujem sieť Macu…', '');
  const end = (ok, text) => { iBar(100, text, ok ? 'ok' : 'err'); $('infGo').disabled = false; };
  const nets = await window.api.aes67Net(ip);
  const same = nets.filter((n) => n.same);
  if (!nets.length) { iStep('err', 'Sieť Macu:', 'Mac nie je pripojený k žiadnej sieti.'); return end(false, 'Nepripojené – Mac nemá sieť'); }
  if (same.length) iStep('ok', 'Sieť Macu:', `${same[0].address} je v rovnakej sieti ako ${ip}.`);
  else iStep('warn', 'Sieť Macu:', `Mac má ${nets.map((n) => n.address).join(', ')} – nie je v sieti ${ip}. Ak sa nepripojí, zapojte Mac do tej istej siete (kábel / Wi‑Fi).`);
  iBar(25, '2/4 Pripájam sa k Dante prijímaču…');
  const li2 = iStep('run', 'Prijímač:', `${ip}:${port}…`);
  let tick = 25; const iv = setInterval(() => { tick = Math.min(85, tick + 3); iBar(tick); }, 250);
  const p = await window.api.danteProbe({ host: ip, port });
  clearInterval(iv);
  if (!p.connected) {
    const why = p.error === 'ECONNREFUSED' ? `počítač ${ip} odpovedá, ale nebeží na ňom Dante prijímač. Spustite inštalačný skript alebo: sudo systemctl start tclogger-dante`
      : p.error === 'EHOSTUNREACH' || p.error === 'ENETUNREACH' ? `${ip} je z tohto Macu nedostupné – iná sieť alebo zlá IP adresa.`
      : `${ip} neodpovedá (${p.error || 'časový limit'}). Je Linux počítač zapnutý a v tej istej sieti? Je IP adresa správna?`;
    iSet(li2, 'err', why); return end(false, 'Nepripojené – prijímač nedostupný');
  }
  if (!p.header || p.header.app !== 'tclogger-dante') { iSet(li2, 'err', `na ${ip}:${port} beží niečo iné ako Dante prijímač Timecode Logger.`); return end(false, 'Nepripojené – nesprávny port'); }
  iSet(li2, 'ok', `spojené s ${ip}:${port}.`);
  const li3 = iStep(p.status && p.status.inferno ? 'ok' : 'err', 'Inferno (Dante):', p.status && p.status.inferno
    ? `beží ako Dante zariadenie „${p.header.name}“, ${p.header.channels} kanálov, ${p.header.rate / 1000} kHz.`
    : ((p.status && p.status.msg) || 'Inferno nebeží – pozrite: journalctl -u tclogger-dante'));
  const sel = $('infChan'); const cur = sel.value; sel.innerHTML = '';
  for (let i = 1; i <= p.header.channels; i++) { const o = document.createElement('option'); o.value = String(i); o.textContent = `Kanál ${i} (Dante Receive ${String(i).padStart(2, '0')})`; sel.appendChild(o); }
  sel.value = cur && Number(cur) <= p.header.channels ? cur : '1';
  if (!(p.status && p.status.inferno)) return end(false, 'Nepripojené – Inferno nebeží');
  loadDanteDevices(ip, port);
  if (p.audioBytes > 0 && p.peak > 0.0005) {
    iStep('ok', 'Zvuk:', `prichádza z Dante, úroveň ${Math.round(20 * Math.log10(p.peak))} dBFS.`);
    send({ type: 'aiPrefs', danteChannel: sel.value });
    return end(true, '✓ Pripojené k Dante – kliknite Hotovo → ▶ Spustiť');
  }
  iStep(p.audioBytes > 0 ? 'warn' : 'warn', 'Zvuk:', p.audioBytes > 0 ? 'dáta prichádzajú, ale je ticho – je na kanáli mix?' :
    'zatiaľ neprichádza – nižšie vyberte pult a kanál s mixom a kliknite „Prihlásiť sa na kanál“.');
  end(p.audioBytes > 0, p.audioBytes > 0 ? 'Pripojené, ale je ticho' : 'Prijímač beží – vyberte kanál s mixom nižšie');
}
$('infGo').addEventListener('click', connectInferno);

// ---- subscribe the receiver to a console channel (nothing changes on the console / Dante Controller) ----
let danteDevs = [];
async function loadDanteDevices(ip, port) {
  $('infSub').style.display = '';
  const sel = $('infDev'); sel.innerHTML = '<option value="">hľadám Dante zariadenia v sieti…</option>';
  const [r, stt] = await Promise.all([window.api.danteCtl({ host: ip, port, path: '/devices' }), window.api.danteCtl({ host: ip, port, path: '/status' })]);
  const cur = stt && stt.ok && stt.subscriptions && stt.subscriptions.find((s) => s.local_channel_id === Number($('infChan').value));
  $('infSubNow').textContent = cur ? `teraz: ${cur.tx_channel_name} @ ${cur.tx_hostname}` : '';
  danteDevs = (r && r.ok && r.devices) || [];
  sel.innerHTML = '';
  if (!danteDevs.length) {
    sel.innerHTML = '<option value="">nenašiel som žiadne zariadenie – napíšte názov</option>';
    sel.style.display = 'none';
    $('infTx').style.display = 'none'; $('infTxName').style.display = '';
    if (!$('infDevName')) { const i = document.createElement('input'); i.id = 'infDevName'; i.placeholder = 'názov pultu v Dante, napr. CL5-Main'; sel.after(i); }
    if (cur) { $('infDevName').value = cur.tx_hostname; $('infTxName').value = cur.tx_channel_name; }
    return;
  }
  sel.style.display = ''; if ($('infDevName')) $('infDevName').remove();
  danteDevs.forEach((d) => { const o = document.createElement('option'); o.value = d.name; o.textContent = d.name + (d.ip ? ` (${d.ip})` : ''); sel.appendChild(o); });
  if (cur && danteDevs.some((d) => d.name === cur.tx_hostname)) sel.value = cur.tx_hostname;
  fillDanteChannels(cur);
}
function fillDanteChannels(cur) {
  const d = danteDevs.find((x) => x.name === $('infDev').value);
  const sel = $('infTx'); sel.innerHTML = '';
  if (!d || !d.tx.length) { sel.style.display = 'none'; $('infTxName').style.display = ''; if (cur) $('infTxName').value = cur.tx_channel_name; return; }
  sel.style.display = ''; $('infTxName').style.display = 'none';
  d.tx.forEach((c) => { const o = document.createElement('option'); o.value = c.name; o.textContent = `${c.number}: ${c.name}`; sel.appendChild(o); });
  if (cur && d.tx.some((c) => c.name === cur.tx_channel_name)) sel.value = cur.tx_channel_name;
}
$('infDev').addEventListener('change', () => fillDanteChannels(null));
$('infDevRefresh').addEventListener('click', () => loadDanteDevices($('infIp').value.trim() || '192.168.10.122', $('infPort').value.trim() || '5100'));
$('infSubGo').addEventListener('click', async () => {
  const ip = $('infIp').value.trim() || '192.168.10.122', port = $('infPort').value.trim() || '5100';
  const device = ($('infDevName') ? $('infDevName').value : $('infDev').value).trim();
  const channel = ($('infTx').style.display === 'none' ? $('infTxName').value : $('infTx').value).trim();
  const rx = Number($('infChan').value) || 1;
  if (!device || !channel) { iBar(100, 'Vyberte pult aj kanál', 'err'); return; }
  $('infSubGo').disabled = true; $('iconn').classList.remove('hidden'); $('isteps').innerHTML = ''; iBar(5, 'Prihlasujem prijímač na kanál…', '');
  const li = iStep('run', 'Prihlásenie:', `${channel} @ ${device} → prijímač kanál ${rx}`);
  const r = await window.api.danteCtl({ host: ip, port, path: '/subscribe', body: { device, channel, rx } });
  if (!r || !r.ok) { iSet(li, 'err', 'prijímač odmietol: ' + ((r && (r.error || r.msg)) || 'bez odpovede')); iBar(100, 'Nepodarilo sa', 'err'); $('infSubGo').disabled = false; return; }
  iSet(li, 'ok', `${channel} @ ${device} → kanál ${rx} (na pulte sa nič nemení)`);
  send({ type: 'aiPrefs', danteChannel: String(rx) });
  const li2 = iStep('run', 'Zvuk:', 'čakám, kým pult začne posielať (do 45 s)…');
  const t0 = Date.now();
  while (Date.now() - t0 < 45000) {
    const sec = Math.round((Date.now() - t0) / 1000);
    iBar(10 + sec * 2, `Čakám na zvuk z ${device}… ${sec} / 45 s`);
    const p = await window.api.danteProbe({ host: ip, port });
    if (p.audioBytes > 0 && p.peak > 0.0005) {
      iSet(li2, 'ok', `prichádza, úroveň ${Math.round(20 * Math.log10(p.peak))} dBFS.`);
      $('infSubNow').textContent = `teraz: ${channel} @ ${device}`;
      iBar(100, '✓ Pripojené k Dante – kliknite Hotovo → ▶ Spustiť', 'ok'); $('infSubGo').disabled = false; return;
    }
    if (p.audioBytes > 0) iSet(li2, 'run', 'dáta prichádzajú, zatiaľ ticho…');
  }
  iSet(li2, 'err', `z „${channel}“ na „${device}“ zvuk neprišiel. Skontrolujte presný názov pultu a kanála (ako v Dante Controlleri), či je Linux v tej istej Dante sieti a či pult nepoužíva Dante Domain Manager. Pošlite mi diagnostiku (📋) a log z Linuxu.`);
  iBar(100, 'Zvuk neprišiel', 'err'); $('infSubGo').disabled = false;
});
$('infIp').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); connectInferno(); } });
$('infChan').addEventListener('change', (e) => send({ type: 'aiPrefs', danteChannel: e.target.value }));
$('devIp').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); connectIp(); } });
try { $('devIp').value = localStorage.getItem('danteIp') || ''; } catch (_) {}
$('aesStream').addEventListener('change', () => {
  const s = aesList.find((x) => x.key === $('aesStream').value); if (!s) return;
  renderAesChannels();
  send({ type: 'aiPrefs', aes: { name: s.name, group: s.group, port: s.port, encoding: s.encoding, rate: s.rate, channels: s.channels, labels: s.labels }, aesChannel: $('aesChan').value || '1' });
});
$('aesChan').addEventListener('change', (e) => send({ type: 'aiPrefs', aesChannel: e.target.value }));
$('aesAdd').addEventListener('click', async () => {
  const ip = $('aesIp').value.trim(), port = Number($('aesPort').value.trim() || 5004);
  if (!/^2(2[4-9]|3\d)\.\d+\.\d+\.\d+$/.test(ip)) { $('aesIp').style.borderColor = 'var(--red)'; return; }
  $('aesIp').style.borderColor = '';
  await window.api.aes67Add({ group: ip, port, channels: Number($('aesCh').value) || 2, encoding: $('aesEnc').value, rate: Number($('aesRate').value) });
  await loadAes();
  $('aesStream').value = `${ip}:${port}`; $('aesStream').dispatchEvent(new Event('change'));
});
setInterval(() => { if (!$('settings').classList.contains('hidden') && $('src').value === 'aes67' && !aesList.length) loadAes(); }, 3000);
$('setBtn').addEventListener('click', openSettings);
$('tileBtn').addEventListener('click', () => window.api.tileWindows('mainLeft'));
$('diagBtn').addEventListener('click', () => window.api.saveDiagnostics());
$('closeSet').addEventListener('click', () => $('settings').classList.add('hidden'));
$('settings').addEventListener('mousedown', (e) => { if (e.target.id === 'settings') $('settings').classList.add('hidden'); });
$('dev').addEventListener('change', (e) => send({ type: 'aiPrefs', deviceId: e.target.value }));
$('chan').addEventListener('change', (e) => send({ type: 'aiPrefs', channel: e.target.value }));
$('focus').addEventListener('input', (e) => send({ type: 'aiPrefs', focus: e.target.value }));
$('autoLog').addEventListener('change', (e) => send({ type: 'aiPrefs', autoLog: e.target.checked ? '1' : '' }));
$('saveKeys').addEventListener('click', () => {
  const k = { type: 'aiKeys' };
  if ($('kOpen').value.trim()) k.openai = $('kOpen').value.trim();
  if ($('kAnt').value.trim()) k.anthropic = $('kAnt').value.trim();
  if ($('kGroq').value.trim()) k.groq = $('kGroq').value.trim();
  send(k); $('kOpen').value = ''; $('kAnt').value = ''; $('kGroq').value = '';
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
