require('./helpers/seal-home');
// Hunt 43: a crashed stdio MCP server is reconnected (with a restart cap), a tool's isError reaches the agent,
// and a project .mcp.json stdio server starts in the project folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MCPClient } = require('../electron/mcp');
const { createAutoConnect } = require('../electron/mcp-autoconnect');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await sleep(30); } return false; };

// A tiny stdio MCP server: replies to initialize/tools/list/tools/call; `crash` tool exits, `bad` returns isError, `cwd` returns process.cwd().
const SERVER = `
let b='';process.stdin.on('data',d=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const l=b.slice(0,i);b=b.slice(i+1);if(!l.trim())continue;const m=JSON.parse(l);
if(m.id==null)continue;const r=(x)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:x})+'\\n');
if(m.method==='initialize')r({protocolVersion:'2025-03-26',capabilities:{},serverInfo:{name:'t',version:'1'}});
else if(m.method==='tools/list')r({tools:[{name:'ok'},{name:'bad'},{name:'crash'},{name:'cwd'}]});
else if(m.method==='tools/call'){const n=m.params.name;if(n==='crash')process.exit(3);
if(n==='bad')r({isError:true,content:[{type:'text',text:'boom happened'}]});
else if(n==='cwd')r({content:[{type:'text',text:process.cwd()}]});else r({content:[{type:'text',text:'fine'}]});}
else r({});}});`;
function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h43-'))); }
function writeServer(dir) { const f = path.join(dir, 'server.js'); fs.writeFileSync(f, SERVER); return f; }

test('callTool: a result with isError:true is returned as { content, isError:true }; success stays a plain string', async () => {
  const dir = tmp(); const f = writeServer(dir);
  const mcp = new MCPClient();
  try {
    const { serverId } = await mcp.connect({ name: 'h43a', command: process.execPath, args: [f] });
    assert.strictEqual(await mcp.callTool(serverId, 'ok', {}), 'fine');
    const bad = await mcp.callTool(serverId, 'bad', {});
    assert.deepStrictEqual(bad, { content: 'boom happened', isError: true });
  } finally { mcp.disconnectAll(); }
});

test('a crashed stdio server leaves mcp.servers; an intentional disconnect does not double-handle', async () => {
  const dir = tmp(); const f = writeServer(dir);
  const mcp = new MCPClient();
  try {
    const { serverId } = await mcp.connect({ name: 'h43b', command: process.execPath, args: [f] });
    await assert.rejects(mcp.callTool(serverId, 'crash', {}), /exited/);
    assert.ok(await until(() => !mcp.servers.has(serverId)), 'dead entry removed');
    // reconnect under the same id is a fresh entry that survives the old process's late exit handler
    const again = await mcp.connect({ name: 'h43b', command: process.execPath, args: [f] });
    assert.strictEqual(again.serverId, serverId);
    assert.strictEqual(await mcp.callTool(serverId, 'ok', {}), 'fine');
  } finally { mcp.disconnectAll(); }
});

function acFor(mcp, servers, projectServers = []) {
  return createAutoConnect({
    mcp, rea: { isReaServerConfig: () => false, ensureConnected: async () => {} }, store: { getFeatures: () => ({}) }, app: { getPath: () => '/tmp' },
    netPolicy: { allowed: () => true },
    claudeconfig: { loadMcpServers: () => ({ servers, projectServers }) },
    projectTrust: { isMcpApproved: () => true },
    paradevClient: { ensureParadevMcpConnected: async () => {} },
    connectorRuntime: { reconnectInstalled: async () => {} },
  });
}

test('auto-connect reconnects a server that crashed, but not more than 3 times in 5 minutes', async () => {
  const dir = tmp(); const f = writeServer(dir);
  const mcp = new MCPClient();
  const ac = acFor(mcp, { crashy: { command: process.execPath, args: [f] } });
  const crash = async () => {
    const sid = [...mcp.servers.keys()][0];
    await mcp.callTool(sid, 'crash', {}).catch(() => {});
    assert.ok(await until(() => mcp.servers.size === 0));
  };
  try {
    await ac.autoConnectMcp(dir, { wantRea: false });
    assert.strictEqual(mcp.servers.size, 1);
    for (let i = 0; i < 3; i++) { // three restarts allowed
      await crash();
      await ac.autoConnectMcp(dir, { wantRea: false });
      assert.strictEqual(mcp.servers.size, 1, 'restart #' + (i + 1));
    }
    await crash();
    await ac.autoConnectMcp(dir, { wantRea: false });
    assert.strictEqual(mcp.servers.size, 0, 'the 4th restart within 5 minutes is refused');
  } finally { mcp.disconnectAll(); }
});

test('a stale exited entry is not matched as a duplicate', async () => {
  const dir = tmp(); const f = writeServer(dir);
  const mcp = new MCPClient();
  mcp.servers.set('old', { name: 'x', type: 'stdio', exited: true, rawConfig: { command: process.execPath, args: [f] } });
  const ac = acFor(mcp, { x: { command: process.execPath, args: [f] } });
  try {
    await ac.autoConnectMcp(dir, { wantRea: false });
    const live = [...mcp.servers.entries()].filter(([, e]) => !e.exited);
    assert.strictEqual(live.length, 1, 'a live server was started next to the dead entry');
  } finally { mcp.disconnectAll(); }
});

test('project .mcp.json stdio servers start in the project folder; explicit cwd is relative to it', async () => {
  const dir = tmp(); writeServer(dir); fs.mkdirSync(path.join(dir, 'sub'));
  const mcp = new MCPClient();
  const ac = acFor(mcp, {
    proj: { command: process.execPath, args: ['./server.js'] },
    subd: { command: process.execPath, args: ['../server.js'], cwd: 'sub' },
  }, ['proj', 'subd']);
  try {
    await ac.autoConnectMcp(dir, { wantRea: false });
    const byName = {};
    for (const [sid, e] of mcp.servers) byName[e.name] = sid;
    assert.strictEqual(await mcp.callTool(byName.proj, 'cwd', {}), dir);
    assert.strictEqual(await mcp.callTool(byName.subd, 'cwd', {}), path.join(dir, 'sub'));
  } finally { mcp.disconnectAll(); }
});
