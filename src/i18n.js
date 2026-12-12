// Live UI translation for the app windows: Slovak is written in the code, English comes from i18n-dict.js.
// Every text node and title/placeholder is translated as it appears or changes (MutationObserver),
// so texts set later by the app (status line, dialogs, buttons) follow the chosen language too.
'use strict';
(function () {
  const { tr } = window.I18N_DICT;
  // Mac windows get the language from the app; the phone web page keeps its own choice
  let lang = window.I18N_DICT.valid((window.api && window.api.lang) || (() => { try { return localStorage.getItem('tcl_lang') || 'sk'; } catch (_) { return 'sk'; } })());
  // user content is never translated: timecode, transcript, names, notes, labels
  const SKIP = '#rows .rnote, #rows .rlab, #rows .rtc, #projBody .rnote, #projBody .rlab, #sheetNote, #sheetLabels, #tc, #trList, #lines, #libName, #seqSel, #daySel, #tbody, #quick button > span, #quick .qlabel, #sugs .sug-note, #note, #colNote, #names, textarea, script, style, .tr-line, .set-labels, #shareLink, #status .user, .sl-user';
  let textRec = new WeakMap();   // text node → { sk, en }
  let attrRec = new WeakMap();   // element → { title: {sk, en}, placeholder: {...} }
  const ATTRS = ['title', 'placeholder'];
  const seen = new Set();          // nodes we touched (to restore Slovak)

  // hints inside user-content areas (".empty" placeholders) are ours and get translated
  const skip = (el) => !el || (el.closest && el.closest(SKIP) && !el.closest('.empty, .ai-empty'));

  function doText(n) {
    if (skip(n.parentElement)) return;
    const cur = n.data;
    let r = textRec.get(n);
    if (r && (cur === r.en || cur === r.sk && lang === 'sk')) { if (lang !== 'sk' && cur !== r.en) n.data = r.en; return; }
    r = { sk: cur, en: tr(cur, lang) };
    textRec.set(n, r); seen.add(n);
    if (lang !== 'sk' && r.en !== cur) n.data = r.en;
  }
  function doAttrs(el) {
    if (!el || el.id === 'tc') return;          // titles / placeholders are always app texts
    let rec = attrRec.get(el);
    for (const a of ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const cur = el.getAttribute(a);
      if (!rec) { rec = {}; attrRec.set(el, rec); seen.add(el); }
      const r = rec[a];
      if (r && (cur === r.en || (cur === r.sk && lang === 'sk'))) { if (lang !== 'sk' && cur !== r.en) el.setAttribute(a, r.en); continue; }
      rec[a] = { sk: cur, en: tr(cur, lang) };
      if (lang !== 'sk' && rec[a].en !== cur) el.setAttribute(a, rec[a].en);
    }
  }
  function walk(root) {
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1) return;
    doAttrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => { if (n.nodeType === 1) doAttrs(n); return n.nodeType === 1 && skip(n) && !n.querySelector('.empty, .ai-empty, [title], [placeholder]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT; }
    });
    let n;
    while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); }
  }
  function translateTitle() {
    if (!document.title) return;
    const t = document.title;
    if (lang !== 'sk') { const e = tr(t, lang); if (e !== t) document.title = e; }
  }

  const obs = new MutationObserver((list) => {
    if (lang === 'sk') return;
    for (const m of list) {
      if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') doAttrs(m.target);
      else m.addedNodes.forEach(walk);
    }
  });

  function restoreSk() {          // back to the Slovak originals (also before switching to another translation)
    for (const n of seen) {
      if (n.nodeType === 3) { const r = textRec.get(n); if (r && n.data === r.en) n.data = r.sk; }
      else { const rec = attrRec.get(n); if (rec) for (const a of ATTRS) if (rec[a] && n.getAttribute(a) === rec[a].en) n.setAttribute(a, rec[a].sk); }
    }
    textRec = new WeakMap(); attrRec = new WeakMap(); seen.clear();
  }
  function setLang(l) {
    const nl = window.I18N_DICT.valid(l);
    if (nl !== lang) restoreSk();
    lang = nl;
    if (!window.api) { try { localStorage.setItem('tcl_lang', lang); } catch (_) {} }
    document.documentElement.lang = lang;
    if (lang !== 'sk') { walk(document.body); translateTitle(); }
  }

  function start() {
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    if (lang !== 'sk') { const l = lang; lang = 'sk'; setLang(l); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  if (window.api && window.api.onLang) window.api.onLang((l) => setLang(l));

  window.I18N = { get lang() { return lang; }, setLang, t: (s) => (lang === 'sk' ? s : tr(s, lang)) };
})();
