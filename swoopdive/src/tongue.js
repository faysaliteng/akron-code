'use strict';
/**
 * The last sentence of a job is for the user: in the language of their order, and without what a note wants in the texts for other people.
 * Two notes from earlier jobs ("they speak Bengali, so talk Bengali with them", "use our link with every reply") went into the answers to English orders, with Cursor always and with Claude sometimes, whatever the rule behind the notes said.
 */
const SCRIPTS = { Latin: /\p{Script=Latin}/gu, Cyrillic: /\p{Script=Cyrillic}/gu, Greek: /\p{Script=Greek}/gu, Arabic: /\p{Script=Arabic}/gu, Hebrew: /\p{Script=Hebrew}/gu, Devanagari: /\p{Script=Devanagari}/gu, Bengali: /\p{Script=Bengali}/gu, Gurmukhi: /\p{Script=Gurmukhi}/gu, Gujarati: /\p{Script=Gujarati}/gu, Tamil: /\p{Script=Tamil}/gu, Telugu: /\p{Script=Telugu}/gu, Thai: /\p{Script=Thai}/gu, Hangul: /\p{Script=Hangul}/gu, CJK: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu };
const bare = (t) => String(t || '').replace(/https?:\/\/\S+|www\.\S+|\S+@\S+/gi, ' ').replace(/["“”„«»][^"“”„«»]*["“”«»]/g, ' ');
/** The script in which most of it is written, or '' when that is not clear. */
function scriptOf(text) { const t = bare(text); const all = (t.match(/\p{L}/gu) || []).length; if (all < 6) return ''; for (const [name, re] of Object.entries(SCRIPTS)) if ((t.match(re) || []).length > all * 0.7) return name; return ''; }
/** Is the sentence to the user in another script than what they said last? A word or two say nothing. */
function strays(said, sentence) { const order = [...said].reverse().find((t) => scriptOf(t) && ((bare(t).match(/[\p{L}\p{M}]+/gu) || []).length > 2 || /^(?:CJK|Thai)$/.test(scriptOf(t)))); const [a, b] = [scriptOf(order), scriptOf(sentence)]; return !!a && !!b && a !== b; }
const ASKS = /\b(?:links?|url|address|adresse|website|web ?page|site|page|repo\w*|github|enlace|lien|indirizzo|adres|strona)\b|https?:|www\.|লিংক|লিঙ্ক|ссылк|رابط|链接|連結|リンク|링크|लिंक/iu;
/** A link that hangs behind the finished sentence and stands in the notes or in an earlier answer, while the user spoke of none: it is left out. "The repo is https://…" stays, and so does one that was found in this job. */
function unlinked(sentence, { said = [], from = '' } = {}) {
  const m = /^([\s\S]*[.!?。！？।…)"”»])\s+(https?:\/\/\S+|www\.\S+)\s*$/u.exec(String(sentence || '')); if (!m || ASKS.test(said.join('\n'))) return sentence; const url = m[2].replace(/[.,;)]+$/, ''); return String(from).includes(url) ? m[1].trim() : sentence;
}
const TONGUES = /english|englisch|anglais|inglés|ইংরেজি|german|deutsch|allemand|bengali|bangla|বাংলা|hindi|हिन्दी|हिंदी|urdu|اردو|spanish|spanisch|español|french|französisch|français|italian|italiano|portugu|polish|polski|russian|русск|ukrain|україн|turkish|türkçe|arabic|العربية|chinese|中文|汉语|japanese|日本語|korean|한국어|dutch|nederlands/i; const EVER = /\b(?:always|whatever|immer|egal|toujours|siempre|sempre|zawsze|altijd|her zaman)\b|всегда|завжди|সব ?সময়|সর্বদা|हमेशा|ہمیشہ|دائما|总是|一直|いつも|항상/i; const OTHERS = /\b(?:repl(?:y|ies)|comments?|posts?|mails?|emails?|messages?|antworten auf|kommentar\w*|beitr\w*|nachricht\w*)\b/i;
/** A note that the user wants one language always, for the talk with them: then that one counts, and nothing is asked again. */
const always = (notes) => [].concat(notes).some((n) => TONGUES.test(n) && EVER.test(n) && !OTHERS.test(n));
const AGAIN = (said) => `(Not the end yet: your sentence to the user is not in the language of their words${said ? `, “${String(said).replace(/\s+/g, ' ').trim().slice(0, 160)}”` : ''}. Write done once again, with the same sentence in the language of these words; a note about a language that they spoke in some earlier job does not count here. Only when they asked for that other language just now, or a note says that they want it always, write done again as it was.)`;
module.exports = { always, strays, unlinked, scriptOf, AGAIN };
