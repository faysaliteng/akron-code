'use strict';
/**
 * Deepdive's live perception stream (optional). When the user has a provider with a realtime
 * API, the agent can stream what it sees and hears instead of sending one view per turn:
 *   - OpenAI Realtime (wss://api.openai.com/v1/realtime): JSON events; frames go as
 *     `input_image` items, microphone audio as `input_audio_buffer.append` (PCM16), the model's
 *     text comes back in `response.output_text.delta` / `response.text.delta` events.
 *   - Gemini Live (BidiGenerateContent websocket): a `setup` message, then `realtimeInput` with
 *     `video` (JPEG) and `audio` (PCM 16 kHz) chunks; text comes back in
 *     `serverContent.modelTurn.parts[].text`, `turnComplete` ends a turn.
 * Either session exposes the loop's `plan` interface, so a run can swap the turn-based planner for
 * the stream without changing anything else. Without a key for one of those providers (`available`
 * says so) the loop stays on the turn-based planner — the fallback is the normal path.
 *
 * The message shapes are pure functions (tested); the websocket is injected.
 */
const OPENAI_URL = 'wss://api.openai.com/v1/realtime';
const GEMINI_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

function openaiMessages({ instructions = '', model = 'gpt-realtime' } = {}) {
  return {
    url: `${OPENAI_URL}?model=${encodeURIComponent(model)}`,
    headers: (key) => ({ Authorization: `Bearer ${key}`, 'OpenAI-Beta': 'realtime=v1' }),
    setup: () => ({ type: 'session.update', session: { modalities: ['text'], instructions, input_audio_format: 'pcm16', turn_detection: null } }),
    frame: (jpegBase64) => ({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: `data:image/jpeg;base64,${jpegBase64}` }] } }),
    text: (text) => ({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
    audio: (pcm16Base64) => ({ type: 'input_audio_buffer.append', audio: pcm16Base64 }),
    commitAudio: () => ({ type: 'input_audio_buffer.commit' }),
    respond: () => ({ type: 'response.create', response: { modalities: ['text'] } }),
    cancel: () => ({ type: 'response.cancel' }),
    parse: (msg) => {
      const t = String(msg && msg.type || '');
      if (t === 'response.output_text.delta' || t === 'response.text.delta') return { kind: 'delta', text: String(msg.delta || '') };
      if (t === 'response.done' || t === 'response.completed') return { kind: 'done' };
      if (t === 'error') return { kind: 'error', error: String((msg.error && msg.error.message) || 'realtime error') };
      if (t === 'session.created' || t === 'session.updated') return { kind: 'ready' };
      return { kind: 'other' };
    },
  };
}
function geminiMessages({ instructions = '', model = 'gemini-2.5-flash-native-audio-preview' } = {}) {
  return {
    url: (key) => `${GEMINI_URL}?key=${encodeURIComponent(key)}`,
    headers: () => ({}),
    setup: () => ({ setup: { model: `models/${model}`, generationConfig: { responseModalities: ['TEXT'] }, systemInstruction: { parts: [{ text: instructions }] } } }),
    frame: (jpegBase64) => ({ realtimeInput: { video: { mimeType: 'image/jpeg', data: jpegBase64 } } }),
    text: (text) => ({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } }),
    audio: (pcm16Base64) => ({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: pcm16Base64 } } }),
    commitAudio: () => null,
    respond: () => null, // a text turn with turnComplete already asks for the answer
    cancel: () => null,
    parse: (msg) => {
      if (msg && msg.setupComplete) return { kind: 'ready' };
      const sc = msg && msg.serverContent;
      if (sc && sc.modelTurn && Array.isArray(sc.modelTurn.parts)) return { kind: 'delta', text: sc.modelTurn.parts.map((p) => String(p.text || '')).join('') };
      if (sc && sc.turnComplete) return { kind: 'done' };
      if (msg && msg.error) return { kind: 'error', error: String(msg.error.message || 'live error') };
      return { kind: 'other' };
    },
  };
}

/**
 * @param {object} o
 * @param {function} o.getKeys  () → `{ openai?: string, gemini?: string }` (never logged, never stored here)
 * @param {function} [o.WebSocketImpl] the ws class (default: require('ws'))
 */
function createLive({ getKeys = () => ({}), WebSocketImpl = null, now = Date.now, instructions = '' } = {}) {
  const WS = WebSocketImpl || (() => { try { return require('ws'); } catch (_) { return null; } })();
  function available() {
    let k = {};
    try { k = getKeys() || {}; } catch (_) {}
    return { openai: !!(k.openai && WS), gemini: !!(k.gemini && WS), any: !!((k.openai || k.gemini) && WS) };
  }
  /**
   * Open a session. Resolves `{ plan, sendFrame, sendAudio, close, provider }` once the server is ready
   * (`openTimeoutMs`), or throws `{ code: 'no_live' | 'open_failed' | 'timeout' }`.
   */
  async function open({ provider = null, openTimeoutMs = 8000 } = {}) {
    const keys = getKeys() || {};
    const pick = provider || (keys.openai ? 'openai' : keys.gemini ? 'gemini' : null);
    if (!pick || !keys[pick] || !WS) throw Object.assign(new Error('No realtime provider is configured (an OpenAI or Gemini key is needed).'), { code: 'no_live' });
    const M = pick === 'openai' ? openaiMessages({ instructions }) : geminiMessages({ instructions });
    const url = typeof M.url === 'function' ? M.url(keys[pick]) : M.url;
    const ws = new WS(url, { headers: M.headers(keys[pick]) });
    const send = (o) => { if (o) ws.send(JSON.stringify(o)); };
    let turn = null; // { onDelta, resolve, reject, text }
    const ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error('the live session did not open in time'), { code: 'timeout' })), openTimeoutMs);
      ws.on('open', () => { send(M.setup()); if (pick === 'openai') { clearTimeout(t); resolve(); } });
      ws.on('message', (raw) => {
        let msg; try { msg = JSON.parse(String(raw)); } catch (_) { return; }
        const ev = M.parse(msg);
        if (ev.kind === 'ready') { clearTimeout(t); resolve(); return; }
        if (!turn) return;
        if (ev.kind === 'delta') { turn.text += ev.text; try { turn.onDelta && turn.onDelta(ev.text); } catch (_) {} }
        else if (ev.kind === 'done') { const tt = turn; turn = null; tt.resolve(tt.text); }
        else if (ev.kind === 'error') { const tt = turn; turn = null; tt.reject(Object.assign(new Error(ev.error), { code: 'live_error' })); }
      });
      ws.on('error', (e) => { clearTimeout(t); reject(Object.assign(new Error(String(e && e.message || e)), { code: 'open_failed' })); if (turn) { const tt = turn; turn = null; tt.reject(e); } });
      ws.on('close', () => { if (turn) { const tt = turn; turn = null; tt.reject(Object.assign(new Error('the live session closed'), { code: 'closed' })); } });
    });
    await ready;
    /** The loop's plan interface: the last user message (view text [+ image]) goes out, the model's lines come back streamed. */
    async function plan({ messages = [], signal = null, onDelta = null } = {}) {
      if (turn) throw Object.assign(new Error('a live turn is already in flight'), { code: 'busy' });
      const last = [...messages].reverse().find((m) => m && m.role === 'user');
      const content = last ? last.content : '';
      const text = Array.isArray(content) ? content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : String(content || '');
      const img = Array.isArray(content) ? content.find((p) => p.type === 'image_url') : null;
      if (img && img.image_url && /^data:image\/jpeg;base64,/.test(img.image_url.url)) send(M.frame(img.image_url.url.replace(/^data:image\/jpeg;base64,/, '')));
      const p = new Promise((resolve, reject) => { turn = { onDelta, resolve, reject, text: '' }; });
      send(M.text(text));
      send(M.respond());
      if (signal) signal.addEventListener('abort', () => { send(M.cancel()); if (turn) { const tt = turn; turn = null; tt.resolve(tt.text); } }, { once: true });
      return p;
    }
    return {
      provider: pick, plan,
      sendFrame: (jpegBase64) => send(M.frame(jpegBase64)),
      sendAudio: (pcm16Base64) => send(M.audio(pcm16Base64)),
      commitAudio: () => send(M.commitAudio()),
      close: () => { try { ws.close(); } catch (_) {} },
      openedAt: now(),
    };
  }
  return { available, open };
}

module.exports = { createLive, openaiMessages, geminiMessages, OPENAI_URL, GEMINI_URL };
