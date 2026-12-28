'use strict';
/**
 * Work on files that would hold the main thread, done beside it (hunt 65). At the first start on Windows the Browser Bot's folder
 * was built, signed and copied there (2.2 s) and the IDE's own extensions put in place (0.5 s), while the virus scanner looked at
 * every file, and no window answered. `beside(file, name, opts)` calls the exported function `name` of one of Akron's modules in a
 * short worker thread and gives its answer. The function has to be plain: files in, a plain object out.
 *
 * One after the other for each module, so two calls never write the same files at the same time. On other systems, and where no
 * worker or no module can be had there, it runs on the main thread as before. The Rust version does it beside on every system.
 */
const IN_WORKER = `
const { parentPort, workerData: d } = require('worker_threads');
let fn = null; let a;
try { require(d.hide).install(); fn = require(d.file)[d.name]; } catch (e) { a = { missing: String((e && e.message) || e) }; }
if (fn) { try { a = { value: fn(...d.args) }; } catch (e) { a = { error: String((e && e.message) || e), code: e && e.code }; } }
parentPort.postMessage(a || { missing: 'no such function' });
`;

const turns = new Map(); // module file -> the call before this one

function beside(file, name, args = [], { worker = process.platform === 'win32' || require('./app-host').inTauriSidecar() } = {}) {
  const here = () => require(file)[name](...args);
  const run = () => new Promise((resolve, reject) => {
    const direct = () => { try { resolve(here()); } catch (e) { reject(e); } };
    if (!worker) { direct(); return; }
    let w;
    try {
      const { Worker } = require('worker_threads');
      w = new Worker(IN_WORKER, { eval: true, workerData: { file, name, args, hide: require.resolve('./win-hide-console') } });
    } catch (_) { direct(); return; }
    let answered = false;
    const once = (fn) => (v) => { if (!answered) { answered = true; fn(v); } };
    w.once('message', once((a) => {
      if (a.missing) direct();
      else if (a.error) reject(Object.assign(new Error(a.error), a.code ? { code: a.code } : {}));
      else resolve(a.value);
    }));
    w.once('error', once(direct));
    w.once('exit', once(direct));
  });
  if (!worker) return run();
  const before = turns.get(file) || Promise.resolve();
  const mine = before.then(run, run);
  turns.set(file, mine.catch(() => {}));
  return mine;
}

module.exports = { beside };
