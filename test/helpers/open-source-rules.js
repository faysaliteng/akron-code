'use strict';
// Item 46o (open-source preparation): the rules shared by test/no-personal-data.test.js and
// test/open-source-clean.test.js. Each rule returns the offending values so a test can report file:line and kind;
// the tests never print the values themselves.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// ---- which files ---------------------------------------------------------------------------------------
// Left out: package-lock.json (registry hashes and package authors only), binaries, third-party themes under
// resources/ide-extensions (their authors' own credits), and the licence texts of others, which name their authors. What we
// wrote ourselves in licenses/ (pages/, ORIGINS.txt) is read.
const SKIP_FILE = [
  /^package-lock\.json$/,
  /(^|\/)node_modules\//,
  /^vendor\//,
  /^release\//,
  /^resources\/ide-extensions\//,
  /^licenses\/(full|short|texts)\//,
  /\.(png|jpe?g|gif|webp|ico|icns|mp4|mov|webm|woff2?|ttf|otf|wasm|onnx|zip|gz|dmg|pdf|bin)$/i,
];

/** Files listed by `git ls-files` under root, or null when root is not a git checkout. */
function trackedFiles(root) {
  const git = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return git.status === 0 ? git.stdout.split('\0').filter(Boolean) : null;
}

/** A tracked file's text, or null when it is skipped, binary (holds a NUL byte) or deleted in the working tree. */
function readText(root, rel) {
  if (SKIP_FILE.some((re) => re.test(rel))) return null;
  let buf;
  try { buf = fs.readFileSync(path.join(root, rel)); } catch (_) { return null; }
  if (buf.includes(0)) return null;
  return buf.toString('utf8');
}

/** 1-based line of the first occurrence of value in text. */
const lineOf = (text, value) => text.slice(0, Math.max(0, text.indexOf(value))).split('\n').length;

// ---- e-mail ----------------------------------------------------------------------------------------------
const EMAIL_RE = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
// A "domain" ending in a file extension is a file name like icon@2x.png, not an address.
const FILE_TLD = /\.(png|jpe?g|gif|svg|webp|js|mjs|cjs|jsx|ts|tsx|css|json|html?|md|ya?ml|txt|sh|py|map|lock|tgz)$/i;
// The project's own domains: only these public role addresses (and placeholders) may appear, so a personal
// address on the project's domain is caught too.
const PROJECT_DOMAIN = /(^|\.)(akroncode\.dev|akronlogic\.com)$/i;
const PROJECT_ROLES = new Set([
  'hello', 'support', 'security', 'admin', 'dmarc', 'no-reply', 'noreply', 'watch', 'akron-logo', 'you', 'ceo', 'abuse', 'postmaster', 'billing', // RFC 2142 role boxes the site's mail server runs
  'ci', 'dev', 'e2e', 'eng', 'qa', 'release', 'studio', 'swarm', 'team', 'test',
]);
const OK_DOMAIN = [
  /(^|\.)example(\.(com|org|net))?$/i, /\.(test|example|invalid|localhost|local)$/i,
  /^users\.noreply\.github\.com$/i, /^(github|gitlab)\.com$/i, // git@github.com remotes, noreply commit e-mails
  /^anthropic\.com$/i, // the Co-Authored-By trailer
  /^openssh\.com$/i, // SSH protocol extension names such as posix-rename@openssh.com, not addresses
  // Short made-up domains used by fixtures and demo pages.
  /^(x\.io|x\.yz|y\.zz|z\.zz|e\.st|b\.co|-?b\.com|c\.com|c\.de|domain\.com|company\.com|vance-atelier\.org|studio-example\.org)$/i,
];
const OK_LOCAL = /^(no-?reply|noreply\+.*|git)$/i;
function badEmails(text) {
  const out = [];
  for (const m of text.matchAll(EMAIL_RE)) {
    const [addr, domain] = m;
    const local = addr.slice(0, addr.length - domain.length - 1).replace(/^%+/, ''); // a SQL LIKE wildcard is not part of the address
    if (FILE_TLD.test(domain) || OK_LOCAL.test(local)) continue;
    if (PROJECT_DOMAIN.test(domain)) { if (!PROJECT_ROLES.has(local.toLowerCase().replace(/\+.*$/, ''))) out.push(addr); continue; } // role+tag sub-addresses too
    if (OK_DOMAIN.some((re) => re.test(domain))) continue;
    out.push(addr);
  }
  return out;
}

// ---- IPv4 ------------------------------------------------------------------------------------------------
const IP_RE = /(?<![\w.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\w.]*\d)(?!-)/g;
const toInt = (a) => a.reduce((n, o) => n * 256 + o, 0);
const cidr = (s) => { const [ip, bits] = s.split('/'); return { base: toInt(ip.split('.').map(Number)), mask: Number(bits) }; };
const inCidr = (n, { base, mask }) => mask === 0 || Math.floor(n / 2 ** (32 - mask)) === Math.floor(base / 2 ** (32 - mask));
const OK_NETS = [
  // Private, loopback, CGNAT, link-local, documentation (192.0.2/24, 198.51.100/24, 203.0.113/24), benchmark,
  // multicast and reserved ranges.
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24',
  '192.0.2.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  // Cloudflare's published ranges (Caddyfile and firewall allow lists).
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18',
  '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
].map(cidr);
// Well-known public addresses used on purpose: public DNS, example.com, a "1.2.3.4" placeholder, the edges of
// private ranges that the network guards test, and version numbers written like addresses.
const OK_IPS = new Set([
  '1.1.1.1', '8.8.8.8', '1.2.3.4', '93.184.216.34', '7.0.0.1', '11.0.0.1', '172.32.0.1', '172.32.1.1',
  '130.0.0.0', '131.0.0.0', '1.2.0.0', '1.3.1.4', '1.1.7.4', '15.2.124.45',
  '6.0.0.0', '1.9.0.0', // Windows writes versions with four parts: its Common Controls, and the Store package of 1.9.0
]);
function badIps(text) {
  const out = [];
  for (const m of text.matchAll(IP_RE)) {
    const octets = m.slice(1, 5).map(Number);
    if (octets.some((o) => o > 255)) continue;
    const ip = octets.join('.');
    if (OK_IPS.has(ip)) continue;
    const n = toInt(octets);
    if (OK_NETS.some((net) => inCidr(n, net))) continue;
    out.push(ip);
  }
  return out;
}

// ---- private keys ----------------------------------------------------------------------------------------
// A PEM / OpenSSH / PGP private key block whose body holds real key material. The smallest real key (an Ed25519
// PKCS#8 key) has a 64-character body, so 40 base64 characters or more counts as a key; a marker named in prose
// or a fixture with a few dummy characters ("MIIEvQIBADANBg") does not.
const PK_RE = /-----BEGIN ((?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?)-----/g;
const PK_MIN_BODY = 40;
function privateKeys(text) {
  const out = [];
  for (const m of text.matchAll(PK_RE)) {
    let body = text.slice(m.index + m[0].length, m.index + m[0].length + 8000);
    const end = body.indexOf('-----END');
    if (end >= 0) body = body.slice(0, end);
    // Drop PEM headers (Proc-Type:, DEK-Info:, Version:, Comment:), escaped and real line breaks, quotes and
    // string concatenation, then measure the key material that is left.
    body = body.replace(/^[A-Za-z-]+:.*$/gm, '').replace(/\\[nr]/g, '').replace(/["'`+,\s]/g, '');
    const run = (body.match(/^[A-Za-z0-9/=]+/) || [''])[0];
    if (run.length >= PK_MIN_BODY) out.push(m[0]);
  }
  return out;
}

// ---- provider API keys ---------------------------------------------------------------------------------------
// A literal key in a known provider format with real-looking material (found 5 Dec: an NVIDIA key in two manual
// live tests). A fixture is fine when it says so ("sk-test-…", "…fake…", repeated or counting characters): a key
// counts only if it is long enough and mixes many distinct characters.
const KEY_RES = [
  /nvapi-[A-Za-z0-9_-]{40,}/g,            // NVIDIA
  /sk-ant-[A-Za-z0-9_-]{30,}/g,           // Anthropic
  /sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}/g, // OpenAI-style
  /AIza[0-9A-Za-z_-]{35}/g,               // Google
  /gh[pousr]_[A-Za-z0-9]{36,}/g,          // GitHub
  /github_pat_[A-Za-z0-9_]{40,}/g,
  /xox[baprs]-[A-Za-z0-9-]{20,}/g,        // Slack
  /gsk_[A-Za-z0-9]{40,}/g,                // Groq
  /xai-[A-Za-z0-9]{40,}/g,                // xAI
  /AKIA[0-9A-Z]{16}/g,                    // AWS access key id
];
const FIXTURE_RE = /(test|fake|dummy|example|sample|placeholder|xxxx|0000|1234|abcd|redacted)/i;
function apiKeys(text) {
  const out = [];
  for (const re of KEY_RES) {
    for (const m of text.matchAll(re)) {
      const v = m[0];
      if (FIXTURE_RE.test(v)) continue;
      const body = v.replace(/^[a-z_]+-/i, '');
      if (new Set(body).size < Math.min(20, Math.floor(body.length * 0.6))) continue; // repeated / counting fixture
      out.push(v);
    }
  }
  return out;
}

// Item 79b/79c: the package keys (server PACKAGE_SIGNING_KEY / PACKAGE_MASTER_KEY, build
// AKRON_PACKAGE_SIGNING_KEY / AKRON_PACKAGE_MASTER_KEY / AKRON_PACKAGE_SIGNING_PUBKEY) never sit in a tracked file
// with a value: an assignment of 32+ base64 characters to one of those names is a hit.
const PACKAGE_KEY_RE = /\b(?:AKRON_)?PACKAGE_(?:SIGNING|MASTER)_(?:KEY|PUBKEY)\b\s*[:=]\s*['"`]?([A-Za-z0-9+/]{32,}={0,2})/g;
function packageKeys(text) {
  const out = [];
  for (const m of text.matchAll(PACKAGE_KEY_RE)) {
    if (new Set(m[1]).size < 12) continue; // "AAAA…" style placeholder
    out.push(m[0]);
  }
  return out;
}

module.exports = { SKIP_FILE, trackedFiles, readText, lineOf, badEmails, badIps, privateKeys, apiKeys, packageKeys, PROJECT_ROLES };
