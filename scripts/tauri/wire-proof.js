#!/usr/bin/env node
'use strict';
// What goes between the page and the back end, on a running test build, unseen: letters typed into a real terminal as fast
// as the page can send them, answers and questions of many megabytes, and the way they take.
//   node scripts/tauri/wire-proof.js <program>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { launch, sleep } = require('./drive');

const sum = (s) => crypto.createHash('sha256').update(s).digest('hex');
const LETTERS = 20000;
const BIG = 12 * 1024 * 1024;

async function main(bin) {
  let bad = 0; let done = 0;
  const app = await launch({ bin });
  const check = async (name, fn) => {
    const t = Date.now(); done += 1;
    try { const note = await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)${note ? ` ${note}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${name} (${Date.now() - t} ms) ${String(e.message || e).slice(0, 900)}`); }
  };
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 });
    await sleep(1000);
    const dir = path.join(app.home, 'typed'); fs.mkdirSync(dir, { recursive: true });

    if (process.platform !== 'win32') await check(`${LETTERS} letters typed into a terminal without waiting arrive in order`, async () => {
      const file = path.join(dir, 'typed.txt'); let text = '';
      for (let i = 0; text.length < LETTERS; i += 1) text += `${String(i).padStart(5, '0')} the quick brown fox jumps over the lazy dog\n`; // a terminal takes no line of any length
      const made = await app.page(`window.autobot.idePtyCreate({ cwd: ${JSON.stringify(dir)}, cols: 100, rows: 30, shell: '/bin/sh' })`);
      assert.ok(made && made.id, `no terminal: ${JSON.stringify(made)}`);
      const type = async (s) => {
        await app.page(`(() => { const o = window.__typed = { got: 0, no: 0, ms: 0, late: null }; const t = performance.now(); const all = ${JSON.stringify(s)}; const open = new Set(); let i = 0; for (const c of all) { const k = i++; open.add(k); window.autobot.idePtyWrite({ id: ${JSON.stringify(made.id)}, data: c }).then(() => { o.got += 1; }, () => { o.no += 1; }).then(() => { open.delete(k); o.ms = Math.round(performance.now() - t); }); } o.late = () => [...open].slice(0, 5); return true; })()`);
        let r = null; for (let k = 0; k < 150; k += 1) { r = await app.page('({ got: window.__typed.got, no: window.__typed.no, ms: window.__typed.ms, late: window.__typed.late() })'); if (r.got + r.no >= s.length) break; await sleep(100); }
        assert.strictEqual(r.got, s.length, `answers: ${JSON.stringify(r)} of ${s.length}`); return { ms: r.ms, n: r.got };
      };
      await type('stty -echo; cat > typed.txt\n'); await sleep(1500);
      const r = await type(text); await sleep(300); await type('\u0004');
      let got = ''; for (let i = 0; i < 100 && got.length < text.length; i += 1) { await sleep(100); got = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''; }
      await app.page(`window.autobot.idePtyKill({ id: ${JSON.stringify(made.id)} })`).catch(() => {});
      if (got !== text) { let i = 0; while (i < text.length && got[i] === text[i]) i += 1; assert.fail(`${got.length} of ${text.length}, the first difference at ${i}: ${JSON.stringify(got.slice(i - 20, i + 40))} for ${JSON.stringify(text.slice(i - 20, i + 40))}`); }
      return `${r.n} letters in ${r.ms} ms`;
    });

    // Two calls of the real page, answered here: 12 MB with letters of one to four bytes, down and up.
    const big = `ä€😀"\\\n${crypto.randomBytes(1024).toString('hex')}`; const text = big.repeat(Math.ceil(BIG / Buffer.byteLength(big)));
    await app.node(`const c = require('crypto'); const sum = (s) => c.createHash('sha256').update(s).digest('hex'); const one = ${JSON.stringify(big)}; const all = one.repeat(${text.length / big.length});
      electron.ipcMain.removeHandler('ide:ptyList'); electron.ipcMain.handle('ide:ptyList', () => ({ all }));
      electron.ipcMain.removeHandler('ide:ptyStatus'); electron.ipcMain.handle('ide:ptyStatus', () => 'small');
      electron.ipcMain.removeHandler('ide:ptyPersistConfig'); electron.ipcMain.handle('ide:ptyPersistConfig', (_e, p) => ({ sum: sum(p.all), n: p.all.length })); return true;`);
    await check(`an answer of ${Math.round(Buffer.byteLength(text) / 1048576)} MB`, async () => {
      const r = await app.page("(async () => { const t = performance.now(); const v = (await window.autobot.idePtyList()).all; const ms = Math.round(performance.now() - t); const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)).then((b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('')); return { ms, h, n: v.length }; })()", { ms: 60000 });
      assert.strictEqual(r.n, text.length); assert.strictEqual(r.h, sum(text)); return `${r.ms} ms`;
    });
    await check('a question of the same size', async () => {
      const r = await app.page(`(async () => { const v = ${JSON.stringify(big)}.repeat(${text.length / big.length}); const t = performance.now(); const a = await window.autobot.idePtyPersistConfig({ all: v }); return { ms: Math.round(performance.now() - t), ...a }; })()`, { ms: 60000 });
      assert.strictEqual(r.n, text.length); assert.strictEqual(r.sum, sum(text)); return `${r.ms} ms`;
    });
    await check('small calls, and none is refused the fast way', async () => {
      const r = await app.page("(async () => { let no = 0; const f = (e) => { if (/^ipc/.test(e.blockedURI)) no += 1; }; document.addEventListener('securitypolicyviolation', f); const all = []; for (let i = 0; i < 300; i += 1) { const t = performance.now(); await window.autobot.idePtyStatus(); all.push(performance.now() - t); } document.removeEventListener('securitypolicyviolation', f); all.sort((a, b) => a - b); return { no, half: all[150], most: all[285], worst: all[299] }; })()", { ms: 60000 });
      assert.strictEqual(r.no, 0, `${r.no} refused by the page's own rule`); return `half within ${r.half.toFixed(1)} ms, 95 of 100 within ${r.most.toFixed(1)} ms, the slowest ${r.worst.toFixed(1)} ms`;
    });
  } finally {
    if (!(await app.quit())) { bad += 1; console.log('FAIL it did not quit by itself'); }
  }
  console.log(bad ? `${bad} of ${done} failed` : `all ${done} ok`);
  return bad;
}
main(path.resolve(process.argv[2] || '')).then((bad) => process.exit(bad ? 1 : 0), (e) => { console.error(e.stack || e); process.exit(1); });
