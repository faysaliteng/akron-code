'use strict';
// Links akron:// and helio:// from outside, as Electron's 'open-url' event. Rust side: src-tauri/src/ops/system/links.rs.
// Links as an argument of a second copy come as 'second-instance' (../../app.js), as always.

const isLink = (s, schemes) => schemes.some((p) => String(s).toLowerCase().startsWith(`${p}://`));

/** Hands links to the back end when it can take them: before "ready" it keeps them itself, after that it needs a window. */
function make(app, hasWindow) {
  let queue = [];
  const pass = () => { const q = queue; queue = []; for (const url of q) app.emit('open-url', { preventDefault() {} }, url); };
  const can = () => app.listenerCount('open-url') > 0 && (!app.isReady() || opened || hasWindow());
  let opened = false; // there was a window once: from then on the back end opens one for a link by itself
  const soon = () => setImmediate(() => { if (queue.length && can()) pass(); });
  app.on('browser-window-created', () => { opened = true; soon(); });
  app.on('newListener', (name) => { if (name === 'open-url') soon(); });
  return (url) => { queue.push(String(url)); if (can()) pass(); };
}

module.exports = { make, isLink };
