'use strict';
/**
 * Opens a file that the user gave to the job, in its usual program or in one that is named. Which files these are, the host says
 * (`files` of createAgent); whether such a file may be opened at all says files.js. A path is always an argument of its own.
 */
const { execFile } = require('node:child_process');
const run = (cmd, args, o = {}) => new Promise((yes, no) => execFile(cmd, args, { timeout: 15000, windowsHide: true, ...o }, (e, out) => (e ? no(e) : yes(String(out || '')))));
const USUAL = 'ObjC.import("AppKit"); function run(a) { const u = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.fileURLWithPath(a[0])); return u.isNil() ? "" : ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(u.path)).replace(/\\.app$/, ""); }';

/** The program a file opens in by itself, by the name it has on the screen; '' when there is none, null when this system does not say. Linux: its helper knows. */
async function usualApp(file, platform = process.platform, native = null) { if (platform === 'linux' && native && native.usualApp) return native.usualApp(file).catch(() => null); if (platform !== 'darwin') return null; try { return (await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', USUAL, file])).trim(); } catch (_) { return null; } }

function createOpenFile(platform = process.platform, native = null) {
  return async (file, app = '') => {
    if (platform === 'darwin') {
      const beside = !!(native && native.isBeside && native.isBeside()); await run('/usr/bin/open', [...(beside ? ['-g'] : []), ...(app ? [...(/^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/i.test(app) ? ['-b'] : ['-a']), app] : []), file]);
      if (beside && app) { try { await native.activate(app, { waitMs: 5000 }); } catch (_) { /* it is told below when it did not come */ } } return null;
    }
    if (platform === 'win32') { await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', app ? 'Start-Process -FilePath $env:SWOOPDIVE_APP -ArgumentList (\'"\' + $env:SWOOPDIVE_FILE + \'"\')' : 'Invoke-Item -LiteralPath $env:SWOOPDIVE_FILE'], { env: { ...process.env, SWOOPDIVE_FILE: file, SWOOPDIVE_APP: app } }); return null; }
    if (native && native.openFile) return native.openFile({ file, app }); // { front, app }
    await run('xdg-open', [file]); return null;
  };
}
module.exports = { createOpenFile, usualApp };
