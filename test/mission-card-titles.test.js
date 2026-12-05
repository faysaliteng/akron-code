// Item 46a round 23 (hand test 5 Dec): with all five Mission lanes in one row a card is about 180 px wide,
// and one-line titles were cut to "Use the Akr…" with no way to read the rest. Titles now wrap to two
// lines, the meta row wraps, and hovering a title shows the full title.
import './helpers/seal-home.js'; // sealed temp home (never the owner's real files)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles/workspace-panels.css', import.meta.url), 'utf8');
const jsx = readFileSync(new URL('../src/components/MissionControlPane.jsx', import.meta.url), 'utf8');
const rule = (sel) => {
  const m = css.match(new RegExp('\\n' + sel.replace('.', '\\.') + ' \\{([^}]*)\\}'));
  assert.ok(m, sel + ' rule exists');
  return m[1];
};

test('board card titles wrap to two lines instead of one cut line', () => {
  const r = rule('.sb-title');
  assert.match(r, /-webkit-line-clamp:\s*2/);
  assert.doesNotMatch(r, /white-space:\s*nowrap/);
});

test('the card meta row wraps so model and folder are not cut', () => {
  assert.match(rule('.sb-meta'), /flex-wrap:\s*wrap/);
  assert.doesNotMatch(rule('.sb-folder'), /max-width:\s*45%/);
});

test('hovering a card title shows the whole title', () => {
  assert.ok(jsx.includes('title={card.title ? `Open “${card.title}”`'), 'title tooltip names the chat');
});
