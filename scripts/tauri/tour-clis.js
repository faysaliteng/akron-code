'use strict';
// tour.js <program> --clis '<list>': the real command line agents of this computer, inside the app, each with a few small
// questions on the plan that its person has. The list is JSON: [{ "name", "oauthProvider", "bin", "model" }, …]; `bin` is the
// maker's own program, started unchanged. The app itself stays in its made-up home; only the agent finds the person's sign-in.
// On GitHub's machines nobody is signed in: there the same walk is done with a made-up program (made-up-claude.js, "madeUp": true).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A program of the same name that gives the agent its own home again: the sign-in lies there. */
function wrapped(dir, { bin }) {
  const f = path.join(dir, path.basename(bin));
  fs.writeFileSync(f, `#!/bin/bash\nfor v in $(compgen -e | grep -E '^(CLAUDE|CLAUDECODE|CODEX_|GEMINI_|GROK_|OPENCODE|XDG_|CFFIXED)'); do case "$v" in CLAUDE_CODE_MAX_OUTPUT_TOKENS) ;; *) unset "$v";; esac; done\nexport HOME=${J(os.userInfo().homedir)} USER=${J(os.userInfo().username)} LOGNAME=${J(os.userInfo().username)} PATH=${J(`${path.dirname(bin)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`)}\n[ -z "$AKRON_CLI_LOG" ] || { echo "== $(date +%T) $0"; compgen -e | tr '\\n' ' '; echo; echo "$*" | cut -c1-1500; } >> "$AKRON_CLI_LOG"\nexec ${J(bin)} "$@"\n`, { mode: 0o755 });
  return f;
}

module.exports = (list) => (x) => {
  const { app, P, at, until, write, send, loaded, call, box } = x; const stops = [];
  const last = "(() => { const all = [...document.querySelectorAll('.msg.assistant, .message.assistant, [data-role=assistant]')]; return all.length ? all[all.length - 1].innerText : document.body.innerText.slice(-1500); })()";
  const busy = "Boolean(document.querySelector('.inputbar [aria-label^=Stop],.inputbar [title^=Stop]'))";
  const ask = async (text, test, ms = 120000) => {
    const t = Date.now(); await send(text); let first = 0; await app.until(busy, { ms: 10000 }).catch(() => {});
    const end = Date.now() + ms; let said = ''; for (;;) { said = String(await app.page(last)); if (!first && test.test(said)) first = Date.now() - t; if (first && !(await app.page(busy))) return { said, first }; if (Date.now() > end || (!first && Date.now() - t > 6000 && !(await app.page(busy)))) break; await sleep(150); }
    throw new Error(`it said: ${said.replace(/\s+/g, ' ').slice(-500)}`);
  };
  const some = (process.env.AKRON_CLI_ONLY || '').split(',').filter(Boolean); // e.g. 'answers,file'
  /** Where the time of the last answer went, by the app's own record (AKRON_CLI_STAGES=1). */
  const stages = async () => { if (!process.env.AKRON_CLI_STAGES) return ''; const l = (await call('A.debugLogGet(80)')).entries || []; const from = l.map((r) => J(r.detail || '')).lastIndexOf('"start +0ms"'); return ` ${l.slice(Math.max(0, from)).map((r) => `${String(r.ts).slice(17, 23)} ${r.category}/${r.event} ${J(r.detail || '').slice(0, 130)}`).join(' ; ')}`; };
  const newChat = async () => { await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /^New (chat|session)/i.test(e.title || e.getAttribute('aria-label') || e.textContent.trim())); if (b) __t.click(b); return Boolean(b); })()"); await sleep(500); };
  const allow = () => app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /Yes, allow this time/.test(e.textContent)); if (b) __t.click(b); return true; })()");
  const here = () => app.page("(document.querySelector('.proj-conv-row[aria-current=page]') || { dataset: {} }).dataset.convId || ''"); const open = async (id) => { await app.page(`__t.click(document.querySelector('[data-conv-id=${J(id)}]')); true`); await until(async () => (await here()) === id, 'the other chat'); await sleep(500); };
  const plain = (s) => String(s).replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '');
  /** The terminal of the open chat, with words typed in the chat's box beforehand; gives what its program draws. */
  const terminal = async (words) => {
    await app.page("window.__pty = window.__pty || (window.autobot.onIdePtyData((e) => { window.__pty[e.id] = ((window.__pty[e.id] || '') + e.data).slice(-200000); window.__ptyLast = e.id; }), {}); window.__ptyLast = null; true");
    await write(words); await app.page("if (!document.querySelector('[data-testid=conv-terms-mine]')) __t.click(document.querySelector('[data-testid=chat-terminal-btn]')); true");
    await app.until("document.querySelector('[data-testid=conv-terms-mine]')", { ms: 10000 }); await app.page("__t.click(document.querySelector('[data-testid=conv-terms-mine]')); true"); await app.until('window.__ptyLast', { ms: 30000, what: 'the terminal draws' });
    return async () => plain(await app.page("window.__pty[window.__ptyLast] || ''"));
  };
  const shut = async () => { await app.page("if (window.__ptyLast) window.autobot.idePtyKill({ id: window.__ptyLast }); __t.click(document.querySelector('[data-testid=chat-terminal-btn]')); true"); await sleep(1000); };
  const note = () => app.page("(document.querySelector('.agent-term-note') || { innerText: '' }).innerText");
  for (const c of list) {
    const checks = []; let long = ''; // the chat that went on in the terminal
    checks.push(['is found, answers in a new chat', async () => {
      await app.page(`localStorage.setItem('autobot:provider', ${J(J({ oauthProvider: c.oauthProvider, transport: c.transport || c.oauthProvider, cliId: c.cliId || c.name, cliMode: true, model: c.model || '', routingMode: 'direct', ...(c.baseURL ? { oauthProvider: '', transport: '', cliId: '', cliMode: false, baseURL: c.baseURL, apiKey: 'none' } : {}) }))}); setTimeout(() => location.reload(), 50); true`); await sleep(1500); await loaded();
      await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /^New (chat|session)/i.test(e.title || e.getAttribute('aria-label') || e.textContent.trim())); if (b) __t.click(b); return Boolean(b); })()"); await sleep(500); await send(`/add-dir ${P}`); await sleep(1200);
      const r = await ask('What is 17 times 3? Answer with the number only.', /\b51\b/); return `51 after ${r.first} ms${await stages()}`;
    }]);
    checks.push(['remembers what was said', async () => { const r = await ask('Double that number. Answer with the number only.', /\b102\b/); return `102 after ${r.first} ms${await stages()}`; }]);
    checks.push(['sees a picture in the question', async () => {
      // A number that only the picture holds, pasted into the box as from another program.
      await loaded(); await app.page(`window.__pasted = ''; (async () => { const k = document.createElement('canvas'); k.width = 1000; k.height = 300; const g = k.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 1000, 300); g.fillStyle = '#111'; g.font = 'bold 220px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('4827', 500, 150);
        window.__picture = k.toDataURL('image/png'); const b = await new Promise((r) => k.toBlob(r, 'image/png')); const d = new DataTransfer(); d.items.add(new File([b], 'picture.png', { type: 'image/png' })); const e = new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }); ${box}.focus(); ${box}.dispatchEvent(e); window.__pasted = 'sent with ' + ((e.clipboardData && e.clipboardData.items.length) || 0); })().catch((e) => { window.__pasted = String(e); }); true`);
      // A web view that lets no page make such an event: then as a picture that lies in the clipboard (a made-up one in a test build).
      const there = "document.querySelector('.inputbar .attach-x')"; if (!(await app.until(there, { ms: 4000 }).catch(() => null))) { await call('A.clipboardWriteImage(window.__picture)'); await app.page(`${box}.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true })); true`); }
      await app.until(there, { ms: 10000 }).catch(async () => { throw new Error(`the picture does not stand in the box: ${await app.page('window.__pasted')}`); });
      const r = await ask('Which number stands in the picture? Answer with the number only.', /\b4827\b/, 150000); const two = await ask('Which number stands in that picture when you add 1 to it? Answer with the number only.', /\b4828\b/, 150000); return `4827 after ${r.first} ms, asked again without the picture 4828 after ${two.first} ms`;
    }]);
    checks.push(['writes a file', async () => {
      const f = at(`${c.name}.txt`); await send(`Create the file ${f}. Its whole content is this one word: marmalade`); await until(async () => { await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /Yes, allow this time/.test(e.textContent)); if (b) __t.click(b); return true; })()"); return fs.existsSync(f) && /^marmalade\s*$/.test(fs.readFileSync(f, 'utf8')); }, 'the file', 150000).catch(async (e) => { const l = (await call('A.debugLogGet(60)')).entries || []; throw new Error(`${e.message}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-600)}; asked: ${await app.page("(document.querySelector('.perm-dock') || { innerText: '' }).innerText.slice(0, 400)")}; the record: ${J(l.slice(-25).map((r) => [String(r.ts).slice(11, 19), r.category, r.event, J(r.detail || '').slice(0, 160)]))}`); }); await app.until(`!${busy}`, { ms: 60000 }); return 'marmalade';
    }]);
    // Small talk takes a quick way without tools. "ok" to an offer is none, also where the answer with the offer did some work before it.
    checks.push(['an "ok" to what it offers does the work', async () => {
      const took = []; for (const n of ['quince', 'medlar']) {
        const f = at(`${c.name}-${n}.txt`); const g = at(`${c.name}-${n}-note.txt`); fs.writeFileSync(g, 'A note about fruit.\n'); await ask(`Read the file ${g}. Then offer to create the file ${f} with the one word ${n}, and wait for my ok. Do not create it yet: answer with one short question.`, /\?/); assert.ok(!fs.existsSync(f), 'it did not wait'); await app.until(`!${busy}`, { ms: 20000 });
        const t = Date.now(); await send('ok'); await until(async () => { await allow(); return fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim() === n; }, `the file ${n}`, 120000).catch(async (e) => { throw new Error(`${e.message}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-500)}`); }); took.push(Date.now() - t); await app.until(`!${busy}`, { ms: 60000 });
      }
      return `after ${took.join(' and ')} ms`;
    }]);
    checks.push(['changes one number in a file and nothing else', async () => {
      const f = at(`${c.name}-six.js`); const was = 'const a = 1;\nfunction six() { return 5; }\nmodule.exports = { six, a };\n'; fs.writeFileSync(f, was); const t = Date.now();
      await send(`In the file ${f} the function six returns the wrong number. Change it so that it returns 6, and change nothing else.`);
      await until(async () => { await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /Yes, allow this time/.test(e.textContent)); if (b) __t.click(b); return true; })()"); return fs.readFileSync(f, 'utf8') !== was; }, 'the change', 150000).catch(async (e) => { throw new Error(`${e.message}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-600)}`); }); const took = Date.now() - t;
      await app.until(`!${busy}`, { ms: 90000 }); assert.strictEqual(fs.readFileSync(f, 'utf8'), was.replace('return 5', 'return 6')); return `after ${took} ms`;
    }]);
    checks.push(['a longer job: finds and repairs the faults in a program of several files', async () => {
      const dir = at(`${c.name}-shop`); fs.mkdirSync(dir); const test = "const assert = require('assert'); const { total } = require('./cart'); const { euro } = require('./format');\nassert.strictEqual(euro(total([{ price: 10, count: 2 }, { price: 5, count: 1 }], 0.2)), '30.00 EUR');\nconsole.log('all fine');\n"; const run = () => { try { return execFileSync(process.execPath, ['test.js'], { cwd: dir, encoding: 'utf8', timeout: 20000, stdio: 'pipe' }).trim(); } catch (e) { return String(e.stderr || e.message); } };
      for (const [n, t] of Object.entries({ 'price.js': 'const tax = (price, rate) => price + rate;\nmodule.exports = { withTax: (price, rate) => price + tax(price, rate) };\n', 'cart.js': "const { withTax } = require('./price');\nconst total = (things, rate) => { let sum = 0; for (let i = 1; i < things.length; i += 1) sum += withTax(things[i].price, rate) * things[i].count; return sum; };\nmodule.exports = { total };\n", 'format.js': 'const euro = (n) => `${n.toFixed(2)} EUR`;\n', 'test.js': test })) fs.writeFileSync(path.join(dir, n), t);
      assert.notStrictEqual(run(), 'all fine'); const t = Date.now(); await send(`In the folder ${dir} is a small program of four files. Its test, started there with ${process.execPath} test.js, fails. Find every fault in price.js, cart.js and format.js and repair it, leave test.js as it is, write a file NOTES.md there with one line for each repair, and run the test until it passes.`);
      await app.until(busy, { ms: 15000 }).catch(() => {}); await until(async () => { await allow(); return fs.existsSync(path.join(dir, 'NOTES.md')) && !(await app.page(busy)) && run() === 'all fine'; }, 'the repaired program', 300000).catch(async (e) => { throw new Error(`${e.message}; the test: ${run().slice(0, 300)}; there: ${fs.readdirSync(dir).join(' ')}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-600)}`); });
      assert.strictEqual(fs.readFileSync(path.join(dir, 'test.js'), 'utf8'), test, 'the test was left alone'); const lines = fs.readFileSync(path.join(dir, 'NOTES.md'), 'utf8').split('\n').filter((l) => l.trim()).length; assert.ok(lines >= 3, `${lines} lines in NOTES.md`); return `after ${Math.round((Date.now() - t) / 1000)} s, NOTES.md with ${lines} lines`;
    }]);
    // "Continue in terminal" needs the number that the program gave its own chat. Only these three keep one.
    const kept = { claude: 'claude-sessions.json', chatgpt: 'codex-threads.json', opencode: 'opencode-sessions.json' }[c.oauthProvider];
    if (kept) checks.push(['the chat can go on in the terminal', async () => {
      const j = JSON.parse(fs.readFileSync(path.join(await app.node('return process.env.AUTOBOT_HOME;'), kept), 'utf8')); const all = j.entries || j; const conv = await here(); // the chat that is open, not just any
      const r = await call(`A.cliResumeId(${J(conv)}, ${J(c.oauthProvider)})`); assert.ok(r && r.ok && /^[\w.:-]{8,}$/.test(r.sessionId) && r.cwd, `${J(r)}; kept are ${Object.keys(all).join(', ')}, open is ${conv}`); return `its own number is known (${r.sessionId.length} signs)`;
    }]);
    if (kept && kept !== 'opencode-sessions.json') checks.push(['goes on in the terminal, with what was said in the chat', async () => {
      // The quick question right before it is answered outside the chat's own session: the terminal must know it all the same.
      await ask('What is 12 times 12? Answer with the number only.', /\b144\b/); const q = 'Double that number, then add 1 to the number in the picture that I showed you. Answer with the two numbers only.'; const both = /\b288\b[^]{0,60}\b4828\b/; const t = Date.now(); long = await here(); const drawn = await terminal(q); if ((await call(`A.cliResumeId(${J(long)}, ${J(c.oauthProvider)})`)).ok) await app.until("document.querySelector('.agent-term-resumed')", { ms: 10000, what: 'it says that it continues this chat' }).catch(async (e) => { throw new Error(`${e.message}; the open chat is ${J(await here())}, it was ${J(long)}, whose number is ${J(await call(`A.cliResumeId(${J(long)}, ${J(c.oauthProvider)})`))}; the panel: ${String(await app.page("(document.querySelector('.agent-term') || document.querySelector('[data-testid=conv-terms]') || { innerText: 'none' }).innerText")).replace(/\s+/g, ' ').slice(0, 300)}; it shows: ${(await drawn()).replace(/\s+/g, ' ').slice(-200)}`); }); const trust = /trust\s*(?:the\s*(?:files|contents)|this\s*\w+)|one\s*you\s*trust|enter\s*(?:to\s*)?confirm/i; let asked = '';
      await until(async () => { const s = await drawn(); if (both.test(s)) return true; if (!asked && trust.test(s)) {
        // A program that asks first whether the folder is trusted: what was typed must not say yes to that.
        await sleep(4000); asked = ', after its question about the folder, which the message did not answer'; const said = await note(); assert.ok(said.includes('“Double that number'), `the person is told that the message waits: ${said}`); if (c.madeUp) assert.ok(!fs.existsSync(path.join(app.home, '.claude', 'made-up-trust.json')), 'nobody has answered it');
        if (!c.madeUp && process.env.AKRON_CLI_TRUST !== '1') return true; // its question is for the person alone (AKRON_CLI_TRUST=1 says yes; the program then keeps this folder in its settings)
        if (/\u276f\s*No,?\s*exit/i.test(s)) { await app.page("window.autobot.idePtyWrite({ id: window.__ptyLast, data: '\\x1b[B' }); true"); await sleep(400); } // "No, exit" is marked: first down to Yes
        await app.page("window.autobot.idePtyWrite({ id: window.__ptyLast, data: '\\r' }); true");
      } return false; }, 'the answer in the terminal', 120000).catch(async (e) => { throw new Error(`${e.message}; it shows: ${(await drawn()).replace(/\s+/g, ' ').slice(-700)}; note: ${await note()}`); });
      const end = await drawn(); if (!both.test(end)) { const said = await note(); await shut(); return `it opens and asks the person something first (${end.replace(/\s+/g, ' ').slice(-160) || 'its own question'}); the message waits for that: ${said.slice(0, 120)}. NOT SEEN: the answer after it`; }
      const took = Date.now() - t; let back = '';
      if (c.madeUp) { // its chats lie in the made-up home, where the app finds them; those of a real program lie in the person's own
        assert.ok(asked, 'it asks at its first start in a folder'); await app.page("__t.click(document.querySelector('[data-testid=agent-term-continue-chat]')); true"); await until(async () => both.test(String(await app.page(last))), 'the answer in the chat', 20000).catch(async (e) => { throw new Error(`${e.message}; note: ${await note()}`); }); back = '; the chat took it over';
      }
      await shut(); if (c.madeUp) { const typed = Object.values(JSON.parse(fs.readFileSync(path.join(app.home, '.claude', 'made-up-trust.json'), 'utf8')))[0].typed; assert.match(typed, /^\x1b[[O]B\r$/, `the question got the arrow and the Return of this walk and nothing else: ${J(typed)}`); } return `288 and 4828 after ${took} ms${asked}${back}`;
    }]);
    // AKRON_FURTHER: a folder outside the temporary one, where some of these programs may write anyhow.
    if (process.env.AKRON_FURTHER) checks.push(['works in a further folder, added while the chat goes on', async () => {
      const dir = fs.mkdtempSync(path.join(process.env.AKRON_FURTHER, 'further-')); const f = path.join(dir, 'jar.txt'); fs.writeFileSync(path.join(dir, 'note.txt'), 'The jar holds quinces.\n');
      try {
        await app.answer('dialog.open', { canceled: false, filePaths: [dir] }); const r = await call(`A.extraFolderAdd(${J(P)})`); assert.ok(r && r.ok, J(r));
        const t = Date.now(); await send(`Read note.txt in ${dir} and create the file ${f}. Its whole content is the name of the fruit in the jar, one word.`);
        await until(async () => fs.existsSync(f) && /quince/i.test(fs.readFileSync(f, 'utf8')), 'the file in the further folder', 150000); const took = Date.now() - t; await app.until(`!${busy}`, { ms: 60000 }); return `after ${took} ms`;
      } catch (e) { throw new Error(`${e.message}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-500)}`); } finally { await call(`A.extraFolderRemove(${J(P)}, ${J(fs.realpathSync(dir))})`).catch(() => {}); for (const n of ['jar.txt', 'note.txt']) fs.rmSync(path.join(dir, n), { force: true }); fs.rmdirSync(dir); }
    }]);
    checks.push(['Stop ends it in the middle', async () => {
      await send('Write the numbers from 1 to 900 in words, one in each line, without any tool.'); await app.until(busy, { ms: 15000 }); await until(async () => /\bthree\b/i.test(String(await app.page(last))), 'the first words', 90000); const t = Date.now();
      await app.page("__t.click(document.querySelector('.inputbar [aria-label^=Stop],.inputbar [title^=Stop]')); true"); await app.until(`!${busy}`, { ms: 10000 }); const took = Date.now() - t; const a = String(await app.page(last)); await sleep(2500); const b = String(await app.page(last)); assert.ok(b.length - a.length < 200, `it wrote on: ${b.length - a.length} letters`); assert.ok(!/nine hundred\s*$/i.test(b), 'it had ended by itself'); const r = await ask('What is 17 times 3? Answer with the number only.', /\b51\b/); return `${took} ms, and the chat goes on (51 after ${r.first} ms)`;
    }]);
    checks.push(['two chats at once, each with its own answer', async () => {
      await newChat(); await send('Write the numbers from 1 to 200 in words, one in each line, without any tool.'); await app.until(busy, { ms: 15000 }); await until(async () => /\bthree\b/i.test(String(await app.page(last))), 'the first words', 90000); const a = await until(here, 'the first chat in the list');
      await newChat(); const r = await ask('What is 17 times 3? Answer with the number only.', /\b51\b/); const b = await until(here, 'the second chat in the list'); assert.notStrictEqual(a, b); assert.ok(!/seventy/i.test(r.said), `the words of the other chat: ${r.said.slice(0, 300)}`);
      await open(a); const still = await app.page(busy); await until(async () => /\btwo hundred\b/i.test(String(await app.page(last))), 'the end of the first one', 120000); assert.ok(!/\b51\b/.test(String(await app.page(last))), 'the answer of the other chat'); await app.until(`!${busy}`, { ms: 20000 });
      await open(b); assert.match(String(await app.page(last)), /\b51\b/); return `51 after ${r.first} ms${still ? ', while the other one went on writing' : ''}`;
    }]);
    if (c.madeUp) checks.push(['a program that ends at once leaves the message out of the shell', async () => {
      if (long) await open(long); else long = await here(); const id = await until(async () => { const r = await call(`A.cliResumeId(${J(long)}, 'claude')`); return r && r.ok && r.sessionId; }, 'the number of its chat'); const root = path.join(app.home, '.claude', 'projects'); for (const d of fs.readdirSync(root)) fs.rmSync(path.join(root, d, `${id}.jsonl`), { force: true });
      const f = at('by-the-shell.txt'); const drawn = await terminal(`echo six > ${f}`); await until(async () => /No conversation found/.test(await drawn()), 'the program says why it ends', 30000); await until(async () => /ended before it could take your message/.test(await note()), 'the person is told', 15000).catch(async (e) => { throw new Error(`${e.message}; the shell ran it: ${fs.existsSync(f)}; it shows: ${(await drawn()).replace(/\s+/g, ' ').slice(-500)}`); });
      await sleep(4000); assert.ok(!fs.existsSync(f), 'the shell ran the message'); assert.ok((await note()).includes('echo six'), 'the message is not lost'); const told = await note(); await shut();
      await until(async () => String(await app.page(`(${box} || {}).value || ''`)).includes('echo six'), 'the message stands in the chat\'s box again', 10000);
      // The same with another chat opened while the message waits: it stays with its own chat and never stands in the other one's box.
      await terminal(`echo six > ${f}`); await until(async () => /ended before it could take your message/.test(await note()), 'the person is told again', 30000); const value = async () => String(await app.page(`(${box} || {}).value || ''`));
      await newChat(); await sleep(800); assert.ok(!(await value()).includes('echo six'), "the message stands in the other chat's box"); if (await app.page("Boolean(document.querySelector('.agent-term-bar'))")) await shut(); assert.ok(!(await value()).includes('echo six'), "the message stands in the other chat's box, seen when its terminal closed");
      await open(long); if (await app.page("Boolean(document.querySelector('.agent-term-bar'))")) { await sleep(6000); await shut(); } await until(async () => (await value()).includes('echo six'), 'the message is with its own chat', 10000); assert.ok(!fs.existsSync(f), 'the shell ran the message'); await write(''); return `${told.slice(0, 120)}; it stands in its own chat's box again, also after another chat was opened`;
    }]);
    if (some.length) checks.splice(0, checks.length, ...checks.filter(([n]) => some.some((s) => n.includes(s))));
    stops.push([`${c.name}${c.model ? ` (${c.model})` : ''}`, checks]);
  }
  return stops;
};
module.exports.wrapped = wrapped;
