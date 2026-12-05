#!/usr/bin/env node
// Generates website/public/open-source.html: the open-source credits page for
// the Akron Code desktop app and the akroncode.dev website.
//
//   node website/tools/gen-oss.mjs        (from anywhere; paths resolve from this file)
//
// Node 22, no dependencies, no network. Reads only local files:
//   - <repo>/package.json + <repo>/node_modules/<pkg>/package.json       (desktop app)
//   - <repo>/resources/ide-extensions/*/package.json                     (bundled editor themes)
//   - <repo>/website/app/package.json + website/app/node_modules/...     (website server)
//   - <repo>/website/public/privacy.html                                 (<head>, header, footer)
// Re-runnable: the output differs between runs only in the "Generated on" date.
//
// Head, header and footer are copied from privacy.html at generation time, so
// edits there flow into this page on the next run.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE = path.resolve(HERE, '..');
const REPO = path.resolve(WEBSITE, '..');
const PUBLIC = path.join(WEBSITE, 'public');
const OUT = path.join(PUBLIC, 'open-source.html');
const TEMPLATE = path.join(PUBLIC, 'privacy.html');
const SITE = 'https://akroncode.dev';
const PAGE_PATH = '/open-source.html';
const PAGE_TITLE = 'Open-source software — Akron Code';
const PAGE_DESC = 'The open-source software Akron Code and akroncode.dev are built on, with versions, licences and links to each project.';

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** SPDX license string from `license` (string | {type}) or legacy `licenses` array. */
export function licenseOf(pkg) {
  if (!pkg) return '';
  const one = (l) => (typeof l === 'string' ? l : (l && typeof l === 'object' ? (l.type || l.name || '') : '')).trim();
  if (pkg.license) return one(pkg.license);
  if (Array.isArray(pkg.licenses)) {
    const ids = pkg.licenses.map(one).filter(Boolean);
    if (ids.length === 1) return ids[0];
    if (ids.length > 1) return '(' + ids.join(' OR ') + ')';
  } else if (pkg.licenses) {
    return one(pkg.licenses);
  }
  return '';
}

/** A plain SPDX id (no spaces, operators or parentheses) gets a link; expressions stay text. */
const isPlainSpdx = (id) => /^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(id) && !/^(UNLICENSED|UNKNOWN|NONE)$/i.test(id);

function licenseHtml(id) {
  if (!id) return '<span class="muted">not stated</span>';
  if (isPlainSpdx(id)) return `<a href="https://spdx.org/licenses/${esc(id)}.html" rel="noopener">${esc(id)}</a>`;
  return esc(id);
}

/**
 * Turn a package.json `repository` (string or {url, directory}) into a browsable https URL.
 *   git+https://github.com/x/y.git   -> https://github.com/x/y
 *   github:x/y, x/y                  -> https://github.com/x/y
 *   gitlab:x/y / bitbucket:x/y       -> https://gitlab.com/x/y / https://bitbucket.org/x/y
 *   git://, git+ssh://git@, git@h:x  -> https://
 *   trailing .git, #fragment, /      -> stripped
 *   {directory: "packages/foo"}      -> https://github.com/x/y/tree/HEAD/packages/foo
 *     (HEAD resolves to the repository's default branch, whatever it is called)
 */
export function normalizeRepo(repo) {
  let url = typeof repo === 'string' ? repo : (repo && typeof repo === 'object' ? repo.url : '');
  const dir = repo && typeof repo === 'object' && typeof repo.directory === 'string' ? repo.directory : '';
  url = String(url || '').trim();
  if (!url) return '';
  const short = /^(github|gitlab|bitbucket|gist):(.+)$/i.exec(url);
  if (short) {
    const host = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org', gist: 'gist.github.com' }[short[1].toLowerCase()];
    url = `https://${host}/${short[2]}`;
  } else if (/^[\w.-]+\/[\w.-]+$/.test(url)) {
    url = `https://github.com/${url}`;
  }
  url = url.replace(/^git\+/i, '');
  url = url.replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/i, 'https://$1/'); // git@github.com:x/y, ssh://git@host/x
  url = url.replace(/^(?:git|ssh):\/\//i, 'https://');
  url = url.replace(/^http:\/\/((?:www\.)?(?:github\.com|gitlab\.com|bitbucket\.org))/i, 'https://$1');
  url = url.replace(/#.*$/, '').replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(url)) return '';
  if (dir && /^https:\/\/github\.com\/[^/]+\/[^/]+$/i.test(url)) {
    url += '/tree/HEAD/' + dir.replace(/^\.?\/+|\/+$/g, '');
  }
  return url;
}

function homepageOf(pkg) {
  const h = pkg && typeof pkg.homepage === 'string' ? pkg.homepage.trim() : '';
  return /^https?:\/\//i.test(h) ? h.replace(/#readme$/i, '') : '';
}

const linkText = (url) => url.replace(/^https?:\/\//i, '').replace(/^www\./i, '');

function linkHtml(url) {
  if (!url) return '<span class="muted">—</span>';
  return `<a href="${esc(url)}" rel="noopener">${esc(linkText(url))}</a>`;
}

/** One row per direct dependency, sorted by name. Missing packages are listed, not fatal. */
function collect(deps, nodeModules) {
  return Object.keys(deps).sort((a, b) => a.localeCompare(b, 'en')).map((name) => {
    const pkg = readJson(path.join(nodeModules, ...name.split('/'), 'package.json'));
    if (!pkg) return { name, version: deps[name], installed: false, license: '', url: '' };
    return {
      name,
      version: pkg.version || deps[name],
      installed: true,
      license: licenseOf(pkg),
      url: normalizeRepo(pkg.repository) || homepageOf(pkg),
    };
  });
}

function depTable(rows, caption) {
  const body = rows.map((r) => r.installed
    ? `      <tr><td>${esc(r.name)}</td><td>${esc(r.version)}</td><td>${licenseHtml(r.license)}</td><td>${linkHtml(r.url)}</td></tr>`
    : `      <tr><td>${esc(r.name)}</td><td>${esc(r.version)}</td><td colspan="2"><span class="muted">not installed</span></td></tr>`,
  ).join('\n');
  return `  <div class="tbl"><table class="oss">
    <caption class="sr-only">${esc(caption)}</caption>
    <thead><tr><th scope="col">Name</th><th scope="col">Version</th><th scope="col">License</th><th scope="col">Repository</th></tr></thead>
    <tbody>
${body}
    </tbody>
  </table></div>`;
}

// ---------------------------------------------------------------- desktop app

const rootPkg = readJson(path.join(REPO, 'package.json')) || {};
const deps = { ...(rootPkg.dependencies || {}) };
const devDeps = rootPkg.devDependencies || {};

// Which devDependencies actually ship in the packaged app (electron-builder config
// in package.json → "build"):
//   - electron-builder puts production `dependencies` into app.asar, so every
//     dependency is listed.
//   - `electron` is the application runtime itself (Chromium + Node.js); the
//     builder packages its binary, so it always ships.
//   - `build.files` includes "dist/**/*", the Vite bundle of src/. Any
//     devDependency that src/ imports (react, react-dom, monaco-editor, marked,
//     dompurify, highlight.js, mermaid, ...) is compiled into dist/ and ships.
//     This is detected by scanning src/ for import/require specifiers, so it
//     stays right as imports change.
//   - Build tooling never reaches the app: vite and @vitejs/plugin-react produce
//     dist/, electron-builder packages, @electron/fuses runs from
//     scripts/harden-fuses.js (afterPack; scripts/ is not in build.files).
//   - extraResources (vendor/runtimes, resources/*) are not npm packages; the
//     editor themes in resources/ide-extensions get their own table below and
//     the vendor CLIs in vendor/runtimes are described in prose.
function importedFromSrc(names) {
  const found = new Set();
  const want = new Set(names);
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!/\.(?:[cm]?jsx?|tsx?|css)$/.test(e.name)) continue;
      const text = fs.readFileSync(p, 'utf8');
      const re = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+|@import\s+(?:url\()?)['"]([^'"\s]+)['"]/g;
      let m;
      while ((m = re.exec(text))) {
        const spec = m[1];
        if (spec.startsWith('.') || spec.startsWith('/')) continue;
        const parts = spec.replace(/^~/, '').split('/');
        const pkg = spec.replace(/^~/, '').startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
        if (want.has(pkg)) found.add(pkg);
      }
    }
  };
  walk(path.join(REPO, 'src'));
  return found;
}
const shippedDev = importedFromSrc(Object.keys(devDeps));
if (devDeps.electron) shippedDev.add('electron');
for (const name of shippedDev) if (!(name in deps)) deps[name] = devDeps[name];
const desktopRows = collect(deps, path.join(REPO, 'node_modules'));

// Editor themes and snippets shipped via extraResources (resources/ide-extensions).
const extDir = path.join(REPO, 'resources', 'ide-extensions');
let themeRows = [];
try {
  themeRows = fs.readdirSync(extDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const dir = path.join(extDir, e.name);
      const pkg = readJson(path.join(dir, 'package.json')) || readJson(path.join(dir, 'extension', 'package.json'));
      if (!pkg) return null;
      return {
        name: pkg.displayName || pkg.name || e.name,
        version: pkg.version || '',
        installed: true,
        license: licenseOf(pkg),
        url: normalizeRepo(pkg.repository) || homepageOf(pkg),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));
} catch { /* no bundled themes */ }

// ---------------------------------------------------------------- website

const appPkg = readJson(path.join(WEBSITE, 'app', 'package.json')) || {};
const websiteRows = collect(appPkg.dependencies || {}, path.join(WEBSITE, 'app', 'node_modules'));

// ---------------------------------------------------------------- hand-maintained
//
// Components that are not direct npm dependencies. Each entry was checked in
// the repository (evidence path in `evidence`, not rendered). Keep `use`
// accurate: say "bundled" only for what ships, "on demand" for what Akron
// downloads when you ask, "detected" for what you install yourself.
// `links` may hold several {label, url}. `license` is an SPDX id or plain text;
// `licenseUrl` overrides the SPDX link (or links plain text).

const OTHER = [
  {
    name: 'Chromium',
    use: 'The browser engine inside Electron that renders the Akron Code window. Ships with the desktop app; its full notices file (LICENSES.chromium.html) ships next to the app binary.',
    license: 'BSD-3-Clause and others',
    licenseUrl: 'https://chromium.googlesource.com/chromium/src/+/HEAD/LICENSE',
    links: [{ url: 'https://www.chromium.org/' }],
    evidence: 'node_modules/electron/dist/LICENSES.chromium.html',
  },
  {
    name: 'Node.js',
    use: 'Embedded in Electron as the desktop app\'s runtime, and the runtime of the akroncode.dev server (Node.js 22).',
    license: 'MIT',
    licenseUrl: 'https://github.com/nodejs/node/blob/main/LICENSE',
    links: [{ url: 'https://nodejs.org/' }],
    evidence: 'package.json (electron); website/deploy/provision.sh; website/app/package.json engines',
  },
  {
    name: 'ripgrep',
    use: 'The rg binary used for fast project search in the editor. Bundled through @vscode/ripgrep (listed above).',
    license: 'MIT OR Unlicense',
    links: [{ url: 'https://github.com/BurntSushi/ripgrep' }],
    evidence: 'electron/ide/search.js; package.json build.asarUnpack',
  },
  {
    name: 'FFmpeg (ffmpeg, ffprobe)',
    use: 'Command-line tools for media conversion and inspection in media generation. Prebuilt per-platform binaries are bundled through @ffmpeg-installer/ffmpeg and @ffprobe-installer/ffprobe (listed above).',
    license: 'LGPL-2.1-or-later or GPL, depending on the build',
    licenseUrl: 'https://ffmpeg.org/legal.html',
    links: [{ url: 'https://ffmpeg.org/' }],
    evidence: 'electron/media-gen.js; package.json build.asarUnpack',
  },
  {
    name: 'Transformers.js and ONNX Runtime Web',
    use: 'Run speech-to-text locally in the Akron Browser Bot extension (offscreen/transformers.min.js and offscreen/ort/). Bundled with the extension.',
    license: 'Apache-2.0 (Transformers.js); MIT (ONNX Runtime)',
    links: [{ label: 'Transformers.js', url: 'https://github.com/huggingface/transformers.js' }, { label: 'ONNX Runtime', url: 'https://github.com/microsoft/onnxruntime' }],
    evidence: 'resources/akron-browser-bot/offscreen/whisper-worker.js; resources/akron-browser-bot/LICENSE §3',
  },
  {
    name: 'Whisper tiny.en speech model',
    use: 'The speech model used by the Browser Bot\'s voice input (Xenova/whisper-tiny.en, an ONNX conversion of OpenAI Whisper). Not bundled: downloaded from Hugging Face the first time you use voice input, then cached by the browser.',
    license: 'See the model card',
    licenseUrl: 'https://huggingface.co/Xenova/whisper-tiny.en',
    links: [{ url: 'https://huggingface.co/Xenova/whisper-tiny.en' }],
    evidence: 'resources/akron-browser-bot/offscreen/whisper-worker.js',
  },
  {
    name: 'vscode-js-debug',
    use: 'Microsoft\'s JavaScript / TypeScript debug adapter. Not bundled: downloaded from its GitHub Releases, and checked against the published SHA-256, only when you click Install in Run & Debug.',
    license: 'MIT',
    links: [{ url: 'https://github.com/microsoft/vscode-js-debug' }],
    evidence: 'electron/ide/dap-install.js',
  },
  {
    name: 'Debug adapters you install yourself',
    use: 'debugpy (Python), Delve (Go), CodeLLDB (Rust / C / C++) and Microsoft java-debug with Eclipse JDT LS (Java). Akron detects them on your system and drives them over the Debug Adapter Protocol; it does not bundle or install them.',
    license: 'Each project\'s own licence',
    links: [
      { label: 'debugpy', url: 'https://github.com/microsoft/debugpy' },
      { label: 'Delve', url: 'https://github.com/go-delve/delve' },
      { label: 'CodeLLDB', url: 'https://github.com/vadimcn/codelldb' },
      { label: 'java-debug', url: 'https://github.com/microsoft/java-debug' },
    ],
    evidence: 'electron/ide/dap-adapters.js',
  },
  {
    name: 'Language servers',
    use: 'Code intelligence in the editor (for example typescript-language-server, Pyright, gopls, rust-analyzer, clangd). Not bundled: Akron uses a server already on your system, or installs one with its usual package manager (npm, pip, go, gem, dotnet, Homebrew or rustup) when you click Install.',
    license: 'Each project\'s own licence',
    links: [],
    evidence: 'electron/ide/lsp-registry.js; electron/dep-manager.js',
  },
  {
    name: 'Framelink MCP for Figma (figma-developer-mcp)',
    use: 'The Figma connector. Not bundled: run on demand with npx when you connect Figma with your own access token.',
    license: 'MIT',
    links: [{ url: 'https://github.com/GLips/Figma-Context-MCP' }],
    evidence: 'electron/connector-catalog.js (figma-token)',
  },
  {
    name: 'Caddy',
    use: 'Web server in front of akroncode.dev: HTTPS, compression and reverse proxy to the site\'s Node.js server.',
    license: 'Apache-2.0',
    links: [{ url: 'https://caddyserver.com/' }],
    evidence: 'website/deploy/Caddyfile; website/deploy/provision.sh',
  },
  {
    name: 'Let\'s Encrypt',
    use: 'Not software we run: the free certificate authority (operated by ISRG) that issues akroncode.dev\'s HTTPS certificates, which Caddy obtains and renews automatically.',
    license: 'Service, under the Subscriber Agreement',
    licenseUrl: 'https://letsencrypt.org/repository/',
    links: [{ url: 'https://letsencrypt.org/' }],
    evidence: 'website/deploy/Caddyfile',
  },
  {
    name: 'PostgreSQL',
    use: 'The akroncode.dev database (accounts, billing, email records).',
    license: 'PostgreSQL',
    links: [{ url: 'https://www.postgresql.org/' }],
    evidence: 'website/deploy/provision.sh; website/app/lib/db.js',
  },
  {
    name: 'Postfix',
    use: 'Mail server for akroncode.dev: sends account email and receives mail for the site\'s addresses.',
    license: 'IPL-1.0 OR EPL-2.0',
    links: [{ url: 'https://www.postfix.org/' }],
    evidence: 'website/app/mail/README.md; website/app/lib/mailer.js',
  },
  {
    name: 'psycopg2',
    use: 'PostgreSQL driver used by the small script that stores incoming mail for the akroncode.dev inbox.',
    license: 'LGPL-3.0-or-later',
    links: [{ url: 'https://www.psycopg.org/' }],
    evidence: 'website/app/mail/store-mail.py',
  },
  {
    name: 'Inter and JetBrains Mono',
    use: 'The typefaces of akroncode.dev, served by Google Fonts.',
    license: 'OFL-1.1',
    links: [{ label: 'Inter', url: 'https://github.com/rsms/inter' }, { label: 'JetBrains Mono', url: 'https://github.com/JetBrains/JetBrainsMono' }],
    evidence: 'website/public/*.html <head>; website/app/views/layout.js',
  },
];

function otherTable() {
  const rows = OTHER.map((o) => {
    const lic = o.licenseUrl
      ? `<a href="${esc(o.licenseUrl)}" rel="noopener">${esc(o.license)}</a>`
      : licenseHtml(o.license);
    const links = o.links.length
      ? o.links.map((l) => (l.label ? `${esc(l.label)}: ` : '') + linkHtml(l.url)).join('<br>')
      : '<span class="muted">—</span>';
    return `      <tr><td>${esc(o.name)}</td><td>${esc(o.use)}</td><td>${lic}</td><td>${links}</td></tr>`;
  }).join('\n');
  return `  <div class="tbl"><table class="oss oss-other">
    <caption class="sr-only">Other open-source components and services</caption>
    <thead><tr><th scope="col">Component</th><th scope="col">How Akron uses it</th><th scope="col">License</th><th scope="col">Project</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table></div>`;
}

// ---------------------------------------------------------------- page shell

const tpl = fs.readFileSync(TEMPLATE, 'utf8');
function slice(text, start, end, what) {
  const a = text.indexOf(start);
  const b = a < 0 ? -1 : text.indexOf(end, a);
  if (a < 0 || b < 0) throw new Error(`gen-oss: could not find ${what} in privacy.html`);
  return text.slice(a, b + end.length);
}
const tplHead = slice(tpl, '<!doctype html>', '</head>', '<head>');
const tplHeader = slice(tpl, '<header class="site-header">', '</header>', 'the site header');
const tplFooter = slice(tpl, '<footer class="site-footer">', '</footer>', 'the site footer');
const tplSkip = tpl.includes('<a class="skip-link" href="#main">') ? '<a class="skip-link" href="#main">Skip to content</a>\n' : '';

const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const tTitle = decode((/<title>([^<]*)<\/title>/.exec(tplHead) || [])[1] || '');
const tDesc = decode((/<meta name="description" content="([^"]*)">/.exec(tplHead) || [])[1] || '');
const tUrl = (/<link rel="canonical" href="([^"]*)">/.exec(tplHead) || [])[1] || '';
if (!tTitle || !tDesc || !tUrl) throw new Error('gen-oss: privacy.html <head> is missing title, description or canonical');
const head = tplHead
  .split(esc(tTitle)).join(esc(PAGE_TITLE))
  .split(tTitle).join(esc(PAGE_TITLE))
  .split(esc(tDesc)).join(esc(PAGE_DESC))
  .split(tDesc).join(esc(PAGE_DESC))
  .split(tUrl).join(SITE + PAGE_PATH);
if (head.includes('privacy.html') || head.includes(tTitle)) throw new Error('gen-oss: privacy-specific text left in <head>');

// Header: no nav item is "current" on this page.
const header = tplHeader.replace(/ aria-current="page"/g, '');

// ---------------------------------------------------------------- body

const generated = new Date().toISOString().slice(0, 10);
const count = (rows) => rows.length + (rows.length === 1 ? ' package' : ' packages');

const main = `<main id="main">
<section class="doc-hero">
  <div class="container">
    <p class="label">Legal</p>
    <h1>Open-source software</h1>
    <p class="meta">Credits and licences for Akron Code and akroncode.dev</p>
  </div>
</section>
<div class="container">
<div class="prose">
  <p>Akron Code and akroncode.dev are built on open-source software. We are grateful to everyone who maintains it. This page lists the packages each product depends on directly, with the version we use, its licence and where to find its source, followed by other components and services we rely on. Each component is licensed under its own terms; Akron's licences do not change them.</p>
  <p class="small muted">The tables list <b>direct dependencies only</b>. Each of these packages has its own dependencies, which are covered by their own licences and are included in the package's source.</p>

  <h2 id="desktop">Akron Code desktop app</h2>
  <p>The npm packages the desktop app depends on directly (${count(desktopRows)}), including the Electron runtime and the libraries compiled into its interface.</p>
${depTable(desktopRows, 'Direct dependencies of the Akron Code desktop app')}
${themeRows.length ? `
  <h3 id="themes">Bundled editor themes and snippets</h3>
  <p>Third-party colour themes and snippets that ship with the editor.</p>
${depTable(themeRows, 'Editor themes and snippets bundled with the desktop app')}
` : ''}
  <h2 id="website">akroncode.dev website</h2>
  <p>The npm packages the akroncode.dev server (accounts, billing and this site) depends on directly (${count(websiteRows)}).</p>
${depTable(websiteRows, 'Direct dependencies of the akroncode.dev server')}

  <h2 id="other">Other components</h2>
  <p>Software and services that are not npm dependencies: runtimes inside the app, tools Akron downloads only when you ask, and what runs the website.</p>
${otherTable()}

  <h2 id="cli">Third-party AI command-line tools</h2>
  <p>Akron Code works with AI coding agents made by other companies: Claude Code (Anthropic), Codex CLI (OpenAI), Gemini CLI and Antigravity CLI (Google), Grok CLI (xAI), Kimi Code CLI (Moonshot AI), GitHub Copilot CLI (GitHub) and Cursor Agent CLI (Cursor). These are their vendors' own software. They are licensed under each vendor's terms, which are not always open-source licences, and Akron's licence does not cover them.</p>
  <p>So that a fresh install works without a separate setup step, the desktop app includes the vendors' official release packages of these tools, except Cursor Agent. They are fetched from each vendor's official distribution channel (the npm registry, the vendor's own download servers or GitHub Releases) and checked against the checksum the vendor publishes where there is one. Akron adds only small launcher files where needed and does not change the vendors' code. The app then keeps them up to date from the same channels. Cursor Agent is not included because of its size: it is downloaded from Cursor's official download servers the first time you sign in to Cursor or choose a Cursor model. If the app has no copy of a tool, it uses one installed on your system.</p>
  <p>In every case you sign in with your own account through the vendor's own sign-in, your use is governed by that vendor's terms and privacy policy, and Akron never reads or transmits your sign-in tokens. See our <a href="/terms.html">Terms</a> and <a href="/privacy.html">Privacy Policy</a>.</p>

  <h2 id="corrections">Corrections</h2>
  <p>If you maintain one of these projects and something here is wrong or missing, email <a href="mailto:hello@akroncode.dev">hello@akroncode.dev</a> and we will fix it.</p>

  <p class="small muted">Generated on ${generated} by website/tools/gen-oss.mjs.</p>
</div>
</div>
</main>`;

const html = `${head}
<body>
${tplSkip}${header}
${main}
${tplFooter}
</body>
</html>
`;

fs.writeFileSync(OUT, html);
console.log(`gen-oss: wrote ${path.relative(REPO, OUT)} (desktop ${desktopRows.length} packages, ${desktopRows.filter((r) => !r.installed).length} not installed; themes ${themeRows.length}; website ${websiteRows.length} packages, ${websiteRows.filter((r) => !r.installed).length} not installed; other ${OTHER.length})`);
