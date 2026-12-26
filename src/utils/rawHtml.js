// Raw HTML in chat Markdown. marked hands every tag on as it is; DOMPurify then drops the ones it does not know
// without a word ("Array<string>" read "Array", "<user>hello</user>" read "hello") and keeps real form controls
// ("<Button onClick={x}>" became a button in the transcript). So a tag stays a tag only when it is part of an
// ordinary document (README files are drawn by the same code: <p align="center">, <img>, <table>, <details>);
// everything else is shown as the text it was written as. DOMPurify still runs over the result.
const DOC_TAGS = new Set(('a abbr address article aside audio b bdi bdo big blockquote br caption center cite code col colgroup dd del '
  + 'details dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p '
  + 'picture pre q rp rt ruby s samp section small source span strike strong sub summary sup table tbody td tfoot th thead time tr '
  + 'track tt u ul var video wbr').split(' '));
const VOID_TAGS = new Set(['br', 'hr', 'wbr', 'img', 'source', 'track', 'col']);
const ONLY_WITH_ATTRS = new Set(['img', 'source', 'track', 'col']); // "cp <source> <dest>" is not a tag
const MAY_STAY_OPEN = new Set(['p', 'li', 'dt', 'dd', 'tr', 'td', 'th', 'thead', 'tbody', 'tfoot', 'colgroup', 'rt', 'rp', 'caption']);
const TAG = /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*>|<\/?[A-Za-z][^\s/>]*(?:"[^"]*"|'[^']*'|[^>"'])*>/g;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// What the text being drawn holds; set for each render, like the Apply nonce beside it.
let ctx = null;
/** Before a render: the text, and `plain` when none of its HTML is meant as HTML (a message the user typed). null after it. */
export function setRawHtml(text, plain = false) {
  if (text == null) { ctx = null; return; }
  const opened = new Set(); const closed = new Set();
  for (const m of String(text).matchAll(/<(\/?)([A-Za-z][A-Za-z0-9]*)/g)) (m[1] ? closed : opened).add(m[2].toLowerCase());
  // A drawing written straight into the text: "<svg viewBox=…>…</svg>". A bare "<svg>" is only mentioned.
  const svg = closed.has('svg') && /<svg\s[^>]*=/i.test(text);
  ctx = { plain, opened, closed, svg, inSvg: false };
}

function keepTag(tag, block) {
  if (ctx && ctx.plain) return false;
  if (tag.startsWith('<!--')) return true;
  const m = /^<(\/?)([A-Za-z][^\s/>]*)([\s\S]*)>$/.exec(tag);
  if (!m) return false; // <!DOCTYPE …>, <?xml …?>
  const [, slash, name, rest] = m;
  const low = name.toLowerCase();
  if (ctx && ctx.svg) {
    if (low === 'svg') { const keep = slash ? ctx.inSvg : rest.includes('='); ctx.inSvg = keep && !slash; return keep; }
    if (ctx.inSvg) return true;
  }
  if (!DOC_TAGS.has(low) || (name !== low && name !== name.toUpperCase())) return false; // <Table> is a component
  const attrs = rest.replace(/\/\s*$/, '').trim();
  if (VOID_TAGS.has(low)) return slash === '' && (attrs !== '' || !ONLY_WITH_ATTRS.has(low));
  // "put a <div> around it", "Set<A>": a bare tag whose other half is nowhere in the text is a mention.
  if (!ctx || attrs || (block && MAY_STAY_OPEN.has(low))) return true;
  return (slash ? ctx.opened : ctx.closed).has(low);
}

/** marked's renderer for raw HTML: a single tag inside a paragraph, or a whole block with text between its tags. */
export function escapeRawTags(html, block = false) {
  const src = typeof html === 'string' ? html : String((html && (html.text || html.raw)) || '');
  return src.replace(TAG, (t) => (keepTag(t, block) ? t : esc(t)));
}

/**
 * marked's tokenizers for HTML. A block that starts with no real tag is ordinary Markdown ("<task>\n**now**"), and
 * such a tag inside a paragraph is text: marked's own rule for <script>, <pre>, <code> and <kbd> would also stop
 * escaping everything after it.
 */
export const mdHtmlTokenizer = {
  tag(src) {
    const cap = this.rules.inline.tag.exec(src);
    if (!cap || (ctx && ctx.svg) || keepTag(cap[0], false)) return false;
    return { type: 'text', raw: cap[0], text: esc(cap[0]) };
  },
  html(src) {
    const m = /^ {0,3}(<!--|<[!?]|<\/?[A-Za-z][^\s/>]*)/.exec(src);
    if (!m) return false; // marked's own rule decides
    if (ctx && ctx.plain) return undefined;
    if (ctx && ctx.svg) return false; // a blank line inside the drawing: the renderer knows where it is
    if (m[1] === '<!--') return false;
    const tag = new RegExp(TAG.source).exec(src.slice(src.indexOf('<')));
    return tag && tag.index === 0 && !keepTag(tag[0], true) ? undefined : false;
  },
};
