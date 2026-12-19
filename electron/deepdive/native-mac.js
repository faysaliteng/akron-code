'use strict';
/**
 * Deepdive's macOS native adapter: the Swift helper (native/computer-helper) over its
 * JSON-lines client. `tree` → `ax_tree`, `node` → `ax_node`, `clickAt` → `click`.
 * No Electron import, so scripts/deepdive-probe.js can drive it from a terminal.
 */
function compact(o) { const out = {}; for (const k of Object.keys(o || {})) if (o[k] !== undefined && o[k] !== null && o[k] !== '') out[k] = o[k]; return out; }

function createMacNative({ helper } = {}) {
  const h = helper || require('../computer-helper').getHelper();
  return {
    platform: 'darwin',
    available: () => h.available(),
    status: () => h.status(),
    ping: () => h.ping(),
    tree: (args) => h.call('ax_tree', compact(args)),
    node: (args) => h.call('ax_node', compact(args)),
    clickAt: ({ x, y, button = 'left', clicks = 1 }) => h.call('click', { x, y, button, clicks }),
    signal: () => h.call('signal', {}),
  };
}

module.exports = { createMacNative };
