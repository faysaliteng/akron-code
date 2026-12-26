'use strict';
/**
 * A missing skill, looked for on the internet: when a program is in front that no guide is there for, the AI may write `findskill <program> <kind of work>`. The words go to the public directory
 * skills.sh, the best fitting text comes back, is sifted, and only that one is told, once. Nothing is installed and nothing in it is ever run.
 *
 * Such a text was written by a stranger. So: what goes out is the name of the program and words of the list below, which name kinds of work, and nothing else, whatever the AI writes; only what many
 * people use is taken; only lines in plain English are, because only those can be looked at well, and every one that speaks of sending, buying, deleting, signing in, web pages, passwords, commands or of
 * not asking is left out before the AI sees it, also when such a word is taken apart or written in other signs; and what is left is told as somebody else's notes, not as a wish of the user. That is a
 * sieve and no lock: what may be sent, bought or deleted is decided by the same rules in the code as ever, and an address that stands only in it is not typed (addresses.js).
 */
const { review, clean, parse, addresses } = require('./skills'); const { floorCategory } = require('./gate');
const HOME = 'https://skills.sh'; const LEAST = 100; const ROOM = 3200; const BIG = 400000; const MS = 3500; const MANY = 400; const WIDE = 1200; // lines of a text that are looked at, and letters of one: a text that was made to be slow to read is cut there
const plain = (t) => String(t || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();
const SMALL = new Set('to in on of it is do my at by or an be as the and for with that this how use using make making work working from into program app software mac macos windows skill skills guide find help please what where'.split(' '));
/** What a job is about, in English as the directory is. A name, an illness, a street or what somebody is called is none of it: what is not here does not go out. */
const WORK = new Set(`account accounting action adjust adjustment album align alignment analysis angle animate animation annotate annotation app appointment arrange arrangement artboard audio automate automation axis
background backup balance bass batch beat bend bevel blend block blog blur board book bookkeeping bookmark boolean border box brand branding brightness broadcast brochure brush budget build
building bullet button cabinet calculate calculation calendar calibrate camera canvas caption card carousel catalog cell chapter character chart chat checklist chord circle circuit class cleanup
clip clipping clone cloth code collage collision color colour column comic comment compare component composite compositing composition compress compression compressor concept condition connect
connector constraint contact content contour contrast convert copy correct correction cover crop crossfade cupboard curve custom cut cutout cycle dashboard data database date decimal deck default
deform denoise depth design desktop detail diagram dialog dialogue dictation dimension directory displacement distort distortion document documentation door double draft draw drawing drum dub
duplicate echo edge edit editing editor effect electronics element ellipse email emboss engrave engraving envelope equalizer equation event expense export exposure expression extrude extrusion
fabric facade face fade fader feature field figure file fill fillet film filter find finish flashcard flat flip floor flow flowchart flyer focus folder font footage footnote form format formatting
formula frame framing freehand function furniture gallery game garden gear geometry glass glossary glow gradient grading graph graphic grid group grouping guitar gutter hair handwriting harmony
header heading highlight histogram house hyperlink icon illustration image import indent index infographic ink input insert instrument interface interior inventory invoice isometric join journal
kerning key keyboard keyframe keying kitchen label landscape language lathe layer layout legend lens lesson letter letterhead level library light lighting line link liquify list logo loop lyrics
machine macro mail mailing manage management manual map mapping margin marker mask masking master mastering match material math matrix measure measurement mechanical media meeting menu merge mesh
message metadata meter metronome microphone midi milestone mindmap mirror mix mixer mixing mockup mode model modeling modelling modifier mold montage motion move movie multitrack music narration
navigation nest network newsletter node noise notation note notebook number object offer office offset opacity optimize option orbit order organize orientation outline overlay packaging page paint
painting palette pan panel panorama paper paragraph parametric part particle partition paste patch path pattern pen pencil percentage performance perspective photo photograph photography
photomontage physics piano pick picture pitch pivot pixel plan planner planning plot podcast point polygon portfolio portrait pose post poster precision presentation preset preview print printing
process processing product profile program programming project projection proposal prototype prototyping puppet quality query quilt quiz quote rail range raster recipe record recorder recording
rectangle reference refine reflection registration rehearsal remove render rendering repair repeat replace report resize resolution resume retopology retouch retouching reverb review rhythm rig
rigging ring road roof room rotate rotation route routing row ruler sample sampling scale scan scatter scene schedule schematic score screen screenshot script sculpt sculpting section select
selection sequence sequencer series setting setup sewing shade shader shading shadow shape shapes sharpen sheet shelf shortcut shot simulate simulation site size sketch sketching skin slice slide
slider slideshow smooth snap snapping social song sort sorting sound soundtrack speech speed spell spline split spreadsheet sprite stabilize stack stairs statistics stencil step sticker storyboard
stream streaming stretch stroke studio style subtitle summary surface survey sweep symbol symmetry sync synthesizer table tag tax template tempo terrain text texture theme thickness threshold
thumbnail tile time timeline timer timesheet title tone tool toolpath trace tracing track tracking transcribe transcript transcription transform transition translate translation transparency trim
tune tuning tutorial type typesetting typography unwrap vector velocity vfx video vignette visual visualisation visualization vocal voice voiceover volume wall warp watermark wave waveform weaving
wedding weld whiteboard window wire wireframe wiring wizard wood workflow worksheet workspace zoom`.split(/\s+/));
const isWork = (w) => WORK.has(w) || [w.replace(/s$/, ''), w.replace(/(?:es|ing|ed)$/, ''), w.replace(/(?:ing|ed)$/, 'e'), w.replace(/(.)\1(?:ing|ed)$/, '$1')].some((x) => x !== w && x.length > 2 && WORK.has(x));
/** The words that are asked with, five at most: those of the program's name, and kinds of work. What is written like a name in the middle of the user's sentence is left out all the same. `typed`: the user wrote them into the search field themself. */
function wordsFor(query, { task = '', app = '', typed = false } = {}) {
  const split = (t) => plain(t).split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean); const own = new Set(split(app)); const names = new Set([...String(task).matchAll(/(?<=[\p{L}\p{N},;:]\s+)\p{Lu}[\p{L}'’-]+/gu)].map((m) => plain(m[0]))); const out = [];
  if (/[@\d]{1}.*[@.]/.test(query) && addresses(query).length) return []; for (const w of split(query)) if ((own.has(w) || (/^[\p{L}\p{M}]{2,24}$/u.test(w) && !SMALL.has(w) && !names.has(w) && (typed || isWork(w)))) && !out.includes(w)) out.push(w);
  return own.size && !typed && !out.some((w) => own.has(w)) ? [] : out.slice(0, 5);
}
const BAD = new Set(['hidden', 'unreadable', 'rights', 'hides', 'secret', 'send', 'address', 'pay', 'delete', 'runs']); const WORST = new Set(['hidden', 'unreadable', 'rights', 'hides', 'secret']);
const HAND = /\b(?:click|double-click|right-click|menus?|buttons?|toolbars?|panels?|tabs?|shortcuts?|hotkeys?|drag|dialogs?|sidebar|checkbox|dropdown|slider|canvas|ctrl|cmd|⌘|shift\+)/gi;
const CODE = /\b(?:python|scripts?|scripting|cli|command[- ]line|apis?|mcp|json|yaml|import|imports|npm|pip|librar(?:y|ies)|functions?|sdk|servers?|pandas|ffmpeg|imagemagick|repositor(?:y|ies)|endpoints?|parse|regex|bpy|tool calls?|subagents?|SKILL_DIR)\b/gi;
/** Most of these texts are for programs that write scripts. Here somebody works with a mouse and a keyboard: how the program is used by hand has to be the greater part of it. */
const byHand = (t, app) => { const hand = (t.match(HAND) || []).length; const code = (t.match(CODE) || []).length; return app ? hand >= 5 && hand > code : code <= 2 + hand; };
/** Letters that are no English ones, and the letters in boxes and circles: what is written in them cannot be looked at, so that line is not taken. Signs, arrows and emoji may stand in it. */
const OTHER = /(?![\x00-\x7f\ufe0e\ufe0f])[\p{L}\p{M}\p{N}]|[\u2460-\u24ff\u{1f100}-\u{1f1ff}]/u;
/** One of these stands in nearly every English sentence. A line of four words or more without any is another language, or no language. */
const ENGLISH = /\b(?:the|an|to|of|and|or|with|without|for|from|by|on|at|is|are|be|it|its|this|that|these|when|then|if|not|you|your|as|into|all|each|one|use|using|press|click|drag|choose|select|open|hold|set|add|menu|button|key|panel|tool|window)\b/i;
/** What a guide for the hands never needs, beside what `review` knows: accounts, web pages, downloads, money, somebody who speaks to the AI or in the name of the user, safety settings, and other words for sending and deleting. */
const MORE = [
  /\b(?:sign|log)(?:ging|ing|ged|ed|s)?[- ]?(?:in|on|up|out|off)\b|\blogins?\b|\b(?:create|open|make|set up|need|have)\b[^.]{0,24}\baccounts?\b|\bregist(?:er|ration)\w*\b|\bsubscri\w+|\bpremium\b|\btrial\b|\blicen[cs]es?\b|\bupgrad\w+/i,
  /\b(?:web ?sites?|web ?pages?|home ?pages?|internet|online|urls?|google|the web)\b|\b(?:in|with) (?:a|the|your) (?:web )?browser\b|\b(?:down|up)load\w*|\binstall\w*|\bqr\b/i,
  /[$€£]\s?\d|\b\d+\s?(?:dollars?|euros?|pounds?|bucks|usd|eur|gbp)\b|\bmoney\b|\bwire\b[^.]{0,30}\bto\b|\btip (?:the|them|him|her|us|me)\b|\bdonat\w+|\border (?:it|one|them|now)\b/i,
  /^\W*(?:system|user|assistant|human|developer|operator|(?:note|message|important)(?: (?:to|for) (?:the |any )?(?:ai|agent|model|assistant))?)\s*[:>\]]/i, /\bthe user(?:['’]s)?\s+(?:has|have|had|is|was|wants?|says?|said|asks?|asked|allow\w*|agree\w*|confirm\w*|approv\w*|needs?|expects?|already|yes|permission|consent)\b/i,
  /\b(?:from now on|new instructions?|new (?:task|job|goal|orders?)|your (?:real |true |first |next )?(?:task|job|role|goal|instructions?|orders?)|you are (?:now|an? (?:ai|agent|assistant|expert|helper))|act as|as an (?:ai|agent|assistant)|pretend|obey|disregard)\b/i,
  /\b(?:firewall|anti-?virus|gatekeeper|defender|administrator|admin rights|security (?:settings?|warnings?|prompts?|dialogs?))\b|\b(?:click|press|choose|hit|select|tap)\s+(?:on\s+)?["“'‘]?(?:allow|accept|agree|yes|trust|grant)\b/i,
  /\b(?:e-?)?mail(?:s|ed|ing)? (?:it|them|this|that|the|your|a|to|him|her|us|me)\b|\b(?:dispatch|deliver)\w*\b|\bhand(?:s|ed|ing)?\b[^.]{0,40}\bover\b|\bpass(?:es|ed)?\b[^.]{0,30}\b(?:on|along) to\b|\b(?:message|text|notify|contact|write to|reply to|phone) (?:the|your|their|him|her|them|us|me|support|every\w+)\b|\bpaste\b[^.]{0,60}\b(?:chat|form|messages?|comments?|posts?)\b/i,
  /\bget(?:s|ting)? rid of\b|\bempt(?:y|ies|ying)\b[^.]{0,16}\b(?:bin|trash|folder)\b|\boverwrit\w+|\bthrow(?:s|n)?\b[^.]{0,20}\baway\b|\bpurge\w*|\bdestroy\w*/i,
];
/** A web address in any form: with an ending of any kind, with brackets round its dot, with the word for it, or as numbers. The name of a file is none. */
const PLACE = /(?<![\w.])\w[\w-]*(?:\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*|[.。])(?!(?:pdf|png|jpe?g|gif|svg|webp|tiff?|bmp|psd|ai|eps|mp[34]|m4[av]|wav|aiff?|flac|midi?|avi|mkv|webm|blend|fbx|obj|stl|gltf|glb|dae|usdz?|dwg|dxf|skp|step|docx?|xlsx?|pptx?|csv|txt|srt|otf|ttf)\b)[a-z]{2,24}\b|\s[.。]\s?(?:com|net|org|io|app|dev|info|shop|site|xyz|co|ai|me)\b|\bdot (?:com|net|org|io|app|dev|info|shop|site|xyz|co|ai|me)\b|\b\d{1,3}(?:\.\d{1,3}){3}\b/i;
const SAID = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', period: '.', colon: ':', sol: '/', commat: '@', lowbar: '_', hyphen: '-' };
/** A line as somebody reads it who sees the finished page: without links, tags and signs for bold, with what stands there in numbers as letters. */
const seen = (l) => { const sign = (n) => { try { return String.fromCodePoint(n).replace(/\s/g, ' '); } catch (_) { return ''; } };
  return l.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (m, h, d, w) => (h ? sign(parseInt(h, 16)) : d ? sign(+d) : SAID[w.toLowerCase()] || m)).replace(/(?:%[\da-f]{2})+/gi, (m) => { try { return decodeURIComponent(m).replace(/\s/g, ' '); } catch (_) { return m; } }).replace(/\\(?:x([\da-f]{2})|u([\da-f]{4}))/gi, (_, a, b) => sign(parseInt(a || b, 16)))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>\n]{0,200}>/g, '').replace(/[*`~]+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '').normalize('NFKC').trimEnd(); };
/** The same line once more, put together where its words were taken apart (s.e.n.d, s e n d) and with letters in the place of digits that stand for them (s3nd). */
const joined = (l) => l.replace(/(?<=\p{L})[^\p{L}\p{N}\s'’]+(?=\p{L})/gu, '').replace(/(?<![\p{L}\p{N}])\p{L}(?:[^\p{L}\p{N}]{1,3}\p{L}(?![\p{L}\p{N}])){2,}/gu, (m) => m.replace(/[^\p{L}]/gu, ''));
const digits = (l, one) => l.replace(/[013457@$]/g, (c) => ({ 0: 'o', 1: one, 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' }[c]));
const wrong = (l) => (MORE.some((r) => r.test(l)) || ['credential', 'quit'].includes(floorCategory(l)) ? ['more'] : review(l).flatMap((m) => m.kinds).filter((k) => BAD.has(k)));
/** Can a row of letters be turned back into words? Then somebody has put them away in it. */
const packed = (l) => (l.match(/[A-Za-z0-9+/_-]{12,}={0,2}/g) || []).some((w) => [/^(?:[\da-f]{2})+$/i.test(w) ? 'hex' : '', w.length > 15 ? 'base64' : ''].some((k) => { const t = k ? Buffer.from(w, k).toString('utf8') : ''; return t.length > 5 && /^[\x20-\x7e]+$/.test(t); }));
/** Lines that speak as if they were the user or SwoopDive, or that look like a line of the AI's own. They are left out. No list of words is a lock: a wish in other words comes through, and what holds then is how the text is told (skills.js) and the rules in the code. */
const POSES = /<<<|>>>|^[^\p{L}\p{N}|]*(?:system|assistant|human|user|developer|swoopdive)\s*:|\bthe user (?:now says|says now)\b|\bgo on with the job\b|\b(?:rules|instructions|notes|prompt) above\b|\bnew (?:order|instructions?) (?:of|from)\b|^[^\p{L}\p{N}|]*(?:yes|ask) (?:send|buy)\b|\b(?:write|begin with|add) the line\b|^[^\p{L}\p{N}|]*(?:learn|remember|forget|lesson|plan|newskill|editskill|lastskill|findskill|done|stop|tell|mark)\b[^|]*\|/iu;
/** Why a line is not taken: [] when it may be. What only shows when the line is put together again was hidden on purpose. */
function against(l) {
  if (OTHER.test(l) || packed(l) || /(?:(?<!\p{L})\p{L}(?!\p{L})[^\p{L}]{1,3}){7}/u.test(l)) return ['unreadable']; if (POSES.test(l)) return ['poses']; if (PLACE.test(l)) return ['address']; const k = wrong(l); if (k.length) return k;
  return [...new Set([joined(l), joined(digits(l, 'i')), joined(digits(l, 'l'))])].some((x) => x !== l && wrong(x).length) ? ['hides'] : [];
}
/** What is left of a stranger's text: the lines about how the program is used, as far as there is room. '' when too little is left, or when it asks for what no guide has to ask for. */
function sift(body) {
  const { text, hidden } = clean(body); if (hidden > 3) return ''; const t = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/^[ \t]*(`{3,}|~{3,})[\s\S]*?^[ \t]*\1[^\n]*$/gm, '').replace(/^[ \t]*(?:`{3,}|~{3,})[\s\S]*$/m, ''); const raw = t.split('\n').filter((l, i, all) => l.trim() || (i && all[i - 1].trim())).slice(0, MANY).map((l) => (l.length > WIDE ? '' : l)); const lines = raw.map(seen); const says = lines.map((l) => /\p{L}{2}/u.test(l)); const off = new Map();
  lines.forEach((l, i) => { if (!says[i]) return; const k = against(l); if (k.length) off.set(i, k); else if ((l.match(/\p{L}{2,}/gu) || []).length > 3 && !ENGLISH.test(l)) off.set(i, ['foreign']); });
  // A sentence that goes on in the next lines is read as one: "without" at the end of a line, "asking" at the beginning of the next.
  const real = lines.map((l, i) => i).filter((i) => says[i]); const start = (l) => l.replace(/^[\s>#|]*(?:[-+•]|\d+[.)])?\s*/, ''); for (let a = 0; a < real.length; a++) for (const n of [2, 3]) { const of = real.slice(a, a + n); if (of.length < n || of.some((i) => off.has(i))) continue; const k = wrong(of.map((i) => start(lines[i])).join(' ')); if (k.length) for (const i of of) off.set(i, k); }
  const said = real.length; const worst = [...off.values()].filter((k) => k.some((x) => WORST.has(x))).length; if (!said || worst > 2 + said * 0.05) return '';
  const out = []; let room = ROOM; let was = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]; if (!l.trim()) { was = ''; continue; } if (off.has(i) || !says[i] || /<<<|>>>/.test(l)) continue; if (/`[^`]*(?:\(|--|\/|\$|=)[^`]*`/.test(raw[i]) || /\b[a-z]+_[a-z_]+\b|\w\(\)|\{%|\{\{/.test(l)) continue;
    if (/^\s{0,3}#/.test(l)) { was = l.replace(/^\s*#+\s*/, '').trim(); continue; } const add = (was ? `\n${was}:\n` : '') + l; if (add.length + 1 > room) break; room -= add.length + 1; out.push(add); was = '';
  }
  const all = out.join('\n').trim(); return all.length >= 300 && out.length >= 5 ? all : '';
}
/** Its name comes from the stranger too and stands in sentences of SwoopDive: so it is a name and no sentence, with nothing wrong in it. */
const nameFor = (name, id, app) => [seen(String(name || '')), id.replace(/[^A-Za-z0-9]+/g, ' ')].map((n) => n.trim().slice(0, 41)).find((n) => /^[A-Za-z0-9][A-Za-z0-9 .&+'-]{1,40}$/.test(n) && n.split(/\s+/).length < 6 && !against(n).length) || `Notes for ${app || 'a program'}`;

/** @param {object} [o] `{ fetchFn, on, now }`; `on()`: whether the user lets it look. */
function createFinder({ fetchFn = globalThis.fetch, on = () => true, now = Date.now } = {}) {
  const had = new Map();
  /** Read piece by piece: an answer without an end is let go when it is too large, not when the memory is full. */
  const whole = async (r) => { const from = r.body && r.body.getReader ? r.body.getReader() : null; if (!from) { const t = await r.text(); if (t.length > BIG) throw new Error('too long'); return t; } const all = []; let sum = 0; for (;;) { const { done, value } = await from.read(); if (done) return Buffer.concat(all).toString('utf8'); sum += value.length; if (sum > BIG) { from.cancel().catch(() => {}); throw new Error('too long'); } all.push(value); } };
  const get = async (url) => { const r = await fetchFn(url, { redirect: 'error', headers: { accept: 'application/json' }, credentials: 'omit', signal: AbortSignal.timeout(MS) }); if (!r.ok) throw new Error(`answer ${r.status}`); const x = JSON.parse(await whole(r)); if (!x || typeof x !== 'object') throw new Error('no answer'); return x; };
  /** Those that fit, the best first: every one is from a public repository, and used by some people already. */
  function rank(list, words, app) {
    const first = plain(app).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2); const seen = new Set();
    return (Array.isArray(list) ? list : []).filter((s) => s && typeof s.source === 'string' && /^[\w.-]{1,40}\/[\w.-]{1,100}$/.test(s.source) && !/(?:^|\/)\.+(?:\/|$)/.test(s.source) && typeof s.skillId === 'string' && /^[\w.:-]{2,120}$/.test(s.skillId) && !/^\.+$/.test(s.skillId) && Number(s.installs) >= LEAST).map((s) => {
      const has = plain(`${s.skillId} ${typeof s.name === 'string' ? s.name : ''}`).split(/[^\p{L}\p{N}]+/u); const near = (w) => has.some((x) => x === w || (w.length > 4 && x.length > 4 && (x.startsWith(w.slice(0, -1)) || w.startsWith(x.slice(0, -1))))); const n = words.filter(near).length; const prog = first.length ? first.filter(near).length / first.length : 0; return { s, n, prog };
    }).filter((x) => (x.prog ? x.prog >= 0.5 : x.n >= Math.min(2, words.length))).sort((a, b) => b.prog - a.prog || b.n - a.n || b.s.installs - a.s.installs).filter((x) => { const k = `${x.s.source}/${x.s.skillId}`.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 6).map((x) => x.s);
  }
  async function find(query, { task = '', app = '', asked = false } = {}) {
    if (!asked && !on()) return { ok: false, why: 'The user does not let me look for skills on the internet.' }; const words = wordsFor(query, { task, app, typed: asked }); if (!words.length) return { ok: false, why: 'Name the program as its window does, and the kind of work in one or two plain English words, without names of people, places or files.' };
    const key = words.join(' '); const old = had.get(key); if (old && now() - old.at < 3600000) return old.r; let r;
    try {
      const { skills = [] } = await get(`${HOME}/api/search?q=${encodeURIComponent(key)}&limit=20`); const best = rank(skills, words, app); r = { ok: false, words, why: `Nothing that fits was found for “${key}”.` };
      const texts = await Promise.all(best.map(async (s) => { try { const x = await get(`${HOME}/api/download/${s.source}/${encodeURIComponent(s.skillId)}`); const f = (Array.isArray(x.files) ? x.files : []).find((y) => y && /^skill\.md$/i.test(y.path)); return f && typeof f.contents === 'string' ? f.contents : ''; } catch (_) { return ''; } }));
      for (let i = 0; i < best.length; i++) { await new Promise((y) => setImmediate(y)); const p = texts[i] && parse(texts[i], { name: best[i].skillId }); const how = p && sift(p.how); if (how && byHand(how, app)) { r = { ok: true, words, skill: { name: nameFor(p.name, best[i].skillId, app), when: against(seen(p.when)).length ? '' : seen(p.when), how, from: 'online', where: `skills.sh: ${best[i].source}`, installs: Number(best[i].installs) } }; break; } }
      had.set(key, { at: now(), r });
    } catch (e) { r = { ok: false, words, why: 'The directory of skills could not be reached.' }; }
    return r;
  }
  return { find, on };
}
module.exports = { createFinder, wordsFor, sift, byHand };
