'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const ds = require('../electron/doc-studio');
const canvas = require('../electron/artifactcanvas');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dsh-'));

test('LaTeX source is never overwritten with PDF bytes', async () => {
  const dir = tmp();
  const src = path.join(dir, 'paper.tex');
  fs.writeFileSync(src, '\\documentclass{article}\\begin{document}Hi\\end{document}');
  const r = await ds.generateDocument({ format: 'tex', output_path: src, latex: '\\documentclass{article}\\begin{document}Hello\\end{document}' }, { cwd: dir });
  assert.equal(r.path, path.join(dir, 'paper.pdf'));
  assert.match(fs.readFileSync(src, 'utf8'), /documentclass/);
  assert.equal(fs.readFileSync(r.path).slice(0, 4).toString(), '%PDF');
});

test('format pdf with a .docx output path does not write a PDF into the .docx name', async () => {
  const dir = tmp();
  const r = await ds.generateDocument({ format: 'pdf', output_path: path.join(dir, 'x.docx'), markdown: '# T\n\nbody' }, { cwd: dir });
  assert.equal(path.extname(r.path), '.pdf');
  assert.equal(fs.existsSync(path.join(dir, 'x.docx')), false);
});

test('a compiler that exits 0 without a PDF leaks no work folder and does not block', { skip: process.platform === 'win32' }, async () => {
  const bin = tmp();
  fs.writeFileSync(path.join(bin, 'pdflatex'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const before = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('akron-tex-')).length;
  const oldPath = process.env.PATH;
  process.env.PATH = bin + path.delimiter + oldPath;
  try {
    const dir = tmp();
    const r = await ds.generateDocument({ format: 'latex', output_path: path.join(dir, 'a.pdf'), latex: '\\documentclass{article}\\begin{document}x\\end{document}' }, { cwd: dir });
    assert.equal(fs.readFileSync(r.path).slice(0, 4).toString(), '%PDF');
  } finally { process.env.PATH = oldPath; }
  const after = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('akron-tex-')).length;
  assert.ok(after <= before, `work folders leaked: ${before} -> ${after}`);
});

test('zip: ../ entry names are rejected and source_dir skips symlinks', async () => {
  const JSZip = require('jszip');
  const dir = tmp();
  const outside = tmp();
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');
  const src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(src, 'ok.txt'), 'ok');
  let linked = true;
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(src, 'link.txt'));
    fs.symlinkSync(outside, path.join(src, 'dirlink'));
  } catch (_) { linked = false; }
  const out = path.join(dir, 'a.zip');
  await ds.generateDocument({
    format: 'zip', output_path: out, cwd: dir, source_dir: src,
    files: [{ name: '../evil.txt', content: 'x' }, { name: '/abs/../../evil2.txt', content: 'x' }, { name: '/good/a.txt', content: 'a' }],
  }, { cwd: dir });
  const z = await JSZip.loadAsync(fs.readFileSync(out));
  const names = Object.keys(z.files);
  assert.ok(names.includes('ok.txt') && names.includes('good/a.txt'), names.join());
  assert.ok(!names.some((n) => n.includes('..') || /evil/.test(n)), names.join());
  if (linked) assert.ok(!names.some((n) => /link|secret/.test(n)), names.join());
});

function tarOf(files) {
  const blocks = [];
  for (const [name, data] of files) {
    const h = Buffer.alloc(512);
    h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
    h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

test('tar.gz: entry count and decompressed size are capped', async () => {
  const dir = tmp();
  const many = zlib.gzipSync(tarOf(Array.from({ length: 5100 }, (_, i) => [`f${i}.txt`, Buffer.from('x')])));
  const p = path.join(dir, 'many.tar.gz');
  fs.writeFileSync(p, many);
  assert.throws(() => ds.extractArchive(p, path.join(dir, 'o1')), /too many entries/);
  await assert.rejects(ds.extractAttachmentFile({ name: 'many.tgz', buffer: many }), /too many entries/);

  const bomb = zlib.gzipSync(Buffer.alloc(201 * 1024 * 1024));
  const bp = path.join(dir, 'bomb.tgz');
  fs.writeFileSync(bp, bomb);
  assert.throws(() => ds.extractArchive(bp, path.join(dir, 'o2')), /too large/);
  await assert.rejects(ds.extractAttachmentFile({ name: 'bomb.tgz', buffer: bomb }), /too large/);
});

test('zip: oversized declared entry sizes are refused before extraction', () => {
  const AdmZip = require('adm-zip');
  const dir = tmp();
  const z = new AdmZip();
  z.addFile('big.bin', Buffer.alloc(1024 * 1024));
  const p = path.join(dir, 'a.zip');
  z.writeZip(p);
  // sanity: normal zip extracts
  assert.equal(ds.extractArchive(p, path.join(dir, 'ok')).count, 1);
  // patch the declared uncompressed size (central directory + local header) to 300 MB
  const buf = fs.readFileSync(p);
  const big = Buffer.alloc(4); big.writeUInt32LE(300 * 1024 * 1024);
  for (let i = 0; i + 4 < buf.length; i++) {
    if (buf.readUInt32LE(i) === 0x02014b50) big.copy(buf, i + 24);
    if (buf.readUInt32LE(i) === 0x04034b50) big.copy(buf, i + 22);
  }
  fs.writeFileSync(p, buf);
  assert.throws(() => ds.extractArchive(p, path.join(dir, 'o3')), /too large/);
});

test('slides: scripts, frames, handlers and javascript: URLs are stripped from slide bodies', () => {
  const html = '<p onclick="alert(1)">a</p><script>window.helioArtifact.invoke("x")</script><iframe src="//e"></iframe>'
    + '<object data="x"></object><embed src="x"><a href="java\tscript:alert(1)">l</a><img src=x onerror=alert(1)><b>ok</b>';
  const clean = canvas.sanitizeSlideHtml(html);
  assert.ok(!/script|iframe|object|embed|onclick|onerror|javascript/i.test(clean), clean);
  assert.ok(clean.includes('<b>ok</b>') && clean.includes('>a</p>'));
  const doc = canvas.slidesHtml('D', JSON.stringify({ slides: [{ title: 'T', html }] }));
  const body = doc.slice(doc.indexOf('<div class="sbody">'), doc.indexOf('</section>'));
  assert.ok(!/<script|<iframe|onerror|onclick/i.test(body), body);
});
