// Free, offline speech-to-text on the Mac: bundled whisper.cpp server + a model downloaded once.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const MODELS = {
  tiny: { file: 'ggml-tiny-q5_1.bin', mb: 31, title: 'Najrýchlejší (tiny)' },
  base: { file: 'ggml-base-q5_1.bin', mb: 60, title: 'Rýchlejší (base)' },
  small: { file: 'ggml-small-q5_1.bin', mb: 190, title: 'Presnejší (small)' }
};
const MODEL_URL = (f) => `${process.env.TCL_MODEL_BASE || 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main'}/${f}`;

function createLocalWhisper({ userData, resourcesPath, devVendorDir, fetchImpl, log }) {
  const modelsDir = path.join(userData, 'models');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const binName = `whisper-server-${arch}`;
  const binCandidates = [
    process.env.TCL_WHISPER_BIN,
    resourcesPath && path.join(resourcesPath, binName),
    devVendorDir && path.join(devVendorDir, binName)
  ].filter(Boolean);
  const bin = () => binCandidates.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (_) { return false; } });

  let proc = null, port = 0, curModel = null, starting = null, download = null;
  const speed = { audio: 0, cpu: 0 };       // seconds of audio vs. seconds of processing

  const modelPath = (m) => path.join(modelsDir, MODELS[m].file);
  const hasModel = (m) => { try { return fs.statSync(modelPath(m)).size > 1e6; } catch (_) { return false; } };

  async function ensureModel(m, onProgress) {
    if (hasModel(m)) return;
    if (download && download.model === m) return download.promise;
    fs.mkdirSync(modelsDir, { recursive: true });
    const tmp = modelPath(m) + '.part';
    const promise = (async () => {
      const r = await fetchImpl(MODEL_URL(MODELS[m].file));
      if (!r.ok || !r.body) throw new Error(`Model sa nepodarilo stiahnuť (HTTP ${r.status}).`);
      const total = Number(r.headers.get('content-length')) || MODELS[m].mb * 1e6;
      const out = fs.createWriteStream(tmp);
      const reader = r.body.getReader();
      let got = 0, last = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
        if (onProgress && Date.now() - last > 300) { last = Date.now(); onProgress(Math.min(99, Math.floor(got / total * 100))); }
      }
      await new Promise((res) => out.end(res));
      if (got < 1e6) throw new Error('Stiahnutý model je neúplný.');
      fs.renameSync(tmp, modelPath(m));
    })();
    download = { model: m, promise };
    try { await promise; } finally { download = null; }
  }

  const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

  async function start(m) {
    if (proc && curModel === m) return;
    if (starting) return starting;
    starting = (async () => {
      stop();
      const b = bin();
      if (!b) throw new Error('Program na offline prepis chýba v aplikácii – aktualizujte aplikáciu.');
      port = await freePort();
      const threads = String(Math.max(2, Math.min(8, os.cpus().length - 1)));
      proc = spawn(b, ['--model', modelPath(m), '--host', '127.0.0.1', '--port', String(port), '--threads', threads, '--language', 'sk'], { stdio: ['ignore', 'ignore', 'pipe'] });
      curModel = m;
      let errTail = '';
      proc.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-2000); });
      proc.on('exit', (code, sig) => { if (log && !stopping) log.warn('prepis', `offline prepis skončil (kód ${code}, signál ${sig}) ${errTail.split('\n').filter(Boolean).slice(-3).join(' | ')}`); proc = null; curModel = null; });
      for (let i = 0; i < 120; i++) {           // model loading can take a while on older Macs
        if (!proc) throw new Error('Offline prepis sa nespustil. ' + errTail.split('\n').filter(Boolean).slice(-2).join(' '));
        try { const r = await fetchImpl(`http://127.0.0.1:${port}/`); if (r.status < 500) return; } catch (_) {}
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error('Offline prepis neodpovedá.');
    })();
    try { await starting; } finally { starting = null; }
  }
  let stopping = false;
  function stop() { if (proc) { stopping = true; try { proc.kill(); } catch (_) {} setTimeout(() => { stopping = false; }, 1000); } proc = null; curModel = null; }

  async function transcribe({ wav, prompt, language }) {
    if (!proc) return { ok: false, error: 'Offline prepis nebeží.', retry: true };
    const form = new FormData();
    form.append('file', new Blob([Buffer.from(wav)], { type: 'audio/wav' }), 'chunk.wav');
    form.append('language', language || 'sk');          // 'auto' = rozpozná jazyk sám
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    if (prompt) form.append('prompt', String(prompt).slice(-300));
    const t0 = Date.now();
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: form });
      const body = await r.json().catch(() => ({}));
      if (!r.ok || body.error) { if (log) log.warn('prepis', 'offline chyba: ' + (body.error || r.status)); return { ok: false, error: 'Offline prepis: ' + (body.error || `HTTP ${r.status}`), retry: true }; }
      const audioSec = (Buffer.byteLength(Buffer.from(wav)) - 44) / 32000;
      speed.audio += audioSec; speed.cpu += (Date.now() - t0) / 1000;
      const segs = Array.isArray(body.segments) ? body.segments : (body.text ? [{ start: 0, end: audioSec, text: body.text }] : []);
      return {
        ok: true,
        rtf: speed.cpu / Math.max(1, speed.audio),
        segments: segs
          .map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text || '').trim(), nsp: Number(s.no_speech_prob) || 0 }))
          .filter((s) => s.text && !/^\[.*\]$|^\(.*\)$/.test(s.text) && s.nsp < 0.8)
      };
    } catch (err) {
      return { ok: false, error: 'Offline prepis: ' + err.message, retry: true };
    }
  }

  return {
    MODELS, hasModel, ensureModel, start, stop, transcribe,
    status: () => ({ available: !!bin(), running: !!proc, model: curModel, models: Object.fromEntries(Object.keys(MODELS).map((k) => [k, hasModel(k)])), downloading: download ? download.model : null, rtf: speed.audio ? speed.cpu / speed.audio : null })
  };
}

module.exports = { createLocalWhisper, MODELS };
