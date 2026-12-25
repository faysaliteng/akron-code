// Starts one of Monaco's language workers from its own file. The workers used to sit in the editor's chunk as
// text (9.4 MB of 14.4 MB), so the first click on IDE read and parsed all of them on the window's one thread;
// now a worker's code is read, off that thread, only when that worker starts.
//
// The packaged page is a file:// page. Its Content-Security-Policy allows worker files of the app ('self') and
// Electron gives file:// pages the right to load them, but if a build ever refuses (the constructor throws, or an
// error comes before the worker's first answer), the same file is read as text and started from a blob: address,
// as the inlined workers were. Monaco keeps the object it was given, so the change happens behind it, and what it
// sent in the meantime is sent again.
const readText = (url) => fetch(url).then((r) => r.text());

export function startWorker(url, options, { WorkerCtor = globalThis.Worker, load = readText, URLApi = globalThis.URL, BlobCtor = globalThis.Blob, setTimer = setTimeout } = {}) {
  let real = null;
  let sent = []; // kept until the worker's first answer
  let fellBack = false;
  let ended = false;
  const errorSubs = new Set();
  const facade = {
    onmessage: null,
    onmessageerror: null,
    onerror: null,
    postMessage(msg, transfer) {
      if (sent) sent.push([msg, transfer]);
      if (real) real.postMessage(msg, transfer || []);
    },
    addEventListener(type, fn) { if (type === 'error') errorSubs.add(fn); },
    removeEventListener(type, fn) { if (type === 'error') errorSubs.delete(fn); },
    terminate() { ended = true; sent = null; if (real) real.terminate(); },
  };
  const tellError = (ev) => {
    if (facade.onerror) facade.onerror(ev);
    for (const fn of [...errorSubs]) fn(ev);
  };
  const adopt = (w) => {
    real = w;
    w.onmessage = (ev) => { sent = null; if (facade.onmessage) facade.onmessage(ev); };
    w.onmessageerror = (ev) => { if (facade.onmessageerror) facade.onmessageerror(ev); };
    w.onerror = (ev) => {
      if (real !== w || ended) return;
      if (sent && !fellBack) { if (ev && ev.preventDefault) ev.preventDefault(); fallBack(ev); return; }
      tellError(ev);
    };
  };
  const fallBack = (cause) => {
    fellBack = true;
    const old = real;
    real = null;
    if (old) { try { old.terminate(); } catch (_) {} }
    Promise.resolve().then(() => load(url)).then((text) => {
      if (ended) return;
      const blobUrl = URLApi.createObjectURL(new BlobCtor([text], { type: 'text/javascript' }));
      adopt(new WorkerCtor(blobUrl, options));
      setTimer(() => { try { URLApi.revokeObjectURL(blobUrl); } catch (_) {} }, 60000);
      for (const [msg, transfer] of sent || []) real.postMessage(msg, transfer || []);
    }).catch((err) => { if (!ended) tellError(cause || err); });
  };
  try { adopt(new WorkerCtor(url, options)); } catch (err) { fallBack(err); }
  return facade;
}
