#!/usr/bin/env node
'use strict';
// Fetch Akron's built-in IDE extensions (MIT-licensed themes and snippets from
// Open VSX) into resources/ide-extensions/<id>/, keeping only what Akron uses
// (package.json, contributed themes / snippets / language files, LICENSE,
// README). Re-run to update:  node scripts/vendor-ide-extensions.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');
const { importFromFolder } = require('../electron/ide-extensions.js');

const BUILTINS = [
  ['dracula-theme', 'theme-dracula'],
  ['zhuangtongfa', 'material-theme'],
  ['GitHub', 'github-vscode-theme'],
  ['enkia', 'tokyo-night'],
  ['dsznajder', 'es7-react-js-snippets'],
];
const OUT = path.join(__dirname, '..', 'resources', 'ide-extensions');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [ns, name] of BUILTINS) {
    const meta = await (await fetch(`https://open-vsx.org/api/${ns}/${name}`)).json();
    if (!/^MIT$/i.test(String(meta.license || ''))) { console.log(`skip ${ns}.${name}: license ${meta.license}`); continue; }
    const buf = Buffer.from(await (await fetch(meta.files.download)).arrayBuffer());
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-vendor-'));
    for (const e of new AdmZip(buf).getEntries()) {
      if (e.isDirectory || !e.entryName.startsWith('extension/')) continue;
      const to = path.join(tmp, e.entryName.slice(10));
      if (!to.startsWith(tmp + path.sep)) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, e.getData());
    }
    const r = importFromFolder(tmp, 'builtin', { targetDir: OUT });
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`${r.id} ${meta.version} ${JSON.stringify(r.summary)}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
