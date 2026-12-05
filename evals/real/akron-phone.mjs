#!/usr/bin/env node
// Runs the eval prompts in the INSTALLED Akron Code app through its phone link
// (Settings → Server & Pairing → "Keep a connection open for my phone"): the same
// path a paired phone uses: end-to-end encrypted through akroncode.dev, then the
// app's own send, exactly like typing in the composer. No debugging port.
//
// Each task goes to a NEW chat with the model settings the app window has now
// (set Single Model / Auto by hand first). Time and tokens are the reply's own
// footer: "Worked for …" and the token chip (every agent of the answer).
//
//   node evals/real/akron-phone.mjs <run> --model "<label>" [--use <model id>] [task...]
//
// Run `node evals/real/run.mjs prepare <run> akron` first; score with `run.mjs score <run>`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { deriveRoom, seal, open } from '../../website/public/remote/e2e.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TASKS = path.join(HERE, 'tasks');
const HOME = os.homedir();
const ROOT = path.join(HOME, 'akron-evals');
const SITE = process.env.AKRON_SITE || 'https://akroncode.dev';

const args = process.argv.slice(2);
const run = args[0];
const mi = args.indexOf('--model');
const label = mi >= 0 ? args[mi + 1] : '';
const qi = args.indexOf('--use');
const modelQuery = qi >= 0 ? args[qi + 1] : ''; // e.g. --use claude-opus-5-5: each new chat switches to it (like /model)
const only = args.slice(1).filter((a, i) => !['--model', '--use'].includes(a) && !['--model', '--use'].includes(args[i]));
if (!run || !label) { console.log('usage: akron-phone.mjs <run> --model "<model setting>" [task...]'); process.exit(1); }

const taskIds = () => fs.readdirSync(TASKS).filter((t) => fs.existsSync(path.join(TASKS, t, 'prompt.md'))).sort();
const tilde = (p) => (p.startsWith(HOME) ? '~' + p.slice(HOME.length) : p);
const dirOf = (task) => path.join(ROOT, run, 'akron', task);
const promptFor = (task) => fs.readFileSync(path.join(TASKS, task, 'prompt.md'), 'utf8').trim().split('{DIR}').join(tilde(dirOf(task)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const st = JSON.parse(fs.readFileSync(path.join(HOME, '.autobot', 'phone-link.json'), 'utf8'));
if (!st.enabled) { console.log('Turn on "Keep a connection open for my phone" in Akron first.'); process.exit(1); }
const room = await deriveRoom(st.secret);
const wsUrl = `${SITE.replace(/^http/, 'ws')}/v1/relay?room=${st.roomId}&role=phone&auth=${room.auth}`;

let sock = null;
const pending = new Map();
const listeners = new Set();
let seq = 0;
async function connect() {
  sock = new WebSocket(wsUrl);
  sock.on('message', async (d) => {
    const s = String(d);
    if (s.startsWith('{"t":"peer"')) return;
    const m = await open(room.key, s);
    if (!m) return;
    if (m.re && pending.has(m.re)) { pending.get(m.re)(m); pending.delete(m.re); return; }
    for (const fn of listeners) fn(m);
  });
  sock.on('close', () => { sock = null; });
  sock.on('error', () => {});
  await new Promise((resolve, reject) => { sock.once('open', resolve); sock.once('unexpected-response', (_q, r) => reject(new Error('relay ' + r.statusCode))); });
}
async function ask(op, extra = {}, ms = 30000) {
  if (!sock) await connect();
  const id = 'e' + (++seq);
  const p = new Promise((resolve, reject) => { pending.set(id, resolve); setTimeout(() => { if (pending.delete(id)) reject(new Error(op + ' timed out')); }, ms); });
  sock.send(await seal(room.key, { id, op, ...extra }));
  const r = await p;
  if (!r.ok) throw new Error(op + ': ' + (r.error || 'failed'));
  return r.result;
}

await connect();
const hello = await ask('hello');
console.log(`connected to Akron ${hello && hello.version}; model setting: ${label}`);

const norm = (x) => String(x || '').toLowerCase().replace(/[\s._]+/g, '-');
const resetDir = (task) => {
  fs.rmSync(dirOf(task), { recursive: true, force: true });
  fs.mkdirSync(dirOf(task), { recursive: true });
  const seed = path.join(TASKS, task, 'seed');
  if (fs.existsSync(seed)) fs.cpSync(seed, dirOf(task), { recursive: true });
};
const queue = [...(only.length ? only : taskIds())];
const tries = {};
while (queue.length) {
  const task = queue.shift();
  tries[task] = (tries[task] || 0) + 1;
  if (!fs.existsSync(dirOf(task))) throw new Error('run prepare first: ' + dirOf(task));
  let finished = false;
  const onEv = (m) => { if (m.ev === 'done' || m.ev === 'error') finished = true; };
  const t0 = Date.now();
  const sent = await ask('send', { newChat: true, text: promptFor(task), ...(modelQuery ? { model: modelQuery } : {}) });
  const convId = sent && sent.convId;
  if (!convId) throw new Error('no chat id for ' + task);
  listeners.add((m) => { if (m.convId === convId) onEv(m); });
  // Done = the app says the chat is no longer running and the reply has its footer.
  let reply = null;
  while (Date.now() - t0 < 30 * 60 * 1000) {
    await wait(finished ? 1000 : 4000);
    let c = null;
    try { c = await ask('open', { convId }); } catch (_) { if (!sock) await connect().catch(() => {}); continue; }
    const last = c && Array.isArray(c.messages) ? [...c.messages].reverse().find((x) => x.role === 'assistant') : null;
    if (c && !c.running && last && (last.tokens > 0 || finished)) { reply = last; if (last.tokens > 0) break; }
  }
  listeners.clear();
  const wall = Math.round((Date.now() - t0) / 100) / 10;
  const seconds = reply && reply.ms ? Math.round(reply.ms / 100) / 10 : wall;
  const meta = { tool: 'akron', task, model: label, modelReported: reply ? (reply.models && reply.models.length ? reply.models.join(' + ') : reply.model) : '', seconds, wallSeconds: wall, tokens: { total: reply ? reply.tokens : 0 }, convId, at: new Date().toISOString(), via: 'installed app (phone link)' };
  // The chat must have run on the requested model (the first new chat can start
  // before the model list has loaded): otherwise start the task again, clean.
  // Same model family and version (first three name parts, e.g. claude-opus-5, gemini-4-carbon):
  // CLIs spell the effort or context suffix in their own way.
  if (modelQuery && !norm(meta.modelReported).includes(norm(modelQuery).split('-').slice(0, 3).join('-')) && tries[task] < 3) {
    console.log(`akron ${task}: ran on ${meta.modelReported || '?'}, not ${modelQuery}: again from a clean folder`);
    resetDir(task); queue.unshift(task); continue;
  }
  fs.writeFileSync(path.join(ROOT, run, 'akron', `${task}.meta.json`), JSON.stringify(meta, null, 2) + '\n');
  console.log(`akron ${task}: ${seconds}s (wall ${wall}s) tokens ${meta.tokens.total} model ${meta.modelReported}`);
}
try { sock.close(); } catch (_) {}
process.exit(0);
