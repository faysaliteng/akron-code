'use strict';
// What must be seen in a running app before a line of docs/RUST-PARITY.md may say "works" (scripts/tauri/parity.js).
// feature (its name in electron-shim/gaps.js) -> [[what is seen, which lines of which proof, { on: [systems] }], …].
// A line is "<proof>/<what the proof printed behind ok or FAIL>"; scripts/tauri/seen.js collects them in
// docs/rust-parity-tried.json. All lines that fit must be ok, and there must be at least one.
const walk = (f) => ['the walk through the app (tour.js)', (l) => l.startsWith(`tour/${f}: `)];
const line = (what, re, o) => [what, (l) => re.test(l), o || {}];
const real = { on: ['darwin', 'win32'] };

const NEED = {
  'Chat with every AI (API keys, sign-ins, own servers, free router)': [line('a message and its answer (smoke.js)', /^smoke\/a message gets the answer/)],
  'SwoopDive with its button, bar and pointer': [line('it sees a real screen (tour.js --show)', /^tour\/SwoopDive[^:]*: it sees the screen/), line('its windows, its sign, Stop (window-proof.js)', /^window-proof\/swoopdive: /)],
  'Voice: typing, reading aloud, talking': [line('a spoken sentence becomes text (tour.js --show)', /^tour\/Voice: typing, reading aloud, talking: a spoken sentence/), line('Bengali is read by a natural voice and written in its own letters (tour.js --show)', /^tour\/Voice: typing, reading aloud, talking: Bengali is read/), line('the microphone, also while the window is hidden (page-proof.js)', /^page-proof\/voice: /)],
  'Browser pane with the agent\'s own tools': [line('pages, tabs, the agent\'s hands, what a page may not (guest-check.js)', /^guest-check\/(pane|nav|agent|safe|more): /), line('pictures of a page (page-proof.js)', /^page-proof\/capture: /)],
  'Live preview of the user\'s own app': [line('a dev server in its frame, what goes wrong there, an element picked (guest-check.js)', /^guest-check\/live: /)],
  'VS Code extensions (views, icons, themes)': [line('windows of extensions with their background (extension-proof.js)', /^extension-proof\//)],
  'Terminals': [line('a command typed into the terminal (smoke.js)', /^smoke\/a terminal runs a command/)],
  'Editor, files, search, language servers': [line('open a project, change a file, save it (first-steps.js)', /^first-steps-project\//)],
  'Pictures, films, documents, PDF': [line('two sheets with known text (page-proof.js)', /^page-proof\/pdf: /)],
  'Check of made pages by eye': [line('pictures, errors, requests, a sign-in flow (page-proof.js)', /^page-proof\/verify: /)],
  'Chats kept on this computer (database, search, trash, archive)': [line('old and new chats, search, a new start (first-steps.js)', /^first-steps-chats\//)],
  'Licence and sign-in to Akron': [line('the first setup of a new person (first-steps.js)', /^first-steps-setup\//)],
  'Keyboard shortcuts': [line('a key reaches the back end (page-proof.js)', /^page-proof\/menu: a key is told/)],
  'Files dropped on the window': [line('a file pulled from another window onto the app, with its place on the disk', /^(tour|system-proof)\/(Files dropped on the window|drop): /)],
  'Notifications, with a click that opens the chat': [line('a real one, clicked with the mouse (system-proof.js)', /^system-proof\/notification: /, real)],
  'Links akron:// and helio://': [line('entered in the system, opened by another program (system-proof.js)', /^system-proof\/link: /, real)],
  'Start at login, keep awake': [line('entered in the system and taken out (system-proof.js)', /^system-proof\/login: /, real)],
  'Updates of the app': [line('the version people have today becomes this one, with all that it kept (over-old.js)', /^over-old\//), line('the running app puts a new version in its own place and is there again (self-update.js)', /^self-update\//)],
  'Questions of a page wait for their answer': [line('yes, no, a long wait, a message (page-proof.js)', /^page-proof\/question: /)],
  'Unsaved work: asked before a window closes, reloads or the app quits': [line('a changed file in the editor (first-steps.js)', /^first-steps-project\/(a file that is not saved|with a yes it is saved)/), line('what the page kept in its last moment (first-steps.js)', /^first-steps-chats\/what the page kept/)],
  'Every setting stays after a new start': [line('each switch, choice and field of every settings page (tour-settings.js)', /^tour-settings\/Settings /)],
  'Right-click menus': [line('links, words, pictures, fields, spelling (page-proof.js)', /^page-proof\/menu: /)],
  'Secrets of an Electron user are taken over': [line('a saved key is opened (first-steps.js)', /^first-steps-user\/the key and the project are there/)],
  'Settings, chats and projects of an Electron user are taken over': [line('all that a made-up user had (first-steps.js)', /^first-steps-user\//)],
  'Download and installation for this system': [line('the package installed and started (self-check.js)', /^install\//)],
};
const NO_WALK = new Set(['Questions of a page wait for their answer', 'Unsaved work: asked before a window closes, reloads or the app quits', 'Every setting stays after a new start', 'Browser pane with the agent\'s own tools', 'Live preview of the user\'s own app', 'Check of made pages by eye', 'Files dropped on the window', 'Right-click menus', 'Secrets of an Electron user are taken over', 'Settings, chats and projects of an Electron user are taken over', 'Download and installation for this system']);
const need = (feature) => [...(NO_WALK.has(feature) ? [] : [walk(feature)]), ...(NEED[feature] || [])];

/** What of a feature was seen on a system: { seen: [what], left: [what] }. `lines`: { "<proof>/<line>": true | false }. */
function judge(feature, system, lines = {}) {
  const out = { seen: [], left: [] };
  for (const [what, fits, o = {}] of need(feature)) {
    if (o.on && !o.on.includes(system)) continue;
    const mine = Object.entries(lines).filter(([l]) => fits(l)); const bad = mine.filter(([, ok]) => !ok);
    if (mine.length && !bad.length) out.seen.push(`${what}: ${mine.length}`); else out.left.push(bad.length ? `${what}: ${bad.length} of ${mine.length} failed` : what);
  }
  return out;
}

module.exports = { judge, need, NEED };
