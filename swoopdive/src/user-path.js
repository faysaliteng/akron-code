'use strict';
/**
 * The folders where a new terminal of the user looks for programs. An app from the Dock or the Start menu does not have them: a Mac gives it only the four of the system, and Windows those of the
 * moment when the user signed in. So a program that was put in a minute ago, or by nvm, WinGet or an npm with a folder of its own, would not be found, though it starts in any terminal.
 */
const fs = require('fs'); const path = require('path'); const { execFile } = require('child_process'); const MARK = 'swoopdive-path';
const ask = (file, args, { run = execFile, env, ms = 6000 }) => new Promise((yes) => {
  let done = false; const end = (t) => { if (!done) { done = true; yes(String(t || '')); } }; const t = setTimeout(() => end(''), ms + 500);
  try { const c = run(file, args, { encoding: 'utf8', timeout: ms, windowsHide: true, env, maxBuffer: 1 << 20 }, (_e, out) => { clearTimeout(t); end(out); }); if (c && c.stdin) c.stdin.end(); } catch (_) { clearTimeout(t); end(''); }
});
/** Where nvm, fnm, asdf and mise put the programs of npm. They come into a terminal by a line in a profile, which may stand in that of another shell. The newest Node first. */
function ofNode(home) {
  if (!path.posix.isAbsolute(home || '')) return []; const at = (...p) => path.posix.join(home, ...p); const nvm = at('.nvm', 'versions', 'node'); let all = []; try { all = fs.readdirSync(nvm).filter((d) => /^v\d/.test(d)); } catch (_) { /* no nvm */ }
  return [...all.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((d) => path.posix.join(nvm, d, 'bin')), at('.local', 'share', 'fnm', 'aliases', 'default', 'bin'), at('Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'), at('.asdf', 'shims'), at('.local', 'share', 'mise', 'shims')].filter((d) => fs.existsSync(d));
}
/** Those folders, in their order. Windows keeps them in its registry; everywhere else the user's own shell is asked, as a new terminal would start it. */
async function userPath({ platform = process.platform, env = process.env, run, ms } = {}) {
  if (platform === 'win32') {
    const reg = path.win32.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'reg.exe'); const has = Object.fromEntries(Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]));
    const all = await Promise.all(['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'].map((k) => ask(reg, ['query', k, '/v', 'Path'], { run, env, ms })));
    return all.flatMap((t) => { const m = /^\s+Path\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/im.exec(t); return m ? m[1].replace(/%([^%;]+)%/g, (w, n) => (has[n.toLowerCase()] === undefined ? w : has[n.toLowerCase()])).split(';') : []; }).map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => path.win32.isAbsolute(d));
  }
  const shell = path.isAbsolute(env.SHELL || '') ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
  const out = await ask(shell, ['-ilc', `echo ${MARK}; /usr/bin/printenv PATH; echo ${MARK}`], { run, ms, env: { ...env, TERM: 'dumb', DISABLE_AUTO_UPDATE: 'true' } }); // what a profile prints stands before or after the marks
  const m = new RegExp(`${MARK}\\r?\\n(.*)\\r?\\n${MARK}`).exec(out); return [...(m ? m[1].split(':').filter((d) => path.posix.isAbsolute(d)) : []), ...ofNode(env.HOME)];
}
/** Puts them behind the ones this program has already, so that nothing it finds now is found elsewhere afterwards. True: some were new. */
async function freshPath({ platform = process.platform, env = process.env, ...more } = {}) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'PATH'; const sep = platform === 'win32' ? ';' : ':'; const same = (d) => (platform === 'win32' ? d.toLowerCase().replace(/[\\/]+$/, '') : d.replace(/(?<=.)\/+$/, ''));
  const has = String(env[key] || '').split(sep).filter(Boolean); const known = new Set(has.map(same)); const fresh = []; for (const d of await userPath({ platform, env, ...more })) if (!known.has(same(d))) { known.add(same(d)); fresh.push(d); }
  if (fresh.length) env[key] = [...String(env[key] || '').split(sep).filter(Boolean), ...fresh].join(sep); return fresh.length > 0;
}
module.exports = { userPath, freshPath };
