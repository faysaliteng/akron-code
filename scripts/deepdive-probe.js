#!/usr/bin/env node
'use strict';
// Deepdive phase 1 hand-test from a terminal (macOS): reads an app's accessibility tree
// through Akron's own native helper (build/computer-helper/akron-computer-helper, built by
// scripts/build-computer-helper.sh) and acts on element ids. No Electron needed.
//
//   node scripts/deepdive-probe.js see  [--app Finder] [--menus] [--max 150] [--window]
//   node scripts/deepdive-probe.js act  <id> [--app Finder] [--action press|focus|setValue|showMenu|open] [--value text] [--double]
//   node scripts/deepdive-probe.js flow --app Finder --act e3        (see → act → see again → what changed)
//
// Accessibility: the process that starts this script (your terminal app) must be trusted in
// System Settings › Privacy & Security › Accessibility, otherwise the helper answers not_trusted.
// Looks and actions are journaled to ~/.autobot/deepdive/journal.jsonl (no typed text).
const { createMacNative } = require('../electron/deepdive/native-mac');
const { createDeepdive } = require('../electron/deepdive/grounding');
const { createJournal } = require('../electron/deepdive/journal');
const { diffSnapshots } = require('../electron/deepdive/ax-snapshot');

function arg(name, def) { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : def; }
const cmd = process.argv[2] || 'see';
const id = (process.argv[3] || '').startsWith('--') ? '' : process.argv[3] || '';

async function main() {
  if (process.platform !== 'darwin') { console.error('Deepdive phase 1 runs on macOS only.'); process.exit(2); }
  const native = createMacNative();
  const st = native.status();
  if (!st.binPath) { console.error('Helper binary not found. Build it: bash scripts/build-computer-helper.sh'); process.exit(2); }
  const ping = await native.ping();
  console.log(`helper ${st.binPath} v${ping && ping.version} trusted=${ping && ping.trusted}`);
  if (ping && ping.trusted === false) { console.error('Not trusted for Accessibility: allow your terminal app in System Settings › Privacy & Security › Accessibility.'); process.exit(3); }
  const dd = createDeepdive({ native, journal: createJournal() });
  const opts = { app: arg('app', ''), includeMenus: !!arg('menus', false), maxElements: Number(arg('max', 150)), focusedWindowOnly: !!arg('window', false) };
  const t0 = Date.now();
  const v = await dd.see(opts);
  console.log(`\n— view ${v.snapshot.snap}: ${v.snapshot.stats.nodes} nodes read in ${v.snapshot.stats.elapsedMs} ms (helper) / ${Date.now() - t0} ms (total), ${v.snapshot.elements.length} elements${v.snapshot.stats.timedOut ? ', TIMED OUT' : ''}\n`);
  console.log(v.text);
  if (cmd === 'see') return done();
  const target = cmd === 'flow' ? String(arg('act', id)) : id;
  if (!target) { console.error('\nact needs an element id (e.g. e3)'); process.exit(2); }
  const a = await dd.act(target, { action: arg('action', 'press'), value: arg('value', undefined), double: !!arg('double', false) });
  console.log(`\n— act ${target}: ${a.via} ${a.action} on ${a.element.kind} "${a.element.label}" at (${a.point.x},${a.point.y})${a.refreshed ? ' [re-read]' : ''}${a.rematched ? ' [re-matched]' : ''}`);
  if (cmd === 'flow') {
    await new Promise((r) => setTimeout(r, 600));
    const before = v.snapshot;
    const v2 = await dd.see(opts);
    const d = diffSnapshots(before, v2.snapshot);
    console.log(`\n— after: ${d.any ? 'changed' : 'NO visible change'}: +${d.added.length} −${d.removed.length} ~${d.changed.length}${d.focusMoved ? ', focus moved' : ''}`);
    for (const e of d.added.slice(0, 8)) console.log(`  + ${e.kind} "${e.label}"`);
    for (const e of d.removed.slice(0, 8)) console.log(`  − ${e.kind} "${e.label}"`);
    for (const c of d.changed.slice(0, 8)) {
      const what = c.before.value !== c.after.value ? `"${c.before.value}" → "${c.after.value}"` : c.before.enabled !== c.after.enabled ? (c.after.enabled ? 'enabled' : 'disabled') : c.after.focused ? 'focused' : 'unfocused';
      console.log(`  ~ ${c.after.kind} "${c.after.label || c.after.value}": ${what}`);
    }
  }
  done();
  function done() { try { require('../electron/computer-helper').getHelper().stop(); } catch (_) {} }
}
main().catch((e) => { console.error(`\nerror ${e.code || ''}: ${e.message}`); try { require('../electron/computer-helper').getHelper().stop(); } catch (_) {} process.exit(1); });
