'use strict';
// dialog and shell through the Rust shell (native dialogs, the system opener, the Trash); clipboard through the
// operating system's own tools (pbcopy/pbpaste, PowerShell, wl-copy/xclip), synchronous like Electron's.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const channel = require('../channel');
const { testRun, inMemory } = require('./test-clipboard');

function splitWin(a, b) {
  // Electron: dialog.showX([browserWindow, ]options)
  if (a && typeof a === 'object' && a._label) return [a, b || {}];
  return [null, a || {}];
}

const dialog = {
  showOpenDialog(a, b) {
    const [win, o] = splitWin(a, b);
    return channel.host('dialog.open', { ...o, parent: win ? win._label : undefined });
  },
  showSaveDialog(a, b) {
    const [win, o] = splitWin(a, b);
    return channel.host('dialog.save', { ...o, parent: win ? win._label : undefined });
  },
  showMessageBox(a, b) {
    const [win, o] = splitWin(a, b);
    return channel.host('dialog.message', { ...o, parent: win ? win._label : undefined });
  },
  showErrorBox(title, content) {
    console.error(`[dialog] ${title}: ${content}`);
    channel.hostQuiet('dialog.error', { title: String(title || ''), content: String(content || '') });
  },
  showOpenDialogSync() { throw new Error('dialog.showOpenDialogSync is not available in the Tauri build'); },
  showSaveDialogSync() { throw new Error('dialog.showSaveDialogSync is not available in the Tauri build'); },
  showMessageBoxSync() { throw new Error('dialog.showMessageBoxSync is not available in the Tauri build'); },
  showCertificateTrustDialog() { return Promise.resolve(); },
};

const shell = {
  openExternal(url) { return channel.host('shell.openExternal', { url: String(url) }).then(() => undefined); },
  openPath(p) { return channel.host('shell.openPath', { path: String(p) }).then((r) => (typeof r === 'string' ? r : ''), (e) => String(e.message || e)); },
  showItemInFolder(p) { channel.hostQuiet('shell.showItemInFolder', { path: String(p) }); },
  trashItem(p) { return channel.host('shell.trashItem', { path: String(p) }).then(() => undefined); },
  beep() { try { process.stdout.write('\x07'); } catch (_) {} },
  writeShortcutLink() { return false; },
  readShortcutLink() { throw new Error('not available'); },
};

// ---- clipboard
function run(cmd, args, input) {
  if (testRun()) return null; // these tools know only the clipboard of the person at this computer
  try {
    const r = spawnSync(cmd, args, { input, encoding: input === undefined ? 'utf8' : undefined, timeout: 3000, windowsHide: true, env: { ...process.env, LANG: process.env.LANG || 'en_US.UTF-8', LC_ALL: process.env.LC_ALL || 'en_US.UTF-8' } });
    return r && r.status === 0 ? r : null;
  } catch (_) { return null; }
}
const linuxText = () => (process.env.WAYLAND_DISPLAY ? [['wl-paste', ['--no-newline']], ['wl-copy', []]] : [['xclip', ['-selection', 'clipboard', '-o']], ['xclip', ['-selection', 'clipboard']]]);

const clipboard = {
  readText() {
    let r = null;
    if (process.platform === 'darwin') r = run('pbpaste', []);
    else if (process.platform === 'win32') r = run('powershell.exe', ['-NoProfile', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw']);
    else { const [rd] = linuxText(); r = run(rd[0], rd[1]); }
    const s = r && typeof r.stdout === 'string' ? r.stdout : '';
    return process.platform === 'win32' ? s.replace(/\r?\n$/, '') : s;
  },
  writeText(text) {
    const t = String(text == null ? '' : text);
    if (process.platform === 'darwin') run('pbcopy', [], t);
    else if (process.platform === 'win32') run('powershell.exe', ['-NoProfile', '-Command', '$input | Set-Clipboard'], t);
    else { const [, wr] = linuxText(); run(wr[0], wr[1], t); }
  },
  readHTML() { return ''; },
  writeHTML(html) { clipboard.writeText(html); },
  readRTF() { return ''; }, writeRTF(t) { clipboard.writeText(t); },
  readBookmark() { return { title: '', url: '' }; }, writeBookmark(_t, url) { clipboard.writeText(url); },
  readFindText() { return ''; }, writeFindText() {},
  availableFormats() { const t = clipboard.readText(); return t ? ['text/plain'] : []; },
  has() { return false; },
  read() { return ''; },
  readBuffer() { return Buffer.alloc(0); },
  writeBuffer() {},
  clear() { clipboard.writeText(''); },
  readImage() {
    const { nativeImage } = require('./native-image');
    if (process.platform !== 'darwin') return nativeImage.createEmpty();
    const tmp = path.join(os.tmpdir(), `akron-clip-${process.pid}-${Date.now()}.png`);
    try {
      const script = `set f to POSIX file ${JSON.stringify(tmp)}\ntry\nset d to (the clipboard as «class PNGf»)\non error\nreturn "none"\nend try\nset h to open for access f with write permission\nwrite d to h\nclose access h\nreturn "ok"`;
      const r = run('osascript', ['-e', script]);
      if (!r || !fs.existsSync(tmp)) return nativeImage.createEmpty();
      return nativeImage.createFromPath(tmp);
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  },
  writeImage(img) {
    if (!img || typeof img.toPNG !== 'function' || process.platform !== 'darwin') return;
    const tmp = path.join(os.tmpdir(), `akron-clip-${process.pid}-${Date.now()}.png`);
    try {
      fs.writeFileSync(tmp, img.toPNG());
      run('osascript', ['-e', `set the clipboard to (read (POSIX file ${JSON.stringify(tmp)}) as «class PNGf»)`]);
    } finally { try { fs.unlinkSync(tmp); } catch (_) {} }
  },
  write(data = {}) {
    if (data.image) clipboard.writeImage(data.image);
    else if (data.text != null) clipboard.writeText(data.text);
    else if (data.html != null) clipboard.writeHTML(data.html);
  },
};

module.exports = { dialog, shell, clipboard: testRun() ? inMemory() : clipboard };
