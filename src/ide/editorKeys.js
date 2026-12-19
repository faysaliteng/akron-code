// The code editor's own shortcuts (save, inline edit, quick open, go to symbol) follow
// Settings › Shortcuts (src/ide/keybindings.js): bound as Monaco actions and bound again when the
// user changes a chord. A removed shortcut leaves Monaco's own key behaviour in place.
import { effectiveChord, toMonacoKeybinding, subscribeKeybindings, keyCommand } from './keybindings.js';

/** handlers: { [commandId]: () => void }. Returns a function that removes the bindings. */
export function bindEditorShortcuts(ed, monaco, handlers) {
  let actions = [];
  const clear = () => {
    for (const a of actions) { try { a.dispose(); } catch (_) {} }
    actions = [];
  };
  const bind = () => {
    clear();
    for (const [id, run] of Object.entries(handlers || {})) {
      const kb = toMonacoKeybinding(effectiveChord(id), monaco);
      if (!kb || typeof run !== 'function') continue;
      try {
        actions.push(ed.addAction({ id: `akron.shortcut.${id}`, label: (keyCommand(id) || {}).label || id, keybindings: [kb], run: () => { run(); } }));
      } catch (_) {}
    }
  };
  bind();
  const off = subscribeKeybindings(bind);
  let disposed = false;
  const stop = () => { if (disposed) return; disposed = true; off(); clear(); };
  try { ed.onDidDispose(stop); } catch (_) {}
  return stop;
}
