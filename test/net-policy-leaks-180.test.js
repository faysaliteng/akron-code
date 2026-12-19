require('./helpers/seal-home');
// 1.8.0 privacy test round (docs/test-rounds/privacy-org-1.8.0.md), Network & Privacy against a local fake
// server: two requests still went out with their switch off.
//  1. Remote sign-in: turning Remote Control off sent POST /api/app/remote/off although "Remote sign-in
//     requests" (or Local-only) was off.
//  2. Refresh model lists: openrouter.ai was fetched on a provider sign-in, Sync CLIs or auto-heal; only the
//     start-up and 30-minute timers checked the switch.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('remote sign-in sends nothing on stop while its switch is off', async () => {
  const calls = [];
  let allowed = false;
  const timers = { setTimeout: () => 0, clearTimeout: () => {} };
  const mk = () => require('../electron/remote-signin').createRemoteSignin({
    call: async (m, p) => { calls.push(`${m} ${p}`); return { requests: [] }; },
    readPairing: () => null, ask: async () => false, timers, netAllowed: () => allowed,
  });
  const rs = mk();
  rs.start();
  await new Promise((r) => setTimeout(r, 10));
  rs.stop();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepStrictEqual(calls, [], 'no request at all with the switch off, stop included');
  // With the switch on, stop still tells the site (unchanged behaviour).
  allowed = true;
  const rs2 = mk();
  rs2.start();
  await new Promise((r) => setTimeout(r, 10));
  rs2.stop();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(calls.includes('POST /api/app/remote/off'), calls.join(', '));
});

test('the openrouter.ai model metadata fetch itself checks the modelCatalog switch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-oauth-models.js'), 'utf8');
  const fn = src.slice(src.indexOf('async function warmOpenRouterContextMetadata'), src.indexOf("fetch('https://openrouter.ai/api/v1/models'"));
  assert.ok(fn.length > 0 && fn.length < 6000, 'function found before its fetch');
  assert.match(fn, /require\('\.\.\/net-policy'\)\.allowed\('modelCatalog'\)\) return 0;/, 'gate inside the function, before the fetch');
});
