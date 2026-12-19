require('./helpers/seal-home');
// Perf budgets (11 Dec): the first chat waited 13–27 s on MCP start-up, mostly REA, before the model
// was called. A turn that doesn't want REA must not wait for it (nor start it: memory, same day); servers start in parallel; a turn
// waits at most budgetMs and a slow server's tools join the next turn.
const test = require('node:test');
const assert = require('node:assert');
const { createAutoConnect } = require('../electron/mcp-autoconnect');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fakeMcp(delays) {
  const servers = new Map(); let n = 0; const started = [];
  return { servers, started, async connect(cfg) {
    started.push({ name: cfg.name, at: Date.now() });
    await sleep(delays[cfg.name] || 0);
    if (delays[cfg.name] === -1) throw new Error('broken');
    const id = 's' + (++n); servers.set(id, { name: cfg.name, type: cfg.transport, rawConfig: cfg, command: cfg.command, args: cfg.args });
    return { serverId: id, tools: [{ name: 'ping' }] };
  } };
}
function setup({ reaMs = 0, servers = {}, delays = {} } = {}) {
  const mcp = fakeMcp(delays);
  let reaCalls = 0;
  const rea = { isReaServerConfig: () => false, async ensureConnected(m) { reaCalls++; await sleep(reaMs); m.servers.set('rea', { name: 'rea' }); } };
  const ac = createAutoConnect({
    mcp, rea, store: { getFeatures: () => ({}) }, app: { getPath: () => '/tmp' },
    netPolicy: { allowed: () => true },
    claudeconfig: { loadMcpServers: () => ({ servers }) },
    paradevClient: { ensureParadevMcpConnected: async () => {} },
    connectorRuntime: { reconnectInstalled: async () => {} },
  });
  return { ac, mcp, reaCalls: () => reaCalls };
}

test('a turn that does not want REA neither waits for it nor starts it (memory: 200-500 MB of child processes)', async () => {
  const { ac, mcp, reaCalls } = setup({ reaMs: 400 });
  const t0 = Date.now();
  await ac.autoConnectMcp('/p', { wantRea: false, budgetMs: 8000 });
  assert.ok(Date.now() - t0 < 150, 'returned without waiting for REA: ' + (Date.now() - t0) + ' ms');
  assert.strictEqual(reaCalls(), 0, 'REA not started for a turn that does not ask for it');
  assert.ok(!mcp.servers.has('rea'));
  await ac.autoConnectMcp('/p', { wantRea: true, budgetMs: 100 });
  assert.strictEqual(reaCalls(), 1, 'the first turn that asks for REA starts it');
  assert.ok(mcp.servers.has('rea'), 'and waits past the turn budget for a cold REA, so its tools join this turn');
  await ac.autoConnectMcp('/p', { wantRea: true });
  assert.strictEqual(reaCalls(), 1, 'not started twice');
});

test('a cold REA waits at most reaBudgetMs; the other servers keep the turn budget', async () => {
  const { ac, mcp } = setup({ reaMs: 600, servers: { slow: { command: 's' } }, delays: { slow: 900 } });
  const t0 = Date.now();
  await ac.autoConnectMcp('/p', { wantRea: true, budgetMs: 100, reaBudgetMs: 250 });
  const took = Date.now() - t0;
  assert.ok(took >= 230 && took < 500, 'waited for REA up to its own budget: ' + took + ' ms');
  assert.ok(!mcp.servers.has('rea'), 'still starting');
  await sleep(450);
  assert.ok(mcp.servers.has('rea'), 'REA keeps starting and joins the next turn');
});

test('a project REA entry is not started on its own while REA is not wanted', async () => {
  const mcp = fakeMcp({}); let reaCalls = 0;
  const ac = createAutoConnect({
    mcp, rea: { isReaServerConfig: (n) => n === 'rea-project', async ensureConnected(m) { reaCalls++; m.servers.set('rea', { name: 'rea' }); } },
    store: { getFeatures: () => ({}) }, app: { getPath: () => '/tmp' }, netPolicy: { allowed: () => true },
    claudeconfig: { loadMcpServers: () => ({ servers: { 'rea-project': { command: 'rea' }, other: { command: 'o' } } }) },
    paradevClient: { ensureParadevMcpConnected: async () => {} }, connectorRuntime: { reconnectInstalled: async () => {} },
  });
  await ac.autoConnectMcp('/p', { wantRea: false });
  assert.deepStrictEqual(mcp.started.map((s) => s.name), ['other']);
  assert.strictEqual(reaCalls, 0);
  await ac.autoConnectMcp('/p', { wantRea: true });
  assert.strictEqual(reaCalls, 1);
  assert.deepStrictEqual(mcp.started.map((s) => s.name), ['other'], 'mapped to the built-in REA, not started twice');
});

test('a turn that wants REA waits for it (old behaviour by default too)', async () => {
  const { ac, mcp } = setup({ reaMs: 200 });
  await ac.autoConnectMcp('/p');
  assert.ok(mcp.servers.has('rea'));
});

test('project servers start in parallel, and a broken one is tried once only', async () => {
  const servers = { a: { command: 'a' }, b: { command: 'b' }, c: { command: 'c' }, bad: { command: 'x' }, off: { command: 'o', disabled: true } };
  const { ac, mcp } = setup({ servers, delays: { a: 200, b: 200, c: 200, bad: -1 } });
  const t0 = Date.now();
  await ac.autoConnectMcp('/p', { wantRea: false });
  const took = Date.now() - t0;
  assert.ok(took < 450, 'parallel, not 600 ms in a row: ' + took + ' ms');
  assert.deepStrictEqual([...mcp.servers.values()].map((e) => e.name).filter((x) => x !== 'rea').sort(), ['a', 'b', 'c']);
  const before = mcp.started.length;
  await ac.autoConnectMcp('/p', { wantRea: false });
  assert.strictEqual(mcp.started.length, before, 'connected and broken servers are not started again');
});

test('the wait is capped; a slow server keeps starting and is not started twice', async () => {
  const { ac, mcp } = setup({ servers: { slow: { command: 's' } }, delays: { slow: 500 } });
  const t0 = Date.now();
  await ac.autoConnectMcp('/p', { wantRea: false, budgetMs: 100 });
  assert.ok(Date.now() - t0 < 300, 'gave up waiting at the budget');
  await ac.autoConnectMcp('/p', { wantRea: false, budgetMs: 100 });
  assert.strictEqual(mcp.started.filter((s) => s.name === 'slow').length, 1, 'the pending connect is reused');
  await sleep(500);
  assert.ok([...mcp.servers.values()].some((e) => e.name === 'slow'), 'its tools are there for the next turn');
});

test('the Network & Privacy switch still stops every connection', async () => {
  const mcp = fakeMcp({}); let reaCalls = 0;
  const ac = createAutoConnect({ mcp, rea: { ensureConnected: async () => { reaCalls++; } }, store: { getFeatures: () => ({}) }, netPolicy: { allowed: () => false }, claudeconfig: { loadMcpServers: () => ({ servers: { a: { command: 'a' } } }) } });
  await ac.autoConnectMcp('/p');
  assert.strictEqual(reaCalls, 0); assert.strictEqual(mcp.started.length, 0);
});
