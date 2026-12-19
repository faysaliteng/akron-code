'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 88 (owner, 4 Dec 11:38, screenshot of a chat beside the Environment panel): "copy fork retry
// share the model token time ... is not aligned the model, toke... goes to 2nd line why?"
// The answer's buttons and its details stay on one line at every width: a narrow chat first shortens
// the details ("Today · 09:38" → "09:38", "Worked for 10s" → "10s", "16.7k tokens" → "16.7k",
// "Stopped by you" → "Stopped"), then shows the buttons as icons, then keeps only the model's logo
// and drops the time.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { transformSync } = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function loadHelpers() {
  const code = transformSync(read('src', 'utils', 'appHelpers.jsx'), { loader: 'jsx', format: 'cjs', jsx: 'transform' }).code;
  const mod = { exports: {} };
  const stub = new Proxy({}, { get: () => () => ({}) });
  const req = (id) => (id === 'react' ? { default: { createElement: () => ({}) }, createElement: () => ({}), useState: (v) => [v, () => {}], useEffect: () => {}, useRef: () => ({}), useMemo: (f) => f(), useCallback: (f) => f } : (id.startsWith('.') || id === 'lucide-react' ? stub : (() => { try { return require(id); } catch (_) { return stub; } })()));
  new Function('require', 'module', 'exports', code)(req, mod, mod.exports);
  return mod.exports;
}

test('the time splits so a narrow chat can drop "Today · " but never an older date', () => {
  const { splitMessageTimestamp: split } = loadHelpers();
  assert.deepStrictEqual(split('Today · 09:38'), { day: 'Today', time: '09:38', near: true });
  assert.deepStrictEqual(split('5m ago · 09:38'), { day: '5m ago', time: '09:38', near: true });
  assert.deepStrictEqual(split('just now · 09:38'), { day: 'just now', time: '09:38', near: true });
  assert.deepStrictEqual(split('3 Dec · 09:38'), { day: '3 Dec', time: '09:38', near: false });
  assert.deepStrictEqual(split('Dec 3 · 9:38 AM'), { day: 'Dec 3', time: '9:38 AM', near: false });
  assert.deepStrictEqual(split('2024-11-27 14:05:09'), { day: '', time: '2024-11-27 14:05:09', near: false });
  assert.deepStrictEqual(split(''), { day: '', time: '', near: false });
});

test('one line: no wrapping, steps keyed to the row width, the model badge the one detail that shrinks', () => {
  const css = read('src', 'styles', 'app-1-base.css');
  const rule = (sel) => { const i = css.indexOf(`\n${sel} {`); assert.ok(i >= 0, sel); return css.slice(i, css.indexOf('}', i)); };
  assert.match(rule('.response-actions'), /flex-wrap: nowrap/);
  assert.match(rule('.response-actions'), /container: rfoot \/ inline-size/);
  assert.match(rule('.response-actions-meta'), /flex-wrap: nowrap/);
  assert.match(rule('.response-actions-meta'), /overflow: hidden/);
  assert.match(css, /\.response-actions \.response-model-badge \{ flex: 0 1 auto; min-width: 46px; \}/);
  const step1 = css.match(/@container rfoot \(max-width: (\d+)px\) \{\s*\.response-actions \.rmeta-long \{ display: none; \}/);
  const step2 = css.match(/@container rfoot \(max-width: (\d+)px\) \{\s*\.response-actions \.response-action-btn > span \{ display: none; \}/);
  assert.ok(step1 && step2, 'both steps');
  assert.ok(Number(step1[1]) > Number(step2[1]), 'the details shorten before the buttons lose their words');
  // Hand test 11:50: at 350 px the name read "c…" and "16.7k" was cut to "1"; the narrowest step keeps
  // the model's logo only and drops the time, so no value is ever cut in half.
  const step3 = css.match(/@container rfoot \(max-width: (\d+)px\) \{[^}]*\.response-actions \.response-model-name,\s*\.response-actions \.response-actions-meta \.msg-timestamp,\s*\.response-actions \.response-actions-meta \.response-meta-sep:has\(\+ \.msg-timestamp\) \{ display: none; \}/);
  assert.ok(step3 && Number(step3[1]) < Number(step2[1]), 'third step, narrower than the second');
});

test('the long words sit in their own spans; the full text stays in each tooltip', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /title=\{`Worked for \$\{fmtElapsed\(m\.durationMs\)\}`\}><Icon name="Clock" size=\{11\} \/><span><span className="rmeta-long">Worked for <\/span>\{fmtElapsed\(m\.durationMs\)\}<\/span><\/span>/);
  assert.match(app, /<span className="response-stopped" title="Stopped by you">Stopped<span className="rmeta-long"> by you<\/span><\/span>/);
  assert.match(app, /splitMessageTimestamp\(tsLabel\)/);
  assert.match(app, /className=\{t\.near \? 'rmeta-long' : undefined\}/);
  assert.match(read('src', 'components', 'chat', 'TokenUsageChip.jsx'), /\{fmt\(total\)\}<span className="rmeta-long"> tokens<\/span>/);
  assert.ok(app.split('\n').length < 3500);
});
