// Item 86 F12 (hand test 4 Dec, 15:21, 375 px): the guide (28 sections), privacy and security pages keep
// their "On this page" list in a side column that is hidden at 960 px and below, and nothing took its
// place: on a phone the guide was one long page with no way to jump to a section. Each such page now also
// has the list folded under "On this page" above the text, shown only at those widths (site.css).
// Run by scripts/site/sync-site.mjs on every page; adding it again changes nothing.
const SIDE = /(<nav class="toc-side" aria-label="On this page">\s*<h2>On this page<\/h2>\s*<ol>\n)([\s\S]*?)(\s*<\/ol>\s*<\/nav>\n)(?:\s*<details class="toc-fold">[\s\S]*?<\/details>\n)?/;

/** The page with its folded list made from the side list (or the page as it was when it has none). */
export function addTocFold(html) {
  const m = SIDE.exec(html);
  if (!m) return html;
  const items = m[2].split('\n').map((l) => l.trim()).filter((l) => /^<li><a href="#[^"]+">[\s\S]*<\/a><\/li>$/.test(l));
  if (!items.length) return html;
  const fold = [
    '  <details class="toc-fold">',
    `    <summary>On this page <span class="toc-fold-n">${items.length} sections</span></summary>`,
    '    <ol>',
    ...items.map((l) => `      ${l}`),
    '    </ol>',
    '  </details>',
  ].join('\n') + '\n';
  return html.slice(0, m.index) + m[1] + m[2] + m[3] + fold + html.slice(m.index + m[0].length);
}
