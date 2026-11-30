// Offline OCR of a timecode shown on a phone (Tentacle Timebar app) or a TC display – Tesseract.js.
'use strict';
const path = require('path');

function createOcr({ cachePath, log }) {
  let worker = null, starting = null;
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
  async function read(pngDataUrl) {
    const w = await ensure();
    const { data } = await w.recognize(pngDataUrl);
    return { text: (data.text || '').trim(), conf: data.confidence || 0 };
  }
  async function stop() { if (worker) { try { await worker.terminate(); } catch (_) {} worker = null; } }
  return { read, ensure, stop };
}
module.exports = { createOcr };
