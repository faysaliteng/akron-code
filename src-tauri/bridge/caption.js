'use strict';
// Windows: the window has no title bar of the system there, the app's own strip is on top. Electron lays the three window
// buttons over it (titleBarOverlay); here this script draws them, in the place that the app's styles leave free
// (.titlebar, 144 px at the right). Colours, height and what the window can do come from the back end
// (sidecar/electron-shim/areas/window.js) and follow the theme.
const WIDTH = 46; // of one button, as Windows has it
const SVG = 'http://www.w3.org/2000/svg';
const DRAWN = {
  minimize: 'M0 5.5H10',
  maximize: 'M.5 .5H9.5V9.5H.5Z',
  restore: 'M.5 2.5H7.5V9.5H.5ZM2.5 2.5V.5H9.5V7.5H7.5',
  close: 'M.5 .5L9.5 9.5M9.5 .5L.5 9.5',
};

function install(ipc, doc = document) {
  let bar = null; const buttons = {}; let look = { color: '#f8f8fa', symbolColor: '#1f1f24', height: 39, maximized: false };
  const style = (el, s) => { Object.assign(el.style, s); return el; };
  const dark = () => { const m = /^#(..)(..)(..)/.exec(look.symbolColor) || []; return parseInt(m[1], 16) > 127; };

  function button(name, label) {
    const b = style(doc.createElement('button'), { all: 'unset', width: `${WIDTH}px`, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'default' });
    b.type = 'button'; b.tabIndex = -1; b.setAttribute('aria-label', label); // no stop for the Tab key, as today
    const svg = doc.createElementNS(SVG, 'svg'); svg.setAttribute('viewBox', '0 0 10 10'); svg.setAttribute('width', '10'); svg.setAttribute('height', '10'); svg.setAttribute('aria-hidden', 'true');
    const p = doc.createElementNS(SVG, 'path'); p.setAttribute('d', DRAWN[name]); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '1'); svg.appendChild(p); b.appendChild(svg);
    const paint = (over, down) => style(b, name === 'close'
      ? { background: over ? (down ? '#b3271c' : '#c42b1c') : 'transparent', color: over ? '#ffffff' : '' }
      : { background: over ? `rgba(${dark() ? '255,255,255' : '0,0,0'},${down ? 0.05 : 0.09})` : 'transparent' });
    b.addEventListener('pointerenter', () => paint(true, false)); b.addEventListener('pointerleave', () => paint(false, false));
    b.addEventListener('pointerdown', () => paint(true, true)); b.addEventListener('pointerup', () => paint(true, false));
    b.addEventListener('mousedown', (e) => e.preventDefault()); // the writing place in the page keeps the keyboard
    b.addEventListener('click', () => ipc.send('akron-shell:caption', name));
    buttons[name] = { b, p };
    return b;
  }
  function draw() {
    if (!bar) {
      bar = doc.createElement('div'); bar.setAttribute('data-akron-caption', '');
      for (const [n, l] of [['minimize', 'Minimize'], ['maximize', 'Maximize'], ['close', 'Close']]) bar.appendChild(button(n, l));
      style(bar, { all: 'initial', position: 'fixed', top: '0', right: '0', display: 'flex', zIndex: '2147483647', userSelect: 'none' });
    }
    style(bar, { height: `${look.height}px`, background: look.color, color: look.symbolColor, display: look.hidden ? 'none' : 'flex' });
    const { b, p } = buttons.maximize; p.setAttribute('d', look.maximized ? DRAWN.restore : DRAWN.maximize); b.setAttribute('aria-label', look.maximized ? 'Restore' : 'Maximize');
    if (!bar.parentNode && doc.documentElement) doc.documentElement.appendChild(bar); // beside the page's body, which the app fills anew
  }
  ipc.on('akron-shell:caption', (_e, v) => { look = { ...look, ...v }; if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', draw, { once: true }); else draw(); });
  ipc.send('akron-shell:caption', 'ready');
}

/** Windows and Linux: a shortcut that the page has left alone goes to the application menu (sidecar/electron-shim/menu-keys.js). */
function keys(ipc, g = window) {
  g.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.repeat || e.isComposing) return;
    if (!(e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key)) || (e.getModifierState && e.getModifierState('AltGraph'))) return;
    const input = { type: 'keyDown', key: e.key, code: e.code, shift: e.shiftKey, control: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
    setTimeout(() => { if (!e.defaultPrevented) ipc.send('akron-shell:key', input); }, 0); // when everybody in the page has had it
  }, true);
}

module.exports = { install, keys };
