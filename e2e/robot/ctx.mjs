// The Akron robot's context and scenario runner, apart from run.mjs so test/hunt57-robot-mobile.test.js can
// drive them with a fake driver (run.mjs itself refuses to load under node --test, on purpose).
//
// Hunt 57: every driver answer is checked here. A driver that answers ok:false (the app died, another app is
// in front, an element is off its window) makes the wrapper THROW; nothing reads a missing field as "closed"
// or "absent" any more. The runner reports a skipped scenario as skipped (never as a pass), records a failed
// cleanup, and exits 2 when no scenario ran at all.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { filterArgs as platformFilterArgs, launchCommand, mapCombo, openUrlCommand, quitCommand } from './platform.mjs';

export const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/** Thrown by ctx.skip(): the scenario cannot run here; the runner reports it as skipped, never as a pass. */
export class SkipScenario extends Error {
  constructor(reason, { requiredInCI = false } = {}) {
    super(reason);
    this.name = 'SkipScenario';
    this.skip = true;
    this.requiredInCI = requiredInCI;
  }
}

/** The driver's JSON answer, or an Error that says which command failed and why. */
export function must(r, what) {
  if (!r || typeof r !== 'object') throw new Error(`driver ${what}: no answer`);
  if (r.ok === false) throw new Error(`driver ${what} failed: ${r.error || 'unknown error'}`);
  return r;
}

const casefold = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? String(p).toLowerCase() : String(p));
function realish(p) { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } }
export const samePath = (a, b) => casefold(realish(a)) === casefold(realish(b));

/**
 * The robot's data folder for the app (item 7): AKRON_E2E_AUTOBOT_HOME, else a fresh temp folder. The app
 * reads AUTOBOT_HOME at start (electron/store.js and every module next to it), so the robot's copy keeps its
 * memory, custom tools and media cache out of the owner's real ~/.autobot.
 */
export function robotDataHome(env = process.env, home = os.homedir(), mkdtemp = fs.mkdtempSync) {
  const real = path.join(home, '.autobot');
  const dataHome = env.AKRON_E2E_AUTOBOT_HOME ? path.resolve(env.AKRON_E2E_AUTOBOT_HOME) : mkdtemp(path.join(os.tmpdir(), 'akron-robot-home-'));
  return { dataHome, realDataHome: real, usesRealHome: samePath(dataHome, real) };
}

/**
 * The context every scenario gets. `driver` is createDriver()'s answer ({ run, runWithEnv }); spawnSync,
 * spawn and fetch are passed in so a test can replace them.
 */
export function makeCtx({
  driver, platform, appId, reportDir, env = process.env, home = os.homedir(),
  spawnSync, spawn, fetchImpl = globalThis.fetch, data = robotDataHome(env, home),
} = {}) {
  if (!driver || !platform || !appId) throw new Error('makeCtx needs driver, platform and appId');
  const drive = (...a) => driver.run(...a);
  const filterArgs = (o) => platformFilterArgs(o, platform);
  const ctx = {
    APP_ID: appId,
    platform,
    home,
    dataHome: data.dataHome,
    realDataHome: data.realDataHome,
    usesRealHome: data.usesRealHome,
    launched: false, // true once this robot run started the app (so its AUTOBOT_HOME is known)
    rand: Math.random().toString(36).slice(2, 7).toUpperCase(),
    find: (o = {}) => must(drive('find', o.app || appId, ...filterArgs(o), ...(o.all ? ['--all'] : [])), `find ${JSON.stringify(o)}`),
    exists: (o) => ctx.find(o).count > 0,
    click(o) {
      const r = drive('click', o.app || appId, ...filterArgs(o), ...(o.nth != null ? ['--nth', o.nth] : []));
      if (!r || !r.ok) throw new Error(`could not click ${JSON.stringify(o)}: ${(r && r.error) || 'no answer'}`);
      return r.clicked;
    },
    // Item 5: type and key name the app that must be in front; the driver refuses when another app is.
    type: (t, app = appId) => must(drive('type', app, t), 'type'),
    setValue(o, value) {
      // The value travels in the environment, never on a command line.
      const out = driver.runWithEnv(['setvalue', o.app || appId, ...filterArgs(o)], { AKRON_DRIVE_VALUE: String(value) });
      if (!out || !out.ok) throw new Error(`could not set value of ${JSON.stringify(o)}: ${(out && out.error) || 'no answer'}`);
    },
    key: (k, app = appId) => must(drive('key', app, mapCombo(k, platform)), `key ${k}`),
    texts: (app = appId, limit = 400) => must(drive('texts', app, '--limit', limit), 'texts').texts || [],
    activate: (app = appId) => must(drive('activate', app), `activate ${app}`),
    front: () => must(drive('front'), 'front').bundleId,
    // An app that is not running has no windows: that is a valid answer ([]), a driver error is not.
    windows: (app = appId) => must(drive('windows', app), `windows ${app}`).windows || [],
    sleep,
    skip(reason, opts) { throw new SkipScenario(reason, opts); },
    /** Refuses to touch the app's data unless the robot started the app with its own AUTOBOT_HOME (item 7). */
    requireOwnHome(what = 'this scenario') {
      if (env.AKRON_ROBOT_ALLOW_REAL_HOME === '1') return;
      if (ctx.usesRealHome) throw new Error(`${what} writes to the app's data folder, and AKRON_E2E_AUTOBOT_HOME is the real ${ctx.realDataHome}. Point it at a folder made for the robot, or set AKRON_ROBOT_ALLOW_REAL_HOME=1 on purpose.`);
      if (!ctx.launched) throw new Error(`${what} writes to the app's data folder, but this robot run did not start the app, so the app may be using the real ${ctx.realDataHome}. Run the launch scenario first (it starts the app with AUTOBOT_HOME=${ctx.dataHome}), or set AKRON_ROBOT_ALLOW_REAL_HOME=1 on purpose.`);
    },
    async waitFor(what, fn, { timeout = 20000, every = 500 } = {}) {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try { last = await fn(); if (last) return last; } catch (e) { last = e; }
        await sleep(every);
      }
      const why = last instanceof Error ? ` (last error: ${last.message})` : '';
      throw new Error(`timed out after ${Math.round(timeout / 1000)}s waiting for: ${what}${why}`);
    },
    /** Item 9: waits until fn() gives the same answer for `stableMs` (a screen that has finished changing). */
    async waitSettled(what, fn, { timeout = 20000, every = 300, stableMs = 1200 } = {}) {
      const end = Date.now() + timeout;
      let prev; let since = 0; let lastErr = null;
      while (Date.now() < end) {
        let cur;
        try { cur = JSON.stringify(await fn()); lastErr = null; } catch (e) { lastErr = e; cur = undefined; }
        if (cur !== undefined && cur === prev) { if (Date.now() - since >= stableMs) return JSON.parse(cur); } else { prev = cur; since = Date.now(); }
        await sleep(every);
      }
      throw new Error(`timed out after ${Math.round(timeout / 1000)}s waiting for ${what} to settle${lastErr ? ` (last error: ${lastErr.message})` : ''}`);
    },
    waitForText(needle, opts = {}) {
      const re = needle instanceof RegExp ? needle : new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      return ctx.waitFor(`text ${re}`, () => ctx.texts(opts.app || appId).find((t) => re.test(t)), opts);
    },
    async health() {
      const r = await fetchImpl('http://127.0.0.1:8766/health').then((x) => x.json()).catch(() => null);
      return r && r.ok ? r : null;
    },
    /** True when the app's own local API is gone (the process has exited), not only its windows. */
    async appGone() {
      const h = await ctx.health();
      return !h || h.mode !== 'desktop-primary';
    },
    screenshot(name, app = appId) {
      const file = path.join(reportDir, `${String(++ctx._shot).padStart(3, '0')}-${name.replace(/[^a-z0-9-]+/gi, '-')}.png`);
      try {
        let win = null;
        try { win = ctx.windows(app)[0]; } catch (_) { win = null; }
        if (platform === 'darwin') {
          const a = win ? ['-x', '-o', '-l', String(win.id), file] : ['-x', file];
          spawnSync('/usr/sbin/screencapture', a);
        } else {
          drive('screenshot', file, ...(win ? [win.x, win.y, win.w, win.h] : []));
        }
      } catch (_) { /* a missing screenshot never fails a step */ }
      return fs.existsSync(file) ? path.basename(file) : null;
    },
    // ---- OS-neutral actions (a Mac uses open/osascript, Windows rundll32/taskkill, Linux xdg-open/pkill)
    clickXY: (x, y) => must(drive('clickxy', Math.round(x), Math.round(y)), `clickxy ${Math.round(x)},${Math.round(y)}`),
    openUrl(url) { const [c, a] = openUrlCommand(url, platform); return spawnSync(c, a, { stdio: 'ignore' }); },
    /** Starts the installed app with the robot's data folder (item 7) plus `extraEnv`. */
    launchApp(extraEnv = {}) {
      const l = launchCommand(platform, { env, extraEnv: { AUTOBOT_HOME: ctx.dataHome, ...extraEnv } });
      ctx.launched = true;
      if (!l.detached) return spawnSync(l.cmd, l.args, { stdio: 'ignore', env: l.env });
      const child = spawn(l.cmd, l.args, { detached: true, stdio: 'ignore', env: l.env, windowsHide: false });
      child.on('error', (e) => console.error(`could not start ${l.cmd}: ${e.message} (set AKRON_E2E_APP_PATH)`));
      child.unref();
      return child;
    },
    quitApp() { const [c, a] = quitCommand(platform, env); return spawnSync(c, a, { stdio: 'ignore' }); },
    closeWindow(win) {
      if (platform !== 'darwin') return must(drive('closewindow', win.id), 'closewindow');
      // A Mac window has no id-based close for another app: press its own close button.
      const closes = ctx.find({ subrole: 'AXCloseButton', all: true }).matches.filter((m) => m.x >= win.x && m.x < win.x + 80 && m.y >= win.y && m.y < win.y + 60);
      if (closes.length) ctx.clickXY(closes[0].x + 6, closes[0].y + 6);
      return { ok: closes.length > 0 };
    },
    _shot: 0,
    // ---- user-level building blocks
    async newChat() {
      ctx.activate();
      ctx.click({ role: 'AXButton', title: 'New chat' });
      await ctx.waitFor('an empty composer', () => ctx.exists({ role: 'AXTextArea' }));
    },
    async send(text) {
      ctx.click({ role: 'AXTextArea' });
      await sleep(200);
      ctx.type(text);
      await sleep(250);
      ctx.key('return');
      // Like a person: if the text is still in the box, it was not sent — press Send.
      const typed = () => ((ctx.find({ role: 'AXTextArea' }).matches[0] || {}).label || '').split(' | ').some((p) => p && !/^Ask anything/.test(p));
      for (let i = 0; i < 3; i++) {
        await sleep(800);
        if (!typed()) return;
        if (ctx.exists({ role: 'AXButton', title: 'Send' })) ctx.click({ role: 'AXButton', title: 'Send' });
        else ctx.key('return');
      }
      if (typed()) throw new Error('the message stayed in the composer: it was never sent');
    },
    async openSettings() {
      ctx.activate();
      ctx.openUrl('akron://settings');
      await ctx.waitFor('Settings to open', () => ctx.exists({ role: 'AXButton', contains: 'Back to app' }));
    },
    clickAt(m) {
      // Click the centre of a match returned by find(): for when several share a label.
      ctx.clickXY(m.x + m.w / 2, m.y + m.h / 2);
    },
    // A known starting point for every scenario: Agent view, no Settings, no menus.
    async goHome() {
      ctx.activate();
      ctx.key('escape');
      await sleep(150);
      if (ctx.exists({ role: 'AXButton', contains: 'Back to app' })) { ctx.click({ role: 'AXButton', contains: 'Back to app' }); await sleep(400); }
      // From the IDE (VS Code webview focused) the first click can be taken back by focus; try up to 3 times.
      for (let i = 0; i < 3 && !ctx.exists({ role: 'AXButton', title: 'New chat' }) && ctx.exists({ role: 'AXButton', title: 'Agent' }); i++) { ctx.click({ role: 'AXButton', title: 'Agent' }); await sleep(1500); }
      await ctx.waitFor('the Agent view', () => ctx.exists({ role: 'AXButton', title: 'New chat' }), { timeout: 10000 });
    },
    async closeSettings() {
      if (ctx.exists({ role: 'AXButton', contains: 'Back to app' })) ctx.click({ role: 'AXButton', contains: 'Back to app' });
      await sleep(400);
    },
  };
  return ctx;
}

const msg = (e) => String((e && e.message) || e).slice(0, 500);

/**
 * Runs the selected scenarios on `ctx` and returns the results list that writeReport() takes.
 * A SkipScenario thrown by a scenario makes it { ok: true, skipped: reason } — unless the skip is required
 * in CI (env.CI set, the scenario said requiredInCI): then it is a failure. A cleanup that throws is
 * recorded as a failed "cleanup" step and fails the scenario (item 11).
 */
export async function runScenarios({ ctx, list, skipped = [], env = process.env, log = console.log, appId = ctx.APP_ID }) {
  const results = [];
  for (const s of list) {
    const steps = [];
    ctx.step = async (name, fn) => {
      const t0 = Date.now();
      try {
        const note = await fn();
        steps.push({ name, ok: true, ms: Date.now() - t0, note: note ? String(note).slice(0, 300) : '', shot: ctx.screenshot(`${s.name}-${name}`, s.shotApp || appId) });
        log(`  ✔ ${name}${note ? ` — ${String(note).slice(0, 120)}` : ''}`);
      } catch (e) {
        if (e && e.skip) throw e;
        steps.push({ name, ok: false, ms: Date.now() - t0, note: msg(e), shot: ctx.screenshot(`${s.name}-${name}-FAIL`, s.shotApp || appId) });
        log(`  ✖ ${name} — ${msg(e).slice(0, 200)}`);
        throw e;
      }
    };
    log(`▶ ${s.title}`);
    const t0 = Date.now();
    let ok = true;
    let skip = null;
    try {
      if (s.name !== 'launch' && s.name !== 'sign-in') await ctx.goHome();
      await s.run(ctx);
    } catch (e) {
      if (e && e.skip && !(env.CI && e.requiredInCI)) {
        skip = e.message;
        log(`  – skipped: ${e.message}`);
      } else {
        ok = false;
        const why = e && e.skip ? `${e.message} (required in CI)` : msg(e);
        // A failure outside a named step (setup, navigation) must still be reported.
        if (!steps.some((st) => !st.ok)) {
          steps.push({ name: 'setup', ok: false, ms: 0, note: why, shot: ctx.screenshot(`${s.name}-setup-FAIL`) });
          log(`  ✖ setup — ${why.slice(0, 200)}`);
        }
      }
    }
    try { if (s.cleanup) await s.cleanup(ctx); } catch (e) {
      ok = false;
      steps.push({ name: 'cleanup', ok: false, ms: 0, note: msg(e), shot: ctx.screenshot(`${s.name}-cleanup-FAIL`) });
      log(`  ✖ cleanup — ${msg(e).slice(0, 200)}`);
    }
    if (skip && ok) results.push({ name: s.name, title: s.title, ai: !!s.ai, ok: true, skipped: skip, ms: Date.now() - t0, steps });
    else results.push({ name: s.name, title: s.title, ai: !!s.ai, ok, ms: Date.now() - t0, steps });
  }
  for (const s of skipped) results.push({ name: s.name, title: s.title, ok: true, skipped: s.reason, ms: 0, steps: [] });
  return results;
}

/** 0 when every scenario that ran passed, 1 when one failed, 2 when none ran at all (item 2). */
export function exitCode(results) {
  const ran = results.filter((r) => !r.skipped);
  if (!ran.length) return 2;
  return results.some((r) => !r.ok) ? 1 : 0;
}
