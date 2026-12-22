// Vlastné rozbaľovacie menu v štýle macOS. Natívny <select> ostáva (hodnota, udalosti, kód okolo), iba jeho systémový zoznam nahradí vlastná ponuka.
(() => {
  let pop = null, sel = null, cur = -1;
  const items = () => [...pop.querySelectorAll('.selm-i:not(.off)')];
  const close = () => { if (!pop) return; pop.remove(); pop = null; if (sel) { sel.classList.remove('selm-open'); sel.setAttribute('aria-expanded', 'false'); } sel = null; };
  const mark = (i) => { const l = items(); if (!l.length) return; cur = (i + l.length) % l.length; l.forEach((x, k) => x.classList.toggle('on', k === cur)); l[cur].scrollIntoView({ block: 'nearest' }); };
  const pick = (o) => { const s = sel; close(); s.focus(); if (s.value === o.value && s.selectedIndex === o.index) return; s.selectedIndex = o.index; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); };
  function open(s) {
    close(); if (s.disabled || !s.options.length) return;
    sel = s; s.focus(); s.classList.add('selm-open'); s.setAttribute('aria-expanded', 'true');
    pop = document.createElement('div'); pop.className = 'selm'; pop.setAttribute('role', 'listbox');
    let grp = null;
    for (const o of s.options) {
      if (o.hidden) continue;
      const g = o.parentElement.tagName === 'OPTGROUP' ? o.parentElement : null;
      if (g && g !== grp) { const t = document.createElement('div'); t.className = 'selm-g'; t.textContent = g.label; pop.append(t); }
      grp = g;
      const d = document.createElement('div'); d.className = 'selm-i' + (o.disabled ? ' off' : '') + (o.index === s.selectedIndex ? ' sel' : ''); d.setAttribute('role', 'option'); d.setAttribute('aria-selected', o.index === s.selectedIndex);
      const t = document.createElement('span'); t.textContent = o.textContent.trim() || '—'; d.append(t); d._o = o;
      if (!o.disabled) { d.addEventListener('mouseenter', () => mark(items().indexOf(d))); d.addEventListener('mouseup', () => pick(o)); }
      pop.append(d);
    }
    document.body.append(pop);
    const r = s.getBoundingClientRect(), H = innerHeight, below = H - r.bottom - 12, above = r.top - 12;
    pop.style.minWidth = Math.round(r.width) + 'px';
    const h = pop.offsetHeight, up = h > below && above > below;
    pop.style.maxHeight = Math.max(90, up ? above : below) + 'px';
    pop.style.left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8)) + 'px';
    if (up) pop.style.bottom = (H - r.top + 4) + 'px'; else pop.style.top = (r.bottom + 4) + 'px';
    const k = items().findIndex((x) => x.classList.contains('sel')); if (k >= 0) mark(k);
  }
  const target = (e) => { const s = e.target && e.target.closest && e.target.closest('select'); return s && !s.multiple && !(s.size > 1) ? s : null; };
  document.addEventListener('mousedown', (e) => {
    if (pop && pop.contains(e.target)) { e.preventDefault(); return; }
    const s = target(e), same = s && s === sel;
    close(); if (s && e.button === 0) { e.preventDefault(); if (!same) open(s); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (pop) {
      const k = e.key;
      if (k === 'ArrowDown') mark(cur + 1); else if (k === 'ArrowUp') mark(cur < 0 ? -1 : cur - 1); else if (k === 'Home') mark(0); else if (k === 'End') mark(-1);
      else if (k === 'Enter' || k === ' ') { const x = items()[cur]; if (x) pick(x._o); } else if (k === 'Escape' || k === 'Tab') close();
      else if (k.length === 1) { const l = items(), n = k.toLocaleLowerCase(); for (let i = 1; i <= l.length; i++) { const j = (cur + i + l.length) % l.length; if (l[j].textContent.trim().toLocaleLowerCase().startsWith(n)) { mark(j); break; } } }
      e.preventDefault(); e.stopPropagation(); return;
    }
    const s = target(e); if (s && ['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); open(s); }
  }, true);
  addEventListener('resize', close); addEventListener('blur', close);
  document.addEventListener('scroll', (e) => { if (pop && !pop.contains(e.target)) close(); }, true);
})();
