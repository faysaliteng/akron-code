'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 82 F46 (hand test 4 Dec, by 13:29): the Remote page drew a reply's markdown table as its raw
// lines ("| File | Sub-agent model | Line count |", "|---|---|---|"). The renderer is a browser
// module, so its rendering part (from `const esc` to `const ago`) is run here on its own.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function loadMd() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'website', 'public', 'remote', 'remote.js'), 'utf8');
  const start = src.indexOf('const esc =');
  const end = src.indexOf('const ago =');
  assert.ok(start > 0 && end > start, 'the rendering part is found');
  const body = src.slice(start, end).replace(/^export /gm, '');
  // eslint-disable-next-line no-new-func
  return new Function(`${body}\nreturn md;`)();
}

test('F46: a table from a reply is drawn as a table, with its inline code', () => {
  const md = loadMd();
  const html = md('Both ran:\n\n| File | Sub-agent model | Line count |\n|---|---|---|\n| `README.md` | haiku | 3 |\n| `tip.js` | sonnet | 8 |\n\nDone.');
  assert.match(html, /<div class="md-table"><table><thead><tr><th>File<\/th><th>Sub-agent model<\/th><th>Line count<\/th><\/tr><\/thead>/);
  assert.match(html, /<tr><td><code>README\.md<\/code><\/td><td>haiku<\/td><td>3<\/td><\/tr>/);
  assert.match(html, /<tr><td><code>tip\.js<\/code><\/td><td>sonnet<\/td><td>8<\/td><\/tr><\/tbody><\/table><\/div>/);
  assert.doesNotMatch(html, /\|---/);
  assert.match(html, /<p>Both ran:<\/p>/);
  assert.match(html, /<p>Done\.<\/p>$/);
});

test('F46: alignment, escaped pipes, short rows and no outer pipes', () => {
  const md = loadMd();
  const html = md('Name | Count | Note\n:--- | ---: | :---:\na \\| b | 2 | x\nc | 4\n');
  assert.match(html, /<th>Name<\/th><th class="al-r">Count<\/th><th class="al-c">Note<\/th>/);
  assert.match(html, /<td>a \| b<\/td><td class="al-r">2<\/td><td class="al-c">x<\/td>/);
  assert.match(html, /<td>c<\/td><td class="al-r">4<\/td><td class="al-c"><\/td>/, 'a short row is padded');
});

test('F46: things that are not tables stay as they were', () => {
  const md = loadMd();
  assert.strictEqual(md('a | b\nnext line'), '<p>a | b</p><p>next line</p>', 'a pipe in a sentence');
  assert.strictEqual(md('Above\n---\nBelow'), '<p>Above</p><p>---</p><p>Below</p>', 'a dash line without pipes');
  assert.doesNotMatch(md('| a | b |\n|---|\n| 1 | 2 |'), /<table>/, 'a dash row with another cell count');
  assert.match(md('```\n| a | b |\n|---|---|\n```'), /^<pre><code>\| a \| b \|\n\|---\|---\|<\/code><\/pre>$/, 'inside a code fence');
  assert.match(md('<b>x</b> | y\n---|---\n1|2'), /<th>&lt;b&gt;x&lt;\/b&gt;<\/th>/, 'cells are escaped');
});

test('F51: a <br> in a reply (a table cell with two lines) is a line break, as on the computer; nothing else is', () => {
  const md = loadMd();
  const html = md('| Command | Exact error |\n|---|---|\n| `ls /var/root` | `The user declined Bash in Akron.` |\n| `cat no-such-file.txt` | `Exit code 1`<br>`cat: no-such-file.txt: No such file or directory` |');
  assert.match(html, /<td><code>Exit code 1<\/code><br><code>cat: no-such-file\.txt: No such file or directory<\/code><\/td>/);
  assert.doesNotMatch(html, /&lt;br/);
  assert.strictEqual(md('one<br/>two<BR />three'), '<p>one<br>two<br>three</p>', 'the spellings of the tag');
  assert.strictEqual(md('`a<br>b`'), '<p><code>a&lt;br&gt;b</code></p>', 'inside inline code it stays as typed');
  assert.strictEqual(md('```\na<br>b\n```'), '<pre><code>a&lt;br&gt;b</code></pre>', 'and inside a code fence');
  assert.strictEqual(md('<br onclick="x()"> <br class=a>'), '<p>&lt;br onclick=&quot;x()&quot;&gt; &lt;br class=a&gt;</p>', 'never with attributes');
  assert.strictEqual(md('<b>x</b><script>y</script>'), '<p>&lt;b&gt;x&lt;/b&gt;&lt;script&gt;y&lt;/script&gt;</p>', 'other tags stay text');
});

test('F47: the chat settings button shows no mode until the chat\'s own settings arrive', () => {
  const root = path.join(__dirname, '..', 'website', 'public', 'remote');
  const src = fs.readFileSync(path.join(root, 'remote.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<span id="setLabel"><\/span>/, 'no "Auto" in the page before a chat loads');
  assert.match(src, /function labelFor\(st\) \{[^}]*if \(!st\) return '';/);
  const open = src.slice(src.indexOf('async function openChat('), src.indexOf("show('chat');", src.indexOf('async function openChat(')));
  assert.match(open, /state\.settings = null; showSetting\(null\);/, 'opening a chat clears the last chat\'s label');
  assert.match(src, /if \(state\.convId === id\) \{ state\.settings = st; showSetting\(st\); \}/, 'a late answer for another chat is dropped');
});

// Item 100 (hand test 4 Dec 23:47): a reply "- [x] Mould waxed\n- [ ] Resin mixed" read on the phone as raw
// "[x] Mould waxed" and "[ ] Resin mixed" with list dots. A task item now gets a box and no dot.
test('item 100: a task list is drawn with boxes, ticked or not; other list items are unchanged', () => {
  const md = loadMd();
  const html = md('- [x] Mould waxed\n- [ ] Resin mixed\n- plain item\n- [X] `tip.js` done');
  assert.match(html, /^<ul><li class="task"><input type="checkbox" disabled checked aria-label="Done"> Mould waxed<\/li>/);
  assert.match(html, /<li class="task"><input type="checkbox" disabled aria-label="Not done"> Resin mixed<\/li>/);
  assert.match(html, /<li>plain item<\/li>/);
  assert.match(html, /<li class="task"><input type="checkbox" disabled checked aria-label="Done"> <code>tip\.js<\/code> done<\/li><\/ul>$/);
  assert.doesNotMatch(html, /\[x\]|\[ \]/i);
  assert.match(md('* [ ] a\n• [x] b'), /<li class="task"><input type="checkbox" disabled aria-label="Not done"> a<\/li><li class="task"><input type="checkbox" disabled checked aria-label="Done"> b<\/li>/);
  assert.match(md('- [link text](https://x.dev)'), /<li>/, 'a link at the start of an item is not a task');
});
