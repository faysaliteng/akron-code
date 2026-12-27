import React from 'react';
import { startStallMonitor } from './utils/stallMonitor.js';
// Item 70: before anything else registers a timer (the Windows freeze hunt).
try { if (typeof window !== 'undefined' && window.autobot && window.autobot.perfReport) startStallMonitor((r) => window.autobot.perfReport(r)); } catch (_) {}
import { installAppVisibility } from './utils/visibilityTimers.js';
// Item 46r: html.app-hidden / app-blurred / app-idle from one place; animations and visible-only timers follow it.
try { installAppVisibility({ onWindowEvent: window.autobot && window.autobot.onEvent ? (cb) => window.autobot.onEvent(cb) : null }); } catch (_) {}
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { LicenseGate } from './components/LicenseGate.jsx';
import 'katex/dist/katex.min.css';
import '@fontsource/jetbrains-mono/latin-600.css'; // the Akron Code wordmark (OFL-1.1)
import '@fontsource/jetbrains-mono/latin-700.css';
import './styles.css';
import './styles/code-themes.css';
try { document.documentElement.setAttribute('data-code-theme', localStorage.getItem('autobot:codeTheme') || 'akron'); } catch (_) {}
// Linux draws lists to choose from by itself, white even in a dark window: styles/app-1-base.css draws them there.
try { if (/^linux/i.test(navigator.platform)) document.documentElement.setAttribute('data-os', 'linux'); } catch (_) {}
import './styles/media-doc-studio.css';
import './styles/model-picker.css';
import './styles/a11y.css'; // focus ring, screen-reader text, button resets (roadmap Phase 2)
import './styles/rtl-code-ltr.css'; // code, diffs, terminals and paths stay left-to-right in Arabic
import './components/common/states.css'; // shared empty / error / loading states (roadmap Phase 2)
import './styles/narrow-window.css'; // what a narrow window puts out of sight (25 Dec); only places and sizes, so the finishes below still colour it
import './styles/settings-tidy.css'; // Settings page by page at every width (25 Dec): rows that make room, texts that can be read
import './styles/carbon-everywhere.css'; // last on purpose: the carbon finish on every surface (item 108)
import './styles/soft-gfx.css'; // after the carbon finish: plain surfaces when the CPU draws the window (9 Dec)
import './styles/plain-output.css'; // last: plain answers and one-line tool steps, like the Claude/Codex apps (owner 12 Dec)
import { applyBootTypography } from './typography.js';
import { installDiagramHydrator } from './utils/diagramBlocks.js';
import { installKeyboardAccess } from './utils/a11yKeyboard.js';
import { markFirstMeaningfulPaint } from './utils/perfMarks.js'; // Phase 2 perf budgets: one paint mark (electron/perf-probe.js)
import { startKeybindings } from './ide/keybindings.js';
import { installRendererErrorReporting } from './utils/rendererErrorReport.js';
import { ErrorBoundary } from './components/common/ErrorBoundary.jsx';
import { setUiLocale } from './i18n-dom.js';

// Hunt 57 item 13: the language dictionary used to load only from App's first effect, after the first paint,
// so a non-English UI flashed English on every start. The saved locale is read here and the dictionary
// fetch starts before React mounts; App's own setUiLocale(settings.locale) then finds it loaded (same code).
try {
  const saved = JSON.parse(localStorage.getItem('autobot:settings') || 'null');
  const code = saved && typeof saved.locale === 'string' ? saved.locale : '';
  if (code && code !== 'en') setUiLocale(code);
} catch (_) {}

// 1.8.1: unhandled errors and rejections in this window → opt-in crash reports (main validates and scrubs).
try { installRendererErrorReporting(window); } catch (_) {}
applyBootTypography();
// No GPU compositing (VMs, display-only adapters, a crashed GPU): html.soft-gfx drops the effects the CPU would redraw every frame.
try { window.autobot?.softGfx?.().then((on) => { if (on) document.documentElement.classList.add('soft-gfx'); }).catch(() => {}); } catch (_) {}

installDiagramHydrator();
// Roadmap Phase 2: one keyboard layer for every menu and dialog (focus in/out, Tab trap, arrows, Escape).
try { installKeyboardAccess(window); } catch (_) {}
// Custom keybindings (Settings › Shortcuts): load the saved map once and follow its changes.
try { startKeybindings(); } catch (_) {}
try { markFirstMeaningfulPaint(); } catch (_) {}
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary scope="window"><LicenseGate><App /></LicenseGate></ErrorBoundary>
  </React.StrictMode>
);
