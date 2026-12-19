'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 5 Dec (1.7.47): every Auto turn whose free model had no account showed a red "ERROR" toast,
// "auto (free) can't answer (The provider rejected the request …)", although the turn went on and answered.
// The words "rejected" made the toast an error. A rescue now says it is a warning.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('a rescued turn sends its notice as a warning, and noticeOpts passes the kind on', async () => {
  const llm = fs.readFileSync(path.join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(llm, /emit\(\{ type: 'notice', kind: 'warning', text: ro\.rescueNotice\(/);
  const { noticeOpts } = await import(path.join(__dirname, '..', 'src', 'utils', 'settingsFocus.js'));
  assert.deepEqual(noticeOpts({ type: 'notice', kind: 'warning', text: 'x rejected' }), { kind: 'warning' });
  assert.equal(noticeOpts({ type: 'notice', text: 'plain' }), undefined, 'no kind: the words decide as before');
  assert.equal(noticeOpts({ type: 'notice', kind: 'bogus' }), undefined, 'unknown kinds are ignored');
  const withAction = noticeOpts({ type: 'notice', action: { label: 'Add a key', section: 'models' } });
  assert.equal(withAction.kind, 'warning');
});
