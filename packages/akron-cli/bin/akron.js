#!/usr/bin/env node
'use strict';
// akron — the free Akron command line: the SaaS twin and its MCP server.
//
//   akron twin [--port 8790]                 run the twin in this terminal
//   akron mcp serve                          the twin as MCP tools over stdio
//   akron mcp install <tool...|all> [--dry-run] [--npx]
//   akron mcp uninstall <tool...|all>
//   tools: claude-code, codex, antigravity, cursor, windsurf
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const positional = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--port', '--home'].includes(args[i - 1])));

async function main() {
  const [cmd, sub, ...rest] = positional;
  if (cmd === 'twin') {
    const { createTwin } = require('../src/twin');
    const twin = createTwin({ port: Number(opt('--port')) || 8790 });
    const base = await twin.start();
    console.log(`Akron SaaS twin on ${base}\n  OpenID: ${base}/.well-known/openid-configuration  client ${twin.secrets.oidcClientId} / ${twin.secrets.oidcClientSecret}\n  Stripe webhook secret: ${twin.secrets.stripeWebhook}\n  Outbox: ${base}/outbox   Clock: ${base}/clock\nTest values only. Ctrl+C to stop.`);
    return;
  }
  if (cmd === 'mcp' && sub === 'serve') { require('../src/mcp').serveStdio(); return; }
  if (cmd === 'mcp' && (sub === 'install' || sub === 'uninstall')) {
    const { run } = require('../src/install');
    const out = run(rest, { dryRun: flag('--dry-run'), uninstall: sub === 'uninstall', npx: flag('--npx'), ...(opt('--home') ? { home: opt('--home') } : {}) });
    for (const r of out.results) {
      if (!r.ok) console.log(`✗ ${r.label || r.target}: ${r.error}`);
      else console.log(`${r.changed ? '✓' : '·'} ${r.label}: ${r.note || (r.changed ? (r.dryRun ? 'would change' : (sub === 'install' ? 'installed' : 'removed')) : 'already up to date')} (${r.file})`);
      if (r.preview) console.log(r.preview.split('\n').map((l) => '    ' + l).join('\n'));
    }
    if (sub === 'install' && !flag('--dry-run')) console.log('Restart the tool, then ask it to use the twin ("start the Akron twin…").');
    process.exitCode = out.results.every((r) => r.ok) ? 0 : 1;
    return;
  }
  console.log(require('fs').readFileSync(__filename, 'utf8').split('\n').slice(4, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exitCode = cmd ? 1 : 0;
}
main().catch((e) => { console.error(e.message); process.exit(1); });
