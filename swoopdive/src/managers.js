'use strict';
/**
 * Password managers stay hidden from the AI (the setting "Hide password managers from the AI", on unless it is switched off).
 * Their windows are black in every picture and their words are left out, by the same masks that hide password fields: the
 * helper gets the list below (`hide` of `watch_start`), finds the windows with each picture and adds their places to its mask.
 * What their controls say of themselves is dropped here, before anything else of SwoopDive reads it.
 *
 * A program is known by its bundle id (macOS), its file name (Windows), or its class and its .desktop file (Linux), never by the title of a window. A pop-up that a browser
 * extension opens belongs to the browser and cannot be told from it, nor can the pages a browser keeps passwords on.
 */
const LIST = [
  { name: '1Password', mac: ['com.1password', 'com.agilebits', '2bua8c4s2c.com.1password', '2bua8c4s2c.com.agilebits'], win: ['1password'], linux: ['1password', 'com.1password.1password'], said: /\b1 ?password\b/i },
  { name: 'Bitwarden', mac: ['com.bitwarden'], win: ['bitwarden'], linux: ['bitwarden', 'com.bitwarden.desktop'], said: /\bbitwarden\b/i },
  { name: 'KeePassXC', mac: ['org.keepassxc', 'org.keepassx'], win: ['keepassxc', 'keepassx'], linux: ['keepassxc', 'org.keepassxc.keepassxc', 'keepassx'], said: /\bkeepassxc?\b/i },
  { name: 'KeePass', mac: [], win: ['keepass'], linux: ['keepass', 'keepass2'], said: /\bkeepass\b/i },
  { name: 'MacPass', mac: ['com.hicknhacksoftware.macpass'], win: [], linux: [], said: /\bmacpass\b/i },
  { name: 'Dashlane', mac: ['com.dashlane'], win: ['dashlane'], linux: ['dashlane'], said: /\bdashlane\b/i },
  { name: 'LastPass', mac: ['com.lastpass'], win: ['lastpass', 'lastapp'], linux: ['lastpass'], said: /\blastpass\b/i },
  { name: 'Keeper', mac: ['com.callpod.keepermac', 'com.keepersecurity'], win: ['keeperpasswordmanager', 'keeper password manager'], linux: ['keeperpasswordmanager', 'keeper password manager', 'com.keepersecurity.passwordmanager'], said: /\bKeeper (?:app|password|security|vault|desktop)\b|\b(?:[Oo]pen|[Ss]tart|[Ii]n|[Ff]rom) Keeper\b/ }, // the word alone means many things
  { name: 'NordPass', mac: ['com.nordsec.nordpass', 'com.nordpass'], win: ['nordpass'], linux: ['nordpass'], said: /\bnordpass\b/i },
  { name: 'Proton Pass', mac: ['me.proton.pass'], win: ['proton pass', 'protonpass'], linux: ['proton pass', 'protonpass', 'proton-pass', 'me.proton.pass'], said: /\bproton ?pass\b/i },
  { name: 'Enpass', mac: ['in.sinew'], win: ['enpass'], linux: ['enpass', 'io.enpass.enpass'], said: /\benpass\b/i },
  { name: 'RoboForm', mac: ['com.sibersystems.roboform', 'com.sibersystems.roboformmac'], win: ['roboform', 'robotaskbaricon', 'identities'], linux: ['roboform'], said: /\broboform\b/i },
  { name: 'Strongbox', mac: ['com.markmcguill.strongbox'], win: [], linux: [], said: /\bstrongbox\b/i },
  { name: 'Passwords', mac: ['com.apple.passwords'], win: [], linux: [], said: /\b[Pp]asswords(?:\.app\b| app\b)|\b(?:[Oo]pen|[Ss]tart|[Ll]aunch) (?:the )?Passwords\b/ },
  { name: 'Keychain Access', mac: ['com.apple.keychainaccess'], win: [], linux: [], said: /\bkeychain access\b|\bschlüsselbundverwaltung\b/i },
  { name: 'Passwords and Keys', mac: [], win: [], linux: ['seahorse', 'org.gnome.seahorse.application'], said: /\bpasswords and keys\b|\bseahorse\b/i },
  { name: 'KWalletManager', mac: [], win: [], linux: ['kwalletmanager', 'kwalletmanager5', 'org.kde.kwalletmanager', 'org.kde.kwalletmanager5'], said: /\bk ?wallet ?(?:manager)?\b/i },
  { name: 'Secrets', mac: [], win: [], linux: ['org.gnome.world.secrets', 'secrets', 'gnome-passwordsafe'], said: /\bGNOME Secrets\b|\b(?:[Oo]pen|[Ss]tart|[Ll]aunch) Secrets\b/ },
];
/** "keepass" is meant with everything that goes on with a dot, a line or a number, not "keepassxc". The helpers decide in the same way. */
const belongs = (id, start) => id === start || (id.startsWith(start) && !/\p{L}/u.test(id[start.length]));
const and = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]);

/** @param {object} o `{ platform, on }`; `on`: a yes or no, or a function that says so (asked anew each time, so a change of the setting counts at once) */
function createManagers({ platform = process.platform, on = true } = {}) {
  const side = { win32: 'win', darwin: 'mac' }[platform] || 'linux'; const active = () => { try { return (typeof on === 'function' ? on() : on) !== false; } catch (_) { return true; } };
  const starts = LIST.flatMap((x) => x[side]);
  /** The name of the password manager an app is, or ''. */
  const of = (app) => { const id = String((app && app.bundleId) || '').toLowerCase().replace(side === 'win' ? /\.exe$/ : /$^/, ''); if (!id || !active()) return ''; const x = LIST.find((l) => l[side].some((s) => belongs(id, s))); return x ? x.name : ''; };
  const bare = (app) => (app && of(app) ? { ...app, ...(app.title != null ? { title: '' } : {}) } : app);
  const place = (n) => ({ x: n.x, y: n.y, w: n.w, h: n.h });
  /** The controls of an app as the helper read them: of a password manager nothing is left but its windows, without a name. The one in front is masked as well. */
  function tree(r) {
    if (!r || !of(r.app)) return r; const windows = (r.nodes || []).filter((n) => n.role === 'AXWindow'); const first = windows.find((n) => n.w > 0 && n.h > 0);
    const { focus: _f, focusedWindow: _t, silent: _s, webSoon: _w, ...rest } = r;
    return { ...rest, app: bare(r.app), focusedWindow: '', focusKnown: false, nodes: windows.map((n) => ({ i: n.i, p: -1, d: 0, role: 'AXWindow', ...place(n) })), secureFrames: first ? [place(first)] : [] };
  }
  const hit = (r) => (r && of(r.app) ? { ...r, app: bare(r.app), ...(r.node ? { node: { role: 'AXGroup', ...place(r.node) } } : {}) } : r);
  /** The native layer, with the list for its pictures and without what a password manager says of itself. */
  function wrap(native) {
    if (!native) return native; let front = ''; let begun = null; let turning = null;
    /** The helper hides what it was told when the stream began. When the switch was changed since, the stream begins anew before the next picture is looked at. */
    const turn = () => (!begun || begun.on === active() ? turning : (turning = mine.watchStart(begun.a).then(async () => { for (let i = 0; i < 40; i++) { const r = await native.watchStatus(); if (!r || !r.ok || r.watching === false || r.frameId || r.frames) break; await new Promise((y) => setTimeout(y, 25)); } }).catch(() => {}).finally(() => { turning = null; })));
    const mine = {
      watchStart: async (a = {}) => { begun = { a, on: active() }; return native.watchStart(begun.on ? { ...a, hide: starts } : a); },
      hidden: () => (active() ? starts : []), // for a picture or a film that is taken for the user
      watchStop: async (...a) => { begun = null; return native.watchStop(...a); },
      watchStatus: async (...a) => { await turn(); return native.watchStatus(...a); },
      frame: async (...a) => { await turn(); return native.frame(...a); },
      tree: async (a) => { const r = await native.tree(a); front = of(r && r.app); return tree(r); },
      hit: async (a) => hit(await native.hit(a)),
      menus: async (a) => { const r = await native.menus(a); return front && r && r.items ? { ...r, items: r.items.filter((m) => m.bar) } : r; }, // an open menu can hold the names of what is kept
      front: async (a) => { const r = await native.front(a); return r && r.front ? { ...r, front: bare(r.front) } : r; },
      activate: async (...a) => { const r = await native.activate(...a); return r && r.app && typeof r.app === 'object' ? { ...r, app: bare(r.app) } : r; },
      open: async (...a) => { const r = await native.open(...a); return r && r.app && typeof r.app === 'object' ? { ...r, app: bare(r.app) } : r; },
    };
    return new Proxy(native, { get: (o, k) => (Object.hasOwn(mine, k) && (typeof o[k] === 'function' || k === 'hidden') ? mine[k] : o[k]) });
  }
  return {
    active, of, wrap,
    /** The password managers a job names. */
    named: (text) => (active() ? LIST.filter((x) => (x[side].length || x.name === 'KeePass') && x.said.test(String(text || ''))).map((x) => x.name) : []),
    /** For the AI, once for each program. */
    told: (names) => `Black in the pictures: the ${names.length > 1 ? 'windows' : 'window'} of ${and(names)}. The words there are left out too, because the user keeps password managers hidden from you, and nothing is clicked or typed there. If the job needs what stands there, tell the user that you cannot see it, and why.`,
    refusal: (name) => `${name} is a password manager, and the user keeps those hidden from you: nothing is clicked or typed there. Go on in another app, or tell the user that you cannot see it, and why`,
    /** For the person, at the end of a job that named one. (No colon after such a name: what follows "Password:" is taken for one and left out of every message.) */
    why: (names) => `SwoopDive cannot see ${and(names)}, because password managers are hidden from the AI. The tick for that is in its settings.`,
  };
}
module.exports = { createManagers, LIST };
