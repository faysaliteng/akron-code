'use strict';
require('./helpers/seal-home');
// Settings › Permissions lists the rules of every settings file, but Remove only changes Akron's own. For a rule from
// another file it answered "ok" and the rule stayed there without a word. Now it names the file.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const perms = require('../electron/permissions');

test('removing a rule that comes from a project file says which file; the own file is not rewritten', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-src-'));
  try {
    const own = path.join(dir, 'own.json'); fs.writeFileSync(own, '{"permissions":{"deny":["Bash(rm:*)"]},"hooks":{}}');
    const cwd = path.join(dir, 'project'); fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true });
    const proj = path.join(cwd, '.claude', 'settings.json'); fs.writeFileSync(proj, '{"permissions":{"deny":["WebFetch(domain:example.com)"]}}');
    assert.ok(perms.loadPermissions(cwd).deny.includes('WebFetch(domain:example.com)'), 'the page lists it');
    const before = fs.readFileSync(own, 'utf8');
    const r = perms.removePermissionRule({ rule: 'WebFetch(domain:example.com)', list: 'deny', settingsPath: own, cwd });
    assert.equal(r.ok, false); assert.deepEqual(r.files, [proj]); assert.match(r.error, /This rule comes from .*settings\.json/);
    assert.equal(fs.readFileSync(own, 'utf8'), before, 'nothing was written');
    assert.match(fs.readFileSync(proj, 'utf8'), /example\.com/, 'the project file is left alone');
    const mine = perms.removePermissionRule({ rule: 'Bash(rm:*)', list: 'deny', settingsPath: own, cwd });
    assert.equal(mine.ok, true); assert.equal(mine.removed, true); assert.deepEqual(JSON.parse(fs.readFileSync(own, 'utf8')), { permissions: { deny: [] }, hooks: {} });
    const gone = perms.removePermissionRule({ rule: 'Bash(nothing:*)', list: 'deny', settingsPath: own, cwd });
    assert.equal(gone.ok, true); assert.equal(gone.removed, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
