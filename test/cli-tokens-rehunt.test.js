'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fit = require('../electron/cli-argv-fit');
const { buildCliInvocation } = require('../electron/cli-runner');
const { estimateTokens, weightedLength } = require('../electron/token-estimate');
const { sanitizeHistory } = require('../electron/llm-helpers');

const P = { model: '' };
const KINDS = ['claude', 'codex', 'grok', 'kimi', 'copilot', 'cursor', 'opencode', 'zcode', 'gemini', 'antigravity'];

function safe(kind, prompt) {
  const args = buildCliInvocation(kind, P, prompt, '', { cwd: '/tmp/x', bin: kind === 'antigravity' ? 'agy' : '' });
  const r = fit.fitCliArgs({ kind, bin: '/usr/bin/' + kind, args, platform: 'linux', dir: require('os').tmpdir() + '/akron-rehunt' });
  return { r, args };
}

for (const kind of KINDS) {
  test(`dash-leading prompt is never a bare option: ${kind}`, () => {
    const { r } = safe(kind, '-h me');
    const a = r.args;
    const dd = a.indexOf('--');
    const onLine = a.findIndex((x, i) => x === '-h me' || (typeof x === 'string' && x.startsWith('-h me')));
    if (onLine >= 0) assert.ok(dd >= 0 && dd < onLine, 'on the command line only after `--`');
    else assert.ok(r.stdin === '-h me' || r.files.length > 0 || a.includes('--prompt-file'), 'moved to stdin or a file');
    r.cleanup();
  });
}

test('grok and claude: `--help` as the whole prompt is not read as an option', () => {
  for (const kind of ['grok', 'claude', 'kimi']) {
    const { r } = safe(kind, '--help');
    assert.ok(!r.args.includes('--help'), kind);
    r.cleanup();
  }
});

test('codex dash prompt goes to stdin as "-"', () => {
  const { r } = safe('codex', '-h me');
  assert.equal(r.stdin, '-h me');
  assert.equal(r.args[r.args.length - 1], '-');
});

test('normal prompts are unchanged by the fit', () => {
  for (const kind of KINDS) {
    const args = buildCliInvocation(kind, P, 'fix the bug', '', { cwd: '/tmp/x' });
    const r = fit.fitCliArgs({ kind, bin: '/usr/bin/' + kind, args, platform: 'linux' });
    assert.deepEqual(r.args, args, kind);
    assert.equal(r.stdin, '');
  }
});

test('estimateTokens: English stays near the old chars/3.8, CJK is about one token per character', () => {
  const en = 'The quick brown fox jumps over the lazy dog. '.repeat(100);
  const old = Math.ceil(en.length / 3.8);
  assert.ok(Math.abs(estimateTokens(en) - old) / old < 0.05);
  const zh = '你好世界这是一个测试'.repeat(100);
  assert.ok(Math.abs(estimateTokens(zh) - zh.length) <= 2);
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('😀'), 1, 'a surrogate pair is one code point');
  assert.ok(weightedLength(zh) > zh.length * 3);
});

test('shared estimators agree for CJK', () => {
  const zh = '日本語のテキスト'.repeat(200);
  const msgs = [{ role: 'user', content: zh }];
  const ue = require('../electron/usage-estimator');
  const tr = require('../electron/task-router');
  const tb = require('../electron/token-budget');
  assert.ok(ue.estimatePromptTokens(msgs) >= zh.length * 0.95);
  assert.ok(tr.estimateConversationTokens(msgs) >= zh.length * 0.95);
  assert.ok(tb.estimateTokens(zh) >= zh.length * 0.95);
});

test('sanitizeHistory keeps a repeated "continue"', () => {
  const out = sanitizeHistory([
    { role: 'system', content: 's' },
    { role: 'user', content: 'continue' },
    { role: 'user', content: 'continue' },
  ]);
  assert.equal(out.filter((m) => m.content === 'continue').length, 2);
  const m = { role: 'user', content: 'x' };
  const same = sanitizeHistory([{ role: 'system', content: 's' }, m, m]);
  assert.equal(same.filter((x) => x.content === 'x').length, 1, 'the same message object is deduped');
  const inj = sanitizeHistory([{ role: 'system', content: 's' }, { role: 'user', content: 'y' }, { role: 'user', content: 'y', injected: true }]);
  assert.equal(inj.filter((x) => x.content === 'y').length, 1);
});

test('sanitizeHistory compacts a CJK chat at the token budget', () => {
  const turn = (r, c) => ({ role: r, content: c });
  const zh = '好'.repeat(20000); // ~20k tokens each
  const hist = [turn('system', 's'), turn('user', 'first'), turn('assistant', zh), turn('user', zh), turn('assistant', zh), turn('user', zh), turn('assistant', 'ok'), turn('user', 'last')];
  const out = sanitizeHistory(hist, { allowTruncate: false });
  assert.ok(out.length < hist.length, 'older turns dropped');
  const en = 'a'.repeat(20000);
  const eh = [turn('system', 's'), turn('user', 'first'), turn('assistant', en), turn('user', en), turn('assistant', 'ok'), turn('user', 'last')];
  assert.equal(sanitizeHistory(eh).length, eh.length, 'English of the same char count fits');
});
