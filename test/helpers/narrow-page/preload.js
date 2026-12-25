'use strict';
// The real page (dist/index.html) with a made-up main process: every call answers, nothing leaves this window.
const { ipcRenderer } = require('electron');
const seed = ipcRenderer.sendSync('seed');
const listeners = {}; const runs = [];
const on = (name) => (cb) => { (listeners[name] = listeners[name] || new Set()).add(cb); return () => listeners[name].delete(cb); };
const TREE = [{ name: 'store.js', path: '/work/desk/store.js', relPath: 'store.js', type: 'file' }, { name: 'README.md', path: '/work/desk/README.md', relPath: 'README.md', type: 'file' }];
const CODE = "const fs = require('fs');\nexports.save = (notes) => {\n  // Write a temp file, then rename it over notes.json: a crash never leaves it half-written.\n  fs.writeFileSync('notes.json.tmp', JSON.stringify(notes), { flush: true });\n  fs.renameSync('notes.json.tmp', 'notes.json');\n};\n".repeat(20);
const answers = {
  run: (p) => new Promise((done) => { runs.push({ ...p, done }); }),
  cancel: () => { for (const r of runs.splice(0)) r.done({ ok: true, messages: r.messages || [] }); return { ok: true }; },
  swoopdive: (op, p) => { calls.push([op, p]); if (op === 'sends') { sends = p.value; send({ type: 'swoopdive', kind: 'sends', sends }); } return { ok: true, supported: true, enabled: true, missing: [], sends }; },
  ideReadFile: (p) => ({ ok: true, path: p.path, content: CODE, language: 'javascript', size: CODE.length }), ideReadTree: () => ({ ok: true, nodes: TREE }), ideLoadLayout: () => ({ ok: true, layout: { leftTab: 'explorer', leftW: 244, bottomTab: 'terminal', bottomH: 210, rightOpen: true, rightW: 390, openTabs: TREE, activeTabPath: TREE[0].path } }),
  idePtyCreate: () => { setTimeout(() => send({ id: 'pty1', data: 'desk % npm test\r\n12 tests, 12 passed, and this line is as long as the terminal is wide, so it would break anew\r\ndesk % ' }, 'onIdePtyData'), 200); return { ok: true, id: 'pty1', ptyId: 'pty1' }; }, getSettings: () => seed.settings, getFeatures: () => ({ deepdive: true, computerUse: true }), softGfx: () => false,
  getWorkspace: () => '/work/desk', licenseStatus: () => ({ allowed: true }), lightSetupStatus: () => ({ light: false }),

};
const calls = []; let sends = 'ask';
const send = (evt, name = 'onEvent') => { for (const cb of [...(listeners[name] || [])]) cb(evt); };
// Everything else answers "no" with an empty list, whichever of the two the page wants.
const none = () => Object.assign([], { ok: false, entries: [], values: undefined, keys: undefined });
const atOnce = { takeMainNotices: () => [], platform: 'darwin' }; // these answer without a promise
const no = new Proxy(() => {}, { get: (t, key) => (key === 'toString' || key === 'valueOf' ? () => '' : typeof key === 'symbol' || key === 'then' ? undefined : /^on[A-Z]/.test(key) ? on(key) : no), apply: () => Promise.resolve(none()) }); // terminals.list(), and so on
window.autobot = new Proxy({}, { get(_t, key) {
  if (typeof key === 'symbol' || key === 'then') return undefined;
  if (Object.prototype.hasOwnProperty.call(atOnce, key)) return atOnce[key];
  if (seed.answers && Object.prototype.hasOwnProperty.call(seed.answers, key)) return async () => JSON.parse(JSON.stringify(seed.answers[key])); // what a test says the main process knows
  if (Object.prototype.hasOwnProperty.call(answers, key)) return async (...a) => answers[key](...a);
  if (/^on[A-Z]/.test(key)) return on(key);
  return no;
} });
window.__page = { send, runs, calls,
  // A job under way: the message is sent as a person sends it, and SwoopDive has said what it does.
  async start(kind) {
    const box = [...document.querySelectorAll('.composer textarea')].find((e) => e.checkVisibility()); box.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'sorry, on Saturday, not on Friday'); box.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 120)); box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    for (let i = 0; i < 60 && !runs.length; i++) await new Promise((r) => setTimeout(r, 50)); const run = runs[runs.length - 1]; if (!run) return false;
    const say = (e) => send({ runId: run.runId, convId: run.convId, ...e });
    if (kind === 'swoopdive') send({ type: 'swoopdive', kind: 'agent', convId: 'c1', on: true });
    say({ type: 'delta', text: 'I have the mail from Omar open, and I am changing the day to Saturday in the reply.\n\n' });
    say({ type: 'tool', id: 't1', name: kind === 'swoopdive' ? 'mcp__computer__swoopdive' : 'Bash', args: kind === 'swoopdive' ? { task: 'In the mail page open the draft to Omar and change Friday to Saturday' } : { command: 'npm test -- --reporter=spec test/desk.test.js' } });
    return true;
  } };
try { localStorage.clear(); for (const [k, v] of Object.entries(seed.storage)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch (_) {}
ipcRenderer.on('autobot:windowMode', (_e, mode) => { if (document.documentElement && 'compact' in mode) document.documentElement.classList.toggle('akron-compact', !!mode.compact); });

{ const was = console.error; console.error = (...a) => was(...a.map((x) => (x && x.stack) || x)); }
