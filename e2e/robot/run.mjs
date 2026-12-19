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
// The app is started with its own data folder (AUTOBOT_HOME = AKRON_E2E_AUTOBOT_HOME, else a fresh temp
// folder), never the owner's real ~/.autobot (item 7). Scenarios that write app data refuse to run against
// a copy the robot did not start, unless AKRON_ROBOT_ALLOW_REAL_HOME=1 says so on purpose.
//
// One runner, three native drivers with the same commands (e2e/robot/platform.mjs picks one):
//   macOS    akron-drive.swift  Accessibility API + CGEvent
//   Windows  akron-drive.ps1    UI Automation + SendInput
//   Linux    akron-drive.py     AT-SPI + xdotool (X11 or Xvfb)
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios } from './scenarios.mjs';
import { appTarget, createDriver, selectScenarios, untrustedHelp } from './platform.mjs';
import { exitCode, makeCtx, runScenarios } from './ctx.mjs';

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
export { sleep } from './ctx.mjs';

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
  const ctx = makeCtx({ driver: DRIVER, platform: PLATFORM, appId: APP_ID, reportDir, env: process.env, spawnSync, spawn });

  const only = opt('--only');
  const { run: list, skipped } = selectScenarios(scenarios, { platform: PLATFORM, only, noAi: flag('--no-ai') });
  console.log(`Akron robot on ${PLATFORM} (${DRIVER.kind}): ${list.length} scenario(s), ${skipped.length} skipped. Report: ${path.relative(ROOT, reportDir)}/index.html`);
  console.log(`App data folder for this run: ${ctx.dataHome}${ctx.usesRealHome ? '  (the REAL data folder: only because AKRON_E2E_AUTOBOT_HOME names it)' : ''}\n`);
  for (const s of skipped) console.log(`  – ${s.name}: skipped (${s.reason})`);
  if (!list.length) {
    writeReport(reportDir, []);
    console.error(`\nNo scenario ran${only ? ` (nothing matches --only ${only})` : ''}: that is a failure, not a pass.`);
    process.exit(2);
  }

  const results = await runScenarios({ ctx, list, skipped, env: process.env, appId: APP_ID });
  writeReport(reportDir, results);
  const failed = results.filter((r) => !r.ok);
  const ran = results.filter((r) => !r.skipped);
  const skippedAll = results.filter((r) => r.skipped);
  console.log(`\n${ran.length - failed.length}/${ran.length} scenarios passed on ${PLATFORM}${skippedAll.length ? `, ${skippedAll.length} skipped` : ''}. Report: ${path.join(reportDir, 'index.html')}`);
  const code = exitCode(results);
  if (code === 2) console.error('No scenario ran: that is a failure, not a pass.');
  process.exit(code);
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
<h1>Akron robot — ${pass}/${ran.length} passed on ${esc(PLATFORM)}${ran.length ? '' : ' (no scenario ran)'}</h1><small>${new Date().toLocaleString()} · physical mouse and keyboard on the installed app · every check independent of the agent</small>${rows}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
