'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 46j: desktop Record & Replay. Step model, secret masking, parameters,
// skill files, replay planning and the replay runner — with the desktop driver,
// System Events and Electron all mocked. Nothing here clicks, types or reads the
// real screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-46j-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'autobot');
process.env.HOME = TMP;
process.env.USERPROFILE = TMP;
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });

const ds = require('../electron/desktop-skills');
const rec = require('../electron/desktop-recorder');
const tools46j = require('../electron/desktop-skill-tools');

let dirN = 0;
const freshDir = () => { const d = path.join(TMP, `skills-${++dirN}`); fs.mkdirSync(d, { recursive: true }); return d; };

const saveBtn = { role: 'AXButton', name: 'Save', path: [{ role: 'AXGroup', index: 0 }, { role: 'AXButton', index: 2 }] };
const clickSave = { action: 'click', app: 'TextEdit', window: 'Untitled', element: saveBtn, point: { x: 500, y: 300 } };
const typeName = { action: 'type', app: 'Contacts', window: 'All Contacts', element: { role: 'AXTextField', name: 'First name' }, text: 'Ada', replace: true, point: { x: 200, y: 120 } };
const typePassword = { action: 'type', app: 'Mail', element: { role: 'AXTextField', subrole: 'AXSecureTextField', name: 'Password' }, text: 'hunter2-secret', point: { x: 10, y: 10 } };

// ---- Step model ----

test('a click keeps the accessibility element (role, name, path) and the point only as a fallback', () => {
  const s = ds.normalizeStep(clickSave);
  assert.equal(s.action, 'click');
  assert.equal(s.app, 'TextEdit');
  assert.equal(s.window, 'Untitled');
  assert.deepEqual(s.element.path, saveBtn.path);
  assert.equal(s.element.role, 'AXButton');
  assert.equal(s.element.name, 'Save');
  assert.deepEqual(s.point, { x: 500, y: 300 });
  assert.match(s.id, /^s/);
  assert.equal(ds.describeStep(s), 'In TextEdit (window "Untitled"): click button "Save".');
  const coordsOnly = ds.normalizeStep({ action: 'click', app: 'Game', point: { x: 12.4, y: 40.6 } });
  assert.equal(coordsOnly.element, null);
  assert.deepEqual(coordsOnly.point, { x: 12, y: 41 });
  assert.match(ds.describeStep(coordsOnly), /the point \(12, 41\)/);
});

test('unknown actions are refused; key and scroll steps are clamped', () => {
  assert.throws(() => ds.normalizeStep({ action: 'drag' }), /Unknown step action/);
  assert.equal(ds.normalizeStep({ action: 'key', keys: 'cmd+s' }).keys, 'cmd+s');
  const sc = ds.normalizeStep({ action: 'scroll', direction: 'sideways', amount: 999 });
  assert.equal(sc.direction, 'down');
  assert.equal(sc.amount, 30);
});

// ---- Secret masking ----

test('text typed into a secure field is never kept, whatever text came with it', () => {
  const s = ds.normalizeStep(typePassword);
  assert.equal(s.secret, true);
  assert.equal(s.text, ds.SECRET_MARK);
  assert.ok(!JSON.stringify(s).includes('hunter2'));
  // The role description alone is enough to spot it, and a step marked secret stays secret.
  assert.equal(ds.normalizeStep({ action: 'type', element: { role: 'AXTextField', roleDescription: 'secure text field' }, text: 'x' }).text, ds.SECRET_MARK);
  assert.equal(ds.normalizeStep({ action: 'type', secret: true, text: 'abc' }).text, ds.SECRET_MARK);
  // A secret cannot be turned into a parameter (it would then be stored).
  assert.throws(() => ds.markParameter(typePassword, 'pw'), /secret/i);
});

test('the recorder masks a secure field from the capture and its script never reads a secure value', () => {
  const cap = { app: 'Mail', window: 'Sign in', element: { role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', secure: true }, value: 'hunter2-secret' };
  const step = rec.stepFromCapture(cap, { action: 'type' });
  assert.equal(step.secret, true);
  assert.equal(step.text, ds.SECRET_MARK);
  assert.ok(!JSON.stringify(step).includes('hunter2'));
  const src = rec.captureScript({ mode: 'focused' });
  assert.match(src, /if \(!e\.secure\) out\.value/);
});

test('the capture script only reads: nothing in it would post input or bring an app forward', () => {
  const REAL_INPUT_RE = /CGEventPost|keystroke|key code|\bclick\b|\bactivate\b|set visible|perform action|AXPress/i;
  assert.ok(!REAL_INPUT_RE.test(rec.captureScript({ mode: 'point', x: 5, y: 6 })));
  assert.ok(!REAL_INPUT_RE.test(rec.captureScript({ mode: 'focused' })));
  assert.match(rec.captureScript({ mode: 'point', x: 5, y: 6 }), /let tx = 5; let ty = 6;/);
});

// ---- Parameters ----

test('typed text can be marked as a parameter and back; {{names}} written by hand count too', () => {
  const p = ds.markParameter(typeName, 'Customer Name');
  assert.equal(p.param, 'customer_name');
  assert.equal(p.text, '{{customer_name}}');
  assert.equal(p.example, 'Ada');
  assert.match(ds.describeStep(p), /\{\{customer_name\}\} value/);
  const back = ds.unmarkParameter(p);
  assert.equal(back.text, 'Ada');
  assert.equal(back.param, undefined);
  assert.throws(() => ds.markParameter(clickSave, 'x'), /Only typed text/);
  assert.throws(() => ds.markParameter(typeName, '!!!'), /parameter name/);
  const steps = ds.normalizeSteps([p, { action: 'type', text: 'Dear {{ greeting }}, order {{order_id}}' }, typePassword]);
  assert.deepEqual(ds.paramNames(steps), ['customer_name', 'greeting', 'order_id']);
});

// ---- Skill files ----

test('saving writes SKILL.md (plain description and steps) and steps.json in the skills folder', () => {
  const dir = freshDir();
  const r = ds.saveDesktopSkill({ title: 'Add a customer', description: 'Adds a customer to Contacts', steps: [ds.markParameter(typeName, 'customer'), typePassword, clickSave, { action: 'key', app: 'TextEdit', keys: 'cmd+s' }] }, { dir });
  assert.equal(r.ok, true);
  assert.equal(r.name, 'add-a-customer');
  const md = fs.readFileSync(path.join(dir, 'add-a-customer', 'SKILL.md'), 'utf8');
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'add-a-customer', 'steps.json'), 'utf8'));
  assert.match(md, /^---\nname: add-a-customer\ndescription: "Adds a customer to Contacts\. Replays 4 recorded steps in Contacts, Mail, TextEdit on this Mac\."\nkind: desktop-workflow\n---/);
  assert.match(md, /# Add a customer/);
  assert.match(md, /mcp__computer__replay_desktop_skill/);
  assert.match(md, /- `\{\{customer\}\}` \(recorded as "Ada"\)/);
  assert.match(md, /1\. In Contacts \(window "All Contacts"\): replace the text in text field "First name": the \{\{customer\}\} value\./);
  assert.match(md, /2\. In Mail: type a secret into text field "Password" \(asked for at every replay, never saved\)\./);
  assert.match(md, /4\. In TextEdit: press cmd\+s\./);
  assert.equal(json.kind, 'desktop-workflow');
  assert.equal(json.steps.length, 4);
  assert.deepEqual(json.params, [{ name: 'customer', example: 'Ada' }]);
  assert.equal(json.steps[2].element.path.length, 2);
  for (const f of ['SKILL.md', 'steps.json']) assert.ok(!fs.readFileSync(path.join(dir, 'add-a-customer', f), 'utf8').includes('hunter2'), `${f} holds no secret`);
});

test('Akron\'s skill list picks the saved workflow up as a custom skill', () => {
  const r = ds.saveDesktopSkill({ title: 'Export report', steps: [clickSave] });
  assert.equal(r.ok, true);
  assert.equal(path.dirname(r.folder), path.join(process.env.AUTOBOT_HOME, 'skills'));
  const store = require('../electron/store');
  store.invalidateSkillsCache();
  const hit = store.getSkills().find((s) => s.name === 'export-report');
  assert.ok(hit, 'listed');
  assert.equal(hit.source, 'custom');
  assert.match(hit.description, /Replays 1 recorded step in TextEdit/);
});

test('saving refuses to overwrite by accident, renames cleanly and never touches another skill', () => {
  const dir = freshDir();
  assert.equal(ds.saveDesktopSkill({ title: 'Flow', steps: [clickSave] }, { dir }).ok, true);
  const again = ds.saveDesktopSkill({ title: 'Flow', steps: [clickSave] }, { dir });
  assert.equal(again.ok, false);
  assert.equal(again.exists, true);
  assert.equal(ds.saveDesktopSkill({ title: 'Flow', steps: [clickSave, clickSave] }, { dir, overwrite: true }).ok, true);
  assert.equal(ds.loadDesktopSkill('flow', { dir }).steps.length, 2);
  // Rename: the old folder goes.
  const ren = ds.saveDesktopSkill({ title: 'Flow two', steps: [clickSave] }, { dir, previousName: 'flow' });
  assert.equal(ren.ok, true);
  assert.equal(fs.existsSync(path.join(dir, 'flow')), false);
  assert.equal(ds.listDesktopSkills({ dir }).map((s) => s.name).join(','), 'flow-two');
  // A hand-written skill with the same name is never replaced or deleted.
  fs.mkdirSync(path.join(dir, 'mine'));
  fs.writeFileSync(path.join(dir, 'mine', 'SKILL.md'), '---\nname: mine\n---\n');
  const clash = ds.saveDesktopSkill({ title: 'Mine', steps: [clickSave] }, { dir, overwrite: true });
  assert.equal(clash.ok, false);
  assert.match(clash.error, /different skill/);
  assert.equal(ds.deleteDesktopSkill('mine', { dir }).ok, false);
  assert.ok(fs.existsSync(path.join(dir, 'mine', 'SKILL.md')));
  // Delete removes only its own two files.
  fs.writeFileSync(path.join(dir, 'flow-two', 'notes.txt'), 'keep');
  assert.equal(ds.deleteDesktopSkill('flow-two', { dir }).ok, true);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'flow-two')), ['notes.txt']);
  assert.equal(ds.saveDesktopSkill({ title: 'Empty', steps: [] }, { dir }).ok, false);
});

// ---- Replay planning ----

test('replay is Mac only and says so plainly on Windows and Linux', () => {
  for (const platform of ['win32', 'linux']) {
    const p = ds.planReplay({ title: 't', steps: [clickSave] }, { platform });
    assert.equal(p.ok, false);
    assert.equal(p.error, ds.MAC_ONLY);
  }
});

test('replay asks for every parameter first, fills them in and lists the secret steps', () => {
  const skill = { title: 'Add a customer', steps: [ds.markParameter(typeName, 'customer'), typePassword, clickSave] };
  const missing = ds.planReplay(skill, { platform: 'darwin' });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missingParams, ['customer']);
  assert.match(missing.error, /Fill in \{\{customer\}\}/);
  const empty = ds.planReplay(skill, { platform: 'darwin', params: { customer: '' } });
  assert.deepEqual(empty.missingParams, ['customer']);
  const plan = ds.planReplay(skill, { platform: 'darwin', params: { Customer: 'Grace Hopper' } });
  assert.equal(plan.ok, true);
  assert.equal(plan.total, 3);
  assert.equal(plan.ops[0].text, 'Grace Hopper');
  assert.equal(plan.ops[1].text, undefined);
  assert.deepEqual(plan.secretSteps.map((s) => s.index), [1]);
});

test('the live control is matched by role and name; ties go to the nearest; nothing fits → null', () => {
  const items = [
    { role: 'AXButton', title: 'Save As…', centerX: 10, centerY: 10, x: 0, y: 0, width: 20, height: 20 },
    { role: 'AXButton', title: 'Save', centerX: 900, centerY: 900, x: 890, y: 890, width: 20, height: 20 },
    { role: 'AXButton', title: 'Save', centerX: 505, centerY: 305, x: 495, y: 295, width: 20, height: 20 },
    { role: 'AXStaticText', title: 'Save', centerX: 500, centerY: 300, x: 490, y: 290, width: 20, height: 20 },
  ];
  const step = ds.normalizeStep(clickSave);
  assert.equal(ds.pickElement(items, step).centerX, 505);
  assert.equal(ds.pickElement(items.slice(0, 1), step).title, 'Save As…', 'contains when there is no exact name');
  assert.equal(ds.pickElement([items[3]], step), null, 'another role never matches');
  assert.equal(ds.pickElement([], step), null);
  const unnamed = ds.normalizeStep({ action: 'click', element: { role: 'AXTextArea' }, point: { x: 50, y: 50 } });
  const areas = [{ role: 'AXTextArea', title: '', x: 0, y: 0, width: 100, height: 100, centerX: 50, centerY: 50 }, { role: 'AXTextArea', title: '', x: 300, y: 0, width: 100, height: 100, centerX: 350, centerY: 50 }];
  assert.equal(ds.pickElement(areas, unnamed).centerX, 50);
  assert.equal(ds.pickElement(areas.slice(1), unnamed), null, 'an unnamed control must be under the recorded point');
});

// ---- Replay runner (driver mocked) ----

function mockDriver({ missing = [] } = {}) {
  const calls = [];
  return {
    calls,
    async activate(app) { calls.push(['activate', app]); },
    async find(step) {
      calls.push(['find', step.element ? step.element.name : 'point']);
      if (step.element && missing.includes(step.element.name)) return { found: false };
      return { found: true, x: 1, y: 2, how: step.element ? 'accessibility' : 'screen point' };
    },
    async click(x, y) { calls.push(['click', x, y]); },
    async type(text, opts) { calls.push(['type', text, !!(opts && opts.secret)]); },
    async key(k) { calls.push(['key', k]); },
    async scroll(d, a, x, y) { calls.push(['scroll', d, a, x, y]); },
    async wait() {},
  };
}

test('replay brings each app forward, finds by accessibility, fills parameters and types the secret once', async () => {
  const skill = { title: 'Add a customer', steps: [ds.markParameter(typeName, 'customer'), typePassword, clickSave, { action: 'key', app: 'TextEdit', keys: 'cmd+s' }, { action: 'scroll', app: 'TextEdit', direction: 'up', amount: 2, point: { x: 7, y: 8 } }] };
  const plan = ds.planReplay(skill, { platform: 'darwin', params: { customer: 'Grace' } });
  const d = mockDriver();
  const progress = [];
  const asked = [];
  const r = await ds.runReplay(plan, d, { secretFor: (op) => { asked.push(op.index); return 'pw-from-form'; }, onProgress: (p) => progress.push(p.index) });
  assert.equal(r.ok, true, r.error);
  assert.match(r.summary, /all 5 steps/);
  assert.deepEqual(asked, [1]);
  assert.deepEqual(progress, [0, 1, 2, 3, 4]);
  assert.deepEqual(d.calls, [
    ['activate', 'Contacts'], ['find', 'First name'], ['click', 1, 2], ['key', 'cmd+a'], ['type', 'Grace', false],
    ['activate', 'Mail'], ['find', 'Password'], ['click', 1, 2], ['type', 'pw-from-form', true],
    ['activate', 'TextEdit'], ['find', 'Save'], ['click', 1, 2],
    ['key', 'cmd+s'],
    ['scroll', 'up', 2, 7, 8],
  ]);
});

test('replay stops at the first step it cannot find, says which, and runs nothing after it', async () => {
  const plan = ds.planReplay({ title: 'Two', steps: [clickSave, { ...clickSave, element: { role: 'AXButton', name: 'Publish' } }, { action: 'key', app: 'TextEdit', keys: 'return' }] }, { platform: 'darwin' });
  const d = mockDriver({ missing: ['Publish'] });
  const r = await ds.runReplay(plan, d);
  assert.equal(r.ok, false);
  assert.equal(r.failedAtStep, 1);
  assert.match(r.error, /^Stopped at step 2 of 3: could not find button "Publish" in TextEdit\. Nothing after this step ran\./);
  assert.ok(!d.calls.some((c) => c[0] === 'key'), 'the key step never ran');
});

test('a secret nobody gave stops the replay; one the user typed themselves continues', async () => {
  const plan = ds.planReplay({ title: 'Sign in', steps: [typePassword, clickSave] }, { platform: 'darwin' });
  const none = await ds.runReplay(plan, mockDriver(), { secretFor: () => null });
  assert.equal(none.ok, false);
  assert.match(none.error, /secret for this field was not given/);
  const d = mockDriver();
  const byUser = await ds.runReplay(plan, d, { secretFor: () => ({ typedByUser: true }) });
  assert.equal(byUser.ok, true);
  assert.ok(!d.calls.some((c) => c[0] === 'type'), 'Akron typed nothing for the secret');
  assert.equal(byUser.results[0].how, 'typed by you');
});

test('a stop request ends the replay before the next step', async () => {
  const ac = new AbortController();
  const plan = ds.planReplay({ title: 'x', steps: [clickSave, clickSave] }, { platform: 'darwin' });
  const d = mockDriver();
  d.click = async () => { ac.abort(); };
  const r = await ds.runReplay(plan, d, { signal: ac.signal });
  assert.equal(r.ok, false);
  assert.equal(r.stopped, true);
  assert.match(r.error, /before step 2 of 2/);
});

test('replayByName: unknown names list what is saved; parameters are asked for before anything runs', async () => {
  const dir = freshDir();
  ds.saveDesktopSkill({ title: 'Add a customer', steps: [ds.markParameter(typeName, 'customer')] }, { dir });
  const d = mockDriver();
  const unknown = await tools46j.replayByName({ name: 'nope' }, { dir, platform: 'darwin', driver: d });
  assert.match(unknown.error, /No desktop workflow called "nope"\. Saved workflows: add-a-customer\./);
  const noParams = await tools46j.replayByName({ name: 'add-a-customer' }, { dir, platform: 'darwin', driver: d });
  assert.deepEqual(noParams.missingParams, ['customer']);
  assert.equal(d.calls.length, 0, 'nothing touched before the parameters are known');
  const linux = await tools46j.replayByName({ name: 'add-a-customer' }, { dir, platform: 'linux', driver: d });
  assert.equal(linux.error, ds.MAC_ONLY);
  const ok = await tools46j.replayByName({ name: 'add-a-customer', params: { customer: 'Ada' } }, { dir, platform: 'darwin', driver: d });
  assert.equal(ok.ok, true);
});

test('the agent tool tells the model to ask for missing parameters, and a secret step asks the user to type it', async () => {
  const dir = freshDir();
  ds.saveDesktopSkill({ title: 'Login', steps: [ds.markParameter(typeName, 'user'), typePassword] }, { dir });
  const res = await tools46j.execute({ name: 'login' }, {}, { dir, platform: 'darwin', driver: mockDriver() });
  assert.equal(res.isError, true);
  assert.match(res.content, /Fill in \{\{user\}\}.*Ask the user for it, then call mcp__computer__replay_desktop_skill again/);
  const questions = [];
  const d = mockDriver();
  const ok = await tools46j.execute({ name: 'login', params: { user: 'ada' } }, { askUser: async (q) => { questions.push(q); return 'Secret step: Continue'; } }, { dir, platform: 'darwin', driver: d });
  assert.match(String(ok), /Replayed all 2 steps/);
  assert.match(questions[0].questions[0].question, /type it yourself/);
  assert.ok(!d.calls.some((c) => c[0] === 'type' && c[2] === true), 'no secret typed by Akron');
  const stop = await tools46j.askUserToTypeSecret(async () => 'Secret step: Stop')({ index: 0, step: { app: 'Mail' } });
  assert.equal(stop, null);
  assert.equal(await tools46j.askUserToTypeSecret(null)({ index: 0, step: {} }), null);
});

// ---- Recorder (System Events, Electron and the shortcuts mocked) ----

function mockElectron() {
  const registered = new Map();
  return {
    registered,
    beeps: 0,
    shell: { beep() { this._n = (this._n || 0) + 1; } },
    screen: { getCursorScreenPoint: () => ({ x: 320, y: 240 }) },
    globalShortcut: {
      register(acc, fn) { if (acc === rec.SHORTCUTS.scrollUp) return false; registered.set(acc, fn); return true; },
      unregister(acc) { registered.delete(acc); },
    },
  };
}

test('recording is Mac only, registers its shortcuts and says which are taken', () => {
  const linux = rec.createRecorder({ platform: 'linux', electron: mockElectron(), computer: {} });
  const r = linux.start();
  assert.equal(r.ok, false);
  assert.equal(r.error, ds.MAC_ONLY);
  const el = mockElectron();
  const states = [];
  const mac = rec.createRecorder({ platform: 'darwin', electron: el, computer: {}, onChange: (s) => states.push(s) });
  const started = mac.start();
  assert.equal(started.ok, true);
  assert.equal(started.state.recording, true);
  assert.ok(el.registered.has(rec.SHORTCUTS.click) && el.registered.has(rec.SHORTCUTS.type) && el.registered.has(rec.SHORTCUTS.stop));
  assert.deepEqual(started.state.shortcuts.failed, [rec.SHORTCUTS.scrollUp]);
  assert.match(started.state.message, /taken by another app/);
  mac.stop();
  assert.equal(el.registered.size, 0, 'every shortcut is released on stop');
  assert.equal(states[states.length - 1].recording, false);
});

test('a click capture reads the element under the pointer; Akron in front and no focused field are refused', async () => {
  const el = mockElectron();
  let front = 'com.apple.TextEdit';
  const scripts = [];
  const answers = {
    point: { app: 'TextEdit', window: 'Untitled', element: { role: 'AXButton', title: 'Save', path: [{ role: 'AXGroup', index: 0 }] } },
    focused: { app: 'Mail', window: 'Sign in', element: { role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Password', secure: true }, value: null },
  };
  const computer = {
    async jxa(src) { scripts.push(src); return JSON.stringify(/MODE = "focused"/.test(src) ? answers.focused : answers.point); },
    async frontmostBundleId() { return front; },
  };
  const r = rec.createRecorder({ platform: 'darwin', electron: el, computer });
  assert.equal((await r.capture('click')).ok, false, 'not recording yet');
  r.start();
  const c = await r.capture('click');
  assert.equal(c.ok, true);
  assert.deepEqual(c.step.point, { x: 320, y: 240 });
  assert.equal(c.step.element.name, 'Save');
  assert.match(scripts[0], /let tx = 320; let ty = 240;/);
  const t = await r.capture('type');
  assert.equal(t.step.text, ds.SECRET_MARK);
  const sc = await r.capture('scrollDown');
  assert.equal(sc.step.action, 'scroll');
  assert.equal(sc.step.direction, 'down');
  front = 'com.akronbot.app';
  const self = await r.capture('click');
  assert.equal(self.ok, false);
  assert.match(self.error, /Akron itself is in front/);
  front = 'com.apple.Mail';
  answers.focused = { app: 'Mail', window: '', element: null };
  assert.match((await r.capture('type')).error, /No text field has the keyboard focus/);
  // Manual steps belong to the last captured app; clicks and typing only come from the app.
  const k = r.addManual({ action: 'key', keys: 'cmd+s' });
  assert.equal(k.ok, true);
  assert.equal(k.step.app, 'TextEdit');
  assert.equal(r.addManual({ action: 'click' }).ok, false);
  assert.equal(r.status().steps.length, 4);
  r.removeLast();
  assert.equal(r.status().steps.length, 3);
  r.stop();
  assert.equal(r.status().steps.length, 3, 'a stopped recording keeps its steps for review');
  assert.equal(r.clear().ok, true);
  assert.equal(r.status().steps.length, 0);
});

test('a capture without Accessibility permission says where to turn it on', async () => {
  const r = rec.createRecorder({ platform: 'darwin', electron: mockElectron(), computer: { async jxa() { throw new Error('osascript is not allowed assistive access (-1719)'); } } });
  r.start();
  const c = await r.capture('click');
  assert.equal(c.ok, false);
  assert.match(c.error, /Privacy & Security › Accessibility/);
  r.stop();
});

test('a typed-text capture of a one-line field replaces it on replay; a text area does not', () => {
  const field = rec.stepFromCapture({ app: 'Contacts', element: { role: 'AXTextField', title: 'First name', frame: { x: 10, y: 20, width: 100, height: 20 } }, value: 'Ada' }, { action: 'type' });
  assert.equal(field.text, 'Ada');
  assert.equal(field.replace, true);
  assert.deepEqual(field.point, { x: 60, y: 30 });
  const area = rec.stepFromCapture({ app: 'Notes', element: { role: 'AXTextArea', description: 'Body' }, value: 'hello' }, { action: 'type' });
  assert.equal(area.replace, undefined);
  assert.equal(area.element.name, 'Body');
});

test('the Mac driver finds controls through axFind first, falls back to the point, and types secrets key by key', async () => {
  const calls = [];
  const computer = {
    async axFind(q) { calls.push(['axFind', q.app, q.query, q.role]); return [{ role: 'AXButton', title: 'Save', centerX: 40, centerY: 50, x: 30, y: 40, width: 20, height: 20 }]; },
    async click(x, y) { calls.push(['click', x, y]); },
    async type(text, platform, opts) { calls.push(['type', text, opts]); },
    async key(k) { calls.push(['key', k]); },
    async scroll(d, a, o) { calls.push(['scroll', d, a, o]); },
    async activateApp(a) { calls.push(['activate', a]); },
  };
  const d = rec.createMacDriver(computer);
  assert.deepEqual(await d.find(ds.normalizeStep(clickSave)), { found: true, x: 40, y: 50, how: 'accessibility' });
  assert.deepEqual(calls[0], ['axFind', 'TextEdit', 'Save', 'AXButton']);
  assert.deepEqual(await d.find(ds.normalizeStep({ ...clickSave, element: { role: 'AXButton', name: 'Gone' } })), { found: false });
  assert.deepEqual(await d.find(ds.normalizeStep({ action: 'click', point: { x: 3, y: 4 } })), { found: true, x: 3, y: 4, how: 'screen point' });
  await d.type('pw', { secret: true });
  await d.type('hello', {});
  assert.deepEqual(calls.filter((c) => c[0] === 'type').map((c) => c[2]), [{ viaClipboard: false }, {}]);
});

// ---- Wiring: the agent tool is a Computer Use tool behind Akron's permission prompt ----

test('the replay tool needs full control and is blocked when the user does not allow it', async () => {
  const { computerTierFor } = require('../electron/bridge-approval');
  assert.equal(computerTierFor('mcp__computer__replay_desktop_skill', {}).tier, 'full_control');
  assert.equal(computerTierFor('computer_desktop_record', {}).tier, 'access');
  const { runTool, executorsByTool, toolDefinitions } = require('../electron/tools.js');
  assert.equal(executorsByTool.mcp__computer__replay_desktop_skill, 'computer_replay_desktop_skill');
  assert.ok(toolDefinitions.some((t) => (t.name || (t.function && t.function.name)) === 'mcp__computer__replay_desktop_skill'));
  const asked = [];
  const res = await runTool('mcp__computer__replay_desktop_skill', { name: 'add-a-customer' }, { approveTool: async (n) => { asked.push(n); return false; } });
  assert.deepEqual(asked, ['mcp__computer__replay_desktop_skill']);
  assert.equal(res.denied, true);
});
