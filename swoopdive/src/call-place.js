'use strict';
/** Where people call each other: in a program for chats or calls, and on the page of one. There a bare "Ara" or "Ligar" is a call and a bare "End" ends one; on any other page the same words search, switch something on, or finish a form. */
const gate = require('./gate');
const PROGRAMS = /(?<![\p{L}\p{M}])(?:facetime|i?phone|telefone?|viber|webex|google (?:voice|meet|chat))(?![\p{L}\p{M}])/iu;
const PAGES = /^(?:(?:[\w-]+\.)*(?:whatsapp\.com|telegram\.org|messenger\.com|teams\.(?:microsoft|live)\.com|teams\.cloud\.microsoft|discord\.com|slack\.com|skype\.com|zoom\.us|webex\.com)|(?:meet|voice|chat)\.google\.com)$/i; const INSIDE = /^(?:(?:www|m)\.)?(?:facebook\.com\/messages|instagram\.com\/direct|(?:x|twitter)\.com\/(?:messages|i\/chat)|linkedin\.com\/messaging)(?:[/?#]|$)/i;
const bare = (page) => String(page || '').trim().replace(/^[a-z][\w+.-]*:\/\//i, ''); const onPage = (page) => { const p = bare(page); return PAGES.test(p.split(/[/?#:]/)[0]) || INSIDE.test(p); };
const web = ({ app, page } = {}) => !!page || gate.isBrowser({ name: app });
/** `at`: { app, page }. In a browser only the page counts, and one that could not be read is none for calls. */
const forCalls = (at = {}) => (web(at) ? onPage(at.page) : gate.isChatApp({ name: at.app }) || PROGRAMS.test(String(at.app || '')));
/** Any other page: what is pressed there to end a call has to speak of a call. */
const otherPage = (at = {}) => web(at) && !onPage(at.page);
module.exports = { forCalls, otherPage };
