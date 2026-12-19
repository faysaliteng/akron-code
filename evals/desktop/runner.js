'use strict';
/**
 * The desktop benchmark's engine, free of any real input: everything that touches
 * the screen goes through an injected `driver`, so the unit tests run it with fakes
 * (test/desktop-eval.test.js) and only evals/desktop/run.js plugs in the real one.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── Templates ───────────────────────────────────────────────────────────────

/** Replace {dir}, {dirname}, {base} in every string of a step or check (deep copy). */
function fill(value, vars) {
  if (typeof value === 'string') return value.replace(/\{(dir|dirname|base)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}

// ── Matching ────────────────────────────────────────────────────────────────

/** A number as an app shows it: "−42", "3,75", "1 234.5", with bidi marks → Number, or NaN. */
function parseShownNumber(s) {
  let t = String(s == null ? '' : s).replace(/[‎‏‪-‮⁦-⁩]/g, '').replace(/[−–]/g, '-').replace(/[\s   ]/g, '');
  if (t.includes(',') && !t.includes('.')) t = t.replace(/,(\d{1,2})$/, '.$1');
  t = t.replace(/,/g, '');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

/** Does one text satisfy { equals | contains | matches | number }? */
function matchText(actual, m = {}) {
  const s = String(actual == null ? '' : actual);
  if (m.equals !== undefined && s.trim() !== String(m.equals).trim()) return false;
  if (m.contains !== undefined && !s.includes(String(m.contains))) return false;
  if (m.matches !== undefined && !new RegExp(m.matches).test(s)) return false;
  if (m.number !== undefined) {
    const n = parseShownNumber(s);
    if (!Number.isFinite(n) || Math.abs(n - Number(m.number)) > 1e-9) return false;
  }
  return true;
}

// ── Checks (independent of the steps) ───────────────────────────────────────

/** @returns {Promise<{ passed: boolean, detail: string }>} */
async function evaluateCheck(check, { driver, records, fsApi = fs }) {
  const c = check || {};
  switch (c.type) {
    case 'ax_text': {
      const items = await driver.axFind({ app: c.app, role: c.role || '', query: c.query || '', maxResults: 200 });
      const texts = (items || []).flatMap((i) => [i.value, i.title, i.description]).filter((t) => t != null && t !== '');
      const hit = texts.find((t) => matchText(t, c));
      return { passed: !!hit || (c.equals === '' && texts.length === 0), detail: hit ? `found "${String(hit).slice(0, 60)}"` : `no ${c.role || 'element'} text matched (${texts.length} read: ${texts.slice(0, 5).map((t) => JSON.stringify(String(t).slice(0, 30))).join(', ')})` };
    }
    case 'window_title': {
      const titles = await driver.windowTitles(c.app);
      const hit = (titles || []).find((t) => String(t).toLowerCase().includes(String(c.contains).toLowerCase()));
      return { passed: !!hit, detail: hit ? `window "${hit}"` : `no ${c.app} window title contains "${c.contains}" (${(titles || []).slice(0, 5).join(' | ')})` };
    }
    case 'clipboard': {
      const clip = await driver.clipboardRead();
      return { passed: matchText(clip, c), detail: `clipboard ${JSON.stringify(String(clip || '').slice(0, 60))}` };
    }
    case 'file': {
      let st = null;
      try { st = fsApi.statSync(c.path); } catch (_) { st = null; }
      if (!st) return { passed: false, detail: `missing ${c.path}` };
      if (c.dir && !st.isDirectory()) return { passed: false, detail: `${c.path} is not a folder` };
      if (c.contains !== undefined) {
        const body = st.isFile() ? fsApi.readFileSync(c.path, 'utf8') : '';
        if (!body.includes(String(c.contains))) return { passed: false, detail: `${c.path} lacks "${c.contains}"` };
      }
      return { passed: true, detail: `found ${path.basename(c.path)}` };
    }
    case 'no_file': {
      const exists = fsApi.existsSync(c.path);
      return { passed: !exists, detail: exists ? `${c.path} still exists` : `${path.basename(c.path)} gone` };
    }
    case 'server': {
      const rec = records && records.get(c.key);
      const v = rec ? rec[c.field] : undefined;
      return { passed: v !== undefined && matchText(v, c), detail: rec ? `${c.field}=${JSON.stringify(v)}` : `the page sent nothing for ${c.key}` };
    }
    case 'all': {
      const parts = [];
      for (const cc of c.checks || []) parts.push(await evaluateCheck(cc, { driver, records, fsApi }));
      return { passed: parts.length > 0 && parts.every((p) => p.passed), detail: parts.map((p) => `${p.passed ? 'ok' : 'FAIL'}: ${p.detail}`).join('; ') };
    }
    default:
      return { passed: false, detail: `unknown check ${c.type}` };
  }
}

// ── Running ─────────────────────────────────────────────────────────────────

async function runSteps(steps, driver) {
  for (const s of steps || []) {
    const fn = driver[s.op];
    if (typeof fn !== 'function') throw new Error(`driver has no "${s.op}"`);
    await fn.call(driver, s);
  }
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function makeFixtures(task, root, fsApi = fs) {
  const dir = fsApi.mkdtempSync(path.join(root, `${task.id}-`));
  const f = task.fixtures || {};
  for (const d of f.dirs || []) fsApi.mkdirSync(path.join(dir, d), { recursive: true });
  for (const [name, body] of Object.entries(f.files || {})) {
    fsApi.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fsApi.writeFileSync(path.join(dir, name), String(body));
  }
  return typeof fsApi.realpathSync === 'function' ? fsApi.realpathSync(dir) : dir;
}

function median(nums) {
  const a = nums.filter((n) => Number.isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : Math.round((a[mid - 1] + a[mid]) / 2);
}

function summarize(results, { startedAt, finishedAt, mode, platform } = {}) {
  const total = results.length;
  const passed = results.filter((r) => r.passed).length;
  const byCategory = {};
  for (const r of results) {
    const c = byCategory[r.category] || (byCategory[r.category] = { total: 0, passed: 0 });
    c.total++;
    if (r.passed) c.passed++;
  }
  return {
    suite: 'desktop',
    mode: mode || 'scripted',
    platform: platform || `${process.platform}/${process.arch}`,
    startedAt: startedAt ? new Date(startedAt).toISOString() : null,
    finishedAt: finishedAt ? new Date(finishedAt).toISOString() : null,
    total,
    passed,
    failed: total - passed,
    successRate: total ? Math.round((passed / total) * 1000) / 1000 : 0,
    medianMs: median(results.map((r) => r.ms)),
    medianPassedMs: median(results.filter((r) => r.passed).map((r) => r.ms)),
    byCategory,
  };
}

/**
 * Run tasks one by one: fixtures → setup → steps (scripted) or the agent (agent
 * mode) → the independent check → cleanup (always, best effort). `ms` is the
 * solve time (steps or agent), the figure the median is taken over.
 */
async function runSuite({
  tasks, driver, mode = 'scripted', agent = null, base = '', records = new Map(),
  tmpRoot = os.tmpdir(), fsApi = fs, now = Date.now, log = () => {}, defaultTimeoutMs = 30000, settleMs = 300,
}) {
  if (mode === 'agent' && typeof agent !== 'function') throw new Error('agent mode needs an agent function');
  const startedAt = now();
  const results = [];
  for (const task of tasks) {
    const timeoutMs = Number(task.timeoutMs) || defaultTimeoutMs;
    let dir = null;
    const r = { id: task.id, category: task.category, app: task.app, passed: false, ms: null };
    try {
      dir = makeFixtures(task, tmpRoot, fsApi);
      const vars = { dir, dirname: path.basename(dir), base };
      await withTimeout(runSteps(fill(task.setup, vars), driver), timeoutMs, `${task.id} setup`);
      const t0 = now();
      if (mode === 'agent') await withTimeout(Promise.resolve(agent(fill(task.prompt, vars), task)), timeoutMs * 4, `${task.id} agent`);
      else await withTimeout(runSteps(fill(task.steps, vars), driver), timeoutMs, `${task.id} steps`);
      if (settleMs > 0 && typeof driver.wait === 'function') await driver.wait({ op: 'wait', ms: settleMs });
      const verdict = await withTimeout(evaluateCheck(fill(task.check, vars), { driver, records, fsApi }), 15000, `${task.id} check`);
      r.ms = now() - t0;
      r.passed = verdict.passed;
      r.detail = verdict.detail;
    } catch (e) {
      r.error = String((e && e.message) || e).slice(0, 300);
    } finally {
      try {
        if (dir) await withTimeout(runSteps(fill(task.cleanup, { dir, dirname: path.basename(dir), base }), driver), 15000, `${task.id} cleanup`);
      } catch (e) { r.cleanupError = String((e && e.message) || e).slice(0, 200); }
      if (dir) { try { fsApi.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
    }
    results.push(r);
    log(r);
  }
  return { summary: summarize(results, { startedAt, finishedAt: now(), mode }), results };
}

module.exports = { fill, parseShownNumber, matchText, evaluateCheck, runSteps, runSuite, summarize, median, makeFixtures, withTimeout };
