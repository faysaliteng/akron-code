'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A package without SwoopDive's own program, or with an older one, is not made (scripts/tauri/helper-ready.js). On 27 Dec 2026 a
// Mac package lay ready without it, and nothing had said so.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ready = require('../scripts/tauri/helper-ready');

const PLACES = {
  darwin: ['build/computer-helper/akron-computer-helper', 'native/computer-helper/AkronComputerHelper.swift', 'let HELPER_VERSION = "2.3.4" // new'],
  linux: ['build/computer-helper-linux/akron-linux-helper', 'swoopdive/native/computer-helper-linux/helper/main.go', 'const version = "2.3.4" // new'],
};
for (const [system, [file, source, line]] of Object.entries(PLACES)) {
  test(`${system}: the helper has to be there, to work, and to be of this source`, { skip: process.platform === 'win32' }, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ready-')); const put = (f, t, mode) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t, { mode }); fs.chmodSync(path.join(root, f), mode); };
    put(source, `${line}\n`, 0o644); assert.throws(() => ready(root, system), /is not there, and its source is 2\.3\.4: run `bash scripts\/build-computer-helper/);
    put(file, '#!/bin/sh\necho 2.3.3\n', 0o755); assert.throws(() => ready(root, system), /is 2\.3\.3, and its source is 2\.3\.4/);
    put(file, '#!/bin/sh\nexit 3\n', 0o755); assert.throws(() => ready(root, system), /not working/);
    put(file, '#!/bin/sh\necho 2.3.4\n', 0o755); assert.equal(ready(root, system), '2.3.4');
  });
}
test('the sources of this project name a version', () => { for (const [, source] of Object.values(PLACES)) assert.match(fs.readFileSync(path.join(__dirname, '..', source), 'utf8'), /(?:HELPER_VERSION|const version) = "\d+\.\d+\.\d+"/); });
