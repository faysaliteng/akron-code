#!/usr/bin/env node
'use strict';
// How long somebody with a lot of data waits in the finished Rust version, line by line against fixed goals (owner, 26 Dec
// 2026: nothing goes out that is slow). What is done stands in electron/perf-scenes.js, the data in big-user.js.
//   node scripts/perf/scenes.js <program or .app> [--runs 5] [--out file]
// It needs the test build (cargo feature "drive"): a release build shows only its sign-in screen to somebody without a
// licence, and that stays so. The test build is the same code, compiled the same way, with the licence at rest as from source.
// Every run is a new start with a fresh copy of the data. The window has to be on the screen to be drawn, so this runs on
// GitHub's machines only (.github/workflows/rust-builds.yml).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('./budgets');
const { createStreamMock } = require('./stream-mock');
const { sealedForApp } = require('../../test/helpers/sealed-env');

// name, what it is, goal for the middle value, goal for the slowest one (ms)
const GOALS = [
  ['longChat', 'chat with 2,000 messages, opened', 500],
  ['staysAtEnd', 'that chat when its beginning is there too: pixels away from its end', 3, 3],
  ['longChatAgain', 'the same chat, opened again after another one', 500],
  ['chatLetters', 'a letter in the message field, that chat open', 50, 100],
  ['search', 'a word searched in all chats', 300],
  ['project', 'project of 50,000 files, its folders shown', 2000],
  ['findFile', 'a file deep inside it, found by name', 2000],
  ['openFile', 'a file opened in the editor', null],
  ['editorLetters', 'a letter in the editor', 50, 100],
  ['firstWord', 'first word of an answer, after it arrives', 50],
];

/** One line for each goal: { name, what, middle, slowest, goal, slowestGoal, ok, errors }. `runs`: what startOnce gave. */
function judge(runs) {
  return GOALS.map(([name, what, goal, slowestGoal]) => {
    const all = runs.map((r) => (r.scenes || {})[name] || { error: r.error || 'not measured' });
    const errors = all.filter((r) => r.error).map((r) => r.error); const ms = all.filter((r) => !r.error).flatMap((r) => r.ms).filter(Number.isFinite);
    const middle = ms.length ? B.median(ms) : null; const slowest = ms.length ? Math.max(...ms) : null;
    const ok = !errors.length && middle !== null && (goal == null || middle < goal) && (slowestGoal == null || slowest < slowestGoal);
    return { name, what, middle, slowest, count: ms.length, goal, slowestGoal: slowestGoal || null, ok, errors: [...new Set(errors)] };
  });
}

function table(lines) {
  const n = (v) => (v == null ? '' : v < 100 ? String(Math.round(v * 10) / 10) : String(Math.round(v)));
  return ['| what | middle, ms | slowest, ms | goal, ms | |', '| --- | --- | --- | --- | --- |',
    ...lines.map((l) => `| ${l.what} | ${n(l.middle)} | ${n(l.slowest)} | ${l.goal == null ? 'none set' : `${l.goal}${l.slowestGoal ? `, slowest ${l.slowestGoal}` : ''}`} | ${l.errors.length ? `NOT MEASURED: ${l.errors.join('; ')}` : l.ok ? 'ok' : 'TOO SLOW'} |`)].join('\n');
}

/** The program inside an .app; any other path is the program itself. */
const programOf = (file) => (/\.app$/.test(file) ? path.join(file, 'Contents', 'MacOS', 'akron-code') : file);

async function startOnce(file, template, { limitMs = 600000, pictures = '' } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-scenes-')));
  const mock = createStreamMock({ prompt: 'hash map' }); await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  fs.cpSync(template, root, { recursive: true });
  const env = sealedForApp(process.env, { root, realHome: os.homedir() });
  Object.assign(env, { AKRON_NO_DIALOG: '1', AKRON_PERF_SEALED: '1', AKRON_PERF_PROBE: '1', AKRON_PERF_SCENES: '1', AKRON_PERF_PICTURES: pictures, AKRON_PERF_USERDATA: path.join(root, 'userdata'), AKRON_PERF_MOCK_URL: `http://127.0.0.1:${mock.address().port}/v1`, AKRON_PERF_TIMEOUT_MS: String(limitMs), AKRON_DRIVE_UNPACKAGED: '1', CFFIXED_USER_HOME: env.HOME });
  delete env.NODE_OPTIONS;
  const child = spawn(programOf(file), [], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const end = () => { try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); } catch (_) {} };
  const timer = setTimeout(end, limitMs + 30000);
  const code = await new Promise((r) => { child.on('exit', (c, s) => r(s || c)); child.on('error', (e) => { out += e.message; r('not started'); }); });
  clearTimeout(timer); end(); require('../tauri/drive').endHosts(root);
  await new Promise((r) => { mock.closeAllConnections(); mock.close(r); });
  await new Promise((r) => setTimeout(r, 500));
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) { console.log(`left behind: ${e.message}`); } // what was measured counts all the same
  const probe = B.parseProbeOutput(out);
  if (!probe || probe.error) return { error: (probe && probe.error) || `no answer (${code})`, scenes: (probe && probe.scenes) || {}, tail: out.slice(-3000) };
  const turn = probe.turn || {}; const scenes = probe.scenes || {};
  scenes.firstWord = turn.firstWordAt && mock.stats.firstSentAt ? { ms: Math.round((turn.firstWordAt - mock.stats.firstSentAt) * 10) / 10, inPage: Math.round((turn.firstTokenAt - mock.stats.firstSentAt) * 10) / 10 } : { error: turn.error || 'no answer was shown' };
  return { scenes, frames: B.frameStats(turn.frameDeltas) };
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const value = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
  const file = argv[0]; const runs = Number(value('--runs', 5)); const out = value('--out', '');
  if (!file || file.startsWith('--') || !(runs > 0)) throw new Error('usage: scenes.js <program or .app> [--runs 5] [--out file]');
  if (!env.GITHUB_ACTIONS) throw new Error('The window has to be on the screen for this, so it runs on GitHub\'s machines only (.github/workflows/rust-builds.yml).');
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-big-'))); const template = path.join(base, 'template'); const projectDir = path.join(base, 'big-project');
  const big = require('./big-user'); const e = sealedForApp(env, { root: template, realHome: os.homedir() });
  console.log(`${big.project(projectDir)} files made`);
  big.fill({ home: e.HOME, dataDir: e.AUTOBOT_HOME, userData: path.join(template, 'userdata'), projectDir });
  const got = [];
  if (out) fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  // A start that does not come to its end is not tried again: the next ones would only wait as long.
  for (let i = 1; i <= runs; i++) { const r = await startOnce(path.resolve(file), template, { pictures: out ? path.dirname(path.resolve(out)) : '' }); got.push(r); console.log(`run ${i}: ${JSON.stringify(r)}`); if (r.error) break; }
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const lines = judge(got);
  const text = `### Somebody with a lot of data (${process.platform} ${process.arch}, ${runs} starts, test build)\n\n${table(lines)}\n\nEach time runs from the click or letter until the picture is drawn. Computer: ${(os.cpus()[0] || {}).model || ''}, ${os.cpus().length} cores.\n`;
  console.log(`\n${text}`);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, JSON.stringify({ lines, runs: got }, null, 2)); }
  return lines.every((l) => l.ok) ? 0 : 1;
}

if (require.main === module) main().then((c) => process.exit(c), (e) => { console.error(e.message); process.exit(2); });
module.exports = { GOALS, judge, table, startOnce, main };
