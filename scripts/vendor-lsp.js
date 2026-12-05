#!/usr/bin/env node
'use strict';
// Ships the core language servers (TypeScript/JavaScript, Python, HTML/CSS/JSON)
// inside the app, under resources/lsp-servers (npm comes with the bundled Node,
// scripts/vendor-node.js).
//
// Before 1.7.17 these were installed on first use with the computer's own npm,
// and launched through a `#!/usr/bin/env node` script. A new Mac or Windows PC
// has neither Node nor npm, so the IDE said "No Pyright found" and the install
// button failed. Bundled, they start at once, offline, on the bundled Node;
// and npm installs any other npm-based server the same way.
//
// Versions are pinned (all at least two weeks old when chosen, and compatible
// with Electron 33's Node 20). `--check` only verifies the folder.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'vendor', 'lsp-servers');
const PKGS = {
  'typescript-language-server': '5.3.0',
  typescript: '5.9.3',
  pyright: '1.1.414',
  'vscode-langservers-extracted': '4.10.0',
};
// The commands the IDE looks for, and the package that must provide each.
const BINS = {
  'typescript-language-server': 'typescript-language-server',
  'pyright-langserver': 'pyright',
  'vscode-html-language-server': 'vscode-langservers-extracted',
  'vscode-css-language-server': 'vscode-langservers-extracted',
  'vscode-json-language-server': 'vscode-langservers-extracted',
};

function installedVersion(name) {
  try { return JSON.parse(fs.readFileSync(path.join(OUT, 'node_modules', name, 'package.json'), 'utf8')).version; } catch (_) { return ''; }
}

function check() {
  const problems = [];
  for (const [name, ver] of Object.entries(PKGS)) {
    const have = installedVersion(name);
    if (have !== ver) problems.push(`${name}: want ${ver}, have ${have || 'nothing'}`);
  }
  for (const [bin, pkg] of Object.entries(BINS)) {
    const j = (() => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'node_modules', pkg, 'package.json'), 'utf8')); } catch (_) { return null; } })();
    const rel = j && (typeof j.bin === 'string' ? j.bin : (j.bin || {})[bin]);
    if (!rel || !fs.existsSync(path.join(OUT, 'node_modules', pkg, rel))) problems.push(`${bin}: entry missing in ${pkg}`);
  }
  return problems;
}

function main() {
  const onlyCheck = process.argv.includes('--check');
  let problems = check();
  if (onlyCheck || !problems.length) {
    if (problems.length) { console.error('vendor/lsp-servers is not ready:\n  ' + problems.join('\n  ')); process.exit(1); }
    console.log('vendor/lsp-servers ready: ' + Object.entries(PKGS).map(([n, v]) => `${n}@${v}`).join(', '));
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({ name: 'akron-code-bundled-lsp', private: true, version: '1.0.0' }, null, 2) + '\n');
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const specs = Object.entries(PKGS).map(([n, v]) => `${n}@${v}`);
  console.log('Installing bundled language servers: ' + specs.join(' '));
  execFileSync(npmBin, ['install', '--no-audit', '--no-fund', '--omit=dev', '--ignore-scripts', '--prefix', OUT, ...specs], { cwd: OUT, stdio: 'inherit', shell: process.platform === 'win32' });
  problems = check();
  if (problems.length) { console.error('Bundled language servers incomplete:\n  ' + problems.join('\n  ')); process.exit(1); }
  console.log('vendor/lsp-servers ready.');
}

if (require.main === module) main();
module.exports = { PKGS, BINS, OUT, check };
