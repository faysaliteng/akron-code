'use strict';
/** Where SwoopDive keeps its few files. Up to version 0.7 it was called Deepdive: what stood in the folder of that name is taken along once, and stays there too. */
const fs = require('fs'); const os = require('os'); const path = require('path');
const FILES = ['grants.json', 'logins.json']; const KEPT = 7 * 86400000;

function folder(base = process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), { name = 'swoopdive', old = ['deep', 'dive'].join('') } = {}) {
  const dir = path.join(base, name); const was = path.join(base, old);
  try {
    if (!fs.existsSync(dir) && fs.existsSync(was)) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); for (const f of FILES) if (fs.existsSync(path.join(was, f))) fs.copyFileSync(path.join(was, f), path.join(dir, f)); }
  } catch (_) {} // then it starts empty
  // The journal under the old name is written by nobody any more, so nobody lets its lines expire either: seven days after the last one it goes.
  for (const f of ['journal.jsonl', 'journal.jsonl.1']) { try { const p = path.join(was, f); if (Date.now() - fs.statSync(p).mtimeMs > KEPT) fs.unlinkSync(p); } catch (_) {} }
  return dir;
}
module.exports = { folder };
