'use strict';
require('./helpers/seal-home');
// 1 January 2027: a test with a made-up home started the real Cursor of the person at this computer. It found no sign-in
// there and opened login pages in their browser. A walk through the app (scripts/tauri/drive.js) has a made-up home too,
// and the app looks into Homebrew's folders by itself: what it finds first there must be a stand-in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch } = require('../scripts/tauri/drive');

test('a walk with a made-up home starts none of the AI programs of the person at this computer', { skip: process.platform === 'win32' && 'the app adds no such folder on Windows' }, async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-stand-ins-')));
  const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode: 0o755 }); return f; };
  const names = ['claude', 'codex', 'grok', 'cursor-agent', 'copilot', 'kimi', 'opencode', 'gemini']; const marks = path.join(dir, 'real.txt'); fs.writeFileSync(marks, '');
  for (const n of names) put(path.join(dir, 'homebrew', n), `#!/bin/sh\necho "${n} HOME=$HOME" >> "${marks}"\n`);
  const own = path.join(dir, 'own'); put(path.join(own, 'gemini'), `#!/bin/sh\necho own >> "${path.join(dir, 'own.txt')}"\n`);
  // "the app": it adds the further folder behind its PATH, as electron/cli-runner.js does, and asks each program for its version
  const bin = put(path.join(dir, 'app'), `#!/bin/sh\nPATH="$PATH:${path.join(dir, 'homebrew')}"\nfor n in ${names.join(' ')}; do "$n" --version; done 2>/dev/null\nexit 0\n`);
  const was = process.env.GITHUB_ACTIONS; delete process.env.GITHUB_ACTIONS; const home = path.join(dir, 'root'); fs.mkdirSync(home);
  try {
    await assert.rejects(launch({ bin, home, timeout: 8000, env: { PATH: `${own}:/usr/bin:/bin` } }), /the app ended \(0\)/);
    assert.equal(fs.readFileSync(marks, 'utf8'), '', 'a program of the person was started with a made-up home');
    assert.deepEqual(fs.readFileSync(path.join(home, 'stand-ins.log'), 'utf8').trim().split('\n'), names.filter((n) => n !== 'gemini').map((n) => `${n} --version`));
    assert.equal(fs.readFileSync(path.join(dir, 'own.txt'), 'utf8'), 'own\n', 'what a walk brings itself comes first');
  } finally { if (was !== undefined) process.env.GITHUB_ACTIONS = was; fs.rmSync(dir, { recursive: true, force: true }); }
});
