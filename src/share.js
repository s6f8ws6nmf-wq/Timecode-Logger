// Share the live log on the internet: a free Cloudflare "quick tunnel" (no account) to the
// local phone/web server. Anyone with the link (contains a separate share key) can view and add notes.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function createShare({ resourcesPath, devVendorDir, log, onStatus }) {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates = [process.env.TCL_CLOUDFLARED, resourcesPath && path.join(resourcesPath, `cloudflared-${arch}${ext}`), devVendorDir && path.join(devVendorDir, `cloudflared-${arch}${ext}`)].filter(Boolean);
  const bin = () => candidates.find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (_) { return false; } });
  let proc = null, url = null, state = 'off', err = '', tail = '';

  function set(s, e) { state = s; err = e || ''; onStatus && onStatus({ state, url, error: err }); }

  function start(port) {
    if (proc) return;
    const b = bin();
    if (!b) { set('error', 'Program na zdieľanie (cloudflared) chýba v aplikácii.'); return; }
    url = null; tail = '';
    set('starting');
    proc = spawn(b, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    const onData = (d) => {
      const s = d.toString(); tail = (tail + s).slice(-3000);
      const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(s);
      if (m && !url) { url = m[0]; if (log) log.info('share', 'tunel: ' + url); set('connecting'); }
      if (url && /Registered tunnel connection|Connection [0-9a-f-]+ registered/i.test(s)) set('online');
    };
    proc.stdout.on('data', onData); proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      const was = state; proc = null;
      if (was === 'stopping' || was === 'off') { set('off'); return; }
      const why = tail.split('\n').filter((l) => /ERR|error|failed/i.test(l)).slice(-2).join(' | ');
      if (log) log.warn('share', `cloudflared skončil (${code}) ${why}`);
      set('error', 'Zdieľanie sa prerušilo – ' + (why ? why.slice(0, 200) : 'skontrolujte internet'));
    });
    // a tunnel that has a URL but never reports a registered connection is still usable most of the time
    setTimeout(() => { if (proc && url && state === 'connecting') set('online'); }, 12000);
    setTimeout(() => { if (proc && !url) { set('error', 'Cloudflare neodpovedá – je Mac pripojený na internet?'); stop(true); } }, 45000);
  }
  function stop(keepError) {
    if (proc) { if (!keepError) state = 'stopping'; try { proc.kill(); } catch (_) {} }
    proc = null; url = null;
    if (!keepError) set('off');
  }
  return { start, stop, status: () => ({ state, url, error: err, available: !!bin() }) };
}
module.exports = { createShare };
