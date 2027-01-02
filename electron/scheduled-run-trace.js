'use strict';
// What an automation run tells the Automations page and its saved session:
// a plain-words progress line, the model that answered, and the tools it used.

// One short plain-words line for the Automations page while a run is going.
function scheduledProgressNote(evt) {
  if (!evt) return '';
  if ((evt.type === 'model' || evt.type === 'route') && evt.model) return 'Working with ' + String(evt.model).split('::').pop();
  if (evt.type === 'delta' && evt.text) return 'Writing the result';
  if (evt.type !== 'tool' && evt.type !== 'tool_start') return '';
  const n = String(evt.name || '');
  const a = evt.args && typeof evt.args === 'object' ? evt.args : {};
  const raw = a.file_path || a.path || a.command || a.pattern || a.query || a.url || (typeof evt.args === 'string' ? evt.args : '');
  const arg = String(raw || '').replace(/\s+/g, ' ').trim();
  const short = /[\\/]/.test(arg) && !/\s/.test(arg) ? arg.split(/[\\/]/).filter(Boolean).slice(-2).join('/') : arg.slice(0, 70);
  const verb = /^(read|view|cat|open_file)/i.test(n) ? 'Reading'
    : /^(edit|multiedit|write|create_file|replace|apply_patch|str_replace)/i.test(n) ? 'Editing'
      : /^(bash|run_command|shell|exec|terminal)/i.test(n) ? 'Running'
        : /^(grep|glob|search|find|list_dir|ls)/i.test(n) ? 'Searching'
          : /^(webfetch|websearch|web_search|fetch|browser_|ext_browser)/i.test(n) ? 'Browsing'
            : 'Using ' + n.replace(/^mcp__/, '').replace(/__/g, ' · ');
  if (short) return `${verb} ${short}`;
  // No argument yet (a CLI announces a call before its arguments arrive).
  return ({ Reading: 'Reading a file', Editing: 'Editing a file', Running: 'Running a command', Searching: 'Searching the folder', Browsing: 'Using the browser' })[verb] || verb;
}

// Told to the model at the start of every automation run. Without it a model
// behaves as in a chat: it starts a background job and promises to "report
// once it finishes", or asks a question — and nobody is there for either.
function unattendedNote(permMode) {
  const lines = [
    '[Automation run — unattended. Nobody is watching and there is no later turn.',
    'Do the whole job now and put the complete result in this reply.',
    'Do not start background jobs, do not ask questions, and do not say you will report later: wait for every command to finish first.',
  ];
  if (permMode === 'plan') lines.push('This run is read-only: do not change files. Your reply is the report itself — do not write a plan file or ask to leave plan mode.');
  return lines.join(' ') + ']\n\n';
}

// Record a model or tool event from the agent loop into a run's trace. The loop
// reports `model`, `tool` and `toolResult`; older names are accepted as well.
function recordScheduledEvent(evt, state) {
  if (!evt) return;
  if (evt.ownComputer === true) state.localModel = true; // part of it was written by a model on this computer: the saved chat says so
  // finalOut: the text written after the last tool call, i.e. the answer rather than the
  // "Waiting for … to finish." narration before a command (item 46f's finished alert uses it).
  // A sub-agent's (or a Swarm worker's / Supervisor's) own words stream through the same emit, tagged
  // `subagent`; they reach the run as the tool's result, so they are not part of the run's answer
  // (round 46f-10, 5 Dec: the alert read "Sub-agent (mock) here: … report.Done (mock model)…").
  if (evt.type === 'delta' && evt.text) {
    if (evt.subagent) return;
    state.out += evt.text; state.finalOut = (state.finalOut || '') + evt.text; return;
  }
  if ((evt.type === 'model' || evt.type === 'route') && evt.model) {
    state.usedModel = evt.model;
    state.sawModel = true;
    if (evt.autoRouted) state.autoRouted = evt.autoRouted;
    return;
  }
  if (evt.type === 'tool' || evt.type === 'tool_start') {
    // CLI providers announce a call twice (start, then with arguments).
    const known = evt.id && state.toolTraces.find((t) => t.id === evt.id);
    if (known) { if (evt.args && Object.keys(evt.args).length) known.args = evt.args; return; }
    if (!evt.subagent) state.finalOut = ''; // a sub-agent's call (even one still running in the background) is not the run's own
    state.toolTraces.push({ id: evt.id || ('t' + state.toolTraces.length), name: evt.name, args: evt.args, status: 'running', at: Date.now() });
    return;
  }
  if (evt.type === 'toolResult' || evt.type === 'tool_end') {
    const hit = state.toolTraces.find((t) => (evt.id && t.id === evt.id)) || [...state.toolTraces].reverse().find((t) => t.status === 'running' && (!evt.name || t.name === evt.name));
    if (hit) {
      hit.status = (evt.isError || evt.error) ? 'error' : 'done';
      hit.output = evt.result != null ? String(evt.result).slice(0, 800) : '';
    }
  }
}

// An automation's model picked from a signed-in account, as the Automations page saves it:
// `account:<provider>:<account>::<model>` (e.g. account:antigravity:agy::gemini-3.8-flash-high).
// The provider part itself holds a colon, so it is everything up to the first "::".
function parseAccountModel(id) {
  const m = /^account:(.+?)::(.+)$/.exec(String(id || '').trim());
  if (!m || !m[1].trim() || !m[2].trim()) return null;
  return { oauthProvider: m[1].trim(), model: m[2].trim() };
}

module.exports = { scheduledProgressNote, unattendedNote, recordScheduledEvent, parseAccountModel };
