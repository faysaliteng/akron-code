'use strict';
// tour.js <program> --clis '<list>': the real command line agents of this computer, inside the app, each with a few small
// questions on the plan that its person has. The list is JSON: [{ "name", "oauthProvider", "bin", "model" }, …]; `bin` is the
// maker's own program, started unchanged. The app itself stays in its made-up home; only the agent finds the person's sign-in.
// Never part of a run on GitHub's machines: nobody is signed in there.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A program of the same name that gives the agent its own home again: the sign-in lies there. */
function wrapped(dir, { bin }) {
  const f = path.join(dir, path.basename(bin));
  fs.writeFileSync(f, `#!/bin/bash\nfor v in $(compgen -e | grep -E '^(CLAUDE|CLAUDECODE|CODEX_|GEMINI_|GROK_|OPENCODE|XDG_|CFFIXED)'); do case "$v" in CLAUDE_CODE_MAX_OUTPUT_TOKENS) ;; *) unset "$v";; esac; done\nexport HOME=${J(os.userInfo().homedir)} USER=${J(os.userInfo().username)} LOGNAME=${J(os.userInfo().username)} PATH=${J(`${path.dirname(bin)}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`)}\n[ -z "$AKRON_CLI_LOG" ] || { echo "== $(date +%T) $0"; compgen -e | tr '\\n' ' '; echo; echo "$*" | cut -c1-1500; } >> "$AKRON_CLI_LOG"\nexec ${J(bin)} "$@"\n`, { mode: 0o755 });
  return f;
}

module.exports = (list) => (x) => {
  const { app, P, at, until, send, loaded, call } = x; const stops = [];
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
  for (const c of list) {
    const checks = [];
    checks.push(['is found, answers in a new chat', async () => {
      await app.page(`localStorage.setItem('autobot:provider', ${J(J({ oauthProvider: c.oauthProvider, transport: c.transport || c.oauthProvider, cliId: c.cliId || c.name, cliMode: true, model: c.model || '', routingMode: 'direct', ...(c.baseURL ? { oauthProvider: '', transport: '', cliId: '', cliMode: false, baseURL: c.baseURL, apiKey: 'none' } : {}) }))}); setTimeout(() => location.reload(), 50); true`); await sleep(1500); await loaded();
      await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /^New (chat|session)/i.test(e.title || e.getAttribute('aria-label') || e.textContent.trim())); if (b) __t.click(b); return Boolean(b); })()"); await sleep(500); await send(`/add-dir ${P}`); await sleep(1200);
      const r = await ask('What is 17 times 3? Answer with the number only.', /\b51\b/); return `51 after ${r.first} ms${await stages()}`;
    }]);
    checks.push(['remembers what was said', async () => { const r = await ask('Double that number. Answer with the number only.', /\b102\b/); return `102 after ${r.first} ms${await stages()}`; }]);
    checks.push(['writes a file', async () => {
      const f = at(`${c.name}.txt`); await send(`Create the file ${f}. Its whole content is this one word: marmalade`); await until(async () => { await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /Yes, allow this time/.test(e.textContent)); if (b) __t.click(b); return true; })()"); return fs.existsSync(f) && /^marmalade\s*$/.test(fs.readFileSync(f, 'utf8')); }, 'the file', 150000).catch(async (e) => { const l = (await call('A.debugLogGet(60)')).entries || []; throw new Error(`${e.message}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-600)}; asked: ${await app.page("(document.querySelector('.perm-dock') || { innerText: '' }).innerText.slice(0, 400)")}; the record: ${J(l.slice(-25).map((r) => [String(r.ts).slice(11, 19), r.category, r.event, J(r.detail || '').slice(0, 160)]))}`); }); await app.until(`!${busy}`, { ms: 60000 }); return 'marmalade';
    }]);
    checks.push(['changes one number in a file and nothing else', async () => {
      const f = at(`${c.name}-six.js`); const was = 'const a = 1;\nfunction six() { return 5; }\nmodule.exports = { six, a };\n'; fs.writeFileSync(f, was); const t = Date.now();
      await send(`In the file ${f} the function six returns the wrong number. Change it so that it returns 6, and change nothing else.`);
      await until(async () => { await app.page("(() => { const b = [...document.querySelectorAll('button')].find((e) => /Yes, allow this time/.test(e.textContent)); if (b) __t.click(b); return true; })()"); return fs.readFileSync(f, 'utf8') !== was; }, 'the change', 150000).catch(async (e) => { throw new Error(`${e.message}; it said: ${String(await app.page(last)).replace(/\s+/g, ' ').slice(-600)}`); }); const took = Date.now() - t;
      await app.until(`!${busy}`, { ms: 90000 }); assert.strictEqual(fs.readFileSync(f, 'utf8'), was.replace('return 5', 'return 6')); return `after ${took} ms`;
    }]);
    // "Continue in terminal" needs the number that the program gave its own chat. Only these three keep one.
    const kept = { claude: 'claude-sessions.json', chatgpt: 'codex-threads.json', opencode: 'opencode-sessions.json' }[c.oauthProvider];
    if (kept) checks.push(['the chat can go on in the terminal', async () => {
      const j = JSON.parse(fs.readFileSync(path.join(await app.node('return process.env.AUTOBOT_HOME;'), kept), 'utf8')); const all = j.entries || j; const conv = Object.keys(all).sort((a, b) => (all[b].at || 0) - (all[a].at || 0))[0];
      const r = await call(`A.cliResumeId(${J(conv)}, ${J(c.oauthProvider)})`); assert.ok(r && r.ok && /^[\w.:-]{8,}$/.test(r.sessionId) && r.cwd, J(r)); return `its own number is known (${r.sessionId.length} signs)`;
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
      await app.page("__t.click(document.querySelector('.inputbar [aria-label^=Stop],.inputbar [title^=Stop]')); true"); await app.until(`!${busy}`, { ms: 10000 }); const took = Date.now() - t; const a = String(await app.page(last)); await sleep(2500); const b = String(await app.page(last)); assert.ok(b.length - a.length < 200, `it wrote on: ${b.length - a.length} letters`); assert.ok(!/nine hundred\s*$/i.test(b), 'it had ended by itself'); return `${took} ms`;
    }]);
    if (some.length) checks.splice(0, checks.length, ...checks.filter(([n]) => some.some((s) => n.includes(s))));
    stops.push([`${c.name}${c.model ? ` (${c.model})` : ''}`, checks]);
  }
  return stops;
};
module.exports.wrapped = wrapped;
