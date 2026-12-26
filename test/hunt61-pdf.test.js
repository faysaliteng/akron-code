'use strict';
require('./helpers/seal-home');
// Hunt 61: a PDF with an arrow, a tick, Bengali, Arabic or Cyrillic text failed ("WinAnsi cannot encode"). In the app the
// browser engine writes such a page; without it (the CLI) a readable stand-in takes the place of what the fonts lack.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const ds = require('../electron/doc-studio');

test('a PDF with arrows, ticks and other scripts is written, not an error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pdf-t-'));
  try {
    const out = path.join(dir, 'a.pdf');
    const r = await ds.generateDocument({ type: 'pdf', format: 'pdf', output_path: out, cwd: dir, title: 'Plan → Ziel ✓', markdown: '# Überschrift\n\nПривет, বাংলা\n\n- a ≤ b\n\n| A | B |\n|---|---|\n| 1 → 2 | ✗ |', watermark: 'черновик' });
    assert.ok(!/Error/.test(String((r && r.error) || '')), JSON.stringify(r).slice(0, 300));
    assert.equal(fs.readFileSync(out).subarray(0, 5).toString(), '%PDF-');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('stand-ins are readable and Western text stays as it is', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.Helvetica);
  assert.equal(ds._pdf.westernText(font, 'a → b ✓ größer – “ok” €5'), 'a -> b [x] größer – “ok” €5');
  assert.equal(ds._pdf.westernText(font, 'Да'), '??');
  assert.ok(ds._pdf.fitsFont(font, 'größer\nzwei\tdrei') && !ds._pdf.fitsFont(font, '→'));
});

test('the page for the browser engine holds text only: nothing in it can run or load', () => {
  const html = ds._pdf.pdfHtml({ title: '<img src=x onerror=1>', watermark: '"><script>1</script>', markdown: '# বাংলা\n\n<script>alert(1)</script> مرحبا\n\n| <b>x</b> | y |\n|---|---|\n| 1 | <iframe src=//e.example> |' });
  assert.ok(!/<(script|img|iframe)/i.test(html), html.slice(0, 900));
  assert.match(html, /default-src 'none'/);
  assert.match(html, /<h1 dir="auto">বাংলা<\/h1>/);
  assert.match(html, /&lt;iframe src=\/\/e\.example&gt;/);
});

test('prices: cached reads of the newest Claude models, and Opus 4.5; the chat and the board agree', async () => {
  const u = require('../electron/usage-estimator');
  const price = (m, read) => u.estimateCostUsd(m, { prompt_tokens: 1e6, cache_read_input_tokens: read ? 1e6 : 0 });
  const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, `${m}: ${a} is not ${b}`);
  for (const [m, want] of [['claude-fable-5-2', 0.2], ['claude-fable-5-1', 0.25], ['claude-fable-5', 1], ['claude-opus-5-6', 0.2], ['anthropic/claude-opus-5.5', 0.2], ['claude-opus-5', 0.5], ['claude-sonnet-5-6', 0.1], ['claude-sonnet-5', 0.2], ['claude-haiku-5-5', 0.01], ['claude-opus-4-5', 0.5]]) near(price(m, true), want, m);
  near(price('claude-opus-4-5', false), 5, 'opus 4.5');
  const src = fs.readFileSync(path.join(__dirname, '../src/utils/appHelpers.jsx'), 'utf8');
  const body = /export const cacheReadFactor = \(model\) => (\{[\s\S]*?\n\});/.exec(src);
  assert.ok(body, 'the window prices cached reads by model too');
  const f = new Function('model', body[1].slice(1, -1));
  for (const m of ['claude-fable-5-2', 'claude-opus-5.6', 'claude-sonnet-5-5', 'claude-opus-5', 'gpt-5']) assert.equal(f(m), u.cacheReadFactor(m), m);
});
