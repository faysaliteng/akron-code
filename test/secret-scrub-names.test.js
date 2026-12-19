require('./helpers/seal-home');
// 1.8.0 privacy test round (docs/test-rounds/privacy-org-1.8.0.md): secrets written as NAME=value survived the
// scrubber whenever the name was the end of a longer one (GITHUB_TOKEN=, DATABASE_PASSWORD=, OPENAI_API_KEY=
// with a value of no known vendor shape, x-api-key:, X-Goog-Api-Key:), camelCase (privateKey, secretKey),
// a --token flag, an "Authorization: Token …" header, or the very start of the text. They reached the debug
// log, the diagnostics bundle and the Report a Problem upload. Values are built from pieces (no real key).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-scrub-names-'));
process.env.AUTOBOT_HOME = HOME;

const { scrubSecrets } = require('../electron/secret-scrub');
const dl = require('../electron/debug-logger');

const V = {
  envPw: ['DATABASE_', 'PASSWORD='].join(''), envPwV: 'super' + 'secret1x',
  envTok: ['GITHUB_', 'TOKEN='].join(''), envTokV: 'abcdEFGH' + '1234ijkl',
  envKey: ['export OPENAI_', 'API_KEY='].join(''), envKeyV: 'plainOPENAI' + '98765',
  flag: '--' + 'token ', flagV: 'flagTOKEN' + '99887766',
  flagEq: '--' + 'password=', flagEqV: 'flagPW' + '55443322',
  hdr: 'x-api' + '-key: ', hdrV: 'hdrKEY' + 'value12345',
  goog: 'X-Goog-Api' + '-Key: ', googV: 'googKEY' + 'value12345',
  auth: 'Authorization: ' + 'Token ', authV: 'tokSCHEME' + '99887766',
  priv: '"private' + 'Key":"', privV: 'privKEY' + 'value1234',
  start: 'pass' + 'word=', startV: 'Correct' + 'Horse99',
};
const pairs = Object.keys(V).filter((k) => !k.endsWith('V')).map((k) => [V[k], V[k + 'V']]);

test('NAME=value secrets with a prefixed, camelCase, flag or header name are scrubbed', () => {
  for (const [name, value] of pairs) {
    for (const text of [`${name}${value}`, `failed: ${name}${value} (exit 1)`, `cmd=${name}${value}`]) {
      const out = scrubSecrets(text);
      assert.ok(!out.includes(value), `survived: ${JSON.stringify(text)} -> ${out}`);
      assert.strictEqual(scrubSecrets(out), out, 'idempotent');
    }
  }
});

test('ordinary text and token counts are left alone', () => {
  for (const plain of [
    'Token refreshed for the task_management module at 12:30; see https://akroncode.dev/docs',
    '{"total_tokens":12345678,"input_tokens":99999999}',
    'monkey=bananas12345',
    'the keyboard shortcut is Cmd+K',
  ]) assert.strictEqual(scrubSecrets(plain), plain);
});

test('no quadratic backtracking on long identifier chains', () => {
  const t0 = Date.now();
  scrubSecrets('a_b-c_d_e_f_g_h_i_j_'.repeat(5000));
  scrubSecrets('x_token_'.repeat(20000));
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
});

test('the debug log and a saved diagnostics bundle hold none of them', async () => {
  dl.setBaseDir(HOME);
  for (const [name, value] of pairs) {
    dl.record('error', 'tools', 'bash-failed', `stderr: ${name}${value}`);
    dl.record('warn', 'tools', 'bash-failed', { output: `${name}${value}` });
  }
  const log = fs.readFileSync(dl.logFilePath(), 'utf8');
  const res = await dl.sendReportNow({ summary: pairs.map(([n, v]) => n + v).join(' '), upload: false });
  const bundle = fs.readFileSync(res.savedPath, 'utf8');
  for (const [, value] of pairs) {
    assert.ok(!log.includes(value), 'debug.jsonl: ' + value.slice(0, 5));
    assert.ok(!bundle.includes(value), 'bundle: ' + value.slice(0, 5));
    assert.ok(!JSON.stringify(res.report).includes(value), 'problem report: ' + value.slice(0, 5));
  }
});
