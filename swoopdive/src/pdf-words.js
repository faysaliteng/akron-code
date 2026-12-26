'use strict';
/**
 * The words of the first pages of a PDF, without a library: enough to know what the document is about. A page is a stream of
 * drawing commands; what is shown by Tj and TJ are codes of a font, and the font's ToUnicode table says which letters they are.
 * A font without such a table is read as plain Latin letters; whoever calls this checks whether that makes sense.
 */
const zlib = require('node:zlib');
const unpack = (b) => { for (const n of [b.length, Math.min(b.length, 60000)]) { try { return zlib.inflateSync(b.subarray(0, n), { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: 16e6 }); } catch (_) { /* smaller, or not at all */ } } return Buffer.alloc(0); };
const utf16 = (h) => { let s = ''; for (let i = 0; i + 4 <= h.length; i += 4) s += String.fromCharCode(parseInt(h.slice(i, i + 4), 16)); return s; };

function pdfWords(buf, most = 6500) {
  const s = buf.toString('latin1'); if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(s)) return { text: '', pages: 0 };
  const objects = new Map(); const packed = [];
  for (const m of s.matchAll(/(?:^|[\r\n\s])(\d+)\s+\d+\s+obj\b/g)) {
    const from = m.index + m[0].length; const end = s.indexOf('endobj', from); const st = s.indexOf('stream', from); const o = { dict: s.slice(from, st >= 0 && (end < 0 || st < end) ? st : end < 0 ? from + 4000 : end), data: null };
    if (st >= 0 && (end < 0 || st < end)) { const at = st + 6 + (s[st + 6] === '\r' ? 2 : 1); const len = /\/Length\s+(\d+)(?!\d|\s+\d+\s+R)/.exec(o.dict); let stop = len ? at + Number(len[1]) : s.indexOf('endstream', at); if (stop < 0 || stop > s.length) stop = s.length; o.data = () => { const b = buf.subarray(at, stop); return /\/FlateDecode/.test(o.dict) ? unpack(b) : /\/Filter/.test(o.dict) ? Buffer.alloc(0) : b; }; if (/\/ObjStm/.test(o.dict)) packed.push(o); }
    objects.set(+m[1], o);
  }
  for (const o of packed) { const t = o.data().toString('latin1'); const n = +(/\/N\s+(\d+)/.exec(o.dict) || [])[1] || 0; const first = +(/\/First\s+(\d+)/.exec(o.dict) || [])[1] || 0; const nums = t.slice(0, first).trim().split(/\s+/).map(Number); for (let i = 0; i < n; i++) if (!objects.has(nums[2 * i])) objects.set(nums[2 * i], { dict: t.slice(first + nums[2 * i + 1], i + 1 < n ? first + nums[2 * i + 3] : undefined), data: null }); }
  const at = (ref) => objects.get(+(/^\s*(\d+)\s+\d+\s+R/.exec(ref || '') || [])[1]) || null;
  /** What stands behind a name in a dictionary: another dictionary, given there or by its number. */
  const under = (dict, key) => { const i = dict.search(new RegExp(`/${key}(?![A-Za-z])`)); if (i < 0) return ''; const rest = dict.slice(i + key.length + 1).trimStart(); if (!rest.startsWith('<<')) { const o = at(rest); return o ? o.dict : ''; } let deep = 0; for (let k = 0; k < rest.length - 1; k++) { const two = rest.slice(k, k + 2); if (two === '<<') { deep++; k++; } else if (two === '>>') { deep--; k++; if (!deep) return rest.slice(0, k + 1); } } return rest; };
  const tables = new Map();
  const tableOf = (font) => {
    if (tables.has(font)) return tables.get(font); const ref = /\/ToUnicode\s+(\d+\s+\d+\s+R)/.exec(font.dict); const o = ref && at(ref[1]); const t = { map: new Map(), wide: /\/Type0\b/.test(font.dict) }; tables.set(font, t); if (!o || !o.data) return t; const c = o.data().toString('latin1');
    for (const [, body] of c.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const [, a, b] of body.matchAll(/<([\da-f]+)>\s*<([\da-f]+)>/gi)) t.map.set(parseInt(a, 16), utf16(b));
    for (const [, body] of c.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) for (const [, a, b, to, list] of body.matchAll(/<([\da-f]+)>\s*<([\da-f]+)>\s*(?:<([\da-f]+)>|\[([^\]]*)\])/gi)) { const lo = parseInt(a, 16); const hi = Math.min(parseInt(b, 16), lo + 65535); if (to) { const base = utf16(to.slice(0, -4)); const last = parseInt(to.slice(-4), 16); for (let k = lo; k <= hi; k++) t.map.set(k, base + String.fromCharCode(last + k - lo)); } else [...list.matchAll(/<([\da-f]+)>/gi)].forEach((x, k) => t.map.set(lo + k, utf16(x[1]))); }
    return t;
  };
  const codes = (tok) => (tok[0] === '<' ? Buffer.from(tok.slice(1, -1).replace(/\s/g, '').replace(/^((?:..)*.)$/, '$10'), 'hex') : Buffer.from(tok.slice(1, -1).replace(/\\(?:([0-7]{1,3})|\r?\n|([\s\S]))/g, (_, o, c) => (o ? String.fromCharCode(parseInt(o, 8) & 255) : c ? { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[c] || c : '')), 'latin1'));
  const read = (tok, table) => { const b = codes(tok); let t = ''; if (table && table.wide) { for (let i = 0; i + 1 < b.length; i += 2) t += table.map.get(b.readUInt16BE(i)) || ''; return t; } for (const x of b) t += (table && table.map.get(x)) || (x < 32 ? '' : new TextDecoder('windows-1252').decode(Uint8Array.of(x))); return t; };
  const pages = []; const walk = (dict, from, deep = 0) => { if (deep > 12 || pages.length > 400) return; const own = under(dict, 'Resources') || from; if (/\/Type\s*\/Pages\b/.test(dict) || /\/Kids\s*\[/.test(dict)) { for (const k of ((/\/Kids\s*\[([^\]]*)\]/.exec(dict) || [])[1] || '').match(/\d+\s+\d+\s+R/g) || []) { const o = at(k); if (o) walk(o.dict, own, deep + 1); } } else pages.push({ dict, own }); };
  const root = [...objects.values()].reverse().find((o) => /\/Type\s*\/Catalog\b/.test(o.dict)); const tree = root && at((/\/Pages\s+(\d+\s+\d+\s+R)/.exec(root.dict) || [])[1]); if (tree) walk(tree.dict, ''); if (!pages.length) for (const o of objects.values()) if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push({ dict: o.dict, own: under(o.dict, 'Resources') });
  let text = ''; let n = 0;
  for (const { dict, own } of pages) {
    if (text.length > most) break; n++; const fonts = new Map([...under(own, 'Font').matchAll(/\/([^\s/<>[\]()]+)\s+(\d+\s+\d+\s+R)/g)].map((m) => [m[1], at(m[2])])); const c = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(dict); const draw = c ? (c[1].match(/\d+\s+\d+\s+R/g) || []).map((r) => { const o = at(r); return o && o.data ? o.data().toString('latin1') : ''; }).join('\n') : '';
    let table = null; let args = []; let line = null; const nl = () => { if (text && !/\n$/.test(text)) text += '\n'; };
    for (const [tok] of draw.matchAll(/\((?:\\[\s\S]|[^\\()]|\((?:\\[\s\S]|[^\\()])*\))*\)|<[\da-fA-F\s]*>|\[|\]|\/[^\s/<>[\]()]+|[-+]?\d*\.?\d+|[A-Za-z'"*]+/g)) {
      if (!/^[A-Za-z'"]/.test(tok)) { args.push(tok); if (args.length > 4000) args = []; continue; }
      if (tok === 'Tf') { const f = args.filter((a) => a[0] === '/').pop(); const o = f && fonts.get(f.slice(1)); table = o ? tableOf(o) : null; } else if (tok === 'Td' || tok === 'TD') { if (Math.abs(Number(args[args.length - 1])) > 0.5) nl(); else if (text && !/\s$/.test(text)) text += ' '; } else if (tok === 'Tm') { const y = args[args.length - 1]; if (line !== null && y !== line) nl(); line = y; } else if (tok === 'T*' || tok === 'T') nl();
      else if (tok === 'Tj' || tok === "'" || tok === '"') { if (tok !== 'Tj') nl(); const t = args.filter((a) => /^[(<]/.test(a)).pop(); if (t) text += read(t, table); } else if (tok === 'TJ') { for (const a of args) if (/^[(<]/.test(a)) text += read(a, table); else if (Number(a) < -180 && !/\s$/.test(text)) text += ' '; }
      args = []; if (text.length > most) break;
    }
    text += '\n\n';
  }
  return { text, pages: pages.length, more: n < pages.length };
}
module.exports = { pdfWords };
