'use strict';
/**
 * What models wrap around a line. They are asked for plain lines, but many of them were taught to call functions, and now and then a line
 * comes in that dress: the marks of a call (DeepSeek, Qwen, GLM and those that write like them), or JSON over one or several lines.
 * `unpack(text, over)` gives the same answer in plain lines, as far as it is written. A wrapping that is not closed yet stays out (`open`) until
 * it is: half a call is never carried out, and what was given once stays as it is while the answer grows.
 *
 * Only the AI's own answer is ever read here, and in it only what stands at the beginning of a line: marks inside a sentence, a note or a
 * text to type are part of that. Nothing is guessed either: what does not say clearly which line it means comes through as it was written,
 * is no action, and the AI is told so.
 */
const { readLine } = require('./hand-lines');

const VERBS = new Set('click double right press longpress hover drag stroke paint type key keys fill set slide pick scroll open wait gone look react follow steer arrange chess when if unless until each play listen done stop note mark remember forget learn lesson tell quiet facts yours on off point turn mail'.split(' '));
/** What other languages of this kind call the same thing. */
const ALSO = { left_click: 'click', leftclick: 'click', single_click: 'click', tap: 'click', double_click: 'double', doubleclick: 'double', right_click: 'right', rightclick: 'right', mouse_move: 'hover', move_mouse: 'hover', left_click_drag: 'drag', drag_and_drop: 'drag', type_text: 'type', input_text: 'type', press_key: 'key', key_press: 'key', keypress: 'key', hotkey: 'key', open_app: 'open', open_application: 'open', launch_app: 'open', screenshot: 'look', take_screenshot: 'look', sleep: 'wait' };
const verbOf = (name) => { const s = String(name || '').trim().toLowerCase().replace(/^functions?[.:/]/, '').replace(/:\d+$/, ''); return ALSO[s.replace(/-/g, '_')] || (VERBS.has(s) ? s : ''); };
/** What it only says to itself. */
const ASIDE = /^(?:reason|reasoning|thoughts?|thinking|comment|explanation|description|intent|purpose)$/i;
const ARGS = ['arguments', 'parameters', 'args', 'params', 'kwargs', 'action_input', 'input']; const LISTS = ['actions', 'steps', 'lines', 'commands', 'calls', 'tool_calls', 'action', 'line', 'command']; const WHOLE = ['line', 'command', 'cmd', 'code', 'script', 'instruction'];
const PLACE = ['at', 'coordinate', 'coordinates', 'position', 'point', 'place', 'location', 'center', 'pos', 'xy'];

const isThing = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const json = (s) => { try { return JSON.parse(s); } catch (_) { return undefined; } };
const split = (s) => String(s).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
const reads = (l) => { const x = readLine(l); return !!x && !!((x.steps && x.steps.length) || Object.keys(x).some((k) => k !== 'steps')); };
/** Two numbers, however they are written; null for anything else. */
function pair(v) {
  if (Array.isArray(v)) return v.length === 2 && v.every((n) => n !== '' && n !== null && Number.isFinite(Number(n))) ? v.map(Number) : null;
  if (isThing(v)) return v.x != null && v.y != null ? pair([v.x, v.y]) : null;
  const m = typeof v === 'string' ? /^\s*[([]?\s*(-?\d+(?:\.\d+)?)\s*[ ,]\s*(-?\d+(?:\.\d+)?)\s*[)\]]?\s*$/.exec(v) : null; return m ? [+m[1], +m[2]] : null;
}
/** The fields of a step under the names that the hands know. */
function fields(verb, all) {
  const o = {}; for (const [k, v] of Object.entries(all)) if (!ASIDE.test(k) && v !== null && v !== undefined && !(v === '' && k !== 'text' && k !== 'value')) o[k] = v;
  const take = (to, ...from) => { if (o[to] === undefined) for (const k of from) if (['string', 'number'].includes(typeof o[k])) { o[to] = o[k]; delete o[k]; return; } };
  const spot = (x, y, ...from) => { if (o[x] === undefined) for (const k of from) { const p = pair(o[k]); if (p) { [o[x], o[y]] = p; delete o[k]; return; } } }; const both = o.y === undefined ? pair(o.x) : null; if (both) [o.x, o.y] = both;
  if (verb === 'drag' || verb === 'steer') { spot('x', 'y', 'from', 'start', 'start_coordinate', 'source'); spot('x2', 'y2', 'to', 'end', 'end_coordinate', 'destination', 'coordinate', 'target'); if (o.x === undefined && o.x1 !== undefined) { o.x = o.x1; o.y = o.y1; delete o.x1; delete o.y1; } } else spot('x', 'y', ...PLACE);
  for (const k of ['x', 'y', 'x2', 'y2', 'ms', 'seconds', 'dy', 'times']) if (typeof o[k] === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(o[k])) o[k] = Number(o[k]);
  if (/^(?:click|double|right|press|longpress|hover)$/.test(verb) && o.x === undefined) take('name', 'target', 'element', 'label', 'text', ...(/^(?:left|right|middle)$/i.test(o.button) ? [] : ['button']));
  if (verb === 'arrange') { const rows = (v) => (Array.isArray(v) ? v.map((q) => (Array.isArray(q) ? q.map((x) => (x === null || x === '' ? '_' : x)).join(' | ') : q)).join(' / ') : v); for (const k of Object.keys(o)) o[k] = rows(o[k]); take('now', 'from', 'board', 'start', 'before', 'current', 'present', 'first'); take('wanted', 'to', 'goal', 'target', 'end', 'after', 'order', 'second'); }
  if (verb === 'key' || verb === 'keys') { for (const k of ['keys', 'key', 'combo']) if (Array.isArray(o[k])) o[k] = o[k].join('+'); take('combo', 'key', 'keys', 'shortcut', 'value', 'text'); }
  if (verb === 'type') take('text', 'value', 'content', 'string'); if (verb === 'open') take('app', 'name', 'application', 'program', 'url', 'target', 'text', 'value');
  if (verb === 'wait') { if (typeof o.gone === 'string') { o.text = o.gone; o.gone = true; } if (o.ms === undefined && Number(o.seconds) > 0) { o.ms = Math.round(Number(o.seconds) * 1000); delete o.seconds; } }
  if (verb === 'scroll' && o.dy === undefined) { const way = String(o.direction || o.scroll_direction || ''); const n = Number(o.amount || o.scroll_amount || o.lines || 20); if (/^(?:up|down)$/i.test(way) && n > 0) { o.dy = /up/i.test(way) ? -n : n; for (const k of ['direction', 'scroll_direction', 'amount', 'scroll_amount', 'lines']) delete o[k]; } }
  if (verb === 'done' && o.say !== undefined) { const p = o.proof !== undefined ? o.proof : o.text !== undefined ? o.text : ''; o.text = `${p} | ${o.say}`.trim(); delete o.proof; delete o.say; }
  if (/^(?:follow|when)$/.test(verb) && [o.mode, o.repeat, o.times].some((v) => /^(?:always|each time|every time)$/i.test(String(v)))) { o.always = true; for (const k of ['mode', 'repeat', 'times']) if (typeof o[k] === 'string') delete o[k]; }
  return o;
}
const CONDS = ['if', 'unless', 'until'];
/** One step written as an object with "action": as a whole line when it is one, else as JSON that the hands read. */
function one(o) {
  const said = o.action.trim(); const inner = ARGS.find((k) => isThing(o[k])); if (inner && verbOf(said)) { const { action: _a, [inner]: more, ...rest } = o; return call(said, { ...rest, ...more }); }
  if (/\s/.test(said) && !verbOf(said)) { // a whole line stands there; what stands beside it must not say anything else
    const rest = Object.entries(o).filter(([k, v]) => k !== 'action' && !ASIDE.test(k) && !CONDS.includes(k) && v !== null && v !== '' && !said.toLowerCase().includes(String(v).toLowerCase())); const c = CONDS.filter((k) => typeof o[k] === 'string' && o[k].trim()); if (rest.length || c.length > 1) return null;
    const lines = split(said); return c.length ? (lines.length === 1 ? [`${c[0]} ${o[c[0]].trim()}: ${lines[0]}`] : null) : lines;
  }
  const verb = verbOf(said); if (!verb) return null; const { action: _a, ...rest } = o; return [JSON.stringify({ action: verb, ...fields(verb, rest) })];
}
/** A call by its name and what it was given: an object, or the text that stood there. Lines, or null when it says none. */
function call(name, args) {
  const whole = String(name || '').trim(); const verb = verbOf(whole); let a = args === undefined || args === null ? '' : args;
  if (typeof a === 'string') {
    const t = a.trim(); if (/^[{[]/.test(t)) { a = json(t); if (a === undefined) { const l = verb && /^\[/.test(t) ? `${verb} ${t}` : ''; return l && !/\n/.test(l) && reads(l) ? [l] : null; } } else {
      if (!t) return verb ? [verb] : /\s/.test(whole) ? split(whole) : null; const lines = split(t); if (!verb) return reads(lines[0]) ? lines : null;
      return verbOf(lines[0].split(/\s/)[0]) === verb && reads(lines[0]) ? lines : [`${verb} ${lines[0]}`, ...lines.slice(1)];
    }
  }
  if (Array.isArray(a)) { const p = verb ? pair(a) : null; return p ? [`${verb} ${p[0]} ${p[1]}`] : linesOf(a); }
  const o = Object.fromEntries(Object.entries(a).filter(([k]) => !ASIDE.test(k))); const keys = Object.keys(o); if (!keys.length) return call(whole, '');
  if (!verb) { const l = linesOf(o); if (l) return l; const v = keys.length === 1 ? o[keys[0]] : null; return typeof v === 'string' && !/\s/.test(whole) ? call('', v) : null; }
  if (typeof o.action === 'string' && verbOf(o.action) === verb) { const { action: _a, ...rest } = o; return call(verb, rest); }
  if (keys.length === 1 && typeof o[keys[0]] === 'string' && WHOLE.concat(ARGS, 'value', 'arg').includes(keys[0]) && verb !== 'type') return call(verb, o[keys[0]]);
  if (/^(?:when|if|unless|until)$/.test(verb)) { const c = ['condition', 'what', 'trigger', 'event', 'words', 'text'].find((k) => typeof o[k] === 'string'); const t = ['then', 'do', 'action', 'command', 'line'].find((k) => o[k] !== undefined); const d = t === undefined ? null : typeof o[t] === 'string' ? split(o[t]) : linesOf(o[t]); if (c && d && d.length === 1 && !/^[{[]/.test(d[0])) return [`${verb} ${o[c].trim()}${o.always === true && !/\balways$/i.test(o[c].trim()) ? ' always' : ''}: ${d[0]}`]; if (verb !== 'when') return null; if (t === 'action') { o.then = o.action; delete o.action; } }
  return [JSON.stringify({ action: verb, ...fields(verb, o) })];
}
/** What was meant with a piece of JSON, in lines; null when it does not say that clearly. */
function linesOf(v) {
  if (typeof v === 'string') { const l = split(v); return l.length && reads(l[0]) ? l : null; }
  if (Array.isArray(v)) { const all = v.map(linesOf); return all.length && all.every(Boolean) ? all.flat() : null; }
  if (!isThing(v)) return null; const list = LISTS.find((k) => Array.isArray(v[k])); if (list) return linesOf(v[list]); if (isThing(v.function)) return linesOf(v.function);
  if (typeof v.action === 'string') return one(v); if (isThing(v.action)) return linesOf(v.action);
  const args = ARGS.find((k) => v[k] !== undefined); const name = [v.name, v.tool, v.tool_name, v.function].find((n) => typeof n === 'string'); if (name && args) return call(name, v[args]);
  const own = Object.keys(v).filter((k) => !ASIDE.test(k)); if (own.length === 1 && WHOLE.includes(own[0]) && typeof v[own[0]] === 'string') return linesOf(v[own[0]]);
  if (typeof v.type === 'string' && own.length > 1 && verbOf(v.type)) { const { type, ...rest } = v; return one({ ...rest, action: type }); }
  return own.length === 1 && verbOf(own[0]) ? call(own[0], typeof v[own[0]] === 'number' ? String(v[own[0]]) : v[own[0]]) : null;
}

const M = '(?:[｜|]{1,2}DSML[｜|]{1,2}\\s*)?'; const MARKS = /<\/?[｜|]{1,2}DSML[｜|]{1,2}[^>\n]*>/g;
/** What only stands around calls, and what was left over of one: passed over. */
const AROUND = new RegExp(`^(?:<\\/?${M}(?:calls|function_calls|tool_calls|minimax:tool_call)>|<\\/${M}(?:invoke|parameter|function|tool_call)>|<[｜|]tool▁calls▁(?:begin|end)[｜|]>)`);
/** How a call begins, how it ends, and what also ends it when its own end was left out. */
const CALLS = [
  { head: new RegExp(`^<${M}invoke\\s+name\\s*=\\s*"([^"\\n]*)"[^>\\n]*>`), end: new RegExp(`<\\/${M}invoke>`), or: new RegExp(`<${M}invoke\\s|<\\/${M}(?:calls|function_calls|tool_calls|minimax:tool_call)>`), read: (name, s) => call(name, given(s, new RegExp(`<${M}parameter\\s+name\\s*=\\s*"([^"\\n]+)"([^>\\n]*)>([\\s\\S]*?)(?:<\\/${M}parameter>|(?=<${M}parameter\\s)|$)`, 'g'), new RegExp(`<\\/?${M}parameter[^>\\n]*>`, 'g'))) },
  { head: /^<tool_call>/, end: /<\/tool_call>/, or: /<tool_call>/, read: (_, s) => toolCall(s.trim()) },
  { head: /^<function=([^>\n]+)>/, end: /<\/function>/, or: /<function=|<\/tool_call>/, read: (name, s) => call(name, given(s, /<parameter=([^>\n]+)>()([\s\S]*?)(?:<\/parameter>|(?=<parameter=)|$)/g, /<\/?parameter[^>\n]*>/g)) },
  { head: /^<[｜|]tool▁call▁begin[｜|]>/, end: /<[｜|]tool▁call▁end[｜|]>/, or: /<[｜|]tool▁call(?:▁begin|s▁end)[｜|]>/, read: (_, s) => { const m = /^\s*(?:function\s*<[｜|]tool▁sep[｜|]>\s*([^\n{]+?)\s*(?=[\n{])|([^\n<]+?)\s*<[｜|]tool▁sep[｜|]>)([\s\S]*)$/.exec(s); return m ? call(m[1] || m[2], m[3].replace(/^\s*```\w*\n?|\n?```\s*$/g, '')) : null; } },
];
/** The named parts of a call, or the text that stands there without a name. */
function given(s, parts, marks) { const o = {}; for (const m of s.matchAll(parts)) { const t = m[3].replace(/^\n|\n$/g, ''); const v = /string\s*=\s*"false"/.test(m[2]) || /^\s*[{[]/.test(t) ? json(t) : undefined; o[m[1].trim()] = v === undefined ? t : v; } return Object.keys(o).length ? o : s.replace(marks, ''); }
function toolCall(s) {
  if (/^[{[]/.test(s)) { const v = json(s); return v === undefined ? null : linesOf(v); } const f = CALLS[2]; const m = f.head.exec(s); if (m) { const rest = s.slice(m[0].length); const e = f.end.exec(rest); return f.read(m[1], e ? rest.slice(0, e.index) : rest); }
  const i = s.indexOf('<arg_key>'); if (i >= 0) { const o = {}; for (const p of s.matchAll(/<arg_key>\s*([^<\n]+?)\s*<\/arg_key>\s*<arg_value>([\s\S]*?)<\/arg_value>/g)) { const v = /^\s*[{[]/.test(p[2]) ? json(p[2]) : undefined; o[p[1]] = v === undefined ? p[2] : v; } return Object.keys(o).length ? call(s.slice(0, i), o) : null; }
  const lines = split(s); return lines.length > 1 && verbOf(lines[0]) && /^[{[]/.test(lines[1]) ? call(lines[0], lines.slice(1).join('\n')) : lines.length && reads(lines[0]) ? lines : null;
}
/** Where the JSON that begins here ends: -1 when it cannot be JSON any more, 0 as long as it is not closed. */
function endOf(s) {
  let deep = 0; let text = false; for (let i = 0; i < s.length; i++) { const c = s[i]; if (text) { if (c === '\n') return -1; if (c === '\\') i++; else if (c === '"') text = false; } else if (c === '"') text = true; else if (c === '{' || c === '[') deep++; else if ((c === '}' || c === ']') && !--deep) return i + 1; } return 0;
}
const LONGEST = 20000; const flat = (s) => s.replace(/\s*\n\s*/g, ' ').trim();
/** One or several pieces of JSON up to the end of their last line. { lines, size }, { open } when it goes on, null when it is none. */
function jsonAt(s, over) {
  const all = []; let i = 0; for (;;) {
    const gap = /^[ \t,;]*/.exec(s.slice(i))[0].length; const c = s[i + gap]; if (all.length && (c === undefined || c === '\n')) { if (c === undefined && !over) return { open: true }; i += gap; break; } if (c === undefined) return over ? null : { open: true }; if (c !== '{' && c !== '[') return null;
    const n = endOf(s.slice(i + gap)); if (n < 0 || (!n && (over || s.length > LONGEST))) return null; if (!n) return { open: true }; all.push(s.slice(i + gap, i + gap + n)); i += gap + n;
  }
  const raw = s.slice(0, i); const lines = []; let same = !/\n/.test(raw); for (const t of all) { const v = json(t); const l = v === undefined ? null : linesOf(v); lines.push(...(l || [flat(t)])); if (l && !(all.length === 1 && l.length === 1 && isThing(v) && l[0] === JSON.stringify(v))) same = false; }
  return { lines: same ? [raw.trimEnd()] : lines, size: i };
}

function unpack(all, over = false) {
  const s = String(all || ''); let out = ''; let i = 0; const held = () => ({ text: out, open: s.slice(i) });
  while (i < s.length) {
    const lead = /^[ \t]*/.exec(s.slice(i))[0].length; const rest = s.slice(i + lead); const around = AROUND.exec(rest); if (around) { i += lead + around[0].length; continue; }
    let found = null; for (const c of CALLS) { const m = c.head.exec(rest); if (m) { found = { c, m }; break; } }
    if (found) {
      const { c, m } = found; const body = rest.slice(m[0].length); const e = c.end.exec(body); const o = c.or.exec(body); const own = e && (!o || e.index <= o.index); if (!e && !o && !over && body.length <= LONGEST) return held(); const till = own ? e.index : o ? o.index : body.length;
      const lines = c.read(m[1], body.slice(0, till)); const size = m[0].length + till + (own ? e[0].length : 0); out += `${(lines && lines.length ? lines : [flat(rest.slice(0, size)).slice(0, 400)]).join('\n')}\n`; i += lead + size; continue;
    }
    if (/^(?:\{\s*(?:"|$)|\[\s*(?:["{[]|$))/.test(rest)) { const j = jsonAt(rest, over); if (j && j.open) return held(); if (j) { out += j.lines.join('\n'); i += lead + j.size; if (s[i] === '\n') { out += '\n'; i++; } continue; } }
    const n = rest.indexOf('\n'); const line = s.slice(i, n < 0 ? s.length : i + lead + n); const plain = line.replace(MARKS, ''); out += plain !== line && !/\p{L}/u.test(plain) && plain.trim() ? line : plain; i += line.length; if (n >= 0) { out += '\n'; i++; }
  }
  return { text: out, open: '' };
}
/** An answer in which the service itself made calls out of the lines, though none were offered: the same answer in lines. */
function asLines(m) {
  if (!m || !m.calls || !m.calls.length) return m; const lines = m.calls.filter(Boolean).flatMap((c) => call(c.name, c.args) || [`<${flat(String(c.name || 'call')).slice(0, 60)}> ${flat(String(c.args || '')).slice(0, 300)}`]); const text = [m.text, ...lines].filter((t) => String(t || '').trim()).join('\n');
  return { ...m, text, calls: [], ...(m.blocks ? { blocks: [...m.blocks.filter((b) => b.type !== 'text' && b.type !== 'tool_use'), { type: 'text', text }] } : {}) };
}
module.exports = { unpack, asLines };
