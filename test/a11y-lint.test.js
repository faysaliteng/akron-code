require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
'use strict';
// Roadmap Phase 2: "an AX tree that exposes every control". scripts/a11y-lint.js reads every .jsx file
// in src/ and fails on clickable <div>/<span> without role + tabIndex + a key handler, <img> without
// alt, icon-only buttons without a name and form fields without a label. This keeps it at zero, makes
// sure every allow-list entry has a written reason and still matches something, and checks the rules
// themselves on small samples.
const test = require('node:test');
const assert = require('node:assert/strict');
const { lint, lintSource, ALLOW } = require('../scripts/a11y-lint.js');

test('src/ has no accessibility findings outside the allow list', () => {
  const { findings } = lint();
  assert.deepEqual(
    findings.map((f) => `${f.kind} ${f.file}:${f.line}  ${f.message}`), [],
    'Fix these (a <button>, an aria-label, a <label>, alt=""), or allow-list one in scripts/a11y-lint.js with a reason.',
  );
});

test('every allow-list entry has a written reason and still matches a finding', () => {
  const { allowedFindings } = lint();
  for (const a of ALLOW) {
    assert.ok(typeof a.reason === 'string' && a.reason.trim().length >= 20, `allow entry for ${a.file} needs a real reason`);
    assert.ok(allowedFindings.some((f) => f.kind === a.kind && (a.file === '*' || a.file === f.file) && a.snippet.test(f.snippet)), `stale allow entry: ${a.kind} ${a.file} ${a.snippet}`);
  }
});

const kinds = (src) => lintSource(src, 'Sample.jsx').map((f) => f.kind);

test('a clickable div or span needs role, tabIndex and a key handler', () => {
  assert.deepEqual(kinds('const A = () => <div onClick={go}>x</div>;'), ['click-div']);
  assert.deepEqual(kinds('const A = () => <span role="button" onClick={go}>x</span>;'), ['click-div']);
  assert.deepEqual(kinds('const A = () => <div role="button" tabIndex={0} onKeyDown={k} onClick={go}>x</div>;'), []);
  assert.deepEqual(kinds('const A = () => <div role="presentation" tabIndex={0} onKeyDown={k} onClick={go}>x</div>;'), ['click-div'], 'not an interactive role');
  // Only stopping the click from reaching an outer element is not a control.
  assert.deepEqual(kinds('const A = () => <div onClick={(e) => e.stopPropagation()}>x</div>;'), []);
  assert.deepEqual(kinds('const A = () => <button onClick={go}>Save</button>;'), []);
});

test('pictures need alt text', () => {
  assert.deepEqual(kinds('const A = () => <img src={s} />;'), ['img-alt']);
  assert.deepEqual(kinds('const A = () => <img src={s} alt="" />;'), []);
});

test('an icon-only button needs a name; text, a title or a label is enough', () => {
  assert.deepEqual(kinds('const A = () => <button onClick={go}><Icon name="X" /></button>;'), ['button-name']);
  assert.deepEqual(kinds('const A = () => <button onClick={go}>{open ? <Icon name="A" /> : <Icon name="B" />}</button>;'), ['button-name']);
  assert.deepEqual(kinds('const A = () => <button aria-label="Close" onClick={go}><Icon name="X" /></button>;'), []);
  assert.deepEqual(kinds('const A = () => <button title="Close" onClick={go}><Icon name="X" /></button>;'), []);
  assert.deepEqual(kinds('const A = () => <button onClick={go}><Icon name="X" /> Close</button>;'), []);
  assert.deepEqual(kinds('const A = () => <button onClick={go}>{label}</button>;'), []);
  assert.deepEqual(kinds('const A = () => <button onClick={go}><span>Save</span></button>;'), []);
});

test('a form field needs a label', () => {
  assert.deepEqual(kinds('const A = () => <input value={v} placeholder="Search" />;'), ['input-label']);
  assert.deepEqual(kinds('const A = () => <textarea value={v} />;'), ['input-label']);
  assert.deepEqual(kinds('const A = () => <select value={v}><option>a</option></select>;'), ['input-label']);
  assert.deepEqual(kinds('const A = () => <input aria-label="Search" />;'), []);
  assert.deepEqual(kinds('const A = () => <label>Name<input value={v} /></label>;'), []);
  assert.deepEqual(kinds('const A = () => <><label htmlFor="n">Name</label><input id="n" /></>;'), []);
  assert.deepEqual(kinds('const A = () => <input type="hidden" value={v} />;'), []);
  assert.deepEqual(kinds('const A = () => <input type="checkbox" checked={c} />;'), ['input-label']);
});

test('elements with spread props are not guessed at', () => {
  assert.deepEqual(kinds('const A = (p) => <div {...p} onClick={go}>x</div>;'), []);
  assert.deepEqual(kinds('const A = (p) => <input {...p} />;'), []);
});
