'use strict';
// A Git host on this computer, for the walk (tour-hosts.js): it speaks HTTPS as every host does (the certificate is made here
// and counts for nobody but the app under test), keeps real repositories, takes real pushes and fetches through Git's own
// server program, and answers the few questions of GitHub's interface that Akron asks. One account, alice, one token.
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

const TOKEN = 'made-up-token-of-alice';

/** openssl is a part of macOS and Linux, and of Git on Windows. */
function openssl() {
  const c = ['openssl']; if (process.platform === 'win32') { const git = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..'); c.push(path.join(git, 'usr', 'bin', 'openssl.exe'), path.join(git, 'mingw64', 'bin', 'openssl.exe')); }
  for (const p of c) { try { execFileSync(p, ['version'], { stdio: 'pipe' }); return p; } catch (_) { /* the next one */ } }
  throw new Error('no openssl on this computer');
}

async function madeUpGit() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-git-host-'))); const at = (...x) => path.join(dir, ...x);
  fs.writeFileSync(at('cert.cnf'), '[req]\nprompt = no\ndistinguished_name = dn\nx509_extensions = ext\n[dn]\nCN = localhost\n[ext]\nsubjectAltName = DNS:localhost,IP:127.0.0.1\nbasicConstraints = critical,CA:TRUE\n');
  execFileSync(openssl(), ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', at('cert.cnf'), '-keyout', at('key.pem'), '-out', at('cert.pem')], { stdio: 'pipe' });
  const run = (repo, args) => execFileSync('git', ['-c', 'user.name=Bob', '-c', 'user.email=bob@example.test', '-C', at(`${repo}.git`), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const repos = new Map(); const heard = [];
  const create = (name) => { const full = `alice/${name}`; fs.mkdirSync(at('alice'), { recursive: true }); execFileSync('git', ['init', '-q', '--bare', '-b', 'main', at(`${full}.git`)], { stdio: 'pipe' }); run(full, ['config', 'http.receivepack', 'true']); repos.set(full, { pulls: [], reviews: [], notes: [], issues: [{ number: 7, title: 'The six is too small', body: 'It should be seven.', labels: [{ name: 'bug' }], user: { login: 'bob' }, updated_at: new Date().toISOString() }], checks: [] }); return full; };
  let site = '';
  const about = (full) => ({ full_name: full, name: full.split('/')[1], private: true, default_branch: 'main', clone_url: `${site}/${full}.git`, html_url: `${site}/${full}`, description: '' });
  const pull = (full, p) => ({ number: p.number, title: p.title, body: p.body, draft: p.draft, state: p.state, html_url: `${site}/${full}/pull/${p.number}`, user: { login: 'alice' }, head: { ref: p.head, sha: run(full, ['rev-parse', `refs/heads/${p.head}`]), repo: about(full) }, base: { ref: p.base, repo: about(full) }, mergeable: true, comments: 0, review_comments: repos.get(full).notes.length, updated_at: new Date().toISOString() });
  function api(method, url, body) {
    const p = url.pathname.replace('/api/v3', ''); const q = url.searchParams;
    if (p === '/user') return [200, { login: 'alice', name: 'Alice', avatar_url: '' }];
    if (p === '/user/repos') { if (method === 'POST') return repos.has(`alice/${body.name}`) ? [422, { message: 'name already exists on this account' }] : [201, about(create(body.name))]; return [200, [...repos.keys()].map(about)]; }
    const m = /^\/repos\/(alice\/[\w.-]+)(\/.*)?$/.exec(p); const full = m && m[1]; const r = full && repos.get(full); const rest = (m && m[2]) || ''; if (!r) return [404, { message: 'Not Found' }];
    if (!rest) return [200, about(full)];
    if (rest === '/issues') return [200, r.issues];
    if (rest === '/pulls' && method === 'POST') {
      const n = r.pulls.length + 1; const one = { number: n, title: body.title, body: body.body, head: body.head, base: body.base, draft: Boolean(body.draft), state: 'open' }; run(full, ['update-ref', `refs/pull/${n}/head`, `refs/heads/${body.head}`]); r.pulls.push(one); return [201, pull(full, one)];
    }
    if (rest === '/pulls') { const h = String(q.get('head') || '').split(':')[1]; return [200, r.pulls.filter((x) => x.state === 'open' && (!h || x.head === h)).map((x) => pull(full, x))]; }
    const pr = /^\/(?:pulls|issues)\/(\d+)(\/.*)?$/.exec(rest); const one = pr && r.pulls.find((x) => x.number === Number(pr[1])); const what = (pr && pr[2]) || '';
    if (one) {
      if (!what) return [200, pull(full, one)];
      if (what === '/files') { const range = `${one.base}...${one.head}`; return [200, run(full, ['diff', '--name-status', range]).split('\n').filter(Boolean).map((l) => { const [s, f] = l.split('\t'); const [plus, minus] = run(full, ['diff', '--numstat', range, '--', f]).split('\t'); const patch = run(full, ['diff', range, '--', f]); return { filename: f, status: { A: 'added', D: 'removed' }[s] || 'modified', additions: Number(plus), deletions: Number(minus), patch: patch.slice(patch.indexOf('@@')) }; })]; }
      if (what === '/reviews') { if (method === 'POST') { r.reviews.push({ state: { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' }[body.event], body: body.body || '', user: { login: 'bob' }, submitted_at: new Date(Date.now() + 5000).toISOString() }); for (const c of body.comments || []) r.notes.push({ ...c, user: { login: 'bob' }, created_at: new Date(Date.now() + 5000).toISOString() }); return [200, { html_url: `${site}/${full}/pull/${one.number}#review` }]; } return [200, r.reviews]; }
      if (what === '/comments') { if (/^\/issues/.test(rest)) return [200, []]; if (method === 'POST') { r.notes.push({ ...body, user: { login: 'bob' }, created_at: new Date(Date.now() + 5000).toISOString() }); return [201, {}]; } return [200, r.notes]; }
      if (what === '/merge') { const sha = run(full, ['rev-parse', `refs/heads/${one.head}`]); if (body.sha && !sha.startsWith(body.sha)) return [409, { message: 'Head branch was modified.' }]; run(full, ['update-ref', `refs/heads/${one.base}`, sha]); one.state = 'closed'; one.merged = body.merge_method; return [200, { merged: true, sha }]; }
    }
    const c = /^\/commits\/([0-9a-f]+)(\/.*)?$/.exec(rest);
    if (c && c[2] === '/check-runs') return [200, { total_count: r.checks.length, check_runs: r.checks }];
    if (c && c[2] === '/status') return [200, { state: 'success', statuses: [] }];
    if (c) return [200, { sha: c[1], commit: { committer: { date: run(full, ['show', '-s', '--format=%cI', c[1]]) } } }];
    if (/^\/check-runs\/\d+\/annotations$/.test(rest)) return [200, [{ path: 'hello.js', start_line: 2, annotation_level: 'failure', message: 'six is not seven' }]];
    return [404, { message: `Not Found: ${rest}` }];
  }
  /** Git's own program behind a web server, as its manual describes it. */
  function smart(req, res, url) {
    const env = { ...process.env, GIT_PROJECT_ROOT: dir, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: decodeURIComponent(url.pathname), QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers['content-type'] || '', REMOTE_USER: 'alice', REMOTE_ADDR: '127.0.0.1', ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: req.headers['content-encoding'] } : {}), ...(req.headers['git-protocol'] ? { GIT_PROTOCOL: req.headers['git-protocol'] } : {}) };
    const p = spawn('git', ['http-backend'], { env, stdio: ['pipe', 'pipe', 'ignore'] }); let head = Buffer.alloc(0); let told = false; req.pipe(p.stdin); p.stdin.on('error', () => {});
    p.stdout.on('data', (d) => {
      if (told) { res.write(d); return; } head = Buffer.concat([head, d]); const end = head.indexOf('\r\n\r\n'); if (end < 0) return; told = true;
      for (const l of head.slice(0, end).toString().split('\r\n')) { const i = l.indexOf(':'); const k = l.slice(0, i); const v = l.slice(i + 1).trim(); if (/^status$/i.test(k)) res.statusCode = Number(v.split(' ')[0]); else res.setHeader(k, v); } res.write(head.slice(end + 4));
    });
    p.on('close', () => { if (!told) res.statusCode = 500; res.end(); });
  }
  const server = https.createServer({ key: fs.readFileSync(at('key.pem')), cert: fs.readFileSync(at('cert.pem')) }, (req, res) => {
    const url = new URL(req.url, 'https://localhost'); const auth = String(req.headers.authorization || ''); const basic = /^Basic (.+)$/i.exec(auth);
    const ok = auth === `Bearer ${TOKEN}` || (basic && Buffer.from(basic[1], 'base64').toString().endsWith(`:${TOKEN}`)); heard.push(`${req.method} ${url.pathname}`);
    if (!url.pathname.startsWith('/api/v3/')) { if (!ok) { res.writeHead(401, { 'www-authenticate': 'Basic realm="made up"' }); res.end(); return; } smart(req, res, url); return; }
    let body = ''; req.on('data', (d) => { body += d; }); req.on('end', () => {
      let a; try { a = ok ? api(req.method, url, body ? JSON.parse(body) : {}) : [401, { message: 'Bad credentials' }]; } catch (e) { a = [500, { message: String(e.message).slice(0, 300) }]; }
      res.writeHead(a[0], { 'content-type': 'application/json', 'x-oauth-scopes': 'repo' }); res.end(JSON.stringify(a[1]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const host = `localhost:${server.address().port}`; site = `https://${host}`;
  return { host, site, token: TOKEN, cert: at('cert.pem'), dir, repos, heard, run, create, close() { server.closeAllConnections(); server.close(); } };
}
module.exports = { madeUpGit };
