'use strict';
// Owner, 7 Dec 2026: "see i sent message what is the update and it is not answering", "but at least it
// suppose to reply right?", then "any model i choose even orcastrator or swarm mode i should get answer
// in the middle of work".
// A note sent while the agent works reaches the agent late: Akron's own API loop reads it at its next step,
// but a CLI model (Claude Code, Codex, Antigravity, Cursor, OpenCode) gets the whole job as ONE step and
// sees the note only when the job ends, and one step can be a two-hour download. So Akron answers every
// note itself, at once, from what it sees of the run (no model, no tokens): what is running and for how
// long, what is growing, what each team member is doing, the agent's latest sentence, how many steps are
// done, and when the agent itself will read the note.
const { fmtSince } = require('./quiet-watch');

const STATUS_RE = /\b(update|status|progress|eta|how long|how much longer|what('?s| is) (happening|going on)|where are (you|we)|what are you doing|what('?s| is) (it|the agent|the team) doing|still (working|running|there)|are you (stuck|there|alive|working)|any news|done yet|finished\??)\b|^\s*\?+\s*$/i;

function isStatusQuestion(note) {
  const s = String(note || '').trim();
  return s.length > 0 && s.length <= 160 && STATUS_RE.test(s);
}

/** A one-line name for a step: the first line of a command that is not a VAR=value line. */
function stepLabel(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  let cmd = [a.command, a.cmd, a.CommandLine, a.commandLine, a.script].find((v) => v != null);
  if (Array.isArray(cmd)) cmd = cmd[cmd.length - 1];
  if (typeof cmd === 'string' && cmd.trim()) {
    const lines = cmd.split('\n').map((l) => l.replace(/\\\s*$/, '').trim()).filter(Boolean);
    const line = lines.find((l) => !/^[A-Za-z_][A-Za-z0-9_]*=\S*$/.test(l) && !/^#/.test(l)) || lines[0] || '';
    return `running \`${line.length > 90 ? line.slice(0, 89) + '…' : line}\``;
  }
  const what = a.path || a.file_path || a.TargetFile || a.url || a.query || a.pattern || a.description || a.prompt || '';
  const n = String(name || 'a tool').replace(/^mcp__akron__/, '');
  return `${n}${what ? ' ' + String(what).replace(/\s+/g, ' ').slice(0, 80) : ''}`;
}

const hasArgs = (a) => Boolean(a && typeof a === 'object' && Object.keys(a).length);

// createBusyReply({ emit, now, provider, cliHint }) → { see(evt), reply(note, { queued }) → text }
// provider() → the run's model row; cliHint() (tests) → true for a CLI model, false for Akron's own loop, null when unknown.
function createBusyReply({ emit, now = () => Date.now(), provider = null, cliHint = null, run = null } = {}) {
  // Before the first step, the run's model says which loop runs it (a CLI model or Akron's own).
  const isCli = cliHint || (() => { try { return provider ? require('./cli-runner').isCliProvider(provider()) : null; } catch (_) { return null; } });
  const startedAt = now();
  const running = new Map(); // the chat's own agent: tool id -> { name, args, at, note }
  const team = new Map(); // worker id -> { name, role, status, step, stepAt, progress }
  let done = 0;
  let ownLoop = false; // Akron's own loop marks its tool events with the permission mode
  let cliTools = false;
  let said = ''; // the agent's text so far (tail)
  let ended = false;
  let swarm = false; // a Swarm run has a Supervisor; helper agents of a single model do not

  const worker = (evt) => {
    const key = String(evt.agentId || evt.subagent || evt.id || evt.name || 'agent');
    if (!team.has(key)) team.set(key, { name: String(evt.name || evt.subagent || key), role: '', status: 'running', step: '', stepAt: 0, progress: '' });
    return team.get(key);
  };

  const see = (evt) => {
    if (!evt || typeof evt !== 'object') return;
    if (evt.type === 'done' || evt.type === 'complete' || evt.type === 'cancelled') {
      if (!evt.subagent) { running.clear(); ended = true; }
      return;
    }
    if (evt.type === 'subagent') {
      if (evt.role === 'supervisor' || evt.id === 'supervisor') swarm = true;
      const w = worker(evt);
      if (evt.name) w.name = String(evt.name);
      w.role = String(evt.jobRole || evt.role || w.role || '');
      w.status = String(evt.status || w.status);
      if (evt.progress) w.progress = String(evt.progress).replace(/\s+/g, ' ').slice(0, 120);
      return;
    }
    if (evt.subagent) { // a team member's (or the Supervisor's) own tool calls
      const w = worker(evt);
      if (evt.type === 'tool' && (hasArgs(evt.args) || !w.step)) { w.step = stepLabel(evt.name, evt.args); w.stepAt = w.stepAt && w.lastToolId === evt.id ? w.stepAt : now(); w.lastToolId = evt.id; }
      if (evt.type === 'toolResult') { done += 1; }
      return;
    }
    if (evt.type === 'tool' && evt.id) {
      if (evt.mode !== undefined) ownLoop = true; else cliTools = true;
      const known = running.get(evt.id);
      // Claude Code names the step first and sends its input a moment later on the same id (hand test, 7 Dec:
      // the answer said "Bash" instead of the command), so a later event fills the arguments in.
      if (!known) running.set(evt.id, { name: evt.name, args: evt.args, at: now(), note: '' });
      else if (hasArgs(evt.args)) { known.args = evt.args; if (evt.name) known.name = evt.name; }
      return;
    }
    if (evt.type === 'toolStream' && evt.phase === 'quiet' && running.has(evt.id)) { running.get(evt.id).note = String(evt.note || ''); return; }
    if (evt.type === 'toolResult' && running.has(evt.id)) { running.delete(evt.id); done += 1; return; }
    if (evt.type === 'delta' || evt.type === 'text') { said = (said + String(evt.text || evt.delta || '')).slice(-600); }
  };

  const lastSentence = () => {
    const lines = said.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).filter((l) => l && !/^You, while it was working/.test(l) && !/^Akron:/.test(l));
    const l = lines[lines.length - 1] || '';
    return l.length > 160 ? l.slice(0, 159) + '…' : l;
  };

  // answerOnly: a status question sent with a plain Enter is answered here and never reaches the agent,
  // so the answer does not say when the agent reads it (hand test of 1.7.71, 7 Dec).
  const reply = (note, { queued = false, answerOnly = false, member = false } = {}) => {
    if (ended) return '';
    // SwoopDive is at work in this turn and listens (swoopdive-drive.js): the note is in its job at once, whichever model runs the turn.
    const heard = !queued && !member && (() => { try { return run.pauseCtrl.heardNow() === true; } catch (_) { return false; } })();
    if (heard && !answerOnly && !isStatusQuestion(note)) { const text = 'Got it. SwoopDive takes this into the job now.'; try { emit({ type: 'busyReply', text }); } catch (_) {} return text; }
    const t = now();
    const parts = [];
    const steps = [...running.values()].sort((x, y) => x.at - y.at);
    const cur = steps[0];
    const busyTeam = [...team.values()].filter((w) => !/^(done|stopped|error|killed)$/.test(w.status));
    if (cur) {
      parts.push(`Working on: ${stepLabel(cur.name, cur.args)}, for ${fmtSince(t - cur.at)}.`);
      // "No output for 37m · UD-IQ2_S 6.70 GB, +3.9 MB/s · CPU 2%": keep what it shows, not the quiet time.
      const seen = cur.note.split(' · ').filter((p) => p && !/^No output for /.test(p));
      if (seen.length) parts.push(`Right now: ${seen.join(' · ')}.`);
    }
    if (busyTeam.length) {
      const rows = busyTeam.slice(0, 4).map((w) => {
        const what = w.step ? `${w.step}${w.stepAt ? ` (${fmtSince(t - w.stepAt)})` : ''}` : (w.progress || w.status);
        return `${w.name}${w.role && w.role !== 'worker' ? ` (${w.role})` : ''}: ${what}`;
      });
      parts.push(`Team: ${rows.join('; ')}${busyTeam.length > 4 ? `; and ${busyTeam.length - 4} more` : ''}.`);
    }
    if (!cur && !busyTeam.length) parts.push(`Working, ${fmtSince(t - startedAt)} into this turn.`);
    const last = lastSentence();
    if (last) parts.push(`Latest from the agent: "${last}"`);
    if (done) parts.push(`${done} step${done === 1 ? '' : 's'} done so far.`);
    // When the agent itself reads the note.
    let when;
    if (heard) when = 'SwoopDive hears you while it works.';
    else if (swarm) when = 'The team hears your note now; the Supervisor takes it at its next step.';
    else if (!ownLoop && !cliTools && (() => { try { return isCli() === false; } catch (_) { return false; } })()) when = 'The agent reads your note at its next step.'; // no step yet: the run's model says which loop it is
    else if (ownLoop && !cliTools) when = cur && t - cur.at > 20000 ? 'The agent reads your note when this step ends; press Stop if it should stop and answer now.' : 'The agent reads your note at its next step.';
    else when = 'This model runs the whole job in one go, so it reads your note when the job ends; press Stop if it should stop and answer now.';
    if (queued) when = 'It is queued and starts as its own turn when this job ends (Cmd/Ctrl+Enter tells the agent now instead).';
    if (!answerOnly) parts.push(isStatusQuestion(note) ? when : `Got your ${queued ? 'message' : 'note'}. ${when}`);
    const text = parts.join(' ');
    try { emit({ type: 'busyReply', text }); } catch (_) {}
    return text;
  };
  return { see, reply };
}

module.exports = { createBusyReply, isStatusQuestion, stepLabel };
