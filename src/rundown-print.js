// Print layout (PDF) – looks like the NA NOŽE scripts: header table, themes box, KDE SME, POSTAVY, days as
// two-column tables (left: scene, right grey column: technique + production notes, red CIEĽ).
'use strict';
(function (root) {
  const RD = root.RD;
  const esc = RD.esc;
  const CSS = `
.rdm{display:inline-block;width:2px;height:8px;overflow:hidden;color:transparent;text-decoration:none}
  *{box-sizing:border-box}
  body{margin:0;font-family:Arial,"Liberation Sans",Helvetica,sans-serif;font-size:9pt;color:#111;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  a{color:#1a56c4}
  .r{color:#B01C1C;font-weight:bold}
  table{border-collapse:collapse;width:100%}
  td{vertical-align:top}
  .hdr td{border:1px solid #cfd3da;padding:5px 8px}
  .hdr .logo{background:#3B4D6B;width:150px;padding:4px;text-align:center;vertical-align:middle}
  .hdr .logo img{max-width:140px;max-height:90px;display:block;margin:auto}
  .hdr .ttl{background:#3B4D6B;color:#fff;text-align:center;vertical-align:middle}
  .hdr .show{color:#C9D3E3;font-size:15pt;font-weight:bold;letter-spacing:.5px}
  .hdr .name{font-size:23pt;font-weight:bold;line-height:1.1}
  .hdr .tag{text-align:center;font-weight:bold;font-size:11pt}
  .hdr .lab{background:#F1F2F4;text-align:right;font-weight:bold;width:150px}
  .hdr .val{text-align:center}
  .hdr .qr{width:170px;text-align:center;vertical-align:middle;font-size:7.5pt;color:#666}
  .hdr .qr svg{width:120px;height:120px;display:block;margin:0 auto 4px}
  .intro{margin-top:22px;background:#F4F5F7;border:1px solid #dfe2e7;padding:8px 10px;font-size:9.5pt;line-height:1.35}
  h2.sec{font-size:10pt;color:#3B4D6B;margin:22px 0 10px;padding-bottom:3px;border-bottom:3px solid #3B4D6B}
  h2.bar{font-size:10pt;color:#fff;background:#3B4D6B;margin:0 0 10px;padding:2px 6px}
  .gal{border:1px solid #cfd3da}
  .gal td{border:1px solid #cfd3da;padding:6px;text-align:center;font-size:7.5pt;color:#555;width:33%}
  .gal img{width:100%;height:120px;object-fit:cover;display:block;margin-bottom:4px}
  .ppl{table-layout:fixed}
  .ppl td{border:1px solid #9aa3b2;padding:0;text-align:center;width:20%}
  .ppl .ph{height:125px;padding:4px;background:#fff;position:relative}
  .play{position:absolute;right:6px;bottom:6px;width:22px;height:22px;border-radius:50%;background:#E53935;display:flex;align-items:center;justify-content:center;text-decoration:none}
  .play svg{display:block}
  a.vlink{color:#E0001B;font-weight:bold;text-decoration:none;white-space:nowrap}
  .ppl .ph img{height:117px;max-width:100%;object-fit:cover}
  .ppl .nm{background:#3B4D6B;color:#fff;padding:4px 2px;font-weight:bold;font-size:9.5pt}
  .ppl .nm small{display:block;font-weight:normal;font-size:7.5pt;color:#dfe5ef}
  .ppl .abs img{filter:grayscale(1)}
  .ppl .abs .ph{position:relative}
  .ppl .abs .ph:after{content:"";position:absolute;inset:8px 20px;background:linear-gradient(to top right,transparent 48%,#d22 49%,#d22 51%,transparent 52%),linear-gradient(to top left,transparent 48%,#d22 49%,#d22 51%,transparent 52%)}
  .pdesc{background:#F4F5F7;border:1px solid #dfe2e7;padding:6px 8px;column-count:2;column-gap:16px;font-size:9pt;line-height:1.3}
  .pdesc .p{break-inside:avoid;margin-bottom:9px}
  .pdesc .p b.n{display:block}
  .pdesc .abs b.n,.pdesc .abs .d{text-decoration:line-through}
  .pdesc .hear{margin-top:4px;font-size:8.5pt}
  .pdesc .hear b{display:block;color:#3B4D6B;font-size:7.5pt;letter-spacing:.04em}
  .pdesc .hear ul{margin:2px 0 0;padding-left:14px}
  .pminor{border:1px solid #dfe2e7;border-top:0;padding:5px 8px;font-size:9pt;line-height:1.35}
  .pminor>b{display:block;color:#3B4D6B;font-size:8pt;letter-spacing:.05em;margin-bottom:2px}
  .pminor .abs{text-decoration:line-through}
  .pnote{border:1px solid #dfe2e7;border-top:0;padding:6px 8px;font-size:9pt}
  .day{break-before:page;page-break-before:always;margin-top:6px;padding:0 1px}
  .day:first-child{break-before:auto;page-break-before:auto}
  .day td{border:1px solid #cfd3da}
  .dh td{background:#3B4D6B;color:#fff;padding:4px 6px}
  .dh .l{font-size:12pt;font-weight:bold}
  .dh .d{font-size:9pt;color:#C9D3E3;font-weight:bold}
  tr{break-inside:avoid}
  .blk .L{padding:3px 6px 5px;font-size:9pt;line-height:1.3}
  .blk .R{background:#F1F2F4;width:28%;padding:3px 6px;font-size:9pt;color:#333;line-height:1.25}
  .blk .T{font-size:10pt;font-weight:bold;text-transform:uppercase;margin-bottom:2px;color:#111}
  .blk .T .tm{color:#3B4D6B}
  .blk .tech{color:#444}
  .blk .loc{color:#444;text-transform:uppercase;margin-bottom:4px}
  .blk .goal{color:#B01C1C;font-weight:bold;margin-top:6px}
  .blk .notes{margin-top:6px}
  .blk .lnk{margin-top:6px;word-break:break-all}
  .blk .tx div{min-height:1em}
  .blk ul{margin:2px 0 2px 18px;padding:0}
  .tmzb{display:inline-block;background:#6B4FA0;color:#fff;font-size:8pt;font-weight:bold;padding:1px 5px;border-radius:2px;margin-right:6px;vertical-align:2px}
  .tmz .L{background:#E9E3F4}
  .crewt{display:inline-block;font-size:7.5pt;font-weight:bold;border:1px solid rgba(0,0,0,.25);padding:0 4px;margin-left:6px;vertical-align:2px;border-radius:2px}
  .bar td{background:#4A4E57;color:#fff;font-weight:bold;padding:3px 6px;font-size:10pt}
  .crews td{background:#fafafa;font-size:8.5pt;padding:4px 7px}
  .crews .c{display:inline-block;margin-right:16px}
  .crews .sw{display:inline-block;width:10px;height:10px;border:1px solid rgba(0,0,0,.3);vertical-align:-1px;margin-right:4px}
  .band td{color:#fff;font-weight:bold;text-align:center;padding:4px;font-size:11pt}
  .note td{padding:6px 8px;font-size:9.5pt}
  .slate td{padding:3px 8px;font-size:9pt}
  .slate .tm{font-weight:bold;font-variant-numeric:tabular-nums;margin-right:4px}
  .slate .sl-x{color:#444;font-size:8pt;margin-right:6px} .slate .sl-n{font-style:italic}
  tr.cut td{color:#888 !important;background:#f1f1f1 !important} tr.cut .T{text-decoration:line-through}
  .tmzb.cutb{background:#6B7280 !important;text-decoration:none}
  .pics{display:flex;flex-wrap:wrap;gap:6px;margin-top:6px}
  .pics figure{margin:0;width:calc(33.33% - 4px);break-inside:avoid}
  .pics.n1 figure{width:60%} .pics.n2 figure{width:calc(50% - 3px)}
  .pics .crop{width:100%;overflow:hidden}
  .pics .crop img{width:100%;height:100%;object-fit:cover;display:block}
  .pics img.whole{display:block;width:100%;height:auto}
  .pics.n1 img.whole{width:auto;max-width:100%;max-height:120mm}
  .pics figcaption{font-size:7pt;color:#555;text-align:center;margin-top:2px}
  .bandpics td{padding:8px 6px;border:0 !important}
  .bandpics .pics{margin:0;gap:12px;justify-content:center}
  .bandpics .pics figure{width:calc(33.33% - 8px)}
  .bandpics figcaption{font-size:8.5pt;color:#444;padding-top:4px}
  .sub{margin-top:3px;font-size:8.5pt;color:#6b7280;line-height:1.3}
  .sub b{font-size:7pt;letter-spacing:.06em;color:#9ca3af;display:block}
  .ppl-s{margin-top:4px}
  .chips{display:flex;flex-wrap:wrap;gap:3px;margin:3px 0 4px}
  .chip{display:inline-flex;align-items:center;gap:3px;border:1px solid #b9c0cc;border-radius:9px;padding:1px 6px;font-size:7.5pt;font-weight:bold;background:#fff;color:#1f2937;line-height:1.25;white-space:nowrap}
  .chip img{width:13px;height:13px;border-radius:50%;object-fit:cover;margin-left:-4px;display:block}
  .chip.pp{padding-left:5px}
  .ppl-s b{color:#3B4D6B}
  .crews td{background:#fafafa;font-size:8.5pt;padding:0 !important}
  .crews table td{border:0;border-right:1px solid #cfd3da;padding:5px 7px;vertical-align:top}
  .crews table td:last-child{border-right:0}
  .crews .ch{font-weight:bold;padding:2px 5px;margin:-1px -2px 4px;color:#111}
  .crews .cn{color:#444;margin-top:3px}
  .sync td{padding:0 !important;border:0 !important}
  .sync h2{font-size:10pt;color:#fff;background:#3B4D6B;margin:10px 0 6px;padding:3px 8px}
  .sync .g{display:flex;flex-wrap:wrap;gap:6px}
  .sync .it{width:calc(50% - 3px);background:#EEF0F3;padding:4px 8px 5px;break-inside:avoid;font-size:9pt;line-height:1.3}
  .sync .it .h{color:#3B4D6B;font-weight:bold;font-size:10pt;margin-bottom:2px}
  .sync ul{margin:2px 0 0 20px;padding:0}
  .log{margin-top:8px;border-top:1px solid #c9ccd3;padding-top:4px}
  .log b{color:#3B4D6B}
  .log div{font-size:8pt}
  .log code{font-family:Menlo,"DejaVu Sans Mono",monospace;font-size:7.5pt}
  .shot{color:#2b7a3d;font-weight:bold;margin-bottom:4px}
  table.t3{table-layout:fixed}
  .t3 td{overflow-wrap:anywhere}
  .blk .G{padding:5px 6px;font-size:8pt;line-height:1.3;background:#FFFDF2}
  .G .prod{margin-bottom:5px}
  .G .prod b,.colh td{color:#3B4D6B}
  .G table.lg{width:100%;border-collapse:collapse}
  .G table.lg td{border:0;border-top:1px solid #ece6c8;padding:2px 2px;vertical-align:top}
  .G table.lg tr:first-child td{border-top:0}
  .G table.lg tr.flag td{color:#C00000;font-weight:bold;background:#FFE2E2}
  .G td.tc{font-family:Menlo,"DejaVu Sans Mono",monospace;font-size:7.3pt;white-space:nowrap;color:#3B4D6B;width:1%;padding-right:5px}
  .G .nolog{color:#bbb}
  .pt th{text-align:left;font-size:8pt;background:#F1F2F4;border:1px solid #cfd3da;padding:3px 5px}
  .pt td{border:1px solid #cfd3da;padding:3px 5px;font-size:9pt}
  .pt td.ok{width:18px;text-align:center;color:#2b7a3d}
  .colh td{background:#E4E8EF;font-size:7.5pt;font-weight:bold;letter-spacing:.08em;padding:2px 7px}
  `;

  function qrSvg(text) {
    if (!text || typeof qrcode === 'undefined') return '';
    try { const q = qrcode(0, 'M'); q.addData(unescape(encodeURIComponent(text))); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); } catch (_) { return ''; }
  }
  const imgSrc = (m) => (m && (m.thumb || m.url)) || '';
  const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  const cellVal = (v) => (/<[a-z]/i.test(v) ? v : RD.mdToHtml(v).replace(/^<div>|<\/div>$/g, '').replace(/<\/div><div>/g, '<br>'));

  function header(p) {
    const rows = RD.headerRows(p).filter((r) => r.value || r.label);
    const qrUrl = p.qr || ((p.header.find((r) => /PREZENT/i.test(r.label)) || {}).value || '').trim();
    const qr = /^https?:/.test(qrUrl) ? qrSvg(qrUrl) : '';
    let h = '<table class="hdr">';
    h += `<tr><td class="logo">${p.logo ? `<img src="${p.logo}">` : ''}</td><td class="ttl" colspan="2"><div class="show">${esc(p.show)}<span style="font-size:10pt;margin-left:10px;opacity:.85">${esc(RD.epCode(p))}</span></div><div class="name">${esc(p.title)}</div></td></tr>`;
    if (p.tagline) h += `<tr><td class="tag" colspan="3">${esc(p.tagline)}</td></tr>`;
    const main = rows.filter((r) => !/360/.test(r.label)), wide = rows.filter((r) => /360/.test(r.label));
    main.forEach((r, i) => {
      h += `<tr><td class="lab">${esc(r.label)}</td><td class="val"${qr ? '' : ' colspan="2"'}>${cellVal(r.value)}</td>`;
      if (qr && i === 0) h += `<td class="qr" rowspan="${main.length}">${qr}prezentácia</td>`;
      h += '</tr>';
    });
    for (const r of wide) h += `<tr><td class="lab">${esc(r.label)}</td><td class="val" colspan="2">${cellVal(r.value)}</td></tr>`;
    h += '</table>';
    if (p.intro) h += `<div class="intro">${p.intro}</div>`;
    const ph = (p.place && p.place.photos) || [];
    if (ph.length || (p.place && p.place.text)) {
      h += `<h2 class="sec">${esc((p.place && p.place.title) || 'DOPLŇUJÚCE INFORMÁCIE')}</h2>`;
      if (ph.length) {
        h += '<table class="gal"><tr>';
        ph.forEach((m, i) => { if (i && i % 3 === 0) h += '</tr><tr>'; h += `<td><img src="${imgSrc(m)}">${esc(m.title || '')}</td>`; });
        h += '</tr></table>';
      }
      if (p.place.text) h += `<div style="margin-top:8px;font-size:9.5pt">${p.place.text}</div>`;
    }
    return h;
  }

  const PLAY = '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M8.9 7.4Q8.9 6 10.08 6.75L17.12 11.25Q18.3 12 17.12 12.75L10.08 17.25Q8.9 18 8.9 16.6Z" fill="#fff"/></svg>';
  function people(p) {
    const minor = p.people.filter((q) => q.minor && q.name);
    p = Object.assign({}, p, { people: p.people.filter((q) => !q.minor) });
    if (!p.people.length && !p.peopleNote && !minor.length) return '';
    let h = '<div class="day" style="margin-top:0"><h2 class="bar">POSTAVY</h2>';
    if (p.people.length) {
      h += '<table class="ppl"><tr>';
      const n = Math.ceil(p.people.length / 5) * 5;
      for (let i = 0; i < n; i++) {
        if (i && i % 5 === 0) h += '</tr><tr>';
        const q = p.people[i];
        if (!q) { h += '<td><div class="ph"></div><div class="nm" style="background:#fff">&nbsp;<small>&nbsp;</small></div></td>'; continue; }
        h += `<td class="${q.absent ? 'abs' : ''}"><div class="ph"><img src="${RD.photoOf(q)}">${(q.videos || []).length ? `<a class="play" href="${esc(q.videos[0].url)}">${PLAY}</a>` : ''}</div><div class="nm">${esc(q.name.toUpperCase())}${q.age ? ` (${esc(q.age)})` : ''}<small>${q.absent ? 'NEÚČINKUJE' : esc(q.role)}</small></div></td>`;
      }
      h += '</tr></table>';
      const withDesc = p.people.filter((q) => q.desc || q.story || q.absent || q.hear);
      if (withDesc.length) {
        h += '<div class="pdesc">';
        for (const q of withDesc) h += `<div class="p ${q.absent ? 'abs' : ''}"><b class="n">${esc(q.name.toUpperCase())}${q.age ? ` (${esc(q.age)})` : ''}${q.role ? ' – ' + esc(q.role) : ''}</b>${(q.videos || []).map((v, i) => ` <a class="vlink" href="${esc(v.url)}">▶ ${esc(v.title || 'VIDEO' + (q.videos.length > 1 ? ' ' + (i + 1) : ''))}</a>`).join('')}<div class="d">${q.desc}</div>${q.story ? `<div class="r">POZNÁMKA: ${esc(q.story)}</div>` : ''}${q.hear && RD.htmlToText(q.hear).trim() ? `<div class="hear"><b>POTREBUJEME POČUŤ:</b>${q.hear}</div>` : ''}${q.absent ? '<div class="r">NEBUDE ÚČINKOVAŤ</div>' : ''}</div>`;
        h += '</div>';
      }
    }
    if (minor.length) h += `<div class="pminor"><b>VEDĽAJŠIE POSTAVY</b>${minor.map((q) => `<div class="${q.absent ? 'abs' : ''}"><b>${esc(q.name.toUpperCase())}</b>${RD.htmlToText(q.desc || '').trim() ? ' – ' + esc(RD.htmlToText(q.desc).replace(/\s+/g, ' ').trim()) : ''}</div>`).join('')}</div>`;
    if (p.peopleNote) h += `<div class="pnote">${p.peopleNote}</div>`;
    return h + '</div>';
  }

  // all photos of a scene cut to the same shape as in the app (no big + long + small mix)
  function pics(list) {
    if (!list.length) return '';
    return `<div class="pics n${Math.min(list.length, 3)}">${list.map((m) => `<figure>${cropImg(m, list.length)}${m.title ? `<figcaption>${esc(m.title)}</figcaption>` : ''}</figure>`).join('')}</div>`;
  }
  // the photo cut as chosen in the app (Orezať): whole, or a frame with a ratio, position and zoom
  function cropImg(m, count) {
    const c = RD.cropOf(m, count);
    if (!c.r) return `<img class="whole" src="${imgSrc(m)}">`;
    const pos = `${(c.x * 100).toFixed(1)}% ${(c.y * 100).toFixed(1)}%`;
    return `<div class="crop" style="aspect-ratio:${c.r.toFixed(4)}"><img src="${imgSrc(m)}" style="object-position:${pos};transform-origin:${pos};transform:scale(${c.z})"></div>`;
  }

  // the same chips as in the app: ticked cameras / sound, people with a small photo
  function chips(p, x) {
    const t = [];
    if (x.camCount && !(x.cams || []).length) t.push(`<span class="chip">${x.camCount}× CAM</span>`);
    for (const c of (x.cams || []).concat(x.sound || [])) t.push(`<span class="chip">${esc(c)}</span>`);
    const pp = [];
    for (const id of x.people || []) { const q = p.people.find((z) => z.id === id); if (q) pp.push(`<span class="chip pp"><img src="${RD.photoOf(q)}">${esc(q.name.toUpperCase())}</span>`); }
    return (t.length ? `<div class="chips">${t.join('')}</div>` : '') + (pp.length ? `<div class="chips">${pp.join('')}</div>` : '');
  }
  function block(b, info, opts) {
    const N = opts.logs ? 3 : 2;
    if (b.type === 'split') {
      let h = `<tr class="bar"><td colspan="${N}">DELENIE ŠTÁBU${b.title && b.title !== 'DELENIE ŠTÁBU' ? ' – ' + esc(b.title) : ''}</td></tr>`;
      const cr = b.crews.filter((c) => c.who || c.name || c.cams.length || c.sound.length || c.people.length || c.notes);
      if (cr.length) {
        h += `<tr class="crews"><td colspan="${N}"><table><tr>${cr.map((c) => {
          const tech = RD.techSummary({ cams: c.cams, sound: c.sound });
          const ppl = c.people.map((id) => (opts.p.people.find((q) => q.id === id) || {}).name).filter(Boolean);
          return `<td style="width:${Math.floor(100 / cr.length)}%"><div class="ch" style="background:${RD.CREW_COLORS[c.id] || '#ddd'}">${RD.crewLabel(c.id)}${c.name ? ' – ' + esc(c.name.toUpperCase()) : ''}</div>`
            + chips(opts.p, c)
            + (c.who ? `<div class="cn">${esc(c.who)}</div>` : '') + (c.notes ? `<div class="cn">${c.notes}</div>` : '') + '</td>';
        }).join('')}</tr></table></td></tr>`;
      }
      if (b.text) h += `<tr class="note"><td colspan="${N}">${b.text}</td></tr>`;
      return h;
    }
    if (b.type === 'merge') return `<tr class="bar"><td colspan="${N}">ZLÚČENIE ŠTÁBU</td></tr>`;
    let pre = '';
    if (b.type === 'band') {
      const ph = b.media.filter((m) => m.kind === 'photo');
      pre = `<tr class="band"><td colspan="${N}" style="background:${rgb(RD.bandColor(b))}">${esc(b.title)}</td></tr>`;
      if (!RD.sceneLike(b)) return pre + (ph.length ? `<tr class="bandpics"><td colspan="${N}">${pics(ph)}</td></tr>` : '');
    }
    if (b.type === 'sync') {
      return `<tr class="sync"><td colspan="${N}"><h2>${esc(b.title || 'SYNCHRÓNY')}</h2><div class="g">${RD.syncItems(opts.p, b).map((it) => `<div class="it"><div class="h">${esc((it.name || '').toUpperCase())}${it.sub ? ' - ' + esc(it.sub) : ''}</div>${it.text || ''}</div>`).join('')}</div></td></tr>`;
    }
    if (b.type === 'slate') {
      // KLAPKA (from Timecode Logger): one yellow line – TC, title, cameras, note; with logs the 3rd column too
      const tech = RD.techSummary(b), tx = RD.htmlToText(b.text || '').trim();
      const line = `<span class="tmzb slateb">KLAPKA</span>${b.tc ? `<span class="tm">${esc(b.tc)}</span> ` : ''}${b.title && b.title !== 'KLAPKA' ? esc(b.title) + ' ' : ''}${tech ? `<span class="sl-x">${esc(tech)}</span> ` : ''}${tx ? `<span class="sl-n">${esc(tx)}</span>` : ''}`;
      return `<tr class="slate"><td colspan="${N}">${line}</td></tr>`;
    }
    if (b.type === 'note' && !RD.sceneLike(b)) return `<tr class="note"><td colspan="${N}">${b.title ? `<b>${esc(b.title)}</b><br>` : ''}${b.text}${pics(b.media.filter((m) => m.kind === 'photo'))}</td></tr>`;
    const crewBg = info && info.inside && b.crew ? RD.CREW_COLORS[b.crew] : '';
    const photos = b.media.filter((m) => m.kind === 'photo'), links = b.media.filter((m) => m.kind === 'link');
    let L = `<div class="T">${b.type === 'tmz' ? '<span class="tmzb">PLAYOUT</span>' : b.type === 'note' ? '<span class="tmzb noteb">POZNÁMKA</span>' : ''}${b.status === 'cut' ? '<span class="tmzb cutb">ZRUŠENÁ</span>' : ''}${b.time ? `<span class="tm">${esc(b.time)}${b.type === 'band' ? '' : ' – '}</span>` : ''}${b.type === 'band' ? '' : esc(b.title)}${b.crew && info && info.inside ? `<span class="crewt" style="background:#fff">${RD.crewLabel(b.crew)}</span>` : ''}</div>`;
    L += `<div class="tx">${b.text || ''}</div>`;
    if (b.note) L += `<div class="sub"><b>POZNÁMKA</b>${b.note}</div>`;
    if (b.props) L += `<div class="sub"><b>REKVIZITY</b>${b.props}</div>`;
    if (b.pp) L += `<div class="sub"><b>PP</b>${b.pp}</div>`;
    for (const f of b.fields || []) if (f.text || f.label) L += `<div class="sub"><b>${esc((f.label || 'POZNÁMKA').toUpperCase())}</b>${f.text}</div>`;
    L += pics(photos);
    let R = '';
    if (b.location) R += `<div class="loc">${esc(b.location)}</div>`;
    R += chips(opts.p, b);
    if (b.type === 'tmz' && b.tmz) { if (b.tmz.source) R += `<div class="lnk">Súbor: ${/^https?:/i.test(b.tmz.source) ? `<a href="${esc(b.tmz.source)}">${esc(b.tmz.source)}</a>` : esc(b.tmz.source)}</div>`; if (b.tmz.dur) R += `<div>Dĺžka: ${esc(b.tmz.dur)}</div>`; }
    if (b.notes) R += `<div class="notes">${b.notes}</div>`;
    if (b.goal) R += `<div class="goal">CIEĽ: ${esc(b.goal)}</div>`;
    for (const l of links) R += `<div class="lnk"><a href="${esc(l.url)}">${esc(l.title || l.url)}</a></div>`;
    // 3rd column (export with logs from Timecode Logger): NAKRÚTENÉ, Z VÝROBY, timecodes with labels and notes
    let G = '';
    if (opts.logs) {
      if (b.status === 'shot') G += '<div class="shot">✓ NAKRÚTENÉ</div>';
      if (b.prod) G += `<div class="prod"><b>Z VÝROBY</b><div>${b.prod}</div></div>`;
      if (b.log && b.log.length) G += `<table class="lg">${b.log.map((e) => `<tr${e.flag ? ' class="flag"' : ''}><td class="tc">${esc(e.tc)}</td><td>${e.crew ? `<b>${esc(e.crew)}</b> · ` : ''}${e.label ? `<b>${esc(e.label)}</b> ` : ''}${esc(e.note)}</td></tr>`).join('')}</table>`;
      if (!G) G = '<div class="nolog">—</div>';
    }
    return pre + `<tr class="blk${b.type === 'tmz' ? ' tmz' : b.type === 'band' ? ' bandx' : b.type === 'note' ? ' notex' : ''}${b.status === 'cut' ? ' cut' : ''}${opts.logs ? ' w3' : ''}"><td class="L"${crewBg ? ` style="background:${crewBg}"` : b.type === 'band' && RD.BAND_KINDS[b.color] ? ` style="background:${rgb(RD.tint(RD.bandColor(b), 0.9))}"` : ''}>${L}</td><td class="R">${R}</td>${opts.logs ? `<td class="G">${G}</td>` : ''}</tr>`;
  }

  function day(d, opts) {
    const N = opts.logs ? 3 : 2;
    const map = RD.crewMap(d);
    let h = `<div class="day"><table${opts.logs ? ' class="t3"><colgroup><col style="width:43%"><col style="width:25%"><col style="width:32%"></colgroup' : ''}><tr class="dh"><td colspan="${N}"><div class="l"><a class="rdm" href="https://rd.day/?l=${encodeURIComponent(d.label + (d.title ? ' ' + d.title : ''))}">&#8203;</a>${esc(d.label)}${d.title ? ' – ' + esc(d.title) : ''}</div>${d.date ? `<div class="d">${esc(RD.fmtDate(d.date))}</div>` : ''}</td></tr>`;
    if (opts.logs) h += '<tr class="colh"><td>SCÉNA</td><td>PRODUKCIA</td><td>LOG Z VÝROBY</td></tr>';
    for (const b of d.blocks) h += block(b, map.get(b.id), opts);
    return h + '</table></div>';
  }

  // colours of PLAYOUT / PÁS / POZNÁMKA from Nastavenia (RD.blockColor); written in rgb() so the theme colour swap (#3B4D6B) does not touch them
  const rgb = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')})`;
  function blockCss() {
    const t = RD.blockColor('tmz'), b = RD.blockColor('band'), n = RD.blockColor('note'), k = RD.blockColor('slate');
    return `.tmz .L{background:${rgb(RD.tint(t, 0.85))}}.tmzb{background:${rgb(t)}}.tmzb.bandb{background:${rgb(b)}}.tmzb.noteb{background:${rgb(n)}}`
      + `tr.bandx td.L{background:${rgb(RD.tint(b, 0.9))}}tr.notex td.L{background:${rgb(RD.tint(n, 0.88))}}tr.note td{background:${rgb(RD.tint(n, 0.9))}}`
      + `.tmzb.slateb{background:${rgb(k)};color:#1a1a1a}tr.slate td{background:${rgb(RD.tint(k, 0.82))};border-left:3pt solid ${rgb(k)}}`;
  }
  function html(p, opts) {
    opts = Object.assign({}, opts || {}, { p });
    // opts.part (PDF per part, each with its own footer): 'head' = title block + people, 'day:<id>' = one day, 'props' = props list
    const part = opts.part || '';
    let body = opts.only || (part && part !== 'head') ? '' : header(p) + people(p);
    if (part !== 'head' && part !== 'props') for (const d of p.days) if ((part ? part === 'day:' + d.id : (!opts.day || opts.day === d.id) && (d.blocks.length || opts.day))) body += day(d, opts);
    const pr = opts.only || opts.day || (part && part !== 'props') ? [] : RD.propsList(p);
    if (pr.length) body += `<div class="day props"><h2 class="bar">REKVIZITY</h2><table class="pt"><tr><th></th><th>Rekvizita</th><th>Počet</th><th>Kedy</th><th>Kto zabezpečí</th><th>Poznámka</th></tr>${pr.map((r) => `<tr><td class="ok">${r.done ? '✓' : '☐'}</td><td><b>${esc(r.name)}</b></td><td>${esc(r.qty)}</td><td>${esc(r.when)}</td><td>${esc(r.who)}</td><td>${esc(r.note)}</td></tr>`).join('')}</table></div>`;
    const out = `<!DOCTYPE html><html lang="sk"><head><meta charset="utf-8"><title>${esc(RD.fileBase(p))}</title><style>@page{size:A4}${CSS}${blockCss()}</style></head><body>${body}</body></html>`;
    const c = RD.themeColor(p);       // chosen header colour replaces the navy (and its light tint)
    return c.toUpperCase() === '#3B4D6B' ? out : out.replace(/#3B4D6B/gi, c).replace(/#C9D3E3/gi, RD.tint(c, 0.72));
  }

  root.RDPrint = { html, CSS };
})(typeof self !== 'undefined' ? self : this);
