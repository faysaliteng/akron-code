'use strict';
// The browser pane: pages of other sites inside a window, each a child WebView under the place of its <webview> tag.
// Rust side: src-tauri/src/ops/guest.rs. `parity` overrides ../gaps.js for what this file really does.
const area = require('../../channel').area('guest');

function install() {}

module.exports = { install, area, parity: { api: {}, channels: {}, window: {}, features: {} } };
