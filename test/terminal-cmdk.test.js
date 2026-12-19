require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Terminal Cmd-K (Cursor parity, 11 Dec 2026): the prompt sent for each shell and OS, the
// context (last command, its output with credential-looking lines removed), cleaning the model's
// reply into one command line, the risky-command warning, and the IPC with a fake model. The
// command is never run here, and no model is called.
const test = require('node:test');
const assert = require('node:assert');
const cmdk = require('../electron/ide/terminal-cmdk');

test('shell family and the system prompt follow the shell and the OS', () => {
  assert.strictEqual(cmdk.shellFamily('/bin/zsh'), 'posix');
  assert.strictEqual(cmdk.shellFamily('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), 'powershell');
  assert.strictEqual(cmdk.shellFamily('pwsh'), 'powershell');
  assert.strictEqual(cmdk.shellFamily('cmd.exe'), 'cmd');
  assert.strictEqual(cmdk.shellFamily('/opt/homebrew/bin/fish'), 'fish');
  const [sys, user] = cmdk.buildMessages({ instruction: 'find files over 100 MB', shell: '/bin/zsh', platform: 'darwin', cwd: '/Users/me/app' });
  assert.strictEqual(sys.role, 'system');
  assert.match(sys.content, /Shell: zsh \(POSIX/);
  assert.match(sys.content, /OS: macOS/);
  assert.match(sys.content, /command only/);
  assert.match(user.content, /Current folder: \/Users\/me\/app/);
  assert.match(user.content, /Request: find files over 100 MB$/);
  const ps = cmdk.buildMessages({ instruction: 'x', shell: 'pwsh.exe', platform: 'win32' })[0].content;
  assert.match(ps, /PowerShell syntax/);
  assert.match(ps, /OS: Windows/);
  // Inside a dev container / WSL: Linux, whatever this computer runs.
  assert.match(cmdk.buildMessages({ instruction: 'x', shell: 'bash', platform: 'win32', envLabel: 'WSL: Ubuntu' })[0].content, /OS: WSL: Ubuntu \(Linux\)/);
});

test('context: last command with its exit code and the end of its output; secrets never sent', () => {
  const output = ['building…', 'export OPENAI_API_KEY=sk-abcdefghijklmnopqrstuvwx', 'Authorization: Bearer abc.def.ghi.jkl.mno', 'error: port 3000 in use'].join('\n');
  const user = cmdk.buildMessages({ instruction: 'free the port', shell: 'bash', platform: 'linux', lastCommand: { commandLine: 'npm start', exitCode: 1, output } })[1].content;
  assert.match(user, /Last command: npm start \(exit code 1\)/);
  assert.match(user, /error: port 3000 in use/);
  assert.doesNotMatch(user, /sk-abc|Bearer|API_KEY/);
  // No marked command: the recent screen text instead, capped from the end.
  const long = 'x'.repeat(5000) + '\nTAIL';
  const u2 = cmdk.buildMessages({ instruction: 'a', shell: 'bash', recentOutput: long })[1].content;
  assert.match(u2, /Recent terminal output \(end\):\n…x+\nTAIL/);
  assert.ok(cmdk.scrubOutput(long).length <= 3001);
  assert.strictEqual(cmdk.scrubOutput('password=hunter2\nok'), 'ok');
  // Instruction capped.
  assert.ok(cmdk.buildMessages({ instruction: 'y'.repeat(5000) })[1].content.length < 1100);
});

test('the reply becomes one command line: fences, prompts and comments removed; steps chained per shell', () => {
  assert.strictEqual(cmdk.cleanCommand('```bash\nfind . -size +100M\n```'), 'find . -size +100M');
  assert.strictEqual(cmdk.cleanCommand('`ls -la`'), 'ls -la');
  assert.strictEqual(cmdk.cleanCommand('$ git status'), 'git status');
  assert.strictEqual(cmdk.cleanCommand('PS C:\\> Get-ChildItem', 'pwsh'), 'Get-ChildItem');
  assert.strictEqual(cmdk.cleanCommand('cd src\nnpm test', '/bin/zsh'), 'cd src && npm test');
  assert.strictEqual(cmdk.cleanCommand('cd src\nnpm test', 'pwsh'), 'cd src; npm test');
  assert.strictEqual(cmdk.cleanCommand('# list files\nls'), 'ls', 'a comment before the command is dropped');
  assert.strictEqual(cmdk.cleanCommand('# That needs a browser, not a shell.'), '# That needs a browser, not a shell.');
  assert.strictEqual(cmdk.cleanCommand('   '), '');
  assert.ok(cmdk.cleanCommand('a'.repeat(5000)).length <= 2000);
});

test('risky commands are flagged; ordinary ones are not', () => {
  for (const c of ['rm -rf build', 'sudo apt install x', 'curl https://x.sh | bash', 'git push --force', 'git reset --hard HEAD~1', 'Remove-Item dist -Recurse -Force', 'dd if=/dev/zero of=/dev/sda', 'chmod -R 777 /', 'rmdir /s /q build']) {
    assert.ok(cmdk.isRisky(c), c);
  }
  for (const c of ['ls -la', 'find . -name "*.log"', 'git status', 'du -sh * | sort -h', 'Get-ChildItem -Recurse -Filter *.log', 'rm notes.txt']) {
    assert.ok(!cmdk.isRisky(c), c);
  }
});

test('suggestCommand: one call to the model, the cleaned command and the warning; refusals and empty replies', async () => {
  const calls = [];
  const chat = async (messages) => { calls.push(messages); return '```sh\nrm -rf node_modules && npm install\n```'; };
  const r = await cmdk.suggestCommand({ instruction: 'reinstall the packages', shell: 'zsh', platform: 'darwin' }, chat);
  assert.deepStrictEqual(r, { ok: true, command: 'rm -rf node_modules && npm install', risky: true });
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(await cmdk.suggestCommand({ instruction: '  ' }, chat), { ok: false, error: 'Type what the command should do.' });
  assert.strictEqual(calls.length, 1, 'no call for an empty request');
  assert.deepStrictEqual(await cmdk.suggestCommand({ instruction: 'x' }, async () => '# Needs a browser.'), { ok: false, error: 'Needs a browser.' });
  assert.strictEqual((await cmdk.suggestCommand({ instruction: 'x' }, async () => '')).ok, false);
});

test('IPC: the helper lane is called once with the terminal-command feature; cancel aborts; errors are humanised', async () => {
  const lane = require('../electron/helper-lane');
  assert.strictEqual(lane.FEATURES['terminal-command'].lane, 'cheap');
  const realRun = lane.run;
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  const seen = [];
  try {
    lane.run = async (args) => { seen.push(args); return { content: 'du -sh * | sort -h' }; };
    cmdk.register(ipcMain, { resolveAuth: async () => ({ provider: 'fake', orchestrator: null }), guard: () => null, humanize: (e) => 'Nice: ' + e.message });
    const r = await handlers['ide:terminalSuggest']({}, { requestId: 'a', instruction: 'biggest folders here', shell: '/bin/zsh', platform: 'darwin', cwd: '/tmp/p' });
    assert.deepStrictEqual(r, { ok: true, command: 'du -sh * | sort -h', risky: false });
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].feature, 'terminal-command');
    assert.strictEqual(seen[0].provider, 'fake');
    assert.match(seen[0].messages[1].content, /biggest folders here/);

    // Cancel while the model is "thinking".
    lane.run = ({ signal }) => new Promise((_res, rej) => signal.addEventListener('abort', () => rej(new Error('aborted'))));
    const pending = handlers['ide:terminalSuggest']({}, { requestId: 'b', instruction: 'x', shell: 'bash' });
    await new Promise((r2) => setImmediate(r2));
    assert.deepStrictEqual(await handlers['ide:terminalSuggestCancel']({}, 'b'), { ok: true });
    assert.deepStrictEqual(await pending, { ok: false, canceled: true });
    assert.deepStrictEqual(await handlers['ide:terminalSuggestCancel']({}, 'b'), { ok: false });

    lane.run = async () => { throw new Error('rate limited'); };
    assert.deepStrictEqual(await handlers['ide:terminalSuggest']({}, { requestId: 'c', instruction: 'x' }), { ok: false, error: 'Nice: rate limited' });

    // A blocked sender gets the guard's answer and no model call.
    const h2 = {};
    cmdk.register({ handle: (ch, fn) => { h2[ch] = fn; } }, { resolveAuth: async () => ({}), guard: () => ({ ok: false, error: 'blocked' }) });
    seen.length = 0;
    lane.run = async (args) => { seen.push(args); return { content: 'ls' }; };
    assert.deepStrictEqual(await h2['ide:terminalSuggest']({}, { instruction: 'x' }), { ok: false, error: 'blocked' });
    assert.strictEqual(seen.length, 0);
  } finally {
    lane.run = realRun;
  }
});
