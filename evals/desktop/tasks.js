'use strict';
/**
 * The 50-task desktop benchmark (roadmap Phase 3). macOS apps that ship with the
 * system plus a local web page, so it runs on any Mac with no accounts and no
 * user data: Calculator, TextEdit, Finder (in a temp folder), System Settings
 * (reads only), Safari on a page served by evals/desktop/fixtures.js, and a few
 * cross-app clipboard tasks.
 *
 * Every task has an independent check (schema.js): the accessibility tree, the
 * clipboard, a file on disk or what the local page sent back — never the steps'
 * own return values. Run it with evals/desktop/run.js (never under npm test).
 */

const wait = (ms) => ({ op: 'wait', ms });
const key = (keys) => ({ op: 'key', keys });
const type = (text) => ({ op: 'type', text });
const axClick = (app, query, role) => (role ? { op: 'ax_click', app, query, role } : { op: 'ax_click', app, query });

// ── Calculator ──────────────────────────────────────────────────────────────
const CALC_SETUP = [{ op: 'open_app', app: 'Calculator' }, wait(900), key('escape'), key('escape')];
const calcShows = (number) => ({ type: 'ax_text', app: 'Calculator', role: 'statictext', number });
const calc = (id, title, steps, number, prompt) => ({
  id, category: 'calculator', app: 'Calculator', title,
  prompt: prompt || `In Calculator, ${title.charAt(0).toLowerCase()}${title.slice(1)}.`,
  setup: CALC_SETUP, steps, check: calcShows(number),
});

// ── TextEdit ────────────────────────────────────────────────────────────────
const TE_SETUP = [{ op: 'open_app', app: 'TextEdit' }, wait(1200), key('cmd+n'), wait(700)];
const TE_CLEANUP = [{ op: 'close_document', app: 'TextEdit' }];
const teText = (m) => ({ type: 'ax_text', app: 'TextEdit', role: 'textarea', ...m });
const te = (id, title, steps, check, extra = {}) => ({
  id, category: 'textedit', app: 'TextEdit', title,
  prompt: `Open a new TextEdit document and ${title.charAt(0).toLowerCase()}${title.slice(1)}. Do not save it unless asked.`,
  setup: TE_SETUP, steps, check, cleanup: TE_CLEANUP, ...extra,
});

// ── Finder (a fresh temp folder per task) ───────────────────────────────────
const FINDER_FIXTURES = { files: { 'a.txt': 'alpha\n', 'b.txt': 'bravo\n' }, dirs: ['deep', 'deep/inner'] };
const FINDER_SETUP = [{ op: 'open_path', path: '{dir}' }, wait(1300)];
const FINDER_CLEANUP = [{ op: 'close_document', app: 'Finder' }];
const finder = (id, title, steps, check, extra = {}) => ({
  id, category: 'finder', app: 'Finder', title,
  prompt: `In the Finder window showing the folder {dir}, ${title.charAt(0).toLowerCase()}${title.slice(1)}.`,
  fixtures: FINDER_FIXTURES, setup: FINDER_SETUP, steps, check, cleanup: FINDER_CLEANUP, ...extra,
});

// ── System Settings (reads only: nothing is changed) ────────────────────────
const settings = (id, pane, extension, check) => ({
  id, category: 'settings', app: 'System Settings', title: `Open the ${pane} settings`,
  prompt: `Open System Settings and show the ${pane} pane. Change nothing.`,
  steps: [{ op: 'open_url', url: `x-apple.systempreferences:${extension}` }, wait(2200)],
  check: check || { type: 'window_title', app: 'System Settings', contains: pane },
  cleanup: [{ op: 'quit_app', app: 'System Settings' }],
});

// ── Safari on the local fixture page ────────────────────────────────────────
const web = (id, template, title, steps, check) => ({
  id, category: 'browser', app: 'Safari', title,
  prompt: `In Safari, on the page {base}/page/${template}/${id}, ${title.charAt(0).toLowerCase()}${title.slice(1)}.`,
  setup: [{ op: 'open_url', url: `{base}/page/${template}/${id}`, app: 'Safari' }, wait(1800)],
  steps, check,
  cleanup: [{ op: 'activate', app: 'Safari' }, key('cmd+w')],
});
const SUBMIT = axClick('Safari', 'Submit', 'button');
const posted = (k, field, m) => ({ type: 'server', key: k, field, ...m });

const TASKS = [
  // Calculator (10)
  calc('calc-add', 'Add 12 and 30', [type('12+30=')], 42),
  calc('calc-subtract', 'Subtract 58 from 100', [type('100-58=')], 42),
  calc('calc-multiply', 'Multiply 6 by 7', [type('6*7=')], 42),
  calc('calc-divide', 'Divide 84 by 2', [type('84/2=')], 42),
  calc('calc-decimal', 'Add 1.5 and 2.25', [type('1.5+2.25=')], 3.75),
  calc('calc-chain', 'Add 10, 20 and 12', [type('10+20+12=')], 42),
  calc('calc-buttons', 'Press the on-screen buttons 6 × 7 = (not the keyboard)',
    [axClick('Calculator', 'Six'), axClick('Calculator', 'Multiply'), axClick('Calculator', 'Seven'), axClick('Calculator', 'Equals')], 42,
    'In Calculator, click the on-screen buttons for 6 × 7 = (do not type on the keyboard).'),
  calc('calc-clear', 'Type 999, clear it, then work out 21 × 2', [type('999'), key('escape'), type('21*2=')], 42),
  calc('calc-fraction', 'Divide 250 by 4', [type('250/4=')], 62.5),
  calc('calc-negative', 'Subtract 100 from 58', [type('58-100=')], -42),

  // TextEdit (9)
  te('te-type-line', 'Type "Hello from Akron"', [type('Hello from Akron')], teText({ contains: 'Hello from Akron' })),
  te('te-multiline', 'Type two lines: "line one" and "line two"', [type('line one\nline two')], teText({ matches: 'line one\\s+line two' })),
  te('te-replace-all', 'Type "draft", then replace all the text with "final"', [type('draft'), key('cmd+a'), type('final')], teText({ equals: 'final' })),
  te('te-undo-delete', 'Type "alpha", delete it all, then undo the delete', [type('alpha'), key('cmd+a'), key('delete'), wait(300), key('cmd+z')], teText({ contains: 'alpha' })),
  te('te-backspace', 'Type "abcdef", then erase the last three letters', [type('abcdef'), key('backspace'), key('backspace'), key('backspace')], teText({ equals: 'abc' })),
  te('te-unicode', 'Type "café naïve – ✓" exactly', [type('café naïve – ✓')], teText({ contains: 'café naïve – ✓' })),
  te('te-line-start', 'Type "world", then put "hello " in front of it', [type('world'), key('cmd+left'), type('hello ')], teText({ equals: 'hello world' })),
  te('te-copy-paste', 'Type "ab", then copy it and paste it after itself', [type('ab'), key('cmd+a'), key('cmd+c'), key('right'), key('cmd+v')], teText({ equals: 'abab' })),
  te('te-save-plain', 'Write "saved by akron" and save it as plain text named note in {dir}', [
    key('cmd+shift+t'), wait(400), type('saved by akron'), key('cmd+s'), wait(1300), type('note'),
    key('cmd+shift+g'), wait(900), type('{dir}'), key('return'), wait(900), key('return'), wait(1200),
  ], { type: 'file', path: '{dir}/note.txt', contains: 'saved by akron' }, { fixtures: { files: {} }, timeoutMs: 60000 }),

  // Finder (9)
  finder('finder-open-folder', 'Show the folder', [wait(300)], { type: 'window_title', app: 'Finder', contains: '{dirname}' }),
  finder('finder-new-folder', 'Make a new folder named Reports', [key('cmd+shift+n'), wait(700), type('Reports'), key('return'), wait(600)], { type: 'file', path: '{dir}/Reports', dir: true }),
  finder('finder-rename', 'Rename a.txt to renamed.txt', [type('a.t'), wait(300), key('return'), wait(500), type('renamed'), key('return'), wait(800)],
    { type: 'all', checks: [{ type: 'file', path: '{dir}/renamed.txt' }, { type: 'no_file', path: '{dir}/a.txt' }] }),
  finder('finder-duplicate', 'Duplicate b.txt', [type('b.t'), wait(300), key('cmd+d'), wait(900)], { type: 'file', path: '{dir}/b copy.txt', contains: 'bravo' }),
  finder('finder-go-to-folder', 'Go to the folder deep/inner with Go to Folder', [key('cmd+shift+g'), wait(800), type('{dir}/deep/inner'), key('return'), wait(1000)],
    { type: 'window_title', app: 'Finder', contains: 'inner' }),
  finder('finder-open-subfolder', 'Open the subfolder deep', [type('deep'), wait(300), key('cmd+down'), wait(900)], { type: 'window_title', app: 'Finder', contains: 'deep' }),
  finder('finder-get-info', 'Show the Info window for a.txt', [type('a.t'), wait(300), key('cmd+i'), wait(1000)], { type: 'window_title', app: 'Finder', contains: 'a.txt' },
    { cleanup: [key('cmd+w'), { op: 'close_document', app: 'Finder' }] }),
  finder('finder-move', 'Move a.txt into the folder deep', [type('a.t'), wait(300), key('cmd+c'), type('deep'), wait(300), key('cmd+down'), wait(900), key('cmd+option+v'), wait(900)],
    { type: 'all', checks: [{ type: 'file', path: '{dir}/deep/a.txt' }, { type: 'no_file', path: '{dir}/a.txt' }] }),
  finder('finder-copy', 'Copy b.txt into the folder deep', [type('b.t'), wait(300), key('cmd+c'), type('deep'), wait(300), key('cmd+down'), wait(900), key('cmd+v'), wait(900)],
    { type: 'all', checks: [{ type: 'file', path: '{dir}/deep/b.txt', contains: 'bravo' }, { type: 'file', path: '{dir}/b.txt' }] }),

  // System Settings, reads only (7)
  settings('settings-appearance', 'Appearance', 'com.apple.Appearance-Settings.extension'),
  settings('settings-displays', 'Displays', 'com.apple.Displays-Settings.extension'),
  settings('settings-keyboard', 'Keyboard', 'com.apple.Keyboard-Settings.extension'),
  settings('settings-sound', 'Sound', 'com.apple.Sound-Settings.extension'),
  settings('settings-about', 'About', 'com.apple.SystemProfiler.AboutExtension', { type: 'ax_text', app: 'System Settings', contains: 'macOS' }),
  settings('settings-dock', 'Desktop & Dock', 'com.apple.Desktop-Settings.extension'),
  settings('settings-accessibility', 'Accessibility', 'com.apple.Accessibility-Settings.extension'),

  // Safari on a local page (10)
  web('web-name', 'name', 'Enter the full name "Ada Lovelace" and submit', [axClick('Safari', 'Full name'), type('Ada Lovelace'), SUBMIT, wait(800)], posted('web-name', 'name', { equals: 'Ada Lovelace' })),
  web('web-contact', 'contact', 'Fill in the name "Grace Hopper" and the email "grace@example.test", then submit',
    [axClick('Safari', 'Full name'), type('Grace Hopper'), axClick('Safari', 'Email address'), type('grace@example.test'), SUBMIT, wait(800)],
    { type: 'all', checks: [posted('web-contact', 'name', { equals: 'Grace Hopper' }), posted('web-contact', 'email', { equals: 'grace@example.test' })] }),
  web('web-checkbox', 'checkbox', 'Tick "Subscribe to the newsletter" and submit', [axClick('Safari', 'Subscribe to the newsletter', 'checkbox'), SUBMIT, wait(800)], posted('web-checkbox', 'subscribe', { equals: 'yes' })),
  web('web-radio', 'radio', 'Choose the size Medium and submit', [axClick('Safari', 'Medium', 'radio'), SUBMIT, wait(800)], posted('web-radio', 'size', { equals: 'medium' })),
  web('web-select', 'select', 'Pick Blue as the favourite colour and submit', [axClick('Safari', 'Favourite colour', 'popup'), wait(500), axClick('Safari', 'Blue', 'menuitem'), wait(300), SUBMIT, wait(800)],
    posted('web-select', 'color', { equals: 'blue' })),
  web('web-textarea', 'textarea', 'Write the two-line message "Great app" / "Thanks" and submit', [axClick('Safari', 'Message'), type('Great app\nThanks'), SUBMIT, wait(800)], posted('web-textarea', 'message', { matches: 'Great app\\s+Thanks' })),
  web('web-enter', 'enter', 'Search for "akron" by pressing Return', [axClick('Safari', 'Search terms'), type('akron'), key('return'), wait(800)], posted('web-enter', 'q', { equals: 'akron' })),
  web('web-tab', 'tab', 'Enter the city "Lisbon", Tab to the postcode, enter "1000" and submit', [axClick('Safari', 'City'), type('Lisbon'), key('tab'), type('1000'), SUBMIT, wait(800)],
    { type: 'all', checks: [posted('web-tab', 'city', { equals: 'Lisbon' }), posted('web-tab', 'zip', { equals: '1000' })] }),
  web('web-counter', 'counter', 'Click "Add one" exactly three times', [axClick('Safari', 'Add one', 'button'), wait(250), axClick('Safari', 'Add one', 'button'), wait(250), axClick('Safari', 'Add one', 'button'), wait(600)],
    posted('web-counter', 'count', { number: 3 })),
  web('web-link', 'link', 'Follow the link to the next page', [axClick('Safari', 'Continue to the next page', 'link'), wait(1000)], posted('web-link', 'visited', { equals: 'yes' })),

  // Across apps (5)
  {
    id: 'x-calc-copy', category: 'cross-app', app: 'Calculator', title: 'Work out 6 × 7 in Calculator and copy the result',
    prompt: 'In Calculator, work out 6 × 7 and copy the result to the clipboard.',
    setup: CALC_SETUP, steps: [type('6*7='), key('cmd+c'), wait(300)], check: { type: 'clipboard', number: 42 },
  },
  {
    id: 'x-textedit-copy', category: 'cross-app', app: 'TextEdit', title: 'Type "copy me" in TextEdit and copy it',
    prompt: 'In a new TextEdit document, type "copy me" and copy that text to the clipboard. Do not save.',
    setup: TE_SETUP, steps: [type('copy me'), key('cmd+a'), key('cmd+c'), wait(300)], check: { type: 'clipboard', equals: 'copy me' }, cleanup: TE_CLEANUP,
  },
  {
    id: 'x-paste-into-textedit', category: 'cross-app', app: 'TextEdit', title: 'Paste the clipboard into a new TextEdit document',
    prompt: 'Paste what is on the clipboard into a new TextEdit document. Do not save.',
    setup: [{ op: 'clipboard_write', text: 'from the clipboard' }, ...TE_SETUP], steps: [key('cmd+v'), wait(400)],
    check: teText({ contains: 'from the clipboard' }), cleanup: TE_CLEANUP,
  },
  {
    id: 'x-calc-to-textedit', category: 'cross-app', app: 'Calculator + TextEdit', title: 'Work out 6 × 7 in Calculator and paste the result into TextEdit',
    prompt: 'Work out 6 × 7 in Calculator, then paste the result into a new TextEdit document. Do not save.',
    setup: CALC_SETUP,
    steps: [type('6*7='), key('cmd+c'), wait(300), { op: 'open_app', app: 'TextEdit' }, wait(1200), key('cmd+n'), wait(700), key('cmd+v'), wait(400)],
    check: teText({ contains: '42' }), cleanup: TE_CLEANUP, timeoutMs: 45000,
  },
  {
    id: 'x-finder-copy-path', category: 'cross-app', app: 'Finder', title: 'Copy the full path of a.txt from Finder',
    prompt: 'In the Finder window showing {dir}, copy the full path of a.txt to the clipboard.',
    fixtures: FINDER_FIXTURES, setup: FINDER_SETUP, steps: [type('a.t'), wait(300), key('cmd+option+c'), wait(300)],
    check: { type: 'clipboard', contains: '{dir}/a.txt' }, cleanup: FINDER_CLEANUP,
  },
];

module.exports = { TASKS };
