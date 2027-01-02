// Item 63 (owner, 2 Dec 20:07: "Orca has CLI and chat mode"): the agent's own command-line
// screen in a terminal, with Akron's status and notifications. Pure logic, tested in node
// (test/agent-term-session.test.js); the screen is src/components/chat/AgentTerminal.jsx.
//
//  - resume: "Continue in terminal" opens the session the chat used (the id comes from
//    electron/cli-resume-ids.js): claude --resume, codex resume, opencode --session.
//  - first prompt: a task typed in the chat's box before the terminal starts is handed to the
//    agent the way its CLI takes one (an argument, or pasted once its screen is ready).
//  - status: working / needs you / done / exited / failed, read from what the CLI draws (its
//    "esc to interrupt" line, its approval questions) and from the shell's own command marks.

import { parseShellIntegrationOsc } from '../ide/shellIntegration.js';

/**
 * Which agent a chat's terminal opens: the one picked for this chat, else the agent the chat itself
 * runs on (an OpenCode chat opens OpenCode, 5 Dec: it opened Claude Code, the default agent), else
 * the default agent, else Claude Code. `ids` are the agents that have a terminal.
 */
export function termAgentFor({ chosen = '', chatAgent = '', defaultAgent = '', ids = [] } = {}) {
  const ok = (id) => Boolean(id) && ids.includes(id);
  return [chosen, chatAgent, defaultAgent].find(ok) || 'claude';
}

/** The words a CLI takes to open an earlier session (by first-run tile id). */
const RESUME = {
  claude: (id) => ['--resume', id],
  chatgpt: (id) => ['resume', id],
  opencode: (id) => ['--session', id],
  cursor: (id) => ['--resume', id],
  antigravity: (id) => ['--conversation', id],
};
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,127}$/;

export function resumeArgs(agentId, sessionId) {
  const f = RESUME[agentId];
  const id = String(sessionId || '');
  return f && SAFE_ID.test(id) ? f(id) : [];
}
export function canResume(agentId) { return Boolean(RESUME[agentId]); }

/**
 * How a first prompt reaches each CLI's own screen: as an argument (after `--` where the CLI
 * takes it, so a task like "--help" is never read as an option), with its prompt flag, or
 * pasted into its input box once the screen is ready (Kimi, Antigravity; and on Windows, where
 * the shell's quoting differs, for every agent).
 */
export function promptDelivery(agentId, prompt, { platform = '' } = {}) {
  const p = String(prompt || '').trim();
  if (!p) return { mode: 'none', args: [] };
  if (/^win/i.test(platform)) return { mode: 'paste', args: [] };
  switch (agentId) {
    case 'claude': case 'grok': case 'cursor': return { mode: 'argv', args: ['--', p] };
    case 'chatgpt': return p.startsWith('-') ? { mode: 'paste', args: [] } : { mode: 'argv', args: [p] };
    case 'copilot': return { mode: 'argv', args: ['-i', p] };
    case 'opencode': return { mode: 'argv', args: ['--prompt', p] };
    default: return { mode: 'paste', args: [] };
  }
}

/** POSIX shell quoting: bare when safe, else single quotes. */
export function shellQuote(s) {
  const v = String(s == null ? '' : s);
  if (v && /^[\w@%+=:,./-]+$/.test(v)) return v;
  return `'${v.replace(/'/g, `'\\''`)}'`;
}

/**
 * The line typed into the shell: the agent's (already quoted) binary, the resume words, and the
 * first prompt when it goes as an argument. Returns { command, paste } (paste: text to send once
 * the screen is ready, '' when none).
 */
export function startCommand({ bin = '', agentId = '', resumeId = '', prompt = '', before = '', platform = '', screenArgs = [] } = {}) {
  if (!bin) return { command: '', paste: '' };
  const parts = [bin];
  const resume = resumeArgs(agentId, resumeId);
  parts.push(...resume.map(shellQuote), ...(Array.isArray(screenArgs) ? screenArgs : []).filter((a) => /^--[a-z][a-z-]*$/.test(a))); // screenArgs: what this copy of the program needs for its own screen (codex-newest.js)
  // Resuming: the prompt is pasted into the reopened session (every CLI takes that the same way).
  // So is one with what was said before in front of it (`before`): that is long and has lines.
  const d = resume.length || before ? { mode: String(prompt || '').trim() ? 'paste' : 'none', args: [] } : promptDelivery(agentId, prompt, { platform });
  parts.push(...d.args.map(shellQuote));
  return { command: parts.join(' '), paste: d.mode === 'paste' ? String(prompt || '').trim() : '' };
}

// The words people start a request with that say nothing about it.
const FILLER = /^(?:please|pls|hey|hi|hello|ok|okay|so|now|can you|could you|would you|will you|i want you to|i'd like you to|i would like you to|i need you to|help me(?: to)?|let's|lets)\b[\s,.:!-]*/i;

/** A tab title from the first prompt: filler removed, one line, at most 40 characters. */
export function promptTitle(prompt, max = 40) {
  let t = String(prompt || '').split('\n').find((l) => l.trim()) || '';
  t = t.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4; i++) { const n = t.replace(FILLER, ''); if (n === t) break; t = n; }
  t = t.replace(/[\s,]*\bplease\b[.!?]*$/i, '').replace(/[?.!\s]+$/, '').trim();
  if (!t) return '';
  t = t[0].toUpperCase() + t.slice(1);
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, '') + '…';
}

/** Bracketed paste of a prompt (escape characters removed so it cannot end the paste early). */
export function pasteSequence(text) {
  // eslint-disable-next-line no-control-regex
  const clean = String(text || '').replace(/\x1b/g, '').replace(/\r\n?/g, '\n');
  return `\x1b[200~${clean}\x1b[201~`;
}

/**
 * Paste once the CLI has drawn its screen and gone quiet, or after 20 s. `hold` is the tracker's: at a program's first
 * start in a folder it asks whether the folder is trusted, and a pasted message with its Return would say yes; once the
 * program has ended, they would go to the shell and be run as a command.
 */
export function readyToPaste({ startedAt = 0, lastOutputAt = 0, sawOutput = false, now = Date.now(), quietMs = 900, maxWaitMs = 20000, hold = '' } = {}) {
  if (hold && hold !== 'early') return false;
  if (hold) return now - startedAt >= maxWaitMs; // the shell has not said that the program began
  if (now - startedAt >= maxWaitMs) return true;
  return Boolean(sawOutput) && now - lastOutputAt >= quietMs;
}

/** What the person reads while their message is held back, with the message in it, so that it is never lost. '' = nothing to say. */
/** A chat whose session missed some of its messages, and no message that could take them along. */
export function behindNote(behind, label = 'The agent') {
  const n = Number(behind) || 0; if (!n) return '';
  return `${label} does not know the last ${n === 1 ? 'message' : `${n} messages`} of this chat: Akron answered outside its session. To take them along, write your next message in the chat's box before you open the terminal.`;
}

export function heldMessageNote(hold, text, label = 'The agent') {
  if (!text || !['asks', 'ended', 'early'].includes(hold)) return ''; // it only has not drawn its screen yet: nothing to say
  const said = String(text).length > 300 ? `${String(text).slice(0, 300)}…` : String(text);
  if (hold === 'early') return `Your message goes in as soon as ${label} is ready: “${said}”`;
  if (hold === 'asks') return `${label} asks you something first. Your message goes in once you have answered in the terminal: “${said}”`;
  return `${label} ended before it could take your message. Press Restart and it goes along: “${said}”`;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]+[0-~]|\x1b[0-?@-Z\\-_`-~]/g;
export function stripAnsi(s) { return String(s || '').replace(ANSI, ''); }

// What the CLIs draw while they work (Claude Code, Codex, Gemini/Antigravity, Grok, Kimi,
// OpenCode, Cursor, Copilot all show one of these on their status line) …
// The words can come with cursor moves in place of the spaces, and OpenCode leaves out the "to".
const WORKING_RE = /esc\s*to\s*(?:interrupt|cancel|stop)|esc\s*interrupt|ctrl\+c\s*to\s*(?:interrupt|cancel|stop)|\bWorking \(|\bThinking(?:…|\.\.\.)/i;
// … and when they wait for the user's yes.
const NEEDS_RE = /Do you want to (?:proceed|make this edit|create|run|allow|apply|overwrite)|\bAllow (?:once|always|this|command|execution|edit)|Yes, and don'?t ask again|\bApprove\b[^\n]{0,60}\?|\(y\/n\)|\[y\/N\]|\[Y\/n\]|Waiting for (?:your )?(?:approval|confirmation)|Permission required|needs your (?:approval|permission)/i;
// What a program asks before it begins. The words can come with cursor moves in place of the spaces. Recorded from the real
// programs on 1 Jan 2027. ASKS_RE: whether the folder is trusted, the lists of a
// very first start, and the sign-in with its waiting for the browser or a code.
const ASKS_RE = /trust\s*(?:the\s*(?:files|contents|authors)|this\s*(?:folder|directory|workspace|project|repo|code|worktree|path|location))|Is\s*this\s*a\s*project\s*you\s*created\s*or\s*one\s*you\s*trust|Workspace\s*Trust\s*Required|choose\s*the\s*text\s*style|select\s*login\s*method|opening\s*browser\s*to\s*sign\s*in|signing\s*in\s*via\s*your\s*browser|paste\s*(?:the\s*|your\s*)?(?:code\s*here|authorization\s*code|token\s*here)/i;
// LIST_RE: every other opening list (Codex: "9 hooks are new or changed … enter confirm"), known by the line under it that says
// what Enter does.
const LIST_RE = /(?:^|[^c])enter\s*(?:to\s*)?(?:confirm|continue|select|choose|accept|proceed|review|toggle|view)|trust\s*all\b|any\s*key\s*to\s*(?:continue|proceed|log\s*in|sign\s*in)|[([]\s*y\s*\/\s*n\s*[)\]]/i;
// The program's own input box: words above it belong to the conversation that a continued chat draws again, and ask nothing.
const BOX_RE = /\?\s*for\s*shortcuts|[❯›][ \t\u00a0]*\r*\n/;
// … or it says so itself (Codex: ESC ]7501;state=blocked:app=codex:kind=permission:id=startup/hooks), and says when it is over.
// eslint-disable-next-line no-control-regex
const SAYS_STATE = /\x1b\]7501;[^\x07\x1b]*\bstate=([a-z-]+)[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const AFTER_TRUST = 200; // so many letters without that question: the program has gone on to its own screen
const AFTER_LIST = 40; // under the line of a real list stand only a few letters ("· esc skip"); under the same words in an old conversation more
const NEW_WORDS = 8; // letters in words that the question's own screen does not have
const ANSWERED_MS = 1500; // or the person has answered, the screen has changed, and it has been quiet for so long without a question
// Return and Escape (alone) answer. One letter or digit, Space and a click may: a program passes over those it does not know, so
// they count once words stand there that the question did not have. Not what a terminal answers by itself.
// eslint-disable-next-line no-control-regex
const ANSWER_RE = /[\r\n]|^\x1b$/;
// eslint-disable-next-line no-control-regex
const MAY_ANSWER_RE = /^(?:[ -il-~]|\x1b\[<0;\d+;\d+m)$/;
// Looking through the list: arrows, Tab, j and k, the mouse. What is drawn in reply is still the question.
// eslint-disable-next-line no-control-regex
const LOOKS_RE = /^(?:\x1b(?:\[|O)[A-DFHZ]|\x1b\[[56]~|[\tjk]|\x1b\[<[\d;]+[Mm]|\x1b\[M[\s\S]{3})+$/;
const last = (re, s) => { let end = -1; for (const m of s.matchAll(new RegExp(re.source, 'gi'))) end = m.index + m[0].length; return end < 0 ? null : { end }; };
const letters = (s) => s.replace(/[^\p{L}\p{N}]+/gu, '').length; // without lines, boxes and pictures
// A whole OSC 133 / 633 sequence (ended by BEL or ST). Its payload is checked by
// parseShellIntegrationOsc against the terminal's shell-integration nonce.
// eslint-disable-next-line no-control-regex
const SHELL_MARK = /\x1b\]((?:133|633));([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
// eslint-disable-next-line no-control-regex
const OPEN_MARK_TAIL = /\x1b(?:\](?:[^\x07\x1b]*)(?:\x1b)?)?$/;

export const STATUS_TEXT = { starting: 'Starting', ready: 'Ready', working: 'Working', 'needs-you': 'Needs you', done: 'Done', exited: 'Exited', failed: 'Failed' };

/**
 * Follows one agent terminal. feed(chunk, now) with the raw output, tick(now) on a timer,
 * exit(code) when the shell ends. "done": it worked and its status line has been quiet for
 * quietMs. "exited" / "failed": the agent's command ended (the shell's command marks carry the
 * exit code), so the terminal is back at a shell prompt. `command`: the start line, which a terminal can draw once more;
 * `resumed`: the program draws an earlier conversation first.
 */
export function createTermStatus({ quietMs = 2500, nonce = '', command = '', resumed = false } = {}) {
  let state = 'starting';
  let lastWork = 0;
  let running = false;
  let lastOut = 0; // when the starting screen last drew something
  // The shell hook ends every genuine command mark with this terminal's secret nonce. Program output
  // (an agent's `cat` of an untrusted file) cannot know it, so a forged "command failed" is ignored;
  // with no nonce (no shell integration) the marks are not trusted at all.
  let siNonce = typeof nonce === 'string' ? nonce : '';
  let carry = ''; // a mark cut in two by the pty's chunking
  const typedLine = String(command || '').replace(/\s+/g, '');
  let ran = false; // the program was started …
  let shown = false; // … and has drawn its first word
  let trust = -1; // letters drawn since the question about the folder was last on the screen; -1: it is not asked
  let signal = false; // the program itself said that it is waiting: only its own word ends that
  let touched = false; // the person pressed something since the question
  let seam = ''; // the end of the text before, for a question that came in two pieces
  let begun = false; // it has worked on something: a list that opens now was opened by the person
  let answered = 0; // when the person last pressed a key that answers the question, or may do so
  let sure = false; // it was Return or Escape
  let drew = 0; // when the screen last went on after that
  const words = new Set(); // on the question's screen: an arrow or the mouse draws them again
  let news = 0; // letters in other words since the key
  const fresh = (text) => { let n = 0; for (const [w] of text.toLowerCase().matchAll(/\p{L}{3,}/gu)) if (!words.has(w)) { words.add(w); n += w.length; } return n; };
  let loads = 0; // when a first screen last said that it is still loading: a question can come a second later
  const ask = (screen = '') => { trust = 0; seam = ''; answered = 0; sure = false; news = 0; touched = false; state = 'needs-you'; words.clear(); fresh(screen); };
  const goesOn = (now) => { trust = -1; answered = 0; sure = false; signal = false; state = 'starting'; lastOut = now; };
  const api = {
    get state() { return state; },
    /**
     * Why a message must not be typed in now: 'asks' (a question of the program), 'ended' (only the shell is there), 'starting'
     * (the program runs and has drawn nothing yet: what is typed now would answer its first question), 'early' (the shell has not
     * said that the program began; some shells never do, so this one has an end), or ''.
     */
    get hold() {
      if (state === 'exited' || state === 'failed') return 'ended';
      if (trust >= 0) return 'asks';
      return siNonce && !(ran && shown) ? (ran ? 'starting' : 'early') : '';
    },
    /** Its first screen says that it is still loading. */
    get loading() { return loads > 0; },
    /** What the person types into the terminal: it can answer the question. */
    typed(data, now = Date.now()) {
      if (trust < 0) return;
      const d = String(data || '');
      if (ANSWER_RE.test(d)) { answered = now; sure = true; drew = 0; touched = true; }
      else if (MAY_ANSWER_RE.test(d)) { if (!sure) { answered = now; drew = 0; news = 0; } touched = true; } else if (LOOKS_RE.test(d)) touched = true;
    },
    /** The nonce the pty answered with, when it arrives after the tracker was made. */
    setNonce(n) { siNonce = typeof n === 'string' ? n : ''; },
    feed(raw, now = Date.now()) {
      const chunk = String(raw || '');
      const s = carry + chunk;
      const tail = OPEN_MARK_TAIL.exec(s);
      carry = tail && tail[0].length <= 512 ? tail[0] : '';
      SHELL_MARK.lastIndex = 0;
      let m;
      let ended = null;
      let from = null; // where the output of a command that began in this piece starts
      while ((m = SHELL_MARK.exec(s))) {
        const evt = parseShellIntegrationOsc(m[1], m[2], siNonce);
        if (!evt) continue;
        if (evt.type === 'executed') { running = true; ran = true; shown = false; signal = false; from = SHELL_MARK.lastIndex; ended = null; state = 'starting'; lastOut = 0; trust = -1; seam = ''; begun = false; loads = 0; }
        else if (evt.type === 'finished' && running) { running = false; ended = Number(evt.exitCode || 0); }
      }
      if (ended != null) { state = ended ? 'failed' : 'exited'; return state; }
      const says = [...s.matchAll(SAYS_STATE)].map((x) => x[1]).pop();
      if (says === 'blocked') { if (!begun) { signal = true; ask(); } } else if (says && signal) goesOn(now);
      const text = stripAnsi(from === null ? chunk : s.slice(from));
      if (!text.trim()) return state;
      if (ran && !shown) { const own = text.replace(/\s+/g, ''); shown = /\p{L}{3}/u.test(typedLine ? own.replace(typedLine, '') : own); }
      if (!begun && /\bloading\b/i.test(text)) loads = now; else if (loads && now - loads > 150) loads = 0;
      if (state === 'starting' || state === 'ready') lastOut = now;
      const joined = seam + text; seam = joined.slice(-100);
      if (!begun) {
        const asks = last(ASKS_RE, joined); const list = last(LIST_RE, joined); const q = asks && (!list || asks.end > list.end) ? asks : list;
        if (q) {
          const rest = joined.slice(q.end);
          if (!BOX_RE.test(rest) && !(resumed && !asks && letters(rest) >= AFTER_LIST)) { ask(joined); return state; }
          if (trust >= 0 && !signal && !touched) goesOn(now);
        }
      }
      if (trust >= 0 && !signal) {
        const n = fresh(text); news += n; if (n) trust += letters(text);
        if (answered && (sure || drew || news >= NEW_WORDS)) drew = now;
        if (trust >= AFTER_TRUST || (!touched && BOX_RE.test(text))) goesOn(now);
      }
      if (NEEDS_RE.test(text)) state = 'needs-you';
      else if (WORKING_RE.test(text)) { state = 'working'; lastWork = now; if (trust < 0) begun = true; }
      return state;
    },
    tick(now = Date.now()) {
      if (trust >= 0 && !signal && answered && drew && now - Math.max(answered, drew) >= ANSWERED_MS) goesOn(drew);
      if (state === 'working' && now - lastWork >= quietMs) state = 'done';
      // A screen that drew and went quiet without working is waiting for its first message
      // (OpenCode's prompt read "Starting" for good, 5 Dec).
      else if (state === 'starting' && lastOut && now - lastOut >= quietMs) state = 'ready';
      return state;
    },
    exit(code = 0) { state = code ? 'failed' : 'exited'; running = false; return state; },
  };
  return api;
}

/**
 * A message that went along with the start line: has the program taken it? It works, asks for a permission or stands on its own
 * screen. Not every program says so in words that are known here, so some seconds without a question before its start count too;
 * longer while it still loads, or where the shell never says that the program began.
 */
export function tookGiven({ hold = '', state = '', waitedMs = 0, loading = false } = {}) {
  if (hold) return hold === 'early' && (['working', 'done'].includes(state) || waitedMs > 20000);
  return ['working', 'ready', 'done', 'needs-you'].includes(state) || waitedMs > (loading ? 20000 : 5000);
}

/** The notification for a change of state, or null (only the changes worth telling). */
export function statusNotice(prev, next, label = 'The agent') {
  if (prev === next) return null;
  if (next === 'needs-you') return { kind: 'permissions', title: `${label} needs you`, body: 'It is waiting for your answer in the terminal.' };
  if (next === 'done' && prev === 'working') return { kind: 'agent', title: `${label} is done`, body: 'Its terminal is waiting for your next message.' };
  if (next === 'failed') return { kind: 'errors', title: `${label} stopped with an error`, body: 'Open its terminal to see what happened.' };
  return null;
}
