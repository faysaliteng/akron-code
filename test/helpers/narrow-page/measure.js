// Runs inside the page: what is cut, stands outside its parent, lies over something else, or has no room for its words.
// Returns a list of sentences, empty when the page is tidy.
(() => {
  const faults = []; const W = innerWidth; const H = innerHeight;
  // .spin: a turning icon's box grows and shrinks as it turns, which says nothing about its place.
  const skip = '.monaco-editor, .monaco-aria-container, .xterm, .sr-only, .spin, svg, pre, table, .katex';
  const name = (e) => {
    const cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    const t = (e.getAttribute('aria-label') || e.innerText || e.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 28);
    return `${e.tagName.toLowerCase()}${cls}${t ? ` "${t}"` : ''}`;
  };
  const shown = (e) => {
    if (e.closest(skip) || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) return false;
    const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1;
  };
  const parentOf = (e) => { let p = e.parentElement; while (p && getComputedStyle(p).display === 'contents') p = p.parentElement; return p; };
  const clips = (e) => { const s = getComputedStyle(e); return s.overflowX !== 'visible' || s.overflowY !== 'visible'; };
  const scrolls = (e, axis) => /auto|scroll/.test(getComputedStyle(e)[axis === 'x' ? 'overflowX' : 'overflowY']);
  /** What of an element can be seen, after every box around it has cut it. */
  const seen = (e) => {
    const r = e.getBoundingClientRect(); const b = { l: Math.max(0, r.left), t: Math.max(0, r.top), r: Math.min(W, r.right), b: Math.min(H, r.bottom) };
    const fixed = getComputedStyle(e).position === 'fixed';
    for (let p = parentOf(e); p && !fixed; p = parentOf(p)) {
      if (clips(p)) { const q = p.getBoundingClientRect(); b.l = Math.max(b.l, q.left); b.t = Math.max(b.t, q.top); b.r = Math.min(b.r, q.right); b.b = Math.min(b.b, q.bottom); }
      if (getComputedStyle(p).position === 'fixed') break;
    }
    return b;
  };
  const all = [...document.querySelectorAll('.app *')].filter(shown);
  const keys = 'button, input, textarea, select, a[href], [role=button], [role=radio], [role=tab], [role=switch]';
  const texts = (e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
  const ellipsis = (e) => { for (let p = e, i = 0; p && i < 3; p = p.parentElement, i++) { const s = getComputedStyle(p); if (s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none') return true; } return false; };
  // 1. Outside its parent (or the window), and not something that is meant to scroll or to lie over the page.
  for (const e of all) {
    const p = parentOf(e); const pos = getComputedStyle(e).position; if (!p || p === document.body || pos === 'absolute' || pos === 'fixed') continue;
    const r = e.getBoundingClientRect(); const q = p.getBoundingClientRect();
    if (!scrolls(p, 'x') && !ellipsis(p) && (r.left < q.left - 1.5 || r.right > q.right + 1.5)) faults.push(`outside its parent: ${name(e)} [${Math.round(r.left)}..${Math.round(r.right)}] in ${name(p)} [${Math.round(q.left)}..${Math.round(q.right)}]`);
    if (!scrolls(p, 'y') && getComputedStyle(p).display.includes('flex') && r.height < 60 && (r.top < q.top - 3 || r.bottom > q.bottom + 3)) faults.push(`taller than its row: ${name(e)} [${Math.round(r.top)}..${Math.round(r.bottom)}] in ${name(p)} [${Math.round(q.top)}..${Math.round(q.bottom)}]`);
  }
  // 2. A button, a field or words that something cuts at the side.
  for (const e of all) {
    if (!e.matches(keys) && !texts(e)) continue; const r = e.getBoundingClientRect(); const v = seen(e); if (v.r <= v.l || v.b <= v.t) { continue; }
    let sideways = false; for (let p = parentOf(e); p; p = parentOf(p)) if (scrolls(p, 'x') && p.scrollWidth > p.clientWidth + 1 && !p.matches('.chat, .main-content')) sideways = true;
    if (!sideways && !ellipsis(e) && (r.left < v.l - 1.5 || r.right > v.r + 1.5)) faults.push(`cut at the side: ${name(e)} [${Math.round(r.left)}..${Math.round(r.right)}], to be seen only [${Math.round(v.l)}..${Math.round(v.r)}]`);
  }
  // 3. A button whose own words have no room. The name of a model, a file or a chat may end in "…".
  for (const e of all.filter((x) => x.matches('button, [role=button], [role=radio], [role=tab]'))) {
    for (const t of [e, ...e.querySelectorAll('span')].filter((x) => shown(x) && texts(x))) {
      if (t.matches('.model-name, .model-win, .ws-tab-label, .proj-conv-title, .conv-title, .ide-ctx-pill, .ide-tab-name, .sticky-live-left span, .tidy-label, .tool-row span') || t.closest('.sidebar, .msg, .cwdbar')) continue;
      if (t.scrollWidth > t.clientWidth + 1 && getComputedStyle(t).display !== 'inline') faults.push(`words cut: ${name(t)} needs ${t.scrollWidth}, has ${t.clientWidth}`);
    }
  }
  // Words that end in "…": only a name somebody else gave (a chat, a file, a model, a command) may be shortened.
  const names = '.model-name, .model-win, .conv-title, .conv-title-text, .ws-tab-label, .proj-conv-title, .cwd, .ide-panel-title, .ide-ctx-pill, .ide-tab, .tool-row, .toolcard-head, .msg, .sidebar, .cwdbar, .ide-status-bar, [data-no-i18n]';
  for (const e of all) if (texts(e) && !e.closest(names) && getComputedStyle(e).textOverflow === 'ellipsis' && getComputedStyle(e).display !== 'inline' && e.scrollWidth > e.clientWidth + 1) faults.push(`shortened with "…": ${name(e)} needs ${e.scrollWidth}, has ${e.clientWidth}`);
  // One row stays one row.
  for (const e of all) if (e.matches('.composer-topbar, .composer-foot')) {
    const kids = [...e.children].filter(shown).map((k) => k.getBoundingClientRect()); if (kids.length > 1 && Math.max(...kids.map((k) => k.top)) >= Math.min(...kids.map((k) => k.bottom)) - 2) faults.push(`breaks into two rows: ${name(e)}`);
  }
  // Two buttons beside each other with the same words.
  for (const e of all.filter((x) => x.matches('button'))) { const n = e.nextElementSibling; const w = (x) => (x.getAttribute('aria-label') || x.innerText || '').trim(); if (n && n.matches('button') && shown(n) && w(e) && w(e) === w(n)) faults.push(`two buttons with the same words: "${w(e)}"`); }
  // 4. Two things you can press, or a thing you can press and words, one over the other.
  const things = all.filter((e) => e.matches(keys) || (texts(e) && !e.closest(keys)));
  const layer = (e) => { for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); if (s.position === 'sticky' || s.position === 'fixed' || (s.position === 'absolute' && s.zIndex !== 'auto')) return p; } return null; };
  const boxes = things.map((e) => ({ e, b: seen(e), on: layer(e) })).filter((x) => x.b.r - x.b.l > 1 && x.b.b - x.b.t > 1);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i]; const c = boxes[j]; if (a.on !== c.on || a.e.contains(c.e) || c.e.contains(a.e)) continue;
    const w = Math.min(a.b.r, c.b.r) - Math.max(a.b.l, c.b.l); const h = Math.min(a.b.b, c.b.b) - Math.max(a.b.t, c.b.t);
    if (w > 2 && h > 3) faults.push(`one over the other: ${name(a.e)} and ${name(c.e)} (${Math.round(w)} × ${Math.round(h)})`);
  }
  // 5. The hint in the empty message box, when it has more lines than the box.
  for (const e of all.filter((x) => x.matches('textarea') && !x.value && x.placeholder)) {
    const s = getComputedStyle(e); const m = document.createElement('div');
    m.style.cssText = `position:absolute;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;width:${e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)}px;font:${s.font};letter-spacing:${s.letterSpacing};line-height:${s.lineHeight}`;
    m.textContent = e.placeholder; document.body.appendChild(m); const need = m.offsetHeight; m.remove();
    if (need > e.clientHeight + 2) faults.push(`the hint is cut: "${e.placeholder}" needs ${need}, has ${e.clientHeight}`);
  }
  if (document.documentElement.scrollWidth > W + 1) faults.push(`the page is ${document.documentElement.scrollWidth} wide in a window of ${W}`);
  return [...new Set(faults)].slice(0, 12);
})();
