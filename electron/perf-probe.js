'use strict';
// Roadmap Phase 2, "Performance budgets enforced in CI": the in-app half of `npm run perf:budgets`.
// Inert unless AKRON_PERF_PROBE=1, which only scripts/perf/run-budgets.js sets (with a throwaway
// HOME / AUTOBOT_HOME). When on, it measures one start of the app and one mock turn, prints one
// `PERF_PROBE_RESULT {json}` line on stdout and quits:
//   times     epoch ms of: process created, main script start, first window ready-to-show, page
//             loaded, the renderer's 'akron:first-meaningful-paint' mark (src/utils/perfMarks.js)
//             and Chromium's first-contentful-paint.
//   memory    main + renderer working set (MB) after start and after the turn, all processes, and
//             a breakdown (main V8 heap + modules, renderer JS heap + scripts, child processes).
//   turn      a chat sent through the real UI ('akron:start-chat') to the mock model at
//             AKRON_PERF_MOCK_URL: send -> first streamed token (ms), and requestAnimationFrame
//             deltas sampled while the reply streams.
//             with firstTokenAt and firstWordAt (epoch ms): the first piece in the page, and on the screen.
//   scenes    with AKRON_PERF_SCENES=1 the waits of a person with a lot of data (perf-scenes.js), before the turn.
//   gpu       whether the window has GPU compositing (frame budgets are warn-only without it).
// Judging the numbers is scripts/perf/budgets.js's job, not this file's.
const fs = require('fs');
const os = require('os');
const path = require('path');

const TAG = 'PERF_PROBE_RESULT';
const FIRST_PAINT_MARK = 'akron:first-meaningful-paint';
const KB_TO_MB = 1 / 1024;
let installed = false;

const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Main + renderer working set of `win`, and the sum over every process of the app, in MB. */
function memorySnapshot(app, win) {
  const metrics = app.getAppMetrics();
  let rendererPid = 0;
  try { rendererPid = win.webContents.getOSProcessId(); } catch (_) {}
  const mb = (m) => Math.round(((m && m.memory && m.memory.workingSetSize) || 0) * KB_TO_MB * 10) / 10;
  const main = metrics.find((m) => m.type === 'Browser');
  const renderer = metrics.find((m) => m.pid === rendererPid);
  return {
    mainMb: mb(main),
    rendererMb: mb(renderer),
    totalMb: Math.round(metrics.reduce((s, m) => s + mb(m), 0) * 10) / 10,
    processes: metrics.map((m) => ({ type: m.type, mb: mb(m) })),
  };
}

/**
 * Where the memory is, for the report (no budget): the main process's V8 heap and loaded modules,
 * the renderer's JS heap and DOM, and every child process the main process started (MCP servers,
 * REA, the terminal host, language servers...), which app.getAppMetrics() does not list.
 */
async function memoryDetail(win) {
  const r1 = (n) => Math.round(n * 10) / 10;
  const MB = (b) => r1((b || 0) / 1048576);
  const out = {};
  try {
    const mu = process.memoryUsage();
    const pkgs = {};
    const files = Object.keys(require.cache);
    for (const f of files) {
      const m = String(f).replace(/\\/g, '/').match(/node_modules\/((?:@[^/]+\/)?[^/]+)/);
      const k = m ? m[1] : (/\/electron\//.test(f) ? 'electron/' : 'other');
      pkgs[k] = (pkgs[k] || 0) + 1;
    }
    out.main = { rssMb: MB(mu.rss), heapUsedMb: MB(mu.heapUsed), heapTotalMb: MB(mu.heapTotal), externalMb: MB(mu.external), arrayBuffersMb: MB(mu.arrayBuffers), modules: files.length,
      topPackages: Object.entries(pkgs).sort((a, b) => b[1] - a[1]).slice(0, 12),
      nativeAddons: files.filter((f) => /\.node$/.test(f)).map((f) => path.basename(f)) };
  } catch (_) {}
  try {
    out.renderer = await win.webContents.executeJavaScript(`(() => { const m = performance.memory || {};
      const js = performance.getEntriesByType('resource').filter((e) => /\\.js(\\?|$)/.test(e.name));
      return { jsHeapUsedMb: Math.round((m.usedJSHeapSize || 0) / 104857.6) / 10, jsHeapTotalMb: Math.round((m.totalJSHeapSize || 0) / 104857.6) / 10,
        domNodes: document.getElementsByTagName('*').length, scripts: js.map((e) => [e.name.split('/').pop(), Math.round((e.decodedBodySize || 0) / 1024)]) }; })()`);
  } catch (_) {}
  try {
    const { execFileSync } = require('child_process');
    if (process.platform !== 'win32') {
      const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,comm='], { encoding: 'utf8' }).split('\n').map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], mb: r1(+m[3] / 1024), cmd: m[4] }));
      const mine = new Set([process.pid]);
      for (let grew = true; grew;) { grew = false; for (const r of rows) if (!mine.has(r.pid) && mine.has(r.ppid)) { mine.add(r.pid); grew = true; } }
      out.children = rows.filter((r) => r.pid !== process.pid && mine.has(r.pid) && !/Helper|crashpad/i.test(r.cmd)).map((r) => ({ cmd: path.basename(r.cmd), mb: r.mb }));
    }
  } catch (_) {}
  return out;
}

/**
 * AKRON_PERF_MEMDUMP=1 only: one detailed Chromium memory-infra dump, summed per process type and
 * top-level allocator (malloc, partition_alloc, v8, blink_gc, skia, cc, gpu, font_caches...), in MB.
 */
async function allocatorDump() {
  const { contentTracing } = require('electron');
  const file = path.join(os.tmpdir(), `akron-perf-memdump-${process.pid}-${Date.now()}.json`);
  await contentTracing.startRecording({ included_categories: ['disabled-by-default-memory-infra'], excluded_categories: ['*'],
    memory_dump_config: { triggers: [{ mode: 'detailed', periodic_interval_ms: 400 }] } });
  await sleep(1200);
  await contentTracing.stopRecording(file);
  let events = [];
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); events = Array.isArray(j) ? j : (j.traceEvents || []); } catch (_) {}
  try { fs.rmSync(file, { force: true }); } catch (_) {}
  const names = {};
  for (const e of events) if (e.ph === 'M' && e.name === 'process_name' && e.args) names[e.pid] = String(e.args.name || '');
  const last = {};
  for (const e of events) if (e.ph === 'v' && e.args && e.args.dumps && e.args.dumps.allocators) last[e.pid] = e.args.dumps;
  const out = {};
  for (const [pid, d] of Object.entries(last)) {
    const row = {};
    for (const [name, a] of Object.entries(d.allocators)) {
      if (name.includes('/')) continue;
      const v = a && a.attrs && a.attrs.size && parseInt(a.attrs.size.value, 16);
      if (v > 512 * 1024) row[name] = Math.round(v / 104857.6) / 10;
    }
    const pt = d.process_totals || {};
    if (pt.resident_set_bytes) row._rss = Math.round(parseInt(pt.resident_set_bytes, 16) / 104857.6) / 10;
    out[`${names[pid] || 'pid'} ${pid}`] = row;
  }
  return out;
}

function gpuCompositing(app) {
  try { return String((app.getGPUFeatureStatus() || {}).gpu_compositing || ''); } catch (_) { return ''; }
}

/** Renderer script: the epoch times of the first-meaningful-paint mark and of first-contentful-paint. */
const PAINT_SCRIPT = `(() => {
  const m = performance.getEntriesByName(${JSON.stringify(FIRST_PAINT_MARK)})[0];
  const f = performance.getEntriesByType('paint').find((e) => e.name === 'first-contentful-paint');
  return { fmp: m ? performance.timeOrigin + m.startTime : 0, fcp: f ? performance.timeOrigin + f.startTime : 0 };
})()`;

/** Where the page's own time goes until then (epoch times), and how much it had to load. */
const PAGE_SCRIPT = `(() => {
  const at = (t) => (t ? Math.round(performance.timeOrigin + t) : null);
  const n = performance.getEntriesByType('navigation')[0] || {}; const res = performance.getEntriesByType('resource');
  const paint = performance.getEntriesByName(${JSON.stringify(FIRST_PAINT_MARK)})[0]; const until = paint ? paint.startTime : Infinity;
  const own = res.filter((r) => /\\.(js|css|woff2?)([?#]|$)/.test(r.name) && r.startTime < until); const calls = res.filter((r) => /^(ipc:|http:..ipc\\.localhost)/.test(r.name) && r.startTime < until);
  return { from: at(0.001), html: at(n.responseEnd), scriptsLoaded: own.length ? at(Math.max(...own.map((r) => r.responseEnd))) : null, read: at(n.domInteractive), run: at(n.domContentLoadedEventEnd), files: own.length, calls: calls.length };
})()`;

async function waitForPaint(wc, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const r = await wc.executeJavaScript(PAINT_SCRIPT).catch(() => null);
    if (r && r.fmp) return r;
    await sleep(25);
  }
  return { fmp: 0, fcp: 0 };
}

/** Renderer script for the turn: send through the UI, time the first token, sample frames while it streams. */
function turnScript({ prompt, frameSampleMs, timeoutMs }) {
  return `new Promise((resolve) => {
  const deltas = []; let last = 0; let firstAt = 0; let doneAt = 0; let tokens = 0; let error = ''; let finished = false; let sampleEnd = 0; let wordAt = 0;
  const epoch = (t) => (t ? performance.timeOrigin + t : null);
  const word = () => { const m = [...document.querySelectorAll('.msg.assistant')].pop(); if (m && m.textContent.includes('A hash')) { const c = new MessageChannel(); c.port1.onmessage = () => { wordAt = performance.now(); }; c.port2.postMessage(0); } else if (!finished) requestAnimationFrame(word); };
  const t0 = performance.now();
  let off = () => {};
  const finish = () => { if (finished) return; finished = true; try { off(); } catch (_) {}
    resolve({ firstTokenMs: firstAt ? firstAt - t0 : null, streamMs: firstAt && doneAt ? doneAt - firstAt : null, tokens, firstTokenAt: epoch(firstAt), firstWordAt: epoch(wordAt), frameDeltas: deltas.map((d) => Math.round(d * 100) / 100), rendered: String(document.body.innerText || '').includes('Separate chaining'), error }); };
  const tick = (ts) => { if (last) deltas.push(ts - last); last = ts;
    if (ts < sampleEnd && !doneAt) requestAnimationFrame(tick); else if (doneAt) finish(); };
  off = window.autobot.onEvent((e) => {
    if (!e) return;
    if ((e.type === 'delta' && e.text) || (e.type === 'text' && e.delta)) {
      tokens += 1;
      if (!firstAt) { firstAt = performance.now(); sampleEnd = firstAt + ${Number(frameSampleMs)}; requestAnimationFrame(tick); requestAnimationFrame(word); }
    }
    if (e.type === 'error' && e.fatal) { error = String(e.message || 'error'); doneAt = performance.now(); finish(); }
    if (e.type === 'done') { doneAt = performance.now(); if (!firstAt || performance.now() >= sampleEnd) finish(); }
  });
  setTimeout(() => { error = error || 'turn timed out'; finish(); }, ${Number(timeoutMs)});
  window.dispatchEvent(new CustomEvent('akron:start-chat', { detail: { text: ${JSON.stringify(prompt)} } }));
})`;
}

/** The main window: the first one created with the app's own preload. */
function isMainWindow(win) {
  try {
    const prefs = win.webContents.getLastWebPreferences ? win.webContents.getLastWebPreferences() : null;
    return !prefs || !prefs.preload || /[\\/]preload\.js$/.test(String(prefs.preload));
  } catch (_) { return true; }
}

async function measure(app, win, times, cfg) {
  const wc = win.webContents;
  const readyToShow = new Promise((r) => win.once('ready-to-show', () => { times.readyToShowAt = Date.now(); r(); }));
  const loaded = new Promise((r) => wc.once('did-finish-load', () => { times.pageLoadedAt = Date.now(); r(); }));
  await Promise.race([Promise.all([readyToShow, loaded]), sleep(cfg.timeoutMs / 2)]);
  const paint = await waitForPaint(wc, 30000);
  times.firstPaintAt = paint.fmp ? Math.round(paint.fmp) : null;
  times.firstContentfulPaintAt = paint.fcp ? Math.round(paint.fcp) : null;
  times.page = await wc.executeJavaScript(PAGE_SCRIPT).catch(() => null);
  await sleep(cfg.settleMs);
  const memory = { afterStart: memorySnapshot(app, win) };
  memory.afterStartDetail = await memoryDetail(win);
  if (process.env.AKRON_PERF_MEMDUMP === '1') memory.afterStartAllocators = await allocatorDump().catch((e) => ({ error: String(e && e.message) }));
  const out = { times, memory, gpu: { compositing: gpuCompositing(app) } };
  out.gpu.enabled = /^enabled/.test(out.gpu.compositing);
  if (cfg.scenes) {
    out.scenes = cfg.soFar;
    const failed = async (name) => { if (cfg.pictures) fs.writeFileSync(path.join(cfg.pictures, `scene-${name}.png`), (await wc.capturePage()).toPNG()); };
    await require('./perf-scenes').run((js) => wc.executeJavaScript(js), { sleep, out: cfg.soFar, failed });
  }
  if (!cfg.mockUrl) { out.turn = { skipped: 'no AKRON_PERF_MOCK_URL' }; return out; }
  // New chats use the provider saved in the page (localStorage 'autobot:provider'): point it at
  // the mock model, load the page again so the app reads it, then send through the UI.
  // _updatedAt: the page keeps whichever provider is newer, this one or the one the first load already
  // saved to settings.json (src/utils/settingsPersistence.js reconcileBootProvider). Without it the
  // probe's mock lost whenever that save came first, and the turn went to "no AI model is connected".
  const provider = { baseURL: cfg.mockUrl, apiKey: 'perf-probe', model: 'mock-frontier', routingMode: 'direct', supportsTools: true, temperature: 0.7, maxTokens: 4096, reasoningLevel: 'auto', _updatedAt: Date.now() };
  await wc.executeJavaScript(`localStorage.setItem('autobot:provider', ${JSON.stringify(JSON.stringify(provider))}); true`);
  const tReload = Date.now();
  const reloaded = new Promise((r) => wc.once('did-finish-load', r));
  wc.reload();
  await reloaded;
  const p2 = await waitForPaint(wc, 30000);
  out.reloadPaintMs = p2.fmp ? Math.round(p2.fmp - tReload) : null;
  await sleep(cfg.settleMs);
  memory.afterReload = memorySnapshot(app, win); // no budget: splits the turn's growth from the reload's
  // A turn that never ends (or a rejected executeJavaScript) is reported, not the whole probe timing out.
  // Hunt 58: this comment sat mid-line and commented out the .catch below.
  out.turn = await wc.executeJavaScript(turnScript({ ...cfg, timeoutMs: Math.max(10000, Math.round(cfg.timeoutMs / 2)) }))
    .catch((e) => ({ error: String((e && e.message) || e) }));
  await sleep(500); // the turn's last writes (session log, usage) settle before the second snapshot
  memory.afterTurn = memorySnapshot(app, win);
  memory.afterTurnDetail = await memoryDetail(win);
  if (process.env.AKRON_PERF_GCDIAG === '1') { try { wc.debugger.attach('1.3'); await wc.debugger.sendCommand('HeapProfiler.collectGarbage'); await sleep(300); await wc.debugger.sendCommand('HeapProfiler.collectGarbage'); wc.debugger.detach(); await sleep(1500); memory.afterTurnGc = memorySnapshot(app, win); memory.afterTurnGcDetail = await memoryDetail(win); } catch (e) { memory.afterTurnGc = { error: String(e && e.message) }; } }
  if (process.env.AKRON_PERF_MEMDUMP === '1') memory.afterTurnAllocators = await allocatorDump().catch((e) => ({ error: String(e && e.message) }));
  return out;
}

/**
 * Call once, first thing in the main process (before the single-instance lock: the probe's
 * profile is a temp folder, so a running Akron Code is never focused or touched).
 */
function install(app, env = process.env) {
  if (installed || env.AKRON_PERF_PROBE !== '1') return false;
  installed = true;
  const times = {
    processCreatedAt: typeof process.getCreationTime === 'function' ? process.getCreationTime() : null,
    mainStartAt: Date.now(),
  };
  const cfg = {
    settleMs: num(env.AKRON_PERF_SETTLE_MS, 1500),
    frameSampleMs: num(env.AKRON_PERF_FRAME_MS, 3000),
    timeoutMs: num(env.AKRON_PERF_TIMEOUT_MS, 90000),
    scenes: env.AKRON_PERF_SCENES === '1',
    soFar: {}, // what the scenes gave until the time was over
    pictures: String(env.AKRON_PERF_PICTURES || ''), // a folder: the page as it stood when a scene failed
    mockUrl: String(env.AKRON_PERF_MOCK_URL || ''),
    prompt: String(env.AKRON_PERF_PROMPT || 'Explain in detail how a hash map handles collisions, with an example.'),
  };
  try { app.setPath('userData', env.AKRON_PERF_USERDATA || fs.mkdtempSync(path.join(os.tmpdir(), 'akron-perf-'))); } catch (_) {}
  // A window behind other windows still draws, so the frame sample is the same wherever it sits.
  try { app.commandLine.appendSwitch('disable-backgrounding-occluded-windows'); } catch (_) {}
  // performance.memory in the breakdown is otherwise rounded to coarse buckets.
  try { app.commandLine.appendSwitch('enable-precise-memory-info'); } catch (_) {}
  let done = false;
  const finish = (code, result) => {
    if (done) return;
    done = true;
    try { process.stdout.write(`${TAG} ${JSON.stringify(result)}\n`); } catch (_) {}
    setTimeout(() => app.exit(code), 50);
  };
  const timer = setTimeout(() => finish(1, { error: 'probe timed out', scenes: cfg.soFar, times }), cfg.timeoutMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  let picked = false;
  app.on('browser-window-created', (_e, win) => {
    if (picked || !isMainWindow(win)) return;
    picked = true;
    measure(app, win, times, cfg)
      .then((r) => finish(0, r))
      .catch((e) => finish(1, { error: String((e && e.message) || e), times }));
  });
  return true;
}

module.exports = { install, turnScript, memorySnapshot, memoryDetail, isMainWindow, TAG, FIRST_PAINT_MARK };
