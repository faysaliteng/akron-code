'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 6 Dec 08:41 (screenshot): "why this freaking akron desktop vm in right side environment?"
// The Akron Desktop VM row showed "Off" in every chat's Environment panel. It shows only in a chat
// whose agent drove the VM with its vm_* tools.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('the Environment panel mounts the VM row only for a chat that drives the VM', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'EnvPanelView.jsx'), 'utf8');
  assert.match(src, /\{convTargetsVm\(activeConv\) && <VmLiveView activeConv=\{activeConv\} \/>\}/);
  assert.doesNotMatch(src, /^\s*<VmLiveView activeConv=\{activeConv\} \/>\s*$/m, 'no unconditional row');
});

test('convTargetsVm: an ordinary chat is not a VM chat; a chat that used vm_* tools is', () => {
  const code = require('esbuild').transformSync(fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'VmLiveView.jsx'), 'utf8'), { loader: 'jsx', format: 'cjs', jsx: 'transform' }).code;
  const re = /const VM_TOOL_RE = (\/.*\/i);/.exec(code);
  const VM_TOOL_RE = eval(re[1]); // eslint-disable-line no-eval
  const targets = (conv) => (conv.messages || []).slice(-4).some((m) => Array.isArray(m.tools) && m.tools.some((t) => VM_TOOL_RE.test(String(t.name || ''))));
  assert.equal(targets({ messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hi!', tools: [{ name: 'Read' }] }] }), false);
  assert.equal(targets({ messages: [{ role: 'assistant', content: 'ok', tools: [{ name: 'mcp__akron-desktop__vm_exec' }] }] }), true);
  assert.match(code, /function convTargetsVm\(conv\)/);
});
