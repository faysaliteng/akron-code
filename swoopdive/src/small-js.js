'use strict';
/**
 * A small JavaScript of our own, for the programs an AI writes to play along with something fast (plays.js). It is read and carried out here, node by node, and is never
 * handed to the computer's own JavaScript: such a program can reach the functions it is given and nothing else, no file, no network, no other part of SwoopDive. It may wait
 * (for the next picture, for a time) in the middle of a line, it can be ended at any moment, and one that turns round without ever waiting is ended by itself.
 */
const WORDS = new Set('let const var function return if else for while do break continue of in new typeof true false null undefined switch case default throw try catch finally async await delete void class import export with yield instanceof'.split(' '));
const SIGNS = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<', '>>', '**', ...'{}()[];,<>+-*/%&|^!~?:=.'];
class Wrong extends Error {} // what the AI is told, with the line it stands in
const wrong = (text, line) => { const e = new Wrong(line ? `line ${line}: ${text}` : text); e.line = line; return e; };

function tokens(src, line0 = 1) {
  const out = []; let i = 0; let line = line0; let nl = false; const add = (k, v, more) => { out.push({ k, v, line, nl, ...more }); nl = false; };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') { line++; nl = true; i++; continue; } if (/\s/.test(c)) { i++; continue; }
    if (src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); const s = src.slice(i, e < 0 ? src.length : e); line += s.split('\n').length - 1; i = e < 0 ? src.length : e + 2; continue; }
    const n = /^(?:0x[\da-f]+|(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/i.exec(src.slice(i, i + 40)); if (n) { add('num', Number(n[0].replace(/_/g, ''))); i += n[0].length; continue; }
    const w = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(src.slice(i, i + 80)); if (w) { add(WORDS.has(w[0]) ? 'word' : 'id', w[0]); i += w[0].length; continue; }
    if (c === '"' || c === "'") { let s = ''; let j = i + 1; while (j < src.length && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') { const [t, m] = escaped(src, j); s += t; j = m; } else s += src[j++]; } if (src[j] !== c) throw wrong('a text has no end', line); add('str', s); i = j + 1; continue; }
    if (c === '`') {
      const parts = ['']; const codes = []; let j = i + 1; const at = line;
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') { const [t, m] = escaped(src, j); parts[parts.length - 1] += t; j = m; continue; }
        if (src.startsWith('${', j)) { let deep = 1; let e = j + 2; while (e < src.length && deep) { if (src[e] === '{') deep++; else if (src[e] === '}') deep--; else if (src[e] === '`') { e++; while (e < src.length && src[e] !== '`') e++; } e++; } codes.push([src.slice(j + 2, e - 1), line]); parts.push(''); j = e; continue; }
        if (src[j] === '\n') line++; parts[parts.length - 1] += src[j++];
      }
      if (src[j] !== '`') throw wrong('a text has no end', at); add('tpl', parts, { codes }); i = j + 1; continue;
    }
    const s = SIGNS.find((x) => src.startsWith(x, i)); if (!s) throw wrong(`"${c}" is not understood`, line);
    if (s === '/' && regexHere(out[out.length - 1])) throw wrong('regular expressions are not known here: use includes, startsWith, split or indexOf', line);
    add('sign', s === '?.' && /\d/.test(src[i + 2] || '') ? '?' : s); i += s === '?.' && /\d/.test(src[i + 2] || '') ? 1 : s.length;
  }
  add('end', ''); return out;
}
const regexHere = (t) => !t || (t.k === 'sign' && ![')', ']', '}', '++', '--'].includes(t.v)) || (t.k === 'word' && !['true', 'false', 'null', 'undefined'].includes(t.v));
function escaped(s, i) { const c = s[i + 1]; if (c === 'u') { const m = /^\\u(?:\{([\da-f]+)\}|([\da-f]{4}))/i.exec(s.slice(i, i + 12)); if (m) return [String.fromCodePoint(parseInt(m[1] || m[2], 16)), i + m[0].length]; } return [{ n: '\n', t: '\t', r: '\r', 0: '\0', '\n': '' }[c] ?? c, i + 2]; }

const POWER = { '??': 1, '||': 2, '&&': 3, '|': 4, '^': 5, '&': 6, '==': 7, '!=': 7, '===': 7, '!==': 7, '<': 8, '>': 8, '<=': 8, '>=': 8, in: 8, instanceof: 8, '<<': 9, '>>': 9, '>>>': 9, '+': 10, '-': 10, '*': 11, '/': 11, '%': 11, '**': 12 };
const GIVES = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);
function parse(src, line0) {
  const T = tokens(src, line0); let p = 0; const t = () => T[p]; const is = (v, k = null) => T[p].v === v && (k ? T[p].k === k : T[p].k === 'sign' || T[p].k === 'word');
  const eat = (v) => (is(v) ? T[p++] : null); const need = (v) => { if (!is(v)) throw wrong(T[p].k === 'end' ? `the program ends where "${v}" is missing` : `"${v}" is missing before "${show(T[p])}"`, T[p].line); return T[p++]; }; const show = (x) => (x.k === 'tpl' ? '`' : String(x.v)).slice(0, 30);
  const end = () => { if (eat(';') || is('}') || t().nl || t().k === 'end') return; throw wrong(`"${show(t())}" is not expected here`, t().line); }; const name = () => { if (t().k !== 'id' && !['of', 'async'].includes(t().v)) throw wrong(`a name is missing before "${show(t())}"`, t().line); return T[p++].v; };
  /** What is on the left of =: a name, or the parts of a list or of a thing. */
  function pattern() {
    const line = t().line;
    if (eat('[')) { const list = []; while (!is(']')) { if (eat(',')) { list.push(null); continue; } if (eat('...')) list.push({ t: 'rest', of: pattern() }); else list.push(given()); if (!is(']')) need(','); } need(']'); return { t: 'list', list, line }; }
    if (eat('{')) { const list = []; while (!is('}')) { if (eat('...')) list.push({ rest: pattern() }); else { const k = key(); const of = eat(':') ? pattern() : { t: 'name', v: k.v, line }; list.push({ key: k, of: eat('=') ? { t: 'or', of, or: assign() } : of }); } if (!is('}')) need(','); } need('}'); return { t: 'thing', list, line }; }
    return { t: 'name', v: name(), line };
  }
  const given = () => { const of = pattern(); return eat('=') ? { t: 'or', of, or: assign() } : of; };
  function key() { const x = t(); if (eat('[')) { const e = assign(); need(']'); return { t: 'code', e }; } if (!['id', 'word', 'str', 'num'].includes(x.k)) throw wrong(`"${show(x)}" is not expected here`, x.line); p++; return { t: 'key', v: String(x.v), id: x.k === 'id', line: x.line }; }
  const params = () => { const l = []; need('('); while (!is(')')) { l.push(eat('...') ? { t: 'rest', of: pattern() } : given()); if (!is(')')) need(','); } need(')'); return l; };
  const body = (line) => (is('{') ? block() : { t: 'return', e: assign(), line });
  /** Does the bracket that opens here belong to an arrow function? */
  function arrow() { if (t().k === 'id' && T[p + 1].v === '=>' && T[p + 1].k === 'sign') return 'one'; if (!is('(')) return ''; let d = 0; for (let i = p; i < T.length; i++) { if (T[i].k !== 'sign') continue; if ('([{'.includes(T[i].v) && T[i].v.length === 1) d++; else if (')]}'.includes(T[i].v) && T[i].v.length === 1 && --d === 0) return T[i + 1].k === 'sign' && T[i + 1].v === '=>' ? 'list' : ''; } return ''; }
  function assign() {
    if (is('async') && !T[p + 1].nl) p++; if (is('yield')) throw wrong('yield is not known here', t().line); const how = arrow(); const line = t().line;
    if (how) { const list = how === 'one' ? [{ t: 'name', v: name(), line }] : params(); need('=>'); return { t: 'fn', list, body: body(line), line }; }
    const a = pick(); const o = t(); if (o.k !== 'sign' || !GIVES.has(o.v)) return a; p++; const to = o.v === '=' ? target(a) : a; if (o.v !== '=' && !['id', 'get'].includes(a.t)) throw wrong('nothing can be put there', o.line); return { t: 'put', op: o.v.slice(0, -1), to, e: assign(), line: o.line };
  }
  function target(a) {
    if (a.t === 'id') return { t: 'name', v: a.v, line: a.line }; if (a.t === 'get' && !a.maybe) return a;
    if (a.t === 'arr') return { t: 'list', list: a.list.map((x) => (x.t === 'spread' ? { t: 'rest', of: target(x.e) } : target(x))), line: a.line }; if (a.t === 'put' && !a.op) return { t: 'or', of: a.to, or: a.e };
    if (a.t === 'obj') return { t: 'thing', list: a.list.map((x) => (x.spread ? { rest: target(x.spread) } : { key: x.key, of: target(x.e) })), line: a.line }; throw wrong('nothing can be put there', a.line);
  }
  function pick() { const c = two(0); if (!eat('?')) return c; const a = assign(); need(':'); return { t: 'pick', c, a, b: assign(), line: c.line }; }
  let noIn = false;
  function two(least) {
    let a = one(); for (;;) { const o = t(); const w = (o.k === 'sign' || o.k === 'word') && !(noIn && o.v === 'in') && Object.prototype.hasOwnProperty.call(POWER, o.v) ? POWER[o.v] : 0; if (!w || w <= least) return a; p++; const b = two(o.v === '**' ? w - 1 : w); a = ['&&', '||', '??'].includes(o.v) ? { t: 'logic', op: o.v, a, b, line: o.line } : { t: 'two', op: o.v, a, b, line: o.line }; }
  }
  function one() {
    const o = t(); if (o.k === 'word' && o.v === 'await') { p++; return one(); }
    if ((o.k === 'sign' && ['!', '-', '+', '~'].includes(o.v)) || (o.k === 'word' && ['typeof', 'void', 'delete'].includes(o.v))) { p++; const e = one(); if (o.v === 'delete' && e.t !== 'get') throw wrong('delete is for a part of a thing', o.line); return { t: o.v === 'delete' ? 'del' : 'one', op: o.v, e, line: o.line }; }
    if (o.k === 'sign' && ['++', '--'].includes(o.v)) { p++; const e = one(); if (!['id', 'get'].includes(e.t)) throw wrong('nothing can be put there', o.line); return { t: 'step', by: o.v === '++' ? 1 : -1, to: e, first: true, line: o.line }; }
    let e = calls(base()); const q = t(); if (q.k === 'sign' && ['++', '--'].includes(q.v) && !q.nl) { p++; if (!['id', 'get'].includes(e.t)) throw wrong('nothing can be put there', q.line); e = { t: 'step', by: q.v === '++' ? 1 : -1, to: e, first: false, line: q.line }; } return e;
  }
  const args = () => { const l = []; while (!is(')')) { l.push(eat('...') ? { t: 'spread', e: assign() } : assign()); if (!is(')')) need(','); } need(')'); return l; };
  function calls(a) {
    for (;;) {
      const line = t().line;
      if (eat('?.')) { if (eat('(')) a = { t: 'call', f: a, args: args(), maybe: true, line }; else if (eat('[')) { const k = all(); need(']'); a = { t: 'get', o: a, k, maybe: true, line }; } else a = { t: 'get', o: a, k: { t: 'val', v: word() }, maybe: true, line }; continue; }
      if (eat('.')) { a = { t: 'get', o: a, k: { t: 'val', v: word() }, line }; continue; } if (is('[')) { p++; const k = all(); need(']'); a = { t: 'get', o: a, k, line }; continue; }
      if (is('(')) { p++; a = { t: 'call', f: a, args: args(), line }; continue; } return a;
    }
  }
  const word = () => { if (!['id', 'word'].includes(t().k)) throw wrong(`a name is missing before "${show(t())}"`, t().line); return T[p++].v; };
  function base() {
    const x = t(); const line = x.line;
    if (x.k === 'num' || x.k === 'str') { p++; return { t: 'val', v: x.v, line }; } if (x.k === 'tpl') { p++; return { t: 'text', parts: x.v, codes: x.codes.map(([s, l]) => { const q = parse(`(${s})`, l); return q.list[0].e; }), line }; } if (x.k === 'id' || x.v === 'of') { p++; return { t: 'id', v: x.v, line }; }
    if (eat('(')) { const was = noIn; noIn = false; const e = all(); noIn = was; need(')'); return e; }
    if (eat('[')) { const list = []; while (!is(']')) { if (is(',')) { p++; list.push({ t: 'val', v: undefined }); continue; } list.push(eat('...') ? { t: 'spread', e: assign() } : assign()); if (!is(']')) need(','); } need(']'); return { t: 'arr', list, line }; }
    if (eat('{')) {
      const list = []; while (!is('}')) {
        if (eat('...')) list.push({ spread: assign() }); else { if (is('async') && !['sign', 'end'].includes(T[p + 1].k)) p++; const k = key(); if (is('(')) { const l = params(); list.push({ key: k, e: { t: 'fn', list: l, body: block(), line } }); } else if (eat(':')) list.push({ key: k, e: assign() }); else { if (!k.id) throw wrong('":" is missing', t().line); const id = { t: 'id', v: k.v, line }; list.push({ key: k, e: eat('=') ? { t: 'put', op: '', to: { t: 'name', v: k.v, line }, e: assign(), line } : id }); } }
        if (!is('}')) need(',');
      } need('}'); return { t: 'obj', list, line };
    }
    if (x.k === 'word') {
      if (['true', 'false', 'null', 'undefined'].includes(x.v)) { p++; return { t: 'val', v: { true: true, false: false, null: null, undefined }[x.v], line }; }
      if (x.v === 'function') { p++; if (is('*')) throw wrong('function* is not known here', line); if (t().k === 'id') p++; const l = params(); return { t: 'fn', list: l, body: block(), line }; }
      if (x.v === 'new') { p++; const what = name(); return { t: 'new', what, args: eat('(') ? args() : [], line }; }
      if (['class', 'import', 'export', 'with', 'yield'].includes(x.v)) throw wrong(`${x.v} is not known here`, line);
    }
    throw wrong(x.k === 'end' ? 'the program ends in the middle' : `"${show(x)}" is not expected here`, line);
  }
  const all = () => { const e = assign(); if (!is(',')) return e; const list = [e]; while (eat(',')) list.push(assign()); return { t: 'row', list, line: e.line }; };
  function block() { const line = need('{').line; const list = []; while (!is('}')) { if (t().k === 'end') throw wrong('a "}" is missing at the end', line); list.push(line1()); } need('}'); return { t: 'block', list, line }; }
  function names() { const kind = T[p++].v; const list = []; do { const to = pattern(); list.push({ to, e: eat('=') ? assign() : null }); } while (eat(',')); return { t: 'names', kind, list, line: t().line }; }
  function line1() {
    const x = t(); const line = x.line;
    if (is('{')) return block(); if (eat(';')) return { t: 'block', list: [], line };
    if (x.k === 'word') switch (x.v) {
      case 'let': case 'const': case 'var': { const n = names(); end(); return n; }
      case 'async': if (T[p + 1].v !== 'function') break; p++; // falls through
      case 'function': { p++; if (is('*')) throw wrong('function* is not known here', line); const v = name(); const l = params(); return { t: 'def', v, fn: { t: 'fn', list: l, body: block(), line }, line }; }
      case 'if': { p++; need('('); const c = all(); need(')'); const a = line1(); return { t: 'if', c, a, b: eat('else') ? line1() : null, line }; }
      case 'while': { p++; need('('); const c = all(); need(')'); return { t: 'loop', c, body: line1(), line }; }
      case 'do': { p++; const b = line1(); need('while'); need('('); const c = all(); need(')'); eat(';'); return { t: 'loop', c, body: b, once: true, line }; }
      case 'for': {
        p++; eat('await'); need('('); let init = null; noIn = true;
        if (['let', 'const', 'var'].includes(t().v) && t().k === 'word') { const kind = t().v; const at = p; p++; const to = pattern(); if (is('of') || t().v === 'of' || is('in')) { const keys = t().v === 'in'; p++; noIn = false; const e = keys ? all() : assign(); need(')'); return { t: 'each', kind, to, e, keys, body: line1(), line }; } p = at; init = names(); } else if (!is(';')) { init = { t: 'do', e: all(), line }; if (t().v === 'of' || is('in')) throw wrong('write for (const x of …)', line); }
        noIn = false; need(';'); const c = is(';') ? null : all(); need(';'); const step = is(')') ? null : all(); need(')'); return { t: 'for', init, c, step, body: line1(), line };
      }
      case 'return': { p++; const e = is(';') || is('}') || t().nl || t().k === 'end' ? null : all(); end(); return { t: 'return', e, line }; }
      case 'break': case 'continue': p++; if (t().k === 'id' && !t().nl) throw wrong('a loop has no name here', line); end(); return { t: x.v, line };
      case 'throw': { p++; const e = all(); end(); return { t: 'throw', e, line }; }
      case 'try': { p++; const b = block(); let to = null; let c = null; if (eat('catch')) { if (eat('(')) { to = pattern(); need(')'); } c = block(); } return { t: 'try', b, to, c, f: eat('finally') ? block() : null, line }; }
      case 'switch': { p++; need('('); const e = all(); need(')'); need('{'); const list = []; while (!is('}')) { const c = eat('default') ? null : (need('case'), all()); need(':'); const l = []; while (!is('}') && !is('case') && !is('default')) l.push(line1()); list.push({ c, l }); } need('}'); return { t: 'switch', e, list, line }; }
      default:
    }
    const e = all(); end(); return { t: 'do', e, line };
  }
  const list = []; while (t().k !== 'end') list.push(line1()); return { t: 'block', list, line: 1 };
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k); const thing = (o = {}) => Object.assign(Object.create(null), o);
class Fn { constructor(node, env) { this.node = node; this.env = env; } } /** One of ours: `f(args)`, or `g`, one that may call back or wait. */ class Own { constructor(f, g = null) { this.f = f; this.g = g; } }
class Env { constructor(up) { this.up = up; this.v = new Map(); } }
const BREAK = { b: 1 }; const NEXT = { n: 1 }; const MOST = 1e5; const LONG = 1e6; const callable = (f) => f instanceof Fn || f instanceof Own;
const textOf = (v, deep = 0) => { if (typeof v === 'string') return v; if (v === null || typeof v !== 'object') return typeof v === 'number' && !Number.isInteger(v) ? String(Math.round(v * 1000) / 1000) : String(v); if (callable(v)) return 'function'; if (deep > 3) return '…'; if (Array.isArray(v)) return `[${v.slice(0, 60).map((x) => textOf(x, deep + 1)).join(', ')}]`; if (v instanceof Map) return textOf([...v.entries()], deep); if (v instanceof Set) return textOf([...v], deep); return `{${Object.keys(v).slice(0, 40).map((k) => `${k}: ${textOf(v[k], deep + 1)}`).join(', ')}}`; };
const plainText = (v) => (typeof v === 'string' ? v : v === null || typeof v !== 'object' ? String(v) : Array.isArray(v) ? v.map((x) => (x == null ? '' : plainText(x))).join(',') : textOf(v)); const sized = (s) => { if (s.length > LONG) throw wrong('a text has become too long'); return s; };
const prim = (v) => (v !== null && typeof v === 'object' ? plainText(v) : v); const at = (n, len, or) => (n === undefined ? or : n < 0 ? Math.max(0, len + Math.trunc(n)) : Math.min(len, Math.trunc(n) || 0));
const TWO = { '+': (a, b) => { const x = prim(a); const y = prim(b); const r = x + y; return typeof r === 'string' ? sized(r) : r; }, '-': (a, b) => prim(a) - prim(b), '*': (a, b) => prim(a) * prim(b), '/': (a, b) => prim(a) / prim(b), '%': (a, b) => prim(a) % prim(b), '**': (a, b) => prim(a) ** prim(b), '<': (a, b) => prim(a) < prim(b), '>': (a, b) => prim(a) > prim(b), '<=': (a, b) => prim(a) <= prim(b), '>=': (a, b) => prim(a) >= prim(b),
  '===': (a, b) => a === b, '!==': (a, b) => a !== b, '==': (a, b) => (a === null || b === null || typeof a !== 'object' ? a : prim(a)) == (a !== null && typeof a === 'object' && b !== null && typeof b === 'object' ? (a === b ? prim(a) : NaN) : b), '!=': (a, b) => !TWO['=='](a, b), '&': (a, b) => prim(a) & prim(b), '|': (a, b) => prim(a) | prim(b), '^': (a, b) => prim(a) ^ prim(b), '<<': (a, b) => prim(a) << prim(b), '>>': (a, b) => prim(a) >> prim(b), '>>>': (a, b) => prim(a) >>> prim(b),
  in: (k, o) => (o && typeof o === 'object' ? (o instanceof Map || o instanceof Set ? o.has(k) : has(o, String(k))) : false), instanceof: () => { throw wrong('instanceof is not known here'); } };
const list1 = (v, line) => { if (Array.isArray(v)) return v; if (typeof v === 'string' || v instanceof Set || v instanceof Map) return [...v].map((x) => (Array.isArray(x) ? [...x] : x)); throw wrong(`${v === undefined ? 'undefined' : textOf(v).slice(0, 40)} is not a list`, line); };

/** What a list, a text and a number can do. The ones with a function for each part are carried out like the program itself, so that this may wait as well. */
const LIST = {
  push: (a, ...v) => { if (a.length + v.length > MOST) throw wrong('a list has become too long'); return a.push(...v); }, pop: (a) => a.pop(), shift: (a) => a.shift(), unshift: (a, ...v) => { if (a.length + v.length > MOST) throw wrong('a list has become too long'); return a.unshift(...v); }, slice: (a, x, y) => a.slice(x, y), splice: (a, x, n = a.length, ...v) => a.splice(x, n, ...v), concat: (a, ...v) => a.concat(...v), join: (a, s = ',') => sized(a.map((x) => (x == null ? '' : plainText(x))).join(String(s))), reverse: (a) => a.reverse(), toReversed: (a) => [...a].reverse(),
  indexOf: (a, v, i) => a.indexOf(v, i || 0), lastIndexOf: (a, v) => a.lastIndexOf(v), includes: (a, v) => a.includes(v), fill: (a, v, x, y) => a.fill(v, x, y), flat: (a, n = 1) => a.flat(Math.min(5, n)), at: (a, i) => a[i < 0 ? a.length + i : i], keys: (a) => a.map((_, i) => i), values: (a) => [...a], entries: (a) => a.map((x, i) => [i, x]),
};
const EACH = {
  * map(a, call, f) { const o = []; for (let i = 0; i < a.length; i++) o.push(yield* call(f, [a[i], i, a])); return o; }, * forEach(a, call, f) { for (let i = 0; i < a.length; i++) yield* call(f, [a[i], i, a]); }, * filter(a, call, f) { const o = []; for (let i = 0; i < a.length; i++) { const x = a[i]; if (yield* call(f, [x, i, a])) o.push(x); } return o; }, * flatMap(a, call, f) { const o = []; for (let i = 0; i < a.length; i++) { const x = yield* call(f, [a[i], i, a]); if (Array.isArray(x)) o.push(...x); else o.push(x); } return o; },
  * find(a, call, f) { for (let i = 0; i < a.length; i++) { const x = a[i]; if (yield* call(f, [x, i, a])) return x; } return undefined; }, * findIndex(a, call, f) { for (let i = 0; i < a.length; i++) if (yield* call(f, [a[i], i, a])) return i; return -1; }, * findLast(a, call, f) { for (let i = a.length - 1; i >= 0; i--) { const x = a[i]; if (yield* call(f, [x, i, a])) return x; } return undefined; }, * findLastIndex(a, call, f) { for (let i = a.length - 1; i >= 0; i--) if (yield* call(f, [a[i], i, a])) return i; return -1; },
  * some(a, call, f) { for (let i = 0; i < a.length; i++) if (yield* call(f, [a[i], i, a])) return true; return false; }, * every(a, call, f) { for (let i = 0; i < a.length; i++) if (!(yield* call(f, [a[i], i, a]))) return false; return true; },
  * reduce(a, call, f, ...first) { let i = 0; let v = first.length ? first[0] : a[i++]; for (; i < a.length; i++) v = yield* call(f, [v, a[i], i, a]); return v; }, * reduceRight(a, call, f, ...first) { let i = a.length - 1; let v = first.length ? first[0] : a[i--]; for (; i >= 0; i--) v = yield* call(f, [v, a[i], i, a]); return v; },
  * sort(a, call, f) { const s = yield* sorted(a, call, f); for (let i = 0; i < s.length; i++) a[i] = s[i]; return a; }, * toSorted(a, call, f) { return yield* sorted([...a], call, f); },
};
function* sorted(a, call, f) {
  if (a.length < 2) return [...a]; const m = a.length >> 1; const l = yield* sorted(a.slice(0, m), call, f); const r = yield* sorted(a.slice(m), call, f); const o = []; let i = 0; let j = 0;
  while (i < l.length && j < r.length) { const d = f ? Number(yield* call(f, [l[i], r[j]])) : plainText(l[i]) <= plainText(r[j]) ? -1 : 1; o.push(d > 0 ? r[j++] : l[i++]); } while (i < l.length) o.push(l[i++]); while (j < r.length) o.push(r[j++]); return o;
}
const TEXT = { slice: (s, a, b) => s.slice(a, b), substring: (s, a, b) => s.substring(a, b), split: (s, x, n) => (x === undefined ? [s] : s.split(String(x), n ?? MOST)), trim: (s) => s.trim(), trimStart: (s) => s.trimStart(), trimEnd: (s) => s.trimEnd(), toLowerCase: (s) => s.toLowerCase(), toUpperCase: (s) => s.toUpperCase(), includes: (s, x, i) => s.includes(String(x), i), indexOf: (s, x, i) => s.indexOf(String(x), i), lastIndexOf: (s, x) => s.lastIndexOf(String(x)), startsWith: (s, x, i) => s.startsWith(String(x), i), endsWith: (s, x) => s.endsWith(String(x)), charAt: (s, i) => s.charAt(i), charCodeAt: (s, i) => s.charCodeAt(i), at: (s, i) => s.at(i),
  padStart: (s, n, x = ' ') => sized(s.padStart(Math.min(n, LONG), String(x))), padEnd: (s, n, x = ' ') => sized(s.padEnd(Math.min(n, LONG), String(x))), repeat: (s, n) => { if (!(n >= 0) || s.length * n > LONG) throw wrong('a text has become too long'); return s.repeat(n); }, replace: (s, a, b) => sized(s.split(String(a)).length < 2 ? s : s.slice(0, s.indexOf(String(a))) + String(b) + s.slice(s.indexOf(String(a)) + String(a).length)), replaceAll: (s, a, b) => sized(s.split(String(a)).join(String(b))), concat: (s, ...v) => sized(s + v.map(plainText).join('')), toString: (s) => s, localeCompare: (s, x) => (s < String(x) ? -1 : s > String(x) ? 1 : 0) };
const NUMBER = { toFixed: (n, d = 0) => n.toFixed(Math.max(0, Math.min(20, d))), toString: (n, r = 10) => n.toString(r), valueOf: (n) => n };
const MAP = { get: (m, k) => m.get(k), set: (m, k, v) => { if (m.size >= MOST) throw wrong('a map has become too long'); m.set(k, v); return m; }, has: (m, k) => m.has(k), delete: (m, k) => m.delete(k), clear: (m) => m.clear(), keys: (m) => [...m.keys()], values: (m) => [...m.values()], entries: (m) => [...m.entries()] }; const SET = { add: (m, k) => { if (m.size >= MOST) throw wrong('a set has become too long'); m.add(k); return m; }, has: MAP.has, delete: MAP.delete, clear: MAP.clear, values: (m) => [...m], keys: (m) => [...m] };
const kindOf = (o) => (typeof o === 'string' ? TEXT : typeof o === 'number' ? NUMBER : Array.isArray(o) ? LIST : o instanceof Map ? MAP : o instanceof Set ? SET : null);
/** A part of a thing: one of its own, or something its kind can do. Nothing that JavaScript itself hangs on every thing can be reached. */
function get(o, k, line) {
  if (o === null || o === undefined) throw wrong(`${o} has no ${textOf(k).slice(0, 30)}: there was nothing there`, line);
  if (typeof o === 'string') { if (k === 'length') return o.length; if (typeof k === 'number' || /^\d+$/.test(String(k))) return o[k]; } else if (Array.isArray(o)) { if (k === 'length') return o.length; if (typeof k === 'number' || /^\d+$/.test(String(k))) return has(o, k) ? o[k] : undefined; } else if ((o instanceof Map || o instanceof Set) && k === 'size') return o.size;
  const kind = kindOf(o); if (kind) { const n = String(k); if (kind === LIST && has(EACH, n)) return new Own(null, function* own(args, call) { if (n.endsWith('sort') || n === 'toSorted' ? args[0] !== undefined && !callable(args[0]) : !callable(args[0])) throw wrong(`${n} needs a function`); return yield* EACH[n](o, call, ...args); }); if ((o instanceof Map || o instanceof Set) && n === 'forEach') return new Own(null, function* own(args, call) { for (const [a, b] of o instanceof Map ? [...o] : [...o].map((x) => [x, x])) yield* call(args[0], [b, a, o]); }); return has(kind, n) ? new Own((args) => kind[n](o, ...args)) : undefined; }
  if (typeof o !== 'object' || callable(o)) return undefined; const n = String(k); if (has(o, n)) return o[n]; if (n === 'hasOwnProperty') return new Own((a) => has(o, String(a[0]))); if (n === 'toString') return new Own(() => textOf(o)); return undefined;
}
function put(o, k, v, line) {
  if (o === null || o === undefined) throw wrong(`${textOf(k).slice(0, 30)} cannot be put into ${o}`, line);
  if (Array.isArray(o)) { if (k === 'length') { o.length = Math.min(o.length, Math.max(0, Number(v) || 0)); return; } const i = Number(k); if (!Number.isInteger(i) || i < 0 || i > MOST) throw wrong(`a list has no place ${textOf(k).slice(0, 20)}`, line); o[i] = v; return; }
  if (typeof o !== 'object' || callable(o) || o instanceof Map || o instanceof Set || Object.isFrozen(o)) throw wrong(`${textOf(k).slice(0, 30)} cannot be put there`, line); if (k === '__proto__') throw wrong('that name is taken', line); o[String(k)] = v;
}
const nums = (a) => a.map((x) => Number(prim(x)));
const MATH = thing({ PI: Math.PI, E: Math.E, SQRT2: Math.SQRT2, LN2: Math.LN2, LN10: Math.LN10 }); for (const n of ['abs', 'min', 'max', 'round', 'floor', 'ceil', 'trunc', 'sign', 'sqrt', 'cbrt', 'pow', 'exp', 'log', 'log2', 'log10', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'hypot', 'random']) MATH[n] = new Own((a) => Math[n](...nums(a))); Object.freeze(MATH);
const inner = (v, deep = 0) => { if (v === null || typeof v !== 'object' || callable(v)) return typeof v === 'function' ? undefined : v; if (deep > 12) return null; if (Array.isArray(v)) return v.map((x) => inner(x, deep + 1)); const o = thing(); for (const k of Object.keys(v)) o[k] = inner(v[k], deep + 1); return o; };
const outer = (v, deep = 0) => { if (v === null || typeof v !== 'object') return v; if (callable(v) || deep > 12) return undefined; if (Array.isArray(v)) return v.map((x) => outer(x, deep + 1)); if (v instanceof Map) return outer([...v.entries()], deep); if (v instanceof Set) return outer([...v], deep); const o = {}; for (const k of Object.keys(v)) if (k !== '__proto__') o[k] = outer(v[k], deep + 1); return o; };
const isNum = (v) => typeof v === 'number';
const BASE = {
  Math: MATH, NaN, Infinity, parseFloat: new Own((a) => parseFloat(plainText(a[0]))), parseInt: new Own((a) => parseInt(plainText(a[0]), a[1])), isNaN: new Own((a) => Number.isNaN(Number(prim(a[0])))), isFinite: new Own((a) => Number.isFinite(Number(prim(a[0])))), String: new Own((a) => (a.length ? plainText(a[0]) : '')), Boolean: new Own((a) => !!a[0]),
  Number: thing({ isFinite: new Own((a) => isNum(a[0]) && Number.isFinite(a[0])), isInteger: new Own((a) => Number.isInteger(a[0])), isNaN: new Own((a) => Number.isNaN(a[0])), parseFloat: new Own((a) => parseFloat(plainText(a[0]))), parseInt: new Own((a) => parseInt(plainText(a[0]), a[1])), MAX_VALUE: Number.MAX_VALUE, MAX_SAFE_INTEGER: Number.MAX_SAFE_INTEGER, EPSILON: Number.EPSILON, POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity }),
  Object: Object.freeze(thing({ keys: new Own((a) => Object.keys(a[0] || {})), values: new Own((a) => Object.keys(a[0] || {}).map((k) => a[0][k])), entries: new Own((a) => Object.keys(a[0] || {}).map((k) => [k, a[0][k]])), assign: new Own((a) => { for (const x of a.slice(1)) if (x && typeof x === 'object') for (const k of Object.keys(x)) put(a[0], k, x[k]); return a[0]; }), fromEntries: new Own((a) => { const o = thing(); for (const [k, v] of list1(a[0])) put(o, k, v); return o; }), freeze: new Own((a) => a[0]) })),
  Array: Object.freeze(thing({ isArray: new Own((a) => Array.isArray(a[0])), of: new Own((a) => [...a]), from: new Own(null, function* from(a, call) { const x = a[0]; const l = x && typeof x === 'object' && !Array.isArray(x) && !(x instanceof Map) && !(x instanceof Set) ? Array.from({ length: Math.min(MOST, Number(x.length) || 0) }) : [...list1(x)]; return a[1] ? yield* EACH.map(l, call, a[1]) : l; }) })),
  JSON: Object.freeze(thing({ stringify: new Own((a) => JSON.stringify(outer(a[0]), null, a[2])), parse: new Own((a) => inner(JSON.parse(plainText(a[0])))) })),
};
const NEW = { Map: (a) => new Map(a[0] ? list1(a[0]) : []), Set: (a) => new Set(a[0] ? list1(a[0]) : []), Array: (a) => (a.length === 1 && isNum(a[0]) ? Array.from({ length: Math.min(MOST, a[0]) }) : [...a]), Error: (a) => thing({ message: plainText(a[0] ?? '') }), Object: () => thing() };

/**
 * @param {string} src
 * @param {object} o
 * @param {Record<string, Function>} o.gives  what the program can call: (...args) → a value, or a promise that it waits for
 * @param {string} [o.first]  `state = "b"`: with this value that name of the first row begins, instead of the one that stands in the program
 * @param {number} [o.most]   so many steps without waiting once, or looking at the clock, are too many
 * @param {number} [o.breath] after so many steps the rest of SwoopDive has its turn
 */
function program(src, { gives = {}, first = '', most = 4e6, breath = 3e4, rest = () => new Promise((r) => { setTimeout(r, 0); }) } = {}) {
  const tree = parse(String(src)); const base = new Env(null); const top = new Env(base); let steps = 0; let since = 0; let over = null; let wake = null; let deep = 0;
  const begins = new Map(); if (first) for (const n of parse(String(first)).list) { const e = n.t === 'do' ? n.e : null; const k = e && e.t === 'put' && !e.op && e.to.t === 'name' ? e.to.v : ''; if (!k || !tree.list.some((x) => x.t === 'names' && x.list.some((y) => y.to.t === 'name' && y.to.v === k))) throw wrong(`it does not begin with a name ${k ? `"${k}"` : 'like that'}: write let ${k || 'state'} = … as a line of its own in the program, outside of every function`); begins.set(k, e.e); }
  for (const [k, v] of Object.entries(BASE)) base.v.set(k, { v: k === 'Number' ? Object.assign(new Own((a) => (a.length ? Number(prim(a[0])) : 0)), { parts: v }) : v, fixed: true }); for (const [k, f] of Object.entries(gives)) base.v.set(k, { v: typeof f === 'function' ? new Own(null, function* own(args) { const r = f(...args.map((x) => outer(x))); if (!r || typeof r.then !== 'function') { if (k === 'now') steps = 0; /* it minds the time by itself */ return inner(r); } steps = 0; since = 0; const v = yield r; return inner(v); }) : inner(f), fixed: true });
  const find = (env, k) => { for (let e = env; e; e = e.up) { const x = e.v.get(k); if (x) return x; } return null; };
  const read = (env, k, line) => { const x = find(env, k); if (!x) throw wrong(`there is no "${k}"`, line); if (x.unset) throw wrong(`"${k}" is used before it is there`, line); return x.v; };
  function* tick() { if (over) throw over; if (++since > breath) { since = 0; yield rest(); if (over) throw over; } if (++steps > most) throw wrong('the program turns round without waiting: put next() or wait(ms) into the loop, or now() where it only reckons'); }
  function* call(f, args, line) {
    yield* tick(); if (f instanceof Own) { try { return f.g ? yield* f.g(args, call) : f.f(args); } catch (e) { if (e instanceof Wrong && !e.line && line) throw wrong(e.message, line); if (e instanceof Wrong || e === over || e.thrown) throw e; throw wrong(String((e && e.message) || e), line); } }
    if (!(f instanceof Fn)) throw wrong(`${f === undefined ? 'undefined' : textOf(f).slice(0, 40)} is not a function`, line);
    if (++deep > 120) { deep = 0; throw wrong('the functions call each other without an end', line); } const env = new Env(f.env); let i = 0; for (const a of f.node.list) { if (a.t === 'rest') yield* bind(a.of, args.slice(i), env, 'let'); else yield* bind(a, args[i++], env, 'let'); }
    try { const r = yield* exec(f.node.body, env); return r && r.ret ? r.v : undefined; } finally { deep = Math.max(0, deep - 1); }
  }
  /** Puts a value where the left side says. `kind`: new names; otherwise into what is there already. */
  function* bind(to, v, env, kind) {
    if (to.t === 'or') { yield* bind(to.of, v === undefined ? yield* ev(to.or, env) : v, env, kind); return; }
    if (to.t === 'name') { if (kind) { if (env === top && begins.has(to.v)) { const e = begins.get(to.v); begins.delete(to.v); v = yield* ev(e, env); } env.v.set(to.v, { v, fixed: kind === 'const' }); return; } const x = find(env, to.v); if (!x) throw wrong(`there is no "${to.v}": write let ${to.v} = …`, to.line); if (x.fixed) throw wrong(`"${to.v}" is a const and cannot be changed`, to.line); x.v = v; x.unset = false; return; }
    if (to.t === 'get') { put(yield* ev(to.o, env), yield* ev(to.k, env), v, to.line); return; }
    if (to.t === 'list') { const l = list1(v, to.line); let i = 0; for (const x of to.list) { if (x === null) i++; else if (x.t === 'rest') yield* bind(x.of, l.slice(i), env, kind); else yield* bind(x, l[i++], env, kind); } return; }
    if (v === null || v === undefined) throw wrong(`${v} has no parts`, to.line); const used = []; for (const x of to.list) { if (x.rest) { const o = thing(); for (const k of Object.keys(v)) if (!used.includes(k)) o[k] = v[k]; yield* bind(x.rest, o, env, kind); } else { const k = x.key.t === 'code' ? yield* ev(x.key.e, env) : x.key.v; used.push(String(k)); yield* bind(x.of, get(v, k, to.line), env, kind); } }
  }
  function* values(list, env) { const o = []; for (const x of list) if (x.t === 'spread') o.push(...list1(yield* ev(x.e, env), x.line)); else o.push(yield* ev(x, env)); return o; }
  function* ev(n, env) {
    switch (n.t) {
      case 'val': return n.v; case 'id': return read(env, n.v, n.line);
      case 'get': { const o = yield* ev(n.o, env); if (n.maybe && (o === null || o === undefined)) return undefined; if (n.o.maybe && (o === null || o === undefined)) return undefined; const k = n.k.t === 'val' ? n.k.v : yield* ev(n.k, env); return o instanceof Own && o.parts ? get(o.parts, k, n.line) : get(o, k, n.line); }
      case 'call': { const f = yield* ev(n.f, env); if ((n.maybe || n.f.maybe) && (f === null || f === undefined)) return undefined; if (f === undefined && n.f.t === 'get') throw wrong(`"${n.f.k.v ?? 'that'}" is not known there`, n.line); return yield* call(f, yield* values(n.args, env), n.line); }
      case 'two': { const a = yield* ev(n.a, env); const b = yield* ev(n.b, env); return TWO[n.op](a, b); }
      case 'logic': { const a = yield* ev(n.a, env); return (n.op === '&&' ? a : n.op === '||' ? !a : a === null || a === undefined) ? yield* ev(n.b, env) : a; }
      case 'one': { if (n.op === 'typeof' && n.e.t === 'id' && !find(env, n.e.v)) return 'undefined'; const v = yield* ev(n.e, env); return n.op === '!' ? !v : n.op === '-' ? -prim(v) : n.op === '+' ? +prim(v) : n.op === '~' ? ~prim(v) : n.op === 'void' ? undefined : callable(v) ? 'function' : typeof v; }
      case 'pick': return yield* ev((yield* ev(n.c, env)) ? n.a : n.b, env); case 'fn': return new Fn(n, env); case 'arr': return yield* values(n.list, env); case 'row': { let v; for (const x of n.list) v = yield* ev(x, env); return v; }
      case 'obj': { const o = thing(); for (const x of n.list) { if (x.spread) { const v = yield* ev(x.spread, env); if (v && typeof v === 'object' && !callable(v)) for (const k of Object.keys(v)) o[k] = v[k]; } else put(o, x.key.t === 'code' ? yield* ev(x.key.e, env) : x.key.v, yield* ev(x.e, env), n.line); } return o; }
      case 'text': { let s = n.parts[0]; for (let i = 0; i < n.codes.length; i++) s += plainText(yield* ev(n.codes[i], env)) + n.parts[i + 1]; return sized(s); }
      case 'put': {
        if (!n.op) { const v = yield* ev(n.e, env); yield* bind(n.to, v, env, ''); return v; }
        const o = n.to.t === 'get' ? yield* ev(n.to.o, env) : null; const k = n.to.t === 'get' ? yield* ev(n.to.k, env) : null; const was = n.to.t === 'get' ? get(o, k, n.line) : read(env, n.to.v, n.line); if ((n.op === '&&' && !was) || (n.op === '||' && was) || (n.op === '??' && was !== null && was !== undefined)) return was;
        const e = yield* ev(n.e, env); const v = ['&&', '||', '??'].includes(n.op) ? e : TWO[n.op](was, e); if (n.to.t === 'get') put(o, k, v, n.line); else yield* bind({ t: 'name', v: n.to.v, line: n.line }, v, env, ''); return v;
      }
      case 'step': { const o = n.to.t === 'get' ? yield* ev(n.to.o, env) : null; const k = n.to.t === 'get' ? yield* ev(n.to.k, env) : null; const was = Number(prim(n.to.t === 'get' ? get(o, k, n.line) : read(env, n.to.v, n.line))); if (n.to.t === 'get') put(o, k, was + n.by, n.line); else yield* bind({ t: 'name', v: n.to.v, line: n.line }, was + n.by, env, ''); return n.first ? was + n.by : was; }
      case 'del': { const o = yield* ev(n.e.o, env); const k = yield* ev(n.e.k, env); if (!o || typeof o !== 'object' || callable(o) || Object.isFrozen(o)) return false; delete o[String(k)]; return true; }
      case 'new': { const f = NEW[n.what]; if (!has(NEW, n.what)) throw wrong(`new ${n.what} is not known here`, n.line); return f(yield* values(n.args, env)); }
      default: throw wrong(`${n.t} is not known here`, n.line);
    }
  }
  /** The names of a block are there from its beginning, its functions with what they do. */
  function rise(list, env) { for (const n of list) if (n.t === 'def') env.v.set(n.v, { v: new Fn(n.fn, env) }); else if (n.t === 'names') for (const { to } of n.list) if (to.t === 'name' && !env.v.has(to.v)) env.v.set(to.v, { v: undefined, unset: n.kind !== 'var' }); }
  function* exec(n, env) {
    yield* tick();
    switch (n.t) {
      case 'do': yield* ev(n.e, env); return undefined; case 'def': return undefined;
      case 'names': for (const { to, e } of n.list) { const v = e ? yield* ev(e, env) : undefined; yield* bind(to, v, env, n.kind); } return undefined;
      case 'block': { const own = new Env(env); return yield* rows(n.list, own); } case 'if': { const c = yield* ev(n.c, env); return c ? yield* exec(n.a, env) : n.b ? yield* exec(n.b, env) : undefined; }
      case 'loop': { let first = n.once; while (first || (yield* ev(n.c, env))) { first = false; const r = yield* exec(n.body, env); if (r === BREAK) break; if (r && r.ret) return r; } return undefined; }
      case 'for': { let own = new Env(env); if (n.init) yield* exec(n.init, own); while (!n.c || (yield* ev(n.c, own))) { const r = yield* exec(n.body, own); if (r === BREAK) break; if (r && r.ret) return r; const next = new Env(env); for (const [k, x] of own.v) next.v.set(k, { ...x }); own = next; if (n.step) yield* ev(n.step, own); } return undefined; }
      case 'each': { const all = yield* ev(n.e, env); for (const x of n.keys ? (Array.isArray(all) ? all.map((_, i) => String(i)) : Object.keys(all || {})) : [...list1(all, n.line)]) { const own = new Env(env); yield* bind(n.to, x, own, n.kind); const r = yield* exec(n.body, own); if (r === BREAK) break; if (r && r.ret) return r; } return undefined; }
      case 'return': return { ret: true, v: n.e ? yield* ev(n.e, env) : undefined }; case 'break': return BREAK; case 'continue': return NEXT;
      case 'throw': { const v = yield* ev(n.e, env); const e = wrong(v && typeof v === 'object' && has(v, 'message') ? plainText(v.message) : textOf(v), n.line); e.thrown = { v }; throw e; }
      case 'try': { let r; try { r = yield* exec(n.b, env); } catch (e) { if (e === over || !n.c) throw e; const own = new Env(env); if (n.to) yield* bind(n.to, e.thrown ? e.thrown.v : thing({ message: String(e.message) }), own, 'let'); r = yield* exec(n.c, own); } finally { if (n.f && !over) { const f = yield* exec(n.f, env); if (f) r = f; } } return r; }
      case 'switch': { const v = yield* ev(n.e, env); const own = new Env(env); let i = -1; for (let k = 0; k < n.list.length && i < 0; k++) if (n.list[k].c && (yield* ev(n.list[k].c, own)) === v) i = k; if (i < 0) i = n.list.findIndex((x) => !x.c); if (i < 0) return undefined; for (const x of n.list.slice(i)) { const r = yield* rows(x.l, own); if (r === BREAK) return undefined; if (r) return r; } return undefined; }
      default: throw wrong(`${n.t} is not known here`, n.line);
    }
  }
  function* rows(list, env) { rise(list, env); for (const x of list) { const r = yield* exec(x, env); if (r) return r; } return undefined; }
  async function run() {
    const g = rows(tree.list, top); let give; let fail = null;
    for (;;) {
      const r = fail ? g.throw(fail) : g.next(give); fail = null; give = undefined; if (r.done) return r.value && r.value.ret ? outer(r.value.v) : undefined;
      try { give = await Promise.race([r.value, new Promise((_, no) => { wake = no; if (over) no(over); })]); } catch (e) { fail = e === over || e instanceof Wrong ? e : wrong(String((e && e.message) || e)); } finally { wake = null; }
    }
  }
  return {
    run, stop(why = 'it was ended') { if (over) return; over = new Error(why); if (wake) wake(over); }, get ended() { return !!over; },
    /** Its own names of the first row, from outside: what the AI changes while the program goes on. */
    names: () => [...top.v.keys()].filter((k) => !callable(top.v.get(k).v)), value: (k) => { const x = top.v.get(k); return x && outer(x.v); },
    /** `red = "C"`, `bins.red = 2`: one line of the same small language, carried out between two steps of the program. */
    async change(line) { const t1 = parse(String(line)); const g = rows(t1.list.map((n) => (n.t === 'names' ? { t: 'block', list: n.list.filter((x) => x.e).map((x) => ({ t: 'do', e: { t: 'put', op: '', to: x.to, e: x.e, line: 1 }, line: 1 })), line: 1 } : n)), top); let give; for (;;) { const r = g.next(give); if (r.done) return; give = await r.value; } },
  };
}
/** Names that nobody has given a meaning, each with the first line where it stands: found before the program runs, not in the middle of it. */
function strangers(src, known = []) {
  const made = new Set([...Object.keys(BASE), ...known]); const used = new Map();
  const names = (t) => { if (!t) return; if (t.t === 'name') made.add(t.v); else if (t.t === 'or') { names(t.of); walk(t.or); } else if (t.t === 'rest') names(t.of); else if (t.t === 'list' || t.t === 'thing') for (const x of t.list || []) { if (!x) continue; if (x.rest) names(x.rest); else if (x.of && x.key) { names(x.of); walk(x.key); } else names(x); } };
  const walk = (n) => {
    if (Array.isArray(n)) { n.forEach(walk); return; } if (!n || typeof n !== 'object') return;
    if (n.t === 'id') { if (!used.has(n.v)) used.set(n.v, n.line); return; } if (n.t === 'one' && n.op === 'typeof' && n.e && n.e.t === 'id') return; if (n.t === 'new') { if (!has(NEW, n.what) && !used.has(`new ${n.what}`)) used.set(`new ${n.what}`, n.line); walk(n.args); return; }
    if (n.t === 'def') made.add(n.v); if (n.t === 'fn') { if (typeof n.name === 'string') made.add(n.name); for (const x of n.list || []) names(x); walk(n.body); return; }
    if (n.t === 'names') { for (const x of n.list) { names(x.to); walk(x.e); } return; } if (n.t === 'each' && n.kind) names(n.to); if (n.t === 'try' && n.to) names(n.to);
    for (const [k, v] of Object.entries(n)) if (v && typeof v === 'object' && !(k === 'to' && (n.t === 'each' || n.t === 'try'))) walk(v);
  };
  walk(parse(src)); return [...used].filter(([k]) => !made.has(k)).map(([name, line]) => ({ name, line }));
}

module.exports = { program, parse, strangers, Wrong, textOf };
