'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 13e: CLI agents (Claude Code and others) reach Akron's native code index as
// codebase_search through the bridge, and bridge tools run in the folder of the
// Akron chat that drives the CLI, not in the app's start folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const bridge = require('../electron/tool-bridge');

test('codebase_search is offered in its own group, only when asked for', () => {
  assert.equal(bridge.ALLOW('codebase_search'), true);
  // The tool is defined as CodebaseSearch; the bridge must list that real definition.
  const listed = bridge.bridgeTools(require('../electron/tools').toolDefinitions, ['code']).map((t) => t.name);
  // ShadowCheck (typecheck / lint / syntax) shares the code group since the bridge set is generated.
  assert.deepEqual([...listed].sort(), ['CodebaseSearch', 'ShadowCheck']);
  assert.equal(bridge.promptWantsBridge('use CodebaseSearch to find the cart code'), true);
  assert.deepEqual(bridge.groupsOf('codebase_search'), ['code']);
  assert.equal(bridge.needsApproval('codebase_search'), false, 'read-only');
  assert.equal(bridge.promptWantsBridge('In ~/shop, call the codebase_search tool with "order status"'), true);
  assert.deepEqual(bridge.bridgeGroupsFor('search the codebase for where orders are paid'), ['code']);
  assert.equal(bridge.promptWantsBridge('fix the typo in README.md'), false);
});

test("a bridge call runs in the driving chat's folder", async () => {
  const seen = [];
  const deps = { cwd: '/app/start', toolDefinitions: [], runTool: async (name, args, ctx) => { seen.push(ctx.cwd); return 'ok'; } };
  const unbind = bridge.bindApprover('turn-1', async () => true, '/Users/x/shop');
  try {
    await bridge.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'codebase_search', arguments: { query: 'order status' } } }, deps);
    await bridge.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'codebase_search', arguments: { query: 'x', cwd: '/explicit' } } }, deps);
  } finally { unbind(); }
  await bridge.handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'codebase_search', arguments: { query: 'x' } } }, deps);
  assert.deepEqual(seen, ['/Users/x/shop', '/explicit', '/app/start']);
});
