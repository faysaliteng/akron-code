'use strict';
// From Akron Code's artifacts (electron/bridge-turn.js): where an artifact file is written.
const fs = require('fs');
const path = require('path');

const DEFAULT_FILE = { html: 'index.html', svg: 'image.svg', mermaid: 'diagram.mmd', react: 'App.jsx', markdown: 'README.md', text: 'artifact.txt' };

function artifactTarget(args, cwd, { plan = false } = {}) {
  const a = args || {};
  const language = String(a.language || '').toLowerCase().trim();
  const ext = DEFAULT_FILE[language] || '';
  let name = String(a.name || '').trim();
  if (!name) name = ext || 'artifact.txt';
  else if (!/\.[a-z0-9]{1,8}$/i.test(name) && ext) name = `${name}${path.extname(ext)}`;
  name = name.replace(/\\/g, '/').replace(/^\/+/, '');
  const dir = path.resolve(cwd || process.cwd());
  let filePath = path.resolve(dir, name);
  const rel = path.relative(dir, filePath);
  const inArtifacts = /^\.autobot[\\/]artifacts[\\/]/i.test(name);
  if (rel.startsWith('..') || path.isAbsolute(rel) || plan || (a.overwrite !== true && !inArtifacts && fs.existsSync(filePath))) {
    filePath = path.join(dir, '.autobot', 'artifacts', path.basename(name));
  }
  return { language, filePath, storedRelName: path.relative(dir, filePath).replace(/\\/g, '/') };
}

module.exports = { artifactTarget };
