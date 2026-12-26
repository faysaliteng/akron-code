'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 7: the Akron Server image stays safe to publish. It runs as a non-root user, has a
// healthcheck and volumes for its own files, bakes in no secret, ships only what the server needs,
// and the compose example publishes the port on loopback only. Static checks: no Docker needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'docker', 'akron-server');
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');

test('the Dockerfile runs as a non-root user with a healthcheck and data volumes', () => {
  const df = read('Dockerfile');
  const users = [...df.matchAll(/^USER\s+(\S+)/gm)].map((m) => m[1]);
  assert.ok(users.length, 'a USER line');
  assert.notEqual(users[users.length - 1], 'root');
  assert.notEqual(users[users.length - 1], '0');
  assert.match(df, /^HEALTHCHECK .*\n?.*akron\.js", "server", "health"/m);
  assert.match(df, /^VOLUME \["\/data", "\/workspace"\]/m);
  assert.match(df, /AUTOBOT_HOME=\/data/);
  assert.match(df, /npm ci --omit=dev/);
  assert.match(df, /daemon", "start", "--foreground"/);
});

test('no secret is baked into the image', () => {
  const df = read('Dockerfile');
  for (const line of df.split('\n').filter((l) => /^\s*(ENV|ARG)\b/.test(l) || /^\s{4}[A-Z_]+=/.test(l))) {
    assert.doesNotMatch(line, /(API_KEY|TOKEN|SECRET|PASSWORD)\s*=/i, line);
  }
  assert.doesNotMatch(df, /^COPY .*\.(env|pem|key)\b/m);
  const ignore = read('Dockerfile.dockerignore');
  assert.match(ignore, /^\*\*$/m, 'everything is ignored unless listed');
  assert.match(ignore, /\.env/);
});

test('the compose example publishes the port on loopback only and keeps a data volume', () => {
  const c = read('compose.yaml');
  const ports = [...c.matchAll(/^\s+- "([^"]+:9478)"/gm)].map((m) => m[1]);
  assert.deepEqual(ports, ['127.0.0.1:9478:9478']);
  assert.match(c, /akron-data:\/data/);
  assert.match(c, /no-new-privileges:true/);
  assert.doesNotMatch(c, /^\s+(AKRON_REMOTE_TOKEN|AKRON_SERVER_VAULT_KEY):\s*"?[0-9a-f]{16,}/m);
});

test('everything the image copies exists and the server code it needs is inside it', () => {
  const df = read('Dockerfile');
  const root = path.join(__dirname, '..');
  for (const m of df.matchAll(/^COPY (?!--from)(\S+)/gm)) {
    for (const src of m[1].split(/\s+/)) assert.ok(fs.existsSync(path.join(root, src)), `${src} is missing`);
  }
  // The server starts with nothing but what the image copies: the folders it names are let through, and the daemon loads from them.
  const ignore = read('Dockerfile.dockerignore'); const os = require('node:os'); const box = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-image-'));
  try {
    for (const m of df.matchAll(/^COPY (?!--from)(\S+?)\/? \.\//gm)) { if (/^package/.test(m[1])) { fs.copyFileSync(path.join(root, m[1]), path.join(box, m[1])); continue; } assert.ok(ignore.split('\n').includes(`!${m[1]}/`), `${m[1]}/ is let through`); fs.mkdirSync(path.dirname(path.join(box, m[1])), { recursive: true }); fs.cpSync(path.join(root, m[1]), path.join(box, m[1]), { recursive: true }); }
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(box, 'node_modules'));
    require('node:child_process').execFileSync(process.execPath, ['-e', "require('./electron/daemon.js'); process.exit(0)"], { cwd: box, stdio: 'pipe', timeout: 60000 });
  } finally { fs.rmSync(box, { recursive: true, force: true }); }
  // The daemon reads no file outside what the image copies (package.json, bin/, electron/, swoopdive/, resources/skills/).
  for (const f of ['electron/daemon.js', 'electron/server-tasks.js', 'electron/server-vault.js', 'electron/server-api.js', 'electron/sync-store.js']) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /require\('\.\.\/(src|scripts|public|website)\//, f);
  }
});
