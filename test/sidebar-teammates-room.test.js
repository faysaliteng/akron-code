'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 5 Dec (1.7.49, 1280x720): five teammates in the sidebar left the chat tree about
// 70 px, so "Show current chat" scrolled a row into a sliver. The sidebar's teammate list is capped.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

test('the sidebar teammate list is capped and scrolls, so the chat tree keeps room', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles', 'teammates.css'), 'utf8');
  assert.match(css, /\.tms > \.tms-list \{ max-height: 22vh; overflow-y: auto; overscroll-behavior: contain; \}/);
  const jsx = fs.readFileSync(path.join(ROOT, 'src', 'components', 'teammates', 'TeammatesSidebar.jsx'), 'utf8');
  assert.match(jsx, /<section className="tms"[\s\S]*?<ul className="tms-list">/);
});

test('the Instruction sets form on the Projects page says instruction set, not project', () => {
  const jsx = fs.readFileSync(path.join(ROOT, 'src', 'features', 'WorkspacePanels.jsx'), 'utf8');
  assert.match(jsx, /\{embedded \? 'Create instruction set' : 'Create project'\}/);
  assert.match(jsx, /placeholder=\{embedded \? 'Name of the set/);
});
