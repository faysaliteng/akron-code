'use strict';
// From Akron Code's artifacts (electron/bridge-turn.js): where an artifact file is written.
const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = { html: 'index.html', svg: 'image.svg', mermaid: 'diagram.mmd', react: 'App.jsx', markdown: 'README.md', text: 'artifact.txt' };

function artifactTarget(args, cwd, { plan = false } = {}) {
  const a = args || {};
  const language = String(a.language || '');
  const ext = DEFAULT_FILE[language] || '';
  let name = String(a.name || '').trim() || ext;
  if (!/\.[a-z0-9]{1,8}$/i.test(name) && ext) name = `${name}${path.extname(ext)}`;
  const dir = path.resolve(cwd || process.cwd());
  let filePath = path.join(dir, name);
  if (a.overwrite === false && fs.existsSync(filePath)) {
    filePath = path.join(dir, '.autobot', 'artifacts', path.basename(name));
  }
  return { language, filePath, storedRelName: path.relative(dir, filePath) };
}

module.exports = { artifactTarget };
