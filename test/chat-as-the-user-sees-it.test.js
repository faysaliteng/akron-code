'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 25 Dec 2026, the chat before 1.8.67, looked at in a hidden window with made-up chats: pictures past the edge, a step that
// ran for ever in an old chat, "This reply failed" stuck to the last line, a "·" with nothing behind it, counters, tools without
// words, Arabic laid out as English, and a chat with 400 messages that took a third of a second and more to open.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { miniReact, loadWith } = require('./helpers/fix65-mini-react.js');
const { readAppCss } = require('./helpers/app-css.js');
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const load = (rel) => {
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'automatic', external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.js': 'jsx', '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const draw = (Comp, props) => require('react-dom/server').renderToStaticMarkup(require('react').createElement(Comp, props));
const words = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const COUNTER = /\d+\s*(?:\/|of)\s*\d+/;

test('pictures of an answer and attached pictures stay inside the chat', () => {
  const css = readAppCss();
  assert.match(css, /\.md img \{ max-width: 100%; height: auto; \}/);
  assert.match(css, /\.msg-image \{ margin: 0; min-width: 0; max-width: min\(420px, 100%\); \}/);
});

test('a finished reply has no step that still runs', () => {
  const { settledTools } = load('src/hooks/useSessionRuns.js');
  const done = [{ id: 'a', name: 'Read', status: 'done', result: 'x' }];
  assert.strictEqual(settledTools(done), done, 'the same list, so nothing is drawn again');
  const out = settledTools([...done, { id: 'b', name: 'Bash', status: 'running', args: { command: 'npm test' } }]);
  assert.deepEqual(out.map((t) => t.status), ['done', 'error']);
  assert.match(out[1].result, /^Interrupted before/);
  assert.strictEqual(settledTools(undefined), undefined);
  const app = read('src', 'App.jsx');
  assert.match(app, /<SegmentView segments=\{m\.segments\} tools=\{settledTools\(m\.tools\)\} \/>/);
  assert.match(app, /<ToolGroup rows=\{settledTools\(m\.tools\)\} \/>/);
});

test('"This reply failed" is a paragraph of its own under the last words', () => {
  const { buildCommittedAssistantMessage } = load('src/hooks/useSessionRuns.js');
  const { tidySegments } = load('src/utils/toolGroup.js');
  const m = buildCommittedAssistantMessage({ live: { content: 'I will look.', tools: [], segments: [{ type: 'text', text: 'I will look.' }] } }, 'No connection');
  const segs = tidySegments(m.segments);
  assert.equal(segs.length, 1, 'one text, so the paragraphs keep their gap');
  assert.match(segs[0].text, /^I will look\.\n\n.*This reply failed:\*\* No connection$/s);
});

test('no net is told in words, with the code in brackets', () => {
  const { humanizeLLMError: say } = require('../electron/llm-helpers.js');
  const dns = Object.assign(new Error('getaddrinfo ENOTFOUND api.example.com'), { code: 'ENOTFOUND' });
  const inside = (cause) => Object.assign(new TypeError('fetch failed'), { cause });
  const wants = 'No connection to api.example.com (ENOTFOUND). Check the internet connection, then try again.';
  assert.equal(say(dns), wants);
  assert.equal(say(inside(dns)), wants);
  assert.equal(say(inside(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' }))), 'Nothing answers at 127.0.0.1:11434 (ECONNREFUSED). Start the local model server, then try again.');
  assert.equal(say(new Error('terminated')), 'The connection to the provider broke off. Try again.');
  assert.equal(say(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })), 'The connection to the provider broke off (ECONNRESET). Try again.');
  assert.equal(say(new TypeError('fetch failed')), 'No connection to the provider. Check the internet connection, then try again.');
  assert.equal(say(new Error('Terminated by policy: fetch failed for tool x')), 'Terminated by policy: fetch failed for tool x', "a provider's own words stay");
  assert.equal(say(new Error(wants + ' (gave up after 8 attempts)')), wants + ' (gave up after 8 attempts)', 'said once more, it stays the same');
});

test('a turn that could not start says why once: in the chat, not in a banner too', () => {
  const app = read('src', 'App.jsx');
  assert.equal(app.split("commitSessionLive(convId, runId, cleanErr(started.error || 'The provider rejected this run.'));").length, 3, 'send and retry');
  assert.doesNotMatch(app, /setError\(cleanErr\(started\.error/);
  assert.match(app, /swarm: sessSwarm,\n\s+\}\)\.catch\(\(e\) => \(\{ ok: false/, 'a retry that could not start does not think for ever');
  assert.match(app, /const inChat = failRunId && commitSessionLive\([^\n]+\n\s+if \(!inChat && convId === activeIdRef\.current\) setError\(/);
});

test('a reply whose tokens nobody told has no lone "·" in its footer', () => {
  const { TokenUsageChip } = load('src/components/chat/TokenUsageChip.jsx');
  assert.equal(draw(TokenUsageChip, { m: { model: 'x', turnUsage: { total: 0 } }, lead: '·' }), '');
  assert.match(draw(TokenUsageChip, { m: { model: 'x', turnUsage: { total: 1200, prompt: 1000, completion: 200 } }, lead: '·' }), /^·<span/);
});

test('no "1 of 4" and no "2/2" in the chat', () => {
  const { swarmHeadline } = load('src/utils/liveStatus.js');
  const team = [{ name: 'Mila', status: 'running' }, { name: 'Ben', status: 'done' }, { name: 'Ida', status: 'error' }];
  assert.equal(swarmHeadline({ phase: 'dispatch' }, team).label, '1 agent working · 1 failed');
  assert.equal(swarmHeadline({ phase: 'dispatch' }, [{ name: 'Ben', status: 'done' }, { name: 'Ida', status: 'queued' }]).label, 'Waiting for the agents');
  const { goalLabel, goalPrompt } = load('src/utils/goals.js');
  const goal = { objective: 'Add dark mode', status: 'active', continuations: 3 };
  assert.equal(goalLabel(goal), 'Goal · working');
  assert.doesNotMatch(goalPrompt(goal), COUNTER);
  const QuestionDock = load('src/components/QuestionDock.jsx').default;
  const asked = words(draw(QuestionDock, { queue: [{ id: 'q', questions: [{ id: 'a', header: 'Colour', question: 'Which colour?', options: [{ label: 'Green' }] }, { id: 'b', header: 'Size', question: 'Which size?', options: [{ label: 'Small' }] }] }] }));
  assert.match(asked, /1\. Colour.*2\. Size.*Which colour\?/, 'the steps are there by name');
  assert.doesNotMatch(asked, COUNTER);
  assert.doesNotMatch(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /Team of \$\{workers\.length\} · \$\{done\}/);
});

test('the line over several steps says what each tool did, in words', () => {
  const { doneInWords } = load('src/utils/appHelpers.jsx');
  const { describeGroup } = load('src/utils/toolGroup.js');
  const row = (name) => ({ name, status: 'done', args: {} });
  assert.equal(describeGroup([row('Bash'), row('browser_click'), row('mcp__github__create_issue')], doneInWords).text, 'Ran 1 command, clicked in the page, used github · create issue');
  assert.equal(describeGroup([row('mcp__computer__swoopdive'), row('mcp__computer__swoopdive')], doneInWords).text, 'Used SwoopDive');
  assert.equal(describeGroup(['browser_click', 'browser_scroll', 'Skill', 'verify_ui', 'browser_press'].map(row), doneInWords).text, 'Clicked in the page, scrolled the page, loaded a skill, and more');
  for (const n of ['GenerateImage', 'EditImage', 'ReadDocument', 'GenerateDocument', 'Swarm', 'rea', 'mcp__rea__open_binary', 'Artifact', 'ToolSearch', 'exitPlanMode', 'ext_browser', 'memory_add']) assert.match(doneInWords(n), /^[a-z]+ [A-Za-z ]+$/, n);
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /describeGroup\(rows, doneInWords\)/);
});

test('the "Thought" line tells a screen reader whether it is open', () => {
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /className="think-head" aria-expanded=\{open\}/);
});

test('Arabic and Hebrew blocks take their direction from their own words, other messages stay as they are', () => {
  const src = read('src', 'utils', 'appHelpers.jsx');
  const block = src.slice(src.indexOf('const RTL_RE = '), src.indexOf('export function mdAfterSanitizeAttributes')).replace(/^export /gm, '');
  const { giveDirection, RTL_RE } = new Function(`${block}\nreturn { giveDirection, RTL_RE };`)();
  const node = (tag, up, attrs = {}) => ({ nodeName: tag.toUpperCase(), parentNode: up, className: attrs.class || '', attrs, getAttribute(n) { return this.attrs[n] || null; }, setAttribute(n, v) { this.attrs[n] = v; } });
  const dirOf = (tag, up, attrs) => { const n = node(tag, up, attrs); giveDirection(n, tag); return n.attrs.dir; };
  const body = node('body', null);
  for (const t of ['p', 'ul', 'ol', 'h2', 'blockquote']) assert.equal(dirOf(t, body), 'auto', t);
  assert.equal(dirOf('table', node('div', body, { class: 'md-table' })), 'auto');
  assert.equal(dirOf('p', node('li', node('ul', body))), undefined, 'inside a list the list decides: a block with its own direction does not count for the one around it');
  assert.equal(dirOf('code', node('p', body)), 'ltr');
  assert.equal(dirOf('p', body, { dir: 'rtl' }), 'rtl');
  assert.ok(RTL_RE.test('مرحبا') && RTL_RE.test('שלום') && !RTL_RE.test('Grüße, 你好, привет'));
  assert.match(src, /if \(ownDirection\) giveDirection\(node, tag\);/);
  assert.match(src, /ownDirection = RTL_RE\.test\(html\) \|\| uiIsRtl\(\);\n\s+try \{ return restoreMathSafe/);
});

const tailHook = () => {
  const react = miniReact(); react.startTransition = (f) => f();
  const jobs = []; const timers = { setTimeout: (f) => { jobs.push(f); return jobs.length; }, clearTimeout: (n) => { jobs[n - 1] = null; } };
  const mod = loadWith(react, 'src/hooks/useChatTail.js', timers);
  const h = react.renderHook((p) => mod.useChatTail(p.id, p.n, p.all), { id: 'a', n: 400, all: false });
  const next = () => { const f = jobs.splice(0).filter(Boolean); f.forEach((x) => x()); h.rerender(); return f.length; };
  return { h, next, mod };
};

test('a long chat opens with its last messages, the earlier ones follow, and nothing hides again', () => {
  const { h, next, mod } = tailHook();
  assert.equal(h.result, 400 - mod.TAIL_FIRST);
  let steps = 0; let last = h.result;
  while (next()) { steps += 1; assert.ok(h.result < last, 'every step draws more'); last = h.result; assert.ok(steps < 50); }
  assert.equal(h.result, 0);
  assert.equal(h.rerender({ id: 'a', n: 460, all: false }), 0, 'messages that come later do not hide the first ones');
  assert.equal(h.rerender({ id: 'b', n: 400, all: false }), 400 - mod.TAIL_FIRST, 'another chat opens at its end');
  assert.equal(h.rerender({ id: 'b', n: 400, all: true }), 0, 'a message is looked for: all are there at once');
  assert.equal(h.rerender({ id: 'b', n: 400, all: false }), 0, 'and they stay');
  assert.equal(h.rerender({ id: 'c', n: 3, all: false }), 0);
  assert.match(read('src', 'App.jsx'), /drawAll=\{Boolean\(pendingScroll\)\}/);
});

test('a long chat that was left while its beginning still came in opens at its end again, not with all that had been drawn', () => {
  const { h, next, mod } = tailHook();
  next(); next(); next(); // 400 messages, 24 + 3 x 40 of them drawn
  assert.equal(h.result, 400 - mod.TAIL_FIRST - 3 * mod.TAIL_STEP);
  assert.equal(h.rerender({ id: 'b', n: 3, all: false }), 0);
  assert.deepStrictEqual([mod.nextStep(40, 200), mod.nextStep(20, 45), mod.nextStep(6, 200), mod.nextStep(5, 10), mod.nextStep(40, 10)], [20, 20, 5, 10, 40], 'a slow computer gets fewer at a time');
  assert.equal(h.rerender({ id: 'a', n: 400, all: false }), 400 - mod.TAIL_FIRST);
  assert.ok(next(), 'and its earlier messages follow'); assert.equal(h.result, 400 - mod.TAIL_FIRST - mod.TAIL_STEP);
});

test('a message is held back by React.memo: its handlers stay the same and call today\'s one', () => {
  const react = miniReact();
  const { useSteadyHandlers } = loadWith(react, 'src/hooks/useChatTail.js');
  const said = [];
  const h = react.renderHook((p) => useSteadyHandlers({ copy: (x) => said.push([p.v, x]), missing: undefined }), { v: 1 });
  const first = h.result.copy;
  h.rerender({ v: 2 });
  assert.strictEqual(h.result.copy, first);
  first('m');
  assert.deepEqual(said, [[2, 'm']]);
  assert.equal(h.result.missing, undefined);
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  const line = views.split('\n').find((l) => /messages\.map\(\(m, i\) => \(i < from/.test(l));
  assert.match(line, /\{\.\.\.steady\}/);
  assert.match(views, /const drawnMessages = useMemo\(\s*\(\) => MessageComponent && inPacks\(messages\.map/, 'and the list itself is made only when something in it changed');
  assert.match(views, /tasksAtEnd, uiSettings, clock, \.\.\.Object\.values\(steady\)\]/);
  assert.doesNotMatch(line, /=>[^(]*onTogglePane|=\{copyMessage\}/, 'no handler made anew in the row');
});

test('the size of a long chat is counted once, not six times on every update', () => {
  const { jsonChars, estimateConvBaselineTokens } = load('src/utils/appHelpers.jsx');
  let written = 0;
  const step = (i) => ({ id: 's' + i, name: 'Bash', args: { command: 'ls "a"' }, toJSON() { written += 1; return { id: 's' + i, result: 'x"y"\n'.repeat(i) }; } });
  for (const list of [[], [step(1)], [step(1), step(2), step(3)], [null, 3, step(4)]]) assert.equal(jsonChars(list), JSON.stringify(list).length);
  const tools = Array.from({ length: 50 }, (_, i) => step(i));
  const conv = { messages: [{ role: 'assistant', content: 'Hello', tools }] };
  written = 0;
  const first = estimateConvBaselineTokens(conv, {});
  for (let i = 0; i < 6; i += 1) assert.equal(estimateConvBaselineTokens(conv, {}), first);
  assert.equal(written, 50);
});

test('between two steps the live line keeps its place, so the plan under it does not hop', () => {
  const { stepJustEnded } = load('src/utils/toolResultText.js');
  const { LiveToolActivityCard } = load('src/components/LiveProgress.jsx');
  const { describeTool } = load('src/utils/appHelpers.jsx');
  const Icon = () => null;
  const step = { id: 'b1', name: 'Bash', status: 'done', args: { command: 'npm test' } };
  const list = { id: 'l1', name: 'TodoWrite', status: 'done', args: { todos: [] } };
  const live = (...segments) => ({ tools: [step, list], segments });
  assert.equal(stepJustEnded(live({ type: 'text', text: 'First I look.' }, { type: 'tools', ids: ['b1'] })), step);
  assert.equal(stepJustEnded(live({ type: 'tools', ids: ['b1'] }, { type: 'text', text: '\n' })), step, 'an empty line is no text yet');
  assert.equal(stepJustEnded(live({ type: 'tools', ids: ['b1'] }, { type: 'text', text: 'Now the answer.' })), null, 'text is written: no gap above it');
  assert.equal(stepJustEnded(live({ type: 'tools', ids: ['l1'] })), null, 'its own list never had a line');
  assert.equal(stepJustEnded({}), null);
  const kept = draw(LiveToolActivityCard, { tools: [step], ended: step, describeTool, Icon });
  assert.match(kept, /is-between/); assert.match(kept, /aria-hidden="true"/); assert.equal(words(kept), '');
  assert.equal(draw(LiveToolActivityCard, { tools: [step], ended: null, describeTool, Icon }), '');
  assert.match(readAppCss(), /\.live-tool-card\.is-between \{ visibility: hidden; \}/);
});

test('the live lines name a step in words while its call is still being written', () => {
  const { LiveToolActivityCard, StickyLiveToolBar } = load('src/components/LiveProgress.jsx');
  const { describeTool } = load('src/utils/appHelpers.jsx');
  const Icon = () => null;
  for (const name of ['mcp__swoopdive__app_state', 'NotebookEdit', 'apply_patch', 'read_file']) {
    const said = [draw(LiveToolActivityCard, { tools: [], streamingTool: { name, bytes: 900 }, describeTool, Icon }),
      draw(StickyLiveToolBar, { live: { tools: [], streamingTool: { name } }, describeTool, Icon })].map(words);
    for (const s of said) assert.ok(s && !s.includes(name) && !/__|_file|_patch/.test(s), `${name} reads "${s}"`);
  }
});

test('the message box writes each line in its own direction', () => {
  const rule = (/\.composer textarea \{[^}]*\}/.exec(readAppCss()) || [''])[0];
  assert.match(rule, /unicode-bidi: plaintext;/);
});

test('the list of chats folds when a side pane would stand past the edge of the window, also a list the user made wider', () => {
  const { paneIsTight } = load('src/utils/narrowWindow.js');
  const win = (innerWidth, dock) => ({ innerWidth, localStorage: { getItem: () => dock || null } });
  for (const w of [760, 800, 935]) assert.equal(paneIsTight(win(w), 256), true, w + ' px');
  assert.equal(paneIsTight(win(936), 256), false, 'list, talk and pane fit side by side');
  assert.equal(paneIsTight(win(700), 256), false, 'the narrow window has a layout of its own');
  assert.equal(paneIsTight(win(1000), 400), true, 'a list the user made wider');
  assert.equal(paneIsTight(win(800, 'bottom'), 256), false, 'a pane under the talk needs no room beside it');
  assert.match(read('src', 'App.jsx'), /usePaneTight\(sessionPane\.type, clampSidebar\(settings\.sidebarWidth\)\)/);
});

// Until 25 Dec 2026 the buttons took a second line there, so that the message could be read; now they are two small keys and the
// words "Send now" go first (test/narrow-calm.test.js measures it in the built page).
test('a queued message is one line, and its words have the room in a narrow tray', () => {
  const css = readAppCss();
  assert.doesNotMatch(css, /\.queue-chip \{ flex-wrap: wrap;/);
  assert.match(css, /@container \(max-width: 480px\) \{[^@]*\.queue-btn-word \{ display: none/);
});

// Measured on 26 Dec 2026 with a chat of 2,000 messages beside the editor: 65 ms a letter, about 8 without the chat.
test('a letter in the editor does not draw the chat beside it again', () => {
  const ide = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(ide, /const agentDock = useMemo\(\(\) => renderAgentDock && renderAgentDock\(\{ onOpenFileDiff: [^\n]*\}\), \[renderAgentDock\]\);/);
  assert.match(ide, /<div className="ide-dock-body">\s*\{agentDock\}/);
  assert.match(ide, /if \(editorContextRef\) editorContextRef\.current = buildEditorContext;/, 'what the editor shows is asked for, not handed on at every letter');
  assert.match(app, /workbenchMode === 'ide' && editorContextRef\.current \? editorContextRef\.current\(\) : ''/);
});
