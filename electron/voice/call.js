'use strict';
/**
 * Was that "Hey Akron"? SwoopDive's words.js decides by the sound of what the speech model wrote; this adds what a name
 * like Akron needs. An AI answers every call by itself here, so "Hey Aaron, how are you?" and "The acronym on page one"
 * must not be one, and the name alone, or behind a "Hey" that was written "Herr", has to be.
 */
const words = require('./lib/words');
let mine = { name: '', sound: '', words: 1 };
function nameIs(name, spelled) { const n = String(name || '').trim(); mine = { name: n, sound: words.sound(n), words: n.split(/[\s-]+/).filter(Boolean).length || 1 }; words.nameIs(name, spelled); }

/** Words that stand before a thing one talks about, never before a name one calls. ("A" is left out: "Hey" is written so.) */
const ABOUT = /^\W*(?:the|this|that|these|those|my|your|our|his|her|its|their|in|of|to|at|from|for|and|with|der|die|das|den|dem|des|ein|eine[nmrs]?|mein\w*|dein\w*|im|mit|von|aus|le|la|les|une?|des|du|dans|el|los|las|una|en|del|de)(?=\s)/i;
const LIKE_HEY = /^(\W*)(?:herr|hier|here|her|hair)(?=[\s,]+\p{L})/iu; // "Hey" with a German or an Indian accent
const ALONE = /^\W*(?:hey|hei|hej|hay|hi|hallo|hello|ok|okay)[\s,.!-]+(.{2,40}?)[\s,.!?…]*$/iu;

/** Somebody else is called, or nobody: it is only talked about something that sounds like the name. */
const calledOther = (text) => words.calledOther(text) || (ABOUT.test(String(text || '')) && read(text) == null);
/** What follows the name, or null when it was not called. */
const called = (text) => (words.calledOther(text) ? null : read(text));
/** The same of two sentences read as one. */
const calledBoth = (text) => (words.calledOther(text) ? null : words.calledBoth(text));
function read(text) {
  const t = String(text || ''); const rest = words.called(t); if (rest != null) return rest;
  const hey = t.replace(LIKE_HEY, '$1Hey'); if (hey !== t) { const m = /^\W*Hey[\s,]+([\p{L}\p{M}'’-]+)[\s,.!?…]*(.*)$/isu.exec(hey); if (m && mine.words === 1 && words.apart(words.sound(m[1]), mine.sound) <= 0.5) return m[2].trim(); }
  const plain = /^\W*(?:hey|hei|hej|hay|hi|hallo|hello|ok|okay)[\s,.!-]+([\p{L}\p{M}'’-]+)[\s,.!?…]*(.*)$/isu.exec(t); if (plain && mine.words === 1 && words.sound(plain[1]) === mine.sound) return plain[2].trim(); // written exactly so: whatever follows, in any language
  const alone = ALONE.exec(t); // nothing behind it: at worst it listens for a moment and nobody says anything
  return alone && mine.sound.length > 3 && alone[1].split(/\s+/).length <= mine.words + 1 && words.apart(words.sound(alone[1]), mine.sound) <= Math.max(0.5, mine.sound.length * 0.2) ? '' : null;
}

/** A farewell ends every talk. Thanks and "that's all" end only one that was begun by the name (see service.js). */
const FAREWELLS = new Set(['bye', 'bye bye', 'goodbye', 'good bye', 'see you', 'see you later', 'tschüss', 'tschüs', 'tschau', 'ciao', 'auf wiedersehen', 'bis später', 'bis bald', 'au revoir', 'à bientôt', 'salut', 'adiós', 'hasta luego', 'hasta pronto', 'arrivederci', 'tchau', 'adeus', 'doei', 'tot ziens', 'do widzenia', 'до свидания', 'пока', 'hoşça kal', 'görüşürüz', 'مع السلامة', 'وداعا', 'अलविदा', 'नमस्ते', 'বিদায়', 'আবার দেখা হবে', '再见', '拜拜', 'さようなら', 'バイバイ', '안녕'].map(words.flat));
/** In a chat a bare "No." is an answer to what the AI asked, not the end of the talk. */
const NOES = new Set(['no', 'nope', 'nothing', 'nein', 'nichts', 'non', 'rien', 'nada', 'não', 'nee', 'нет', 'hayır', 'لا', 'नहीं', 'না', 'いいえ', '아니요'].map(words.flat));
const partsOf = (text) => String(text || '').split(/[,.!?;:।。，、！？،؛؟…]+/).map((t) => t.trim()).filter(Boolean);
const isFarewell = (part) => FAREWELLS.has(words.flat(part));
/** '' when the talk goes on; 'bye' when it was a farewell, 'thanks' when it was only thanks: "Thank you, goodbye." */
function ending(text) {
  const parts = partsOf(text); if (!parts.length || !parts.every((p) => isFarewell(p) || words.isBye(p)) || parts.every((p) => NOES.has(words.flat(p)))) return '';
  return parts.some(isFarewell) ? 'bye' : 'thanks';
}
module.exports = { ...words, nameIs, called, calledBoth, calledOther, ending };
