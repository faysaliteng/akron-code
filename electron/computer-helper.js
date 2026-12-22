'use strict';
// Akron's Computer Use and Deepdive share one client for the native helper. It lives in the Deepdive
// package (deepdive/src/helper-client.js); this module keeps the old import path for electron/computer.js.
module.exports = require('../deepdive/src/helper-client');
