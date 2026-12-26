'use strict';
// Pages: pictures (capturePage), PDF (printToPDF), the right-click menu, developer tools, console messages.
// Rust side: src-tauri/src/ops/page.rs. `parity` overrides ../gaps.js for what this file really does.
const area = require('../../channel').area('page');

function install() {}

module.exports = { install, area, parity: { api: {}, channels: {}, window: {}, features: {} } };
