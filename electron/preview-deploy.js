'use strict';
// Plan item 42: one-click preview deploy (as in Codex Sites and Devin Apps). The current web project
// goes to a preview URL through the official Netlify CLI (or the Vercel CLI when asked), run with the
// Node that ships inside Akron, and the link comes back to the chat. The CLIs use the person's own
// account: when they are not signed in, Akron says so and how to sign in once; it never handles a
// token itself.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PROVIDERS = {
  netlify: { pkg: process.env.AKRON_NETLIFY_CLI || 'netlify-cli', login: 'npx netlify-cli login', link: 'npx netlify-cli link' },
  vercel: { pkg: process.env.AKRON_VERCEL_CLI || 'vercel', login: 'npx vercel login', link: '' },
};
const OUT_DIRS = ['dist', 'build', 'out', 'public', '_site', 'www'];

/** The folder to publish: the one named, a build output with an index.html, or the project root. */
const { isInsideOrSame } = require('./safe-path');

function pickDir(cwd, dir) {
  if (dir) {
    const d = path.resolve(cwd, String(dir));
    // Hunt 58: a bare startsWith(cwd) let a sibling folder (/proj-evil next to /proj) through. The check is now by
    // path segment, and again through symlinks, so a link inside the project cannot point the deploy outside it.
    const real = (p) => { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } };
    if (!isInsideOrSame(cwd, d) || !isInsideOrSame(real(cwd), real(d))) return { error: 'The folder must be inside the project.' };
    if (!fs.existsSync(path.join(d, 'index.html'))) return { error: `${path.relative(cwd, d) || '.'} has no index.html to publish.` };
    // The project root named as "." is published through the same copy as the default (no .git, no node_modules).
    if (real(d) === real(cwd)) return { dir: d, stage: true };
    return { dir: d };
  }
  for (const name of OUT_DIRS) {
    const d = path.join(cwd, name);
    if (fs.existsSync(path.join(d, 'index.html'))) return { dir: d };
  }
  // The project root itself: published through a copy without hidden folders (.git, .autobot with
  // Akron's notes) or node_modules (3 Dec 16:37: the agent noticed .autobot/MINDMAP.md would go up).
  if (fs.existsSync(path.join(cwd, 'index.html'))) return { dir: cwd, stage: true };
  return { error: 'No index.html found in the project or in dist, build, out or public. Build the site first (npm run build), or name the folder to publish.' };
}

/** A copy of the site without hidden files or folders and without node_modules. */
const SKIP = (name) => name.startsWith('.') || name === 'node_modules';
function stageSite(dir) {
  const os = require('os');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-preview-'));
  for (const name of fs.readdirSync(dir)) {
    if (SKIP(name)) continue;
    fs.cpSync(path.join(dir, name), path.join(out, name), { recursive: true, filter: (src) => !SKIP(path.basename(src)) });
  }
  return out;
}

function npxCommand() {
  let node = '';
  try { node = require('./paths').resolveNodeBinary() || ''; } catch (_) {}
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  if (node && path.isAbsolute(node)) {
    const p = path.join(path.dirname(node), npx);
    if (fs.existsSync(p)) return p;
  }
  return npx;
}

/** Runs a command with a time limit; resolves { code, stdout, stderr }. */
function runCli(cmd, args, { cwd, timeoutMs = 600000, signal } = {}) {
  return new Promise((resolve) => {
    let out = ''; let err = ''; let done = false;
    const env = { ...process.env, CI: '1', NETLIFY_TELEMETRY_DISABLED: '1' };
    let sp = { cmd, args, verbatim: false };
    try { const dm = require('./dep-manager'); sp = dm.buildSpawn(cmd, args, { env, resolveNpmCli: () => dm.findNpmCli(env) }); } catch (_) {}
    let child;
    try { child = spawn(sp.cmd, sp.args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: sp.verbatim }); } catch (e) { err += String(e && e.message); return resolve({ code: 127, stdout: out, stderr: err }); }
    const finish = (code) => { if (done) return; done = true; clearTimeout(t); resolve({ code, stdout: out, stderr: err }); };
    const t = setTimeout(() => { try { child.kill('SIGTERM'); } catch (_) {} finish(124); }, timeoutMs);
    if (signal) signal.addEventListener('abort', () => { try { child.kill('SIGTERM'); } catch (_) {} finish(130); }, { once: true });
    child.stdout.on('data', (d) => { out += d; if (out.length > 2e6) out = out.slice(-1e6); });
    child.stderr.on('data', (d) => { err += d; if (err.length > 2e6) err = err.slice(-1e6); });
    child.on('error', (e) => { err += String(e && e.message); finish(127); });
    child.on('close', (code) => finish(code));
  });
}

const NOT_SIGNED_IN_RE = /not logged in|must be logged in|no existing credentials|please (?:log ?in|login|sign in)|unauthori[sz]ed|authentication required|access token/i;
const NOT_LINKED_RE = /no (?:site|project) id|not linked|link (?:this|a) (?:folder|site|project)|netlify link|no project found/i;

/** Reads the preview URL from the CLI's output. */
function previewUrl(provider, stdout) {
  const text = String(stdout || '');
  if (provider === 'netlify') {
    try { const j = JSON.parse(text.slice(text.indexOf('{'))); if (j && (j.deploy_url || j.url)) return String(j.deploy_url || j.url); } catch (_) {}
    const m = text.match(/https:\/\/[\w-]+--[\w-]+\.netlify\.app\S*/) || text.match(/https:\/\/[\w.-]+\.netlify\.app\S*/);
    return m ? m[0] : '';
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = [...lines].reverse().find((l) => /^https:\/\/[\w.-]+\.vercel\.app\b/.test(l));
  return hit || ((text.match(/https:\/\/[\w.-]+\.vercel\.app\S*/) || [])[0] || '');
}

async function previewDeploy(args = {}, { cwd, run = runCli, signal } = {}) {
  const provider = String(args.provider || 'netlify').toLowerCase() === 'vercel' ? 'vercel' : 'netlify';
  const P = PROVIDERS[provider];
  const root = path.resolve(String(cwd || process.cwd()));
  const npx = npxCommand();
  if (args.build) {
    let pkg = null;
    try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (_) {}
    if (pkg && pkg.scripts && pkg.scripts.build) {
      const npm = path.join(path.dirname(npx), process.platform === 'win32' ? 'npm.cmd' : 'npm');
      const b = await run(fs.existsSync(npm) ? npm : 'npm', ['run', 'build'], { cwd: root, signal, timeoutMs: 600000 });
      if (b.code !== 0) return { ok: false, text: `The build failed (npm run build, exit ${b.code}):\n${String(b.stderr || b.stdout).slice(-1500)}` };
    }
  }
  const picked = pickDir(root, args.dir);
  if (picked.error) return { ok: false, text: picked.error };
  const rel = path.relative(root, picked.dir) || '.';
  const publishDir = picked.stage ? stageSite(picked.dir) : picked.dir;
  const cliArgs = provider === 'netlify'
    ? ['-y', P.pkg, 'deploy', '--dir', publishDir, '--json']
    : ['-y', P.pkg, 'deploy', publishDir, '--yes'];
  const r = await run(npx, cliArgs, { cwd: root, signal, timeoutMs: 600000 });
  if (picked.stage) { try { fs.rmSync(publishDir, { recursive: true, force: true }); } catch (_) {} }
  const all = `${r.stdout || ''}\n${r.stderr || ''}`;
  const url = r.code === 0 ? previewUrl(provider, r.stdout) : '';
  if (url) return { ok: true, url, provider, dir: rel, text: `Preview deployed with ${provider === 'netlify' ? 'Netlify' : 'Vercel'} from ${rel}: ${url}` };
  if (NOT_SIGNED_IN_RE.test(all)) return { ok: false, needsLogin: true, provider, text: `${provider === 'netlify' ? 'Netlify' : 'Vercel'} is not signed in on this computer. Sign in once in Akron's terminal with \`${P.login}\` (it opens your browser), then ask again.` };
  if (provider === 'netlify' && NOT_LINKED_RE.test(all)) return { ok: false, needsLink: true, provider, text: `This folder is not linked to a Netlify site yet. Link or create one once with \`${P.link}\` in Akron's terminal, then ask again.` };
  return { ok: false, provider, text: `The ${provider} deploy did not finish (exit ${r.code}):\n${all.trim().slice(-1500)}` };
}

const TOOL_DEF = {
  name: 'preview_deploy',
  description: 'Deploy the current web project to a shareable preview URL through the official Netlify CLI (default) or the Vercel CLI, with the user\'s own account, and return the link. Publishes the folder you name, or dist/build/out/public, or the project root when it has an index.html. Set build: true to run `npm run build` first. If the CLI is not signed in, it says how to sign in once; never ask for or type a token.',
  parameters: {
    type: 'object',
    properties: {
      provider: { type: 'string', enum: ['netlify', 'vercel'], description: 'Default netlify' },
      dir: { type: 'string', description: 'Folder to publish, relative to the project (optional)' },
      build: { type: 'boolean', description: 'Run npm run build first (when the project has a build script)' },
    },
  },
};

module.exports = { previewDeploy, pickDir, previewUrl, npxCommand, runCli, stageSite, TOOL_DEF, PROVIDERS };
