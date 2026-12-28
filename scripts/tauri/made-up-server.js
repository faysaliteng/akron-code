'use strict';
// A real Akron Server ("Your server", electron/daemon.js) on this computer for the walk (tour-hosts.js), as a program of its own
// in a made-up home, with a made-up agent. `node made-up-server.js` prints one line: { base, token, fingerprint }.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

async function main() {
  const daemon = require('../../electron/daemon'); const remote = require('../../electron/remote-server');
  const dataDir = path.join(os.homedir(), 'server'); fs.mkdirSync(path.join(dataDir, 'proj'), { recursive: true }); const token = 'S'.repeat(64);
  const says = (o) => String(o.messages[o.messages.length - 1].content);
  const srv = daemon.createServerParts({
    dataDir, cwd: dataDir, token, resolveRuntime: async () => ({ provider: { model: 'made-up-1' } }), push: { sendPushAlert: async () => ({ ok: true }) },
    runAgentImpl: async (o) => { for (let i = 0; i < (/slowly/.test(says(o)) ? 600 : 1); i += 1) { if (o.signal && o.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' }); await new Promise((r) => setTimeout(r, 50)); } return [...o.messages, { role: 'assistant', content: `The server did: ${says(o)}` }]; },
  });
  const rs = remote.createRemoteServer({ port: 0, host: '127.0.0.1', token, workspaceRoot: dataDir, dataDir, api: srv.api }); const { port } = await rs.start();
  console.log(JSON.stringify({ base: `http://127.0.0.1:${port}`, token, fingerprint: srv.vault.publicInfo().fingerprint }));
  process.stdin.resume(); process.stdin.on('end', () => process.exit(0)); // it ends with the walk
}

async function madeUpServer() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-own-server-')));
  const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local'), AUTOBOT_HOME: path.join(home, '.autobot') };
  const p = spawn(process.execPath, [__filename], { env, stdio: ['pipe', 'pipe', 'pipe'] }); let err = ''; p.stderr.on('data', (d) => { err += d; });
  const first = await new Promise((ok, bad) => { let out = ''; p.stdout.on('data', (d) => { out += d; const l = out.split('\n').find((x) => x.startsWith('{"base"')); if (l) ok(JSON.parse(l)); }); p.on('exit', (c) => bad(new Error(`the server ended (${c}): ${err.slice(-600)}`))); });
  return { ...first, pairing: `akron-pair:1:${Buffer.from(JSON.stringify({ u: first.base, t: first.token, f: first.fingerprint.replace(/\s/g, '') })).toString('base64url')}`, home, close() { p.stdin.end(); } };
}
module.exports = { madeUpServer };
if (require.main === module) main().catch((e) => { console.error(e.stack); process.exit(1); });
