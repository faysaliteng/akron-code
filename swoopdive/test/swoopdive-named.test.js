'use strict';
/** What the user named exactly, before something is saved or exported, and a path in the Mac's own save window. All on a made-up computer. */
const { test } = require('node:test'); const assert = require('node:assert');
const { computer, button } = require('./helpers/computer');
const { namesIn, keeps } = require('../src/named');

const field = (label, x, y, value = '', o = {}) => ({ kind: 'text field', role: 'AXTextField', label, value, x, y, ...o });
const form = (o = {}) => [field('Title of the poster', 100, 100, 'Harvest Fair'), field('File name', 100, 140, 'untitled'), button('Export', 100, 200), button('Zoom in', 200, 200)].map((c) => ({ ...c, ...(o[c.label] || {}) }));

test('named: only what is certainly a name is taken out of a job', () => {
  const same = (job, names) => assert.deepStrictEqual(namesIn(job), names, job);
  same('Make the poster and export it as fair_poster-v2.', ['fair_poster-v2']); same('Speichere es als “Kosten Herbst” und exportiere es als herbst-plan', ['Kosten Herbst', 'herbst-plan']); same('open budget.xlsx and put a copy into /Users/alex/Work/plan.odt', ['budget', 'plan']); same('इसे harbor-map नाम से निर्यात करो', ['harbor-map']);
  for (const job of ['save it as PDF', 'send it as soon as possible, by e-mail', 'export it as read-only', "it's late, don't save", 'see https://example.org/a-b.html and mail kim_b@mail.example', 'sign up with my up-to-date address']) same(job, []);
});

test('named: a button that saves or exports at once is told from one that opens a window, or that keeps something else', () => {
  for (const l of ['Export', 'Save', 'Speichern', 'Exporter', 'Export video', '导出', 'Сохранить']) assert.ok(keeps(button(l, 1, 1)), l);
  for (const l of ['Export…', 'Save as...', 'Save password', 'Save for later', 'Cancel', 'Exposure', 'Next']) assert.ok(!keeps(button(l, 1, 1)), l); assert.ok(!keeps({ kind: 'menu item', label: 'Export' })); assert.ok(!keeps({ kind: 'text', label: 'Export' }));
});

test('live: a name from the job that was typed nowhere is told before the export, once; then the button is pressed', async () => {
  const pc = computer({ controls: form() }); await pc.begin('title it "Harvest Fair" and export it as fair_poster-v2'); const no = await pc.do('click', { name: 'Export' });
  assert.strictEqual(no.ok, false); assert.strictEqual(pc.clicks(), 0, 'nothing was exported'); assert.match(no.reason, /"fair_poster-v2" from the job stands in no field here/); assert.match(no.reason, /"File name" = "untitled"/); assert.ok(!/"Harvest Fair" and/.test(no.reason), 'what stands there is not asked for');
  assert.strictEqual((await pc.do('click', { name: 'Export' })).ok, true, 'meant so: the second press goes through'); assert.strictEqual(pc.clicks(), 1); await pc.end();
});

test('live: nothing is held when the names are typed, when they stand there, when the job names none, or when no field could take one', async () => {
  const run = async (task, controls, before = async () => {}) => { const pc = computer({ controls }); await pc.begin(task); await before(pc); const n = pc.clicks(); const r = await pc.do('click', { name: 'Export' }); await pc.end(); return [r.ok, pc.clicks() - n]; }; const job = 'export it as fair_poster-v2';
  assert.deepStrictEqual(await run(job, form({ 'File name': { value: 'fair_poster-v2.png' } })), [true, 1], 'it stands there'); assert.deepStrictEqual(await run('export the poster', form()), [true, 1], 'no name'); assert.deepStrictEqual(await run(job, [button('Export', 100, 200), field('Search', 100, 60)]), [true, 1], 'the program asks for the name later');
  assert.deepStrictEqual(await run(job, form(), async (pc) => { await pc.do('type', { text: 'fair_poster-v2' }); }), [true, 1], 'typed before, wherever'); assert.deepStrictEqual(await run('open “Old plan” and export it', form(), async (pc) => { pc.title = 'Old plan'; await pc.do('click', { name: 'Zoom in' }); pc.title = 'Export'; }), [true, 1], 'the title of a window was that name');
  const pc = computer({ controls: form() }); await pc.begin(job); assert.strictEqual((await pc.do('click', { name: 'Zoom in' })).ok, true, 'other buttons are not held'); await pc.end();
});

const { ui, text, B, T } = require('./helpers/screen');
/** The Mac's save window as it behaves: "/" in the name opens the field for folders while the next letters are on their way, and they land in both. `keys: false`: cmd+shift+g does nothing there. `auto`: the program puts the ending behind the name itself. */
function savePanel({ keys = true, auto = false, slash = true, lossy = 0, start = 'Untitled' } = {}) {
  const folders = { '/Users/alex/Work/': 'Work', '/Users/alex/Letters/': 'Letters' }; const p = { name: start, folder: 'Documents', go: null, all: true, saved: [], lossy };
  const save = () => p.saved.push(`${p.folder}/${p.name}${auto ? '.odt' : ''}`); const put = (was, t) => (p.all ? t : was + t);
  p.u = ui({ app: { name: 'Writer', bundleId: 'org.example.writer', pid: 7 }, title: 'Save',
    controls: () => [T('Save As:', 300, 100, 60), { role: 'AXTextField', ident: 'saveAsNameTextField', value: p.name, focused: p.go === null, x: 380, y: 100, w: 200, h: 22 }, { role: 'AXPopUpButton', title: 'Where:', value: p.folder, x: 380, y: 140, w: 200, h: 22 }, ...(auto ? [{ role: 'AXCheckBox', title: 'Automatic file name extension', value: '1', x: 380, y: 180, w: 200, h: 20 }] : []), B('Cancel', 400, 300), B('Save', 520, 300), ...(p.go === null ? [] : [{ role: 'AXTextField', ident: 'PathTextField', value: p.go, focused: true, x: 340, y: 60, w: 300, h: 24 }])],
    onType: (t, u) => { u.changed(); let s = t; if (p.go === null && slash && s[0] === '/') { p.go = '/'; const rest = s.slice(1); if (!rest) { p.all = true; return; } p.go += rest.slice(0, 4); p.name = put('', rest.slice(4)); return; }
      if (p.go !== null) { if (p.lossy > 0) { p.lossy--; s = s.slice(0, 5) + s.slice(6); } p.go = put(p.go, s); } else p.name = put(p.name, s); p.all = false; },
    onKey: (k, u) => { u.changed(); if (k === 'cmd+shift+g' && keys) { p.go = '/old'; p.all = true; } else if (k === 'cmd+a') p.all = true; else if (k === 'escape') { p.go = null; p.all = true; }
      else if (k === 'return') { if (p.go === null) return save(); const dir = p.go.slice(0, p.go.lastIndexOf('/') + 1); if (!folders[dir]) return; p.folder = folders[dir]; const last = p.go.slice(dir.length); if (last) p.name = last; p.go = null; p.all = true; } },
    onClick: (c, o, u) => { u.changed(); if (c && c.title === 'Save') save(); } });
  p.run = async (steps) => { await p.u.tools.call('swoopdive_start', { task: 'save the letter' }); const r = await p.u.tools.call('swoopdive_steps', { steps }); await p.u.tools.call('swoopdive_stop', {}); return text(r); };
  return p;
}
const PLAN = '/Users/alex/Work/plan.odt'; const SAVE = { action: 'click', name: 'Save' };

test('live: a path typed into the save window of the Mac goes through its own field for folders; the name is read back, and one file is saved', async () => {
  for (const o of [{}, { keys: false }, { lossy: 1 }]) { const p = savePanel(o); const said = await p.run([{ action: 'key', combo: 'cmd+a' }, { action: 'type', text: PLAN }, { action: 'wait', ms: 200 }, { action: 'key', combo: 'return' }, SAVE]); assert.deepStrictEqual(p.saved, ['Work/plan.odt'], `${JSON.stringify(o)}: ${said}`); assert.match(said, /the name reads "plan\.odt", the folder is "Work"\. Nothing is saved yet/, 'told although other steps came after it'); }
});

test('live: only a folder goes there and leaves the name; the Return after it does not save under a name nobody chose', async () => {
  const p = savePanel(); await p.run([{ action: 'type', text: '/Users/alex/Letters/\n' }, { action: 'key', combo: 'return' }, { action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'to-kim.odt' }, { action: 'key', combo: 'return' }]); assert.deepStrictEqual(p.saved, ['Letters/to-kim.odt']);
});

test('live: a folder that does not exist, or a window that has no such field, is told, and nothing is saved', async () => {
  const p = savePanel(); const said = await p.run([{ action: 'type', text: '/Users/alex/Nowhere/plan.odt' }, SAVE]); assert.match(said, /did not go to that path/); assert.deepStrictEqual([p.saved, p.go, p.name], [[], null, 'Untitled']);
  const q = savePanel({ keys: false, slash: false }); const no = await q.run([{ action: 'type', text: PLAN }, SAVE]); assert.match(no, /did not open in this window/); assert.deepStrictEqual([q.saved, q.name], [[], 'Untitled'], 'the name stands there as before');
});

test('live: a program that puts the ending behind the name itself does not get it twice', async () => {
  const p = savePanel({ auto: true }); await p.run([{ action: 'type', text: PLAN }, SAVE]); assert.deepStrictEqual(p.saved, ['Work/plan.odt']);
  const q = savePanel({ auto: true }); const said = await q.run([{ action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'to-kim.odt' }, SAVE]); assert.deepStrictEqual(q.saved, ['Documents/to-kim.odt']); assert.match(said, /without its ending/);
  const o = savePanel(); await o.run([{ action: 'key', combo: 'cmd+a' }, { action: 'type', text: 'to-kim.odt' }, SAVE]); assert.deepStrictEqual(o.saved, ['Documents/to-kim.odt'], 'everywhere else the name goes in as it was written');
});

test('live: a name alone in the field for the recipient is told as no address yet, also when other steps came after it; an address, a subject or a messenger is not', async () => {
  const run = async (label, words, name = 'Post') => {
    let value = ''; const u = ui({ app: { name, bundleId: 'org.example.post', pid: 7 }, title: 'New mail', controls: () => [{ role: 'AXTextField', title: label, value, focused: true, x: 100, y: 100, w: 300, h: 24 }, B('Bold', 100, 300)], onType: (t, x) => { value += t; x.changed(); }, onClick: (c, o, x) => x.changed() });
    await u.tools.call('swoopdive_start', { task: 'write to Ida' }); const r = await u.tools.call('swoopdive_steps', { steps: [{ action: 'type', text: words }, { action: 'click', name: 'Bold' }] }); await u.tools.call('swoopdive_stop', {}); return [value, /no address yet/.test(text(r)), !!r.isError];
  };
  assert.deepStrictEqual(await run('To', 'Ida Holm'), ['Ida Holm', true, false]); assert.deepStrictEqual(await run('An:', 'Ida Holm'), ['Ida Holm', true, false]);
  assert.deepStrictEqual(await run('To', 'ida@mail.example'), ['ida@mail.example', false, false]); assert.deepStrictEqual(await run('Subject', 'Ida Holm'), ['Ida Holm', false, false]); assert.deepStrictEqual(await run('To:', 'Ida Holm', 'Messages'), ['Ida Holm', false, false]);
});
test('names: what somebody said in quotation marks is no name', () => {
  const { namesIn } = require('../src/named');
  for (const s of ['Mr. Weber wrote “Tom, meeting with the client on Friday at 11. Are you there?”: put it into the calendar and save', 'Write "I will be there at five, thanks!" and save it', 'Schreib „Ich komme morgen um acht Uhr.“ und speichere', '写“我明天来。谢谢！”然后保存', 'लिखो “मैं कल सुबह आठ बजे आऊँगी।” और सहेजो']) assert.deepStrictEqual(namesIn(s), [], s);
  assert.deepStrictEqual(namesIn('Save it as "Dr. Moss, letters"'), ['Dr. Moss, letters']); assert.deepStrictEqual(namesIn('call it “Our Summer” and “What now?”'), ['Our Summer', 'What now?']); assert.deepStrictEqual(namesIn('export as "Report for the board 2026"'), ['Report for the board 2026']);
});
test('live: a name is told in a job of the user, not in one made of what others wrote while the user is away', async () => {
  const run = async (fence) => { const pc = computer({ controls: form(), deps: { fence } }); await pc.begin('export the poster as "fair_poster-v2"'); const r = await pc.do('click', { name: 'Export' }); await pc.end(); return r; }; 
  assert.strictEqual((await run(Object.assign(() => '', { on: () => false }))).ok, false, 'the user is here'); assert.strictEqual((await run(Object.assign(() => '', { on: () => true }))).ok, true, 'standby');
});
test('named: the field beside the button is told as what the file will be called; one elsewhere is not', () => {
  const { gaps, gapWords } = require('../src/named'); const at = (label, value, x, y) => ({ kind: 'field', label, value, enabled: true, frame: { x, y, w: 200, h: 26 } }); const go = { kind: 'button', label: 'Export', frame: { x: 330, y: 398, w: 90, h: 32 } };
  const words = (elements) => gapWords(gaps({ names: ['fair_poster-v2'], snap: { elements }, button: go }), 'Export'); const near = words([at('Heading', '', 100, 300), at('Poster name', 'Harvest Fair', 110, 400), go]);
  assert.match(near, /the field beside it, "Poster name", reads "Harvest Fair", and what comes out will be called that/); assert.match(near, /Put it into "Poster name"/); assert.doesNotMatch(near, /afterwards/);
  const far = words([at('Heading', '', 100, 300), go]); assert.doesNotMatch(far, /beside it/); assert.match(far, /asks for the name afterwards/);
});
test('named: pressed again while another name of the job stands beside the button, it is held once more; then the AI has its way', () => {
  const { gaps, gapWords } = require('../src/named'); const at = (label, value, x, y) => ({ kind: 'field', label, value, enabled: true, frame: { x, y, w: 200, h: 26 } }); const go = { kind: 'button', label: 'Export', frame: { x: 330, y: 398, w: 90, h: 32 } };
  const ask = (value, words, told) => gaps({ names: ['fair_poster-v2'], snap: { elements: [at('Heading', '', 100, 300), at('Poster name', value, 110, 400), go] }, button: go, told, words }); const job = 'title it Harvest Fair and export it as fair_poster-v2';
  let told = new Set(); assert.equal(ask('Harvest Fair', job, told).again, false); const second = ask('Harvest Fair', job, told); assert.equal(second.again, true); assert.match(gapWords(second, 'Export'), /still not pressed: "Poster name", right beside it, reads "Harvest Fair"/); assert.equal(ask('Harvest Fair', job, told), null, 'the third press goes through');
  told = new Set(); assert.ok(ask('untitled', job, told)); assert.equal(ask('untitled', job, told), null, 'what stands there comes from nobody: once is enough');
  told = new Set(); assert.ok(ask('Harvest Fair', job, told)); assert.equal(ask('fair_poster-v2', job, told), null, 'put right');
});
