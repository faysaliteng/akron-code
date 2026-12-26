'use strict';
/**
 * The realtime transport behind SwoopDive's live mode: one websocket session per run (or pre-opened and
 * kept warm), pictures of the screen and microphone audio in, function calls out, as they arrive. Two
 * backends speak through one interface:
 *
 *   openai  the Realtime API (the default: `gpt-realtime-2.1`): `session.update` with the tools, each picture
 *           an `input_image` item followed by `response.create`; `response.function_call_arguments.done` is a
 *           command, `conversation.item.create` with `function_call_output` answers it. One response at a
 *           time: a `response.create` while one is in flight waits for `response.done`.
 *   gemini  the Live API (BidiGenerateContent): `setup` with the tools (`behavior: BLOCKING`, so the model waits
 *           for each result), `realtimeInput` video chunks, `clientContent` text turns; `toolCall` is a command,
 *           `toolResponse` answers it. The Live models refuse TEXT output, so the response modality is AUDIO
 *           (the audio is not used unless the host plays it). Coordinates are Gemini's own 0–1000 grid.
 *
 *   session = await realtime.open({ instructions, tools, onEvent })
 *     coords                                           'px' (pixels of the picture) or 'k1000' (0–1000 of its width / height)
 *     configure({ instructions })                      new instructions on an open session (OpenAI; a no-op on Gemini)
 *     setHandler(onEvent)                              re-point a pre-opened session at the run that uses it
 *     sendFrame(jpegBase64, { frameId, capturedAt })   a picture of the screen (its id is told to the model)
 *     sendText(text, { respond = true })               the user's words (the task, a correction)
 *     sendAudio(pcm16Base64) / commitAudio()           microphone audio (24 kHz PCM16 for OpenAI, 16 kHz for Gemini)
 *     sendToolResult({ id, name, result }, { respond = true })   the outcome of a command
 *     respond() / interrupt()                          ask for an answer / cancel the one in flight
 *     inFlight()                                       is the model answering right now (OpenAI)
 *     close()
 *   onEvent({ kind: 'ready' | 'text' | 'toolCall' | 'turnDone' | 'interrupted' | 'error' | 'closed', ... })
 *
 * Message shapes are pure functions (tested without a network); the websocket class is injected. The key is
 * used for the connection header and kept nowhere else.
 */
const GEMINI_WS = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const OPENAI_WS = 'wss://api.openai.com/v1/realtime';
const KEEP_FRAMES = 3;
const DEFAULT_MODEL = { openai: 'gpt-realtime-2.1', gemini: 'gemini-4-live' };

function toDecls(tools, extra = {}) { return (tools || []).map((t) => ({ name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} }, ...extra })); }

function geminiShapes({ model, instructions = '', tools = [] }) {
  return {
    coords: 'k1000',
    url: () => GEMINI_WS,
    headers: (key) => ({ 'x-goog-api-key': key }),
    // AUDIO: the Live models reject a TEXT-only response modality (close 1007); BLOCKING: the model waits for each command's result.
    setup: () => ({ setup: { model: `models/${model}`, generationConfig: { responseModalities: ['AUDIO'], temperature: 0 }, systemInstruction: { parts: [{ text: instructions }] }, ...(tools.length ? { tools: [{ functionDeclarations: toDecls(tools, { behavior: 'BLOCKING' }) }] } : {}) } }),
    configure: () => null,
    frame: (jpeg, meta = {}) => ({ realtimeInput: { video: { mimeType: 'image/jpeg', data: jpeg } }, _meta: meta }),
    frameNote: () => null, // any text beside a picture would interrupt the model's answer: the id goes into the command's result or the prompt
    text: (text) => ({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } }),
    audio: (pcm) => ({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: pcm } } }),
    commitAudio: () => null,
    // Gemini answers a tool result by itself; asking at another moment (the screen changed while it was idle) is a turn of its own.
    respond: ({ frameId } = {}) => ({ clientContent: { turns: [{ role: 'user', parts: [{ text: `${frameId ? `Frame ${frameId} is the newest: look at it` : 'Look at the newest frame'} and give the next command.` }] }], turnComplete: true } }),
    autoTurn: true, // a text and a tool result start an answer by themselves
    cancel: () => null,
    toolResult: ({ id, name, result }) => ({ toolResponse: { functionResponses: [{ id, name, response: typeof result === 'object' && result ? result : { result: String(result) } }] } }),
    toolResults: (list) => ({ toolResponse: { functionResponses: list.map(({ id, name, result }) => ({ id, name, response: typeof result === 'object' && result ? result : { result: String(result) } })) } }),
    parse: (m) => {
      if (m && m.setupComplete) return [{ kind: 'ready' }];
      const out = [];
      if (m && m.toolCall && Array.isArray(m.toolCall.functionCalls)) for (const c of m.toolCall.functionCalls) out.push({ kind: 'toolCall', id: c.id || '', name: c.name, args: c.args || {} });
      const sc = m && m.serverContent;
      if (sc) {
        if (sc.interrupted) out.push({ kind: 'interrupted' });
        if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) { const t = sc.modelTurn.parts.map((p) => String(p.text || '')).join(''); if (t) out.push({ kind: 'text', text: t }); if (sc.modelTurn.parts.some((p) => p.inlineData)) out.push({ kind: 'audio' }); }
        if (sc.turnComplete) out.push({ kind: 'turnDone' });
      }
      if (m && m.goAway) out.push({ kind: 'error', error: 'the live session is being closed by the server' });
      if (m && m.error) out.push({ kind: 'error', error: String(m.error.message || 'live error') });
      return out.length ? out : [{ kind: 'other' }];
    },
    audioRate: 16000,
  };
}
function openaiShapes({ model, instructions = '', tools = [] }) {
  const session = (ins) => ({ type: 'realtime', output_modalities: ['text'], instructions: ins, ...(/^gpt-realtime-2/.test(model) ? { reasoning: { effort: 'low' } } : {}), tool_choice: tools.length ? 'required' : 'auto', tools: toDecls(tools).map((t) => ({ type: 'function', ...t })) });
  return {
    coords: 'px',
    url: () => `${OPENAI_WS}?model=${encodeURIComponent(model)}`,
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    setup: () => ({ type: 'session.update', session: session(instructions) }),
    configure: ({ instructions: ins }) => ({ type: 'session.update', session: { type: 'realtime', instructions: String(ins || '') } }),
    frame: (jpeg, meta = {}) => ({ type: 'conversation.item.create', item: { ...(meta.itemId ? { id: meta.itemId } : {}), type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${jpeg}`, detail: 'high' }, ...(meta.frameId != null ? [{ type: 'input_text', text: `frame ${meta.frameId}` }] : [])] } }),
    dropFrame: (itemId) => ({ type: 'conversation.item.delete', item_id: itemId }),
    frameNote: () => null,
    text: (text) => ({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
    audio: (pcm) => ({ type: 'input_audio_buffer.append', audio: pcm }),
    commitAudio: () => ({ type: 'input_audio_buffer.commit' }),
    respond: () => ({ type: 'response.create' }),
    cancel: () => ({ type: 'response.cancel' }),
    toolResult: ({ id, result }) => ({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: id, output: typeof result === 'string' ? result : JSON.stringify(result) } }),
    toolResults: null,
    parse: (m) => {
      const t = String(m && m.type || '');
      if (t === 'session.updated') return [{ kind: 'ready' }]; // the server took the tools (session.created comes before them)
      if (t === 'response.output_text.delta' || t === 'response.text.delta') return [{ kind: 'text', text: String(m.delta || '') }];
      if (t === 'response.function_call_arguments.done') { let args = {}; try { args = JSON.parse(m.arguments || '{}'); } catch (_) { args = { _raw: String(m.arguments || '') }; } return [{ kind: 'toolCall', id: m.call_id || '', name: m.name, args }]; }
      if (t === 'response.done' && m.response && m.response.status === 'failed') { const d = m.response.status_details && m.response.status_details.error; const error = String((d && (d.message || d.code)) || 'the model could not answer'); const s = /try again in ([\d.]+)(ms|s)\b/i.exec(error); return [/rate.?limit/i.test(`${d && d.code} ${error}`) ? { kind: 'busy', error, retryMs: s ? Number(s[1]) * (s[2] === 's' ? 1000 : 1) : 2000 } : { kind: 'error', error }]; }
      if (t === 'response.done' || t === 'response.completed') return [{ kind: 'turnDone', status: m.response && m.response.status }];
      if (t === 'response.cancelled') return [{ kind: 'interrupted' }, { kind: 'turnDone' }];
      // Races that change nothing (cancelling an answer that just ended, deleting an old picture twice) are not failures.
      if (t === 'error' && /^(response_cancel_not_active|conversation_already_has_active_response|item_delete_invalid_item_id)$/.test(String(m.error && m.error.code))) return [{ kind: 'other' }];
      if (t === 'error') return [{ kind: 'error', error: String((m.error && m.error.message) || 'realtime error'), code: m.error && m.error.code }];
      return [{ kind: 'other' }];
    },
    audioRate: 24000,
  };
}

/**
 * @param {object} o
 * @param {'openai'|'gemini'} o.backend
 * @param {string} o.apiKey
 * @param {string} [o.model]   default: gpt-realtime-2.1 / gemini-4-live
 * @param {function} [o.WebSocketImpl] the ws class (default: require('ws'))
 */
function createRealtime({ backend, apiKey, model = '', WebSocketImpl = null, now = Date.now } = {}) {
  const WS = WebSocketImpl || (() => { try { return require('ws'); } catch (_) { return null; } })();
  const theModel = String(model || DEFAULT_MODEL[backend] || '');
  const shapesFor = (o) => (backend === 'openai' ? openaiShapes({ model: theModel, ...o }) : geminiShapes({ model: theModel, ...o }));
  function available() { return !!(apiKey && WS && (backend === 'openai' || backend === 'gemini')); }

  async function open({ instructions = '', tools = [], onEvent = () => {}, openTimeoutMs = 8000 } = {}) {
    if (!available()) throw Object.assign(new Error(`no realtime backend: ${!apiKey ? 'no key' : !WS ? 'no websocket' : 'unknown backend'}`), { code: 'no_live' });
    const S = shapesFor({ instructions, tools });
    // Node gives each address of a host 250 ms to answer; on a slow network that fails although the host is there.
    const ws = new WS(S.url(), { headers: S.headers(apiKey), autoSelectFamilyAttemptTimeout: 2500 });
    let open_ = false;
    let handler = onEvent;
    const stats = { sentFrames: 0, sentAudio: 0, sentText: 0, toolCalls: 0, texts: 0, bytesOut: 0, responses: 0 };
    // OpenAI answers one response at a time: a second `response.create` while one is in flight is an error, so it waits.
    let inFlight = false; let pending = false; let retries = 0;
    const kept = [];
    const send = (o) => { if (!o) return; const { _meta, ...msg } = o; const s = JSON.stringify(msg); stats.bytesOut += s.length; ws.send(s); };
    const emit = (e) => { try { handler(e); } catch (_) {} };
    const respond = (o) => {
      if (S.autoTurn) { send(S.respond(o)); return; }
      const m = S.respond();
      if (inFlight) { pending = true; return; }
      inFlight = true; stats.responses++; send(m);
    };
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error('the live session did not open in time'), { code: 'timeout' })), openTimeoutMs);
      ws.on('open', () => { open_ = true; send(S.setup()); });
      ws.on('message', (raw) => {
        let m; try { m = JSON.parse(String(raw)); } catch (_) { return; }
        for (const ev of S.parse(m)) {
          if (ev.kind === 'ready') { clearTimeout(t); resolve(); }
          if (ev.kind === 'toolCall') stats.toolCalls++;
          if (ev.kind === 'text') stats.texts++;
          // The account's rate limit: wait as long as the server says (and a little more), then ask again, a few times.
          if (ev.kind === 'busy') {
            inFlight = false;
            if (++retries > 4 || ev.retryMs > 20000) { ev.kind = 'error'; } else { pending = false; setTimeout(() => { if (open_) respond(); }, ev.retryMs + 250 * retries); continue; }
          }
          if (ev.kind === 'turnDone') { retries = 0; inFlight = false; if (pending) { pending = false; respond(); } }
          if (ev.kind === 'error') { inFlight = false; pending = false; clearTimeout(t); reject(Object.assign(new Error(ev.error), { code: 'live_error' })); }
          if (ev.kind !== 'other' && ev.kind !== 'audio') emit(ev);
        }
      });
      ws.on('error', (e) => { clearTimeout(t); const err = Object.assign(new Error(String(e && e.message || e)), { code: 'open_failed' }); reject(err); emit({ kind: 'error', error: err.message }); });
      ws.on('close', (code, reason) => { open_ = false; inFlight = false; clearTimeout(t); reject(Object.assign(new Error(`the live session closed (${code || ''} ${String(reason || '').slice(0, 160)})`), { code: 'closed' })); emit({ kind: 'closed', code, reason: String(reason || '') }); });
    });
    try { await ready; } catch (e) { open_ = false; try { ws.close(); } catch (_) {} throw e; } // a line that did not open in time must not stay open unseen
    return {
      backend, model: theModel, openedAt: now(), audioRate: S.audioRate, coords: S.coords, pictureFirst: !!S.autoTurn, // the next picture goes out before a command's result, which names it (`newest_frame`)
      closer: backend === 'openai' ? true : 'miss', // a second, enlarged look to place a click: always, or when the first one is not on the named control
      isOpen: () => open_,
      inFlight: () => inFlight,
      setHandler: (fn) => { handler = typeof fn === 'function' ? fn : () => {}; },
      configure: ({ instructions: ins } = {}) => { const m = S.configure({ instructions: ins }); if (m) send(m); return !!m; },
      sendFrame: (jpeg, meta = {}) => {
        stats.sentFrames++;
        const itemId = S.dropFrame ? `frame_${stats.sentFrames}` : undefined;
        send(S.frame(jpeg, { ...meta, itemId })); send(S.frameNote(meta));
        // Only the last few pictures stay in the conversation: older ones slow every answer and tell the model nothing new.
        if (itemId) { kept.push(itemId); while (kept.length > KEEP_FRAMES) send(S.dropFrame(kept.shift())); }
      },
      sendText: (text, { respond: r = true } = {}) => { stats.sentText++; send(S.text(String(text || ''))); if (r && !S.autoTurn) respond(); },
      sendAudio: (pcm) => { stats.sentAudio++; send(S.audio(pcm)); },
      commitAudio: () => { send(S.commitAudio()); if (!S.autoTurn) respond(); },
      sendToolResult: (res, { respond: r = true } = {}) => { send(S.toolResult(res)); if (r && !S.autoTurn) respond(); },
      sendToolResults: (list, { respond: r = true } = {}) => { if (S.toolResults) send(S.toolResults(list)); else for (const x of list) send(S.toolResult(x)); if (r && !S.autoTurn) respond(); },
      respond,
      interrupt: () => { const m = S.cancel(); if (m && inFlight) send(m); },
      stats: () => ({ ...stats }),
      close: () => { try { ws.close(); } catch (_) {} },
    };
  }
  return { backend, model: theModel, available, open, coords: backend === 'openai' ? 'px' : 'k1000' };
}

module.exports = { createRealtime, geminiShapes, openaiShapes, GEMINI_WS, OPENAI_WS, DEFAULT_MODEL };
