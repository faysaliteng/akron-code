// Diagrams and charts in chat answers are drawn inline, as in the Claude app
// (item 15). A ```mermaid block becomes the diagram and a ```svg block the image,
// each with a Code toggle; everything else stays a highlighted code block.
//
// Both are shown as <img src="data:image/svg+xml…">: an image cannot run script
// or reach the page, so an answer cannot inject anything through its SVG.

export function isDiagram(lang, code) {
  const l = String(lang || '').toLowerCase().trim();
  if (l === 'mermaid') return true;
  if (l === 'svg') return /<svg[\s>]/i.test(String(code || ''));
  if (l === 'xml' || l === 'html' || l === '') return /^\s*(<\?xml[^>]*>\s*)?<svg[\s>]/i.test(String(code || '')) && /<\/svg>\s*$/i.test(String(code || ''));
  return false;
}

function b64(s) {
  let bin = '';
  for (const byte of new TextEncoder().encode(String(s || ''))) bin += String.fromCharCode(byte);
  return btoa(bin);
}

/**
 * The picture's own width in CSS pixels (from width="…" or the viewBox), so an
 * <img> of an SVG without a fixed size is not stretched to the whole column.
 */
export function naturalWidth(svg) {
  const s = String(svg || '');
  const head = (/<svg\b[^>]*>/i.exec(s) || [''])[0];
  const w = /\swidth="([\d.]+)(px)?"/i.exec(head);
  if (w) return Math.round(Number(w[1]));
  const mw = /max-width:\s*([\d.]+)px/i.exec(head);
  if (mw) return Math.round(Number(mw[1]));
  const vb = /viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+[\d.]+\s*"/i.exec(head);
  return vb ? Math.round(Number(vb[1])) : 0;
}

export function svgDataUri(svg) {
  return 'data:image/svg+xml;base64,' + b64(svg);
}

/** The chat's HTML for a diagram block; `highlighted` is the escaped, highlighted source. */
export function diagramBlockHtml(lang, code, highlighted, copyBtnHtml = '') {
  const kind = String(lang || '').toLowerCase().trim() === 'mermaid' ? 'mermaid' : 'svg';
  const out = kind === 'svg'
    ? `<img class="md-diagram-img" alt="SVG image"${naturalWidth(code) ? ` width="${Math.min(naturalWidth(code), 1200)}"` : ''} src="${svgDataUri(code)}">`
    : '<span class="md-diagram-wait">Drawing the diagram…</span>';
  return `<div class="codeblock md-diagram md-diagram-${kind}"><div class="codeblock-head"><span class="codeblock-lang">${kind}</span><span class="codeblock-actions"><button class="md-diagram-toggle" type="button">Code</button>${copyBtnHtml}</span></div><div class="md-diagram-out">${out}</div><pre><code class="hljs">${highlighted}</code></pre></div>`;
}

/**
 * Draws every finished ```mermaid block in the window (one observer for every
 * place that renders Markdown) and wires the Code / Diagram toggle. A block is
 * left alone while its answer is still streaming, since a half-written diagram
 * does not parse.
 */
export function installDiagramHydrator({ doc = document, loadMermaid = () => import('mermaid') } = {}) {
  if (!doc || doc.__akronDiagrams) return;
  doc.__akronDiagrams = true;
  doc.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('.md-diagram-toggle') : null;
    if (!btn) return;
    const box = btn.closest('.md-diagram');
    if (!box) return;
    const showCode = box.classList.toggle('show-code');
    btn.textContent = showCode ? (box.classList.contains('md-diagram-svg') ? 'Image' : 'Diagram') : 'Code';
  });
  let lib = null;
  let n = 0;
  const started = new WeakSet();
  const draw = () => {
    for (const box of doc.querySelectorAll('.md-diagram-mermaid:not([data-drawn])')) {
      if (started.has(box) || box.closest('.streaming')) continue;
      started.add(box);
      const src = ((box.querySelector('pre code') || {}).textContent || '').trim();
      const out = box.querySelector('.md-diagram-out');
      const id = 'akmmd' + (n += 1);
      const light = doc.documentElement && doc.documentElement.getAttribute('data-theme') === 'light';
      // Hunt 59 r4, item 7: a failed load (a chunk that did not arrive) is forgotten so the next
      // diagram tries again, and the theme is read at each draw, not frozen at the first one.
      if (!lib) {
        const loading = loadMermaid().then((m) => m.default || m);
        lib = loading;
        loading.catch(() => { if (lib === loading) lib = null; });
      }
      lib.then((mermaid) => {
        // SVG text labels (not HTML ones) so the picture is complete inside an <img>.
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: light ? 'default' : 'dark', flowchart: { htmlLabels: false }, class: { htmlLabels: false } });
        return mermaid.render(id, src);
      })
        .then((r) => {
          const img = doc.createElement('img');
          img.className = 'md-diagram-img';
          img.alt = 'Diagram';
          img.src = svgDataUri(r.svg);
          const w = naturalWidth(r.svg);
          if (w) img.width = Math.min(w, 1200);
          out.replaceChildren(img);
          box.setAttribute('data-drawn', '1');
        })
        .catch((err) => {
          out.textContent = 'This diagram could not be drawn: ' + String((err && err.message) || err).split('\n')[0].slice(0, 160);
          box.classList.add('show-code');
          box.setAttribute('data-drawn', 'error');
        })
        .finally(() => { const leftover = doc.getElementById('d' + id); if (leftover) leftover.remove(); });
    }
  };
  let queued = false;
  const schedule = () => { if (queued) return; queued = true; setTimeout(() => { queued = false; draw(); }, 60); };
  new MutationObserver(schedule).observe(doc.body || doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  schedule();
}
