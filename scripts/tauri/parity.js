#!/usr/bin/env node
'use strict';
// The yardstick of the Rust version: what the Electron version does, line by line, taken from the code, and whether the
// Rust version does it. Nothing here is written from memory:
//   - every Electron call and event used by electron/ and swoopdive/ (checked against Electron's own type file) and
//     what stands for it in src-tauri/sidecar/electron-shim, looked at while running: there, hollow, or not there;
//   - every channel electron/preload.js calls, whether a handler is registered, and which gaps its handler reaches;
//   - every page and view of the window, through the functions of window.autobot it calls;
//   - every ability of Chromium the window itself uses.
// "works" is said only of what was seen in a running app: docs/rust-parity-tried.json, collected by scripts/tauri/seen.js from
// the proofs that scripts/tauri/proofs.js asks for. What the code alone says stands in a column of its own.
//
//   node scripts/tauri/parity.js [--write] [--check] [--json <file>]
//     --live   ask the running back end for its channels first (docs/rust-parity-live.json)
//     --write  docs/RUST-PARITY.md      --check  exit 1 when a gap is not explained in gaps.js
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');

const ROOT = path.join(__dirname, '..', '..');
const SHIM = path.join(ROOT, 'src-tauri', 'sidecar', 'electron-shim');
const args = process.argv.slice(2);
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SYSTEMS = ['darwin', 'win32', 'linux'];
const { judge } = require('./proofs');
/** A gap that is only "written, not yet seen" is none in the code: whether it was seen, the proofs say. */
const unseen = (g) => Boolean(g) && !g.loss && /\bnot (?:yet )?(?:seen|tried)\b/.test(g.note || '');

function files(dir, re, out = []) {
  if (!fs.existsSync(path.join(ROOT, dir))) return out;
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) { // each system has an order of its own
    if (/^(node_modules|test|native|locales)$/.test(e.name)) continue;
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) files(rel, re, out); else if (re.test(e.name)) out.push(rel);
  }
  return out;
}
const ast = (code) => { try { return parse(code, { sourceType: 'unambiguous', allowReturnOutsideFunction: true, errorRecovery: true, plugins: ['jsx'] }).program; } catch (_) { return null; } };
function visit(node, fn, up = null) {
  if (!node || typeof node.type !== 'string') return;
  if (fn(node, up) === false) return;
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'leadingComments' || k === 'trailingComments' || k === 'innerComments') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') visit(x, fn, node); } else if (v && typeof v.type === 'string') visit(v, fn, node);
  }
}

// ---- Electron's own type file: class -> members and events
function electronTypes() {
  const text = read('node_modules/electron/electron.d.ts').split('\n');
  const members = {}, events = {}, parent = {};
  let cur = '';
  for (const line of text) {
    const open = line.match(/^ {2}(?:interface|class) (\w+)(?: extends (?:NodeJS\.)?(\w+))?/);
    if (open) { cur = open[1]; members[cur] = members[cur] || new Set(); events[cur] = events[cur] || new Set(); if (open[2]) parent[cur] = open[2]; continue; }
    if (/^ {2}\}/.test(line)) { cur = ''; continue; }
    if (!cur) continue;
    const ev = line.match(/^ {4}on\(event: '([^']+)'/);
    if (ev) { events[cur].add(ev[1]); continue; }
    const m = line.match(/^ {4}(?:static |readonly )*(\w+)\??\s*[(:<]/);
    if (m && !/^(on|once|off|addListener|removeListener|constructor)$/.test(m[1])) members[cur].add(m[1]);
  }
  const all = (map, c) => { const out = new Set(); for (let k = c; k && map[k]; k = parent[k]) for (const x of map[k]) out.add(x); return out; };
  return { members: (c) => all(members, c), events: (c) => all(events, c) };
}
const T = electronTypes();

// Names under which the code holds Electron's modules, and the type of each.
const MODULES = { app: 'App', BrowserWindow: 'BrowserWindow', webContents: 'WebContents', ipcMain: 'IpcMain', shell: 'Shell', dialog: 'Dialog', Menu: 'Menu', Tray: 'Tray', tray: 'Tray', globalShortcut: 'GlobalShortcut', nativeImage: 'NativeImage', nativeTheme: 'NativeTheme', protocol: 'Protocol', session: 'Session', screen: 'Screen', clipboard: 'Clipboard', systemPreferences: 'SystemPreferences', safeStorage: 'SafeStorage', powerMonitor: 'PowerMonitor', powerSaveBlocker: 'PowerSaveBlocker', Notification: 'Notification', utilityProcess: 'UtilityProcess', desktopCapturer: 'DesktopCapturer', contentTracing: 'ContentTracing', webFrameMain: 'WebFrameMain', crashReporter: 'CrashReporter' };
// Things reached through a variable of any name: they are known by a member only that class has.
const INSTANCES = ['BrowserWindow', 'WebContents', 'Session', 'NativeImage', 'Tray', 'Menu', 'WebRequest', 'Protocol', 'Debugger', 'CommandLine', 'Dock', 'NavigationHistory', 'Cookies', 'Notification', 'App', 'Screen', 'PowerMonitor', 'SystemPreferences', 'Shell', 'Clipboard', 'SafeStorage'];
const COMMON = new Set('show close hide focus blur on once off send get set then catch add remove delete clear push pop call apply bind name id title body icon label url type level value values keys entries has size length path state data stop start reload copy cut paste undo redo print write read end pause resume cancel open handle fetch request destroy isDestroyed quit exit getName getVersion actions sound silent subtitle urgency reply click items frame session ipc debugger mainFrame dock center getTitle setTitle setTimeout getURL loadURL append insert popup setProxy resolve addRepresentation resize crop isEmpty getSize toString register clone replace invalidate attach detach isAttached getState isPaused isActive getPath setPath getLocale isReady cookies protocol hide relaunch whenReady setName clearCache badgeCount commandLine isRegistered userAgent destroyed ready getType fromId stopRecording startRecording fromPartition isSupported getAllDisplays beep'.split(' '));

/** What the stand-in gives for a member: 'there' | 'hollow' | 'none'. */
function shim() {
  process.env.AKRON_APP_ROOT = ROOT;
  const Module = require('module');
  const orig = Module._resolveFilename;
  Module._resolveFilename = function (r, ...a) { return r === 'electron' ? path.join(SHIM, 'index.js') : orig.call(this, r, ...a); };
  const el = require(path.join(SHIM, 'index.js'));
  const bw = require(path.join(SHIM, 'browser-window.js'));
  const win = new bw.BrowserWindow({ show: false });
  const s = el.session.fromPartition('persist:x');
  const tray = Object.create(el.Tray.prototype);
  const it = {
    App: el.app, BrowserWindow: [win, el.BrowserWindow], WebContents: [win.webContents, el.webContents], IpcMain: el.ipcMain, Shell: el.shell, Dialog: el.dialog, Menu: [el.Menu.buildFromTemplate([]), el.Menu], Tray: tray,
    GlobalShortcut: el.globalShortcut, NativeImage: [el.nativeImage.createEmpty(), el.nativeImage], NativeTheme: el.nativeTheme, Protocol: s.protocol, Session: [s, el.session], WebRequest: s.webRequest, Cookies: s.cookies, Screen: el.screen, Clipboard: el.clipboard,
    SystemPreferences: el.systemPreferences, SafeStorage: el.safeStorage, PowerMonitor: el.powerMonitor, PowerSaveBlocker: el.powerSaveBlocker, Notification: [new el.Notification(), el.Notification], UtilityProcess: el.utilityProcess, DesktopCapturer: el.desktopCapturer,
    ContentTracing: el.contentTracing, WebFrameMain: el.webFrameMain, CrashReporter: el.crashReporter, Debugger: win.webContents.debugger, CommandLine: el.app.commandLine, Dock: el.app.dock || {}, NavigationHistory: win.webContents.navigationHistory, DownloadItem: {},
  };
  const text = fs.readdirSync(SHIM, { recursive: true }).filter((f) => f.endsWith('.js')).sort((a, b) => (a.replace(/\\/g, '/') < b.replace(/\\/g, '/') ? -1 : 1)).map((f) => fs.readFileSync(path.join(SHIM, f), 'utf8')).join('\n');
  const hollowSource = (fn) => {
    const src = Function.prototype.toString.call(fn).replace(/\s+/g, ' ').trim();
    const bodyless = src.replace(/^(?:async )?(?:static )?(?:function )?[\w$]*\s*\([^)]*\)\s*\{(.*)\}$/, '$1').trim();
    if (bodyless === '') return true;
    const answer = src.match(/^(?:async )?[\w$]*\s*\([^)]*\)\s*\{ ?return ([^;{}]*);? ?\}$/) || src.match(/^(?:async )?\([^)]*\) => (.*)$/) || src.match(/^\w+ => (.*)$/);
    if (!answer) return /^(?:async )?[\w$]*\s*\([^)]*\)\s*\{ ?throw new Error/.test(src);
    const v = answer[1].trim().replace(/^\((.*)\)$/, '$1');
    return /^(?:true|false|null|undefined|0|1|60|\d+|''|'[^']*'|"[^"]*"|\[\]|\[0, 0\]|\{\}|\{ [^()]*\}|Promise\.(?:resolve|reject)\((?:[^()]*|new Error\([^()]*\)|\{[^()]*\})\)|Buffer\.alloc\(\d+\))$/.test(v);
  };
  return {
    member(cls, m) {
      if (cls === 'Dock' || (cls === 'App' && m === 'dock')) return 'there'; // only macOS has a Dock; its calls are made in areas/system.js, and the list is to say the same on every system
      for (const o of [].concat(it[cls] || [])) {
        if (!o || !(m in o)) continue;
        let v; try { v = o[m]; } catch (_) { return 'there'; }
        if (typeof v !== 'function') return 'there';
        return hollowSource(v) ? 'hollow' : 'there';
      }
      return 'none';
    },
    event: (name) => new RegExp(`emit\\((?:s\\.\\w+ \\? )?[^)]*'${name.replace(/[-]/g, '\\-')}'`).test(text),
    electron: el,
  };
}

// ---- the back end: functions, what each calls, and the Electron members each uses
function backEnd() {
  const mods = new Map(); // file -> { fns: Map(name -> { uses:Set, calls:Set }), requires: Map(local -> file), handlers: [[channel, key]] }
  const uses = new Map(); // "Class.member" / "Class#event" -> Set(file)
  const note = (k, f) => { if (!uses.has(k)) uses.set(k, new Set()); uses.get(k).add(f); };
  const list = [...files('electron', /\.c?js$/), ...files('swoopdive/src', /\.c?js$/)].filter((f) => !/preload\.js$|electron\/ide-extensions\/|electron\/cli\//.test(f));
  const instanceOf = new Map();
  for (const c of INSTANCES) for (const m of T.members(c)) if (!COMMON.has(m)) instanceOf.set(m, [...(instanceOf.get(m) || []), c]);
  const NODEISH = new Set(['addListener', 'removeListener', 'emit', 'listenerCount', 'setMaxListeners', 'removeAllListeners']);
  for (const file of list) {
    const code = read(file);
    const program = ast(code);
    if (!program) continue;
    const touches = /require\(['"]electron|\belectron\b|webContents|BrowserWindow|\bapp\b/.test(code);
    const mod = { fns: new Map(), requires: new Map(), handlers: [] };
    mods.set(file, mod);
    const resolveReq = (r) => { if (!r.startsWith('.')) return null; const p = path.posix.normalize(path.posix.join(path.posix.dirname(file), r)); return [p, `${p}.js`, `${p}/index.js`].find((x) => fs.existsSync(path.join(ROOT, x)) && fs.statSync(path.join(ROOT, x)).isFile()) || null; };
    const reqOf = (n) => (n && n.type === 'CallExpression' && n.callee.name === 'require' && n.arguments[0] && typeof n.arguments[0].value === 'string' ? n.arguments[0].value : null);
    const stack = [];
    const fnFor = (name) => { if (!mod.fns.has(name)) mod.fns.set(name, { uses: new Set(), calls: new Set() }); return mod.fns.get(name); };
    const here = () => stack[stack.length - 1] || fnFor('(file)');
    const isFn = (n) => n && /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ObjectMethod|ClassMethod)$/.test(n.type);
    let anon = 0;
    (function go(node, up, key) {
      if (!node || typeof node.type !== 'string') return;
      let pushed = false;
      if (isFn(node)) {
        let name = node.id && node.id.name;
        if (!name && up) {
          if (up.type === 'VariableDeclarator' && up.id.name) name = up.id.name;
          else if (up.type === 'AssignmentExpression') name = up.left.name || (up.left.property && up.left.property.name);
          else if (up.type === 'ObjectProperty' || node.type === 'ObjectMethod' || node.type === 'ClassMethod') name = ((node.key || up.key) || {}).name;
          else if (up.type === 'CallExpression' && up.callee.type === 'MemberExpression' && /^handle(Once)?$|^on$/.test(up.callee.property.name || '') && up.arguments[0] && typeof up.arguments[0].value === 'string') name = `channel:${up.arguments[0].value}`;
        }
        const f = fnFor(name || `(anon${anon++})`);
        if (stack.length) here().calls.add(name || `(anon${anon - 1})`); // what is written inside a function belongs to it
        stack.push(f); pushed = true;
      }
      if (node.type === 'VariableDeclarator' && node.init) {
        const base = node.init.type === 'MemberExpression' ? node.init.object : node.init;
        const r = reqOf(base) && resolveReq(reqOf(base));
        if (r) {
          if (node.id.type === 'Identifier') mod.requires.set(node.id.name, [r, node.init.type === 'MemberExpression' ? node.init.property.name : null]);
          else if (node.id.type === 'ObjectPattern') for (const p of node.id.properties) if (p.type === 'ObjectProperty') mod.requires.set((p.value.name || (p.value.left && p.value.left.name)), [r, p.key.name]);
        }
      }
      if (node.type === 'CallExpression') {
        const c = node.callee;
        if (c.type === 'Identifier') here().calls.add(c.name);
        else if (c.type === 'MemberExpression' && !c.computed) {
          const r = reqOf(c.object) && resolveReq(reqOf(c.object));
          if (r) here().calls.add(`${r}::${c.property.name}`);
          else if (c.object.type === 'Identifier') here().calls.add(`${c.object.name}.${c.property.name}`);
          const first = node.arguments[0];
          if (first && typeof first.value === 'string') {
            if (/^(handle|handleOnce|on)$/.test(c.property.name) && /^(ipcMain|ipc)$/.test(c.object.name || '') && /:/.test(first.value)) {
              const h = node.arguments[1];
              mod.handlers.push([first.value, h && h.type === 'Identifier' ? h.name : `channel:${first.value}`]);
            } else if (touches && /^(on|once)$/.test(c.property.name)) {
              const cls = MODULES[c.object.name] || (c.object.type === 'MemberExpression' && c.object.property.name === 'webContents' ? 'WebContents' : null);
              const any = ['App', 'BrowserWindow', 'WebContents', 'Session', 'Tray', 'Screen', 'PowerMonitor', 'NativeTheme', 'Notification'];
              const hit = cls ? (T.events(cls).has(first.value) ? cls : null) : (/-/.test(first.value) ? any.find((k) => T.events(k).has(first.value)) : null);
              if (hit) { const k = `${hit}#${first.value}`; note(k, file); here().uses.add(k); }
            }
          }
        }
      }
      if (touches && (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') && !node.computed && node.property.name) {
        const m = node.property.name;
        const o = node.object;
        const name = o.type === 'Identifier' ? o.name : ((o.type === 'MemberExpression' || o.type === 'OptionalMemberExpression') && !o.computed ? o.property.name : null);
        let k = null;
        if (name && MODULES[name] && T.members(MODULES[name]).has(m) && !NODEISH.has(m) && !(name === 'app' && COMMON.has(m) && !/^(quit|exit|focus|show|hide|dock|getName|getVersion)$/.test(m))) k = `${MODULES[name]}.${m}`;
        else if (name && MODULES[name] && MODULES[name] === 'Session' && /^(defaultSession|fromPartition)$/.test(m)) k = `Session.${m}`;
        else if (instanceOf.has(m) && !(name && MODULES[name]) && !/^(document|window|fs|path|process|JSON|Math|Object|self|deps|opts|db)$/.test(name || '')) { const cls = instanceOf.get(m); if (cls.length === 1 || cls.includes('WebContents') || cls.includes('BrowserWindow')) k = `${cls.includes('WebContents') && !/win/i.test(name || '') ? 'WebContents' : cls[0]}.${m}`; }
        if (k) { note(k, file); here().uses.add(k); }
      }
      for (const kk of Object.keys(node)) {
        if (/^(loc|leadingComments|trailingComments|innerComments|extra)$/.test(kk)) continue;
        const v = node[kk];
        if (Array.isArray(v)) { for (const x of v) go(x, node, kk); } else if (v && typeof v.type === 'string') go(v, node, kk);
      }
      if (pushed) stack.pop();
    })(program, null, '');
  }
  return { mods, uses };
}

/** All Electron members a function reaches, through its own file and the modules it calls by name. */
function reacher({ mods }) {
  const memo = new Map();
  return function reach(file, name, seen = new Set()) {
    const id = `${file}::${name}`;
    if (memo.has(id)) return memo.get(id);
    if (seen.has(id)) return new Set();
    seen.add(id);
    const mod = mods.get(file); const fn = mod && mod.fns.get(name);
    const out = new Set(fn ? fn.uses : []);
    for (const c of fn ? fn.calls : []) {
      let to = null;
      if (c.includes('::')) to = c.split('::');
      else if (c.includes('.')) { const [o, m] = c.split('.'); const r = mod.requires.get(o); if (r) to = [r[0], m]; } else if (mod.fns.has(c)) to = [file, c];
      else if (mod.requires.has(c)) { const r = mod.requires.get(c); to = [r[0], r[1] || c]; }
      if (to) for (const u of reach(to[0], to[1], seen)) out.add(u);
    }
    memo.set(id, out);
    return out;
  };
}

// ---- the window: function of window.autobot -> channel; page -> functions
function preload() {
  const map = new Map(); // function -> [channels]
  const program = ast(read('electron/preload.js'));
  visit(program, (n) => {
    if (n.type !== 'CallExpression' || !(n.callee.property && n.callee.property.name === 'exposeInMainWorld')) return true;
    (function props(obj, prefix) {
      for (const p of obj.properties || []) {
        const name = p.key && (p.key.name || p.key.value);
        if (!name) continue;
        const v = p.type === 'ObjectMethod' ? p : p.value;
        if (v && v.type === 'ObjectExpression') { props(v, `${prefix}${name}.`); continue; }
        const ch = [];
        visit(v, (x) => { if (x.type === 'CallExpression' && x.callee.property && /^(invoke|send|on)$/.test(x.callee.property.name) && x.arguments[0] && typeof x.arguments[0].value === 'string') ch.push([x.callee.property.name, x.arguments[0].value]); return true; });
        map.set(prefix + name, ch);
      }
    })(n.arguments[1], '');
    return false;
  });
  return map;
}

function pages(api) {
  const names = new Set([...api.keys()].flatMap((k) => [k, k.split('.').pop()]));
  const cache = new Map();
  const callsOf = (file) => {
    if (cache.has(file)) return cache.get(file);
    const got = { calls: new Set(), imports: new Set(), text: '' };
    cache.set(file, got);
    const text = read(file); got.text = text;
    for (const m of text.matchAll(/(?:\bapi|window\.autobot|autobot\(\)|\bbridge|\bab)\??\.(\w+)(?:\??\.(\w+))?/g)) { if (names.has(`${m[1]}.${m[2]}`)) got.calls.add(`${m[1]}.${m[2]}`); else if (names.has(m[1])) got.calls.add(m[1]); }
    for (const m of text.matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) {
      const p = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1]));
      const hit = [p, `${p}.js`, `${p}.jsx`, `${p}.mjs`, `${p}/index.js`, `${p}/index.jsx`].find((x) => fs.existsSync(path.join(ROOT, x)) && fs.statSync(path.join(ROOT, x)).isFile());
      if (hit && /\.(jsx?|mjs)$/.test(hit) && hit !== 'src/App.jsx') got.imports.add(hit);
    }
    return got;
  };
  const all = (file, seen = new Set()) => { if (seen.has(file)) return seen; seen.add(file); for (const i of callsOf(file).imports) all(i, seen); return seen; };
  const out = [];
  const groups = [['Views and panes', files('src/components', /\.jsx$/).concat(files('src/features', /\.jsx$/), files('src/ide', /\.jsx$/)).filter((f) => !/\/settings\//.test(f))], ['Settings', files('src/components/settings', /\.jsx$/)], ['The window itself', ['src/App.jsx', 'src/main.jsx', ...files('src/hooks', /\.jsx?$/)]]];
  for (const [group, list] of groups) for (const f of list) {
    const calls = new Set();
    for (const x of group === 'The window itself' ? [f] : all(f)) for (const c of callsOf(x).calls) calls.add(c);
    out.push({ group, file: f, calls: [...calls], guest: /<webview\b/.test(callsOf(f).text) });
  }
  const sections = [...read('src/App.jsx').split('const SETTINGS_SECTIONS = [')[1].split('\n];')[0].matchAll(/id: '([^']+)'.*?label: '([^']+)'/g)].map((m) => ({ id: m[1], label: m[2] }));
  return { list: out, sections };
}

// ---- abilities of Chromium that the window's own code uses
const ABILITIES = [
  ['<webview> guest pages', /<webview\b/], ['Paths of dropped files (webUtils.getPathForFile)', /getPathForFile|pathForFile/], ['Drag and drop inside the window', /onDrop=|addEventListener\('drop'/], ['Microphone (getUserMedia)', /getUserMedia/], ['Audio worklet', /AudioWorkletNode/], ['Speech recognition of the browser', /webkitSpeechRecognition/],
  ['Speech output of the browser', /speechSynthesis/], ['Workers', /new Worker(?:Ctor)?\(/], ['WebAssembly', /WebAssembly/], ['WebGL', /webgl/i], ['Clipboard: read by script', /clipboard\.read(?:Text)?\(/], ['Clipboard: write by script', /clipboard\.write(?:Text)?\(/], ['Window dragging by CSS (-webkit-app-region)', /-webkit-app-region|WebkitAppRegion/],
  ['Browser storage (localStorage)', /localStorage\./], ['requestIdleCallback', /requestIdleCallback/], ['OffscreenCanvas', /OffscreenCanvas/], ['Notifications of the browser', /new Notification\(/], ['Pop-up windows (window.open)', /window\.open\(/], ['View transitions', /startViewTransition/], ['EyeDropper', /EyeDropper/], ['Screen capture (getDisplayMedia)', /getDisplayMedia/],
  ['Printing (window.print)', /window\.print\(/], ['Right-click menu of the page', /onContextMenu|addEventListener\('contextmenu'/], ['Scroll bars drawn by CSS (::-webkit-scrollbar)', /::-webkit-scrollbar/], ['Blurred backgrounds (backdrop-filter)', /backdrop-filter|backdropFilter/], ['Custom elements zoom (CSS zoom)', /\bzoom:/],
];

function build(live = null, tried = {}) {
  const saw = Object.fromEntries(SYSTEMS.map((x) => [x, { channels: new Set((tried[x] || {}).channels), api: new Set((tried[x] || {}).api), lines: (tried[x] || {}).lines || {} }]));
  // state: 'works' when it was seen, 'open' when only the code says so; a real gap stays what it is.
  const settle = (row, seen) => { row.code = row.state; row.state = Object.fromEntries(SYSTEMS.map((x) => [x, row.code[x] !== 'works' ? row.code[x] : (seen(x) ? 'works' : 'open')])); return row; };
  const gaps = require(path.join(SHIM, 'gaps.js'));
  const s = shim();
  const be = backEnd();
  const reach = reacher(be);
  const stateOf = (key, sys) => { const g = gaps.api[key]; if (!g) return null; if (unseen(g)) return 'works'; const st = typeof g.state === 'string' ? g.state : (g.state[sys] || 'works'); return st; };
  const api = [...be.uses.keys()].sort().map((key) => {
    const [cls, m] = key.split(/[.#]/); const event = key.includes('#');
    const found = event ? (s.event(m) ? 'there' : 'none') : (m === 'defaultSession' || m === 'fromPartition' ? 'there' : s.member(cls, m));
    const row = { key, event, found, files: [...be.uses.get(key)], explained: Boolean(gaps.api[key]), note: (gaps.api[key] || {}).note || '' };
    row.state = Object.fromEntries(SYSTEMS.map((sys) => [sys, stateOf(key, sys) || (found === 'there' ? 'works' : 'missing')]));
    return row;
  });
  const bad = new Map(api.filter((r) => SYSTEMS.some((x) => r.state[x] !== 'works')).map((r) => [r.key, r]));
  const handlers = new Map();
  for (const [file, mod] of be.mods) for (const [ch, fn] of mod.handlers) if (!handlers.has(ch)) handlers.set(ch, [file, fn]);
  for (const ch of live || []) if (!handlers.has(ch)) handlers.set(ch, ['(name put together at run time)', '']);
  const pre = preload();
  const wanted = new Map(); const pushed = new Set();
  for (const [fn, list] of pre) for (const [kind, ch] of list) { if (kind === 'on') pushed.add(ch); else wanted.set(ch, [...(wanted.get(ch) || []), fn]); }
  const worst = (keys, sys) => { let w = 'works'; for (const k of keys) { const st = bad.get(k).state[sys]; if (st === 'missing') return 'missing'; if (st === 'worse') w = 'worse'; } return w; };
  const channels = [...new Set([...wanted.keys(), ...handlers.keys()])].sort().map((ch) => {
    const h = handlers.get(ch);
    const direct = h ? [...reach(h[0], h[1])].filter((k) => bad.has(k)) : [];
    const own = gaps.channels[ch];
    const state = Object.fromEntries(SYSTEMS.map((sys) => [sys, own ? (typeof own.state === 'string' ? own.state : own.state[sys] || 'works') : (h ? (direct.length ? worst(direct, sys) : 'works') : 'missing')]));
    return { channel: ch, handler: h ? h[0] : null, used: wanted.get(ch) || [], gaps: direct, state, note: own ? own.note : '' };
  });
  const byChannel = new Map(channels.map((c) => [c.channel, c]));
  const pg = pages(pre);
  const rank = { works: 0, worse: 1, missing: 2 };
  const views = pg.list.map((p) => {
    const hit = [];
    for (const c of p.calls) for (const [kind, ch] of pre.get(c) || []) if (kind !== 'on') { const x = byChannel.get(ch); if (x && SYSTEMS.some((sys) => x.state[sys] !== 'works')) hit.push(x); }
    const state = Object.fromEntries(SYSTEMS.map((sys) => { const base = p.guest && !unseen(gaps.window['<webview> guest pages']) ? gaps.window['<webview> guest pages'].state : 'works'; const g = typeof base === 'string' ? base : base[sys]; const own = [g, ...hit.map((x) => x.state[sys])].reduce((a, b) => (rank[b] > rank[a] ? b : a), 'works'); return [sys, own === 'missing' && !p.guest && hit.length < p.calls.length ? 'worse' : own]; }));
    return { ...p, state, hit: [...new Set(hit.map((x) => x.channel))] };
  });
  const srcText = [...files('src', /\.(jsx?|mjs|css)$/)].map((f) => [f, read(f)]);
  const window_ = ABILITIES.map(([name, re]) => { const where = srcText.filter(([, t]) => re.test(t)).map(([f]) => f); const g = unseen(gaps.window[name]) ? null : gaps.window[name]; return { name, files: where, note: (gaps.window[name] || {}).note || '', state: Object.fromEntries(SYSTEMS.map((sys) => [sys, g ? (typeof g.state === 'string' ? g.state : g.state[sys] || 'works') : 'works'])), note: g ? g.note : '' }; }).filter((x) => x.files.length);
  const nothing = (r) => r.found !== 'there' && r.explained && SYSTEMS.every((x) => r.state[x] === 'works') && !unseen(gaps.api[r.key]); // a placeholder on purpose: there is nothing to see
  const unexplained = api.filter((r) => r.found !== 'there' && !r.explained).map((r) => `${r.key} (${r.found}; ${r.files.slice(0, 3).join(', ')})`);
  const features = gaps.features.map((f) => {
    const mine = channels.filter((c) => f.channels.test(c.channel)); for (const c of mine) if (!c.feature) c.feature = f.name;
    const hit = mine.filter((c) => SYSTEMS.some((x) => c.state[x] !== 'works'));
    const limit = (x) => (!f.state || unseen(f) ? 'works' : (typeof f.state === 'string' ? f.state : f.state[x] || 'works'));
    // One broken channel of many makes a feature worse, not missing; the limit written down may say more.
    const from = (x) => { const w = hit.map((c) => c.state[x]).filter((y) => y !== 'works'); return !w.length ? 'works' : (w.length === mine.length && w.every((y) => y === 'missing') ? 'missing' : 'worse'); };
    return { name: f.name, count: mine.length, hit: hit.map((c) => c.channel), state: Object.fromEntries(SYSTEMS.map((x) => [x, rank[limit(x)] >= rank[from(x)] ? limit(x) : from(x)])), note: [f.note, hit.length ? `${hit.length} of ${mine.length} channels: ${[...new Set(hit.flatMap((c) => c.gaps))].slice(0, 4).join(', ')}` : ''].filter(Boolean).join('; ') };
  });
  const known = new Set(gaps.features.flatMap((f) => channels.filter((c) => f.channels.test(c.channel)).map((c) => c.channel)));
  const rest = channels.filter((c) => !known.has(c.channel));
  if (rest.length) features.push({ name: 'Everything else (channels in none of the lines above)', count: rest.length, hit: rest.filter((c) => SYSTEMS.some((x) => c.state[x] !== 'works')).map((c) => c.channel), state: Object.fromEntries(SYSTEMS.map((x) => [x, rest.some((c) => c.state[x] !== 'works') ? 'worse' : 'works'])), note: `${rest.length} channels` });
  for (const r of api) settle(r, (x) => nothing(r) || saw[x].api.has(r.key));
  for (const c of channels) settle(c, (x) => saw[x].channels.has(c.channel));
  for (const f of features) { f.proof = Object.fromEntries(SYSTEMS.map((x) => [x, judge(f.name, x, saw[x].lines)])); settle(f, (x) => f.proof[x].seen.length > 0 && !f.proof[x].left.length); f.channelsSeen = Object.fromEntries(SYSTEMS.map((x) => [x, channels.filter((c) => c.feature === f.name && saw[x].channels.has(c.channel)).length])); }
  for (const v of views) { v.code = v.state; v.asks = [...new Set(v.calls.flatMap((c) => (pre.get(c) || []).filter(([k]) => k !== 'on').map(([, ch]) => ch)))]; v.seen = Object.fromEntries(SYSTEMS.map((x) => [x, v.asks.filter((c) => saw[x].channels.has(c)).length])); }
  for (const w of window_) w.code = w.state;
  return { api, channels, views, window: window_, features, sections: pg.sections, pushed: [...pushed].sort(), unexplained };
}

function markdown(d, tried = {}) {
  const names = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
  const count = (rows, sys, st, of = 'state') => rows.filter((r) => r[of][sys] === st).length;
  const cells = (r, of = 'state') => SYSTEMS.map((x) => r[of][x]);
  const same = (v) => (new Set(v).size === 1 ? v[0] : v.join(' / '));
  const out = [];
  const t = (h, rows) => { out.push(`| ${h.join(' | ')} |`, `|${h.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`), ''); };
  out.push('# Rust version: parity with the Electron version', '', `Made by \`node scripts/tauri/parity.js --write\` from the code of version ${require('../../package.json').version}; do not edit by hand. The reasons come from \`src-tauri/sidecar/electron-shim/gaps.js\`, what was seen from \`docs/rust-parity-tried.json\` (\`scripts/tauri/seen.js\`).`, '',
    '- **works**: seen in a running app of that system, by every proof that `scripts/tauri/proofs.js` asks for.', '- **open**: the code is there and reaches no gap, but not everything of it was seen yet. "From the code" has a column of its own.', '- **worse**, **missing**: known to be so.', '', 'The Rust version replaces the old one on a system when none of its features is open, worse or missing there.', '');
  out.push('## Where it was seen', '');
  t(['System', 'Commit', 'Where', 'Proofs'], SYSTEMS.flatMap((x) => ((tried[x] || {}).runs || []).filter((r) => r.proofs.length).map((r) => [names[x], r.commit, r.where || '-', r.proofs.join(', ')])));
  out.push('## Summary', '');
  t(['', 'lines', ...SYSTEMS.map((x) => `${names[x]}: works / open / worse / missing`)], [['Features', d.features], ['Channels', d.channels], ['Electron calls and events in use', d.api]].map(([n, rows]) => [n, rows.length, ...SYSTEMS.map((x) => ['works', 'open', 'worse', 'missing'].map((st) => count(rows, x, st)).join(' / '))]));
  t(['From the code alone', 'lines', ...SYSTEMS.map((x) => `${names[x]}: works / worse / missing`)], [['Features', d.features], ['Channels', d.channels], ['Electron calls and events in use', d.api], ['Pages and views (files)', d.views], ['Browser abilities the window uses', d.window]].map(([n, rows]) => [n, rows.length, ...SYSTEMS.map((x) => ['works', 'worse', 'missing'].map((st) => count(rows, x, st, 'code')).join(' / '))]));
  out.push('## Features', '');
  const list = (f, k) => { const by = new Map(); for (const x of SYSTEMS) for (const w of f.proof[x][k]) by.set(w, [...(by.get(w) || []), names[x]]); return [...by].map(([w, on]) => (on.length === SYSTEMS.length ? w : `${on.join(', ')}: ${w}`)).join('; '); };
  t(['Feature', 'macOS', 'Windows', 'Linux', 'from the code', 'channels seen', 'proof', 'still to be seen'], d.features.map((f) => [f.name, ...cells(f), same(cells(f, 'code')), f.count ? `${SYSTEMS.map((x) => f.channelsSeen[x]).join(' / ')} of ${f.count}` : '-', list(f, 'seen') || '-', list(f, 'left') || '-']));
  const gap = (rows) => rows.filter((r) => SYSTEMS.some((x) => r.code[x] !== 'works'));
  out.push('## Known to be worse or missing', '');
  const known = [...gap(d.api).map((r) => [`\`${r.key}\``, ...cells(r, 'code'), r.note]), ...gap(d.channels).map((r) => [`\`${r.channel}\``, ...cells(r, 'code'), r.note || r.gaps.join(', ') || 'no handler registered']), ...gap(d.window).map((r) => [r.name.replace(/</g, '&lt;'), ...cells(r, 'code'), r.note])];
  if (known.length) t(['What', 'macOS', 'Windows', 'Linux', 'why'], known); else out.push('Nothing.', '');
  out.push('## Electron calls and events not seen everywhere', '');
  t(['Call or #event', 'macOS', 'Windows', 'Linux', 'used in', 'note'], d.api.filter((r) => SYSTEMS.some((x) => r.state[x] !== 'works')).map((r) => [`\`${r.key}\``, ...cells(r), r.files.map((f) => f.replace(/^electron\//, '')).slice(0, 4).join(', ') + (r.files.length > 4 ? ` +${r.files.length - 4}` : ''), r.note.replace(/^written, not yet seen in the running app(?:: )?|^macOS: seen in the running app; elsewhere written, not yet seen$/, '')]));
  out.push('## Channels not seen yet', '', 'Their handler is there. One that only refused in the trial (no account, no key) is among them.', '');
  t(['System', 'channels'], SYSTEMS.map((x) => { const l = d.channels.filter((c) => c.state[x] === 'open').map((c) => c.channel); return [names[x], l.length === d.channels.length ? 'all' : `${l.length}: ${l.join(', ')}`]; }));
  out.push('## Pages and views', '', 'How many of the channels that a file asks for were seen (macOS / Windows / Linux).', '');
  t(['File', 'channels seen', 'of'], d.views.filter((v) => v.asks.length).map((v) => [`${v.file.replace(/^src\//, '')}${v.guest ? ' (has guest pages)' : ''}`, SYSTEMS.map((x) => v.seen[x]).join(' / '), v.asks.length]));
  out.push('## Browser abilities the window uses', '', 'From the code.', '');
  t(['Ability', 'macOS', 'Windows', 'Linux', 'files', 'note'], d.window.map((r) => [r.name.replace(/</g, '&lt;'), ...cells(r, 'code'), r.files.length, r.note]));
  out.push('## Settings pages', '', d.sections.map((x) => x.label).join(', '), '');
  return out.join('\n');
}

if (require.main === module) {
  const live = args.includes('--live') ? JSON.parse(require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'live-channels.js')], { encoding: 'utf8', maxBuffer: 1 << 26 })) : JSON.parse(read('docs/rust-parity-live.json'));
  if (args.includes('--live')) fs.writeFileSync(path.join(ROOT, 'docs', 'rust-parity-live.json'), `${JSON.stringify(live)}\n`);
  const tried = JSON.parse(read('docs/rust-parity-tried.json'));
  const d = build(live, tried);
  const j = args.indexOf('--json'); if (j >= 0) fs.writeFileSync(args[j + 1], JSON.stringify(d, null, 1));
  const md = markdown(d, tried);
  const file = path.join(ROOT, 'docs', 'RUST-PARITY.md'); const old = args.includes('--check') && fs.readFileSync(file, 'utf8') !== md; if (old) console.log('docs/RUST-PARITY.md is not what the code and the proofs say: node scripts/tauri/parity.js --write');
  if (args.includes('--write')) fs.writeFileSync(path.join(ROOT, 'docs', 'RUST-PARITY.md'), md);
  console.log(md.split('## Features')[0].split('## Summary')[1].trim());
  if (d.unexplained.length) console.log(`\nnot there or hollow, and not explained in gaps.js (${d.unexplained.length}):\n  ${d.unexplained.join('\n  ')}`);
  process.exit(args.includes('--check') && (d.unexplained.length || old) ? 1 : 0);
}
module.exports = { build, markdown };
