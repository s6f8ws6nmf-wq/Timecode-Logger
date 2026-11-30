// AES67 receiver (main process) – free alternative to Dante Virtual Soundcard.
// Dante devices with AES67 mode enabled send multicast RTP (L24/L16, 48 kHz, 1 ms packets) and
// announce the streams with SAP/SDP on 239.255.255.255:9875. We discover those announcements,
// join the chosen stream, pick one channel, resample to 16 kHz and hand 100 ms blocks to the
// transcription pipeline in the renderer.
'use strict';
const dgram = require('dgram');
const os = require('os');

const SAP_GROUP = '239.255.255.255';
const SAP_PORT = 9875;

function ifaceAddrs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if ((a.family === 'IPv4' || a.family === 4) && !a.address.startsWith('169.254.')) out.push(a.address);
  }
  return out;
}
function joinAll(sock, group) {
  let joined = 0;
  for (const addr of ifaceAddrs()) { try { sock.addMembership(group, addr); joined++; } catch (_) {} }
  if (!joined) { try { sock.addMembership(group); joined++; } catch (_) {} }
  return joined;
}

function parseSdp(text) {
  const s = { name: '', group: '', port: 0, encoding: '', rate: 48000, channels: 2, origin: '', originIp: '', labels: [] };
  let pt = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('s=')) s.name = line.slice(2);
    else if (line.startsWith('o=')) { s.origin = line.slice(2); const m = / IN IP4 (\S+)/.exec(line); if (m) s.originIp = m[1]; }
    else if (line.startsWith('c=IN IP4 ')) s.group = line.slice(9).split('/')[0];
    else if (line.startsWith('m=audio ')) { const p = line.split(' '); s.port = Number(p[1]); pt = p[3]; }
    else if (line.startsWith('a=rtpmap:')) {
      const m = /^a=rtpmap:(\d+) (L16|L24)\/(\d+)(?:\/(\d+))?/i.exec(line);
      if (m && (pt === null || m[1] === pt)) { s.encoding = m[2].toUpperCase(); s.rate = Number(m[3]); s.channels = Number(m[4] || 1); s.pt = Number(m[1]); }
    }
    else if (line.startsWith('i=')) s.labels = line.slice(2).split(',').map((x) => x.trim());
  }
  return s.group && s.port && s.encoding ? s : null;
}

function createAes67({ onBlock, onStatus }) {
  const streams = new Map();      // key → { ...sdp, seen }
  let sap = null, rx = null, cur = null;
  let stats = { packets: 0, lastPacket: 0, bad: 0 };

  function startDiscovery() {
    if (sap) return;
    sap = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sap.on('error', () => {});
    sap.on('message', (msg, rinfo) => {
      // SAP header: V/A/R/T/E/C byte, auth len, msg id hash (2), origin (4 or 16), [auth], [payload type\0], payload
      if (msg.length < 8) return;
      const b0 = msg[0], deletion = (b0 >> 2) & 1, ipv6 = (b0 >> 4) & 1;
      let off = 4 + (ipv6 ? 16 : 4) + msg[1] * 4;
      let body = msg.slice(off).toString('utf8');
      if (!body.startsWith('v=0')) { const z = body.indexOf('\0'); if (z < 0) return; body = body.slice(z + 1); }
      const s = parseSdp(body);
      if (!s) return;
      const key = `${s.group}:${s.port}`;
      if (deletion) { streams.delete(key); return; }
      // SAP header also carries the announcing device's address
      const hdrIp = ipv6 ? '' : `${msg[4]}.${msg[5]}.${msg[6]}.${msg[7]}`;
      streams.set(key, { ...s, key, seen: Date.now(), srcIp: rinfo.address, hdrIp });
    });
    sap.bind(SAP_PORT, () => { joinAll(sap, SAP_GROUP); });
    setInterval(() => { const now = Date.now(); for (const [k, v] of streams) if (now - v.seen > 120000 && !v.manual) streams.delete(k); }, 10000).unref();
  }

  function list() {
    startDiscovery();
    return [...streams.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  function stop() {
    if (rx) { try { rx.close(); } catch (_) {} }
    rx = null; cur = null;
  }

  // cfg: { group, port, encoding 'L24'|'L16', rate, channels, channel (1-based) }
  function start(cfg) {
    stop();
    cur = { ...cfg, channel: Math.max(1, Math.min(cfg.channels || 2, cfg.channel || 1)) };
    stats = { packets: 0, lastPacket: 0, bad: 0 };
    const bytes = cur.encoding === 'L16' ? 2 : 3;
    const frameBytes = bytes * cur.channels;
    const chOff = (cur.channel - 1) * bytes;
    const ratio = cur.rate / 16000;
    let pos = 0, prev = 0;
    const out = new Float32Array(1600); let n = 0, sumSq = 0;
    rx = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    rx.on('error', (e) => onStatus && onStatus({ error: 'AES67: ' + e.message }));
    rx.on('message', (msg) => {
      if (msg.length < 12 || (msg[0] >> 6) !== 2) { stats.bad++; return; }
      const cc = msg[0] & 0x0f, ext = (msg[0] >> 4) & 1;
      let off = 12 + cc * 4;
      if (ext) { if (msg.length < off + 4) return; off += 4 + msg.readUInt16BE(off + 2) * 4; }
      const pad = (msg[0] >> 5) & 1 ? msg[msg.length - 1] : 0;
      const end = msg.length - pad;
      stats.packets++; stats.lastPacket = Date.now();
      const frames = Math.floor((end - off) / frameBytes);
      const arrival = Date.now();
      for (let i = 0; i < frames; i++) {
        const p = off + i * frameBytes + chOff;
        let v;
        if (bytes === 3) { v = (msg[p] << 16) | (msg[p + 1] << 8) | msg[p + 2]; if (v & 0x800000) v -= 0x1000000; v /= 8388608; }
        else v = msg.readInt16BE(p) / 32768;
        // linear-interpolation resampler to 16 kHz
        while (pos <= 1) {
          if (n === 0) out.startEpoch = arrival - (frames - i) * 1000 / cur.rate;
          const s = prev + (v - prev) * pos;
          out[n++] = s; sumSq += s * s;
          if (n === out.length) {
            onBlock({ samples: out.slice(0), epoch: out.startEpoch, rms: Math.sqrt(sumSq / n) });
            n = 0; sumSq = 0;
          }
          pos += ratio;
        }
        pos -= 1; prev = v;
      }
    });
    rx.bind(cur.port, () => {
      const ok = joinAll(rx, cur.group);
      onStatus && onStatus(ok ? { info: `AES67: počúvam ${cur.group}:${cur.port}, kanál ${cur.channel}` } : { error: 'AES67: nepodarilo sa pripojiť k multicast skupine' });
    });
  }

  function addManual(s) {
    const key = `${s.group}:${s.port}`;
    streams.set(key, { name: s.name || `Ručne ${key}`, group: s.group, port: Number(s.port), encoding: s.encoding || 'L24', rate: Number(s.rate) || 48000, channels: Number(s.channels) || 2, key, seen: Date.now(), manual: true, labels: [] });
  }

  // all streams announced by a Dante/AES67 device with this IP (waits for SAP announcements, ≤ 35 s)
  async function findByIp(ip, waitMs = 35000) {
    startDiscovery();
    const match = () => [...streams.values()].filter((s) => s.srcIp === ip || s.originIp === ip || s.hdrIp === ip || s.group === ip);
    const t0 = Date.now();
    while (Date.now() - t0 < waitMs) {
      const m = match();
      if (m.length) return m;
      await new Promise((r) => setTimeout(r, 500));
    }
    return [];
  }

  return { list, start, stop, addManual, findByIp, stats: () => ({ ...stats, running: !!rx, cfg: cur }) };
}

module.exports = { createAes67, parseSdp };
