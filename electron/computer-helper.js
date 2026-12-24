'use strict';
// Akron's Computer Use and SwoopDive share one client for the native helper. It lives in the SwoopDive
// package (swoopdive/src/helper-client.js); this module keeps the old import path for electron/computer.js.
module.exports = require('../swoopdive/src/helper-client');
