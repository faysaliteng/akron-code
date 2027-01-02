'use strict';
// The whole way, from a finger on the phone to a program on the computer and back, against the real Rust version of Akron
// Code: pair with a code, give an order, see the answer grow, answer a question, stop, lose the line and get it back, close
// the app and open it again, forget the computer.
//   sh scripts/tauri/on-screen.sh node mobile/e2e/chain.cjs <akron-code> --phone chrome|android --shots <folder>
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { startRelay } = require('./relay.cjs');
const { startComputer } = require('./computer.cjs');
const { chrome, until, sleep, J } = require('./screen.cjs');

/** After a step that failed: what it left open is closed, so that the next one starts from a screen as a person would find it. */
const TIDY = "(() => { const s = document.getElementById('sheet'); if (s && !s.hidden) document.getElementById('sheetClose').click(); document.querySelectorAll('body > .sheet-back .sheet').forEach((x) => x.parentNode.remove()); const m = document.getElementById('menu'); if (m) m.hidden = true; return true; })()";

async function chain({ phone, pc, relay, steps, offline }) {
  const { step } = steps; const msgs = () => phone.text('#msgs'); const sub = () => phone.text('#sub');
  const online = (ms = 30000) => until(async () => /^Connected to /.test(await sub()), 'the phone to be connected', ms);
  const order = async (text) => { await phone.type('#input', text); await phone.tap('#sendBtn'); };
  const idle = (ms = 40000) => phone.until("document.getElementById('stopBtn').hidden && !document.querySelector('.working')", 'the end of the answer on the phone', ms);
  const sun = 'Tomatoes need six hours of sun.';
  const count = async (words) => (await msgs()).split(words).length - 1;

  await step('a text that is no code is refused, and so is a damaged link', async () => {
    await phone.type('#pasteInput', 'hello there'); await phone.tap('#pasteForm button'); await phone.until("!document.getElementById('toast').hidden && /not an Akron pairing link/i.test(document.getElementById('toast').innerText)", 'the words about it');
    assert.ok(await phone.sees('#pasteForm'));
  });

  let invite = '';
  await step('pair with the one-time link the computer shows', async () => {
    const on = await pc.call('A.phoneStart()'); assert.ok(on.enabled, J(on).slice(0, 300)); await pc.linked();
    const inv = await pc.call('A.phoneInvite()'); assert.ok(inv.ok && /#i=/.test(inv.url), J(inv).slice(0, 120)); invite = inv.url; await sleep(300);
    await phone.type('#pasteInput', invite); await phone.tap('#pasteForm button'); await online(); await pc.linked(1); return sub();
  });

  await step('the same link works only once', async () => {
    // Somebody else with a photo of the code: the computer has left the code's room, and no one is there to answer.
    const { deriveRoom } = require('../../electron/phone-link'); const { WebSocket } = require('ws'); const id = /i=([0-9a-f]+)/.exec(invite)[1]; const k = /k=([^&]+)/.exec(invite)[1]; const room = await deriveRoom(k); await sleep(2000);
    const said = await new Promise((r) => { const ws = new WebSocket(`${relay.site.replace('http', 'ws')}/v1/relay?room=${id}&role=phone`, ['akron-relay.v1', `auth.${room.auth}`]); ws.on('open', () => setTimeout(() => { ws.close(); r('open'); }, 500)); ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.t === 'peer') r(m.host ? 'the computer still waits there' : 'nobody there'); }); ws.on('unexpected-response', (_q, x) => r(`refused ${x.statusCode}`)); ws.on('error', () => {}); });
    assert.match(said, /nobody there|refused/); return said;
  });

  const first = await step('a new chat from the phone: the order runs on the computer and the answer grows on the phone', async () => {
    pc.ai.slow = 700; await phone.tap('#newChatBtn'); await phone.until("document.querySelector('#sheetBody textarea')", 'the box for the new chat'); await sleep(1000); await steps.shot('new-chat-sheet');
    await phone.type('#sheetBody textarea', 'How much sun do tomatoes need?'); await phone.tap('#sheetBody .primary'); const sizes = new Set();
    await until(async () => { const t = await msgs(); const m = /Tomatoes[a-z ]*/.exec(t); if (m) sizes.add(m[0].trim().length); return t.includes(sun); }, 'the whole answer', 60000);
    await idle(); assert.ok(sizes.size >= 3, `the answer came in ${sizes.size} pieces`); await pc.reads(sun); pc.ai.slow = 0; return `${sizes.size} sizes seen`;
  });
  if (!first) throw new Error('without a first chat every step below would only wait');

  await step('a second order in the same chat', async () => { await order('And tomatoes in autumn?'); await until(async () => (await count(sun)) === 2, 'a second answer', 40000); await idle(); });

  await step('the chat list names the chat, and it opens again', async () => {
    await phone.tap('#back'); await phone.until("document.querySelectorAll('#chatList button').length > 0", 'the chats'); await steps.shot('chat-list'); await phone.tap('#chatList button'); await until(async () => (await count(sun)) === 2, 'the chat as it was');
  });

  const ran = (n) => path.join(pc.project(), `ran-${n}.txt`); const run = (n) => `DO Bash ${J({ command: `echo ran > "${ran(n)}"`, description: 'writes a file' })}`;
  await step('a command asks on the phone: No lets nothing run', async () => {
    await pc.asks('ask'); await pc.linked(1); await online(); await order(run(1)); await phone.until("document.querySelector('#msgs .perm .deny')", 'the question on the phone', 40000); await steps.shot('approval'); assert.ok(!fs.existsSync(ran(1)), 'it ran before the answer');
    assert.match(await phone.text('#msgs .perm'), /ran-1\.txt/, 'the command is shown'); await phone.tap('#msgs .perm .deny'); await idle(); assert.ok(!fs.existsSync(ran(1)), 'it ran after a no'); assert.ok(!(await phone.sees('#msgs .perm')));
  });
  await step('Yes lets it run', async () => {
    await order(run(2)); await phone.tap('#msgs .perm .allow', '', 40000); await until(() => fs.existsSync(ran(2)), 'the file the command writes', 20000); await idle(); assert.match(await msgs(), /The tool said/);
  });
  await step('answered on the computer, the question leaves the phone', async () => {
    await order(run(3)); await phone.until("document.querySelector('#msgs .perm .allow')", 'the question on the phone', 40000); await pc.app.until("__t.all('.perm-dock-options > button').length", { ms: 20000 }); await pc.app.page("__t.click(document.querySelector('.perm-dock-options > button')); true");
    await phone.until("!document.querySelector('#msgs .perm')", 'the question to go'); await idle(); assert.ok(fs.existsSync(ran(3)));
  });
  await step('with "approve from the phone" off, the phone can only say no', async () => {
    await pc.call('A.phoneApprove(false)'); await order(run(4)); await phone.tap('#msgs .perm .allow', '', 40000); await phone.until("/switched off on the computer/.test(document.getElementById('toast').innerText)", 'the words about it'); await sleep(500); assert.ok(!fs.existsSync(ran(4)));
    await phone.tap('#msgs .perm .deny'); await idle(); assert.ok(!fs.existsSync(ran(4))); await pc.call('A.phoneApprove(true)');
  });

  await step('Stop ends the answer at once, on the computer, too', async () => {
    pc.ai.slow = 1500; const before = await count(sun); await order('Stop me: tomatoes'); await until(async () => /Tomatoes need(?! six hours of sun)/.test((await msgs()).split('Stop me: tomatoes').pop()), 'the first words', 40000);
    const t = Date.now(); await phone.tap('#stopBtn'); await idle(5000); const took = Date.now() - t; await steps.shot('stopped'); pc.ai.slow = 0; await sleep(8000);
    assert.equal(await count(sun), before, 'the answer went on'); assert.match(await msgs(), /stopped by you/); assert.ok(took < 3000, `${took} ms`); assert.ok(!(await pc.app.page("Boolean(__t.byText('Stop'))")), 'the computer still works on it'); return `${took} ms`;
  });

  await step('the line breaks in the middle of an answer: the phone comes back by itself and has the whole of it', async () => {
    pc.ai.slow = 1000; const before = await count(sun); await order('A break: tomatoes'); await until(async () => /Tomatoes/.test((await msgs()).split('A break: tomatoes').pop()), 'the first word', 40000);
    relay.drop(); await until(async () => !/^Connected to /.test(await sub()), 'the phone to notice', 5000).catch(() => {}); await online(); await until(async () => (await count(sun)) === before + 1, 'the whole answer', 40000); await idle(); pc.ai.slow = 0; await pc.linked(1);
  });
  await step('no connection for a while: it says so, keeps what is typed, and sends nothing twice', async () => {
    relay.shut(true); await until(async () => !/^Connected to /.test(await sub()), 'the phone to notice'); await steps.shot('no-connection'); const asked = pc.ai.asked.length; await order('Lost: tomatoes'); await sleep(1500);
    const box = await phone.js("document.getElementById('input').value"); assert.equal(box, 'Lost: tomatoes', `the box holds "${box}"`); assert.equal(pc.ai.asked.length, asked);
    await sleep(4000); relay.shut(false); await online(60000); await pc.linked(1, 60000); await sleep(1000); await phone.tap('#sendBtn'); await idle(); await until(async () => /Lost: tomatoes[\s\S]*Tomatoes need six/.test(await msgs()), 'the answer'); assert.equal((await msgs()).split('Lost: tomatoes').length, 2, 'sent once');
  });
  await step('the phone alone loses the network; a question asked meanwhile is there when it is back', async () => {
    await offline(true); await until(async () => !/^Connected to /.test(await sub()), 'the phone to notice', 30000); await pc.ready();
    await pc.app.page(`(() => { const b = document.querySelector('textarea[aria-label=Message]'); b.focus(); return __t.type(b, ${J(run(5))}); })()`); await pc.app.page("__t.key(document.querySelector('textarea[aria-label=Message]'), 'Enter'); true"); await pc.app.until("__t.all('.perm-dock-options > button').length", { ms: 20000 });
    await offline(false); await online(60000); await phone.tap('#msgs .perm .allow', '', 30000); await until(() => fs.existsSync(ran(5)), 'the command', 20000); await idle();
  });

  for (const [name, hide] of [['minimised', 'w.minimize()'], ['hidden', 'w.hide()']]) {
    await step(`the window on the computer is ${name}: the phone still reads, orders and answers`, async () => {
      const is = await pc.window(hide); const n = name === 'hidden' ? 7 : 6; await sleep(20000); // long enough for a system to put the page to sleep
      try { await phone.tap('#back'); await phone.until("document.querySelectorAll('#chatList button').length > 0", 'the chats'); await phone.tap('#chatList button'); await until(async () => /Tomatoes need/.test(await msgs()), 'the chat', 20000); const t = Date.now(); await order(run(n)); await phone.tap('#msgs .perm .allow', '', 40000); await until(() => fs.existsSync(ran(n)), 'the command', 20000); await idle(); return `${J(is)}, ${Date.now() - t} ms`; } finally { await pc.window('w.restore(); w.show()'); }
    });
  }

  await step('the chat\'s settings from the phone reach the computer', async () => {
    await phone.tap('#setBtn'); await phone.until("!document.getElementById('sheet').hidden && document.querySelector('#sheetBody button, #sheetBody input, #sheetBody select')", 'the sheet'); await sleep(1500); await steps.shot('chat-settings'); const t = await phone.text('#sheetBody'); assert.match(t, /made-up-1/); await phone.tap('#sheetClose'); return t.replace(/\s+/g, ' ').slice(0, 200);
  });
  await step('a model that runs on the computer itself is in the list, and the phone can choose it', async () => {
    const own = await pc.ownModel(); await phone.tap('#setBtn'); await phone.until("(() => { const b = [...document.querySelectorAll('#sheetBody .model-list button')].find((x) => /made-up-own/.test(x.innerText)); if (b) b.id = 'own-model'; return Boolean(b); })()", 'the model in the list', 30000); await steps.shot('own-model'); await phone.tap('#own-model');
    await phone.until("[...document.querySelectorAll('#sheetBody .model-list button.on')].some((x) => /made-up-own/.test(x.innerText))", 'the choice to be taken over', 20000); await phone.tap('#sheetClose'); const before = await count(sun); await order('Your own model: tomatoes'); await until(async () => (await count(sun)) === before + 1, 'its answer', 40000); await idle(); assert.ok(own.asked > 0, 'the chosen model was asked'); await phone.until("/made-up-own/.test([...document.querySelectorAll('#msgs .msg')].pop().innerText)", 'the chosen model named under its answer', 15000);
  });
  await step('the computer\'s Settings open on the phone', async () => {
    await phone.tap('#back'); await phone.tap('#settingsBtn'); await phone.until("document.querySelectorAll('#settingsBody button').length > 3", 'the sections', 30000); await steps.shot('settings'); const t = await phone.text('#settingsBody'); assert.doesNotMatch(t, /\b(?:buy|purchase|pricing|upgrade|subscribe|licen[cs]e key)\b/i, 'words the stores do not allow'); await phone.tap('#back'); return t.replace(/\s+/g, ' ').slice(0, 300);
  });

  await step('a turn that fails on the computer ends on the phone, too', async () => {
    await phone.tap('#chatList button'); await sleep(500); pc.ai.refuse = 99; await order('It fails: tomatoes'); await sleep(1000); await idle(120000); pc.ai.refuse = 0; await until(async () => /This reply failed/.test((await msgs()).split('It fails: tomatoes').pop()), 'the reason in the chat', 15000); await steps.shot('failed-turn'); return (await msgs()).split('It fails: tomatoes').pop().replace(/\s+/g, ' ').slice(0, 200);
  });

  await step('Akron is closed on the computer: the phone says so; opened again, the phone is back without pairing', async () => {
    await pc.quit(true); try { await until(async () => /offline or Akron is closed/.test(await sub()), 'the phone to say so', 30000); await steps.shot('computer-closed'); await phone.type('#input', 'Nobody there: tomatoes'); await phone.tap('#sendBtn'); await sleep(800); assert.equal(await phone.js("document.getElementById('input').value"), 'Nobody there: tomatoes', 'what was typed is kept'); } finally { await pc.start(); await pc.ready(); }
    await pc.linked(1, 60000); await online(60000); const before = await count(sun); await phone.tap('#sendBtn'); await until(async () => (await count(sun)) === before + 1, 'an answer from the new copy', 60000); await idle();
  });

  await step('the page is loaded anew: still paired, the chats are there', async () => { await phone.reload(); await online(); await phone.until("document.querySelectorAll('#chatList button, #msgs .msg').length > 0", 'the chats'); });

  await step('the relay saw sealed messages only, and no key in an address', async () => { assert.deepEqual(relay.seen.open, []); assert.equal(relay.seen.inUrl, false); assert.ok(relay.seen.frames > 50); return `${relay.seen.frames} messages; asked for a push: ${relay.seen.pushes.length}`; });

  await step('forget the computer: the phone leaves, nothing is kept, and the computer counts no phone', async () => {
    if (!(await phone.sees('#menuBtn'))) await phone.tap('#back'); await phone.tap('#menuBtn'); await phone.tap('#forget'); await phone.until("/Tap again/.test(document.getElementById('forget').innerText)", 'the second question'); await phone.tap('#forget'); await sleep(1500); await phone.unlock(); await phone.until("document.getElementById('unpaired') && !document.getElementById('unpaired').hidden", 'the first screen'); await until(() => relay.phones() === 0, 'the phone to leave', 10000); await pc.linked(0);
    await phone.reload(); await phone.until("!document.getElementById('unpaired').hidden", 'still the first screen'); return phone.js("Object.keys(localStorage).join(', ')");
  });
  await step('and pairs again with a new code', async () => { const inv = await pc.call('A.phoneInvite()'); await sleep(300); await phone.type('#pasteInput', inv.url); await phone.tap('#pasteForm button'); await online(); await pc.linked(1); });
  await step('Remote Control is switched off on the computer: the phone is out at once', async () => { await pc.call('A.phoneStop()'); await until(async () => /offline or Akron is closed/.test(await sub()), 'the phone to say so', 15000); });
  await step('no fault was thrown in the page', async () => { assert.deepEqual(phone.errors, []); });
}

/** Runs one step after the other, each with a picture; one that fails does not keep the others from running. */
function stepper({ shots, take, tidy = async () => {} }) {
  let good = 0; const bad = []; let n = 0; const file = (name) => `${String(++n).padStart(2, '0')}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60)}`;
  const shot = async (name) => { try { await take(file(name)); } catch (e) { console.log(`     no picture: ${e.message}`); } };
  return {
    shot, done() { console.log(`${good} of ${good + bad.length}`); if (bad.length) console.log(`FAILED: ${bad.join(' | ')}`); fs.writeFileSync(path.join(shots, 'result.txt'), `${good} of ${good + bad.length}\n${bad.join('\n')}\n`); return !bad.length; },
    async step(name, fn) { const t = Date.now(); try { const note = await fn(); good += 1; console.log(`ok   ${name} (${Date.now() - t} ms)${note ? `: ${String(note).slice(0, 300)}` : ''}`); } catch (e) { bad.push(name); console.log(`FAIL ${name} (${Date.now() - t} ms): ${String((e && e.message) || e).split('\n').slice(0, 3).join(' | ').slice(0, 700)}`); await shot(name); await tidy().catch(() => {}); return false; } await shot(name); return true; },
  };
}
module.exports = { chain, stepper };

if (require.main === module) (async () => {
  const a = process.argv.slice(2); const opt = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; }; const shots = path.resolve(opt('--shots', 'test-output/phone')); fs.mkdirSync(shots, { recursive: true });
  const android = opt('--phone', 'chrome') === 'android'; const relay = await startRelay({ port: Number(opt('--port', 0)) }); let pc = null; let phone = null; let ok = false;
  try {
    pc = await startComputer({ bin: path.resolve(a[0]), relay }); console.log(`     the computer runs; the relay is ${relay.site}`);
    if (android) { const A = require('./android.cjs'); phone = await A.phone({ shots, port: relay.port }); const steps = stepper({ shots, take: (n) => phone.shot(n), tidy: async () => { console.log(`     the page heard: ${await phone.heard()}`); return phone.js(TIDY); } }); await A.before({ phone, steps, relay }); await chain({ phone, pc, relay, steps, offline: phone.offline }); await A.after({ phone, pc, relay, steps }); ok = steps.done(); } else {
      phone = await chrome({ url: `${relay.site}/remote/`, shots }); phone.unlock = async () => {};
      const steps = stepper({ shots, take: (n) => phone.shot(n), tidy: () => phone.js(TIDY) }); const offline = async (on) => { relay.noPhones(on); await phone.ask('Network.enable'); await phone.ask('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); };
      await chain({ phone, pc, relay, steps, offline }); await pc.shot(path.join(shots, 'computer.png')); ok = steps.done();
    }
  } catch (e) { console.log(`FAIL the walk broke off: ${e.stack || e}`); } finally { try { if (pc) await pc.quit(); } catch (_) {} try { if (phone) phone.end(); } catch (_) {} relay.close(); }
  process.exit(ok ? 0 : 1);
})();
