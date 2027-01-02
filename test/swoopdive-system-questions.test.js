'use strict';
require('./helpers/seal-home');
// The switch "Let SwoopDive answer what the computer itself asks": on for everybody, and off it holds in every way of working, at once.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const engine = require('../swoopdive');
const tool = require('../electron/swoopdive-tool');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the switch reaches the native layer and the agent, is on by default, and a change holds at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sq-')); const handlers = new Map(); const saved = {}; const made = []; const natives = []; const was = engine.createNativeFor;
  engine.createNativeFor = (o) => { natives.push(o); return { ping: async () => ({ ok: true }), key: async () => {} }; };
  try {
    require('../electron/ipc/ipc-swoopdive').register({
      ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, platform: 'darwin', journalDir: dir, grantsFile: path.join(dir, 'g.json'), warmOnStart: false, audit: () => {}, badge: null,
      computer: { claimInput: () => ({ ok: true }), releaseInput() {}, setEnabled() {} }, computeruse: { status: () => ({ grant: 'none' }), satisfies: () => true, probePermissions: () => ({}), screenRecordingStatus: () => 'granted', accessibilityTrusted: () => true },
      pendingComputerUseRef: { waiters: new Map() }, broadcast() {}, store: { getFeatures: () => ({ deepdive: true }), getSettings: () => saved },
      createStepAgent: (o) => { made.push(o); return { run: async () => ({ status: 'done', message: 'ok', actions: 0, ms: 1 }), stop: () => true, close: async () => {}, status: () => ({ running: false }) }; },
    });
    require('../electron/swoopdive-chat').set('c1', true); const got = await tool.executeStep('mcp__computer__swoopdive_start', { task: 'look at the page' }, { convId: 'c1' }).catch((e) => String(e && e.stack));
    assert.ok(natives.length > 0 && made.length > 0, `the engine was made: ${JSON.stringify(got)}`);
    assert.ok(made.every((o) => o.givesWay() === true), 'it waits while the person uses the computer');
    const now = () => [natives.every((n) => n.leaveAsks()), made.every((o) => o.systemQuestions() === false)];
    assert.deepStrictEqual(now(), [false, false], 'by default SwoopDive answers');
    saved.deepdiveSystemQuestions = false; assert.deepStrictEqual(now(), [true, true], 'off: nothing is pressed there, without a restart');
    // The panel shows what is saved, also after a new start: it showed "on" again while the switch was off.
    const status = () => handlers.get('autobot:swoopdive')({ sender: {} }, 'status'); let s = await status(); assert.deepStrictEqual([s.ok, s.answersComputer, s.speak], [true, false, false]);
    saved.deepdiveSpeak = true; s = await status(); assert.strictEqual(s.speak, true);
    saved.deepdiveSystemQuestions = true; assert.deepStrictEqual(now(), [false, false]);
  } finally { engine.createNativeFor = was; await tool.endSteps('c1'); tool.setService(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('both agents of the service get it, and the tick stands in the settings in every language', () => {
  const src = read('electron', 'ipc', 'ipc-swoopdive.js'); assert.strictEqual(src.split('systemQuestions: answersSystem, givesWay').length - 1, 2);
  const panel = read('src', 'components', 'swoopdive', 'SwoopDivePanel.jsx'); const label = 'Let SwoopDive answer what the computer itself asks';
  assert.ok(panel.includes(label) && panel.includes('setSettings({ deepdiveSystemQuestions: on })'));
  for (const l of ['de', 'fr', 'es', 'hi', 'bn', 'ar', 'zh-CN']) { const t = JSON.parse(read('src', 'locales', `${l}.json`))[label]; assert.ok(t && t !== label, l); }
});
