// Which models a paired phone may pick, and how a model is found by name (`/model <name>`, the phone). Next to the signed-in
// subscriptions these are the computer's own models (Ollama, LM Studio, a router) and the services with a key: the picker's
// rows, asked for with the window event "akron:list-models" (InputBarView.jsx), because only the message box knows them.

const OWN_MAX = 40; // of each service, as for the signed-in ones: a router lists thousands
const norm = (s) => String(s || '').toLowerCase().replace(/[\s._]+/g, '-');

/** The picker's rows that can answer now: [{ id, label, provider, row }]. A preset that is not set up has no `local`. Pure. */
export function ownModels(rows) {
  const n = new Map(); const out = [];
  for (const r of rows || []) {
    if (!r || !r.local || !r.model) continue;
    const prov = String(r.prov || ''); const k = (n.get(prov) || 0) + 1; n.set(prov, k); if (k > OWN_MAX) continue;
    out.push({ id: r.model, label: r.label || r.model, provider: prov, row: r });
  }
  return out;
}

/** The phone's list: each name once, the signed-in ones first; of an own model only its name and its service go along. Pure. */
export function phoneModelList(signedIn, own, brandOf = () => '') {
  const seen = new Set(signedIn.map((m) => m.id)); const out = signedIn.slice();
  for (const m of own || []) if (!seen.has(m.id)) { seen.add(m.id); out.push({ id: m.id, label: m.label, provider: m.provider, brand: brandOf(m) }); }
  return out;
}

/** The same list with the model in use, when nothing above knows it (an address of its own, a list not read yet). Pure. */
export function withCurrent(models, cur) {
  if (!cur || !cur.model || models.some((m) => m.id === cur.model)) return models;
  return [{ id: cur.model, label: String(cur.model).split('/').pop(), provider: 'In use now', brand: cur.brand || '' }, ...models];
}

/** A model by name: the whole name, else its start or end, else all the words in it. Pure. */
export function matchModel(list, query) {
  const q = norm(query); if (!q) return undefined;
  const words = q.split('-').filter(Boolean);
  return list.find((c) => norm(c.id) === q)
    || list.find((c) => norm(c.id).endsWith(q) || norm(c.id).startsWith(q))
    || list.find((c) => words.every((w) => norm(c.id).split('-').includes(w)));
}

const asks = (win, name, detail, ms, none) => new Promise((resolve) => { const t = setTimeout(() => resolve(none), ms); win.dispatchEvent(new CustomEvent(name, { detail: { ...detail, done: (v) => { clearTimeout(t); resolve(v); } } })); });
/** The own models, read anew; none when no message box answers in time. */
export const askOwnModels = (win = window, ms = 4000) => asks(win, 'akron:list-models', {}, ms, []);
/** Chooses a model by name: true or false as the message box found it, undefined when it did not say. Takes at least `least` ms: the window needs them to take the choice over. */
export const chooseModel = async (query, least, win = window, ms = 8000) => (await Promise.all([asks(win, 'akron:set-model', { query }, ms, undefined), new Promise((r) => { setTimeout(r, least); })]))[0];
