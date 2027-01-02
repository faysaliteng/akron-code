'use strict';
// The one-step way: a short question goes to a fast model with a few lines of instructions, without tools, without the chat's
// session, and a program gets one step for it ("what is a mutex?" for 1K tokens instead of 25K). It fits only a question that
// needs nothing from this computer. Two checks (1 Jan 2027, found with the real programs):
//   before it  aboutAttachment: a question about a picture or a file takes the ordinary way. Claude Code answered "I can't open
//              the image with the tools available in this reply"; Grok spent its one step on reading the picture and said nothing.
//   after it   askAgain: where the one step went into a tool, or nothing was said, the ordinary way answers. Nothing that
//              changes something runs twice.

// What the window writes into a message for what was attached to it (src/utils/imageAttach.js, buildPayloadMessages), and the
// line that stands for a picture once it is a file (cli-images.js).
const MARK_RE = /\[(?:Attached (?:file|image)\b|[Ii]mage: )|(?:^|\n)(?:Attached files:|--- FILE: )/;
const TEXT_PART = new Set(['text', 'input_text', 'output_text']);

/** Whether this message carries a picture or a file: a part of its own, or the words that stand for one. */
function hasAttachment(message) {
  const c = message && message.role === 'user' ? message.content : '';
  if (typeof c === 'string') return MARK_RE.test(c);
  return Array.isArray(c) && c.some((p) => p && typeof p === 'object' && (!TEXT_PART.has(p.type) || MARK_RE.test(String(p.text || ''))));
}

const plain = (s) => String(s || '').normalize('NFC').toLowerCase();
/** What lies in the chat's folder, read at most once, and only when a message has an @ in it. */
function folderNames(cwd) {
  let found = null;
  return () => {
    if (!found) { try { found = cwd ? require('fs').readdirSync(String(cwd)).map(plain).filter(Boolean) : []; } catch (_) { found = []; } }
    return found;
  };
}

/** A name from the chat's folder behind an @. The list of the message box writes it as it is, without quotes, so one with spaces or
 *  without an ending reads like "@media": only the folder tells them apart. */
function namesFromFolder(text, inFolder) {
  const t = plain(text); const after = [...t.matchAll(/(?:^|\s)@(?=\S)/g)].map((m) => t.slice(m.index + m[0].length));
  return after.length > 0 && inFolder().some((name) => after.some((rest) => rest.startsWith(name) && !/^[\p{L}\p{M}\p{N}_-]/u.test(rest.slice(name.length))));
}

/** A file, folder, chat, commit … named with an @ ("@media" or "@reviewer" is none of them, unless the folder holds that name). */
const names = (text, inFolder) => String(text || '').includes('@') && (require('./mention-tokens').parseMentions(text).some((m) => m.kind !== 'agent') || namesFromFolder(text, inFolder));
const words = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && p.text) || '').join('\n') : '');

/** The newest message came with a picture or a file, or names one with an @. `cwd`: the chat's folder. */
function newestHasAttachment(messages, text = '', cwd = '') {
  const users = (Array.isArray(messages) ? messages : []).filter((m) => m && m.role === 'user');
  return hasAttachment(users[users.length - 1]) || names(text, folderNames(cwd));
}

/** The same, or an earlier message of this chat did: "and the second one?" may be about that. */
function aboutAttachment(messages, text = '', cwd = '') {
  const inFolder = folderNames(cwd);
  return newestHasAttachment(messages, text, cwd) || (Array.isArray(messages) ? messages : []).some((m) => hasAttachment(m) || (m && m.role === 'user' && names(words(m), inFolder)));
}

// Steps that only look, by the names the programs give them.
const LOOKS = /^(?:read|read_?file|read_?many_?files|read_?media_?file|view|view_?file|view_?image|open|cat|ls|list|list_?dir|list_?directory|list_?files|glob|find|grep|rg|search|search_?files|search_?file_?content|grep_?search|file_?search|codebase_?search|sem_?search|web_?search|web_?fetch|fetch|google_web_search|search_?tool|tool_?search|todo_?write|todo_?read|update_?plan)$/i;
const SHELL = /^(?:bash|shell|run_?terminal_?c(?:ommand|md)|run_?shell_?command|run_?command|execute|terminal|powershell|local_?shell|command_?execution)$/i;
const LOOKING_COMMAND = /^(?:ls|ll|dir|pwd|cat|head|tail|wc|file|stat|tree|grep|egrep|rg|which|type|echo|basename|dirname|sort|uniq|cut|nl|du|df|date|uname|git\s+(?:status|log|diff|show|ls-files|rev-parse|blame|describe))(?:\s|$)/;
// These only look as long as nothing else stands in them: no variable that could hold an option, no ( … ) or { … } that runs something.
const LOOKING_ONLY = /^(?:cd|find|sed)(?:\s|$)|^(?:Get-(?:Content|ChildItem|Item|Location)|Select-String|Test-Path)(?:\s|$)/i;
const FIND_ACTS = /(?:^|\s)-(?:delete|exec(?:dir)?|ok(?:dir)?|fprint(?:0|f)?|fls)(?=\s|$)/;
// sed -n with nothing but lines to print, to delete from what is printed, or to end at; s/a/b/p without the flags that write or run.
const SED_AT = String.raw`(?:\d+|\$|\/(?:[^\/\\[]|\\.|\[\^?[^\]\/\\]+\])+\/I?)`;
const SED_STEP = String.raw`(?:${SED_AT}(?:,(?:${SED_AT}|\+\d+))?)?\s*!?\s*(?:[pqd=]|s\/(?:[^\/\\[]|\\.|\[\^?[^\]\/\\]+\])+\/(?:[^\/\\]|\\.)*\/[gpI\d]*)`;
const SED_PRINTS = new RegExp(String.raw`^\s*${SED_STEP}(?:\s*;\s*${SED_STEP})*\s*;?\s*$`);
function sedPrints(part) {
  const all = (part.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) || []).slice(1);
  const bare = (w) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, d, q) => (d !== undefined ? d : q));
  const options = all.map(bare).filter((w) => /^-./.test(w));
  if (!options.some((w) => /^-[Er]*n[Er]*e?$/.test(w)) || !options.every((w) => /^-[nEr]*e?$/.test(w))) return false; // -i writes, -f is not known
  const scripts = all.filter((w, i) => i > 0 && /^-[nEr]*e$/.test(bare(all[i - 1])));
  return (scripts.length ? scripts : all.filter((w) => !/^-./.test(bare(w))).slice(0, 1))
    .every((w) => !/\\/.test(w.replace(/'[^']*'/g, '')) && SED_PRINTS.test(bare(w))); // the shell reads a \ outside '…' itself
}
function partLooks(part) {
  if (LOOKING_COMMAND.test(part)) return !/\s--?(?:output|o)\b/.test(part);
  if (!LOOKING_ONLY.test(part) || /\\["']/.test(part)) return false;
  const bare = part.replace(/"[^"]*"|'[^']*'/g, ' '); // what stands outside the quotes
  if (/["']/.test(bare) || /\$(?!HOME\b|PWD\b)/.test(part.replace(/"[^"]*"|'[^']*'/g, (q) => (q[0] === "'" ? ' ' : q)))) return false;
  if (/^find\s/i.test(part)) return !/[{}]/.test(bare) && !/(?:^|[^\\])[()]/.test(bare) && !FIND_ACTS.test(part.replace(/["'\\]/g, ''));
  return !/[(){}]/.test(bare) && (!/^sed\s/i.test(part) || sedPrints(part));
}

// < > | ; & between quotes are only text. cmd.exe knows no '…', and after a \" it is not sure where the quotes end: there they count.
const QUOTED = process.platform === 'win32' ? /"[^"]*"/g : /"[^"]*"|'[^']*'/g;
const HIDE = 0xe000; // a place for private signs: none of them comes up in a command
function commandLooks(command) {
  const whole = String(Array.isArray(command) ? command.join(' ') : command || '').trim();
  const inShell = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([^'"]*)\1$/.exec(whole); const c = (inShell ? inShell[2] : whole).trim(); // Codex: /bin/zsh -lc 'ls'
  if (!c || /`|\$\(|\$\{|[\r\n\ue000-\ue0ff]/.test(c)) return false;
  const quiet = (/\\["']/.test(c) ? c : c.replace(QUOTED, (q) => q.replace(/[<>|;&]/g, (x) => String.fromCharCode(HIDE + x.charCodeAt(0)))))
    .replace(/\s2>\s?(?:\/dev\/null|&1)(?=\s|$|[|;&])/g, ' ');
  if (/[<>]|(?:^|[^&])&(?:[^&]|$)/.test(quiet)) return false;
  return quiet.split(/&&|\|\||[|;]/).every((part) => partLooks(part.trim().replace(/[\ue000-\ue0ff]/g, (x) => String.fromCharCode(x.charCodeAt(0) - HIDE))));
}

/** Whether every step that a program took only looked. An unknown one counts as a change. */
function onlyLooked(steps) {
  return (Array.isArray(steps) ? steps : []).every((s) => {
    const name = String((s && s.name) || ''); const args = (s && s.args) || {};
    if (SHELL.test(name)) return commandLooks(args.command || args.cmd);
    if (/^mcp__/.test(name)) return require('./permissions').isReadOnlyMcpTool(name);
    return LOOKS.test(name);
  });
}

/**
 * What follows an answer of the one-step way: '' (it is the answer), 'again' (ask the ordinary way, once), or 'changed' (its one
 * step changed something, so asking again could do that twice).
 */
function askAgain(reply) {
  if (!reply || (reply.tool_calls && reply.tool_calls.length) || reply.finish_reason === 'content_filter' || reply.finish_reason === 'length') return '';
  if (!reply.stepUsedUp && String(reply.content || '').trim()) return '';
  return (reply.cliEditedFiles || []).length || !onlyLooked(reply.cliSteps) ? 'changed' : 'again';
}

module.exports = { hasAttachment, newestHasAttachment, aboutAttachment, commandLooks, onlyLooked, askAgain };
