'use strict';
// node scripts/tauri/tour-settings.js <program> [--only page,page]: every settings page, and on it every switch, choice,
// list, number, slider and field. Each one is changed as a person does it and has to show the change; then the program is
// ended and started again, and every one has to stand where it was put; then all are put back. Switches that turn others
// off have a start of their own. Buttons are not pressed here (tour-atoms.js calls what they call). Nothing of it leaves
// the made-up home; what the app asks before a risky switch is answered with yes.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, endHosts } = require('./drive');

const J = JSON.stringify;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs in the page: what can be set on the open settings page, each with a name of its own and what it says now. */
const LOOK = `(() => {
  const m = document.querySelector('.settings-modal'); if (!m) return null; const nav = m.querySelector('.settings-nav-btn'); let side = nav; while (side.parentElement && side.parentElement !== m && !side.parentElement.querySelector('.settings-card, h1, h2 ~ *, .settings-content')) side = side.parentElement;
  const seen = {}; const out = []; const list = [];
  for (const e of m.querySelectorAll('input,select,textarea,[role=switch],[role=radio],[role=checkbox],[aria-pressed]')) {
    if (side.contains(e) || !e.offsetWidth && !(e.closest('label') && e.closest('label').offsetWidth) || /Search settings/.test(e.placeholder || '')) continue;
    const role = e.getAttribute('role'); const kind = e.tagName === 'SELECT' ? 'list' : e.tagName === 'TEXTAREA' ? 'words' : e.type === 'checkbox' || role === 'switch' || role === 'checkbox' ? 'switch' : e.type === 'radio' || role === 'radio' ? 'choice' : e.hasAttribute('aria-pressed') ? 'pressed' : e.type === 'range' || e.type === 'number' ? 'number' : e.type === 'file' || e.type === 'hidden' ? '' : e.type === 'time' || e.type === 'color' ? e.type : 'words'; if (!kind) continue;
    const near = () => { let p = e.parentElement; for (let i = 0; i < 4 && p; i++, p = p.parentElement) { const t = p.innerText.trim(); if (t && e.tagName !== 'SELECT') return t; const l = p.querySelector('label, .field-label, strong, b'); if (l && l.innerText.trim() && !l.contains(e)) return l.innerText.trim(); } return ''; };
    const label = (e.getAttribute('aria-label') || e.title || (e.tagName !== 'SELECT' && e.closest('label') ? e.closest('label').innerText : '') || (kind === 'choice' || kind === 'pressed' ? e.innerText : '') || e.placeholder || near() || '').replace(/\\s+/g, ' ').replace(kind === 'number' ? /\\(?-?[\\d.,]+ ?(px|%|ms|s|x|×)?\\)?/g : /^$/, '').replace(kind === 'color' ? /#[0-9a-f]{6}/gi : /^$/, '').trim().slice(0, 60);
    const group = kind === 'choice' || kind === 'pressed' ? (e.closest('[role=radiogroup],[role=group]') || e.parentElement) : null; const g = group ? (group.getAttribute('aria-label') || '') : ''; let key = (kind + ' ' + (g ? g + ' / ' : '') + label).replace(/ six\\b/g, ''); seen[key] = (seen[key] || 0) + 1; if (seen[key] > 1) key += ' #' + seen[key];
    out.push({ key, kind, secret: e.type === 'password', off: Boolean(e.disabled || e.getAttribute('aria-disabled') === 'true' || e.readOnly), state: kind === 'switch' || kind === 'choice' ? String(role ? e.getAttribute('aria-checked') : e.checked) : kind === 'pressed' ? e.getAttribute('aria-pressed') : e.value, options: kind === 'list' ? [...e.options].filter((o) => !o.disabled).map((o) => o.value) : null, min: e.min, max: e.max, step: e.step }); list.push(e);
  }
  window.__set = { out, list }; return out;
})()`;
const PUT = (key, value) => `(() => { ${LOOK}; const i = window.__set.out.findIndex((o) => o.key === ${J(key)}); if (i < 0) return 'gone'; const e = window.__set.list[i]; e.scrollIntoView({ block: 'center' });
  if (${J(value)} === null) { __t.click(e); return 'clicked'; } const to = e.tagName === 'SELECT' ? HTMLSelectElement : e.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement; e.focus(); Object.getOwnPropertyDescriptor(to.prototype, 'value').set.call(e, ${J(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); e.blur(); return 'put'; })()`;
// What another place tests, or what a walk must not do. Each with its reason.
const NOT = [
  [(id, o) => o.secret, 'a key or password: tour-atoms.js keeps and uses those with the made-up service'],
  [(id, o) => o.kind === 'pressed' && /^pressed (Listen|Play|Stop)/.test(o.key), 'it makes a sound'],
  [(id, o) => /Listen while working/.test(o.key), 'it opens the microphone; voice-proof does that where nobody sits'],
  [(id, o) => id === 'system' && o.kind === 'list' && o.options.includes('bn') && o.options.includes('fr'), 'the names of all others change with it; the language is seen in tour-stops.js'],
  [(id, o) => id === 'orchestrator' && /multi-model pool/.test(o.key), 'it says that a model has to be entered first; tour-stops.js has it on'],
  [(id, o) => id === 'server' && /LAN|network|devices/i.test(o.key) && !process.env.CI, 'it opens a port to the network: only where nobody sits'],
];
// Fields of a form or a filter: they take what is put in, and are empty again at the next start.
const FORM = [
  [/^(usage) pressed Range/, 'the range that is looked at'], [/^(skills) /, 'filters of the list'], [/^(mcp) /, 'a connector that is being entered'],
  [/^(feedback) /, 'a message that is being written'], [/^providers words Filter/, 'a filter'], [/^media words Extra setting/, 'kept with the key beside it'], [/^git words Host/, 'an account that is being entered'], [/^browser words Test URL/, 'a page that is being tried'], [/^server words Relay URL/, 'kept with its button Connect'], [/^runtimes words Git repository/, 'a program that is being added'], [/^(environments|worktrees) /, 'a computer or a branch that is being entered'], [/^(harness) (list|words) /, 'a tool that is being entered'],
  [/^(orchestrator) (choice Preset|list Model tier|words)/, 'a test run or a provider that is being entered'], [/^(security) (switch Push-to-talk|list App|list Custom rule|list Rule list|words)/, 'a task or a rule that is being entered; the key to talk works while the page is open'],
];
const PAGES = ['system', 'appearance', 'notifications', 'shortcuts', 'providers', 'orchestrator', 'media', 'usage', 'memory', 'agentsmd', 'harness', 'skills', 'mcp', 'project', 'worktrees', 'environments', 'migrate', 'git', 'browser', 'server', 'voice', 'rea', 'security', 'storage', 'runtimes', 'about', 'feedback'];
// Several controls of one and the same setting: the last one that was moved counts.
const SAME = [[/^appearance (list |number Chat Width.*)$/], [/^appearance number (Chat Font Size|UI font size)/], [/^appearance number (Code Block Font Size|Code font size)/], [/^appearance list (Line Height|UI font family)/]].map(([r]) => r);
const same = (id, a, b) => SAME.some((r) => r.test(`${id} ${a}`) && r.test(`${id} ${b}`));
const SAVE = { agentsmd: "[...document.querySelectorAll('.settings-modal button')].find((b) => /^Save\\b/.test(b.innerText.trim()) && !b.disabled)", git: "document.querySelector('[data-testid=linear-agent-card] .btn-mini.primary')" }; // cards that keep nothing before their own button

const until = async (fn, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}`); await sleep(100); } };
const click = (o) => ['switch', 'choice', 'pressed'].includes(o.kind);
const other = (o) => (/Rulers/.test(o.key) ? '66' : o.kind === 'list' ? o.options.find((v) => v !== o.state) : o.kind === 'number' ? (() => { const s = Number(o.step) || 1; const v = Number(o.state) || Number(o.min) || 0; const up = Number((v + s).toFixed(6)); return String(o.max !== '' && up > Number(o.max) ? Number((v - s).toFixed(6)) : up); })() : o.kind === 'time' ? (o.state === '06:06' ? '07:07' : '06:06') : o.kind === 'color' ? '#123456' : `${o.state} six`.trim());

/** What the walk does in one start of the app. */
const hands = (app) => {
  const open = async (id) => {
    await app.until("document.querySelector('[aria-label=Settings]') || document.querySelector('.settings-modal')", { ms: 30000 }); // the chat may be away: the app can also open with a terminal
    if (!await app.page("Boolean(document.querySelector('.settings-modal'))")) { await app.page("__t.click(document.querySelector('[aria-label=Settings]')); true"); await app.until("document.querySelector('.settings-modal .settings-nav-btn')", { ms: 10000 }); }
    await app.until(`(() => { const b = [...document.querySelectorAll('.settings-modal .settings-nav-btn')].find((e) => (e.getAttribute('data-section') || e.id) === ${J(id)}); if (!b) return false; __t.click(b); return true; })()`);
    if (id === 'runtimes') await app.until("!document.querySelector('.settings-modal').innerText.includes('Reading runtime status')", { ms: 60000 });
    let n = ''; await until(async () => { await sleep(350); const l = J((await app.page(LOOK) || []).map((o) => [o.key, o.state, o.off])); const same = l === n; n = l; return same; }, `the page ${id} to stand still`, 15000);
  };
  const look = async () => (await app.page(LOOK)) || []; const at = async (key) => (await look()).find((o) => o.key === key);
  const put = (o, value) => app.page(PUT(o.key, click(o) ? null : value));
  /** Puts it there and waits until it says so; gives back what stands there. */
  const to = async (o, value, ms = 4000) => { await put(o, value); let n; await until(async () => { n = await at(o.key); return !n || n.state === value; }, o.key, ms).catch(() => {}); return n; };
  return { open, look, at, to };
};

async function settings(bin, { only = [], show = false } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-drive-'))); const pages = PAGES.filter((id) => !only.length || only.includes(id)); const say = process.env.AKRON_LOOK ? console.log : () => {};
  const env = { AKRON_SITE_URL: 'http://127.0.0.1:9', AKRON_ACCOUNT_API: 'http://127.0.0.1:9', AKRON_CRASH_URL: 'http://127.0.0.1:9', ...(show ? { AKRON_DRIVE_HOLD: '1' } : {}) };
  const bad = Object.fromEntries(pages.map((id) => [id, []])); const was = {}; const changed = {}; const alone = []; const now = {}; const left = {}; let errors = [];
  const start = async (work) => {
    const app = await launch({ bin, unseen: !show, home, env });
    try {
      await app.until("document.querySelector('[aria-label=Settings]')", { ms: 45000 }); await app.answer('dialog.message', { response: 1, checkboxChecked: false });
      await app.page("window.__bad = []; window.addEventListener('error', (e) => window.__bad.push(String(e.message))); window.addEventListener('unhandledrejection', (e) => window.__bad.push(String(e.reason && e.reason.message || e.reason))); true");
      await work(hands(app), app); errors = errors.concat(await app.page('window.__bad'));
    } finally { await app.quit(); endHosts(home); }
  };
  const each = async (work) => { for (const id of pages) try { await work(id); } catch (e) { bad[id].push(e.message.slice(0, 300)); } };
  const keeps = (id, o) => o.kind !== 'pressed' || !/^pressed Range/.test(o.key) ? !FORM.some(([r]) => r.test(`${id} ${o.key}`)) : false;
  try {
    await start(async (h, app) => {
      await each(async (id) => {
        await h.open(id); const all = was[id] = await h.look(); const names = new Set(all.map((o) => o.key)); const can = (l) => l.filter((o) => names.has(o.key) && !o.off).length; changed[id] = []; left[id] = [];
        for (const first of all) {
          const o = await h.at(first.key); const no = NOT.find(([is]) => is(id, first));
          if (!o || o.off || no) { left[id].push(`${first.key} (${!o ? 'gone after another change' : no ? no[1] : 'cannot be used now'})`); continue; }
          if ((o.kind === 'choice' || o.kind === 'pressed') && o.state === 'true') { if (all.filter((a) => a.kind === o.kind).length > 1) continue; } // the chosen one; its neighbours are tried
          if (o.kind === 'list' && o.options.length < 2) { left[id].push(`${o.key} (one entry)`); continue; }
          const want = o.kind === 'switch' ? (o.state === 'true' ? 'false' : 'true') : o.kind === 'choice' || o.kind === 'pressed' ? 'true' : other(o);
          const free = can(await h.look()); const n = await h.to(o, want);
          if (!n) { left[id].push(`${o.key} (goes away with the change)`); continue; }
          if (n.state !== want) { bad[id].push(`${o.key}: put to ${J(want).slice(0, 40)}, it says ${J(n.state).slice(0, 40)}`); continue; }
          if (['switch', 'list'].includes(o.kind) && can(await h.look()) < free) { alone.push({ ...o, want, id }); await h.to(o, o.state); await until(async () => can(await h.look()) >= free, `the others to come back with ${o.key}`, 5000); continue; }
          changed[id].push({ ...o, want });
          // Which change undoes an earlier one: another setting that contains it, or a fault.
          const by = new Map((await h.look()).map((x) => [x.key, x.state])); for (const c of changed[id]) if (c.key !== o.key && !c.by && !['choice', 'pressed'].includes(c.kind) && by.has(c.key) && by.get(c.key) !== c.want) { if (same(id, c.key, o.key)) { c.want = by.get(c.key); continue; } c.by = o.key; c.got = by.get(c.key); }
        }
        if (SAVE[id]) { await app.page(`(() => { const b = ${SAVE[id]}; if (b) __t.click(b); return true; })()`); await sleep(1200); }
      });
      await each(async (id) => {
        await h.open(id); now[id] = new Map((await h.look()).map((o) => [o.key, o.state]));
        for (const o of changed[id]) if (!['choice', 'pressed'].includes(o.kind) && keeps(id, o) && now[id].has(o.key) && now[id].get(o.key) !== o.want) { bad[id].push(`${o.key}: put to ${J(o.want).slice(0, 40)}, and when the page is opened again it says ${J(now[id].get(o.key)).slice(0, 40)}${o.by ? ` (since "${o.by}")` : ''}`); now[id].delete(o.key); }
      }); await sleep(1500);
    });
    await start(async (h, app) => {
      await each(async (id) => {
        await h.open(id); const after = new Map((await h.look()).map((o) => [o.key, o.state]));
        for (const o of changed[id]) if (keeps(id, o) && now[id].has(o.key) && after.get(o.key) !== now[id].get(o.key)) bad[id].push(`${o.key}: ${J(now[id].get(o.key)).slice(0, 40)} was not kept, it says ${after.has(o.key) ? J(after.get(o.key)).slice(0, 40) : 'nothing any more'}`);
      });
      // Put back only when all have been looked at: a list of models belongs to the address on another page.
      await each(async (id) => {
        await h.open(id);
        for (const first of was[id]) { const o = await h.at(first.key); if (!o || o.off || o.state === first.state || !keeps(id, o)) continue; if ((o.kind === 'choice' || o.kind === 'pressed') && first.state !== 'true') continue; const n = await h.to(o, first.state); if (n && n.state !== first.state) bad[id].push(`${o.key}: not put back, ${J(n.state).slice(0, 40)} in place of ${J(first.state).slice(0, 40)}`); }
        if (SAVE[id]) { await app.page(`(() => { const b = ${SAVE[id]}; if (b) __t.click(b); return true; })()`); await sleep(1200); }
      });
      for (const o of alone) { await h.open(o.id); const n = await h.to(o, o.want); if (!n || n.state !== o.want) o.not = true; } await sleep(1500);
    });
    if (alone.length) await start(async (h) => { for (const o of alone) { await h.open(o.id); const n = await h.at(o.key); if (keeps(o.id, o) && (!n ? !o.not : n.state !== o.want)) bad[o.id].push(`${o.key}: ${J(o.want)} was not kept, it says ${J(n && n.state)}`); else changed[o.id].push(o); if (n) await h.to(o, o.state); } });
  } finally { await sleep(300); fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); }
  let good = 0; let all = 0; let done = 0;
  for (const id of pages) {
    const n = (was[id] || []).length; all += n; done += (changed[id] || []).length; if (left[id] && left[id].length) say(`     ${id}, not changed: ${left[id].join('; ').slice(0, 1800)}`); for (const b of bad[id]) say(`     ${id}, wrong: ${b}`);
    if (bad[id].length) console.log(`FAIL Settings ${id}: ${bad[id].length} of ${n}: ${bad[id].join('; ').slice(0, 500)}`); else { good += 1; console.log(`ok   Settings ${id}: ${(changed[id] || []).length} of ${n} changed, kept over a new start, put back`); }
  }
  const quiet = !errors.length; console.log(quiet ? 'ok   Settings: no error of the page in all of it' : `FAIL Settings: errors of the page: ${[...new Set(errors)].slice(0, 5).join(' | ').slice(0, 600)}`);
  console.log(`${good + (quiet ? 1 : 0)} of ${pages.length + 1}; ${done} of ${all} settings changed`); return good === pages.length && quiet;
}
module.exports = { settings, PAGES };
if (require.main === module) {
  const a = process.argv.slice(2); const i = a.indexOf('--only');
  settings(path.resolve(a[0]), { show: a.includes('--show'), only: i >= 0 ? a[i + 1].split(',') : [] }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.stack.slice(0, 1500)); process.exit(1); });
}
