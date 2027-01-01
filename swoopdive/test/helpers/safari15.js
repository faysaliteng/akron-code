'use strict';
/**
 * What the web view of macOS 12 does not know, and whether our pages manage without. The versions are those of MDN's tables (browser-compat-data) for Safari on the Mac; the oldest web view that counts is that of Safari 15.0.
 * Whoever uses something newer puts it into the list below with the way it is held up: 'pair': the same rule once more, without it, in "@supports not" right behind; 'twice': a plain value of the same property right before
 * it; 'fine: why': nothing is lost that anybody needs. '' stands for what the pages do not use: then it may not come in without one of the three.
 */
const CSS = [
  // in the selector
  [':has()', 15.4, 'pair', { sel: /:has\(/ }], [':focus-visible', 15.4, 'pair', { sel: /:focus-visible/ }], ['a rule inside a rule', 17.2, '', { nested: true }], [':user-valid, :user-invalid', 16.5, '', { sel: /:user-(in)?valid/ }], [':modal, :popover-open, :open', 15.6, '', { sel: /:(modal|popover-open|open)(?![\w-])/ }], [':dir()', 16.4, '', { sel: /:dir\(/ }], ['::backdrop', 15.4, '', { sel: /::backdrop/ }], ['::details-content, ::view-transition', 18, '', { sel: /::(details-content|view-transition|scroll-|picker)/ }],
  // at-rules
  ['@container', 16, 'pair', { at: /^@container/ }], ['@layer', 15.4, '', { at: /^@layer/ }], ['@scope', 26.4, '', { at: /^@scope/ }], ['@starting-style', 17.5, '', { at: /^@starting-style/ }], ['@property', 16.4, 'fine: without it the colour of the bar changes at once and not in a quarter of a second', { at: /^@property/ }], ['@media with < or >', 16.4, '', { at: /^@media[^{]*[<>]/ }], ['@media (forced-colors: none)', 16, '', { at: /forced-colors: ?none/ }], ['@view-transition, @position-try, @counter-style, @font-palette-values', 15.4, '', { at: /^@(view-transition|position-try|counter-style|font-palette-values)/ }],
  // values
  ['color-mix()', 16.2, 'pair', { val: /color-mix\(/ }], ['cqi and the other sizes of a container', 16, 'twice', { val: /[\d.]cq(i|b|w|h|min|max)(?![\w-])/ }], ['dvh, svh, lvh', 15.4, 'twice', { val: /[\d.][dsl]v(h|w|i|b|min|max)(?![\w-])/ }], ['lh, rlh', 16.4, 'twice', { val: /[\d.]r?lh(?![\w-])/ }], ['cap, ric, rch, rex', 17.2, '', { val: /[\d.](r?cap|ric|rch|rex)(?![\w-])/ }], ['light-dark(), contrast-color()', 17.5, '', { val: /(light-dark|contrast-color)\(/ }], ['oklch(), oklab()', 15.4, '', { val: /okl(ch|ab)\(/ }], ['a colour from another', 16.4, '', { val: /(rgba?|hsla?|color|lch|lab)\(from / }], ['round(), sin() and the like', 15.4, '', { val: /(?<![\w-])(round|mod|rem|sin|cos|tan|sqrt|pow|hypot|exp|log|abs|sign|calc-size|sibling-index|if)\(/ }],
  ['overflow-wrap: anywhere', 15.4, 'twice', { prop: /^overflow-wrap$/, val: /anywhere/ }], ['overflow: clip', 16, '', { prop: /^overflow/, val: /clip/ }], ['subgrid', 16, '', { val: /subgrid/ }], ['start and end in a flex row (flex-start, flex-end)', 15.4, '', { prop: /^(align-(content|items)|justify-content|place-(content|items))$/, val: /(?<!-)\b(start|end)$/, flex: true }], ['start and end for one alone (flex-start, flex-end)', 15.4, '', { prop: /^align-self$/, val: /^(start|end)$/, flex: false }],
  // properties
  ['user-select', 27.3, 'twice', { prop: /^user-select$/ }], ['appearance', 15.4, 'twice', { prop: /^appearance$/ }], ['mask', 15.4, 'twice', { prop: /^mask(-image)?$/ }], ['mask-composite', 15.4, '', { prop: /^mask-composite$/ }], ['backdrop-filter', 18, 'twice', { prop: /^backdrop-filter$/ }], ['hyphens', 17, 'twice', { prop: /^hyphens$/ }], ['print-color-adjust', 15.4, 'twice', { prop: /^print-color-adjust$/ }],
  ['field-sizing', 26.2, 'fine: box.js lets the field grow (grow)', { prop: /^field-sizing$/ }], ['container-type', 16, 'fine: older.js measures the width', { prop: /^container(-type|-name)?$/ }], ['text-wrap', 17.4, 'fine: lines break elsewhere, all words are there', { prop: /^text-wrap/ }], ['scrollbar-width: none', 18.2, 'fine: ::-webkit-scrollbar does it', { prop: /^scrollbar-width$/, val: /none/ }], ['scrollbar-width, scrollbar-color', 18.2, 'fine: the scroll bar of the system', { prop: /^scrollbar-(width|color)$/ }], ['overscroll-behavior', 16, 'fine: at the end of a list the page behind it may move', { prop: /^overscroll-behavior/ }], ['content-visibility', 18, 'fine: it only draws sooner', { prop: /^(content-visibility|contain-intrinsic-size)$/ }], ['forced-color-adjust', Infinity, 'fine: only Windows has forced colours', { prop: /^forced-color-adjust$/ }],
  ['accent-color', 15.4, '', { prop: /^accent-color$/ }], ['contain', 15.4, '', { prop: /^contain$/ }], ['offset-path', 15.4, '', { prop: /^offset/ }], ['scrollbar-gutter', 18.2, '', { prop: /^scrollbar-gutter$/ }], ['animation-timeline and the like', 26, '', { prop: /^(animation-(timeline|range|composition)|view-(timeline|transition)|scroll-timeline|anchor-|position-(anchor|area|try)|interpolate-size|transition-behavior|overlay|corner-shape|text-box|font-size-adjust|white-space-collapse|line-clamp|reading-flow)/ }],
];
/** Calls that would end a script with an error there, and fields that would do nothing. Each one only where it is asked about first, in the same line: `x.name ? … : …`, `if (x.name)`, `x.name &&`. */
const CALLS = 'checkVisibility requestSubmit hasOwn at findLast findLastIndex toSorted toReversed toSpliced with fromAsync groupBy withResolvers try union intersection difference isSubsetOf isWellFormed randomUUID canParse showModal requestClose showPicker showPopover hidePopover togglePopover startViewTransition caretPositionFromPoint replaceSync computedStyleMap getHTML moveBefore throwIfAborted toBase64 fromBase64 getOrInsert'.split(' ');
const FIELDS = 'currentCSSZoom adoptedStyleSheets permissions wakeLock locks userActivation userAgentData connection inert'.split(' ');
const WORDS = [['structuredClone', 15.4], ['reportError', 15.4], ['requestIdleCallback', Infinity], ['scheduler', Infinity], ['BroadcastChannel', 15.4], ['OffscreenCanvas', 16.4], ['Temporal', 27.3], ['Iterator', 18.4], ['cookieStore', 18.4]]; const SYNTAX = [['a look back in a pattern', 16.4, /\(\?<[=!]/], ['static { }', 16.4, /\bstatic \{/], ['the v flag of a pattern', 17, /\/[dgimsuy]*v[dgimsuy]*(?=[.,;)\s])(?<=[^\s\w)]\/[dgimsuvy]+)/], ['using', 27.3, /\busing [a-z]\w* =/], ['AbortSignal.timeout, AbortSignal.any', 16, /AbortSignal\.(timeout|any)\(/], ['scrollend', 26.2, /'scrollend'/]];
const HTML = [['inert', 15.5, /<[a-z][^>]*\sinert(?=[\s>=])/], ['popover', 17, /<[a-z][^>]*\spopover(target)?(?=[\s>=])/], ['<dialog>', 15.4, /<dialog\b/], ['<search>', 17, /<search\b/], ['<details name>', 17.2, /<details[^>]*\sname=/], ['importmap', 16.4, /type="importmap"/], ['commandfor', 26.2, /\scommandfor=/]];

/** A text cut at a sign, but not inside brackets or quotes. */
const cut = (t, by) => { const out = []; let deep = 0; let last = 0; let q = ''; for (let k = 0; k < t.length; k++) { const c = t[k]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '(') deep++; else if (c === ')') deep--; else if (c === by && !deep) { out.push(t.slice(last, k)); last = k + 1; } } out.push(t.slice(last)); return out.map((x) => x.trim()).filter(Boolean); };
const names = (sel) => cut(sel, ',');
/** A style sheet as a list: { at, inside } for a block of rules, { sel, decls: [[name, value], …] } for a rule. */
function parse(css) {
  const s = css.replace(/\/\*[\s\S]*?\*\//g, ''); let i = 0;
  const block = () => { const list = []; let start = i; let q = ''; for (; i < s.length; i++) { const c = s[i]; if (q) { if (c === q) q = ''; continue; } if (c === '"' || c === "'") { q = c; continue; } if (c === ';') { start = i + 1; continue; } if (c === '}') return list; if (c !== '{') continue; const head = s.slice(start, i).trim(); i++;
    if (/^@(media|supports|container|layer|scope|starting-style|keyframes|-webkit-keyframes)/.test(head)) list.push({ at: head, inside: block() }); else { const from = i; let r = ''; let deep = 0; for (; i < s.length; i++) { const d = s[i]; if (r) { if (d === r) r = ''; } else if (d === '"' || d === "'") r = d; else if (d === '{') deep++; else if (d === '}') { if (!deep) break; deep--; } } list.push({ [head.startsWith('@') ? 'at' : 'sel']: head, nested: s.slice(from, i).includes('{'), decls: cut(s.slice(from, i), ';').map((x) => { const k = x.indexOf(':'); return [x.slice(0, k).trim(), x.slice(k + 1).trim()]; }) }); } start = i + 1; } return list; };
  return block();
}
const OLD = /^@supports not /; const plain = (t) => t.replace(/"[^"]*"|'[^']*'/g, '""');
/** What a style sheet would lose there: [] is what it should be. */
function css(text, name = '') {
  const bad = []; const says = (r, w) => bad.push(`${name}: ${w}: ${(r.sel || r.at).slice(0, 90)}`);
  const flex = new Set(); const find = (list) => list.forEach((r) => { if (r.sel && r.decls.some(([p, v]) => p === 'display' && /flex/.test(v))) names(r.sel).forEach((n) => flex.add(n)); if (r.inside) find(r.inside); });
  const go = (list) => list.forEach((r, i) => {
    if (r.at && OLD.test(r.at)) return; const behind = []; for (let k = i + 1; k < list.length && list[k].at && OLD.test(list[k].at); k++) behind.push(list[k]); const paired = (test) => behind.some((b) => test.test(b.at.replace(OLD, '')));
    for (const [what, , how, see] of CSS) {
      if (see.nested) { if (r.nested) says(r, what); continue; }
      if (see.sel && r.sel && see.sel.test(plain(r.sel))) { if (see.sel.source === ':focus-visible' && !/:focus-visible/.test(plain(r.sel).replace(/:(is|where)\([^()]*\)/g, ''))) continue; /* :is() forgives what it does not know */ if (how !== 'pair' || !paired(see.sel)) says(r, what); }
      if (see.at && r.at && see.at.test(r.at)) { if (how.startsWith('fine')) continue; if (how !== 'pair' || !paired(/container-type/)) says(r, what); }
      if ((see.prop || see.val) && r.decls && !see.sel && !see.at) r.decls.forEach(([p, v], k) => { if ((see.prop && !see.prop.test(p)) || (see.val && !see.val.test(plain(v)))) return; if (see.flex && !names(r.sel).some((n) => flex.has(n))) return; if (how.startsWith('fine')) return; if (how === 'pair' && paired(see.val)) return; const b = r.decls[k - 1]; if (how === 'twice' && b && (see.val && !/^-webkit-/.test(b[0]) ? b[0] === p && !see.val.test(b[1]) : b[0] === `-webkit-${p}` && b[1] === v)) return; says(r, `${what} (${p})`); });
    }
    if (r.inside) go(r.inside);
  }); const list = parse(text); find(list); go(list); return bad;
}
/** The same for a script. */
function js(text, name = '') {
  const s = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).replace(/(^|\s)\/\/ .*$/gm, '$1'); const asked = (l, n) => new RegExp(`\\.${n}( \\?|\\)| &&| \\|\\|)`).test(l);
  return s.split('\n').flatMap((l, i) => [...CALLS.filter((n) => l.includes(`.${n}(`) && !asked(l, n)).map((n) => `.${n}()`), ...FIELDS.filter((n) => new RegExp(`\\.${n}\\b`).test(l) && !asked(l, n)).map((n) => `.${n}`), ...WORDS.filter(([n]) => new RegExp(`(?<![\\w.'"])(new )?${n}[(.]`).test(l)).map(([n]) => n), ...SYNTAX.filter(([, , re]) => re.test(l)).map(([n]) => n)].map((w) => `${name}:${i + 1}: ${w}`));
}
const html = (text, name = '') => [...HTML.filter(([, , re]) => re.test(text)).map(([n]) => `${name}: ${n}`), ...[...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].flatMap((m) => css(m[1], name)), ...[...text.matchAll(/<script(?![^>]*\ssrc=)(?![^>]*json)[^>]*>([\s\S]*?)<\/script>/g)].flatMap((m) => js(m[1], name))];
/** How much a selector weighs: [ids, classes, names]. */
function weight(sel) {
  let s = plain(sel).replace(/\[[^\]]*\]/g, '.x'); const w = [0, 0, 0]; const add = (x) => x.forEach((n, i) => { w[i] += n; }); const more = (a, b) => (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0;
  for (let m; (m = /:(is|not|has|where)\(/.exec(s));) { let k = m.index + m[0].length; const from = k; for (let deep = 1; deep; k++) { if (k >= s.length) throw new Error(`a bracket stays open: ${sel}`); if (s[k] === '(') deep++; else if (s[k] === ')') deep--; } if (m[1] !== 'where') add(names(s.slice(from, k - 1)).map(weight).reduce((a, b) => (more(b, a) ? b : a), [0, 0, 0])); s = `${s.slice(0, m.index)}${s.slice(k)}`; }
  add([(s.match(/#[\w-]+/g) || []).length, (s.match(/\.[\w-]+|(?<!:):(?!:)[\w-]+(\([^)]*\))?/g) || []).length, (s.replace(/::?[\w-]+(\([^)]*\))?|[.#][\w-]+/g, ' ').match(/[a-z][\w-]*/gi) || []).length + (s.match(/::[\w-]+/g) || []).length]); return w;
}
module.exports = { CSS, parse, css, js, html, names, weight };
