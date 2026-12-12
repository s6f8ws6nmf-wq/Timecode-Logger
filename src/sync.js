// Nextcloud sync (Mac / Windows): the projects folder ⇄ a folder in Nextcloud over WebDAV – no Nextcloud app needed.
// Pairs: the root (all libraries) + libraries that someone shared with you in Nextcloud (mapped to a local library).
// Files: *.rundown and adresar.json. Change detection: ETag (remote) + mtime/size (local) against the last sync (state file).
// Both changed → merged (scenario: RD.merge per block, newer wins; adresar.json: union, newer wins) – nothing is lost.
// Deleted on one side and unchanged on the other → deleted there too (remote: Nextcloud trash bin, local: userData/Nextcloud-kos).
'use strict';
const fs = require('fs');
const path = require('path');

function createSync({ RD, fetch, getConf, getCreds, localRoot, stateFile, trashDir, writeAtomic, onStatus, onLocalWrite }) {
  let state = {}; try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch (_) {}
  const saveState = () => { try { writeAtomic(stateFile, JSON.stringify(state)); } catch (_) {} };
  let running = null, again = false, timer = null, paused = false;
  // paths removed on purpose here (Upratať: moved or merged) → deleted in Nextcloud even without a sync state (otherwise downloaded back = duplicates)
  const drops = () => (state._drop = state._drop || {});
  let status = { state: 'off', at: 0, msg: '', up: 0, down: 0, merged: 0 };
  const emit = (s) => { status = Object.assign({}, status, s); if (onStatus) onStatus(status); };

  // nová štruktúra (RUNDOWN APPS): všetko v 00–04 priečinkoch okrem skrytých súborov (exporty PDF/XLSX, CASTING, logá, library/locations/crew/stars.json)
  const NEWDIR = /^(00 SYSTEM|01 LIBRARY|02 LOCATIONS|03 CREW|04 STARS)\//;
  const isOurs = (name, rel) => (rel && NEWDIR.test(rel) && /\.(rundown|json|pdf|xlsx|docx|png|jpe?g)$/i.test(name)) || /\.rundown$/i.test(name) || / – dispozície\.pdf$/i.test(name) || ['adresar.json', 'serie.json', 'dispozicie-archiv.json', 'archiv-epizody.json', 'kniznice.json'].includes(name);
  // koreňový pár (RUNDOWN APPS) synchronizuje IBA strom 00–04, nič iné (staré priečinky a voľné súbory sa nenahrávajú ani nestiahnu)
  const inTree = (name, rel) => NEWDIR.test(rel || '') && /\.(rundown|json|pdf|xlsx|docx|png|jpe?g)$/i.test(name);
  const BIN = (rel) => /\.(pdf|xlsx|docx|png|jpe?g)$/i.test(rel);                  // the dispozície PDF next to a scenario: bytes, no merge (local wins)
  const read = (f, rel) => (BIN(rel) ? fs.readFileSync(f) : fs.readFileSync(f, 'utf8'));
  const same = (x, y) => (Buffer.isBuffer(x) ? x.equals(y) : x === y);
  const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
  function dav() {
    const c = getCreds(); if (!c) throw new Error('Najprv sa prihláste do Nextcloudu (Nastavenia › Nextcloud).');
    const base = c.server.trim().replace(/\/+$/, '').replace(/\/index\.php$/, '') + '/remote.php/dav/files/' + encodeURIComponent(c.user);
    const auth = 'Basic ' + Buffer.from(c.user + ':' + c.pass).toString('base64');
    const req = async (p, method, opts) => {
      opts = opts || {};
      const r = await fetch(base + enc(p), { method, headers: Object.assign({ Authorization: auth, 'OCS-APIRequest': 'true' }, opts.headers || {}), body: opts.body });
      if (r.status === 401 || r.status === 403) throw new Error('Nextcloud odmietol prihlásenie – skontrolujte meno a heslo aplikácie.');
      return r;
    };
    return { base, req };
  }
  const tag = (x, t) => { const m = new RegExp(`<(?:[\\w-]+:)?${t}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${t}>`).exec(x); return m ? m[1] : ''; };
  // remote files under a folder (recursive Depth: 1, max depth 4) → Map(rel → {etag})
  async function remoteList(D, root, strict) {
    const out = new Map(); const basePath = new URL(D.base).pathname.replace(/\/+$/, '');
    const walk = async (rel, depth) => {
      const r = await D.req(root + (rel ? '/' + rel : '') + '/', 'PROPFIND', { headers: { Depth: '1', 'Content-Type': 'application/xml' },
        body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/><d:resourcetype/></d:prop></d:propfind>' });
      if (r.status === 404) { if (!rel) out.missing = true; return; }
      if (r.status !== 207) throw new Error('Nextcloud: zoznam súborov zlyhal (HTTP ' + r.status + ').');
      const xml = await r.text();
      const resp = xml.match(/<(?:[\w-]+:)?response(?:\s[^>]*)?>[\s\S]*?<\/(?:[\w-]+:)?response>/g) || [];
      for (const x of resp) {
        let href = decodeURIComponent(tag(x, 'href').trim().replace(/^https?:\/\/[^/]+/, ''));
        if (!href.startsWith(basePath)) continue;
        const full = href.slice(basePath.length).replace(/\/+$/, '');
        const rr = full.slice(root.replace(/\/+$/, '').length).replace(/^\/+/, '');
        if (rr === rel) continue;                                     // the folder itself
        const name = rr.split('/').pop();
        if (!name || name.startsWith('.')) continue;
        if (/<(?:[\w-]+:)?collection\s*\/?>/.test(tag(x, 'resourcetype'))) { if (strict && depth === 0 && !NEWDIR.test(rr + '/')) continue; if (depth < 6) await walk(rr, depth + 1); }
        else if (strict ? inTree(name, rr) : isOurs(name, rr)) out.set(rr, { etag: tag(x, 'getetag').replace(/&quot;|"/g, '') });
      }
    };
    await walk('', 0);
    return out;
  }
  function localList(dir, skipTop, strict) {
    const out = new Map();
    const walk = (d, rel, depth) => {
      let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
      for (const x of list) {
        if (x.name.startsWith('.')) continue;
        const f = path.join(d, x.name), r = rel ? rel + '/' + x.name : x.name;
        if (x.isDirectory()) { if (!rel && skipTop.has(x.name)) continue; if (strict && !rel && !NEWDIR.test(x.name + '/')) continue; if (depth < 6) walk(f, r, depth + 1); }
        else if (x.isFile() && (strict ? inTree(x.name, r) : isOurs(x.name, r))) { const s = fs.statSync(f); out.set(r, { file: f, sig: Math.round(s.mtimeMs) + ':' + s.size }); }
      }
    };
    walk(dir, '', 0);
    return out;
  }
  const sigOf = (f) => { try { const s = fs.statSync(f); return Math.round(s.mtimeMs) + ':' + s.size; } catch (_) { return ''; } };
  function mergeText(rel, mine, theirs) {
    if (/\.rundown$/i.test(rel)) {
      const a = RD.normalize(mine), b = RD.normalize(theirs);
      if (a.id !== b.id) return null;                                  // two different scenarios with the same name
      return RD.serialize(RD.merge(a, b));
    }
    const a = JSON.parse(mine), b = JSON.parse(theirs);
    if (/(^|\/)(serie|archiv-epizody|kniznice|library)\.json$/.test(rel) || /\.presentation\.json$/.test(rel)) return (a.m || 0) >= (b.m || 0) ? mine : theirs;   // seasons: newer list wins
    if (/(^|\/)dispozicie-archiv\.json$/.test(rel)) {                   // archive of dispozície: union, the newer item wins
      const map = new Map((a.items || []).map((x) => [x.id, x]));
      for (const x of b.items || []) { const o = map.get(x.id); if (!o || (x.at || 0) > (o.at || 0)) map.set(x.id, x); }
      return JSON.stringify({ items: [...map.values()], m: Math.max(a.m || 0, b.m || 0) });
    }
    const out = Object.assign({}, a, b, { gone: Object.assign({}, a.gone || {}, b.gone || {}) });
    for (const k of ['crew', 'places', 'people']) {
      const map = new Map((a[k] || []).map((x) => [x.id, x]));
      for (const x of b[k] || []) { const o = map.get(x.id); if (!o || (x.m || 0) > (o.m || 0)) map.set(x.id, x); }
      out[k] = [...map.values()].filter((x) => !out.gone[x.id]);
    }
    return JSON.stringify(out, null, 1);
  }

  async function syncPair(D, pair, cnt) {
    const st = state[pair.key] = state[pair.key] || {};
    const remote = await remoteList(D, pair.remote, pair.root);
    if (remote.missing) { if (!pair.root) throw new Error(`Zdieľaný priečinok ${pair.remote} v Nextcloude už neexistuje.`); await mkcols(D, pair.remote); }
    const local = localList(pair.local, pair.skip || new Set(), pair.root);
    const made = new Set();
    const put = async (rel, text) => {
      const dir = rel.split('/').slice(0, -1);
      for (let i = 1; i <= dir.length; i++) { const p = pair.remote + '/' + dir.slice(0, i).join('/'); if (!made.has(p)) { made.add(p); await D.req(p, 'MKCOL'); } }
      const r = await D.req(pair.remote + '/' + rel, 'PUT', { headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8') });
      if (!r.ok) throw new Error(`Nahranie ${rel} zlyhalo (HTTP ${r.status}).`);
      let et = (r.headers.get('oc-etag') || r.headers.get('etag') || '').replace(/"/g, '');
      if (!et) { const l = await remoteList(D, pair.remote, pair.root).catch(() => new Map()); et = (l.get(rel) || {}).etag || ''; }
      cnt.up++; return et;
    };
    const get = async (rel) => { const r = await D.req(pair.remote + '/' + rel, 'GET'); if (!r.ok) throw new Error(`Stiahnutie ${rel} zlyhalo (HTTP ${r.status}).`); return { text: BIN(rel) ? Buffer.from(await r.arrayBuffer()) : await r.text(), etag: (r.headers.get('oc-etag') || r.headers.get('etag') || '').replace(/"/g, '') }; };
    const writeLocal = (rel, text) => { const f = path.join(pair.local, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); if (Buffer.isBuffer(text)) { const t = f + '.tmp-' + process.pid; fs.writeFileSync(t, text); fs.renameSync(t, f); } else writeAtomic(f, text); if (onLocalWrite) onLocalWrite(f); cnt.down++; return f; };
    const keys = new Set([...remote.keys(), ...local.keys(), ...Object.keys(st)]);
    const drop = pair.root ? drops() : {};
    for (const rel of keys) {
      const R = remote.get(rel), L = local.get(rel), S = st[rel];
      if (drop[rel]) {
        if (!L) { try { if (R) { await D.req(pair.remote + '/' + rel, 'DELETE'); cnt.del++; } delete st[rel]; delete drop[rel]; } catch (e) { cnt.err.push(rel + ': ' + e.message); } continue; }
        delete drop[rel];                                              // the file is back here → normal rules
      }
      const lch = L && (!S || S.sig !== L.sig), rch = R && (!S || S.etag !== R.etag);
      try {
        if (L && R) {
          if (!lch && !rch) continue;
          if (lch && !rch) { const et = await put(rel, read(L.file, rel)); st[rel] = { etag: et || R.etag, sig: sigOf(L.file) }; continue; }
          const g = await get(rel);
          if (!lch && rch) { const f = writeLocal(rel, g.text); st[rel] = { etag: g.etag || R.etag, sig: sigOf(f) }; continue; }
          const mine = read(L.file, rel);
          if (same(mine, g.text)) { st[rel] = { etag: g.etag || R.etag, sig: L.sig }; continue; }
          const m = BIN(rel) ? mine : mergeText(rel, mine, g.text);
          if (m == null) {                                             // keep both: theirs next to it
            const alt = rel.replace(/(\.rundown)$/i, ' (Nextcloud)$1'); const f = writeLocal(alt, g.text);
            st[rel] = { etag: g.etag || R.etag, sig: L.sig }; st[alt] = { etag: await put(alt, g.text), sig: sigOf(f) }; continue;
          }
          const f = writeLocal(rel, m); cnt.down--; cnt.merged++;
          st[rel] = { etag: await put(rel, m), sig: sigOf(f) }; cnt.up--;
        } else if (L && !R) {
          if (S && !lch) { fs.mkdirSync(trashDir, { recursive: true }); fs.renameSync(L.file, path.join(trashDir, Date.now() + '_' + path.basename(L.file))); delete st[rel]; cnt.del++; continue; }   // deleted in Nextcloud
          st[rel] = { etag: await put(rel, read(L.file, rel)), sig: L.sig };
        } else if (R && !L) {
          if (S && !rch) { await D.req(pair.remote + '/' + rel, 'DELETE'); delete st[rel]; cnt.del++; continue; }                 // deleted here → Nextcloud trash bin
          const g = await get(rel); const f = writeLocal(rel, g.text); st[rel] = { etag: g.etag || R.etag, sig: sigOf(f) };
        } else delete st[rel];
      } catch (e) { cnt.err.push(rel + ': ' + e.message); }
    }
  }
  async function mkcols(D, p) { const parts = p.split('/').filter(Boolean); for (let i = 1; i <= parts.length; i++) await D.req('/' + parts.slice(0, i).join('/'), 'MKCOL'); }

  function pairs(conf) {
    const root0 = String(conf.root || '').trim(), root = '/' + (!root0 || /^\/?Rundown Companion\/?$/i.test(root0) ? 'RUNDOWN APPS' : root0).split('/').filter(Boolean).join('/');   // starý koreň „Rundown Companion“ = nový RUNDOWN APPS
    const libs = (conf.libs || []).filter((l) => l.remote && l.name);
    const out = [{ key: 'root:' + root, root: true, remote: root, local: localRoot(), skip: new Set(libs.map((l) => l.name)) }];
    for (const l of libs) out.push({ key: 'lib:' + l.remote, remote: '/' + l.remote.split('/').filter(Boolean).join('/'), local: path.join(localRoot(), l.name) });
    return out;
  }
  async function run() {
    const conf = getConf();
    if (paused) return status;
    if (!conf || !conf.on) { emit({ state: 'off' }); return status; }
    emit({ state: 'syncing', msg: '' });
    const cnt = { up: 0, down: 0, merged: 0, del: 0, err: [] };
    try {
      const D = dav();
      for (const p of pairs(conf)) { fs.mkdirSync(p.local, { recursive: true }); await syncPair(D, p, cnt); }
      saveState();
      emit({ state: cnt.err.length ? 'error' : 'ok', at: Date.now(), msg: cnt.err.slice(0, 3).join('\n'), up: cnt.up, down: cnt.down, merged: cnt.merged, del: cnt.del });
    } catch (e) { saveState(); emit({ state: 'error', at: Date.now(), msg: e.message }); }
    return status;
  }
  function now() {
    if (running) { again = true; return running; }
    running = run().finally(() => { running = null; if (again) { again = false; soon(1000); } });
    return running;
  }
  function soon(ms) { clearTimeout(timer); timer = setTimeout(now, ms == null ? 4000 : ms); }
  // remote folders for the folder picker
  async function folders(p) {
    const D = dav(); const basePath = new URL(D.base).pathname.replace(/\/+$/, '');
    const dir = '/' + String(p || '').split('/').filter(Boolean).join('/');
    const r = await D.req(dir === '/' ? '/' : dir + '/', 'PROPFIND', { headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' });
    if (r.status !== 207) throw new Error('Nextcloud: priečinok sa nedá otvoriť (HTTP ' + r.status + ').');
    const xml = await r.text(); const out = [];
    for (const x of xml.match(/<(?:[\w-]+:)?response(?:\s[^>]*)?>[\s\S]*?<\/(?:[\w-]+:)?response>/g) || []) {
      const href = decodeURIComponent(tag(x, 'href').trim().replace(/^https?:\/\/[^/]+/, ''));
      const full = '/' + href.slice(basePath.length).split('/').filter(Boolean).join('/');
      if (full === dir || !/<(?:[\w-]+:)?collection\s*\/?>/.test(tag(x, 'resourcetype'))) continue;
      out.push(full);
    }
    return out.sort((a, b) => a.localeCompare(b, 'sk'));
  }
  // Upratať: wait for a running sync, no sync while files move; dropped(rels) = old paths (relative to the projects folder)
  const pause = async () => { paused = true; clearTimeout(timer); try { await running; } catch (_) {} };
  const resume = () => { paused = false; };
  const dropped = (rels) => { const d = drops(); for (const r of rels) d[r] = Date.now(); saveState(); };
  // Nextcloud upratanie: zoznam (dry) / zmazanie všetkého v koreni RUNDOWN APPS mimo stromu 00–04 + starého priečinka „Rundown Companion“
  async function clean(conf, dry) {
    const D = dav(), basePath = new URL(D.base).pathname.replace(/\/+$/, '');
    const root = '/' + String((conf && conf.root) || 'RUNDOWN APPS').split('/').filter(Boolean).join('/');
    const tree = new Set(['00 SYSTEM', '01 LIBRARY', '02 LOCATIONS', '03 CREW', '04 STARS']);
    const items = [];
    const ls = async (p) => {
      const r = await D.req(p + '/', 'PROPFIND', { headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' });
      if (r.status === 404) return []; if (r.status !== 207) throw new Error('Nextcloud: zoznam zlyhal (HTTP ' + r.status + ').');
      const xml = await r.text(), out = [];
      for (const x of xml.split(/<(?:[\w-]+:)?response>/).slice(1)) {
        const href = decodeURIComponent(tag(x, 'href').trim().replace(/^https?:\/\/[^/]+/, '')); if (!href.startsWith(basePath)) continue;
        const full = href.slice(basePath.length).replace(/\/+$/, ''); if (full === p) continue; out.push(full);
      }
      return out;
    };
    for (const f of await ls(root)) { const n = f.split('/').pop(); if (!tree.has(n)) items.push(f); }
    if (root.toLowerCase() !== '/rundown companion') for (const f of await ls('')) if (f.toLowerCase() === '/rundown companion') items.push(f);
    if (!dry) for (const f of items) { const r = await D.req(f, 'DELETE'); if (![200, 204, 404].includes(r.status)) throw new Error('Nextcloud: zmazanie ' + f + ' zlyhalo (HTTP ' + r.status + ').'); }
    return items;
  }
  return { now, soon, clean, status: () => status, folders, reset: () => { const d = state._drop; state = d ? { _drop: d } : {}; saveState(); }, mergeText, pause, resume, dropped };
}
module.exports = { createSync };
