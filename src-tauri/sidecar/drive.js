'use strict';
// Test builds only (cargo feature "drive"; the shell keeps AKRON_DRIVE away from every other build and prep.js leaves
// this file out of them): a test script runs the app through this connection. scripts/tauri/drive.js is the other end.
const net = require('net');
const channel = require('./channel');

// What would show up on the screen or leave the app is written down instead of done, with an answer the script can set.
const HELD = /^(dialog\.|notification\.|shell\.|tray\.|shortcut\.|menu\.popup|app\.badge|system\.(setLogin|claimLink|notify|unnotify|bounce|appId)$)/;
const held = [];
const answers = { 'dialog.open': { canceled: true, filePaths: [] }, 'dialog.save': { canceled: true }, 'dialog.message': { response: 0, checkboxChecked: false }, 'shell.openPath': '' };

function start(spec) {
  const [port, token] = String(spec).split(':');
  if (process.env.AKRON_UNSEEN === '1' || process.env.AKRON_DRIVE_HOLD === '1') channel.setFilter((op, a) => {
    if (!HELD.test(op)) return null;
    held.push({ op, a, at: Date.now() });
    const v = answers[op];
    return Promise.resolve(Array.isArray(v) ? v.shift() : (v === undefined ? true : v));
  });
  const s = net.createConnection({ host: '127.0.0.1', port: Number(port) }, () => s.write(`${token}\n`));
  s.setEncoding('utf8');
  s.on('error', () => {});
  let buf = '';
  s.on('data', (d) => {
    buf += d; let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
      Promise.resolve().then(() => run(m)).then((v) => ({ id: m.id, v: v === undefined ? null : v }), (e) => ({ id: m.id, e: String((e && e.stack) || e) }))
        .then((r) => { let line; try { line = JSON.stringify(r); } catch (e) { line = JSON.stringify({ id: m.id, e: String(e) }); } s.write(`${line}\n`); });
    }
  });
}

function windowOf(m) {
  const all = require('./electron-shim').BrowserWindow.getAllWindows();
  const w = m.w ? all.find((x) => String(x.id) === String(m.w) || x.webContents.getURL().includes(m.w)) : all[0];
  if (!w) throw new Error(`no window ${m.w || ''}`);
  return w;
}

async function run(m) {
  const electron = require('./electron-shim');
  switch (m.op) {
    case 'page': return windowOf(m).webContents.executeJavaScript(m.js, true);
    case 'node': return Object.getPrototypeOf(async () => {}).constructor('electron', 'require', m.js)(electron, (n) => (n.startsWith('app/') ? require(require('path').join(process.env.AKRON_APP_ROOT, n.slice(4))) : require(n)));
    case 'windows': return electron.BrowserWindow.getAllWindows().map((w) => ({ id: w.id, url: w.webContents.getURL(), title: w.getTitle(), visible: w.isVisible(), bounds: w.getBounds() }));
    case 'held': return held.splice(0);
    case 'answer': answers[m.for] = m.v; return true;
    case 'quit': electron.app.quit(); return true;
    default: throw new Error(`unknown: ${m.op}`);
  }
}

module.exports = { start };
