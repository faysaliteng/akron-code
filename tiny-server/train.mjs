// Akron Tiny's router, trained on the Tiny machine from every user's shared examples (owner,
// 9 Dec 2026: "one model will always get trained with all use data"). Runs every few hours:
//   1. pulls new shared examples from akroncode.dev (/internal/tiny/samples, shared secret),
//      appended to data/samples.jsonl (only what users chose to share; they can delete it on the
//      website, and the next full rebuild drops it: see REBUILD_EVERY_MS);
//   2. trains the same softmax router the app uses (electron/tiny-router.js) on the 200
//      hand-checked cases (weight 1) plus every shared successful turn (weight 0.5);
//   3. publishes data/router.json only when it still routes the hand-checked cases well
//      (a new model never replaces a better one because of noisy labels).
// Nothing here sees who sent what: the website strips accounts from the feed.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// The app's own router and labelling code, so the server and the app agree on every feature.
const electronDir = process.env.TINY_ELECTRON_DIR || path.join(here, '..', 'electron');
const router = require(path.join(electronDir, 'tiny-router.js'));
const memory = require(path.join(electronDir, 'tiny-memory.js'));

export const routerFile = (dataDir) => path.join(dataDir, 'router.json');
const samplesFile = (dataDir) => path.join(dataDir, 'samples.jsonl');
const cursorFile = (dataDir) => path.join(dataDir, 'cursor.json');
export const MIN_SEED_ACCURACY = 0.9;
const EVERY_MS = 6 * 60 * 60 * 1000;
const REBUILD_EVERY_MS = 24 * 60 * 60 * 1000; // a full re-read, so deleted examples leave the model within a day

/** Pull shared examples after the saved cursor (or all of them for a rebuild). */
export async function pullSamples({ site, secret, dataDir, fetchImpl = fetch, rebuild = false }) {
  fs.mkdirSync(dataDir, { recursive: true });
  let after = 0;
  if (!rebuild) { try { after = Number(JSON.parse(fs.readFileSync(cursorFile(dataDir), 'utf8')).after) || 0; } catch { after = 0; } }
  const out = rebuild ? fs.openSync(samplesFile(dataDir) + '.new', 'w') : fs.openSync(samplesFile(dataDir), 'a');
  let got = 0;
  try {
    for (let page = 0; page < 1000; page++) {
      const res = await fetchImpl(`${site}/internal/tiny/samples?after=${after}`, { headers: { 'x-tiny-secret': secret }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error('feed answered ' + res.status);
      const j = await res.json();
      const list = Array.isArray(j.samples) ? j.samples : [];
      for (const s of list) { fs.writeSync(out, JSON.stringify(s) + '\n'); got++; }
      if (!list.length || Number(j.next) <= after) break;
      after = Number(j.next);
    }
  } finally { fs.closeSync(out); }
  if (rebuild) fs.renameSync(samplesFile(dataDir) + '.new', samplesFile(dataDir));
  fs.writeFileSync(cursorFile(dataDir), JSON.stringify({ after, rebuiltAt: rebuild ? new Date().toISOString() : undefined, ...(rebuild ? {} : readCursorExtra(dataDir)) }));
  return { got, after };
}
function readCursorExtra(dataDir) { try { const j = JSON.parse(fs.readFileSync(cursorFile(dataDir), 'utf8')); return j.rebuiltAt ? { rebuiltAt: j.rebuiltAt } : {}; } catch { return {}; } }

/** On a machine with nothing trained, fetch the website's newest backup (routes/tiny.js). */
export async function restoreFromSite({ site, secret, dataDir, fetchImpl = fetch }) {
  if (fs.existsSync(routerFile(dataDir))) return { restored: false, reason: 'have one' };
  const res = await fetchImpl(`${site}/internal/tiny/backup/latest`, { headers: { 'x-tiny-secret': secret }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) return { restored: false, reason: 'site answered ' + res.status };
  const j = await res.json();
  if (!j || j.format !== 'akron-tiny-backup/1' || !j.router || j.router.format !== 'akron-tiny-router/1') return { restored: false, reason: 'unreadable backup' };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(routerFile(dataDir) + '.tmp', JSON.stringify(j.router));
  fs.renameSync(routerFile(dataDir) + '.tmp', routerFile(dataDir));
  return { restored: true, version: j.router.version };
}

/** The training set: hand-checked cases, then every shared turn that finished well. */
export function examplesFrom(sharedLines) {
  const ex = memory.seedCases().map((c) => ({ text: c.text, plan: c.plan, weight: 1 }));
  let shared = 0;
  for (const line of sharedLines) {
    let row = null; try { row = JSON.parse(line); } catch { row = null; }
    const s = row && row.sample;
    if (!s || s.kind !== 'turn' || !s.prompt || !s.outcome || !s.outcome.ok || s.outcome.stopped) continue;
    ex.push({ text: String(s.prompt).slice(0, 4000), plan: memory.planOf(s), weight: 0.5 });
    shared++;
  }
  return { examples: ex, shared };
}

export function seedAccuracy(model) {
  const seed = memory.seedCases();
  if (!seed.length) return 1;
  let ok = 0;
  for (const c of seed) { const p = router.predict(model, c.text); if (p && p.plan === c.plan) ok++; }
  return ok / seed.length;
}

/** One training run. Returns what happened; writes router.json only when the model passes. */
export async function trainOnce({ dataDir, now = () => new Date() }) {
  let lines = [];
  try { lines = fs.readFileSync(samplesFile(dataDir), 'utf8').split('\n').filter(Boolean); } catch { lines = []; }
  const { examples, shared } = examplesFrom(lines);
  const model = await router.trainAsync(examples);
  const acc = seedAccuracy(model);
  if (acc < MIN_SEED_ACCURACY) return { published: false, reason: `hand-checked cases ${Math.round(acc * 100)}% < ${MIN_SEED_ACCURACY * 100}%`, shared };
  const version = now().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '-' + examples.length;
  const json = router.serialize(model, { version, trainedAt: now().toISOString(), sources: { handChecked: examples.length - shared, shared }, seedAccuracy: Math.round(acc * 1000) / 1000 });
  fs.writeFileSync(routerFile(dataDir) + '.tmp', JSON.stringify(json));
  fs.renameSync(routerFile(dataDir) + '.tmp', routerFile(dataDir));
  return { published: true, version, shared, seedAccuracy: acc };
}

/** Pull, train, publish; then again every EVERY_MS. Never throws. */
export function trainLoop({ site, secret, dataDir, log = console.log }) {
  let lastRebuild = 0;
  const run = async () => {
    try {
      const rebuild = Date.now() - lastRebuild > REBUILD_EVERY_MS;
      const p = await pullSamples({ site, secret, dataDir, rebuild });
      if (rebuild) lastRebuild = Date.now();
      const r = await trainOnce({ dataDir });
      log(`tiny train: pulled ${p.got}${rebuild ? ' (full rebuild)' : ''}; ${r.published ? `published ${r.version} (${r.shared} shared turns, hand-checked ${Math.round(r.seedAccuracy * 100)}%)` : 'kept the old router: ' + r.reason}`);
    } catch (e) {
      log('tiny train skipped: ' + (e && e.message));
      // Without the feed (first start, website down) a router from the hand-checked cases alone is still useful.
      if (!fs.existsSync(routerFile(dataDir))) { try { await trainOnce({ dataDir }); } catch {} }
    }
    const t = setTimeout(run, EVERY_MS); if (t.unref) t.unref();
  };
  run();
}
