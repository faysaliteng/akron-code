'use strict';
const { fromClaude, fromOpenAI } = require('./used');
/**
 * The two formats nearly every AI service speaks, behind one face: how a talk is written down, what a request looks
 * like, and how the answer is put together from the stream. An answer is { text, calls: [{ id, name, args }] } plus
 * what the service wants to get back unchanged with the next request (its thoughts, signed or not).
 */
const PICTURES = 2; // how many pictures stay in the talk when it is cut back: older ones say nothing about the screen now
/**
 * What the screen said stays in the talk as it was told, and the talk only grows: the service finds all but the last few
 * words in its cache, and each view that tells only changes keeps its meaning. When it gets long, everything before the
 * last whole view goes in one stroke.
 */
function memory(limit) {
  let old = []; // [{ cost, whole, picture, cut }]
  const stroke = (from) => { const gone = old.slice(0, from); if (!gone.length) return false; for (const x of gone) x.cut(); old = old.slice(from); return true; };
  return {
    add: (x) => old.push(x),
    /** Back to the last whole view and what was told after it. */
    cut: () => stroke(Math.max(0, old.map((x) => !!x.whole).lastIndexOf(true))),
    /** Too many pictures: all but the newest go; some services take only a few. */
    pictures(most, left) { const all = old.filter((x) => x.picture); if (all.length <= most) return false; for (const x of all.slice(0, -left)) { x.cut(); old.splice(old.indexOf(x), 1); } return true; },
    long: () => old.reduce((n, x) => n + x.cost, 0) > limit,
  };
}
const dataUrl = (p) => `data:${p.mimeType || 'image/jpeg'};base64,${p.data}`;
const NEWEST = 'The newest picture of the screen:'; const OLD = '(An older picture of the screen was here.)';
const full = (r) => (r.screen ? `${r.said}\n\n${r.screen}` : r.said); const short = (r) => `${r.said} (What stood on the screen then is left out.)`;
const TOO_LONG = /too (?:long|large)|context[ _](?:window|length|size|limit)|maximum (?:context|prompt)/i;
/** About how many tokens a text is: four letters of Latin script are one, a sign of Chinese or Japanese is one of its own. */
const tokens = (t) => { const s = String(t || ''); const wide = (s.match(/[\u0e00-\u0eff\u1100-\u11ff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g) || []).length; return (s.length - wide) / 3.5 + wide; };
const object = (t) => { try { const a = JSON.parse(t || '{}'); return a && typeof a === 'object' && !Array.isArray(a) ? a : null; } catch (_) { return null; } };

/** Models that think before they answer and take a word on how much. Left alone they think at "medium" or more, and the hands wait. */
const EFFORT = /(?:^|[/:~])(?:gpt-(?:[5-9]|oss)|o[1-9](?:-|$)|gemini-(?:2\.5|[3-9])|grok-|claude-[a-z]+-[5-9])/i;

const openai = {
  path: '/chat/completions',
  headers: (key, base) => (key ? { authorization: `Bearer ${key}`, ...(/\.azure\.com$/.test(new URL(base).hostname) ? { 'api-key': key } : {}) } : {}),
  talk({ system = '', text, picture = null, pictures = [], limit = 24000 }) {
    const see = (t, p) => [{ type: 'text', text: t }, { type: 'image_url', image_url: { url: dataUrl(p) } }]; const given = pictures.flatMap((p) => see(p.label, p)); /* of the user's files: they stay for the whole job */ const old = memory(limit);
    const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: given.length ? [...(picture ? see(text, picture) : [{ type: 'text', text }]), ...given] : picture ? see(text, picture) : text }]; const first = given.length ? messages[messages.length - 1] : null; const parts = new WeakMap(); // what a message of the user is made of: each part can be cut by itself
    const user = (words) => { for (const w of words) messages.push({ role: 'user', content: w }); };
    return {
      messages, user, show(more) { messages.push({ role: 'user', content: more.flatMap((p) => (p.data == null ? [{ type: 'text', text: p.label }] : see(p.label, p))) }); },
      answer(m) {
        messages.push({ role: 'assistant', content: m.text || (m.calls.length ? null : '(…)'), ...(m.thought ? { reasoning_content: m.thought } : {}), ...(m.details ? { reasoning_details: m.details } : {}),
          ...(m.calls.length ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: object(c.args) ? c.args || '{}' : '{}' }, ...(c.extra ? { extra_content: c.extra } : {}) })) } : {}) });
      },
      results(list, pic, words) {
        for (const r of list) { const told = { role: 'tool', tool_call_id: r.id, content: full(r) }; messages.push(told); if (r.screen) old.add({ cost: tokens(r.screen), whole: r.whole !== false, cut: () => { told.content = short(r); } }); }
        if (pic) { const shown = { role: 'user', content: see(NEWEST, pic) }; messages.push(shown); old.add({ cost: 1500, picture: true, cut: () => { shown.content = OLD; } }); old.pictures(PICTURES * 2, PICTURES); }
        if (old.long()) old.cut(); user(words);
      },
      /** The same without functions: what happened, the screen and the user's words are one message of the user; right after the job itself it is part of that. */
      told(r, pic, words) {
        const last = messages[messages.length - 1]; const head = last && last.role === 'user' && (typeof last.content === 'string' || last === first) ? last : null; const more = words.length ? `\n\nThe user says now: ${words.join('\n')}` : ''; const m = head || { role: 'user' }; if (!parts.has(m)) { const was = !head ? '' : head === first ? text : head.content; parts.set(m, was ? [() => was] : []); } const mine = parts.get(m);
        let screen = r.screen; let shown = pic; const put = () => { const t = mine.map((f) => f()).filter(Boolean).join('\n\n').trim() || 'Go on.'; m.content = m === first ? [...(shown ? see(t, shown) : [{ type: 'text', text: t }]), ...given] : shown ? see(t, shown) : t; }; mine.push(() => `${[r.said, screen].filter(Boolean).join('\n\n')}${more}`.trim()); put(); if (!head) messages.push(m);
        if (r.screen) old.add({ cost: tokens(r.screen), whole: r.whole !== false, cut: () => { screen = '(What stood on the screen then is left out.)'; put(); } }); if (pic) { old.add({ cost: 1500, picture: true, cut: () => { shown = null; put(); } }); old.pictures(PICTURES * 2, PICTURES); }
        if (old.long()) old.cut();
      },
      /** What can be put right after a refusal, so that the same question is asked again. */
      mend(status, why, bend) {
        if (status === 413 || (status === 400 && TOO_LONG.test(why))) return old.cut();
        if (/stream_options|include_usage/i.test(why) && !bend.uncounted) return !!(bend.uncounted = true);
        return status === 400 && /'?user'? after (?:role )?'?tool'?/i.test(why) && !bend.between ? !!(bend.between = true) : false;
      },
    };
  },
  body: ({ model, talk, tools, bend }) => ({
    model, stream: true, ...(bend.uncounted ? {} : { stream_options: { include_usage: true } }), ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {}),
    // Some want the model to have a word between a result and the user's next one.
    messages: bend.between ? talk.messages.flatMap((m, i, all) => (m.role === 'user' && i && all[i - 1].role === 'tool' ? [{ role: 'assistant', content: 'I see.' }, m] : [m])) : talk.messages,
  }),
  /** A step on a screen needs a quick look, not a long thought. */
  wish: (model, hard = false, muse = false, deep = false, byEffort = false) => (EFFORT.test(model) ? { reasoning_effort: hard ? 'high' : deep ? 'medium' : 'low' } : byEffort ? (/deepseek|glm|kimi|qwen/i.test(model) ? { reasoning_effort: hard ? 'high' : deep || muse ? 'medium' : 'none' } : {}) : muse && /deepseek/i.test(model) ? { thinking: { type: 'enabled' } } : /deepseek|glm|kimi|qwen|hy\d/i.test(model) ? { thinking: { type: 'disabled' } } : {}),
  read(m) {
    m.first = () => m.calls[0] || null; // the call that is being written, as far as it is there
    return (j) => {
      if (j.usage) m.used = fromOpenAI(m.used, j.usage); const c = Array.isArray(j.choices) ? j.choices[0] : null; if (!Array.isArray(j.choices)) return; m.heard = true; if (!c) return; if (c.finish_reason) m.stop = c.finish_reason; else if (c.finish_reason === null) m.open = true; const d = c.delta || c.message; if (!d) return;
      if (!c.delta && (m.text || m.calls.length) && String(d.content || '').startsWith(m.text) && (d.tool_calls || []).length === m.calls.length) { m.text = d.content || ''; return; } // some send the whole answer once more at the end
      if (typeof d.content === 'string') m.text += d.content; if (typeof d.reasoning_content === 'string') m.thought = (m.thought || '') + d.reasoning_content; if (Array.isArray(d.reasoning_details)) m.details = [...(m.details || []), ...d.reasoning_details];
      for (const [i, x] of (d.tool_calls || []).entries()) {
        const at = Number.isInteger(x.index) ? x.index : i; const y = m.calls[at] || (m.calls[at] = { id: '', name: '', args: '' });
        if (x.id) y.id = x.id; if (x.extra_content) y.extra = x.extra_content; if (x.function) { if (x.function.name) y.name = x.function.name; const a = x.function.arguments; y.args += a && typeof a === 'object' ? JSON.stringify(a) : a || ''; }
      }
    };
  },
};

/**
 * The Anthropic format. Newer Claude models sign their thoughts together with everything said before them, so nothing
 * earlier is touched: the talk only grows (the service reads the known part from its cache). When it gets long, the old
 * views go in one stroke, and all thoughts with them.
 */
const THOUGHT = /^(?:redacted_)?thinking$/; const LONG = 60000; // about as many tokens of views and pictures, then it is cut back
const anthropic = {
  path: '/messages',
  headers: (key, base) => ({ 'anthropic-version': '2023-06-01', ...(key ? { 'x-api-key': key, ...(/(?:^|\.)anthropic\.com$/.test(new URL(base).hostname) ? {} : { authorization: `Bearer ${key}` }) } : {}) }),
  talk({ system = '', text, picture = null, pictures = [], limit = LONG }) {
    const see = (p) => ({ type: 'image', source: { type: 'base64', media_type: p.mimeType || 'image/jpeg', data: p.data } }); const say = (t) => ({ type: 'text', text: t });
    const messages = [{ role: 'user', content: [say(text), ...pictures.flatMap((p) => [say(p.label), see(p)]), ...(picture ? [see(picture)] : [])] }]; const old = memory(limit);
    const user = (words) => { const c = words.filter((w) => String(w).trim()).map(say); if (c.length) messages.push({ role: 'user', content: c }); };
    const bare = () => { let had = false; for (const m of messages) if (m.role === 'assistant') { const c = m.content.filter((b) => !THOUGHT.test(b.type)); if (c.length !== m.content.length) { had = true; m.content = c.length ? c : [say('(…)')]; } } return had; };
    const cut = () => { const done = old.cut(); if (done) bare(); return done; };
    return {
      system, messages, user, show(more) { const c = more.flatMap((p) => (p.data == null ? [say(p.label)] : [say(p.label), see(p)])); const last = messages[messages.length - 1]; if (last.role === 'user') last.content.push(...c); else messages.push({ role: 'user', content: c }); },
      answer(m) { const c = m.blocks.filter((b) => b.type !== 'text' || String(b.text).trim()); messages.push({ role: 'assistant', content: c.length ? c : [say('(…)')] }); },
      results(list, pic, words) {
        const content = list.map((r) => { const b = { type: 'tool_result', tool_use_id: r.id, content: [say(full(r) || 'Done.')], ...(r.isError ? { is_error: true } : {}) }; if (r.screen) old.add({ cost: tokens(r.screen), whole: r.whole !== false, cut: () => { b.content = [say(short(r))]; } }); return b; });
        if (pic) { const at = content.push(say(NEWEST), see(pic)) - 1; old.add({ cost: 3000, picture: true, cut: () => { content[at] = say(OLD); } }); if (old.pictures(PICTURES * 8, PICTURES)) bare(); }
        content.push(...words.filter((w) => String(w).trim()).map(say)); messages.push({ role: 'user', content });
        if (old.long()) cut();
      },
      told(r, pic, words) {
        const last = messages[messages.length - 1]; const own = last.role === 'user' ? last : { role: 'user', content: [] }; const c = own.content; if (r.said) c.push(say(r.said));
        if (r.screen) { const b = say(r.screen); c.push(b); old.add({ cost: tokens(r.screen), whole: r.whole !== false, cut: () => { b.text = '(What stood on the screen then is left out.)'; } }); }
        if (pic) { const at = c.push(say(NEWEST), see(pic)) - 1; old.add({ cost: 3000, picture: true, cut: () => { c[at] = say(OLD); } }); if (old.pictures(PICTURES * 8, PICTURES)) bare(); }
        for (const w of words) if (String(w).trim()) c.push(say(`The user says now: ${w}`)); if (!c.length) c.push(say('Go on.')); if (own !== last) messages.push(own); if (old.long()) cut();
      },
      mend(status, why, bend) {
        if (status === 400 && /eager_input_streaming/i.test(why) && !bend.whole) return !!(bend.whole = true);
        if (status === 400 && /max_tokens/i.test(why) && !bend.max) { const n = (why.match(/\d{4,6}/g) || []).map(Number).filter((x) => x < 16000); bend.max = n.length ? Math.max(...n) : 4096; return true; }
        if (status === 413 || (status === 400 && TOO_LONG.test(why))) return cut();
        if (status !== 400) return false;
        if (/signature|thinking/i.test(why)) return bare(); if (/cache_control/i.test(why) && !bend.uncached) return !!(bend.uncached = true);
        return false;
      },
    };
  },
  body({ model, talk, tools, bend }) {
    const mark = bend.uncached ? {} : { cache_control: { type: 'ephemeral' } }; const last = talk.messages.length - 1; // the marks move on with the talk; they are no part of it
    return {
      model, max_tokens: bend.max || 16000, stream: true, ...(talk.system ? { system: [{ type: 'text', text: talk.system, ...mark }] } : {}), ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema, ...(bend.whole ? {} : { eager_input_streaming: true }) })) } : {}), // the steps come while they are written, not all at the end
      messages: talk.messages.map((m, i) => (i === last && m.role === 'user' ? { ...m, content: m.content.map((b, k) => (k === m.content.length - 1 ? { ...b, ...mark } : b)) } : m)),
    };
  },
  wish: (model, hard = false, muse = false, deep = false) => (/claude/i.test(model) || EFFORT.test(model) ? { output_config: { effort: hard ? 'high' : deep ? 'medium' : 'low' } } : openai.wish(model, hard, muse, deep)),
  read(m) {
    m.blocks = []; const parts = []; m.first = () => { const i = m.blocks.findIndex((b) => b && b.type === 'tool_use'); return i < 0 ? null : { id: m.blocks[i].id, name: m.blocks[i].name, args: parts[i] || '' }; };
    const close = (i) => { const b = m.blocks[i]; if (!b || b.type !== 'tool_use' || b.closed) return; const raw = parts[i] || ''; b.closed = true; const c = { id: b.id, name: b.name, args: raw || JSON.stringify(b.input || {}) }; b.input = object(c.args) || {}; m.calls.push(c); };
    const end = () => { for (const i of m.blocks.keys()) close(i); for (const b of m.blocks) if (b) delete b.closed; m.blocks = m.blocks.filter(Boolean); };
    const take = (j) => {
      if (/^message/.test(j.type)) m.used = fromClaude(m.used, j.type === 'message' ? { message: j } : j);
      if (j.type === 'message') { m.heard = true; m.stop = j.stop_reason; for (const b of j.content || []) { m.blocks.push({ ...b }); if (b.type === 'text') m.text += b.text; } return; }
      if (j.type === 'message_start') { m.heard = true; m.open = true; return; } if (j.type === 'message_stop') { m.open = false; return; }
      if (j.type === 'content_block_start') { m.heard = true; m.blocks[j.index] = { ...j.content_block }; if (j.content_block.type === 'text') m.text += j.content_block.text || ''; return; }
      if (j.type === 'content_block_stop') { close(j.index); return; }
      if (j.type === 'message_delta') { if (j.delta && j.delta.stop_reason) m.stop = j.delta.stop_reason; return; }
      const b = m.blocks[j.index]; const d = j.delta; if (j.type !== 'content_block_delta' || !b || !d) return;
      if (d.type === 'text_delta') { b.text = (b.text || '') + d.text; m.text += d.text; } else if (d.type === 'input_json_delta') parts[j.index] = (parts[j.index] || '') + d.partial_json; else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking; else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
    };
    return Object.assign(take, { end });
  },
};
module.exports = { openai, anthropic, object };
