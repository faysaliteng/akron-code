'use strict';
const fs = require('node:fs');
/**
 * The first of these files that is there, or ''. A program is looked for in every folder of the PATH, on Windows under two names: for seven programs that were 2200 questions, and in the engine of the app,
 * where each one goes over to Rust and back, more than three seconds before the first window. There it is one question (tiny/js/fs.js).
 */
module.exports = (all) => { if (typeof fs.firstFileSync === 'function') return fs.firstFileSync(all); for (const f of all) { try { if (fs.statSync(f).isFile()) return f; } catch (_) { /* the next one */ } } return ''; };
/** How large each of these files is, -1 for one that is not there. In the app on Windows every question takes two milliseconds, and the window asks about fifty files of the speech models: asked one by one it heard nothing for a second. */
module.exports.sizes = (all) => { if (typeof fs.sizesSync === 'function') return fs.sizesSync(all); return all.map((f) => { try { const s = fs.statSync(f); return s.isFile() ? s.size : -1; } catch (_) { return -1; } }); };
/** The names in a folder, [] for one that is not there. For seven programs the same folders are looked through one after the other: what was read a moment ago is not read again. */
const read = new Map(); module.exports.namesIn = (d) => { const now = Date.now(); const had = read.get(d); if (had && now - had.at < 1000 && now >= had.at) return had.all; let all = []; try { all = fs.readdirSync(d); } catch (_) { /* not there */ } if (read.size > 200) read.clear(); read.set(d, { at: now, all }); return all; };
