'use strict';
// Scripted test rounds on 1.7.55 for plan items 50, 52, 54, 59, 61, 62, 63 (5 Dec 2026).
// One round = one real flow through the shipped code: the real modules (src/… helpers, electron/…
// main-side modules) and React components rendered with the repo's own test setup (esbuild +
// react-dom/server, as test/looks-settings.test.js does). Sealed temp home (never ~/.autobot), temp
// folders, no network, no fixed ports (servers listen on port 0 on 127.0.0.1).
//   node scripts/dev/scripted-rounds-1755.cjs <item> [rounds=5] [rows.md]
require('../../test/helpers/seal-home');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execSync, execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const clock = () => execSync('date +%H:%M:%S').toString().trim();
const ok = (c, msg) => { if (!c) throw new Error(msg || 'check failed'); };
const eq = (a, b, msg) => { const x = JSON.stringify(a); const y = JSON.stringify(b); if (x !== y) throw new Error(`${msg || 'not equal'}: ${x} !== ${y}`); };
const imp = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);
function rng(seed) { let s = (seed * 2654435761) >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const pick = (r, a) => a[Math.floor(r() * a.length)];

function loadJsx(entry) {
  const esbuild = require('esbuild');
  const React = require('react');
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', logLevel: 'silent', external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.json': 'json', '.css': 'empty' } });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, (id) => (id === 'react' ? React : require(id)));
  return mod.exports;
}
const render = (el) => require('react-dom/server').renderToStaticMarkup(el);
const h = (...a) => require('react').createElement(...a);
const count = (s, re) => (String(s).match(re) || []).length;

// ---------------------------------------------------------------- item 50: agent cards
async function item50(i) {
  const ac = await imp('src', 'utils', 'agentCards.js');
  const { AgentCardStack } = loadJsx('src/components/AgentCardStack.jsx');
  const r = rng(i + 50);
  const n = 2 + Math.floor(r() * 6);
  const replies = ['## Done\n\nThe **cart** works.', '- Added [tests](t.js) for `x`', '```js\nx\n```\nShipped the fix.', 'x'.repeat(200), 'Plain answer.\nSecond line'];
  const convs = Array.from({ length: n }, (_, k) => {
    const kind = pick(r, ['ok', 'ok', 'err', 'stop']);
    const last = kind === 'err' ? { role: 'assistant', error: 'quota reached', model: 'gpt-6' } : kind === 'stop' ? { role: 'assistant', content: 'half', interrupted: true } : { role: 'assistant', content: pick(r, replies), model: pick(r, ['claude-sonnet-5-5', 'grok-4.7', '']) };
    return { id: `c${k}`, title: k % 3 ? `Chat <${k}> & "q"` : '', messages: [{ role: 'user', content: 'go' }, last], _kind: kind };
  });
  const ids = convs.map((c) => c.id);
  const prevRun = new Set(ids.filter(() => r() < 0.7));
  const nextRun = new Set([...prevRun].filter(() => r() < 0.3));
  const prevWait = new Set(ids.filter(() => r() < 0.2));
  const nextWait = new Set(ids.filter(() => r() < 0.4));
  const active = r() < 0.5 ? pick(r, ids) : null;
  const now = 1000000 + i * 1000;
  const cards = ac.newCards({ running: prevRun, waiting: prevWait }, { running: nextRun, waiting: nextWait }, convs, active, now);
  for (const k of cards) {
    ok(k.convId !== active, 'no card for the chat on screen');
    const c = convs.find((x) => x.id === k.convId);
    if (k.kind === 'needs-you') ok(nextWait.has(c.id) && !prevWait.has(c.id), 'needs-you only when it starts waiting');
    else {
      ok(prevRun.has(c.id) && !nextRun.has(c.id), 'done/failed only when it stopped running');
      ok(c._kind !== 'stop', 'a chat the user stopped gets no card');
      eq(k.kind, c._kind === 'err' ? 'failed' : 'done', `kind of ${c.id}`);
      if (k.kind === 'done') eq(k.detail, ac.replyPreview(c.messages[1]), 'detail is the reply preview');
      ok(k.detail.length <= 140, 'detail short');
    }
    ok(k.title, 'title never empty');
  }
  const expectDone = [...prevRun].filter((id) => !nextRun.has(id) && id !== active && convs.find((c) => c.id === id)._kind !== 'stop').length;
  eq(cards.filter((k) => k.kind !== 'needs-you').length, expectDone, 'one finish card per finished chat');
  let list = ac.mergeCards([], cards, now, nextWait);
  ok(list.length <= ac.MAX_CARDS, 'at most MAX_CARDS');
  eq(new Set(list.map((k) => k.convId)).size, list.length, 'one card per chat');
  const timed = list.filter((k) => k.kind !== 'needs-you');
  let held = '';
  if (timed.length) { held = pick(r, timed).id; list = ac.holdCard(list, held, now + 10); }
  const later = ac.mergeCards(list, [], now + ac.CARD_TTL_MS + 5, nextWait);
  for (const k of later) ok(k.kind === 'needs-you' || k.id === held, 'only held and waiting cards outlive the TTL');
  if (held) {
    ok(later.some((k) => k.id === held), 'the held card stays');
    const left = ac.holdCard(later, '', now + 50000);
    eq(ac.mergeCards(left, [], now + 50000 + ac.CARD_TTL_MS + 1, nextWait).filter((k) => k.kind !== 'needs-you').length, 0, 'released card expires after a fresh TTL');
  }
  const opened = [];
  const html = render(h(AgentCardStack, { cards: list, onOpen: (k) => opened.push(k), onDismiss: () => {}, onHold: () => {} }));
  if (!list.length) eq(html, '', 'no cards: nothing drawn');
  else {
    eq(count(html, /class="agent-card kind-/g), list.length, 'one card drawn per card');
    for (const k of list) ok(html.includes(ac.CARD_LABEL[k.kind]), 'label shown');
    ok(!/<script|"q"&/.test(html), 'titles escaped');
  }
  return `${n} chats, ${cards.length} new cards (${cards.map((k) => k.kind).join(',') || 'none'}), ${list.length} shown, held ${held ? 'one' : 'none'}, after TTL ${later.length}`;
}

// ---------------------------------------------------------------- item 52: plugin marketplaces
let mk52;
function setup52() {
  if (mk52) return mk52;
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r52-'));
  const home = process.env.AUTOBOT_HOME;
  ok(home && home.includes('akron-test-direct-') && !home.startsWith('/Users/'), 'sealed AUTOBOT_HOME (a temp folder, never the real ~/.autobot)');
  process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
  process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
  process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
  process.env.AUTOBOT_MARKETPLACES_DIR = path.join(home, 'marketplaces');
  const genv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: genv });
  const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
  const skill = (dir, name) => write(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n\nDo ${name}.\n`);
  mk52 = { base, git, write, skill };
  process.on('exit', () => { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {} });
  return mk52;
}
async function item52(i) {
  const { base, git, write, skill } = setup52();
  const m = require(path.join(ROOT, 'electron', 'plugin-marketplaces'));
  const pl = require(path.join(ROOT, 'electron', 'plugins'));
  const r = rng(i + 52);
  const dir = path.join(base, `mp${i}`);
  const np = 1 + Math.floor(r() * 4);
  const cats = ['development', 'productivity', 'security'];
  const plugins = [];
  for (let k = 0; k < np; k++) {
    const name = `r${i}-p${k}`;
    skill(path.join(dir, 'plugins', name), `${name}-s`);
    write(path.join(dir, 'plugins', name, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
    plugins.push({ name, description: `Plugin ${k} ${pick(r, ['lint', 'deploy', 'docs'])}`, category: pick(r, cats), source: `./plugins/${name}` });
  }
  if (r() < 0.5) plugins.push({ name: `r${i}-esc`, description: 'escapes', source: '../../etc' });
  write(path.join(dir, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: `market-${i}`, owner: { name: 'T' }, plugins }));
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'one');
  const before = m.listMarketplaces().length;
  const add = await m.addMarketplace(`file://${dir}`);
  ok(add.ok, add.error);
  eq(m.listMarketplaces().length, before + 1, 'marketplace listed');
  const id = add.marketplace.id;
  const all = m.marketplacePlugins(id);
  eq(all.total, plugins.length, 'all plugins listed');
  ok(all.plugins.every((p) => !p.installed), 'nothing installed by adding (nothing runs before install)');
  const cat = pick(r, cats);
  eq(m.marketplacePlugins(id, { category: cat }).plugins.map((p) => p.name).sort(), plugins.filter((p) => p.category === cat).map((p) => p.name).sort(), 'category filter');
  const target = plugins[Math.floor(r() * np)].name;
  eq(m.marketplacePlugins(id, { query: target }).plugins.map((p) => p.name), [target], 'search by name');
  const inst = await m.installFromMarketplace(id, target);
  ok(inst && inst.ok, inst && inst.error);
  eq(inst.pack.counts.skills, 1, 'one skill');
  const esc = plugins.find((p) => p.name.endsWith('-esc'));
  if (esc) { const e = await m.installFromMarketplace(id, esc.name); ok(!e.ok && /outside the marketplace/.test(e.error), 'escaping source refused'); }
  eq((await m.checkMarketplaceUpdates(id)).updates, [], 'no update yet');
  const bump = r() < 0.6;
  if (bump) {
    skill(path.join(dir, 'plugins', target), `${target}-two`); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'two');
    ok((await m.refreshMarketplace(id)).ok, 'refresh');
    eq((await m.checkMarketplaceUpdates(id)).updates, [target], 'update found after Refresh');
    eq(pl.getState().gitSources[target].packCounts.skills, 1, 'checking installs nothing');
    const u = await m.updateFromMarketplace(id, target);
    ok(u.ok && u.updated, u.error);
    eq(u.pack.counts.skills, 2, 'updated to two skills');
    eq((await m.checkMarketplaceUpdates(id)).updates, [], 'up to date');
  }
  const other = plugins.find((p) => p.name !== target && !p.name.endsWith('-esc'));
  if (other) { const no = await m.updateFromMarketplace(id, other.name); ok(!no.ok && /not installed/.test(no.error), 'only installed plugins update'); }
  const mpDir = m.listMarketplaces().find((x) => x.id === id).dir;
  pl.uninstallGitPlugin(target);
  ok(!pl.getState().gitSources[target], 'plugin removed');
  ok(fs.existsSync(path.join(mpDir, '.claude-plugin', 'marketplace.json')), 'marketplace clone stays');
  ok(m.removeMarketplace(id).ok, 'marketplace removed');
  ok(!fs.existsSync(mpDir), 'clone deleted');
  eq(m.listMarketplaces().length, before, 'back to the list before');
  return `${plugins.length} plugins (${np} installable), installed ${target}${bump ? ', new version found and updated (1→2 skills)' : ', no update'}${esc ? ', escaping source refused' : ''}, removed cleanly`;
}

// ---------------------------------------------------------------- item 54: sidebar view
async function item54(i) {
  const v = await imp('src', 'components', 'sidebar', 'sidebarView.js');
  const r = rng(i + 54);
  const n = 3 + Math.floor(r() * 12);
  const sections = ['Work', 'Home', 'Ops'].filter(() => r() < 0.7);
  const convs = Array.from({ length: n }, (_, k) => ({
    id: `s${k}`, title: pick(r, ['alpha', 'Beta', 'gamma 10', 'gamma 2', '', 'Échec']), ts: Math.floor(r() * 100), updatedAt: Math.floor(r() * 100),
    archived: r() < 0.2, pinned: r() < 0.15, folder: r() < 0.6 ? pick(r, ['Work', 'Home', 'Ops', 'Gone']) : undefined,
    parentId: k > 0 && r() < 0.25 ? `s${Math.floor(r() * k)}` : undefined, cwd: r() < 0.7 ? pick(r, ['/p/shop', '/p/site', '/p/shop-wt']) : undefined,
    messages: [pick(r, [{ role: 'assistant', content: 'ok' }, { role: 'assistant', tools: [{ name: 'Edit' }] }, { role: 'assistant', error: 'x' }, { role: 'user', content: 'hi' }])],
  }));
  const running = new Set(convs.filter(() => r() < 0.2).map((c) => c.id));
  const waiting = new Set(convs.filter(() => r() < 0.1).map((c) => c.id));
  const view = v.normalizeView({ groupBy: pick(r, ['project', 'branch', 'section', 'status', 'none', 'junk']), sortBy: pick(r, ['updated', 'created', 'name', 'manual', 'x']), showArchived: r() < 0.5, showSubchats: r() < 0.6, hiddenStatus: ['done', 'review', 'blocked', 'bogus'].filter(() => r() < 0.3) });
  const mem = new Map(); const store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, x) => mem.set(k, x) };
  v.saveView(view, store); eq(v.loadView(store), view, 'view remembered');
  ok(!view.hiddenStatus.includes('bogus'), 'unknown status dropped');
  const ctx = { running, waiting };
  const vis = v.visibleConvs(convs, view, ctx);
  for (const c of convs) {
    const shown = vis.includes(c);
    const should = !(c.archived && !view.showArchived) && !(!view.showSubchats && c.parentId && convs.some((x) => x.id === c.parentId)) && !view.hiddenStatus.includes(v.statusOf(c, ctx));
    eq(shown, should, `visibility of ${c.id}`);
  }
  const sorted = v.sortConvs(vis, view.sortBy);
  const firstUnpinned = sorted.findIndex((c) => !c.pinned);
  ok(firstUnpinned === -1 || sorted.slice(firstUnpinned).every((c) => !c.pinned), 'pinned first');
  const wsMap = { '/p/shop': { repo: '/p/shop', name: 'shop', branch: 'main' }, '/p/shop-wt': { repo: '/p/shop', name: 'shop', branch: 'feat/x' } };
  if (view.groupBy !== 'project') {
    const groups = v.groupFlat(vis, view, { sections, running, waiting, wsMap });
    eq(groups.reduce((s, g) => s + g.convs.length, 0), vis.length, 'every visible chat in exactly one group');
    eq(new Set(groups.flatMap((g) => g.convs.map((c) => c.id))).size, vis.length, 'no chat twice');
    if (view.groupBy === 'section') eq(groups.filter((g) => g.section).map((g) => g.section), sections, 'sections in your order');
    if (view.groupBy === 'branch') ok(groups.every((g) => g.convs.every((c) => v.branchOf(c, wsMap).key === g.key)), 'branch groups');
  }
  const target = pick(r, convs);
  const nt = v.nestTargets(convs, target.id, '');
  ok(!nt.some((c) => c.id === target.id), 'never under itself');
  const desc = new Set([target.id]); let grew = true;
  while (grew) { grew = false; for (const c of convs) if (c.parentId && desc.has(c.parentId) && !desc.has(c.id)) { desc.add(c.id); grew = true; } }
  ok(!nt.some((c) => desc.has(c.id) || c.archived), 'never under its own sub-chat or an archived chat');
  if (sections.length > 1) { const s = pick(r, sections); const moved = v.moveSection(sections, s, pick(r, [-1, 1])); eq([...moved].sort(), [...sections].sort(), 'section move keeps the set'); }
  const folds = { 'folder:Work': true, x: false }; v.saveFolded(folds, store); eq(v.loadFolded(store), { 'folder:Work': true }, 'folds remembered');
  eq(v.MENU_KEYS.p, 'pin', 'P pins');
  return `${n} chats, view ${view.groupBy}/${view.sortBy} archived=${view.showArchived} sub=${view.showSubchats} hide=[${view.hiddenStatus}], ${vis.length} shown, ${nt.length} nest targets for ${target.id}`;
}

// ---------------------------------------------------------------- item 59: message queue
async function item59(i) {
  const q = loadJsx('src/components/MessageQueueTray.jsx');
  const r = rng(i + 59);
  const convIds = ['A', 'B', 'C'].slice(0, 1 + Math.floor(r() * 3));
  const texts = ['Rename the button.', 'Then make it blue.', 'Add a test.', 'Rename the button.', 'What port?'];
  let queue = Array.from({ length: 2 + Math.floor(r() * 7) }, (_, k) => ({ id: `q${k}`, convId: pick(r, convIds), text: pick(r, texts), atts: r() < 0.15 ? [{ name: 'a.png' }] : [], paused: r() < 0.15 }));
  // Reorder by drag and by the step arrows: the queue keeps the same items.
  if (queue.length > 1) {
    const a = pick(r, queue).id; const b = pick(r, queue).id;
    const moved = q.moveQueueItem(queue, a, b);
    eq(moved.map((x) => x.id).sort(), queue.map((x) => x.id).sort(), 'drag keeps every item');
    const st = q.stepQueueItemWithinConv(moved, a, pick(r, [-1, 1]));
    for (const c of convIds) eq(st.filter((x) => x.convId !== c).length, moved.filter((x) => x.convId !== c).length, 'step stays inside the chat');
    queue = st;
  }
  const html = render(h(q.default, { items: queue, streaming: true }));
  for (const it of queue) ok(html.includes(it.text.replace(/&/g, '&amp;')), 'tray shows every queued text');
  const pausedConv = r() < 0.3 ? { [pick(r, convIds)]: true } : {};
  // Drain like App does: one turn per chat at a time; a turn ends, the next queued message for a free chat starts.
  const busy = new Set(convIds.filter(() => r() < 0.4));
  const sent = [];
  let guard = 0;
  while (guard++ < 50) {
    const { next, rest } = q.pickNextRunnableQueued(queue, pausedConv, busy);
    if (!next) { if (busy.size) { busy.delete([...busy][0]); continue; } break; }
    ok(!next.paused && !pausedConv[next.convId] && !busy.has(next.convId), 'never picks a paused item, a paused chat or a busy chat');
    const sameBefore = queue.filter((x) => x.convId === next.convId && !x.paused);
    eq(sameBefore[0].id, next.id, 'oldest message of that chat first');
    const dups = queue.filter((x) => x !== next && x.convId === next.convId && x.text === next.text && !x.paused && !(x.atts || []).length && !(next.atts || []).length).length;
    eq(rest.length, queue.length - 1 - dups, 'exact repeats folded into one');
    sent.push(next); queue = rest; busy.add(next.convId);
  }
  ok(queue.every((x) => x.paused || pausedConv[x.convId]), 'only paused items stay queued');
  eq(q.filterQueueForConv(queue, convIds[0]).every((x) => x.convId === convIds[0]), true, 'per-chat view');
  eq(q.filterQueueForConv(queue, ''), [], 'no chat: nothing');
  return `${convIds.length} chats, ${sent.length} sent as their own turns (${sent.map((x) => x.convId + ':' + x.id).join(' ')}), ${queue.length} held (paused)`;
}

// ---------------------------------------------------------------- item 61: free router offline
let fr61;
async function setup61() {
  if (fr61) return fr61;
  process.env.HELIO_BACKOFF_MS = '20';
  const mock = await imp('scripts', 'dev', 'mock-llm.mjs');
  const check = await imp('scripts', 'dev', 'free-llm-check.mjs');
  const mockSrv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: () => {} });
  await new Promise((res) => mockSrv.listen(0, '127.0.0.1', res));
  let limitHits = 0;
  const limitSrv = http.createServer((req, res) => { limitHits += 1; req.resume(); res.writeHead(429, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'Rate limit reached for requests per day.' } })); });
  await new Promise((res) => limitSrv.listen(0, '127.0.0.1', res));
  const mockBase = `http://127.0.0.1:${mockSrv.address().port}/v1`;
  const limitBase = `http://127.0.0.1:${limitSrv.address().port}/v1`;
  const off = { enabled: false };
  const router = await require(path.join(ROOT, 'electron', 'freellm')).start({ port: 0, config: { host: '127.0.0.1', port: 0, token: 'rounds-token', timeoutMs: 20000, order: ['groq', 'gemini', 'nvidia'], providers: { groq: { apiKey: 'k', baseURL: limitBase, defaultModel: 'limited-a' }, gemini: { apiKey: 'k', baseURL: mockBase, defaultModel: 'mock-frontier' }, nvidia: { apiKey: 'k', baseURL: limitBase, defaultModel: 'limited-b' }, cloudflare: off, cohere: off, kilo: off, openrouter: off } } });
  ok(!/:(3001|31415|8766|8767)\//.test(router.url), 'never a reserved port');
  fr61 = { check, router, hits: () => limitHits, stop: async () => { await router.stop(); mockSrv.close(); limitSrv.close(); } };
  return fr61;
}
async function item61(i) {
  const { check, router, hits } = await setup61();
  const r = rng(i + 61);
  const alias = pick(r, ['auto', 'fast', 'smart']);
  const stream = r() < 0.5;
  const prompt = pick(r, ['What is a linked list?', 'Say hi in French.', 'Explain HTTP 429 in one line.', 'Name a sorting algorithm.']);
  if (i % 5 === 0) {
    // A coding turn of Akron's own agent loop on a free model, in a scratch folder.
    require(path.join(ROOT, 'electron', 'provider-gate')).reset?.();
    const llm = require(path.join(ROOT, 'electron', 'llm'));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r61-'));
    const events = [];
    const out = await llm.runAgent({ provider: { baseURL: router.url, model: alias, apiKey: 'rounds-token', supportsTools: true }, messages: [{ role: 'user', content: 'Please write a file for me' }], cwd, permissions: 'auto', permissionMode: 'auto', emit: (e) => events.push(e) });
    eq(fs.readFileSync(path.join(cwd, 'mock-llm-main.txt'), 'utf8'), 'written by the mock model server\n', 'file written');
    const last = [...out].reverse().find((m) => m && m.role === 'assistant' && String(m.content || '').trim());
    ok(last && /The Write step finished/.test(last.content), 'answer after the tool');
    const done = events.find((e) => e.type === 'done');
    const hist = require(path.join(ROOT, 'electron', 'usage-history')).fromUsage(done.usage, alias);
    eq(hist.cost, 0, 'free: cost 0');
    fs.rmSync(cwd, { recursive: true, force: true });
    return `coding turn on Free ${alias}: file written in a scratch folder, answer after the Write step, ${done.usage.calls} calls, cost $0`;
  }
  if (i % 5 === 4) {
    const bad = await check.askOnce({ base: router.url, token: 'wrong', alias, stream });
    ok(!bad.ok && /^HTTP 401/.test(bad.error), 'wrong token refused');
    const lim = await check.askOnce({ base: router.url, token: 'rounds-token', alias: 'groq/limited-a', stream });
    ok(!lim.ok && /^HTTP 429/.test(lim.error), 'a pinned provider at its limit: clear error, nothing invented');
    return `wrong router token → HTTP 401; pinned provider at its limit (${stream ? 'stream' : 'json'}) → HTTP 429, no answer invented`;
  }
  const before = hits();
  const row = await check.askOnce({ base: router.url, token: 'rounds-token', alias, stream, prompt });
  ok(row.ok, row.error);
  eq(row.provider, 'gemini', 'answered by the provider with credit');
  eq(row.skipped, 1, 'the provider at its limit skipped');
  eq(row.restarts, 0, 'never restarted');
  eq(row.cost, 0, 'cost 0');
  ok(row.answer && row.answer.length > 2, 'an answer');
  eq(hits() - before, 1, 'the limited provider tried once');
  return `Free ${alias} ${stream ? 'streamed' : 'json'} "${prompt}": answered by gemini/mock-frontier after 1 provider at its limit, 0 restarts, cost $0`;
}

// ---------------------------------------------------------------- item 62: default agent
async function item62(i) {
  const fr = await imp('src', 'components', 'firstrun', 'firstRun.js');
  const r = rng(i + 62);
  const agent = pick(r, fr.AGENTS);
  const providers = fr.AGENTS.filter((a) => !a.kind).map((a) => ({ id: a.id, active: r() < 0.6 ? `me${i}@example.com` : '', transport: 'cli', models: [] }));
  const cur = { model: 'deepseek-v4', baseURL: 'https://api.deepseek.com/v1', temperature: 0.3, routingMode: pick(r, ['direct', 'auto']) };
  const freeDefault = { baseURL: pick(r, ['http://localhost:3001/v1', 'http://127.0.0.1:3001/v1']), apiKey: '', model: pick(r, ['auto', 'fast', 'smart']), routingMode: 'direct' };
  const p = fr.providerForAgent(agent.id, { providers, current: cur, freeDefault });
  ok(p, 'a provider for every tile');
  eq(fr.currentAgentId(p), agent.id, `the tile picked is the tile shown (${agent.id})`);
  const choice = fr.defaultChoiceFor(p);
  eq(choice.defaultAgent, agent.id, 'Make default saves the tile');
  ok(fr.isDefaultChoice(p, choice), 'the model menu shows Default for it');
  const label = fr.defaultLabel(choice);
  ok(label && label.startsWith(agent.label), `label "${label}" names the agent`);
  ok(fr.skipMessage(p).includes(`New chats will use ${label}.`), 'skipping names what will be used');
  eq(fr.newChatStartsFrom(choice), 'default', 'new chats start with the default');
  eq(fr.newChatStartsFrom({ ...choice, newChatModel: 'last' }), 'last', 'Settings can keep the last chat\'s model');
  eq(fr.newChatStartsFrom({}), 'last', 'nothing chosen: as before');
  const other = fr.providerForAgent(pick(r, fr.AGENTS.filter((a) => a.id !== agent.id)).id, { providers, current: cur, freeDefault });
  ok(!fr.isDefaultChoice(other, choice), 'another agent is not the default');
  const st = { version: pick(r, [0, 1]), done: r() < 0.5, skipped: r() < 0.3, step: pick(r, [0, 2, 9, -1, 'x']) };
  const n = fr.normalizeFirstRun(st);
  ok(n.step >= 0 && n.step < fr.STEPS.length, 'step clamped');
  const shouldOpen = fr.shouldOpenFirstRun({ state: st, isTestEnv: false, webdriver: false, search: r() < 0.2 ? '?nosetup' : '' });
  if ((n.done || n.skipped) && n.version >= fr.FIRST_RUN_VERSION) ok(!shouldOpen, 'finished or skipped: never again on its own');
  ok(!fr.shouldOpenFirstRun({ state: {}, isTestEnv: true }), 'never under tests');
  return `tile ${agent.id} (${providers.find((x) => x.id === agent.id)?.active ? 'signed in' : agent.kind || 'not signed in'}) → saved ${JSON.stringify(choice)}, label "${label}", setup state ${JSON.stringify(st)} opens=${shouldOpen}`;
}

// ---------------------------------------------------------------- item 63: agent terminal
let bin63;
async function item63(i) {
  const ts = await imp('src', 'utils', 'agentTermSession.js');
  const r = rng(i + 63);
  if (!bin63) {
    bin63 = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r63 bin '));
    fs.writeFileSync(path.join(bin63, 'fakecli'), `#!/usr/bin/env node\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`, { mode: 0o755 });
    process.on('exit', () => { try { fs.rmSync(bin63, { recursive: true, force: true }); } catch (_) {} });
  }
  const agentId = pick(r, ['claude', 'chatgpt', 'opencode', 'cursor', 'antigravity', 'copilot', 'grok', 'kimi']);
  const prompt = pick(r, ["add Bob's page", 'fix $HOME and `whoami`', '-v please', '--help me', 'two\nlines', "it's \"quoted\" ; rm -rf ~", '   ', 'Please could you add a cart page with tests for checkout, please?']);
  const resumeId = pick(r, ['', '', 'abcd-1234', '7f1c2a9e-1111-4b2c-9d3e-abcdefabcdef', 'x; rm -rf ~', 'thr_0199abcd']);
  const binPath = path.join(bin63, 'fakecli');
  // The terminal quotes the binary first (AgentTerminal.jsx agentCommand); the folder here has a space on purpose.
  const { command, paste } = ts.startCommand({ bin: ts.shellQuote(binPath), agentId, resumeId, prompt });
  ok(command, 'a start line');
  const argv = JSON.parse(execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' }));
  const resume = ts.resumeArgs(agentId, resumeId);
  const delivery = resume.length ? { mode: 'paste', args: [] } : ts.promptDelivery(agentId, prompt);
  eq(argv, [...resume, ...(delivery.mode === 'argv' ? delivery.args : [])], 'the CLI gets exactly the resume words and the task, nothing run by the shell');
  if (/rm -rf/.test(resumeId)) eq(resume, [], 'a bad id is never typed');
  if (delivery.mode === 'paste' && prompt.trim()) eq(paste, prompt.trim() === prompt ? prompt : paste, 'pasted instead');
  const seq = ts.pasteSequence(`${paste}\x1b[201~evil`);
  ok(seq.startsWith('\x1b[200~') && seq.endsWith('\x1b[201~') && count(seq, /\x1b/g) === 2, 'a paste cannot end early');
  const title = ts.promptTitle(prompt);
  ok(title.length <= 40 && !title.includes('\n'), 'tab title ≤ 40, one line');
  ok(!/^(please|could you)\b/i.test(title), 'filler removed');
  // Status from the CLI's own screen.
  const s = ts.createTermStatus({ quietMs: 100 });
  const notes = [];
  let prev = s.state;
  const step = (fn) => { const next = fn(); const n = ts.statusNotice(prev, next, 'Claude Code'); if (n) notes.push(n.kind); prev = next; return next; };
  step(() => s.feed('\x1b]133;C\x07'));
  eq(step(() => s.feed('\x1b[2m✻ Thinking… (esc to interrupt)\x1b[0m', 1000)), 'working', 'working');
  const needs = r() < 0.5;
  if (needs) eq(step(() => s.feed('Do you want to make this edit to cart.js?', 1100)), 'needs-you', 'needs you');
  step(() => s.feed('Working (3s · esc to interrupt)', 1200));
  eq(step(() => s.tick(1250)), 'working', 'still working before quiet');
  eq(step(() => s.tick(1400)), 'done', 'done after quiet');
  const code = pick(r, [0, 0, 1, 130]);
  eq(step(() => s.feed(`\x1b]133;D;${code}\x07`)), code ? 'failed' : 'exited', 'exit code read from the shell mark');
  ok(notes.includes('agent'), 'a done notice');
  if (needs) ok(notes.includes('permissions'), 'a needs-you notice');
  if (code) ok(notes.includes('errors'), 'a failed notice');
  return `${agentId}, prompt ${JSON.stringify(prompt).slice(0, 40)}, resume ${resumeId ? JSON.stringify(resumeId) : 'none'} → argv ${JSON.stringify(argv).slice(0, 70)}${paste ? ' + paste' : ''}; title "${title}"; status starting→working${needs ? '→needs-you→working' : ''}→done→${code ? 'failed' : 'exited'} (${notes.join(',')})`;
}

const ITEMS = { 50: item50, 52: item52, 54: item54, 59: item59, 61: item61, 62: item62, 63: item63 };

(async () => {
  const id = process.argv[2];
  const n = Number(process.argv[3] || 5); // owner 18:31: 5 rounds per item, all must pass
  const fn = ITEMS[id];
  if (!fn) { console.error('items:', Object.keys(ITEMS).join(', ')); process.exit(2); }
  const rows = [];
  let fails = 0;
  for (let i = 1; i <= n; i++) {
    const t0 = clock();
    let line;
    try { line = `PASS: ${await fn(i)}`; } catch (e) { fails += 1; line = `FAIL: ${String((e && e.message) || e).split('\n')[0]}`; }
    const t1 = clock();
    rows.push(`| ${i} | ${t0}–${t1} | ${line.replace(/\|/g, '\\|').replace(/\n/g, ' ')} |`);
    console.log(`${id} r${i} ${t0} ${line}`);
  }
  if (fr61) await fr61.stop();
  if (process.argv[4]) fs.writeFileSync(process.argv[4], rows.join('\n') + '\n');
  console.log(`item ${id}: ${n - fails} of ${n} PASS`);
  process.exit(fails ? 1 : 0);
})();
