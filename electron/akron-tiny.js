'use strict';
// ---- Akron Tiny: a small local model that works for free ------------------------
//
// Every greeting, reply summary and list of suggested prompts used to be a paid
// model call. Akron Tiny is a small open-weights model that runs on the user's
// own machine and answers those at zero token cost. It is downloaded on demand
// (nothing is added to the installer) and runs in its own helper process, so a
// crash or a slow load never touches the app.
//
//   ~/.autobot/akron-tiny/runtime/   node-llama-cpp, installed with the user's npm
//   ~/.autobot/akron-tiny/models/    the model file (memory-mapped; 0.5 to 2 GB of memory while the helper runs)
//   ~/.autobot/akron-tiny/server.mjs the helper: one JSON request per line on stdin
//
// Measured untuned on an Apple-silicon Mac: loads in 0.4 s, small talk 0.35 s,
// a two-sentence summary 1 s, routing 7/10 right. It therefore answers small
// talk and summaries today; routing and tool picking wait for fine-tuning.
//
// Base model: MiniCPM5-2B (OpenBMB, Apache-2.0), 4-bit GGUF, fetched from
// Hugging Face and verified by SHA-256. Pure module: no Electron imports.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const RUNTIME_PKG = 'node-llama-cpp@3.22.4';
const MODEL = Object.freeze({
  id: 'akron-tiny-1',
  label: 'Akron Tiny',
  base: 'MiniCPM5-2B (OpenBMB) — Apache-2.0',
  file: 'MiniCPM5-2B-Q4_K_M.gguf',
  url: 'https://huggingface.co/openbmb/MiniCPM5-2B-GGUF/resolve/main/MiniCPM5-2B-Q4_K_M.gguf',
  bytes: 1561318368,
  sha256: 'ec2d5801640099e97d8d7e8003ad4d81f336e757811f03a26173dddf386602fd',
});
// Item 46r (resource diet): the helper holds the model in memory (measured about 2 GB on 3 Dec), so
// it starts on first use and stops after this many minutes without a request; the next request
// starts it again (loads in under a second). Setting: state.json idleMinutes, Settings → Akron Tiny.
const DEFAULT_IDLE_MINUTES = 10;
const IDLE_CHOICES = Object.freeze([2, 5, 10, 15, 30, 60]);

function baseDir() {
  const home = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(home, 'akron-tiny');
}
const runtimeDir = () => path.join(baseDir(), 'runtime');
const modelPath = () => path.join(baseDir(), 'models', MODEL.file);
const serverPath = () => path.join(baseDir(), 'server.mjs');
const runtimeEntry = () => path.join(runtimeDir(), 'node_modules', 'node-llama-cpp', 'dist', 'index.js');

// The helper process. Reads {id, system, user, schema?, maxTokens?} per line and
// answers {id, ok, text|json|error, ms}. Structured answers run with thinking
// off; this model then omits the opening brace, which is put back.
const SERVER_SOURCE = `import { pathToFileURL } from 'node:url';
import readline from 'node:readline';
const [runtimeEntry, modelFile] = process.argv.slice(2);
const { getLlama, LlamaChatSession } = await import(pathToFileURL(runtimeEntry).href);
const llama = await getLlama({ logLevel: 'error' });
const model = await llama.loadModel({ modelPath: modelFile });
const context = await model.createContext({ contextSize: 4096 });
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ ready: true, gpu: String(llama.gpu || '') });
// With thinking off this model drops the first character or two of a structured
// answer ("{" or '{"'), and a long one can be cut before the closing brace.
const parseJson = (t) => {
  const raw = String(t).trim();
  const heads = ['', '{', '{"'];
  const tails = ['', '}', '"}', '"]}', ']}'];
  for (const h of heads) for (const tl of tails) { try { const v = JSON.parse(h + raw + tl); if (v && typeof v === 'object') return v; } catch {} }
  const a = raw.indexOf('{'); const b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(raw.slice(a, b + 1)); } catch {} }
  throw new Error('unreadable structured answer: ' + raw.slice(0, 80));
};
let chain = Promise.resolve();
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  chain = chain.then(async () => {
    const t = Date.now();
    let seq = null; let session = null;
    try {
      seq = context.getSequence();
      session = new LlamaChatSession({ contextSequence: seq, systemPrompt: String(req.system || '') });
      const grammar = req.schema ? await llama.createGrammarForJsonSchema(req.schema) : undefined;
      const text = await session.prompt(String(req.user || ''), { grammar, maxTokens: Math.min(Number(req.maxTokens) || 200, 800), temperature: 0, budgets: { thoughtTokens: 0 } });
      say(grammar ? { id: req.id, ok: true, json: parseJson(text), ms: Date.now() - t } : { id: req.id, ok: true, text: String(text).trim(), ms: Date.now() - t });
    } catch (e) {
      say({ id: req.id, ok: false, error: String((e && e.message) || e).slice(0, 300), ms: Date.now() - t });
    } finally {
      try { session && session.dispose(); } catch {}
      try { seq && seq.dispose(); } catch {}
    }
  });
});
`;

// ---------------------------------------------------------------- state on disk

function modelInstalled() {
  try { return fs.statSync(modelPath()).size === MODEL.bytes; } catch (_) { return false; }
}
function runtimeInstalled() {
  try { return fs.existsSync(runtimeEntry()); } catch (_) { return false; }
}
function readState() {
  try { const j = JSON.parse(fs.readFileSync(path.join(baseDir(), 'state.json'), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; }
}
function writeState(patch) {
  fs.mkdirSync(baseDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(baseDir(), 'state.json'), JSON.stringify({ ...readState(), ...patch }));
}
function enabled() {
  if (process.env.AKRON_TINY === 'off') return false;
  return readState().enabled !== false;
}
function setEnabled(on) {
  writeState({ enabled: Boolean(on) });
  if (!on) stop();
  return status();
}
/** Minutes without a request before the helper stops (1 to 240; default 10). */
function idleMinutes() {
  const n = Number(readState().idleMinutes);
  return Number.isFinite(n) && n >= 1 ? Math.min(240, Math.round(n)) : DEFAULT_IDLE_MINUTES;
}
function setIdleMinutes(min) {
  const n = Number(min);
  if (!Number.isFinite(n) || n < 1) throw new Error('idle minutes must be 1 or more');
  writeState({ idleMinutes: Math.min(240, Math.round(n)) });
  if (proc) armIdle(); // a running helper follows the new setting from now
  return status();
}
function isReady() {
  return enabled() && modelInstalled() && runtimeInstalled();
}

function status() {
  return {
    id: MODEL.id, label: MODEL.label, base: MODEL.base, sizeBytes: MODEL.bytes, source: MODEL.url,
    modelInstalled: modelInstalled(), runtimeInstalled: runtimeInstalled(), enabled: enabled(), ready: isReady(),
    running: Boolean(proc), installing: Boolean(installing), progress, lastError,
    idleMinutes: idleMinutes(), idleChoices: IDLE_CHOICES, lastUsedAt,
  };
}

// ---------------------------------------------------------------- install

let installing = null;
let lastError = '';
let progress = null; // { phase: 'runtime' | 'model', done, total } while installing

// Download with resume and a SHA-256 check. `fetchImpl` is injectable for tests.
async function downloadModel({ onProgress, fetchImpl, model = MODEL, dest = modelPath() } = {}) {
  const doFetch = fetchImpl || fetch;
  fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
  const part = dest + '.part';
  let have = 0;
  try { have = fs.statSync(part).size; } catch (_) { have = 0; }
  if (have > model.bytes) { fs.unlinkSync(part); have = 0; }
  if (have < model.bytes) {
    const res = await doFetch(model.url, { headers: have ? { Range: `bytes=${have}-` } : {}, redirect: 'follow' });
    if (!res.ok && res.status !== 206) throw new Error(`download failed: HTTP ${res.status}`);
    if (have && res.status !== 206) { have = 0; } // the server ignored the range: start again
    const out = fs.createWriteStream(part, { flags: have ? 'a' : 'w', mode: 0o600 });
    let got = have;
    try {
      for await (const chunk of res.body) {
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        got += chunk.length;
        if (onProgress) onProgress({ phase: 'model', done: got, total: model.bytes });
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
  }
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(part).on('data', (d) => hash.update(d)).on('end', resolve).on('error', reject);
  });
  const digest = hash.digest('hex');
  if (digest !== model.sha256) {
    try { fs.unlinkSync(part); } catch (_) {}
    throw new Error('the downloaded model did not match its checksum and was removed');
  }
  fs.renameSync(part, dest);
  return dest;
}

function installRuntime({ nodePath, spawnImpl, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    if (!nodePath) return reject(new Error('Node.js 20 or newer is needed to run Akron Tiny.'));
    fs.mkdirSync(runtimeDir(), { recursive: true, mode: 0o700 });
    const npmBin = path.isAbsolute(nodePath) ? path.join(path.dirname(nodePath), process.platform === 'win32' ? 'npm.cmd' : 'npm') : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
    const env = { ...process.env };
    if (path.isAbsolute(nodePath)) env.PATH = path.dirname(nodePath) + path.delimiter + (env.PATH || '');
    if (onProgress) onProgress({ phase: 'runtime' });
    let buf = '';
    const p = (spawnImpl || spawn)(npmBin, ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--prefix', runtimeDir(), RUNTIME_PKG], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch (_) {} reject(new Error('installing the runtime timed out')); }, 300000);
    p.stdout && p.stdout.on('data', (d) => { buf += d; });
    p.stderr && p.stderr.on('data', (d) => { buf += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => { clearTimeout(timer); if (code === 0 && runtimeInstalled()) resolve(true); else reject(new Error('installing the runtime failed: ' + String(buf).slice(-300))); });
  });
}

// Runtime first (small), then the model (1.56 GB). Safe to call again: each part
// is skipped when present, and the download resumes.
function install(opts = {}) {
  if (installing) return installing;
  lastError = '';
  const track = (p) => { progress = p; if (opts.onProgress) { try { opts.onProgress(p); } catch (_) {} } };
  installing = (async () => {
    try {
      if (!runtimeInstalled()) await installRuntime({ ...opts, onProgress: track });
      if (!modelInstalled()) await downloadModel({ ...opts, onProgress: track });
      progress = null;
      return status();
    } catch (e) {
      lastError = String((e && e.message) || e).slice(0, 300);
      throw e;
    } finally {
      installing = null;
    }
  })();
  return installing;
}

function remove() {
  stop();
  try { fs.rmSync(baseDir(), { recursive: true, force: true }); } catch (_) {}
  return status();
}

// ---------------------------------------------------------------- helper process

let proc = null;
let ready = null;
let idleTimer = null;
let lastUsedAt = 0;
let nextId = 0;
const pending = new Map();
let nodePathForServer = '';

function configure({ nodePath } = {}) { if (nodePath) nodePathForServer = nodePath; }

// The idle clock: re-armed on start and after every request. When it runs out while a request is
// still being answered, it waits for that answer instead of cutting it off.
function armIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(onIdle, idleMinutes() * 60000);
  if (idleTimer && typeof idleTimer.unref === 'function') idleTimer.unref();
}
function onIdle() {
  idleTimer = null;
  if (!proc) return;
  if (pending.size) { armIdle(); return; }
  stop();
}

function stop() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  const p = proc;
  proc = null; ready = null;
  for (const [, w] of pending) { try { w.reject(new Error('Akron Tiny stopped')); } catch (_) {} }
  pending.clear();
  if (p) { try { p.kill('SIGTERM'); } catch (_) {} }
}

function start({ spawnImpl, nodePath } = {}) {
  if (ready) return ready;
  const node = nodePath || nodePathForServer;
  if (!node) return Promise.reject(new Error('Node.js 20 or newer is needed to run Akron Tiny.'));
  fs.mkdirSync(baseDir(), { recursive: true, mode: 0o700 });
  let cur = '';
  try { cur = fs.readFileSync(serverPath(), 'utf8'); } catch (_) {}
  if (cur !== SERVER_SOURCE) fs.writeFileSync(serverPath(), SERVER_SOURCE, { mode: 0o600 });
  const child = (spawnImpl || spawn)(node, [serverPath(), runtimeEntry(), modelPath()], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NODE_NO_WARNINGS: '1' } });
  proc = child;
  armIdle(); // a helper started without a request (or whose request fails) still stops by itself
  ready = new Promise((resolve, reject) => {
    let buf = '';
    const boot = setTimeout(() => { reject(new Error('Akron Tiny did not start in time')); stop(); }, 60000);
    if (boot.unref) boot.unref();
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let msg; try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.ready) { clearTimeout(boot); resolve(msg); continue; }
        const w = pending.get(msg.id);
        if (!w) continue;
        pending.delete(msg.id);
        if (msg.ok) w.resolve(msg); else w.reject(new Error(msg.error || 'Akron Tiny failed'));
      }
    });
    child.on('error', (e) => { clearTimeout(boot); reject(e); if (proc === child) stop(); });
    child.on('close', () => { clearTimeout(boot); reject(new Error('Akron Tiny exited')); if (proc === child) stop(); });
    if (child.stdin) child.stdin.on('error', () => {});
  });
  ready.catch(() => {});
  return ready;
}

// One request. Rejects on any problem; callers fall back to a normal model.
async function complete({ system = '', user = '', schema = null, maxTokens = 200, timeoutMs = 12000, spawnImpl, nodePath } = {}) {
  if (!spawnImpl && !isReady()) throw new Error('Akron Tiny is not installed');
  await start({ spawnImpl, nodePath });
  lastUsedAt = Date.now();
  armIdle();
  const id = ++nextId;
  const child = proc;
  const done = () => { lastUsedAt = Date.now(); if (proc === child) armIdle(); };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); done(); reject(new Error('Akron Tiny took too long')); }, timeoutMs);
    pending.set(id, { resolve: (m) => { clearTimeout(timer); done(); resolve(m); }, reject: (e) => { clearTimeout(timer); done(); reject(e); } });
    try { child.stdin.write(JSON.stringify({ id, system, user, schema, maxTokens }) + '\n'); } catch (e) { pending.delete(id); clearTimeout(timer); reject(e); }
  });
}

// A chat-shaped call: [system?, user] in, an assistant message out, zero tokens.
async function chat(messages, opts = {}) {
  const list = Array.isArray(messages) ? messages : [];
  const system = list.filter((m) => m && m.role === 'system').map((m) => String(m.content || '')).join('\n\n')
    .replace(/^Active model on this turn: .*$/m, `Active model on this turn: ${MODEL.label} (runs on this computer)`)
    .replace(/^Active provider \/ transport: .*$/m, 'Active provider / transport: local, no tokens used')
    + '\nIf asked who you are or which model you are, say exactly: "I\'m Akron Code. This reply came from Akron Tiny, a small model running on your computer at no token cost; real work goes to the model you selected."';
  const turns = list.filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string');
  if (!turns.length) throw new Error('nothing to answer');
  const user = turns.length === 1 ? turns[0].content : turns.map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${m.content}`).join('\n\n');
  if (system.length + user.length > 9000) throw new Error('too long for Akron Tiny');
  const r = await complete({ system, user, maxTokens: opts.maxTokens || 220, timeoutMs: opts.timeoutMs, spawnImpl: opts.spawnImpl, nodePath: opts.nodePath });
  const text = String(r.text || '').trim();
  if (!text) throw new Error('Akron Tiny gave no answer');
  return { role: 'assistant', content: text, tool_calls: [], finish_reason: 'stop', model: MODEL.label, servedBy: MODEL.label, local: true, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, local: true }, ms: r.ms };
}

// The reply recap shown under an answer: one or two sentences plus three next
// prompts, as structured output so it never needs parsing by guesswork.
// The instructions carry one worked example (a login form). An untuned small
// model sometimes copies it: "Add a password reset link to the login form" under
// a reply about something else. A suggestion that uses the example's own subject
// words when the conversation never mentioned them is dropped; with fewer than
// two left, the caller lets the selected model write the recap instead.
const RECAP_EXAMPLE_WORDS = ['login', 'password', 'phone-sized', 'validation'];
function groundedPrompts(prompts, recentText) {
  const said = String(recentText || '').toLowerCase();
  const foreign = RECAP_EXAMPLE_WORDS.filter((w) => !said.includes(w));
  return (prompts || []).filter((p) => { const low = String(p || '').toLowerCase(); return !foreign.some((w) => low.includes(w)); });
}

// Hand test 3 Dec 00:09 (installed 1.7.40): under an answer about Electron fuses Tiny suggested "Check if
// the user needs help with the Akron Code app" and "Confirm the REA connector is still working", and the
// summary ended "The next step is to verify the user's request was fully addressed." Notes to itself, not
// things the user would type. Those are dropped.
const META_PROMPT = /\b(the user|user'?s|the assistant|fully addressed|still working|(was|were) (read|done|handled) correctly|if (they|you) need help)\b/i;
function userPrompts(prompts) { return (prompts || []).filter((p) => !META_PROMPT.test(String(p || ''))); }
const META_SENTENCE = /\b(the user'?s request|fully addressed|the next step is to (verify|check|confirm))\b/i;
function plainSummary(text) {
  const parts = String(text || '').split(/(?<=[.!?])\s+/).filter((x) => x && !META_SENTENCE.test(x));
  return parts.join(' ').trim();
}

const RECAP_SCHEMA = { type: 'object', properties: { summary: { type: 'string' }, prompts: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 } }, required: ['summary', 'prompts'] };
async function recap(recentText, opts = {}) {
  const r = await complete({
    system: 'You write the recap under an assistant reply. summary: one or two plain sentences on what the assistant just did and where things stand. prompts: exactly three short instructions the USER might send next, each under 90 characters. Each one must name something concrete from the reply: a file, a feature, or a check that was not done. Write them as commands, not questions, as the user would type them; never about \"the user\" or \"the assistant\", and never \"verify the request was addressed\". Example for a reply that added a login form but did not test mobile: {"summary":"Added the login form with validation; the mobile layout is untested.","prompts":["Test the login form on a phone-sized screen","Add a password reset link to the login form","Write tests for the login validation"]}. JSON only.',
    user: String(recentText || '').slice(-6000), // the newest part: the reply and its ACTIONS line come last
    schema: RECAP_SCHEMA,
    maxTokens: 340,
    timeoutMs: opts.timeoutMs || 9000,
    spawnImpl: opts.spawnImpl,
    nodePath: opts.nodePath,
  });
  const j = r.json || {};
  const cleaned = (Array.isArray(j.prompts) ? j.prompts : []).map((x) => String(x || '').replace(/^\s*(?:next step:|\d+[.)])\s*/i, '').trim()).filter((x) => x.length > 3 && x.length < 160).slice(0, 3);
  const prompts = userPrompts(groundedPrompts(cleaned, recentText));
  return { summary: plainSummary(String(j.summary || '').replace(/\s*prompts?_?:?\s*$/i, '').trim()), prompts, ms: r.ms };
}

module.exports = { recap, groundedPrompts, userPrompts, plainSummary, RECAP_SCHEMA, MODEL, RUNTIME_PKG, status, isReady, enabled, setEnabled, idleMinutes, setIdleMinutes, DEFAULT_IDLE_MINUTES, IDLE_CHOICES, install, installRuntime, downloadModel, remove, configure, start, stop, complete, chat, baseDir, modelPath, runtimeEntry, SERVER_SOURCE };
