'use strict';
/**
 * What is in a job without an AI, told before it goes out as a file or comes in with one: what it opens, types, sends, pays, deletes; the names and addresses that stand in it as fixed text; and which
 * passwords, cards and API keys of the user it uses. Only names, never a value.
 */
const W = require('./words'); const { read, write, SITE } = require('./steps'); const gate = require('../gate'); const one = (t, n = 120) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const walk = (list, f) => { for (const x of list || []) { f(x); walk(x.body, f); walk(x.other, f); } }; const host = (u) => { try { return new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`).host.toLowerCase().replace(/^www\./, ''); } catch (_) { return ''; } };
const goes = (label) => { try { return gate.decide({ command: { cmd: 'click' }, app: { name: 'Safari', bundleId: 'com.apple.Safari' }, element: { id: 'x', label: String(label), kind: 'button', role: 'AXButton', actions: ['press'] }, mode: 'drive' }).category; } catch (_) { return ''; } };
const ORDER = ['Opens', 'Types', 'Sends', 'Pays', 'Deletes', 'Changes files', 'Uses', 'Asks an AI', 'Asks you', 'Runs']; const FILES = new Set(['copyFile', 'moveFile', 'renameFile', 'rename', 'write', 'mkdir', 'dated', 'sort', 'addRow', 'row']);
/** [[what, [names]]], in plain words. `more` reads the simple commands, as the app does. */
function does(lines, { platform = process.platform, more = null } = {}) {
  const r = read(lines, { platform, ...(more ? { more } : {}) }); const found = new Map(); const add = (k, t) => { const v = one(t); if (!v) return; if (!found.has(k)) found.set(k, []); const l = found.get(k); if (!l.includes(v)) l.push(v); };
  walk(r.steps, (x) => {
    if (x.kind === 'open') add('Opens', x.to); else if (x.kind === 'quick') { for (const s of x.steps || []) { if (s.action === 'open') add('Opens', s.site || s.app); if (s.action === 'type') add(SITE.test(String(s.text).trim()) ? 'Opens' : 'Types', s.text); } } else if (x.kind === 'type') add('Types', x.text); else if (x.kind === 'secret') add('Uses', x.what === 'password' ? `your password${x.of ? ` for ${x.of}` : ''}` : `your card${x.of ? ` “${x.of}”` : ''}`);
    else if (x.kind === 'click' && x.name) { const g = goes(String(x.name).split(' > ').pop()); if (g === 'send') add('Sends', `“${x.name}”`); else if (g === 'pay') add('Pays', `“${x.name}”`); else if (g === 'delete') add('Deletes', `“${x.name}”`); } else if (x.kind === 'ai') add('Asks an AI', x.text); else if (x.kind === 'job') add('Runs', x.name); else if (x.kind === 'ask') add('Asks you', x.name); else if (x.kind === 'remove' || x.kind === 'trash' || x.kind === 'delete') add('Deletes', x.path || x.what || x.to || x.from); else if (FILES.has(x.kind)) add('Changes files', (r.lines[x.at] || {}).means);
  });
  return ORDER.filter((k) => found.has(k)).map((k) => [k, found.get(k)]);
}
const PERSONAL = /^\S+@\S+\.\S+$|\d{5,}|^\+?[\d\s()/-]{7,}$/;
/** The fixed texts of a job that somebody else would read: [{ line, text, ask, label }]. `ask`: it looks like something of a person, so it is proposed as a question. */
function texts(lines, { platform = process.platform, more = null } = {}) {
  const r = read(lines, { platform, ...(more ? { more } : {}) }); const out = [];
  walk(r.steps, (x) => { if (x.kind === 'type' && one(x.text).length > 2 && !W.isValue(x.text)) out.push({ line: x.at, text: one(x.text, 200), label: one(x.into, 40), ask: PERSONAL.test(one(x.text)), kind: 'type' }); if (['write', 'addRow', 'say', 'tell'].includes(x.kind) && one(x.text).length > 2 && !W.isValue(x.text) && lines[x.at].includes(String(x.text))) out.push({ line: x.at, text: one(x.text, 200), label: '', ask: PERSONAL.test(one(x.text)), kind: 'put', raw: String(x.text) }); });
  for (const a of r.asks || []) if (a.usual && !out.some((o) => o.kind === 'usual' && o.line === a.at)) out.push({ line: lines.findIndex((l) => l.includes(`{${a.name}}`) && /^(?:ask|frag)/i.test(l.trim())), text: one(a.usual, 200), label: a.name, ask: true, kind: 'usual' }); return out.filter((x) => x.line >= 0).sort((a, b) => a.line - b.line);
}
/** These lines as questions: what stood there is asked for at the start, and does not go out. */
function asQuestions(lines, picked, o = {}) {
  const all = texts(lines, o); const out = lines.slice(); const top = []; const taken = new Set((read(lines, { platform: o.platform || process.platform }).asks || []).map((a) => W.fold(a.name)));
  for (const t of all) { if (!picked.includes(t.line)) continue; if (t.kind === 'usual') { out[t.line] = out[t.line].replace(/,?\s+(?:usually|normally|meist|sonst|normalerweise|standard)\s+[“"„].*$/i, ''); if (out[t.line].includes(t.text)) out[t.line] = write.ask(t.label); continue; } let n = t.label.replace(/[^\p{L}\p{M}\p{N} _-]/gu, ' ').replace(/\s+/g, ' ').trim() || 'Text'; if (n.split(' ').length > 4) n = 'Text'; const base = n; for (let i = 2; taken.has(W.fold(n)) || W.BUILT[W.fold(n)]; i++) n = `${base} ${i}`; taken.add(W.fold(n)); const x = read([out[t.line]], { platform: o.platform || process.platform }).steps[0]; if (!x) continue; if (t.kind === 'put') { out[t.line] = out[t.line].replace(t.raw, () => `{${n}}`); top.push(write.ask(n)); continue; } const gap = /^\s*/.exec(out[t.line])[0]; out[t.line] = `${gap}${write.type(`{${n}}`, x.into || '', x.then || '')}`; top.push(write.ask(n)); }
  return [...top, ...out];
}
/** What a job uses of the user's own: { sites: [host], cards: [name], ai }. A password without a site belongs to one of the pages it opens. */
function uses(lines, { platform = process.platform, more = null } = {}) {
  const r = read(lines, { platform, ...(more ? { more } : {}) }); const sites = new Set(); const pages = new Set(); const cards = new Set(); let any = false; let ai = false; let card = false;
  walk(r.steps, (x) => { if (x.kind === 'open' && SITE.test(String(x.to).trim())) pages.add(host(String(x.to).trim())); if (x.kind === 'secret' && x.what === 'password') { if (x.of) sites.add(host(x.of) || W.fold(x.of)); else any = true; } if (x.kind === 'secret' && x.what !== 'password') { card = true; if (x.of) cards.add(x.of); } if (x.kind === 'ai') ai = true; }); if (any) for (const p of pages) sites.add(p); return { sites: [...sites].filter(Boolean), cards: [...cards], card, ai };
}
/** The way to the user's own folder is their name on this computer: it goes out as ~. */
const homeless = (line, home) => { if (!home) return line; let t = line; for (const h of new Set([home, home.replace(/\\/g, '\\\\'), home.replace(/\\/g, '/')])) t = t.split(h).join('~'); return t; };
module.exports = { does, texts, asQuestions, uses, homeless };
