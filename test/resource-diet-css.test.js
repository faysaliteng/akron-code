'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46r (resource diet): no animation runs for ever unless something is working, the pointer is on
// it, or the element exists only while something is working; and nothing animates while the window
// cannot be seen. Static checks over every stylesheet and inline <style> in src/.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'assets') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const files = walk(SRC);

// Rules of a stylesheet: [selector, body] for every innermost block (inside @media too).
function rules(css) {
  const out = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(clean))) out.push([m[1].trim(), m[2]]);
  return out;
}
function cssSources() {
  const list = [];
  for (const f of files) {
    const rel = path.relative(ROOT, f);
    if (f.endsWith('.css')) list.push([rel, fs.readFileSync(f, 'utf8')]);
    else if (/\.(jsx|js|mjs)$/.test(f)) {
      const src = fs.readFileSync(f, 'utf8');
      const re = /<style>\{`([\s\S]*?)`\}<\/style>/g;
      let m;
      while ((m = re.exec(src))) list.push([rel + ' <style>', m[1]]);
    }
  }
  return list;
}

// A state on the element or an ancestor that means "working", "pointed at" or "live".
const GUARD = /:hover|:focus-visible|\.busy\b|\.is-working\b|\.working\b|\.running\b|\.loading\b|\.recording\b|\.streaming\b|\.is-streaming\b|\.active\b|\.wait\b|\.waiting\b|\.planning\b|\.supervising\b|\.reviewing\b|\.in_progress\b|\.sb-dot\.on\b|\.ak-anim\b|\.logo-live\b/;
// Elements that exist only while something is working, with where that is decided.
const ONLY_WHILE_WORKING = {
  '.spin': 'icons get className="spin" only while loading / transcribing / running',
  '.activity-spin .icon': 'the activity banner shows only during a turn',
  '.cursor': 'the typing caret is added only to the streaming reply (WorkspaceViews.jsx)',
  '.pulse-4dot span': 'sidebar row "Agent working" (ProjectsSidebar.jsx)',
  '.conv-perm-bell': 'only while a chat waits for an approval or an answer',
  '.sb-pulse': 'Mission Control card state, rendered only for working cards',
  '.sbc-spin .icon': 'status bar refresh button, the class is set only while a usage read runs (UsageSegment.jsx)',
  '.env-now-dot': 'rendered only while streaming (EnvPanelView.jsx)',
  '.computer-now-dot': 'the line under the title while SwoopDive works, rendered only then (chat/ComputerBar.jsx)',
  '.env-spin': 'environment panel, while a step runs',
  '.tmh-spin': 'teammates, rendered only while a worker runs',
  '.wt-ring': 'workspace tree, rendered only when running > 0',
  '.live-dots-loader i': 'the live plan row in progress (LiveProgress.jsx)',
  '.live-tool-pulse': 'the live tool card, while the call runs',
  '.msg .is-live .plan-step.now .plan-step-mark i': 'the step in progress of a running turn; is-live only then (chat/PlanList.jsx)',
  '.activity-text': 'the activity banner shows only during a turn',
  '.auto-live-dot': 'automations, rendered only for a live run',
  '.dskr-dot': 'desktop workflow recorder, rendered only while recording (DesktopRecorderPanel.jsx)',
  '.voice-live.hearing .voice-live-dot': 'voice conversation pill, only while it hears you speak (InputBarView.jsx)',
  '.agent-term-status.s-working i': 'agent terminal status pill, class s-working only while the agent works (AgentTerminal.jsx)',
  '.ui-skeleton-row': 'LoadingState skeleton rows, rendered only while a panel loads (common/States.jsx); paused when the app is hidden',
};
// Inline SVG styles whose loop is switched off from resource-diet.css and switched on only when guarded.
const OVERRIDDEN = ['.akron-agent-head', '.akron-agent-eyes', '.akron-agent-gem'];

function unguarded(sources) {
  const bad = [];
  let seen = 0;
  for (const [where, css] of sources) {
    for (const [sel, body] of rules(css)) {
      if (!/\binfinite\b/.test(body) || !/animation/.test(body)) continue;
      for (const part of sel.split(/,(?![^()]*\))/).map((s) => s.trim()).filter(Boolean)) {
        seen += 1;
        if (GUARD.test(part)) continue;
        if (Object.prototype.hasOwnProperty.call(ONLY_WHILE_WORKING, part)) continue;
        if (OVERRIDDEN.includes(part) && where.includes('Icon.jsx')) continue;
        bad.push(`${where}: ${part}`);
      }
    }
  }
  return { bad, seen };
}

test('every endless animation runs only while working, on hover, or on an element that exists only then', () => {
  // The scan itself: an always-on loop is caught, inside @media too; a guarded one is not.
  const probe = unguarded([['probe.css', '.x { animation: a 1s infinite; }\n@media (prefers-reduced-motion: no-preference) { .y .z { animation: b 2s ease infinite; } }\n.x.busy, .q:hover .x { animation: a 1s infinite; }']]);
  assert.deepEqual(probe.bad, ['probe.css: .x', 'probe.css: .y .z']);
  const { bad, seen } = unguarded(cssSources());
  assert.ok(seen > 30, 'the scan found the animations (' + seen + ')');
  assert.deepEqual(bad, [], 'unguarded endless animations');
});

test('the agent icon\'s inline loops are off at rest and on only while working or hovered', () => {
  const diet = read('src', 'styles', 'resource-diet.css');
  for (const cls of OVERRIDDEN) {
    assert.match(diet, new RegExp(`\\.akron-agent-icon \\${cls}[,\\s][\\s\\S]*?\\{ animation: none; \\}`), cls + ' is still at rest');
  }
  assert.match(diet, /:is\(\.titlebar-brand:has\(\.brand\.is-working\), \.ws-mode-btn:hover\) \.akron-agent-icon \.akron-agent-head/);
});

test('the wand moves only while it works or is pointed at', () => {
  const css = read('src', 'styles', 'app-4-team-ide.css');
  const wand = rules(css).filter(([s, b]) => /wand-(body|sparkle)/.test(s) && /infinite/.test(b));
  assert.equal(wand.length, 4);
  for (const [s] of wand) assert.match(s, /^:is\(\.wand-btn\.busy, \.wand-btn:hover, \.wand-btn:focus-visible\)/);
});

test('the welcome mark: SMIL loops render only while live (active or hovered)', () => {
  const src = read('src', 'utils', 'appHelpers.jsx');
  const literal = (src.match(/repeatCount="indefinite"/g) || []).length;
  assert.equal(literal, 1, 'one SMIL element, inside the live-only helper');
  assert.match(src, /const anim = \(attributeName, values, dur\) => \(live \? <animate [^>]*repeatCount="indefinite" \/> : null\);/);
  assert.match(src, /const live = !reduce && Boolean\(active \|\| hover\);/, 'reduced motion: the SMIL loops are not rendered at all');
  assert.equal((src.match(/\{anim\('/g) || []).length, 14);
  // No other component renders an endless SMIL loop.
  const others = files.filter((f) => /\.(jsx|js)$/.test(f) && !f.endsWith('appHelpers.jsx') && /repeatCount="indefinite"|repeatCount: 'indefinite'/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(others.map((f) => path.relative(ROOT, f)), []);
});

test('a hidden window draws no animation frames; blurred or idle windows keep decorative loops still', () => {
  const diet = read('src', 'styles', 'resource-diet.css');
  assert.match(diet, /html\.app-hidden \*,\s*html\.app-hidden \*::before,\s*html\.app-hidden \*::after \{\s*animation-play-state: paused !important;/);
  assert.match(diet, /html:is\(\.app-blurred, \.app-idle\) \.wand-btn:not\(\.busy\) \*/);
  assert.match(diet, /html:is\(\.app-blurred, \.app-idle\) \.akron-agent-icon \*/);
  assert.match(read('src', 'styles.css'), /@import '\.\/styles\/resource-diet\.css';/);
  // The classes are set from one place only.
  const setters = files.filter((f) => /\.(jsx|js)$/.test(f) && /classList\.(toggle|add)\(['"]app-(hidden|blurred|idle)['"]/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(setters.map((f) => path.relative(ROOT, f)), [path.join('src', 'utils', 'visibilityTimers.js')]);
});

test('reduced motion: the decorative loops do not start at all', () => {
  const css = read('src', 'styles', 'app-4-team-ide.css');
  const i = css.indexOf(':is(.wand-btn.busy, .wand-btn:hover');
  assert.ok(css.lastIndexOf('@media (prefers-reduced-motion: no-preference)', i) > css.lastIndexOf('}\n}', i), 'the wand loops sit inside no-preference');
  const diet = read('src', 'styles', 'resource-diet.css');
  assert.ok(diet.indexOf('@media (prefers-reduced-motion: no-preference)') < diet.indexOf('animation: akAgentFloatBob'));
  assert.match(read('src', 'utils', 'appHelpers.jsx'), /@media \(prefers-reduced-motion: reduce\) \{ \.ak-anim \.ak-core-spin/);
});
