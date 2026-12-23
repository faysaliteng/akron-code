'use strict';
/**
 * Jobs by any AI service that speaks the OpenAI chat format (an address, a key, a model that sees pictures and calls
 * functions). It looks and acts through the same tools as every other client of Deepdive, in this process: no port, no
 * server. The key goes to that address only, and never into an error text.
 */
const { RULES, lastWord, describe, outcome } = require('./claude-driver');
const { TOOLS, withSay } = require('./mcp');

const zlib = require('zlib');
const PICTURES = 2; const VIEWS = 2; // how many pictures and views in words stay in the talk: older ones cost time and say nothing about the screen now
/** The address as the service gives it ("https://host/v1"), checked: encrypted, or on this computer; no password in it. */
function baseOf(url) {
  let u; try { u = new URL(String(url || '').trim()); } catch (_) { throw new Error('This is not a web address.'); }
  const here = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && here)) throw new Error('The address must begin with https://.');
  if (u.username || u.password) throw new Error('Put the key into its own field, not into the address.');
  return `${u.origin}${u.pathname}`.replace(/\/+(chat\/completions\/*)?$/, '');
}
/** 64 by 64 pixels, red: the only picture that is sent when the connection is tried. */
const RED = (() => {
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type, 'latin1'), data]); const n = Buffer.alloc(4); n.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([n, b, c]); };
  const crc = (b) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
  const head = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0]); const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(192, Buffer.from([220, 20, 20]))]);
  return `data:image/png;base64,${Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))]).toString('base64')}`;
})();
const MOD = process.platform === 'darwin' ? 'cmd' : 'ctrl';
const READING = `
- After every call you get the screen in words: the controls of the window in front and the text on the screen, each with the x,y of its middle. That is what is there now; read answers from it. Click by name; when a name is there more than once, or a thing has none, click at its x,y. When you must see something itself (a photo, a drawing, a colour, an icon without a name, how things are placed), call deepdive_step with look: then the picture comes too.
- Formatting is done while you write, never by selecting afterwards, and all in one call. Buttons that are (on) or (off) are clicked by name with on: true or on: false. The line itself ends inside the format: its text ends with \\n. A heading and text, with the names this app shows: {"action":"key","combo":"${MOD}+n"}, {"action":"click","name":"bold","on":true}, {"action":"click","name":"align center","on":true}, {"action":"type","text":"The heading\\n"}, {"action":"click","name":"bold","on":false}, {"action":"click","name":"align left","on":true}, {"action":"type","text":"The first line\\nThe second line"}. Shortcuts that switch back and forth (${MOD}+b, ${MOD}+shift+t) are not for this: nobody knows which way they go. What has no button is in the menus, by name. If it went wrong, do not repair it piece by piece: select all, delete, and write it again this way.
- A form is filled in one call, from the first field to its button: click a field by name and type; a list: click it by name, then its entry by name, {"action":"click","name":"Size"}, {"action":"click","name":"L"}; a number that is there already: click, ${MOD}+a, type. A row of things to click in order goes into one call too.
- expect is the end of the last thing you wrote, or what only stands there when all is done.
- Write no more than is needed: result and say are one short sentence each.
- No calls just to check: every call is a wait for the user. Put the steps up to the end into one call, with expect and say.`;
/** Some models send the list of steps as text, or the whole call inside it. */
function unpacked(a) {
  if (!a || typeof a.steps !== 'string') return a;
  let x; try { x = JSON.parse(a.steps); } catch (_) { return a; }
  return Array.isArray(x) ? { ...a, steps: x } : x && Array.isArray(x.steps) ? { ...a, ...x } : a;
}
const functions = () => withSay(TOOLS).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

/**
 * @param {object} o
 * @param {string} o.baseUrl @param {string} o.apiKey @param {string} o.model
 * @param {function} o.tools    () → createDeepdiveTools(): call(name, args)
 * @param {string} [o.name]     how the service is called in an error
 */
function createChatDriver({ baseUrl, apiKey, model, tools, name = '', fetchFn = (...a) => fetch(...a), maxMs = 900000, silentMs = 60000, maxRounds = 120, now = Date.now, retryMs = 800 }) {
  const base = baseOf(baseUrl); const who = name || new URL(base).hostname; let live = null; let plain = false; const list = functions();
  const clean = (t) => { let s = String(t || ''); if (apiKey) s = s.split(apiKey).join('(key)'); return s.replace(/\s+/g, ' ').trim().slice(0, 300); };
  const headers = () => ({ 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) });
  // A step on a screen needs a quick look, not a long thought. A service that does not know the wish is asked without it.
  const wish = () => (!plain && /deepseek|glm|kimi|qwen|hy\d/i.test(model) ? { thinking: { type: 'disabled' } } : {});

  const forget = (list, keep, put) => { for (const x of keep ? list.slice(0, -keep) : list) put(x); };

  /** One answer of the model: its words and the calls it wants, put together from the stream. */
  async function ask(messages, signal, body = {}) {
    for (let k = 0; ; k++) {
      const quiet = new AbortController(); let timer = null; const alive = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(new Error('did not open in time')), silentMs); };
      const m = { text: '', calls: [] }; let begun = false; alive();
      try {
        const r = await fetchFn(`${base}/chat/completions`, { method: 'POST', redirect: 'error', headers: headers(), signal: AbortSignal.any([signal, quiet.signal]), body: JSON.stringify({ model, messages, tools: list, stream: true, ...wish(), ...body }) });
        if (!r.ok) {
          const t = clean(await r.text().catch(() => ''));
          if (r.status === 400 && Object.keys(wish()).length) { plain = true; k--; continue; }
          throw Object.assign(new Error(`${r.status} ${t}`), { again: r.status >= 500 || (r.status === 429 && !/credit|quota|billing|balance/i.test(t)) });
        }
        const take = (d) => {
          if (!d) return; if (typeof d.content === 'string') m.text += d.content;
          for (const [i, c] of (d.tool_calls || []).entries()) { const at = Number.isInteger(c.index) ? c.index : i; const x = m.calls[at] || (m.calls[at] = { id: '', name: '', args: '' }); if (c.id) x.id = c.id; if (c.function) { if (c.function.name) x.name = c.function.name; x.args += c.function.arguments || ''; } }
        };
        if (/json/.test(r.headers.get('content-type') || '')) { const j = await r.json(); if (j.error) throw new Error(clean(j.error.message || JSON.stringify(j.error))); take(j.choices && j.choices[0] && j.choices[0].message); } else {
          let buf = ''; const dec = new TextDecoder();
          for await (const c of r.body) {
            alive(); buf += dec.decode(c, { stream: true }); let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith('data:') || l === 'data: [DONE]') continue;
              let j; try { j = JSON.parse(l.slice(5)); } catch (_) { continue; } if (j.error) throw new Error(clean(j.error.message || JSON.stringify(j.error)));
              begun = true; take(j.choices && j.choices[0] && j.choices[0].delta);
            }
          }
        }
        m.calls = m.calls.filter((c) => c && c.name).map((c, i) => ({ ...c, id: c.id || `call_${now()}_${i}` })); return m;
      } catch (e) {
        if (signal.aborted) throw e; const why = quiet.signal.aborted ? quiet.signal.reason : e; const net = !why.again && (why.cause || why.name === 'TypeError');
        if (k < 2 && !begun && (why.again || net)) { await new Promise((r) => setTimeout(r, retryMs * (k + 1))); continue; }
        throw new Error(clean(net && why.cause ? why.cause.code || why.cause.message : why.message));
      } finally { clearTimeout(timer); }
    }
  }

  return {
    installed: () => true, name: who, model,
    /** The connection is opened ahead; nothing is said and no picture goes out. */
    warm() { if (!live) fetchFn(`${base}/models`, { headers: headers(), redirect: 'error', signal: AbortSignal.timeout(8000) }).then((r) => r.arrayBuffer()).catch(() => {}); },
    busy: () => !!live,
    /** Does it answer, does it take pictures and call functions? One tiny question about a red square; nothing of the user's screen. */
    async test(picture = RED) {
      const t0 = now(); const say = { type: 'function', function: { name: 'answer', description: 'Your answer', parameters: { type: 'object', properties: { color: { type: 'string', description: 'the color of the picture, one English word' } }, required: ['color'] } } };
      const m = await ask([{ role: 'user', content: [{ type: 'text', text: 'Which color is this picture? Answer with the function.' }, { type: 'image_url', image_url: { url: picture } }] }], AbortSignal.timeout(45000), { tools: [say] });
      let a = {}; try { a = JSON.parse(m.calls[0].args); } catch (_) {}
      if (!m.calls.length) throw new Error('This model does not call functions, so it cannot work a computer.');
      if (!/red/i.test(String(a.color || ''))) throw new Error('This model does not see pictures, so it cannot work a computer. Choose one with vision.');
      return { ok: true, model, ms: now() - t0 };
    },
    /** @returns {Promise<{ status: 'done'|'stopped'|'failed', message: string, actions: number, ms: number, code?: string }>} */
    async run({ task, context = '', onEvent = () => {} } = {}) {
      const t0 = now(); const text = String(task || '').trim(); let actions = 0; let open = false; let proven = null; let nudged = 0; let misses = 0; const views = [];
      const none = (message) => ({ status: 'failed', message, actions: 0, ms: 0 }); if (live) return none('A job is already running.'); if (!text) return none('Say what Deepdive should do.');
      const mine = { stop: new AbortController(), words: [], stopped: false }; live = mine; const t = tools(); const long = setTimeout(() => { mine.late = true; mine.stop.abort(); }, maxMs);
      const end = async (status, message, code) => {
        clearTimeout(long); if (open) { try { await t.call('deepdive_stop', {}); } catch (_) {} } live = null;
        const out = { status, message: String(message || '').trim().slice(0, 600), actions, ms: now() - t0, ...(code ? { code } : {}) }; onEvent({ kind: 'ended', ...out }); return out;
      };
      const talk = [{ role: 'system', content: RULES + READING }, { role: 'user', content: context ? `${text}\n\n(${String(context).trim().slice(0, 2000)})` : text }]; onEvent({ kind: 'started', task: text });
      try {
        for (let round = 0; round < maxRounds; round++) {
          const m = await ask(talk, mine.stop.signal); if (m.text.trim()) onEvent({ kind: 'model_text', text: m.text });
          talk.push({ role: 'assistant', content: m.text || null, ...(m.calls.length ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) } : {}) });
          if (!m.calls.length) {
            if (mine.words.length) { talk.push(...mine.words.splice(0).map((w) => ({ role: 'user', content: w }))); continue; }
            if (open && nudged++ < 2) { talk.push({ role: 'user', content: '(The job is still open. When it is finished, call deepdive_finish with the words on the screen that prove it; if not, go on with the next step.)' }); continue; }
            const done = proven ? proven.status === 'done' : !open; return await end(done ? 'done' : 'failed', m.text || (proven && proven.message) || (done ? 'Done.' : 'The job was not finished.'));
          }
          let picture = null; let wanted = false;
          for (const c of m.calls) {
            let a = null; try { a = unpacked(JSON.parse(c.args || '{}')); } catch (_) {} const known = list.some((f) => f.function.name === c.name); const t1 = now(); let r;
            // The job is over and proven already, and this is only the closing sentence.
            if (c.name === 'deepdive_finish' && !open && proven && proven.status === 'done' && a && String(a.say || '').trim()) return await end('done', a.say);
            if (a && !Array.isArray(a) && c.name === 'deepdive_start' && !String(a.task || '').trim()) a.task = text; // some models leave it out: it is known here
            // Another start in the middle of the job is its next part.
            if (a && open && c.name === 'deepdive_start' && (a.app || Array.isArray(a.steps))) { c.name = 'deepdive_steps'; a = { ...a, steps: [...(a.app ? [{ action: 'open', app: a.app }] : []), ...(Array.isArray(a.steps) ? a.steps : [])].slice(0, 20) }; delete a.app; delete a.task; }
            if (!a || typeof a !== 'object' || Array.isArray(a) || !known) r = { isError: true, content: [{ type: 'text', text: known ? 'The arguments were no valid JSON object. Send the call again.' : `There is no function ${c.name}.` }] };
            else r = await t.call(c.name, a) || { isError: true, content: [{ type: 'text', text: 'Not done.' }] };
            if (mine.stopped) return await end('stopped', 'You stopped it.');
            const said = r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'); const pic = r.content.find((x) => x.type === 'image'); if (pic) picture = pic;
            // Words are enough as long as they say something; the picture goes along when it was asked for, when there is little to read, and after a second miss.
            misses = r.isError ? misses + 1 : 0; if (!r.screen || !r.rich || r.look || misses > 1 || (a && (a.action === 'look' || (Array.isArray(a.steps) && a.steps.some((s) => s && s.action === 'look'))))) wanted = true;
            const steps = a ? [...(/_start$/.test(c.name) && a.app ? [{ action: 'open', app: a.app }] : []), ...(Array.isArray(a.steps) ? a.steps : /_step$/.test(c.name) ? [a] : [])] : [];
            const failedAt = r.isError ? Number((/^Step (\d+) of/.exec(said) || [0, 1])[1]) - 1 : Infinity;
            for (const [i, s] of steps.entries()) { if (i > failedAt || !s) break; const ok = i < failedAt; if (ok && s.action !== 'look') actions++; onEvent({ kind: 'action', command: describe(s), ms: i === steps.length - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(said) }) }); }
            const o = outcome(said);
            if (o && o.over) { open = false; proven = { status: o.over, message: o.message }; if (o.over === 'stopped') return await end('stopped', 'You stopped it.'); const last = lastWord(c.name, a, text); if (o.over === 'done' && last) return await end('done', last); } else if (o) { open = true; proven = null; }
            const told = { role: 'tool', tool_call_id: c.id, content: r.screen ? `${said}\n\n${r.screen}` : said }; talk.push(told); if (r.screen) { views.push({ told, said }); forget(views.splice(0, Math.max(0, views.length - VIEWS)), 0, (v) => { v.told.content = `${v.said} (What stood on the screen then is left out.)`; }); }
          }
          if (picture && wanted) {
            talk.push({ role: 'user', content: [{ type: 'text', text: 'The newest picture of the screen:' }, { type: 'image_url', image_url: { url: `data:${picture.mimeType || 'image/jpeg'};base64,${picture.data}` } }] });
            forget(talk.filter((x) => Array.isArray(x.content) && x.content.some((y) => y.type === 'image_url')), PICTURES, (x) => { x.content = '(An older picture of the screen was here.)'; });
          }
          for (const w of mine.words.splice(0)) talk.push({ role: 'user', content: w });
        }
        return await end('failed', 'The job took too many steps.');
      } catch (e) {
        if (mine.stopped) return end('stopped', 'You stopped it.'); if (mine.late) return end('failed', `The job took longer than ${Math.round(maxMs / 60000)} minutes.`);
        return end('failed', `${who}: ${clean(e && e.message)}`, 'live_error');
      }
    },
    steer(text) { const t = String(text || '').trim(); if (!live || !t) return { ok: false }; live.words.push(t); return { ok: true }; },
    stop() { if (!live) return false; const mine = live; mine.stopped = true; mine.stop.abort(); Promise.resolve(tools().call('deepdive_stop', {})).catch(() => {}); return true; },
    close() { if (live) this.stop(); },
  };
}

/** The models of the service that take pictures and call functions, as far as it says so; the others are left out only when it does. */
async function listModels({ baseUrl, apiKey = '', fetchFn = (...a) => fetch(...a) }) {
  const r = await fetchFn(`${baseOf(baseUrl)}/models`, { headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {}, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${r.status} ${String(await r.text().catch(() => '')).split(apiKey || '\u0000').join('(key)').slice(0, 200)}`);
  const j = await r.json(); const all = (Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : []).filter((m) => m && typeof m.id === 'string');
  const sees = (m) => { const i = m.input_modalities || (m.architecture && m.architecture.input_modalities); return !Array.isArray(i) || i.includes('image'); };
  return all.filter(sees).map((m) => m.id.slice(0, 120)).slice(0, 500);
}
module.exports = { createChatDriver, listModels, baseOf };
