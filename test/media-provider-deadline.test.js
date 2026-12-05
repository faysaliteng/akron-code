'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 15 (images and video), found 2 Dec 2026 on the installed 1.7.35: GenerateImage
// was abandoned after 300 s with "The operation timed out." because one image API
// (NVIDIA flux) never answered, so the providers after it were never tried; a 402
// from another came back as raw JPEG bytes; and when every provider failed, the
// offline drawing was reported as "Generated 1 image".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mg = require('../electron/media-gen');

test('a provider that never answers is given up on, so the next one is tried', async () => {
  const t0 = Date.now();
  await assert.rejects(mg.withDeadline(new Promise(() => {}), 50, 'black-forest-labs/flux.1-schnell'), (e) => e.deadline === true && /flux\.1-schnell did not answer within 0 s/.test(e.message));
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await mg.withDeadline(Promise.resolve('ok'), 50, 'x'), 'ok');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.equal((src.match(/await withDeadline\(try(?:Remote(?:Image|Video)Generate)\(/g) || []).length, 4, 'generate, edit, video keyframe, video');
});

test('an error body that is an image becomes a plain reason', async () => {
  const jpeg = 'ÿØÿà\u0000\u0010JFIF\u0000\u0001��';
  const msg = await mg.extractApiErrorMessage({ status: 402, statusText: '', text: async () => jpeg }, 'Pollinations (flux)');
  assert.equal(msg, 'Pollinations (flux) HTTP 402: payment required (no credit on this account)');
  const j = await mg.extractApiErrorMessage({ status: 404, text: async () => JSON.stringify({ error: { message: 'No model found for "x"' } }) }, 'openrouter-images (x)');
  assert.equal(j, 'openrouter-images (x) HTTP 404: No model found for "x"');
});

test('when every provider fails, nothing is saved and each reason is given', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.match(src, /if \(!remoteBuf && failures\.length && format !== 'svg' && !args\.forceOffline && !args\.allowPlaceholder\) \{/);
  assert.match(src, /No image provider could make this image: \$\{failures\.join\('; '\)\}\. Nothing was saved\./);

  assert.match(src, /No image provider could make this image \(\$\{failures\.join\('; '\)\}\)\. Drew a simple offline placeholder with \$\{usedModel\} instead — this is not a generated image/);
  assert.match(src, /providerFailures: failures\.slice\(0, 12\)/);
});

test('a hung or model-less provider is skipped next time, and Claude Code waits for slow tools', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.match(src, /if \(\(err && err\.deadline\) \|\| \/HTTP 404\\b\|HTTP 400\\b\[\^\]\*invalid model\|No model found\|model not found\/i\.test\(m\)\) require\('\.\/media-verify'\)\.noteVerdict\(cand\.model, \{ status: 'unavailable'/);
  const mv = require('../electron/media-verify');
  mv.noteVerdict('black-forest-labs/flux.1-schnell', { status: 'unavailable', detail: 'did not answer within 90 s' });
  assert.equal(mv.knownBad('black-forest-labs/flux.1-schnell', 'k').status, 'unavailable');
  const cli = require('../electron/cli-runner');
  const env = cli.buildCliRuntimeEnv ? cli.buildCliRuntimeEnv('claude', 'claude', {}) : null;
  if (env) assert.equal(env.MCP_TOOL_TIMEOUT, '600000');
  else assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8'), /env\.MCP_TOOL_TIMEOUT = String\(10 \* 60 \* 1000\)/);
});
