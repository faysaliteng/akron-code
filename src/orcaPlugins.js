// Item 53: what installed Orca plugins add to the look of Akron (electron/orca-plugins.js):
// look CSS and @font-face rules (one <style> element), the plugin looks in the
// look picker, and terminal palettes for the IDE terminal (settings.terminalTheme).
import { useSyncExternalStore } from 'react';
import { registerPluginLooks } from './components/firstrun/firstRun.js';

let appearance = { looks: [], terminalThemes: [], fonts: [], css: '' };
let terminalThemeId = '';
let version = 0;
const subs = new Set();

function emit() { version += 1; for (const f of subs) { try { f(); } catch (_) {} } }
function subscribe(f) { subs.add(f); return () => subs.delete(f); }
function snapshot() { return version; }

function injectCss(text) {
  if (typeof document === 'undefined') return;
  let el = document.getElementById('akron-orca-plugins');
  if (!el) {
    el = document.createElement('style');
    el.id = 'akron-orca-plugins';
    document.head.appendChild(el);
  }
  el.textContent = String(text || '');
}

/** Ask the main process for the plugin look/terminal/font data and apply it. */
export async function loadOrcaAppearance() {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  if (!api || !api.orcaAppearance) return appearance;
  try {
    const r = await api.orcaAppearance();
    if (r && r.ok) {
      appearance = { looks: r.looks || [], terminalThemes: r.terminalThemes || [], fonts: r.fonts || [], css: r.css || '' };
      registerPluginLooks(appearance.looks);
      injectCss(appearance.css);
      emit();
    }
  } catch (_) {}
  return appearance;
}

/** Installing or removing an Orca plugin calls this so every view picks the change up. */
export function orcaPluginsChanged() { return loadOrcaAppearance(); }

export function setTerminalThemeId(id) {
  const next = typeof id === 'string' ? id : '';
  if (next !== terminalThemeId) { terminalThemeId = next; emit(); }
}

/** The xterm colours of the chosen plugin terminal theme, or null for Akron's own. */
export function terminalPalette(themes = appearance.terminalThemes, id = terminalThemeId) {
  const t = id ? (themes || []).find((x) => x && x.id === id) : null;
  return t && t.colors ? { ...t.colors } : null;
}

export function useOrcaAppearance() { useSyncExternalStore(subscribe, snapshot, snapshot); return appearance; }
// One object per change, so effects that depend on it run only when it changes.
let paletteCache = { version: -1, palette: null };
export function useTerminalPalette() {
  const v = useSyncExternalStore(subscribe, snapshot, snapshot);
  if (paletteCache.version !== v) paletteCache = { version: v, palette: terminalPalette() };
  return paletteCache.palette;
}

// Loaded once when the app starts (the module is imported by App.jsx).
if (typeof window !== 'undefined' && window.autobot && window.autobot.orcaAppearance) loadOrcaAppearance();
