// Akron Remote phone push (roadmap Phase 8): the app asks for a push token, hands it to the relay,
// and tells the relay when it leaves the screen. Credentials never ship in the repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { fcmReady, buildWww } from '../scripts/build-www.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '..');
const SRC = path.resolve(MOBILE, '..', 'mobile', 'web');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

test('the push plugin is a dependency and wired into both native projects', () => {
  const pkg = JSON.parse(read(MOBILE, 'package.json'));
  assert.match(pkg.dependencies['@capacitor/push-notifications'] || '', /^8\./);
  assert.match(read(MOBILE, 'android', 'capacitor.settings.gradle'), /':capacitor-push-notifications'/);
  assert.match(read(MOBILE, 'android', 'app', 'capacitor.build.gradle'), /project\(':capacitor-push-notifications'\)/);
  assert.match(read(MOBILE, 'ios', 'App', 'CapApp-SPM', 'Package.swift'), /CapacitorPushNotifications/);
  // Android applies the Google services plugin only when the owner's file is present.
  assert.match(read(MOBILE, 'android', 'app', 'build.gradle'), /file\('google-services\.json'\)[\s\S]*com\.google\.gms\.google-services/);
  const app = read(MOBILE, 'ios', 'App', 'App', 'AppDelegate.swift');
  assert.match(app, /didRegisterForRemoteNotificationsWithDeviceToken[\s\S]*capacitorDidRegisterForRemoteNotifications/);
  assert.match(app, /didFailToRegisterForRemoteNotificationsWithError[\s\S]*capacitorDidFailToRegisterForRemoteNotifications/);
  const cfg = JSON.parse(read(MOBILE, 'capacitor.config.json'));
  assert.deepEqual(cfg.plugins.PushNotifications.presentationOptions, [], 'no banner while the app is open (it shows the event itself)');
});

test('credential files are ignored and none is committed', () => {
  const ignore = read(MOBILE, '.gitignore');
  for (const f of ['android/app/google-services.json', 'ios/App/App/GoogleService-Info.plist', '*.p8']) assert.ok(ignore.includes(f), f);
  let tracked = '';
  try { tracked = execFileSync('git', ['ls-files', '--', '.'], { cwd: MOBILE, encoding: 'utf8' }); } catch (_) { return; } // not a git checkout
  assert.doesNotMatch(tracked, /google-services\.json|GoogleService-Info\.plist|\.p8$/m);
});

test('native.js: a push token from APNs or FCM, asked once, Android only with Firebase in the build', () => {
  const src = read(MOBILE, 'src', 'native.js');
  for (const s of [
    "import { PushNotifications } from '@capacitor/push-notifications';",
    'PushNotifications.checkPermissions()', 'PushNotifications.requestPermissions()', 'PushNotifications.register()',
    "PushNotifications.addListener('registration'", "PushNotifications.addListener('registrationError'",
    "Capacitor.getPlatform() === 'ios' ? 'apns' : 'fcm'", '__AKRON_FCM_READY__', "plat === 'android' && FCM_READY",
    "new CustomEvent('akron-app-state'", '  pushToken,',
  ]) assert.ok(src.includes(s), s);
});

test('fcmReady follows the Firebase file; the bundle carries the flag', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fcm-'));
  assert.equal(fcmReady(dir), false);
  fs.mkdirSync(path.join(dir, 'android', 'app'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'android', 'app', 'google-services.json'), '{}');
  assert.equal(fcmReady(dir), true);
  fs.rmSync(dir, { recursive: true, force: true });
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-www-'));
  await buildWww({ out });
  const bundle = fs.readFileSync(path.join(out, 'native.js'), 'utf8');
  fs.rmSync(out, { recursive: true, force: true });
  assert.ok(!bundle.includes('__AKRON_FCM_READY__'), 'the build replaced the flag');
  assert.ok(bundle.includes('pushToken'));
});

test('the shared page registers the token with the relay, reports leaving the screen, and avoids double notices', () => {
  const js = read(SRC, 'remote.js');
  assert.match(js, /ws\.onopen = \(\) => \{[^\n]*pushRegister\(ws\);/);
  assert.ok(js.includes("ws.send(JSON.stringify({ t: 'push-register', platform: p.platform, token: p.token }))"));
  assert.ok(js.includes(`state.ws.send(document.hidden ? '{"t":"bg"}' : '{"t":"fg"}')`));
  assert.ok(js.includes("document.addEventListener('visibilitychange', sendVisibility);"));
  assert.ok(js.includes(`if (text.startsWith('{"t":"push"')) { try { state.pushOn = Boolean(JSON.parse(text).enabled); }`));
  assert.ok(js.includes('if (NATIVE && NATIVE.notify && document.hidden && !state.pushOn) NATIVE.notify(title, body, extra);'));
  assert.ok(!/NATIVE\.notify\('Akron/.test(js), 'every in-app notice goes through localNotify');
  assert.ok(js.includes("{ t: 'push-unregister', token: p.token }"), 'forgetting the computer stops its pushes');
});
