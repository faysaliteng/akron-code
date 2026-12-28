'use strict';
// The back end's parts in Rust, for Node (docs/RUST-PORT.md, "Functions in Rust"; Rust side: src-tauri/native).
//
//   const pty = require('./native').area('pty');   // null when this build has no such area: keep the JavaScript way
//   const v = pty.callSync('size', { id });         // on this thread; a Buffer when the operation answers with bytes
//   const v = await pty.call('open', { cwd }, buf); // on a thread of its own; `buf` is optional
//   pty.on('data', (value, bytes) => …);            // events; listening alone does not keep Node running
//
// AKRON_NATIVE=0 switches Rust off, =1 makes a missing library an error, AKRON_NATIVE_OFF=pty,db switches single areas
// off: for tests on both sides. An installed app reads none of them.
const path = require('path');
const { EventEmitter } = require('events');

const FILE = path.join(__dirname, 'akron-native.node');
const env = () => (process.env.AKRON_IS_PACKAGED === '1' ? {} : process.env);

let state; // undefined = not tried yet, null = not there
const areas = new Map();
const waiting = new Map(); // call number -> { resolve, reject }
let next = 1;
let hold = null; // keeps Node running while an answer is due

function due() {
  if (waiting.size && !hold) hold = setInterval(() => {}, 1 << 30);
  else if (!waiting.size && hold) { clearInterval(hold); hold = null; }
}

function onMessage(head, bytes) {
  const m = JSON.parse(head);
  if (m.r === undefined) { const a = areas.get(m.a); if (a) a.emit(m.n, m.v, bytes || undefined); return; }
  const w = waiting.get(m.r);
  if (!w) return;
  waiting.delete(m.r);
  due();
  if (m.e !== undefined) w.reject(new Error(m.e)); else w.resolve(bytes || m.v);
}

class Area extends EventEmitter {
  constructor(name, ops) { super(); this.setMaxListeners(0); this.name = name; this.ops = new Set(ops); }
  callSync(op, args = {}, bytes) {
    const r = state.lib.callSync(this.name, op, JSON.stringify(args), bytes);
    return typeof r === 'string' ? JSON.parse(r) : r;
  }
  call(op, args = {}, bytes) {
    return new Promise((resolve, reject) => {
      const id = next; next = next >= 0xffffffff ? 1 : next + 1;
      state.lib.callAsync(id, this.name, op, JSON.stringify(args), bytes); // throws -> rejects
      waiting.set(id, { resolve, reject });
      due();
    });
  }
}

function load() {
  if (state !== undefined) return state;
  state = null;
  if (env().AKRON_NATIVE === '0') return state;
  try {
    const { Native } = require(FILE);
    const lib = new Native(onMessage);
    state = { lib, areas: JSON.parse(lib.areas()) };
  } catch (e) {
    if (env().AKRON_NATIVE === '1') { state = undefined; throw e; }
    if (e.code !== 'MODULE_NOT_FOUND') console.warn('[native] the Rust library could not be loaded; the JavaScript parts are used:', e.message);
  }
  return state;
}

/** The area of that name, or null when this build has none (the caller then goes on in JavaScript). */
function area(name) {
  const s = load();
  if (!s || !s.areas[name] || String(env().AKRON_NATIVE_OFF || '').split(',').includes(name)) return null;
  if (!areas.has(name)) areas.set(name, new Area(name, s.areas[name]));
  return areas.get(name);
}

module.exports = { area, available: () => Object.keys((load() || { areas: {} }).areas), FILE };
