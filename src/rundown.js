// Rundown Companion in Timecode Logger:
//  • Súbor › Natiahnuť scenár… (.rundown) → the scenario is stored in the sequence (q.rundown), its days become shoot days
//  • scene bar above the log: pick the scene you are shooting; every new entry gets entry.scene = scene id
//  • NAKRÚTENÉ + "Z výroby" note per scene (stored in the scenario)
//  • Súbor › Uložiť scenár s logmi… → .rundown with block.log / prod / status → open it in Rundown Companion (PDF/Word)
'use strict';
(function () {
  const RDM = window.RD;
  if (!RDM) return;
  const bar = document.getElementById('scenePanel');
  const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  // scenes, TMZ – and a band / note that carries scene content (time, crew, cameras, people…, RD.sceneLike)
  const isScene = (b) => b.type === 'scene' || b.type === 'tmz' || ((b.type === 'band' || b.type === 'note') && !!(RDM.sceneLike && RDM.sceneLike(b)));

  function rdDay() {
    const q = curSeq(), d = curDay();
    if (!q || !q.rundown || !d) return null;
    return q.rundown.days.find((x) => x.id === d.rd) || q.rundown.days.find((x) => fold(x.label) === fold(d.label)) || null;
  }
  function sceneById(id) {
    const q = curSeq(); if (!q || !q.rundown || !id) return null;
    for (const d of q.rundown.days) for (const b of d.blocks) if (b.id === id) return b;
    return null;
  }
  // for the iPhone app: the scenes of the open day + the current one; switching from the phone
  window.rdSceneList = () => {
    const rd = rdDay(), d = curDay(); if (!rd || !d) return { has: false, scene: '', scenes: [] };
    const crews = crewList(rd);
    return { has: true, crews, removable: crews.filter((c) => !scenarioCrew(rd, c)), crew: crews.length ? LS.get('rdCrew', '') : '', scene: d.scene || '', scenes: scenesFor(rd).map((b) => ({ id: b.id, time: b.time || '', title: b.title || '', cut: b.status === 'cut' })) };
  };
  window.rdCrewAdd = () => { addCrew(); return true; };
  window.rdCrewRemove = (c) => { removeCrew(String(c || '')); return true; };
  window.rdCrewSet = (c) => { c = String(c || ''); if (c && !RDM.CREW_COLORS[c]) return false; LS.set('rdCrew', c); crewChanged(); return true; };
  window.rdSceneTitle = () => { const d = curDay(), b = d && d.scene && rdDay() ? sceneById(d.scene) : null; return b ? b.title || '' : ''; };
  window.rdSceneSet = (id) => { if (id && !sceneById(id)) return false; setScene(id || ''); return true; };
  const hasSplit = (rd) => !!rd && rd.blocks.some((b) => b.type === 'split');
  // crews: those of the scenario (split block) + the ones added here with „+“ (kept on this device)
  const CREW_IDS = ['A', 'B', 'C', 'D'];
  const crewExtra = () => { try { const a = JSON.parse(LS.get('rdCrewExtra', '[]') || '[]'); return Array.isArray(a) ? a.filter((c) => CREW_IDS.includes(c)) : []; } catch (_) { return []; } };
  const crewList = (rd) => { const ex = crewExtra(), cur = LS.get('rdCrew', ''); return CREW_IDS.filter((c) => (hasSplit(rd) && rd.blocks.some((b) => b.crew === c)) || ex.includes(c) || c === cur); };
  const scenarioCrew = (rd, c) => hasSplit(rd) && rd.blocks.some((b) => b.crew === c);
  function removeCrew(c) {
    const rd = rdDay(); if (!rd || scenarioCrew(rd, c)) return;
    LS.set('rdCrewExtra', JSON.stringify(crewExtra().filter((x) => x !== c)));
    if (LS.get('rdCrew', '') === c) LS.set('rdCrew', '');
    crewChanged();
    const n = entries.filter((e) => e.crew === c).length;
    status(`Štáb ${c} odobraný` + (n ? ` – ${n} zápisov si značku štábu ponecháva.` : '.'));
  }
  function addCrew() {
    const rd = rdDay(); if (!rd) return;
    const have = crewList(rd), next = CREW_IDS.find((c) => !have.includes(c));
    if (!next) { status('Viac ako štyri štáby (A–D) sa nedá pridať.'); return; }
    LS.set('rdCrewExtra', JSON.stringify([...new Set([...crewExtra(), next])]));
    LS.set('rdCrew', next); crewChanged();
    status(`Pridaný štáb ${next} – nové zápisy dostanú jeho značku.`);
  }
  window.rdCurrentCrew = () => { const rd = rdDay(); const c = LS.get('rdCrew', ''); return rd && RDM.CREW_COLORS[c] && crewList(rd).includes(c) ? c : ''; };
  window.rdCrewColor = (c) => RDM.CREW_COLORS[c] || '';
  window.rdCurrentScene = () => { const d = curDay(); return d && d.scene && rdDay() ? d.scene : ''; };

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const k in attrs || {}) { const v = attrs[k]; if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k === 'value') e.value = v; else e.setAttribute(k, v === true ? '' : v); }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
    return e;
  }
  const $ = (id) => document.getElementById(id);
  const touchRundown = (b) => { const q = curSeq(); if (b) b.m = Date.now(); if (q && q.rundown) q.rundown.m = Date.now(); setDirty(true); };

  // ---------- changes made during the shoot (kept in the scenario, Rundown Companion shows them too) ----------
  // nothing of the original scenario is lost: a cancelled scene stays (status "cut", grey), every change is written
  // into the scene's own field „ZMENA NA VÝROBE“ (id tcl-chg) – Rundown Companion keeps fields, status and fromLogger
  const CHG_ID = 'tcl-chg', CHG_LABEL = 'ZMENA NA VÝROBE';
  const KIND = { new: 'NOVÁ SCÉNA', moved: 'PRESUNUTÁ', edited: 'ZMENENÁ', cut: 'ZRUŠENÁ', back: 'OBNOVENÁ', note: 'POZNÁMKA' };
  const chgField = (b) => (b.fields || []).find((f) => f && f.id === CHG_ID);
  function chgKinds(b) {
    const t = RDM.htmlToText((chgField(b) || {}).text || '');
    const k = [];
    if (b.status === 'cut') k.push('cut');
    if (b.fromLogger) k.push('new');
    if (/PRESUNUT/i.test(t)) k.push('moved');
    if (/ZMENEN/i.test(t)) k.push('edited');
    return k;
  }
  function addChg(b, kind, what) {
    b.fields = Array.isArray(b.fields) ? b.fields : [];
    let f = chgField(b);
    if (!f) { f = { id: CHG_ID, label: CHG_LABEL, text: '' }; b.fields.push(f); }
    const pad = (x) => String(x).padStart(2, '0'), n = new Date();
    const line = `<b>${KIND[kind] || kind}</b>${what ? ' – ' + RDM.esc(what) : ''} <i>(${n.getDate()}. ${n.getMonth() + 1}. ${pad(n.getHours())}:${pad(n.getMinutes())})</i>`;
    f.text = f.text ? f.text + '<br>' + line : line;
    touchRundown(b);
  }
  const tmin = (s) => { const m = /(\d{1,2})[:.](\d{2})/.exec(s || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
  const fmtShift = (v) => (!v ? 'podľa plánu' : (v > 0 ? `meškáme ${v} min` : `skôr o ${-v} min`));

  // ---------- scene panel (left of the log): the whole current scene as in the script ----------
  const LS = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (_) { return d; } }, set: (k, v) => { try { localStorage.setItem(k, String(v)); } catch (_) {} } };
  const openUrl = (u) => { if (window.api.openRundownUrl) window.api.openRundownUrl({ url: u }); };
  const html = (s) => { const d = el('div', {}); d.innerHTML = RDM.cleanHtml(s || ''); d.querySelectorAll('a').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); openUrl(a.getAttribute('href')); })); return d; };
  const crewStyle = (c) => RDM.CREW_COLORS[c] ? `--crew:${RDM.CREW_COLORS[c]}` : '';

  function scenesFor(rd) {
    const map = RDM.crewMap(rd), crew = LS.get('rdCrew', '');
    return rd.blocks.filter((b) => isScene(b) && (!crew || !(map.get(b.id) || {}).inside || !b.crew || b.crew === crew));
  }
  function renderBar() {
    if (!bar) return;
    const rd = rdDay();
    // the scenario arrives after the first table render (app start): draw the scene dividers now, not only after toggling the column option
    if (rd && !document.querySelector('#rows tr.scene-sep') && document.querySelector('#rows tr[data-id]') && entries.some((e) => e.scene)) {
      let on = true; try { on = localStorage.getItem('tcSceneSep') !== '0'; } catch (_) {}
      if (on) window.renderTable();
    }
    bar.classList.toggle('hidden', !rd);
    document.querySelector('.work').classList.toggle('has-scene', !!rd);
    if (!rd) { bar.innerHTML = ''; return; }
    const keep = bar.querySelector('.sp-body'); const top = keep ? keep.scrollTop : 0;
    const ae = document.activeElement, focused = ae && (ae.classList.contains('sc-prod') || ae.classList.contains('sp-new-in') || ae.classList.contains('sp-new-time') || ae.classList.contains('editing'));
    if (focused) return;                       // do not destroy the note while typing
    bar.innerHTML = '';
    const mini = LS.get('rdPanelMini', '') === '1';
    bar.classList.toggle('mini', mini);
    bar.append(el('div', { class: 'sp-split', title: 'Ťahaním zmeníte šírku panelu scény · dvojklik = pôvodná šírka' }));
    if (mini) {
      bar.append(el('button', { class: 'sp-open', title: 'Zobraziť panel scény', onclick: () => { LS.set('rdPanelMini', ''); renderBar(); applyW(); } }, el('span', {}, 'SCÉNA')));
      applyW(); return;
    }
    const d = curDay();
    const all = rd.blocks.filter(isScene);
    const scenes = scenesFor(rd);
    const map = RDM.crewMap(rd);
    const cur = all.find((b) => b.id === d.scene) || null;
    const idx = cur ? scenes.indexOf(cur) : -1;
    const num = (b) => all.indexOf(b) + 1;
    const sel = el('select', { class: 'sc-sel', title: 'Scéna, ktorú práve nakrúcate – nové zápisy sa k nej priradia', onchange: (e) => setScene(e.target.value) },
      el('option', { value: '' }, '— bez scény —'),
      scenes.map((b) => { const inf = map.get(b.id), k = chgKinds(b); return el('option', { value: b.id, selected: cur && cur.id === b.id, style: b.status === 'cut' ? 'color:#888' : '' }, `${num(b)}. ${b.time ? b.time + ' ' : ''}${b.type === 'tmz' ? 'TMZ ' : ''}${b.title || '(bez názvu)'}${inf && inf.inside && b.crew ? ' · ' + b.crew : ''}${b.status === 'shot' ? '  ✓' : ''}${b.status === 'cut' ? '  (zrušená)' : k.includes('new') ? '  (nová)' : k.includes('moved') ? '  (presunutá)' : k.includes('edited') ? '  (zmenená)' : ''}`); }));
    const go = (i) => scenes[i] && setScene(scenes[i].id);
    const prev = el('button', { class: 'sc-nav', title: 'Predchádzajúca scéna (⌥↑)', disabled: idx <= 0 && !!cur, onclick: () => go(cur ? idx - 1 : 0) }, '‹');
    const next = el('button', { class: 'sc-nav', title: 'Ďalšia scéna (⌥↓)', disabled: idx >= scenes.length - 1, onclick: () => go(idx + 1) }, '›');
    const crewSel = el('div', { class: 'sc-crewseg', title: 'Štáb – ku ktorému štábu zapisujete (zápisy dostanú jeho značku). + pridá ďalší štáb' },
      [['', 'Všetky'], ...crewList(rd).map((c) => [c, c])].map(([v, t]) =>
        el('button', { class: LS.get('rdCrew', '') === v ? 'on' : '', style: v ? crewStyle(v) : '', onclick: () => { LS.set('rdCrew', v); crewChanged(); } }, t)),
      el('button', { class: 'crew-add', title: 'Pridať ďalší štáb (A–D)', onclick: addCrew }, '+'),
      // an added crew (not one from the scenario) can be removed again: „−“ shows up while it is selected
      (() => { const c = LS.get('rdCrew', ''); return c && crewExtra().includes(c) && !scenarioCrew(rd, c) ? el('button', { class: 'crew-add crew-del', title: `Odobrať štáb ${c} (zápisy si značku ponechajú)`, onclick: () => removeCrew(c) }, '−') : null; })());
    const hide = el('button', { class: 'sc-nav sp-hide', title: 'Zbaliť panel scény', onclick: () => { LS.set('rdPanelMini', '1'); renderBar(); } }, '«');
    const plus = el('button', { class: 'sc-nav sp-plus', title: 'Nová prázdna scéna – vloží sa za aktuálnu (⌥⌘N)', onclick: newScene }, '+ Scéna');
    const timed = all.some((b) => tmin(b.time) != null);
    // scene by the clock: a small chip (clock icon + shift); the shift / manual switch is in its drop-down menu
    const auto = timed ? el('button', { class: 'sc-nav sp-auto' + (d.rdAuto === false ? '' : ' on'), title: 'Scéna sa prepína sama podľa času v scenári – kliknutím posun začiatku dňa (meškanie / skôr) alebo ručné prepínanie',
      onclick: (ev) => { ev.stopPropagation(); shiftMenu(auto, d); } }) : null;
    if (auto) auto.innerHTML = ico('clock') + `<span class="ico-t">${d.rdAuto === false ? 'ručne' : d.rdShift ? (d.rdShift > 0 ? '+' : '') + d.rdShift + ' min' : 'podľa času'}</span>`;
    bar.append(el('div', { class: 'sp-head' },
      el('div', { class: 'sc-row' }, el('span', { class: 'sc-lab' }, 'SCÉNA'), el('span', { class: 'sc-pos' }, cur ? `${num(cur)} / ${all.length}` : `${all.length} scén`), el('span', { class: 'grow' }), auto, plus, hide),
      crewSel ? el('div', { class: 'sc-row sc-crewrow' }, el('span', { class: 'sc-lab' }, 'ŠTÁB'), crewSel) : null,
      el('div', { class: 'sc-row' }, prev, sel, next)));

    const body = el('div', { class: 'sp-body' });
    if (!cur) {
      body.append(el('div', { class: 'sp-empty' }, scenes.length ? 'Vyberte scénu, ktorú práve nakrúcate.' : 'Tento deň zatiaľ nemá scény – pridajte ich tlačidlom + Scéna.', el('br'), el('br'), 'Nové zápisy TC sa k nej priradia a v exporte scenára budú pri nej ako LOG.'));
      if (scenes.length) body.append(el('button', { class: 'sp-first', onclick: () => go(0) }, `Začať: ${num(scenes[0])}. ${scenes[0].title || ''}`));
    } else {
      const info = map.get(cur.id) || {};
      if (info.inside && info.split) {
        const crews = info.split.crews || [];
        body.append(el('div', { class: 'sp-split-info' }, el('b', {}, 'DELENÝ ŠTÁB'), crews.map((c) => el('span', { class: 'crew' + (c.id === cur.crew ? ' on' : ''), style: crewStyle(c.id) }, `${c.id}: ${c.who}`))));
      }
      const card = el('div', { class: 'sp-card' + (cur.status === 'shot' ? ' shot' : ''), style: info.inside && cur.crew ? crewStyle(cur.crew) : '' });
      card.append(el('div', { class: 'sp-meta' }, cur.time ? el('span', { class: 'sp-time' }, cur.time) : null, cur.type === 'tmz' ? el('span', { class: 'sp-tmz' }, 'TMZ') : null,
        info.inside && cur.crew ? el('span', { class: 'sp-crew' }, 'ŠTÁB ' + cur.crew) : null));
      const tnode = el('div', { class: 'sp-title', title: 'Dvojklik = premenovať scénu' }, cur.title || '(bez názvu)'); tnode.addEventListener('dblclick', () => renameScene(cur, tnode)); card.append(tnode);
      const kinds = chgKinds(cur);
      for (const k of kinds) card.classList.add('chg-' + k);
      if (kinds.length) card.append(el('div', { class: 'sp-badges' }, kinds.map((k) => el('span', { class: 'chg-b chg-' + k }, KIND[k]))));
      if (chgField(cur) && RDM.htmlToText(chgField(cur).text).trim()) card.append(el('div', { class: 'sp-chg' }, el('div', { class: 'sp-cap' }, CHG_LABEL), html(chgField(cur).text)));
      const tech = [cur.location, RDM.techSummary(cur)].filter(Boolean);
      if (tech.length) card.append(el('div', { class: 'sp-tech' }, tech.map((t) => el('span', {}, t))));
      if (cur.type === 'tmz' && cur.tmz && (cur.tmz.source || cur.tmz.dur)) card.append(el('div', { class: 'sp-tech' }, cur.tmz.source ? (/^https?:/i.test(cur.tmz.source) ? el('a', { class: 'sp-src', href: cur.tmz.source, onclick: (e) => { e.preventDefault(); openUrl(cur.tmz.source); } }, 'Otvoriť záznam ↗') : el('span', {}, cur.tmz.source)) : null, cur.tmz.dur ? el('span', {}, cur.tmz.dur) : null));
      if (cur.goal) card.append(el('div', { class: 'sp-goal' }, el('b', {}, 'CIEĽ: '), cur.goal));
      if (RDM.htmlToText(cur.text).trim()) card.append(el('div', { class: 'sp-text' }, html(cur.text)));
      // everything else the scene has (as in the printed scenario): note, props, product placement, own fields
      const sub = (cap, v) => { if (RDM.htmlToText(v || '').trim()) card.append(el('div', { class: 'sp-notes' }, el('div', { class: 'sp-cap' }, cap), html(v))); };
      sub('POZNÁMKA', cur.note); sub('REKVIZITY', cur.props); sub('PP', cur.pp);
      for (const f of cur.fields || []) if (f && f.id !== CHG_ID) sub((f.label || 'POZNÁMKA').toUpperCase(), f.text);
      if (RDM.htmlToText(cur.notes).trim()) card.append(el('div', { class: 'sp-notes' }, el('div', { class: 'sp-cap' }, 'PRODUKČNÉ POZNÁMKY'), html(cur.notes)));
      const photos = (cur.media || []).filter((m) => m.kind === 'photo'), links = (cur.media || []).filter((m) => m.kind === 'link');
      if (photos.length) card.append(el('div', { class: 'sp-photos' }, photos.map((m, i) => {
        const im = el('img', { src: m.thumb || m.url, alt: m.title || '', title: (m.title ? m.title + ' – ' : '') + 'zväčšiť', loading: 'lazy' });
        im.addEventListener('click', () => showPhoto(photos, i));
        return im;
      })));
      if (links.length) card.append(el('div', { class: 'sp-links' }, links.map((m) => el('a', { href: m.url, onclick: (e) => { e.preventDefault(); openUrl(m.url); } }, m.title || m.url))));
      body.append(card);
      const n = entries.filter((e) => e.scene === cur.id).length;
      body.append(el('div', { class: 'sp-actions' },
        el('button', { class: 'sc-shot' + (cur.status === 'shot' ? ' on' : ''), title: 'Označiť scénu ako nakrútenú', onclick: () => { cur.status = cur.status === 'shot' ? '' : 'shot'; touchRundown(cur); renderBar(); } }, cur.status === 'shot' ? '✓ NAKRÚTENÉ' : 'NAKRÚTENÉ'),
        idx < scenes.length - 1 ? el('button', { class: 'sp-next', title: 'Prejsť na ďalšiu scénu', onclick: () => { if (cur.status !== 'shot') { cur.status = 'shot'; touchRundown(cur); } go(idx + 1); } }, 'Nakrútené a ďalej ›') : null,
        cur.fromLogger && !n ? el('button', { class: 'sp-del', title: 'Odstrániť túto scénu pridanú na výrobe', onclick: () => deleteScene(cur) }, 'Zmazať') : null,
        el('span', { class: 'sp-count' }, countText(n))));
      // changes of the scenario on the shoot – marked, nothing of the original is lost
      const box = el('div', { class: 'sp-form-slot' });
      body.append(el('div', { class: 'sp-edit' },
        el('button', { title: 'Presunúť scénu vyššie (zaznačí sa ako PRESUNUTÁ)', onclick: () => moveScene(cur, -1) }, '↑'),
        el('button', { title: 'Presunúť scénu nižšie (zaznačí sa ako PRESUNUTÁ)', onclick: () => moveScene(cur, 1) }, '↓'),
        el('button', { title: 'Zmeniť názov alebo čas (zaznačí sa ako ZMENENÁ, pôvodné ostane v poznámke)', onclick: () => editScene(cur, box) }, 'Zmeniť'),
        el('button', { title: 'Poznámka k zmene scenára', onclick: () => chgNote(cur, box) }, '+ Poznámka k zmene'),
        cur.status === 'cut'
          ? el('button', { class: 'sp-back', title: 'Scéna sa znova nakrúca', onclick: () => { cur.status = ''; addChg(cur, 'back'); renderBar(); render(); } }, 'Obnoviť')
          : el('button', { class: 'sp-cut', title: 'Scéna sa netočí – ostane v scenári sivá', onclick: () => cutScene(cur, box) }, 'Zrušiť scénu')), box);
      body.append(el('div', { class: 'sp-cap' }, 'Z VÝROBY (pôjde do scenára)'));
      const prod = el('textarea', { class: 'sc-prod', rows: 3, placeholder: 'Čo sa reálne stalo, čo chýba, čo dotočiť…', oninput: (e) => { cur.prod = RDM.esc(e.target.value).replace(/\n/g, '<br>'); touchRundown(cur); } });
      prod.value = RDM.htmlToText(cur.prod || '');
      prod.addEventListener('blur', () => setTimeout(renderBar, 0));
      body.append(prod);
      const nx = scenes[idx + 1];
      if (nx) {
        const ninf = map.get(nx.id) || {};
        body.append(el('div', { class: 'sp-upnext', onclick: () => setScene(nx.id) }, el('span', { class: 'sp-cap' }, 'ĎALEJ'),
          el('div', {}, el('b', {}, `${num(nx)}. ${nx.time ? nx.time + ' · ' : ''}${nx.title || ''}`), ninf.inside && nx.crew ? ` · ŠTÁB ${nx.crew}` : '', nx.location ? ` · ${nx.location}` : '')));
      }
    }
    bar.append(body);
    body.scrollTop = cur && cur.id === lastShown ? top : 0;
    lastShown = cur ? cur.id : '';
    applyW();
  }
  let lastShown = '';
  const countText = (n) => n ? `${n} ${n === 1 ? 'zápis' : n < 5 ? 'zápisy' : 'zápisov'}` : 'bez zápisov';
  function updateCount() { const c = bar && bar.querySelector('.sp-count'), d = curDay(); if (c && d) c.textContent = countText(entries.filter((e) => e.scene && e.scene === d.scene).length); }
  // width / height of the panel (drag its edge, like the transcript panel)
  function applyW() {
    if (!bar) return;
    const work = document.querySelector('.work');
    const st = getComputedStyle(work).flexDirection === 'column';
    if (bar.classList.contains('mini')) { bar.style.width = ''; bar.style.height = ''; return; }
    const w = Number(LS.get('rdPanelW', 0)), h = Number(LS.get('rdPanelH', 0));
    if (st) { bar.style.width = ''; bar.style.height = h ? Math.max(120, Math.min(work.clientHeight * 0.7, h)) + 'px' : ''; }
    else { bar.style.height = ''; bar.style.width = w ? Math.max(240, Math.min(window.innerWidth * 0.6, w)) + 'px' : ''; }
  }
  let drag = null;
  bar && bar.addEventListener('mousedown', (e) => {
    if (!e.target.classList.contains('sp-split')) return;
    e.preventDefault();
    const r = bar.getBoundingClientRect(), st = getComputedStyle(document.querySelector('.work')).flexDirection === 'column';
    drag = { st, x: e.clientX, y: e.clientY, w: r.width, h: r.height };
    document.body.classList.add('resizing'); document.body.classList.toggle('rows', st);
  });
  bar && bar.addEventListener('dblclick', (e) => { if (e.target.classList.contains('sp-split')) { LS.set('rdPanelW', 0); LS.set('rdPanelH', 0); applyW(); } });
  window.addEventListener('mousemove', (e) => { if (!drag) return; if (drag.st) LS.set('rdPanelH', drag.h + (e.clientY - drag.y)); else LS.set('rdPanelW', drag.w + (e.clientX - drag.x)); applyW(); });
  window.addEventListener('mouseup', () => { if (drag) { drag = null; document.body.classList.remove('resizing', 'rows'); } });
  window.addEventListener('resize', applyW);
  // ⌥↑ / ⌥↓ = previous / next scene
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const rd = rdDay(); if (!rd) return;
    const scenes = scenesFor(rd), d = curDay(), i = scenes.findIndex((b) => b.id === d.scene);
    const t = scenes[e.key === 'ArrowUp' ? Math.max(0, i - 1) : Math.min(scenes.length - 1, i + 1)];
    if (t) { e.preventDefault(); setScene(t.id); }
  }, true);

  function setScene(id, byClock) {
    const d = curDay(); if (!d) return;
    let autoOff = false;
    if (!byClock && d.rdAuto !== false && (d.scene || '') !== (id || '')) { const rd = rdDay(); if (rd && rd.blocks.some((b) => tmin(b.time) != null)) { d.rdAuto = false; autoOff = true; } }
    d.scene = id || '';
    if (window.LibSync && d.m !== undefined) d.m = Date.now();
    setDirty(true); renderBar(); render();
    const b = sceneById(id);
    if (byClock) status(`⏱ Podľa času: ${b ? `${b.time} ${b.title}` : ''}`);
    else status((b ? `Scéna: ${b.title} – nové zápisy sa priradia k nej.` : 'Zápisy bez scény.') + (autoOff ? ' Prepínanie podľa času je vypnuté (zapnete ho tlačidlom ⏱).' : ''));
  }
  // switching crew A/B must not turn off the time-based scene switching: pick the scene of that crew by the clock (not by hand)
  function crewChanged() {
    const rd = rdDay(), d = curDay();
    if (rd && d && d.rdAuto !== false) {
      autoTick(true);
      const list = scenesFor(rd).filter((b) => b.status !== 'cut');
      if (list.length && !list.some((b) => b.id === d.scene)) setScene(list[0].id, true);
    }
    renderBar();
  }
  // the scene follows the clock: the last scene whose time (shifted by the day's late / early start) has come
  function autoTick(force) {
    const rd = rdDay(), d = curDay(); if (!rd || !d || d.rdAuto === false) return;
    const list = scenesFor(rd).filter((b) => b.status !== 'cut' && tmin(b.time) != null);
    if (!list.length) return;
    const n = new Date(), now = n.getHours() * 60 + n.getMinutes() - (Number(d.rdShift) || 0);
    let pick = null;
    for (const b of list) { const t = tmin(b.time); if (t <= now && (!pick || t >= tmin(pick.time))) pick = b; }
    if (pick && pick.id !== d.scene) setScene(pick.id, true);
  }
  setInterval(() => autoTick(false), 15000);
  // drop-down under the clock chip: late / early start of the whole day, or switching scenes by hand
  function shiftMenu(anchor, d) {
    const old = document.querySelector('.sp-shift-pop'); if (old) { old.remove(); return; }
    const close = () => { pop.remove(); document.removeEventListener('mousedown', out, true); document.removeEventListener('keydown', esc, true); };
    const out = (e) => { if (!pop.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const pick = (v) => { d.rdShift = v; d.rdShiftSet = true; d.rdAuto = true; setDirty(true); close(); renderBar(); autoTick(true); status(`Výrobný deň: ${fmtShift(v)} – scéna sa prepína podľa času.`); };
    const b = (v) => el('button', { class: d.rdAuto !== false && (Number(d.rdShift) || 0) === v ? 'on' : '', onclick: () => pick(v) }, v ? (v > 0 ? '+' : '−') + Math.abs(v) : 'Podľa plánu');
    const own = el('input', { class: 'sp-shift-own', placeholder: 'min', title: 'Vlastný posun v minútach (záporné = skôr), Enter', onkeydown: (e) => { e.stopPropagation(); if (e.key === 'Enter') { const v = parseInt(e.target.value, 10); if (Number.isFinite(v)) pick(v); } } });
    const pop = el('div', { class: 'sp-shift-pop' },
      el('div', { class: 'sp-cap' }, 'ZAČIATOK DŇA'),
      el('div', { class: 'sp-shift-btns' }, b(0)),
      el('div', { class: 'sp-shift-btns' }, [-30, -15, -5].map(b), [5, 15, 30, 60].map(b), own),
      el('div', { class: 'sp-sep' }),
      el('button', { class: 'sp-manual' + (d.rdAuto === false ? ' on' : ''), onclick: () => { d.rdAuto = false; d.rdShiftSet = true; setDirty(true); close(); renderBar(); } }, 'Prepínať scény ručne'));
    document.body.append(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = (r.bottom + 4) + 'px';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    setTimeout(() => { document.addEventListener('mousedown', out, true); document.addEventListener('keydown', esc, true); }, 0);
  }
  // photos of the scene: bigger inside the app (click = fit / actual size, Esc or click outside = close)
  function showPhoto(list, i) {
    const old = document.querySelector('.sp-lightbox'); if (old) old.remove();
    let k = i;
    const img = el('img', { alt: '' });
    const cap = el('div', { class: 'sp-lb-cap' });
    // the photo itself is in thumb (≤ 1400 px); url is a Nextcloud page / the original → own button
    const orig = el('button', { class: 'sp-lb-orig', onclick: (e) => { e.stopPropagation(); const m = list[k]; if (/^https?:/i.test(m.url || '')) openUrl(m.url); } }, 'Originál');
    const show = () => {
      const m = list[k], direct = /^data:image\//.test(m.url || '') || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(m.url || '');
      img.src = m.thumb || (direct ? m.url : ''); img.classList.remove('full');
      if (!img.src && /^https?:/i.test(m.url || '')) { close(); openUrl(m.url); return; }
      orig.style.display = /^https?:/i.test(m.url || '') ? '' : 'none';
      cap.textContent = (m.title || '') + (list.length > 1 ? `  ${k + 1} / ${list.length}` : '');
    };
    const close = () => { box.remove(); document.removeEventListener('keydown', key, true); };
    const key = (e) => { e.stopPropagation(); e.preventDefault(); if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight' && list.length > 1) { k = (k + 1) % list.length; show(); } else if (e.key === 'ArrowLeft' && list.length > 1) { k = (k - 1 + list.length) % list.length; show(); } };
    img.addEventListener('click', (e) => { e.stopPropagation(); img.classList.toggle('full'); });
    const box = el('div', { class: 'sp-lightbox', onclick: close }, img, cap,
      list.length > 1 ? el('button', { class: 'sp-lb-nav l', title: 'Predchádzajúca (←)', onclick: (e) => { e.stopPropagation(); k = (k - 1 + list.length) % list.length; show(); } }, '‹') : null,
      list.length > 1 ? el('button', { class: 'sp-lb-nav r', title: 'Ďalšia (→)', onclick: (e) => { e.stopPropagation(); k = (k + 1) % list.length; show(); } }, '›') : null,
      el('button', { class: 'sp-lb-x', title: 'Zavrieť (Esc)', onclick: close }, '×'), orig);
    document.body.append(box); show(); document.addEventListener('keydown', key, true);
  }
  window.rdAutoTick = autoTick;

  // separator rows in the log where the scene changes
  const origRenderTable = window.renderTable;
  window.renderTable = function (newId) {
    origRenderTable.apply(this, arguments);
    updateCount();
    if (!rdDay() && !(curSeq() && curSeq().rundown)) return;
    // the number cell of every row is the drag handle (drop on a scene divider or on the scene panel)
    document.getElementById('rows').querySelectorAll('tr[data-id] td.c-n').forEach((td) => { td.draggable = true; td.title = 'Presuňte na scénu'; });
    try { if (localStorage.getItem('tcSceneSep') === '0') return; } catch (_) {}      // „Oddeľovače scén“ vypnuté v Stĺpcoch
    const tbody = document.getElementById('rows');
    let last = null;
    for (const e of entries) {
      const sc = e.scene || '';
      if (sc !== last) {
        const row = tbody.querySelector(`tr[data-id="${e.id}"]`);
        const b = sceneById(sc);
        if (row) { const sep = el('tr', { class: 'scene-sep' }, el('td', { colspan: 5 }, b ? `${b.type === 'tmz' ? 'TMZ · ' : ''}${b.title}` : 'BEZ SCÉNY')); sep.dataset.scene = sc; row.before(sep); }
        last = sc;
      }
    }
  };
  // drag & drop: the number cell of a log row moves the entry to a scene – drop it on a scene divider in the log
  // or on the scene panel (= the scene being shot now). Changes entry.scene, the scene count and the saved scenario follow.
  let dragId = null;
  document.addEventListener('dragstart', (ev) => {
    const td = ev.target.closest && ev.target.closest('#rows tr[data-id] td.c-n'); if (!td) return;
    dragId = td.closest('tr').dataset.id;
    ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', dragId);
    td.closest('tr').classList.add('dragging');
  });
  const dropZone = (t) => t && t.closest && t.closest('#rows tr.scene-sep, #scenePanel .sp-head');
  document.addEventListener('dragover', (ev) => {
    if (dragId == null) return;
    const z = dropZone(ev.target); if (!z) return;
    ev.preventDefault(); ev.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.drop-target').forEach((x) => { if (x !== z) x.classList.remove('drop-target'); });
    z.classList.add('drop-target');
  });
  document.addEventListener('dragleave', (ev) => { const z = dropZone(ev.target); if (z && !z.contains(ev.relatedTarget)) z.classList.remove('drop-target'); });
  document.addEventListener('drop', (ev) => {
    if (dragId == null) return;
    const z = dropZone(ev.target); if (!z) return;
    ev.preventDefault();
    let sc;
    if (z.classList.contains('scene-sep')) sc = z.dataset.scene || '';
    else { const d = curDay(); if (!d || !d.scene) { status('Najprv vyberte scénu, do ktorej nakrúcate.'); return; } sc = d.scene; }
    const e = entries.find((x) => x.id === Number(dragId) || String(x.id) === String(dragId));
    dragId = null;
    if (!e || (e.scene || '') === sc) return;
    const was = e.scene ? (sceneById(e.scene) || {}).title : '';
    e.scene = sc || undefined; e.m = Date.now();
    setDirty(true); render(e.id);
    const b = sceneById(sc);
    status(`Zápis presunutý do scény ${b ? b.title : 'bez scény'}` + (was ? ` (z ${was})` : ''));
  });
  document.addEventListener('dragend', () => {
    dragId = null;
    document.querySelectorAll('.dragging,.drop-target').forEach((x) => x.classList.remove('dragging', 'drop-target'));
  });
  const origRenderLibUi = window.renderLibUi;
  window.renderLibUi = function () { origRenderLibUi.apply(this, arguments); renderBar(); watch(); autoTick(false); };
  let watched = '';
  function watch(force) {
    if (!window.api.watchRundown) return;
    const q = curSeq();
    const files = lib && lib.rundownAuto ? lib.sequences.filter((x) => x.rundown && x.rundownFile).map((x) => x.rundownFile) : [q && q.rundown && q.rundownFile || ''].filter(Boolean);
    const key = files.join('|');
    if (window.api.rundownCtx) window.api.rundownCtx({ file: q && q.rundownFile || '' });
    if (key === watched && !force) return;
    watched = key; window.api.watchRundown({ paths: files });
  }
  if (window.api.onRundownChanged) window.api.onRundownChanged(({ path: f, text }) => {
    let changed = 0;
    for (const q of (lib && lib.sequences) || []) {
      if (!q.rundown || q.rundownFile !== f) continue;
      let other; try { other = RDM.normalize(text); } catch (_) { return; }
      if (other.id !== q.rundown.id) continue;
      const before = JSON.stringify(q.rundown);
      // RD.merge takes the newer project as the base and then compares the other one block by block – but when
      // "mine" is the newer one it compares mine with itself (out === mine is never true for a copy), so the file's
      // newer scenes would be ignored. With the file as the base the block-by-block comparison works both ways.
      const mineM = q.rundown.m || 0;
      q.rundown = RDM.merge(Object.assign({}, q.rundown, { m: 0 }), other);
      q.rundown.m = Math.max(mineM, other.m || 0);
      for (const rd of q.rundown.days) { const d = q.days.find((x) => x.rd === rd.id); if (d) { d.label = rd.label; if (rd.date) d.date = rd.date; } else { const nd = newDayObj(q, rd.label, rd.date || todayIso()); nd.rd = rd.id; q.days.push(nd); } }
      if (JSON.stringify(q.rundown) !== before) { changed++; setDirty(true); }
    }
    if (changed) { renderBar(); status('Scenár sa zmenil v Rundown Companion – panel scény je aktualizovaný.'); }
  });

  // ---------- import ----------
  // r = { path, text } when the file came from the Finder / Otvoriť… / drag & drop, otherwise the dialog asks
  async function openRundown(given) {
    if (!lib) { showWelcome(); status('Najprv vytvorte alebo otvorte knižnicu – potom scenár otvorte znova.'); return; }
    const r = given && given.text ? { ok: true, ...given } : await window.api.openRundown();
    if (!r || !r.ok) { if (r && r.error) status('Scenár sa nedá otvoriť: ' + r.error); return; }
    let doc;
    try { doc = RDM.normalize(r.text); } catch (e) { status('Scenár sa nedá otvoriť: ' + e.message); return; }
    stashDay();
    const name = [doc.show, doc.title].filter(Boolean).join(' – ') || 'Scenár';
    let q = lib.sequences.find((x) => x.rundown && x.rundown.id === doc.id);
    if (q) {           // update: keep NAKRÚTENÉ / Z VÝROBY from the logger where the scenario has none
      const old = new Map(); for (const d of q.rundown.days) for (const b of d.blocks) old.set(b.id, b);
      for (const d of doc.days) for (const b of d.blocks) { const o = old.get(b.id); if (o) { if (!b.status && o.status) b.status = o.status; if (!b.prod && o.prod) b.prod = o.prod; } }
    } else {
      const cur = curSeq();
      const empty = cur && cur.days.every((d) => !(d.entries || []).length) && !cur.rundown;
      let attach = false;
      if (cur && !empty && given && given.attach) attach = true;       // offered automatically for this sequence
      else if (cur && !empty && !(given && given.fresh)) {                     // a sequence is open: add the scenario to it, or a new sequence?
        const a = await window.api.confirm({ message: `Natiahnuť scenár „${doc.title || name}“`,
          detail: `Otvorená je sekvencia „${cur.name}“. Pripojiť scenár k nej (dni sa spárujú podľa názvu, zápisy ostanú), alebo vytvoriť novú sekvenciu?`,
          buttons: ['Pripojiť k otvorenej', 'Nová sekvencia', 'Zrušiť'] });
        if (a === 2 || a == null) return;
        attach = a === 0;
      }
      if (attach) q = cur;
      else {
        q = empty ? cur : { id: rid(), name, created: new Date().toISOString(), days: [] };
        if (!empty) lib.sequences.push(q);
        q.name = name;
        if (empty) q.days = [];
      }
    }
    q.rundown = doc; q.rundownFile = r.path; watched = ''; 
    for (const rd of doc.days) {
      let d = q.days.find((x) => x.rd === rd.id) || q.days.find((x) => fold(x.label) === fold(rd.label));
      if (!d) { d = newDayObj(q, rd.label, rd.date || todayIso()); q.days.push(d); }
      d.rd = rd.id; d.label = rd.label; if (rd.date) d.date = rd.date;
    }
    if (!q.days.length) q.days.push(newDayObj(q));
    const today = todayIso();
    const day = q.days.find((d) => d.date === today) || q.days[0];
    loadDayIntoView(q.id, day.id);
    setDirty(true);
    const n = doc.days.reduce((a, d) => a + d.blocks.filter(isScene).length, 0);
    status(`Natiahnutý scenár „${doc.title}“: ${doc.days.length} dní, ${n} scén. Vyberte scénu nad logom.`);
  }

  // ---------- export with logs ----------
  // the scenario with the log of this sequence: block.log / prod / status; pdf = also logs without a scene
  function buildDoc(q, forPdf) {
    stashDay();
    const doc = JSON.parse(JSON.stringify(q.rundown));
    const logs = new Map(), loose = new Map();
    // KLAPKA blocks are made from the log every time (a deleted / changed slate follows) – drop older copies from the file
    for (const d of doc.days) d.blocks = d.blocks.filter((b) => !isOurSlate(b));
    const known = new Set(); for (const d of doc.days) for (const b of d.blocks) known.add(b.id);
    const slates = [];
    for (const d of q.days) {
      let last = '';     // a slate without a scene (older versions, phone) goes after the scene of the entry before it
      for (const e of d.entries || []) {
      if (e.scene && known.has(e.scene)) last = e.scene;
      if (SLATE_RE.test(String(e.label || '').trim())) {
        const sc = e.scene && known.has(e.scene) ? e.scene : last;
        if (sc || d.rd) slates.push({ e, scene: sc, day: d.rd });
        continue;
      }
      const it = { tc: e.tc, label: e.label || '', note: e.note || '', by: e.by || '', day: d.label, ...(e.flag ? { flag: true } : {}), ...(e.crew ? { crew: e.crew } : {}) };
      if (e.scene && known.has(e.scene)) { if (!logs.has(e.scene)) logs.set(e.scene, []); logs.get(e.scene).push(it); }
      else if (d.rd) { if (!loose.has(d.rd)) loose.set(d.rd, []); loose.get(d.rd).push(it); }
      }
    }
    const t = Date.now();
    let n = 0;
    for (const d of doc.days) for (const b of d.blocks) {
      const l = logs.get(b.id) || [];
      if (JSON.stringify(l) !== JSON.stringify(b.log || [])) { b.log = l; b.m = t; }
      n += l.length;
    }
    // each slate right after its scene (and the slates before it), without a scene at the end of its shoot day
    const after = new Map(), sl = [];
    for (const { e, scene, day } of slates) {
      const d = scene ? doc.days.find((x) => x.blocks.some((b) => b.id === scene)) : doc.days.find((x) => x.id === day);
      if (!d) continue;
      const b = slateBlock(q, e);
      const k = scene ? after.get(scene) || scene : '';
      let i = k ? d.blocks.findIndex((x) => x.id === k) : -1;
      i = i >= 0 ? i + 1 : d.blocks.length;
      d.blocks.splice(i, 0, b); if (scene) after.set(scene, b.id);
      sl.push({ day: d.id, after: i > 0 ? d.blocks[i - 1].id : '', block: b });
    }
    if (forPdf) for (const d of doc.days) {
      const l = loose.get(d.id); if (!l || !l.length) continue;
      const b = RDM.newBlock('scene'); b.title = 'ZÁPISY BEZ SCÉNY'; b.log = l; d.blocks.push(b); n += l.length;
    }
    doc.m = t;
    doc.logger = { library: lib.name, sequence: q.name, fps: String(lib.fps || '25'), exported: new Date(t).toISOString() };
    return { doc, n, slates: sl };
  }
  // KLAPKA from the log → a yellow KLAPKA block of Rundown Companion (type slate); src = sequence:entry, so only this
  // sequence's slates are replaced in the file
  const SLATE_RE = /^(KLAPKA|SLATE)$/i;
  const isOurSlate = (b) => !!(b && b.type === 'slate' && b.fromLogger && /^tcl-sl-/.test(b.id || ''));
  const escH = (t) => String(t || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  function slateBlock(q, e) {
    const b = RDM.newBlock('slate');
    const note = String(e.note || '').trim().toUpperCase();
    return Object.assign(b, { id: 'tcl-sl-' + (e.uid || e.id), title: 'KLAPKA', tc: e.tc || '', text: note ? '<p>' + escH(note) + '</p>' : '',
      fromLogger: true, src: (q.id + ':' + (e.uid || e.id)).slice(0, 64), m: 0 });
  }
  // only what the logger adds or changes (the file keeps everything else): log, Z VÝROBY, NAKRÚTENÉ / ZRUŠENÁ,
  // the „ZMENA NA VÝROBE“ field, title / time of a changed scene, the order of moved scenes and new scenes
  function makePatch(q) {
    const { doc, n, slates } = buildDoc(q, false);
    const patch = { id: doc.id, blocks: {}, newBlocks: [], order: {}, slates: { seq: q.id, list: slates } };
    for (const d of doc.days) {
      let prev = '', moved = false;
      for (const b of d.blocks) {
        if (isOurSlate(b)) continue;
        patch.blocks[b.id] = { log: b.log || [], prod: b.prod || '', status: b.status || '', m: b.m || 0, title: b.title || '', time: b.time || '',
          chg: chgField(b) || null, fromLogger: !!b.fromLogger };
        if (b.fromLogger) { const { blocks: _b, ...dayObj } = d; patch.newBlocks.push({ day: d.id, after: prev, block: b, dayObj }); }
        if (chgKinds(b).includes('moved')) moved = true;
        prev = b.id;
      }
      if (moved) patch.order[d.id] = d.blocks.filter((b) => !isOurSlate(b)).map((b) => b.id);
    }
    return { doc, n, patch };
  }
  // ---------- library linked with the scenarios: the log goes into the .rundown by itself, changes come back ----------
  let autoT = null;
  const origSetDirty = window.setDirty;
  window.setDirty = function (v) {
    origSetDirty.apply(this, arguments);
    if (v && lib && lib.rundownAuto) { clearTimeout(autoT); autoT = setTimeout(autoSaveAll, 2500); }
  };
  async function autoSaveAll() {
    if (!lib || !lib.rundownAuto) return;
    for (const q of lib.sequences) {
      if (!q.rundown || !q.rundownFile) continue;
      const { patch } = makePatch(q);
      const r = await window.api.patchRundown({ path: q.rundownFile, patch });
      if (r && !r.ok) status(`Scenár „${q.rundown.title || q.name}“ sa nepodarilo zapísať: ${r.error}`);
    }
  }
  window.rdAutoSave = autoSaveAll;

  // ---------- scenario browser (all .rundown in the folder of the linked library) ----------
  // Prehliadač projektov: libraries (shows) → scenarios of the shared folder RUNDOWN APPS (iCloud) / any folder
  async function browse() {
    if (!lib) { showWelcome(); return; }
    if (!lib.rundownDir) lib.rundownDir = await window.api.rundownDefaultDir();
    const back = el('div', { class: 'modal rd-browser' });
    const box = el('div', { class: 'modal-box rd-box' });
    back.append(box); document.body.append(back);
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey, true); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('keydown', onKey, true);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    let curLib = LS.get('rdBrLib', ''), showArc = LS.get('rdBrArc', '') === '1', q0 = '';
    const draw = async () => {
      const res = await window.api.listRundowns({ dir: lib.rundownDir });
      const linked = new Map(); for (const q of lib.sequences) if (q.rundown) linked.set(q.rundown.id, q);
      if (curLib && !res.libs.some((l) => l.name === curLib)) curLib = '';
      const list = el('div', { class: 'rd-list' });
      const fmt = (t) => new Date(t).toLocaleString('sk-SK', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
      const openIt = async (it) => { const r = await window.api.readRundown(it.path); if (r && r.ok) { close(); await openRundown(r); if (lib.rundownAuto) watch(true); } else status('Scenár sa nedá otvoriť: ' + ((r && r.error) || '')); };
      const rows = res.items.map((it) => {
        const q = linked.get(it.id);
        const row = el('button', { class: 'rd-row' + (q ? ' linked' : '') + (it.archived ? ' arc' : ''), onclick: () => openIt(it) },
          el('div', { class: 'rd-t' }, [it.ep, it.title].filter(Boolean).join('  ')),
          el('div', { class: 'rd-s' }, [`${it.days.join(' · ') || 'bez dní'}`, `${it.scenes} scén`, it.logs ? 'má logy' : '', fmt(it.mtime)].filter(Boolean).join(' · ')),
          el('div', { class: 'rd-badges' }, it.archived ? el('span', { class: 'rd-badge arc' }, 'archív') : null, q ? el('span', { class: 'rd-badge' }, `sekvencia ${q.name}`) : null));
        row.dataset.k = (it.show + ' ' + it.title + ' ' + it.rel + ' ' + it.ep).toLowerCase(); row.dataset.l = it.lib; row.dataset.a = it.archived ? '1' : '';
        return row;
      });
      const filter = () => {
        const t = q0.toLowerCase().trim(); let n = 0;
        rows.forEach((r) => { const ok = (!curLib || r.dataset.l === curLib) && (showArc || !r.dataset.a) && (!t || r.dataset.k.includes(t)); r.style.display = ok ? '' : 'none'; if (ok) n++; });
        empty.style.display = n ? 'none' : '';
      };
      const empty = el('div', { class: 'rd-empty' }, res.items.length ? 'Nič nezodpovedá výberu.' : 'V priečinku zatiaľ nie sú žiadne scenáre (.rundown).');
      list.append(...rows, empty);
      const chip = (name, color, n, on, fn) => el('button', { class: 'rd-chip' + (on ? ' on' : ''), onclick: fn }, color ? el('i', { style: 'background:' + color }) : null, name, el('small', {}, String(n)));
      const chips = el('div', { class: 'rd-chips' }, chip('Všetky', '', res.items.filter((x) => showArc || !x.archived).length, !curLib, () => { curLib = ''; LS.set('rdBrLib', ''); draw(); }),
        res.libs.map((l) => chip(l.name, l.color, l.count, curLib === l.name, () => { curLib = l.name; LS.set('rdBrLib', l.name); draw(); })));
      const search = el('input', { class: 'rd-search', placeholder: 'Hľadať scenár…', value: q0, oninput: (e) => { q0 = e.target.value; filter(); } });
      const arcB = el('label', { class: 'rd-arcsw' }, el('input', { type: 'checkbox', checked: showArc, onchange: (e) => { showArc = e.target.checked; LS.set('rdBrArc', showArc ? '1' : ''); draw(); } }), 'Archív');
      const auto = el('input', { type: 'checkbox', checked: !!lib.rundownAuto, onchange: (e) => { lib.rundownAuto = e.target.checked; setDirty(true); watch(true); if (lib.rundownAuto) autoSaveAll(); } });
      box.innerHTML = '';
      box.append(el('h3', {}, 'Prehliadač projektov'),
        el('div', { class: 'rd-dir' }, el('span', {}, res.icloud ? 'iCloud: ' : 'Priečinok: '), el('b', {}, res.dir.replace(/^.*\/Library\/Mobile Documents\/com~apple~CloudDocs\//, '')),
          el('button', { class: 'small', title: 'Vybrať iný priečinok projektov', onclick: async () => { const d = await window.api.pickRundownDir({ dir: lib.rundownDir }); if (d) { lib.rundownDir = d; setDirty(true); draw(); } } }, 'Zmeniť…')),
        chips, el('div', { class: 'rd-bar' }, search, arcB), list,
        el('label', { class: 'set-check rd-auto', title: 'Logy, NAKRÚTENÉ, klapky a zmeny scén sa priebežne zapisujú do scenárov a úpravy z Rundown Companion sa hneď načítajú' }, auto, el('span', {}, 'Prepojiť knižnicu so scenármi automaticky')),
        el('div', { class: 'modal-btns' }, el('button', { onclick: async () => { close(); await openRundown(); } }, 'Importovať iný scenár…'), el('button', { class: 'primary', onclick: close }, 'Hotovo')));
      filter(); search.focus();
    };
    await draw();
  }
  window.rdBrowse = browse;

  // a sequence without a scenario: one is made from the log – a day per shoot day with the block ZÁPISY Z VÝROBY
  // (its log) and the slates as KLAPKA blocks; ids come from the sequence, so the next export updates the same file
  function logOnlySeq(q) {
    stashDay();
    const p = RDM.newProject();
    p.id = 'tcl-' + q.id; p.title = (q.name || 'Log').toUpperCase(); p.show = lib && lib.name ? lib.name : ''; p.days = [];
    const days = q.days.map((d) => {
      const rd = RDM.newDay(d.label || 'DEŇ'); rd.id = 'tcl-d-' + d.id; rd.date = d.date || '';
      const b = RDM.newBlock('scene'); b.id = 'tcl-log-' + d.id; b.title = 'ZÁPISY Z VÝROBY'; rd.blocks = [b];
      p.days.push(rd);
      return Object.assign({}, d, { rd: rd.id, entries: (d.entries || []).map((e) => Object.assign({}, e, { scene: b.id })) });
    });
    return Object.assign({}, q, { rundown: p, days });
  }
  async function saveRundown() {
    const real = curSeq();
    if (!real) return;
    const q = real.rundown ? real : logOnlySeq(real);
    const { doc, n, patch } = makePatch(q);
    if (!real.rundown) {   // no scenario: a new file next to the library, nothing is linked
      const r = await window.api.saveRundown({ text: JSON.stringify(doc, null, 1), patch, name: RDM.fileBase(doc).replace(/_\d{8}_\d{4}$/, '') + '.rundown' });
      if (r && r.ok) status(`Log (${n} zápisov) uložený ako scenár .rundown – otvoríte ho v Rundown Companion.`);
      else if (r && r.error) status('Uloženie zlyhalo: ' + r.error);
      return;
    }
    const r = await window.api.saveRundown({ text: JSON.stringify(doc, null, 1), patch, defaultPath: q.rundownFile, name: RDM.fileBase(doc).replace(/_\d{8}_\d{4}$/, '') + '.rundown' });
    if (r && r.ok) { q.rundownFile = r.path; watched = ''; watch(); setDirty(true); status(`Scenár s ${n} zápismi uložený – otvorí ho aj Rundown Companion.`); }
    else if (r && r.error) status('Uloženie zlyhalo: ' + r.error);
  }
  // PDF in parts (title block, every day, props) – each page gets the footer „scenár · deň“; merged in main.js
  function pdfParts(doc) {
    const base = [doc.show, doc.title].filter(Boolean).join(' · ') || 'Scenár';
    const parts = [{ html: window.RDPrint.html(doc, { logs: true, part: 'head' }), footer: base }];
    for (const d of doc.days) if (d.blocks.length) parts.push({ html: window.RDPrint.html(doc, { logs: true, part: 'day:' + d.id }), footer: base + ' · ' + [d.label, d.title].filter(Boolean).join(' – ') });
    if (RDM.propsList(doc).length) parts.push({ html: window.RDPrint.html(doc, { logs: true, part: 'props' }), footer: base + ' · REKVIZITY' });
    return parts;
  }
  // archív Rundown Companion: kópia scenára s logmi + PDF v <knižnica>/ARCHIVE/<scenár>/ (pôvodný súbor ostáva)
  async function archiveRundown() {
    const real = curSeq(); if (!real) return;
    const q = real.rundown ? real : logOnlySeq(real);
    const { doc, n } = makePatch(q);
    const name = RDM.fileBase(doc).replace(/_\d{8}_\d{4}$/, '');
    status('Ukladám do archívu Rundown Companion…'); window.stProgress('pdf', 'Archivujem…', null);
    let html = '';
    let parts = [];
    try { if (window.RDPrint) { const pd = buildDoc(q, true).doc; html = window.RDPrint.html(pd, { logs: true }); parts = pdfParts(pd); } } catch (_) {}
    const r = await window.api.rundownArchive({ text: JSON.stringify(doc, null, 1), html, name, parts, show: doc.show || '', watermark: doc.watermark || '' }).finally(() => window.stProgress('pdf', null, -1));
    if (r && r.ok) status(`Archivované (${n} zápisov): ${r.path}`);
    else status('Archivácia zlyhala: ' + ((r && r.error) || 'neznáma chyba'));
  }
  async function exportPdf() {
    const real = curSeq(); if (!real) return;
    const q = real.rundown ? real : logOnlySeq(real);
    if (!window.RDPrint) { status('Tlač scenára sa nenačítala.'); return; }
    const { doc, n } = buildDoc(q, true);
    status('Pripravujem PDF scenára s logmi…'); window.stProgress('pdf', 'Pripravujem PDF…', null);
    const dir = q.rundownFile ? q.rundownFile.replace(/[\/\\][^\/\\]*$/, '') : '';
    const r = await window.api.rundownPdf({ html: window.RDPrint.html(doc, { logs: true }), parts: pdfParts(doc), name: RDM.fileBase(doc) + '.pdf', watermark: doc.watermark || '', dir }).finally(() => window.stProgress('pdf', null, -1));
    if (r && r.ok) status(`PDF scenára s logmi uložené (${n} zápisov).`);
    else if (r && r.error) status('PDF zlyhalo: ' + r.error);
    else status('Export zrušený.');
  }

  // PDF preview (same output as the export, but returned as bytes for the preview window)
  async function pdfPreview() {
    const real = curSeq(); if (!real || !window.RDPrint) return null;
    const q = real.rundown ? real : logOnlySeq(real);
    const { doc, n } = buildDoc(q, true);
    const r = await window.api.rundownPdfBytes({ html: window.RDPrint.html(doc, { logs: true }), parts: pdfParts(doc), watermark: doc.watermark || '' });
    return r && r.ok ? { bytes: r.bytes, n } : { error: (r && r.error) || 'PDF sa nepodarilo vytvoriť.' };
  }

  // ---------- new (empty) scene right during the shoot ----------
  function ensureRd() {
    const q = curSeq(), d = curDay(); if (!q || !d) return null;
    if (!q.rundown) { const p = RDM.newProject(); p.title = q.name || 'Scenár'; p.days = []; q.rundown = p; }
    let rd = rdDay();
    if (!rd) { rd = RDM.newDay(d.label || 'DEŇ'); rd.date = d.date || ''; rd.blocks = []; q.rundown.days.push(rd); d.rd = rd.id; }
    return rd;
  }
  function newScene() {
    if (!lib) { showWelcome(); return; }
    if (!curDay()) return;
    LS.set('rdPanelMini', '');
    const had = !!rdDay();
    if (!had) { ensureRd(); touchRundown(); }
    renderBar();
    const head = bar.querySelector('.sp-head'); if (!head) return;
    const old = bar.querySelector('.sp-new'); if (old) { old.querySelector('input').focus(); return; }
    const pad = (x) => String(x).padStart(2, '0'), now = new Date();
    const inp = el('input', { class: 'sp-new-in', placeholder: 'Názov scény – napr. NEČAKANÁ HÁDKA V KUCHYNI' });
    const time = el('input', { class: 'sp-new-time', value: `${pad(now.getHours())}:${pad(now.getMinutes())}`, title: 'Čas scény' });
    const close = () => { form.remove(); if (!had && !rdDay().blocks.length) { const q = curSeq(); q.rundown.days = q.rundown.days.filter((x) => x.blocks.length); if (!q.rundown.days.length) { delete q.rundown; delete curDay().rd; } setDirty(true); } renderBar(); };
    const ok = () => {
      const title = inp.value.trim().toUpperCase(); if (!title) { inp.focus(); return; }
      const rd = ensureRd(), d = curDay();
      const b = RDM.newBlock('scene'); b.title = title; b.time = time.value.trim(); b.fromLogger = true;
      addChg(b, 'new', 'pridaná na výrobe v TC Loggeri');
      const i = rd.blocks.findIndex((x) => x.id === d.scene);
      const cur = i >= 0 ? rd.blocks[i] : null, info = cur ? RDM.crewMap(rd).get(cur.id) : null;
      if (cur && info && info.inside && cur.crew) b.crew = cur.crew;
      rd.blocks.splice(i >= 0 ? i + 1 : rd.blocks.length, 0, b);
      touchRundown(b); form.remove(); setScene(b.id);
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ok(); } if (e.key === 'Escape') { e.preventDefault(); close(); } e.stopPropagation(); });
    time.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); e.stopPropagation(); });
    const form = el('div', { class: 'sp-new' }, el('div', { class: 'sp-cap' }, 'NOVÁ SCÉNA (vloží sa za aktuálnu)'), el('div', { class: 'sc-row' }, time, inp),
      el('div', { class: 'sc-row' }, el('button', { class: 'primary', onclick: ok }, 'Pridať a točiť'), el('button', { onclick: close }, 'Zrušiť')));
    head.after(form); inp.focus();
  }
  // small form inside the scene panel (no system dialogs)
  function inlineForm(slot, title, fields, okText, onOk) {
    slot.innerHTML = '';
    const ins = fields.map((f) => el('input', { class: 'sp-f-in' + (f.short ? ' short' : ''), placeholder: f.ph || '', value: f.value || '' }));
    const close = () => { slot.innerHTML = ''; };
    const ok = () => { const vals = ins.map((i) => i.value.trim()); close(); onOk(vals); };
    ins.forEach((i) => i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); ok(); } if (e.key === 'Escape') close(); }));
    slot.append(el('div', { class: 'sp-new' }, el('div', { class: 'sp-cap' }, title), el('div', { class: 'sc-row' }, ins),
      el('div', { class: 'sc-row' }, el('button', { class: 'primary', onclick: ok }, okText), el('button', { onclick: close }, 'Zrušiť'))));
    ins[0].focus(); ins[0].select();
  }
  function moveScene(b, dir) {
    const rd = rdDay(); if (!rd) return;
    const i = rd.blocks.indexOf(b), j = i + dir;
    if (i < 0 || j < 0 || j >= rd.blocks.length) return;
    if (!chgKinds(b).includes('moved') && !b.fromLogger) {      // the original place is written once
      const before = rd.blocks.slice(0, i).filter(isScene).pop();
      addChg(b, 'moved', `pôvodne ${before ? `za scénou „${before.title}“` : 'na začiatku dňa'}${b.time ? `, čas ${b.time}` : ''}`);
    }
    rd.blocks.splice(i, 1); rd.blocks.splice(j, 0, b);
    touchRundown(b); renderBar(); render();
  }
  function editScene(b, slot) {
    inlineForm(slot, 'ZMENIŤ SCÉNU (pôvodné ostane v poznámke)', [{ value: b.time || '', ph: 'čas', short: true }, { value: b.title || '', ph: 'názov' }, { ph: 'prečo (nepovinné)' }], 'Uložiť', ([t, title, why]) => {
      const was = [b.time, b.title].filter(Boolean).join(' ');
      if (t === (b.time || '') && title.toUpperCase() === (b.title || '').toUpperCase() && !why) return;
      if (!b.fromLogger) addChg(b, 'edited', `pôvodne: ${was}${why ? '. ' + why : ''}`);
      else if (why) addChg(b, 'note', why);
      b.time = t; if (title) b.title = title.toUpperCase();
      touchRundown(b); renderBar(); render();
    });
  }
  function chgNote(b, slot) {
    inlineForm(slot, 'POZNÁMKA K ZMENE SCENÁRA', [{ ph: 'napr. presunuté kvôli počasiu' }], 'Pridať', ([t]) => { if (t) { addChg(b, 'note', t); renderBar(); } });
  }
  function cutScene(b, slot) {
    inlineForm(slot, 'ZRUŠIŤ SCÉNU – ostane v scenári sivá', [{ ph: 'prečo (nepovinné)' }], 'Zrušiť scénu', ([why]) => {
      b.status = 'cut'; addChg(b, 'cut', why);
      const d = curDay(), rd = rdDay();
      if (d && d.scene === b.id && rd) { const sc = scenesFor(rd).filter((x) => x.status !== 'cut'); const nx = sc.find((x) => rd.blocks.indexOf(x) > rd.blocks.indexOf(b)); d.scene = nx ? nx.id : d.scene; }
      renderBar(); render(); status(`Scéna „${b.title}“ je zrušená – v scenári ostane sivá s poznámkou.`);
    });
  }
  function renameScene(b, node) {
    node.contentEditable = 'true'; node.classList.add('editing'); node.focus();
    document.getSelection().selectAllChildren(node);
    const done = (save) => { node.contentEditable = 'false'; node.classList.remove('editing'); const t = node.textContent.trim(); if (save && t && t !== b.title) { if (!b.fromLogger) addChg(b, 'edited', `pôvodne: ${[b.time, b.title].filter(Boolean).join(' ')}`); b.title = t; touchRundown(b); } renderBar(); render(); };
    node.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); done(true); } if (e.key === 'Escape') { e.preventDefault(); done(false); } });
    node.addEventListener('blur', () => done(true), { once: true });
  }
  function deleteScene(b) {
    const rd = rdDay(); if (!rd) return;
    if (entries.some((e) => e.scene === b.id)) { status('Scéna má zápisy – najprv ich presuňte alebo vymažte.'); return; }
    rd.blocks = rd.blocks.filter((x) => x.id !== b.id); touchRundown();
    const d = curDay(); d.scene = ''; renderBar(); render(); status(`Scéna „${b.title}“ odstránená.`);
  }

  // ---------- picker in the title: Rundown Companion libraries → scenarios (replaces library / sequence / day) ----------
  // Switch it off in Settings › Scenáre to log without a scenario (the classic library / sequence / day menu is used then).
  window.rdLinkOn = () => LS.get('rdLinkOff', '') !== '1';
  let pickEl = null, pickQ = '';
  const pickClose = () => { if (pickEl) pickEl.classList.add('hidden'); };
  async function pickDraw() {
    if (!pickEl || !lib) return;
    if (!lib.rundownDir) lib.rundownDir = await window.api.rundownDefaultDir();
    let res = { items: [], libs: [] };
    try { res = await window.api.listRundowns({ dir: lib.rundownDir }); } catch (_) {}
    const q = curSeq();
    const linked = new Map(); for (const x of lib.sequences) if (x.rundown) linked.set(x.rundown.id, x);
    const items = res.items.filter((it) => !it.archived && (!it.kind || it.kind === 'scen'));
    const names = [...new Set(items.map((it) => it.lib))].sort((a, b) => a.localeCompare(b, 'sk'));
    let cl = LS.get('rdPickLib', '');
    if (!names.includes(cl)) cl = names.includes(lib.name) ? lib.name : (q && q.rundown && q.rundown.show && names.includes(q.rundown.show) ? q.rundown.show : (names[0] || ''));
    const col = Object.fromEntries((res.libs || []).map((l) => [l.name, l.color || '']));
    const chip = (t, on, fn, n, color) => el('button', { class: 'rd-chip' + (on ? ' on' : ''), onclick: fn }, color ? el('i', { style: 'background:' + color }) : null, t, n != null ? el('small', {}, String(n)) : null);
    const goDay = (d) => { pickClose(); switchDay(q.id, d.id); };
    const parts = [el('div', { class: 'rp-h' }, 'Nový log – knižnica a scenár')];
    const meta = Object.fromEntries((res.libs || []).map((l) => [l.name, l]));
    if (names.length) {
      const m = meta[cl] || {};
      const lic = el('span', { class: 'rp-libic' }); lic.innerHTML = window.ico ? window.ico('library') : '';
      const pill = el('button', { class: 'rp-pill', onclick: (e) => {
        e.stopPropagation();
        document.querySelectorAll('#libMenu').forEach((x) => x.remove());
        const menu = el('div', { id: 'libMenu', class: 'libmenu' }, names.map((n) => el('button', { class: n === cl ? 'on' : '', onclick: () => { menu.remove(); LS.set('rdPickLib', n); pickDraw(); } },
          meta[n] && meta[n].logo ? el('img', { src: meta[n].logo, alt: '' }) : el('i', { style: 'background:' + ((meta[n] && meta[n].color) || '#8b8cf8') }), n, el('small', {}, String(items.filter((it) => it.lib === n).length)))));
        const r = pill.getBoundingClientRect(); menu.style.left = r.left + 'px'; menu.style.top = (r.bottom + 4) + 'px'; document.body.append(menu);
        setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
      } }, m.logo ? el('img', { src: m.logo, alt: '' }) : el('i', { style: 'background:' + (m.color || '#8b8cf8') }), el('b', {}, cl), el('em', {}, '↓'));
      parts.push(el('div', { class: 'rp-libbar' }, lic, pill));
    }
    const list = el('div', { class: 'rd-list rp-list' });
    list.append(el('button', { class: 'rd-row rp-card rp-none', onclick: () => { pickClose(); newSequence(); } }, el('div', { class: 'rp-l1' }, el('b', { class: 'rp-title' }, '＋ Nový log – bez scenára')), el('div', { class: 'rp-l2', style: 'padding-left:0' }, 'Zadáte názov relácie a počet dní / blokov')));
    const t = pickQ.toLowerCase().trim();
    const shown = items.filter((it) => (!cl || it.lib === cl) && (!t || (it.show + ' ' + it.title + ' ' + it.ep).toLowerCase().includes(t)));
    for (const it of shown) {
      const ex = linked.get(it.id), cur = ex && q && ex.id === q.id;
      const ic = el('span', { class: 'rp-ic' }); ic.innerHTML = window.ico ? window.ico('film') : '';
      const dt = it.mtime ? new Date(it.mtime).toLocaleDateString('sk-SK', { day: 'numeric', month: 'numeric', year: 'numeric' }).replace(/\s/g, ' ') : '';
      const meta = [it.days.length ? `${it.days.length} ${it.days.length === 1 ? 'deň' : it.days.length < 5 ? 'dni' : 'dní'}` : '', `${it.scenes} scén`, dt].filter(Boolean).join(' · ');
      const card = el('button', { class: 'rd-row rp-card' + (ex ? ' linked' : '') + (cur ? ' cur' : '') + (it.work ? ' work' : ''), onclick: () => pickScenario(it, ex) },
        el('div', { class: 'rp-l1' }, ic, el('b', { class: 'rp-title' }, it.title), it.ep ? el('span', { class: 'rp-ep' }, it.ep) : null, el('span', { class: 'rp-sp' }),
          it.logs ? el('span', { class: 'rp-chip log' }, 'LOG') : null, it.work || it.final ? el('span', { class: 'rp-chip' + (it.work ? ' on' : '') }, it.final ? 'FINAL' : 'WORK') : null),
        el('div', { class: 'rp-l2' }, meta));
      // dni sú pod každým scenárom; štítok LOG iba pri dni, ktorý má zápisy
      const dayRow = (on, label, n, fn) => el('button', { class: 'rp-log' + (on ? ' on' : ''), onclick: fn },
        el('span', { class: 'rp-chip log' + (n ? '' : ' none') }, 'LOG'), label, el('span', { class: 'rp-sp' }), n ? `${n} zápisov` : '');
      const days = ex ? ex.days.map((d) => dayRow(cur && d.id === curDayId, `${d.label}${d.date ? ' · ' + fmtDate(d.date) : ''}`, (d.entries || []).length, () => { pickClose(); switchDay(ex.id, d.id); }))
        : it.days.map((label, i) => dayRow(false, label || `DEŇ ${i + 1}`, (it.dayLogs || [])[i] || 0, () => pickScenario(it, null, (it.dayIds || [])[i])));
      list.append(el('div', { class: 'rp-wrap' }, card, ...days));
    }
    if (!shown.length) list.append(el('div', { class: 'rd-empty' }, items.length ? 'Nič nezodpovedá výberu.' : 'V priečinku zatiaľ nie sú žiadne scenáre. Priečinok zmeníte v Nastaveniach › Scenáre.'));
    const search = el('input', { class: 'rd-search', placeholder: 'Hľadať scenár…', value: pickQ, oninput: (e) => { pickQ = e.target.value; const pos = e.target.selectionStart; pickDraw().then(() => { const i = pickEl.querySelector('.rd-search'); if (i) { i.focus(); i.setSelectionRange(pos, pos); } }); } });
    parts.push(search, list, el('div', { class: 'rp-foot' },
      el('button', { class: 'small', title: 'Všetky scenáre vrátane archívu', onclick: () => { pickClose(); browse(); } }, 'Archív…')));
    pickEl.replaceChildren(...parts.filter(Boolean));
  }
  async function pickScenario(it, ex, dayId) {
    pickClose();
    if (ex) { const today = todayIso(); const d = ex.days.find((x) => x.date === today) || ex.days[ex.days.length - 1]; switchDay(ex.id, d.id); return; }
    const r = await window.api.readRundown(it.path);
    if (r && r.ok) {
      await openRundown({ ...r, fresh: true }); if (lib.rundownAuto) watch(true);
      const q = curSeq(), d = dayId && q && q.days.find((x) => x.rd === dayId); if (d && d.id !== curDayId) switchDay(q.id, d.id);      // klik na konkrétny deň
    } else status('Scenár sa nedá otvoriť: ' + ((r && r.error) || ''));
  }
  window.rdPickerHide = pickClose;
  window.rdPickerToggle = () => {
    if (!lib) { showWelcome(); return; }
    if (!pickEl) {
      pickEl = el('div', { id: 'rdPick', class: 'projpop rdpick hidden' });
      document.querySelector('.project').appendChild(pickEl);
      document.addEventListener('click', (e) => { if (!e.target.closest('#rdPick, #titleBtn, #btnNewLog, #libSw, #libMenu')) pickClose(); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') pickClose(); });
    }
    const open = pickEl.classList.contains('hidden');
    pickEl.classList.toggle('hidden', !open);
    if (open) { pickQ = ''; pickDraw(); }
  };

  // ---------- header like in Rundown Companion: library switcher (logo + name ▾) and ‹ › between scenarios ----------
  let hdrRes = null, hdrAt = 0, hdrDir = '';
  async function hdrList() {
    if (!lib) return null;
    if (!hdrRes || hdrDir !== lib.rundownDir || Date.now() - hdrAt > 8000) {
      try { if (!lib.rundownDir) lib.rundownDir = await window.api.rundownDefaultDir(); hdrRes = await window.api.listRundowns({ dir: lib.rundownDir }); hdrAt = Date.now(); hdrDir = lib.rundownDir; } catch (_) { hdrRes = null; }
    }
    return hdrRes;
  }
  const epKey = (it) => (it.ep || '~') + ' ' + it.title;
  const scenOf = (res, name) => res.items.filter((it) => !it.archived && (!it.kind || it.kind === 'scen') && it.lib === name).sort((a, b) => epKey(a).localeCompare(epKey(b), 'sk', { numeric: true }));
  window.rdLinked = async () => { if (!window.rdLinkOn() || !lib) return false; const r = await hdrList(); return !!(r && (r.libs || []).length); };
  window.rdHeader = async () => {
    const sw = $('libSw');
    if (!sw) return;
    const res = window.rdLinkOn() && lib ? await hdrList() : null;
    const linked = !!(res && (res.libs || []).length);
    sw.classList.toggle('hidden', !linked);                                   // prepojené s Rundown Companion: výber knižnice
    const nl = $('btnNewLog'); if (nl) nl.classList.toggle('hidden', linked); // nie je prepojené: „+“ = nový log
    if (!linked) return;
    const q = curSeq(), meta = Object.fromEntries((res.libs || []).map((l) => [l.name, l]));
    const me = q && q.rundown && res.items.find((it) => it.id === q.rundown.id);
    const cur = me ? me.lib : (LS.get('rdPickLib', '') || (res.libs[0] && res.libs[0].name) || '');
    const m = meta[cur] || {};
    sw.replaceChildren(m.logo ? el('img', { src: m.logo, alt: '' }) : el('i', { style: 'background:' + (m.color || '#8b8cf8') }), el('span', {}, cur || 'Knižnica'), el('em', {}, '▾'));
    sw.dataset.lib = cur;
  };
  document.addEventListener('DOMContentLoaded', () => {
    $('libSw').addEventListener('click', async (e) => {
      e.stopPropagation();
      const res = await hdrList(); if (!res) return;
      document.querySelectorAll('#libMenu').forEach((x) => x.remove());
      const menu = el('div', { id: 'libMenu', class: 'libmenu' }, (res.libs || []).filter((l) => scenOf(res, l.name).length).map((l) =>
        el('button', { class: l.name === $('libSw').dataset.lib ? 'on' : '', onclick: () => { menu.remove(); LS.set('rdPickLib', l.name); window.rdHeader(); if (window.rdPickerToggle) { const p = $('rdPick'); if (!p || p.classList.contains('hidden')) window.rdPickerToggle(); else pickDraw(); } } },
          l.logo ? el('img', { src: l.logo, alt: '' }) : el('i', { style: 'background:' + (l.color || '#8b8cf8') }), l.name, el('small', {}, String(scenOf(res, l.name).length)))));
      const r = $('libSw').getBoundingClientRect(); menu.style.left = r.left + 'px'; menu.style.top = (r.bottom + 4) + 'px';
      document.body.append(menu);
      setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
    });
  });

  // po štarte sa knižnica mohla načítať skôr než tento súbor → lištu ešte raz prekresliť
  window.addEventListener('load', () => setTimeout(() => window.rdHeader(), 400));

  // ---------- automatic scenario suggestion ----------
  // A sequence without a scenario: look in the Rundown Companion library for a scenario of the same name and offer it (one small
  // toast, never a dialog). "✕" remembers the refusal for that sequence.
  let sugSeq = '';
  async function suggestScenario() {
    if (!lib || !window.rdLinkOn()) return;
    const q = curSeq();
    if (!q || q.rundown || q.id === sugSeq) return;
    sugSeq = q.id;
    if (LS.get('rdSugNo:' + q.id, '') === '1') return;
    const nm = fold(q.name);
    if (nm.length < 3 || /^sekvencia \d*$/.test(nm)) return;
    let res; try { res = await window.api.listRundowns({ dir: lib.rundownDir || '' }); } catch (_) { return; }
    if (!res || !res.items) return;
    const linked = new Set(); for (const x of lib.sequences) if (x.rundown) linked.add(x.rundown.id);
    let best = [], top = 0;
    for (const it of res.items) {
      if (it.archived || (it.kind && it.kind !== 'scen') || linked.has(it.id)) continue;
      const names = [fold(it.title), fold([it.show, it.title].filter(Boolean).join(' – ')), fold([it.show, it.title].filter(Boolean).join(' '))].filter(Boolean);
      let sc = 0;
      for (const n of names) { if (n === nm) sc = Math.max(sc, 3); else if (n.length >= 4 && (n.includes(nm) || nm.includes(n))) sc = Math.max(sc, 2); }
      if (sc > top) { top = sc; best = [it]; } else if (sc && sc === top) best.push(it);
    }
    if (best.length !== 1 || curSeq() !== q) return;
    const it = best[0];
    let t = document.getElementById('rdSugToast');
    if (!t) {
      t = document.createElement('div'); t.id = 'rdSugToast'; t.className = 'undo-toast';
      t.innerHTML = '<span class="ut-text sl-user"></span><button class="ut-btn">Natiahnuť</button><button class="ut-x">✕</button>';
      document.body.appendChild(t);
    }
    t.querySelector('.ut-text').textContent = `Našiel som scenár „${it.title}“${it.lib ? ' (' + it.lib + ')' : ''}`;
    t.querySelector('.ut-x').onclick = () => { t.classList.remove('on'); LS.set('rdSugNo:' + q.id, '1'); };
    t.querySelector('.ut-btn').onclick = async () => {
      t.classList.remove('on');
      const r = await window.api.readRundown(it.path);
      if (r && r.ok) { await openRundown({ ...r, attach: true }); if (lib.rundownAuto) watch(true); } else status('Scenár sa nedá otvoriť: ' + ((r && r.error) || ''));
    };
    t.classList.add('on');
    setTimeout(() => t.classList.remove('on'), 20000);
  }
  // the open sequence changes (new, switched, library opened) → check once per sequence
  setInterval(() => { try { const q = curSeq(); if (q && q.id !== sugSeq) suggestScenario(); } catch (_) {} }, 3000);
  window.rdSuggest = (reset) => { if (reset) sugSeq = ''; return suggestScenario(); };

  window.api.onMenu((cmd) => { if (cmd === 'rundownBrowse') browse(); if (cmd === 'rundownOpen') openRundown(); if (cmd === 'rundownSave') saveRundown(); if (cmd === 'rundownPdf') exportPdf(); if (cmd === 'rundownArchive') archiveRundown(); if (cmd === 'rundownNewScene') newScene(); });
  window.rdOpen = openRundown; window.rdSave = saveRundown; window.rdPdf = exportPdf; window.rdArchive = archiveRundown; window.rdPdfPreview = pdfPreview; window.rdNewScene = newScene;
  // a .rundown from the Finder (double-click / Open With / Dock) or the command line
  if (window.api.onRundownFile) window.api.onRundownFile((r) => openRundown(r));
  // dropped onto the window
  document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.items || []].some((i) => i.kind === 'file')) e.preventDefault(); });
  document.addEventListener('drop', async (e) => {
    const f = e.dataTransfer && [...e.dataTransfer.files].find((x) => /\.rundown$/i.test(x.name));
    if (!f) return;
    e.preventDefault(); e.stopPropagation();
    const p = window.api.pathForFile ? window.api.pathForFile(f) : '';
    const r = p ? await window.api.readRundown(p) : { ok: true, path: '', text: await f.text() };
    if (r && r.ok) openRundown(r); else status('Scenár sa nedá otvoriť: ' + ((r && r.error) || ''));
  }, true);
  renderBar();
})();
