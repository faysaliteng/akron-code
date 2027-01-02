// What Apple's App Review asks of the iPhone app, kept by tests (App Review Guidelines of 16 October 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rewriteIndex } from '../scripts/build-www.mjs';
import { installPrivacy, ALLOW_KEY, DISCLOSURE, PRIVACY_URL, CONTACT_URL } from '../src/privacy-ui.mjs';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(MOBILE, ...p), 'utf8');
const IOS = ['ios', 'App', 'App'];
const pbx = read('ios', 'App', 'App.xcodeproj', 'project.pbxproj');

test('2.1: "Scan the code" has a scanner in the iPhone build (the ML Kit plugin has no Swift package)', () => {
  const swift = read(...IOS, 'QrScanner.swift');
  assert.match(swift, /let jsName = "AkronQrScanner"/);
  assert.match(swift, /registerPluginInstance\(AkronQrScannerPlugin\(\)\)/);
  assert.match(pbx, /QrScanner\.swift in Sources \*\/,/, 'compiled into the app');
  assert.match(read(...IOS, 'Base.lproj', 'Main.storyboard'), /customClass="AkronBridgeViewController" customModule="App"/, 'the storyboard loads the bridge that registers it');
  const native = read('src', 'native.js');
  assert.match(native, /registerPlugin\('AkronQrScanner'\)/);
  assert.match(native, /async scan\(\) \{\s*if \(Capacitor\.getPlatform\(\) === 'ios'\) return String\(\(await IosQrScanner\.scan\(\)\)\.value/, 'before any ML Kit call');
});

test('the permission texts, the push entitlement and the privacy manifest are in the app', () => {
  const plist = read(...IOS, 'Info.plist');
  for (const k of ['NSCameraUsageDescription', 'NSFaceIDUsageDescription', 'NSLocalNetworkUsageDescription', 'NSMicrophoneUsageDescription', 'NSSpeechRecognitionUsageDescription']) assert.match(plist, new RegExp(`<key>${k}</key>\\s*<string>Akron Remote uses [^<]{30,}</string>`), k);
  assert.doesNotMatch(plist, /NSAllowsArbitraryLoads|UIBackgroundModes/);
  assert.match(read(...IOS, 'App.entitlements'), /<key>aps-environment<\/key>/);
  assert.equal((pbx.match(/CODE_SIGN_ENTITLEMENTS = App\/App\.entitlements;/g) || []).length, 2, 'Debug and Release');
  const m = read(...IOS, 'PrivacyInfo.xcprivacy');
  assert.match(pbx, /PrivacyInfo\.xcprivacy in Resources \*\/,/);
  assert.match(m, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
  assert.match(m, /NSPrivacyCollectedDataTypeDeviceID/, 'the push token');
  assert.match(m, /<string>NSPrivacyCollectedDataTypeCustomerSupport<\/string>\s*<key>NSPrivacyCollectedDataTypeLinked<\/key>\s*<false\/>/, 'a report written in the app (src/report-ui.mjs), kept without a name');
});

test('speech: both systems turn speech into text themselves, and every permission asked for is one the app uses', () => {
  const swift = read(...IOS, 'Speech.swift'); const java = read('android', 'app', 'src', 'main', 'java', 'dev', 'akroncode', 'remote', 'AkronSpeechPlugin.java');
  assert.match(pbx, /Speech\.swift in Sources \*\/,/, 'compiled into the app');
  const ids = [...pbx.matchAll(/^\t\t([0-9A-F]{24}) \/\*[^*]*\*\/ = \{/gm)].map((m) => m[1]); assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], 'an id used twice: Xcode takes one file for the other');
  assert.match(read(...IOS, 'QrScanner.swift'), /registerPluginInstance\(AkronSpeechPlugin\(\)\)/);
  assert.match(read('android', 'app', 'src', 'main', 'java', 'dev', 'akroncode', 'remote', 'MainActivity.java'), /registerPlugin\(AkronSpeechPlugin\.class\);\s*super\.onCreate/);
  for (const m of ['status', 'ask', 'start', 'stop', 'openSettings']) { assert.ok(swift.includes(`@objc func ${m}(`), m); assert.ok(java.includes(`public void ${m}(PluginCall call)`), m); }
  assert.match(swift, /requiresOnDeviceRecognition = recognizer\.supportsOnDeviceRecognition/); assert.match(java, /createOnDeviceSpeechRecognizer/);
  const manifest = read('android', 'app', 'src', 'main', 'AndroidManifest.xml');
  const asked = [...manifest.matchAll(/<uses-permission android:name="android\.permission\.(\w+)"( tools:node="remove")?/g)];
  assert.deepEqual(asked.filter((m) => !m[2]).map((m) => m[1]).sort(), ['INTERNET', 'POST_NOTIFICATIONS', 'RECORD_AUDIO', 'USE_BIOMETRIC'], 'no camera: Google\'s code reader brings its own');
  assert.deepEqual(asked.filter((m) => m[2]).map((m) => m[1]).sort(), ['RECEIVE_BOOT_COMPLETED', 'SCHEDULE_EXACT_ALARM']);
});

test('no required-reason API in the app or its plugins, as the manifest says', () => {
  const API = /UserDefaults|systemUptime|mach_absolute_time|creationDate|[mM]odificationDate|volumeAvailable|systemFreeSize|systemSize|activeInputModes|attributesOfItem|\bf?l?stat(?:fs)?\(|getattrlist/;
  const dirs = [path.join(MOBILE, ...IOS), ...['@aparajita/capacitor-biometric-auth', '@aparajita/capacitor-secure-storage', '@capacitor/app', '@capacitor/haptics', '@capacitor/local-notifications', '@capacitor/push-notifications', '@capacitor/splash-screen', '@capacitor/status-bar'].map((p) => path.join(MOBILE, 'node_modules', p, 'ios'))];
  let looked = 0;
  for (const d of dirs) {
    for (const f of fs.readdirSync(d, { recursive: true }).map(String).filter((x) => /\.(swift|m|mm|h)$/.test(x) && !/Tests/.test(x))) {
      looked++;
      assert.doesNotMatch(fs.readFileSync(path.join(d, f), 'utf8'), API, path.join(d, f));
    }
  }
  assert.ok(looked >= 10, `${looked} files`);
});

test('the app\'s page: no sign-in the app does not have, no price or licence, the way to pair is open', () => {
  const html = rewriteIndex(read('web', 'index.html'));
  assert.doesNotMatch(html, /sign(?:ing)? in/i);
  assert.doesNotMatch(html, /<!--/);
  assert.match(html, /<details id="codeWays" class="other-ways" open>/);
  for (const id of ['signinBox', 'computersBox', 'sasBox', 'sasCancel']) assert.ok(html.includes(`id="${id}"`), `${id}: remote.js needs it`);
  const said = [html, read('web', 'remote.js'), read('src', 'sync-ui.mjs'), read('src', 'permissions-ui.mjs'), read('src', 'speech-ui.mjs'), read('src', 'demo.mjs'), DISCLOSURE.join(' ')].join('\n');
  assert.doesNotMatch(said, /\b(?:buy|purchase|pricing|upgrade to|subscribe|licen[cs]e key)\b/i);
  assert.throws(() => rewriteIndex('<html></html>'), /not found in index\.html/);
});

// Just enough of a page for the sheet.
function fakeDoc() {
  const make = (tag) => ({
    tag, style: {}, children: [], attrs: {}, textContent: '', parent: null,
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); c.parent = this; return c; },
    append(...cs) { cs.forEach((c) => this.appendChild(c)); },
    insertBefore(c) { return this.appendChild(c); },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((x) => x !== this); },
  });
  const all = (n) => [n, ...n.children.flatMap(all)];
  const menu = Object.assign(make('div'), { id: 'menu' });
  const doc = { body: make('body'), createElement: make };
  doc.getElementById = (id) => [menu, ...all(menu), ...all(doc.body)].find((n) => n.id === id) || null;
  return { doc, menu, find: (text) => all(doc.body).find((n) => n.textContent === text), all: () => all(doc.body) };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test('5.1.2: asked once before the first message, with who gets it; a no sends nothing; it can be taken back', async () => {
  const kept = new Map();
  const native = { store: { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, v); }, remove: async (k) => { kept.delete(k); } } };
  const page = fakeDoc();
  const p = installPrivacy({ native, doc: page.doc });
  const both = Promise.all([p.allowSend(), p.allowSend()]);
  await tick();
  assert.equal(page.doc.body.children.length, 1, 'one question, also for two messages at once');
  for (const t of DISCLOSURE) assert.ok(page.find(t), 'the disclosure is shown');
  assert.match(DISCLOSURE.join(' '), /AI service you chose/);
  page.find('Don’t allow').onclick();
  assert.deepEqual(await both, [false, false]);
  assert.equal(kept.size, 0, 'a no is not kept as a yes');
  const yes = p.allowSend(); await tick();
  await page.find('Allow and send').onclick();
  assert.equal(await yes, true);
  assert.ok(kept.has(ALLOW_KEY));
  assert.equal(await p.allowSend(), true);
  assert.equal(page.doc.body.children.length, 0, 'not asked again');
  p.mount(); p.mount();
  assert.equal(page.menu.children.length, 1, 'one menu entry');
  await page.menu.children[0].onclick();
  assert.deepEqual(page.all().filter((n) => n.tag === 'a').map((n) => n.href), [PRIVACY_URL, CONTACT_URL], '5.1.1(i) and 1.5');
  await page.find('Withdraw permission').onclick();
  assert.equal(kept.size, 0);
});

test('5.1.2: remote.js seals and sends no message or answer without the yes; stop and Skip are not held up', async () => {
  const src = read('web', 'remote.js');
  const fn = src.match(/async function request\(op, extra = \{\}\) \{[\s\S]*?\n\}/)[0];
  const sent = []; let asked = 0; let allow = false;
  const state = { up: true, nextId: 1, pending: new Map(), ws: { readyState: 1, send: (f) => sent.push(JSON.parse(f).op) } };
  const make = (NATIVE) => new Function('state', 'NATIVE', 'seal', 'SESSION_ID', 'MESSAGE_MAX', 'FRAME_MAX', 'TOO_LONG', 'setTimeout', `${fn}; return request;`)(state, NATIVE, async (_k, o) => JSON.stringify(o), 's', 20000, 200000, 'long', () => 0);
  const phone = make({ allowSend: async () => { asked++; return allow; } });
  await assert.rejects(phone('send', { text: 'hi' }), /Not sent/);
  await assert.rejects(phone('question', { qId: 'q', answers: { q0: 'yes' } }), /Not sent/);
  assert.deepEqual(sent, []);
  phone('stop'); phone('question', { qId: 'q', skipped: true }); await tick();
  assert.deepEqual([sent, asked], [['stop', 'question'], 2]);
  allow = true; phone('send', { text: 'hi' }); await tick();
  assert.equal(sent.at(-1), 'send');
  make(null)('send', { text: 'browser' }); make({})('send', { text: 'android' }); await tick();
  assert.equal(sent.length, 5, 'the browser and Android are as before');
  assert.match(src, /native\.forgetAllowSend\(\)/, 'forgetting the computer forgets the yes');
});

// Seen on 2 Jan in the walk: a notice stood under a plain "i" like one of the phone's own, and the arms of the mark ran past the
// part of an icon that Android shows (the middle 72 of 108).
test('Android: a notice carries Akron\'s mark, here and when it comes by push, and the app\'s icon is not cut off', () => {
  const res = new URL('../android/app/src/main/res/', import.meta.url); const file = (u) => fs.readFileSync(u, 'utf8');
  const name = JSON.parse(file(new URL('../capacitor.config.json', import.meta.url))).plugins.LocalNotifications.smallIcon; assert.ok(name, 'an icon for notices');
  const icon = file(new URL(`drawable/${name}.xml`, res)); assert.match(icon, /<vector/); assert.deepEqual([...new Set(icon.match(/fillColor="[^"]+"/g))], ['fillColor="#FFFFFF"'], 'one colour: the phone paints it');
  assert.match(file(new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url)), new RegExp(`default_notification_icon"\\s+android:resource="@drawable/${name}"`));
  for (const f of ['ic_launcher', 'ic_launcher_round']) { const m = /android:inset="([\d.]+)%"/.exec(file(new URL(`mipmap-anydpi-v26/${f}.xml`, res))); assert.ok(m && Number(m[1]) >= 16.6, `${f} keeps to the part that is shown`); }
});
