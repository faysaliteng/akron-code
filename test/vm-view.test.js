'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Desktop VM live view: capability detection against fake local agents.
// No real VM: fake NDJSON TCP agents on 127.0.0.1 and a fake `akronctl mcp-serve`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-vm-view-'));
const EMPTY_EP = path.join(TMP, 'no-endpoints');
fs.mkdirSync(EMPTY_EP);
process.env.AKRON_DESKTOP_ENDPOINTS_DIR = EMPTY_EP; // never see the developer's real VMs
process.env.AKRON_DESKTOP_AKRONCTL = path.join(TMP, 'missing-akronctl');

const vmView = require('../electron/vm-view');

// 1x1 JPEG
const JPEG_B64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==';

function fakeAgent({ osType = 'windows', capture = 'ok', garbage = false } = {}) {
  const calls = [];
  const srv = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('error', () => {});
    sock.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (garbage) { sock.write('HTTP/1.1 400 Bad Request\r\n\r\n'); sock.end(); return; }
        const req = JSON.parse(line);
        calls.push(req);
        let resp;
        if (req.cmd === 'ping') resp = { type: 'pong', id: req.id, agentVersion: '2.3.0', osType };
        else if (req.cmd === 'exec') {
          const isCapture = String(req.command).includes('CopyFromScreen');
          if (!isCapture) resp = { type: 'execResult', id: req.id, exitCode: 0, stdout: "akron-ok\r\n", stderr: '', durationMs: 5 };
          else if (capture === 'amsi') resp = { type: 'execResult', id: req.id, exitCode: 1, stdout: '', stderr: '#< CLIXML <S S="Error">This script contains malicious content and has been blocked by your antivirus software.</S> FullyQualifiedErrorId : ScriptContainedMaliciousContent', durationMs: 9 };
          else resp = { type: 'execResult', id: req.id, exitCode: 0, stdout: `AKRONFRAME:1920x1080:640x360:${JPEG_B64}\r\n`, stderr: '', durationMs: 42 };
        } else resp = { type: 'error', id: req.id, error: 'unknown cmd' };
        sock.write(JSON.stringify(resp) + '\n');
      }
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, calls })));
}
const close = (srv) => new Promise((r) => srv.close(r));

test.beforeEach(() => vmView._reset());
test.after(() => { vmView.stopAll(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('no agent listening: not reachable, live view unavailable', async () => {
  const probeSrv = net.createServer();
  await new Promise((r) => probeSrv.listen(0, '127.0.0.1', r));
  const freePort = probeSrv.address().port;
  await close(probeSrv);
  const r = await vmView.probe(freePort, { fresh: true });
  assert.strictEqual(r.reachable, false);
  assert.strictEqual(r.capabilities.liveView, false);
  assert.match(r.error, /No Akron Desktop guest agent/);
  const f = await vmView.captureFrame(freePort);
  assert.strictEqual(f.ok, false);
  assert.strictEqual(f.unavailable, true);
});

test('windows agent: live view via guest exec, low-rate frames', async () => {
  const { srv, port, calls } = await fakeAgent();
  try {
    const r = await vmView.probe(port, { fresh: true });
    assert.strictEqual(r.reachable, true);
    assert.strictEqual(r.agentVersion, '2.3.0');
    assert.strictEqual(r.osType, 'windows');
    assert.strictEqual(r.capabilities.agentExec, true);
    assert.strictEqual(r.capabilities.liveView, true);
    assert.strictEqual(r.source, 'agent-exec');
    assert.strictEqual(r.capabilities.snapshot, false);
    assert.deepStrictEqual(calls.map((c) => c.cmd), ['ping', 'exec']);
    assert.ok(calls.every((c) => typeof c.id === 'string' && c.id.length > 0), 'every request has an id');

    const f1 = await vmView.captureFrame(port);
    assert.ok(f1.ok, f1.error);
    assert.strictEqual(f1.source, 'agent-exec');
    assert.strictEqual(f1.dataUrl, 'data:image/jpeg;base64,' + JPEG_B64);
    assert.deepStrictEqual([f1.screenWidth, f1.screenHeight, f1.width, f1.height], [1920, 1080, 640, 360]);
    const captures = () => calls.filter((c) => c.cmd === 'exec' && String(c.command).includes('CopyFromScreen')).length;
    assert.strictEqual(captures(), 1);
    const exec = calls.find((c) => String(c.command).includes('CopyFromScreen'));
    assert.strictEqual(exec.shell, 'powershell');

    // Called again right away: the last frame comes back, no second capture.
    const f2 = await vmView.captureFrame(port);
    assert.strictEqual(f2.cached, true);
    assert.strictEqual(captures(), 1);
    // Two overlapping calls after the interval share one capture.
    await new Promise((r) => setTimeout(r, vmView.MIN_FRAME_INTERVAL_MS + 50));
    const [a, b] = await Promise.all([vmView.captureFrame(port), vmView.captureFrame(port)]);
    assert.ok(a.ok && b.ok);
    assert.strictEqual(captures(), 2);
  } finally { await close(srv); }
});

test('Defender (AMSI) blocking the capture is reported, not worked around', async () => {
  const { srv, port, calls } = await fakeAgent({ capture: 'amsi' });
  try {
    const f = await vmView.captureFrame(port);
    assert.strictEqual(f.ok, false);
    assert.strictEqual(f.blocked, true);
    assert.strictEqual(f.error, vmView.AMSI_BLOCKED);
    assert.strictEqual(calls.filter((c) => String(c.command || '').includes('CopyFromScreen')).length, 1, 'no retry with a different script');
  } finally { await close(srv); }
});

test('non-Windows guest without the host tool: live view unavailable', async () => {
  const { srv, port, calls } = await fakeAgent({ osType: 'linux' });
  try {
    const r = await vmView.probe(port, { fresh: true });
    assert.strictEqual(r.reachable, true);
    assert.strictEqual(r.capabilities.agentExec, false);
    assert.strictEqual(r.capabilities.liveView, false);
    assert.deepStrictEqual(calls.map((c) => c.cmd), ['ping'], 'no exec sent to a non-Windows guest');
  } finally { await close(srv); }
});

test('a port that is not an Akron agent is not trusted', async () => {
  const { srv, port } = await fakeAgent({ garbage: true });
  try {
    const r = await vmView.probe(port, { fresh: true, timeoutMs: 800 });
    assert.strictEqual(r.reachable, false);
    assert.strictEqual(r.capabilities.liveView, false);
  } finally { await close(srv); }
});

test('snapshot before risky action: not available, names the needed API', async () => {
  const s = await vmView.snapshotBeforeRisky({ port: 59617, reason: 'rm -rf' });
  assert.strictEqual(s.ok, false);
  assert.strictEqual(s.available, false);
  assert.strictEqual(s.message, "Not available — Akron Desktop doesn't expose this yet");
  assert.match(s.needed, /takeLiveSnapshot/);
  const { srv, port } = await fakeAgent();
  try {
    const r = await vmView.probe(port, { fresh: true });
    assert.strictEqual(r.capabilities.snapshot, false);
    assert.strictEqual(r.snapshot.message, s.message);
  } finally { await close(srv); }
});

test('discoverEndpoints reads Akron Desktop endpoints.json and skips dead VMs', () => {
  const dir = path.join(TMP, 'ep');
  fs.mkdirSync(path.join(dir, 'akron-vm-aaaa1111'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'akron-vm-bbbb2222'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'not-a-vm'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'akron-vm-aaaa1111', 'endpoints.json'), JSON.stringify({ vmID: 'AAAA1111-0000', agentExecTCPPort: 59617, pid: process.pid, displayWidth: 1920, displayHeight: 1080 }));
  fs.writeFileSync(path.join(dir, 'akron-vm-bbbb2222', 'endpoints.json'), JSON.stringify({ vmID: 'BBBB2222-0000', agentExecTCPPort: 62601, pid: 999999 }));
  const list = vmView.discoverEndpoints(dir);
  assert.deepStrictEqual(list, [{ vmID: 'AAAA1111-0000', port: 59617, displayWidth: 1920, displayHeight: 1080 }]);
});

test('host-side vm_screenshot (fake akronctl mcp-serve) is preferred when present', { skip: process.platform === 'win32' }, async () => {
  const { srv, port } = await fakeAgent();
  const epDir = path.join(TMP, 'ep-mcp');
  fs.mkdirSync(path.join(epDir, 'akron-vm-cccc3333'), { recursive: true });
  fs.writeFileSync(path.join(epDir, 'akron-vm-cccc3333', 'endpoints.json'), JSON.stringify({ vmID: 'CCCC3333-0000', agentExecTCPPort: port, pid: process.pid }));
  const fakeJs = path.join(TMP, 'fake-akronctl.js');
  fs.writeFileSync(fakeJs, `
    const rl = require('readline').createInterface({ input: process.stdin });
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    rl.on('line', (l) => {
      const m = JSON.parse(l);
      if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { serverInfo: { name: 'akron-desktop' } } });
      else if (m.method === 'tools/list') out({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'vm_list' }, { name: 'vm_screenshot' }] } });
      else if (m.method === 'tools/call' && m.params.name === 'vm_screenshot') {
        if (m.params.arguments.vm !== 'CCCC3333-0000') return out({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: 'no such vm' }] } });
        out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ width: 1280, height: 800 }) }, { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] } });
      }
    });`);
  const bin = path.join(TMP, 'akronctl');
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${fakeJs}" "$@"\n`, { mode: 0o755 });
  const prev = process.env.AKRON_DESKTOP_AKRONCTL;
  process.env.AKRON_DESKTOP_AKRONCTL = bin;
  try {
    const r = await vmView.probe(port, { fresh: true, endpointsDir: epDir });
    assert.strictEqual(r.vmID, 'CCCC3333-0000');
    assert.strictEqual(r.capabilities.mcpScreenshot, true, r.error);
    assert.strictEqual(r.source, 'akron-mcp');
    const f = await vmView.captureFrame(port, { endpointsDir: epDir });
    assert.ok(f.ok, f.error);
    assert.strictEqual(f.source, 'akron-mcp');
    assert.strictEqual(f.dataUrl, 'data:image/png;base64,iVBORw0KGgo=');
    assert.deepStrictEqual([f.width, f.height], [1280, 800]);
  } finally {
    process.env.AKRON_DESKTOP_AKRONCTL = prev;
    vmView.stopAll();
    await close(srv);
  }
});
