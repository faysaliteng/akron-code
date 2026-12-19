require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Roadmap Phase 2: the keyboard and screen-reader helpers behind menus, dialogs, tabs and the live
// regions (src/utils/a11y.js), and the wiring that installs them for the whole app.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const load = () => import('../src/utils/a11y.js');

test('arrow keys move through a list, wrap at the ends, and Home/End jump', async () => {
  const { nextIndex } = await load();
  assert.equal(nextIndex(0, 3, 'ArrowDown'), 1);
  assert.equal(nextIndex(2, 3, 'ArrowDown'), 0);
  assert.equal(nextIndex(0, 3, 'ArrowUp'), 2);
  assert.equal(nextIndex(2, 3, 'ArrowDown', { wrap: false }), 2);
  assert.equal(nextIndex(-1, 3, 'ArrowDown'), 0, 'nothing focused yet: the first item');
  assert.equal(nextIndex(-1, 3, 'ArrowUp'), 2);
  assert.equal(nextIndex(1, 3, 'Home'), 0);
  assert.equal(nextIndex(1, 3, 'End'), 2);
  assert.equal(nextIndex(1, 3, 'ArrowRight'), -1, 'a vertical list ignores Left/Right');
  assert.equal(nextIndex(1, 3, 'ArrowRight', { orientation: 'horizontal' }), 2);
  assert.equal(nextIndex(1, 3, 'ArrowDown', { orientation: 'horizontal' }), -1);
  assert.equal(nextIndex(0, 0, 'ArrowDown'), -1);
  assert.equal(nextIndex(0, 3, 'a'), -1);
});

test('Tab stays inside a modal dialog', async () => {
  const { trapIndex } = await load();
  assert.equal(trapIndex(2, 3, false), 0, 'Tab on the last control goes to the first');
  assert.equal(trapIndex(0, 3, true), 2, 'Shift+Tab on the first goes to the last');
  assert.equal(trapIndex(1, 3, false), -1, 'in between: the browser moves focus');
  assert.equal(trapIndex(-1, 3, false), 0, 'focus outside the dialog comes back in');
  assert.equal(trapIndex(-1, 3, true), 2);
  assert.equal(trapIndex(0, 0, false), -1);
});

test('Enter and Space act like a click on a role="button" element, only on the element itself', async () => {
  const { onActivateKey, isActivationKey } = await load();
  let runs = 0;
  let prevented = 0;
  const h = onActivateKey(() => { runs += 1; });
  const el = {};
  const ev = (key, target = el) => ({ key, target, currentTarget: el, preventDefault() { prevented += 1; } });
  h(ev('Enter')); h(ev(' ')); h(ev('a')); h(ev('Enter', {}));
  assert.equal(runs, 2);
  assert.equal(prevented, 2, 'Space must not also scroll the page');
  assert.ok(isActivationKey({ key: 'Spacebar' }));
  assert.ok(!isActivationKey({ key: 'Tab' }));
});

test('a streaming reply is announced in whole sentences, never token by token', async () => {
  const { nextAnnouncement } = await load();
  const s1 = 'Here is the plan for the change you asked for. Then I will';
  let r = nextAnnouncement(s1, 0);
  assert.equal(r.say, 'Here is the plan for the change you asked for.');
  assert.equal(s1.slice(r.upTo).trim(), 'Then I will');
  // A half sentence waits.
  assert.deepEqual(nextAnnouncement(s1, r.upTo), { say: '', upTo: r.upTo });
  // Short bits wait for more, so a screen reader is not interrupted by "OK." then "Sure.".
  assert.equal(nextAnnouncement('OK. ', 0).say, '');
  // The end of the reply reads whatever is left.
  const s2 = s1 + ' run the tests';
  assert.equal(nextAnnouncement(s2, r.upTo, { final: true }).say, 'Then I will run the tests');
  r = nextAnnouncement(s2, s2.length, { final: true });
  assert.equal(r.say, '');
  // A line break ends a piece too (lists, code).
  assert.equal(nextAnnouncement('First, install the dependencies with npm\nthen', 0).say, 'First, install the dependencies with npm');
});

function fakeClock() {
  let t = 0;
  const timers = [];
  return {
    now: () => t,
    schedule: (fn, ms) => { const id = { fn, at: t + ms }; timers.push(id); return id; },
    cancel: (id) => { const i = timers.indexOf(id); if (i >= 0) timers.splice(i, 1); },
    advance(ms) {
      t += ms;
      for (const id of [...timers].sort((a, b) => a.at - b.at)) if (id.at <= t) { timers.splice(timers.indexOf(id), 1); id.fn(); }
    },
  };
}

test('the live region speaks at most once per interval; the newest message wins', async () => {
  const { createThrottledAnnouncer } = await load();
  const c = fakeClock();
  const out = [];
  const a = createThrottledAnnouncer({ write: (t) => out.push(t), interval: 1000, ...c });
  a.say('one');
  a.say('two');
  a.say('three');
  assert.deepEqual(out, ['one']);
  c.advance(999);
  assert.deepEqual(out, ['one']);
  c.advance(1);
  assert.deepEqual(out, ['one', 'three']);
  a.say('   ');
  c.advance(5000);
  assert.deepEqual(out, ['one', 'three'], 'blank text is never announced');
  a.say('four');
  a.say('dropped');
  a.cancel();
  assert.deepEqual(out, ['one', 'three', 'four'], 'cancel drops what was waiting');
  a.say('five');
  c.advance(1000);
  assert.deepEqual(out, ['one', 'three', 'four', 'five']);
});

test('with merge, every waiting piece of a reply is read once, in order', async () => {
  const { createThrottledAnnouncer } = await load();
  const c = fakeClock();
  const out = [];
  const a = createThrottledAnnouncer({ write: (t) => out.push(t), interval: 1000, merge: true, ...c });
  a.say('First sentence.');
  a.say('Second sentence.');
  a.say('Third sentence.');
  a.flush();
  assert.deepEqual(out, ['First sentence.', 'Second sentence. Third sentence.']);
});

test('the app installs keyboard access, the focus ring and the shared states once, before the carbon styles', () => {
  const main = read('src/main.jsx');
  assert.match(main, /installKeyboardAccess\(window\)/);
  const a11y = main.indexOf("import './styles/a11y.css'");
  const states = main.indexOf("import './components/common/states.css'");
  const carbon = main.indexOf('carbon-everywhere.css');
  assert.ok(a11y > 0 && states > 0 && carbon > a11y && carbon > states, 'a11y.css and states.css load before carbon-everywhere.css');
  const css = read('src/styles/a11y.css');
  assert.match(css, /:focus-visible/);
  assert.match(css, /\.sr-only/);
  const kb = read('src/utils/a11yKeyboard.js');
  assert.match(kb, /__akronKeyboardAccess/, 'installed at most once');
  assert.match(kb, /defaultPrevented/, 'never closes something that already handled Escape');
});

test('live regions: streamed replies and notices are announced politely', () => {
  const app = read('src/App.jsx');
  assert.match(app, /<AppAnnouncers chatKey=\{activeId\} live=\{liveForActive\} messages=\{messages\} \/>/);
  const live = read('src/components/common/LiveRegion.jsx');
  assert.match(live, /<LiveAnnouncer \/>/);
  assert.match(live, /<StreamAnnouncer /);
  assert.match(live, /aria-live="polite"/);
  assert.match(live, /createThrottledAnnouncer\(/);
  assert.match(live, /merge: true/);
  assert.match(read('src/utils/appHelpers.jsx'), /role="status"/);
});

test('every listed panel uses the shared empty, error and loading states', () => {
  const uses = {
    'src/components/projects/ProjectsPage.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/teammates/TeammatesPage.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/chat/LibraryViews.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/AutomationsView.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/MediaStudioView.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/settings/SettingsSections.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/customizations/ClaudeMarketplaces.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/customizations/CustomizationsHub.jsx': ['EmptyState'],
    'src/components/MissionControlPane.jsx': ['EmptyState'],
    'src/ide/GitPanel.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/chat/WorkspaceViews.jsx': ['EmptyState', 'ErrorState'],
    'src/components/settings/YourServerSection.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
    'src/components/settings/ExtendedSettingsPanels.jsx': ['ErrorState', 'LoadingState'],
    'src/components/customizations/PluginReviews.jsx': ['EmptyState', 'ErrorState', 'LoadingState'],
  };
  for (const [file, names] of Object.entries(uses)) {
    const src = read(file);
    assert.match(src, /from '(?:\.\.\/)*(?:\.\/)?(?:components\/)?common\/States\.jsx'/, `${file} imports the shared states`);
    for (const n of names) assert.ok(src.includes(`<${n}`), `${file} draws <${n}>`);
  }
  // An error state always offers Retry; a loading state is announced.
  const states = read('src/components/common/States.jsx');
  assert.match(states, /role="alert"/);
  assert.match(states, /role="status"/);
  assert.match(states, /onRetry/);
});

test('the shared states render: what it is plus one action, a plain error plus Retry, a labelled spinner', async () => {
  const esbuild = require('esbuild');
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src/components/common/States.jsx')], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.json': 'json' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { EmptyState, ErrorState, LoadingState } = mod.exports;
  const empty = renderToStaticMarkup(React.createElement(EmptyState, { title: 'No projects yet.', body: 'Projects group chats.', actionLabel: 'Add your first project', onAction() {} }));
  assert.match(empty, /No projects yet\./);
  assert.match(empty, /<button[^>]*>.*Add your first project/);
  assert.doesNotMatch(renderToStaticMarkup(React.createElement(EmptyState, { title: 'x' })), /<button/, 'no action, no button');
  const err = renderToStaticMarkup(React.createElement(ErrorState, { message: 'Could not read your projects.', onRetry() {} }));
  assert.match(err, /role="alert"/);
  assert.match(err, /Could not read your projects\./);
  assert.match(err, /Retry/);
  const loading = renderToStaticMarkup(React.createElement(LoadingState, { label: 'Loading projects…' }));
  assert.match(loading, /role="status"/);
  assert.match(loading, /Loading projects…/);
  const skeleton = renderToStaticMarkup(React.createElement(LoadingState, { label: 'Loading projects…', skeleton: 3 }));
  assert.match(skeleton, /sr-only[^>]*>Loading projects…/);
});
