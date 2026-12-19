'use strict';
// A test file that writes Akron's shared files (settings.json, features.json, project-trust.json, mcp.json)
// loads this right after seal-home. Under the test runner every file shares one sealed home and four files
// run at once, so saving and restoring those files could wipe another file's state mid-test (the 1.8.22
// Linux runner lost hook-trust approvals this way). This gives the file its own private sealed home.
// It must be required before any electron/ module, because they read their folders at load time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sealedEnv } = require('./sealed-env');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-test-private-')));
const env = sealedEnv(process.env, { root, realHome: process.env.AKRON_REAL_HOME || os.homedir() });
Object.assign(process.env, env);
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {} });

module.exports = { privateRoot: root };
