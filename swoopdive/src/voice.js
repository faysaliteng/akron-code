'use strict';
/**
 * SwoopDive voice (main-process half). Listening itself happens in Akron's renderer with the
 * same path as voice typing and the voice conversation (src/voice.js: provider endpoint →
 * local whisper.cpp → the built-in ONNX Whisper), so SwoopDive adds no second speech stack.
 * This module owns what only the main process can do:
 *   - the push-to-talk hotkey (globalShortcut; a global shortcut has no key-up, so it
 *     toggles: press to start listening, press again to stop) → `swoopdive-ptt` events;
 *   - the spoken reply (`say "…"` lines) through Akron's speaker when the user wants it.
 */
const DEFAULT_PTT = 'Control+Space';

// A global shortcut swallows its key in every app, so only a modifier chord is accepted, and never one
// that people need elsewhere (copy, paste, undo, quit, close, the app switcher, Escape alone, ...).
const MODIFIERS = new Set(['control', 'ctrl', 'alt', 'option', 'shift', 'command', 'cmd', 'commandorcontrol', 'cmdorctrl', 'super', 'meta']);
const KEYS = /^([a-z0-9]|f([1-9]|1[0-9]|2[0-4])|space)$/i;
const RESERVED = new Set(['cmd+c', 'cmd+v', 'cmd+x', 'cmd+z', 'cmd+a', 'cmd+q', 'cmd+w', 'cmd+s', 'cmd+tab', 'cmd+space', 'cmd+h', 'cmd+m', 'cmd+n', 'cmd+t', 'cmd+f', 'cmd+p', 'cmd+r', 'cmd+o', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+a', 'ctrl+q', 'ctrl+w', 'ctrl+s']);
/** `Control+Space` → `Control+Space` (normalized) or '' when it is not a safe push-to-talk chord. */
function validAccelerator(acc) {
  const parts = String(acc || '').split('+').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2 || parts.length > 4) return '';
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1).map((m) => m.toLowerCase());
  if (!KEYS.test(key) || !mods.every((m) => MODIFIERS.has(m)) || new Set(mods).size !== mods.length) return '';
  // Shift alone is typing (Shift+A is "A").
  if (mods.every((m) => m === 'shift')) return '';
  const canon = mods.map((m) => (m === 'command' || m === 'commandorcontrol' || m === 'cmdorctrl' || m === 'meta' || m === 'super' ? 'cmd' : m === 'control' ? 'ctrl' : m === 'option' ? 'alt' : m)).sort().join('+') + '+' + key.toLowerCase();
  if (RESERVED.has(canon)) return '';
  return parts.join('+');
}

function createVoice({ globalShortcut = null, broadcast = () => {}, speaker = null } = {}) {
  let accelerator = '';
  let listening = false;
  let registered = false;

  function enablePtt(acc = DEFAULT_PTT) {
    if (!globalShortcut) return { ok: false, error: 'no global shortcuts in this process' };
    const valid = validAccelerator(acc || DEFAULT_PTT);
    if (!valid) return { ok: false, error: `${String(acc || '').slice(0, 40)} cannot be the push-to-talk key: use a modifier chord such as Control+Space.` };
    disablePtt();
    accelerator = valid;
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, () => {
        listening = !listening;
        broadcast({ type: 'swoopdive-ptt', listening, accelerator });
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

module.exports = { createVoice, validAccelerator, DEFAULT_PTT };
