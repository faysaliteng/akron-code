'use strict';
/**
 * The scripts beside the tests work with the real screen, real programs and the installed SwoopDive. They are started by name, one at a time.
 * `node --test` without a file, or with a pattern that fits nothing, starts every file in this folder: then they end here, before they touch anything.
 */
if (process.env.NODE_TEST_CONTEXT) { console.log('Not a test: this script works with the real screen. Start it by its name: node test/<name>.js'); process.exit(0); }
