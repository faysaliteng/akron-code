'use strict';
// What needs somebody at the other end: a Git host (made-up-git.js) and a server of one's own (made-up-server.js), both on this
// computer. A part of `tour.js <program> --atoms`. Every step goes through the app and is looked at again on the other side.
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { madeUpServer } = require('./made-up-server');
const J = JSON.stringify;

module.exports = (x) => {
  const { app, P, at, put, git, call, fine, yes, until, home, host } = x; const p = J(P); const stops = []; const F = (feature, ...checks) => stops.push([feature, checks]);
  const no = async (js, re) => { const r = await call(js); assert.ok(r && r.ok === false && re.test(r.error), `${js.slice(0, 80)}: ${J(r).slice(0, 300)}`); };
  const asked = (js, o) => yes(() => fine(js, o)); let sha = '';
  const at2 = () => host.repos.get('alice/walked');

  if (host) F('Git, pull requests, git accounts',
    ['a wrong token is refused, the right one signs in', async () => {
      fs.appendFileSync(path.join(app.home, '.gitconfig'), `[http "${host.site}/"]\n\tsslCAInfo = ${host.cert.replace(/\\/g, '/')}\n${process.platform === 'win32' ? '\tsslBackend = openssl\n' : ''}`);
      await no(`A.gitAccountAdd({ kind: 'github', host: ${J(host.host)}, token: 'not-the-token' })`, /rejected this token/);
      const r = await fine(`A.gitAccountAdd({ kind: 'github', host: ${J(host.host)}, token: ${J(host.token)} })`); assert.strictEqual(r.account.login, 'alice'); assert.ok(!J(await call('A.gitAccounts()')).includes(host.token), 'the page gets no token');
    }],
    ['a project is published, with all its commits', async () => {
      if (/^origin$/m.test(git(['remote']))) git(['remote', 'remove', 'origin']); git(['checkout', '-q', '-B', 'main']); git(['add', '-A']); git(['commit', '-q', '--allow-empty', '-m', 'before it is published']);
      await asked(`A.gitPublish({ cwd: ${p}, host: ${J(host.host)}, name: 'walked', isPrivate: true })`, { ms: 60000 }); assert.strictEqual(host.run('alice/walked', ['rev-parse', 'refs/heads/main']), git(['rev-parse', 'HEAD']).trim());
      const l = await fine('A.gitRepos()'); assert.ok(l.repos.some((r) => r.fullName === 'alice/walked'), J(l).slice(0, 300));
    }],
    ['the host\'s issues are read', async () => { const r = await fine(`A.gitIssues({ cwd: ${p} })`); assert.strictEqual(r.issues[0].title, 'The six is too small'); }],
    ['a pull request is opened from a branch', async () => {
      git(['checkout', '-q', '-b', 'seven']); put('seven.js', 'module.exports = 7;\n'); git(['add', 'seven.js']); git(['commit', '-qm', 'Seven']); sha = git(['rev-parse', 'HEAD']).trim();
      const r = await asked(`A.gitCreatePr({ cwd: ${p}, title: 'Seven instead of six', body: 'As asked in 7.' })`, { ms: 60000 }); assert.strictEqual(r.number, 1); assert.strictEqual(at2().pulls[0].head, 'seven'); assert.strictEqual(host.run('alice/walked', ['rev-parse', 'refs/heads/seven']), sha);
    }],
    ['its checks: running, failed with the reason, passed', async () => {
      at2().checks = [{ id: 1, name: 'tests', status: 'in_progress' }]; assert.strictEqual((await fine(`A.gitPrStatus({ cwd: ${p} })`)).summary.overall, 'running');
      at2().checks = [{ id: 1, name: 'tests', status: 'completed', conclusion: 'failure', output: { title: 'one failed', summary: '', annotations_count: 1 } }]; assert.strictEqual((await fine(`A.gitPrStatus({ cwd: ${p} })`)).summary.overall, 'failed');
      const f = await fine(`A.gitPrFeedback({ cwd: ${p}, number: 1 })`); assert.ok(J(f.failed).includes('six is not seven'), J(f).slice(0, 400));
      at2().checks = [{ id: 1, name: 'tests', status: 'completed', conclusion: 'success' }]; const s = await fine(`A.gitPrStatus({ cwd: ${p} })`); assert.strictEqual(s.summary.overall, 'passed'); assert.strictEqual(s.pr.sha, sha);
    }],
    ['somebody\'s pull request is listed, its files are read', async () => {
      const l = await fine(`A.prList({ cwd: ${p} })`); assert.deepStrictEqual([l.prs.length, l.prs[0].title, l.prs[0].head], [1, 'Seven instead of six', 'seven']);
      const f = await fine(`A.prFiles({ cwd: ${p}, number: 1 })`); assert.deepStrictEqual(f.files.map((e) => [e.relPath, e.status, e.lines.map((n) => n.text)]), [['seven.js', 'added', ['module.exports = 7;']]]);
    }],
    ['it gets a folder of its own, and the open project stays as it is', async () => {
      git(['checkout', '-q', 'main']); const r = await asked(`A.prCheckout({ cwd: ${p}, number: 1 })`, { ms: 60000 }); assert.strictEqual(fs.readFileSync(path.join(r.path, 'seven.js'), 'utf8').trim(), 'module.exports = 7;'); assert.ok(!fs.existsSync(at('seven.js')));
    }],
    ['a review with a word on one line arrives there', async () => {
      await no(`A.prPostReview({ cwd: ${p}, number: 1, event: 'COMMENT', body: '', comments: [{ path: 'seven.js', line: 9, side: 'RIGHT', body: 'x' }] })`, /not in this pull request/);
      await asked(`A.prPostReview({ cwd: ${p}, number: 1, event: 'REQUEST_CHANGES', body: 'Nearly.', comments: [{ path: 'seven.js', line: 1, side: 'RIGHT', body: 'Why seven?' }] })`); assert.deepStrictEqual([at2().reviews[0].state, at2().notes[0].body, at2().notes[0].line], ['CHANGES_REQUESTED', 'Why seven?', 1]);
      git(['checkout', '-q', 'seven']); const f = await fine(`A.gitPrFeedback({ cwd: ${p}, number: 1 })`); assert.ok(J(f.comments).includes('Why seven?'));
    }],
    ['a merge with an old commit is refused, the right one goes in', async () => {
      const old = await yes(() => call(`A.gitMergePr({ cwd: ${p}, number: 1, method: 'squash', sha: '${'0'.repeat(40)}' })`)); assert.ok(old.ok === false && old.moved, J(old));
      await asked(`A.gitMergePr({ cwd: ${p}, number: 1, method: 'squash', sha: '${sha}' })`); assert.strictEqual(host.run('alice/walked', ['rev-parse', 'refs/heads/main']), sha); assert.strictEqual(at2().pulls[0].merged, 'squash');
    }],
    ['signed out, nothing of the host is known any more', async () => { await asked(`A.gitAccountRemove(${J(host.host)})`); await no(`A.gitIssues({ cwd: ${p} })`, /^Sign in to /); git(['checkout', '-q', 'main']); git(['remote', 'remove', 'origin']); }]);

  let server = null; let task = null;
  F('Sessions, cloud, sync, settings sync',
    ['a server of one\'s own: a wrong key is refused, the right one is paired', async () => {
      server = await madeUpServer(); const other = server.pairing.split(':').slice(0, 2).join(':') + ':' + Buffer.from(J({ u: server.base, t: server.token, f: 'a'.repeat(64) })).toString('base64url');
      await no(`A.cloudPair({ pairing: ${J(other)} })`, /fingerprint/); await asked(`A.cloudPair({ pairing: ${J(server.pairing)} })`); const s = await call('A.cloudStatus()'); assert.ok(s.online, J(s).slice(0, 300)); assert.ok(!J(s).includes(server.token), 'the page gets no token');
    }],
    ['a key is sent to it and taken back', async () => {
      const was = await call('A.getOrchestrator()'); await asked(`A.setOrchestrator({ providers: [{ id: 'far', name: 'Far away', baseURL: 'https://api.example.test/v1', model: 'made-up-2', apiKey: 'made-up-key-1234' }] })`);
      const l = await call('A.cloudListSendable()'); assert.ok(l && l.keys && l.keys.length, J(l).slice(0, 300)); assert.ok(!J(l).includes('made-up-key'), 'the page gets no key'); const id = l.keys[0].id; await asked(`A.cloudSendKeys({ ids: [${J(id)}] })`); assert.ok((await call('A.cloudStatus()')).keysSent.some((k) => k.id === id));
      const r = await asked(`A.cloudRevokeKey(${J(id)})`); assert.strictEqual(r.removed, 1); await asked(`A.setOrchestrator({ providers: ${J((was && was.providers) || [])} })`);
    }],
    ['a task runs there and its answer comes back into a chat', async () => {
      const r = await asked("A.cloudSubmitTask({ prompt: 'Count the oranges', permissions: { profile: 'read' } })"); const id = r.task.id;
      await until(async () => { const l = await fine('A.cloudListTasks()'); task = l.tasks.find((t) => t.id === id); return task && task.status === 'succeeded'; }, 'the task on the server', 20000);
      await call('A.cloudCollect()'); await until(async () => J(await call(`A.dbGetConv(${J(r.chatId)})`)).includes('The server did: '), 'its answer in the chat');
    }],
    ['a task is stopped there', async () => { const r = await asked("A.cloudSubmitTask({ prompt: 'Count slowly', permissions: { profile: 'read' } })"); await fine(`A.cloudCancelTask(${J(r.task.id)})`); await until(async () => { const l = await fine('A.cloudListTasks()'); const t = l.tasks.find((e) => e.id === r.task.id); return t && !/running|queued/.test(t.status); }, 'the end of it', 20000); }],
    ['a schedule is handed to it and taken back', async () => {
      const m = await asked(`A.createScheduledTask({ name: 'handed over', prompt: 'Count', schedule: { type: 'daily', time: '03:00' }, cron: '0 3 * * *', cwd: ${p} })`); const id = (m.task || m).id || (m.task || m).taskId;
      await asked(`A.cloudPushSchedules({ ids: [${J(id)}], permissions: { profile: 'read' } })`); assert.ok((await call('A.cloudStatus()')).pushed.includes(id)); await asked(`A.cloudUnpushSchedule(${J(id)})`); assert.ok(!(await call('A.cloudStatus()')).pushed.includes(id)); await asked(`A.deleteScheduledTask(${J(id)})`);
    }],
    ['chats are kept in step: a key for a second computer, and its end', async () => {
      await asked("A.cloudEnableSync({ deviceName: 'First' })"); const second = require('../../electron/cloud-crypto').generateKeyPair(); const inv = await asked(`A.cloudAddSyncDevice({ name: 'Second', publicKey: ${J(second.publicKey)} })`); assert.ok(inv.invitation && /^data:image/.test(inv.qr), J(inv).slice(0, 200));
      await fine('A.cloudSyncNow()'); const l = await fine('A.cloudListSyncDevices()'); const d = l.devices.find((e) => e.name === 'Second'); assert.ok(d, J(l).slice(0, 300)); await asked(`A.cloudRevokeSyncDevice(${J(d.id)})`); assert.ok(!(await fine('A.cloudListSyncDevices()')).devices.some((e) => e.id === d.id && !e.revoked)); await asked('A.cloudDisableSync({})');
    }],
    ['unpaired, the server is forgotten', async () => { await asked('A.cloudUnpair({})'); await no('A.cloudListTasks()', /No server is paired/); server.close(); }]);
  return stops;
};
