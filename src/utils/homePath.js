// Show the home folder as "~" only when a path really is inside it (item 107).
// The old shorteners turned any /Users/<name> or /home/<name> into "~", so /Users/Shared/app read
// "~/app" (a folder that does not exist). The preload passes the real home folder as autobot.homeDir.

function homeDirNow() {
  try { return (typeof window !== 'undefined' && window.autobot && window.autobot.homeDir) || ''; } catch (_) { return ''; }
}

/** A local path with the real home folder written as "~"; any other path is left as it is. */
export function tildePath(p, home = homeDirNow()) {
  const s = String(p || '');
  const h = String(home || '').replace(/[\\/]+$/, '');
  if (!s || !h) return s;
  const win = /^[A-Za-z]:[\\/]/.test(h);
  const a = win ? s.toLowerCase().replace(/\//g, '\\') : s;
  const b = win ? h.toLowerCase().replace(/\//g, '\\') : h;
  if (a === b) return '~';
  const sep = win ? '\\' : '/';
  return a.startsWith(b + sep) ? '~' + s.slice(h.length) : s;
}

/** A path on another computer (SSH or cloud), whose home folder Akron does not know: /Users/x and /home/x read as "~". */
export function remoteTildePath(p) {
  return String(p || '').replace(/^\/Users\/[^/]+(?=\/|$)|^\/home\/[^/]+(?=\/|$)|^[A-Za-z]:\\Users\\[^\\]+(?=\\|$)/, '~');
}
