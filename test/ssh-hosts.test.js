'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// SSH / VPS hosts: config validation, passwords never persisted, known_hosts flow.
// No real SSH: the end-to-end host-key check uses an in-process fake ssh2 server on 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ssh-hosts-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(TMP, 'environments.json');
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
process.env.AKRON_DISABLE_SAFE_STORAGE = '1';
process.env.AUTOBOT_KNOWN_HOSTS_FILE = path.join(TMP, 'known_hosts');
delete process.env.SSH_AUTH_SOCK; // never touch the developer's real agent

const sshHosts = require('../electron/ssh-hosts');
const environments = require('../electron/environments');
const secretstore = require('../electron/secretstore');

function fakeKeyBlob(type = 'ssh-ed25519', bytes = crypto.randomBytes(32)) {
  const t = Buffer.from(type);
  const a = Buffer.alloc(4); a.writeUInt32BE(t.length);
  const b = Buffer.alloc(4); b.writeUInt32BE(bytes.length);
  return Buffer.concat([a, t, b, bytes]);
}

test.after(() => {
  try { environments.closeSshPool(); } catch (_) {}
  fs.rmSync(TMP, { recursive: true, force: true });
});

// ssh2 1.17 produces a malformed ed25519 key pair for ~1 in 256 seeds (a leading
// zero byte dropped: a 31-byte public key, or a private key it can't parse
// back). Akron never generates SSH keys with ssh2; tests use well-formed ones.
function goodKeyPair(utils) {
  for (let i = 0; i < 50; i++) {
    const kp = utils.generateKeyPairSync('ed25519');
    const pubOk = Buffer.from(String(kp.public).split(' ')[1] || '', 'base64').length === 51;
    const priv = utils.parseKey(kp.private);
    if (pubOk && !(priv instanceof Error)) return kp;
  }
  throw new Error('could not generate a well-formed ed25519 key');
}

test('validateHostConfig accepts agent and key auth', () => {
  const a = sshHosts.validateHostConfig({ host: 'vps.example.com', port: '2222', username: 'ubuntu' });
  assert.ok(a.ok, a.errors.join());
  assert.deepStrictEqual(
    { host: a.profile.host, port: a.profile.port, username: a.profile.username, authMethod: a.profile.authMethod, identityFile: a.profile.identityFile },
    { host: 'vps.example.com', port: 2222, username: 'ubuntu', authMethod: 'agent', identityFile: '' },
  );
  const k = sshHosts.validateHostConfig({ host: '203.0.113.7', username: 'root', authMethod: 'key', identityFile: '~/.ssh/id_ed25519' });
  assert.ok(k.ok);
  assert.strictEqual(k.profile.port, 22);
  assert.strictEqual(k.profile.identityFile, '~/.ssh/id_ed25519');
  assert.ok(sshHosts.validateHostConfig({ host: '[2001:db8::1]', username: 'me' }).ok, 'IPv6 in brackets');
});

test('validateHostConfig rejects bad input', () => {
  const bad = (input, re) => {
    const r = sshHosts.validateHostConfig(input);
    assert.strictEqual(r.ok, false, JSON.stringify(input));
    assert.ok(r.errors.some((e) => re.test(e)), `${JSON.stringify(input)} -> ${r.errors}`);
  };
  bad({ username: 'u' }, /Host is required/);
  bad({ host: '-oProxyCommand=touch /tmp/x', username: 'u' }, /hostname or IP/);
  bad({ host: 'a b', username: 'u' }, /hostname or IP/);
  bad({ host: 'h', username: 'u', port: 0 }, /Port/);
  bad({ host: 'h', username: 'u', port: 70000 }, /Port/);
  bad({ host: 'h', username: 'u', port: 'abc' }, /Port/);
  bad({ host: 'h' }, /User is required/);
  bad({ host: 'h', username: '-l' }, /User/);
  bad({ host: 'h', username: 'u', authMethod: 'key' }, /private-key file/);
  bad({ host: 'h', username: 'u', authMethod: 'key', identityFile: '~/.ssh/id_ed25519.pub' }, /not the \.pub/);
  bad({ host: 'h', username: 'u', authMethod: 'password' }, /Auth must be/);
});

test('passwords are dropped by validation', () => {
  const r = sshHosts.validateHostConfig({ host: 'h', username: 'u', password: 'hunter2', passphrase: 'pp' });
  assert.ok(r.ok);
  assert.deepStrictEqual(r.droppedSecrets.sort(), ['passphrase', 'password']);
  assert.ok(r.warnings[0].includes('never saved'));
  assert.ok(!('password' in r.profile) && !('passphrase' in r.profile));
});

test('saving a host never persists a password, and deletes a legacy one', () => {
  const pw = 'hunter2-PLAINTEXT-' + crypto.randomBytes(4).toString('hex');
  const pp = 'passphrase-PLAINTEXT-' + crypto.randomBytes(4).toString('hex');
  const saved = environments.saveSshProfile({ host: 'vps.example.com', username: 'ubuntu', password: pw, passphrase: pp, secret: pw, authMethod: 'agent' });
  assert.ok(saved.ok, saved.error);
  const id = saved.profile.id;
  const disk = fs.readFileSync(process.env.AUTOBOT_ENVIRONMENTS_FILE, 'utf8');
  assert.ok(!disk.includes(pw) && !disk.includes(pp), 'no password in environments.json');
  assert.ok(!/"(password|passphrase|secret)"/.test(disk), 'no secret keys in environments.json');
  assert.strictEqual(secretstore.get('env:ssh:' + id), null, 'nothing in the secret store');
  const secretsFile = path.join(process.env.AUTOBOT_HOME, 'secrets.json');
  if (fs.existsSync(secretsFile)) assert.ok(!fs.readFileSync(secretsFile, 'utf8').includes('env:ssh:' + id));

  // A password an older version stored is reported, then removed on re-save.
  secretstore.set('env:ssh:' + id, 'old-password');
  const st = environments.getState();
  assert.strictEqual(st.sshProfiles.find((p) => p.id === id).legacySecret, true);
  assert.ok(!JSON.stringify(st).includes('old-password'), 'state never carries the secret');
  const again = environments.saveSshProfile({ ...saved.profile, password: 'x' });
  assert.ok(again.ok);
  assert.strictEqual(secretstore.get('env:ssh:' + id), null, 'legacy secret deleted');

  // Invalid input is refused and nothing is written.
  const before = fs.readFileSync(process.env.AUTOBOT_ENVIRONMENTS_FILE, 'utf8');
  const bad = environments.saveSshProfile({ host: '-oProxyCommand=x', username: 'u', password: pw });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(fs.readFileSync(process.env.AUTOBOT_ENVIRONMENTS_FILE, 'utf8'), before);
  environments.deleteSshProfile(id);
});

test('known_hosts: unknown -> confirmed -> match; changed key refused', () => {
  const kh = path.join(TMP, 'kh-flow');
  const blob = fakeKeyBlob();
  const host = 'vps.example.com';
  const v1 = sshHosts.createHostVerifier({ host, port: 2222, file: kh });
  assert.strictEqual(v1.verifier(blob), false, 'unknown host refused');
  const e1 = v1.error();
  assert.strictEqual(e1.code, 'HOST_KEY_UNKNOWN');
  assert.match(e1.hostKey.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.strictEqual(e1.hostKey.keyType, 'ssh-ed25519');

  // The fingerprint the user confirmed must be the key that gets written.
  const wrong = sshHosts.appendKnownHost({ ...e1.hostKey, fingerprint: 'SHA256:' + 'A'.repeat(43) }, kh);
  assert.strictEqual(wrong.ok, false);
  assert.ok(!fs.existsSync(kh));

  const ok = sshHosts.appendKnownHost(e1.hostKey, kh);
  assert.ok(ok.ok, ok.error);
  assert.strictEqual(fs.readFileSync(kh, 'utf8'), `[vps.example.com]:2222 ssh-ed25519 ${blob.toString('base64')}\n`);
  assert.ok(sshHosts.appendKnownHost(e1.hostKey, kh).already, 'idempotent');

  const v2 = sshHosts.createHostVerifier({ host, port: 2222, file: kh });
  assert.strictEqual(v2.verifier(blob), true, 'trusted key matches');
  assert.strictEqual(v2.error(), null);

  // Same host, same type, different key: refused, and never overwritten.
  const other = fakeKeyBlob();
  const v3 = sshHosts.createHostVerifier({ host, port: 2222, file: kh });
  assert.strictEqual(v3.verifier(other), false);
  const e3 = v3.error();
  assert.strictEqual(e3.code, 'HOST_KEY_MISMATCH');
  assert.match(e3.message, /ssh-keygen -R/);
  const over = sshHosts.appendKnownHost(e3.hostKey, kh);
  assert.strictEqual(over.ok, false);
  assert.strictEqual(fs.readFileSync(kh, 'utf8').split('\n').filter(Boolean).length, 1);

  // Port 22 is a different known_hosts name than port 2222.
  const v4 = sshHosts.createHostVerifier({ host, port: 22, file: kh });
  assert.strictEqual(v4.verifier(blob), false);
  assert.strictEqual(v4.error().code, 'HOST_KEY_UNKNOWN');
});

test('known_hosts: hashed names, wildcards, negation, @revoked, other key types', () => {
  const blob = fakeKeyBlob();
  const b64 = blob.toString('base64');
  const salt = crypto.randomBytes(20);
  const hmac = crypto.createHmac('sha1', salt).update('hashed.example.com').digest('base64');
  const text = [
    '# comment',
    `|1|${salt.toString('base64')}|${hmac} ssh-ed25519 ${b64}`,
    `*.wild.example,!bad.wild.example ssh-ed25519 ${b64}`,
    `@revoked revoked.example ssh-ed25519 ${b64}`,
    `rsa-only.example ssh-rsa ${fakeKeyBlob('ssh-rsa').toString('base64')}`,
  ].join('\n');
  const chk = (host, port = 22) => sshHosts.checkHostKey({ host, port, keyType: 'ssh-ed25519', keyB64: b64 }, text);
  assert.strictEqual(chk('hashed.example.com').status, 'match');
  assert.strictEqual(chk('HASHED.example.com').status, 'match', 'host names are case-insensitive');
  assert.strictEqual(chk('hashed.example.com', 2200).status, 'unknown');
  assert.strictEqual(chk('a.wild.example').status, 'match');
  assert.strictEqual(chk('bad.wild.example').status, 'unknown', 'negated pattern');
  assert.strictEqual(chk('revoked.example').status, 'revoked');
  const rsa = chk('rsa-only.example');
  assert.strictEqual(rsa.status, 'unknown');
  assert.deepStrictEqual(rsa.knownTypes, ['ssh-rsa']);
});

test('fingerprint matches ssh-keygen -lf', { skip: !(() => { try { execFileSync('ssh-keygen', ['-?'], { stdio: 'ignore' }); return true; } catch (e) { return e.status != null; } })() }, () => {
  const { utils } = require('ssh2');
  // ssh2 1.17 drops a leading zero byte from ~1 in 256 ed25519 keys (a 31-byte
  // key ssh-keygen rightly rejects). Akron never generates SSH keys with ssh2;
  // use a well-formed one so this test checks the fingerprint, not the library.
  const kp = goodKeyPair(utils);
  const pubFile = path.join(TMP, 'k.pub');
  fs.writeFileSync(pubFile, kp.public + '\n');
  const out = execFileSync('ssh-keygen', ['-lf', pubFile], { encoding: 'utf8' });
  const blob = Buffer.from(kp.public.split(' ')[1], 'base64');
  assert.ok(out.includes(sshHosts.fingerprintSha256(blob)), `${out} vs ${sshHosts.fingerprintSha256(blob)}`);
});

test('ssh connection is refused until the host key is confirmed (fake in-process server)', async () => {
  const { Server, utils } = require('ssh2');
  const hostKey = goodKeyPair(utils);
  const clientKey = goodKeyPair(utils);
  const allowed = utils.parseKey(clientKey.public);
  const keyFile = path.join(TMP, 'id_test');
  fs.writeFileSync(keyFile, clientKey.private, { mode: 0o600 });
  let execs = 0;
  const srv = new Server({ hostKeys: [hostKey.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => {
      if (ctx.method === 'publickey' && ctx.key.algo === allowed.type && ctx.key.data.equals(allowed.getPublicSSH())) {
        if (!ctx.signature || allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true) return ctx.accept();
      }
      ctx.reject(['publickey']);
    });
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('exec', (acc) => {
        execs++;
        const s = acc();
        s.write('Linux fakehost 6.1\n/home/fake\npy3=no\n');
        s.exit(0);
        s.end();
      });
    }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const kh = process.env.AUTOBOT_KNOWN_HOSTS_FILE;
  try { fs.rmSync(kh, { force: true }); } catch (_) {}
  const draft = { host: '127.0.0.1', port, username: 'fake', authMethod: 'key', identityFile: keyFile };
  try {
    const first = await environments.testSsh(draft);
    assert.strictEqual(first.ok, false);
    assert.strictEqual(first.code, 'HOST_KEY_UNKNOWN', first.error);
    assert.strictEqual(execs, 0, 'nothing ran before the key was trusted');
    const expectFp = sshHosts.fingerprintSha256(Buffer.from(hostKey.public.split(' ')[1], 'base64'));
    assert.strictEqual(first.hostKey.fingerprint, expectFp);

    const trust = environments.trustHostKey(first.hostKey);
    assert.ok(trust.ok, trust.error);
    const second = await environments.testSsh(draft);
    assert.ok(second.ok, second.error);
    assert.strictEqual(second.remoteCwd, '/home/fake');
    assert.strictEqual(second.python3, false);
    assert.strictEqual(execs, 1);

    // Server key changes: refused with HOST_KEY_MISMATCH, nothing runs.
    environments.closeSshPool();
    fs.writeFileSync(kh, `[127.0.0.1]:${port} ssh-ed25519 ${fakeKeyBlob().toString('base64')}\n`);
    const third = await environments.testSsh(draft);
    assert.strictEqual(third.code, 'HOST_KEY_MISMATCH', third.error);
    assert.strictEqual(execs, 1);
    assert.strictEqual(environments.trustHostKey(third.hostKey).ok, false, 'a changed key is never overwritten');
  } finally {
    environments.closeSshPool();
    await new Promise((r) => srv.close(r));
  }
});

test('remote folder browser and file read/write over SFTP (fake in-process server)', async () => {
  const { Server, utils } = require('ssh2');
  const { STATUS_CODE } = utils.sftp;
  const hostKey = goodKeyPair(utils);
  const clientKey = goodKeyPair(utils);
  const allowed = utils.parseKey(clientKey.public);
  const keyFile = path.join(TMP, 'id_sftp');
  fs.writeFileSync(keyFile, clientKey.private, { mode: 0o600 });
  // The fake server's filesystem is a temp folder; "/" on the server maps to it.
  const root = fs.mkdtempSync(path.join(TMP, 'remote-'));
  fs.mkdirSync(path.join(root, 'home', 'fake', 'app', 'src'), { recursive: true });
  fs.mkdirSync(path.join(root, 'home', 'fake', '.hidden'));
  fs.writeFileSync(path.join(root, 'home', 'fake', 'app', 'README.md'), '# remote\n');
  const local = (p) => path.join(root, path.posix.normalize(p === '.' ? '/home/fake' : p));
  const attrsOf = (st) => ({ mode: st.mode, uid: 0, gid: 0, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) });
  const srv = new Server({ hostKeys: [hostKey.private] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => (ctx.method === 'publickey' && ctx.key.data.equals(allowed.getPublicSSH()) ? ctx.accept() : ctx.reject(['publickey'])));
    client.on('ready', () => client.on('session', (accept) => {
      const session = accept();
      session.on('exec', (acc, _rej, info) => { const s = acc(); if (/^mkdir -p /.test(info.command)) fs.mkdirSync(local(info.command.slice(9).replace(/'/g, '')), { recursive: true }); s.exit(0); s.end(); });
      session.on('sftp', (acc) => {
        const sftp = acc();
        const handles = new Map();
        let n = 0;
        const newHandle = (v) => { const h = Buffer.from(String(++n)); handles.set(h.toString(), v); return h; };
        sftp.on('REALPATH', (id, p) => { const abs = p === '.' ? '/home/fake' : path.posix.normalize(p); sftp.name(id, [{ filename: abs, longname: abs, attrs: {} }]); });
        const stat = (id, p) => { try { sftp.attrs(id, attrsOf(fs.statSync(local(p)))); } catch (_) { sftp.status(id, STATUS_CODE.NO_SUCH_FILE); } };
        sftp.on('STAT', stat);
        sftp.on('LSTAT', stat);
        sftp.on('OPENDIR', (id, p) => {
          try { sftp.handle(id, newHandle({ dir: local(p), names: fs.readdirSync(local(p)), done: false })); } catch (_) { sftp.status(id, STATUS_CODE.NO_SUCH_FILE); }
        });
        sftp.on('READDIR', (id, h) => {
          const d = handles.get(h.toString());
          if (!d || d.done) return sftp.status(id, STATUS_CODE.EOF);
          d.done = true;
          sftp.name(id, d.names.map((name) => { const st = fs.statSync(path.join(d.dir, name)); return { filename: name, longname: (st.isDirectory() ? 'd' : '-') + 'rwxr-xr-x 1 u g 0 Jan 1 ' + name, attrs: attrsOf(st) }; }));
        });
        sftp.on('OPEN', (id, p, flags) => {
          const mode = utils.sftp.flagsToString(flags);
          try { sftp.handle(id, newHandle({ fd: fs.openSync(local(p), mode) })); } catch (_) { sftp.status(id, STATUS_CODE.NO_SUCH_FILE); }
        });
        sftp.on('FSTAT', (id, h) => sftp.attrs(id, attrsOf(fs.fstatSync(handles.get(h.toString()).fd))));
        sftp.on('READ', (id, h, offset, len) => {
          const buf = Buffer.alloc(len);
          const got = fs.readSync(handles.get(h.toString()).fd, buf, 0, len, offset);
          if (!got) return sftp.status(id, STATUS_CODE.EOF);
          sftp.data(id, buf.subarray(0, got));
        });
        sftp.on('WRITE', (id, h, offset, data) => { fs.writeSync(handles.get(h.toString()).fd, data, 0, data.length, offset); sftp.status(id, STATUS_CODE.OK); });
        sftp.on('CLOSE', (id, h) => { const v = handles.get(h.toString()); if (v && v.fd != null) fs.closeSync(v.fd); handles.delete(h.toString()); sftp.status(id, STATUS_CODE.OK); });
      });
    }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const prof = { host: '127.0.0.1', port, username: 'fake', authMethod: 'key', identityFile: keyFile };
  fs.writeFileSync(process.env.AUTOBOT_KNOWN_HOSTS_FILE, `[127.0.0.1]:${port} ${hostKey.public.split(' ').slice(0, 2).join(' ')}\n`);
  try {
    const home = await environments.sshListDir(prof, '~');
    assert.ok(home.ok, home.error);
    assert.strictEqual(home.path, '/home/fake');
    assert.deepStrictEqual(home.entries.map((e) => e.name), ['app'], 'hidden folders are left out');
    assert.strictEqual(home.parent, '/home');
    const app = await environments.sshListDir(prof, '/home/fake/app');
    assert.deepStrictEqual(app.entries.map((e) => [e.name, e.isDir]), [['src', true], ['README.md', false]], 'folders first');

    const r = await environments.sshFsOpForTest(prof, 'readFile', { path: '~/app/README.md' });
    assert.ok(r.ok, r.error);
    assert.strictEqual(r.content, '# remote\n');
    assert.strictEqual(r.path, '/home/fake/app/README.md');
    const big = 'x'.repeat(300 * 1024) + '\n'; // over Linux's 128 KiB single-argument limit
    const w = await environments.sshFsOpForTest(prof, 'writeFile', { path: '/home/fake/app/new/dir/big.txt', content: big });
    assert.ok(w.ok, w.error);
    assert.strictEqual(fs.readFileSync(path.join(root, 'home/fake/app/new/dir/big.txt'), 'utf8'), big);
  } finally {
    environments.closeSshPool();
    await new Promise((r) => srv.close(r));
  }
});
