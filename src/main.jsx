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
import './styles/media-doc-studio.css';
import './styles/model-picker.css';
import './styles/carbon-everywhere.css'; // last on purpose: the carbon finish on every surface (item 108)
import { applyBootTypography } from './typography.js';
import { installDiagramHydrator } from './utils/diagramBlocks.js';

applyBootTypography();

installDiagramHydrator();
createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <LicenseGate><App /></LicenseGate>
  </React.StrictMode>
);
