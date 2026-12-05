'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 108 (owner, 5 Dec 02:44): "the carbon fiber texure design is not applied evenly everywhere,
// check every features where it is missing and fix it". The carbon card was tied to seven class
// names; Settings > Notifications and Shortcuts (.oc-group), the Settings side list, the right pane,
// the Projects and Teammates cards, the menus and dialogs drew flat grey.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const css = read('src', 'styles', 'carbon-everywhere.css');
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
const PRE = ':where(:root[data-surface="emerald-carbon"]) ';

function ruleFor(sel) {
  // The block whose selector list names this exact selector.
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(rules))) {
    const sels = m[1].split(',').map((s) => s.trim());
    if (sels.includes(PRE + sel)) return m[2];
  }
  return null;
}

test('the pages the owner showed, and the flat ones seen on screen, get the carbon card', () => {
  for (const sel of ['.oc-group', '.settings-sidebar', '.session-pane', '.prj-row', '.tmp-roster', '.tmp-detail', '.skill-author', '.env-card', '.ide-left-sidebar']) {
    const body = ruleFor(sel);
    assert.ok(body, `${sel} has a carbon rule`);
    assert.match(body, /background: var\(--cf-card\)/, `${sel} wears the carbon card`);
    assert.match(body, /border-color: var\(--cf-rim\)/, `${sel} has the green rim`);
  }
});

test('menus, pop-ups and dialogs are solid carbon with a deep shadow', () => {
  for (const sel of ['.modal', '.model-menu', '.conv-menu-pop', '.account-menu-pop', '.notif-drawer', '.token-pop', '.link-choice', '.ide-ctx-menu']) {
    const body = ruleFor(sel);
    assert.ok(body, `${sel} has a carbon rule`);
    assert.match(body, /background: var\(--cf-card\)/);
    assert.match(body, /box-shadow: var\(--cf-pop-shadow\)/);
  }
  // The full-window Settings is a .modal too: it shows the weave, not one big card.
  assert.match(rules, /\.modal\.settings-modal \{ background: var\(--cf-weave\); \}/);
  assert.match(rules, /\.settings-main \{ background: var\(--cf-weave\); \}/);
});

test('rows inside a card and search boxes are carbon insets', () => {
  for (const sel of ['.notif-item', '.settings-filter', '.mp-search-box', '.acct-prov .prov-acct', '.pools-ed .pools-role', '.toolgroup']) {
    const body = ruleFor(sel);
    assert.ok(body, `${sel} has a carbon rule`);
    assert.match(body, /background: var\(--cf-inset\)/);
  }
});

test('every token has a dark and a light value; the card is solid so menus never show through', () => {
  const dark = /:root\[data-surface="emerald-carbon"\] \{([\s\S]*?)\n\}/.exec(rules)[1];
  const light = /:root\[data-surface="emerald-carbon"\]\[data-theme="light"\] \{([\s\S]*?)\n\}/.exec(rules)[1];
  const names = (b) => [...b.matchAll(/(--cf-[a-z-]+):/g)].map((m) => m[1]).sort();
  assert.deepStrictEqual(names(light), names(dark));
  for (const t of ['--cf-card', '--cf-inset', '--cf-rim', '--cf-pop-shadow', '--cf-weave', '--cf-bar']) assert.ok(names(dark).includes(t), t);
  assert.match(/--cf-card:([\s\S]*?);/.exec(dark)[1], /#0e1512\s*$/, 'the dark card ends in a solid colour');
  assert.match(/--cf-card:([\s\S]*?);/.exec(light)[1], /#f4faf7\s*$/, 'the light card ends in a solid colour');
});

test('only Emerald Carbon is touched, each rule weighs one class, and code stays solid', () => {
  // Split each selector list at its top-level commas (not the ones inside :is(...)).
  const topSplit = (txt) => { const out = []; let depth = 0; let cur = ''; for (const ch of txt) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
  const sels = [...rules.matchAll(/([^{}]+)\{/g)].flatMap((m) => topSplit(m[1])).map((s) => s.trim()).filter(Boolean);
  for (const s of sels) {
    if (s.startsWith(':root[data-surface="emerald-carbon"]')) continue; // the token blocks
    assert.ok(s.startsWith(PRE), `scoped to Emerald Carbon: ${s}`);
  }
  for (const solid of ['.codeblock', '.term-output', '.agent-term-body', '.artifact-body', '.agent-live', '.queue-bar', '.cwd-pick']) {
    assert.ok(!sels.includes(PRE + solid), `${solid} keeps its own look`);
  }
});

test('the file loads last, after every other stylesheet, so it replaces the flat colour', () => {
  const main = read('src', 'main.jsx');
  const imports = [...main.matchAll(/^import '([^']+\.css)';/gm)].map((m) => m[1]);
  assert.strictEqual(imports[imports.length - 1], './styles/carbon-everywhere.css');
  assert.ok(main.indexOf("import App from './App.jsx'") < main.indexOf('carbon-everywhere.css'), 'App (and its stylesheets) come first');
  assert.ok(!read('src', 'App.jsx').includes('carbon-everywhere.css'), 'imported once, from main.jsx');
  // :root carries data-surface, so pop-ups drawn outside .app match too.
  assert.match(read('src', 'App.jsx'), /root\.setAttribute\('data-surface', appAppearance\.surface\);/);
});

test('plain buttons on a card are carbon chips; accent, danger and selected buttons keep their colours', () => {
  for (const sel of ['.btn-mini', '.cust-ghost-btn', '.tc-btn']) {
    const body = ruleFor(sel);
    assert.ok(body, `${sel} has a carbon rule`);
    assert.match(body, /background: var\(--cf-chip\)/);
  }
  assert.match(rules, /:not\(\.primary, \.primary-soft, \.danger, \.confirm, \.on, \.active\):hover:not\(:disabled\) \{\s*background: var\(--cf-chip-hover\);/);
});

test('the settings-list switch uses the look\'s accent, like .switch (it was a fixed indigo)', () => {
  const wp = read('src', 'styles', 'workspace-panels.css');
  assert.match(wp, /^\.oc-switch\.on \{ background: var\(--accent\); \}/m);
  assert.ok(!/#4f46e5/i.test(wp), 'no fixed indigo left');
  assert.match(read('src', 'styles', 'app-1-base.css'), /^\.switch\.on \{ background: var\(--accent\); \}/m);
});

test('a "primary" button with no style of its own gets the accent, at weight zero (it drew as a white browser button)', () => {
  const base = read('src', 'styles', 'app-1-base.css');
  assert.match(base, /^:where\(button\.primary\) \{ padding: 6px 12px; border: 1px solid var\(--accent\); background: var\(--accent\); color: var\(--on-accent\);/m);
  assert.match(base, /^:where\(button\.primary:hover:not\(:disabled\)\) \{ background: var\(--accent-strong\);/m);
  // The pages the owner's look showed white: still bare "primary" buttons there.
  assert.match(read('src', 'components', 'projects', 'ProjectsPage.jsx'), /className="primary" onClick=\{\(\) => \{ setAdding/);
  assert.match(read('src', 'components', 'teammates', 'TeammatesPage.jsx'), /className="primary" onClick=\{\(\) => onOpenChat\(sel\)\}/);
});

test('a text box with no style of its own is a themed field, at weight zero (it drew as a white browser field)', () => {
  const base = read('src', 'styles', 'app-1-base.css');
  assert.match(base, /^:where\(input:not\(\[type\]\), input\[type="text"\],[^)]*textarea, select\) \{ padding: 6px 10px; border: 1px solid var\(--border-strong\); border-radius: var\(--radius-md\); background: var\(--bg-000\); color: var\(--text-000\);/m);
  assert.match(rules, /:where\(:root\[data-surface="emerald-carbon"\]\) :where\(input:not\(\[type\]\),[^{]*textarea, select\) \{\s*background: var\(--cf-inset\);/);
  // The box the hand test found white still has no class of its own.
  assert.match(read('src', 'components', 'teammates', 'TeammateHome.jsx'), /<input value=\{title\} maxLength=\{160\} placeholder=\{`Add an item for \$\{t\.name\}`\}/);
});

// ── Second sweep (5 Dec): every remaining panel, card, menu, bar, field and plain button ──
// Each surface and the part it wears. A surface leaving this list, or losing its rule, fails here.
const SECOND_SWEEP = {
  card: ['.mc-panel', '.media-studio-composer', '.question-dock', '.uh-chart', '.sched-form', '.dskr', '.nws', '.pmem', '.cc-import'],
  item: ['.mc-post', '.media-doc-card', '.sched-item', '.specs-item', '.specs-new', '.duet-card', '.scm-pr', '.ide-nb-cell', '.figma-connect',
    '.limit-ring-card', '.compliance-cell', '.goal-chip', '.uh-stats > div'],
  pop: ['.ide-modal', '.ide-quickopen', '.sbc-pop', '.wt-check', '.ide-test-bar', '.sa-drawer'],
  bar: ['.statusbar', '.ide-status-bar', '.session-pane-head', '.notif-drawer-head', '.auto-modal-foot', '.tutorial-header', '.tutorial-footer',
    '.browser-toolbar', '.browser-tabs', '.lp-toolbar', '.lp-banner', '.ide-notebook-toolbar', '.ide-debug-toolbar', '.ide-debug-col-title',
    '.ide-changes-bulk', '.ide-inline-diff-foot', '.scm-head', '.scm-pane-label', '.doc-preview-head', '.artifact-toolbar', '.mc-board-head',
    '.duet-wrap', '.devfound'],
  inset: ['.perm-summary', '.prov-models', '.mc-diag-box', '.duet-summary', '.duet-fix-box', '.ov-sub-list', '.dskr-status', '.dskr-step',
    '.dskr-saved', '.tutorial-flow-diagram', '.sched-run-row', '.media-doc-preview-box', '.media-doc-edit-drawer', '.cust-detail-drawer',
    '.cust-editor', '.question-dock-plan-md', '.proactive-prep', '.ide-extd', '.ide-ext-theme-list', '.fr-prev', '.fr-lay', '.wt-result',
    '.wt-confirm', '.health-hint', '.notif-filter-tabs', '.media-studio-mode-tabs', '.ws-mode-switch',
    '.media-studio-search', '.cust-search-input', '.cust-input', '.cust-textarea', '.question-dock-input', '.auto-model-search',
    '.env-flyout-search', '.conv-menu-search', '.nws-filter', '.clone-filter', '.prov-search-in', '.gdrive-input', '.cli-paste-input',
    '.mkt-input', '.mkt-select', '.duet-select', '.rl-select', '.vm-select', '.qinput', '.ide-command-center', '.ide-quickopen-in',
    '.ide-extd-filter', '.ide-git-select', '.ide-glob-in', '.ide-debug-args-in', '.ide-notebook-kernel-select', '.ide-inline-prompt',
    '.ide-dap-config', '.lp-note', '.evt-url', '.conv-bulk-move'],
  chip: ['.newchat', '.auto-btn-prompt', '.auto-prompt-model-btn', '.env-picker-btn', '.fcb-btn', '.mp-gear-btn', '.mp-signin-btn',
    '.mp-orch-preset-btn', '.mp-acct-chip', '.mp-pin-pill', '.mp-cust-check', '.agent-term-pick-btn', '.ask-cite-btn', '.bic-btn',
    '.browser-exit-inspect-btn', '.devfound-btn', '.perm-dock-skip-btn', '.ide-mini-action', '.ide-ext-theme-btn', '.tutorial-step-btn',
    '.wqs-reopen-btn', '.wqs-starter-pill', '.sbc-btn', '.trash-x', '.token-detail-x', '.media-model-trigger', '.media-studio-mode-tab',
    '.cust-add-btn', '.cust-preset-pill', '.cust-check-chip', '.deepseek-source-tab', '.mc-quick-chip', '.mc-filter-pill', '.rp-new',
    '.pc-show-session', '.mode-guide-link', '.plg-reconnect', '.fr-agent-act'],
};
const PART = {
  card: [/background: var\(--cf-card\)/, /border-color: var\(--cf-rim\)/, /box-shadow: var\(--cf-lift\)/],
  item: [/background: var\(--cf-card\)/, /border-color: var\(--cf-rim\)/, /box-shadow: var\(--cf-lift-soft\)/],
  pop: [/background: var\(--cf-card\)/, /border-color: var\(--cf-rim\)/, /box-shadow: var\(--cf-pop-shadow\)/],
  bar: [/background: var\(--cf-bar\)/, /border-color: var\(--cf-inset-rim\)/],
  inset: [/background: var\(--cf-inset\)/, /border-color: var\(--cf-inset-rim\)/],
  chip: [/background: var\(--cf-chip\)/, /border-color: var\(--cf-chip-rim\)/],
};

test('second sweep: Mission Control, Media Studio, Usage history, IDE, status bars, dialogs, fields and buttons wear their carbon part', () => {
  let n = 0;
  for (const [part, list] of Object.entries(SECOND_SWEEP)) {
    for (const sel of list) {
      const body = ruleFor(sel);
      assert.ok(body, `${sel} has a carbon rule`);
      for (const re of PART[part]) assert.match(body, re, `${sel} wears the carbon ${part} (${re})`);
      n++;
    }
  }
  assert.ok(n >= 147, `the sweep lists every surface (${n})`);
  // The team board inside a reply weighs two classes; it gets the smaller card, and a running board keeps its accent rim.
  assert.match(ruleFor('.mc-panel.inline'), /background: var\(--cf-card\);\s*box-shadow: var\(--cf-lift-soft\);\s*$/);
  // The new chips answer the pointer like the first ones, and their selected/accent states keep their colours.
  assert.match(rules, /\.plg-reconnect, \.fr-agent-act\):not\(\.primary, \.primary-soft, \.danger, \.confirm, \.on, \.active, \.accent, \.remote, \.done, \.added\):hover:not\(:disabled\) \{\s*background: var\(--cf-chip-hover\);/);
});

// Every stylesheet of the app, read as rule blocks (comments out, @media bodies included).
function appStylesheets() {
  const out = [];
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (f.endsWith('.css') && !/carbon-everywhere|code-themes/.test(f)) out.push([path.relative(root, p), fs.readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')]);
    }
  };
  walk(path.join(root, 'src'));
  return out;
}
// The classes this file gives a carbon part to (the subject of each rule, light rules included).
function carbonClasses() {
  const set = new Set();
  for (const m of rules.matchAll(/:where\(:root\[data-surface="emerald-carbon"\]\) (?::where\(\[data-theme="light"\]\) )?\.([a-zA-Z][\w-]*)/g)) set.add(m[1]);
  // emerald-carbon.css's own seven.
  for (const c of ['sidebar', 'titlebar', 'composer', 'settings-card', 'mc-card', 'stage-key', 'perm-dock']) set.add(c);
  return set;
}

// Not surfaces, or surfaces that keep their own look on purpose. Each group says why.
const KEEP = {
  // Code, terminal output, editors and documents stay solid, for reading (the code review pane keeps its own diff palette).
  read: ['codeblock', 'code-diff-out', 'term-output', 'term-input', 'agent-term-body', 'agent-live', 'artifact-body', 'doc-preview-raw',
    'pmem-pre', 'pmem-editor', 'specs-editor', 'about-legal-doc', 'cli-login-log', 'typo-preview-code', 'nblang', 'bic-html', 'bic-selector',
    'ide-term-find', 'ide-term-rename', 'rv-search-box', 'rv-fold-all', 'rv-file-act', 'rv-scope-pill', 'rv-turn-chip', 'rv-ext'],
  // Live work and the chat's own designed parts (the checklist, the live tool card, the queue, the folder pick, the Customize hero, sidebar rows).
  own: ['live-plan-card', 'live-tool-card', 'sticky-live-bar', 'sticky-live-jump', 'queue-bar', 'queue-chip', 'queue-chip-btn',
    'queue-edit-input', 'queue-head-btn', 'queue-icon-btn', 'queue-mini-btn', 'cwd-pick', 'cust-hero', 'cust-hero-tile', 'proj-group',
    'conv-rename-in', 'conv-rename-input', 'conv-bulk-typed', 'sidebar-custom-btn', 'sidebar-settings-btn', 'accent-swatch-pill'],
  // Colour that means something: errors, warnings, live, saved, accent actions.
  meaning: ['errorbar', 'duet-err', 'doc-preview-error', 'mc-failover', 'scm-merge-banner', 'auto-live', 'deepseek-managed-note',
    'mcp-disconnect-btn', 'media-model-config-btn', 'auto-btn-new-caret', 'auto-empty-stopwatch', 'tutorial-ico', 'mc-saved-pill',
    'media-doc-badge', 'fcb-cp-badge', 'composer-skill-pill', 'perm-dock-queue-pill', 'perm-dock-error', 'health-auto-note'],
  // Small labels, counts and pills: text on a card, not a surface.
  label: ['about-badge', 'acct-count', 'attach-chip', 'auto-tz-pill', 'bic-style-chip', 'cache-chip', 'compliance-badge',
    'configure-deepseek-pill', 'conv-overview-badge', 'conv-subagents-pill', 'duet-pill', 'env-pill', 'freellm-webbot-chip', 'ide-ctx-pill',
    'ide-next-edit-pill', 'mc-ctx-pill', 'mc-health-pill', 'mc-pill', 'mc-state-pill', 'mcp-count-pill', 'mcp-tool-chip', 'media-key-chip',
    'model-pill', 'notif-count-pill', 'oc-kbd', 'orch-paid-pill', 'perm-dock-rule-chip', 'perm-pill', 'perm-rule-chip',
    'response-model-badge', 'sb-lane-count', 'sched-pill', 'sched-tpl-pill', 'tmm-memory', 'toolchip', 'voice-live', 'wqs-pill',
    'tm-avatar-roll', 'msg-att-copy'],
  // Pictures, screenshots and frames show their own content.
  picture: ['bst-thumb', 'bic-shot', 'vm-pip', 'media-doc-pdf-frame'],
};

test('no surface is left flat: every class that draws its own panel has a carbon part or a stated reason to keep its look', () => {
  const carbon = carbonClasses();
  const keep = new Set(Object.values(KEEP).flat());
  const flat = new Map();
  for (const [file, css] of appStylesheets()) {
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const body = m[2];
      const bg = /(?:^|;|\s)background(?:-color)?\s*:\s*([^;]+)/.exec(body);
      if (!bg || /^(transparent|none|inherit|currentColor|var\(--accent|var\(--danger)/i.test(bg[1].trim())) continue;
      if (!/var\(--bg-|var\(--panel|#[0-9a-f]{3,8}|rgba?\(|gradient|color-mix/i.test(bg[1])) continue;
      // A panel: its own colour, a 1px rim and rounded corners.
      if (!/(?:^|;|\s)border(?:-[a-z]+)?\s*:\s*1px solid/.test(body) || !/border-radius/.test(body)) continue;
      for (const s of m[1].split(',').map((x) => x.trim())) {
        const one = /^\.([a-zA-Z][\w-]*)$/.exec(s);
        if (one && !carbon.has(one[1]) && !keep.has(one[1])) flat.set(one[1], file);
      }
    }
  }
  assert.deepStrictEqual([...flat].map(([c, f]) => `${c} (${f})`), [], 'surfaces with no carbon part: give them one in carbon-everywhere.css, or add them to KEEP with the reason');
  // KEEP never hides a surface that also has a carbon rule (one place decides).
  for (const c of keep) assert.ok(!carbon.has(c), `${c} is both kept and carbon`);
});

test('Carbon Pearl: a surface whose own light rule outweighs the carbon part gets a light carbon rule of the same weight', () => {
  const carbon = carbonClasses();
  const lightRules = new Set([...rules.matchAll(/:where\(\[data-theme="light"\]\) \.([a-zA-Z][\w-]*):not\(/g)].map((m) => m[1]));
  const missing = [];
  for (const [file, css] of appStylesheets()) {
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(?:^|;|\s)background(?:-color)?\s*:/.test(m[2])) continue;
      for (const s of m[1].split(',').map((x) => x.trim())) {
        const lm = /^\[data-theme="light"\] \.([a-zA-Z][\w-]*)$/.exec(s);
        if (lm && carbon.has(lm[1]) && !lightRules.has(lm[1])) missing.push(`${lm[1]} (${file})`);
      }
    }
  }
  assert.deepStrictEqual(missing, []);
  for (const c of ['media-studio-composer', 'question-dock', 'media-doc-card', 'media-model-menu', 'cli-login-modal', 'notif-toast-pop', 'rv-popover', 'cust-mini-btn']) {
    assert.ok(lightRules.has(c), `${c} has its Carbon Pearl rule`);
  }
  // The permission dock and the stage key were dark carbon on the pearl page (their dark rule weighs three classes).
  const ec = read('src', 'styles', 'emerald-carbon.css');
  const lists = [...ec.matchAll(/((?:\.app\[data-surface="emerald-carbon"\]\[data-theme="light"\] \.[\w-]+,?\s*)+)\{/g)].map((m) => m[1]);
  const cardList = lists.find((l) => l.includes('.settings-card'));
  for (const c of ['.sidebar', '.titlebar', '.composer', '.settings-card', '.mc-card', '.stage-key', '.perm-dock']) {
    assert.ok(cardList.includes(`[data-theme="light"] ${c}`), `${c} wears the pearl card in Carbon Pearl`);
  }
});
