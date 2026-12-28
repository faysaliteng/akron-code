'use strict';
// The second half of electron/perf-probe.js, on with AKRON_PERF_SCENES=1: how long a person waits who has a lot of data.
// The person is made up by scripts/perf/big-user.js: one chat of 2,000 messages, hundreds of others, a project of 50,000
// files. Everything is done in the visible page, by the clicks and letters a person would use, and every time ends with
// the picture (the frame that shows the result has been drawn), not with an event. The scripts are fixed here; nothing
// that comes from outside is run. scripts/perf/scenes.js starts the app and judges.
const BIG = {
  long: { title: 'The very long chat', messages: 2000, last: 'This is the last line of the very long chat.' },
  small: { title: 'A short chat', last: 'Short and done.' },
  rare: { word: 'marmalade', title: 'Breakfast ideas' },
  project: { files: 50000, top: 'part-000', open: 'aaa-start.js', deep: 'needle-of-the-haystack.js', text: 'const start = 1;' },
};
const LETTERS = 40;

const HELP = `
const drawn = () => new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => r(performance.now()); c.port2.postMessage(0); }));
const rest = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 60000) => { const end = performance.now() + ms; for (;;) { if (f()) return drawn(); if (performance.now() > end) throw new Error('not in ' + ms + ' ms: ' + what); await new Promise((r) => requestAnimationFrame(r)); } };
const seen = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight; };
const leaf = (text, within = document) => { const w = document.createTreeWalker(within === document ? document.body : within, NodeFilter.SHOW_TEXT); for (let n; (n = w.nextNode());) if (n.data.trim() === text && seen(n.parentElement)) return n.parentElement; return null; };
const click = (e) => { const r = e.getBoundingClientRect(); const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }; for (const [k, t] of [[PointerEvent, 'pointerdown'], [MouseEvent, 'mousedown'], [PointerEvent, 'pointerup'], [MouseEvent, 'mouseup'], [MouseEvent, 'click']]) e.dispatchEvent(new k(t, o)); };
const context = (e, text) => { const c = e.editContext; if (!c || typeof TextUpdateEvent !== 'function') return false; const a = Math.min(c.selectionStart, c.selectionEnd); const b = Math.max(c.selectionStart, c.selectionEnd); const at = a + text.length; c.updateText(a, b, text); c.updateSelection(at, at); c.dispatchEvent(new TextUpdateEvent('textupdate', { updateRangeStart: a, updateRangeEnd: b, text, selectionStart: at, selectionEnd: at })); return true; };
const write = (e, text) => { e.focus(); if (context(e, text)) return; if (!document.execCommand('insertText', false, text)) throw new Error('typing refused'); };
const lastMessage = () => { const all = document.querySelectorAll('.msg[data-msg-id]'); return all[all.length - 1]; };
const shows = (text) => { const m = lastMessage(); return m && m.textContent.includes(text) && seen(m); };
const composer = () => document.querySelector('textarea[aria-label=Message]');
const list = '.sidebar';
const open = async (title, last) => { await until(() => leaf(title, document.querySelector(list) || document), title + ' in the list'); await rest(300); const t = performance.now(); click(leaf(title, document.querySelector(list) || document)); return (await until(() => shows(last), title + ' open')) - t; };
const letters = async (write1, has) => { const ms = []; for (let i = 0; i < ${LETTERS}; i++) { await rest(90); await drawn(); const c = 'abcdefghij'[i % 10]; const t = performance.now(); write1(c); ms.push(Math.round(((await until(() => has(i + 1), 'letter ' + (i + 1), 10000)) - t) * 10) / 10); } return ms; };
`;
const B = JSON.stringify(BIG);
const inPage = (body) => `(async () => { ${HELP} const B = ${B}; ${body} })()`;

/** name -> what runs in the page; each gives a number of ms or a list of them. In this order. */
const SCENES = {
  // A chat of 2,000 messages: click in the list until its last message is on the screen. First, and after another chat.
  longChat: inPage('await until(composer, "the chat page"); return open(B.long.title, B.long.last);'),
  // Its beginning comes in above the last messages: when all are there, the chat still stands at its end (pixels away from it).
  staysAtEnd: inPage('const c = [...document.querySelectorAll(".chat")].find((e) => e.clientHeight > 0); await until(() => c.querySelectorAll(".msg[data-msg-id]").length >= B.long.messages, "all messages of the long chat", 40000); await rest(1200); return Math.max(0, Math.round(c.scrollHeight - c.scrollTop - c.clientHeight));'),
  longChatAgain: inPage('await open(B.small.title, B.small.last); await rest(500); return open(B.long.title, B.long.last);'),
  // A letter in the message field, with that chat open above it.
  chatLetters: inPage('const e = composer(); e.focus(); const n = e.value.length; const ms = await letters((c) => write(e, c), (k) => e.value.length === n + k); e.select(); document.execCommand("delete"); return ms;'),
  // Search in all chats: the word is typed, until the chat it is in stands among the results.
  search: inPage('const field = () => document.querySelector(".searchview .search-input"); if (!field()) { const b = [...document.querySelectorAll("button.icon-btn")].find((e) => /^Search/.test(e.title || "") && seen(e)); if (!b) throw new Error("no search button"); click(b); } await until(field, "the search page"); await rest(500); const t = performance.now(); write(field(), B.rare.word); return (await until(() => [...document.querySelectorAll(".searchview .search-hit")].some((e) => e.textContent.includes(B.rare.title)), "the chat among the results")) - t;'),
  // The project of 50,000 files: click on IDE until its folders are there; then a file deep inside by name.
  project: inPage('const b = [...document.querySelectorAll("button,[role=tab]")].find((e) => (e.innerText || "").trim() === "IDE" && seen(e)); if (!b) throw new Error("no IDE button"); const t = performance.now(); click(b); return (await until(() => leaf(B.project.top) && leaf(B.project.open), "the folders of the project")) - t;'),
  findFile: inPage('const mac = /Mac/.test(navigator.platform); const t0 = performance.now(); const field = () => document.querySelector(".ide-quickopen-in"); (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", keyCode: 80, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true, composed: true })); await until(field, "the box for files", 10000); write(field(), B.project.deep.slice(0, 16)); const r = (await until(() => [...document.querySelectorAll(".ide-quickopen-row")].some((e) => e.textContent.includes(B.project.deep)), "the file deep inside")) - t0; field().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true })); return r;'),
  openFile: inPage('await rest(500); const t = performance.now(); click(leaf(B.project.open)); return (await until(() => [...document.querySelectorAll(".monaco-editor .view-line")].some((e) => e.textContent.replace(/\\u00a0/g, " ").includes(B.project.text)), "the file in the editor")) - t;'),
  // A letter in the editor. The letters are taken back at the end: a file with changes would hold back the reload that follows
  // (the app asks first), and the measurement would wait for ever.
  editorLetters: inPage('await rest(1500); const e = document.querySelector(".monaco-editor textarea.inputarea, .monaco-editor .native-edit-context"); if (!e) throw new Error("no editor to type into"); e.focus(); const line = () => (document.querySelector(".monaco-editor .view-line") || { textContent: "" }).textContent.length; const n = line(); const ms = await letters((c) => write(e, c), (k) => line() === n + k); const mac = /Mac/.test(navigator.platform); for (let i = 0; i < 90 && line() > n; i++) { e.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", keyCode: 90, which: 90, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true })); await rest(25); } if (line() > n) throw new Error("the letters could not be taken back"); await rest(300); return ms;'),
};

/** All scenes in turn. A scene that fails says why; the others still run. */
async function run(evaluate, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), limitMs = 60000, out = {}, failed = async () => {} } = {}) {
  for (const [name, script] of Object.entries(SCENES)) {
    let t = null;
    const late = new Promise((_, no) => { t = setTimeout(() => no(new Error(`no answer in ${limitMs} ms`)), limitMs); });
    try { out[name] = { ms: await Promise.race([evaluate(script), late]) }; } catch (e) { out[name] = { error: String((e && e.message) || e).split('\n')[0] }; await Promise.race([failed(name).catch(() => {}), sleep(5000)]); }
    clearTimeout(t);
    await sleep(800);
  }
  return out;
}

module.exports = { BIG, SCENES, run };
