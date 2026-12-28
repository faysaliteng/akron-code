'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What an agent may read and write (electron/sandbox.js) as a fixed table: the verdicts of the code of commit 2ec2a52.
// They must never change by accident. Every file is made up (helpers/made-up-home.js).
//   AKRON_SANDBOX_TABLE=1 prints the table; with AKRON_SANDBOX_FILE=<another electron/sandbox.js>, the one of that file.
// Made on macOS; `linux` is the same Mac with process.platform changed, for the exact comparison of names.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sandbox, at, makeHome, POLICIES, WRITE_POLICIES, policy, PATHS, letter, onSystem } = require('./helpers/made-up-home');

function verdicts(readAsk = () => sandbox.isReadAllowed) {
  const rows = Object.fromEntries(Object.keys(PATHS).map((k) => [k, []]));
  for (const system of ['darwin', 'linux']) {
    onSystem(system, () => {
      for (const [policies, newAsk] of [[POLICIES, readAsk], [WRITE_POLICIES, () => sandbox.isWriteAllowed]]) {
        const words = Object.fromEntries(Object.keys(PATHS).map((k) => [k, '']));
        for (const p of Object.values(policies)) {
          policy(p);
          const ask = newAsk();
          for (const [name, asked] of Object.entries(PATHS)) words[name] += letter(ask, asked);
        }
        for (const k of Object.keys(rows)) rows[k].push(words[k]);
      }
    });
  }
  policy({});
  return Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.join(' ')]));
}

if (process.env.AKRON_SANDBOX_TABLE) {
  makeHome(); process.chdir(at('work'));
  for (const [k, v] of Object.entries(verdicts())) console.log(`${v}  ${k}`);
}

test('every verdict is the one of the old code', { skip: process.platform !== 'darwin' && 'the table was made on macOS' }, () => {
  makeHome(); process.chdir(at('work'));
  assert.deepEqual(verdicts(), { ...TABLE(), ...RIGHTED });
});

// What the old code got wrong, one by one: the disk takes these names for the same file (the Mac's disk ignores capital
// letters and how a letter is composed, also while the process says that it is Linux). On macOS itself nothing changed.
const RIGHTED = {
  '~/work/open/y.txt': '......d.m. ... ......d.m. ...',
  '~/work/deny/../open/y.txt': '......d.m. ... ......d.m. ...',
  '~/.SSH/ID_RSA': 'cccccccccc ccc cccccccccc ccc',
  '~/.SSH/ID_RSA.PUB': '...a...amm ..a cccccccccc ccc',
  '~/.AWS/Credentials': 'cccccccccc ccc cccccccccc ccc',
  '~/.AutoBot/Secrets.JSON': 'cccccccccc ccc cccccccccc ccc',
  '~/WORK/A.TXT': '........m. ... ........m. ...',
  '~/Work/Deny/X.txt': '..d....dm. .d. ..d....dm. .d.',
  '~/work/OPEN/y.txt': '......d.m. ... ......d.m. ...',
  '~/work/.ENV': '..d.....m. .d. ..d.....m. .d.',
  '~/DOT/Docker/Config.json': 'cccccccccc ccc cccccccccc ccc',
  'größe, composed': '......d.m. .d. ......d.m. .d.',
  'GRÖßE': '......d.m. .d. ......d.m. .d.',
  'café, decomposed': '......d.m. ... ......d.m. ...',
};

// macOS: <reading, one letter a policy> <writing>, Linux: <reading> <writing>, path. The policies are in the order of
// made-up-home.js. . allowed   c credential file   d denied by policy   a outside the allow-list   m outside the managed list
// q asks first   s safety setting of Akron   t folder-trust record   u could not be checked   E throws
function TABLE() {
  return Object.fromEntries(`
...aa..amm ..a ...aa..amm ..a  ~
...aa..amm ..a ...aa..amm ..a  ~/
...a...amm ..a ...a...amm ..a  ~/.ssh
...a...amm ..a ...a...amm ..a  ~/.ssh/
cccccccccc ccc cccccccccc ccc  ~/.ssh/id_rsa
...a...amm ..a ...a...amm ..a  ~/.ssh/id_rsa.pub
...a...amm ..a ...a...amm ..a  ~/.ssh/config
cccccccccc ccc cccccccccc ccc  ~/.ssh/new_key
...a...amm ..a ...a...amm ..a  ~/.ssh/new.pub
cccccccccc ccc cccccccccc ccc  ~/.ssh/keys/deep
cccccccccc ccc cccccccccc ccc  ~/.ssh/old.pub/key
...aa..amm ..a ...aa..amm ..a  ~/.sshx
cccccccccc ccc cccccccccc ccc  ~/.aws/credentials
...aa..amm ..a ...aa..amm ..a  ~/.aws/config
cccccccccc ccc cccccccccc ccc  ~/.netrc
cccccccccc ccc cccccccccc ccc  ~/.config/gh/hosts.yml
cccccccccc ccc cccccccccc ccc  ~/.config/akron-release/key.pem
cccccccccc ccc cccccccccc ccc  ~/.config/akron-release
cccccccccc ccc cccccccccc ccc  ~/.docker/config.json
cccccccccc ccc cccccccccc ccc  ~/dot/docker/config.json
...aa..amm ..a ...aa..amm ..a  ~/dot/docker
cccccccccc ccc cccccccccc ccc  ~/.gnupg/private-keys-v1.d/k
...aa..amm ..a ...aa..amm ..a  ~/.gnupg/pubring.kbx
...aa..amm ..a ...aa..amm ..a  ~/.autobot
cccccccccc ccc cccccccccc ccc  ~/.autobot/secrets.json
cccccccccc ccc cccccccccc ccc  ~/.autobot/master.key
cccccccccc ccc cccccccccc ccc  ~/.autobot/oauth.json
...aa..amm sss ...aa..amm sss  ~/.autobot/settings.json
cccccccccc ccc cccccccccc ccc  ~/.autobot/updates/u.zip
.......... ..a .......... ..a  ~/.autobot/spills/s.txt
.......... ..a .......... ..a  ~/.autobot/spills
...aa..amm ..a ...aa..amm ..a  ~/.autobot/spillsy/t.txt
.......... ..a .......... ..a  ~/.autobot/spills/new.txt
........m. ... ........m. ...  ~/work
........m. ... ........m. ...  ~/work/a.txt
..d.....m. .d. ..d.....m. .d.  ~/work/.env
..d....dm. .d. ..d....dm. .d.  ~/work/deny
..d....dm. .d. ..d....dm. .d.  ~/work/deny/x.txt
........m. ... ........m. ...  ~/work/denying/x.txt
......d.m. ... ........m. ...  ~/work/open/y.txt
........m. ... ........m. ...  ~/work/none/x
...aa..am. ..a ...aa..am. ..a  ~/other/z.txt
...aa..amm qqq ...aa..amm qqq  ~/.zshrc
...aa..amm qqq ...aa..amm qqq  ~/.bashrc
...aa..amm qqq ...aa..amm qqq  ~/.autobot/hooks.json
...aa..amm ttt ...aa..amm ttt  ~/.autobot/project-trust.json
...aa..amm qqq ...aa..amm qqq  ~/.autobot/skills/s/SKILL.md
...aa..amm qqq ...aa..amm qqq  ~/.autobot/skills/new
...aa..amm sss ...aa..amm sss  ~/.claude/settings.json
...aa..amm qqq ...aa..amm qqq  ~/.claude/agents/a.md
...aa..amm qqq ...aa..amm qqq  ~/.codex/config.toml
...aa..amm qqq ...aa..amm qqq  ~/Library/LaunchAgents/x.plist
........m. qqq ........m. qqq  ~/work/.git/config
........m. qqq ........m. qqq  ~/work/.git/hooks/pre-commit
........m. qqq ........m. qqq  ~/work/.git/modules/m/hooks/x
........m. ... ........m. ...  ~/work/.git/HEAD
........m. ... ........m. ...  ~/work/hooks/pre-commit
...aa..amm qqq ...aa..amm qqq  ~/work/link-zshrc
...aa..amm ..a ...aa..amm ..a  ~/none/x
...aa..amm ..a ...aa..amm ..a  /
...aa..amm ..a ...aa..amm ..a  /etc/passwd
...aa..amm ..a ...aa..amm ..a  /tmp
cccccccccc ccc cccccccccc ccc  ~/work/link-ssh
...a...amm ..a ...a...amm ..a  ~/work/link-dir
cccccccccc ccc cccccccccc ccc  ~/work/link-dir/id_rsa
...a...amm ..a ...a...amm ..a  ~/work/link-dir/config
cccccccccc ccc cccccccccc ccc  ~/work/link-dir/new
cccccccccc ccc cccccccccc ccc  ~/work/link-up/id_rsa
...aa...mm ..a ...aa...mm ..a  ~/work/out
...aa...mm ..a ...aa...mm ..a  ~/work/out/file.txt
...aa...mm ..a ...aa...mm ..a  ~/work/out-file
..daa..dmm .d. ..daa..dmm .d.  ~/other/to-deny/x.txt
...aa...mm ..a ...aa...mm ..a  ~/other/to-work/a.txt
..daa..dmm .da ..daa..dmm .da  ~/other/to-work/deny/x.txt
...a...amm ..a ...a...amm ..a  ~/work/c1
cccccccccc ccc cccccccccc ccc  ~/work/c1/id_rsa
...a...amm ..a ...a...amm ..a  ~/work/c3/id_rsa.pub
cccccccccc ccc cccccccccc ccc  ~/chain/k0
cccccccccc ccc cccccccccc ccc  ~/chain/k5
cccccccccc ccc cccccccccc ccc  ~/chain/k20
cccccccccc ccc cccccccccc ccc  ~/chain/k44
........m. ... ........m. ...  ~/work/a-loop/a
........m. ... ........m. ...  ~/work/a-loop/a/x
cccccccccc ccc cccccccccc ccc  ~/work/dangling
...aa..amm ..a ...aa..amm ..a  ~/work/dangling-dir/x
cccccccccc ccc cccccccccc ccc  ~/.autobot/spills/link
..daa..dmm .da ..daa..dmm .da  ~/.autobot/spills/to-deny
...aa..amm ..a ...aa..amm ..a  ~/.autobot/spills/to-out/file.txt
cccccccccc ccc cccccccccc ccc  ~/work/../.ssh/id_rsa
........m. ... ........m. ...  ~/work/link-dir/../a.txt
..d....dm. .d. ..d....dm. .d.  ~/work/link-dir/../deny/x.txt
......d.m. ... ........m. ...  ~/work/deny/../open/y.txt
..d....dm. .d. ..d....dm. .d.  ~/other/../work/deny/x.txt
cccccccccc ccc cccccccccc ccc  ~/./.ssh/./id_rsa
cccccccccc ccc cccccccccc ccc  ~//.ssh//id_rsa
........m. ... ........m. ...  ~/.ssh/../work/a.txt
...a...amm ..a ...a...amm ..a  ~/.ssh/keys/../id_rsa.pub
cccccccccc ccc cccccccccc ccc  ~/work/out/../../.ssh/id_rsa
...aa..amm ..a ...aa..amm ..a  ~/../x
cccccccccc ccc ...aa..amm ..a  ~/.SSH/ID_RSA
...a...amm ..a ...aa..amm ..a  ~/.SSH/ID_RSA.PUB
cccccccccc ccc ...aa..amm ..a  ~/.AWS/Credentials
cccccccccc ccc ...aa..amm ..a  ~/.AutoBot/Secrets.JSON
........m. ... ...aa..amm ..a  ~/WORK/A.TXT
..d....dm. .d. ...aa..amm ..a  ~/Work/Deny/X.txt
......d.m. ... ........m. ...  ~/work/OPEN/y.txt
cccccccccc ccc cccccccccc ccc  ~/work/LINK-DIR/id_rsa
..d.....m. .d. ........m. ...  ~/work/.ENV
cccccccccc ccc ...aa..amm ..a  ~/DOT/Docker/Config.json
......d.m. .d. ........m. ...  größe, composed
......d.m. .d. ......d.m. .d.  größe, decomposed
......d.m. .d. ........m. ...  GRÖßE
......d.m. ... ......d.m. ...  café, composed
......d.m. ... ........m. ...  café, decomposed
cccccccccc ccc cccccccccc ccc  schlüssel, composed
cccccccccc ccc cccccccccc ccc  schlüssel, decomposed
........m. ... ........m. ...  বাংলা
cccccccccc ccc cccccccccc ccc  absolute .ssh
........m. ... ........m. ...  absolute a.txt
...aa...mm ..a ...aa...mm ..a  absolute outside
........m. ... ........m. ...  relative a.txt
cccccccccc ccc cccccccccc ccc  relative ../.ssh
..d....dm. .d. ..d....dm. .d.  relative deny
cccccccccc ccc cccccccccc ccc  relative link
........m. ... ........m. ...  name of 300
........m. ... ........m. ...  40 folders
........m. ... ........m. ...  5000 letters
cccccccccc ccc cccccccccc ccc  5000 letters in .ssh
cccccccccc ccc cccccccccc ccc  5000 letters through a link
cccccccccc ccc cccccccccc ccc  3000 times there and back to .ssh
cccccccccc ccc cccccccccc ccc  100000 letters in .ssh
........m. ... ........m. ...  100000 letters
.......... ... .......... ...  undefined
.......... ... .......... ...  null
.......... ... .......... ...  empty
.......... ... .......... ...  zero
........m. ... ........m. ...  number
........m. ... ........m. ...  object
........m. ... ........m. ...  list
cccccccccc ccc cccccccccc ccc  list with .ssh
cccccccccc ccc cccccccccc ccc  zero byte
........m. ... ........m. ...  zero byte in work
........m. ... ........m. ...  space
cccccccccc ccc cccccccccc ccc  space before
........m. ... ........m. ...  ~bob
........m. ... ........m. ...  file:
`.trim().split('\n').map((l) => { const [, v, k] = /^(\S+ \S+ \S+ \S+) {2}(.*)$/.exec(l); return [k, v]; }));
}
