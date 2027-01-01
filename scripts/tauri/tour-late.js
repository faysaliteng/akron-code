'use strict';
// What the other walks only asked to hear a "no": here each of these has what it needs and has to do it.
// `node scripts/tauri/tour.js <program> --atoms` runs them last. The real internet, programs that are installed and sound:
// only on GitHub's machines, which are thrown away.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { sleep } = require('./drive');
const J = JSON.stringify;

/** A connector that keeps files: what it is given lies in `dir` afterwards. */
const DRIVE = (dir) => `const fs = require('fs'); const rl = require('readline').createInterface({ input: process.stdin }); const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (l) => { let m; try { m = JSON.parse(l); } catch (_) { return; } if (m.id === undefined) return;
  if (m.method === 'initialize') say(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'made-up', version: '1' } });
  else if (m.method === 'tools/list') say(m.id, { tools: [{ name: 'upload_file', description: 'keeps a file', inputSchema: { type: 'object', properties: { file_name: { type: 'string' }, content: { type: 'string' }, mime_type: { type: 'string' } } } }] });
  else if (m.method === 'tools/call') { const a = m.params.arguments; if (a.file_name === 'full.html') { say(m.id, { isError: true, content: [{ type: 'text', text: 'the drive is full' }] }); return; } fs.writeFileSync(require('path').join(${J(dir)}, a.file_name), a.mime_type + ' ' + a.content); say(m.id, { content: [{ type: 'text', text: 'kept ' + a.file_name }] }); }
  else say(m.id, {}); });`;

module.exports = (x) => {
  const { app, ai, P, at, put, call, fine, yes, until, home, relay, answers, loaded, send } = x; const p = J(P); const acct = relay.account; const away = Boolean(process.env.GITHUB_ACTIONS);
  const stops = []; const F = (feature, ...checks) => stops.push([feature, checks.filter(([, , o = {}]) => (away || !o.away) && o.not !== process.platform)]); const ok = (v, what, r) => assert.ok(v, `${what}: ${J(r).slice(0, 600)}`);
  const data = () => app.node('return process.env.AUTOBOT_HOME;'); const net = { away: true };
  const as = async (v) => { await app.page(`localStorage.setItem('autobot:provider', ${J(J({ ...JSON.parse(v), _updatedAt: Date.now() + 1000 }))}); /* the newer of two counts: the settings on the disk have a time too */ setTimeout(() => location.reload(), 50); true`); await sleep(1500); await loaded(); };

  /** A new chat with the made-up AI: a chat keeps the AI that it was begun with, and a new one takes that of the last. */
  const fresh = async () => { await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /^New (chat|session)/i.test(e.title || e.getAttribute('aria-label') || e.textContent.trim())); if (b) __t.click(b); return Boolean(b); })()"); await sleep(500); await app.choose({ baseURL: ai.url, apiKey: 'none', model: 'made-up-1', routingMode: 'direct', _updatedAt: Date.now() + 5000 }, { 'autobot:sessionConfigs': '{}' }); await loaded(); };

  F('Asked before, done now',
    ['a chat of a command line AI goes on in the terminal, under the number that program gave it', async () => {
      // An earlier step fetched the real OpenCode, which comes before the made-up one on PATH and has no such model (Linux, 1 Jan 2027). This home is made up, too.
      const real = await call("A.runtimeResolve('opencode')"); const lies = real && real.source === 'installed' ? path.resolve(real.bin, '..', '..', '..') : ''; if (path.basename(lies) === 'opencode') fs.rmSync(lies, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      const was = await app.page("localStorage.getItem('autobot:provider')"); await as(J({ oauthProvider: 'opencode', transport: 'opencode', cliId: 'opencode', cliMode: true, model: 'opencode/made-up-free', routingMode: 'direct' }));
      try { await answers('Who goes on in the terminal?', 'The made-up agent answers'); } finally { await as(was); }
      const all = await until(async () => { try { return JSON.parse(fs.readFileSync(path.join(await data(), 'opencode-sessions.json'), 'utf8')).entries; } catch (_) { return null; } }, 'the record of the chat'); const conv = Object.keys(all).sort((a, b) => all[b].at - all[a].at)[0];
      const r = await fine(`A.cliResumeId(${J(conv)}, 'opencode')`); assert.strictEqual(r.sessionId, 'ses_madeup'); ok(path.isAbsolute(r.cwd), 'its folder', r); ok((await call(`A.cliResumeId(${J(conv)}, 'claude')`)).ok === false, 'another program does not take it over', r);
    }],
    ['what was said in the terminal comes back into the chat, and only that', async () => {
      const t0 = Date.now() - 60000; const id = '6a6a6a6a-1111-4222-8333-444455556666'; const other = '7b7b7b7b-1111-4222-8333-444455556666'; const dir = path.join(app.home, '.claude', 'projects', 'my-project'); fs.mkdirSync(dir, { recursive: true });
      const line = (sessionId, role, text, at2) => J({ type: role, sessionId, cwd: P, uuid: `${role}-${at2}`, timestamp: new Date(at2).toISOString(), message: { role, content: role === 'user' ? text : [{ type: 'text', text }], ...(role === 'assistant' ? { model: 'made-up' } : {}) } });
      fs.writeFileSync(path.join(dir, `${id}.jsonl`), [line(id, 'user', 'Said long ago.', t0 - 3600000), line(id, 'assistant', 'Answered long ago.', t0 - 3599000), line(id, 'user', 'How many tomatoes?', t0 + 10000), line(id, 'assistant', 'Six tomatoes.', t0 + 12000)].join('\n')); fs.writeFileSync(path.join(dir, `${other}.jsonl`), [line(other, 'user', 'Somebody else.', t0 + 11000), line(other, 'assistant', 'Not for this chat.', t0 + 13000)].join('\n'));
      const r = await fine(`A.cliTerminalTurns('claude', { sessionId: '${id}', cwd: ${p}, since: ${t0} })`); assert.deepStrictEqual(r.messages.map((m) => [m.role, m.content]), [['user', 'How many tomatoes?'], ['assistant', 'Six tomatoes.']]);
      const again = await call(`A.cliTerminalTurns('claude', { sessionId: '${id}', cwd: ${p}, since: ${t0}, after: ${t0 + 12000} })`); assert.strictEqual(again.reason, 'nothing_new'); const which = await call(`A.cliTerminalTurns('claude', { cwd: ${p}, since: ${t0} })`); assert.strictEqual(which.reason, 'ambiguous'); fs.rmSync(path.join(dir, `${other}.jsonl`));
      const day = path.join(app.home, '.codex', 'sessions', '2027', '01', '01'); fs.mkdirSync(day, { recursive: true }); const e = (type, payload, at2) => J({ timestamp: new Date(at2).toISOString(), type, payload });
      fs.writeFileSync(path.join(day, `rollout-2027-01-01T00-00-00-${id}.jsonl`), [e('session_meta', { id, cwd: P }, t0), e('event_msg', { type: 'user_message', message: 'And how many plums?' }, t0 + 10000), e('event_msg', { type: 'agent_message', message: 'Seven plums.' }, t0 + 12000)].join('\n'));
      const c = await fine(`A.cliTerminalTurns('chatgpt', { sessionId: '${id}', cwd: ${p}, since: ${t0} })`); assert.deepStrictEqual(c.messages.map((m) => m.content), ['And how many plums?', 'Seven plums.']);
    }],
    ['slides go to a connector that keeps files, and a full one says so', async () => {
      await call('A.gdriveDisconnect()'); // a folder that an earlier step connected as the drive comes first
      const dir = at('kept'); fs.mkdirSync(dir, { recursive: true }); const file = path.join(app.home, 'made-up-drive.js'); fs.writeFileSync(file, DRIVE(dir)); const node = await app.node('return process.execPath'); const made = await yes(() => fine(`A.mcpConnect(${J({ id: 'made-up-drive', name: 'Made up Drive', command: node, args: [file] })})`, { ms: 40000 }));
      try {
        const r = await fine("A.slidesUpload({ name: 'six', html: '<h1>Six</h1>' })"); ok(r.tool === 'upload_file', 'by which tool', r); assert.strictEqual(fs.readFileSync(path.join(dir, 'six.html'), 'utf8'), 'text/html <h1>Six</h1>');
        const no = await call("A.slidesUpload({ name: 'full', html: '<h1>Six</h1>' })"); ok(no.ok === false && /the drive is full/.test(no.error), 'a full one', no);
      } finally { await call(`A.mcpDisconnect(${J(made.serverId)})`); }
    }],
    ['a page made by the AI opens a link outside only after a yes', async () => {
      await call("A.openArtifactWindow({ language: 'slides', name: 'Link', content: '# A link' })"); const w = 'electron.BrowserWindow.getAllWindows().slice(1).pop()'; await until(() => app.node(`const w = ${w}; return Boolean(w) && !w.webContents.isLoading();`), 'its window'); await sleep(500);
      const ask = () => app.node(`return ${w}.webContents.executeJavaScript("helioArtifact.invoke('autobot:openExternal', 'https://example.com/six').then((r) => r, (e) => ({ ok: false, error: String(e.message || e) }))", true);`); const went = async () => (await app.held()).filter((h) => /^shell\./.test(h.op) && J(h.a).includes('example.com/six')).length;
      try { await went(); const no = await yes(ask, 1); ok(no.ok === false, 'a no', no); assert.strictEqual(await went(), 0, 'it was opened after a no'); const r = await yes(ask, 0); ok(r.ok === true, 'a yes', r); assert.strictEqual(await went(), 1, 'it was not handed to the browser'); } finally { await app.node(`${w}.close(); return true;`); }
    }],
    ['a page of an extension is served, its window closed', async () => {
      const id = 'bcdefghijklmnopabcdefghijklmnopa'; const dir = path.join(await data(), 'extensions', id); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'manifest.json'), J({ manifest_version: 3, name: 'Six', version: '1.0', action: { default_popup: 'popup.html' } })); fs.writeFileSync(path.join(dir, 'popup.html'), '<!doctype html><title>six</title><h1>six</h1>'); fs.writeFileSync(path.join(dir, 'hidden.js'), 'secret');
      try {
        const r = await fine(`A.extensionServePage({ extensionId: '${id}', path: 'popup.html' })`); ok(r.mime.startsWith('text/html') && J(r).includes('six'), 'the page', { ...r, body: undefined }); const no = await call(`A.extensionServePage({ extensionId: '${id}', path: 'hidden.js', initiatorUrl: 'https://example.com/' })`); assert.strictEqual(no.status, 403); ok((await call(`A.extensionServePage({ extensionId: '${id}', path: '../../mcp.json' })`)).ok === false, 'nothing outside its folder', '');
        const n = (await app.windows()).length; const o = await fine(`A.extensionOpen({ extensionId: '${id}' })`, { ms: 40000 }); await until(async () => (await app.windows()).length > n, 'its window'); await fine(`A.extensionClose(${J(o.windowId)})`); await until(async () => (await app.windows()).length <= n, 'it is gone');
      } finally { fs.rmSync(path.join(dir, 'manifest.json')); fs.rmSync(path.join(dir, 'popup.html')); fs.rmSync(path.join(dir, 'hidden.js')); fs.rmdirSync(dir); await call('A.extensionScan()'); }
    }],
    ['the pictures of files that an extension of the editor brings', async () => {
      const src = path.join(app.home, 'icon-extension'); const into = (f, t) => { fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true }); fs.writeFileSync(path.join(src, f), t); };
      into('package.json', J({ name: 'six-icons', publisher: 'alice', version: '1.0.0', contributes: { iconThemes: [{ id: 'six', label: 'Six pictures', path: './icons/theme.json' }] } })); into('icons/theme.json', '{ // as they are written\n "iconDefinitions": { "_js": { "iconPath": "./js.svg" } }, "fileExtensions": { "js": "_js" } }'); into('icons/js.svg', '<svg xmlns="http://www.w3.org/2000/svg"><circle r="6"/></svg>');
      const i = await app.node(`return require('app/electron/ide-extensions').importFromFolder(${J(src)}, 'made up');`); ok(i.ok !== false, 'taken in', i); const l = await call('A.ideExtLoad()'); const one = l.iconThemes.find((t) => /six/i.test(J(t))); ok(one, 'in the list', l.iconThemes); const key = J(one.key || one.id);
      const r = await fine(`A.ideExtIconTheme(${key})`); assert.strictEqual(r.label, 'Six pictures'); ok(J(r.theme).includes('_js'), 'what belongs to what', r.theme); const g = await fine(`A.ideExtIcons(${key}, ['_js'])`); assert.match(String(g.icons._js), /^data:image\/svg/); await app.node(`return require('app/electron/ide-extensions').remove(${J(i.id)});`);
    }],
    ['the recap under an answer comes from the small AI of the account', async () => {
      acct.on = true; try {
        await fine(`A.licensePassword('alice@example.test', ${J(acct.password)})`); await app.node("require('app/electron/akron-tiny')._resetBackoff(); return true;"); const far = J({ baseURL: 'https://ai.example.test/v1', apiKey: 'none', model: 'made-up-1' }); const n = acct.heard.length;
        const r = await fine(`A.replyRecap({ recent: 'I planted six tomatoes. My key is ${['sk', 'proj', 'a'.repeat(40)].join('-')}.', withSummary: true, provider: ${far} })`); ok(r.local && r.summary === 'Six tomatoes are planted.' && r.prompts.length === 3, 'the recap', r);
        const went = acct.heard.slice(n).filter((h) => h.p === '/api/app/tiny/complete'); assert.strictEqual(went.length, 1); assert.ok(J(went[0].b).includes('six tomatoes') && !J(went[0].b).includes('aaaaaaaaaaaaaaaa'), 'a key in the text does not leave this computer'); ok((await call(`A.replyRecap({ recent: 'I planted six tomatoes.', provider: ${J({ baseURL: ai.url, model: 'made-up-1' })} })`)).ok === false, 'a chat with an AI on this computer stays here', ''); assert.strictEqual(acct.heard.slice(n).filter((h) => h.p === '/api/app/tiny/complete').length, 1);
      } finally { await call('A.licenseSignOut()'); acct.on = false; }
    }],
    ['a question of the chat is allowed from the phone, by its short number', async () => {
      const came = []; const s = require('http').createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; came.push(b); r.end('{}'); }); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const f = at('phone.txt').replace(/\\/g, '/'); const written = () => fs.readFileSync(at('phone.txt'), 'utf8').replace(/\0/g, ''); // PowerShell writes two bytes for a letter
      const mode = async (m) => { await yes(() => call(`A.setSettings({ permissionMode: '${m}', uiState: { permissions: '${m}' } })`)); await app.page(`localStorage.setItem('autobot:permissions', ${J(m === 'auto' ? '"auto"' : m)}); setTimeout(() => location.reload(), 50); true`); await sleep(1500); await loaded(); };
      try {
        await call(`A.pushSaveConfig({ enabled: true, ntfy: { enabled: true, topicUrl: 'http://127.0.0.1:${s.address().port}/six' } })`); await mode('ask'); await fresh(); const order = (w) => `DO Bash ${J({ command: `echo ${w} >> "${f}"`, description: 'writes' })}`; const number = async () => { const t = await until(() => came.find((b) => /approve [0-9a-f]{6,}/.test(b)), 'the message on the phone', 30000).catch(async (e) => { throw new Error(`${e.message}; the page: ${(await app.page('document.body.innerText.slice(-500)')).replace(/\s+/g, ' ')}; kept: ${J((await call('A.pushGetConfig()')) || '').slice(0, 300)}; came: ${J(came).slice(0, 200)}`); }); came.length = 0; return /approve ([0-9a-f]{6,})/.exec(t)[1]; };
        await send(order('one')); const a = await number(); await sleep(400); assert.ok(!fs.existsSync(at('phone.txt')), 'it ran before the answer'); await fine(`A.pushCommand('approve ${a}')`); await until(() => fs.existsSync(at('phone.txt')) && /one/.test(written()), 'it runs after the yes', 30000);
        ok((await call(`A.pushCommand('approve ${a}')`)).ok === false, 'a number counts once', a); await sleep(2500); await loaded(); await send(order('two')); const b = await number(); await fine(`A.pushCommand('deny ${b} not now')`); await sleep(2500); assert.ok(!/two/.test(written()), 'it ran after a no');
      } finally { await call('A.pushSaveConfig({ enabled: false, ntfy: { enabled: false } })'); await mode('auto'); s.close(); s.closeAllConnections(); }
    }]);

  F('Fetched, used and taken back, on a machine that is thrown away',
    ['an AI program goes up to the newest version and back to the one before', async () => {
      // The one before is the maker's own earlier version, from the same place and with the maker's own check sum; only the question "which is the newest?" is answered with it, once.
      const { platform, arch } = process; const tail = platform === 'darwin' ? `darwin-${arch}` : platform === 'win32' ? `win32-${arch}` : `linux-${arch}`; const id = 'claude-code'; const from = `https://registry.npmjs.org/@anthropic-ai/claude-code-${tail}`; const R = "const R = require('app/electron/runtimes'); const d = R.DESCRIPTORS.find((o) => o.id === 'claude-code');";
      const all = await (await fetch(from, { headers: { accept: 'application/vnd.npm.install-v1+json' } })).json(); const num = (v) => v.split('.').map(Number); const sorted = Object.keys(all.versions).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort((a, b) => { const [q, w] = [num(a), num(b)]; return q[0] - w[0] || q[1] - w[1] || q[2] - w[2]; }); const newest = all['dist-tags'].latest; const older = sorted[sorted.indexOf(newest) - 1]; const o = all.versions[older].dist;
      await app.node(`${R} globalThis.__meta = d.meta; d.meta = async () => (${J({ version: older, url: o.tarball, integrity: o.integrity, kind: 'tgz' })}); return true;`); try { const r = await fine(`A.runtimesUpdate('${id}', true)`, { ms: 300000 }); ok(r.version === older || J(r).includes(older), 'the older one', { version: r.version }); } finally { await app.node(`${R} d.meta = globalThis.__meta; return true;`); }
      const says = async () => { const r = await fine(`A.runtimeResolve('${id}')`); ok(r.source === 'installed' && r.bin, 'where it lies', r); return execFileSync(r.bin, ['--version'], { encoding: 'utf8', timeout: 60000, env: { ...process.env, HOME: app.home, USERPROFILE: app.home } }).trim(); };
      assert.ok((await says()).includes(older)); await fine(`A.runtimesUpdate('${id}', false)`, { ms: 300000 }); assert.ok((await says()).includes(newest), 'the newest one runs'); const lies = fs.readdirSync(path.join(path.dirname(path.dirname((await call(`A.runtimeResolve('${id}')`)).bin)), '..')); const b = await fine(`A.runtimesRollback('${id}')`, { ms: 60000 }).catch((e) => { throw new Error(`${lies.join(' ')}; ${e.message}`); }); assert.strictEqual(b.version, older); assert.ok((await says()).includes(older), 'the one before runs again');
      const no = await call(`A.runtimesRollback('${id}')`); ok(no.ok === false && /no previous version/.test(no.error), 'there is none before that', { error: no.error }); await fine(`A.runtimesUpdate('${id}', false)`, { ms: 300000 }); assert.ok((await says()).includes(newest), 'and up again when a person asks for it'); return `${older} and ${newest}`;
    }, net],
    ['a language server with one click', async () => {
      const r = await fine("A.depsInstallLsp('python')", { ms: 240000 }); ok(fs.existsSync(r.path) && r.version && /^sha512-/.test(r.integrity), 'it lies there, checked', { path: r.path, version: r.version }); const l = await call('A.depsStatus()'); const one = l.lspServers.find((i) => i.id === 'python'); ok(one && one.installed && one.installedVersion === r.version, 'and the list says so', one); return r.version;
    }, net],
    ['the reverse-engineering kit is put in, connected, and looks at itself', async () => {
      const first = await fine('A.reaConnect()', { ms: 120000 }); ok(first.status.connected && first.status.toolCount > 20, 'its tools, before a person puts it in', first.status);
      const i = await fine('A.reaInstall()', { ms: 240000 }); ok(i.status.available && i.status.version, 'put in', i.status); const c = await fine('A.reaConnect()', { ms: 120000 }); ok(c.status.connected && c.status.toolCount > 20, 'its tools', c.status); const s = await call('A.reaStatus()'); ok(s.ok && s.connected, 'its page says so', s);
      const d = await call('A.reaDoctor()', { ms: 250000 }); ok(d.ok === true && /^REA works\./.test(d.output), 'what it finds', d); const id = (await call('A.mcpStatus()')); ok(J(id).includes('rea'), 'in the list of servers', ''); return `${s.version}, ${s.toolCount} tools, doctor ${d.exitCode}: ${d.output.replace(/\s+/g, ' ').slice(0, 90)}`;
    }, net],
    ...(process.platform === 'linux' && process.arch === 'x64' ? [['the kit works with one of its big helpers: Rizin takes a program of this computer apart', async () => {
      // Rizin itself, from its makers and with their check sum, laid beside the programs that the app finds; the app is not started again.
      const v = '0.9.1'; const sum = '9102249a9f0b6319c5334a2e5cf8d9cc3f2035e1d3def027c41f6a90f647e8cf'; const b = Buffer.from(await (await fetch(`https://github.com/rizinorg/rizin/releases/download/v${v}/rizin-v${v}-static-x86_64.tar.xz`)).arrayBuffer()); assert.strictEqual(require('crypto').createHash('sha256').update(b).digest('hex'), sum);
      const dir = path.join(home, 'rizin'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'r.tar.xz'), b); execFileSync('tar', ['-xJf', 'r.tar.xz'], { cwd: dir, timeout: 180000 }); const all = fs.readdirSync(dir, { recursive: true }).map(String); const bin = all.find((n) => /(^|\/)bin\/rizin$/.test(n)); assert.ok(bin, all.slice(0, 20).join(' ')); fs.symlinkSync(path.join(dir, bin), path.join(home, 'made-up-tools', 'rizin'));
      const r = await call(`A.mcpCallTool('rea', 'execute_rizin_command', { path: '/usr/bin/true', command: 'iI' })`, { ms: 120000 }); ok(r.ok && /x86/.test(J(r)) && /elf/i.test(J(r)), 'what Rizin says of the program', r); return J(r).replace(/\s+/g, ' ').slice(0, 160);
    }, net]] : []),
    ...(process.platform === 'linux' ? [['an answer is read aloud, and it is heard', async () => {
      // A loudspeaker that only keeps what it is given: PulseAudio's empty output and its ear.
      const run = (c, a) => execFileSync(c, a, { encoding: 'utf8', timeout: 20000, env: app.env, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); // with the surroundings of the app, so that both find the same one
      run('pulseaudio', ['--start', '--exit-idle-time=-1']); const wav = at('heard.raw'); let ear = null;
      try {
        run('pactl', ['load-module', 'module-null-sink', 'sink_name=six']); run('pactl', ['set-default-sink', 'six']); ear = spawn('parec', ['--device=six.monitor', '--format=s16le', '--rate=16000', '--channels=1'], { env: app.env, stdio: ['ignore', fs.openSync(wav, 'w'), 'ignore'] }); await sleep(800);
        const t = Date.now(); const r = await fine("A.speak('My garden needs six hours of sun.')", { ms: 60000 }); const took = Date.now() - t; await sleep(800); ear.kill(); const b = fs.readFileSync(wav); let loud = 0; for (let i = 0; i + 1 < b.length; i += 2) if (Math.abs(b.readInt16LE(i)) > 1000) loud += 1; ok(loud > 4000 && took > 1000, 'something was heard', { loud, took, bytes: b.length, r });
        const long = call("A.speak('One two three four five six seven eight nine ten. One two three four five six seven eight nine ten. One two three four five six seven eight nine ten.')", { ms: 60000 }); await sleep(1200); const t2 = Date.now(); await call('A.stopSpeak()'); const s = await long; ok(s.stopped && Date.now() - t2 < 2000, 'and is silent at once when it is stopped', s); return `${r.engine}, ${took} ms, ${loud} loud samples`;
      } finally { if (ear) ear.kill(); try { run('pulseaudio', ['--kill']); } catch (_) { /* it was not there */ } }
    }, net]] : []));
  return stops;
};
