'use strict';
// Another computer to work on, for the walk through the app: an SSH server at 127.0.0.1 that lets one key in and runs what it is told
// in a folder of the test. Its host key is new each time, so the app has to ask whether to trust it.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Server, utils } = require('ssh2');

/** Its files, to look at (SFTP: where am I, what is in a folder, what is this). */
function files(sftp, there) {
  const { STATUS_CODE: S } = utils.sftp; const open = new Map(); let n = 0; const abs = (p) => path.resolve(there, p);
  const about = (p) => { const s = fs.lstatSync(p); return { mode: s.mode, uid: s.uid, gid: s.gid, size: s.size, atime: s.atimeMs / 1000, mtime: s.mtimeMs / 1000 }; };
  const or = (id, f) => { try { f(); } catch (e) { sftp.status(id, e.code === 'ENOENT' ? S.NO_SUCH_FILE : S.FAILURE); } };
  sftp.on('REALPATH', (id, p) => or(id, () => { const f = abs(p); sftp.name(id, [{ filename: f, longname: f, attrs: about(f) }]); }));
  for (const w of ['STAT', 'LSTAT']) sftp.on(w, (id, p) => or(id, () => sftp.attrs(id, about(abs(p)))));
  sftp.on('OPENDIR', (id, p) => or(id, () => { const h = Buffer.from(String(n += 1)); open.set(h.toString(), { dir: abs(p), list: fs.readdirSync(abs(p)) }); sftp.handle(id, h); }));
  sftp.on('READDIR', (id, h) => or(id, () => { const d = open.get(h.toString()); if (!d || !d.list.length) { sftp.status(id, S.EOF); return; } sftp.name(id, d.list.splice(0).map((f) => ({ filename: f, longname: f, attrs: about(path.join(d.dir, f)) }))); }));
  sftp.on('CLOSE', (id, h) => { open.delete(h.toString()); sftp.status(id, S.OK); });
}

module.exports = async (dir) => {
  const mine = utils.generateKeyPairSync('ed25519'); const host = utils.generateKeyPairSync('ed25519'); const allowed = utils.parseKey(mine.public);
  const keyFile = path.join(dir, 'ssh-key'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(keyFile, mine.private, { mode: 0o600 });
  const there = path.join(dir, 'other-computer'); fs.mkdirSync(path.join(there, 'garden'), { recursive: true }); fs.writeFileSync(path.join(there, 'six.txt'), '6'); const ran = []; const open = new Set();
  const server = new Server({ hostKeys: [host.private] }, (client) => {
    open.add(client); client.on('close', () => open.delete(client)); client.on('error', () => {});
    client.on('authentication', (c) => { if (c.method === 'publickey' && c.key.algo === allowed.type && allowed.getPublicSSH().equals(c.key.data) && (!c.signature || allowed.verify(c.blob, c.signature, c.hashAlgo) === true)) c.accept(); else c.reject(['publickey']); });
    client.on('session', (accept) => { const at = accept(); at.on('sftp', (yes) => files(yes(), there)); at.on('exec', (ok, _no, info) => { ran.push(info.command); const s = ok(); const p = spawn('/bin/sh', ['-c', info.command], { cwd: there, env: { PATH: '/usr/bin:/bin', HOME: there } }); p.stdout.on('data', (d) => s.write(d)); p.stderr.on('data', (d) => s.stderr.write(d)); s.pipe(p.stdin); p.on('close', (code) => { s.exit(code === null ? 1 : code); s.end(); }); }); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, keyFile, there, ran, close: () => { for (const c of open) c.end(); server.close(); } };
};
