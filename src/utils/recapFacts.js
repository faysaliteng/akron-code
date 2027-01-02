// What the assistant really did in its last reply, for the recap under it.
// The recap writer (Akron Tiny, or the selected model) used to see only the chat
// text. On 2 Dec 2026 a run was stopped after writing primes.py, and the recap
// said "Created primes.py and notes.md, ran the script, and added the result":
// it summarised what the user ASKED for. The facts below come from the tool
// calls themselves, and a summary that names a file nobody touched is dropped.
import { stripEchoedTrace } from './traceSummary.js';

function argsOf(t) {
  const a = t && t.args;
  if (a && typeof a === 'object') return a;
  if (typeof a === 'string') { try { const j = JSON.parse(a); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; } }
  return {};
}

const base = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

// A team's workers keep their own tool log ({ name, arg: path or command }):
// after a team run the recap said "no files were changed" because only the
// main agent's calls were read.
function teamTools(msg) {
  const out = [];
  for (const a of (Array.isArray(msg && msg.subAgents) ? msg.subAgents : [])) {
    const log = a && a.progress && Array.isArray(a.progress.log) ? a.progress.log : [];
    for (const e of log) {
      if (!e || e.kind !== 'tool') continue;
      const name = String(e.name || '');
      const arg = String(e.arg || '');
      // The log holds one line per step, whatever the step was: a letter's text, a patch or a database command of a tool
      // called "create…" or "apply…" is no file name. One path is: no spaces, and a slash or an ending.
      const file = /write|edit|create|patch|replace|apply/i.test(name);
      if (file && !(/^[^\s"'<>|*?]{1,200}$/.test(arg) && /[\\/]|\.\w{1,8}$/.test(arg))) continue;
      out.push({ name, status: e.done ? 'done' : (a.status === 'running' ? 'running' : 'done'), args: file ? { file_path: arg } : { command: arg } });
    }
  }
  return out;
}

// File names a report mentions ("1 file changed in the folder, not committed (textutil.py)").
const FILE_RE = /\b[\w.-]+\.(?:py|js|mjs|cjs|ts|jsx|tsx|md|json|css|scss|html|go|rs|java|kt|rb|php|sh|ya?ml|toml|txt|sql|c|cc|cpp|h|swift)\b/gi;

export function recapFacts(msg) {
  const tools = [...(Array.isArray(msg && msg.tools) ? msg.tools : []), ...teamTools(msg)];
  const changed = [];
  const ran = [];
  const reports = [];
  const rawReports = [];
  let unfinished = false;
  for (const t of tools) {
    if (!t) continue;
    if (t.status === 'running' || t.status === 'stopped') unfinished = true;
    const a = argsOf(t);
    const name = String(t.name || '');
    // A team run or a host action (Swarm: a team, best-of-N, its apply) does its work out of
    // sight: its own report says what changed. Read as "no files changed", the recap called a
    // best-of-N apply that changed textutil.py a no-op (3 Dec, item 38b).
    if (/^(swarm|task|agent|team|delegate)$/i.test(name)) {
      const r = typeof t.result === 'string' ? t.result : (t.result && typeof t.result.text === 'string' ? t.result.text : '');
      // The Swarm tool's result opens with a header line ("SWARM PRESET best-of-n COMPLETE").
      const body = r.replace(/^\s*SWARM\b[^\n]*\n+/i, '');
      if (body.trim()) {
        rawReports.push(body);
        reports.push(body.replace(/\s+/g, ' ').trim().slice(0, 300));
        // A best-of-N run changes only the candidates' worktrees, not the folder.
        if (/\b(changed|applied|wrote|created|edited|modified|merged)\b/i.test(r) && !/Nothing is in your folder yet/i.test(r)) {
          for (const f of r.match(FILE_RE) || []) { const b = base(f); if (b && !changed.includes(b)) changed.push(b); }
        }
      }
      continue;
    }
    // Argument names differ by CLI too (Antigravity: TargetFile, CommandLine).
    const file = a.file_path || a.filePath || a.path || a.target_file || a.TargetFile || a.AbsolutePath || a.file || '';
    const cmd = a.command || a.cmd || a.CommandLine || a.commandLine || '';
    if (/write|edit|create|patch|replace|apply/i.test(name) && file) {
      const b = base(file);
      if (b && !changed.includes(b)) changed.push(b);
    } else if (/bash|shell|exec|terminal|run/i.test(name) && cmd) {
      ran.push(String(cmd).replace(/\s+/g, ' ').trim().slice(0, 80));
    }
  }
  const parts = [];
  if (changed.length) parts.push('changed ' + changed.slice(0, 12).join(', '));
  if (ran.length) parts.push('ran ' + ran.slice(-4).join(' | '));
  if (reports.length) parts.push('a team or host action reported: "' + reports.slice(-2).join(' | ') + '"');
  const text = parts.length ? parts.join('; ') : 'no files changed and no commands run';
  // Only a host action ran (a best-of-N apply, a refusal): its own first sentence is the summary.
  // A small recap model paraphrased "not committed" as "committing changes" (item 38b, 3 Dec).
  // The main agent's own calls decide it; the candidates' or workers' tool logs are theirs.
  const ownTools = Array.isArray(msg && msg.tools) ? msg.tools : [];
  const hostOnly = reports.length > 0 && ownTools.every((t) => !t || /^(swarm|task|agent|team|delegate)$/i.test(String(t.name || '')));
  const firstSentence = (r) => { const m = /^(.+?[.!?])(?=\s|$)/.exec(String(r || '').trim()); return (m ? m[1] : String(r || '').trim()).slice(0, 300); };
  // A best-of-N run: who tried, who judged, and that nothing is in the folder yet (a model summary
  // said the worktrees "were then removed", which happens only on apply; item 38b).
  const bonSummary = (raw) => {
    const n = /^BEST-OF-(\d+):/m.exec(raw);
    if (!n) return '';
    const w = /Judge \(([^,)]+)[^)]*\): (c\d+)\b/.exec(raw);
    return `${n[1]} candidates did the task, each in its own worktree${w ? `; the judge, ${w[1].trim()}, picked ${w[2]}` : '; the judge gave no clear pick'}. Nothing is in your folder until you apply one.`;
  };
  const lastRaw = rawReports[rawReports.length - 1] || '';
  return {
    changed,
    ran,
    unfinished,
    reports,
    hostSummary: hostOnly ? (bonSummary(lastRaw) || firstSentence(reports[reports.length - 1])) : '',
    text,
    // Said when the run was stopped: built from the facts, never from a model.
    stoppedSummary: unfinished ? `Stopped before finishing. ${changed.length ? 'Changed so far: ' + changed.slice(0, 6).join(', ') + '.' : 'No files were changed.'}` : '',
  };
}

// Akron Tiny runs on Akron's server: of a command it gets the well-known name only ("npm test"), never the command
// itself, and of a team's report nothing but that there was one.
const KNOWN_PROGRAMS = new Set('npm npx pnpm yarn bun node deno tsc vite webpack eslint prettier jest vitest mocha playwright cypress python python3 pip pip3 uv poetry pytest ruff mypy black cargo rustc go make cmake ninja gcc clang java javac mvn gradle gradlew dotnet msbuild ruby bundle rake rails php composer swift xcodebuild flutter dart git gh docker docker-compose podman kubectl helm terraform ansible curl wget ssh scp rsync ls dir cat head tail grep rg find sed awk sort wc diff mkdir rm rmdir cp mv touch chmod ln tar zip unzip brew apt apt-get dnf winget choco ffmpeg sqlite3 psql mysql redis-cli mongosh bash sh zsh pwsh powershell'.split(' '));
const KNOWN_TASKS = new Set('test build install lint start run check format commit push pull fetch clone status diff log add merge rebase checkout up down apply'.split(' '));
export function commandNames(ran) {
  const names = [];
  let others = 0;
  for (const cmd of (Array.isArray(ran) ? ran : [])) {
    // "cd app && NODE_ENV=test npm test": the first known program of the line.
    let hit = '';
    for (const piece of String(cmd || '').split(/&&|\|\||[;|]/)) {
      const words = piece.trim().replace(/^(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+|sudo\s+|time\s+)*/, '').split(/\s+/);
      const name = (words[0] || '').replace(/^["']|["']$/g, '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
      if (!KNOWN_PROGRAMS.has(name)) continue;
      hit = name + (KNOWN_TASKS.has(words[1]) ? ` ${words[1]}` : '');
      break;
    }
    if (!hit) others += 1; else if (!names.includes(hit)) names.push(hit);
  }
  const shown = names.slice(-4);
  if (!shown.length) return others === 1 ? 'a command' : (others ? `${others} commands` : '');
  return shown.join(', ') + (others ? ' and other commands' : '');
}
function briefText(facts) {
  const parts = [];
  if (facts.changed && facts.changed.length) parts.push('changed ' + facts.changed.slice(0, 12).join(', '));
  if (facts.ran && facts.ran.length) parts.push('ran ' + commandNames(facts.ran));
  if (facts.reports && facts.reports.length) parts.push('a team did part of the work');
  return parts.length ? parts.join('; ') : 'no files changed and no commands run';
}

/** The block the recap writer reads after the conversation. `brief`: for Akron Tiny, without the commands and reports. */
export function factsBlock(facts, { brief = false } = {}) {
  if (!facts) return '';
  return `\n\nACTIONS (what the assistant really did; claim nothing else): ${brief ? briefText(facts) : facts.text}${facts.unfinished ? '\nThe user stopped this run before it finished.' : ''}`;
}

/** A text the app wrote itself: a command's output (/diff, /help), a shortened chat's digest, a teammate's check-in. */
export const appWrote = (m) => Boolean(m && (m.note || m.compactedDigest || m.checkin));

/**
 * What the recap's writer reads of the last exchange: `recent` for the chat's own model, `recentBrief` for Akron Tiny, which
 * runs on Akron's server. That one gets of the request only the person's own words (a command's text can hold a file, an
 * automation the event that started it), the reply, and of its steps the names of files and programs. `ownComputer`: nothing
 * goes there, for a reply was written by a model on this computer, or nobody knows by which.
 */
export function recapTexts(messages, facts) {
  let from = messages.length - 1;
  while (from > 0 && messages[from].role !== 'user') from -= 1;
  const turn = messages.slice(Math.max(0, from)).slice(-3).filter((m) => m && !appWrote(m));
  const said = (list) => list.map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${stripEchoedTrace(String(m.content || '')).slice(0, 2500)}`).join('\n\n');
  const asked = from >= 0 ? messages[from] : null;
  return {
    recent: said(turn) + factsBlock(facts),
    recentBrief: said(turn.filter((m) => m.role !== 'user' || m.own)) + factsBlock(facts, { brief: true }),
    ownComputer: turn.some((m) => m.role !== 'user' && (m.localModel || !m.model)),
    userAsked: asked && asked.role === 'user' ? String(asked.content || '') : '',
  };
}

/**
 * Keep a summary only when every file it names was really touched, or at least
 * named by the assistant (not just by the user's request). '' otherwise.
 */
// A guess at what the user will do next is not a summary of what was done
// ("The user's next step is to add a unittest file", "Next steps depend on…"; item 38b).
const NEXT_STEP_RE = /^(?:the user(?:'s|’s)? (?:next step|next action|may|might|can|could|will|wants?|now)|next steps?\b|the next step\b)/i;
// "The user asked for a plain status update without changes." restates the request, which the
// Summary never does (3 Dec 16:08, item 38b): such sentences are dropped.
// "The user then asked for the file path, which Akron provided." (3 Dec 17:27, 38b check 29): a word
// such as "then" or "also" may stand between.
const ABOUT_REQUEST_RE = /\b(?:the\s+)?user(?:'s)?\s+(?:(?:then|also|just|now|later|first|again|initially|originally|further)\s+)?(?:asked|wants?|wanted|requested|request|said|would like|is|was|has|had|needs?|can|may|might|will|should|next|input|reply|response|turn)\b/i;
// "…, then listed no actions taken." (3 Dec 17:06, 38b check 27, after a turn that read two files)
// says nothing: the clause goes, and a sentence that was only that goes too.
const NO_ACTION_RE = /\s*[,;]?\s*(?:\b(?:and|then)\s+)?(?:\b(?:listed|reported|took|performed|noted|with)\s+)?\bno (?:further |other )?actions?\b(?:\s+(?:(?:were|was|being)\s+)?(?:taken|needed|performed|required))?/gi;
export function stripNextStepGuess(summary) {
  const parts = String(summary || '').split(/(?<=[.!?])\s+/)
    .map((p) => p.replace(NO_ACTION_RE, '').replace(/\s+([.!?])$/, '$1').trim())
    .filter((p) => p && !/^[.!?,;:\s]+$/.test(p));
  const kept = parts.filter((p) => !NEXT_STEP_RE.test(p) && !ABOUT_REQUEST_RE.test(p));
  return (kept.length ? kept : []).join(' ');
}

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'in', 'on', 'and', 'or', 'it', 'me', 'my', 'is', 'are', 'for', 'with', 'this', 'that', 'then', 'all', 'you', 'your', 'i']);
const words = (t) => new Set(String(t || '').toLowerCase().replace(/[^a-z0-9_.\-\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)));
/** "Next step: verify the applied changes." → "Verify the applied changes" (a chip is already a next step). */
export function tidyChip(s) {
  const t = String(s || '').replace(/^\s*(?:next\s+steps?|suggestion|follow[- ]up)\s*[:\-–]\s*/i, '').replace(/[.。]\s*$/, '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

// A chip is a message the user could send. One written about the user or the assistant ("Confirm
// the user's intent", seen 3 Dec 15:34) is a note, not a prompt (item 38b).
// "Ensure the changes are consistent with the project's intended state" (3 Dec 15:49) says nothing
// you could act on; a chip names something to do.
const VAGUE_CHIP_RE = /^(?:ensure|make sure|double[- ]check (?:everything|that)|check (?:if|whether) (?:there (?:are|is) any|everything)|confirm (?:that )?everything|consider\b|review (?:the|all) (?:full |overall )?(?:changes|state|status|git status)\b)/i;
// "The change isn't committed" (3 Dec 16:18) reports a fact; a chip asks for something.
const STATEMENT_RE = /^(?:the|this|it|there|that|nothing|no)\b[^?]*\b(?:is|isn't|is not|are|aren't|was|wasn't|has|hasn't|have|haven't)\b[^?]*$/i;
const NOT_A_PROMPT_RE = /\b(?:the\s+user|user's|the\s+assistant|assistant's)\b/i;
// A tool call or other markup the helper model wrote instead of prompts is no chip. 18 Dec 08:10,
// Opus 5.5 through a third-party gateway answered the recap call with
// "<list_files>\n<recursive>true</recursive>\n</list_files>", and two chips read "<list_files>" and
// "<recursive>true</recursive>". A line that starts with a tag, a code fence or JSON is never a prompt.
const MARKUP_CHIP_RE = /^(?:<\/?[a-z_][\w:.-]*(?:\s[^<>]*)?\/?>|```|[{[]\s*["{[]|<\?|<!)/i;
/** Suggestions that only repeat the request just done, or that talk about the user, are dropped (item 38b). */
export function dropEchoes(items, userText, done = []) {
  const u = words(userText);
  // A chip that repeats a command the turn already ran ("Run git check-ignore on notes.txt") is no next step.
  const ranWords = (Array.isArray(done) ? done : []).map(words).filter((w) => w.size);
  const repeatsRun = (w) => ranWords.some((r) => { let c = 0; for (const x of w) if (r.has(x)) c += 1; return w.size && c / w.size >= 0.6; });
  const ut = String(userText || '').toLowerCase().replace(/\s+/g, ' ').trim();
  return (Array.isArray(items) ? items : []).filter((it) => {
    const t = String(it || '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!t || MARKUP_CHIP_RE.test(t)) return false;
    if (NOT_A_PROMPT_RE.test(t) || VAGUE_CHIP_RE.test(t) || STATEMENT_RE.test(t)) return false;
    if (ut && t.length > 15 && (ut.includes(t) || t.includes(ut))) return false;
    const w = words(it);
    if (repeatsRun(w)) return false;
    if (!w.size || !u.size) return true;
    let common = 0;
    for (const x of w) if (u.has(x)) common += 1;
    return common / w.size < 0.75;
  });
}

// "The assistant updated the field…" reads like someone else talking about Akron (3 Dec 16:50,
// 38b check 26): a sentence that starts with that subject and a past-tense verb starts with the verb.
const ACTOR_RE = /(^|[.!?;]\s+)(?:the |this )?(?:ai assistant|assistant|ai|model|agent|bot)(?:\s+(?:has|have|had))?\s+(?=(?:\w+ed|ran|made|wrote|built|found|set|put|took|gave|did|kept|left|read|split|cut|sent|got|began|chose|drew|saw|tried|led|moved|used)\b)/gi;
export function dropActor(summary) {
  return String(summary || '')
    .replace(ACTOR_RE, (m, lead) => (lead.includes(';') ? lead : `${lead}\u0000`))
    .replace(/\u0000(\w)/g, (m, c) => c.toUpperCase())
    .replace(/\bthe assistant\b/gi, 'Akron');
}

export function groundSummary(summary, facts, assistantText) {
  const s = dropActor(stripNextStepGuess(String(summary || '').trim()));
  // Nothing left after the guesses are removed: a turn that did work still gets its facts
  // (3 Dec 16:18: an edit to app.js got chips but no Summary).
  if (!s) return factLine(facts);
  if (facts && facts.unfinished) return facts.stoppedSummary;
  // A summary that denies work the tools show ("…but no files were actually modified", 3 Dec 15:58)
  // gives way to the facts.
  if (facts && ((facts.changed && facts.changed.length && /\bno (?:files?|changes?)\b[^.]*\b(?:changed|modified|edited|written|made)\b/i.test(s))
    || (facts.ran && facts.ran.length && /\bno commands?\b[^.]*\b(?:run|ran|executed)\b/i.test(s)))) return factLine(facts);
  const named = s.match(/\b[\w-]+\.(?:py|js|mjs|cjs|ts|jsx|tsx|md|json|css|scss|html|go|rs|java|kt|rb|php|sh|ya?ml|toml|txt|sql|c|cc|cpp|h|swift|env|lock)\b/gi) || [];
  if (!named.length) return s;
  const seen = ((facts ? facts.changed.join(' ') + ' ' + facts.ran.join(' ') : '') + ' ' + String(assistantText || '')).toLowerCase();
  // A summary naming a file nobody touched is not shown; when the turn did work, a plain line of
  // what really happened takes its place (3 Dec 15:49: a turn that added lib/money.js and ran
  // npm run report got no Summary at all).
  return named.every((f) => seen.includes(f.toLowerCase())) ? s : factLine(facts);
}

/** "Changed money.js; ran npm run report." from the facts, or '' when nothing was done. */
export function factLine(facts) {
  if (!facts) return '';
  const parts = [];
  if (facts.changed && facts.changed.length) parts.push(`changed ${facts.changed.slice(0, 4).join(', ')}${facts.changed.length > 4 ? ` and ${facts.changed.length - 4} more` : ''}`);
  if (facts.ran && facts.ran.length) parts.push(`ran ${facts.ran.slice(-2).map((c) => c.split(';')[0].trim()).join(' and ')}`);
  if (!parts.length) return '';
  const t = parts.join('; ');
  return t.charAt(0).toUpperCase() + t.slice(1) + '.';
}
