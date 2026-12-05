require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 105: on a fresh install the sidebar's "No conversations yet" sat flush against the window's
// left edge (a bare .muted div with no padding) and also showed in the collapsed sidebar's strip.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/styles/app-1-base.css'), 'utf8');

test('the empty Recents line has its own padded class and hides in the collapsed sidebar', () => {
  assert.ok(app.includes('{convs.length === 0 && !sidebarCollapsed && <div className="muted sidebar-recents-empty">No conversations yet</div>}'));
  assert.ok(!app.includes('<div className="muted">No conversations yet</div>'), 'the bare unpadded line is gone');
});

test('the padding lines the text up with the RECENTS label', () => {
  const m = css.match(/\.sidebar-recents-empty\s*\{([^}]*)\}/);
  assert.ok(m, 'rule exists');
  assert.match(m[1], /padding:\s*6px 16px/);
  // F1: while the sidebar opens it is narrow for a moment; the line is cut with an ellipsis, not wrapped.
  assert.match(m[1], /white-space:\s*nowrap/);
  assert.match(m[1], /text-overflow:\s*ellipsis/);
});
