'use strict';
require('./helpers/seal-home');
// Hunt 42, bug 1: browser_open / browser_navigate turned any absolute or ~ path into a file:// page that the agent
// then read with browser_read / browser_js, past the read-path rules (only the key store was refused). Agent-opened
// local files must now pass the Read tool's checks and lie inside the project folder (or Akron's artifact/preview
// folders, or a file the user opened); once the agent drives the pane, every file: load in the web view sessions
// goes through the same check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const browser = require('../electron/browser');
const ws = require('../electron/window-security');
const buildExec = require('../electron/tools/browser-executors');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hunt42-files-')));
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
const project = path.join(tmp, 'project');
const outside = path.join(tmp, 'outside');
fs.mkdirSync(path.join(project, 'site'), { recursive: true });
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(project, 'index.html'), '<h1>ok</h1>');
fs.writeFileSync(path.join(project, 'site', 'index.html'), '<h1>site</h1>');
fs.writeFileSync(path.join(outside, 'tax.html'), '<p>secret</p>');
fs.writeFileSync(path.join(outside, 'other.html'), '<p>other</p>');
const homeFile = path.join(os.homedir(), 'Documents', 'tax.html');
fs.mkdirSync(path.dirname(homeFile), { recursive: true });
fs.writeFileSync(homeFile, '<p>home secret</p>');

// Fake web view session: captures the file: protocol handler window-security installs.
function guardedHandler() {
  let handler = null;
  const ses = { protocol: { handle: (scheme, fn) => { if (scheme === 'file') handler = fn; } } };
  const net = { fetch: async (url) => new Response('fetched ' + url, { status: 200 }) };
  const sandbox = { isProtectedCredentialPath: () => false };
  assert.equal(ws.guardSessionFileLoads(ses, net, sandbox), true);
  return (p) => handler({ url: pathToFileURL(p).href });
}

test('before the agent drives the pane, file loads are unchanged for the user (credential check only)', async () => {
  assert.equal(browser._agentFiles.engaged, false);
  assert.equal(browser.fileLoadPolicy(path.join(outside, 'tax.html')), null);
  const load = guardedHandler();
  assert.equal((await load(path.join(outside, 'tax.html'))).status, 200);
});

test('agent file addresses outside the project are refused: absolute, file://, ~ and directory forms', () => {
  for (const u of [path.join(outside, 'tax.html'), pathToFileURL(path.join(outside, 'tax.html')).href, '~/Documents/tax.html', outside]) {
    const r = browser.resolveAgentUrl(u, project);
    assert.equal(r.ok, false, u);
    assert.match(r.error, /outside the project folder/);
    assert.match(r.error, /read_file/);
  }
});

test('agent file addresses inside the project open (file, folder -> index.html, relative)', () => {
  const a = browser.resolveAgentUrl(path.join(project, 'index.html'), project);
  assert.equal(a.ok, true);
  assert.equal(a.url, pathToFileURL(path.join(project, 'index.html')).href);
  const b = browser.resolveAgentUrl(path.join(project, 'site'), project);
  assert.equal(b.url, pathToFileURL(path.join(project, 'site', 'index.html')).href);
  const c = browser.resolveAgentUrl('site/index.html', project);
  assert.equal(c.ok, true);
  assert.equal(browser.resolveAgentUrl('https://example.com/a', project).url, 'https://example.com/a');
  assert.equal(browser.resolveAgentUrl('example.com', project).url, 'https://example.com');
});

test('a link inside the project that leads outside is refused, and / is never a project folder', () => {
  const link = path.join(project, 'leak.html');
  try { fs.symlinkSync(path.join(outside, 'tax.html'), link); } catch (_) { return; }
  assert.equal(browser.resolveAgentUrl(link, project).ok, false);
  assert.equal(browser.resolveAgentUrl(path.join(outside, 'tax.html'), path.parse(outside).root).ok, false);
});

test('the Read tool checks apply too: the credential store and Read deny rules', () => {
  const home = process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'secrets.json'), '{}');
  const r = browser.resolveAgentUrl(path.join(home, 'secrets.json'), home);
  assert.equal(r.ok, false);
  assert.match(r.error, /credential store/);

  const proj2 = path.join(tmp, 'project2');
  fs.mkdirSync(proj2, { recursive: true });
  fs.writeFileSync(path.join(proj2, 'private.html'), 'x');
  fs.writeFileSync(path.join(proj2, 'public.html'), 'x');
  const settings = path.join(os.homedir(), '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const before = fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : null;
  fs.writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read(**/private.html)'] } }));
  try {
    const d = browser.resolveAgentUrl(path.join(proj2, 'private.html'), proj2);
    assert.equal(d.ok, false);
    assert.match(d.error, /Denied by rule/);
    assert.equal(browser.resolveAgentUrl(path.join(proj2, 'public.html'), proj2).ok, true);
  } finally {
    if (before == null) fs.rmSync(settings, { force: true }); else fs.writeFileSync(settings, before);
  }
});

test('browser_open / browser_navigate / chrome_navigate / browser_tabs new refuse an outside file; a model cwd cannot widen it', async () => {
  const ex = buildExec({ truncate: (s) => s });
  const ctx = { workspaceCwd: project };
  const bad = path.join(outside, 'tax.html');
  for (const out of [
    await ex.browser_open({ url: bad }, ctx),
    await ex.browser_navigate({ url: '~/Documents/tax.html' }, ctx),
    await ex.browser_open({ url: bad, cwd: outside }, ctx), // the model's own cwd does not count
    await ex.browser_open({ url: bad, cwd: outside }, { workspaceCwd: undefined }), // nor in a run with no project
    await ex.chrome_navigate({ url: pathToFileURL(bad).href }, ctx),
    await ex.browser_tabs({ action: 'new', url: bad }, ctx),
  ]) {
    assert.match(String(out), /Browser error: .*was not opened: it is outside the project folder/);
  }
  // Inside the project the check passes (and then fails only because no pane exists in a test).
  assert.doesNotMatch(String(await ex.browser_open({ url: path.join(project, 'index.html') }, ctx)), /outside the project/);
});

test('once the agent drives the pane, file: loads (frames, images, navigations) outside the project are refused', async () => {
  browser.noteAgentWorkspace(project);
  assert.equal(browser._agentFiles.engaged, true);
  const load = guardedHandler();
  const refused = await load(path.join(outside, 'tax.html'));
  assert.equal(refused.status, 403);
  assert.match(await refused.text(), /outside the project folder/);
  assert.equal((await load(path.join(project, 'index.html'))).status, 200);
  // A policy that throws refuses.
  ws.setFileLoadPolicy(() => { throw new Error('boom'); });
  try { assert.equal((await load(path.join(project, 'index.html'))).status, 403); } finally { ws.setFileLoadPolicy(browser.fileLoadPolicy); }
});

test('a file the user opens in the pane (omnibox) stays usable with its own folder, nothing wider', async () => {
  const load = guardedHandler();
  assert.equal((await load(path.join(outside, 'other.html'))).status, 403);
  browser.normalizeUrl(path.join(outside, 'tax.html')); // what the omnibox resolves
  assert.equal((await load(path.join(outside, 'tax.html'))).status, 200);
  assert.equal((await load(path.join(outside, 'other.html'))).status, 200, 'its folder (css, images, sibling pages)');
  assert.equal((await load(homeFile)).status, 403, 'not the rest of the disk');
});
