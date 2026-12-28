'use strict';
// Area `files` (docs/RUST-PORT.md): search in files, folder lists and watching, in Rust (src-tauri/native/src/areas/files).
// Each function here gives null when Rust is not there or cannot answer this question: the caller then goes the
// JavaScript way it always had. Why it did stands once in the log.
const fs = require('fs');
const { EventEmitter } = require('events');
const native = require('./index');

const running = new Map(); // number of a search -> { hits, done }
const watching = new Map(); // number of a watched folder -> Watch
const said = new Set();
let wired = null;

function note(level, event, detail) {
  if (said.has(event)) return;
  said.add(event);
  try { require('../debug-logger').record(level, 'native', `files: ${event}`, detail); } catch (_) {}
}

function area() {
  const a = native.area('files');
  if (!a) { note('info', 'the Rust library is not there, JavaScript is used'); return null; }
  if (wired !== a) {
    wired = a;
    a.on('hits', (v) => { const r = running.get(v.id); if (r) r.hits(v.h); });
    a.on('done', (v, bytes) => { const r = running.get(v.id); if (r) r.done({ ...v, text: bytes ? bytes.toString('utf8') : '' }); });
    a.on('changes', (v) => { const w = watching.get(v.id); if (w) w.changes(v.e); });
    a.on('watchError', (v) => { const w = watching.get(v.id); if (w && w.listenerCount('error')) w.emit('error', new Error(v.error)); });
  }
  return a;
}

/** The same at once, for the code index, which works in a thread of its own; it hears no events, so nothing is wired. */
function askNow(op, args) {
  const a = native.area('files');
  if (!a) return null;
  try { return a.callSync(op, args); } catch (e) { note('warn', `${op} failed, JavaScript is used`, e.message); return null; }
}
const listNow = (dirs) => { const r = dirs.length ? askNow('list', { dirs }) : []; return r && r.map((x) => (x === null ? null : entries(x))); };
/** [mtimeMs, size, mtimeMs, size, …]; size -1: no plain file. */
const statsNow = (files) => (files.length ? askNow('stats', { files }) : []);

/** One question to Rust; null (and a line in the log) when it failed, so that the JavaScript way answers it. */
async function ask(op, args) {
  const a = area();
  if (!a) return null;
  try { return await a.call(op, args); } catch (e) { note('warn', `${op} failed, JavaScript is used`, e.message); return null; }
}

/**
 * One search; `spec` is Spec in search.rs. onHits(list) gets [path, line, column, text] as they come and returns how many
 * of them it did not want (that many more may come), or false when it has enough: the search ends at once.
 * Resolves { matched, errors, big, full, text }, { error }, or { stopped: 'enough' | 'aborted' | 'timeout' }.
 */
function search(spec, { onHits, signal, timeoutMs = 0 } = {}) {
  // A user's ripgrep settings file can change every option: only ripgrep itself knows how to read it.
  if (process.env.RIPGREP_CONFIG_PATH) return null;
  const a = area();
  if (!a) return null;
  let id;
  try { ({ id } = a.callSync('search', spec)); } catch (e) { note('warn', 'search failed, JavaScript is used', e.message); return null; }
  return new Promise((resolve) => {
    const finish = (r) => {
      if (!running.delete(id)) return;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (r.stopped) { try { a.callSync('stop', { id }); } catch (_) {} }
      resolve(r);
    };
    const onAbort = () => finish({ stopped: 'aborted' });
    // Also what keeps Node running while the answer is due.
    const timer = setTimeout(() => finish({ stopped: 'timeout' }), timeoutMs || 0x7fffffff);
    running.set(id, {
      hits(list) {
        const not = onHits ? onHits(list) : 0;
        if (not === false) finish({ stopped: 'enough' });
        else if (not > 0) a.callSync('more', { id, n: not });
      },
      done: finish,
    });
    if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  });
}

/** ripgrep's text for the Grep tool: { out }, { error }, { stopped }, or null (ripgrep itself is asked). */
async function grep(spec, how) {
  const r = await search(spec, how);
  if (!r || r.big) return null;
  if (r.stopped) return r;
  const errors = r.error ? [r.error] : r.errors;
  if (r.text || !errors.length) return { out: r.text };
  return { error: errors.map((e) => `rg: ${e}`).join('\n').split('\n').slice(0, 6).join('\n') };
}

class Entry {
  constructor(kind, name) { this.kind = kind; this.name = name; }
  isDirectory() { return this.kind === 'd'; }
  isSymbolicLink() { return this.kind === 'l'; }
  isFile() { return this.kind === 'f'; }
}
const entries = (text) => (text ? text.split('/').map((x) => new Entry(x[0], x.slice(1))) : []);

/** The entries of many folders, as `readdir` with file types gives them; a folder that cannot be read has none. */
async function list(dirs) {
  const r = await ask('list', { dirs });
  return r && r.map(entries);
}

/** Reads the folders of a queue that grows while it is walked: (i) gives what readdir gives for queue[i], none when it
 *  cannot be read. Rust reads those that wait behind it as well, many at a time. */
function reader(queue, dirOf) {
  let ahead = [];
  let first = 0; // the place in the queue of ahead[0]
  let many = 8;
  return async (i) => {
    if (ahead && i >= first + ahead.length) {
      first = i;
      ahead = await list(queue.slice(i, i + many).map(dirOf));
      many = Math.min(many * 4, 256);
    }
    return ahead ? ahead[i - first] : fs.promises.readdir(dirOf(queue[i]), { withFileTypes: true }).catch(() => []);
  };
}

/** Every folder below base that holds files, [[path below base, its entries]] (see `walk` in list.rs); null also when it is too large. */
async function walk(args) {
  const r = await ask('walk', args);
  if (!r || r.over) return null;
  const dirs = [];
  for (let i = 0; i < r.dirs.length; i += 2) dirs.push([r.dirs[i], entries(r.dirs[i + 1])]);
  return { dirs, deep: r.deep };
}

/** mtimeMs of many files, 0 for one that is not there. */
const times = (files) => ask('times', { files });

/** A watched folder, with the `close`, `unref` and 'error' of what fs.watch gives. */
class Watch extends EventEmitter {
  constructor(a, id, changes) {
    super();
    this.changes = changes;
    this.hold = setInterval(() => {}, 0x7fffffff); // as with fs.watch, Node goes on running until close or unref
    this.stop = () => { this.stop = () => {}; clearInterval(this.hold); watching.delete(id); a.callSync('unwatch', { id }); };
    watching.set(id, this);
  }
  unref() { this.hold.unref(); return this; }
  close() { this.stop(); }
}

/** Watches a folder with everything below it (options: `watch` in watch.rs); changes([[path, kind, last]]). Only on macOS:
 *  there one stream serves all folders. Linux and Windows keep @parcel/watcher, which leaves ignored folders out. */
function watch(args, changes) {
  if (process.platform !== 'darwin' && process.env.AKRON_NATIVE_WATCH !== '1') return null;
  const a = area();
  if (!a) return null;
  try { return new Watch(a, a.callSync('watch', args).id, changes); } catch (e) { note('warn', 'watch failed, JavaScript is used', e.message); return null; }
}

module.exports = { search, grep, list, listNow, statsNow, reader, walk, times, watch };
