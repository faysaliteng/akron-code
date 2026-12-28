'use strict';
// The stops of scripts/tauri/tour.js: [name of the feature as in electron-shim/gaps.js, [[what is checked, how], …]].
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');
const assert = require('assert');
const { sleep } = require('./drive');
const J = JSON.stringify;
const win = process.platform === 'win32'; const mac = process.platform === 'darwin';

module.exports = (x) => {
  const { app, ai, P, at, put, git, call, fine, until, yes, send, answers, loaded, box, show, op, home, relay } = x;
  const p = J(P); void home; const { MCP } = require('./tour');
  const has = (v, t) => assert.ok((typeof v === 'string' ? v : J(v)).includes(t), `no ${t} in ${J(v).slice(0, 400)}`);
  const windows = async () => (await app.windows()).filter((w) => w.visible).length;
  const stops = [];
  const F = (feature, ...checks) => stops.push([feature, checks]);

  F('Chat with every AI (API keys, sign-ins, own servers, free router)',
    ['an AI of one\'s own answers in the chat', () => answers('How many are we?', 'The made-up AI heard')],
    ['what is typed stays as it was typed', async () => {
      const line = 'say "six" --all \'x\' ... teh (c) 1/2 '; await loaded(); await app.page(`(() => { const b = ${box}; b.focus(); b.select(); return true; })()`);
      for (const c of line) await app.page(`__t.type(${box}, ${J(c)})`); await sleep(400); const got = await app.page(`${box}.value`); await app.page(`(() => { const b = ${box}; b.focus(); b.select(); document.execCommand('delete'); return true; })()`); assert.strictEqual(got, line);
    }],
    ['its models are listed, and it is tried', async () => { has(await fine(`A.ollamaModels(${J(ai.url)}, '')`), 'made-up-1'); has(await fine(`A.testProvider({ baseURL: ${J(ai.url)}, apiKey: 'none', model: 'made-up-1' })`), 'made-up AI'); }],
    ['Stop ends an answer in the middle', async () => {
      ai.slow = 400; try { await send('Say it slowly'); await app.until("document.querySelector('[aria-label^=Stop],[title^=Stop]')"); await sleep(600); await app.page("__t.click(document.querySelector('[aria-label^=Stop],[title^=Stop]')); true"); await app.until("!document.querySelector('.inputbar [aria-label^=Stop],.inputbar [title^=Stop]')", { ms: 8000 }); } finally { ai.slow = 0; }
    }],
    ['the free router on this computer answers, and its list of services is there', async () => { const s = await fine('A.freellmStatus()'); assert.ok(s.running, J(s).slice(0, 200)); const c = await fine('A.freellmCatalog({})'); return `${c.totals.totalModels} models`; }],
    ['a key is kept sealed, and opened again', async () => {
      const key = `sk-made-up-${'0'.repeat(20)}`; await fine(`A.setSettings({ providerKeys: { openai: ${J(key)} } })`);
      const r = await app.node("const s = require('app/electron/store.js'); const fs = require('fs'), path = require('path'); const all = []; for (const f of fs.readdirSync(process.env.AUTOBOT_HOME)) { const g = path.join(process.env.AUTOBOT_HOME, f); if (fs.statSync(g).isFile()) all.push(fs.readFileSync(g, 'latin1')); } return { key: (s.getSettings().providerKeys || {}).openai, open: all.some((t) => t.includes('sk-made-up-0000')) };");
      assert.strictEqual(r.key, key); assert.strictEqual(r.open, false, 'the key lies open in a file'); assert.ok(!J(await call('A.getSettings()')).includes(key), 'the page gets the whole key');
    }],
    ['the state of every sign-in is told', async () => { const s = await fine('A.providerStatus()'); return `${s.status.providers.length} services`; }]);

  F('Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …)',
    ['they are listed with their place and version', async () => { const r = await fine('A.runtimes()'); assert.ok(r.runtimes.length > 5); return r.runtimes.map((t) => t.id).join(' '); }],
    ['the state of a sign-in is told', async () => { assert.strictEqual((await fine("A.cliLoginState('claude')")).waiting, false); }],
    ['a program of that kind answers in the chat', async () => {
      const was = await app.page("localStorage.getItem('autobot:provider')"); const as = async (v) => { await app.page(`localStorage.setItem('autobot:provider', ${J(v)}); setTimeout(() => location.reload(), 50); true`); await sleep(1500); await loaded(); };
      await as(J({ oauthProvider: 'opencode', transport: 'opencode', cliId: 'opencode', cliMode: true, model: 'opencode/made-up-free', routingMode: 'direct' })); try { await answers('Who are you?', 'The made-up agent answers'); } finally { await as(was); }
    }]);

  F('Sub-agents, swarm, teammates',
    ['a teammate is made, gets work, and it moves', async () => {
      const t = (await fine("A.teammatesCreate({ name: 'Bob', role: 'tests things' })")).teammate; await fine(`A.teammatesItemAdd(${J(t.id)}, { title: 'count to six' })`);
      const i = (await fine(`A.teammatesItems(${J(t.id)})`)); has(i, 'count to six'); const n = (i.items || i.list)[0].n; await fine(`A.teammatesItemMove(${J(t.id)}, ${n}, 'done')`); has(await fine(`A.teammatesItems(${J(t.id)})`), 'done'); await fine(`A.teammatesRemove(${J(t.id)})`);
    }],
    ['a plan of work is written and ticked off', async () => { const s = await fine(`A.specsCreate(${p}, { title: 'Made up', text: 'x' })`); await fine(`A.specsWrite(${p}, ${J(s.slug)}, 'tasks.md', '- [ ] one\\n- [ ] two\\n')`); await fine(`A.specsSetTask(${p}, ${J(s.slug)}, 0, true)`); has(fs.readFileSync(path.join(s.dir, 'tasks.md'), 'utf8'), '- [x] one'); }],
    ['the rules of the swarm and its pools are read', async () => { has(await fine("A.swarmRules('get')"), 'Swarm'); assert.ok((await call('A.poolsPreset()')).roles.planner); }],
    ['an agent of the chat starts another one', async () => { const n = ai.asked.length; await answers('In this project, let a helper read the file hello.js: DO Task {"description":"count","prompt":"Read hello.js in this project, then tell me how tomatoes grow.","subagent_type":"general-purpose"}', 'The tool said'); const by = ai.asked.slice(n); assert.ok(by.length >= 3, `only ${by.length} questions to the AI`); has(by[by.length - 1].messages, 'six hours of sun'); return `${by.length} questions to the AI`; }]);

  F('SwoopDive with its button, bar and pointer',
    ['it is there, and says what it may and what it still needs', async () => { const s = await fine("A.swoopdive('status')"); assert.ok(s.supported, 'not for this system'); const c = await fine('A.computerUseStatus()'); assert.ok(c.permissions, J(c).slice(0, 200)); return J({ enabled: s.enabled, helper: s.helper, permissions: c.permissions }).slice(0, 200); }],
    ...(show ? [['it sees the screen of this computer', async () => {
      await fine("A.computerUseGrant('full', {})").catch(() => {});
      // Linux: WebKitGTK tells nothing of the app's own page. SwoopDive works in other programs, so one stands in front.
      // macOS: a machine nobody works at has the Finder in front, with no window at all.
      const there = mac && process.env.GITHUB_ACTIONS; if (there) { execFileSync('/usr/bin/open', ['-a', 'TextEdit', at('README.md')]); await sleep(6000); }
      const other = !win && !mac ? require('child_process').spawn('zenity', ['--info', '--title', 'Made up window', '--text', 'Made up words', '--width', '420'], { stdio: 'ignore' }) : null;
      try { if (other) { other.on('error', () => {}); await sleep(3000); } const r = await call("A.swoopdive('see', {})", { ms: 60000 }); assert.ok(r && r.ok === true && r.elements.length, J(r).slice(0, 400)); if (other) has(r, 'Made up'); if (there) { execFileSync('/usr/bin/osascript', ['-e', 'tell application "TextEdit" to quit saving no']); has(r, 'README'); } return `${J(r.app).slice(0, 100)}, ${r.elements.length} things`; } finally { if (other) other.kill(); }
    }]] : []));

  F('Voice: typing, reading aloud, talking',
    ['its models are listed, and sound goes to the back end as sound', async () => { const i = await fine("A.voice('info')"); const r = await call("A.voice('once', { samples: new Float32Array(16000), lang: 'en' })"); assert.ok(r.ok || r.none, `the samples did not arrive: ${J(r)}`); return J(i.models || i).slice(0, 160); }],
    ...(show || process.env.AKRON_HEAR ? [['a spoken sentence becomes text', async () => {
      const wav = path.join(P, 'said.wav'); const words = 'My garden needs six hours of sun.';
      if (mac) execFileSync('say', ['-o', wav, '--data-format=LEI16@16000', '-v', 'Samantha', words]); else if (!win) execFileSync('flite', ['-voice', 'slt', '-t', words, '-o', wav]); else execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); $s.SetOutputToWaveFile('${wav}', $f); $s.Speak('${words}'); $s.Dispose()`]);
      const g = await call("A.voice('get', { id: 'quick' })", { ms: 600000 }); assert.ok(g && g.ok !== false, J(g).slice(0, 300)); const b = fs.readFileSync(wav); const d = b.indexOf('data') + 8; const n = []; for (let i = d; i + 1 < b.length; i += 2) n.push(Math.round(b.readInt16LE(i) / 3.2768) / 10000);
      const r = await call(`A.voice('once', { samples: Float32Array.from(${J(n)}), lang: 'en' })`, { ms: 120000 }); assert.match(String(r.text), /garden needs six hours of sun/i, J(r)); return r.text;
    }], ['Bengali is read by a natural voice, and written in its own letters', async () => {
      const words = 'আমার বাগানে ছয় ঘণ্টা রোদ লাগে। কাজ শেষ হলে আমাকে জানাও।'; for (const id of ['india', 'precise']) { const g = await call(`A.voice('get', { id: ${J(id)} })`, { ms: 900000 }); assert.ok(g && g.ok !== false, `${id}: ${J(g).slice(0, 300)}`); }
      const r = await call(`(async () => {
        const S = AudioBufferSourceNode.prototype; const start = S.start; const got = []; S.start = function (...a) { got.push(this.buffer); if (${show}) return start.apply(this, a); setTimeout(() => this.onended && this.onended(), 50); };
        try {
          await A.voice('use', { lang: 'bn', model: 'precise' }); const said = await A.voice('say', { text: ${J(words)}, lang: '', who: 'bengali' }); await A.voice('over', { who: 'bengali' });
          for (let i = 0; i < 240 && got.length < 2; i++) await new Promise((f) => setTimeout(f, 250)); if (!got.length) return { said, text: '', why: 'no natural voice was heard' };
          const all = []; for (const b of got) { const x = b.getChannelData(0); for (let i = 0; i < Math.floor(x.length * 16000 / b.sampleRate); i++) all.push(x[Math.floor(i * b.sampleRate / 16000)]); for (let i = 0; i < 8000; i++) all.push(0); }
          await A.voice('hush'); const w = await A.voice('once', { samples: Float32Array.from(all), lang: 'bn' }); return { pieces: got.length, seconds: all.length / 16000, text: w.text };
        } finally { S.start = start; await A.voice('use', { lang: '', model: '' }); }
      })()`, { ms: 240000 });
      const flat = (s) => [...String(s || '').normalize('NFC').replace(/[^\p{L}\p{M}]/gu, '')]; const [x, y] = [flat(r.text), flat(words)]; let row = y.map((_, i) => i + 1); row.unshift(0); for (let i = 1; i <= x.length; i++) { const q = [i]; for (let j = 1; j <= y.length; j++) q[j] = Math.min(row[j] + 1, q[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); row = q; }
      assert.ok(row[y.length] <= y.length * 0.2, `${row[y.length]} of ${y.length} letters wrong: ${J(r)}`); return `${r.pieces} pieces, ${r.seconds.toFixed(1)} s, ${row[y.length]} of ${y.length} letters wrong: ${r.text}`;
    }]] : []));

  F('Browser extension in the user\'s Chrome',
    ['the door for it is open, and it says what it may', async () => { const s = await call('A.extBridgeStatus()'); assert.ok(s.running && s.port > 0); return `port ${s.port}, version ${s.extensionVersion}`; }],
    ['it gets the AIs, also the free router on this computer', async () => {
      const s = await call('A.extBridgeStatus()'); const r = await app.node(`return fetch(${J(`http://127.0.0.1:${s.port}/v1/models`)}).then(async (r) => ({ status: r.status, text: (await r.text())}))`);
      assert.strictEqual(r.status, 200, J(r)); const ids = JSON.parse(r.text).data.map((m) => m.id); const own = await call('A.freellmStatus()'); assert.ok(ids.some((m) => !/^akron-/.test(m)), `only ${ids.join(' ')}`); return `${ids.length}: ${ids.slice(0, 12).join(' ')}; the router ${own.url || own.port || ''}`;
    }]);

  F('VS Code extensions (views, icons, themes)',
    ['themes, languages and colours are asked for', async () => { const r = await fine('A.ideExtLoad()'); assert.deepStrictEqual(r.errors, []); }],
    ['the library that colours the code is given out', async () => { const r = await call('A.ideExtOnigWasm().then((r) => (r && (r.byteLength || (r.data && r.data.byteLength) || (r.bytes && r.bytes.length))) || JSON.stringify(r).slice(0, 200))'); assert.ok(r > 100000, String(r)); return `${r} bytes`; }]);

  F('Terminals',
    ['a shell starts, writes, changes its size and ends', async () => {
      const r = await call(`(async () => { let t = ''; const off = A.onIdePtyData((m) => { t += (m && m.data) || ''; }); const s = await A.idePtyCreate({ cwd: ${p}, cols: 80, rows: 24 }); const id = s.id || s.ptyId || (s.session && s.session.id); const wait = (w) => new Promise((ok, no) => { const e = Date.now() + 15000; const i = setInterval(() => { if (t.includes(w)) { clearInterval(i); ok(); } else if (Date.now() > e) { clearInterval(i); no(new Error('no ' + w + ' in ' + t.slice(-200))); } }, 50); });
        await new Promise((r) => setTimeout(r, 1200)); await A.idePtyWrite({ id, data: ${J(win ? 'echo "pty-$(6*7)"\r' : 'echo pty-$((6*7))\r')} }); await wait('pty-42'); await A.idePtyResize({ id, cols: 101, rows: 30 }); ${win ? '' : "await A.idePtyWrite({ id, data: 'stty size\\r' }); await wait('30 101');"}
        const list = await A.idePtyList(); const k = await A.idePtyKill({ id }); if (off) off(); return { list: JSON.stringify(list).length, k }; })()`); assert.ok(r.list > 5, J(r));
    }],
    ['the shells of this computer are listed', async () => { const r = await fine('A.idePtyShells()'); assert.ok(r.shells.length); return r.shells.map((s) => s.id).join(' '); }],
    ['a terminal of the chat runs a command', async () => { const s = await fine(`A.shellStart({ cwd: ${p} })`); const id = s.id || (s.session && s.session.id); has(await fine(`A.shellRun(${J(id)}, 'echo made-up')`), 'made-up'); await call(`A.shellKill(${J(id)})`); }]);

  F('Editor, files, search, language servers',
    ['a file is made, renamed, doubled, read and written', async () => {
      await fine(`A.ideCreateEntry({ path: ${J(at('src', 'new.txt'))}, kind: 'file' })`); await fine(`A.ideRenameEntry({ oldPath: ${J(at('src', 'new.txt'))}, newPath: ${J(at('src', 'named.txt'))} })`); await fine(`A.ideWriteFile({ path: ${J(at('src', 'named.txt'))}, content: 'six\\n' })`);
      const d = await fine(`A.ideDuplicateEntry({ path: ${J(at('src', 'named.txt'))} })`); assert.strictEqual(fs.readFileSync(d.path || d.newPath, 'utf8'), 'six\n'); has(await fine(`A.ideReadFile({ path: ${J(at('src', 'named.txt'))} })`), 'six'); fs.rmSync(d.path || d.newPath);
    }],
    ['a file to be deleted goes to the system\'s bin', async () => { await app.held(); await fine(`A.ideDeleteEntry({ path: ${J(at('src', 'named.txt'))} })`); const h = (await app.held()).filter((o) => /trash/i.test(o.op)); if (fs.existsSync(at('src', 'named.txt'))) assert.ok(h.length, 'the system was not asked'); return h.length ? 'the system was asked' : 'gone'; }],
    ['a word is found and replaced in the project', async () => { const r = await fine(`A.ideSearch({ cwd: ${p}, query: 'marmalade' })`); assert.strictEqual(r.matches.length, 1); const q = await fine(`A.ideReplace({ cwd: ${p}, query: 'marmalade', replacement: 'jam' })`); has(fs.readFileSync(at('src', 'other.js'), 'utf8'), 'jam'); git(['checkout', '--', 'src/other.js']); return `${r.engine}, ${q.replacements} replaced`; }],
    ['a change from outside is told', async () => { await call(`(async () => { const got = []; A.onIdeFsChanged((e) => got.push(JSON.stringify(e))); await A.ideWatchWorkspace({ root: ${p}, cwd: ${p} }); await new Promise((r) => setTimeout(r, 700)); await A.gitRun(${p}, ['status']); window.__told = got; return null; })()`); put('told.txt', 'x'); const r2 = await call(`(async () => { const got = window.__told; for (let i = 0; i < 60 && !got.some((g) => g.includes('told.txt')); i++) await new Promise((r) => setTimeout(r, 100)); await A.ideUnwatchWorkspace({ root: ${p}, cwd: ${p} }); return got; })()`); fs.rmSync(at('told.txt'), { force: true }); has(r2, 'told.txt'); }],
    ['the tests of the project are found and run', async () => { put('six.test.js', "const t = require('node:test'); t('six', () => { if (require('./hello').six() !== 6) throw new Error('no'); });\n"); const d = await fine(`A.ideTestDetect({ cwd: ${p} })`); assert.ok(d.frameworks.length, J(d)); const r = await fine(`A.ideTestRun({ cwd: ${p} })`, { ms: 60000 }); fs.rmSync(at('six.test.js')); return J(r).slice(0, 150); }],
    ['a language server says what it knows', async () => { const r = await fine('A.ideLspServers({})'); return `${r.servers.length} known`; }],
    ['how the windows of the editor lay is kept', async () => { await fine(`A.ideSaveLayout({ root: ${p}, cwd: ${p}, layout: { leftW: 301, leftTab: 'search' } })`); assert.strictEqual((await fine(`A.ideLoadLayout({ root: ${p}, cwd: ${p} })`)).layout.leftW, 301); }]);

  F('Debugger and notebooks',
    ['a program stops at a line, tells a value and goes on', async () => {
      put('stop.js', 'const n = 41;\nconst m = n + 1;\nconsole.log(m);\n');
      const r = await call(`(async () => { const got = []; A.onIdeDebugEvent((e) => got.push(e)); const s = await A.ideDebugStart({ cwd: ${p}, filePath: ${J(at('stop.js'))}, breakpoints: [{ file: ${J(at('stop.js'))}, path: ${J(at('stop.js'))}, line: 3 }] }); if (!s.ok) return s; const id = s.sessionId; const wait = async (f) => { for (let i = 0; i < 150; i++) { if (got.some(f)) return true; await new Promise((r) => setTimeout(r, 100)); } return false; }; const stopped = await wait((e) => /paus|stop/i.test(e.type || e.event || '')); const v = await A.ideDebugCommand({ sessionId: id, action: 'evaluate', expression: 'm' }); const c = await A.ideDebugCommand({ sessionId: id, action: 'continue' }); await wait((e) => /exit|end|term/i.test(e.type || e.event || '')); await A.ideDebugCommand({ sessionId: id, action: 'stop' }).catch(() => {}); return { stopped, v, c, types: got.map((e) => e.type || e.event).join(' ') }; })()`, { ms: 60000 });
      assert.ok(r.stopped, J(r).slice(0, 500)); has(r.v, '42'); return r.types;
    }],
    ['a cell of a notebook runs, and the next one remembers', async () => { await fine(`A.ideNotebookExec({ notebookPath: ${J(at('n.ipynb'))}, cwd: ${p}, kernel: 'javascript', code: 'var q = 6 * 7' })`); has(await fine(`A.ideNotebookExec({ notebookPath: ${J(at('n.ipynb'))}, cwd: ${p}, kernel: 'javascript', code: 'console.log("cell " + q)' })`), 'cell 42'); }],
    ['the debuggers for other languages are listed', async () => { const r = await call(`A.ideDapAdapters({ cwd: ${p} })`); assert.ok((r.adapters || r).length > 2); }]);

  F('Git, pull requests, git accounts',
    ['a change is shown, chosen, saved and sent, and one from elsewhere comes in', async () => {
      const bare = path.join(app.home, 'bare.git'); git(['init', '-q', '--bare', '-b', 'main', bare]); git(['remote', 'add', 'origin', bare]); git(['push', '-qu', 'origin', 'main']);
      put('README.md', '# My project\nmore\n'); const s = await call(`A.ideGitStatus({ cwd: ${p} })`); has(s.unstaged, 'README.md'); has(await call(`A.ideScmDiffPair({ cwd: ${p}, path: 'README.md', mode: 'unstaged' })`), 'more');
      await fine(`A.ideGitStage({ cwd: ${p}, files: ['README.md'] })`); await fine(`A.ideGitCommit({ cwd: ${p}, message: 'more words' })`); await fine(`A.gitPush({ cwd: ${p} })`); has(git(['log', '--oneline', 'main'], bare), 'more words');
      const other = path.join(app.home, 'other'); git(['clone', '-q', bare, other]); fs.writeFileSync(path.join(other, 'far.txt'), 'x'); git(['add', '.'], other); git(['commit', '-qm', 'from far'], other); git(['push', '-q'], other); await fine(`A.gitPull({ cwd: ${p} })`); assert.ok(fs.existsSync(at('far.txt')));
    }],
    ['branches are made, changed and listed', async () => { await fine(`A.ideGitCheckout({ cwd: ${p}, branch: 'side', createNew: true })`); assert.strictEqual((await fine(`A.ideGitBranches({ cwd: ${p} })`)).current, 'side'); await fine(`A.ideGitCheckout({ cwd: ${p}, branch: 'main' })`); }],
    ['/diff shows what changed', async () => { put('hello.js', 'const a = 2;\n'); const r = await fine(`A.gitRun(${p}, ['diff'])`); has(r.stdout, '+const a = 2;'); assert.strictEqual((await call(`A.gitRun(${p}, ['push'])`)).ok, false); git(['checkout', '--', 'hello.js']); }],
    ['a change is thrown away', async () => { put('hello.js', 'const a = 3;\n'); await yes(() => fine(`A.ideGitDiscard({ cwd: ${p}, files: ['hello.js'] })`)); has(fs.readFileSync(at('hello.js'), 'utf8'), 'const a = 1;'); }],
    ['accounts are listed; without one nothing is asked of GitHub', async () => { assert.deepStrictEqual((await fine('A.gitAccounts()')).accounts, []); }]);

  F('Worktrees',
    ['one is made, listed, its work comes back, and it goes', async () => {
      const dir = path.join(app.home, 'tree'); const r = await fine(`A.worktreeAdd(${p}, 'work', ${J(dir)})`); const d = r.path || r.dir || dir; has(await call(`A.worktreeList(${p})`), 'work'); fs.writeFileSync(path.join(d, 'tree.txt'), 'x'); git(['add', '.'], d); git(['commit', '-qm', 'in the tree'], d);
      await fine(`A.worktreeMergePreview(${J(d)})`); await yes(() => fine(`A.worktreeMerge(${J(d)})`)); assert.ok(fs.existsSync(at('tree.txt'))); await yes(() => fine(`A.worktreeSafeRemove(${J(d)}, {})`)); assert.ok(!fs.existsSync(path.join(d, 'tree.txt')));
    }]);

  F('SSH, remote computers, containers, virtual machines',
    ['a computer is kept, chosen, and forgotten', async () => { const s = await fine("A.envSaveSsh({ name: 'made up', host: 'example.invalid', username: 'alice', port: 22 })"); const id = s.state.sshProfiles[0].id; assert.strictEqual((await call('A.envGetState()')).sshProfiles.length, 1); await fine(`A.envDeleteSsh(${J(id)})`); assert.strictEqual((await call('A.envGetState()')).sshProfiles.length, 0); }],
    ['a computer that is not there is said', async () => { const r = await call("A.envTestSsh({ name: 'x', host: '127.0.0.1', port: 1, username: 'alice' })", { ms: 40000 }); assert.strictEqual(r.ok, false); return String(r.error || r.message).slice(0, 120); }],
    ['containers and virtual machines are looked for', async () => { await fine(`A.devcontainerDetect({ cwd: ${p} })`); await fine('A.vmDiscover()'); await fine('A.wslList()'); }]);

  F('Cloud tasks and sync', ['the state is told, without an account', async () => { assert.strictEqual((await fine('A.cloudStatus()')).paired, false); assert.strictEqual((await fine('A.settingsSyncStatus()')).enabled, false); await fine('A.cloudListSendable()'); }]);

  F('MCP servers and connectors',
    ['a server is started, asked, and ended', async () => {
      const file = path.join(app.home, 'mcp-made-up.js'); fs.writeFileSync(file, MCP); const node = await app.node('return process.execPath'); const made = await yes(() => fine(`A.mcpConnect(${J({ id: 'made-up', name: 'made-up', command: node, args: [file] })})`));
      const id = made.serverId; has(await call('A.mcpStatus()'), 'made-up'); has(await call(`A.mcpListTools(${J(id)})`), 'add'); has(await fine(`A.mcpCallTool(${J(id)}, 'add', { a: 20, b: 22 })`), 'sum 42'); has(await call(`A.mcpListResources(${J(id)})`), 'made://up'); has(await call(`A.mcpReadResource(${J(id)}, 'made://up')`), 'a made-up text'); await call(`A.mcpDisconnect(${J(id)})`);
    }]);

  F('Skills, plugins, agents, hooks',
    ['a skill is written, read, switched and deleted', async () => { await fine("A.addSkill('made-up', '---\\nname: made-up\\ndescription: counts\\n---\\nCount to six.')"); has(await call('A.getSkills()'), 'made-up'); has(await call("A.loadSkill('made-up')"), 'Count to six'); await call("A.setSkillEnabled('made-up', false)"); await call("A.deleteSkill('made-up')"); assert.ok(!J(await call('A.getSkills()')).includes('"made-up"')); }],
    ['an agent and a way of writing are kept', async () => { await fine(`A.saveAgentDef({ name: 'counter', description: 'counts', prompt: 'Count.', cwd: ${p} })`); has(await call(`A.listAgentDefs(${p})`), 'counter'); await fine(`A.deleteAgentDef({ name: 'counter', cwd: ${p} })`); await fine(`A.saveOutputStyle({ name: 'short', description: 'short', prompt: 'Be short.', content: 'Be short.', cwd: ${p} })`); has(await call(`A.listOutputStyles(${p})`), 'short'); }],
    ['plugins are listed and searched', async () => { const r = await call('A.listPlugins({})'); assert.ok(J(r).length > 100); await call("A.searchPlugins('github', {})"); }]);

  F('Memory, notebooks, documents, notepads',
    ['a note is remembered and forgotten', async () => { await call("A.addMemory('likes marmalade')"); has(await call('A.getMemory()'), 'marmalade'); await call('A.clearMemory({ manualOnly: true })'); assert.ok(!J(await call('A.getMemory()')).includes('marmalade')); }],
    ['a notepad is made, changed, renamed and removed', async () => { const o = (m) => J({ scope: 'project', cwd: P, ...m }); await fine(`A.notepadsCreate(${o({ name: 'list', content: 'one' })})`); await fine(`A.notepadsSave(${o({ name: 'list', content: 'two' })})`); has(await fine(`A.notepadsRead(${o({ name: 'list' })})`), 'two'); await fine(`A.notepadsRename(${o({ name: 'list', newName: 'plan' })})`); await fine(`A.notepadsRemove(${o({ name: 'plan' })})`); }],
    ['a notebook is kept', async () => { await fine("A.saveNotebook('sums', [{ type: 'code', source: '6*7' }])"); has(await call("A.getNotebook('sums')"), '6*7'); has(await call('A.listNotebooks()'), 'sums'); }],
    ['documents of a page are read and found', async () => {
      const s = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>Made-up docs</title><main><h1>Marmalade</h1><p>Marmalade is made of oranges and sugar, slowly cooked for an hour.</p></main>'); }); await new Promise((r) => s.listen(0, '127.0.0.1', r));
      try { const r = await call(`A.docsAdd({ name: 'jam', url: 'http://127.0.0.1:${s.address().port}/', maxPages: 2 })`); if (r.ok) { await until(async () => /ready|done|ok|indexed/i.test(J(await call('A.docsList()'))), 'the pages read'); await fine("A.docsRemove('jam')"); return 'read'; } assert.match(String(r.error), /private|local|loopback|allowed/i); return `refused as it should be: ${r.error}`; } finally { s.close(); }
    }]);

  F('Automations and schedules',
    ['one is made, run now, and leaves a trace', async () => { const r = await yes(() => fine(`A.createScheduledTask({ name: 'count', prompt: 'How many are we?', schedule: { type: 'daily', time: '03:00' }, cron: '0 3 * * *', cwd: ${p} })`)); const id = (r.task || r).id; has(await call('A.listScheduledTasks()'), 'count'); await fine(`A.runScheduledTask(${J(id)})`, { ms: 60000 }); const runs = await until(async () => { const l = await call(`A.listScheduledTaskRuns(${J(id)})`); return J(l).length > 40 && l; }, 'a run in the list', 30000); await fine(`A.deleteScheduledTask(${J(id)})`); return J(runs).slice(0, 150); }]);

  F('Linear, BugBot, Slack relays',
    ['the settings are kept, and a key is asked for', async () => { await fine('A.linearGetConfig()'); await fine('A.linearSaveConfig({ enabled: false })'); assert.match(J(await call('A.linearTest({})')), /key first/i); assert.match(J(await call('A.bugbotSetup()')), /Sign in/); await call('A.slackConfigGet()'); }]);

  F('Pictures, films, documents, PDF',
    ['a page made in the chat is kept and changed', async () => { await fine("A.artifactSave('canvas-one', { title: 'six' })"); has(await call("A.artifactGet('canvas-one')"), 'six'); await call("A.artifactReset('canvas-one')"); assert.ok((await call('A.artifactTypes()'))); }],
    ['the text of a document is read', async () => { const r = await fine("A.extractAttachment({ name: 'a.csv', buffer: Array.from(new TextEncoder().encode('fruit,count\\norange,6\\n')) })"); has(r, 'orange'); }],
    ['the makers of pictures and films are listed', async () => { const r = await call('A.mediaStudioCatalog({})'); assert.ok(J(r).length > 200); await call('A.mediaKeysGet()'); }],
    ['a page becomes a PDF', async () => { const file = path.join(app.home, 'page.pdf'); await app.answer('dialog.save', { canceled: false, filePath: file }); const r = await call("A.printToPdf({ title: 'six', html: '<h1>Six times seven</h1>', content: '<h1>Six times seven</h1>' })", { ms: 40000 }); assert.ok(fs.existsSync(file) && fs.readFileSync(file).subarray(0, 5).toString() === '%PDF-', J(r).slice(0, 300)); return `${fs.statSync(file).size} bytes`; }]);

  F('Chats kept on this computer (database, search, trash, archive)',
    ['a chat is kept, found, thrown away and brought back', async () => {
      const c = { id: 'made-up-chat', title: 'Oranges', createdAt: Date.now(), updatedAt: Date.now(), messages: [{ role: 'user', content: 'How is marmalade made?' }, { role: 'assistant', content: 'Of oranges, slowly.' }] };
      await call(`A.dbUpsertConv(${J(c)})`); has(await call("A.dbGetConv('made-up-chat')"), 'marmalade'); has(await call("A.dbSearch('oranges', {})"), 'made-up-chat'); await call("A.dbTrashConv('made-up-chat', null)"); has(await call('A.dbListTrash()'), 'made-up-chat'); await call("A.dbRestoreConv('made-up-chat')"); has(await call('A.dbListConvs({})'), 'made-up-chat'); await call("A.dbDeleteConv('made-up-chat')"); assert.ok(!J(await call('A.dbListConvs({})')).includes('made-up-chat'));
    }],
    ['old messages go into the archive and come back', async () => { await fine("A.archiveAppend('made-up-old', [{ role: 'user', content: 'long ago' }])"); has(await fine("A.archiveLoad('made-up-old')"), 'long ago'); await fine("A.archiveClear('made-up-old')"); }]);

  F('Usage, plans, storage page',
    ['what was used is counted, and what lies on the disk', async () => { const u = await fine("A.usageHistory({ groupBy: 'model' })"); has(u, 'made-up-1'); const s = await call("A.storage('scan')", { ms: 60000 }); assert.ok(J(s).length > 60); await call('A.planUsage()'); return J(s).slice(0, 120); }]);

  F('Licence and sign-in to Akron', ['without an account it says so', async () => { const s = await call('A.licenseStatus()'); await call('A.lightSetupStatus()'); return J(s).slice(0, 180); }]);

  F('Permission questions and safety rules',
    ['the chat asks before a command: no lets nothing run, yes lets it run', async () => {
      await call("A.setSettings({ permissionMode: 'ask', uiState: { permissions: 'ask' } })"); await app.page("localStorage.setItem('autobot:permissions', 'ask'); setTimeout(() => location.reload(), 50); true"); await sleep(1500); await loaded();
      const said = "document.body.innerText.split('The tool said').length"; const order = `DO Bash ${J({ command: `echo ran > "${at('ran.txt').replace(/\\/g, '/')}"`, description: 'writes' })}`; const choices = "__t.all('.perm-dock-options > *').map((e) => e.innerText.replace(/\\s+/g, ' ').trim())";
      const round = async (what) => { const was = await app.page(said); await send(order); const shown = await app.until(`(() => { const c = ${choices}; return c.length > 2 && c; })()`, { ms: 20000, what: 'the question' }); assert.ok(!fs.existsSync(at('ran.txt')), 'it ran before the answer'); await app.page(`__t.click(document.querySelector(${J(what)})); true`); await app.until(`${said} > ${was}`, { ms: 20000 }); return shown; };
      await round('.perm-dock-skip-btn'); assert.ok(!fs.existsSync(at('ran.txt')), 'it ran after a no'); const shown = await round('.perm-dock-options > button'); assert.ok(fs.existsSync(at('ran.txt')), 'it did not run after a yes');
      await yes(() => call("A.setSettings({ permissionMode: 'auto', uiState: { permissions: 'auto' } })")); assert.strictEqual((await call('A.getSettings()')).permissionMode, 'auto'); await app.page("localStorage.setItem('autobot:permissions', '\"auto\"'); setTimeout(() => location.reload(), 50); true"); await sleep(1500); await loaded(); // what comes after this is not asked about
      return shown.join(' / ').slice(0, 160);
    }],
    ['a rule is kept, decides, and is removed', async () => { await yes(() => call(`A.addPermissionRule({ list: 'deny', rule: 'Bash(curl *)', cwd: ${p} })`)); has(await call(`A.getPermissions(${p})`), 'curl'); const d = await call(`A.checkPermission('Bash', { command: 'curl example.invalid' }, ${p}, 'ask')`); assert.match(J(d), /deny/); await yes(() => call(`A.removePermissionRule({ list: 'deny', rule: 'Bash(curl *)', cwd: ${p} })`)); }],
    ['the record of what was allowed is whole', async () => { const v = await call('A.verifyAuditLedger()'); assert.ok(v.ok !== false, J(v)); return J(v).slice(0, 120); }]);

  F('Settings, backup, repair',
    ['settings are kept, saved aside and brought back', async () => { const b = await fine("A.settingsBackupCreate({ reason: 'made up' })"); const l = await call('A.settingsBackupList()'); const id = (b.backup || b).id || (l.backups || l)[0].id; await yes(() => call(`A.settingsBackupRestore({ id: ${J(id)} })`)); return J(l).slice(0, 100); }],
    ['the rules of a project are written', async () => { await fine(`A.agentsMdSave({ scope: 'project', cwd: ${p}, content: 'Count to six.' })`); has(fs.readFileSync(at('AGENTS.md'), 'utf8'), 'Count to six'); }],
    ['the settings open', async () => { await app.page("__t.click(document.querySelector('[aria-label=Settings]')); true"); await app.until("document.querySelector('.settings-modal')", { ms: 8000 }); const n = await app.page("document.querySelector('.settings-modal').innerText.length"); await app.page("__t.key(document.activeElement || document.body, 'Escape'); true"); return `${n} characters`; }]);

  F('Keyboard shortcuts', ['one of one\'s own is kept and given back', async () => { await fine("A.keybindingsSet({ madeUp: 'Mod+Shift+Y' })"); has(await call('A.keybindingsGet()'), 'Mod+Shift+Y'); await fine('A.keybindingsSet({})'); }],
    ['the keys of the page open the list of commands', async () => { await app.page(`__t.key(document.body, 'k', ${mac ? '{ metaKey: true }' : '{ ctrlKey: true }'}); true`); const what = await app.until("(() => { const d = document.querySelector('[role=dialog] input, .palette input, .cmdk input, [class*=palette] input'); return d && (d.placeholder || d.className || 'open'); })()", { ms: 5000 }); await app.page("__t.key(document.activeElement || document.body, 'Escape'); true"); return what; }]);

  F('Quick Entry (shortcut from anywhere)',
    ['its window opens, and the text comes into the chat', async () => { const n = await windows(); await fine('A.openQuickEntry()'); await until(async () => (await windows()) === n + 1, 'the small window'); await call("A.quickSubmit({ text: 'from anywhere', mode: 'insert' })"); await app.until(`(${box}.value || ${box}.innerText || '').includes('from anywhere')`); await until(async () => (await windows()) === n, 'the small window gone'); await app.page(`__t.type(${box}, ''); true`).catch(() => {}); }]);

  F('Several windows, split view',
    ['a chat opens in a window of its own', async () => { const n = await windows(); await call("A.openChatWindow('')"); await until(async () => (await windows()) === n + 1, 'the second window', 20000); await app.node("electron.BrowserWindow.getAllWindows().slice(1).filter((w) => w.isVisible()).forEach((w) => w.close()); return true;"); await until(async () => (await windows()) === n, 'the second window gone'); }],
    ['two halves side by side, and back to one', async () => { const n = await windows(); await call("A.openSplit('')"); await until(async () => (await windows()) === n + 1, 'the second half', 20000); const b = (await app.windows()).map((w) => w.bounds); await call('A.closeSplit()'); await until(async () => (await windows()) === n, 'one half gone'); return J(b).slice(0, 180); }]);

  F('Tray, menus, dock', ['the sign in the menu bar and the menu of the app are made', async () => { const r = await app.node("const m = electron.Menu.getApplicationMenu(); return m ? m.items.map((i) => i.label) : null"); assert.ok(r && r.length > 3, J(r)); return r.join(' '); }]);

  F('Updates of the app', ['a test build takes none, and says so', async () => { const r = await call('A.updateCheck({})', { ms: 40000 }); return J(r).slice(0, 180); }]);

  F('Clipboard with pictures', ['a text and a picture go in and come out (a made-up clipboard in a test build)', async () => {
    await call("A.clipboardWrite('six oranges')"); has(await call('A.clipboardRead()'), 'six oranges'); const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=='; assert.strictEqual((await call(`A.clipboardWriteImage(${J(dot)})`)).ok, true); has(await call('A.clipboardReadImage()'), 'image/png');
  }]);

  F('Start at login, keep awake', ['a chat keeps the computer awake, and lets it go', async () => {
    const pid = await app.node('return process.pid'); const child = () => { try { return execFileSync('pgrep', ['-P', String(pid), 'caffeinate'], { encoding: 'utf8' }).trim(); } catch (_) { return ''; } };
    const asks = () => { const c = mac && child(); return c ? execFileSync('pmset', ['-g', 'assertions'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(`pid ${c}(`)).join(' ') : ''; }; const before = asks();
    assert.strictEqual((await call("A.keepAwakeFor('made-up', true)")).active, true); await sleep(400); const on = asks(); if (mac) assert.match(on, /NoIdleSleep|PreventUserIdle/, `pid ${pid}: ${on || 'nothing'}`); assert.strictEqual((await call("A.keepAwakeFor('made-up', false)")).active, false); await sleep(400); if (mac) assert.strictEqual(asks(), before); return on.trim().slice(0, 160);
  }]);

  F('Phone link', ['the phone joins, sees the chats, sends a message, and is cut off when it is switched off', async () => {
    const s = await call('A.phoneStart()'); assert.ok(s.enabled, J(s).slice(0, 300)); await until(async () => (await call('A.phoneStatus()')).connected && relay.hosted(), 'the app at the relay', 15000);
    assert.ok(/^akron-relay\.v1, ?auth\./.test(relay.seen.auth) && !relay.seen.inUrl, 'the key belongs into the header'); const inv = await call('A.phoneInvite()'); assert.ok(inv.ok && /^data:image\//.test(inv.qr), J(inv).slice(0, 200));
    const phone = await relay.phone(await app.node("const s = require(require('path').join(process.env.AKRON_APP_ROOT, 'electron/phone-link')).readState(); return { roomId: s.roomId, secret: s.secret };"));
    try {
      await until(async () => (await call('A.phoneStatus()')).phones === 1, 'one phone', 10000); const hi = await phone.ask('hello'); assert.ok(hi.result && hi.result.version, J(hi).slice(0, 200));
      const list = await phone.ask('list'); assert.ok(Array.isArray(list.result), J(list).slice(0, 300)); const sent = await phone.ask('send', { newChat: true, text: 'Said on the phone' }); assert.ok(sent.ok || (sent.result && !sent.result.error), J(sent).slice(0, 300));
      await until(() => app.page("document.body.innerText.includes('Said on the phone')"), 'the message in the window', 20000);
      const e = await call('A.phoneStop()'); assert.ok(!e.enabled && !e.connected, J(e).slice(0, 200)); await until(() => !relay.hosted(), 'the app to leave the relay', 5000); return `${list.result.length} chats`;
    } finally { phone.close(); }
  }]);

  F('Sign-ins of the browser pane are taken over', ['a page opened from the chat still knows who is signed in', async () => {
    const got = []; const s = http.createServer((q, r) => { got.push(q.headers.cookie || ''); r.setHeader('content-type', 'text/html'); r.end('<title>Made-up page</title>Hello'); }); await new Promise((r) => s.listen(0, '127.0.0.1', r));
    try { await app.page("localStorage.setItem('autobot:linkOpen', 'app'); true"); await send(`LINK http://127.0.0.1:${s.address().port}/`); await app.click('the made-up page', { in: 'a', ms: 30000 }); await until(() => got.length, 'the page being asked for', 20000); assert.match(got[0], /login=alice/, `it came with "${got[0]}"`); return got[0]; } finally { s.closeAllConnections(); s.close(); }
  }]);

  if (mac && !show) F('Files dropped on the window', ['a file pulled onto the message box comes with its place on the disk', async () => {
    const at2 = await app.page(`(() => { const r = ${box}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`); await app.page("window.__dropped = null; document.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; window.__dropped = f ? window.autobot.getPathForFile(f) : 'no file'; }, true); true");
    for (const step of ['enter', 'over', 'over', 'drop', 'end']) { await op('system.tryDrop', { step, ...at2, paths: [at('README.md')] }); await sleep(150); }
    const got = await app.until('window.__dropped', { ms: 5000 }); assert.strictEqual(fs.realpathSync(got), fs.realpathSync(at('README.md'))); await app.until("document.querySelector('.inputbar, body').innerText.includes('README.md')", { ms: 5000 }); return path.basename(got);
  }]);

  // Windows and Linux: the real mouse takes the file out of the window of another program (pull-file.js).
  if (!mac && show && process.env.GITHUB_ACTIONS) F('Files dropped on the window', ['a file pulled from another program onto the message box comes with its place on the disk', async () => {
    const was = await app.node("const w = electron.BrowserWindow.getAllWindows()[0]; const b = { ...w.getBounds(), max: w.isMaximized() }; if (b.max) w.unmaximize(); w.setBounds({ x: 330, y: 60, width: 1100, height: 760 }); w.show(); w.focus(); await new Promise((r) => setTimeout(r, 1200)); return b;");
    try {
      const inner = await app.node('return electron.BrowserWindow.getAllWindows()[0].getContentBounds();'); const at2 = await app.page(`(() => { const r = ${box}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await app.page("window.__dropped = null; window.__over = 0; document.addEventListener('dragover', () => { window.__over += 1; }, true); document.addEventListener('drop', async (e) => { const f = e.dataTransfer.files[0]; const place = f ? window.autobot.getPathForFile(f) || 'no place' : 'no file'; window.__text = f ? (await f.text()).length + ' of ' + f.size : ''; window.__dropped = place; }, true); true");
      // Beside the message box: nothing takes it, and the page must not go to the file as a browser would.
      const here = await app.page('location.href'); const beside = await require('./pull-file').pull(at('README.md'), { x: Math.round(inner.x + at2.x), y: Math.round(inner.y + 200) }, () => sleep(300)); await sleep(1500); assert.strictEqual(await app.page('location.href'), here); assert.ok(await app.page(`Boolean(${box}) && !document.querySelector('.inputbar').innerText.includes('README.md')`), `beside the box: ${beside}`); await app.page('window.__dropped = null; window.__over = 0; true');
      // The mouse is moved by a tool (xdotool, SendInput), and its first pull is not always taken for one by the desktop: a person would pull again.
      let said = ''; for (let i = 1; ; i += 1) { try { said = await require('./pull-file').pull(at('README.md'), { x: Math.round(inner.x + at2.x), y: Math.round(inner.y + at2.y) }, async () => { await app.until('window.__over > 0', { ms: 5000, what: 'the page to notice the file above it' }); }); said += i > 1 ? `, pull ${i}` : ''; break; } catch (e) { if (i === 3) throw e; await sleep(1500); } }
      const got = await app.until('window.__dropped', { ms: 8000, what: `the drop in the page (${said})` }); assert.strictEqual(fs.realpathSync(got), fs.realpathSync(at('README.md'))); const n = fs.readFileSync(at('README.md'), 'utf8').length; assert.strictEqual(await app.page('window.__text'), `${n} of ${fs.statSync(at('README.md')).size}`); await app.until("document.querySelector('.inputbar, body').innerText.includes('README.md')", { ms: 5000 }); return `${path.basename(got)}; ${said}`;
    } finally { await app.page("for (const b of [...document.querySelectorAll('.inputbar .attach-x')].reverse()) b.click(); true"); await app.node(`const w = electron.BrowserWindow.getAllWindows()[0]; w.setBounds(${J(was)}); if (${J(was)}.max) w.maximize(); return true;`); }
  }]);

  if (show && process.env.GITHUB_ACTIONS) F('Files dropped on the window', ['a file copied in another program and pasted into the message box comes with its place on the disk', async () => {
    await app.node("const w = electron.BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); w.webContents.focus(); await new Promise((r) => setTimeout(r, 800)); return true;"); await app.page(`${box}.focus(); window.__pasted = null; document.addEventListener('paste', async (e) => { const f = e.clipboardData.files[0]; const place = f ? window.autobot.getPathForFile(f) || 'no place' : 'no file, but ' + [...e.clipboardData.types].join(', '); window.__text = f ? (await f.text()).length + ' of ' + f.size : ''; window.__pasted = place; }, true); true`);
    await require('./pull-file').paste(at('hello.js')); const got = await app.until('window.__pasted', { ms: 8000, what: 'the paste in the page' }); assert.ok(path.isAbsolute(got), got); assert.strictEqual(fs.realpathSync(got), fs.realpathSync(at('hello.js'))); const n = fs.readFileSync(at('hello.js'), 'utf8').length; assert.strictEqual(await app.page('window.__text'), `${n} of ${n}`);
    await app.until("document.querySelector('.inputbar, body').innerText.includes('hello.js')", { ms: 5000 }); await app.page("for (const b of [...document.querySelectorAll('.inputbar .attach-x')].reverse()) b.click(); true"); return path.basename(got);
  }]);

  F('Notifications, with a click that opens the chat', ['a finished answer in the background is told to the system, and the click brings the chat', async () => {
    await app.held(); const id = await app.node("globalThis.__heard = []; const n = globalThis.__n = new electron.Notification({ title: 'six', body: 'made up' }); for (const e of ['show', 'click', 'failed']) n.on(e, () => globalThis.__heard.push(e)); n.show(); await new Promise((r) => setTimeout(r, 300)); return n._id === undefined ? n.id : n._id;");
    const h = (await app.held()).filter((o) => /notif/i.test(o.op)); assert.ok(h.length, 'the system was not asked'); const no = (h[0].a || {}).id === undefined ? id : h[0].a.id; await op('system.tryClick', { id: no, what: 'click' }); return until(async () => { const l = await app.node('return globalThis.__heard'); return l.includes('click') && l.join(' '); }, `the click (${J(h[0]).slice(0, 200)})`, 5000);
  }]);

  // macOS tells the app that runs; elsewhere the system starts the program once more with the link, and that one hands it over.
  if (mac || process.env.GITHUB_ACTIONS) F('Links akron:// and helio://', ['a link from outside opens the chat that it names', async () => {
    const c = { id: 'made-up-link', title: 'Lemons', createdAt: Date.now(), updatedAt: Date.now(), messages: [{ role: 'user', content: 'Where do lemons grow?' }, { role: 'assistant', content: 'Where it stays warm.' }] }; await call(`A.dbUpsertConv(${J(c)})`);
    await app.page("window.__linked = []; window.autobot.onEvent((e) => { if (e && e.type === 'deeplink') window.__linked.push(e.url); }); true"); let second = null;
    if (mac) await op('system.tryLink', { url: 'akron://chat/made-up-link' });
    else { const env = { ...app.env }; delete env.AKRON_DRIVE; second = require('child_process').spawn(app.bin, ['akron://chat/made-up-link'], { env, stdio: 'ignore', windowsHide: true }); const ended = new Promise((r) => { second.on('exit', (c, s) => r(s || c)); second.on('error', (e) => r(e.message)); }); const how = await Promise.race([ended, sleep(20000).then(() => 'it runs on')]); if (how !== 0) { second.kill(); throw new Error(`the second copy did not hand over and end: ${how}`); } }
    return app.until("window.__linked.length && document.body.innerText.includes('Where it stays warm.') && window.__linked.join(' ')", { ms: 8000 }).catch(async (e) => { throw new Error(`${e.message}; windows: ${J(await app.node("return electron.BrowserWindow.getAllWindows().map((w) => [w.id, w.webContents.isLoading(), w.isDestroyed(), w.isVisible(), w.webContents.getURL().slice(-60), w.getTitle(), w.webContents.listenerCount('did-start-loading')])"))}`); });
  }]);

  F('Git, pull requests, git accounts', ['/add-dir and /diff typed into the chat show the change of the project', async () => { // late: the chat keeps this folder
    put('hello.js', 'const a = 2;\n'); await send(`/add-dir ${P}`); await sleep(1200); await send('/diff'); await app.until("document.body.innerText.includes('+const a = 2;')", { ms: 15000, what: 'the change in the chat' }).catch(async (e) => { throw new Error(`${e.message}; the chat says: ${J(await app.page("(() => { const m = [...document.querySelectorAll('[data-msg-id], .msg')].slice(-4).map((x) => x.innerText.slice(0, 300)); return m.length ? m : document.body.innerText.slice(-700); })()"))}; git says: ${J(git(['status', '--short']).slice(0, 200))}`); }); git(['checkout', '--', 'hello.js']);
  }]);

  // The panel beside the chat (EnvPanelRows.jsx).
  // The small window closes when the chat it belongs to is made in the same moment: a person clicks once more.
  const panel = () => app.until(`(() => {
    if (document.querySelector('[data-testid=env-panel]')) return true;
    const env = [...document.querySelectorAll('.overview-pop button')].find((b) => b.title === 'Environment'); if (env) { __t.click(env); return false; }
    const badge = document.querySelector('.conv-overview-badge'); const b = badge ? badge.closest('button') : [...document.querySelectorAll('button')].find((e) => /overview/i.test(e.title || e.getAttribute('aria-label') || ''));
    if (b && Date.now() - (window.__opened || 0) > 1500) { window.__opened = Date.now(); __t.click(b); } return false; })()`, { what: 'the panel beside the chat' });
  const press = (sel, words = '') => app.until(`(() => { const e = [...document.querySelectorAll(${J(sel)})].find((b) => !${J(words)} || ${words ? `/${words}/` : '/./'}.test(b.textContent)); if (!e || e.disabled) return false; __t.click(e); return true; })()`, { ms: 8000, what: `something to click: ${sel} ${words}` });
  F('Memory, notebooks, documents, notepads',
    ['the panel beside the chat: the instructions open, are written and saved', async () => {
      await send(`/add-dir ${P}`); await sleep(1200); await panel(); await app.until("document.querySelector('[data-testid=env-instructions]')"); await press('[data-testid=env-instructions]'); await app.until("document.querySelector('.envpanel .pmem-file-head')"); await press('.envpanel .pmem-file-head'); await sleep(300);
      await press('.envpanel .pmem-row button', 'Start this file|Edit'); await app.until("document.querySelector('.envpanel .pmem-editor')");
      await app.page("(() => { const b = document.querySelector('.envpanel .pmem-editor'); b.focus(); return __t.type(b, 'Count in sixes.'); })()"); await press('.envpanel .pmem-row button', '^Save$');
      await until(() => fs.existsSync(at('AGENTS.md')) && fs.readFileSync(at('AGENTS.md'), 'utf8').includes('Count in sixes.'), 'the instructions in the project'); await press('[data-testid=env-instructions]'); await app.until("document.querySelector('[data-testid=env-instructions]').innerText.includes('AGENTS.md')"); fs.rmSync(at('AGENTS.md'));
    }],
    ['the panel beside the chat: a further folder is added, told to the AI and taken out', async () => {
      const more = path.join(app.home, 'more-of-it'); fs.mkdirSync(more, { recursive: true }); await panel(); await app.answer('dialog.open', { canceled: false, filePaths: [more] });
      try { await press('[data-testid=env-add-folder]'); await app.until("document.querySelector('[data-testid=env-extra-folder]')", { what: 'the folder in the panel' }); } finally { await app.answer('dialog.open', { canceled: true, filePaths: [] }); }
      const n = ai.asked.length; await answers('What is in the folders?', 'The made-up AI heard'); assert.ok(ai.asked.slice(n).some((q) => J(q.messages[0]).includes('more-of-it')), 'the AI was not told of the folder');
      await press('[data-testid=env-extra-folder] button'); await app.until("!document.querySelector('[data-testid=env-extra-folder]')"); assert.deepStrictEqual((await fine(`A.extraFolders(${p})`)).folders, []);
    }]);
  F('Terminals', ['the panel beside the chat shows what runs in the background, and stops it', async () => {
    const wait = win ? 'Start-Sleep -Seconds 120' : 'sleep 120'; await panel(); await answers(`Start it: DO Bash {"command":${J(wait)},"run_in_background":true}`, 'The tool said');
    await app.until(`(document.querySelector('[data-testid=env-background]') || { innerText: '' }).innerText.includes(${J(wait)})`, { what: 'the command in the panel' }); const jobs = () => app.node("return require('app/electron/bg.js').listJobs().filter((j) => j.status === 'running').length;"); assert.ok(await jobs() >= 1);
    await press('[data-testid=env-background] .env-crow button'); await until(async () => (await jobs()) === 0, 'the end of the command'); await app.until("/stopped/.test(document.querySelector('[data-testid=env-background]').innerText)", { what: '"stopped" in the panel' });
  }]);

  // What the views ask for when they open: each call once, with the made-up project. None of them signs in, installs,
  // opens anything or leaves this computer. Every one has to be answered, and not by an error of the code itself.
  F('Everything else (channels in none of the lines above)', ['every view gets an answer to what it asks', async () => {
    const slow = []; const f = J(at('hello.js')); const asks = `autoCurateStatus() orgStatus() cyberhuntStatus() pluginCategories() suggestPlugins("tests",{}) pluginStats() registryStatus() pluginAuthStatus("made-up") parts("status") cliTerminalTurns("claude",{}) cliResumeId("made-up","claude")
      eventHookInfo() getSandbox() sandboxCheck({kind:"command",value:"ls"}) secretStatus() secretList() searchAll({query:"six",cwd:${p}}) searchFiles({query:"hello",cwd:${p}}) getMindmap(${p}) netPolicyList() claudeImportScan([]) getHooks(${p}) listCommands(${p}) listWorkspaceFiles(${p},"hel")
      mentionGit(${p}) mentionChats("a") mentionRules(${p}) resolveCommand("made-up","",${p}) projectMemoryList(${p}) getProjectMemory(${p}) listAuditLedger(5) listCheckpoints("made-up") turnDiffs("made-up","made-up",${p}) gitDiffFiles(${p}) sessionHealth({}) allSessionsHealth([]) searchSessionIndex({query:"six"}) proactiveState() getCuratedMemory()
      pushGetConfig() poolStatus() sessionLog("made-up") expandPath("~") inferWorkspace([${p}]) studioInspect({}) voiceStatus() projectTrustList(${p}) sideCalls("list") shellList() worktreeCheck(${p}) worktreeSleeping(${p}) specsList(${p}) jumpPorts([${p}]) sessionSearch("six") serverInfo() diff("a\\nb","a\\nc","x") resolveUrl("hello.js",${p})
      browserListTabs() pickerRules("list",{}) brandStatus() getLegalDocs() complianceAudit(5) computerUsePermissions(false) agentsMdGet(${p}) desktopRec("list",{}) desktopSkills("list",{}) extensionList() extensionStatus() ideLspStatus({cwd:${p}}) ideFimStatus({}) ideGitFileAtIndex({cwd:${p},path:"hello.js"}) ideGitFileAtHead({cwd:${p},path:"hello.js"}) ideScmConflicts({cwd:${p}})
      gitRepos() ideNotebookStatus({}) cloudListTasks() vmProbe({}) depsStatus() listGitPlugins() repoPacksList() projectsExisting([${p}]) marketplaces() orcaPlugins() linearStatus() bugbotStatus() bugbotServerStatus() notepadsList(${p},"") tokenBudget({messages:[]}) browserRulesCheck({url:"https://example.test/"}) doctorList() settingsDefaults() keybindingsReadVsCode({}) migrationScan({}) paradevStatus({})
      statusPorts() askHistory({query:"six"}) freellmProviders() finishAlertSet("made-up",true) teammatesActivity("made-up",{}) cloudListSyncDevices() envGetHostToken() ideTerminalSuggest({line:"git st",cwd:${p}}) orchestratorAutoPick({}) reaStatus() writeFile({path:${J(at('made-up.txt'))},content:"six"})`.trim().split(/\s+(?=\w+\()/);
    const bad = []; let n = 0;
    for (const a of asks) {
      if (!await app.page(`typeof window.autobot[${J(a.slice(0, a.indexOf('(')))}] === 'function'`)) { bad.push(`${a}: no such call`); continue; }
      const began = Date.now(); const r = await call(`A.${a}.then((v) => ({ v: v === undefined ? null : v }), (e) => ({ no: String(e && e.message || e) }))`, { ms: 40000 }).catch((e) => ({ no: `not answered: ${e.message.slice(0, 80)}` })); n += 1; if (Date.now() - began > 1500) slow.push(`${a.slice(0, 40)} ${Date.now() - began} ms`);
      const said = r.no || J(r.v).slice(0, 4000); if (r.no || /is not defined|is not a function|Cannot (read|set) prop|not (yet|available) in the Tauri build|No handler registered/.test(said)) bad.push(`${a.slice(0, 50)}: ${(r.no || said).slice(0, 160)}`);
      if (process.env.AKRON_LOOK) console.log(`     ${a.slice(0, 44)} ${said.slice(0, 150)}`);
    }
    void f; assert.deepStrictEqual(bad, []); return `${n} calls${slow.length ? `; slow: ${slow.join(', ')}` : ''}`;
  }]);

  F('Crash reports and stall watch',
    ['a page that ended is written down and comes back with the chat', async () => {
      await op('page.test', { do: 'crash' }).catch(() => {}); await sleep(1500); await app.until(box, { ms: 30000 }); const l = await call('A.debugLogGet({})'); has(l, 'render-process-gone'); assert.ok(J(l).includes('"autoSend":false'), 'it would be sent without a yes'); return J(l.entries || l).slice(0, 160);
    }],
    ['a page that hangs is told to the person, who may load it again', async () => {
      await app.held(); await app.node('const w = electron.BrowserWindow.getAllWindows()[0]; globalThis.__f = electron.BrowserWindow.getFocusedWindow; electron.BrowserWindow.getFocusedWindow = () => w; return true;'); await app.answer('dialog.message', { response: 1 });
      try { app.page('(() => { const e = Date.now() + 75000; while (Date.now() < e); })()', { ms: 90000 }).catch(() => {}); const h = await until(async () => (await app.held()).find((o) => o.op === 'dialog.message' && /not responding/.test(J(o.a))), 'the question', 70000); await sleep(2000); await app.until(box, { ms: 90000 }); return String(h.a.message || '').slice(0, 80); } finally { await app.node('electron.BrowserWindow.getFocusedWindow = globalThis.__f; return true;'); await app.answer('dialog.message', { response: 0 }); }
    }]);
  // The last one: the stops above look for English words.
  F('Languages of the window', ['another language is taken over, also one that is written from the right', async () => {
    const to = async (l) => { for (let i = 0; i < 3; i += 1) { await app.page(`(() => { const s = JSON.parse(localStorage.getItem('autobot:settings') || '{}'); s.locale = ${J(l)}; localStorage.setItem('autobot:settings', JSON.stringify(s)); setTimeout(() => location.reload(), 50); return true; })()`); await sleep(1500); await app.until("document.querySelector('.inputbar textarea, textarea')", { ms: 30000 }); await sleep(500); if (await app.page("JSON.parse(localStorage.getItem('autobot:settings') || '{}').locale") === l) return; } }; // the page may just have been writing down its settings as they were
    const look = () => app.page("(() => { const r = document.querySelector('[dir]'); return { dir: r && r.getAttribute('dir'), text: document.body.innerText.slice(0, 400) }; })()"); const en = await look();
    await to('de'); const de = await look(); assert.notStrictEqual(de.text, en.text, `nothing changed: ${de.text.slice(0, 200)}`); await to('ar'); await app.until("document.querySelector('[dir]') && document.querySelector('[dir]').getAttribute('dir') === 'rtl'", { ms: 45000, what: 'a page written from the right' }).catch(async (e) => { throw new Error(`${e.message}: ${J(await app.page("({ dir: (document.querySelector('[dir]') || document.body).getAttribute('dir'), locale: JSON.parse(localStorage.getItem('autobot:settings') || '{}').locale, text: document.body.innerText.slice(0, 160) })"))}`); }); const ar = await look(); assert.strictEqual(ar.dir, 'rtl'); assert.match(ar.text, /[\u0600-\u06ff]/); return de.text.replace(/\s+/g, ' ').slice(0, 100);
  }]);
  return stops;
};
