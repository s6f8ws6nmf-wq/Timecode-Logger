// Library sync between the Mac and the iPhone app (both directions, last change wins).
// Every sequence, shoot day and log entry carries `m` = time of its last change (ms); deleted entries leave
// a tombstone in day.tomb { uid: m }. A sync exchanges only what changed since the other side's cursor.
// Used by the renderer (open library, <script>) and by main.js (library files that are not open, require()).
//
// changes = { lib: {id, name, fps, m}, seqs: [{id, name, m}], days: [{seq, id, label, date, m}],
//             entries: [{seq, day, uid, tc, label, note, src, by, m}], dels: [{seq, day, uid, m}] }
'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LibSync = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const now = () => Date.now();
  const H = (a) => JSON.stringify(a);
  const entryHash = (e) => H([e.tc, e.label || '', e.note || '', e.src || '', e.by || '', e.scene || '', e.flag ? 'F' : '', e.crew || '']);

  // Give `m` to everything that changed since the last call (cache = Map kept by the caller).
  // initOnly: just remember the current state (library opened) – nothing is stamped.
  function stamp(lib, cache, initOnly) {
    const t = now();
    const mark = (key, hash, obj) => {
      const prev = cache.get(key);
      if (!prev || prev.h !== hash) {
        const m = initOnly ? (obj.m || 0) : t;
        cache.set(key, { h: hash, m });
        obj.m = m;
      } else obj.m = prev.m;            // working copies (stashDay) lose m – put it back
    };
    mark('L', H([lib.name, String(lib.fps || '')]), lib);
    for (const q of lib.sequences || []) {
      mark('S' + q.id, H([q.name]), q);
      for (const d of q.days || []) {
        mark('D' + d.id, H([d.label, d.date || '']), d);
        d.tomb = d.tomb || {};
        const seen = new Set();
        for (const e of d.entries || []) { mark('E' + e.uid, entryHash(e), e); seen.add(e.uid); }
        const before = cache.get('U' + d.id);
        if (before && !initOnly) for (const uid of before) if (!seen.has(uid)) { d.tomb[uid] = t; cache.delete('E' + uid); }
        cache.set('U' + d.id, seen);
      }
    }
  }

  function changesSince(lib, since) {
    const newer = (m) => !(since > 0) || (m || 0) > since;
    const out = { lib: { id: lib.id, name: lib.name, fps: String(lib.fps || '25'), m: lib.m || 0 }, seqs: [], days: [], entries: [], dels: [] };
    for (const q of lib.sequences || []) {
      let seqNeeded = newer(q.m);
      for (const d of q.days || []) {
        let dayNeeded = newer(d.m);
        for (const e of d.entries || []) {
          if (newer(e.m)) {
            out.entries.push({ seq: q.id, day: d.id, uid: e.uid, tc: e.tc, label: e.label || '', note: e.note || '', src: e.src || '', by: e.by || '', ...(e.scene ? { scene: e.scene } : {}), ...(e.flag ? { flag: true } : {}), ...(e.crew ? { crew: e.crew } : {}), m: e.m || 0 });
            dayNeeded = true;
          }
        }
        for (const [uid, m] of Object.entries(d.tomb || {})) if (newer(m)) { out.dels.push({ seq: q.id, day: d.id, uid, m }); dayNeeded = true; }
        if (dayNeeded) { out.days.push({ seq: q.id, id: d.id, label: d.label, date: d.date || '', m: d.m || 0 }); seqNeeded = true; }
      }
      if (seqNeeded) out.seqs.push({ id: q.id, name: q.name, m: q.m || 0 });
    }
    return out;
  }

  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  // Apply changes from the other side; the newer `m` wins. Returns the ids of the days that changed.
  function merge(lib, ch) {
    const touched = new Set();
    if (!ch) return touched;
    lib.sequences = lib.sequences || [];
    if (ch.lib && num(ch.lib.m) > (lib.m || 0)) {
      if (ch.lib.name) lib.name = str(ch.lib.name, 120);
      if (ch.lib.fps) lib.fps = str(String(ch.lib.fps), 10);
      lib.m = num(ch.lib.m);
    }
    const seqOf = (id) => {
      let q = lib.sequences.find((x) => x.id === id);
      if (!q) { q = { id, name: 'Sekvencia', created: new Date().toISOString(), m: 0, days: [], ph: 1 }; lib.sequences.push(q); }
      return q;
    };
    const dayOf = (seqId, id) => {
      const q = seqOf(seqId);
      let d = q.days.find((x) => x.id === id);
      if (!d) { d = { id, label: 'Deň', date: '', created: new Date().toISOString(), m: 0, entries: [], transcript: [], suggestions: [], tomb: {}, ph: 1 }; q.days.push(d); }
      d.entries = d.entries || []; d.tomb = d.tomb || {};
      return d;
    };
    for (const s of ch.seqs || []) {
      if (typeof s.id !== 'string') continue;
      const q = seqOf(s.id);
      if (num(s.m) > (q.m || 0) || q.ph) { q.name = str(s.name, 120) || q.name; q.m = Math.max(q.m || 0, num(s.m)); delete q.ph; }
    }
    for (const x of ch.days || []) {
      if (typeof x.id !== 'string' || typeof x.seq !== 'string') continue;
      const d = dayOf(x.seq, x.id);
      if (num(x.m) > (d.m || 0) || d.ph) {
        d.label = str(x.label, 60) || d.label; d.date = str(x.date, 10) || d.date; d.m = Math.max(d.m || 0, num(x.m)); delete d.ph; touched.add(d.id);
      }
    }
    for (const x of ch.dels || []) {
      if (typeof x.uid !== 'string' || typeof x.seq !== 'string' || typeof x.day !== 'string') continue;
      const d = dayOf(x.seq, x.day), m = num(x.m);
      if ((d.tomb[x.uid] || 0) < m) d.tomb[x.uid] = m;
      const i = d.entries.findIndex((e) => e.uid === x.uid);
      if (i >= 0 && (d.entries[i].m || 0) <= m) { d.entries.splice(i, 1); touched.add(d.id); }
    }
    for (const x of ch.entries || []) {
      if (typeof x.uid !== 'string' || typeof x.seq !== 'string' || typeof x.day !== 'string') continue;
      const d = dayOf(x.seq, x.day), m = num(x.m);
      if ((d.tomb[x.uid] || 0) >= m && d.tomb[x.uid]) continue;          // deleted later than this version
      const e = { uid: x.uid.slice(0, 64), tc: str(x.tc, 11), label: str(x.label, 40), note: str(x.note, 4000), m };
      if (x.src) e.src = str(x.src, 20);
      if (x.by) e.by = str(x.by, 40);
      if (x.scene) e.scene = str(x.scene, 64);          // Rundown Companion scene id
      if (x.flag === true) e.flag = true;
      if (typeof x.crew === 'string' && /^[A-D]$/.test(x.crew)) e.crew = x.crew;
      const i = d.entries.findIndex((y) => y.uid === x.uid);
      if (i < 0) { d.entries.push(e); touched.add(d.id); }
      else if ((d.entries[i].m || 0) < m) { d.entries[i] = { ...d.entries[i], ...e }; if (x.flag === false || x.flag === undefined && false) delete d.entries[i].flag; touched.add(d.id); }
    }
    for (const q of lib.sequences) for (const d of q.days) if (touched.has(d.id)) d.entries.sort((a, b) => (a.tc < b.tc ? -1 : a.tc > b.tc ? 1 : 0));
    return touched;
  }

  // A new library file from what the other side sent (first sync of a library made on the iPhone).
  function fromChanges(ch) {
    const lib = { app: 'TimecodeLogger', kind: 'library', version: 2, fps: String((ch.lib && ch.lib.fps) || '25'), id: ch.lib.id, name: (ch.lib && ch.lib.name) || 'Knižnica z iPhonu',
      created: new Date().toISOString(), modified: new Date().toISOString(), current: null, sequences: [], m: num(ch.lib && ch.lib.m) };
    merge(lib, ch);
    for (const q of lib.sequences) if (!q.days.length) q.days.push({ id: 'd' + Math.random().toString(36).slice(2, 10), label: 'Deň 0', date: '', entries: [], transcript: [], suggestions: [], tomb: {}, m: 0 });
    const q = lib.sequences[lib.sequences.length - 1];
    if (q) lib.current = { seq: q.id, day: q.days[q.days.length - 1].id };
    return lib;
  }

  return { stamp, changesSince, merge, fromChanges };
});
