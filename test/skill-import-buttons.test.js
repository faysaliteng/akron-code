require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 106: the Skills page's GitHub import box and New skill form are .skill-author boxes outside
// .skills-toolbar, so Import, Remove and Save skill had no style (white browser buttons on the dark panel).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const css = fs.readFileSync(path.join(root, 'src/styles/app-3-panels.css'), 'utf8');
const jsx = fs.readFileSync(path.join(root, 'src/components/chat/LibraryViews.jsx'), 'utf8');
const rule = (sel) => { const m = css.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}')); return m ? m[1] : null; };

test('the import box and the New skill form are .skill-author boxes', () => {
  assert.ok(jsx.includes('<div className="skill-author" data-testid="skills-import-git">'));
  assert.ok(jsx.includes('className="primary" disabled={busy} onClick={saveSkill}'));
});

test('buttons inside .skill-author use the panel tokens, not browser defaults', () => {
  const base = rule('.skill-author button');
  assert.ok(base, 'base rule exists');
  for (const want of ['var(--bg-200)', 'var(--text-000)', 'var(--border-strong)', 'var(--radius-md)']) assert.ok(base.includes(want), want);
  assert.ok((rule('.skill-author button.primary') || '').includes('var(--accent)'));
  assert.ok((rule('.skill-author button.danger') || '').includes('var(--danger)'));
  assert.ok((rule('.skill-author button:disabled') || '').includes('opacity'));
});
