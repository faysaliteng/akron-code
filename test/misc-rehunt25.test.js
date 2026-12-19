require('./helpers/seal-home');
require('./helpers/private-home');
'use strict';
// Round 25: Grep checks every matched file like a Read (a home-folder search with a glob reached ~/.ssh), and a
// Stop hook follows Claude Code's rules (block = keep going, continue:false = stop).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('Grep over the home folder never prints lines from protected credential files', async () => {
  const home = os.homedir();
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  fs.writeFileSync(path.join(home, '.ssh', 'id_test'), '-----BEGIN OPENSSH PRIVATE KEY-----\nfake\n');
  fs.mkdirSync(path.join(home, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(home, 'notes', 'todo.txt'), 'PRIVATE KEY rotation is on the list\n');
  const { executors } = require('../electron/tools');
  for (const output_mode of ['content', 'files_with_matches', 'count']) {
    const out = await executors.grep({ pattern: 'PRIVATE KEY', path: home, glob: '**', output_mode, cwd: home });
    assert.doesNotMatch(out, /id_test|BEGIN OPENSSH/, output_mode + ': ' + out);
    assert.match(out, /todo\.txt/, output_mode + ': the ordinary file is still found');
  }
  const ssh = await executors.grep({ pattern: 'PRIVATE', path: home, glob: '.ssh/**', cwd: home });
  assert.doesNotMatch(ssh, /BEGIN OPENSSH/);
});

test('Stop hook: block keeps the turn going, continue:false ends it', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/agent-loop.js'), 'utf8');
  assert.match(src, /if \(v\.blocked && !v\.stop && stopHookBlocks < \(v\.loopLimit != null \? v\.loopLimit : 3\)\) \{/);
  assert.match(src, /if \(v\.additionalContext && !v\.stop && hookNudges < 5\) \{/);
});

test('round 26: web fetch refuses IPv6 loopback, link-local, private and IPv4-in-IPv6 literals', async () => {
  const ws = require('../electron/tools/web-search');
  for (const u of ['http://[::1]/', 'http://[::1]:8080/x', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[fe80::1]/', 'http://[fd00:ec2::254]/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://[::7f00:1]/', 'http://[fec0::1]/', 'http://[ff02::1]/']) {
    await assert.rejects(ws.assertPublicFetchTarget(u, null), /SSRF blocked/, u);
  }
  assert.strictEqual(ws.isPrivateIpAddress('2606:4700:4700::1111'), false, 'a public IPv6 address is still allowed');
  assert.strictEqual(ws.isPrivateIpAddress('8.8.8.8'), false);
});
