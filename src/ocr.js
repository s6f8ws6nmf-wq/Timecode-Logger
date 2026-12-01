// Offline OCR of a timecode shown on a phone (Tentacle Timebar app) or a TC display – Tesseract.js.
'use strict';
const path = require('path');

// Apple Vision through the bundled helper "tcl-speech --ocr" (much better at LED/7-segment digits);
// Tesseract stays as the fallback when the helper is missing or fails.
function createVision({ bin, log }) {
  const { spawn } = require('child_process');
  let proc = null, ready = null, buf = '', seq = 0;
  const waits = new Map();
  function start() {
    if (ready) return ready;
    ready = new Promise((resolve) => {
      let done = false; const fin = (ok) => { if (!done) { done = true; resolve(ok); } };
      try { proc = spawn(bin, ['--ocr'], { stdio: ['pipe', 'pipe', 'pipe'] }); } catch (_) { fin(false); return; }
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        buf += chunk; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let m; try { m = JSON.parse(line); } catch (_) { continue; }
          if (m.event === 'ready' && m.mode === 'ocr') { if (log) log.info('ocr', 'Apple Vision OCR pripravené'); fin(true); }
          else if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
        }
      });
      proc.on('error', () => fin(false));
      proc.on('exit', () => { fin(false); proc = null; ready = null; for (const w of waits.values()) w({ ok: false, error: 'exit' }); waits.clear(); });
      setTimeout(() => fin(false), 4000);
    });
    return ready;
  }
  async function read(png) {
    if (!(await start()) || !proc) return null;
    const id = String(++seq);
    const b64 = String(png).replace(/^data:image\/\w+;base64,/, '');
    return new Promise((resolve) => {
      const t = setTimeout(() => { waits.delete(id); resolve(null); }, 5000);
      waits.set(id, (m) => { clearTimeout(t); resolve(m.ok ? m : null); });
      proc.stdin.write(JSON.stringify({ id, png: b64 }) + '\n');
    });
  }
  function stop() { if (proc) { try { proc.kill(); } catch (_) {} } proc = null; ready = null; }
  return { read, stop };
}

function createOcr({ cachePath, log, visionBin }) {
  let worker = null, starting = null;
  const vision = visionBin && process.platform === 'darwin' ? createVision({ bin: visionBin, log }) : null;
  let visionOk = !!vision;
  async function ensure() {
    if (worker) return worker;
    if (starting) return starting;
    starting = (async () => {
      const { createWorker } = require('tesseract.js');
      // inside Electron tesseract.js treats langPath as a URL → serve the bundled language file locally (offline)
      const langDir = path.dirname(require.resolve('@tesseract.js-data/eng/4.0.0/eng.traineddata.gz'));
      const http = require('http'), fs = require('fs');
      const srv = http.createServer((req, res) => {
        const f = path.join(langDir, path.basename(decodeURIComponent(req.url.split('?')[0])));
        fs.readFile(f, (err, buf) => { if (err) { res.writeHead(404); res.end(); } else { res.writeHead(200); res.end(buf); } });
      });
      await new Promise((r) => srv.listen(0, '127.0.0.1', r));
      const langPath = `http://127.0.0.1:${srv.address().port}`;
      const w = await createWorker('eng', 1, { langPath, cachePath, gzip: true, cacheMethod: 'none', logger: () => {} });
      srv.close();
      await w.setParameters({ tessedit_char_whitelist: '0123456789:;.', tessedit_pageseg_mode: '7' });
      worker = w; if (log) log.info('ocr', 'OCR pripravené');
      return w;
    })();
    try { return await starting; } finally { starting = null; }
  }
  // img: a data URL, or { raw, bw } – raw (grey, unthresholded) for Vision, bw (black/white) for Tesseract
  async function read(img) {
    const raw = typeof img === 'string' ? img : img.raw, bw = typeof img === 'string' ? img : (img.bw || img.raw);
    if (visionOk) {
      const r = await vision.read(raw);
      if (r) return { text: (r.text || '').trim(), conf: 90, engine: 'vision', mirrored: !!r.mirrored };
      visionOk = false; if (log) log.warn('ocr', 'Apple Vision nedostupné – použije sa Tesseract');
    }
    const w = await ensure();
    const { data } = await w.recognize(bw);
    return { text: (data.text || '').trim(), conf: data.confidence || 0, engine: 'tesseract' };
  }
  async function stop() { if (vision) vision.stop(); visionOk = !!vision; if (worker) { try { await worker.terminate(); } catch (_) {} worker = null; } }
  return { read, ensure, stop };
}
module.exports = { createOcr };
