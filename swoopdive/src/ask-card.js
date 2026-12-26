'use strict';
/**
 * What stands on the card before a step that costs, sends or takes something away: { kind, title, detail, waits, ms }. Only what the program itself has read, never the words of the AI. The title is an
 * order without a full stop ("Pay $64 at shop.example", "Send to Lena: “Friday evening”", "Delete 3 files"); the card makes a question or a countdown of it.
 *   kind    'pay', 'send', 'delete', 'quit' (by force too), 'run' (a line in the terminal) or 'other'
 *   detail  one or two lines: how it is paid, how the text begins, the names (three at most, "and 4 more"); '' when nothing could be read
 *   waits   true: it is not done without the user's yes; false: it is done when `ms` are over
 */
const tidy = (t, n = 160) => { const x = String(t || '').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n - 1).trim()}…` : x; };
const bare = (t, n) => tidy(t, n).replace(/\s*(?:\.{3}|[….?!。？！:])+$/u, ''); const quoted = (t, n = 80) => `“${tidy(t, n).replace(/[“”]/g, '"')}”`;
/** "a.pdf, b.pdf, c.pdf and 4 more" */
const some = (names, count = names.length) => { const l = names.slice(0, 3).map((n) => tidy(n, 60)); const more = Math.max(count, names.length) - l.length; return l.length ? `${l.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : ''; };

function pay({ amount = null, site = '', card = null, first = false, label = '', typed = false, going = false } = {}) {
  const at = site ? ` at ${tidy(site, 60)}` : ''; const by = card ? `${tidy(card.name, 40)} (${card.brand || 'card'} ending ${card.last4})` : ''; if (typed && card) return { title: `Use ${tidy(card.name, 40)}${at}`, detail: `${by}. You have not used your wallet at this shop before` };
  if (going) return { title: `Go on${label ? ` with ${quoted(label, 60)}` : ''}${at}`, detail: `${by ? `${by} is in the form` : 'A card is in the form'}, so this may already pay` };
  const about = [by ? `With ${by}` : '', !amount ? 'The price could not be read' : '', first ? 'You have not used your wallet at this shop before' : '', label ? `The button says ${quoted(label, 60)}` : ''].filter(Boolean); return { title: `Pay${amount && amount.text ? ` ${amount.text}` : ''}${at}`, detail: about.slice(0, 2).join('. ') };
}
function send({ to = '', subject = '', text = '', label = '' } = {}) {
  const verb = /\bpublish\b/i.test(label) ? 'Publish' : /\b(?:post|tweet)\b/i.test(label) ? 'Post' : /\bsubmit\b/i.test(label) ? 'Submit' : 'Send'; const who = to ? ` to ${tidy(to, 80)}` : '';
  return { title: subject ? `${verb}${who}${who ? ':' : ''} ${quoted(subject, 140)}` : who ? `${verb}${who}` : text ? `${verb} ${quoted(text, 60)}` : `${verb} ${verb === 'Submit' ? 'this form' : 'this'}`, detail: subject || who ? tidy(text) : text.length > 60 ? tidy(text) : '' };
}
function wipe({ how = 'delete', names = [], count = 0, noun = '', label = '', where = '', app = '', line = '' } = {}) {
  const n = Math.max(count, names.length); const place = where ? `In ${quoted(where, 60)}` : ''; const one = names.length === 1 && n === 1 ? quoted(names[0]) : ''; const many = n > 1 ? `${n} ${noun && !/s$/.test(noun) ? `${noun}s` : noun || 'items'}` : '';
  if (how === 'quit') return { title: `Force quit ${names.length ? some(names) : tidy(app, 60) || 'this app'}`, detail: line ? tidy(line) : 'What is not saved in it is lost' }; if (how === 'unsaved') return { title: one ? `Throw away the changes to ${one}` : 'Throw away what is not saved', detail: tidy(app, 60) };
  if (how === 'empty' && !line) return { title: 'Empty the Bin', detail: many || place }; const verb = how === 'replace' ? 'Replace' : 'Delete'; const says = bare(label, 60); const named = how === 'delete' && !one && !many && says.split(' ').length > 1 && !/["“]/.test(says) ? says : '';
  return { title: one || many ? `${verb} ${one || many}` : named || `${verb} ${how === 'replace' ? 'the file that is there' : 'this'}`, detail: line ? tidy(line) : many ? some(names, n) : how === 'replace' ? 'The one that is there now is lost' : place };
}
const VERBS = { send: 'Send this', pay: 'Pay', delete: 'Delete this', quit: 'Quit', run: 'Run this', allow: 'Allow this', share: 'Share this', sign: 'Sign this', other: 'Do this' };
/** `bill`: what is paid; `thing`: what goes out (outgoing.js) or what is taken away (wipes.js); `label`: the button; `line`: a line in the terminal. */
function cardOf({ kind = 'other', bill = null, thing = null, label = '', app = '', line = '', waits = false, ms = 0 } = {}) {
  const says = bare(label, 80); const t = kind === 'pay' && bill ? pay({ ...bill, label: bill.label || says }) : kind === 'send' && thing ? send({ ...thing, label: thing.label || says }) : (kind === 'delete' || kind === 'quit') && thing && thing.how ? wipe(thing) : kind === 'run' && line ? { title: `Run ${quoted(line, 140)}`, detail: '' } : kind === 'quit' ? { title: `Quit ${tidy(app, 60) || 'this app'}`, detail: '' } : { title: VERBS[kind] || VERBS.other, detail: says ? `The button says ${quoted(says, 60)}` : '' };
  return { kind: VERBS[kind] && !['allow', 'share', 'sign'].includes(kind) ? (thing && thing.how === 'quit' ? 'quit' : kind) : 'other', title: t.title, detail: t.detail, waits: !!waits, ms: waits ? 0 : ms };
}
module.exports = { cardOf };
