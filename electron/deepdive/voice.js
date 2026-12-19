'use strict';
/**
 * Deepdive voice (main-process half). Listening itself happens in Akron's renderer with the
 * same path as voice typing and the voice conversation (src/voice.js: provider endpoint →
 * local whisper.cpp → the built-in ONNX Whisper), so Deepdive adds no second speech stack.
 * This module owns what only the main process can do:
 *   - the push-to-talk hotkey (globalShortcut; a global shortcut has no key-up, so it
 *     toggles: press to start listening, press again to stop) → `deepdive-ptt` events;
 *   - the spoken reply (`say "…"` lines) through Akron's speaker when the user wants it.
 */
const DEFAULT_PTT = 'Control+Space';

function createVoice({ globalShortcut = null, broadcast = () => {}, speaker = null } = {}) {
  let accelerator = '';
  let listening = false;
  let registered = false;

  function enablePtt(acc = DEFAULT_PTT) {
    if (!globalShortcut) return { ok: false, error: 'no global shortcuts in this process' };
    disablePtt();
    accelerator = String(acc || DEFAULT_PTT);
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, () => {
        listening = !listening;
        broadcast({ type: 'deepdive-ptt', listening, accelerator });
      });
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
    registered = !!ok;
    return ok ? { ok: true, accelerator } : { ok: false, error: `${accelerator} is taken by another app` };
  }
  function disablePtt() {
    if (registered && globalShortcut) { try { globalShortcut.unregister(accelerator); } catch (_) {} }
    registered = false;
    listening = false;
  }
  /** The renderer tells us when a recording ended on its own (cap, error), so the toggle stays in step. */
  function setListening(v) { listening = !!v; }
  async function speak(text) {
    if (!speaker || typeof speaker.speak !== 'function') return { ok: false };
    try { return await speaker.speak(String(text || '').slice(0, 400)); } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  }
  function status() { return { ptt: registered, accelerator: registered ? accelerator : '', listening }; }
  return { enablePtt, disablePtt, setListening, speak, status, DEFAULT_PTT };
}

module.exports = { createVoice, DEFAULT_PTT };
