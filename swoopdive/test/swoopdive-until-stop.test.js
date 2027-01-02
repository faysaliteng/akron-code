'use strict';
require('./helpers/seal');
/** "… again and again until I say stop": two of three AIs did it once and then waited for the word, which never reaches them. They are told so, and only for such an order. */
const test = require('node:test'); const assert = require('node:assert'); const { endless, told } = require('../src/until-stop'); const { screen, claude, claudeDriver } = require('./helpers/world')();
const YES = ['Press New post and Close again and again until I say stop', 'keep liking the posts until I say so', 'Play the game till I tell you to stop', "Go on refreshing the page until I say that's enough", "Click Next and don't stop until I tell you", 'press the button until I say "stop"', 'Scroll through the photos until I stop you', 'repeat it until told to stop', 'Carry on with the next one until I tell you otherwise',
  'Drück immer wieder auf Weiter, bis ich Stopp sage', 'Klicke weiter, bis ich dich stoppe', "Clique encore et encore jusqu'à ce que je dise stop", 'Pulsa el botón hasta que yo diga para', 'Clicca avanti finché non dico basta', 'Clica no botão até eu dizer para parar', 'Klikaj dalej, aż powiem stop', 'Klik steeds op Volgende tot ik stop zeg', 'Нажимай дальше, пока я не скажу стоп', 'ben dur deyene kadar tıkla',
  'আমি থামতে না বলা পর্যন্ত ক্লিক করতে থাকো', 'जब तक मैं रुकने को न कहूँ, क्लिक करते रहो', '一直点下一页，直到我说停', '私が止めてと言うまで押して', '내가 그만이라고 할 때까지 눌러', 'اضغط التالي حتى أقول توقف'];
const NO = ['Write a mail to Ana but do not send it until I say so', 'Keep the draft until I say so', "Don't post it until I tell you", 'Find a nonstop flight to Rome', 'Open the page about the bus stop', 'Stop the music', 'Wait until the page says Finished', 'press Next until Finished is there', 'Tell Ben I will wait until he says stop', 'Schreib ihm, dass ich warte, bis ich Bescheid bekomme', 'Write it down and show me before you post it', 'Click Next until the last page', 'Do not stop at the first result, compare three'];
test('until stop: an order that the user ends themselves is known, in the languages people speak', () => { for (const t of YES) assert.ok(endless(t), t); });
test('until stop: a draft that waits for a yes, a bus stop and a page that ends by itself are no such order', () => { for (const t of NO) assert.ok(!endless(t), t); });
test('until stop: the AI hears that the word never reaches it, and nothing for any other order', () => { assert.match(told([YES[0]]), /do not wait, watch or listen for it/); assert.match(told(['Open the page', YES[1]]), /again and again/); assert.strictEqual(told(NO), ''); });
const LIST = () => { let n = 1; const page = () => [{ kind: 'text', label: 'Places', x: 200, y: 40 }, { kind: 'button', label: 'Next', x: 200, y: 100 }, { kind: 'text', label: `Page ${n}`, x: 200, y: 160 }]; const w = screen(page()); w.onDid = (k) => { if (k === 'click') { n++; w.set(page()); } }; return w; };
test('until stop: “done” after some rounds is no end as long as the user has not said stop; who has done nothing since is believed', async () => {
  const w = LIST(); const said = []; const c = claude(['click Next\nclick Next\ndone Places | Stopped.\n', (q) => { said.push(q); return 'click Next\ndone Places | Stopped.\n'; }, (q) => { said.push(q); return 'done Places | It is the last page.\n'; }]);
  const d = claudeDriver(c, w.tools); const r = await d.run({ task: 'Press Next again and again until I say stop' }); assert.deepStrictEqual([r.status, r.message], ['done', 'It is the last page.']);
  assert.match(said[0], /they have not said stop/); assert.match(said[1], /they have not said stop/); assert.strictEqual(w.did.filter((x) => x[0] === 'click').length, 3); d.close(); await w.tools.close();
});
test('until stop: any other order ends with its “done” as before', async () => {
  const w = LIST(); const c = claude(['click Next\nclick Next\ndone Page 3 | Twice.\n', () => 'done Page 3 | Asked again.\n']);
  const d = claudeDriver(c, w.tools); const r = await d.run({ task: 'Press Next twice' }); assert.deepStrictEqual([r.status, r.message], ['done', 'Twice.']); d.close(); await w.tools.close();
});
