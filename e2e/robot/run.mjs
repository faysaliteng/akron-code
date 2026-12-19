#!/usr/bin/env node
// Akron end-to-end robot: drives the INSTALLED Akron Code app with the real
// mouse and keyboard, like a user, and checks every result independently
// (accessibility values, files on disk, Akron's local API, screenshots) —
// never by trusting what the agent says.
//
//   npm run e2e                     every scenario
//   npm run e2e -- --only settings  scenarios whose name contains "settings"
//   npm run e2e -- --no-ai          skip scenarios that spend model tokens
//   npm run e2e -- --list           list scenarios
//
// It takes over the mouse and keyboard while it runs. It refuses to start
// unless asked explicitly (AKRON_E2E=1 or --yes), and never under `npm test`.
//
// One runner, three native drivers with the same commands (e2e/robot/platform.mjs picks one):
//   macOS    akron-drive.swift  Accessibility API + CGEvent
//   Windows  akron-drive.ps1    UI Automation + SendInput
//   Linux    akron-drive.py     AT-SPI + xdotool (X11 or Xvfb)
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios } from './scenarios.mjs';
import {
  appTarget, createDriver, filterArgs as platformFilterArgs, launchCommand, mapCombo, openUrlCommand,
  quitCommand, selectScenarios, untrustedHelp,
} from './platform.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const PLATFORM = process.env.AKRON_E2E_PLATFORM || process.platform;
export const APP_ID = appTarget(PLATFORM, process.env);

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };

if (flag('--list')) {
  const { skipped } = selectScenarios(scenarios, { platform: PLATFORM });
  const why = new Map(skipped.map((s) => [s.name, s.reason]));
  for (const s of scenarios) console.log(`${s.name.padEnd(28)} ${s.ai ? '[AI]  ' : '      '}${s.title}${why.has(s.name) ? `  (skipped on ${PLATFORM}: ${why.get(s.name)})` : ''}`);
  process.exit(0);
}
if (process.env.NODE_TEST_CONTEXT) { console.error('The robot never runs under node --test.'); process.exit(2); }
if (!(process.env.AKRON_E2E === '1' || flag('--yes'))) {
  console.error('The Akron robot takes over the mouse and keyboard while it runs.\nStart it on purpose: AKRON_E2E=1 npm run e2e   (or npm run e2e -- --yes)');
  process.exit(2);
}
if (!['darwin', 'win32', 'linux'].includes(PLATFORM)) { console.error(`The Akron robot has no driver for ${PLATFORM}.`); process.exit(2); }

// ---------------------------------------------------------------- driver
const DRIVER = createDriver({ platform: PLATFORM, here: HERE, spawnSync, env: process.env });
function ensureDriver() {
  if (PLATFORM !== 'darwin') return; // PowerShell and Python scripts run as they are
  const { exe: bin, src } = DRIVER.info;
  const stale = !fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(src).mtimeMs;
  if (stale) {
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    execFileSync('swiftc', ['-O', src, '-o', bin], { stdio: 'inherit' });
  }
}
export function drive(...a) { return DRIVER.run(...a); }
export const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const filterArgs = (o) => platformFilterArgs(o, PLATFORM);

// ---------------------------------------------------------------- context
function makeCtx(reportDir) {
  const ctx = {
    APP_ID,
    platform: PLATFORM,
    home: os.homedir(),
    rand: Math.random().toString(36).slice(2, 7).toUpperCase(),
    find: (o = {}) => drive('find', o.app || APP_ID, ...filterArgs(o), ...(o.all ? ['--all'] : [])),
    exists: (o) => ctx.find(o).count > 0,
    click(o) {
      const r = drive('click', o.app || APP_ID, ...filterArgs(o), ...(o.nth != null ? ['--nth', o.nth] : []));
      if (!r.ok) throw new Error(`could not click ${JSON.stringify(o)}: ${r.error}`);
      return r.clicked;
    },
    type: (t) => drive('type', t),
    setValue(o, value) {
      // The value travels in the environment, never on a command line.
      const out = DRIVER.runWithEnv(['setvalue', o.app || APP_ID, ...filterArgs(o)], { AKRON_DRIVE_VALUE: String(value) });
      if (!out.ok) throw new Error(`could not set value of ${JSON.stringify(o)}: ${out.error}`);
    },
    key: (k) => drive('key', mapCombo(k, PLATFORM)),
    texts: (app = APP_ID, limit = 400) => drive('texts', app, '--limit', limit).texts || [],
    activate: (app = APP_ID) => drive('activate', app),
    front: () => drive('front').bundleId,
    windows: (app = APP_ID) => drive('windows', app).windows || [],
    sleep,
    async waitFor(what, fn, { timeout = 20000, every = 500 } = {}) {
      const end = Date.now() + timeout;
      let last;
      while (Date.now() < end) {
        try { last = await fn(); if (last) return last; } catch (e) { last = e; }
        await sleep(every);
      }
      throw new Error(`timed out after ${Math.round(timeout / 1000)}s waiting for: ${what}`);
    },
    waitForText(needle, opts = {}) {
      const re = needle instanceof RegExp ? needle : new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      return ctx.waitFor(`text ${re}`, () => ctx.texts(opts.app || APP_ID).find((t) => re.test(t)), opts);
    },
    async health() {
      const r = await fetch('http://127.0.0.1:8766/health').then((x) => x.json()).catch(() => null);
      return r && r.ok ? r : null;
    },
    screenshot(name, app = APP_ID) {
      const file = path.join(reportDir, `${String(++ctx._shot).padStart(3, '0')}-${name.replace(/[^a-z0-9-]+/gi, '-')}.png`);
      const win = ctx.windows(app)[0];
      if (PLATFORM === 'darwin') {
        const a = win ? ['-x', '-o', '-l', String(win.id), file] : ['-x', file];
        spawnSync('/usr/sbin/screencapture', a);
      } else {
        drive('screenshot', file, ...(win ? [win.x, win.y, win.w, win.h] : []));
      }
      return fs.existsSync(file) ? path.basename(file) : null;
    },
    // ---- OS-neutral actions (a Mac uses open/osascript, Windows rundll32/taskkill, Linux xdg-open/pkill)
    clickXY: (x, y) => drive('clickxy', Math.round(x), Math.round(y)),
    openUrl(url) { const [c, a] = openUrlCommand(url, PLATFORM); return spawnSync(c, a, { stdio: 'ignore' }); },
    launchApp(extraEnv = {}) {
      const l = launchCommand(PLATFORM, { env: process.env, extraEnv });
      if (!l.detached) return spawnSync(l.cmd, l.args, { stdio: 'ignore', env: l.env });
      const child = spawn(l.cmd, l.args, { detached: true, stdio: 'ignore', env: l.env, windowsHide: false });
      child.on('error', (e) => console.error(`could not start ${l.cmd}: ${e.message} (set AKRON_E2E_APP_PATH)`));
      child.unref();
      return child;
    },
    quitApp() { const [c, a] = quitCommand(PLATFORM, process.env); return spawnSync(c, a, { stdio: 'ignore' }); },
    closeWindow(win) {
      if (PLATFORM !== 'darwin') return drive('closewindow', win.id);
      // A Mac window has no id-based close for another app: press its own close button.
      const closes = ctx.find({ subrole: 'AXCloseButton', all: true }).matches.filter((m) => m.x >= win.x && m.x < win.x + 80 && m.y >= win.y && m.y < win.y + 60);
      if (closes.length) drive('clickxy', closes[0].x + 6, closes[0].y + 6);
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
// ---------------------------------------------------------------- run
async function main() {
  ensureDriver();
  const trust = drive('trusted');
  if (!trust.trusted) {
    console.error(untrustedHelp(PLATFORM, trust));
    process.exit(2);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportDir = path.join(ROOT, 'e2e', 'reports', stamp);
  fs.mkdirSync(reportDir, { recursive: true });
  const ctx = makeCtx(reportDir);

  const only = opt('--only');
  const { run: list, skipped } = selectScenarios(scenarios, { platform: PLATFORM, only, noAi: flag('--no-ai') });
  const results = [];
  console.log(`Akron robot on ${PLATFORM} (${DRIVER.kind}): ${list.length} scenario(s), ${skipped.length} skipped. Report: ${path.relative(ROOT, reportDir)}/index.html\n`);
  for (const s of skipped) console.log(`  – ${s.name}: skipped (${s.reason})`);

  for (const s of list) {
    const steps = [];
    ctx.step = async (name, fn) => {
      const t0 = Date.now();
      try {
        const note = await fn();
        steps.push({ name, ok: true, ms: Date.now() - t0, note: note ? String(note).slice(0, 300) : '', shot: ctx.screenshot(`${s.name}-${name}`, s.shotApp || APP_ID) });
        console.log(`  ✔ ${name}${note ? ` — ${String(note).slice(0, 120)}` : ''}`);
      } catch (e) {
        steps.push({ name, ok: false, ms: Date.now() - t0, note: String(e && e.message || e).slice(0, 500), shot: ctx.screenshot(`${s.name}-${name}-FAIL`, s.shotApp || APP_ID) });
        console.log(`  ✖ ${name} — ${String(e && e.message || e).slice(0, 200)}`);
        throw e;
      }
    };
    console.log(`▶ ${s.title}`);
    const t0 = Date.now();
    let ok = true;
    try {
      if (s.name !== 'launch' && s.name !== 'sign-in') await ctx.goHome();
      await s.run(ctx);
    } catch (e) {
      ok = false;
      // A failure outside a named step (setup, navigation) must still be reported.
      if (!steps.some((st) => !st.ok)) {
        steps.push({ name: 'setup', ok: false, ms: 0, note: String(e && e.message || e).slice(0, 500), shot: ctx.screenshot(`${s.name}-setup-FAIL`) });
        console.log(`  ✖ setup — ${String(e && e.message || e).slice(0, 200)}`);
      }
    }
    try { if (s.cleanup) await s.cleanup(ctx); } catch (_) {}
    results.push({ name: s.name, title: s.title, ai: !!s.ai, ok, ms: Date.now() - t0, steps });
  }

  for (const s of skipped) results.push({ name: s.name, title: s.title, ok: true, skipped: s.reason, ms: 0, steps: [] });
  writeReport(reportDir, results);
  const failed = results.filter((r) => !r.ok);
  const ran = results.filter((r) => !r.skipped);
  console.log(`\n${ran.length - failed.length}/${ran.length} scenarios passed on ${PLATFORM}${skipped.length ? `, ${skipped.length} skipped` : ''}. Report: ${path.join(reportDir, 'index.html')}`);
  process.exit(failed.length ? 1 : 0);
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function writeReport(dir, results) {
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results, null, 2));
  const ran = results.filter((r) => !r.skipped);
  const pass = ran.filter((r) => r.ok).length;
  const rows = results.map((r) => r.skipped ? `
  <section class="skip"><h2>– ${esc(r.title)} <small>skipped on ${esc(PLATFORM)}: ${esc(r.skipped)}</small></h2></section>` : `
  <section class="${r.ok ? 'ok' : 'bad'}"><h2>${r.ok ? '✔' : '✖'} ${esc(r.title)} <small>${(r.ms / 1000).toFixed(1)}s${r.ai ? ' · uses AI' : ''}</small></h2>
  ${r.steps.map((st) => `<div class="step ${st.ok ? 'ok' : 'bad'}"><b>${st.ok ? '✔' : '✖'} ${esc(st.name)}</b> <small>${st.ms} ms</small>${st.note ? `<div class="note">${esc(st.note)}</div>` : ''}${st.shot ? `<a href="${esc(st.shot)}"><img src="${esc(st.shot)}" loading="lazy"></a>` : ''}</div>`).join('')}
  </section>`).join('');
  fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>Akron robot report</title>
<style>body{font:14px -apple-system,system-ui;margin:24px;background:#0f1412;color:#e6ece9}h1{margin:0 0 4px}section{border:1px solid #2a3430;border-radius:10px;padding:12px 16px;margin:14px 0}section.bad{border-color:#b54a4a}section.skip{opacity:.6}.step{margin:10px 0}.step.bad b{color:#ff8a8a}.step.ok b{color:#7fd6a5}.note{color:#b9c4bf;margin:4px 0;white-space:pre-wrap}img{max-width:420px;border:1px solid #2a3430;border-radius:6px;display:block;margin-top:6px}small{color:#8a9691}</style>
<h1>Akron robot — ${pass}/${ran.length} passed on ${esc(PLATFORM)}</h1><small>${new Date().toLocaleString()} · physical mouse and keyboard on the installed app · every check independent of the agent</small>${rows}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
