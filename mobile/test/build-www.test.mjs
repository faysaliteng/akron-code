// Akron Remote (plan item 9b): the app is built from the same files as akroncode.dev/remote.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { rewriteIndex, rewriteModule, buildWww, testRelay } from '../scripts/build-www.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOBILE = path.resolve(HERE, '..');
const SRC = path.resolve(MOBILE, '..', 'mobile', 'web');

test('index.html: relative paths, native.js before remote.js, no manifest', () => {
  const html = rewriteIndex(fs.readFileSync(path.join(SRC, 'index.html'), 'utf8'));
  assert.match(html, /<script src="native\.js"><\/script>\n<script type="module" src="remote\.js"><\/script>/);
  assert.doesNotMatch(html, /(href|src)="\/remote\//, 'no file path points at the website'); // the paste box's example link may name it
  assert.doesNotMatch(html, /rel="manifest"/);
  assert.match(html, /href="remote\.css"/);
  assert.match(html, /id="scanBtn"/);
});

test('remote.js imports e2e.js without the browser cache-buster', () => {
  const js = rewriteModule(fs.readFileSync(path.join(SRC, 'remote.js'), 'utf8'));
  assert.match(js, /from '\.\/e2e\.js';/);
});

test('the shared code uses the native bridge only when it is there', () => {
  const js = fs.readFileSync(path.join(SRC, 'remote.js'), 'utf8');
  assert.match(js, /const NATIVE = \(typeof window !== 'undefined' && window\.AkronNative\) \|\| null;/);
  assert.match(js, /NATIVE && NATIVE\.relayOrigin \? NATIVE\.relayOrigin :/);
  assert.match(js, /if \(!\(NATIVE && NATIVE\.unlock\)\) return;/);
  // A failed or cancelled unlock shows the lock screen with an Unlock button, never a blank page.
  assert.match(js, /document\.body\.classList\.add\('locked'\); \$\('lock'\)\.hidden = false;/);
  assert.match(js, /export function pairingFromLink\(link\)/);
});

test('pairingFromLink reads only a valid room and secret from the fragment', async () => {
  // remote.js touches the page when imported; evaluate just the function.
  const src = fs.readFileSync(path.join(SRC, 'remote.js'), 'utf8');
  const fn = src.match(/export function pairingFromLink\(link\) \{[\s\S]*?\n\}/)[0].replace('export ', '');
  const pairingFromLink = new Function(`${fn}; return pairingFromLink;`)();
  const room = 'a'.repeat(32);
  const secret = 'k'.repeat(43);
  assert.deepEqual(Object.keys(pairingFromLink(`https://akroncode.dev/remote#r=${room}&k=${secret}`)).sort(), ['at', 'roomId', 'secret']);
  assert.equal(pairingFromLink(`https://akroncode.dev/remote#r=${room}&k=short`), null);
  assert.equal(pairingFromLink('https://example.com/no-fragment'), null);
  assert.equal(pairingFromLink(`https://akroncode.dev/remote#r=XYZ&k=${secret}`), null);
});

test('native.js: secure storage, scanner, lock, notifications, the akroncode.dev relay', () => {
  const src = fs.readFileSync(path.join(MOBILE, 'src', 'native.js'), 'utf8');
  for (const s of ["relayOrigin: 'wss://akroncode.dev'", 'SecureStorage.get(k)', 'BarcodeScanner.scan({ formats: [BarcodeFormat.QrCode] })', 'BiometricAuth.authenticate(', 'allowDeviceCredential: true', 'LocalNotifications.schedule(', "new CustomEvent('akron-open-chat'"]) {
    assert.ok(src.includes(s), s);
  }
});

test('the app id and name', () => {
  const c = JSON.parse(fs.readFileSync(path.join(MOBILE, 'capacitor.config.json'), 'utf8'));
  assert.equal(c.appId, 'dev.akroncode.remote');
  assert.equal(c.appName, 'Akron Remote');
  assert.equal(c.webDir, 'www');
});

test('buildWww writes every file the app needs', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-www-'));
  const files = await buildWww({ out });
  for (const f of ['index.html', 'remote.js', 'e2e.js', 'remote.css', 'native.js', 'assets']) assert.ok(files.includes(f), f);
  assert.ok(fs.existsSync(path.join(out, 'assets', 'logo-mark.svg')), 'logo copied');
  const n = fs.readFileSync(path.join(out, 'native.js'), 'utf8');
  fs.rmSync(out, { recursive: true, force: true });
  assert.ok(n.length > 2000 && n.includes('akroncode.dev'));
});

test('replies keep their structure: headings, lists, links; everything else stays escaped', () => {
  const src = fs.readFileSync(path.join(SRC, 'remote.js'), 'utf8');
  const pick = (name) => src.match(new RegExp(`(?:export )?function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace(/^export /, '');
  const esc = "const esc = (s) => String(s).replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));";
  const line = (name) => src.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];
  const mathSrc = ['TEX', 'SUPS', 'SUBS', 'tight', 'script'].map(line).join('\n') + '\n' + ['texToText', 'looksMath', 'protectMath'].map(pick).join('\n');
  const md = new Function(`${esc}\n${mathSrc}\n${pick('inline')}\n${['TABLE_SEP', 'cells'].map(line).join('\n')}\n${pick('table')}\n${pick('blocks')}\n${pick('md')}\nreturn md;`)();
  const out = md('## Cause\nLine 2 of `report.js` has **require**.\n- one\n- two\n1. first\n\nSee [docs](https://akroncode.dev/guide) and <script>x</script>\n```js\nconst a = 1 < 2;\n```');
  assert.match(out, /<h4>Cause<\/h4>/);
  assert.match(out, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(out, /<ol><li>first<\/li><\/ol>/);
  assert.match(out, /<code>report\.js<\/code>/);
  assert.match(out, /<a href="https:\/\/akroncode\.dev\/guide" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  assert.match(out, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.match(out, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
  assert.doesNotMatch(md('[x](javascript:alert(1))'), /<a /);
});

test('iOS 27 starts the app through a scene, and the launch screens are Akron\'s', () => {
  const plist = fs.readFileSync(path.join(MOBILE, 'ios', 'App', 'App', 'Info.plist'), 'utf8');
  assert.match(plist, /<key>UIApplicationSceneManifest<\/key>/);
  assert.match(plist, /\$\(PRODUCT_MODULE_NAME\)\.SceneDelegate/);
  assert.doesNotMatch(plist, /<key>UIMainStoryboardFile<\/key>/, 'the scene loads Main.storyboard');
  const app = fs.readFileSync(path.join(MOBILE, 'ios', 'App', 'App', 'AppDelegate.swift'), 'utf8');
  assert.match(app, /class SceneDelegate: UIResponder, UIWindowSceneDelegate/);
  assert.match(app, /openURLContexts/, 'pairing links still reach the app');
  const native = fs.readFileSync(path.join(MOBILE, 'src', 'native.js'), 'utf8');
  assert.doesNotMatch(native, /exitApp/, 'the app never quits itself (not allowed on iPhone)');
});

test('maths in replies becomes plain symbols; money and code stay as typed', () => {
  const src = fs.readFileSync(path.join(SRC, 'remote.js'), 'utf8');
  const pick = (name) => src.match(new RegExp(`(?:export )?function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace(/^export /, '');
  const line = (name) => src.match(new RegExp(`^const ${name} = .*$`, 'm'))[0];
  const esc = "const esc = (s) => String(s).replace(/[&<>\"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' }[c]));";
  const mathSrc = ['TEX', 'SUPS', 'SUBS', 'tight', 'script'].map(line).join('\n') + '\n' + ['texToText', 'looksMath', 'protectMath'].map(pick).join('\n');
  const { md, texToText } = new Function(`${esc}\n${mathSrc}\n${pick('inline')}\n${['TABLE_SEP', 'cells'].map(line).join('\n')}\n${pick('table')}\n${pick('blocks')}\n${pick('md')}\nreturn { md, texToText };`)();
  assert.equal(texToText('7 \\times 9 = 63 = 2 \\cdot 31 + 1'), '7 × 9 = 63 = 2 · 31 + 1');
  assert.equal(texToText('x^2 + y_1 \\le \\frac{a+b}{2}'), 'x² + y₁ ≤ (a+b)/2');
  assert.equal(texToText('n \\equiv 1 \\pmod{2}'), 'n ≡ 1 (mod 2)');
  assert.equal(texToText('so ab is odd. \\blacksquare'), 'so ab is odd. ∎');
  assert.equal(texToText('\\begin{aligned} a &= 1 \\\\ b &= 2 \\end{aligned}'), 'a = 1\nb = 2');
  const out = md('Here $7 \\times 9 = 63$ and\n$$\\sqrt{x} \\ge 0$$\nand $ab = 2(jb)$.');
  assert.match(out, /<span class="math">7 × 9 = 63<\/span>/);
  assert.match(out, /<div class="math-block"><span class="math">√x ≥ 0<\/span><\/div>/);
  assert.match(out, /<span class="math">ab = 2\(jb\)<\/span>/);
  assert.doesNotMatch(md('It costs $2 a month or $22 once.'), /class="math"/, 'money is not maths');
  assert.doesNotMatch(md('Use `$x^2$` in the code.'), /class="math"/, 'inline code is left alone');
  assert.doesNotMatch(md('$<img src=x onerror=1>$'), /<img/, 'maths is escaped');
});

test('a test build may talk to a relay on this computer and to nothing else; any other build only to akroncode.dev', async () => {
  for (const bad of ['ws://127.0.0.1', 'wss://127.0.0.1:80', 'ws://example.com:80', 'ws://127.0.0.1.example.com:80', 'ws://127.0.0.1:80/x', 'ws://10.0.2.2:80']) assert.throws(() => testRelay(bad), /only ws:/, bad);
  assert.equal(testRelay(''), ''); const out = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-www-')); const read = (f) => fs.readFileSync(path.join(out, f), 'utf8');
  try {
    await buildWww({ out, relay: '' }); for (const f of ['index.html', 'native.js']) { assert.match(read(f), /wss:\/\/akroncode\.dev/, f); assert.doesNotMatch(read(f), /127\.0\.0\.1/, f); }
    await buildWww({ out, relay: 'ws://127.0.0.1:8931' }); for (const f of ['index.html', 'native.js']) { assert.match(read(f), /ws:\/\/127\.0\.0\.1:8931/, f); assert.doesNotMatch(read(f), /wss:\/\/akroncode\.dev/, f); }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  assert.doesNotMatch(fs.readFileSync(path.join(MOBILE, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), 'utf8'), /cleartext|networkSecurityConfig/i, 'only the debug build may go without TLS');
});
