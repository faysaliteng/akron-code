require('./helpers/seal-home');
'use strict';
// Round 22: a worktree whose status check fails is never reported as safe to remove.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

test('a failed git status makes the worktree check refuse, not report safe', async () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rh22-wt-')));
  const g = (...a) => execFileSync('git', a, { cwd: d, stdio: 'pipe' });
  g('init', '-q'); g('-c', 'user.email=t@example.test', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'a');
  fs.writeFileSync(path.join(d, 'work.txt'), 'unsaved');
  const cp = require('child_process');
  const real = cp.execFile;
  cp.execFile = function (cmd, args, opts, cb) {
    if (args.includes('status')) return process.nextTick(() => cb(Object.assign(new Error('timed out'), { killed: true }), '', ''));
    return real.call(this, cmd, args, opts, cb);
  };
  delete require.cache[require.resolve('../electron/worktree-safety')];
  try {
    const r = await require('../electron/worktree-safety').checkWorktree(d);
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /Nothing was removed/);
  } finally { cp.execFile = real; delete require.cache[require.resolve('../electron/worktree-safety')]; }
  const ok = await require('../electron/worktree-safety').checkWorktree(d);
  assert.strictEqual(ok.ok, true);
  assert.ok(ok.untracked.includes('work.txt'));
});
