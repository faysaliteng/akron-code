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

function install(win, ask) {
  const PLAIN_PICTURE = /^image\.(png|jpe?g|tiff?|gif|bmp)$/i; // a copied picture, not a file: WebKit and Chromium call it that
  const hold = (type) => (e) => {
    if (!e.isTrusted) return; // the second round, or the page's own
    const from = type === 'drop' ? e.dataTransfer : e.clipboardData;
    const files = from ? Array.from(from.files || []) : [];
    if (!files.length) return;
    // Text beside the file is meant for the field: the browser has to put it in, and it does that only with the real event.
    if (type === 'paste' && (files.every((f) => PLAIN_PICTURE.test(f.name)) || (from.getData('text/plain') || '').trim())) return;
    const transfer = copyOf(from, files);
    const target = (e.composedPath && e.composedPath()[0]) || e.target;
    e.preventDefault();
    e.stopImmediatePropagation();
    const n = ++turn;
    const webview2 = win.chrome && win.chrome.webview;
    try { if (webview2 && webview2.postMessageWithAdditionalObjects) webview2.postMessageWithAdditionalObjects({ akronFiles: n }, files); } catch { /* the shell then says that it does not know */ }
    Promise.resolve().then(() => ask({ n, paste: type === 'paste' })).then((list) => { if (Array.isArray(list)) match(files, list); }, () => {}).then(() => {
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

module.exports = { install, pathOf, match, copyOf };
