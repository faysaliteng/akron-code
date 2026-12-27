'use strict';
/**
 * Jobs without an AI go out as a file and come in with one (.akron, akron-file.js), for SwoopDive and for Akron Code: what is in it is shown first, in both directions, and nothing of a file runs or is
 * kept before the user has taken it. Passwords, cards and API keys go along only when the user has ticked them, only with a password, and are never given to a page: it gets their names.
 */
const fs = require('fs'); const path = require('path'); const A = require('../akron-file'); const I = require('./inside'); const W = require('./words'); const { read } = require('./steps'); const { tight, called } = require('../wallet');
const END = '.akron'; const nameFor = (t) => `${String(t || 'Jobs').normalize('NFC').replace(/[\\/:*?"<>|\p{C}]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|[. ]+$/g, '').slice(0, 60) || 'Jobs'}${END}`; const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
/**
 * @param {object} o
 *   jobs                  createOwnJobs: all(), by(id), called(name), save(p), and plan(p) of the app, if it has plans
 *   lock                  createAkronLock: the saved password for such files
 *   vault, wallet         the passwords and cards of this computer (vault.js, wallet.js), or null
 *   keys                  { list() → [{ id, name, inUse }], get(id) → { id, name, key, url, model, format }, has(x) → id or '', put(x, over) } of the AI services, or null
 *   plansOf(name)         the times a job is planned for: [{ …when }]; addPlan(job, when) writes one down that is off
 *   to({ name })          asks where to save: { path } or { none }; from() asks for files: { paths } or { none }
 *   by, home, platform, more, emit(event)
 */
function createShare(o) {
  const platform = o.platform || process.platform; const home = o.home || require('os').homedir(); const how = { platform, ...(o.more ? { more: o.more } : {}) }; const emit = o.emit || (() => {}); let queue = []; let now = null; // queue: files that wait; now: the one that is before the user
  const no = (error, more = {}) => ({ ok: false, error, ...more }); const said = (e) => no(e && (e.akron || e.code === 'wallet') ? e.message : 'That did not work. Try again.', e && e.akron ? { code: e.code } : {});
  /** These jobs, and those they run, each once. */
  function chosen(ids) { const out = []; const add = (j) => { if (!j || out.includes(j)) return; out.push(j); for (const [k, l] of I.does(j.lines, how)) if (k === 'Runs') for (const n of l) add(o.jobs.called(n)); }; for (const id of ids || []) add(o.jobs.by(id)); return out; }
  const logins = () => (o.vault ? o.vault.list().filter((e) => !e.old) : []); const cards = () => (o.wallet ? o.wallet.list() : { cards: [], addresses: [] }); const services = () => (o.keys ? o.keys.list() : []);
  const NAMES = { p: (e) => `Password for ${e.site} (${e.user})`, c: (c) => `${called(c)}`, a: (a) => `Address: ${a.name}`, k: (k) => `API key: ${k.name}` };
  const everything = () => [...logins().map((e) => ({ id: `p:${e.site}|${e.user}`, text: NAMES.p(e) })), ...cards().cards.map((c) => ({ id: `c:${c.id}`, text: NAMES.c(c) })), ...cards().addresses.map((a) => ({ id: `a:${a.id}`, text: NAMES.a(a) })), ...services().map((k) => ({ id: `k:${k.id}`, text: NAMES.k(k) }))];
  /** What these jobs really use of it. */
  function used(list) {
    const ids = new Set(); for (const j of list) { const u = I.uses(j.lines, how); for (const s of u.sites) for (const e of logins()) if (e.site === s || e.site.endsWith(`.${s}`) || W.fold(e.site) === W.fold(s)) ids.add(`p:${e.site}|${e.user}`); if (u.card) { const l = cards().cards; const c = u.cards.length ? u.cards.map((n) => l.find((x) => tight(x.name) === tight(n))).filter(Boolean) : l.slice(0, 1); for (const x of c) ids.add(`c:${x.id}`); } if (u.ai || j.ai) for (const k of services()) if (k.inUse) ids.add(`k:${k.id}`); }
    return everything().filter((x) => ids.has(x.id));
  }
  /** Before it goes out: the names and addresses that stand in it, and what it uses that is secret (names only). */
  function inside({ ids = [] } = {}) {
    const list = chosen(ids); if (!list.length) return no('This job is not there any more.'); const values = []; const n = list.length;
    list.forEach((j) => { for (const t of I.texts(j.lines, how)) values.push({ id: `${j.id}:${t.line}`, text: t.text, ask: t.ask, where: `step ${t.line + 1}${n > 1 ? ` of “${j.name}”` : ''}` }); }); const all = everything(); const count = (k) => all.filter((x) => x.id[0] === k).length;
    return { ok: true, jobs: list.map((j) => j.name), along: list.filter((j) => !ids.includes(j.id)).map((j) => j.name), values: values.slice(0, 400), secrets: used(list), all: { n: all.length, passwords: count('p'), cards: count('c'), addresses: count('a'), keys: count('k') }, plans: o.plansOf ? list.reduce((m, j) => m + o.plansOf(j.name).length, 0) : 0, lock: o.lock ? o.lock.state() : { set: false, never: false } };
  }
  async function taken(ids) {
    const out = { passwords: [], cards: [], addresses: [], keys: [] }; const gone = []; for (const id of ids) {
      const k = id[0]; const rest = id.slice(2); try {
        if (k === 'p') { const e = logins().find((x) => `${x.site}|${x.user}` === rest); const secret = e && await o.vault.reveal(e.site, e.user); if (secret) out.passwords.push({ site: e.site, user: e.user, secret }); else gone.push(id); }
        else if (k === 'c' || k === 'a') { const l = cards(); const e = [...l.cards, ...l.addresses].find((x) => x.id === rest); const v = e && await o.wallet.take(rest); if (!v) gone.push(id); else if (k === 'c') out.cards.push({ name: e.name, ...v }); else out.addresses.push({ name: e.name, use: e.use, lines: v }); } else if (k === 'k') { const v = o.keys && o.keys.get(rest); if (v && v.key) out.keys.push(v); else gone.push(id); }
      } catch (_) { gone.push(id); }
    } return { out, gone };
  }
  /** Into a file. `ask`: the values that become questions; `secrets`: what goes along of the passwords, cards and keys, `all`: everything; `locked`: only with a password. */
  async function out({ ids = [], ask = [], secrets = [], all = false, locked = false, password = '', plans = true, path: to = '' } = {}) {
    const list = chosen(ids); if (!list.length) return no('This job is not there any more.'); const known = new Set(everything().map((x) => x.id)); const picked = all ? [...known] : [...new Set(secrets.map(String))].filter((x) => known.has(x)); const close = !!locked || picked.length > 0 || !!password; let word = close ? String(password || '') : '';
    if (close && !word && o.lock) word = await o.lock.take(); if (close && !word) return no(picked.length ? 'Passwords, cards and API keys go into a file only with a password. Write one.' : 'Write a password.', { needsPassword: true });
    const where = to ? { path: to } : await o.to({ name: nameFor(list.length === 1 || list.length === chosen(ids.slice(0, 1)).length ? list[0].name : 'Your jobs') }); if (!where || where.none || !where.path) return { ok: false, no: true }; let hid = null;
    try {
      if (picked.length) { const t = await taken(picked); if (t.gone.length) return no(`This could not be read from the secret store of this computer: ${everything().filter((x) => t.gone.includes(x.id)).map((x) => x.text).join(', ')}. No file was made.`); hid = t.out; }
      const made = list.map((j) => ({ name: j.name, lines: I.asQuestions(j.lines, ask.filter((x) => String(x).startsWith(`${j.id}:`)).map((x) => Number(String(x).slice(j.id.length + 1))), how).map((l) => I.homeless(l, home)), ...(j.say ? { say: j.say } : {}), ...(j.ai ? { ai: true } : {}), ...(plans && o.plansOf && o.plansOf(j.name).length ? { plans: o.plansOf(j.name) } : {}) }));
      const bytes = await A.pack(made, { password: word, secrets: hid, by: o.by || 'SwoopDive', at: Date.now() }); const file = /\.akron$/i.test(where.path) ? where.path : `${where.path}${END}`; const tmp = `${file}.${process.pid}.part`; await fs.promises.writeFile(tmp, bytes, { mode: 0o600 }); await fs.promises.rename(tmp, file); return { ok: true, name: path.basename(file), jobs: made.length, secrets: picked.length, ...(word && A.weak(word) ? { short: A.weak(word) } : {}) };
    } catch (e) { return e && e.akron ? said(e) : no(`The file could not be written${e && e.code && /^E[A-Z]+$/.test(e.code) ? ` (${{ ENOSPC: 'the disk is full', EACCES: 'this folder may not be changed', EPERM: 'this folder may not be changed', EROFS: 'this disk may not be changed' }[e.code] || e.code})` : ''}.`); }
  }

  // ---- in ----------------------------------------------------------------------------------------------------------------------------------------------
  const secretsIn = (s) => { if (!s) return []; return [...s.passwords.map((x, i) => ({ id: `p${i}`, x, text: NAMES.p(x), there: logins().some((e) => e.site === x.site && e.user.toLowerCase() === String(x.user).toLowerCase()) })), ...s.cards.map((x, i) => ({ id: `c${i}`, x, text: `${x.name || 'A card'}, ending ${String(x.number || '').slice(-4)}`, there: cards().cards.some((c) => tight(c.name) === tight(x.name)) })), ...s.addresses.map((x, i) => ({ id: `a${i}`, x, text: NAMES.a(x), there: cards().addresses.some((c) => tight(c.name) === tight(x.name)) })), ...s.keys.map((x, i) => ({ id: `k${i}`, x, text: NAMES.k({ name: x.name || x.id }), there: !!(o.keys && o.keys.has(x)) }))]; };
  /** What the user gets to see of it: every step, what it does, and of what is secret only names and numbers. */
  function view(f) {
    const s = f.open.secrets; return { name: f.name, by: f.open.by, jobs: f.open.jobs.slice(0, 200).map((j) => { const r = read(j.lines, how); return { name: j.name, lines: j.lines.slice(0, 600).map((text, i) => ({ text, depth: r.lines[i].depth || 0, ok: r.lines[i].ok || !text.trim() })), n: j.lines.length, does: I.does(j.lines, how).map(([k, l]) => [k, l.slice(0, 20)]) }; }), count: f.open.jobs.length, plans: f.open.jobs.reduce((n, j) => n + (j.plans || []).length, 0),
      ...(s ? { secrets: { text: [s.passwords.length ? many(s.passwords.length, 'password') : '', s.cards.length ? many(s.cards.length, 'card') : '', s.addresses.length ? many(s.addresses.length, 'address', 'addresses') : '', s.keys.length ? many(s.keys.length, 'API key') : ''].filter(Boolean).join(', '), list: secretsIn(s).map(({ id, text, there }) => ({ id, text, there })) } } : {}) };
  }
  /** The next file that waits. A saved password is tried by itself when the user has ticked that. */
  async function next() {
    now = null; const f = queue.shift(); if (!f) return null; const p = A.peek(f.bytes); if (!p.locked) { f.open = await A.open(f.bytes); f.bytes = null; now = f; return view(f); } const word = o.lock ? await o.lock.take() : ''; if (word) { try { f.open = await A.open(f.bytes, { password: word }); f.bytes = null; now = f; return view(f); } catch (e) { if (e.code !== 'akron_wrong') throw e; f.other = true; } } now = f; return { name: f.name, locked: true, ...(f.other ? { other: true } : {}) };
  }
  const start = async (list) => { queue = list; const bad = []; while (queue.length) { const n = queue[0].name; try { const c = await next(); return { ok: true, came: c, ...(bad.length ? { bad } : {}) }; } catch (e) { bad.push(`${n}: ${said(e).error}`); } } return no(bad.join(' ')); };
  async function look({ paths = [] } = {}) {
    const list = []; const bad = []; for (const p of paths.map(String).slice(0, 50)) { const name = path.basename(p); try { const s = await fs.promises.stat(p); if (!s.isFile()) bad.push(`${name} is no file.`); else if (s.size > A.MOST.file) bad.push(`${name}: ${A.TELLS.big}`); else list.push({ name, bytes: await fs.promises.readFile(p) }); } catch (_) { bad.push(`${name} could not be read.`); } }
    if (!list.length) return no(bad.join(' ') || 'There is no file.'); const r = await start(list); return bad.length ? { ...r, ...(r.ok ? { bad: [...bad, ...(r.bad || [])] } : { error: [...bad, r.error].join(' ') }) } : r;
  }
  async function unlock({ password = '' } = {}) { if (!now || !now.bytes) return no('There is no file to open.'); if (!password) return no('Write the password.'); try { now.open = await A.open(now.bytes, { password: String(password) }); now.bytes = null; return { ok: true, came: view(now) }; } catch (e) { return said(e); } }
  const after = async (r) => { while (queue.length) { try { const c = await next(); if (c) return { ...r, came: c }; } catch (e) { r = { ...r, bad: [...(r.bad || []), said(e).error] }; } } now = null; return r; };
  /** Taken: the jobs into the list, their times off, and what is secret only when `secrets` says so. What is here already under the same name stays as it is, unless it stands in `over`. */
  async function accept({ secrets = false, over = [] } = {}) {
    if (!now || !now.open) return no('There is no file to take.'); const f = now; const all0 = f.open.jobs.length; const names = new Map(); const add = []; const bad = [];
    for (const j of f.open.jobs) { const here = o.jobs.called(j.name); if (here && here.lines.join('\n') === j.lines.join('\n')) { names.set(W.fold(j.name), here.name); continue; } let n = j.name; const base = j.name.slice(0, 54).trim(); for (let i = 2; o.jobs.called(n) || add.some((a) => W.fold(a.name) === W.fold(n)); i++) n = `${base} ${i}`; names.set(W.fold(j.name), n); add.push({ ...j, name: n }); }
    let took = 0; let off = 0; for (const j of add.reverse()) {
      const lines = j.lines.map((l) => { const x = read([l], how).steps[0]; const to = x && x.kind === 'job' && names.get(W.fold(x.name)); return to && to !== x.name ? `${/^\s*/.exec(l)[0]}Run my job ${W.quote(to)}` : l; }); const p = { name: j.name, lines, ai: !!j.ai, from: 'file' }; let r = o.jobs.save({ ...p, say: j.say || '' }); if (!r.ok && j.say) r = o.jobs.save(p); if (!r.ok) { bad.push(`“${j.name}”: ${r.error}`); continue; } took++;
      for (const when of o.addPlan ? j.plans || [] : []) { try { const q = await o.addPlan(r.id, when); if (q && q.ok) off++; else bad.push(`A time of “${j.name}” was not taken: ${(q && q.error) || 'it does not work here'}`); } catch (_) { bad.push(`A time of “${j.name}” was not taken.`); } }
    }
    let kept = 0; const left = []; if (secrets && f.open.secrets) for (const s of secretsIn(f.open.secrets)) { if (s.there && !over.includes(s.id)) { left.push(s.text); continue; } try { await put(s.id[0], s.x); kept++; } catch (e) { bad.push(`${s.text} was not kept${e && e.code === 'wallet' ? `: ${e.message}` : '.'}`); } }
    f.open = null; emit({ kind: 'own_list' }); return after({ ok: true, jobs: took, same: all0 - add.length, plans: off, secrets: kept, ...(left.length ? { left } : {}), ...(bad.length ? { bad } : {}) });
  }
  async function put(kind, x) {
    if (kind === 'p') { if (!o.vault) throw new Error('none'); await o.vault.keep(String(x.site), String(x.user), String(x.secret)); return; } if (kind === 'k') { if (!o.keys) throw new Error('none'); await o.keys.put(x); return; } if (!o.wallet) throw new Error('none'); const l = cards(); const same = (kind === 'c' ? l.cards : l.addresses).find((c) => tight(c.name) === tight(x.name)); const id = same ? { id: same.id } : {};
    if (kind === 'c') await o.wallet.saveCard({ ...id, name: x.name, number: x.number, holder: x.holder, code: x.code || '', noCode: !x.code, month: x.month, year: x.year }); else await o.wallet.saveAddress({ ...id, name: x.name, use: x.use, lines: x.lines });
  }
  async function refuse() { if (now) { now.open = null; now.bytes = null; } return after({ ok: true }); }
  const pick = async () => { const r = o.from ? await o.from() : { none: true }; return !r || r.none || !r.paths || !r.paths.length ? { none: true, ok: true } : look({ paths: r.paths }); };
  /** The settings group "Job files (.akron)". `do`: '' only tells whether one is set; set, change, remove, never (`on`). None of them gives the password back. */
  const password = async ({ do: what = '', password: p = '', again = '', on = false } = {}) => { if (!o.lock) return no('There is no secret store here.'); if (what === 'set' || what === 'change') return o.lock.set(p, again); if (what === 'remove') return o.lock.remove(); if (what === 'never') return o.lock.never(on === true); return { ok: true, ...o.lock.state() }; };
  return { inside, export: out, pick, look, unlock, accept, refuse, password, forget() { queue = []; now = null; } };
}
module.exports = { createShare, nameFor };
