'use strict';
/**
 * Where the speech models lie. Akron downloads into its own folder (addresses, sizes and SHA-256 in lib/models.js); what
 * SwoopDive's own app has downloaded on this computer already is read from there, so nobody downloads the same file twice.
 * Another app's files are never changed or deleted.
 */
const { createModels, MODELS, TALK } = require('./lib/models');

/** @param {object} o { dir: Akron's own folder, also: other folders that are only read, fetch } the rest goes to createModels (tests) */
function createShelf({ dir, also = [], fetch, ...rest }) {
  const own = createModels({ dir, fetch, ...rest }); const others = also.filter(Boolean).map((d) => createModels({ dir: d, fetch, ...rest }));
  const place = (id) => [own, ...others].find((m) => m.has(id)) || own;
  const mine = (id) => own.has(id);
  return {
    has: (id) => place(id).has(id), mine, home: (id) => place(id).home(id), config: (id, hotwords) => place(id).config(id, hotwords), vadFor: (id) => place(id).vadFile,
    list: () => own.list().map((m) => ({ ...m, has: place(m.id).has(m.id), mine: mine(m.id) })),
    talk: () => ({ ...own.talk(), has: place('talk').has('talk'), mine: mine('talk') }),
    india: () => ({ ...own.india(), has: place('india').has('india'), mine: mine('india') }),
    busy: () => own.busy(), get: (id, step) => (place(id).has(id) ? Promise.resolve() : own.get(id, step)), stop: () => own.stop(),
    drop: (id) => { if (mine(id)) own.drop(id); },
    /** The model to listen with: the chosen one, else one that is there and knows the language. */
    pick(chosen, lang = '') { const there = own.list().filter((m) => place(m.id).has(m.id)); const knows = (m) => !lang || !m.languages || m.languages.includes(lang); return (there.find((m) => m.id === chosen) || there.find(knows) || there[0] || { id: '' }).id; },
  };
}
/** The model for somebody who speaks these languages: the quick one where it knows them all, else the exact one, else the one for the rest of the world. */
function modelFor(langs) {
  const want = [...new Set((langs || []).map((l) => String(l || '').toLowerCase().split(/[-_]/)[0]).filter((l) => /^[a-z]{2,3}$/.test(l)))];
  return ['quick', 'precise'].find((id) => want.every((l) => MODELS[id].languages.includes(l))) || 'world';
}
module.exports = { createShelf, modelFor, MODELS, TALK };
