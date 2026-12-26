'use strict';
/**
 * The computer itself asks the person something: a permission, a password, an approval, in a window that belongs to the system. SwoopDive answers there like anywhere else: that is the
 * owner's decision and the default. Only when the user has switched "Let SwoopDive answer what the computer itself asks" off (`systemQuestions: false`) is that answer theirs.
 * The helper knows such a window by the program it belongs to and refuses every click and key there by itself (`system_asks`); with the state of the screen it tells which one is
 * open (`asks`: { id, keys }). Here is what is said about it: one sentence to the person and one to the AI for each question, and why something was not done.
 */
const WHO = { darwin: 'macOS', win32: 'Windows' };
const wordsFor = (platform) => {
  const who = WHO[platform] || 'The system'; const at = who.replace(/^The/, 'the'); return {
    person: `${who} asks you something. That answer is yours.`, waits: `${at} asks you something`,
    ai: `${who} is asking the user something in a window of its own. That answer is theirs and not your business: leave that window alone and go on in your own window.`,
    click: `${who} asks the user something, and that window lies over this place. That answer is theirs, so nothing is pressed there. Go on elsewhere in your own window; when nothing else is left to do, wait, and SwoopDive goes on as soon as they have answered`,
    keys: `${who} asks the user something, and that window has the keyboard, so no key was pressed. That answer is theirs. Go on with the mouse in your own window; when nothing else is left to do, wait, and SwoopDive goes on as soon as they have answered`,
  };
};
module.exports = { wordsFor };
