'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 11 Dec (1.8.0 coding/swarm/IDE test round), the built-in Node debugger (used when js-debug is not
// installed), driven through IdeDebug on a real node process:
//   - a cleared breakpoint still stopped the program (setBreakpoints only ever added V8 breakpoints);
//   - Node internal frames showed as the debugged file ("app.js:1965");
//   - every pause said "breakpoint", also after a step;
//   - IdeDebug "variables" said "only in the IDE" although the pause carried the locals, and only the
//     innermost block scope was read (a loop variable hid the function's locals).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.AKRON_DEBUG_ADAPTERS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-no-adapters-'));
delete process.env.AKRON_JS_DEBUG_PATH;
const dap = require('../electron/ide/dap-session');
const agentDebug = require('../electron/ide/agent-debug');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('built-in Node debugger: clear a breakpoint, frames, pause reason and locals through IdeDebug', { timeout: 60000 }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-legacy-dbg-')));
  const prog = path.join(dir, 'app.js');
  fs.writeFileSync(prog, ['function total(items) {', '  let sum = 0;', '  for (const it of items) {', '    sum += it.price * it.qty;', '  }', '  return sum;', '}',
    'const cart = [{ price: 3, qty: 2 }, { price: 5, qty: 1 }];', 'const t = total(cart);', "console.log('total', t);", ''].join('\n'));
  const r = await dap.startDap({ cwd: dir, filePath: prog, breakpoints: [{ file: prog, line: 4 }], onEvent: () => {} });
  try {
    assert.equal(r.ok, true, r.error);
    assert.equal(r.legacy, true, 'no js-debug: the built-in debugger');
    for (let i = 0; i < 100 && !(dap.currentSession() && dap.currentSession().lastPaused); i++) await sleep(100); // eslint-disable-line no-await-in-loop
    const run = (a) => agentDebug.runDebug(a, { cwd: dir });
    const stack = await run({ action: 'stack' });
    assert.match(stack, /0\. total — app\.js:4/);
    assert.doesNotMatch(stack, /app\.js:(1[0-9]{2,}|[2-9][0-9]{2,})/, 'no internal line numbers on the debugged file');
    const vars = await run({ action: 'variables' });
    for (const n of ['it', 'items', 'sum']) assert.match(vars, new RegExp(`- ${n} = `), `${n} in ${vars}`);
    const step = await run({ action: 'step_over' });
    assert.match(step, /Paused on step at app\.js:3/);
    await run({ action: 'set_breakpoint', file: 'app.js', line: 10 });
    await run({ action: 'clear_breakpoint', file: 'app.js', line: 4 });
    const cont = await run({ action: 'continue' });
    assert.match(cont, /Paused on breakpoint at app\.js:10/, 'the cleared breakpoint on line 4 no longer stops the loop');
    assert.match(await run({ action: 'evaluate', expression: 't' }), /t = 11/);
    assert.match(await run({ action: 'continue' }), /session ended/);
  } finally {
    dap.stopAll();
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
