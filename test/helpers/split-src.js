'use strict';
// A source file and the parts split out of it (2 Dec 2026, audit claim 12: no
// file over 3,000 lines), read as one text for tests that look for code in it.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..', '..');

const PARTS = {
  'electron/ipc/ipc-features.js': ['electron/ipc/ipc-features.js', 'electron/ipc/ipc-features-2.js'],
  'electron/llm.js': ['electron/llm.js', 'electron/agent-loop.js', 'electron/agent-loop-parts.js'],
  'src/App.jsx': ['src/App.jsx', 'src/hooks/slashCommands.jsx'],
  'src/components/chat/WorkspaceViews.jsx': ['src/components/chat/WorkspaceViews.jsx', 'src/components/chat/LibraryViews.jsx'],
};

function readSplit(rel) {
  const key = String(rel).split(path.sep).join('/');
  return (PARTS[key] || [key]).map((p) => fs.readFileSync(path.join(ROOT, p), 'utf8')).join('\n');
}

module.exports = { readSplit, PARTS };
