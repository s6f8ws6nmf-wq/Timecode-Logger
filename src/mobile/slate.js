// Digital slate (klapka) – shared by the Mac app and the phone web app.
// Setup: sound takes A / B (auto +1 after each slate) and the cameras on set.
// Run: 3× one-frame white flash + one-frame 1000 Hz beep on whole timecode seconds, then the clap:
// white screen with the frozen timecode, takes and cameras for 2 s, clap sound, a "KLAPKA" log entry.
// The page provides Slate.host = { exactFrames(), fps(), frameMs(), tc(frames), log(tc, label, note) → uid,
//   update?(uid, note), remove?(uid), meta?() → { project, sequence, day, date }, setVolume?() → Promise<prev>, restoreVolume?(prev) }.
'use strict';
(function () {
  const KEY = 'tcl_slate';
  const en = () => !!(window.I18N && I18N.lang !== 'sk');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function load() {
    let s = null; try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) {}
    s = s || {};
    s.a = s.a || { on: true, take: 1 };
    s.b = s.b || { on: false, take: 1 };
    if (typeof s.auto !== 'boolean') s.auto = true;
    if (!Array.isArray(s.cams) || !s.cams.length) s.cams = ['A', 'B', 'C', 'D'].map((n) => ({ name: n, on: true }));
    while (s.cams.length < 4) s.cams.push({ name: String.fromCharCode(65 + s.cams.length), on: false });
    return s;
  }
  function save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (_) {} }
  let S = load();

  const css = `
.sl-back{position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box}
.sl-box{background:#1c1f26;color:#e8eaed;border:1px solid #2c313b;border-radius:14px;width:min(460px,100%);max-height:100%;overflow:auto;padding:16px;box-sizing:border-box;font:14px -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif}
.sl-box h3{margin:0 0 12px;font-size:18px;display:flex;align-items:center;gap:8px}
.sl-box h4{margin:14px 0 6px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8b93a1}
.sl-row{display:flex;align-items:center;gap:8px;margin:6px 0}
.sl-row label{flex:1;display:flex;align-items:center;gap:8px;cursor:pointer}
.sl-row input[type=checkbox]{width:18px;height:18px}
.sl-take{display:flex;align-items:center;gap:4px}
.sl-take button{width:34px;height:34px;padding:0;font-size:18px;border-radius:8px;background:#2a2f39;color:#fff;border:1px solid #3a404c}
.sl-take input{width:58px;height:34px;text-align:center;font-size:18px;font-weight:700;border-radius:8px;border:1px solid #3a404c;background:#0f1115;color:#fff;box-sizing:border-box}
.sl-cams{display:grid;grid-template-columns:repeat(auto-fill,minmax(118px,1fr));gap:6px}
.sl-cam{display:flex;align-items:center;gap:4px;border:1px solid #3a404c;border-radius:9px;padding:4px 6px;background:#14171c}
.sl-cam.on{border-color:#30d158;background:rgba(48,209,88,.12)}
.sl-cam input[type=checkbox]{width:17px;height:17px;flex:none}
.sl-cam input[type=text]{flex:1;min-width:0;width:100%;background:transparent;border:none;color:#fff;font-size:15px;font-weight:700;padding:4px 2px;outline:none}
.sl-cam .sl-x{flex:none;width:22px;height:22px;padding:0;border:none;background:transparent;color:#8b93a1;font-size:15px}
.sl-add{margin-top:6px;font-size:13px;padding:6px 10px;border-radius:8px;background:#2a2f39;color:#fff;border:1px solid #3a404c}
.sl-mode{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:0 0 6px}
.sl-mode button{padding:8px 6px;border-radius:10px;background:#14171c;color:#cfd3da;border:1px solid #3a404c;font-size:13px;font-weight:700;line-height:1.2}
.sl-mode button small{display:block;font-size:11px;font-weight:500;color:#8b93a1;margin-top:2px}
.sl-mode button.on{background:#fff;color:#000;border-color:#fff}
.sl-mode button.on small{color:#444}
.sl-approx{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:10px 12px;border:2px solid #ffd60a;border-radius:10px;font-size:15px;font-weight:800;color:#ffd60a;cursor:pointer;background:rgba(255,214,10,.08)}
.sl-approx input{width:20px;height:20px}
.sl-tcin{font:700 17px "SF Mono",Menlo,monospace;color:#3dff8a;margin-left:6px}
.sl-btns .sl-done{flex:2;color:#06322f;background:#2cc4b9;border-color:#2cc4b9;font-weight:800}
.sl-btns .sl-del{color:#ff6961}
.sl-btns{display:flex;gap:8px;margin-top:16px}
.sl-btns button{flex:1;height:44px;border-radius:10px;font-size:15px;background:#2a2f39;color:#fff;border:1px solid #3a404c}
.sl-btns .sl-go{flex:2;background:#fff;color:#000;font-weight:800;font-size:18px;display:flex;align-items:center;justify-content:center;gap:8px;border-color:#fff}
.sl-go svg,.sl-box h3 svg{width:22px;height:22px}
.sl-run{position:fixed;inset:0;z-index:9500;background:#000;color:#fff;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:none;user-select:none;-webkit-user-select:none}
.sl-stage{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2vmin;width:100%;height:100%;box-sizing:border-box;padding:4vmin}
.sl-run.rot .sl-stage{position:absolute;width:100vh;height:100vw;top:50%;left:50%;transform:translate(-50%,-50%) rotate(90deg)}
.sl-tc{font:700 15vmin "SF Mono",Menlo,Consolas,monospace;letter-spacing:-.02em;color:#3dff8a;white-space:nowrap;line-height:1}
.sl-run.rot .sl-tc{font-size:12.5vh}
.sl-run.rot .sl-info{font-size:4.2vh}
.sl-run.rot .sl-info small{font-size:2.8vh}
.sl-run.rot .sl-count{font-size:3.2vh}
.sl-info{font:700 5vmin -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;text-align:center;line-height:1.3;color:#cfd3da}
.sl-snd{display:inline-block;margin:0 2.2vmin}
.sl-info small{display:block;font-size:3.4vmin;font-weight:600;color:#8b93a1;letter-spacing:.06em;text-transform:uppercase}
.sl-count{font:600 4vmin -apple-system,sans-serif;color:#8b93a1}
.sl-meta{text-align:center;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif;color:#cfd3da;line-height:1.25;margin-bottom:1vmin}
.sl-meta b{display:block;font-size:6.5vmin;font-weight:800}
.sl-meta span{display:block;font-size:4.2vmin;font-weight:600;color:#8b93a1}
.sl-run.rot .sl-meta b{font-size:5.2vh}
.sl-run.rot .sl-meta span{font-size:3.4vh}
.sl-run.clap .sl-meta{color:#000}
.sl-run.clap .sl-meta span{color:#333}
.sl-run.flash{background:#fff}
.sl-run.flash .sl-stage{visibility:hidden}
.sl-run.clap{background:#fff}
.sl-run.clap .sl-tc{color:#000}
.sl-run.clap .sl-info{color:#000}
.sl-run.clap .sl-info small{color:#444}
.sl-run.clap .sl-count{visibility:hidden}
`;
  function injectCss() { if (document.getElementById('slCss')) return; const st = document.createElement('style'); st.id = 'slCss'; st.textContent = css; document.head.appendChild(st); }
  const icon = () => (window.ico ? window.ico('clapper') : '');

  // ---------- setup ----------
  // the log note of a slate: "ZVUK A: TAKE 12 · ZVUK B: TAKE 7 · KAMERY: A, B, D"
  // ticked by the user when the slate was not synchronised – the log says so
  const approxTag = () => (en() ? 'APPROXIMATE SLATE – NO SYNC' : 'PRIBLIŽNÁ KLAPKA – BEZ SYNCU');
  function noteFor(st, approx) {
    const parts = ['a', 'b'].filter((k) => st[k].on).map((k) => (en() ? 'Sound ' : 'Zvuk ') + k.toUpperCase() + ': take ' + st[k].take);
    const cams = st.cams.filter((c) => c.on).map((c) => c.name);
    if (cams.length) parts.push((en() ? 'Cameras: ' : 'Kamery: ') + cams.join(', '));
    if (approx) parts.push(approxTag());
    return parts.join(' · ').toUpperCase();
  }
  const slateLabel = () => (en() ? 'SLATE' : 'KLAPKA');
  function bumpTakes(st) { if (st.auto) { for (const k of ['a', 'b']) if (st[k].on) st[k].take++; } }

  // click on the clapper button: mode "slate" = set up, then the digital slate (beeps, flashes);
  // mode "log" = write KLAPKA into the log right now (timecode of the click), then tick cameras / takes
  function open() {
    S = load();
    if (mode() === 'log' && Slate.host && Slate.host.log) {
      const tc = Slate.host.tc(Math.floor(Slate.host.exactFrames()));
      const uid = Slate.host.log(tc, slateLabel(), noteFor(S, true));      // approximate by default (can be unticked)
      return setup({ uid, tc });
    }
    setup(null);
  }
  function setup(logged) {
    injectCss(); S = load();
    const back = document.createElement('div'); back.className = 'sl-back'; back.id = 'slSetup';
    back.innerHTML = `<div class="sl-box">
      <h3>${icon()}${logged ? `Klapka zapísaná <span class="sl-tcin">${esc(logged.tc)}</span>` : 'Klapka'}</h3>
      ${logged ? '<label class="sl-approx"><input type="checkbox" data-k="approx" checked> Približná klapka – bez syncu</label>' : ''}
      <h4>Zvuk – číslo take</h4>
      <div class="sl-row"><label><input type="checkbox" data-k="a"> Zvuk A</label><div class="sl-take"><button data-d="a:-1">−</button><input data-t="a" inputmode="numeric"><button data-d="a:1">+</button></div></div>
      <div class="sl-row"><label><input type="checkbox" data-k="b"> Zvuk B</label><div class="sl-take"><button data-d="b:-1">−</button><input data-t="b" inputmode="numeric"><button data-d="b:1">+</button></div></div>
      <div class="sl-row"><label><input type="checkbox" data-k="auto"> Po klapke zvýšiť take o 1</label></div>
      <h4>Kamery na pľaci</h4>
      <div class="sl-cams sl-user"></div>
      <button class="sl-add">+ Pridať kameru</button>
      <div class="sl-btns">${logged
        ? `<button class="sl-del">Vymazať klapku</button><button class="sl-done">Hotovo</button>`
        : `<button class="sl-cancel">Zrušiť</button><button class="sl-go">${icon()}KLAPKA</button>`}</div>
    </div>`;
    document.body.appendChild(back);
    const q = (s) => back.querySelector(s);
    const take = (k) => back.querySelector(`[data-t="${k}"]`);
    const approx = () => !!(q('[data-k="approx"]') && q('[data-k="approx"]').checked);
    for (const k of ['a', 'b']) {
      back.querySelector(`[data-k="${k}"]`).checked = S[k].on;
      take(k).value = S[k].take;
    }
    q('[data-k="auto"]').checked = S.auto;
    const collect = () => {
      for (const k of ['a', 'b']) { S[k].on = back.querySelector(`[data-k="${k}"]`).checked; S[k].take = Math.max(1, parseInt(take(k).value, 10) || 1); }
      S.auto = q('[data-k="auto"]').checked;
      S.cams = S.cams.map((c) => ({ name: String(c.name || '').trim(), on: !!c.on })).filter((c, i) => c.name || i < 4);
      S.cams.forEach((c, i) => { if (!c.name) c.name = String.fromCharCode(65 + i); });
      save(S);
    };
    // logged right away: every change updates the log entry at once
    let liveTimer = null;
    const live = () => {
      if (!logged || !Slate.host.update) return;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(() => {
        const keep = S.cams;
        collect(); S.cams = keep;            // keep the rows being edited
        Slate.host.update(logged.uid, noteFor({ ...S, cams: S.cams.map((c) => ({ name: String(c.name || '').trim() || '?', on: c.on })) }, approx()));
      }, 120);
    };
    back.addEventListener('input', live); back.addEventListener('change', live);
    const renderCams = () => {
      const box = q('.sl-cams'); box.innerHTML = '';
      S.cams.forEach((c, i) => {
        const d = document.createElement('div'); d.className = 'sl-cam' + (c.on ? ' on' : '');
        d.innerHTML = `<input type="checkbox" ${c.on ? 'checked' : ''}><input type="text" maxlength="12" value="${esc(c.name)}">${S.cams.length > 4 ? '<button class="sl-x" title="Odstrániť">×</button>' : ''}`;
        d.querySelector('[type=checkbox]').addEventListener('change', (e) => { c.on = e.target.checked; d.classList.toggle('on', c.on); });
        d.querySelector('[type=text]').addEventListener('input', (e) => { c.name = e.target.value; });
        const x = d.querySelector('.sl-x'); if (x) x.addEventListener('click', () => { S.cams.splice(i, 1); renderCams(); live(); });
        box.appendChild(d);
      });
    };
    renderCams();
    back.querySelectorAll('[data-d]').forEach((b) => b.addEventListener('click', () => {
      const [k, d] = b.dataset.d.split(':'); const t = take(k);
      t.value = Math.max(1, (parseInt(t.value, 10) || 1) + Number(d)); live();
    }));
    q('.sl-add').addEventListener('click', () => {
      S.cams.push({ name: String.fromCharCode(65 + (S.cams.length % 26)), on: true }); renderCams(); live();
      const ins = back.querySelectorAll('.sl-cam [type=text]'); const last = ins[ins.length - 1]; last.focus(); last.select();
    });
    const close = () => back.remove();
    if (logged) {
      const done = () => {
        clearTimeout(liveTimer); collect();
        Slate.host.update(logged.uid, noteFor(S, approx()));
        bumpTakes(S); save(S); close();
      };
      q('.sl-done').addEventListener('click', done);
      back.addEventListener('mousedown', (e) => { if (e.target === back) done(); });
      q('.sl-del').addEventListener('click', () => { clearTimeout(liveTimer); collect(); if (Slate.host.remove) Slate.host.remove(logged.uid); close(); });
      back.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.type !== 'text') done(); if (e.key === 'Escape') done(); });
      return;
    }
    q('.sl-cancel').addEventListener('click', () => { collect(); close(); });
    back.addEventListener('mousedown', (e) => { if (e.target === back) { collect(); close(); } });
    q('.sl-go').addEventListener('click', () => { collect(); close(); run(); });
  }

  // ---------- sound: beeps + clap rendered into one buffer, scheduled sample-accurately ----------
  let ctx = null;
  function audio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctx && AC) ctx = new AC();
    if (ctx && ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function render(ac, secT, frameS) {
    const sr = ac.sampleRate, len = Math.ceil(sr * (3 * secT + 0.6));
    const buf = ac.createBuffer(1, len, sr), d = buf.getChannelData(0);
    // as loud as digital audio allows: full-scale square waves (sharp edges, no fade)
    const sq = (i, hz) => (Math.floor(i * 2 * hz / sr) % 2 === 0 ? 1 : -1);
    for (let k = 0; k < 3; k++) {                                   // beeps: exactly 1 frame of 1000 Hz
      const s0 = Math.round(k * secT * sr), n = Math.round(frameS * sr);
      for (let i = 0; i < n; i++) d[s0 + i] = sq(i, 1000);
    }
    // clap: full-scale 3 kHz square (where a phone speaker is loudest), 3 frames long;
    // its first sample is the sync point – exactly where the screen turns white
    const c0 = Math.round(3 * secT * sr), cn = Math.round(3 * frameS * sr);
    for (let i = 0; i < cn && c0 + i < len; i++) d[c0 + i] = sq(i, 3000);
    return buf;
  }

  // ---------- run ----------
  let running = false;
  async function run() {
    if (running) return; running = true;
    injectCss();
    const H = Slate.host;
    const fps = H.fps(), frameMs = H.frameMs(), secT = fps * frameMs / 1000;
    const ac = audio();
    let prevVol = null;
    if (H.setVolume) { try { prevVol = await H.setVolume(); } catch (_) {} }
    const el = document.createElement('div'); el.className = 'sl-run';
    const portrait = window.innerHeight > window.innerWidth && Math.min(window.innerWidth, window.innerHeight) < 700;
    if (portrait) el.classList.add('rot');                          // phone held upright: draw the slate in landscape
    const camsOn = S.cams.filter((c) => c.on).map((c) => c.name);
    const sound = ['a', 'b'].filter((k) => S[k].on).map((k) => (en() ? 'SOUND ' : 'ZVUK ') + k.toUpperCase() + ' ' + S[k].take);
    const M = (H.meta && H.meta()) || {};
    const sub = [M.sequence, M.day, M.date].filter(Boolean).join('  ·  ');
    el.innerHTML = `<div class="sl-stage"><div class="sl-meta sl-user">${M.project ? `<b>${esc(M.project)}</b>` : ''}${sub ? `<span>${esc(sub)}</span>` : ''}</div><div class="sl-count"></div><div class="sl-tc"></div><div class="sl-info sl-user">${sound.map((x) => `<span class="sl-snd">${esc(x)}</span>`).join('')}${camsOn.length ? `<small>${en() ? 'Cameras' : 'Kamery'} ${esc(camsOn.join(' · '))}</small>` : ''}</div></div>`;
    document.body.appendChild(el);
    try { if (el.requestFullscreen && !portrait) await el.requestFullscreen().catch(() => {}); } catch (_) {}
    try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {}); } catch (_) {}
    const tcEl = el.querySelector('.sl-tc'), cnt = el.querySelector('.sl-count');
    // first beep on the next whole timecode second that is at least 0.8 s away
    const p0 = performance.now(), f0 = H.exactFrames();
    const B = Math.ceil((f0 + 800 / frameMs) / fps) * fps, C = B + 3 * fps;
    const t0 = p0 + (B - f0) * frameMs;                            // performance time of the first beep
    let src = null;
    if (ac) {
      src = ac.createBufferSource(); src.buffer = render(ac, secT, frameMs / 1000); src.connect(ac.destination);
      let ctxNow = ac.currentTime, perfNow = performance.now();
      if (ac.getOutputTimestamp) { const ts = ac.getOutputTimestamp(); if (ts && ts.performanceTime) { ctxNow = ts.contextTime; perfNow = ts.performanceTime; } }
      const lat = ac.outputLatency || ac.baseLatency || 0;
      src.start(Math.max(ac.currentTime, ctxNow + (t0 - perfNow) / 1000 - lat));
    }
    const clapTc = H.tc(C);
    const flashed = [false, false, false]; let flashOff = 0, logged = false;
    const finish = () => {
      el.remove(); running = false;
      if (!el.classList.contains('clap') && src) { try { src.stop(); } catch (_) {} }
      try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (_) {}
      try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (_) {}
      if (H.restoreVolume && prevVol != null) { try { H.restoreVolume(prevVol); } catch (_) {} }
    };
    el.addEventListener('click', () => { if (!logged) { logged = true; finish(); } });     // tap = cancel before the clap
    const tick = () => {
      if (!el.isConnected) return;
      const now = performance.now(), e = now - t0;
      if (e < 3 * secT * 1000) {
        tcEl.textContent = H.tc(Math.floor(H.exactFrames()));
        const left = Math.max(0, Math.ceil((3 * secT * 1000 - e) / 1000));
        cnt.textContent = (en() ? 'Slate in ' : 'Klapka o ') + left + ' s';
        for (let k = 0; k < 3; k++) {
          if (!flashed[k] && e >= k * secT * 1000) { flashed[k] = true; el.classList.add('flash'); flashOff = Math.max(t0 + k * secT * 1000 + frameMs, now + 1); }
        }
        if (el.classList.contains('flash') && now >= flashOff) el.classList.remove('flash');
      } else {
        if (!logged) {
          logged = true;
          el.classList.remove('flash'); el.classList.add('clap'); tcEl.textContent = clapTc;
          try { H.log(clapTc, slateLabel(), noteFor(S)); } catch (err) { console.error(err); }
          bumpTakes(S); save(S);
          setTimeout(finish, 2000);
        }
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // what the clapper button does on this device (Nastavenia): 'slate' or 'log'; the page sets the default
  function mode() { const s = load(); return s.mode || Slate.defaultMode || 'slate'; }
  function setMode(m) { const s = load(); s.mode = m === 'log' ? 'log' : 'slate'; save(s); }
  window.Slate = { open, run, host: null, settings: () => load(), mode, setMode, defaultMode: 'slate' };
})();
