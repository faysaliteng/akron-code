'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 72 (c)+(e): stable cached prefix on the Anthropic API-key path.
const test = require('node:test');
const assert = require('node:assert/strict');
const ac = require('../electron/anthropic-cache');
const pt = require('../electron/providertransport');

const body = (...a) => pt._internal.toAnthropicBody(...a);
const P = { kind: 'anthropic', model: 'claude-opus-5-5' };
const TOOLS = Array.from({ length: 6 }, (_, i) => ({ type: 'function', function: { name: `T${i}`, description: 'd'.repeat(300), parameters: { type: 'object', properties: {} } } }));
const CORE = 'You are Akron.\n' + 'rule\n'.repeat(400);
const sys = (editor) => `${CORE}\n<editor_context>\nopen file: ${editor}\n</editor_context>\n<long_term_memory>\nhit ${editor}\n</long_term_memory>`;
const FILE = 'const x = 1;\n'.repeat(600);
const withFile = (typed) => `${typed}\n\nAttached files:\n--- FILE: a.js ---\n${FILE}\n--- END FILE: a.js ---`;

function withEnv(env, fn) {
  const old = {};
  for (const k of Object.keys(env)) { old[k] = process.env[k]; if (env[k] == null) delete process.env[k]; else process.env[k] = env[k]; }
  try { return fn(); } finally { for (const k of Object.keys(old)) { if (old[k] == null) delete process.env[k]; else process.env[k] = old[k]; } }
}
const clean = { AKRON_CACHE_TTL: null, AKRON_FROZEN_PREFIX: null };

test('splitVolatileSystem removes the per-turn blocks and keeps their order', () => {
  const sp = ac.splitVolatileSystem(sys('a.js'));
  assert.equal(sp.stable.trim(), CORE.trim());
  assert.equal(sp.volatile.length, 2);
  assert.match(sp.volatile[0], /^<editor_context>/);
  assert.match(sp.volatile[1], /^<long_term_memory>/);
});

test('the system text is byte-identical across turns; per-turn state rides at the end of the user message', () => withEnv(clean, () => {
  const b1 = body(P, [{ role: 'system', content: sys('a.js') }, { role: 'user', content: 'first ' + 'q'.repeat(1200) }], TOOLS, 1000);
  const b2 = body(P, [{ role: 'system', content: sys('b.js') }, { role: 'user', content: 'first ' + 'q'.repeat(1200) }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'second' }], TOOLS, 1000);
  assert.equal(JSON.stringify(b1.system), JSON.stringify(b2.system));
  assert.ok(!JSON.stringify(b1.system).includes('editor_context'));
  const tail = b2.messages[b2.messages.length - 1].content;
  const last = tail[tail.length - 1];
  assert.match(last.text, /^<turn_context>/);
  assert.match(last.text, /open file: b\.js/);
  assert.equal(last.cache_control, undefined, 'the per-turn tail is after the breakpoint');
  // the previous user message carries no old turn context
  assert.ok(!JSON.stringify(b2.messages[0]).includes('turn_context'));
}));

test('auto TTL: 1h at the start of a user turn, 5m inside a tool loop, 1h always before 5m', () => withEnv(clean, () => {
  const msgs = [{ role: 'system', content: sys('a.js') }, { role: 'user', content: 'q'.repeat(1500) }];
  const start = body(P, msgs, TOOLS, 1000);
  assert.deepEqual(start.tools[start.tools.length - 1].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepEqual(start.system[start.system.length - 1].cache_control, { type: 'ephemeral', ttl: '1h' });
  const loop = body(P, [...msgs, { role: 'assistant', content: '', tool_calls: [{ id: 'c1', function: { name: 'T0', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c1', content: 'r'.repeat(200) }], TOOLS, 1000);
  const ttls = [];
  for (const t of loop.tools) if (t.cache_control) ttls.push(t.cache_control.ttl || '5m');
  for (const s of loop.system) if (s.cache_control) ttls.push(s.cache_control.ttl || '5m');
  for (const m of loop.messages) for (const b of m.content) if (b.cache_control) ttls.push(b.cache_control.ttl || '5m');
  assert.equal(ttls[ttls.length - 1], '5m');
  const firstShort = ttls.indexOf('5m');
  assert.ok(ttls.slice(firstShort).every((t) => t === '5m'), `order ${ttls}`);
  assert.ok(ttls.length <= 4);
}));

test('AKRON_CACHE_TTL=5m sends no 1h marker; AKRON_FROZEN_PREFIX=0 restores the old shape', () => {
  const msgs = [{ role: 'system', content: sys('a.js') }, { role: 'user', content: 'q'.repeat(1500) }];
  withEnv({ AKRON_CACHE_TTL: '5m', AKRON_FROZEN_PREFIX: null }, () => {
    assert.ok(!JSON.stringify(body(P, msgs, TOOLS, 1000)).includes('"ttl"'));
  });
  withEnv({ AKRON_CACHE_TTL: null, AKRON_FROZEN_PREFIX: '0' }, () => {
    const b = body(P, msgs, TOOLS, 1000);
    assert.ok(JSON.stringify(b.system).includes('<editor_context>'));
    assert.ok(!JSON.stringify(b).includes('turn_context'));
  });
});

test('an attached file is its own block before the typed words, with its own breakpoint', () => withEnv(clean, () => {
  const b = body(P, [{ role: 'system', content: CORE }, { role: 'user', content: withFile('please review') }], TOOLS, 1000);
  const c = b.messages[0].content;
  assert.match(c[0].text, /^Attached files:\n--- FILE: a\.js ---/);
  assert.deepEqual(c[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.equal(c[1].text, 'please review');
}));

test('the same file attached again is sent once; later copies point back', () => withEnv(clean, () => {
  const b = body(P, [
    { role: 'system', content: CORE },
    { role: 'user', content: withFile('one') },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: withFile('two') },
  ], TOOLS, 1000);
  const all = JSON.stringify(b.messages);
  assert.equal(all.split('const x = 1;').length - 1, 600, 'file body appears once');
  assert.match(all, /same content as the copy of a\.js attached earlier/);
}));

test('ttlMode and frozenPrefixOn read the env', () => {
  assert.equal(ac.ttlMode({}), 'auto');
  assert.equal(ac.ttlMode({ AKRON_CACHE_TTL: '1H' }), '1h');
  assert.equal(ac.ttlMode({ AKRON_CACHE_TTL: 'nonsense' }), 'auto');
  assert.equal(ac.frozenPrefixOn({}), true);
  assert.equal(ac.frozenPrefixOn({ AKRON_FROZEN_PREFIX: '0' }), false);
});

test('offline measure: frozen prefix + auto TTL beats the pre-change shape in every scenario', async () => {
  const m = await import('../evals/real/offline-cost.mjs');
  const res = await m.measureAll();
  const usd = Object.fromEntries(Object.entries(res.cache).map(([k, v]) => [k.split(' ')[0], v.usd]));
  // Pre-change baseline from the same script (recorded in electron/anthropic-cache.js).
  assert.ok(usd.quick < 2.98, `quick ${usd.quick}`);
  assert.ok(usd.pauses < 3.66, `pauses ${usd.pauses}`);
  assert.ok(usd.mixed < 3.28, `mixed ${usd.mixed}`);
  for (const v of Object.values(res.cache)) assert.ok(v.firstOfTurnReadShare > 0.8);
  // (a): every file of the sample diff reaches the helper, on a small model.
  assert.equal(res.helpers.diff.filesWithContent, res.helpers.diff.files);
  for (const c of res.helpers.calls) assert.match(c.model, /haiku/);
  assert.equal(res.sideCalls.documented, res.sideCalls.meteredFeatures);
  assert.equal(res.scriptTool.defaultGuidance, true);
});
