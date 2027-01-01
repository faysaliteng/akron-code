'use strict';
require('./helpers/no-ai');
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const { createGuides, withGuides, parse } = require('../src/guides'); const { placeOf } = require('../src/line-driver');
const dir = path.join(__dirname, '..', 'guides'); const files = fs.readdirSync(dir).filter((f) => f.endsWith('.md'));

test('guides: every file can be read, is short, and bears its own name', () => {
  assert.ok(files.length >= 60, String(files.length)); const ids = new Set();
  for (const f of files) {
    const g = parse(fs.readFileSync(path.join(dir, f), 'utf8')); assert.ok(g, f); assert.strictEqual(`${g.id}.md`, f); assert.ok(!ids.has(g.id), f); ids.add(g.id);
    assert.ok(g.base.length <= 1900, `${f}: ${g.base.length}`); assert.ok(g.parts.size <= 6, f); for (const [k, t] of g.parts) { assert.match(k, /^[a-z0-9 ,&-]{2,30}$/, `${f}: ${k}`); assert.ok(t.length <= 2000, `${f}, ${k}: ${t.length}`); }
    assert.ok(g.mac.length || g.win.length || g.sites.length || /^(?:mac-file-panel|win-file-dialog|linux-file-dialog)$/.test(g.id), `${f}: for no program`);
    const all = [g.base, ...g.parts.values()].join('\n'); assert.doesNotMatch(all, /https?:\/\/|—|captcha|not a robot|ignore (?:all|any|the) /i, f);
  }
});

test('guides: only the one of the program a job names is told, and an everyday word is no program', () => {
  const g = createGuides({ platform: 'darwin' }); const of = (t) => g.named(t).map((x) => x.id);
  assert.deepStrictEqual(of('Make a head in Blender and save it'), ['blender']); assert.deepStrictEqual(of('Edit my photo in photoshop'), ['photoshop']); assert.deepStrictEqual(of('Open Notes and write a list'), ['notes']); assert.deepStrictEqual(of('Send Eva a message in Slack'), ['slack']); assert.deepStrictEqual(of('Make three slides in Keynote'), ['keynote']); assert.deepStrictEqual(of('Make a talk in Google Slides'), ['google-slides']); assert.deepStrictEqual(of('Add up the costs in Sheets'), ['google-sheets']);
  for (const t of ['take notes in the meeting', 'how are the numbers', 'answer the mail', 'open the pages one after the other', 'what is the signal here', 'make it a blend', 'a talk with three slides about our garden', 'put the docs on my drive', 'print both sheets']) assert.deepStrictEqual(of(t), [], t);
  const j = g.forJob('Make a head in Blender'); const a = j.start(); assert.match(a, /^How Blender is used quickly/); assert.ok(a.length < 3500); assert.strictEqual(j.front('Blender'), '', 'told once'); assert.match(j.front('Finder'), /^How Finder is used/); assert.strictEqual(j.front('A program nobody knows'), ''); assert.match(j.panel(), /file/i); assert.strictEqual(j.panel(), '');
});

test('guides: a program is known by its name with maker and year, a site by its address; the other system is left out', () => {
  const text = '---\nid: draw-it\nname: Adobe Draw\nmac: Adobe Draw 2025; Adobe Draw 2026\nwin: Draw.exe\nsites: draw.example\nabout: x\n---\n- Both.\n- [mac] Mac only.\n- [win] Windows only.\n\n## export\n- File > Export.\n\n## layers\n- Panel at the right.\n';
  const make = (platform) => createGuides({ platform, dir: '/x', names: () => ['draw-it.md'], read: () => text }); const m = make('darwin'); const w = make('win32');
  for (const n of ['Adobe Draw 2026', 'Adobe Draw 2031', 'draw']) assert.ok(m.of(n), n); assert.ok(w.of('Draw.exe')); assert.strictEqual(m.of('Drawing'), null); assert.ok(m.of('Google Chrome', 'https://www.draw.example/a?b=1')); assert.ok(m.of('Safari', 'app.draw.example')); assert.strictEqual(m.of('Safari', 'notdraw.example'), null);
  assert.match(m.textOf(m.of('draw')), /Mac only/); assert.doesNotMatch(m.textOf(m.of('draw')), /Windows only|\[mac\]/); assert.match(w.textOf(w.of('draw')), /Windows only/); assert.doesNotMatch(w.textOf(w.of('draw')), /Mac only/);
  assert.match(m.textOf(m.of('draw'), { task: 'export it as a PDF' }), /export:\n- File > Export/); assert.match(m.textOf(m.of('draw')), /skill Adobe Draw > export, skill Adobe Draw > layers/); assert.match(m.textOf(m.of('draw'), { part: 'layers' }), /Panel at the right/); assert.match(m.textOf(m.of('draw'), { part: 'sound' }), /no part “sound”/);
});

test('guides: a part is asked for with the line for a skill; a skill of the user stays what it is', async () => {
  const g = createGuides({ platform: 'darwin' }); const took = []; const s = withGuides({ text: 't', waits: () => false, hears: () => '', promised: () => true, take: async (k) => { took.push(k.name); return { say: 'own' }; } }, g);
  assert.strictEqual(s.waits({ op: 'use', name: 'Blender', file: 'render' }), true); assert.match((await s.take({ op: 'use', name: 'Blender', file: 'render' })).say, /^Blender, render:/); assert.strictEqual((await s.take({ op: 'use', name: 'My invoices' })).say, 'own'); assert.deepStrictEqual(took, ['My invoices']); assert.strictEqual(s.promised('a', 'b'), true);
  const none = withGuides(null, g); assert.strictEqual(none.text, ''); assert.strictEqual(none.promised(), false); assert.match((await none.take({ op: 'new', name: 'x' })).say, /cannot be changed/);
});

test('guides: which program is in front is read from the screen in words', () => {
  assert.deepStrictEqual(placeOf('Screen 1, all of it:\nIn front: Blender, window "Untitled", from 1,2 to 3,4.\n'), { title: 'Untitled', app: 'Blender', url: '' }); assert.deepStrictEqual(placeOf('In front: Google Chrome.\n"Address and search bar" text field = "docs.example/document" 300,60'), { title: '', app: 'Google Chrome', url: 'docs.example/document' }); assert.strictEqual(placeOf('New: "Save" button 3,4'), null);
});

test('guides: programs that share one name are told apart by their window; trials, betas and version numbers in the name do not hide a guide', () => {
  const g = createGuides({ platform: 'darwin' }); const name = (...a) => { const x = g.of(...a); return x && x.name; }; const j = g.forJob('make a list of the costs');
  assert.strictEqual(j.front('LibreOffice', '', 'LibreOffice'), '', 'the start window is none of them yet'); assert.match(j.front('LibreOffice', '', 'Costs.ods — LibreOffice Calc'), /How LibreOffice Calc is used/); assert.match(j.front('LibreOffice', '', 'Untitled 1 - LibreOffice Writer'), /LibreOffice Writer/);
  assert.strictEqual(name('Final Cut Pro Trial'), 'Final Cut Pro'); assert.strictEqual(name('Blender 5.3 Beta'), 'Blender'); assert.strictEqual(name('Blender Tutorials'), null); const w = createGuides({ platform: 'win32' }); assert.strictEqual(w.of('Godot_v4.9-stable_win64.exe').name, 'Godot'); assert.strictEqual(w.of('soffice.bin', '', 'Talk.odp - LibreOffice Impress').name, 'LibreOffice Impress');
});

test('guides: read ahead a few at a time, the first job finds them there, and one that comes sooner does not wait', async () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'guides', 'blender.md'), 'utf8'); const list = ['a.md', 'b.md', 'c.md', 'd.md', 'e.md']; let n = 0; const make = () => createGuides({ platform: 'darwin', dir: '/x', names: () => list, read: () => { n++; return text; } });
  const g = make(); let rests = 0; await g.ahead(async () => { rests++; }); assert.deepStrictEqual([n, rests], [5, 1]); assert.strictEqual(g.of('Blender').name, 'Blender'); assert.strictEqual(n, 5, 'not read again'); await g.ahead(); assert.strictEqual(n, 5);
  n = 0; const soon = make(); let go; const being = soon.ahead(() => new Promise((r) => { go = r; })); assert.strictEqual(n, 3); assert.strictEqual(soon.of('Blender').name, 'Blender'); assert.strictEqual(n, 8); go(); await being; assert.strictEqual(n, 8, 'the rest is not read twice');
});
