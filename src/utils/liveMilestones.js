// The steps of the live progress card when the agent keeps no checklist of its own: they come
// from what the turn really did. Hand-test fault F18 (4 Dec): a turn that only called one MCP
// tool showed "Write & update project files ✓" and "Verify & run commands", though nothing was
// written and no command ran. A step now shows only once the turn has done that kind of work.
// Item 81 F33 (hand test 4 Dec, 17:32): a direct Bash call answered No on the Allow card left
// "Run commands (1)" ticked green while the chat's own row said "Not run". A call the user refused
// is counted as not run, and a step whose calls were all refused gets its own mark ('skipped').
import { declinedResult } from './agentTerminals.js';

const READ = /^(Read|Glob|Grep|LS|ListDir)$/i;
const EDIT = /^(Write|Edit|MultiEdit|StrReplace|Artifact|NotebookEdit)$/i;
const COMMAND = /^(Bash|PowerShell|Shell|run_command)$/i;
const AGENT = /^(Task|Agent)$/i;
const OTHER_TOOL_SKIP = /^(Read|Glob|Grep|LS|ListDir|TodoWrite|Write|Edit|MultiEdit|StrReplace|Artifact|NotebookEdit)$/i;

const isEnded = (a) => a.status === 'done' || a.status === 'error' || a.status === 'killed' || a.status === 'stopped';
const refused = (t) => Boolean(t) && t.status === 'error' && declinedResult(t.result || t.error);

// One step for one kind of work: "Run commands (2)", "Run commands (1 · 1 not run)" while one ran
// and one was refused, or "Commands not run (1)" once every call of that kind was refused.
function workStep(rows, streamingThis, label, idleLabel, notLabel, notWord) {
  const busy = rows.some((t) => t.status === 'running') || Boolean(streamingThis);
  const no = rows.filter(refused).length;
  const rest = rows.length - no;
  let content;
  if (!rows.length) content = idleLabel;
  else if (!no) content = `${label} (${rows.length})`;
  else if (!rest && !busy) content = `${notLabel} (${no})`;
  else content = `${label} (${[rest ? String(rest) : '', `${no} ${notWord}`].filter(Boolean).join(' · ')})`;
  const status = busy ? 'in_progress' : (rows.length && !rest ? 'skipped' : 'completed');
  return { content, status };
}

/**
 * @returns {{ content: string, status: 'completed'|'in_progress'|'pending'|'skipped' }[] | null}
 */
export function liveMilestones({ tools = [], subAgents = [], swarmInfo = null, streamingTool = null, streaming = false } = {}) {
  tools = tools || [];
  subAgents = subAgents || [];
  if (!streaming || (tools.length === 0 && subAgents.length === 0 && !swarmInfo)) return null;
  const name = (t) => String((t && t.name) || '');
  const readCount = tools.filter((t) => READ.test(name(t))).length;
  const editRows = tools.filter((t) => EDIT.test(name(t)));
  const commandRows = tools.filter((t) => COMMAND.test(name(t)));
  // An Agent (or Task) call hands work to a helper: the group header says "delegated 1 task"
  // (item 81 F32), so the card says so too instead of "Use tools (1)" (F33).
  const agentRows = tools.filter((t) => AGENT.test(name(t)));
  const otherRows = tools.filter((t) => !OTHER_TOOL_SKIP.test(name(t)) && !COMMAND.test(name(t)) && !AGENT.test(name(t)));
  const stName = name(streamingTool);
  const streamingEdit = EDIT.test(stName);
  const streamingCommand = COMMAND.test(stName);
  const streamingAgent = AGENT.test(stName);
  const streamingOther = Boolean(stName) && !OTHER_TOOL_SKIP.test(stName) && !COMMAND.test(stName) && !streamingAgent;

  const items = [];
  items.push({
    content: readCount > 0 ? `Inspect workspace & context (${readCount} reads)` : 'Inspect workspace & context',
    status: tools.length > 0 || subAgents.length > 0 ? 'completed' : 'in_progress',
  });
  // Swarm: workers write the files and the supervisor runs the checks.
  if (swarmInfo) {
    const workers = subAgents.filter((a) => a.role !== 'supervisor' && a.key !== 'supervisor');
    const workersDone = workers.length > 0 && workers.filter(isEnded).length === workers.length;
    const phase = swarmInfo.phase || 'planning';
    const reviewing = phase === 'review';
    const done = phase === 'done';
    items.push({ content: `Run Swarm workers (${workers.filter((a) => a.status === 'done').length}/${workers.length || swarmInfo.taskCount || 0})`, status: workersDone || reviewing || done ? 'completed' : 'in_progress' });
    items.push({ content: "Merge workers' changes", status: done || reviewing ? 'completed' : (workersDone ? 'in_progress' : 'pending') });
    items.push({ content: 'Supervisor review & tests', status: done ? 'completed' : (reviewing || workersDone ? 'in_progress' : 'pending') });
    return items;
  }
  if (subAgents.length > 0) {
    const doneCount = subAgents.filter((a) => a.status === 'done').length;
    const anyActive = subAgents.some((a) => ['running', 'working', 'queued', 'waiting'].includes(a.status));
    items.push({ content: `Run sub-agents (${doneCount}/${subAgents.length})`, status: anyActive ? 'in_progress' : 'completed' });
  } else if (agentRows.length > 0 || streamingAgent) {
    items.push(workStep(agentRows, streamingAgent, 'Delegate tasks', 'Delegate tasks', 'Tasks not delegated', 'not delegated'));
  }
  if (editRows.length > 0 || streamingEdit) {
    items.push(workStep(editRows, streamingEdit, 'Write & update files', 'Write & update project files', 'Files not written', 'not written'));
  }
  if (commandRows.length > 0 || streamingCommand) {
    items.push(workStep(commandRows, streamingCommand, 'Run commands', 'Run commands', 'Commands not run', 'not run'));
  }
  if (otherRows.length > 0 || streamingOther) {
    items.push(workStep(otherRows, streamingOther, 'Use tools', 'Use tools', 'Tools not used', 'not used'));
  }
  // After files changed and before any command ran, the checks are still to come.
  const changedFiles = editRows.some((t) => !refused(t)) || streamingEdit;
  if (changedFiles && commandRows.length === 0 && !streamingCommand) {
    items.push({ content: 'Run tests & verify build', status: 'pending' });
  }
  return items;
}
