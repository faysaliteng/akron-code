'use strict';
/**
 * Akron Desktop VM live view.
 *
 * Akron Desktop (the separate local VM app) exposes two documented surfaces this
 * module uses, and nothing else:
 *
 * 1. Guest agent, forwarded to 127.0.0.1:<agentExecTCPPort> (59617 for the first
 *    VM), one JSON object per line:
 *      {"cmd":"ping","id"}  -> {"type":"pong","agentVersion","osType"}
 *      {"cmd":"exec","id","shell":"powershell","command"} -> {"type":"execResult","exitCode","stdout","stderr","durationMs"}
 * 2. `akronctl mcp-serve` (MCP over stdio), tool `vm_screenshot {vm}` -> a PNG of
 *    the VM display taken on the host through QMP screendump.
 *
 * Frame sources, best first:
 *   'akron-mcp'  — vm_screenshot. Host-side; needs no code in the guest; any guest OS.
 *   'agent-exec' — exec a PowerShell screen capture that prints base64 JPEG.
 *                  Windows guests only, and Microsoft Defender (AMSI) may block
 *                  the script as "malicious content". When it does, the view says
 *                  so; this module never tries to get around it.
 * Frames are polled at a low rate (MIN_FRAME_INTERVAL_MS) and never overlap.
 *
 * Snapshots: the guest agent has no snapshot command. `akronctl snapshot create`
 * and MCP `vm_snapshot create` copy the disk of a running VM without pausing it
 * (only the app's own menu item, VMController.takeLiveSnapshot, pauses first), so
 * neither is safe to call automatically. snapshotBeforeRisky() reports "not
 * available" and names the API that is needed.
 */
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const DEFAULT_PORT = 59617;
const HOST = '127.0.0.1';
const MIN_FRAME_INTERVAL_MS = 1500;
const MCP_IDLE_MS = 60 * 1000;
const NOT_AVAILABLE = "Not available — Akron Desktop doesn't expose this yet";
const SNAPSHOT_API_NEEDED = 'A live-snapshot call on the host side of Akron Desktop that pauses the VM first, e.g. guest-agent/coherence '
  + '{"cmd":"snapshot","id":"<uuid>","name":"<label>"} -> {"type":"snapshotResult","id":"<uuid>","ok":true,"snapshotID":"<uuid>"}, '
  + 'or `akronctl snapshot create --live <vm> <name>` / MCP vm_snapshot {"action":"create","live":true}, implemented with VMController.takeLiveSnapshot '
  + '(pause, APFS clone, resume). Today `akronctl snapshot create` and MCP vm_snapshot copy a running disk without pausing it.';
const AMSI_BLOCKED = 'Microsoft Defender in the guest blocked the PowerShell screen capture (AMSI: "ScriptContainedMaliciousContent"). '
  + 'Akron Code does not work around antivirus. Install Akron Desktop so `akronctl mcp-serve` (vm_screenshot) is available, or allow the script in Defender yourself.';

function validPort(port) {
  const p = Number(port);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : DEFAULT_PORT;
}

// ---------------- guest agent (TCP, NDJSON) ----------------

/**
 * Send one request and resolve with the first reply line whose id matches (or
 * the first id-less reply). Loopback only.
 */
function agentRequest(port, payload, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const id = payload.id || crypto.randomUUID();
    const msg = JSON.stringify({ ...payload, id }) + '\n';
    const sock = net.connect({ host: HOST, port: validPort(port) });
    let buf = '';
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch (_) {}
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => finish(Object.assign(new Error('Guest agent did not answer in time'), { code: 'ETIMEDOUT' })), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(msg));
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 32 * 1024 * 1024) return finish(new Error('Guest agent reply too large'));
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch (_) { continue; }
        if (obj && (obj.id === id || (obj.id == null && obj.type !== 'hello'))) return finish(null, obj);
      }
    });
    sock.on('error', (err) => finish(err));
    sock.on('close', () => finish(new Error('Guest agent closed the connection')));
  });
}

/**
 * Hunt 57: where Akron Desktop's akron-vm-<id>/endpoints.json folders are looked for when no folder is given:
 * AKRON_DESKTOP_ENDPOINTS_DIR, else the system temp folder (os.tmpdir()) and, on POSIX, /tmp as well (the
 * old hard-coded value, which Akron Desktop uses on macOS; os.tmpdir() is the per-user folder there).
 */
function endpointDirs() {
  if (process.env.AKRON_DESKTOP_ENDPOINTS_DIR) return [process.env.AKRON_DESKTOP_ENDPOINTS_DIR];
  const dirs = [os.tmpdir()];
  if (process.platform !== 'win32') dirs.push('/tmp');
  const seen = new Set();
  return dirs.filter((d) => {
    let key = d;
    try { key = fs.realpathSync(d); } catch (_) {}
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const VM_ID_RE = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;
/** A VM id as Akron Desktop writes it (hex and dashes); anything else is treated as "no id". */
function sanitizeVmID(vmID) {
  const s = String(vmID == null ? '' : vmID).trim();
  return VM_ID_RE.test(s) ? s : '';
}

/** Put `value` under `key` as the newest entry of `map`, dropping the oldest beyond `max` (a small LRU). */
function lruSet(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

/** VMs Akron Desktop is running, from its akron-vm-<id>/endpoints.json files (one folder, a list, or endpointDirs()). */
function discoverEndpoints(dir) {
  const roots = Array.isArray(dir) ? dir.filter(Boolean) : (dir ? [dir] : endpointDirs());
  const out = [];
  const seenVm = new Set();
  for (const root of roots) {
    let names = [];
    try { names = fs.readdirSync(root).filter((n) => /^akron-vm-[0-9a-f]+$/i.test(n)); } catch (_) { continue; }
    for (const n of names) {
      try {
        const ep = JSON.parse(fs.readFileSync(path.join(root, n, 'endpoints.json'), 'utf8'));
        const port = Number(ep.agentExecTCPPort);
        if (!Number.isInteger(port) || port <= 0 || port > 65535) continue;
        let alive = true;
        if (Number(ep.pid) > 0) { try { process.kill(Number(ep.pid), 0); } catch (e) { alive = e.code === 'EPERM'; } }
        if (!alive) continue;
        const vmID = sanitizeVmID(ep.vmID) || n.slice(9);
        if (seenVm.has(vmID)) continue;
        seenVm.add(vmID);
        out.push({ vmID, port, displayWidth: ep.displayWidth || 0, displayHeight: ep.displayHeight || 0 });
      } catch (_) {}
    }
  }
  return out;
}

// ---------------- akronctl mcp-serve (stdio) ----------------

function findAkronctl() {
  const cands = [
    process.env.AKRON_DESKTOP_AKRONCTL,
    '/Applications/Akron Desktop.app/Contents/MacOS/akronctl',
    path.join(os.homedir(), 'Applications', 'Akron Desktop.app', 'Contents', 'MacOS', 'akronctl'),
  ].filter(Boolean);
  for (const c of cands) {
    try { fs.accessSync(c, fs.constants.X_OK); if (fs.statSync(c).isFile()) return c; } catch (_) {}
  }
  return '';
}

class McpClient {
  constructor(bin) {
    this.bin = bin;
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.buf = '';
    this.ready = null;
    this.tools = [];
    this.idle = null;
  }

  start() {
    if (this.ready) return this.ready;
    this.proc = spawn(this.bin, ['mcp-serve'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d) => this._onData(d));
    const onGone = (err) => {
      for (const p of this.pending.values()) p.reject(err || new Error('akronctl mcp-serve exited'));
      this.pending.clear();
      this.proc = null;
      this.ready = null;
    };
    this.proc.on('error', onGone);
    this.proc.on('exit', () => onGone());
    this.proc.stdin.on('error', () => {});
    this.ready = (async () => {
      await this.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'akron-code-vm-view', version: '1' } }, 8000);
      this._send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const list = await this.request('tools/list', {}, 8000);
      this.tools = ((list && list.tools) || []).map((t) => t.name);
      return this;
    })();
    this.ready.catch(() => this.stop());
    return this.ready;
  }

  _send(obj) {
    if (!this.proc) throw new Error('akronctl mcp-serve is not running');
    this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  _onData(d) {
    this.buf += d;
    if (this.buf.length > 64 * 1024 * 1024) this.buf = '';
    let nl;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      const p = msg && msg.id != null ? this.pending.get(msg.id) : null;
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'MCP error'));
      else p.resolve(msg.result);
    }
  }

  request(method, params, timeoutMs = 15000) {
    this._touch();
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`akronctl ${method} timed out`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this._send({ jsonrpc: '2.0', id, method, params }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }

  _touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), MCP_IDLE_MS);
    if (this.idle.unref) this.idle.unref();
  }

  stop() {
    if (this.idle) clearTimeout(this.idle);
    try { if (this.proc) this.proc.kill(); } catch (_) {}
    this.proc = null;
    this.ready = null;
  }
}

let mcp = null;
function getMcp() {
  const bin = findAkronctl();
  if (!bin) return null;
  if (!mcp || mcp.bin !== bin) { if (mcp) mcp.stop(); mcp = new McpClient(bin); }
  return mcp;
}

// ---------------- capability detection ----------------

// Hunt 57: both caches are keyed by values the renderer chooses (port and VM id), so they are small LRUs: a
// page script cycling through ports used to grow them without bound.
const CACHE_MAX = 64;
const probeCache = new Map();

/**
 * Capability check for one VM, by guest-agent port (and/or vmID).
 * capabilities.liveView is true when either frame source works:
 *   'akron-mcp' when akronctl mcp-serve lists vm_screenshot and the VM is known,
 *   'agent-exec' when the agent answers ping as Windows and a PowerShell exec round-trips.
 * capabilities.snapshot is always false (see the header).
 */
async function probe(port = DEFAULT_PORT, { timeoutMs = 2500, fresh = false, vmID = '', endpointsDir, useMcp = true } = {}) {
  const p = validPort(port);
  vmID = sanitizeVmID(vmID);
  const cacheKey = `${p}|${vmID}`;
  const cached = probeCache.get(cacheKey);
  if (!fresh && cached && Date.now() - cached.at < 15000) return cached.result;
  const ep = discoverEndpoints(endpointsDir).find((e) => (vmID ? e.vmID === vmID : e.port === p));
  // Hunt 57: the VM id handed to akronctl (vm_screenshot) is one Akron Desktop announced, never a renderer string.
  const result = {
    ok: false,
    port: p,
    vmID: (ep && ep.vmID) || '',
    reachable: false,
    agentVersion: '',
    osType: '',
    source: '',
    capabilities: { liveView: false, snapshot: false, mcpScreenshot: false, agentExec: false },
    snapshot: { available: false, message: NOT_AVAILABLE, needed: SNAPSHOT_API_NEEDED },
    notes: [],
    error: '',
  };
  try {
    const pong = await agentRequest(p, { cmd: 'ping' }, { timeoutMs });
    if (!pong || pong.type !== 'pong') throw new Error('Port answered, but not as an Akron guest agent');
    result.reachable = true;
    result.agentVersion = String(pong.agentVersion || '');
    result.osType = String(pong.osType || '');
    if (result.osType === 'windows') {
      const r = await agentRequest(p, { cmd: 'exec', shell: 'powershell', command: "Write-Output 'akron-ok'" }, { timeoutMs: Math.max(timeoutMs, 8000) });
      result.capabilities.agentExec = !!(r && r.type === 'execResult' && String(r.stdout || '').includes('akron-ok'));
    }
  } catch (err) {
    result.notes.push(err && err.code === 'ECONNREFUSED'
      ? `No Akron Desktop guest agent on ${HOST}:${p}.`
      : `Guest agent: ${(err && err.message) || err}`);
  }
  if (useMcp && result.vmID) {
    const client = getMcp();
    if (!client) result.notes.push('akronctl (Akron Desktop) not found, so the host-side vm_screenshot is unavailable.');
    else {
      try {
        await client.start();
        result.capabilities.mcpScreenshot = client.tools.includes('vm_screenshot');
        if (!result.capabilities.mcpScreenshot) result.notes.push('akronctl mcp-serve has no vm_screenshot tool.');
      } catch (err) {
        result.notes.push(`akronctl mcp-serve: ${(err && err.message) || err}`);
      }
    }
  }
  if (result.capabilities.mcpScreenshot) result.source = 'akron-mcp';
  else if (result.capabilities.agentExec) result.source = 'agent-exec';
  result.capabilities.liveView = !!result.source;
  result.ok = result.capabilities.liveView;
  if (!result.ok) result.error = result.notes.join(' ') || 'Live view is not available for this VM.';
  lruSet(probeCache, cacheKey, { at: Date.now(), result }, CACHE_MAX);
  return result;
}

// ---------------- frames ----------------

function captureScript(maxWidth, quality) {
  const w = Math.max(160, Math.min(1920, Number(maxWidth) || 640));
  const q = Math.max(20, Math.min(90, Number(quality) || 55));
  return [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
    '$b=[System.Windows.Forms.SystemInformation]::VirtualScreen',
    '$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height',
    '$g=[System.Drawing.Graphics]::FromImage($bmp)',
    '$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size)',
    `$w=[Math]::Min(${w},$b.Width); $h=[int]([Math]::Round($b.Height*$w/$b.Width))`,
    '$s=New-Object System.Drawing.Bitmap $bmp,$w,$h',
    "$enc=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders()|Where-Object{$_.MimeType -eq 'image/jpeg'}",
    '$ep=New-Object System.Drawing.Imaging.EncoderParameters 1',
    `$ep.Param[0]=New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality),([long]${q})`,
    '$ms=New-Object System.IO.MemoryStream',
    '$s.Save($ms,$enc,$ep)',
    '$g.Dispose();$bmp.Dispose();$s.Dispose()',
    'Write-Output ("AKRONFRAME:"+$b.Width+"x"+$b.Height+":"+$w+"x"+$h+":"+[Convert]::ToBase64String($ms.ToArray()))',
  ].join('; ');
}

function parseFrame(stdout) {
  const m = /AKRONFRAME:(\d+)x(\d+):(\d+)x(\d+):([A-Za-z0-9+/=]+)/.exec(String(stdout || ''));
  if (!m) return null;
  return { screenWidth: +m[1], screenHeight: +m[2], width: +m[3], height: +m[4], dataUrl: 'data:image/jpeg;base64,' + m[5] };
}

async function frameViaMcp(vmID) {
  const client = getMcp();
  if (!client) throw new Error('akronctl not found');
  await client.start();
  const out = path.join(os.tmpdir(), `akron-code-vmview-${String(vmID).replace(/[^A-Za-z0-9-]/g, '').slice(0, 40)}.png`);
  const res = await client.request('tools/call', { name: 'vm_screenshot', arguments: { vm: vmID, output_path: out } }, 15000);
  const content = (res && res.content) || [];
  if (res && res.isError) throw new Error((content.find((c) => c.type === 'text') || {}).text || 'vm_screenshot failed');
  const img = content.find((c) => c.type === 'image' && c.data);
  if (!img) throw new Error('vm_screenshot returned no image');
  let meta = {};
  try { meta = JSON.parse((content.find((c) => c.type === 'text') || {}).text || '{}'); } catch (_) {}
  return { width: meta.width || 0, height: meta.height || 0, screenWidth: meta.width || 0, screenHeight: meta.height || 0, dataUrl: `data:${img.mimeType || 'image/png'};base64,${img.data}` };
}

async function frameViaAgent(port, maxWidth, quality) {
  const r = await agentRequest(port, { cmd: 'exec', shell: 'powershell', command: captureScript(maxWidth, quality) }, { timeoutMs: 20000 });
  const frame = r && r.type === 'execResult' ? parseFrame(r.stdout) : null;
  if (frame) return { ...frame, durationMs: Number(r.durationMs) || 0 };
  const why = String((r && (r.stderr || r.error)) || 'no image in the reply');
  if (/ScriptContainedMaliciousContent|malicious content/i.test(why)) throw Object.assign(new Error(AMSI_BLOCKED), { code: 'AMSI_BLOCKED' });
  throw new Error('Screen capture failed: ' + why.replace(/<[^>]+>|_x000D__x000A_/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300));
}

const frameState = new Map(); // key -> { inflight, last, lastAt }

/**
 * One low-rate frame. Calls closer together than MIN_FRAME_INTERVAL_MS, or while
 * a capture is running, get the last frame back instead of a new capture.
 */
async function captureFrame(port = DEFAULT_PORT, { vmID = '', maxWidth = 640, quality = 55, endpointsDir } = {}) {
  const p = validPort(port);
  const cap = await probe(p, { vmID, endpointsDir });
  if (!cap.capabilities.liveView) return { ok: false, unavailable: true, error: cap.error };
  const key = `${p}|${cap.vmID}`;
  const st = frameState.get(key) || { inflight: null, last: null, lastAt: 0 };
  lruSet(frameState, key, st, CACHE_MAX);
  if (st.inflight) return st.inflight;
  if (st.last && Date.now() - st.lastAt < MIN_FRAME_INTERVAL_MS) return { ...st.last, cached: true };
  st.inflight = (async () => {
    const started = Date.now();
    try {
      const frame = cap.source === 'akron-mcp' ? await frameViaMcp(cap.vmID) : await frameViaAgent(p, maxWidth, quality);
      const out = { ok: true, source: cap.source, ...frame, at: Date.now(), durationMs: frame.durationMs || (Date.now() - started) };
      st.last = out;
      st.lastAt = out.at;
      return out;
    } catch (err) {
      probeCache.delete(`${p}|${sanitizeVmID(vmID)}`);
      return { ok: false, source: cap.source, code: err && err.code, blocked: err && err.code === 'AMSI_BLOCKED', error: (err && err.message) || String(err) };
    } finally {
      st.inflight = null;
    }
  })();
  return st.inflight;
}

/** Hook for "snapshot before a risky action". No safe API exists yet, so it never acts. */
async function snapshotBeforeRisky(/* { port, vmID, reason } */) {
  return { ok: false, available: false, message: NOT_AVAILABLE, needed: SNAPSHOT_API_NEEDED };
}

function stopAll() {
  if (mcp) mcp.stop();
  probeCache.clear();
  frameState.clear();
}

module.exports = {
  DEFAULT_PORT,
  MIN_FRAME_INTERVAL_MS,
  NOT_AVAILABLE,
  SNAPSHOT_API_NEEDED,
  AMSI_BLOCKED,
  agentRequest,
  discoverEndpoints,
  endpointDirs,
  sanitizeVmID,
  CACHE_MAX,
  findAkronctl,
  probe,
  captureScript,
  parseFrame,
  captureFrame,
  snapshotBeforeRisky,
  stopAll,
  _reset: stopAll,
  _cacheSizes: () => ({ probe: probeCache.size, frame: frameState.size }),
};
