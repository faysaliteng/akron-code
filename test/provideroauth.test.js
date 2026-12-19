'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Official CLI Auth Wrapper + Encrypted API-Key Account Store tests.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRATCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-po-'));
process.env.AUTOBOT_HOME = SCRATCH_HOME;
const REAL_INDEX = path.join(os.homedir(), '.autobot', 'provider-oauth.json');
const realIndexBefore = fs.existsSync(REAL_INDEX) ? fs.readFileSync(REAL_INDEX) : null;

const po = require('../electron/provider-oauth');
const secretstore = require('../electron/secretstore');
const I = po._internal;

let pass = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { console.log('  ✗ ' + name + (detail !== undefined ? '  → ' + JSON.stringify(detail) : '')); process.exitCode = 1; }
};
const eq = (name, actual, expected) => ok(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });

(async () => {
  console.log('\nprovider registry (official CLI + optional encrypted API key)');
  {
    eq('nine first-party providers are catalogued', po.providerIds(), ['claude', 'chatgpt', 'antigravity', 'grok', 'kimi', 'zai', 'copilot', 'cursor', 'opencode']);
    for (const id of po.providerIds()) {
      const p = po.provider(id);
      eq(id + ' kind matches', p.kind, id === 'zai' ? 'coding-plan' : 'cli');
      eq(id + ' transport matches', p.transport, id === 'zai' ? 'zai' : 'cli');
      ok(id + ' exposes cliId and bin', Boolean(p.cliId && p.bin));
      ok(id + ' exposes authLoginArgs/authStatusArgs', Array.isArray(p.authLoginArgs) && Array.isArray(p.authStatusArgs));
      ok(id + ' exposes at least one model', Array.isArray(p.models) && p.models.length > 0);
      ok(id + ' does NOT ship extracted vendor clientId or PKCE endpoints', !p.clientId && !p.clientSecret && !p.authorizeUrl && !p.tokenUrl);
      // Cursor has no key path at all (official CLI only), so no base URL either.
      ok(id + ' bearerBaseURL is HTTPS', p.allowBearer === false ? !p.bearerBaseURL : /^https:\/\//.test(p.bearerBaseURL || ''));
    }
    eq('codex alias resolves to chatgpt', po.provider('codex').id, 'chatgpt');
    eq('gemini alias resolves to antigravity', po.provider('gemini').id, 'antigravity');
    eq('xai alias resolves to grok', po.provider('xai').id, 'grok');
    eq('anthropic alias resolves to claude', po.provider('anthropic').id, 'claude');
    eq('moonshot alias resolves to kimi', po.provider('moonshot').id, 'kimi');
    eq('glm alias resolves to zai', po.provider('glm').id, 'zai');
    eq('github-copilot alias resolves to copilot', po.provider('github-copilot').id, 'copilot');
    eq('github alias resolves to copilot', po.provider('github').id, 'copilot');
    eq('unknown provider is null', po.provider('nope'), null);
  }

  console.log('\naccount persistence, encrypted API key storage & active switching');
  {
    const rec = po.addAccount('claude', { account: 'user@example.com', plan: 'max', label: 'Claude · max (user@example.com)' });
    eq('addAccount returns slugged prefixed id', rec.id, 'claude:user_example.com');
    eq('addAccount marks active automatically', po.activeAccount('claude'), 'user_example.com');
    eq('getAccount finds added record', po.getAccount('claude').account, 'user_example.com');

    const apiRec = await po.addBearer('grok:work', 'xai-secret-key-999');
    eq('addBearer stores api-key source', apiRec.source, 'api-key');
    ok('provider-oauth.json never contains plaintext API key',
      !fs.readFileSync(path.join(SCRATCH_HOME, 'provider-oauth.json'), 'utf8').includes('xai-secret-key-999'));
    eq('verifyAccount confirms encrypted key exists', await po.verifyAccount('grok', 'work'), true);

    const resolvedApi = await po.resolve('grok:work');
    eq('resolve on api-key record returns official grok transport', resolvedApi.transport, 'grok');
    eq('resolve on api-key record decrypts apiKey', resolvedApi.apiKey, 'xai-secret-key-999');
    eq('resolve on api-key record sets cliMode false', resolvedApi.cliMode, false);

    const resolvedCli = await po.resolve('claude:user_example.com');
    eq('resolve on CLI record sets transport cli', resolvedCli.transport, 'cli');
    eq('resolve on CLI record sets cliMode true', resolvedCli.cliMode, true);
    eq('resolve on CLI record never scrapes accessToken', resolvedCli.accessToken, '');

    eq('removeAccount removes grok:work', po.removeAccount('grok', 'work'), true);
    eq('removeAccount deletes encrypted key from secretstore', secretstore.get(I.slotKey('grok', 'work')), null);
  }

  console.log('\ncorrupt index quarantine & legacy mirror purge');
  {
    const idxFile = path.join(SCRATCH_HOME, 'provider-oauth.json');
    fs.writeFileSync(idxFile, '{corrupt json', 'utf8');
    const db = I.readDb();
    eq('corrupt index yields empty blank state cleanly', db, { accounts: [], active: {}, signedOut: {} });
    ok('corrupt index was quarantined aside',
      fs.readdirSync(SCRATCH_HOME).some((n) => n.startsWith('provider-oauth.json.corrupt-')));

    const legacyDir = path.join(SCRATCH_HOME, ['oauth', 'mirror'].join('-'));
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, 'tok.json'), '{}', 'utf8');
    I.purgeLegacyTokenMirror();
    eq('legacy mirror directory purged from disk', fs.existsSync(legacyDir), false);
  }

  console.log('\nofficial CLI auth probe & sync');
  {
    const fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-cli-bin-'));
    const fakeClaude = path.join(fakeBinDir, 'claude');
    fs.writeFileSync(fakeClaude, '#!/bin/sh\necho \'{"loggedIn":true,"email":"max@example.com","subscriptionType":"max"}\'\n', { mode: 0o755 });

    const probe = await po.probeCliAuthStatus('claude', {
      resolveBin: async () => fakeClaude,
    });
    eq('probeCliAuthStatus parses claude JSON status', probe.loggedIn, true);
    eq('probeCliAuthStatus captures email', probe.account, 'max@example.com');
    eq('probeCliAuthStatus captures plan', probe.plan, 'max');

    const syncRes = await po.syncCliAccounts('claude', {
      resolveBin: async () => fakeClaude,
    });
    eq('syncCliAccounts imports detected CLI account', syncRes.imported, ['claude:max_example.com']);

    const failProbe = await po.probeCliAuthStatus('claude', {
      resolveBin: async () => '',
    });
    eq('missing binary degrades cleanly to loggedIn false', failProbe.loggedIn, false);

    // Clear prior claude accounts before authorize() so active becomes fresh_example.com
    po.removeAccount('claude', 'user_example.com');
    po.removeAccount('claude', 'max_example.com');
    // Test authorize() running mock CLI script emitting login URL + exit 0
    const loginCli = path.join(fakeBinDir, 'claude-login');
    fs.writeFileSync(loginCli, [
      '#!/bin/sh',
      'if [ "$1" = "auth" ] && [ "$2" = "login" ]; then',
      '  echo "Open https://claude.ai/login?code=abc"',
      '  exit 0',
      'fi',
      'echo \'{"loggedIn":true,"email":"fresh@example.com","subscriptionType":"pro"}\'',
      '',
    ].join('\n'), { mode: 0o755 });
    let openedUrl = '';
    const authRes = await po.authorize('claude', {
      resolveBin: async () => loginCli,
      openExternal: (u) => { openedUrl = u; },
    });
    eq('authorize forwards printed HTTPS login URL', openedUrl, 'https://claude.ai/login?code=abc');
    eq('authorize imports logged-in account after exit 0', authRes.account, 'fresh_example.com');
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
  }

  console.log('\nsign-out sticks: auto-heal never re-adopts a signed-out CLI account');
  {
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-home-'));
    const tokenRel = '.gemini/antigravity-cli/antigravity-oauth-token';
    const tokenFile = path.join(fakeHome, tokenRel);
    const writeToken = () => { fs.mkdirSync(path.dirname(tokenFile), { recursive: true }); fs.writeFileSync(tokenFile, 'x'); };
    const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-agy-'));
    const agy = path.join(binDir, 'agy');
    fs.writeFileSync(agy, `#!/bin/sh\nif [ -f "${tokenFile}" ]; then echo "gemini-4-carbon-high"; exit 0; fi\necho "Please sign in"; exit 1\n`, { mode: 0o755 });
    const o = { resolveBin: async () => agy, force: true };
    writeToken();
    const first = await po.syncCliAccounts('antigravity', o);
    eq('signed-in agy is adopted', first.imported, ['antigravity:agy']);
    const calls = [];
    const fakeExec = async (bin, args) => { calls.push([path.basename(bin), ...args]); return { ok: calls.length === 1, stdout: '', stderr: '' }; };
    const out = await po.signOutAccount('antigravity', 'agy', { ...o, home: fakeHome, execCli: fakeExec });
    ok('agy has no logout command, so its token file is deleted', out.cleared.includes(tokenRel) && !fs.existsSync(tokenFile), out);
    if (process.platform === 'darwin') {
      ok('agy keychain login (gemini/antigravity) is deleted too', calls.some((c) => c.join(' ') === 'security delete-generic-password -s gemini -a antigravity') && out.cleared.includes('keychain:gemini/antigravity'), calls);
    }
    ok('sign-out removes the account row', !po.listAccounts().some((a) => a.provider === 'antigravity'));
    ok('provider is marked signed out', I.isSignedOut('antigravity'));
    writeToken(); // a CLI whose logout failed is still signed in
    const healed = await po.syncCliAccounts('antigravity', o);
    eq('auto-heal does not bring the account back', healed.imported, []);
    ok('still no antigravity row after auto-heal', !po.listAccounts().some((a) => a.provider === 'antigravity'));
    const imp = await po.importLocal('antigravity', { resolveBin: async () => agy });
    eq('an explicit import adopts it again', imp.imported, ['antigravity:agy']);
    ok('explicit import clears the signed-out mark', !I.isSignedOut('antigravity'));
    po.removeAccount('antigravity', 'agy');
    fs.rmSync(binDir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }

  console.log('\nevery CLI provider: sign-out clears its saved login, and each can sign in again');
  {
    for (const id of po.providerIds()) {
      const p = po.provider(id);
      ok(id + ' has a sign-in command', Array.isArray(p.authLoginArgs) && p.authLoginArgs.length > 0);
      // OpenCode: signing out stops Akron using it; the provider keys are OpenCode's own (item 64).
      ok(id + ' can sign out (a logout command or a known credential store)', (Array.isArray(p.authLogoutArgs) && p.authLogoutArgs.length > 0) || Boolean(p.credentialStore) || id === 'zai' || (id === 'opencode' && p.keepsOwnCredentials === true));
    }
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'autobot-cred-'));
    const put = (rel, body = 'x') => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
    const codex = put('.codex/auth.json');
    const grok = put('.grok/auth.json');
    const kimi = put('.kimi-code/credentials/kimi.json');
    const cfg = put('.copilot/config.json', JSON.stringify({ firstLaunchAt: 1, copilot_tokens: { a: 1 }, last_logged_in_user: 'u' }));
    const noExec = async () => ({ ok: false, stdout: '', stderr: '' });
    const r1 = await I.clearCredentialStore(po.provider('chatgpt'), { home, execCli: noExec });
    ok('codex auth.json removed on sign-out', !fs.existsSync(codex) && r1.includes('.codex/auth.json'), r1);
    await I.clearCredentialStore(po.provider('grok'), { home, execCli: noExec });
    ok('grok auth.json removed on sign-out', !fs.existsSync(grok));
    await I.clearCredentialStore(po.provider('kimi'), { home, execCli: noExec });
    ok('kimi credentials folder removed on sign-out', !fs.existsSync(kimi));
    await I.clearCredentialStore(po.provider('copilot'), { home, execCli: noExec });
    eq('copilot plain-text token keys dropped, other settings kept', JSON.parse(fs.readFileSync(cfg, 'utf8')), { firstLaunchAt: 1 });
    if (process.platform === 'darwin') {
      const seen = [];
      // Hunt 53 item 4: only the CLI's EXACT service names are deleted. Another app's Copilot sign-in
      // (VS Code's "github.copilot-chat") and an item whose ACCOUNT merely says copilot are spared.
      const dump = 'keychain: "x"\nclass: "genp"\n    "acct"<blob>="u"\n    "svce"<blob>="copilot-cli"\nkeychain: "x"\nclass: "genp"\n    "svce"<blob>="other-app"\n'
        + 'keychain: "x"\nclass: "genp"\n    "acct"<blob>="vscode"\n    "svce"<blob>="github.copilot-chat"\n'
        + 'keychain: "x"\nclass: "genp"\n    "acct"<blob>="copilot-user"\n    "svce"<blob>="some-other-tool"\n';
      const ex = async (bin, args) => { seen.push(args.join(' ')); return args[0] === 'dump-keychain' ? { ok: true, stdout: dump } : { ok: seen.filter((s) => s.startsWith('delete')).length === 1, stdout: '' }; };
      const r = await I.clearCredentialStore(po.provider('copilot'), { home, execCli: ex });
      ok('copilot keychain items are found by exact service name and deleted', seen.includes('delete-generic-password -s copilot-cli -a u') && r.includes('keychain:copilot-cli/u'), seen);
      ok('unrelated keychain items are left alone', !seen.some((s) => /other-app/.test(s)));
      ok('another app\'s Copilot item (service github.copilot-chat) is spared', !seen.some((s) => /github\.copilot-chat/.test(s)), seen);
      ok('an item whose account is "copilot-user" under another service is spared', !seen.some((s) => /copilot-user|some-other-tool/.test(s)), seen);
      ok('no substring match is used for the keychain any more', !po.provider('copilot').credentialStore.keychainMatch && Array.isArray(po.provider('copilot').credentialStore.keychainServices));
      const cs = [];
      await I.clearCredentialStore(po.provider('cursor'), { home, execCli: async (b, a) => { cs.push(a.join(' ')); return { ok: false }; } });
      ok('cursor access + refresh tokens are cleared from the keychain', cs.includes('delete-generic-password -s cursor-access-token') && cs.includes('delete-generic-password -s cursor-refresh-token'), cs);
      const cl = [];
      await I.clearCredentialStore(po.provider('claude'), { home, execCli: async (b, a) => { cl.push(a.join(' ')); return { ok: false }; } });
      ok('claude code credentials are cleared from the keychain', cl.includes('delete-generic-password -s Claude Code-credentials'), cl);
    }
    eq('without an injected home, tests never touch real credentials', await I.clearCredentialStore(po.provider('chatgpt'), {}), []);
    fs.rmSync(home, { recursive: true, force: true });
  }

  console.log('\nno provider is ever resolved by extracting a subscription token (compliance guard)');
  {
    const cli = (provider) => ({ provider, transport: 'cli', cliMode: true, baseURL: '', apiKey: '', accessToken: '' });
    // Every subscription CLI login must pass the guard as a CLI resolution.
    for (const id of po.providerIds()) {
      ok(id + ' subscription login resolves to its official CLI', I.assertCliForSubscription({ source: 'cli' }, cli(id)) !== null);
    }
    // A user-supplied API key may use the bearer API.
    eq('api-key account keeps its bearer API',
      I.assertCliForSubscription({ source: 'api-key' }, { provider: 'claude', transport: 'anthropic', cliMode: false, baseURL: 'https://api.anthropic.com', apiKey: 'sk-ant-xxx', accessToken: '' }).transport,
      'anthropic');
    // The z.ai coding-plan key (bearer with a user key, no account record) is allowed.
    ok('zai coding-plan key is allowed', I.assertCliForSubscription(null, { provider: 'zai', transport: 'zai', cliMode: false, baseURL: 'https://api.z.ai/api/coding/paas/v4', apiKey: 'zk', accessToken: '' }).provider === 'zai');
    // Extraction signatures throw: an OAuth login with a populated accessToken,
    // and an OAuth login pointed at the provider API with no user key.
    let threwToken = false;
    try { I.assertCliForSubscription({ source: 'cli' }, { provider: 'antigravity', transport: 'google', cliMode: false, baseURL: 'https://generativelanguage.googleapis.com/v1beta', apiKey: '', accessToken: 'ya29.oauth-token' }); }
    catch (_) { threwToken = true; }
    ok('a subscription login carrying an OAuth accessToken is refused', threwToken);
    let threwBearer = false;
    try { I.assertCliForSubscription({ source: 'cli' }, { provider: 'claude', transport: 'anthropic', cliMode: false, baseURL: 'https://api.anthropic.com', apiKey: '', accessToken: '' }); }
    catch (_) { threwBearer = true; }
    ok('a subscription login sent to the provider API with no user key is refused', threwBearer);
  }

  console.log('\nGoogle AI Studio / Vertex API key is a compliant Gemini route (real model ids + GEMINI_API_KEY)');
  {
    const secretstore = require('../electron/secretstore');
    const rec = await po.addBearer('antigravity', 'AIza-test-studio-key');
    eq('a pasted Google key is stored as an API-key account', rec.source, 'api-key');
    eq('the key is mirrored to GEMINI_API_KEY for the orchestrator/image paths', secretstore.get('GEMINI_API_KEY'), 'AIza-test-studio-key');
    const r = await po.resolve('antigravity:api-key');
    eq('the API-key account uses the official Gemini API transport', r.transport, 'google');
    ok('it targets the real Gemini endpoint', /generativelanguage\.googleapis\.com/.test(r.baseURL), r.baseURL);
    const ids = (r.models || []).map((m) => m.id);
    ok('it serves real Gemini model ids (gemini-2.5-flash)', ids.includes('gemini-2.5-flash'), ids);
    ok('it does NOT serve the Antigravity CLI product slugs', !ids.some((x) => /^gemini-4-/.test(x)), ids);
    ok('the compliance guard passes it (user-supplied key)', I.assertCliForSubscription({ source: 'api-key' }, r) === r);
    await po.signOutAccount('antigravity', 'api-key', { home: fs.mkdtempSync(path.join(os.tmpdir(), 'agk-')) });
    ok('signing out of the API-key account clears GEMINI_API_KEY', !secretstore.get('GEMINI_API_KEY'));
  }

  // Ensure user's real index untouched
  if (realIndexBefore === null) {
    // OK
  } else {
    eq('real ~/.autobot/provider-oauth.json untouched by tests', Buffer.compare(fs.readFileSync(REAL_INDEX), realIndexBefore), 0);
  }
  try { fs.rmSync(SCRATCH_HOME, { recursive: true, force: true }); } catch (_) {}

  console.log('\n=== RESULT: ' + pass + ' passed, ' + (process.exitCode ? 'FAILURES' : '0 failed') + ' ===');
})().catch((e) => { console.error('SUITE CRASHED', e); process.exit(1); });
