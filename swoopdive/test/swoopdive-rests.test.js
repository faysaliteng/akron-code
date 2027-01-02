'use strict';
require('./helpers/seal');
/** "wait 2000" between two steps is at most that long: when the result of the last click stands there and all is at rest, the hands go on, as a person does. */
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T } = W; const k = W();
/** Clicks Save and then Home, with a wait between them; `after` changes the screen. → ms between the two clicks */
async function between(after, { wait = 2000, task = 'Save it', next = 'click Home', name = 'Save' } = {}) {
  const items = (...more) => [B(name, 200, 100), B('Home', 200, 300), ...more]; const w = k.screen(items(T('Letter', 400, 60))); w.onDid = (what, hit) => { if (what === 'click' && hit && hit.label === name) after(w, items); else w.touch(); };
  const f = k.claude([`click ${name}\nwait ${wait}\n${next}\n`, 'done | Saved.']); await k.claudeDriver(f, w.tools).run({ task, app: 'Shop' }); const at = (l) => (w.did.find((d) => d[1] === l) || [])[3]; return at('Home') - at(name);
}
const shows = (text, ms = 0) => (w, items) => { const f = () => w.set(items(T(text, 400, 60))); if (ms) setTimeout(f, ms); else f(); };
test('a wait between two steps ends when the result is there and rests', async () => { const ms = await between(shows('Saved')); assert.ok(ms > 150 && ms < 900, `${ms} ms`); });
test('while the page says that it is still at it, the hands wait on, and go on when it is done', async () => {
  const ms = await between((w, items) => { shows('Saving…')(w, items); shows('Saved', 1100)(w, items); }); assert.ok(ms >= 1100 && ms < 1950, `${ms} ms`);
  const bar = await between((w, items) => { w.set(items(T('Letter 2', 400, 60), { kind: 'progress indicator', label: 'Upload', value: '40', x: 400, y: 200 })); shows('All there', 1100)(w, items); }); assert.ok(bar >= 1100 && bar < 1950, `${bar} ms`);
});
test('a button that is greyed out after the click is still at work', async () => {
  const ms = await between((w) => { const all = (o) => [B('Save', 200, 100, o), B('Home', 200, 300), T('Two of three', 400, 60)]; w.set(all({ enabled: false })); setTimeout(() => w.set([...all({}), T('Saved', 400, 90)]), 1100); }); assert.ok(ms >= 1100 && ms < 1950, `${ms} ms`);
});
test('where nothing comes, the whole time is kept; also where the user speaks of seconds, and with a clock', async () => {
  const none = await between((w) => w.touch(), { wait: 1200 }); assert.ok(none >= 1200, `${none} ms`); const said = await between(shows('Saved'), { wait: 1200, task: 'Save it, wait 1 second and go home' }); assert.ok(said >= 1200, `${said} ms`);
  const clock = await between(shows('0:01'), { wait: 1200, name: 'Start recording' }); assert.ok(clock >= 1200, `${clock} ms`);
});
