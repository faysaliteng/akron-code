'use strict';
/**
 * A picture or a short film of a part of the screen, for the user: to go into a mail, a message, a document. The AI writes a line
 * (`picture 300 200 > 900 600 | Sales by month`, `film 3 s 300 200 > 900 600`); the helper takes it (badge.js), sharp and without SwoopDive's
 * sign, pointer and windows and those of password managers, but with what SwoopDive has drawn on the screen. It lies in the clipboard then,
 * and as a file in the user's folder for pictures. Nothing of it is sent anywhere by this, and the AI does not get it.
 */
const fs = require('fs'); const os = require('os'); const path = require('path');
const LONGEST = 120; // seconds
const AT = /^\(?\s*(-?\d+(?:\.\d+)?)[ ,;]+(-?\d+(?:\.\d+)?)\s*\)?$/;

/** The words behind `picture` or `film`. → { film, on: 'start' | 'stop' | '', ms, path: [[x, y], [x, y]], name, screen, title }, or null when it is no such line. */
function readShot(kind, t) {
  let s = String(t || '').trim(); const film = kind === 'film'; const out = { film };
  const cut = s.indexOf('|'); if (cut >= 0) { const title = s.slice(cut + 1).trim().replace(/^(["“])(.*)(["”])$/, '$2'); if (title) out.title = title.slice(0, 120); s = s.slice(0, cut).trim(); }
  if (film) {
    if (/^(?:stop|end|ends|cut|off|done|ready)[.!]?$/i.test(s)) return cut >= 0 ? null : { film, on: 'stop' };
    const on = /^(?:start|on|begin)\b\s*/i.exec(s); if (on) { out.on = 'start'; s = s.slice(on[0].length); }
    const l = /^(?:for\s+)?(\d+(?:[.,]\d+)?)\s*(ms|s|secs?|seconds?|min|minutes?)\b\s*/i.exec(s);
    if (l) { const n = Number(l[1].replace(',', '.')) * (/^ms$/i.test(l[2]) ? 1 : /^m/i.test(l[2]) ? 60000 : 1000); if (!(n > 0)) return null; out.ms = Math.max(500, Math.min(LONGEST * 1000, Math.round(n))); s = s.slice(l[0].length); }
    if (!on && !l) return null; // how long?
  }
  s = s.replace(/^(?:at|from)\s+(?=\(?-?\d)/i, '');
  if (!s) return out; if (/^(?:of\s+)?(?:the\s+)?(?:whole\s+|entire\s+|full\s+)?screen$/i.test(s)) return { ...out, screen: true }; if (/^(?:of\s+)?(?:the\s+|this\s+)?window$/i.test(s)) return out;
  const p = s.split(/\s*(?:->|→|>|\bto\b)\s*(?=\(?\s*-?\d)/).map((x) => AT.exec(x.trim())); if (p.length === 2 && p.every(Boolean)) return { ...out, path: p.map((q) => [+q[1], +q[2]]) };
  const four = /^(-?\d+)[ ,]+(-?\d+)[ ,]+(-?\d+)[ ,]+(-?\d+)$/.exec(s); if (four) return { ...out, path: [[+four[1], +four[2]], [+four[3], +four[4]]] };
  /* the little word is easily left out: a name in quotation marks, or a few words that are no sentence */ const bare = /^["“].+["”]$/.test(s) || (s.split(/\s+/).length <= 8 && !/[.!?;:]$|\s>\s|(?<![\p{L}\d])(?:is|are|was|were|has|have|shows?|taken|took|here|there|now|then|it|that|this|not|no|did|does|will|failed|worked)(?![\p{L}\d])/iu.test(s));
  const of = /^of\s+(\S.*)$/i.exec(s) || (bare ? [s, s] : null); return of && !/^\d/.test(of[1]) ? { ...out, name: of[1].replace(/^(["“])(.*)(["”])$/, '$2').slice(0, 200) } : null;
}

/** The user's own folder for pictures, wherever their system has it. */
function folder({ platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix; let base = p.join(home, 'Pictures');
  if (platform === 'win32') { const cloud = env.OneDrive && p.join(env.OneDrive, 'Pictures'); if (cloud && exists(cloud)) base = cloud; }
  if (platform === 'linux') { try { const m = /^\s*XDG_PICTURES_DIR="([^"\n]+)"/m.exec(read(p.join(env.XDG_CONFIG_HOME || p.join(home, '.config'), 'user-dirs.dirs'))); const d = m && m[1].replace(/^\$HOME(?=\/|$)/, home).replace(/\/+$/, ''); if (d && p.isAbsolute(d) && d !== home) base = d; } catch (_) {} }
  return p.join(base, 'SwoopDive');
}
/** A name that no file there has yet: the title that was given, or the day and the time. */
function fileFor({ dir, title = '', film = false, ending, now = new Date(), exists = fs.existsSync, platform = process.platform } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix; const two = (n) => String(n).padStart(2, '0');
  let name = String(title).normalize('NFC').replace(/\.(?:png|jpe?g|gif|mp4|mov|webm)$/i, '').replace(/[\u0000-\u001f<>:"/\\|?*\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).trim();
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) name = `${name} 1`;
  if (!name) name = `${film ? 'Film' : 'Picture'} ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}.${two(now.getSeconds())}`;
  for (let i = 1; ; i++) { const f = p.join(dir, `${name}${i > 1 ? ` ${i}` : ''}.`); if (i > 999 || !(film ? ['mp4', 'gif'] : [ending]).some((e) => exists(f + e))) return f + ending; } /* on Linux it is known only later which of the two a film becomes */
}
/** The same place, as the user's file windows understand it and without the name of the user in it. */
const said = (file, { platform = process.platform, home = os.homedir() } = {}) => (file.toLowerCase().startsWith(home.toLowerCase() + (platform === 'win32' ? '\\' : '/')) ? `${platform === 'win32' ? '%USERPROFILE%' : '~'}${file.slice(home.length)}` : file);

/**
 * What the loop uses. `dir`: another folder than the user's; `board` (Mac, for tests): another clipboard than theirs. `take({ area, film, ms, title, hide, own, ... })` → { ok, file, said, width, height, bytes, seconds, clip } or { ok: false, error };
 * `shoot(a, { onGoing })` is the helper's part.
 */
function createShots({ shoot, platform = process.platform, home = os.homedir(), dir = '', board = '', now = () => new Date(), exists = fs.existsSync, make = (d) => fs.mkdirSync(d, { recursive: true }) } = {}) {
  const at = () => dir || folder({ platform, home });
  return {
    async take({ film = false, ms = 0, title = '', ...a }, o = {}) {
      const to = at(); try { make(to); } catch (e) { return { ok: false, error: `the folder ${said(to, { platform, home })} cannot be made: ${String((e && e.message) || e).slice(0, 160)}` }; }
      const file = fileFor({ dir: to, title, film, ending: film ? (platform === 'linux' ? 'gif' : 'mp4') : 'png', now: now(), exists, platform });
      let r; try { r = await shoot({ ...a, film, ...(film ? { seconds: (ms || LONGEST * 1000) / 1000 } : {}), out: file, clip: true, ...(board ? { board } : {}) }, o); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
      if (!r || !r.ok) return { ok: false, error: String((r && r.error) || 'the helper gave no answer').slice(0, 300) }; const f = r.file || file; return { ...r, file: f, said: said(f, { platform, home }) };
    },
  };
}
const size = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
/** For the AI, after it was taken. */
function told(r, { film = false, platform = process.platform } = {}) {
  const put = `key ${platform === 'darwin' ? 'cmd' : 'ctrl'}+v`; const what = film ? `The film (${r.seconds} s, ${size(r.bytes)})` : `The picture (${r.width} × ${r.height}, ${size(r.bytes)})`;
  const clip = r.clip ? (film ? `lies in the clipboard as a file: ${put} in a mail or a message puts it in as an attachment` : `lies in the clipboard: ${put} puts it where the text cursor stands`) : 'is saved, but the clipboard could not be used';
  return `${what} ${clip}. Its file, for a window that asks for one: ${r.said}`;
}
const brief = (a) => `${a.film ? (a.on === 'stop' ? 'end the film' : `film${a.ms ? ` ${Math.round(a.ms / 100) / 10} s` : ''}`) : 'picture'}${a.on === 'stop' ? '' : a.title ? ` ${JSON.stringify(String(a.title).slice(0, 60))}` : a.name ? ` of ${JSON.stringify(String(a.name).slice(0, 60))}` : a.screen ? ' of the screen' : ''}`;
module.exports = { readShot, folder, fileFor, said, createShots, told, brief, LONGEST };
