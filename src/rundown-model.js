// Rundown Companion – data model, file format (.rundown), merge, checks and the text format for Claude.
// Shared by the editor (Mac app, iPhone/iPad app, browser) and by Timecode Logger (require from Node).
'use strict';
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RD = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const FORMAT = 'rundown-companion';
  const VERSION = 1;

  const BLOCK_TYPES = {
    scene: { name: 'Scéna', short: 'SCÉNA' },
    tmz: { name: 'Playout – čo sa hrá z playoutu', short: 'PLAYOUT' },
    split: { name: 'Delenie štábu', short: 'DELENIE ŠTÁBU' },
    merge: { name: 'Zlúčenie štábu', short: 'ZLÚČENIE ŠTÁBU' },
    band: { name: 'Pás (STOPTRIK, PREDTÝM – POTOM …)', short: 'PÁS' },
    note: { name: 'Poznámka cez celú šírku', short: 'POZNÁMKA' },
    sync: { name: 'Synchróny – otázky pre postavy', short: 'SYNCHRÓNY' },
    slate: { name: 'Klapka (z Timecode Loggera)', short: 'KLAPKA' },
  };
  const CREW_COLORS = { A: '#A5D4E3', B: '#F9C9A4', C: '#C6E2B0', D: '#E3C9F0' };
  const DEFAULT_LISTS = {
    cameras: ['CAM A', 'CAM B', 'CAM C', 'CAM D', 'PTZ', 'GO PRO', '360°', 'PRENOSÁK', 'CUPRA RIG'],
    sound: ['ZVUK A', 'ZVUK B', 'MIKROPORTY', 'IBA ZVUK'],
    locations: [],
  };

  const now = () => Date.now();
  const rid = (p) => (p || 'b') + now().toString(36) + Math.random().toString(36).slice(2, 7);
  const S = (v, n) => (typeof v === 'string' ? (n ? v.slice(0, n) : v) : '');
  const arr = (v) => (Array.isArray(v) ? v : []);
  const strs = (v) => arr(v).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());

  function newBlock(type, extra) {
    const b = { id: rid('b'), type: type || 'scene', title: '', text: '', notes: '', goal: '', time: '', location: '',
      cams: [], camCount: 0, sound: [], crew: '', media: [], note: '', props: '', pp: '', fields: [], people: [], m: now() };
    if (b.type === 'split') { b.title = 'DELENIE ŠTÁBU'; b.crews = [newCrew('A'), newCrew('B')]; }
    if (b.type === 'sync') { b.title = 'SYNCHRÓNY'; b.items = []; }
    if (b.type === 'merge') b.title = 'ZLÚČENIE ŠTÁBU';
    if (b.type === 'band') { b.title = 'STOPTRIK'; b.color = 'red'; }
    if (b.type === 'slate') { b.title = 'KLAPKA'; b.tc = ''; }
    if (b.type === 'tmz') b.tmz = { source: '', dur: '' };
    return Object.assign(b, extra || {});
  }
  function newCrew(id, x) {
    x = x || {};
    return { id: id, name: S(x.name, 80), who: S(x.who, 600), cams: strs(x.cams), sound: strs(x.sound), people: strs(x.people), notes: S(x.notes) };
  }
  // season / episode code for the header: S02E05, unknown parts stay Sxx / Exx
  function epCode(p) {
    const n = (v) => { const t = String(v == null ? '' : v).trim(); return /^\d+$/.test(t) ? t.padStart(2, '0') : t; };
    const se = n(p.season), ep = n(p.episode);
    return 'S' + (se || 'xx') + 'E' + (ep || 'xx');
  }
  function newDay(label, extra) {
    return Object.assign({ id: rid('d'), label: label || 'DEŇ 1', title: '', date: '', blocks: [], m: now() }, extra || {});
  }
  function newProject(extra) {
    const t = now();
    return Object.assign({
      format: FORMAT, version: VERSION, id: rid('r'), created: new Date(t).toISOString(), m: t,
      show: 'NA NOŽE', title: 'NÁZOV', season: '', episode: '', tagline: '', watermark: 'NETLAČIŤ – POUŽÍVAŤ IBA ELEKTRONICKÚ VERZIU', footer: '', props: [],
      logo: '', qr: '', header: [
        { label: 'MIESTO', value: '' }, { label: 'VÝROBA', value: '' },
        { label: 'PREZENTÁCIA', value: '' }, { label: 'VŠETKY FOTKY', value: '' }, { label: '360° KAMERY', value: '' }],
      intro: '', place: { title: 'DOPLŇUJÚCE INFORMÁCIE', photos: [], text: '' },
      people: [], peopleNote: '',
      nextcloud: { url: '', password: '' },
      lists: JSON.parse(JSON.stringify(DEFAULT_LISTS)),
      days: [newDay('DEŇ 0')],
    }, extra || {});
  }

  // ---------- rich text (a small HTML subset, the same in every app) ----------
  const ALLOWED = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', BR: 'br', UL: 'ul', OL: 'ol', LI: 'li', P: 'div', DIV: 'div', A: 'a', SPAN: 'span', FONT: 'span', S: 's', STRIKE: 's', DEL: 's' };
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const isRed = (el) => {
    const c = ((el.getAttribute && (el.getAttribute('color') || '')) + ' ' + ((el.style && el.style.color) || '') + ' ' + (el.className || '')).toLowerCase();
    return /\bred\b|#b01c1c|#c00|#f00|#ff0000|rgb\(\s*(1[5-9]\d|2\d\d)\s*,\s*([0-6]?\d)\s*,\s*([0-6]?\d)\s*\)|\br\b/.test(c);
  };
  // DOM based (browser). Node callers keep the stored HTML as it is.
  function cleanHtml(html) {
    if (typeof document === 'undefined') return S(html);
    const tpl = document.createElement('template');
    tpl.innerHTML = S(html);
    const walk = (node) => {
      let out = '';
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { out += esc(n.nodeValue).replace(/ /g, ' '); continue; }
        if (n.nodeType !== 1) continue;
        const tag = ALLOWED[n.tagName];
        const inner = walk(n);
        if (!tag) { out += /^(SCRIPT|STYLE|META|TITLE|HEAD)$/.test(n.tagName) ? '' : inner; continue; }
        if (tag === 'br') { out += '<br>'; continue; }
        if (tag === 'a') { const h = n.getAttribute('href') || ''; out += /^(https?:|mailto:)/i.test(h) ? `<a href="${esc(h)}">${inner}</a>` : inner; continue; }
        if (tag === 'span') { out += isRed(n) ? `<span class="r">${inner}</span>` : inner; continue; }
        let wrapped = `<${tag}>${inner}</${tag}>`;
        if (n.style && /bold|[6-9]00/.test(n.style.fontWeight || '') && tag !== 'b') wrapped = `<b>${wrapped}</b>`;
        out += wrapped;
      }
      return out;
    };
    return walk(tpl.content).replace(/<div><\/div>/g, '<div><br></div>');
  }
  // HTML → plain text (Node and browser)
  function htmlToText(html) {
    return S(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li)>/gi, '\n').replace(/<li>/gi, '- ').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();
  }
  // HTML → light markdown for Claude: **bold**, *italic*, !!red!!, ~~strike~~, "- " bullets
  function htmlToMd(html) {
    return S(html)
      .replace(/<b>([\s\S]*?)<\/b>/gi, '**$1**').replace(/<i>([\s\S]*?)<\/i>/gi, '*$1*').replace(/<u>([\s\S]*?)<\/u>/gi, '$1')
      .replace(/<s>([\s\S]*?)<\/s>/gi, '~~$1~~')
      .replace(/<span class="r">([\s\S]*?)<\/span>/gi, '!!$1!!').replace(/<a href="([^"]*)">([\s\S]*?)<\/a>/gi, (m, h, t) => (htmlToText(t) === h ? h : `[${t}](${h})`))
      .replace(/<br\s*\/?>/gi, '\n').replace(/<li>/gi, '- ').replace(/<\/(div|p|li)>/gi, '\n').replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
      .replace(/\*\*\s*\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim();
  }
  function inlineMd(s) {
    return esc(s)
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>')
      .replace(/\*\*\*([^*]+)\*\*\*/g, '<b><i>$1</i></b>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<i>$2</i>')
      .replace(/!!([^!]+)!!/g, '<span class="r">$1</span>').replace(/~~([^~]+)~~/g, '<s>$1</s>');
  }
  function mdToHtml(md) {
    const lines = S(md).replace(/\r/g, '').split('\n');
    let out = '', inList = false;
    for (const ln of lines) {
      const m = /^\s*[-•*]\s+(.*)$/.exec(ln);
      if (m && !/^\s*\*\*/.test(ln)) { if (!inList) { out += '<ul>'; inList = true; } out += `<li>${inlineMd(m[1])}</li>`; continue; }
      if (inList) { out += '</ul>'; inList = false; }
      out += ln.trim() ? `<div>${inlineMd(ln)}</div>` : '<div><br></div>';
    }
    if (inList) out += '</ul>';
    return out.replace(/^(<div><br><\/div>)+|(<div><br><\/div>)+$/g, '');
  }

  // ---------- normalize (anything read from disk / paste / other app) ----------
  function normMedia(x) {
    if (!x || typeof x !== 'object') return null;
    const kind = x.kind === 'link' || x.kind === 'video' || x.kind === 'file' ? x.kind : 'photo';
    const o = { id: S(x.id) || rid('m'), kind, url: S(x.url, 2000), title: S(x.title, 300) };
    if (kind === 'photo' && typeof x.thumb === 'string' && x.thumb.startsWith('data:image/')) o.thumb = x.thumb;
    if (x.w) o.w = Number(x.w) || 0; if (x.h) o.h = Number(x.h) || 0;
    if (kind === 'photo' && x.crop && typeof x.crop === 'object') {
      const n = (v, a, b, d) => { v = Number(v); return isFinite(v) ? Math.min(b, Math.max(a, v)) : d; };
      o.crop = { r: n(x.crop.r, 0, 10, 0), x: n(x.crop.x, 0, 1, 0.5), y: n(x.crop.y, 0, 1, 0.5), z: n(x.crop.z, 1, 5, 1) };
    }
    return (o.url || o.thumb) ? o : null;
  }
  // how a photo is cut: its own setting, or automatic (one photo = whole, more = the same 110:76 shape)
  const AUTO_RATIO = 110 / 76;
  function cropOf(m, count) {
    if (m && m.crop) return m.crop;
    return count === 1 ? { r: 0, x: 0.5, y: 0.5, z: 1 } : { r: AUTO_RATIO, x: 0.5, y: 0.5, z: 1 };
  }
  // the part of a w×h picture that is shown → { sx, sy, sw, sh } (the same as CSS cover + object-position + scale)
  function cropRect(w, h, c) {
    if (!c || !c.r) return { sx: 0, sy: 0, sw: w, sh: h };
    let bw = w, bh = h;
    if (w / h > c.r) bw = h * c.r; else bh = w / c.r;
    const sw = bw / (c.z || 1), sh = bh / (c.z || 1);
    return { sx: (w - sw) * c.x, sy: (h - sh) * c.y, sw, sh };
  }
  function normBlock(x) {
    if (!x || typeof x !== 'object') return null;
    const type = BLOCK_TYPES[x.type] ? x.type : 'scene';
    const b = newBlock(type);
    b.id = S(x.id, 64) || b.id; b.m = Number(x.m) || 0;
    for (const k of ['title', 'time', 'location', 'goal', 'crew', 'color']) if (typeof x[k] === 'string') b[k] = x[k];
    for (const k of ['text', 'notes']) b[k] = S(x[k]);
    b.cams = strs(x.cams); b.sound = strs(x.sound); b.camCount = Math.max(0, Math.min(20, Number(x.camCount) || 0));
    b.media = arr(x.media).map(normMedia).filter(Boolean);
    if (type === 'split') b.crews = arr(x.crews).filter((c) => c && c.id).map((c) => ({ id: S(c.id, 4).toUpperCase(), who: S(c.who, 400), name: S(c.name, 60) }));
    if (type === 'split' && !b.crews.length) b.crews = [{ id: 'A', who: '' }, { id: 'B', who: '' }];
    if (type === 'tmz') b.tmz = { source: S((x.tmz || {}).source, 2000), dur: S((x.tmz || {}).dur, 20) };
    if (x.status) b.status = S(x.status, 20);
    if (Array.isArray(x.log)) b.log = x.log.filter((e) => e && e.tc).map((e) => ({ tc: S(e.tc, 11), label: S(e.label, 40), note: S(e.note, 4000), by: S(e.by, 40), day: S(e.day, 40) }));
    if (x.prod) b.prod = S(x.prod);
    b.note = S(x.note);
    b.props = S(x.props); b.pp = S(x.pp);
    if (/\b(PP|PRODUCT\s*PLACEMENT|REKVIZIT[AY]?|REKV\.)\s*[:–-]/i.test(htmlToText(b.note))) moveNoteLists(b);
    b.fields = arr(x.fields).filter((f) => f && typeof f === 'object').map((f) => ({ id: S(f.id, 40) || rid('f'), label: S(f.label, 80), text: S(f.text) }));
    b.people = strs(x.people);
    if (type === 'split') b.crews = b.crews.map((c, i) => newCrew(c.id, arr(x.crews).filter((y) => y && y.id)[i]));
    if (type === 'sync') b.items = arr(x.items).filter((it) => it && typeof it === 'object').map((it) => ({ id: S(it.id, 40) || rid('s'), name: S(it.name, 80), sub: S(it.sub, 200), text: S(it.text), person: S(it.person, 64) }));
    if (x.fromLogger) b.fromLogger = true;
    if (type === 'slate') { b.tc = S(x.tc, 20); if (x.src) b.src = S(x.src, 64); }
    return b;
  }
  function normalize(x) {
    if (typeof x === 'string') x = JSON.parse(x);
    if (!x || typeof x !== 'object') throw new Error('Súbor nie je scenár Rundown Companion.');
    if (x.format && x.format !== FORMAT) throw new Error('Neznámy formát súboru: ' + x.format);
    const p = newProject();
    p.days = [];
    p.id = S(x.id, 64) || p.id; p.m = Number(x.m) || 0; p.created = S(x.created) || p.created;
    for (const k of ['show', 'title', 'tagline', 'watermark', 'footer', 'logo', 'qr', 'intro', 'peopleNote', 'library']) if (typeof x[k] === 'string') p[k] = x[k];
    if (typeof x.color === 'string' && /^#[0-9a-f]{6}$/i.test(x.color)) p.color = x.color;
    for (const k of ['dispoColor', 'presColor']) if (typeof x[k] === 'string' && /^#[0-9a-f]{6}$/i.test(x[k])) p[k] = x[k];      // library colours: dispozície, casting presentations
    for (const k of ['season', 'episode']) if (x[k] != null) p[k] = S(String(x[k]), 10);
    // Koncept: sections of bullet points (+ photos) – ideas for the scenario and the base for AI
    if (x.concept && Array.isArray(x.concept.sections)) p.concept = { m: Number(x.concept.m) || 0, sections: x.concept.sections.filter((o) => o && typeof o === 'object').map((sec) => ({
      id: S(sec.id, 64) || rid('k'), title: S(sec.title, 120), photos: arr(sec.photos).map(normMedia).filter(Boolean),
      items: arr(sec.items).filter((i) => i && typeof i === 'object').map((i) => ({ id: S(i.id, 64) || rid('i'), text: S(i.text, 4000), lvl: Math.max(0, Math.min(3, Number(i.lvl) || 0)) })) })) };
    // Castingová prezentácia: slides 16:9 {kind 'title'|'text'|'people'|'photos', title, text (html), photos, link, people (ids, empty = all)}
    if (x.pres && Array.isArray(x.pres.slides)) p.pres = { m: Number(x.pres.m) || 0, sub: S(x.pres.sub, 200), slides: x.pres.slides.filter((o) => o && typeof o === 'object').map((sl) => ({
      id: S(sl.id, 64) || rid('s'), kind: ['title', 'text', 'people', 'photos', 'info'].includes(sl.kind) ? sl.kind : 'text', title: S(sl.title, 120), text: S(sl.text, 20000),
      link: S(sl.link, 1000), photos: arr(sl.photos).map(normMedia).filter(Boolean), people: strs(sl.people),
      addr: S(sl.addr, 300), zoom: Math.max(12, Math.min(18, Number(sl.zoom) || 16)), map: typeof sl.map === 'string' && /^data:image\//.test(sl.map) && sl.map.length < 900000 ? sl.map : '' })) };
    // Casting › Podnik: basic facts about the restaurant {m, fields[{id, label, value, note}]} (newer m wins in merge)
    if (x.venue && Array.isArray(x.venue.fields)) p.venue = { m: Number(x.venue.m) || 0, fields: x.venue.fields.filter((o) => o && typeof o === 'object').map((f) => ({ id: S(f.id, 64) || rid('v'), label: S(f.label, 120), value: S(f.value, 400), note: S(f.note, 1000) })) };
    if (Array.isArray(x.header)) p.header = x.header.filter((r) => r && typeof r.label === 'string').map((r) => ({ label: S(r.label, 80), value: S(r.value, 2000) }));
    if (x.place) p.place = { title: (S(x.place.title, 120) || '').replace(/^KDE SME$/i, '') || 'DOPLŇUJÚCE INFORMÁCIE', text: S(x.place.text), photos: arr(x.place.photos).map(normMedia).filter(Boolean) };
    p.people = arr(x.people).filter((q) => q && typeof q === 'object').map((q) => ({ id: S(q.id) || rid('p'), name: S(q.name, 80), age: S(String(q.age == null ? '' : q.age), 10),
      role: S(q.role, 120), desc: S(q.desc), story: S(q.story, 400), hear: S(q.hear), photo: typeof q.photo === 'string' ? q.photo : '', absent: !!q.absent,
      host: !!q.host, minor: !!q.minor, videos: arr(q.videos).map(normMedia).filter(Boolean).map((v) => Object.assign(v, { kind: 'video' })) }));
    if (x.dispo) p.dispo = normDispo(x.dispo);
    p.props = arr(x.props).filter((r) => r && typeof r === 'object').map((r) => ({ id: S(r.id, 64) || rid('k'), name: S(r.name, 300), qty: S(String(r.qty == null ? '' : r.qty), 20),
      block: S(r.block, 64), who: S(r.who, 200), note: S(r.note, 1000), done: !!r.done, m: Number(r.m) || 0 }));
    if (x.nextcloud) p.nextcloud = { url: S(x.nextcloud.url, 500), password: S(x.nextcloud.password, 200), dir: S(x.nextcloud.dir, 500) };
    const l = x.lists || {};
    p.lists = { cameras: l.cameras ? strs(l.cameras) : DEFAULT_LISTS.cameras.slice(), sound: l.sound ? strs(l.sound) : DEFAULT_LISTS.sound.slice(), locations: strs(l.locations) };
    p.days = arr(x.days).map((d) => d && ({ id: S(d.id, 64) || rid('d'), label: S(d.label, 60), title: S(d.title, 300), date: S(d.date, 10), m: Number(d.m) || 0,
      blocks: arr(d.blocks).map(normBlock).filter(Boolean) })).filter(Boolean);
    if (!p.days.length) p.days.push(newDay('DEŇ 0'));
    // rekvizity are written in the scene's note now („REKVIZITY: …“) – move the old list there once
    if (p.props.length) {
      const scenes = p.days.flatMap((d) => d.blocks.filter((b) => b.type === 'scene'));
      for (const r of p.props) {
        if (!r.name) continue;
        const b = scenes.find((y) => y.id === r.block) || scenes[0]; if (!b) continue;
        if (htmlToText(b.note).toLowerCase().includes(r.name.toLowerCase())) continue;
        const t = `REKVIZITY: ${r.name}${r.qty ? ' (' + r.qty + ')' : ''}${r.who ? ' – zabezpečí ' + r.who : ''}${r.note ? ' – ' + r.note : ''}`;
        b.note = (b.note || '') + `<div>${esc(t)}</div>`;
      }
      p.props = [];
    }
    if (x.logger) p.logger = x.logger;
    // deleted days / blocks (so that merging with an older copy does not bring them back)
    p.gone = {}; if (x.gone && typeof x.gone === 'object') for (const [k, v] of Object.entries(x.gone).slice(-3000)) if (Number(v)) p.gone[S(k, 64)] = Number(v);
    return p;
  }
  // ---------- dispozície (call sheet): per day departures (zraz, presun), program from the scenario, own rows, return, lodging ----------
  const NOTICE = 'ZDÔRAZNIŤ ÚČINKUJÚCIM SYSTÉM PORTOVANIA:\nKEĎ PRÍDU DO PRÁCE – PRÍDU NAJPRV NA URČENÉ MIESTO, KDE DOSTANÚ PORT. TEN MAJÚ NA SEBE AŽ DO MOMENTU, KÝM NEODÍDU. AK BUDÚ CHCIEŤ ODÍSŤ, VŠETKO SI ZBALIA A PRÍDU NA URČENÉ MIESTO, KDE ICH ODPORTUJEME! V REŠTAURÁCII SA MÔŽU POHYBOVAŤ IBA S PORTOM!!! NIKTO SA NEPÝTA, KEDY IM UŽ DÁME PORT DOLE.';
  function newDispo() { return { client: '', terms: '', placeName: '', placeAddr: '', placeNote: '', contacts: [{ role: 'Plac', name: '', phone: '', email: '' }, { role: 'Produkcia', name: '', phone: '', email: '' }], crew: [], cars: [], hotels: [], lists: { people: true, pp: true, props: true }, notice: NOTICE, baseName: '', base: '', reserve: 15, days: [], m: 0 }; }
  function normDispo(x) {
    if (!x || typeof x !== 'object') return null;
    const T = (v) => { const m = /^(\d{1,2})[:.](\d{2})$/.exec(S(v).trim()); return m ? `${Number(m[1])}:${m[2]}` : ''; };
    const num = (v) => { v = Number(v); return isFinite(v) && v >= 0 ? v : 0; };
    const route = (r) => (r && typeof r === 'object' ? { key: S(r.key, 700), km: num(r.km), min: num(r.min), manual: !!r.manual } : null);
    const strMap = (o) => { const out = {}; if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (typeof v === 'string') out[S(k, 64)] = S(v, 500); return out; };
    const d0 = newDispo();
    return {
      client: S(x.client, 200), terms: S(x.terms, 1000), placeName: S(x.placeName, 200), placeAddr: S(x.placeAddr, 300), placeNote: S(x.placeNote, 500),
      contacts: arr(x.contacts).filter((c) => c && typeof c === 'object').map((c) => ({ role: S(c.role, 60), name: S(c.name, 120), phone: S(c.phone, 60), email: S(c.email, 160) })),
      crew: arr(x.crew).filter((c) => c && typeof c === 'object').map((c) => ({ id: S(c.id, 64) || rid('c'), name: S(c.name, 120), role: S(c.role, 120), phone: S(c.phone, 60), email: S(c.email, 160),
        days: arr(c.days).filter((v) => typeof v === 'string').map((v) => S(v, 64)), note: S(c.note, 500) })),   // days = dispozície day ids on set (empty = the whole time)
      cars: arr(x.cars).filter((c) => c && typeof c === 'object').map((c) => ({ id: S(c.id, 64) || rid('a'), name: S(c.name, 120), plate: S(c.plate, 30), seats: S(String(c.seats == null ? '' : c.seats), 4), driver: S(c.driver, 64) })),
      hotels: arr(x.hotels).filter((c) => c && typeof c === 'object').map((c) => ({ id: S(c.id, 64) || rid('h'), name: S(c.name, 160), addr: S(c.addr, 300), note: S(c.note, 300) })),
      notice: typeof x.notice === 'string' ? S(x.notice, 4000) : d0.notice, online: x.online && typeof x.online === 'object' && x.online.path ? { path: S(x.online.path, 500), url: S(x.online.url, 500), at: Number(x.online.at) || 0 } : null, lists: { people: !(x.lists && x.lists.people === false), pp: !(x.lists && x.lists.pp === false), props: !(x.lists && x.lists.props === false) }, baseName: S(x.baseName, 120), base: S(x.base, 300), reserve: x.reserve == null ? 15 : Math.min(240, num(x.reserve)),
      days: arr(x.days).filter((d) => d && typeof d === 'object').map((d) => ({
        id: S(d.id, 64) || rid('x'), dayId: S(d.dayId, 64), label: S(d.label, 80), date: S(d.date, 10), start: T(d.start), end: T(d.end),
        departs: arr(d.departs).filter((g) => g && typeof g === 'object').map((g) => ({ id: S(g.id, 64) || rid('g'), time: T(g.time), who: S(g.who, 600), vehicle: S(g.vehicle, 160),
          fromName: S(g.fromName, 160), from: S(g.from, 300), toName: S(g.toName, 160), to: S(g.to, 300), arrive: T(g.arrive), route: route(g.route),
          car: S(g.car, 64), crew: arr(g.crew).filter((v) => typeof v === 'string').map((v) => S(v, 64)) })),
        ret: d.ret === true ? true : d.ret === false ? false : null, retName: S(d.retName, 160), retTo: S(d.retTo, 300), retRoute: route(d.retRoute),
        rows: arr(d.rows).filter((r) => r && typeof r === 'object').map((r) => ({ id: S(r.id, 64) || rid('r'), after: S(r.after, 64), time: T(r.time), text: S(r.text, 1500), who: S(r.who, 600), shade: !!r.shade, kind: ['meal', 'break', 'note'].includes(r.kind) ? r.kind : '' })),
        stay: strMap(d.stay), who: strMap(d.who), hide: arr(d.hide).filter((v) => typeof v === 'string').map((v) => S(v, 64)),
        lodging: arr(d.lodging).filter((l) => l && typeof l === 'object').map((l) => ({ who: S(l.who, 300), name: S(l.name, 200), addr: S(l.addr, 300) })),
        m: Number(d.m) || 0,
      })),
      imported: x.imported && typeof x.imported === 'object' ? { name: S(x.imported.name, 200), at: Number(x.imported.at) || 0,
        days: arr(x.imported.days).filter((d) => d && typeof d === 'object').map((d) => ({ id: S(d.id, 64) || rid('i'), label: S(d.label, 160), date: S(d.date, 10),
          rows: arr(d.rows).filter((r) => r && typeof r === 'object').map((r) => ({ id: S(r.id, 64) || rid('r'), time: S(r.time, 40), text: S(r.text, 1500), sub: S(r.sub, 3000), who: S(r.who, 600) })) })) } : null,
      m: Number(x.m) || 0,
    };
  }
  // výpisy for dispozície: PP and REKVIZITY written in a scene's note („PP: …“, „REKVIZITY: …“, or the label alone
  // and the items on the next lines as bullets), people from the scene's people (and crew split people)
  const LIST_RX = { pp: /^(?:PP|PRODUCT\s*PLACEMENT)\s*[:–-]\s*(.*)$/i, props: /^(?:REKVIZIT[AY]?|REKV\.)\s*[:–-]\s*(.*)$/i };
  function noteItems(b, kind) {
    const out = [];
    const own = htmlToText(kind === 'pp' ? b.pp : b.props);
    for (const ln of own.split('\n')) ln.split(/\s*[;,]\s*(?![^()]*\))/).map((x) => x.replace(/^[-•–]\s*/, '').replace(/[.]$/, '').trim()).filter(Boolean).forEach((x) => out.push(x));
    const src = [b.note, b.notes].concat((b.fields || []).map((f) => (f.label || '') + ': ' + (f.text || ''))).map(htmlToText).join('\n');
    const lines = src.split('\n').map((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      const m = LIST_RX[kind].exec(lines[i].replace(/^[-•–]\s*/, '')); if (!m) continue;
      const add = (t) => t.split(/\s*[;,]\s*(?![^()]*\))/).map((x) => x.replace(/^[-•–]\s*/, '').replace(/[.]$/, '').trim()).filter(Boolean).forEach((x) => out.push(x));
      if (m[1].trim()) add(m[1]);
      else for (let j = i + 1; j < lines.length && /^[-•–]\s*/.test(lines[j]); j++) add(lines[j]);
    }
    return out;
  }
  // older scenarios: „PP: …“ / „REKVIZITY: …“ lines in the scene's note → own fields Rekvizity and PP
  function moveNoteLists(b) {
    const lines = htmlToText(b.note).split('\n'), keep = [], got = { pp: [], props: [] };
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim().replace(/^[-•–]\s*/, ''); let kind = null, m;
      for (const k of ['pp', 'props']) if ((m = LIST_RX[k].exec(t))) { kind = k; break; }
      if (!kind) { keep.push(lines[i]); continue; }
      if (m[1].trim()) got[kind].push(m[1].trim());
      else while (i + 1 < lines.length && /^[-•–]\s*/.test(lines[i + 1].trim())) got[kind].push(lines[++i].trim().replace(/^[-•–]\s*/, ''));
    }
    for (const k of ['pp', 'props']) if (got[k].length) b[k] = (b[k] ? b[k] : '') + got[k].map((x) => `<div>${esc(x)}</div>`).join('');
    b.note = keep.join('\n').trim() ? keep.join('\n').trim().split('\n').map((x) => `<div>${esc(x) || '<br>'}</div>`).join('') : '';
  }
  function sceneLists(p) {
    const res = { people: [], pp: [], props: [] }, idx = { people: new Map(), pp: new Map(), props: new Map() };
    const put = (kind, key, name, use) => { let it = idx[kind].get(key); if (!it) { it = { name, uses: [] }; idx[kind].set(key, it); res[kind].push(it); } it.uses.push(use); };
    for (const d of p.days) for (const b of d.blocks) {
      if (b.type !== 'scene' && b.type !== 'tmz' && !((b.type === 'band' || b.type === 'note') && sceneLike(b))) continue;
      const use = { day: d.label, dayId: d.id, date: d.date, time: b.time || '', title: (b.title || '(scéna bez názvu)').trim(), id: b.id };
      for (const kind of ['pp', 'props']) for (const t of noteItems(b, kind)) put(kind, t.toLowerCase().replace(/\s+/g, ' '), t, use);
      for (const id of b.people || []) { const q = p.people.find((x) => x.id === id); if (q) put('people', q.id, q.name || '(bez mena)', use); }
    }
    const order = new Map(p.people.map((q, i) => [q.name || '(bez mena)', i]));
    res.people.sort((a, b) => (order.get(a.name) || 0) - (order.get(b.name) || 0));
    return res;
  }
  // "DEŇ 1 (1. 12.): 8:00 ÚVOD; POKOJNÉ RÁNO" – one line per day
  function usesText(uses) {
    const days = [];
    for (const u of uses) { let d = days.find((x) => x.dayId === u.dayId); if (!d) days.push(d = { dayId: u.dayId, head: u.day + (u.date ? ' (' + fmtDate(u.date).replace(/^\S+\s/, '').replace(/\s\d{4}$/, '') + ')' : ''), list: [] }); d.list.push((u.time ? u.time + ' ' : '') + u.title); }
    return days.map((d) => d.head + ': ' + d.list.join('; ')).join('\n');
  }
  // rekvizity with a readable "when" (day – scene)
  function propsList(p) {
    const where = (id) => { for (const d of p.days) { const b = d.blocks.find((x) => x.id === id); if (b) return `${d.label} – ${b.time ? b.time + ' ' : ''}${b.title || ''}`.trim(); } return ''; };
    return (p.props || []).filter((r) => r.name || r.note).map((r) => ({ name: r.name, qty: r.qty, when: r.block ? where(r.block) : 'celé nakrúcanie', who: r.who, note: r.note, done: r.done }));
  }
  const serialize = (p) => JSON.stringify(p, null, 1);

  // ---------- merge (same project edited on two devices; per block, newer wins) ----------
  function merge(mine, theirs) {
    if (!theirs || theirs.id !== mine.id) return mine;
    const theirsNewer = (theirs.m || 0) > (mine.m || 0);
    const out = JSON.parse(JSON.stringify(theirsNewer ? theirs : mine));
    const other = theirsNewer ? mine : theirs;              // (out is a copy – never compare it with ===)
    const gone = Object.assign({}, other.gone || {}, out.gone || {}); out.gone = gone;
    if (other.venue && (!out.venue || (other.venue.m || 0) > (out.venue.m || 0))) out.venue = JSON.parse(JSON.stringify(other.venue));
    if (other.pres && (!out.pres || (other.pres.m || 0) > (out.pres.m || 0))) out.pres = JSON.parse(JSON.stringify(other.pres));   // prezentácia: newer wins
    if (other.concept && (!out.concept || (other.concept.m || 0) > (out.concept.m || 0))) out.concept = JSON.parse(JSON.stringify(other.concept));   // Koncept: newer wins
    const days = new Map(out.days.map((d) => [d.id, d]));
    for (const od of other.days) {
      const d = days.get(od.id);
      if (!d) { if (!gone[od.id]) out.days.push(JSON.parse(JSON.stringify(od))); continue; }
      const blocks = new Map(d.blocks.map((b) => [b.id, b]));
      od.blocks.forEach((ob, i) => {
        const b = blocks.get(ob.id);
        if (!b && gone[ob.id]) return;
        if (!b) d.blocks.splice(Math.min(i, d.blocks.length), 0, JSON.parse(JSON.stringify(ob)));
        else if ((ob.m || 0) > (b.m || 0)) Object.assign(b, JSON.parse(JSON.stringify(ob)));
      });
    }
    { const pm = new Map((out.props || []).map((r) => [r.id, r])); for (const r of other.props || []) { const o = pm.get(r.id); if (!o) (out.props = out.props || []).push(JSON.parse(JSON.stringify(r))); else if ((r.m || 0) > (o.m || 0)) Object.assign(o, JSON.parse(JSON.stringify(r))); } }
    // characters and lists: union (a person added on the other device must not vanish – scenes keep their ids)
    { const ids = new Set(out.people.map((q) => q.id)); other.people.forEach((q, i) => { if (!ids.has(q.id) && !gone[q.id]) { out.people.splice(Math.min(i, out.people.length), 0, JSON.parse(JSON.stringify(q))); ids.add(q.id); } }); }
    if (other.lists && out.lists) for (const k of ['cameras', 'sound', 'locations']) for (const v of other.lists[k] || []) if (out.lists[k] && !out.lists[k].includes(v)) out.lists[k].push(v);
    if (other.dispo && (!out.dispo || (other.dispo.m || 0) > (out.dispo.m || 0))) out.dispo = JSON.parse(JSON.stringify(other.dispo));
    out.days = out.days.filter((d) => !gone[d.id]); for (const d of out.days) d.blocks = d.blocks.filter((b) => !gone[b.id]);
    out.m = Math.max(mine.m || 0, theirs.m || 0);
    return out;
  }

  // ---------- crew sections ----------
  // For every block of a day: which split it belongs to (or null) and the crews defined there.
  function crewMap(day) {
    const map = new Map();
    let split = null;
    for (const b of day.blocks) {
      if (b.type === 'split') { split = b; map.set(b.id, { split: b, inside: false }); continue; }
      if (b.type === 'merge') { map.set(b.id, { split, inside: false, closes: true }); split = null; continue; }
      map.set(b.id, { split, inside: !!split });
    }
    return map;
  }
  const crewLabel = (id) => 'ŠTÁB ' + id;
  // names of the characters ticked in a block
  // SYNCHRÓNY boxes: a box linked to a person shows the person's „Potrebujeme počuť“; an empty block = all people that have it
  const hasText = (h) => !!htmlToText(h || '').trim();
  function syncItems(p, b) {
    if (!(b.items || []).length) return p.people.filter((q) => !q.absent && hasText(q.hear)).map((q) => ({ id: q.id, name: q.name, sub: '', text: q.hear, person: q.id }));
    return b.items.map((it) => { const q = it.person && p.people.find((x) => x.id === it.person); return q ? Object.assign({}, it, { name: q.name || it.name, text: hasText(q.hear) ? q.hear : it.text }) : it; });
  }
  // header / day bar colour of the exports (default navy) and a light tint for text on it
  // avatar for people without a photo (grey silhouette)
  const AVATAR = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#D9DEE6"/><circle cx="50" cy="38" r="18" fill="#A3ADBD"/><path d="M14 100c2-22 17-34 36-34s34 12 36 34z" fill="#A3ADBD"/></svg>');
  const photoOf = (q) => (q && q.photo) || AVATAR;
  const NAVY = '#3B4D6B';
  const themeColor = (p) => (p && /^#[0-9a-f]{6}$/i.test(p.color || '') ? p.color : NAVY);
  // colours of PLAYOUT / PÁS / POZNÁMKA / KLAPKA (Nastavenia › Farby blokov); used by the app, PDF and Word
  const BLOCK_COLORS = { tmz: '#6B4FA0', band: '#B01C1C', note: '#6B7280', slate: '#F5C400', dot: '#0F766E', pred: '#2563EB' };
  let blockCols = Object.assign({}, BLOCK_COLORS);
  const setBlockColors = (o) => { blockCols = Object.assign({}, BLOCK_COLORS); for (const k of Object.keys(BLOCK_COLORS)) if (o && /^#[0-9a-f]{6}$/i.test(o[k] || '')) blockCols[k] = o[k].toUpperCase(); };
  const blockColor = (k) => blockCols[k] || BLOCK_COLORS[k];
  // pás colour: červený (Farby blokov › Pás), modrý, sivý, DOTÁČANIE / PREDTÁČANIE (own colours in Farby blokov)
  const BAND_KINDS = { dot: 'DOTÁČANIE', pred: 'PREDTÁČANIE' };
  const bandColor = (b) => (b.color === 'navy' ? NAVY : b.color === 'grey' ? '#4A4E57' : BAND_KINDS[b.color] ? blockColor(b.color) : blockColor('band'));
  const bandLabel = (b) => BAND_KINDS[b.color] || 'PÁS';
  // a block other than a scene that has scene things filled in (time, notes, technique, people…) is drawn like a scene
  const sceneLike = (b) => !!(b && (b.time || b.note || b.props || b.pp || (b.fields || []).some((f) => f.text) || (b.cams || []).length || b.camCount || (b.sound || []).length || (b.people || []).length || b.location || b.notes || b.goal || (b.type === 'band' && b.text && htmlToText(b.text).trim())));
  const tint = (hex, f) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) + (255 - parseInt(hex.slice(i, i + 2), 16)) * f).toString(16).padStart(2, '0')).join('').toUpperCase();
  const peopleNames = (p, b) => (b.people || []).map((id) => (p.people.find((q) => q.id === id) || {}).name).filter(Boolean);

  // technical summary like in the script: "CAM A+B · PTZ · ZVUK B"
  function techSummary(b) {
    const cams = b.cams || [];
    const letters = cams.filter((c) => /^CAM [A-Z]$/.test(c)).map((c) => c.slice(4));
    const others = cams.filter((c) => !/^CAM [A-Z]$/.test(c));
    const parts = [];
    if (b.camCount && !letters.length) parts.push(b.camCount + '× cam');
    if (letters.length) parts.push((b.camCount && b.camCount !== letters.length ? b.camCount + '× ' : '') + 'CAM ' + letters.join('+'));
    parts.push(...others);
    const snd = b.sound || [];
    const sl = snd.filter((s) => /^ZVUK [A-Z]$/.test(s)).map((s) => s.slice(5));
    if (sl.length) parts.push('ZVUK ' + sl.join('+'));
    parts.push(...snd.filter((s) => !/^ZVUK [A-Z]$/.test(s)));
    return parts.join(' · ');
  }

  // ---------- checks (no network) ----------
  function checks(p) {
    const out = [];
    const add = (level, msg, day, block) => out.push({ level, msg, day: day ? day.id : '', block: block ? block.id : '', where: [day && day.label, block && block.title].filter(Boolean).join(' › ') });
    let prevDate = '';
    for (const d of p.days) {
      if (d.date && prevDate && d.date < prevDate) add('warn', `Dátum ${d.date} je skôr ako predchádzajúci deň (${prevDate}).`, d);
      if (d.date) prevDate = d.date;
      const map = crewMap(d);
      let open = null, prevTime = '';
      const titles = new Map();
      const usage = new Map();   // split id → { cam → Set(crew) }
      for (const b of d.blocks) {
        const info = map.get(b.id);
        if (b.type === 'split') {
          if (open) add('warn', 'Nové delenie štábu bez predchádzajúceho zlúčenia.', d, b);
          open = b; usage.set(b.id, { cams: new Map(), snd: new Map() });
          const ids = b.crews.map((c) => c.id);
          if (ids.length < 2) add('warn', 'Delenie štábu má menej ako dva štáby.', d, b);
          if (new Set(ids).size !== ids.length) add('error', 'Dva štáby s rovnakým písmenom.', d, b);
          const seen = new Map();
          for (const c of b.crews) for (const who of c.who.split(/[,;+\n]| a /).map((s) => s.trim().toLowerCase()).filter((s) => s.length > 1 && !/cam|zvuk|rig|prenos|gopro|go pro|\d/.test(s))) {
            if (seen.has(who) && seen.get(who) !== c.id) add('error', `„${who}“ je naraz v štábe ${seen.get(who)} aj ${c.id}.`, d, b);
            seen.set(who, c.id);
          }
          if (b.crews.some((c) => !c.who.trim())) add('info', 'Pri delení štábu nie je napísané, kto je v ktorom štábe.', d, b);
          continue;
        }
        if (b.type === 'merge') { if (!open) add('warn', 'Zlúčenie štábu bez delenia.', d, b); open = null; continue; }
        if (b.type === 'band' || b.type === 'note') continue;
        if (!b.title.trim()) add('info', 'Scéna nemá názov.', d, b);
        const key = b.title.trim().toUpperCase();
        if (key) { if (titles.has(key)) add('info', `Dve scény s rovnakým názvom „${b.title}“.`, d, b); titles.set(key, 1); }
        if (info && info.inside) {
          const ids = info.split.crews.map((c) => c.id);
          if (!b.crew) add('warn', 'Scéna je počas delenia štábu, ale nemá určený štáb.', d, b);
          else if (!ids.includes(b.crew)) add('error', `Štáb ${b.crew} nie je v delení štábu (${ids.join(', ')}).`, d, b);
          else {
            const u = usage.get(info.split.id);
            for (const c of b.cams) { if (/^(PTZ|360°)$/.test(c)) continue; const s = u.cams.get(c) || new Set(); if (s.has(b.crew)) continue; s.add(b.crew); u.cams.set(c, s); if (s.size === 2) add('warn', `${c} je počas delenia štábu použitá v dvoch štáboch (${[...s].join(' aj ')}).`, d, b); }
            for (const c of b.sound) { const s = u.snd.get(c) || new Set(); if (s.has(b.crew)) continue; s.add(b.crew); u.snd.set(c, s); if (s.size === 2) add('warn', `${c} je počas delenia štábu v dvoch štáboch (${[...s].join(' aj ')}).`, d, b); }
          }
        } else if (b.crew) add('warn', `Scéna má štáb ${b.crew}, ale nie je medzi delením a zlúčením štábu.`, d, b);
        if (b.type === 'scene' && !b.location && p.lists.locations.length) add('info', 'Scéna nemá lokáciu.', d, b);
        if (b.type === 'scene' && !b.cams.length && !b.camCount) add('info', 'Scéna nemá zakliknuté kamery.', d, b);
        if (b.type === 'tmz' && !(b.tmz && b.tmz.source) && !b.media.length) add('info', 'TMZ nemá zdroj (súbor / odkaz na záznam).', d, b);
        if (b.time) {
          if (!/^\d{1,2}[:.]\d\d$/.test(b.time)) add('info', `Čas „${b.time}“ nie je v tvare HH:MM.`, d, b);
          else { const t = b.time.replace('.', ':').padStart(5, '0'); if (prevTime && t < prevTime && !(info && info.inside)) add('warn', `Čas ${b.time} je skôr ako predchádzajúca scéna (${prevTime}).`, d, b); prevTime = t; }
        }
        const todo = (htmlToText(b.text + ' ' + b.notes + ' ' + b.title).match(/\b(DOPLNIŤ|OVERIŤ|DOPLNIT|OVERIT|TBD)\b|\?\?\?/g) || []);
        if (todo.length) add('info', 'Treba doplniť / overiť: ' + [...new Set(todo)].join(', '), d, b);
      }
      if (open) add('warn', 'Delenie štábu nie je do konca dňa zlúčené.', d, open);
    }
    const absent = p.people.filter((q) => q.absent && q.name).map((q) => q.name.trim());
    for (const name of absent) for (const d of p.days) for (const b of d.blocks) {
      const t = htmlToText(b.text + ' ' + b.title);
      if (new RegExp('(^|[^\\p{L}])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}])', 'u').test(t) && !/neúčink|nie je|nebude/i.test(t)) add('warn', `${name} je označený(á) ako NEÚČINKUJE, ale v scéne vystupuje.`, d, b);
    }
    return out;
  }

  // ---------- text format (for Claude, without the API) ----------
  const KEY = {
    'lokacia': 'location', 'lokácia': 'location', 'miesto': 'location', 'kamery': 'cams', 'kamera': 'cams', 'zvuk': 'sound',
    'stab': 'crew', 'štáb': 'crew', 'cas': 'time', 'čas': 'time', 'ciel': 'goal', 'cieľ': 'goal', 'pocet kamier': 'camCount', 'počet kamier': 'camCount',
    'postavy': 'people', 'zdroj': 'source', 'subor': 'source', 'súbor': 'source', 'dlzka': 'dur', 'dĺžka': 'dur', 'fotky': 'photos', 'foto': 'photos', 'odkazy': 'links', 'odkaz': 'links', 'farba': 'color', 'tc': 'tc', 'timecode': 'tc',
  };
  const TYPE_OF = { 'scena': 'scene', 'scéna': 'scene', 'tmz': 'tmz', 'delenie stabu': 'split', 'delenie štábu': 'split', 'zlucenie stabu': 'merge', 'zlúčenie štábu': 'merge', 'pas': 'band', 'pás': 'band', 'poznamka': 'note', 'poznámka': 'note', 'playout': 'tmz', 'synchrony': 'sync', 'synchróny': 'sync', 'klapka': 'slate' };
  const fold = (s) => S(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const FOLD_KEY = {}; for (const k in KEY) FOLD_KEY[fold(k)] = KEY[k];
  const FOLD_TYPE = {}; for (const k in TYPE_OF) FOLD_TYPE[fold(k)] = TYPE_OF[k];

  function toText(p, opts) {
    opts = opts || {};
    const L = [];
    L.push('=== RUNDOWN COMPANION ===');
    L.push(`RELÁCIA: ${p.show}`); L.push(`NÁZOV: ${p.title}`); if (p.tagline) L.push(`PODTITUL: ${p.tagline}`);
    if (p.season) L.push(`SÉRIA: ${p.season}`); if (p.episode) L.push(`EPIZÓDA: ${p.episode}`); if (p.color) L.push(`FARBA: ${p.color}`);
    for (const r of p.header) if (r.value) L.push(`@${r.label}: ${htmlToText(r.value).replace(/\n/g, ' / ')}`);
    L.push(`KAMERY: ${p.lists.cameras.join(', ')}`); L.push(`ZVUK: ${p.lists.sound.join(', ')}`);
    if (p.lists.locations.length) L.push(`LOKÁCIE: ${p.lists.locations.join(' | ')}`);
    if (p.intro) { L.push('', 'ÚVOD:', htmlToMd(p.intro)); }
    if (p.people.length) {
      L.push('', 'POSTAVY:');
      for (const q of p.people) {
        L.push(`- ${q.name}${q.age ? ' (' + q.age + ')' : ''}${q.role ? ' – ' + q.role : ''}${q.host ? ' – MODERÁTOR' : ''}${q.minor ? ' – VEDĽAJŠIA' : ''}${q.absent ? ' – NEÚČINKUJE' : ''}${q.desc ? ': ' + htmlToText(q.desc).replace(/\n+/g, ' ') : ''}`);
        if (q.hear && htmlToText(q.hear).trim()) { L.push('  potrebujeme počuť:'); for (const l of htmlToMd(q.hear).split('\n')) if (l.trim()) L.push('    ' + l); }
      }
    }
    if (p.peopleNote) L.push('', 'ĎALŠIE POSTAVY:', htmlToMd(p.peopleNote));
    for (const d of p.days) {
      if (opts.day && opts.day !== d.id) continue;
      L.push('', `# ${d.label}${d.title ? ' – ' + d.title : ''}${d.date ? ' | ' + d.date : ''}`);
      for (const b of d.blocks) {
        L.push('', `## ${BLOCK_TYPES[b.type].short}${b.type === 'split' || b.type === 'merge' ? '' : ': ' + b.title} {${b.id}}`);
        if (b.type === 'split') {
          for (const c of b.crews) {
            L.push(`${c.id}: ${c.who}`);
            if (c.name) L.push(`${c.id} názov: ${c.name}`);
            if (c.cams.length) L.push(`${c.id} kamery: ${c.cams.join(', ')}`);
            if (c.sound.length) L.push(`${c.id} zvuk: ${c.sound.join(', ')}`);
            if (c.people.length) L.push(`${c.id} postavy: ${c.people.map((id) => (p.people.find((q) => q.id === id) || {}).name).filter(Boolean).join(', ')}`);
            if (c.notes) L.push(`${c.id} poznámka: ${htmlToText(c.notes).replace(/\n+/g, ' / ')}`);
          }
          if (b.text) L.push(htmlToMd(b.text)); continue;
        }
        if (b.type === 'sync') {
          for (const it of b.items) { L.push(`### ${it.name}${it.sub ? ' – ' + it.sub : ''}`); if (it.text) L.push(htmlToMd(it.text)); }
          continue;
        }
        if (b.type === 'merge') { if (b.text) L.push(htmlToMd(b.text)); continue; }
        if (b.type === 'band' && b.color && b.color !== 'red') L.push(`farba: ${b.color}`);
        if (b.time) L.push(`čas: ${b.time}`);
        if (b.tc) L.push(`TC: ${b.tc}`);
        if (b.crew) L.push(`štáb: ${b.crew}`);
        if (b.location) L.push(`lokácia: ${b.location}`);
        if (b.camCount) L.push(`počet kamier: ${b.camCount}`);
        if (b.cams.length) L.push(`kamery: ${b.cams.join(', ')}`);
        if (b.sound.length) L.push(`zvuk: ${b.sound.join(', ')}`);
        const pn = peopleNames(p, b); if (pn.length) L.push(`postavy: ${pn.join(', ')}`);
        if (b.tmz && b.tmz.source) L.push(`súbor: ${b.tmz.source}`);
        if (b.tmz && b.tmz.dur) L.push(`dĺžka: ${b.tmz.dur}`);
        if (b.goal) L.push(`cieľ: ${b.goal}`);
        const photos = b.media.filter((x) => x.kind === 'photo' && x.url), links = b.media.filter((x) => x.kind === 'link');
        if (photos.length) L.push(`fotky: ${photos.map((x) => x.url).join(' ')}`);
        if (links.length) L.push(`odkazy: ${links.map((x) => (x.title && x.title !== x.url ? `[${x.title}](${x.url})` : x.url)).join(' ')}`);
        if (b.text) L.push('text:', htmlToMd(b.text));
        if (b.note) L.push('poznámka:', htmlToMd(b.note));
        if (b.props) L.push('rekvizity:', htmlToMd(b.props));
        if (b.pp) L.push('pp:', htmlToMd(b.pp));
        for (const f of b.fields || []) if (f.label || f.text) L.push(`pole ${f.label || 'POZNÁMKA'}:`, htmlToMd(f.text));
        if (b.notes) L.push('poznámky:', htmlToMd(b.notes));
        if (opts.logs && b.log && b.log.length) { L.push('z výroby:'); for (const e of b.log) L.push(`- ${e.tc}${e.label ? ' ' + e.label : ''}${e.note ? ' – ' + e.note : ''}`); }
      }
    }
    return L.join('\n') + '\n';
  }

  // Parse the text format. Days that appear in the text replace the blocks of the same day (matched by label);
  // blocks with a known {id} keep their photos, logs and anything the text does not mention.
  function fromText(text, base) {
    const p = base ? JSON.parse(JSON.stringify(base)) : newProject();
    const lines = S(text).replace(/\r/g, '').split('\n');
    const known = new Map();
    for (const d of p.days) for (const b of d.blocks) known.set(b.id, b);
    let day = null, block = null, section = null, buf = [], head = true, pCur = null;
    const touchedDays = new Map();
    const flush = () => {
      if (!section) return;
      const md = buf.join('\n').replace(/^\n+|\n+$/g, '');
      if (section === 'intro') p.intro = mdToHtml(md);
      else if (section === 'peopleNote') p.peopleNote = mdToHtml(md);
      else if (block && (section === 'text' || section === 'notes' || section === 'note' || section === 'props' || section === 'pp')) block[section] = mdToHtml(md);
      else if (block && section === 'field') block.fields[block.fields.length - 1].text = mdToHtml(md);
      else if (block && section === 'sync') block.items[block.items.length - 1].text = mdToHtml(md);
      buf = []; section = null;
    };
    const startDay = (label, title, date) => {
      flush(); block = null;
      const f = fold(label);
      let d = p.days.find((x) => fold(x.label) === f);
      if (!d) { d = newDay(label); p.days.push(d); }
      if (title) d.title = title; if (date) d.date = date;
      d.m = now();
      if (!touchedDays.has(d.id)) touchedDays.set(d.id, []);   // the same day again later in the text continues it
      day = d;
    };
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      let m;
      if (/^===\s*RUNDOWN/i.test(ln)) continue;
      if ((m = /^#\s+([^#].*)$/.exec(ln))) {
        head = false;
        let [lt, date] = m[1].split(/\s+\|\s+/);
        const dm = /(\d{4}-\d\d-\d\d)/.exec(date || '');
        const parts = lt.split(/\s+[–-]\s+/);
        startDay(parts[0].trim(), parts.slice(1).join(' – ').trim(), dm ? dm[1] : '');
        continue;
      }
      if ((m = /^##\s+(.*)$/.exec(ln))) {
        head = false; flush();
        if (!day) startDay('DEŇ 1', '', '');
        let rest = m[1].trim(), id = '';
        const im = /\s*\{([\w-]+)\}\s*$/.exec(rest); if (im) { id = im[1]; rest = rest.slice(0, im.index).trim(); }
        let type = 'scene', title = rest;
        const tm = /^([^:]+?)\s*:\s*(.*)$/.exec(rest);
        if (tm && FOLD_TYPE[fold(tm[1])]) { type = FOLD_TYPE[fold(tm[1])]; title = tm[2]; }
        else if (FOLD_TYPE[fold(rest)]) { type = FOLD_TYPE[fold(rest)]; title = ''; }
        const old = id && known.get(id);
        block = old && old.type === type ? old : newBlock(type, id && !known.has(id) ? { id } : {});
        if (title || !old) block.title = title || block.title;
        if (type === 'split' && old) block.crews = [];
        if (type === 'sync') block.items = [];
        block.fields = [];
        if (type === 'split' && !old) block.crews = [];
        block.m = now();
        touchedDays.get(day.id).push(block);
        section = null;
        continue;
      }
      if (head) {
        if ((m = /^FARBA\s*:\s*(#[0-9a-f]{6})\s*$/i.exec(ln))) { p.color = m[1].toUpperCase(); continue; }
        if ((m = /^(RELÁCIA|RELACIA|NÁZOV|NAZOV|PODTITUL|SÉRIA|SERIA|SEZÓNA|SEZONA|EPIZÓDA|EPIZODA)\s*:\s*(.*)$/i.exec(ln))) { const k = fold(m[1]); const v = m[2].trim(); if (k === 'relacia') p.show = v; else if (k === 'nazov') p.title = v; else if (k === 'seria' || k === 'sezona') p.season = v; else if (k === 'epizoda') p.episode = v; else p.tagline = v; continue; }
        if ((m = /^@([^:]+):\s*(.*)$/.exec(ln))) { flush(); const lab = m[1].trim(); const r = p.header.find((x) => fold(x.label) === fold(lab)); if (r) r.value = m[2].trim(); else p.header.push({ label: lab, value: m[2].trim() }); continue; }
        if ((m = /^(KAMERY|ZVUK|LOKÁCIE|LOKACIE)\s*:\s*(.*)$/i.exec(ln)) && !section) { const v = m[2].split(m[1].toUpperCase().startsWith('LOK') ? '|' : ',').map((s) => s.trim()).filter(Boolean); const k = fold(m[1]); if (k === 'kamery') p.lists.cameras = v; else if (k === 'zvuk') p.lists.sound = v; else p.lists.locations = v; continue; }
        if (/^(ÚVOD|UVOD)\s*:\s*$/i.test(ln)) { flush(); section = 'intro'; continue; }
        if (/^(ĎALŠIE POSTAVY|DALSIE POSTAVY)\s*:\s*$/i.test(ln)) { flush(); section = 'peopleNote'; continue; }
        if (/^POSTAVY\s*:\s*$/i.test(ln)) { flush(); section = 'people'; continue; }
        if (section === 'people') {
          if (/^\s+potrebujeme po[čc]u[ťt]\s*:/i.test(ln) && pCur) { pCur._hear = []; const r = ln.replace(/^\s+potrebujeme po[čc]u[ťt]\s*:\s*/i, ''); if (r) pCur._hear.push(r); continue; }
          if (/^\s{2,}\S/.test(ln) && pCur && pCur._hear) { pCur._hear.push(ln.trim()); pCur.hear = mdToHtml(pCur._hear.join('\n')); continue; }
          const pm = /^\s*-\s*([^(–:-]+?)\s*(?:\((\d+\??)\))?\s*(?:[–-]\s*([^:]*?))?\s*(?::\s*(.*))?$/.exec(ln);
          if (pm) {
            const name = pm[1].trim(); let q = p.people.find((x) => fold(x.name) === fold(name));
            if (!q) { q = { id: rid('p'), name, age: '', role: '', desc: '', story: '', hear: '', photo: '', absent: false }; p.people.push(q); }
            if (pCur) delete pCur._hear; pCur = q;
            if (pm[2]) q.age = pm[2]; let role = (pm[3] || '').trim();
            if (/NEÚČINKUJE/i.test(role) || /NEÚČINKUJE/i.test(ln)) { q.absent = true; role = role.replace(/[–-]?\s*NEÚČINKUJE/i, '').trim(); }
            if (/VEDĽAJŠ|VEDLAJS/i.test(role)) { q.minor = true; role = role.replace(/[–-]?\s*VEDĽAJŠ\S*|[–-]?\s*VEDLAJS\S*/i, '').trim(); }
            if (/MODERÁTOR/i.test(role)) { q.host = true; role = role.replace(/[–-]?\s*MODERÁTOR/i, '').trim(); }
            if (role) q.role = role; if (pm[4]) q.desc = esc(pm[4].trim());
          }
          continue;
        }
        if (section) { buf.push(ln); continue; }
        continue;
      }
      if (!block) continue;
      if (block.type === 'split' && (m = /^\s*([A-D])\s*:\s*(.*)$/.exec(ln)) && !section) { block.crews.push(newCrew(m[1], { who: m[2].trim() })); continue; }
      if (block.type === 'split' && (m = /^\s*([A-D])\s+(n[áa]zov|kamery|zvuk|postavy|pozn[áa]mka)\s*:\s*(.*)$/i.exec(ln)) && !section) {
        let c = block.crews.find((x) => x.id === m[1]); if (!c) { c = newCrew(m[1]); block.crews.push(c); }
        const k = fold(m[2]), v = m[3].trim();
        if (k === 'nazov') c.name = v; else if (k === 'kamery' || k === 'zvuk') c[k === 'kamery' ? 'cams' : 'sound'] = v.split(/\s*[,+]\s*/).map((x) => x.toUpperCase()).filter(Boolean);
        else if (k === 'postavy') c.people = v.split(/\s*,\s*/).map((n) => (p.people.find((q) => fold(q.name) === fold(n)) || {}).id).filter(Boolean);
        else c.notes = esc(v);
        continue;
      }
      if (block.type === 'sync' && (m = /^###\s+(.*)$/.exec(ln))) {
        flush(); const [nm, ...sub] = m[1].split(/\s+[–-]\s+/);
        const q = p.people.find((x) => fold(x.name) === fold(nm.trim()));
        block.items.push({ id: rid('s'), name: nm.trim(), sub: sub.join(' – ').trim(), text: '', person: q ? q.id : '' });
        section = 'sync'; continue;
      }
      if (block.type === 'sync' && section === 'sync') { buf.push(ln); continue; }
      if ((m = /^pole\s+(.+?)\s*:\s*$/i.exec(ln))) { flush(); block.fields.push({ id: rid('f'), label: m[1].trim(), text: '' }); section = 'field'; continue; }
      if ((m = /^(text|poznámky|poznamky|poznámka|poznamka|rekvizity|pp|z výroby|z vyroby)\s*:\s*(.*)$/i.exec(ln))) {
        flush(); const k = fold(m[1]);
        section = k === 'text' ? 'text' : k === 'poznamky' ? 'notes' : k === 'poznamka' ? 'note' : k === 'rekvizity' ? 'props' : k === 'pp' ? 'pp' : 'log';
        if (m[2].trim() && section !== 'log') buf.push(m[2]);
        continue;
      }
      if (section === 'log') continue;      // logs come from Timecode Logger only
      if (!section && (m = /^([\p{L} ]{2,14})\s*:\s*(.*)$/u.exec(ln)) && FOLD_KEY[fold(m[1].trim())]) {
        const k = FOLD_KEY[fold(m[1].trim())], v = m[2].trim();
        if (k === 'cams' || k === 'sound') block[k] = v.split(/\s*[,+]\s*/).map((s) => s.trim().toUpperCase()).filter(Boolean);
        else if (k === 'camCount') block.camCount = parseInt(v, 10) || 0;
        else if (k === 'people') block.people = v.split(/\s*,\s*/).map((n) => (p.people.find((q) => fold(q.name) === fold(n)) || {}).id).filter(Boolean);
        else if (k === 'crew') block.crew = v.replace(/^(ŠTÁB|STAB)\s*/i, '').trim().toUpperCase().slice(0, 1);
        else if (k === 'source' || k === 'dur') { block.tmz = block.tmz || { source: '', dur: '' }; block.tmz[k] = v; }
        else if (k === 'photos' || k === 'links') {
          const urls = [...v.matchAll(/\[([^\]]+)\]\((https?:[^)\s]+)\)|(https?:\/\/\S+)/g)].map((x) => ({ title: x[1] || '', url: x[2] || x[3] }));
          for (const u of urls) if (!block.media.some((x) => x.url === u.url)) block.media.push({ id: rid('m'), kind: k === 'photos' ? 'photo' : 'link', url: u.url, title: u.title });
        } else block[k] = v;
        if (k === 'location' && v && !p.lists.locations.includes(v)) p.lists.locations.push(v);
        continue;
      }
      if (!section) { section = block.type === 'split' || block.type === 'merge' || block.type === 'note' ? 'text' : 'text'; }
      buf.push(ln);
    }
    flush();
    for (const [dayId, blocks] of touchedDays) { const d = p.days.find((x) => x.id === dayId); d.blocks = blocks; }
    p.m = now();
    for (const q of p.people) delete q._hear;
    return { project: p, days: touchedDays.size, blocks: [...touchedDays.values()].reduce((a, b) => a + b.length, 0) };
  }

  // file name: <SHOW>_<Title>_YYYYMMDD_HHMM (without diacritics), e.g. NANOZE_Penzion_Pod_Lesom_20261205_1548
  // text at the bottom of every page (left; the page number is on the right): own text, or the name of the document
  function footerText(p, base) { return S(p.footer).trim() || base || fileBase(p); }
  function fileBase(p, date) {
    const plain = (s) => S(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]+/g, ' ').trim();
    const show = plain(p.show).replace(/\s+/g, '').toUpperCase() || 'RUNDOWN';
    const title = plain(p.title).toLowerCase().split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('_') || 'Scenar';
    const d = date || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${show}_${title}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  }

  const SK_DAYS = ['nedeľa', 'pondelok', 'utorok', 'streda', 'štvrtok', 'piatok', 'sobota'];
  // header rows for the exports: the VÝROBA row (added after MIESTO if missing) = production days with their dates (when some day has a date)
  function prodText(p) { return (p.days || []).filter((d) => d.date).map((d) => `${d.label}${d.title ? ' – ' + d.title : ''}: ${fmtDate(d.date)}`).join('\n'); }
  function headerRows(p) {
    const rows = (p.header || []).map((r) => Object.assign({}, r));
    const t = prodText(p); if (!t) return rows;
    const v = rows.find((r) => /^(V[ÝY]ROBA|TERM[ÍI]N)/i.test(r.label.trim()));
    if (v) v.value = t;
    else { const i = rows.findIndex((r) => /^MIESTO/i.test(r.label.trim())); rows.splice(i + 1, 0, { label: 'VÝROBA', value: t }); }
    return rows;
  }
  function fmtDate(iso) {
    const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso || '');
    if (!m) return '';
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return `${SK_DAYS[d.getDay()]} ${Number(m[3])}. ${Number(m[2])}. ${m[1]}`;
  }

  return { epCode, newCrew, peopleNames, FORMAT, VERSION, BLOCK_TYPES, CREW_COLORS, DEFAULT_LISTS, rid, esc, newBlock, newDay, newProject, normalize, serialize, merge, crewMap, crewLabel,
    techSummary, syncItems, cropOf, cropRect, AUTO_RATIO, themeColor, tint, checks, toText, fromText, cleanHtml, htmlToText, htmlToMd, mdToHtml, fileBase, footerText, fmtDate, headerRows, prodText, BLOCK_COLORS, setBlockColors, blockColor, BAND_KINDS, bandColor, bandLabel, sceneLike, newDispo, normDispo, propsList, sceneLists, usesText, noteItems, AVATAR, photoOf };
});
