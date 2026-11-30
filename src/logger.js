// Simple rotating log file for diagnostics (~/Library/Logs/Timecode Logger/app.log).
// Never log API keys or transcript text – only events, states and errors.
'use strict';
const fs = require('fs');
const path = require('path');

function createLogger(dir) {
  const file = path.join(dir, 'app.log');
  const MAX = 4 * 1024 * 1024;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  let size = 0; try { size = fs.statSync(file).size; } catch (_) {}
  const recent = new Map();     // de-duplicate identical messages repeated within 30 s
  function write(level, area, msg) {
    msg = String(msg == null ? '' : msg).replace(/sk-(ant-)?[A-Za-z0-9_\-]{8,}/g, 'sk-***');   // never leak keys
    const key = level + area + msg, now = Date.now();
    if (recent.has(key) && now - recent.get(key) < 30000) return;
    recent.set(key, now); if (recent.size > 500) recent.clear();
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${area}] ${msg}\n`;
    try {
      if (size + line.length > MAX) { try { fs.renameSync(file, path.join(dir, 'app.1.log')); } catch (_) {} size = 0; }
      fs.appendFileSync(file, line); size += Buffer.byteLength(line);
    } catch (_) {}
  }
  function tail(lines = 3000) {
    let txt = '';
    for (const f of [path.join(dir, 'app.1.log'), file]) { try { txt += fs.readFileSync(f, 'utf8'); } catch (_) {} }
    return txt.split('\n').slice(-lines).join('\n');
  }
  return {
    file, dir, tail,
    info: (area, msg) => write('info', area, msg),
    warn: (area, msg) => write('warn', area, msg),
    error: (area, msg) => write('error', area, msg),
    write
  };
}
module.exports = { createLogger };
