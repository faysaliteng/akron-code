#!/usr/bin/env node
'use strict';
// The main things, on a running test build, unseen and in a sealed home: start, open a project, chat with a made-up
// local AI, edit a file, terminal, settings, quit. (docs/RUST-PORT.md, "Driving a test build")
//   node scripts/tauri/smoke.js <program> [--json out.json] [--shots <folder>] [--show]
const fs = require('fs');
const http = require('http');
const path = require('path');
const { launch, sleep } = require('./drive');

const ANSWER = 'The made-up AI says: forty-two.';

/** An OpenAI-compatible server on this computer that always gives the same answer. */
function madeUpAi() {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (/\/models$/.test(req.url)) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ object: 'list', data: [{ id: 'made-up-1', object: 'model' }] })); return; }
      if (!/chat\/completions$/.test(req.url)) { res.statusCode = 404; res.end('{}'); return; }
      const q = JSON.parse(body || '{}'); asked.push(q);
      const base = { id: 'x', created: 1, model: 'made-up-1' };
      if (!q.stream) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: ANSWER }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 } })); return; }
      res.setHeader('content-type', 'text/event-stream');
      for (const w of ANSWER.split(/(?<= )/)) res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: w }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 } })}\n\ndata: [DONE]\n\n`);
      res.end();
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}/v1`, asked, close: () => server.close() })));
}

async function smoke(bin, { show = false, shots = '' } = {}) {
  const results = []; const t0 = Date.now();
  const ai = await madeUpAi();
  const app = await launch({ bin, unseen: !show });
  const step = async (name, fn) => {
    const t = Date.now();
    try { const note = await fn(); results.push({ name, ok: true, ms: Date.now() - t, note: note || '' }); } catch (e) {
      const seen = await app.page("document.title + ' | ' + location.href + ' | ' + document.body.innerText.replace(/\\s+/g, ' ').slice(0, 700)").catch((x) => `the page does not answer: ${x.message.split('\n')[0]}`);
      results.push({ name, ok: false, ms: Date.now() - t, note: String(e.message || e).split('\n').slice(0, 3).join(' | '), seen });
    }
    if (shots && app.pid) { try { app.shot(path.join(shots, `${results.length}.png`)); } catch (e) { console.log(`     no picture: ${e.message.split('\n')[0]}`); } }
    const r = results[results.length - 1]; console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name} (${r.ms} ms)${r.note ? ` ${r.note}` : ''}${r.seen ? `\n     the page shows: ${r.seen}` : ''}`);
  };
  const project = path.join(app.home, 'my-project');
  fs.mkdirSync(project, { recursive: true }); fs.writeFileSync(path.join(project, 'hello.js'), 'const a = 1;\n');
  try {
    await step('the page is there', async () => { await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 30000 }); return `${Date.now() - t0} ms after the start`; });
    await step('window.autobot reaches the back end', async () => { const v = await app.page('window.autobot.getVersion()'); if (!/^\d/.test(String((v && v.version) || v))) throw new Error(JSON.stringify(v)); return JSON.stringify(v); });
    await step('a made-up local AI is set, the page is loaded again', async () => {
      await app.page(`localStorage.setItem('autobot:provider', ${JSON.stringify(JSON.stringify({ baseURL: ai.url, apiKey: 'none', model: 'made-up-1', routingMode: 'direct' }))}); setTimeout(() => location.reload(), 50); true`);
      await sleep(1500);
      await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0");
    });
    await step('first-run setup can be left', async () => {
      const there = await app.until("document.querySelector('[data-testid=first-run]')", { ms: 5000 }).catch(() => false);
      if (!there) return 'not shown';
      await app.page("__t.click(document.querySelector('[aria-label=\"Skip setup\"]') || __t.byText('Skip')); true");
      await app.click('Skip', { ms: 3000 }).catch(() => {});
      await app.until("!document.querySelector('[data-testid=first-run]')", { ms: 5000 });
      return 'skipped';
    });
    await step('a message gets the answer of the made-up AI', async () => {
      await app.until("document.querySelector('textarea[aria-label=Message]')");
      await app.page("__t.type(document.querySelector('textarea[aria-label=Message]'), 'What is six times seven?')");
      await app.page("__t.key(document.querySelector('textarea[aria-label=Message]'), 'Enter'); true");
      await app.until(`document.body.innerText.includes(${JSON.stringify(ANSWER)})`, { ms: 40000, what: 'the answer on the page' });
      return `${ai.asked.length} requests`;
    });
    await step('a terminal runs a command', async () => {
      const out = await app.page(`(async () => { let text = ''; const off = window.autobot.onIdePtyData((m) => { text += (m && m.data) || ''; }); const s = await window.autobot.idePtyCreate({ cwd: ${JSON.stringify(project)}, cols: 80, rows: 24 }); const id = s && (s.id || (s.session && s.session.id)); if (!id) return JSON.stringify(s); await new Promise((r) => setTimeout(r, 1500)); await window.autobot.idePtyWrite({ id, data: 'echo pty-$((6*7)); tput cols\\r' }); for (let i = 0; i < 80 && !/pty-42/.test(text); i++) await new Promise((r) => setTimeout(r, 100)); await window.autobot.idePtyKill({ id }); if (typeof off === 'function') off(); return text; })()`);
      if (!/pty-42/.test(out)) throw new Error(`no output: ${String(out).slice(-300)}`);
    });
    await step('a file is read and written', async () => {
      const r = await app.page(`(async () => { const a = await window.autobot.ideReadFile({ root: ${JSON.stringify(project)}, cwd: ${JSON.stringify(project)}, path: 'hello.js' }); const b = await window.autobot.ideWriteFile({ root: ${JSON.stringify(project)}, cwd: ${JSON.stringify(project)}, path: 'hello.js', content: 'const a = 2;\\n' }); return JSON.stringify([a, b]); })()`);
      const now = fs.readFileSync(path.join(project, 'hello.js'), 'utf8');
      if (now !== 'const a = 2;\n') throw new Error(r.slice(0, 300));
    });
    await step('settings open', async () => {
      await app.page("__t.click(document.querySelector('[aria-label=Settings]')); true");
      await app.until("document.querySelector('.settings-modal')", { ms: 8000 });
      return `${await app.page("document.querySelector('.settings-modal').innerText.length")} characters`;
    });
  } finally {
    const log = app.log();
    await step('quits by itself', async () => { if (!(await app.quit())) throw new Error('had to be ended'); });
    ai.close();
    results.log = log;
  }
  return results;
}

module.exports = { smoke, madeUpAi, ANSWER };
if (require.main === module) {
  const a = process.argv.slice(2); const j = a.indexOf('--json');
  smoke(path.resolve(a[0]), { show: a.includes('--show'), shots: a.includes('--shots') ? a[a.indexOf('--shots') + 1] : '' }).then((r) => {
    if (j >= 0) fs.writeFileSync(a[j + 1], JSON.stringify({ results: [...r], log: r.log }, null, 1));
    console.log(`${r.filter((x) => x.ok).length} of ${r.length}`);
    process.exit(r.every((x) => x.ok) ? 0 : 1);
  }, (e) => { console.error(e.message); process.exit(1); });
}
