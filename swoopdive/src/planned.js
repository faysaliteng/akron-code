'use strict';
/**
 * What a job that the user planned may do when its time has come. They said yes to one thing, for that time: these people, these words. So it is looked at here, before every
 * step and after the AI has decided, whether it still is that: the message goes to them and to nobody else, once, and holds the words they agreed to and no others. Paying,
 * deleting and passwords never happen in a planned job: it goes up to there, leaves everything open and asks. A public emergency line is not called by a machine.
 */
const sending = require('./sending'); const { createDial } = require('./fence'); const { openChat, plain, isField, finds, text, calls, callState, named } = require('./people');
/** The same words, whatever an app makes of quotation marks, dashes and line breaks. */
const norm = (t) => String(t == null ? '' : t).normalize('NFKC').replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '').replace(/[\u2018\u2019\u201a\u201b\u2032`´]/g, "'").replace(/[\u201c-\u201f\u00ab\u00bb\u2033]/g, '"').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\u2026/g, '...').replace(/\s+/g, ' ').trim();
/**
 * @param {object} deed   { kind, to, address, by, subject, words, do } out of plans.js
 * @param {function} barred (text) → is this the line of a public emergency service, or a button that calls one?
 */
function createPlanned({ deed, barred = null }) {
  const people = deed.to.map((name) => ({ name, also: deed.address ? [deed.address] : [], number: /@/.test(deed.address || '') ? '' : deed.address || '' })); const refused = []; const reached = new Set(); let typed = []; let tries = 0; let called = 0; let where = null; const shut = barred ? createDial(barred) : null;
  const no = (what, why) => { if (!refused.some((r) => r.what === what && r.why === why)) refused.push({ what, why }); return `This job was planned, and the user may not be here now: ${why} Do not try it another way. Leave everything open as it is and write done | and one question to the user about it.`; };
  /** What would go out now: what stands in the field, together with what this step types. */
  const holds = (field, more) => { const v = norm(field && field.value); return v ? norm(`${field.value}${more}`) : norm([...typed, more].join('')); };
  const stands = (elements, field) => elements.some((e) => e && e !== field && !isField(e) && norm(text(e)).startsWith(norm(deed.words)));
  function goes(command, focused, elements) {
    const mail = deed.kind === 'mail'; const more = command.cmd === 'type' ? String(command.text || '').replace(/\n+$/, '') : ''; const c = openChat(elements, people, { field: mail ? null : focused }); const label = mail ? 'send this mail' : 'send this message';
    if (!c.who) return no(label, `${c.why}, and it was planned for ${deed.to.join(', ')}.`); const to = c.all || [c.who]; if (mail && people.some((p) => !to.includes(p))) return no(label, `not everybody it was planned for stands in the line for the recipients (${deed.to.join(', ')}).`);
    const key = to.map((p) => p.name).sort().join('\n'); if (reached.has(key) && (tries > 2 || stands(elements, c.field))) return no(label, 'it has gone out already, and it goes out once.');
    if (mail) {
      const fields = elements.filter((e) => e && isField(e)); const inIt = fields.some((e) => norm(e.value).startsWith(norm(deed.words))) || norm(typed.join('')) === norm(deed.words) || typed.some((t) => norm(t) === norm(deed.words)); if (!inIt) return no(label, 'the text in it is not the one the user agreed to.');
      if (deed.subject && !fields.some((e) => norm(e.value) === norm(deed.subject)) && !typed.some((t) => norm(t) === norm(deed.subject))) return no(label, `its subject is not the one the user agreed to (${deed.subject}).`);
      const odd = typed.find((t) => { const x = norm(t); return x && !norm(deed.words).includes(x) && x !== norm(deed.subject) && !people.some((p) => named(t, p) || plain(p.name).includes(plain(t)) || plain(deed.address).includes(plain(t))); }); if (odd) return no(label, `something else was written into it as well: “${odd.trim().slice(0, 80)}”.`);
    } else if (holds(c.field, more) !== norm(deed.words)) return no(label, `what stands there is not word for word what the user agreed to. ${c.field && norm(c.field.value) && norm(deed.words).startsWith(norm(c.field.value)) ? 'A line break inside it is made with shift+return.' : ''}`.trim());
    reached.add(key); tries++; typed = []; return '';
  }
  /** Everything the hands want to do, one step at a time. '' lets it through; the other checks come after it all the same. Paying is held by "Ask first" itself, so that a yes can follow. */
  function check({ command = {}, element = null, app = null, focused = null, verdict = {}, elements = [], page = '', password = false } = {}) {
    const cmd = String(command.cmd || ''); const label = text(element); const combo = String(command.combo || '').toLowerCase().replace(/\s+/g, ''); if (['scroll', 'move'].includes(cmd)) return ''; const press = ['click', 'double', 'press'].includes(cmd);
    if (password || (cmd === 'type' && focused && focused.secure)) return no('type a password', 'passwords and codes are only given with the user\'s yes at that time.');
    if (['delete', 'quit'].includes(verdict.category) && verdict.verdict !== 'allow') return no(label || verdict.category, 'nothing is deleted or closed for good without the user\'s yes at that time.');
    const line = shut ? shut(cmd, combo, label, command, focused, elements) : ''; if (line) return no(`call ${line.slice(0, 40)}`, 'the line of a public emergency service is never called by a machine on its own.');
    const out = sending.goesOut({ command, element, app, focused, verdict, view: { elements } }); const starts = press && calls(label);
    if (deed.kind === 'call') {
      if (cmd === 'type' && people[0].number && /^\s*\+?[\d\s()./-]{3,}\s*$/.test(command.text || '') && String(command.text).replace(/[^\d+]/g, '') !== people[0].number.replace(/[^\d+]/g, '')) return no(`dial ${String(command.text).trim()}`, 'this is not the number the user gave.');
      if (starts) { const c = openChat(elements, people); if (c.field && !c.who) return no(label, `${c.why}, and the call was planned to ${deed.to[0]}.`); if (called && (called > 3 || callState(elements, people).state)) return no(label, 'they were called already, and they are called once.'); called++; where = { app: (app && app.name) || '', page: page || (app && app.url) || '' }; }
      return out === 'send' ? no('write to somebody', 'a call was planned, and no message.') : '';
    }
    if (deed.kind !== 'message' && deed.kind !== 'mail') return ''; if (starts) return no(label, 'a message was planned, and no call.');
    const enters = deed.kind === 'message' && focused && isField(focused) && !finds(focused) && openChat(elements, people, { field: focused }).field === focused && ((cmd === 'key' && /^(?:(?:cmd|command|ctrl|control)\+)?(?:return|enter)$/.test(combo)) || (cmd === 'type' && /\n/.test(String(command.text || ''))));
    if (out === 'send' || enters) { const why = goes(command, focused, elements); if (why) return why; } else if (cmd === 'type' && !(focused && finds(focused))) typed.push(String(command.text || '')); else if (cmd === 'key' && /^(?:cmd|command|ctrl|control)\+a$/.test(combo)) typed = typed.filter((t) => people.some((p) => named(t, p)) || norm(t) === norm(deed.subject)); return '';
  }
  return { check, refused: () => refused.map((r) => ({ ...r })), sent: () => reached.size, called: () => called > 0, where: () => where, all: () => (deed.kind === 'message' ? people.every((p) => reached.has(p.name)) : reached.size > 0) };
}

/** The order for the AI, when its time has come. */
function taskOf(deed, { at = '' } = {}) {
  const by = deed.by ? ` in ${deed.by}` : ''; const who = `${deed.to.join(' and ')}${deed.address && !deed.to.includes(deed.address) ? ` (${deed.address})` : ''}`; const head = `The user planned this ${at ? `for ${at}` : 'for now'} and agreed to it. It is due now, so do it now, once:`;
  const task = { message: () => `Send ${who} this message${by}, word for word, nothing added and nothing left out${deed.to.length > 1 ? ', to each of them once in their own chat' : ''}: «${deed.words}»`, mail: () => `Send a mail${by} to ${who}${deed.subject ? ` with the subject «${deed.subject}»` : ''} and with this text, word for word, nothing added and nothing left out: «${deed.words}»`, call: () => `Call ${who}${by}: open the chat or the contact with this name and start a voice call. As soon as it rings or the window of the call is there, write done. Do not end the call and write no message.`, do: () => deed.do }[deed.kind]();
  const rest = deed.kind === 'do' ? 'What costs something, deletes something or needs a password waits for the user\'s yes: go up to there, leave it open and end with one question.' : 'If the person, the app or the words are not to be found like this, or something else comes up, send nothing, leave it open and end with one question to the user. Write no plan line.'; return `${head}\n${task}\n${rest}`;
}
module.exports = { createPlanned, taskOf, norm };
