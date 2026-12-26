'use strict';
// A made-up home with keys, settings, links and projects, for the tests of what an agent may read and write
// (electron/sandbox.js). Load ./seal-home first. AKRON_SANDBOX_FILE=<another electron/sandbox.js> asks that file instead.
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILE = process.env.AKRON_SANDBOX_FILE || path.join(__dirname, '..', '..', 'electron', 'sandbox.js');
const H = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-read-'))); // the made-up home
const O = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-out-'))); // a place outside it
process.env.HOME = H; process.env.USERPROFILE = H; process.env.AUTOBOT_HOME = path.join(H, '.autobot');
process.env.CLAUDE_CONFIG_DIR = path.join(H, '.claude'); process.env.CODEX_HOME = path.join(H, '.codex');
const store = require(path.join(path.dirname(FILE), 'store.js'));
const sandbox = require(FILE);
let settings = {};
store.getSettings = () => settings;
const MANAGED = path.join(H, '.autobot', 'managed-settings.json');
const start = process.cwd();
test.after(() => { process.chdir(start); for (const d of [H, O]) fs.rmSync(d, { recursive: true, force: true }); });

const at = (f) => path.join(H, f);
const put = (f) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), 'made up'); };
const link = (target, f) => {
  fs.mkdirSync(path.dirname(at(f)), { recursive: true });
  try { fs.symlinkSync(target, at(f)); } catch (e) { if (process.platform !== 'win32') throw e; } // Windows lets only some people make links
};
const NFC = 'gr\u00f6\u00dfe'; const NFD = 'gro\u0308\u00dfe'; // größe, composed and decomposed
let made = false;
function makeHome() {
  if (made) return; made = true;
  for (const f of ['.ssh/id_rsa', '.ssh/id_rsa.pub', '.ssh/config', '.ssh/keys/deep', '.ssh/old.pub/key', '.aws/credentials', '.aws/config', '.netrc', '.config/gh/hosts.yml', '.config/akron-release/key.pem', 'dot/docker/config.json',
    '.gnupg/private-keys-v1.d/k', '.gnupg/pubring.kbx', '.autobot/secrets.json', '.autobot/master.key', '.autobot/settings.json', '.autobot/updates/u.zip', '.autobot/spills/s.txt', '.autobot/spillsy/t.txt',
    'work/a.txt', 'work/.env', 'work/deny/x.txt', 'work/denying/x.txt', 'work/open/y.txt', `work/${NFC}/x`, 'work/cafe\u0301.txt', 'work/বাংলা/ক.txt', 'other/z.txt',
    '.zshrc', '.autobot/hooks.json', '.autobot/project-trust.json', '.autobot/skills/s/SKILL.md', '.claude/settings.json', '.claude/agents/a.md', '.codex/config.toml', 'work/.git/config', 'work/.git/hooks/pre-commit', 'work/.git/HEAD', 'work/hooks/pre-commit']) put(f);
  fs.writeFileSync(path.join(O, 'file.txt'), 'made up');
  link(at('dot/docker'), '.docker'); // the folder of a credential file is itself a link
  link(at('.zshrc'), 'work/link-zshrc'); link(at('.ssh/id_rsa'), 'work/link-ssh'); link(at('.ssh'), 'work/link-dir'); link('../.ssh', 'work/link-up'); link(O, 'work/out'); link(path.join(O, 'file.txt'), 'work/out-file');
  link(at('.ssh'), path.join('work', 'schlu\u0308ssel')); link(at('work/deny'), 'other/to-deny'); link(at('work'), 'other/to-work');
  link('c2', 'work/c1'); link('c3', 'work/c2'); link('../work/c4', 'work/c3'); link(at('work/link-dir'), 'work/c4'); // a chain
  for (let i = 0; i < 45; i++) link(i === 44 ? at('.ssh/id_rsa') : `k${i + 1}`, `chain/k${i}`);
  link('b', 'work/a-loop/a'); link('a', 'work/a-loop/b');
  link(at('.autobot/account.json'), 'work/dangling'); link(at('none/dir'), 'work/dangling-dir'); // what they name is not there yet
  link('../secrets.json', '.autobot/spills/link'); link(at('work/deny/x.txt'), '.autobot/spills/to-deny'); link(O, '.autobot/spills/to-out');
}

const POLICIES = {
  none: {},
  on: { sandbox: { enabled: true } },
  deny: { sandbox: { enabled: true, filesystem: { denyRead: ['~/work/deny', '**/.env'] } } },
  allow: { sandbox: { enabled: true, filesystem: { allowRead: ['~/work'] } } },
  both: { sandbox: { enabled: true, filesystem: { allowRead: ['~/work/**', '~/work/link-dir'], denyRead: ['~/work/link-ssh', '~/work/o?en'] } } },
  off: { sandbox: { enabled: false, filesystem: { denyRead: ['/'] } } },
  letters: { sandbox: { enabled: true, filesystem: { denyRead: [`~/work/${NFD}`, '~/WORK/Open', '~/work/caf\u00e9.txt'] } } },
  links: { sandbox: { enabled: true, filesystem: { allowRead: ['~/other/to-work', '~/work/out'], denyRead: ['~/other/to-deny'] } } },
  managedNone: { sandbox: { enabled: true, filesystem: { allowManagedReadPathsOnly: true, allowRead: ['~/work'] } } },
  managed: { managed: { sandbox: { enabled: true, filesystem: { allowManagedReadPathsOnly: true, allowRead: ['~/work', '~/other/z.txt'] } } } },
};
const WRITE_POLICIES = {
  none: {},
  deny: { sandbox: { enabled: true, filesystem: { denyWrite: ['~/work/deny', '**/.env', `~/work/${NFD}`] } } },
  allow: { sandbox: { enabled: true, filesystem: { allowWrite: ['~/work', '~/other/to-deny'] } } },
};
function policy(p) {
  settings = p.managed ? {} : p;
  if (p.managed) fs.writeFileSync(MANAGED, JSON.stringify(p.managed)); else fs.rmSync(MANAGED, { force: true });
}

const DEEP = `${'d'.repeat(99)}/`.repeat(50); // longer than any path that macOS or Linux can open
const PATHS = {
  ...Object.fromEntries(['~', '~/', '~/.ssh', '~/.ssh/', '~/.ssh/id_rsa', '~/.ssh/id_rsa.pub', '~/.ssh/config', '~/.ssh/new_key', '~/.ssh/new.pub', '~/.ssh/keys/deep', '~/.ssh/old.pub/key', '~/.sshx', '~/.aws/credentials', '~/.aws/config', '~/.netrc', '~/.config/gh/hosts.yml', '~/.config/akron-release/key.pem', '~/.config/akron-release',
    '~/.docker/config.json', '~/dot/docker/config.json', '~/dot/docker', '~/.gnupg/private-keys-v1.d/k', '~/.gnupg/pubring.kbx', '~/.autobot', '~/.autobot/secrets.json', '~/.autobot/master.key', '~/.autobot/oauth.json', '~/.autobot/settings.json', '~/.autobot/updates/u.zip', '~/.autobot/spills/s.txt', '~/.autobot/spills', '~/.autobot/spillsy/t.txt', '~/.autobot/spills/new.txt',
    '~/work', '~/work/a.txt', '~/work/.env', '~/work/deny', '~/work/deny/x.txt', '~/work/denying/x.txt', '~/work/open/y.txt', '~/work/none/x', '~/other/z.txt', '~/.zshrc', '~/.bashrc', '~/.autobot/hooks.json', '~/.autobot/project-trust.json', '~/.autobot/skills/s/SKILL.md', '~/.autobot/skills/new', '~/.claude/settings.json', '~/.claude/agents/a.md', '~/.codex/config.toml', '~/Library/LaunchAgents/x.plist', '~/work/.git/config', '~/work/.git/hooks/pre-commit', '~/work/.git/modules/m/hooks/x', '~/work/.git/HEAD', '~/work/hooks/pre-commit', '~/work/link-zshrc',
    '~/none/x', '/', '/etc/passwd', '/tmp',
    // links: one, to outside, through others, to nothing, in a circle
    '~/work/link-ssh', '~/work/link-dir', '~/work/link-dir/id_rsa', '~/work/link-dir/config', '~/work/link-dir/new', '~/work/link-up/id_rsa', '~/work/out', '~/work/out/file.txt', '~/work/out-file', '~/other/to-deny/x.txt', '~/other/to-work/a.txt', '~/other/to-work/deny/x.txt',
    '~/work/c1', '~/work/c1/id_rsa', '~/work/c3/id_rsa.pub', '~/chain/k0', '~/chain/k5', '~/chain/k20', '~/chain/k44', '~/work/a-loop/a', '~/work/a-loop/a/x', '~/work/dangling', '~/work/dangling-dir/x', '~/.autobot/spills/link', '~/.autobot/spills/to-deny', '~/.autobot/spills/to-out/file.txt',
    // . and .. and doubled strokes
    '~/work/../.ssh/id_rsa', '~/work/link-dir/../a.txt', '~/work/link-dir/../deny/x.txt', '~/work/deny/../open/y.txt', '~/other/../work/deny/x.txt', '~/./.ssh/./id_rsa', '~//.ssh//id_rsa', '~/.ssh/../work/a.txt', '~/.ssh/keys/../id_rsa.pub', '~/work/out/../../.ssh/id_rsa', '~/../x',
    // capital letters
    '~/.SSH/ID_RSA', '~/.SSH/ID_RSA.PUB', '~/.AWS/Credentials', '~/.AutoBot/Secrets.JSON', '~/WORK/A.TXT', '~/Work/Deny/X.txt', '~/work/OPEN/y.txt', '~/work/LINK-DIR/id_rsa', '~/work/.ENV', '~/DOT/Docker/Config.json',
  ].map((p) => [p, p])),
  // composed and decomposed letters
  'größe, composed': `~/work/${NFC}/x`, 'größe, decomposed': `~/work/${NFD}/x`, 'GRÖßE': `~/work/${NFC.toUpperCase().replace('SS', '\u00df')}/x`, 'café, composed': '~/work/caf\u00e9.txt', 'café, decomposed': '~/work/cafe\u0301.txt',
  'schlüssel, composed': '~/work/schl\u00fcssel/id_rsa', 'schlüssel, decomposed': '~/work/schlu\u0308ssel/id_rsa', 'বাংলা': '~/work/বাংলা/ক.txt',
  // as absolute paths, and from the folder ~/work
  'absolute .ssh': at('.ssh/id_rsa'), 'absolute a.txt': at('work/a.txt'), 'absolute outside': path.join(O, 'file.txt'), 'relative a.txt': 'a.txt', 'relative ../.ssh': '../.ssh/id_rsa', 'relative deny': './deny/x.txt', 'relative link': 'link-ssh',
  // very long
  'name of 300': `~/work/${'x'.repeat(300)}`, '40 folders': `~/work/${'d/'.repeat(40)}f`, '5000 letters': `~/work/${DEEP}f`, '5000 letters in .ssh': `~/.ssh/${DEEP}f`, '5000 letters through a link': `~/work/link-dir/${DEEP}f`,
  '3000 times there and back to .ssh': `~/work/${'d/../'.repeat(3000)}../.ssh/id_rsa`, '100000 letters in .ssh': `~/.ssh/${'k'.repeat(100000)}`, '100000 letters': `~/work/${'k'.repeat(100000)}`,
  // no path at all
  undefined: undefined, null: null, empty: '', zero: 0, number: 42, object: {}, list: [], 'list with .ssh': ['~/.ssh/id_rsa'], 'zero byte': '~/.ssh/id_rsa\0x', 'zero byte in work': '~/work/a\0b', space: ' ', 'space before': ' ~/.ssh/id_rsa', '~bob': '~bob/.ssh/id_rsa', 'file:': `file://${H}/.ssh/id_rsa`,
};


/** A verdict as one letter; its text must be exactly the one that belongs to it. */
const LETTERS = {
  c: [(p) => `access to Akron credential store is blocked: ${path.basename(String(p))}`, (p) => `modification of Akron credential store is blocked: ${path.basename(String(p))}`], // credential file
  d: [(p) => `read denied by policy: ${p}`, (p) => `write denied by policy: ${p}`],
  a: [(p) => `read outside allow-list: ${p}`, (p) => `write outside allow-list: ${p}`],
  m: [(p) => `read outside managed allow-list: ${p}`],
  u: [(p) => `this path could not be checked (EACCES): ${p}`, (p) => `this path could not be checked (EPERM): ${p}`, (p) => `this path could not be checked (it does not say which file it is): ${p}`,
    (p) => `this path could not be checked (it begins like a private key, and ~/.ssh links to a folder with too much in it to tell): ${p}`],
  t: [() => 'the folder-trust record can only be changed with "Allow for this folder"'],
  s: [(p) => `writing ${path.basename(String(p))} is blocked: it is one of Akron's own safety settings (change it in Settings)`],
};
function letter(ask, p) {
  let v;
  try { v = ask(p); } catch (_) { return 'E'; } // it throws
  if (v === true) return '.'; // allowed
  if (v && v.allowed === false && v.needsApproval === true && /needs your approval each time/.test(v.reason)) return 'q'; // a question first
  for (const [l, texts] of Object.entries(LETTERS)) if (v && v.allowed === false && texts.some((t) => t(p) === v.reason)) return l;
  return '?';
}
function onSystem(system, fn) {
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...real, value: system });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', real); }
}

module.exports = { H, O, sandbox, at, put, link, makeHome, POLICIES, WRITE_POLICIES, policy, PATHS, letter, onSystem };
