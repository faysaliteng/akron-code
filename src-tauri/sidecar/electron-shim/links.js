'use strict';
// Windows whose page is not the app's own but may ask the back end for a few things: artifacts (what the AI drew) and the
// pages of Chrome extensions. Under Electron each has a preload script of its own in a world of its own, and so nothing but
// what that script gives. Here the same script runs before the page's own ones, and the line is drawn in this process: the
// window may ask for what its script asks for, always about its own artifact or extension, whatever the page sends.
// Any other window without the app's preload may ask for nothing at all. Rust side: src-tauri/src/ops/window.rs.
const fs = require('fs');
const path = require('path');
const channel = require('../channel');
const codec = require('../../bridge/codec');
const urls = require('./urls');

const OURS = new Set(['__akron:inPage', '__akron:evalResult']); // what the shell's own script in every page says
const EXTENSION = /^[a-p]{32}$/;
const own = (o, k, v) => !!o && typeof o === 'object' && o[k] === v;

const KINDS = {
  'artifact-preload.js': {
    arg: '--helio-artifact-key=',
    good: (key) => key.length > 0,
    invoke: {
      'autobot:artifactSave': (key, [p]) => own(p, 'key', key),
      'autobot:artifactGet': (key, [p]) => own(p, 'key', key),
      'autobot:artifactReset': (key, [p]) => own(p, 'key', key),
      'autobot:artifactPrint': () => true, 'autobot:slidesUpload': () => true, 'autobot:slidesExportPptx': () => true, 'autobot:artifactOpenExternal': () => true,
    },
    send: {},
    home: (w) => ({ scheme: 'akronpage', host: w._label }),
    /** The document of the `data:` address comes from an address of the window's own; it has no origin there either, so no storage and nobody else's pages. */
    address: (w, url) => (/^data:text\/html/i.test(url) ? { scheme: 'akronpage', host: w._label, tail: '/' } : null),
    serve(w) {
      const m = /^data:([^,]*?)(;base64)?,([^]*)$/i.exec(w._link.shows.split('#')[0]); const body = decodeURIComponent(m[3]);
      return new Response(m[2] ? Buffer.from(body, 'base64') : body, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads allow-pointer-lock allow-presentation' } });
    },
  },
  'extension-preload.js': {
    arg: '--helio-extension-id=',
    good: (id) => EXTENSION.test(id),
    invoke: {
      'extension-host:invoke': (id, [, , o]) => own(o, 'extensionId', id),
      'extension-host:agentic-call': (id, [, , o]) => own(o, 'extensionId', id),
      'extension-host:installed': (id, [x]) => x === id,
      'extension-host:report-again': (id, [x]) => x === id,
      'extension-host:port-to-host': (id, [x]) => x === id,
    },
    send: { 'extension-host:event-ack': () => true, 'extension-host:port-to-context': () => true },
    home: (_w, link) => ({ scheme: 'helio-extension', host: link.id }),
    address: (w, url) => { const m = /^helio-extension:\/\/([a-p]{32})(\/.*)?$/i.exec(url); return m && m[1].toLowerCase() === w._link.id ? { scheme: 'helio-extension', host: w._link.id, tail: m[2] || '/' } : null; },
    serve(w, electron, url) {
      const name = ((w._opts.webPreferences || {}).partition) || ''; const s = name ? electron.session.fromPartition(name) : electron.session.defaultSession;
      const fn = s.protocol._serves && s.protocol._serves.get('helio-extension'); if (!fn) throw new Error('nobody serves helio-extension:');
      return fn(new Request(url));
    },
  },
};

/** The script of a window: its preload file as it is, with the page's side of the bridge as `electron` and the arguments the back end gave. */
function script(file, argv, platform) {
  const read = (f) => fs.readFileSync(f, 'utf8'); const bridge = path.join(__dirname, '..', '..', 'bridge');
  const parts = { electron: read(path.join(bridge, 'renderer-electron.js')), './codec': read(path.join(bridge, 'codec.js')), preload: read(file) };
  const body = Object.entries(parts).map(([n, src]) => `${JSON.stringify(n)}:function(module,exports,require,process){${src}\n}`).join(',\n');
  return `(()=>{const parts={${body}};const made={};const process=${JSON.stringify({ argv, platform, env: {}, versions: {} })};const load=(n)=>{if(!Object.prototype.hasOwnProperty.call(parts,n))throw new Error('Cannot find module '+n);if(!made[n]){const m=made[n]={exports:{}};parts[n](m,m.exports,load,process);}return made[n].exports;};load('preload');})();`;
}

/** What the window's preload says about it: nothing for the app's own windows and for those without a connection. */
function linkOf(w) {
  if (w._link === undefined) {
    const wp = w._opts.webPreferences || {}; const kind = KINDS[path.basename(String(wp.preload || ''))]; w._link = null;
    if (kind) {
      const argv = (wp.additionalArguments || []).map(String); const id = (argv.find((a) => a.startsWith(kind.arg)) || '').slice(kind.arg.length);
      if (kind.good(id)) w._link = { kind, id, argv, file: wp.preload, shows: '' };
    }
  }
  return w._link;
}

/** May this window ask for it? */
function may(w, type, m) {
  if (!w) return false;
  if (w._preload === 'main' || (type === 'send' && OURS.has(String(m.c)))) return true;
  const link = linkOf(w); const rules = link && link.kind[type]; const c = String(m.c);
  if (!rules || !Object.prototype.hasOwnProperty.call(rules, c)) return false;
  try { const a = codec.decode(m.a); return !!rules[c](link.id, Array.isArray(a) ? a : []); } catch (_) { return false; }
}

function install(electron, area, platform) {
  const win32 = platform === 'win32'; const B = electron.BrowserWindow.prototype; const { loadURL } = B;
  const byLabel = (l) => electron.BrowserWindow.getAllWindows().find((w) => w._label === l);
  for (const type of ['invoke', 'send']) {
    const all = channel.bus.listeners(type); channel.bus.removeAllListeners(type);
    channel.bus.on(type, (m) => {
      if (may(byLabel(String(m.w)), type, m)) { for (const fn of all) fn.call(channel.bus, m); return; }
      console.warn(`[tauri-bridge] window ${m.w} may not ask for '${m.c}'`);
      if (type === 'invoke') channel.write({ t: 'result', id: m.id, ok: false, e: `No handler registered for '${m.c}'` });
    });
  }

  // The handlers of a session's own schemes (session.protocol.handle), to be asked when a page of theirs is.
  const { session } = electron; const from = session.fromPartition;
  const keep = (s) => { const p = s.protocol; if (!p._serves) { const { handle } = p; p._serves = new Map(); p.handle = (scheme, fn) => { p._serves.set(scheme, fn); return handle.call(p, scheme, fn); }; } return s; };
  keep(session.defaultSession); session.fromPartition = (...a) => keep(from.apply(session, a));

  // Windows knows such an address as http://<scheme>.localhost/…: there each extension and each artifact has a scheme of its own, so that none is at home in another's pages.
  const real = ({ scheme, host }) => (win32 ? `http://${scheme}-${host}.localhost` : `${scheme}://${host}`);
  const back = (u) => { const m = win32 ? /^(?:https?:\/\/(akronpage|helio-extension)-([a-z0-9]+)\.localhost|(akronpage|helio-extension)-([a-z0-9]+):\/\/localhost)(\/[^]*)?$/i.exec(u) : /^(akronpage|helio-extension):\/\/([a-z0-9]+)(\/[^]*)?$/i.exec(u); return m && (win32 ? { scheme: m[1] || m[3], host: m[2] || m[4], tail: m[5] || '/' } : { scheme: m[1], host: m[2], tail: m[3] || '/' }); };
  const seen = urls.toElectronUrl;
  urls.toElectronUrl = (u) => {
    const at = back(String(u || '')); if (!at) return seen(u);
    if (at.scheme === 'helio-extension') return `helio-extension://${at.host}${at.tail}`;
    const w = byLabel(at.host); return w && w._link ? w._link.shows.split('#')[0] + (at.tail.match(/#.*$/) || [''])[0] : seen(u);
  };

  const served = new Map(); // a scheme is made known to the shell once, before the first window that needs it
  const ready = (scheme) => { if (!served.has(scheme)) served.set(scheme, area.call('serve', { scheme })); return served.get(scheme); };
  // The script and the pages it may show belong to a window from its making on. A window whose first page comes later (an
  // extension's, which waits for its background) is made empty before that, and it needs them just the same.
  const prepare = (w, link, { scheme, host }) => {
    if (link.script) return;
    link.script = script(link.file, link.argv, platform);
    w._enqueue(async () => { await ready(win32 ? `${scheme}-${host}` : scheme); });
    const by = w._opts.openedBy; // the background of the same extension: its page opens the window, so that the two reach each other
    w._plan = { ...w._plan, script: link.script, home: `${real({ scheme, host })}/`, ...(by && !by._destroyed && by._link && by._link.id === link.id ? { opener: by._label } : {}) };
  };
  const { _create } = B;
  B._create = function make(...a) { const link = this._destroyed ? null : linkOf(this); if (link) prepare(this, link, link.kind.home(this, link)); return _create.apply(this, a); };
  B.loadURL = function load(u, o) {
    const link = this._destroyed ? null : linkOf(this); if (!link) return loadURL.call(this, u, o);
    const at = link.kind.address(this, String(u)); if (!at) return Promise.reject(new Error(`this window does not show ${String(u).slice(0, 60)}`));
    link.shows = String(u); const base = real(at); const target = base + at.tail;
    prepare(this, link, at);
    this.webContents._loading = true;
    this._wants = target; // one that another page opens begins empty, too
    if (!this._created) this._create(target); else this._call('navigate', target);
    return this._waitLoad();
  };
  area.on('asked', async ({ id, url }) => {
    let r = { status: 404, type: 'text/plain; charset=utf-8', policy: '', body: 'Not found' };
    try {
      const at = back(String(url)); const w = at && (at.scheme === 'akronpage' ? byLabel(at.host) : electron.BrowserWindow.getAllWindows().find((x) => x._link && x._link.id === at.host));
      if (w && w._link) { const a = await w._link.kind.serve(w, electron, `helio-extension://${at.host}${at.tail}`); r = { status: a.status, type: a.headers.get('content-type') || 'application/octet-stream', policy: a.headers.get('content-security-policy') || '', body: Buffer.from(await a.arrayBuffer()).toString('latin1') }; }
    } catch (e) { r.status = 500; console.warn(`[tauri-bridge] ${String(url).slice(0, 80)}: ${e.message}`); }
    area.quiet('answer', { id, ...r });
  });
}

module.exports = { install, may, linkOf, script };
