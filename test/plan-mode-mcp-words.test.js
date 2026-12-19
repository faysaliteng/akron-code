require('./helpers/seal-home');
// 1.8.0 privacy test round (docs/test-rounds/privacy-org-1.8.0.md): plan mode let changing connector tools
// through because "read-only" was a substring test: "get" inside widget/budget/target and "list" inside
// playlist made mcp__x__update_widget, mcp__x__update_budget, mcp__x__add_to_playlist pass, and the run
// loop's own plan gate (agent-loop.js) had no list of changing verbs at all. Now both use
// permissions.isReadOnlyMcpTool: a reading verb as a word, and no changing verb.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const P = require('../electron/permissions');

const plan = { cwd: '/tmp/proj', mode: 'plan' };
const allowAll = { allow: ['mcp__*', 'Bash', 'Write'], deny: [], ask: [], customRules: [{ pattern: 'mcp__*', mode: 'auto' }] };

test('changing connector tools are denied in plan mode even with allow rules', () => {
  for (const t of [
    'mcp__jira__update_widget', 'mcp__finance__update_budget', 'mcp__spotify__add_to_playlist', 'mcp__x__set_target',
    'mcp__mail__send_email_list', 'mcp__x__search_and_replace', 'mcp__x__updateList', 'mcp__x__updatelist',
    'mcp__github__create_issue', 'mcp__github__merge_pull_request', 'mcp__slack__post_message',
  ]) {
    assert.strictEqual(P.isReadOnlyMcpTool(t), false, t);
    assert.strictEqual(P.decide(allowAll, t, {}, plan).decision, 'deny', t);
  }
});

test('reading connector tools still pass in plan mode', () => {
  for (const t of [
    'mcp__github__get_file_contents', 'mcp__github__list_issues', 'mcp__x__listIssues', 'mcp__x__getFile',
    'mcp__x__getfile', 'mcp__x__settings_get', 'mcp__x__get_target', 'mcp__terminal__read_terminal',
    'mcp__plugin_small-business_shopify__graphql_query', 'mcp__docs__search_library',
  ]) {
    assert.strictEqual(P.isReadOnlyMcpTool(t), true, t);
    assert.strictEqual(P.decide({ allow: [], deny: [], ask: [] }, t, {}, plan).decision, 'allow', t);
  }
  assert.strictEqual(P.isReadOnlyMcpTool('Read'), false, 'not a connector tool');
});

test('the run loop plan gate uses the same check (no substring regex left)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /require\('\.\/permissions'\)\.isReadOnlyMcpTool\(name\)/);
  assert.doesNotMatch(src, /\(read\|list\|get\|search\|fetch\|query\|describe\)/);
});
