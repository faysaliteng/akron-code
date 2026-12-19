require('./helpers/seal-home');
// Roadmap Phase 9: no secret reaches the debug log, a diagnostics/report bundle, the Report a Problem
// text, or a file an agent could read into its prompt. Known key shapes are fed through each path.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-scrub-'));
process.env.AUTOBOT_HOME = HOME;

const { scrubSecrets, hasSecret } = require('../electron/secret-scrub');
const diagnostics = require('../electron/diagnostics');
const dl = require('../electron/debug-logger');
const report = require('../electron/report-problem');

// Built from pieces: shapes only, no real key, nothing for a secret scanner to flag.
const SHAPES = {
  anthropic: 'sk-' + 'ant-api03-' + 'Ab1'.repeat(14),
  openai: 'sk-' + 'proj-' + 'Cd2'.repeat(14),
  openaiLegacy: 'sk-' + 'Ef3'.repeat(16),
  stripe: 'sk_' + 'live_' + 'Gh4'.repeat(10),
  google: 'AI' + 'za' + 'Ij5'.repeat(12),
  xai: 'xa' + 'i-' + 'Kl6'.repeat(14),
  githubClassic: 'gh' + 'p_' + 'Mn7'.repeat(12),
  githubFine: 'github' + '_pat_' + 'Op8'.repeat(14),
  gitlab: 'glp' + 'at-' + 'Qr9'.repeat(8),
  slack: 'xo' + 'xb-' + '1234567890-' + 'St0'.repeat(6),
  hf: 'hf' + '_' + 'Uv1'.repeat(10),
  groq: 'gs' + 'k_' + 'Wx2'.repeat(10),
  aws: 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP',
  telegram: '123456789:' + 'Yz3'.repeat(12),
  jwt: 'eyJ' + 'hbGciOiJIUzI1NiJ9' + '.' + 'eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0' + '.' + 'sig' + 'Abc4'.repeat(6),
};
const BEARER = 'Bearer ' + 'opaque' + 'Tok5'.repeat(8);
const URLKEY = 'https://generativelanguage.googleapis.com/v1/models?key=' + 'plainValue' + '6'.repeat(12);
const URLCRED = 'https://user:' + 'hunter2pass' + '@example.com/x';
const SECRET_VALUES = [...Object.values(SHAPES), BEARER.split(' ')[1], 'plainValue' + '6'.repeat(12), 'hunter2pass'];
const line = () => `request failed: ${Object.values(SHAPES).join(' ')} Authorization: ${BEARER} url=${URLKEY} via ${URLCRED}`;
const assertClean = (text, where) => { for (const v of SECRET_VALUES) assert.ok(!String(text).includes(v), `${where}: a secret survived (${v.slice(0, 6)}…)`); };

test('every known key shape is scrubbed by the shared scrubber', () => {
  for (const [kind, v] of Object.entries(SHAPES)) {
    assert.ok(hasSecret(`x ${v} y`), `${kind} is recognised`);
    assert.ok(!scrubSecrets(`x ${v} y`).includes(v), `${kind} is removed`);
  }
  assertClean(scrubSecrets(line()), 'scrubSecrets');
  // Ordinary text is left alone.
  const plain = 'Token refreshed for the task_management module at 12:30; see https://akroncode.dev/docs';
  assert.strictEqual(scrubSecrets(plain), plain);
  assert.strictEqual(scrubSecrets(scrubSecrets(line())), scrubSecrets(line()), 'idempotent');
});

test('diagnostics text and bundles are scrubbed', () => {
  assertClean(diagnostics.scrubDiagnosticText(line()), 'scrubDiagnosticText');
  const b = diagnostics.generateDiagnosticBundle({
    summary: line(),
    recentErrors: [line(), line()],
    settings: { provider: { baseURL: 'https://api.anthropic.com', apiKey: SHAPES.anthropic }, note: line() },
    providerSummary: { last: line(), token: SHAPES.xai },
  });
  assertClean(JSON.stringify(b), 'generateDiagnosticBundle');
});

test('the debug log file and a saved report bundle hold no secret', async () => {
  dl.setBaseDir(HOME);
  dl.record('error', 'llm', 'provider-error', line());
  dl.record('warn', 'llm', 'provider-error', { message: line(), headers: { authorization: BEARER, 'x-api-key': SHAPES.anthropic }, provider: { apiKey: SHAPES.openai } });
  const log = fs.readFileSync(dl.logFilePath(), 'utf8');
  assert.ok(log.length > 0);
  assertClean(log, 'debug.jsonl');
  const res = await dl.sendReportNow({ summary: line(), extra: { failing: line() } });
  assert.ok(res.savedPath && fs.existsSync(res.savedPath));
  assertClean(fs.readFileSync(res.savedPath, 'utf8'), 'report bundle');
});

test('Report a Problem text (issue URL) holds no secret', () => {
  assertClean(report.scrub(line()), 'report-problem scrub');
  const url = report.issueUrl({ version: '1.7.85', errors: [report.scrub(line())] });
  assertClean(decodeURIComponent(url), 'issue URL');
});

test('files an agent could read into a prompt hold no stored key', () => {
  const store = require('../electron/store');
  const push = require('../electron/push-channels');
  store.setSettings({ provider: { baseURL: 'https://api.anthropic.com', apiKey: SHAPES.anthropic }, providerKeys: { 'https://api.x.ai/v1': SHAPES.xai } });
  store.setOrchestrator({ providers: [{ id: 'r1', baseURL: 'https://api.groq.com', apiKey: SHAPES.groq }] });
  push.saveConfig({ telegram: { enabled: true, botToken: SHAPES.telegram, chatId: '1' } });
  for (const f of ['settings.json', 'orchestrator.json', 'push-channels.json']) assertClean(fs.readFileSync(path.join(HOME, f), 'utf8'), f);
  // The store's own files are on the list no agent tool or preview may read.
  const sandbox = require('../electron/sandbox');
  for (const f of ['secrets.json', 'master.key', 'phone-link.json']) {
    assert.ok(sandbox.isProtectedCredentialPath(path.join(HOME, f)), `${f} is protected from agent tools`);
  }
});
