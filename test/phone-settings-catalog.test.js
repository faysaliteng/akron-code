'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 9b (owner, 3 Dec 14:45: "app must have all kinds of settings remote control"): the
// computer's Settings from the phone. What the phone sees, what it may change, and what stays a
// choice made at the computer.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = async () => {
  const cat = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'phoneSettingsCatalog.js')).href);
  const lib = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'phoneSettings.js')).href);
  return { ...cat, ...lib };
};

function makeCtx(over = {}) {
  const calls = [];
  const ctx = {
    settings: { theme: 'dark', look: 'akron', accentColor: '#10b981', notifications: { agent: true }, sounds: {}, typography: { uiPreset: 'inter', uiSize: 14 }, apiToken: 'tok-SECRET-1' },
    features: { computerUse: true, trustedFolders: false, autoReview: true, subagentModels: { Plan: 'strong' } },
    provider: { model: 'claude-opus-5-5', apiKey: 'sk-SECRET-2', accessToken: 'at-SECRET-3', baseURL: 'https://example.invalid/v1', reasoningLevel: 'auto', routingMode: 'auto' },
    orchestrator: { enabled: false, providers: [] },
    permissions: 'ask',
    skills: [{ name: 'pdf', enabled: true, description: 'Read PDFs' }],
    normalizeTypography: (t) => t,
    main: { tiny: { enabled: false }, tinyData: { ok: true, collecting: true, share: { share: false } }, quietHours: { enabled: false, start: '22:00', end: '08:00' }, net: { localOnly: false, optional: [{ id: 'webSearch', label: 'Web search', on: true }, { id: 'linkPreviews', label: 'Link previews', on: false }] }, curated: { autoCurate: false }, linkOpen: 'app' },
    orchConfigured: () => false,
    calls,
    ...over,
  };
  ctx.patch = (next) => { calls.push(['patch', next]); ctx.settings = { ...ctx.settings, ...next }; };
  ctx.saveFeat = (next) => { calls.push(['feat', next]); ctx.features = next; };
  ctx.setProvider = (fn) => { const next = typeof fn === 'function' ? fn(ctx.provider) : fn; calls.push(['provider', next]); ctx.provider = next; };
  ctx.saveOrch = (next) => { calls.push(['orch', next]); ctx.orchestrator = next; };
  ctx.setPermissions = (v) => { calls.push(['perm', v]); ctx.permissions = v; };
  ctx.ipc = new Proxy({}, { get: (_t, name) => (...args) => { calls.push(['ipc', name, ...args]); return { ok: true }; } });
  return ctx;
}
const apply = async (lib, ctx, id, v) => lib.applyPhoneSetting(ctx, lib.buildPhoneEntries(ctx), id, v);

test('every section the phone gets has entries; ids are unique; choices and ranges are complete', async () => {
  const lib = await load();
  const ctx = makeCtx();
  const entries = lib.buildPhoneEntries(ctx);
  const ids = entries.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  assert.ok(entries.length >= 90, `about a hundred settings (got ${entries.length})`);
  for (const e of entries) {
    assert.ok(lib.PHONE_SECTIONS.some((s) => s.id === e.section), `${e.id} is in a known section`);
    if (e.type === 'choice') assert.ok(Array.isArray(e.choices) && e.choices.length >= 2, `${e.id} has choices`);
    if (e.type === 'number') assert.ok(e.min != null && e.max != null && e.min < e.max, `${e.id} has a range`);
  }
  const list = lib.phoneSettingsList(ctx, lib.PHONE_SECTIONS, entries);
  assert.deepEqual(list.sections.map((s) => s.id), lib.PHONE_SECTIONS.map((s) => s.id), 'every section shows');
});

test('keys, tokens and endpoint addresses never reach the phone', async () => {
  const lib = await load();
  const ctx = makeCtx();
  const json = JSON.stringify(lib.phoneSettingsList(ctx, lib.PHONE_SECTIONS, lib.buildPhoneEntries(ctx)));
  for (const secret of ['tok-SECRET-1', 'sk-SECRET-2', 'at-SECRET-3', 'example.invalid']) assert.ok(!json.includes(secret), secret);
  assert.doesNotMatch(json, /"id":"[^"]*(apiKey|accessToken|authToken|password|secret|baseURL)/i);
});

test('anything that lets Akron do more is turned on only at the computer, and off from the phone', async () => {
  const lib = await load();
  for (const id of ['security.trustedFolders', 'security.autoApproveAgentTools', 'security.chrome', 'security.bridges', 'security.computerUseTeach', 'agents.extensions', 'agents.developer', 'agents.remote', 'models.tinyShare']) {
    const ctx = makeCtx();
    const r = await apply(lib, ctx, id, true);
    assert.ok(r.error && /at the computer/.test(r.error), `${id} refused: ${JSON.stringify(r)}`);
    assert.equal(ctx.calls.length, 0, `${id} changed nothing`);
  }
  const ctx = makeCtx();
  assert.deepEqual(await apply(lib, ctx, 'security.computerUse', false), { ok: true }, 'computer use can be turned off');
  assert.equal(ctx.features.computerUse, false);
  assert.ok((await apply(lib, ctx, 'security.computerUse', true)).error, 'and not back on from the phone');
});

test('protections go on from the phone and off only at the computer', async () => {
  const lib = await load();
  const ctx = makeCtx();
  assert.ok((await apply(lib, ctx, 'security.autoReview', false)).error, 'risky-action check stays on');
  ctx.features.autoReview = false;
  assert.deepEqual(await apply(lib, ctx, 'security.autoReview', true), { ok: true });
  assert.equal(ctx.features.autoReview, true);
  // Local-only: on from the phone, off only at the computer; while it is on, every connection is locked.
  assert.deepEqual(await apply(lib, ctx, 'security.localOnly', true), { ok: true });
  assert.deepEqual(ctx.calls.at(-1), ['ipc', 'netPolicySet', { localOnly: true }]);
  ctx.main.net.localOnly = true;
  assert.ok((await apply(lib, ctx, 'security.localOnly', false)).error);
  assert.ok((await apply(lib, ctx, 'security.net.webSearch', false)).error, 'locked while Local-only is on');
  ctx.main.net.localOnly = false;
  assert.deepEqual(await apply(lib, ctx, 'security.net.webSearch', false), { ok: true }, 'a connection can be turned off');
  assert.ok((await apply(lib, ctx, 'security.net.linkPreviews', true)).error, 'and is turned on at the computer');
});

test('permissions: Full access is never offered or accepted from the phone', async () => {
  const lib = await load();
  const ctx = makeCtx();
  const e = lib.buildPhoneEntries(ctx).find((x) => x.id === 'security.permissions');
  assert.ok(!e.choices.some(([v]) => v === 'bypass'));
  assert.ok((await apply(lib, ctx, 'security.permissions', 'bypass')).error);
  assert.deepEqual(await apply(lib, ctx, 'security.permissions', 'plan'), { ok: true });
  assert.equal(ctx.permissions, 'plan');
  assert.ok((await apply(lib, ctx, 'updates.channel', 'prerelease')).error, 'pre-release builds are chosen at the computer');
});

test('values are checked: ranges, choices, colours and times', async () => {
  const lib = await load();
  const ctx = makeCtx();
  assert.match((await apply(lib, ctx, 'appearance.chatFontSize', 40)).error, /highest is 18/);
  assert.ok((await apply(lib, ctx, 'appearance.theme', 'neon')).error);
  assert.ok((await apply(lib, ctx, 'appearance.accentCustom', 'red; background:url(x)')).error);
  assert.ok((await apply(lib, ctx, 'notif.quietStart', '25:00')).error);
  assert.ok((await apply(lib, ctx, 'appearance.typo.ligatures', 'yes')).error, 'a switch takes on or off only');
  assert.ok((await apply(lib, ctx, 'no.such.setting', true)).error);
  assert.equal(ctx.calls.length, 0, 'nothing changed');
});

test('each change goes through the same setter as the Settings page', async () => {
  const lib = await load();
  const ctx = makeCtx({ orchConfigured: () => false });
  await apply(lib, ctx, 'appearance.look', 'nord');
  assert.deepEqual(ctx.calls.at(-1), ['patch', { look: 'nord', accentColor: '#88c0d0', surfaceFinish: 'clean', keepEmerald: false, keepClean: false, keepSolid: false, bgPattern: 'solid' }]);
  await apply(lib, ctx, 'notif.errors', true);
  assert.deepEqual(ctx.settings.notifications, { agent: true, permissions: true, questions: true, errors: true, notifyWhenFocused: false, sound: false });
  await apply(lib, ctx, 'notif.sound.agent', 'none');
  assert.equal(ctx.settings.sounds.agent, 'none');
  await apply(lib, ctx, 'agents.sub.Plan', '');
  assert.deepEqual(ctx.features.subagentModels, {}, 'Default removes the override');
  await apply(lib, ctx, 'chat.customWidth', 1200);
  assert.equal(ctx.settings.chatWidth, 'custom');
  await apply(lib, ctx, 'appearance.typo.uiSize', 15);
  assert.equal(ctx.settings.typography.uiSize, 15);
  await apply(lib, ctx, 'models.auto', false);
  assert.equal(ctx.provider.routingMode, 'direct');
  assert.match((await apply(lib, ctx, 'models.orchestrator', true)).error, /pool on the computer/);
  await apply(lib, ctx, 'skills.pdf', false);
  assert.deepEqual(ctx.calls.at(-1), ['ipc', 'setSkillEnabled', 'pdf', false]);
  await apply(lib, ctx, 'system.linkOpen', 'browser');
  assert.deepEqual(ctx.calls.at(-1), ['ipc', 'setLinkOpen', 'browser']);
  await apply(lib, ctx, 'models.tiny', true);
  assert.deepEqual(ctx.calls.at(-1), ['ipc', 'akronTiny', 'enable']);
});

test('the link carries one setting by id; the window answers settings and setting', () => {
  const fs = require('node:fs');
  const link = fs.readFileSync(path.join(__dirname, '..', 'electron', 'phone-link.js'), 'utf8');
  assert.match(link, /case 'settings': case 'setting':/);
  assert.match(link, /msg\.op === 'setting' \? \{ id: str\(msg\.settingId, 80\)/);
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /if \(req\.op === 'settings' \|\| req\.op === 'setting'\)/);
  assert.match(app, /return applyPhoneSetting\(ctx, entries, String\(req\.id \|\| ''\), req\.value\);/);
  const js = fs.readFileSync(path.join(__dirname, '..', 'website', 'public', 'remote', 'remote.js'), 'utf8');
  assert.match(js, /request\('setting', \{ settingId: it\.id, value \}\)/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'website', 'public', 'remote', 'remote.css'), 'utf8');
  assert.doesNotMatch(css, /font: [^;]*px\/[\d.]+ inherit;/, 'no font shorthand with inherit (browsers drop the whole rule)');
  // The lock screen's full-height style once leaked onto every locked setting's note (".lock").
  assert.doesNotMatch(css, /(^|\n)\.lock \{/, 'the lock screen has its own class');
  assert.match(css, /\.lock-screen \{ min-height: 100vh;/);
});

test('model logos: the same brand marks as the desktop picker, named by the computer', () => {
  const fs = require('node:fs');
  const src = path.join(__dirname, '..', 'src', 'assets', 'brands');
  const pub = path.join(__dirname, '..', 'website', 'public', 'remote', 'brands');
  for (const f of fs.readdirSync(src)) assert.equal(fs.readFileSync(path.join(pub, f), 'utf8'), fs.readFileSync(path.join(src, f), 'utf8'), `brands/${f} matches src/assets/brands (copy it again)`);
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /brand: resolveModelBrand\(\{ model: m\.id, provider: pv\.id/, 'each model in the list');
  assert.match(app, /brand: m\.model \? resolveModelBrand\(\{ model: m\.model \}\) : ''/, 'each reply');
  const js = fs.readFileSync(path.join(__dirname, '..', 'website', 'public', 'remote', 'remote.js'), 'utf8');
  for (const f of fs.readdirSync(src).filter((n) => n.endsWith('.svg'))) assert.ok(js.includes(`'${f.replace(/\.svg$/, '')}'`), `${f} is known to the phone`);
  assert.match(js, /!\/<script\|\\son\\w\+=\/i\.test\(svg\)/, 'a mark with script is never drawn');
});

// 91 F1 (hand test 4 Dec 18:45): the phone showed the stored finish and pattern, not the drawn ones, and a
// Clean picked on the phone was not remembered (keepClean), so the next start drew carbon again.
test('91 F1: surface and background on the phone show what is drawn and remember a hand pick', async () => {
  const lib = await load();
  const ctx = makeCtx();
  ctx.settings = { ...ctx.settings, surfaceFinish: 'clean', bgPattern: 'solid' };
  const get = (id) => lib.buildPhoneEntries(ctx).find((x) => x.id === id).get(ctx);
  assert.equal(get('appearance.surface'), 'emerald-carbon', 'the 1.7.13 default is drawn as carbon');
  assert.equal(get('appearance.bgPattern'), 'carbon-weave');
  await apply(lib, ctx, 'appearance.surface', 'clean');
  assert.deepEqual(ctx.calls.at(-1), ['patch', { surfaceFinish: 'clean', keepClean: true, keepEmerald: false }]);
  assert.equal(get('appearance.surface'), 'clean');
  assert.equal(get('appearance.bgPattern'), 'solid', 'Clean has no pattern');
  await apply(lib, ctx, 'appearance.surface', 'emerald-carbon');
  await apply(lib, ctx, 'appearance.bgPattern', 'solid');
  assert.deepEqual(ctx.calls.at(-1), ['patch', { bgPattern: 'solid', keepSolid: true }]);
  assert.equal(get('appearance.bgPattern'), 'solid', 'Off picked by hand stays');
  await apply(lib, ctx, 'appearance.bgPattern', 'ambient-glow');
  assert.deepEqual(ctx.calls.at(-1), ['patch', { bgPattern: 'ambient-glow', keepSolid: false }]);
});
