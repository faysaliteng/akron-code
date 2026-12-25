'use strict';
/** Password managers stay hidden from the AI: black in the pictures, left out of the words, and nothing is clicked or typed there. All windows and texts are made up. */
require('./helpers/seal');
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawnSync } = require('child_process');
const { createManagers, LIST } = require('../src/managers'); const { createMacNative } = require('../src/native-mac'); const { createWinNative } = require('../src/native'); const { ui, text, B, T } = require('./helpers/screen');
const root = path.join(__dirname, '..'); const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

const VAULT = { name: '1Password', bundleId: 'com.1password.1password', pid: 40, title: 'Vault of Ana' }; const SAFARI = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 };
const nodes = [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Vault of Ana', x: 100, y: 50, w: 700, h: 500 }, { i: 1, p: 0, d: 1, role: 'AXButton', title: 'Bank of Nowhere', x: 120, y: 90, w: 200, h: 30, actions: ['AXPress'] }, { i: 2, p: 0, d: 1, role: 'AXStaticText', value: 'made-up-word-77', x: 400, y: 90, w: 200, h: 30 }];

test('managers: a program is known by its bundle id or its file name, whole up to the next sign', () => {
  const m = createManagers({ platform: 'darwin' }); const w = createManagers({ platform: 'win32' }); const mac = (id) => m.of({ bundleId: id }); const win = (id) => w.of({ bundleId: id });
  for (const [id, name] of [['com.1password.1password', '1Password'], ['com.agilebits.onepassword7', '1Password'], ['2BUA8C4S2C.com.1password.browser-helper', '1Password'], ['com.bitwarden.desktop', 'Bitwarden'], ['org.keepassxc.keepassxc', 'KeePassXC'], ['com.dashlane.dashlanephonefinal', 'Dashlane'], ['com.lastpass.LastPass', 'LastPass'], ['com.callpod.keepermac.lite', 'Keeper'], ['com.nordsec.nordpass', 'NordPass'], ['me.proton.pass.electron', 'Proton Pass'], ['in.sinew.Enpass-Desktop', 'Enpass'], ['com.sibersystems.RoboFormMac', 'RoboForm'], ['com.markmcguill.strongbox.pro', 'Strongbox'], ['com.apple.Passwords', 'Passwords'], ['com.apple.keychainaccess', 'Keychain Access']]) assert.strictEqual(mac(id), name, id);
  for (const [id, name] of [['1Password.exe', '1Password'], ['bitwarden.exe', 'Bitwarden'], ['keepassxc.exe', 'KeePassXC'], ['keepass.exe', 'KeePass'], ['proton pass.exe', 'Proton Pass'], ['nordpass.exe', 'NordPass']]) assert.strictEqual(win(id), name, id);
  for (const id of ['com.apple.Safari', 'me.proton.mail.bridge', 'com.apple.PasswordsLike', 'com.nordvpn.macos', 'com.example.bitwarden', '', undefined]) assert.strictEqual(mac(id), '', String(id)); assert.strictEqual(win('keepassage.exe'), ''); assert.strictEqual(win('explorer.exe'), '');
  assert.strictEqual(m.of({ name: '1Password', title: '1Password', bundleId: 'com.example.notes' }), '', 'a name or a title decides nothing');
});
test('managers: a job names one by its name, not by the word "password"', () => {
  const m = createManagers({ platform: 'darwin' }); assert.deepStrictEqual(m.named('open 1Password and tell me how many logins there are'), ['1Password']); assert.deepStrictEqual(m.named('move everything from KeePassXC to Bitwarden'), ['Bitwarden', 'KeePassXC']); assert.deepStrictEqual(m.named('open the Passwords app'), ['Passwords']); assert.deepStrictEqual(m.named('look it up in Keeper'), ['Keeper']);
  for (const t of ['change my password on shop.example', 'write to the keeper of the zoo', 'list the passwords rules of the company', 'dash lane 4', '']) assert.deepStrictEqual(m.named(t), [], t); assert.deepStrictEqual(createManagers({ on: false }).named('open 1Password'), []);
});
test('managers: of its controls nothing is left but the window, without a name, and that one is masked', async () => {
  const m = createManagers({ platform: 'darwin' }); const n = m.wrap({ tree: async () => ({ ok: true, snap: 's1', app: VAULT, nodes, focusedWindow: 'Vault of Ana', focus: { role: 'AXTextField', title: 'Search', secure: true }, focusKnown: true, secureFrames: [] }), hit: async () => ({ ok: true, hit: true, app: VAULT, pid: 40, node: { role: 'AXButton', title: 'Bank of Nowhere', value: 'x', x: 1, y: 2, w: 3, h: 4 } }), menus: async () => ({ ok: true, items: [{ title: 'File', bar: true }, { title: 'Copy made-up-word-77' }] }) });
  const all = JSON.stringify([await n.tree({}), await n.hit({}), await n.menus({})]); for (const w of ['Vault of Ana', 'Bank of Nowhere', 'made-up-word-77', 'Search']) assert.ok(!all.includes(w), w); assert.deepStrictEqual((await n.tree({})).secureFrames, [{ x: 100, y: 50, w: 700, h: 500 }]); assert.strictEqual((await n.hit({})).app.bundleId, VAULT.bundleId, 'whose window it is, is still known');
  const off = createManagers({ platform: 'darwin', on: () => false }).wrap({ tree: async () => ({ app: VAULT, nodes }) }); assert.strictEqual((await off.tree()).nodes.length, 3);
});
test('managers: the helper gets the list with every start of the stream, on both systems, and a change of the setting counts at the next one', async () => {
  for (const [platform, make, one] of [['darwin', createMacNative, 'com.1password'], ['win32', createWinNative, '1password']]) {
    const asked = []; let on = true; const helper = { call: async (cmd, a) => { asked.push([cmd, a]); return { ok: true }; } }; const n = createManagers({ platform, on: () => on }).wrap(make({ helper })); await n.watchStart({ fps: 4 }); on = false; await n.watchStart({ fps: 4 });
    const [a, b] = asked.filter((x) => x[0] === 'watch_start').map((x) => x[1]); assert.ok(a.hide.includes(one), platform); assert.strictEqual(a.hide.length, LIST.flatMap((x) => x[platform === 'win32' ? 'win' : 'mac']).length); assert.ok(a.hide.every((s) => s === s.toLowerCase())); assert.strictEqual(b.hide, undefined);
  }
});

/** The real engine, tools and watcher on a made-up screen whose helper hides what `hide` names. */
function screen({ front = SAFARI, hidden = [], hideManagers } = {}) {
  const s = { front, hidden, starts: [], masks: [] }; const x = ui({ controls: [B('Save', 900, 600), T('Order 12', 900, 100)] }); const { native } = x; const start = native.watchStart; const pic = native.frame; const hit = native.hit; let front1 = null;
  const page = [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Page', x: 0, y: 0, w: 1200, h: 800 }, { i: 1, p: 0, d: 1, role: 'AXButton', title: 'Save', x: 900, y: 600, w: 100, h: 28, actions: ['AXPress'], enabled: true }];
  Object.assign(native, {
    tree: async () => { front1 = s.front; return { ok: true, snap: 's', app: s.front, focusKnown: true, focusedWindow: s.front.title || 'Page', nodes: (s.front === VAULT ? nodes : page).map((n) => ({ ...n })), secureFrames: [] }; }, front: async () => ({ front: s.front }),
    hit: async (o) => (s.front === VAULT && o.x >= 100 && o.x < 800 && o.y >= 50 && o.y < 550 ? { ok: true, hit: true, app: VAULT, pid: 40, node: { ...nodes[1] } } : hit(o)),
    watchStart: async (a) => { s.starts.push(a); return start(a); }, frame: async (o) => { s.masks.push(o.mask || []); const names = s.starts[s.starts.length - 1].hide ? s.hidden : []; return { ...(await pic(o)), ...(names.length ? { hidden: names } : {}) }; },
  });
  const { tools } = ui({ controls: [], agentOptions: { native, watcher: undefined, engine: undefined, ...(hideManagers === undefined ? {} : { hideManagers }) } }); return Object.assign(s, { x, tools, did: x.did, step: async (a) => text(await tools.call('swoopdive_step', a)), start: async (task) => text(await tools.call('swoopdive_start', { task })) });
}
test('managers: a window behind the page is told to the AI once, in a few words', async () => {
  const s = screen({ hidden: ['1Password'] }); const a = await s.start('press Save'); assert.ok(s.starts[0].hide.length > 20); assert.match(a, /Black in the pictures: the window of 1Password\..*hidden from you/); assert.ok(!/[Bb]lack in the pictures/.test(await s.step({ action: 'look' })), 'once'); assert.match(await s.step({ action: 'click', name: 'Save' }), /^Done/); assert.deepStrictEqual(s.did[0].slice(0, 2), ['click', 'Save']); await s.tools.close();
});
test('managers: when one is in front, the AI gets none of its words, and nothing is clicked or typed there', async () => {
  const s = screen({ front: VAULT }); let all = await s.start('tell me what is open'); all += await s.step({ action: 'look' });
  const click = await s.step({ action: 'click', x: 200, y: 100 }); const type = await s.step({ action: 'type', text: 'hello' }); const key = await s.step({ action: 'key', combo: 'primary+c' }); all += click + type + key; for (const t of [click, type, key]) assert.match(t, /1Password is a password manager/); assert.deepStrictEqual(s.did, []);
  for (const w of ['Vault of Ana', 'Bank of Nowhere', 'made-up-word-77']) assert.ok(!all.includes(w), w); assert.ok(s.masks.length && s.masks.every((m) => m.some((f) => f.x === 100 && f.w === 700)), 'the window is in the mask of every picture');
  s.front = SAFARI; await s.step({ action: 'look' }); assert.match(await s.step({ action: 'click', name: 'Save' }), /^Done/, 'and the job goes on in the other app'); await s.tools.close();
});
test('managers: a job about that very program says that SwoopDive cannot see it, and why', async () => {
  const s = screen({ front: VAULT }); await s.start('open 1Password and count the logins'); const e = text(await s.tools.call('swoopdive_finish', { result: 'There are no logins.' })); assert.match(e, /SwoopDive cannot see 1Password, because password managers are hidden from the AI\. The tick for that is in its settings\./); await s.tools.close();
  const t = screen({ front: VAULT }); await t.start('open 1Password and count the logins'); assert.ok(!/The tick for that/.test(text(await t.tools.call('swoopdive_finish', { result: '1Password is hidden from me by your setting.' }))), 'not twice'); await t.tools.close();
  const u = screen({ hidden: ['1Password'] }); await u.start('press Save'); assert.ok(!/The tick for that/.test(text(await u.tools.call('swoopdive_finish', { result: 'Saved.' }))), 'not in a job about something else'); await u.tools.close();
});
test('managers: with the setting off everything is as before', async () => {
  const s = screen({ front: VAULT, hidden: ['1Password'], hideManagers: () => false }); const a = await s.start('open 1Password'); assert.strictEqual(s.starts[0].hide, undefined); assert.ok(!/[Bb]lack in the pictures/.test(a)); assert.match(await s.step({ action: 'click', name: 'Bank of Nowhere' }), /^Done/); await s.tools.close();
});

test('managers: the tick is on until the user takes it away; then every way of working and the entry in Claude follow', { skip: !fs.existsSync(path.join(__dirname, '..', 'app')) && 'SwoopDive\'s own app is not in this copy' }, async () => {
  const { createStore } = require('../app/lib/store'); const { createService } = require('../app/lib/service'); const temp = () => fs.mkdtempSync(path.join(os.homedir(), 'managers-')); const store = createStore({ dir: temp(), cipher: null }); assert.strictEqual(store.settings().hideManagers, true); const made = [];
  const tools = { createBadge: () => ({ hide() {} }), createSign: (_b, f) => ({ hud: {}, emit: f }), askWithDialog: async () => false, createSwoopDiveTools: (o) => ({ call: async () => { o.createAgent({ journal: {} }); return { content: [{ type: 'text', text: 'Done.' }] }; }, warm() {}, close: async () => {} }) };
  const service = createService({ core: { secrets: require('../src/secrets'), services: require('../src/services'), createAgent: (o) => { made.push(o); return {}; } }, tools, store, cipher: null, dir: temp(), emit() {}, access: { list: () => [{ id: 'screen', name: 'Screen Recording', needed: true, on: true, why: '' }], open() {} }, entry: { command: 'c', args: [], env: {} }, claudeFile: path.join(temp(), 'c.json') }); const c = service.call;
  await c('connect'); assert.ok(!(await c('state')).claude.line.includes('--show-password-managers')); await c('run', { task: 'open Calculator' }); for (let i = 0; i < 200 && !made.length; i++) await new Promise((r) => setTimeout(r, 5)); assert.strictEqual(made[0].hideManagers(), true);
  await c('set', { hideManagers: 'no' }); assert.strictEqual(store.settings().hideManagers, true, 'only a real tick counts'); assert.deepStrictEqual(await c('set', { hideManagers: false }), { ok: true }); assert.strictEqual(made[0].hideManagers(), false, 'at once'); let s = await c('state'); assert.strictEqual(s.settings.hideManagers, false); assert.ok(s.claude.line.includes('--show-password-managers')); assert.strictEqual(s.claude.current, true);
  await c('set', { hideManagers: true }); s = await c('state'); assert.ok(!s.claude.line.includes('--show-password-managers')); assert.strictEqual(s.claude.current, true);
  assert.match(read('app', 'ui', 'index.html'), /<input type="checkbox" id="hide-managers"> Hide password managers from the AI</); assert.match(read('app', 'ui', 'app.js'), /\$\('hide-managers'\)\.checked = s\.hideManagers !== false/); assert.match(read('app', 'ui', 'app.js'), /act\('set', \{ hideManagers: /); assert.match(read('app', 'lib', 'log-words.js'), /hideManagers: 'Hide password managers from the AI'/); assert.match(read('bin', 'swoopdive.js'), /includes\('--show-password-managers'\) \? \{ hideManagers: false \}/);
});

// The Mac helper itself, on made-up windows and pictures (`--play`): no screen is looked at.
const HELPER = path.join(root, 'build', 'computer-helper', 'akron-computer-helper'); const built = process.platform === 'darwin' && fs.existsSync(HELPER) && spawnSync(HELPER, ['--version'], { encoding: 'utf8' }).stdout.trim() >= '1.21.0';
const play = (list) => { const r = spawnSync(HELPER, ['--play'], { input: list.map((x) => JSON.stringify(x)).join('\n') + '\n', encoding: 'utf8', timeout: 60000 }); return r.stdout.trim().split('\n').map((l) => JSON.parse(l)); };
const area = (l) => l.reduce((n, p) => n + p.w * p.h, 0); const covers = (l, x, y) => l.some((p) => x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h); const secret = { kind: 'hidden', name: '1Password', x: 100, y: 100, w: 600, h: 400 };
test('managers: the helper hides what can be seen of the window, and nothing of what lies over it', { skip: !built }, () => {
  const over = { x: 400, y: 0, w: 800, h: 900 }; const at = (list, more = {}) => ({ play: 'windows', list, ...more });
  const [alone, under, clear, floating, whole, sign, moved, behind, other] = play([at([secret]), at([over, secret]), at([{ ...over, alpha: 0.8 }, secret]), at([{ ...over, solid: false }, secret]), at([{ x: 0, y: 0, w: 1200, h: 900 }, secret]), at([{ ...secret, layer: 25, y: 0, h: 24, w: 30 }]), at([{ ...secret, was: { x: 100, y: 300, w: 600, h: 400 } }]), at([secret, over]), at([secret], { only: 99 })]);
  assert.deepStrictEqual(alone.now.map(({ name, ...r }) => r), [{ x: 100, y: 100, w: 600, h: 400 }]); assert.deepStrictEqual(alone.names, ['1Password']);
  assert.ok(covers(under.now, 200, 300) && !covers(under.now, 550, 300)); assert.strictEqual(area(under.now), 300 * 400); for (const r of [clear, floating, behind]) assert.strictEqual(area(r.now), 600 * 400, 'what lets it through, or lies behind it, covers nothing');
  assert.deepStrictEqual([whole.now, whole.names], [[], []]); assert.deepStrictEqual(sign.now, [], 'its sign in the menu bar'); assert.ok(covers(moved.moved, 300, 600) && covers(moved.moved, 90, 90)); assert.deepStrictEqual(other.now, [], 'a picture of one other app alone');
  const [round] = play([at([{ x: 100, y: 100, w: 600, h: 400 }, secret])]); assert.ok(covers(round.now, 101, 101) && !covers(round.now, 400, 300), 'at the round corners of the window over it'); assert.deepStrictEqual(round.names, [], 'which is nothing worth telling');
  assert.deepStrictEqual(play([{ play: 'belongs', id: 'com.1Password.1password', hide: ['com.1password'] }, { play: 'belongs', id: 'com.1passwordless', hide: ['com.1password'] }]).map((r) => r.is), [true, false]);
});
test('managers: black in the picture, left out of the words, the shapes, the cuts and of what came and went', { skip: !built }, () => {
  const words = [{ text: 'Invoice 4711', x: 40, y: 60 }, { text: 'kitten-lamp-9', x: 460, y: 200 }]; const hidden = [{ x: 400, y: 100, w: 400, h: 300, name: '1Password' }]; const cut = [{ x: 460, y: 170, w: 40, h: 40 }, { x: 40, y: 30, w: 40, h: 40 }];
  const run = (more) => play([{ play: 'picture', words, ...more }, { cmd: 'words' }, { cmd: 'frame', region: { x: 440, y: 140, w: 200, h: 80 }, quality: 0.9 }, { cmd: 'cuts', cuts: cut }, { cmd: 'shapes' }, { cmd: 'diary', mark: true }, { play: 'picture', words: [], ...more }, { play: 'picture', words, ...more }, { cmd: 'diary' }]);
  const open = run({}); const shut = run({ hidden }); const said = (r) => r[1].lines.map((l) => l.text).join(' | '); assert.match(said(open), /4711/); assert.match(said(open), /kitten/); assert.match(said(shut), /4711/); assert.ok(!/kitten/.test(said(shut)));
  assert.strictEqual(open[2].hidden, undefined); assert.deepStrictEqual(shut[2].hidden, ['1Password']); assert.ok(Buffer.from(shut[2].jpeg, 'base64').length < Buffer.from(open[2].jpeg, 'base64').length / 2, 'an even black tells nothing'); assert.ok(open[3].cuts[0] && open[3].cuts[1]); assert.ok(!shut[3].cuts[0] && shut[3].cuts[1]);
  assert.ok(!shut[4].marks.concat(shut[4].shapes).some((s) => s.x >= 400 && s.y >= 100 && s.w < 400)); const [late] = play([{ play: 'picture', words, was: hidden }, { cmd: 'words' }]).slice(1); assert.ok(!/kitten/.test(late.lines.map((l) => l.text).join()), 'a window that has only just gone may still be in the picture'); const [old] = play([{ play: 'picture', words, was: hidden, age: 5 }, { cmd: 'words' }]).slice(1); assert.match(old.lines.map((l) => l.text).join(), /kitten/, 'not when the picture stands since then');
});
test('managers: with the windows that are open here, exactly their places are black in what is given of a picture', { skip: !built }, () => {
  const [none, some] = play([{ play: 'screen', hide: ['zzz.none'] }, { play: 'screen', hide: ['com.apple.finder'] }]); assert.deepStrictEqual([none.black, none.there, none.hidden], [0, 0, 0]); const more = some.black - some.there; assert.ok(more > -0.001 && more < 0.04, `${some.black} of the picture is black, ${some.there} belongs to those windows`); // never less; a little more, for every place is made one pixel larger on each side
});
test('managers: the Windows helper hides them in the same places', () => {
  const win = read('native', 'computer-helper-win', 'AkronWinHelper.cs'); assert.match(win, /foreach \(Rectangle v in Veil\.places\) mask\.Add/); assert.match(win, /Veil\.Look\(now\);[^\n]*\n[^\n]*GetDC[^\n]*\n[^\n]*BitBlt/, 'before and after the picture is taken'); assert.match(win, /watchError = ""; Veil\.Look\(/); assert.match(win, /Veil\.Touches\(new Rectangle\(area\.X \+ x0/); assert.match(win, /res\.RemoveAll\(Veil\.Holds\)/); assert.match(win, /Veil\.Begin\(r\)/);
  const mac = fs.readFileSync([['..', 'native', 'computer-helper-mac'], ['..', '..', 'native', 'computer-helper']].map((d) => path.join(__dirname, ...d, 'AkronComputerHelper.swift')).find((f) => fs.existsSync(f)), 'utf8'); assert.strictEqual((mac.match(/req\["mask"\]/g) || []).length, 1, 'one place turns the mask of a request into rectangles, for all that is told of a picture');
});
