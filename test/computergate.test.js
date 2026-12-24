'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// SwoopDive is the only computer use, and it must reach approveTool: a denial stops the call before anything
// happens on the screen. The older single tools are gone and say where to go.
const path = require('path');
const assert = require('assert');
const os = require('os');
const fs = require('fs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-cugate-'));
process.env.HOME = TMP;
process.env.USERPROFILE = TMP;

const { runTool, executorsByTool, toolDefinitions } = require(path.join(__dirname, '..', 'electron', 'tools.js'));

let pass = 0;
async function t(label, fn) {
  try { await fn(); pass++; console.log('  ok   ' + label); }
  catch (e) { console.log('  FAIL ' + label + ' :: ' + (e && e.message)); process.exitCode = 1; }
}

(async () => {
  console.log('Computer Use approval gate');

  const swoopdive = require(path.join(__dirname, '..', 'electron', 'swoopdive-tool.js'));
  const ran = [];
  swoopdive.setService({ ready: () => true, stepsUnavailable: () => '', start: async (o) => { ran.push(o.task); return { ok: true, ended: Promise.resolve({ status: 'done', message: 'ok' }) }; } });

  await t('SwoopDive is the only computer use: no other tool is defined or can run (a workflow the user recorded can be replayed)', async () => {
    const names = toolDefinitions.map((d) => d.name).filter((n) => /^(mcp__computer__|computer_)/.test(n));
    assert.deepStrictEqual(names.filter((n) => !/^mcp__computer__(swoopdive(_[a-z]+)?|replay_desktop_skill)$/.test(n)), []);
    assert.deepStrictEqual(Object.keys(executorsByTool).filter((n) => /^mcp__computer__(?!swoopdive|replay_desktop_skill)/.test(n)), []);
    for (const old of ['mcp__computer__screenshot', 'mcp__computer__click', 'mcp__computer__type', 'mcp__computer__batch', 'computer_click', 'computer_screenshot']) {
      const asked = [];
      const res = await runTool(old, { x: 1, y: 1 }, { approveTool: async (n) => { asked.push(n); return true; } });
      assert.strictEqual(res.isError, true, old);
      assert.match(res.content, /mcp__computer__swoopdive/, old);
      assert.deepStrictEqual(asked, [], old);
    }
  });

  await t('SwoopDive asks for approval and is blocked on deny', async () => {
    const calls = [];
    const res = await runTool(swoopdive.NAME, { task: 'x' }, { approveTool: async (name) => { calls.push(name); return false; } });
    assert.deepStrictEqual(calls, [swoopdive.NAME]);
    assert.strictEqual(res.denied, true);
    assert.deepStrictEqual(ran, []);
  });

  await t('read-only Read does not prompt', async () => {
    const calls = [];
    const res = await runTool('Read', { file_path: path.join(TMP, 'nope.txt') }, {
      approveTool: async (name) => { calls.push(name); return false; },
    });
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(!!res.denied, false);
  });

  await t('an allow verdict lets the tool proceed', async () => {
    const res = await runTool(swoopdive.NAME, { task: 'x' }, { approveTool: async () => true });
    assert.strictEqual(!!res.denied, false);
    assert.deepStrictEqual(ran, ['x']);
  });

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
  console.log('\n' + pass + ' passed, ' + (process.exitCode ? 'at least 1' : '0') + ' failed');
})();
