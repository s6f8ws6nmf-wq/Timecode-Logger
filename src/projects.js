// Project browser for the phone companions: remembers projects saved/opened on this Mac,
// and serves their list and contents. Opening / creating projects is delegated to the main window.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const idOf = (p) => crypto.createHash('sha1').update(p).digest('hex').slice(0, 12);

function createProjects({ file, docsDir, log }) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')).projects || []; } catch (_) {}
  const save = () => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ projects: list }, null, 1)); } catch (_) {} };

  function summary(p, data) {
    return {
      path: p, name: data.name || path.basename(p, path.extname(p)), sequence: data.sequence || '', day: data.shootDay || '',
      created: data.created || '', modified: data.modified || new Date().toISOString(), count: (data.entries || []).length
    };
  }
  function remember(p, data) {
    if (!p) return;
    list = list.filter((x) => x.path !== p);
    list.unshift(summary(p, data || {}));
    list = list.slice(0, 200);
    save();
  }
  // also pick up projects saved in the default folder (e.g. copied from another Mac)
  function scanDocs() {
    try {
      for (const f of fs.readdirSync(docsDir)) {
        if (!/\.tclog$/i.test(f)) continue;
        const p = path.join(docsDir, f);
        if (list.some((x) => x.path === p)) continue;
        try { list.push(summary(p, JSON.parse(fs.readFileSync(p, 'utf8')))); } catch (_) {}
      }
    } catch (_) {}
  }
  function all() {
    scanDocs();
    list = list.filter((x) => fs.existsSync(x.path));
    list.sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
    return list.map((x) => ({ id: idOf(x.path), ...x }));
  }
  function byId(id) { return all().find((x) => x.id === id) || null; }
  function read(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }

  // Unique default file name in ~/Documents/Timecode Logger for projects that were never saved.
  function defaultPath(base) {
    fs.mkdirSync(docsDir, { recursive: true });
    const clean = String(base || 'Projekt').replace(/[\/\\:*?"<>|]/g, '-').trim() || 'Projekt';
    let p = path.join(docsDir, clean + '.tclog'), n = 2;
    while (fs.existsSync(p)) p = path.join(docsDir, `${clean} (${n++}).tclog`);
    return p;
  }

  return { remember, all, byId, read, defaultPath, idOf };
}

module.exports = { createProjects, idOf };
