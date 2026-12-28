'use strict';
// The real path of a file that was dropped on the page or pasted into it. The system WebView gives the file but never says
// where it lies, and electron/preload.js (`getPathForFile`) must answer at once. So the event is held back here, before
// the page sees it, until the shell has named the paths (src-tauri/src/ops/system/drops.rs); then the page gets it again
// with everything it had. Drags that carry no file from outside pass untouched.

const paths = new WeakMap(); // File -> path
let turn = 0;

const pathOf = (file) => (file && typeof file === 'object' && paths.get(file)) || '';

// macOS writes "ä" as two characters in file names, a page may give one.
const plain = (s) => String(s).normalize('NFC');
const nameOf = (p) => plain(String(p).replace(/[\\/]+$/, '').split(/[\\/]/).pop());

/** Same order and same name first; what is left, by name alone. A file without a match keeps no path rather than a wrong one. */
function match(files, list) {
  const left = list.map(String);
  const take = (f, i) => { paths.set(f, left[i]); left[i] = ''; };
  const open = files.filter((f, i) => { if (left[i] && nameOf(left[i]) === plain(f.name)) { take(f, i); return false; } return true; });
  for (const f of open) {
    const name = plain(f.name);
    const at = left.flatMap((p, i) => (p && nameOf(p) === name ? [i] : []));
    if (at.length === 1 && open.filter((x) => plain(x.name) === name).length === 1) take(f, at[0]); // two of one name: nobody can say which is which
  }
}

/** What the page may still ask of a transfer after the event, when the browser has already emptied the real one. */
function copyOf(from, files) {
  const types = Array.from(from.types || []);
  const data = new Map();
  for (const t of types) { if (t !== 'Files') { try { data.set(t, from.getData(t)); } catch { /* not readable */ } } }
  const items = Array.from(from.items || []).map((it) => {
    const file = it.kind === 'file' ? it.getAsFile() : null;
    const entry = it.kind === 'file' && typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null;
    const text = it.kind === 'string' ? data.get(it.type) || '' : '';
    // The list and the items hold different File objects for the same file; the page gets the one that has a path.
    return { kind: it.kind, type: it.type, _f: file, getAsFile() { return this._f; }, webkitGetAsEntry: () => entry, getAsString: (cb) => { if (cb && it.kind === 'string') setTimeout(cb, 0, text); } };
  });
  let i = 0;
  for (const it of items) if (it.kind === 'file') { it._f = files[i] || it._f; i += 1; }
  return {
    files, items, types, dropEffect: from.dropEffect || 'none', effectAllowed: from.effectAllowed || 'all',
    getData: (t) => data.get(t === 'text' || t === 'Text' ? 'text/plain' : t) || '', setData() {}, clearData() {}, setDragImage() {},
  };
}

// WebKitGTK names a file from another program only as "text/uri-list" and gives neither its address nor the file.
const KINDS = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', html: 'text/html', css: 'text/css', csv: 'text/csv', json: 'application/json' };
const kept = (from) => Array.from(from.types || []).includes('text/uri-list') && !from.getData('text/uri-list');

/** The transfer as Chromium gives it, from the files that the back end has read ({ path, name, size, at, dir, data }). */
function made(win, list) {
  const files = list.map((f) => {
    const file = new win.File(f.data ? [f.data] : [], f.name, { type: KINDS[f.name.split('.').pop().toLowerCase()] || '', lastModified: f.at });
    if (!f.data && f.size) { // too large to be carried here: its size and place are right, and nobody takes it for an empty one
      Object.defineProperty(file, 'size', { value: f.size }); file.arrayBuffer = file.text = () => Promise.reject(new Error(`${f.name} is too large to be read in the page`));
    }
    paths.set(file, f.path); return file;
  });
  const items = files.map((file, i) => ({ kind: 'file', type: file.type, getAsFile: () => (list[i].dir ? null : file), webkitGetAsEntry: () => ({ isFile: !list[i].dir, isDirectory: Boolean(list[i].dir), name: file.name, fullPath: `/${file.name}` }), getAsString() {} }));
  return { files, items, types: ['Files'], dropEffect: 'copy', effectAllowed: 'all', getData: () => '', setData() {}, clearData() {}, setDragImage() {} };
}

/**
 * WebView2 tells every listener in turn, and stops at one that fails. Tauri's own comes first and fails at anything that is
 * no text (seen on Windows Server 2025: ours never heard a word). So this is a text in the shape of Tauri's, without its
 * key: Tauri lets it lie, and drops.rs hears it.
 */
const said = (n) => JSON.stringify({ cmd: 'akron-files', akronFiles: n, callback: 0, error: 0, payload: null, __TAURI_INVOKE_KEY__: '' });

function install(win, ask) {
  const PLAIN_PICTURE = /^image\.(png|jpe?g|tiff?|gif|bmp)$/i; // a copied picture, not a file: WebKit and Chromium call it that
  const hold = (type) => (e) => {
    if (!e.isTrusted) return; // the second round, or the page's own
    const from = type === 'drop' ? e.dataTransfer : e.clipboardData;
    const files = from ? Array.from(from.files || []) : [];
    const bare = !files.length && Boolean(from) && kept(from);
    if (!files.length && !bare) return;
    // Text beside the file is meant for the field: the browser has to put it in, and it does that only with the real event.
    if (type === 'paste' && ((files.length && files.every((f) => PLAIN_PICTURE.test(f.name))) || (from.getData('text/plain') || '').trim())) return;
    let transfer = copyOf(from, files);
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    e.preventDefault();
    e.stopImmediatePropagation();
    const n = ++turn;
    const webview2 = win.chrome && win.chrome.webview;
    let why = ''; // written into the log by the back end: a file without its place must not stay a riddle
    try { if (webview2) { if (webview2.postMessageWithAdditionalObjects) webview2.postMessageWithAdditionalObjects(said(n), files); else why = 'this WebView2 cannot hand over files'; } } catch (err) { why = String((err && err.message) || err); }
    Promise.resolve().then(() => ask({ n, ...(why ? { why } : {}), paste: type === 'paste', ...(bare ? { whole: true } : {}) })).then((list) => { if (!Array.isArray(list)) return; if (!bare) match(files, list); else if (list.length) transfer = made(win, list); }, () => {}).then(() => {
      const init = { bubbles: true, cancelable: true, composed: true };
      let again;
      if (type === 'drop') {
        for (const k of ['screenX', 'screenY', 'clientX', 'clientY', 'ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'button', 'buttons']) init[k] = e[k];
        again = new win.DragEvent('drop', { ...init, view: win });
      } else again = new win.ClipboardEvent('paste', init);
      Object.defineProperty(again, type === 'drop' ? 'dataTransfer' : 'clipboardData', { value: transfer, enumerable: true });
      const to = target && target.isConnected ? target : (type === 'drop' && win.document.elementFromPoint(e.clientX, e.clientY)) || win.document.body;
      to.dispatchEvent(again);
    });
  };
  win.addEventListener('drop', hold('drop'), true);
  win.addEventListener('paste', hold('paste'), true);
}

module.exports = { install, pathOf, match, copyOf, made };
