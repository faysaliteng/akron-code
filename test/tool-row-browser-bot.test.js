'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F10 (5 Dec 2026, Browser Bot retake): the tool rows read "mcp__akron__ext_browser" twice. Akron's own
// tools reach a CLI with the mcp__akron__ prefix; the row now names the Browser Bot and what it did.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('F10: a Browser Bot call reads "Browser Bot · open tab · news.ycombinator.com/", with or without the prefix', () => {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({ entryPoints: [path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx')], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom', 'lucide-react', '@phosphor-icons/react'], loader: { '.js': 'jsx' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const h = mod.exports;
  const d = h.describeTool('mcp__akron__ext_browser', { action: 'open_tab', url: 'https://news.ycombinator.com/' });
  assert.deepEqual(d, { verb: 'Browser Bot', target: 'open tab · news.ycombinator.com/', icon: 'Globe' });
  assert.equal(h.describeTool('ext_browser', { action: 'read_text' }).target, 'read text');
  assert.equal(h.describeTool('mcp__akron__memory_add', {}).verb, 'Remembering something'); assert.equal(h.pastVerb('Remembering something'), 'Remembered something');
  // Every other tool in words, never its inner name (owner, 25 Dec 2026).
  assert.deepEqual(h.describeTool('mcp__akron__verify_ui', {}), { verb: 'Checking the page', target: '', icon: 'Globe' });
  assert.deepEqual(h.describeTool('mcp__github__create_issue', {}), { verb: 'Using', target: 'github · create issue', icon: 'Wrench' });
  assert.deepEqual(h.describeTool('ScheduleWakeup', {}), { verb: 'Using', target: 'schedule wakeup', icon: 'Wrench' }); assert.equal(h.pastVerb('Using'), 'Used');
});

test('F10 (source): the prefix is stripped before the switch and in the fallback', () => {
  const src = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.ok(src.includes("switch (String(name || '').replace(/^mcp__akron__/, '')) {"));
  assert.ok(src.includes("case 'ext_browser': { // the Akron Browser Bot in the user's own browser"));
  assert.ok(src.includes("return { verb: 'Browser Bot', target: [act, where].filter(Boolean).join(' · '), icon: 'Globe' };"));
});

// Item 92 F11 (5 Dec 2026, round 16): the rows before the Browser Bot read "ToolSearch" and "Skill".
test('F11: the CLI loaders read "Loading tools · Browser Bot" and "Loading skill · akron-browser-bot"', () => {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({ entryPoints: [path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx')], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom', 'lucide-react', '@phosphor-icons/react'], loader: { '.js': 'jsx' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const h = mod.exports;
  assert.deepEqual(h.describeTool('ToolSearch', { query: 'select:mcp__akron__ext_browser' }), { verb: 'Loading tools', target: 'Browser Bot', icon: 'Wrench' });
  assert.equal(h.describeTool('ToolSearch', { query: 'select:mcp__akron__ext_browser,mcp__akron__memory_add' }).target, 'Browser Bot, memory_add');
  assert.deepEqual(h.describeTool('Skill', { skill: 'akron-browser-bot' }), { verb: 'Loading skill', target: 'akron-browser-bot', icon: 'Sparkles' });
  assert.equal(h.describeTool('Skill', {}).target, '');
});

// Item 92 F16 (5 Dec 2026, found while writing the playbook): "Use a routing key" in the model menu opened
// Settings > System; the Auto-Switch Brain card it means is in Orchestrator & Swarm.
test('F16: the model menu\'s "Use a routing key" opens Orchestrator & Swarm', () => {
  const fs = require('fs');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'ModelPickerPopover.jsx'), 'utf8');
  assert.ok(src.includes("openSettings({ section: 'orchestrator', focus: 'deepseek-router' })"));
  assert.ok(!src.includes("section: 'system', focus: 'deepseek-router'"));
  const body = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'SettingsModalBody.jsx'), 'utf8');
  const orch = body.indexOf("{section === 'orchestrator' && (");
  const card = body.indexOf('<AutoSwitchBrainSection');
  assert.ok(orch > 0 && card > orch && card < body.indexOf("{section === 'system' && ("), 'the card lives in that section');
});
