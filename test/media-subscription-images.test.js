'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 2026: "Image can be done using Claude or Grok … and also GPT models."
// Media Studio makes images through the subscriptions first: the Grok CLI's Imagine
// (image_gen) and the Codex CLI's image generation on ChatGPT plans, before any API key.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-subimg-home-'));
const mg = require('../electron/media-gen');
const PNG = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'assets', 'apple-touch-icon.png'));

test('signed-in Grok and ChatGPT accounts become image providers; signed-out ones do not', () => {
  const oauth = {
    listAccounts: () => [
      { provider: 'grok', account: 'grok-cli', needsSignIn: false },
      { provider: 'chatgpt', account: 'team', needsSignIn: true },
      { provider: 'claude', account: 'me', needsSignIn: false },
    ],
    activeAccount: (p) => ({ grok: 'grok-cli', chatgpt: 'team' })[p] || '',
  };
  const c = mg.subscriptionImageCandidates({ oauth });
  assert.deepEqual(c.map((x) => [x.backend, x.oauthProvider, x.tool]), [['grok-cli-image', 'grok:grok-cli', 'image_gen']]);
  assert.equal(c[0].subscription, true);
});

test('the CLI is asked to use its own image tool and save image.png; the file is read back', async () => {
  let seen = null;
  const buf = await mg.trySubscriptionImage({ backend: 'grok-cli-image', model: 'grok-imagine', tool: 'image_gen', oauthProvider: 'grok:grok-cli' }, { prompt: 'a corner shop at dawn', aspect_ratio: '3:2', style: 'flat' }, {
    runCliTurn: async (o) => { seen = o; fs.writeFileSync(path.join(o.cwd, 'image.png'), PNG); return {}; },
  });
  assert.ok(buf.equals(PNG));
  assert.equal(seen.provider.oauthProvider, 'grok:grok-cli');
  assert.match(seen.messages[0].content, /^Use your image_gen tool to make exactly one image and save it in this folder as image\.png\./);
  assert.match(seen.messages[0].content, /Do not draw it with code or a script/);
  assert.match(seen.messages[0].content, /Image: a corner shop at dawn\nStyle: flat\nAspect ratio: 3:2/);
  assert.equal(fs.existsSync(seen.cwd), false, 'the scratch folder is removed');
  await assert.rejects(
    mg.trySubscriptionImage({ model: 'gpt-image (ChatGPT subscription)', tool: 'image generation', oauthProvider: 'chatgpt:x' }, { prompt: 'x' }, { runCliTurn: async (o) => { o.onDelta('NO_IMAGE_TOOL', false); return {}; } }),
    /this CLI has no image tool on this plan/,
  );
});

test('GenerateImage tries the subscription first and names it as the maker', async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-subimg-out-')), 'shop.png');
  const r = await mg.generateImage({ prompt: 'a corner shop at dawn', output_path: out }, {
    subscriptionCandidates: [{ backend: 'grok-cli-image', model: 'grok-imagine (Grok subscription)', tool: 'image_gen', oauthProvider: 'grok:grok-cli', subscription: true }],
    trySubscriptionImage: async () => PNG,
  });
  assert.equal(r.model, 'grok-imagine (Grok subscription)');
  assert.equal(r.backend, 'grok-cli-image');
  assert.ok(fs.existsSync(out));
  assert.match(r.summary, /^Generated 1 image .* using grok-imagine \(Grok subscription\)/);
});

test('EditImage makes a real edit through the subscription (Grok image_edit) on a copy of the picture', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-subedit-'));
  const src = path.join(dir, 'shop.png'); fs.writeFileSync(src, PNG);
  let seen = null;
  const r = await mg.editImage({ input_path: src, operation: 'ai_edit', instruction: 'add a red awning over the door', output_path: path.join(dir, 'shop-awning.png') }, {
    subscriptionCandidates: [{ backend: 'grok-cli-image', model: 'grok-imagine (Grok subscription)', tool: 'image_gen', editTool: 'image_edit', oauthProvider: 'grok:grok-cli', subscription: true }],
    trySubscriptionImage: async (cand, o) => { seen = { cand, o }; return PNG; },
  });
  assert.equal(seen.o.inputImagePath, src);
  assert.equal(seen.o.prompt, 'add a red awning over the door');
  assert.ok(fs.existsSync(path.join(dir, 'shop-awning.png')));
  assert.match(JSON.stringify(r), /grok-imagine \(Grok subscription\)/);
  // The prompt a CLI gets for an edit, and the input copy it works on.
  let ask = '';
  await mg.trySubscriptionImage({ model: 'grok-imagine', tool: 'image_gen', editTool: 'image_edit', oauthProvider: 'grok:x' }, { prompt: 'add a red awning', inputImagePath: src }, {
    runCliTurn: async (o) => { ask = o.messages[0].content; assert.ok(fs.existsSync(path.join(o.cwd, 'input.png'))); fs.writeFileSync(path.join(o.cwd, 'image.png'), PNG); return {}; },
  });
  assert.match(ask, /^Use your image_edit tool on input\.png to make this change, keeping everything else as it is, and save the result in this folder as image\.png\./);
  assert.match(ask, /Change: add a red awning/);
});

test('a failed AI edit is never replaced by a box drawn on the picture', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.match(src, /if \(!aiEditedOk && editFailures\.length && !args\.allowPlaceholder\) \{/);
  assert.match(src, /No provider could edit this image: \$\{editFailures\.join\('; '\)\}\. Nothing was saved\./);
});
