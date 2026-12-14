// Free live transcription with Apple's speech recognition (the engine behind macOS dictation).
// Runs the bundled helper "tcl-speech" and talks to it line by line (JSON). No account, no API key.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

function createAppleSpeech({ resourcesPath, devVendorDir, log }) {
  let proc = null, ready = null, buf = '', seq = 0, curLocale = '';
  const waits = new Map();
  let state = { running: false, available: null, denied: false, error: '' };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcl-speech-'));
  const speed = { audio: 0, wall: 0 };

  function bin() {
    const cands = [process.env.TCL_SPEECH_BIN, resourcesPath && path.join(resourcesPath, 'tcl-speech'), devVendorDir && path.join(devVendorDir, 'tcl-speech')].filter(Boolean);
    return cands.find((p) => fs.existsSync(p)) || null;
  }

  function start(locale = 'sk-SK') {
    if (ready && locale !== curLocale) stop();            // iný jazyk reči → rozpoznávač sa spustí znova
    if (ready) return ready;
    curLocale = locale;
    const b = bin();
    if (!b) return Promise.resolve({ ok: false, error: 'Apple prepis nie je v tejto verzii aplikácie – aktualizujte ju.' });
    ready = new Promise((resolve) => {
      proc = spawn(b, [locale], { stdio: ['pipe', 'pipe', 'pipe'] });
      let resolved = false;
      const done = (r) => { if (!resolved) { resolved = true; resolve(r); } };
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch (_) { continue; }
          if (m.event === 'ready') {
            state = { running: true, available: m.available, denied: false, error: '' };
            if (log) log.info('prepis', `Apple prepis pripravený (${m.locale}, dostupný=${m.available})`);
            done(m.available ? { ok: true } : { ok: false, error: 'Rozpoznávanie reči od Apple je teraz nedostupné. Skontrolujte internet a zapnite diktovanie: Systémové nastavenia › Klávesnica › Diktovanie › Zapnuté.' });
          } else if (m.event === 'denied') {
            state.denied = true;
            done({ ok: false, error: 'Mac nepovolil rozpoznávanie reči. Povoľte ho: Systémové nastavenia › Bezpečnosť a súkromie › Súkromie › Rozpoznávanie reči › Timecode Logger.' });
          } else if (m.event === 'error') {
            done({ ok: false, error: m.error === 'unsupported-locale' ? `Apple prepis nepodporuje jazyk ${m.locale || curLocale} na tomto Macu – vyberte iný jazyk reči.` : 'Apple prepis: ' + m.error });
          } else if (m.id && waits.has(m.id)) {
            const w = waits.get(m.id); waits.delete(m.id); w(m);
          }
        }
      });
      proc.stderr.on('data', (d) => { if (log) log.warn('prepis', 'Apple prepis: ' + String(d).trim().slice(0, 300)); });
      proc.on('exit', (code, sig) => {
        if (log) log.warn('prepis', `Apple prepis skončil (kód ${code}, signál ${sig})`);
        state.running = false; proc = null; ready = null;
        for (const w of waits.values()) w({ ok: false, error: 'Apple prepis sa zastavil.' });
        waits.clear();
        done({ ok: false, error: code === 3 ? 'Mac nepovolil rozpoznávanie reči (Systémové nastavenia › Bezpečnosť a súkromie › Súkromie › Rozpoznávanie reči).' : `Apple prepis sa nespustil (kód ${code}).` });
      });
      setTimeout(() => done({ ok: false, error: 'Apple prepis neodpovedá – potvrďte prípadnú otázku macOS o rozpoznávaní reči a skúste znova.' }), 60000);
    });
    return ready;
  }

  async function transcribe({ wav, locale }) {
    const r = await start(locale || curLocale || 'sk-SK');
    if (!r.ok) return { ok: false, error: r.error, retry: false };
    const id = String(++seq);
    const file = path.join(tmpDir, `c${id}.wav`);
    fs.writeFileSync(file, Buffer.from(wav));
    const audioSec = (Buffer.byteLength(Buffer.from(wav)) - 44) / 32000;
    const t0 = Date.now();
    const m = await new Promise((resolve) => {
      waits.set(id, resolve);
      try { proc.stdin.write(JSON.stringify({ id, wav: file }) + '\n'); } catch (err) { waits.delete(id); resolve({ ok: false, error: err.message }); }
    });
    fs.unlink(file, () => {});
    speed.audio += audioSec; speed.wall += (Date.now() - t0) / 1000;
    if (!m.ok) {
      if (log) log.warn('prepis', `Apple prepis chyba: ${m.error} (${m.domain || ''} ${m.code || ''})`);
      const limit = /limit|quota|too many/i.test(m.error || '') || m.code === 1700;
      return { ok: false, error: limit ? 'Apple prepis: dočasný limit – pokračujem o chvíľu.' : 'Apple prepis: ' + m.error, retry: true };
    }
    return { ok: true, rtf: speed.wall / Math.max(1, speed.audio), segments: (m.segments || []).map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text || '').trim() })).filter((s) => s.text) };
  }

  function stop() { if (proc) { try { proc.stdin.end(); proc.kill(); } catch (_) {} } proc = null; ready = null; state.running = false; }

  return { start, transcribe, stop, status: () => ({ ...state, available: !!bin() && state.available !== false, installed: !!bin() }) };
}

module.exports = { createAppleSpeech };
