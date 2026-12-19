#!/usr/bin/env node
'use strict';
/**
 * The 50-task desktop benchmark (roadmap Phase 3), on the REAL screen.
 *
 *   node evals/desktop/run.js --list                 list the tasks (no input)
 *   node evals/desktop/run.js --validate             check the task file (no input)
 *   node evals/desktop/run.js --yes                  run all 50 scripted (drives mouse + keyboard!)
 *   node evals/desktop/run.js --yes --only calc-add,web-name
 *   node evals/desktop/run.js --yes --category finder
 *   node evals/desktop/run.js --yes --mode agent --agent-cmd "node bin/akron.js -p {prompt}"
 *   node evals/desktop/run.js --yes --out evals/results/desktop-mine.json
 *
 * Scripted mode measures Akron's Computer Use runtime (electron/computer.js: the
 * native helper, AXPress, layout-aware typing) on the reference steps; agent mode
 * hands each task's prompt to an agent command and only checks the end state.
 * Writes success rate and median time to evals/results/desktop-<date>.json.
 *
 * It moves the real mouse and types on the real keyboard, so it refuses to run
 * under `node --test` (never part of `npm test`) and without --yes.
 */
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { TASKS } = require('./tasks');
const { validateSuite } = require('./schema');
const { runSuite } = require('./runner');
const { startFixtureServer } = require('./fixtures');

function parseArgs(argv) {
  const a = { yes: false, list: false, validate: false, only: null, category: null, mode: 'scripted', agentCmd: '', out: '' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => argv[++i];
    if (k === '--yes') a.yes = true;
    else if (k === '--list') a.list = true;
    else if (k === '--validate') a.validate = true;
    else if (k === '--only') a.only = String(v() || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (k === '--category') a.category = String(v() || '');
    else if (k === '--mode') a.mode = String(v() || 'scripted');
    else if (k === '--agent-cmd') a.agentCmd = String(v() || '');
    else if (k === '--out') a.out = String(v() || '');
  }
  return a;
}

/** Throws unless driving the real screen is clearly intended (pure; tested). */
function assertMayDriveScreen({ env = process.env, args = {}, platform = process.platform } = {}) {
  if (env.NODE_TEST_CONTEXT) throw new Error('The desktop benchmark drives the real mouse and keyboard: it never runs under node --test / npm test.');
  if (!args.yes && env.AKRON_DESKTOP_EVAL !== '1') throw new Error('The desktop benchmark moves the real mouse and types on the real keyboard. Re-run with --yes (or AKRON_DESKTOP_EVAL=1) when the Mac is free.');
  if (platform !== 'darwin') throw new Error('The desktop benchmark tasks are macOS apps (Calculator, TextEdit, Finder, System Settings, Safari).');
}

function selectTasks(tasks, { only, category } = {}) {
  let list = tasks;
  if (only && only.length) list = list.filter((t) => only.includes(t.id));
  if (category) list = list.filter((t) => t.category === category);
  return list;
}

const run = (file, args, timeout = 15000) => new Promise((resolve) => {
  execFile(file, args, { timeout }, (err, stdout, stderr) => resolve({ err, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The real driver: Akron's own Computer Use runtime. */
function realDriver() {
  const computer = require('../../electron/computer');
  computer.setEnabled(true);
  const osa = async (script) => {
    const r = await run('/usr/bin/osascript', ['-e', script]);
    if (r.err) throw new Error((r.stderr || r.err.message).trim());
    return r.stdout.trim();
  };
  return {
    open_app: (s) => computer.openApp(s.app),
    open_path: (s) => computer.openApp(s.path),
    open_url: async (s) => {
      if (!s.app) return computer.openApp(s.url);
      const r = await run('/usr/bin/open', ['-a', s.app, s.url]);
      if (r.err) throw new Error(r.stderr.trim() || r.err.message);
      return null;
    },
    activate: (s) => computer.activateApp(s.app),
    ax_click: (s) => computer.axClick({ app: s.app, query: s.query || '', role: s.role || '', nth: s.nth || 0, double: !!s.double }),
    click: (s) => computer.click(Number(s.x), Number(s.y), s.button || 'left', !!s.double),
    type: (s) => computer.type(s.text),
    key: (s) => computer.key(s.keys),
    wait: (s) => sleep(Math.min(30000, Math.max(1, Number(s.ms) || 300))),
    clipboard_write: (s) => computer.clipboardWrite(s.text),
    // Close only the task's own document/window, never the app's other ones.
    close_document: (s) => osa(s.app === 'TextEdit'
      ? 'tell application "TextEdit" to if (count documents) > 0 then close front document saving no'
      : `tell application ${JSON.stringify(s.app)} to if (count windows) > 0 then close front window`),
    quit_app: (s) => osa(`tell application ${JSON.stringify(s.app)} to quit`),
    // Read-only, for the checks.
    axFind: (q) => computer.axFind(q),
    clipboardRead: () => computer.clipboardRead(),
    windowTitles: async (app) => {
      const wins = await computer.axFind({ app, role: 'window', maxResults: 50 }).catch(() => []);
      const titles = wins.map((w) => w.title).filter(Boolean);
      if (titles.length) return titles;
      const all = await computer.listWindowsStructured().catch(() => []);
      return all.filter((w) => String(w.app || '').toLowerCase().includes(String(app).toLowerCase())).map((w) => w.title);
    },
  };
}

/** Agent mode: run the command with the prompt in place of {prompt} (one argv entry, no shell). */
function agentFromCommand(cmd) {
  const parts = String(cmd || '').match(/"[^"]*"|'[^']*'|\S+/g) || [];
  if (!parts.length) throw new Error('--agent-cmd is empty');
  const unq = parts.map((p) => p.replace(/^(["'])(.*)\1$/, '$2'));
  return (prompt) => new Promise((resolve, reject) => {
    const args = unq.slice(1).map((p) => (p === '{prompt}' ? prompt : p));
    if (!unq.slice(1).includes('{prompt}')) args.push(prompt);
    const child = spawn(unq[0], args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`agent exited ${code}: ${err.trim().slice(-300)}`))));
  });
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const problems = validateSuite(TASKS);
  if (args.validate || args.list) {
    if (args.list) for (const t of TASKS) console.log(`${t.id.padEnd(24)} ${t.category.padEnd(11)} ${t.title}`);
    console.log(problems.length ? `INVALID:\n${problems.join('\n')}` : `${TASKS.length} tasks, schema OK`);
    return problems.length ? 1 : 0;
  }
  assertMayDriveScreen({ args });
  if (problems.length) throw new Error(`The task file is invalid:\n${problems.join('\n')}`);
  const tasks = selectTasks(TASKS, args);
  if (!tasks.length) throw new Error('No task matches --only / --category.');

  const server = await startFixtureServer();
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-desktop-eval-')));
  try {
    const { summary, results } = await runSuite({
      tasks,
      driver: realDriver(),
      mode: args.mode === 'agent' ? 'agent' : 'scripted',
      agent: args.mode === 'agent' ? agentFromCommand(args.agentCmd) : null,
      base: server.base,
      records: server.records,
      tmpRoot,
      log: (r) => console.log(`${r.passed ? 'PASS' : 'FAIL'} ${r.id.padEnd(24)} ${r.ms != null ? `${r.ms} ms` : ''} ${r.error || r.detail || ''}`),
    });
    const out = args.out || path.join(__dirname, '..', 'results', `desktop-${new Date().toISOString().slice(0, 10)}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ ...summary, results }, null, 2));
    console.log(`\n${summary.passed}/${summary.total} passed (${Math.round(summary.successRate * 100)}%), median ${summary.medianMs} ms → ${out}`);
    return summary.failed ? 2 : 0;
  } finally {
    await server.close();
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    try { require('../../electron/computer-helper').getHelper().stop(); } catch (_) {}
  }
}

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => { console.error(String((e && e.message) || e)); process.exit(1); });
}

module.exports = { parseArgs, assertMayDriveScreen, selectTasks, agentFromCommand, main };
