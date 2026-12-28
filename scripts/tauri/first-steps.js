#!/usr/bin/env node
'use strict';
// What a person does first, in the visible interface: the first-run setup page by page, then a project is opened, a file
// is changed in the editor, a command typed into the terminal. On a test build, unseen, in a sealed home of its own.
//   node scripts/tauri/first-steps.js <program> setup|project|user|chats [--shots <folder>] [--show]
// --show: the window stands on the screen, for a computer nobody sits at (.github/workflows/rust-builds.yml). System dialogs
// are answered by the script either way.
// user: somebody who has used the Electron version until now (made-up-user.js). Nothing of theirs may be missing.
// chats: the same person searches the old chats, writes a new one with a made-up AI, quits, and comes back.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, sleep } = require('./drive');

const shown = process.argv.includes('--show'); const mac = process.platform === 'darwin'; const win = process.platform === 'win32';
const how = { unseen: !shown, env: shown ? { AKRON_DRIVE_HOLD: '1' } : {} };

async function run(bin, which, shots) {
  const results = [];
  const step = async (app, name, fn) => {
    const t = Date.now(); let r;
    try { r = { name, ok: true, note: (await fn()) || '' }; } catch (e) {
      const seen = await app.page("document.body.innerText.replace(/\\s+/g, ' ').slice(0, 900)").catch((x) => `the page does not answer: ${x.message.split('\n')[0]}`);
      r = { name, ok: false, note: String(e.message || e).split('\n').slice(0, 3).join(' | '), seen };
    }
    results.push(r);
    if (shots) { try { app.shot(path.join(shots, `${which}-${results.length}.png`)); } catch (e) { console.log(`     no picture: ${e.message.split('\n')[0]}`); } }
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${name} (${Date.now() - t} ms) ${r.note}${r.seen ? `\n     the page shows: ${r.seen}` : ''}`);
  };
  let home = null; let had = null;
  if (which === 'user' || which === 'chats') {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-user-')));
    const { sealedEnv } = require('../../test/helpers/sealed-env');
    const env = sealedEnv(process.env, { root: home, realHome: os.homedir() }); // the same folders that launch() gives the app
    had = await require('./made-up-user').fill(env.HOME, env.AUTOBOT_HOME);
    if (had.userData !== path.join(home, 'userdata')) fs.renameSync(had.userData, path.join(home, 'userdata')); // where the test build looks (drive.js)
  }
  let app = await launch({ ...how, bin, asPerson: which !== 'project', home });
  const project = path.join(app.home, 'my-project');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'hello.js'), 'const a = 1;\n'); fs.writeFileSync(path.join(project, 'src', 'other.js'), 'module.exports = 2;\n');
  const title = "document.querySelector('#fr-title')";
  const chat = "document.querySelector('textarea[aria-label=Message]')";
  const opens = async (name, ...texts) => {
    await app.until(`__t.all('*').some((x) => x.children.length === 0 && x.textContent.trim() === ${JSON.stringify(name)})`, { what: `"${name}" in the list` });
    await app.page(`(() => { __t.click(__t.all('*').find((x) => x.children.length === 0 && x.textContent.trim() === ${JSON.stringify(name)})); return true; })()`);
    for (const t of texts) await app.until(`document.body.innerText.includes(${JSON.stringify(t)})`, { what: `"${t}" on the page` });
  };
  // On the search page: the hit must stand among the results, not in the list of chats beside it.
  const finds = async (q, name) => {
    await app.page("(() => { const b = __t.all('.sidebar button, aside button, button.icon-btn').find((e) => /^Search/.test(e.title || '')); if (!document.querySelector('.searchview') && b) __t.click(b); return true; })()");
    await app.until("document.querySelector('.searchview .search-input')", { what: 'the search page' });
    await app.page(`(() => { const i = document.querySelector('.searchview .search-input'); i.focus(); i.select(); return __t.type(i, ${JSON.stringify(q)}); })()`);
    await app.until(`document.querySelector('.searchview').innerText.includes(${JSON.stringify(name)})`, { ms: 15000, what: `"${name}" among the results for "${q}"` });
  };
  let ai = null;
  try {
    if (which === 'setup') {
      await step(app, 'the setup opens by itself in an empty home', async () => { await app.until("document.querySelector('[data-testid=first-run]')", { ms: 20000 }); return app.page(`${title}.innerText`); });
      await step(app, 'step 1: how chats look', async () => { await app.page("__t.click(__t.all('.fr-card')[0]); true"); await app.until("document.querySelector('.fr-card.on')"); await app.click('Continue', { in: '.fr-nav button' }); });
      await step(app, 'step 2: the agents are listed', async () => {
        await app.until("document.querySelectorAll('.fr-agent').length > 0 && !document.querySelector('.fr-agent[data-state=checking]')", { ms: 20000 });
        return app.page("__t.all('.fr-agent').map((e) => e.querySelector('.fr-agent-name').innerText + ': ' + e.dataset.state).join(', ')");
      });
      await step(app, 'step 2: without an agent that is ready there is no Continue', async () => {
        const free = await app.page("(() => { const b = __t.all('.fr-agent-pick').find((e) => !e.disabled); if (b) __t.click(b); return Boolean(b); })()");
        await sleep(300);
        const on = await app.page("!__t.byText('Continue', '.fr-nav button').disabled");
        if (free !== on) throw new Error(`an agent to pick: ${free}, Continue: ${on}`);
        return free ? 'one could be picked' : 'none is ready in this home, as expected';
      });
      await step(app, 'Set up later asks once and then leaves', async () => {
        await app.click('Set up later', { in: '.fr-foot button' }); await app.until("document.querySelector('.fr-skip')");
        const asks = await app.page("document.querySelector('.fr-skip span').innerText");
        await app.click('Skip', { in: '.fr-skip button' }); await app.until("!document.querySelector('[data-testid=first-run]')"); return asks;
      });
      await step(app, 'it does not come back after a new load', async () => { await app.page('setTimeout(() => location.reload(), 50); true'); await sleep(1500); await app.until("document.querySelector('textarea[aria-label=Message]')", { ms: 30000 }); await sleep(1500); if (await app.page("Boolean(document.querySelector('[data-testid=first-run]'))")) throw new Error('it is open again'); });
    } else if (which === 'user') {
      await step(app, 'the setup does not come again', async () => { await app.until("document.querySelector('textarea[aria-label=Message]')", { ms: 30000 }); await sleep(1500); if (await app.page("Boolean(document.querySelector('[data-testid=first-run]'))")) throw new Error('it is open'); });
      await step(app, 'the settings the page kept are there', async () => {
        const now = await app.page(`Object.fromEntries(${JSON.stringify(Object.keys(had.page))}.map((k) => [k, localStorage.getItem(k)]))`);
        for (const [k, v] of Object.entries(had.page)) if (now[k] !== v) throw new Error(`${k} is ${now[k]}, was ${v}`);
        const said = JSON.parse(fs.readFileSync(path.join(home, 'userdata', 'page-storage.json'), 'utf8')); return `${said.set} taken over, ${said.kept} kept, no room for ${said.full.length}`;
      });
      for (const [, title, q, a] of had.chats) await step(app, `the chat "${title}" is in the list and opens with its messages`, async () => {
        await opens(title, q, a);
      });
      await step(app, 'a chat that only the page had kept is in the list too', async () => { await opens(had.pageChat, 'All right.'); });
      await step(app, 'the key and the project are there, and the key can be opened', async () => {
        const r = await app.node(`const s = require('app/electron/store.js').getSettings(); return { key: (s.providerKeys || {}).openai, ui: s.uiState }`);
        if (r.key !== had.key) throw new Error('the key is not the one that was saved');
        if (r.ui.activeProject !== had.project || !r.ui.projects.includes(had.project) || r.ui.permissions !== 'ask') throw new Error(JSON.stringify(r.ui));
      });
    } else if (which === 'chats') {
      const { madeUpAi, ANSWER } = require('./smoke'); ai = await madeUpAi();
      const [[, garden, , sun], [, bangla, , thanks]] = had.chats;
      await step(app, 'the old chats open', async () => { await app.until(chat, { ms: 30000 }); await opens(garden, sun); await opens(bangla, thanks); });
      await step(app, 'the chats are kept by the Rust library', async () => { if (!await app.node("return Boolean(require('app/electron/native').area('db'))")) throw new Error('the library is not there'); });
      await step(app, 'the search finds words inside old chats', async () => { await finds('tomatoes', garden); await finds(thanks, bangla); });
      await step(app, 'a new chat gets an answer', async () => {
        await app.choose({ baseURL: ai.url, apiKey: 'none', model: 'made-up-1', routingMode: 'direct' }); await app.until(chat, { ms: 30000 });
        await app.click('New chat', { ms: 8000 }).catch(() => {}); await app.until(chat);
        await app.page(`__t.type(${chat}, 'Remember the word marmalade')`); await app.page(`__t.key(${chat}, 'Enter'); true`);
        await app.until(`document.body.innerText.includes(${JSON.stringify(ANSWER)})`, { ms: 40000, what: 'the answer on the page' }); return `${ai.asked.length} requests`;
      });
      await sleep(200); // sooner than the page's own save to the library (1.5 s): the next start has to make up for it
      await app.page("localStorage.setItem('akron.test.last', 'six'); true"); // the very last thing it keeps
      await step(app, 'the app quits by itself', async () => { if (!await app.quit()) throw new Error('it had to be ended'); });
      app = await launch({ ...how, bin, asPerson: true, home });
      await step(app, 'after a new start all chats are there', async () => { await app.until(chat, { ms: 30000 }); await opens(garden, sun); await opens(bangla, thanks); await opens(had.pageChat, 'All right.'); });
      await step(app, 'what the page kept in its last moment is there', async () => { const v = await app.page("localStorage.getItem('akron.test.last')"); if (v !== 'six') throw new Error(`it is ${v}`); });
      await step(app, 'the search finds the new chat, and it opens with question and answer', async () => {
        await finds('marmalade', 'marmalade');
        let n = []; for (let i = 0; i < 50 && n.length !== 4; i++) { if (i) await sleep(100); n = await app.node("return require('app/electron/session-db.js').listConversations().then((l) => (l.conversations || l.items || l).map((c) => c.title))"); }
        if (n.length !== 4) throw new Error(`${n.length} chats: ${n.join(', ')}`);
        const mine = n.find((t) => ![garden, bangla, had.pageChat].includes(t)); await opens(mine, 'Remember the word marmalade', ANSWER); return mine;
      });
    } else {
      await step(app, 'the chat is there', async () => { await app.until("document.querySelector('textarea[aria-label=Message]')", { ms: 30000 }); });
      await step(app, 'Change asks for a folder, and the chat takes it', async () => {
        await app.held(); await app.answer('dialog.open', { canceled: false, filePaths: [project] });
        await app.click('Change', { ms: 8000 });
        const until = Date.now() + 8000; let asked = [];
        while (!asked.length && Date.now() < until) { asked = (await app.held()).filter((h) => h.op === 'dialog.open'); if (!asked.length) { await app.page("(() => { const b = __t.byText('Browse…') || __t.byText('Choose folder…') || __t.byText('Open folder…'); if (b) __t.click(b); return Boolean(b); })()"); await sleep(300); } }
        if (!asked.length) throw new Error('no folder was asked for');
        await app.until("document.body.innerText.includes('my-project')");
      });
      await step(app, 'the IDE shows the files of the project', async () => { await app.click('IDE'); await app.until("__t.all('*').some((e) => e.children.length === 0 && e.textContent.trim() === 'hello.js')", { ms: 20000 }); });
      await step(app, 'a click opens the file in the editor', async () => {
        await app.page("(() => { const e = __t.all('*').find((x) => x.children.length === 0 && x.textContent.trim() === 'hello.js'); __t.click(e); return true; })()");
        await app.until("[...document.querySelectorAll('.view-lines,.cm-content,textarea')].some((e) => (e.innerText || e.value || '').replace(/\\u00a0/g, ' ').includes('const a = 1;'))", { ms: 25000 });
      });
      await step(app, 'typing changes it, and saving writes it to the disk', async () => {
        await app.page("(() => { const i = document.querySelector('.monaco-editor textarea.inputarea, .monaco-editor .native-edit-context, .cm-content'); if (!i) throw new Error('no editor to type into'); i.focus(); return __t.type(i, 'let b = 3; '); })()");
        await sleep(400);
        await app.page(`__t.key(document.activeElement, 's', { ${mac ? 'metaKey' : 'ctrlKey'}: true, code: 'KeyS' }); true`);
        const until = Date.now() + 8000;
        while (Date.now() < until && !fs.readFileSync(path.join(project, 'hello.js'), 'utf8').includes('let b = 3;')) await sleep(150);
        const now = fs.readFileSync(path.join(project, 'hello.js'), 'utf8'); if (!now.includes('let b = 3;') || !now.includes('const a = 1;')) throw new Error(`the file is ${JSON.stringify(now)}`);
        return JSON.stringify(now);
      });
      await step(app, 'a file made outside appears in the list', async () => { fs.writeFileSync(path.join(project, 'made-outside.txt'), 'x'); await app.until("__t.all('*').some((e) => e.children.length === 0 && e.textContent.trim() === 'made-outside.txt')", { ms: 15000 }); });
      await step(app, 'a command typed into the terminal runs', async () => {
        await app.until("document.querySelector('.xterm-helper-textarea')", { ms: 20000 }); await sleep(1500); // the IDE has it open below the editor
        await app.page(`(() => { const x = __t.all('.xterm').pop(); const i = x.querySelector('.xterm-helper-textarea'); i.focus(); return __t.type(i, ${JSON.stringify(win ? 'Set-Content typed.txt "$(6*7)-typed"' : 'echo $((6*7))-typed > typed.txt')}); })()`);
        await app.page("__t.key(__t.all('.xterm').pop().querySelector('.xterm-helper-textarea'), 'Enter'); true");
        const places = () => [project, app.home, path.join(app.home, 'Akron Bot')].map((d) => path.join(d, 'typed.txt')).find((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim() === '42-typed');
        const until = Date.now() + 10000; while (Date.now() < until && !places()) await sleep(150);
        if (!places()) throw new Error('the command left no trace'); return `ran in ${path.basename(path.dirname(places()))}`;
      });
      const asks = async () => { const texts = []; const until = Date.now() + 10000; while (texts.length < 2 && Date.now() < until) { texts.push(...(await app.held()).filter((h) => h.op === 'dialog.message').map((h) => JSON.stringify(h.a))); await sleep(150); } return texts; };
      await step(app, 'a file that is not saved holds the window and the whole app back, and nothing is lost', async () => {
        await app.held(); await app.answer('dialog.message', { response: 0, checkboxChecked: false });
        await app.page("(() => { const i = document.querySelector('.monaco-editor textarea.inputarea, .monaco-editor .native-edit-context, .cm-content'); i.focus(); return __t.type(i, 'let c = 4; '); })()"); await sleep(400);
        for (const how of ["electron.BrowserWindow.getAllWindows()[0].close()", 'electron.app.quit()']) {
          await app.node(`${how}; return 1`); const t = await asks();
          if (t.length !== 2 || !/Save changes to hello\.js before closing/.test(t[0]) || !/Unsaved changes to hello\.js will be lost/.test(t[1])) throw new Error(`${how}: asked ${t.length} times: ${t.join(' ').slice(0, 300)}`);
          await sleep(500); if (!(await app.windows()).length) throw new Error(`${how}: the window is gone`);
          if (!await app.page("[...document.querySelectorAll('.view-lines,.cm-content,textarea')].some((e) => (e.innerText || e.value || '').replace(/\\u00a0/g, ' ').includes('let c = 4;'))")) throw new Error(`${how}: the text is gone`);
        }
        if (fs.readFileSync(path.join(project, 'hello.js'), 'utf8').includes('let c = 4;')) throw new Error('it was saved without a yes');
      });
      await step(app, 'with a yes it is saved, and then the window closes', async () => {
        await app.held(); await app.answer('dialog.message', { response: 1, checkboxChecked: false });
        await app.node('electron.BrowserWindow.getAllWindows()[0].close(); return 1');
        const until = Date.now() + 12000; let left = 1; while (left && Date.now() < until) { await sleep(200); left = await Promise.race([app.windows().then((w) => w.length, () => 0), sleep(3000).then(() => 0)]); }
        const now = fs.readFileSync(path.join(project, 'hello.js'), 'utf8'); if (!now.includes('let c = 4;')) throw new Error(`the file is ${JSON.stringify(now)}`); if (left) throw new Error('the window is still there');
      });
    }
  } finally { await app.quit(); if (ai) ai.close(); if (home) { require('./drive').endHosts(home); await sleep(300); } if (home) fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  console.log(`${results.filter((r) => r.ok).length} of ${results.length}`);
  return results.every((r) => r.ok);
}

const a = process.argv.slice(2); const i = a.indexOf('--shots'); const shots = i >= 0 ? path.resolve(a[i + 1]) : '';
if (!a[0] || !['setup', 'project', 'user', 'chats'].includes(a[1])) { console.error('usage: first-steps.js <program> setup|project|user|chats [--shots <folder>]'); process.exit(2); }
if (shots) fs.mkdirSync(shots, { recursive: true });
run(path.resolve(a[0]), a[1], shots).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.stack); process.exit(1); });
