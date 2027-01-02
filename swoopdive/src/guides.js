'use strict';
/**
 * Guides: how one program is used quickly and by hand, one short file for each (guides/*.md). They all lie on the disk and none is
 * told beforehand: the AI hears the one of the program that is named in the job, or that comes to the front while it works, once in
 * a job, and of its longer parts only the one the job is about. The others it can ask for: with the line `skill Blender > render`
 * where it writes lines, with a look that carries the text "guide Blender > render" where it calls the tools.
 */
const fs = require('fs'); const path = require('path');

const BASE = 1900; const PART = 2000; const PARTS = 6;
const plain = (t) => String(t || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\.(?:app|exe)$/, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** One file → { id, name, mac, win, linux, sites, about, base, parts } or null when it is none. */
function parse(text) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(String(text || '')); if (!m) return null; const head = {}; for (const l of m[1].split(/\r?\n/)) { const x = /^([a-z]+):\s*(.*)$/.exec(l); if (x) head[x[1]] = x[2].trim(); }
  if (!/^[a-z0-9-]{2,40}$/.test(head.id || '') || !head.name) return null; const list = (v) => String(v || '').split(';').map((x) => x.trim()).filter(Boolean); const parts = new Map(); const pieces = m[2].split(/^## +/m); const base = pieces.shift().trim();
  for (const p of pieces.slice(0, PARTS)) { const i = p.indexOf('\n'); const name = p.slice(0, i < 0 ? undefined : i).trim().toLowerCase(); const t = i < 0 ? '' : p.slice(i).trim(); if (name && t) parts.set(name, t); }
  return base ? { id: head.id, name: head.name, mac: list(head.mac), win: list(head.win), linux: list(head.linux), sites: list(head.sites).map((s) => s.toLowerCase()), about: head.about || '', base, parts } : null;
}
/** Lines for another system are left out, and so is the sign before those for this one. On Linux most programs have the keys of Windows: a [linux] line stands right behind the [win] line that it takes the place of. */
const LINE = /^\s*-?\s*\[(mac|win|linux)\]/; const lineOf = (l) => { const m = LINE.exec(l || ''); return m ? m[1] : ''; };
const forSystem = (t, platform) => t.split(/\r?\n/).filter((l, i, all) => { const k = lineOf(l); return !k || (platform === 'darwin' ? k === 'mac' : platform === 'win32' ? k === 'win' : k === 'linux' || (k === 'win' && lineOf(all[i + 1]) !== 'linux')); }).map((l) => l.replace(/^(\s*-?\s*)\[(?:mac|win|linux)\]\s*/, '$1')).join('\n').trim();
/** Its name without the maker before it and the year or number behind it: "Adobe Photoshop 2026" is Photoshop. */
const short = (n) => n.replace(/^(?:adobe|microsoft|autodesk|google|apple) /, '').replace(/ (?:\d+ ?)+$/, '');
const cut = (t, n) => (t.length <= n ? t : t.slice(0, n).replace(/\n[^\n]*$/, ''));
/** How the other parts are asked for: by who writes lines, and by who calls the tools (no tool and no field of its own, so that nobody pays for it who needs no guide). */
const BY_LINE = (g, parts) => `More, when you need it, with a line of its own: ${parts.map((p) => `skill ${g.name} > ${p}`).join(', ')}`;
const BY_TOOL = (g, parts) => `More, when you need it: action look with text "guide ${g.name} > ${parts[0]}"${parts.length > 1 ? ` (or ${parts.slice(1).join(', ')})` : ''}`;
const ASKED = /^\s*guide:?\s+([^>]+?)\s*(?:>\s*(.+?)\s*)?$/i;
/** What the system writes into its own window for opening and saving files. */
const PANEL = /^(?:save as|where|file name)[: ]*$/i;
/** Which program is in front, in which of its windows, on which page, as a snapshot of the screen has it. */
function placeIn(snap) {
  if (!snap || !snap.app || !snap.app.name) return null; const all = snap.elements || []; const says = (re) => all.some((e) => re.test(String(e.label || '')));
  return { app: snap.app.name, title: snap.focusedWindow || '', url: snap.page || '', panel: says(PANEL) && says(/^cancel$/i), silent: snap.silent === true };
}

function createGuides({ dir = path.join(__dirname, '..', 'guides'), platform = process.platform, read = (f) => fs.readFileSync(f, 'utf8'), names = (d) => fs.readdirSync(d) } = {}) {
  let all = null; const load = () => { if (all) return all; all = []; let files = []; try { files = names(dir).filter((f) => /^[a-z0-9-]+\.md$/.test(f)); } catch (_) {} for (const f of files) { try { const g = parse(read(path.join(dir, f))); if (g) all.push(g); } catch (_) {} } return all; };
  /** The same ahead of the first job, a few at a time, so that nothing else waits meanwhile: a hundred small files take a third of a second. */
  async function ahead(rest = () => new Promise((r) => { const t = setTimeout(r, 5); if (t.unref) t.unref(); })) { if (all) return; const mine = []; let files = []; try { files = names(dir).filter((f) => /^[a-z0-9-]+\.md$/.test(f)); } catch (_) {} for (const [i, f] of files.entries()) { if (i % 4 === 3) await rest(); if (all) return; try { const g = parse(read(path.join(dir, f))); if (g) mine.push(g); } catch (_) {} } if (!all) all = mine; }
  const here = (g) => (platform === 'win32' ? g.win : platform === 'darwin' ? g.mac : g.linux);
  const called = (g) => [...here(g), ...(platform === 'linux' && !g.linux.length ? [] : [g.name])]; // a guide that knows nothing of Linux is not told there: the calculator of GNOME is another one
  /** The guide of the program with this name, or of the page at this address. */
  function of(app, url = '', title = null) {
    const at = String(url || '').toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, ''); if (at) { const site = load().filter((g) => g.sites.some((s) => at === s || at.startsWith(`${s}/`) || at.startsWith(`${s}?`) || at.split('/')[0].endsWith(`.${s}`))).sort((a, b) => Math.max(...b.sites.map((s) => s.length)) - Math.max(...a.sites.map((s) => s.length)))[0]; if (site) return site; }
    const n = plain(app); if (!n) return null; const own = load().filter((g) => called(g).some((x) => plain(x) === n)); if (own.length < 2) { if (own.length) return own[0]; } else { // Several programs of one maker that go by one name, as LibreOffice does: the window says which one it is.
      const t = ` ${plain(title)} `; const one = own.find((g) => t.includes(` ${plain(g.name).split(' ').pop()} `)); return one || (title === null ? own[0] : null); }
    // "Adobe Photoshop 2026", "Blender 5.1": the name with its year or its number behind it, or its maker before it.
    const alike = (x) => short(x) === short(n) || (x.length > 4 && n.startsWith(`${x} `) && /^(?:(?:trial|beta|preview|stable|mono|win64|portable|v?\d+) ?)+$/.test(n.slice(x.length + 1)));
    return load().find((g) => called(g).some((x) => alike(plain(x)))) || null;
  }
  // Names that are everyday words too are no program by themselves: "take notes", "the numbers", "a word with her".
  const COMMON = new Set(['notes', 'numbers', 'pages', 'word', 'maps', 'mail', 'messages', 'photos', 'calendar', 'contacts', 'reminders', 'preview', 'edge', 'signal', 'finder', 'unity', 'motion', 'paint', 'settings', 'outlook', 'calculator', 'music', 'logic', 'live', 'access', 'teams', 'zoom', 'slack', 'draw', 'files', 'slides', 'docs', 'sheets', 'drive']);
  /** The programs a job names, two at most. */
  function named(task) {
    const t = ` ${plain(task)} `; const raw = String(task || ''); const out = [];
    for (const g of load()) {
      if (!here(g).length && !g.sites.length) continue; const full = plain(g.name); const w = t.includes(` ${full} `) ? full : short(full); const i = w ? t.indexOf(` ${w} `) : -1; if (i < 0) continue;
      // Written like a name, and said to be worked in: "in Notes", "open Numbers".
      if (COMMON.has(w)) { const name = `${w[0].toUpperCase()}${w.slice(1)}`; if (![...raw.matchAll(new RegExp(`(\\p{L}+)\\s+${name}(?!\\p{L})`, 'gu'))].some((m) => /^(?:in|with|open|using|use|start|launch|app|mit|öffne|dans|ouvre|con|abre|apri|em|abra)$/i.test(m[1]))) continue; }
      out.push({ g, i, n: w.length });
    }
    return out.filter((x) => !out.some((y) => y !== x && y.n > x.n && ` ${plain(y.g.name)} `.includes(` ${plain(x.g.name)} `))).sort((a, b) => a.i - b.i).slice(0, 2).map((x) => x.g);
  }
  /** The part a job is about, by its words: "let it move as an animation" → animation. */
  const partFor = (g, task) => { const w = plain(task).split(' ').filter((x) => x.length > 3); return [...g.parts.keys()].find((p) => w.some((x) => x.slice(0, Math.max(5, p.length - 3)) === p.slice(0, Math.max(5, p.length - 3)))) || ''; };
  function textOf(g, { part = '', task = '', more = BY_LINE } = {}) {
    if (part) { const k = [...g.parts.keys()].find((p) => p === plain(part)) || [...g.parts.keys()].find((p) => p.startsWith(plain(part).slice(0, 4))); return k ? `${g.name}, ${k}:\n${cut(forSystem(g.parts.get(k), platform), PART)}` : `The guide for ${g.name} has no part “${String(part).slice(0, 40)}”. It has: ${[...g.parts.keys()].join(', ') || 'none'}.`; }
    const one = partFor(g, task); const rest = [...g.parts.keys()].filter((p) => p !== one);
    return [`How ${g.name} is used quickly (from SwoopDive itself; names of menus are the English ones):\n${cut(forSystem(g.base, platform), BASE)}`, one ? `${one}:\n${cut(forSystem(g.parts.get(one), platform), PART)}` : '', rest.length ? more(g, rest) : ''].filter(Boolean).join('\n');
  }
  /** For one job: what is told when a program comes up, each only once; `had` is what was told before it in the same talk. */
  function forJob(task = '', { more = BY_LINE, had = new Set() } = {}) {
    const give = (g) => { if (!g || had.has(g.id)) return ''; had.add(g.id); return textOf(g, { task, more }); };
    const front = (app, url, title = '') => give(of(app, url, title)); const panel = () => give(load().find((g) => g.id === ({ win32: 'win-file-dialog', darwin: 'mac-file-panel' }[platform] || 'linux-file-dialog')));
    /** `place` from placeIn. Before anything was opened or done (`begun` false) a program is only in front by chance: then it counts when the job names it. */
    const at = (place, begun = true) => { if (!place || !place.app) return ''; const g = of(place.app, place.url, place.title); if (!begun && !(g && named(task).includes(g))) return ''; return [give(g), place.panel ? panel() : ''].filter(Boolean).join('\n\n'); };
    return { start: () => named(task).map(give).filter(Boolean).join('\n\n'), front, panel, at, had: () => [...had] };
  }
  /** What a call of the tools asks of the guides; `only`: it asks for nothing else, so nothing has to be done on the screen for it. A look with any other text stays a look. */
  function asked(a) {
    const steps = !a ? [] : a.action ? [a] : Array.isArray(a.steps) ? a.steps : []; const said = []; let n = 0;
    for (const s of steps) { const m = s && s.action === 'look' ? ASKED.exec(String(s.text || '')) : null; const g = m && find(m[1]); if (!g && !(m && m[2])) continue; n++; said.push(g ? textOf(g, { part: m[2] || '', more: BY_TOOL }) : `There is no guide for “${m[1].slice(0, 40)}”.`); }
    return { text: [...new Set(said)].join('\n\n'), only: n > 0 && n === steps.length && !a.task && !a.app };
  }
  const find = (name) => { const n = plain(name); return load().find((g) => plain(g.name) === n || g.id === n) || of(name); };
  return { of, named, textOf, forJob, asked, find, ahead, list: () => load().map((g) => ({ id: g.id, name: g.name, about: g.about, parts: [...g.parts.keys()] })) };
}

/** Whether a call of the tools opens or does something: from then on what is in front belongs to the job. */
const begins = (name, a) => { const does = (s) => !!s && !!s.action && !/^(?:look|wait)$/.test(s.action); return !!a && (/_start$/.test(name) && !!String(a.app || '').trim() || does(a) || Array.isArray(a.steps) && a.steps.some(does)); };

let shelf = null;
/** The guides that come with SwoopDive, read once. */
const ours = () => shelf || (shelf = createGuides());

/** The skills of a job, with the parts of the guides beside them: the same line asks for both, and a skill of the user with that name comes first. */
const NO_SKILLS = { text: '', known: '', given: [], skill: null, named: false, hears: () => '', waits: () => false, promised: () => false, take: async () => ({ say: 'Skills cannot be changed here.' }) };
function withGuides(skills, guides) {
  const base = skills || NO_SKILLS;
  const mine = (k) => (k.op === 'use' && k.file ? guides.find(k.name) : null);
  return { ...base, hears: (t) => base.hears(t), promised: (a, b) => base.promised(a, b), waits: (k) => k.op === 'find' || (k.op === 'setting' || k.op === 'camera' || k.op === 'talk') && base.waits(k) || k.op === 'use' && (mine(k) ? true : base.waits(k)), async take(k) { const g = mine(k); if (g) return { say: `${guides.textOf(g, { part: k.file })}\nNow go on with the job.` }; return base.take(k); } };
}
module.exports = { NO_SKILLS, createGuides, withGuides, parse, placeIn, begins, ours, BY_TOOL };
