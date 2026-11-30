// Receives Dante audio from the Linux "Dante bridge" (Inferno) over TCP and hands 16 kHz blocks
// of the chosen channel to the transcription pipeline. Frame: type(1) | length(4, BE) | payload.
'use strict';
const net = require('net');

function createDanteClient({ onBlock, onStatus }) {
  let sock = null, want = null, retryTimer = null;
  let info = null, last = { receiving: false, msg: '' }, audioAt = 0, peak = 0;

  function parseStream(s, onHeader, onAudio, onStat) {
    let buf = Buffer.alloc(0);
    s.on('data', (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      while (buf.length >= 5) {
        const len = buf.readUInt32BE(1);
        if (len > 8 * 1024 * 1024) { s.destroy(new Error('bad frame')); return; }
        if (buf.length < 5 + len) break;
        const t = String.fromCharCode(buf[0]), p = buf.subarray(5, 5 + len);
        buf = buf.subarray(5 + len);
        if (t === 'H') { try { onHeader(JSON.parse(p.toString())); } catch (_) {} }
        else if (t === 'S') { try { onStat(JSON.parse(p.toString())); } catch (_) {} }
        else if (t === 'A') onAudio(p);
      }
    });
  }

  function start(cfg) {   // { host, port, channel (1-based) }
    stop();
    want = { host: cfg.host, port: Number(cfg.port) || 5100, channel: Math.max(1, Number(cfg.channel) || 1) };
    connect();
  }
  function connect() {
    if (!want) return;
    const ch = want.channel;
    let pos = 0, prev = 0, ratio = 3;
    const out = new Float32Array(1600); let n = 0, sum = 0;
    sock = net.connect({ host: want.host, port: want.port });
    sock.setNoDelay(true);
    sock.setTimeout(8000);
    sock.on('timeout', () => sock && sock.destroy(new Error('timeout')));
    parseStream(sock,
      (h) => { info = h; ratio = (h.rate || 48000) / 16000; onStatus && onStatus({ info: `Pripojené k ${h.name} (${want.host}), ${h.channels} kan.` }); },
      (p) => {
        if (!info) return;
        const chs = info.channels, stride = chs * 4, frames = Math.floor(p.length / stride);
        const c = Math.min(ch, chs) - 1, arrival = Date.now();
        audioAt = arrival;
        for (let i = 0; i < frames; i++) {
          const v = p.readInt32LE(i * stride + c * 4) / 2147483648;
          if (Math.abs(v) > peak) peak = Math.abs(v);
          while (pos <= 1) {
            if (n === 0) out.startEpoch = arrival - (frames - i) * 1000 / (info.rate || 48000);
            const s = prev + (v - prev) * pos; out[n++] = s; sum += s * s;
            if (n === out.length) { onBlock({ samples: out.slice(0), epoch: out.startEpoch, rms: Math.sqrt(sum / n) }); n = 0; sum = 0; }
            pos += ratio;
          }
          pos -= 1; prev = v;
        }
      },
      (st) => { last = st; if (!st.receiving && onStatus) onStatus({ error: st.msg }); });
    sock.on('error', (e) => { onStatus && onStatus({ error: `Dante prijímač ${want ? want.host : ''}: ${e.code === 'ECONNREFUSED' ? 'odmietol spojenie (beží služba tclogger-dante?)' : e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH' ? 'nedostupný (iná sieť?)' : e.message}` }); });
    sock.on('close', () => { sock = null; info = null; if (want) retryTimer = setTimeout(connect, 2000); });
  }
  function stop() { want = null; clearTimeout(retryTimer); if (sock) { try { sock.destroy(); } catch (_) {} } sock = null; info = null; }

  // one-shot check for the connect dialog: TCP → header → status → audio level
  function probe({ host, port }, ms = 3500) {
    return new Promise((resolve) => {
      const r = { connected: false, header: null, status: null, audioBytes: 0, peak: 0, error: null };
      const s = net.connect({ host, port: Number(port) || 5100 });
      const done = () => { try { s.destroy(); } catch (_) {} resolve(r); };
      const timer = setTimeout(done, ms);
      s.setTimeout(ms, () => { r.error = r.error || 'timeout'; });
      s.on('connect', () => { r.connected = true; });
      s.on('error', (e) => { r.error = e.code || e.message; clearTimeout(timer); done(); });
      parseStream(s, (h) => { r.header = h; }, (p) => {
        r.audioBytes += p.length;
        for (let i = 0; i + 4 <= p.length; i += 16) { const v = Math.abs(p.readInt32LE(i) / 2147483648); if (v > r.peak) r.peak = v; }
      }, (st) => { r.status = st; });
    });
  }

  return { start, stop, probe, stats: () => ({ running: !!want, connected: !!info, receiving: Date.now() - audioAt < 2000, last, info }) };
}
module.exports = { createDanteClient };
