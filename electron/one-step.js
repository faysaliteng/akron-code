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

/** A file, folder, chat, commit … named with an @ ("@media" or "@reviewer" is none of them). */
const names = (text) => String(text || '').includes('@') && require('./mention-tokens').parseMentions(text).some((m) => m.kind !== 'agent');
const words = (m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && p.text) || '').join('\n') : '');

/** The newest message came with a picture or a file, or names one with an @. */
function newestHasAttachment(messages, text = '') {
  const users = (Array.isArray(messages) ? messages : []).filter((m) => m && m.role === 'user');
  return hasAttachment(users[users.length - 1]) || names(text);
}

/** The same, or an earlier message of this chat did: "and the second one?" may be about that. */
function aboutAttachment(messages, text = '') {
  return newestHasAttachment(messages, text) || (Array.isArray(messages) ? messages : []).some((m) => hasAttachment(m) || (m && m.role === 'user' && names(words(m))));
}

// Steps that only look, by the names the programs give them.
const LOOKS = /^(?:read|read_?file|read_?many_?files|read_?media_?file|view|view_?file|view_?image|open|cat|ls|list|list_?dir|list_?directory|list_?files|glob|find|grep|rg|search|search_?files|search_?file_?content|grep_?search|file_?search|codebase_?search|sem_?search|web_?search|web_?fetch|fetch|google_web_search|search_?tool|tool_?search|todo_?write|todo_?read|update_?plan)$/i;
const SHELL = /^(?:bash|shell|run_?terminal_?c(?:ommand|md)|run_?shell_?command|run_?command|execute|terminal|powershell|local_?shell|command_?execution)$/i;
const LOOKING_COMMAND = /^(?:ls|ll|dir|pwd|cat|head|tail|wc|file|stat|tree|grep|egrep|rg|which|type|echo|basename|dirname|sort|uniq|cut|nl|du|df|date|uname|git\s+(?:status|log|diff|show|ls-files|rev-parse|blame|describe))(?:\s|$)/;
function commandLooks(command) {
  const whole = String(Array.isArray(command) ? command.join(' ') : command || '').trim();
  const inShell = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([^'"]*)\1$/.exec(whole); const c = (inShell ? inShell[2] : whole).trim(); // Codex: /bin/zsh -lc 'ls'
  if (!c || /[`<]|\$\(|\$\{|[\r\n]|(?:^|[^&])&(?:[^&]|$)/.test(c)) return false;
  if (/>/.test(c.replace(/\s2>\s?(?:\/dev\/null|&1)(?=\s|$|[|;&])/g, ' '))) return false;
  const plain = c.replace(/\s2>\s?(?:\/dev\/null|&1)(?=\s|$|[|;&])/g, ' ');
  return plain.split(/&&|\|\||[|;]/).every((part) => LOOKING_COMMAND.test(part.trim()) && !/\s--?(?:output|o)\b/.test(part));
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
