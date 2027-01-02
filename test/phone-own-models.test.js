'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Remote, 1 Jan 2027 (first walk of the phone against the Rust version): a computer whose AI is a model of its own (Ollama,
// LM Studio) or a service with a key showed "No signed-in model matches" on the phone, and the model that answers was not in
// the list; `/model <name>` did not find such a model either. Only signed-in subscriptions were looked at.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'phoneModels.js')).href);
const src = (...p) => fs.readFileSync(path.join(__dirname, '..', 'src', ...p), 'utf8');

const row = (model, prov, more = {}) => ({ key: `${prov}|${model}`, preset: { baseURL: 'http://localhost:11434/v1' }, model, label: model, prov, local: true, ...more });

test('the models of this computer and of services with a key are offered; a preset that is not set up is not', async () => {
  const { ownModels } = await load();
  const rows = [row('qwen3:8b', 'Ollama · installed'), row('deepseek-chat', 'DeepSeek · custom'), row('llama', 'LM Studio', { local: undefined }), row('', 'Ollama · installed'), null];
  assert.deepEqual(ownModels(rows).map((m) => [m.id, m.provider]), [['qwen3:8b', 'Ollama · installed'], ['deepseek-chat', 'DeepSeek · custom']]);
  assert.equal(ownModels(rows)[0].row, rows[0], 'the row the picker would choose');
  assert.deepEqual(ownModels(undefined), []);
});

test('a router with thousands of models does not fill the phone: 40 of each service', async () => {
  const { ownModels } = await load();
  const rows = [...Array.from({ length: 3000 }, (_, i) => row(`m${i}`, 'Router · live')), row('qwen3:8b', 'Ollama · installed')];
  const got = ownModels(rows); assert.equal(got.length, 41); assert.equal(got[40].id, 'qwen3:8b');
});

test('the phone\'s list: signed-in models, then the own ones, each name once; the model in use is always there', async () => {
  const { phoneModelList } = await load();
  const signedIn = [{ id: 'sonnet', label: 'Sonnet', provider: 'Signed in' }]; const own = [{ id: 'qwen3:8b', label: 'qwen3:8b', provider: 'Ollama · installed', row: {} }, { id: 'sonnet', label: 'sonnet', provider: 'Router', row: {} }];
  const brand = (m) => `brand ${m.id}`;
  assert.deepEqual(phoneModelList(signedIn, own, brand), [signedIn[0], { id: 'qwen3:8b', label: 'qwen3:8b', provider: 'Ollama · installed', brand: 'brand qwen3:8b' }], 'no row, no address and no key goes to the phone');
  const { withCurrent } = await load();
  assert.deepEqual(withCurrent([signedIn[0]], { model: 'made-up-1', brand: 'b' }), [{ id: 'made-up-1', label: 'made-up-1', provider: 'In use now', brand: 'b' }, signedIn[0]]);
  assert.deepEqual(withCurrent([signedIn[0]], { model: 'sonnet' }), [signedIn[0]]);
  assert.deepEqual(withCurrent([signedIn[0]], { model: '' }), [signedIn[0]]);
  assert.deepEqual(withCurrent([signedIn[0]], undefined), [signedIn[0]]);
});

test('the phone waits for the picker\'s rows, and not for ever when no message box is there', async () => {
  const { askOwnModels } = await load();
  const win = new EventTarget(); win.addEventListener('akron:list-models', (e) => setTimeout(() => e.detail.done([{ id: 'a' }]), 20));
  assert.deepEqual(await askOwnModels(win, 1000), [{ id: 'a' }]);
  const t = Date.now(); assert.deepEqual(await askOwnModels(new EventTarget(), 60), []); assert.ok(Date.now() - t < 1000);
});

test('choosing by name: the whole name first, then its start or end, then all words in it', async () => {
  const { matchModel } = await load(); const list = [{ id: 'qwen3-coder:30b' }, { id: 'claude-opus-5-5' }, { id: 'qwen3:8b' }, { id: 'opus' }, { id: 'auto:fast' }];
  const f = (q) => (matchModel(list, q) || {}).id;
  assert.equal(f('qwen3:8b'), 'qwen3:8b'); assert.equal(f('QWEN3:8B'), 'qwen3:8b'); assert.equal(f('opus'), 'opus'); assert.equal(f('opus 5.5'), 'claude-opus-5-5');
  assert.equal(f('claude opus'), 'claude-opus-5-5'); assert.equal(f('auto:fast'), 'auto:fast'); assert.equal(f('gpt'), undefined); assert.equal(f(''), undefined); assert.equal(f(null), undefined);
});

test('the window: a name that no signed-in service knows is looked for among the own models, and the phone gets both', () => {
  const ib = src('components', 'chat', 'InputBarView.jsx');
  assert.match(ib, /let hit = matchModel\(cands, q\); if \(!hit\) hit = matchModel\(await ownRows\(\), q\);/);
  assert.match(ib, /if \(hit\.row\) pickModel\(hit\.row\.preset, hit\.row\.model\); else pickOauthAccount\(/);
  assert.match(ib, /addEventListener\('akron:list-models', onList\)[\s\S]{0,400}removeEventListener\('akron:list-models', onList\)/);
  const app = src('App.jsx');
  assert.match(app, /const own = await askOwnModels\(\);/); assert.match(app, /withCurrent\(models, /);
});
