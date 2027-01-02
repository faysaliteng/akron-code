// Slash commands, moved out of App.jsx (item 4: no source file over 3,000 lines).
// Built-ins are client-side; everything else is resolved against the SAME
// command files Claude Code reads (`.claude/commands/*.md`, bundled, user).
// Every command Claude Code 2.1.x ships is either implemented here, mapped to
// its GUI surface, or documented as GUI-EQ / N-A — never silently "unknown".
// `ctx` carries the App state and setters the commands use; none of them is
// reassigned here, so passing them by value behaves exactly as the closure did.
import { holdsAppText } from '../utils/ownWords.js';
import { STYLES, uid, usedTokens, resolveEffectiveContextWindow, effectiveUsageForConv, fmtTokens, estimateCost, fmtCost, msgText, priceFor, copyTextToClipboard, extractMessageText, nextShownTheme } from '../utils/appHelpers.jsx';
import { formatDoctorReport } from '../utils/doctorReport.js';
import { startGoal, goalPrompt, goalLabel } from '../utils/goals.js';
import { freshCopyFields } from '../utils/subchats.js';
import { shortcutLabel } from '../ide/shortcuts.js';
import { SWOOPDIVE_ON_EVENT } from '../utils/swoopdiveChat.js';
import { requestSettingsFocus } from '../utils/settingsFocus.js';
import { rewindSkippedLines } from '../utils/rewindResult.js';
import { tf } from '../i18n-dom.js';
import { fmtNumber } from '../utils/intl.js';
import { planOf } from '../utils/planSteps.js';
import { resetConfirmText, fenceFor, mdInlineText } from '../utils/r2-guards.js';

export const SLASH_CTX_KEYS = [
  'active', 'activeCwd', 'activeId', 'activeProvider', 'activeSwarmEnabled', 'appendAssistant',
  'clearActiveConversation', 'clearMemory', 'cloneSessionConfig', 'compactConversation', 'compliance', 'convs',
  'customStyles', 'cwd', 'exportConv', 'features', 'goal', 'inputRef', 'lastUsage',
  'learnCurrentSession', 'liveForActive', 'messages', 'openReview', 'openSettingsAt',
  'openTutorial', 'permissions', 'reasoningLevel', 'send', 'setAccount', 'setActiveId',
  'setActiveSkillPill', 'setConvs', 'setError', 'setFeatures', 'setGdriveModalOpen', 'setGoal',
  'setNotice', 'setPanel', 'setPermissions', 'setReasoningLevel', 'setSearchTab', 'setSessionCwd',
  'setSessionProvider', 'setSessionSwarmEnabled', 'setSettings', 'setShowSettings', 'setSkills',
  'setStyleId', 'setWorkbenchMode', 'settings', 'showSessionPane', 'startVoiceMode', 'stop',
  'stopVoiceMode', 'streaming', 'styleId', 'voiceMode',
];

export async function runSlashCommandImpl(raw, opts = {}, ctx = {}) {
  const {
    active, activeCwd, activeId, activeProvider, activeSwarmEnabled, appendAssistant,
    clearActiveConversation, clearMemory, cloneSessionConfig, compactConversation, compliance, convs, customStyles,
    cwd, exportConv, features, goal, inputRef, lastUsage, learnCurrentSession, liveForActive,
    messages, openReview, openSettingsAt, openTutorial, permissions, reasoningLevel, send,
    setAccount, setActiveId, setActiveSkillPill, setConvs, setError, setFeatures,
    setGdriveModalOpen, setGoal, setNotice, setPanel, setPermissions, setReasoningLevel,
    setSearchTab, setSessionCwd, setSessionProvider, setSessionSwarmEnabled, setSettings,
    setShowSettings, setSkills, setStyleId, setWorkbenchMode, settings, showSessionPane,
    startVoiceMode, stop, stopVoiceMode, streaming, styleId, voiceMode,
  } = ctx;
  const body = String(raw || '').replace(/^\//, '');
  const [head] = body.trim().split(/\s+/);
  const rawCmd = (head || '').toLowerCase();
  // Claude Code 2.1.x aliases → canonical command (matches the real registry's
  // aliases[] fields exactly; undocumented ones are noted inline).
  const ALIAS = {
    q: 'quit', exit: 'quit', bye: 'quit',
    c: 'compact',
    cost: 'usage', stats: 'usage', 'usage-credits': 'usage', 'extra-usage': 'usage',
    bashes: 'bashes', tasks: 'bashes',
    plugins: 'plugins', plugin: 'plugins', marketplace: 'plugins',
    branch: 'fork', fork: 'fork',
    name: 'rename',
    'code-review': 'review',
    deepdive: 'swoopdive', // its name before 1.8.62
    schedule: 'schedule', loops: 'schedule', loop: 'schedule',
  };
  const cmd = ALIAS[rawCmd] || rawCmd;
  // As typed: joining the words with one space flattened pasted code and lists (hunt 61).
  const argText = body.trim().slice((head || '').length).trim();
  const model = activeProvider.model || '';
  // Cached prompt tokens at their own rates (a read at 0.1x input, a write at
  // 1.25x), as the token chip prices them since 1.7.21.
  const cacheReadOf = (u) => Number(u && (u.cache_read_tokens != null ? u.cache_read_tokens : u.cache_read_input_tokens)) || 0;
  const cacheWriteOf = (u) => Number(u && (u.cache_write_tokens != null ? u.cache_write_tokens : u.cache_creation_input_tokens)) || 0;
  const priceUsage = (u) => estimateCost((u && u.model) || model, u && u.prompt_tokens, u && u.completion_tokens, cacheReadOf(u), cacheWriteOf(u));
  const note = (s) => appendAssistant(s);
  const lastAssistant = () => [...messages].reverse().find((m) => m.role === 'assistant' && m.content);
  // One-shot model call shared by /advisor, /btw, /recap, /brief. Errors are
  // surfaced, never swallowed.
  const askOnce = async (system, question, maxTokens = 1200) => {
    try {
      const r = await window.autobot.chatOnce({
        provider: activeProvider, maxTokens, feature: 'slash-command',
        messages: [{ role: 'system', content: system }, { role: 'user', content: question }],
      });
      if (r && r.ok) return String(r.content || '').trim() || '_(empty response)_';
      return '⚠️ ' + ((r && r.error) || 'model call failed');
    } catch (e) { return '⚠️ ' + (e.message || 'model call failed'); }
  };
  const transcriptText = () => (messages || [])
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => (m.role === 'user' ? 'User: ' : 'Assistant: ') + msgText(m)).join('\n\n');

  switch (cmd) {
    case 'help': {
      let custom = [];
      try { custom = (await window.autobot.listCommands(cwd)) || []; } catch (_) {}
      const groups = [
        ['Session', [
          ['/help', 'this help'], ['/clear', 'clear current conversation'], ['/compact', 'summarize the transcript, then continue from the digest'],
          ['/resume', 'list conversations to switch to'], ['/continue', 'continue the last turn'], ['/fork', 'branch a copy of this conversation'],
          ['/export [md|html|json]', 'export the conversation'], ['/copy', 'copy my last reply'], ['/reset', 'clear memory + conversations'],
        ]],
        ['Model & context', [
          ['/model', 'open provider settings'], ['/usage', 'token usage for the last run'], ['/cost', 'estimated cost of the last run'],
          ['/context', 'context-window usage'], ['/insights', 'usage summary'], ['/effort [auto|low|medium|high]', 'set thinking level'],
          ['/output-style [name]', 'writing style'], ['/config', 'open settings'], ['/theme', 'toggle light/dark'],
        ]],
        ['Workspace', [
          ['/status', 'provider / model / tools'], ['/diff', 'git diff of the workspace'], ['/add-dir [path]', 'change working directory'],
          ['/init', 'write a CLAUDE.md for this project'], ['/todos', 'show the current todo list'], ['/plan [off]', 'toggle plan mode (read-only)'],
          ['/notebooks', 'open notebooks'], ['/terminal', 'open terminal'], ['/bashes', 'list background shells'],
        ]],
        ['Agent', [
          ['/agents', 'list sub-agent definitions'], ['/permissions', 'show permission rules'], ['/rewind', 'restore files from a checkpoint'],
          ['/memory', 'open memory panel'], ['/review', 'review the working-tree diff'], ['/security-review', 'security review of the diff'],
          ['/simplify', 'simplify the changed code'], ['/advisor [q]', 'second opinion from the model'], ['/btw [q]', 'quick side answer'],
          ['/recap', 'recap this conversation'], ['/brief', 'short brief of this conversation'], ['/goal [text]', 'set the run goal'],
        ]],
        ['Config & system', [
          ['/hooks', 'show merged hook config'], ['/mcp', 'show MCP servers'], ['/skills', 'list skills'], ['/reload-skills', 'refresh skills'],
          ['/plugins', 'list plugins'], ['/debug', 'build + environment info'], ['/doctor', 'diagnose the setup'], ['/version', 'app version'],
        ]],
      ];
      const fmtGroup = (title, rows) => '**' + title + '**\n' + rows.map((r) => '`' + r[0] + '` — ' + r[1]).join('\n');
      const builtins = groups.map((g) => fmtGroup(g[0], g[1])).join('\n\n');
      const customList = custom.length ? '\n\n**Project commands**\n' + custom.map((c) => '`/' + c.name + '`' + (c.description ? ' — ' + c.description : '')).join('\n') : '';
      note('Slash commands:\n\n' + builtins + customList);
      break;
    }
    case 'clear':
      clearActiveConversation();
      break;
    case 'commands': {
      let custom = [];
      try { custom = (await window.autobot.listCommands(activeCwd)) || []; } catch (_) {}
      const only = custom.filter((c) => c.custom);
      note('**Custom commands** (' + only.length + ')\n' + (only.length ? only.map((c) => '- `/' + c.name + '`' + (c.description ? ' — ' + c.description : '') + ' _(' + c.source + ')_').join('\n') : '_(none — add `.claude/commands/*.md`)_'));
      break;
    }
    case 'compact': {
      const msgs = (active && active.messages) || [];
      if (msgs.length < 2) { note('Nothing to compact — this conversation is still short.'); break; }
      await compactConversation(activeId, { trigger: 'manual', keepTail: 2 });
      break;
    }
    case 'model':
      // `/model <name>` switches the chat's model (InputBarView); bare `/model` opens Models & Accounts.
      if (String(argText || '').trim()) window.dispatchEvent(new CustomEvent('akron:set-model', { detail: { query: String(argText).trim() } }));
      else setShowSettings(true);
      break;
    case 'review': {
      const rawArg = String(argText || '').trim();
      const adv = /--adversarial\b/i.test(rawArg);
      const withMatch = /--with\s+("([^"]+)"|'([^']+)'|(\S+))/i.exec(rawArg);
      const withSpec = withMatch ? (withMatch[2] || withMatch[3] || withMatch[4] || '') : '';
      const wantDuet = adv || Boolean(withSpec) || /--duet\b/i.test(rawArg);
      if (wantDuet) {
        openReview({ scope: 'all', duetAutoRun: true, withSpec, adversarial: adv, at: Date.now() });
        break;
      }
      if (streaming) { note('A run is in progress — wait for it to finish before /review.'); break; }
      send('Review the current working-tree changes. Run `git diff` (or `git status` then read the changed files), then give a concise code review: correctness bugs, security issues, edge cases, and concrete fixes. Reference files and line numbers.');
      break;
    }
    case 'security-review': {
      if (streaming) { note('A run is in progress — wait for it to finish.'); break; }
      send('Perform a security review of the current working-tree changes. Run `git diff`, read the affected files, and report concrete vulnerabilities (injection, authz/IDOR, secrets, unsafe deserialization, SSRF, path traversal, XSS) with file/line references and fixes. If nothing is exploitable, say so briefly.');
      break;
    }
    case 'simplify': {
      if (streaming) { note('A run is in progress — wait for it to finish.'); break; }
      send('Simplify the code in the current working-tree changes without changing behavior. Run `git diff`, then apply focused edits that remove duplication, dead code, and needless complexity. Keep the diff small and explain each change.');
      break;
    }
    case 'memory': {
      setPanel('memory');
      let pm = null;
      try { pm = await window.autobot.getProjectMemory(cwd); } catch (_) {}
      const files = (pm && pm.files) || [];
      const chars = ((pm && pm.text) || '').length;
      note('**Memory** — the Memory panel lists saved notes. Project memory comes from the `CLAUDE.md` hierarchy:\n' +
        (files.length
          ? files.map((f) => '- `' + (f.file || f.path) + '` (' + (f.scope || 'project') + ', ' + (f.bytes || 0) + ' B)').join('\n') + '\n\nCombined size: ' + chars + ' characters.'
          : '_(no CLAUDE.md found in this folder, its parents, or ~/.claude)_'));
      break;
    }
    case 'agents': {
      let list = [];
      try { list = (await window.autobot.listAgentDefs(cwd)) || []; } catch (_) {}
      appendAssistant(list.length
        ? '**Sub-agent definitions**\n' + list.map((a) => '- `' + a.name + '`' + (a.model ? ' (`' + a.model + '`)' : '') + (a.description ? ' — ' + a.description : '')).join('\n')
        : 'No sub-agent definitions found (`.claude/agents/*.md` or built-ins).');
      break;
    }
    case 'permissions': {
      let p = null;
      try { p = await window.autobot.getPermissions(cwd); } catch (_) {}
      if (!p) { appendAssistant('Permission rules unavailable.'); break; }
      const fmt = (arr) => (arr && arr.length ? arr.map((r) => '`' + r + '`').join(', ') : '_(none)_');
      appendAssistant('**Permission rules**\n- Default mode: `' + (p.defaultMode || 'auto') + '`\n- allow: ' + fmt(p.allow) + '\n- deny: ' + fmt(p.deny) + '\n- ask: ' + fmt(p.ask));
      break;
    }
    case 'rewind': {
      let cps = [];
      try { cps = (await window.autobot.listCheckpoints(activeId)) || []; } catch (_) {}
      if (!cps.length) { appendAssistant('No checkpoints for this conversation yet.'); break; }
      const target = argText ? cps.find((c) => String(c.id) === argText || String(c.turnId) === argText) : cps[cps.length - 1];
      if (!target) { appendAssistant('Checkpoint not found: `' + argText + '`\n\n' + cps.map((c) => '- `' + c.id + '`').join('\n')); break; }
      const res = await window.autobot.rewind(activeId, target.id);
      if (res && res.ok) {
        const bits = [];
        if (res.restored) bits.push(res.restored + ' file(s) restored');
        if (res.removed) bits.push(res.removed + ' file(s) removed');
        const skipLines = rewindSkippedLines(res);
        if (res.partial || skipLines.length) {
          appendAssistant('⚠️ Partly rewound to checkpoint `' + target.id + '`' + (bits.length ? ' (' + bits.join(', ') + ').' : '.') + '\n\nThese files were left as they are:\n' + skipLines.map((l) => '- ' + l).join('\n'));
        } else {
          appendAssistant('✅ Rewound to checkpoint `' + target.id + '`' + (bits.length ? ' (' + bits.join(', ') + ').' : '.'));
        }
      } else {
        appendAssistant('❌ Rewind failed: ' + (((res && res.errors) || []).join('; ') || 'unknown'));
      }
      break;
    }
    case 'reset':
      // Hunt 59: /reset sits next to /resume and /review in the menu and deletes every chat and all
      // memory, with no undo. It asks first, with the number of chats it would delete.
      if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tf(resetConfirmText(convs), { count: Array.isArray(convs) ? convs.length : 0 }))) {
        setError('Reset cancelled. Nothing was deleted.');
        break;
      }
      clearMemory();
      setConvs([]);
      setActiveId(null);
      setError('✅ Reset complete.');
      break;
    case 'status':
      appendAssistant('**Status**\n- Provider: `' + activeProvider.baseURL + '`\n- Model: `' + activeProvider.model + '`\n- Tools: function-calling ' + (activeProvider.supportsTools ? 'enabled' : 'disabled') + '\n- Memory: ' + (settings.useMemory ? 'on' : 'off') + '\n- CWD: `' + (activeCwd || '~') + '`');
      break;
    case 'notebooks':
      setPanel('notebooks');
      break;
    case 'terminal':
      setPanel('terminal');
      break;
    // ---------- model & context ----------
    case 'usage': {
      const u = effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive);
      if (!u) { note('No token usage recorded yet for this session. Run a message first.'); break; }
      const cost = priceUsage(u);
      const ctxUsed = usedTokens(u);
      const ctxWin = resolveEffectiveContextWindow(activeProvider, u);
      const ctxPct = ctxWin > 0 && ctxUsed > 0 ? ((ctxUsed / ctxWin) * 100 < 1 ? '<1' : String(Math.round((ctxUsed / ctxWin) * 100))) : '0';
      // Item 72: model calls besides the turns (commit text, summaries, reviews…), from the side-call ledger.
      let side = '';
      try {
        const sc = window.autobot.sideCalls ? await window.autobot.sideCalls() : null;
        if (sc && sc.ok && sc.total && sc.total.calls) {
          side = '\n\n**Side calls** (since ' + String(sc.since || '').slice(0, 10) + ', see docs/SIDE-CALLS.md)\n' + sc.rows.slice(0, 8).map((r) => '- ' + r.feature + ': ' + r.calls + ' call(s), ' + fmtTokens(r.prompt) + ' in / ' + fmtTokens(r.completion) + ' out, ' + fmtCost(r.usd) + (r.lastModel ? ' (`' + r.lastModel + '`)' : '')).join('\n') + '\n- Total: ' + sc.total.calls + ' call(s), ' + fmtCost(sc.total.usd);
        }
      } catch (_) {}
      note('**Usage** (last run)\n- Model: `' + (u.model || model) + '`\n- Prompt: ' + fmtTokens(u.prompt_tokens) + ' tokens (sum across ' + (u.calls || 1) + ' call(s))\n- Completion: ' + fmtTokens(u.completion_tokens) + ' tokens\n- Total: ' + fmtTokens(u.total_tokens) + ' tokens across ' + (u.calls || 1) + ' call(s)\n- Context now: ' + fmtTokens(ctxUsed) + ' / ' + fmtTokens(ctxWin) + ' (' + ctxPct + '% of window)\n- Est. cost: ' + fmtCost(cost) + side);
      break;
    }
    case 'cost': {
      // This conversation's last run (not whichever chat ran last), with cached
      // prompt tokens at their own rates, as the token chip prices them.
      const u = effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive);
      if (!u || u.estimated || !(Number(u.prompt_tokens) > 0 || Number(u.completion_tokens) > 0)) { note('No run recorded in this conversation yet. Nothing to price.'); break; }
      const m = u.model || model;
      const cacheRead = cacheReadOf(u);
      const cost = priceUsage(u);
      const p = priceFor(m);
      note('**Cost** (last run in this conversation)\n- Model: `' + m + '`\n- Rate: $' + p.in + ' / $' + p.out + ' per 1M in/out (cache reads at a tenth of the input rate, cache writes at 1.25×)\n- ' + fmtTokens(u.prompt_tokens) + ' in' + (cacheRead ? ' (' + fmtTokens(cacheRead) + ' from cache)' : '') + ' + ' + fmtTokens(u.completion_tokens) + ' out\n- **' + fmtCost(cost) + '** at list price (estimate; a subscription plan covers it)');
      break;
    }
    case 'context': {
      // The same figure as the Environment panel: the measured last model call
      // when there is one (a CLI resends far less than the stored chat), else
      // an estimate from the stored messages, labelled as such.
      const effU = effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive);
      const win = resolveEffectiveContextWindow(activeProvider, effU);
      const chars = (messages || []).reduce((n, m) => n + msgText(m).length, 0) + (liveForActive ? (liveForActive.content || '').length : 0);
      const measuredTok = usedTokens(effU);
      const measured = Boolean(effU && Number(effU.ctx_v) >= 2 && measuredTok > 0);
      const used = measuredTok > 0 ? measuredTok : Math.round(chars / 4);
      const pct = win ? Math.min(100, (used / win) * 100) : 0;
      const bar = '█'.repeat(Math.round(pct / 5)) + '░'.repeat(20 - Math.round(pct / 5));
      const ranModel = (effU && effU.model) || (liveForActive && liveForActive.model) || model;
      note('**Context**\n- Model: `' + ranModel + '`\n- Window: ' + fmtTokens(win) + ' tokens\n- In use: ' + (measured ? '' : '~') + fmtTokens(used) + ' tokens (' + fmtNumber(pct, { maximumFractionDigits: 1, minimumFractionDigits: 1 }) + '%), ' + (measured ? 'measured on the last model call' : 'estimated from the stored messages') + '\n`' + bar + '`\n- Messages: ' + (messages || []).length);
      break;
    }
    case 'insights': {
      const turns = (messages || []).filter((m) => m.role === 'user').length;
      const replies = (messages || []).filter((m) => m.role === 'assistant').length;
      const u = effectiveUsageForConv(lastUsage, active, activeProvider, liveForActive) || {};
      const conv = convs.find((c) => c.id === activeId);
      note('**Insights**\n- Conversation: ' + (conv ? conv.title : '(none)') + '\n- User turns: ' + turns + '\n- Assistant turns: ' + replies + '\n- Last model: `' + (u.model || model) + '`\n- Last total tokens: ' + fmtTokens(u.total_tokens || 0) + '\n- Est. last-run cost: ' + fmtCost(priceUsage(u)) + '\n- Total conversations: ' + convs.length);
      break;
    }
    case 'effort': {
      const lv = String(argText || '').trim().toLowerCase();
      if (!lv) { note('Current thinking level: **' + (reasoningLevel || 'auto') + '**\nUse `/effort auto|low|medium|high` or the Thinking control in the composer.'); break; }
      if (!['auto', 'low', 'medium', 'high'].includes(lv)) { note('Unknown level `' + lv + '`. Pick auto, low, medium, or high.'); break; }
      setReasoningLevel(lv);
      note('Thinking level set to **' + lv + '**.');
      break;
    }
    case 'output-style': {
      const st = String(argText || '').trim().toLowerCase();
      const merged = [...STYLES, ...(customStyles || []).filter((c) => !STYLES.some((b) => b.id === c.id))];
      const found = merged.find((s) => s.id === st || String(s.name || '').toLowerCase() === st);
      if (!st) {
        note('**Output styles**\n' + merged.map((s) => '- `' + s.id + '` — ' + s.name + (s.hint ? ' (' + s.hint + ')' : '') + (s.id === styleId ? '  ← current' : '')).join('\n') + '\n\nUse `/output-style <id>` or open Customizations.');
        break;
      }
      if (!found) { note('Unknown style `' + st + '`. Run `/output-style` to list them.'); break; }
      setStyleId(found.id);
      note('Output style set to **' + found.name + '**.');
      break;
    }
    case 'customizations':
      setPanel('customizations');
      break;
    case 'theme':
    case 'color': {
      const next = nextShownTheme(settings.theme);
      setSettings((s) => ({ ...s, theme: next }));
      note('Theme switched to **' + next + '**.');
      break;
    }
    case 'config':
      setShowSettings(true);
      break;
    case 'version': {
      let v = null;
      try { v = await window.autobot.getVersion(); } catch (_) {}
      note(v ? ('**Version**\n- Akron Code `' + v.app + '`\n- Platform: ' + v.platform + '/' + v.arch) : 'Version info unavailable.');
      break;
    }
    case 'debug': {
      let v = null;
      try { v = await window.autobot.getVersion(); } catch (_) {}
      let gi = null;
      try { gi = await window.autobot.gitInfo(activeCwd); } catch (_) {}
      note('**Debug**\n- Provider: `' + activeProvider.baseURL + '`\n- Model: `' + (activeProvider.model || model) + '`\n- Tools: ' + (activeProvider.supportsTools ? 'on' : 'off') + '\n- Reasoning: `' + (reasoningLevel || 'auto') + '`\n- Swarm: ' + (activeSwarmEnabled ? 'on' : 'off') + '\n- Permission mode: `' + (permissions || 'auto') + '`\n- CWD: `' + (activeCwd || '~') + '`\n' + (gi && gi.isRepo ? '- Repo: `' + gi.root + '` on `' + gi.branch + '` (+' + gi.ahead + '/-' + gi.behind + ')' : '- Repo: none') + (v ? '\n- Build: ' + v.app + (v.electron ? ' · Electron ' + v.electron : ' · Node ' + v.node) : ''));
      break;
    }
    case 'doctor': {
      const checks = [];
      let v = null;
      try { v = await window.autobot.getVersion(); } catch (_) {}
      checks.push((v ? '✅' : '❌') + ' App runtime' + (v ? ' (' + v.app + ')' : ''));
      checks.push((activeProvider.baseURL && activeProvider.model ? '✅' : '❌') + ' Provider configured (' + (activeProvider.model || 'none') + ')');
      checks.push((activeProvider.apiKey || activeProvider.baseURL ? '✅' : '⚠️') + ' Credentials');
      let gi = null;
      try { gi = await window.autobot.gitInfo(activeCwd); } catch (_) {}
      checks.push((gi && gi.isRepo ? '✅' : '⚠️') + ' Git repo ' + (gi && gi.isRepo ? gi.root : 'not detected'));
      let sk = [];
      try { sk = (await window.autobot.getSkills()) || []; } catch (_) {}
      checks.push('✅ Skills loaded: ' + sk.length);
      let hooks = null;
      try { hooks = await window.autobot.getHooks(activeCwd); } catch (_) {}
      const hookCount = hooks ? Object.values(hooks).reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0) : 0;
      checks.push((hookCount ? '✅' : 'ℹ️') + ' Hooks: ' + hookCount); let dr = null; try { dr = await window.autobot.doctorRun({ fix: 'none' }); } catch (_) {}
      note('**Doctor**\n' + checks.join('\n') + formatDoctorReport(dr) + '\n\nIf a provider check is red, open `/model` and re-enter the key. To repair the rest: Settings → General → Akron Doctor → Fix all.');
      break;
    }
    // ---------- workspace ----------
    case 'diff': {
      let gi = null;
      try { gi = await window.autobot.gitInfo(activeCwd); } catch (_) {}
      if (!gi || !gi.isRepo) { note('Not a git repository (`' + (activeCwd || '~') + '`).'); break; }
      const c = gi.counts || {};
      let stat = null;
      try { stat = await window.autobot.gitRun(gi.root, ['diff', '--stat']); } catch (_) {}
      let full = null;
      try { full = await window.autobot.gitRun(gi.root, ['diff']); } catch (_) {}
      const body = (full && full.stdout ? full.stdout : '').slice(0, 12000);
      note('**Git diff** — `' + gi.branch + '`\n- modified ' + (c.modified || 0) + ' · added ' + (c.added || 0) + ' · deleted ' + (c.deleted || 0) + ' · untracked ' + (c.untracked || 0) + '\n\n' + ((stat && stat.stdout) ? fenceFor(stat.stdout) + '\n' + stat.stdout + '\n' + fenceFor(stat.stdout) + '\n\n' : '') + (body ? fenceFor(body) + 'diff\n' + body + '\n' + fenceFor(body) : '_(no unstaged changes)_'));
      break;
    }
    case 'add-dir':
    case 'cwd': {
      let dir = String(argText || '').trim();
      if (!dir) { note('Current working directory: `' + (activeCwd || '~') + '`\nUse `/add-dir <path>` to change it.'); break; }
      // `~/project` is stored as the full path: the IDE and terminal open it as it is (3 Dec).
      if (/^~(?=$|[\\/])/.test(dir) && window.autobot && window.autobot.expandPath) { try { dir = (await window.autobot.expandPath(dir)) || dir; } catch (_) {} }
      setSessionCwd(dir);
      // In a brand-new chat a note would create the chat without this folder (and Akron would name a
      // folder after the note); the folder waits for the first message instead (found 3 Dec).
      if (!activeId || !messages.length) setNotice('Working directory set to ' + dir + ' for this new chat.');
      else note('Working directory set to `' + dir + '`.');
      break;
    }
    case 'init': {
      // An existing CLAUDE.md is the user's own text: never replaced by this template (hunt 61).
      let mem = null;
      try { mem = await window.autobot.getProjectMemory(cwd); } catch (_) {}
      const slashed = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
      const mine = ((mem && mem.files) || []).find((f) => cwd && slashed(f.file).toLowerCase() === (slashed(cwd) + '/CLAUDE.md').toLowerCase());
      if (mine) { note('`CLAUDE.md` already exists at `' + mine.file + '`. It was left as it is.'); break; }
      const content = [
        '# Project guide',
        '',
        'This file (`CLAUDE.md`) is read automatically at the start of every conversation. Keep it short and factual.',
        '',
        '## Overview',
        '<!-- what this project is, one paragraph -->',
        '',
        '## Commands',
        '- install: `npm install`',
        '- build: `npm run build`',
        '- test: `npm test`',
        '',
        '## Conventions',
        '- <!-- style, structure, gotchas -->',
        '',
      ].join('\n');
      const r = await window.autobot.writeFile({ file: 'CLAUDE.md', content, cwd });
      note(r && r.ok ? '✅ Created `CLAUDE.md` at `' + r.path + '`. Edit it to describe this project.' : '❌ Could not write CLAUDE.md: ' + ((r && r.error) || 'unknown'));
      break;
    }
    case 'note': {
      const topic = String(argText || '').trim();
      if (!topic) {
        note('Use `/note <decision title>` to record an Agent Note in `.agents/notes/` (DeepSeek Harness pattern).');
        break;
      }
      const day = new Date().toISOString().slice(0, 10);
      const slug = topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'decision';
      const relPath = `.agents/notes/implemented/architecture/${day}-${slug}.md`;
      const content = [
        `# Agent Note: ${topic}`,
        '',
        'Status: implemented',
        '',
        '## Problem',
        'Describe the constraint, failure mode, or design tension this decision resolves.',
        '',
        '## Decision',
        `- Recorded in Akron Code workspace (\`${cwd || '.'}\`).`,
        '',
        '## Verification',
        '- Concrete checks / E2E tests covering this change.',
        '',
      ].join('\n');
      const r = await window.autobot.writeFile({ file: relPath, content, cwd });
      note(r && r.ok ? `✅ Created Agent Note at \`${relPath}\`.` : `❌ Could not write Agent Note: ${(r && r.error) || 'unknown'}`);
      break;
    }
    case 'todos': {
      // The newest list, with the steps ticked whose files were written after it (the model often forgets to).
      const all = [...(messages || []), liveForActive].flatMap((m) => (m && Array.isArray(m.tools) ? m.tools : []));
      const steps = planOf(all);
      if (!steps.length) { note('No plan in this conversation yet. The agent makes one for a job with several steps.'); break; }
      const mark = { done: '✅', now: '🔄', left: '➖', open: '⬜' };
      note('**Plan**\n' + steps.map((s) => mark[s.state] + ' ' + s.text).join('\n'));
      break;
    }
    case 'plan': {
      const off = /^(off|stop|exit|false)$/i.test(String(argText || '').trim());
      if (off) { setPermissions('auto'); note('Plan mode off — back to auto.'); break; }
      setPermissions('plan');
      note('Plan mode on — the agent is read-only and writes only the plan file until you approve. Use the permission pill or `/plan off` to exit.');
      break;
    }
    case 'bashes': {
      let jobs = [];
      try { jobs = (await window.autobot.shellList()) || []; } catch (_) {}
      if (!jobs.length) { note('No background shells running.'); break; }
      note('**Background shells**\n' + jobs.map((j) => '- `' + (j.id || '?') + '` ' + (j.status || '') + (j.label ? ' — ' + j.label : '')).join('\n'));
      break;
    }
    // ---------- session ----------
    case 'copy': {
      const last = lastAssistant();
      if (!last) { note('Nothing to copy yet.'); break; }
      const ok = await copyTextToClipboard(extractMessageText(last));
      note(ok ? 'Copied the last reply to the clipboard.' : 'Clipboard unavailable.');
      break;
    }
    case 'export': {
      const fmt = ['md', 'html', 'json'].includes(String(argText || '').trim().toLowerCase()) ? String(argText).trim().toLowerCase() : 'md';
      await exportConv(fmt);
      break;
    }
    case 'resume': {
      const want = String(argText || '').trim();
      if (want) {
        const hit = convs.find((c) => c.id === want || (c.title || '').toLowerCase().includes(want.toLowerCase()));
        // A notice, not a message: a message would still land in the chat being left (hunt 61).
        if (hit) { setActiveId(hit.id); setNotice('Resumed ' + (hit.title || hit.id) + '.'); break; }
      }
      const rows = convs.slice(0, 25).map((c) => '- `' + c.id + '` — ' + mdInlineText(c.title || 'Untitled') + ' (' + (c.messages || []).length + ' msgs)' + (c.id === activeId ? '  ← current' : ''));
      note('**Conversations**\n' + (rows.length ? rows.join('\n') : '_(none yet)_') + '\n\nUse `/resume <id-or-title>`.');
      break;
    }
    case 'continue': {
      if (streaming) { note('Already running — the current turn will finish first.'); break; }
      send('continue');
      break;
    }
    case 'fork': {
      const conv = convs.find((c) => c.id === activeId);
      if (!conv) { note('No active conversation to fork.'); break; }
      const copy = { ...conv, ...freshCopyFields(), id: uid(), title: (conv.title || 'Untitled') + ' (fork)', messages: (conv.messages || []).map((m) => ({ ...m, id: uid() })), ts: Date.now() };
      setConvs((cs) => [copy, ...cs]);
      if (cloneSessionConfig) cloneSessionConfig(activeId, copy.id); // the fork goes on with the same model and folder
      setActiveId(copy.id);
      setNotice('Forked into ' + copy.title + '.');
      break;
    }
    case 'goal': {
      // Plan item 27: the goal belongs to this chat and keeps going after each turn (src/utils/goals.js).
      const cur = active && active.goal ? active.goal : null;
      const setChatGoal = (g) => { if (activeId) setConvs((cs) => cs.map((c) => (c.id === activeId ? { ...c, goal: g } : c))); };
      const sub = String(argText || '').trim().toLowerCase();
      if (!argText) {
        note(cur ? `${goalLabel(cur)}\nGoal: ${cur.objective}\n\`/goal pause\`, \`/goal resume\`, \`/goal clear\`, or \`/goal <new objective>\`.` : 'No goal in this chat. `/goal <objective>` keeps working after each turn until the objective is proven done (it pauses after 3 turns in a row with no work, when you press Stop, or with `/goal pause`).');
        break;
      }
      if (sub === 'pause' || sub === 'resume' || sub === 'clear') {
        if (!cur) { note('No goal in this chat.'); break; }
        if (sub === 'clear') { setChatGoal(null); setGoal(''); note('Goal cleared.'); break; }
        if (sub === 'pause') { setChatGoal({ ...cur, status: 'paused', reason: 'paused by you', updatedAt: Date.now() }); note('Goal paused. `/goal resume` goes on.'); break; }
        const again = { ...cur, status: 'active', idleStreak: 0, reason: '', updatedAt: Date.now() };
        setChatGoal(again);
        note('Goal resumed.');
        if (!streaming) send(goalPrompt(again));
        break;
      }
      const g = startGoal(argText);
      setChatGoal(g);
      setGoal(argText);
      setNotice('Goal: ' + argText);
      if (!streaming) send(goalPrompt(g, { first: true }), undefined, undefined, { goal: g }); // a new chat gets its id here
      else note('🎯 Goal set: it starts when this turn ends.');
      break;
    }
    case 'swarm': {
      const clean = String(argText || '').trim();
      if (clean === 'off') {
        setSessionSwarmEnabled(false);
        note('Swarm mode **OFF**.');
        break;
      }
      if (clean === 'on' || !clean) {
        const next = clean === 'on' ? true : !activeSwarmEnabled;
        setSessionSwarmEnabled(next);
        note('Swarm mode **' + (next ? 'ON' : 'OFF') + '** — multi-model Planner + role-pooled Swarm workers ' + (next ? 'enabled.' : 'disabled.'));
        break;
      }
      setSessionSwarmEnabled(true);
      if (!streaming) send(clean, undefined, undefined, { own: !holdsAppText(clean) }); // the task as they typed it
      else note('Swarm mode ON. Current run is still active.');
      break;
    }
    // Plan item 29: best-of-N with a judge, started by Akron itself so it works with every model.
    case 'best-of-n':
    case 'bestofn': {
      const clean = String(argText || '').trim();
      const ap = /^apply\s+(\S+)/i.exec(clean);
      if (streaming) { note('Wait for the current run to finish, then run `/best-of-n` again.'); break; }
      if (ap) { send(`/best-of-n apply ${ap[1]}`, undefined, undefined, { bestOfN: { apply: ap[1] } }); break; }
      const nm = /^(?:n=)?([234])\s+/.exec(clean);
      const task = nm ? clean.slice(nm[0].length).trim() : clean;
      if (!task) { note('Use `/best-of-n <task>` (or `/best-of-n 2 <task>` … `/best-of-n 4 <task>`): two to four models, from different vendors where you have them, each do the task in their own git worktree; Akron runs the project\'s tests in each, and a judge from another vendor picks one. Nothing reaches your folder until you send `/best-of-n apply winner` (or c1 … c4).'); break; }
      send(task, undefined, undefined, { own: !holdsAppText(task), bestOfN: { goal: task, ...(nm ? { n: Number(nm[1]) } : {}) } });
      break;
    }
    case 'swoopdive': {
      // SwoopDive from the chat: `/swoopdive <task>` turns the button at the message box on and sends the task, so the chat's own
      // model drives; `--live` or `--background` starts the live agent instead (it needs an OpenAI or Gemini key).
      // `/swoopdive` alone, or with SwoopDive switched off, opens its panel in Settings → Permissions & Privacy.
      const dd = window.autobot && window.autobot.swoopdive;
      const words = argText.split(/\s+/).filter(Boolean);
      const flags = new Set(words.filter((w) => /^--/.test(w)).map((w) => w.slice(2).toLowerCase()));
      const taskText = words.filter((w) => !/^--/.test(w)).join(' ').trim();
      if (!dd || !(features && features.deepdive) || !taskText) {
        if (dd && !(features && features.deepdive)) note('SwoopDive is switched off. Turn it on under Settings → Permissions & Privacy → SwoopDive, then try `/swoopdive <task>`.');
        else if (!taskText) note('Tell SwoopDive what to do: `/swoopdive open Calculator and compute 12 times 7`.');
        requestSettingsFocus('swoopdive');
        openSettingsAt('security');
        break;
      }
      if (!flags.has('live') && !flags.has('background')) {
        if (streaming) { note('Wait for the current run to finish, then send `/swoopdive <task>` again.'); break; }
        window.dispatchEvent(new CustomEvent(SWOOPDIVE_ON_EVENT, { detail: { convId: activeId || null } })); // SwoopDivePill turns itself on in the same tick
        send(taskText, undefined, undefined, { own: !holdsAppText(taskText) });
        break;
      }
      const mode = flags.has('background') ? 'background' : 'drive';
      try {
        const r = await dd('run', { task: taskText, mode });
        if (r && r.ok) note(`**SwoopDive** started (${mode}): ${taskText}\n\nIt pauses when you move the mouse or type, and stops on Escape twice. Progress and the audit trail are in Settings → Permissions & Privacy → SwoopDive.`);
        else note('⚠️ SwoopDive could not start: ' + ((r && r.error) || 'unknown error'));
      } catch (e) { note('⚠️ SwoopDive could not start: ' + (e && e.message || e)); }
      break;
    }
    case 'subagents': {
      showSessionPane('subagents');
      break;
    }
    case 'worktrees': {
      openSettingsAt('worktrees');
      break;
    }
    case 'gdrive': {
      setGdriveModalOpen(true);
      break;
    }
    // ---------- one-shot model calls ----------
    case 'advisor': {
      if (!argText) { note('Use `/advisor <question>` for a second opinion from the model without adding a turn to the transcript.'); break; }
      const q = transcriptText().slice(-6000) + '\n\nQuestion: ' + argText;
      note('**Advisor**\n' + await askOnce('You are a second-opinion advisor. Given the conversation and a question, give a direct, critical answer. Point out risks and concrete next steps. Be brief.', q, 900));
      break;
    }
    case 'btw': {
      if (!argText) { note('Use `/btw <question>` for a quick side answer that stays out of the main thread.'); break; }
      note('**By the way**\n' + await askOnce('Answer the user\'s side question briefly and directly. It is a tangent, not the main task.', argText, 700));
      break;
    }
    case 'recap': {
      if (!messages.length) { note('Nothing to recap yet.'); break; }
      note('**Recap**\n' + await askOnce('Summarize this conversation in a short recap: what the user wanted, what was done, current state, and what is left. Terse bullets.', transcriptText().slice(-12000), 900));
      break;
    }
    case 'brief': {
      if (!messages.length) { note('Nothing to brief yet.'); break; }
      note('**Brief**\n' + await askOnce('Give a one-paragraph brief of this conversation and 3 bullet next steps.', transcriptText().slice(-12000), 600));
      break;
    }
    // ---------- config & system ----------
    case 'hooks': {
      let hooks = null;
      try { hooks = await window.autobot.getHooks(cwd); } catch (_) {}
      if (!hooks) { note('Hook config unavailable.'); break; }
      const rows = [];
      for (const [ev, arr] of Object.entries(hooks)) {
        if (!Array.isArray(arr) || !arr.length) continue;
        for (const entry of arr) rows.push('- `' + ev + '`' + (entry.matcher ? ' [' + entry.matcher + ']' : '') + ' — ' + (entry.hooks || []).map((h) => h.type + (h.command ? ': `' + h.command + '`' : '')).join(', '));
      }
      note('**Hooks**\n' + (rows.length ? rows.join('\n') : '_(no hooks configured — checked ~/.claude, ./.claude, ~/.autobot/hooks.json)_'));
      break;
    }
    case 'mcp': {
      let cfg = null;
      try { cfg = await window.autobot.mcpConfig(cwd); } catch (_) {}
      if (!cfg) { note('MCP config unavailable.'); break; }
      const st = (cfg.status || []).map((s) => '- `' + (s.id || s.name) + '` — ' + (s.status || s.state || 'configured'));
      note('**MCP servers**\n' + (cfg.servers && cfg.servers.length ? cfg.servers.map((n) => (cfg.imported && cfg.imported[n] ? `${n} (imported from ${cfg.imported[n]})` : n)).join(', ') : '_(none configured)_') + (st.length ? '\n\n**Status**\n' + st.join('\n') : ''));
      break;
    }
    case 'learn': {
      const res = await learnCurrentSession(argText);
      if (res && res.ok) {
        note(`✅ **Learned PII-scrubbed skill** (\`/${res.slug}\`)\nSaved cleanly to \`${res.filePath}\` with personal names, emails, keys, paths, and IDs redacted.`);
      } else {
        note('❌ Could not extract skill: ' + ((res && res.error) || 'unknown error'));
      }
      break;
    }
    case 'skills':
    case 'reload-skills': {
      let list = [];
      try { list = (await window.autobot.getSkills()) || []; } catch (_) {}
      setSkills(list);
      note('**Skills** (' + list.length + ')\n' + (list.length ? list.map((s) => '- `' + (s.name || s.id) + '`' + (s.enabled === false ? ' _(disabled)_' : '') + (s.description ? ' — ' + s.description : '')).join('\n') : '_(none found)_'));
      break;
    }
    case 'plugins':
    case 'reload-plugins': {
      let list = [];
      try { list = (await window.autobot.listPlugins({})) || []; } catch (_) {}
      const arr = Array.isArray(list) ? list : (list.items || []);
      note('**Plugins** (' + arr.length + ')\n' + (arr.length ? arr.map((p) => '- `' + (p.name || p.id) + '`' + (p.description ? ' — ' + p.description : '')).join('\n') : '_(none installed)_'));
      break;
    }
    // ---------- GUI-EQ / informational ----------
    case 'statusline':
      note('`/statusline` — Akron Code renders status in the composer (provider, model, thinking level, context). Use `/status` for a text dump.');
      break;
    case 'login':
      setShowSettings(true);
      note('Sign-in lives in Settings → Models & Accounts.');
      break;
    case 'logout': {
      // Sign out the subscription this session is actually using (not a mock
      // identity). Clear the OAuth binding so the next turn falls back to the
      // configured gateway until an account is picked again.
      const activeAcct = activeProvider.oauthProvider || '';
      if (activeAcct) {
        const cut = activeAcct.indexOf(':');
        const pid = cut > 0 ? activeAcct.slice(0, cut) : activeAcct;
        const acct = cut > 0 ? activeAcct.slice(cut + 1) : '';
        try { await window.autobot.providerSignOut(pid, acct); } catch (_) { /* main may not hold it */ }
        setSessionProvider((v) => ({ ...v, oauthProvider: '', oauth: false, accessToken: '' }));
      }
      setAccount((a) => ({ ...a, signedIn: false, email: '', authMethod: null, plan: 'Free' }));
      note(activeAcct ? 'Signed out of the active provider account.' : 'No provider account is active.');
      break;
    }
    case 'quit':
      note('`/quit` — Akron Code is a GUI app, so there is no terminal to exit. Quit it from the app menu or the tray icon.');
      break;
    case 'pr-comments':
      note('`/pr-comments` — pull request comments are reviewed in the Artifacts / GitHub panel. Connect a repo with `/init` and view PRs there.');
      break;
    case 'sandbox': {
      let d = null;
      try { d = await window.autobot.getSandbox(); } catch (_) {}
      if (!d) { note('Sandbox policy unavailable.'); break; }
      const fsb = d.filesystem || {};
      const net = d.network || {};
      const list = (a) => (Array.isArray(a) && a.length ? a.join(', ') : '—');
      note(
        `**Sandbox**: ${d.enabled ? 'enabled' : 'disabled'}${d.managed ? ' · managed by administrator' : ''}\n\n` +
        `Filesystem\n- deny read: ${list(fsb.denyRead)}\n- deny write: ${list(fsb.denyWrite)}\n- allow read: ${list(fsb.allowRead)}\n\n` +
        `Network\n- allowed domains: ${list(net.allowedDomains)}\n- denied domains: ${list(net.deniedDomains)}\n\n` +
        `Shell backend: ${d.backend || 'none'}`
      );
      break;
    }
    case 'search':
      setPanel((p) => (p === 'search' ? 'chats' : 'search'));
      break;
    case 'alias':
      note('Akron Code has no command aliases. A command of your own is a file: `.claude/commands/name.md` in the project gives you `/name`.');
      break;
    case 'focus':
      note('`/focus` — narrow the working set with a project (Projects panel) or `/add-dir`.');
      break;
    case 'bug':
      note('Found a bug? File it with `/feedback` or the akronlogic.com support link. Include `/debug` output.');
      break;
    case 'feedback': {
      const fb = compliance && compliance.state ? compliance.state.feedback : null;
      if (fb && fb.allowed === false) {
        note((compliance.state && compliance.state.feedbackLine) || 'Your organization has switched feedback off.');
        break;
      }
      note('Feedback goes to akronlogic.com. Include `/debug` and `/version` output so it is actionable.');
      break;
    }
    case 'init-verifiers':
      note('`/init-verifiers` — add test/verification steps to `CLAUDE.md`. Use `/init` first, then describe how to verify changes.');
      break;
    // ---------- remaining Claude Code 2.1.x commands implemented in the GUI ----------
    case 'rename': {
      if (!argText) { note('Usage: `/rename <new title>` (alias: `/name`).'); break; }
      const title = argText.replace(/\s+/g, ' ');
      setConvs((cs) => cs.map((c) => (c.id === activeId ? { ...c, title } : c)));
      note('Renamed this conversation to **' + mdInlineText(title) + '**.');
      break;
    }
    case 'toggle-memory': {
      const cur = localStorage.getItem('autobot:autoMemory') !== 'off';
      localStorage.setItem('autobot:autoMemory', cur ? 'off' : 'on');
      note('Auto-memory ' + (cur ? 'OFF' : 'ON') + ' for this session. (Settings → Memory toggles the global default.)');
      break;
    }
    case 'autocompact': {
      if (!argText) {
        const w = localStorage.getItem('autobot:autoCompactWindow') || 'auto';
        note('Auto-compact window: **' + w + '**. Set with `/autocompact <tokens|auto>`.');
        break;
      }
      localStorage.setItem('autobot:autoCompactWindow', argText);
      note('Auto-compact window set to **' + argText + '**. `/compact` still works on demand.');
      break;
    }
    case 'fast': {
      setReasoningLevel('low');
      note('Fast mode — reasoning level set to **Low**. Use `/effort` to change it.');
      break;
    }
    case 'background': {
      note('Akron Code runs every task in-app, so there is no terminal to background. Use `/tasks` to see background shells, sub-agents, and monitors.');
      break;
    }
    case 'stop': {
      if (streaming) { stop(); note('Stopped the current run — the partial reply is kept.'); }
      else { note('Nothing is running. `/tasks` lists background work you can inspect or kill.'); }
      break;
    }
    case 'automation':
    case 'automations': {
      if (!argText && !(opts && opts.direct)) {
        setPanel('chats');
        setActiveSkillPill({ id: 'automation', icon: 'Clock', label: 'automation', hint: 'Guide me through creating an automated task' });
        setTimeout(() => { try { inputRef.current && inputRef.current.focus(); } catch (_) {} }, 40);
        break;
      }
      setActiveSkillPill(null);
      if (streaming) { note('Already running — wait for the current turn to finish.'); break; }
      let expanded = '';
      try {
        const r = await window.autobot.resolveCommand('automation', argText, cwd);
        if (r && r.prompt) expanded = r.prompt;
      } catch (_) {}
      send(expanded || `Guide me through creating an automated recurring or event-driven task. ${argText}`.trim());
      break;
    }
    case 'schedule': {
      setPanel('scheduled');
      note('Opened **Automations** — create, edit, or pause recurring runs here.');
      break;
    }
    case 'mission': {
      setPanel('mission');
      note('Opened **Mission Control** — live zero-token session health monitor across workspaces.');
      break;
    }
    case 'ask-history': {
      setSearchTab('ask');
      setPanel('search');
      note('Opened **Ask History** — ask natural-language questions across indexed past sessions.');
      break;
    }
    case 'workflows': {
      setPanel('scheduled');
      note('**Workflows** — dynamic multi-step runs live under **Scheduled**. Completed and running workflow history is listed there.');
      break;
    }
    // ---------- terminal/account/product surfaces: GUI equivalents ----------
    case 'voice': {
      if (voiceMode) { stopVoiceMode(); note('Voice mode stopped.'); }
      else { startVoiceMode(); note('🎙️ Voice mode on — talk, and the answer is read aloud; talk over it to interrupt. Send `/voice` again to stop.'); }
      break;
    }
    case 'chrome': {
      const on = !features.chrome;
      const next = { ...features, chrome: on };
      const r = await window.autobot.setFeatures(next); // main may ask first; after a no nothing changes
      if (r && r.declined) { note('Nothing was changed.'); break; }
      setFeatures(next);
      note('Chrome control (CDP) is now **' + (on ? 'ON' : 'OFF') + '**. Point it at a running Chrome with `--remote-debugging-port=9222` (Settings → Permissions & Privacy, Chrome host and port).');
      break;
    }
    case 'daemon': {
      setPanel('scheduled');
      note('**Background services** — Akron Code keeps scheduled tasks, background shells, sub-agents, and monitors inside the app (no separate daemon). Opened **Scheduled**; `/tasks` lists live work.');
      break;
    }
    case 'session': {
      const conv = convs.find((c) => c.id === activeId);
      note('**Session** `' + (activeId || 'new') + '` — ' + (conv ? (conv.messages || []).length + ' messages, titled “' + (conv.title || 'Untitled') + '”' : 'not yet persisted') + '.\nWorking folder: `' + activeCwd + '`. Use `/export` to save the transcript.');
      break;
    }
    case 'remote-env': {
      const on = !features.remoteControl;
      const next = { ...features, remoteControl: on };
      const r = await window.autobot.setFeatures(next);
      if (r && r.declined) { note('Nothing was changed.'); break; }
      setFeatures(next);
      note('Remote control is now **' + (on ? 'ON' : 'OFF') + '** (Settings → Capabilities & Tools). Akron Code has no cloud workspace, so remote sessions run against this machine.');
      break;
    }
    case 'setup-bedrock': {
      setSessionProvider((v) => ({ ...v, baseURL: 'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1', model: v.model || 'anthropic.claude-sonnet-4-5', apiKey: v.apiKey || '', supportsTools: true }));
      setShowSettings(true);
      note('**Amazon Bedrock** — Bedrock ships an OpenAI-compatible endpoint. Set the API key to a Bedrock API key (or `AWS_BEARER_TOKEN_BEDROCK`) and change the region in the URL, then press **Test** in Settings.');
      break;
    }
    case 'setup-vertex': {
      setSessionProvider((v) => ({ ...v, baseURL: 'https://us-central1-aiplatform.googleapis.com/v1/projects/PROJECT_ID/locations/us-central1/endpoints/openapi', model: v.model || 'google/gemini-2.5-pro', apiKey: v.apiKey || '', supportsTools: true }));
      setShowSettings(true);
      note('**Google Vertex AI** — replace `PROJECT_ID` with your GCP project, put an OAuth access token in the API key field, and press **Test** in Settings.');
      break;
    }
    case 'ide': {
      setWorkbenchMode('ide');
      note('Switched to **IDE Mode** (Monaco Editor, File Explorer, Search, Source Control & PTY Terminal). ' + (shortcutLabel('toggleWorkbench') ? 'Press `' + shortcutLabel('toggleWorkbench') + '` to toggle back.' : ''));
      break;
    }
    case 'desktop': {
      note('You are already in the desktop app, so there is nothing to hand off. `/session` shows the current session and folder.');
      break;
    }
    case 'tui': {
      note('Akron Code renders a full GUI, so the terminal renderer setting does not apply. Use **Settings → Appearance** for density.');
      break;
    }
    case 'keybindings': {
      note('Keyboard shortcuts are changed in **Settings → Shortcuts**; your own are kept in `~/.autobot/keybindings.json`.' + (shortcutLabel('commandCenter') ? ' Press `' + shortcutLabel('commandCenter') + '` for the command palette.' : ''));
      break;
    }
    case 'scroll-speed': {
      note('Scroll speed follows the OS pointer setting. In-app transcript scrolling is momentum-based, so there is no separate multiplier to tune.');
      break;
    }
    case 'wellbeing': {
      note('Break reminders are handled by the OS. Akron Code keeps long runs visible with elapsed time and a live activity row instead of nudging you.');
      break;
    }
    case 'privacy-settings': {
      setShowSettings(true);
      note('Opened **Settings**. Your prompts go to the providers you configure. Two optional Akron services get short texts and do not store them: Akron Tiny and, on Pro, Auto routing; both can be switched off. Akron collects no usage telemetry; crash reports are off unless you turn them on. **Permissions & Privacy › Network & Privacy** lists the connections Akron itself makes, with a switch for each optional one.');
      break;
    }
    case 'rate-limit-options': {
      setShowSettings(true);
      note('Hit a provider limit? Opened **Settings** — switch provider/model, add a second key, or enable the orchestrator to fail over automatically.');
      break;
    }
    case 'release-notes': {
      let v = '';
      try { v = ((await window.autobot.getVersion()) || {}).app || ''; } catch (_) {}
      note('**Akron Code** ' + (v ? 'v' + v : '') + ' — no changelog feed is bundled; release notes ship with each build at akronlogic.com.');
      break;
    }
    case 'update':
    case 'upgrade':
    case 'install': {
      note('Akron Code updates by installing a new build (DMG/ZIP) — `/version` shows the current one. Provider plans are managed at the provider, not in-app.');
      break;
    }
    case 'powerup': {
      openTutorial('tour');
      note('**Quick tour** — opened the **Interactive Hands-On Tutorial**. Try `/plan`, `/compact`, `/context`, and `/usage`.');
      break;
    }
    case 'tutorial':
    case 'guide':
    case 'onboarding':
    case 'how-to':
    case 'tour': {
      openTutorial(cmd === 'guide' || cmd === 'how-to' ? 'guide' : 'tour');
      break;
    }
    case 'team-onboarding': {
      openTutorial('guide');
      note('**Onboarding a teammate:** install the app, open **Guide & Tutorial** for 1-click presets, set your workspace folder, then `/init` writes `CLAUDE.md`.');
      break;
    }
    case 'autofix-pr': {
      if (streaming) { note('Already running — wait for the current turn to finish.'); break; }
      send('Monitor the current pull request: run `gh pr checks --watch` (or `gh pr view --json statusCheckRollup`) and, for every failing check, read the logs, fix the cause in the working tree, re-run the failing command locally, and commit. Repeat until all checks pass, then summarise the fixes.');
      break;
    }
    case 'ultrareview': {
      if (streaming) { note('Already running — wait for the current turn to finish.'); break; }
      send('Perform an exhaustive review of the pending changes (`git diff` plus untracked files). For each hunk: correctness, edge cases, security (injection, authz, secrets), performance, and test coverage. Rank findings by severity, quote the exact lines, and propose a concrete patch for each. Do not apply changes — report only.');
      break;
    }
    case 'install-github-app': {
      if (streaming) { note('Already running — wait for the current turn to finish.'); break; }
      send('Set up GitHub Actions for this repository: inspect the project type, write `.github/workflows/ci.yml` that installs dependencies and runs the existing test/lint scripts, and explain how to add the API key as a repository secret. Ask before committing.');
      break;
    }
    case 'mobile': {
      openSettingsAt('server');
      note('Opened **Settings → Server & Pairing** for Mobile & Push Relay setup.');
      break;
    }
    case 'install-slack-app':
    case 'web-setup':
    case 'teleport':
    case 'stickers':
    case 'radio':
    case 'heapdump':
    case 'bridge-kick':
    case 'pro-trial-expired': {
      note('`/' + cmd + '` targets Anthropic-hosted services (Slack app, claude.ai web/mobile/teleport, trial billing, debug tooling) that do not exist in Akron Code. Nothing to configure locally.');
      break;
    }
    default: {
      // MCP Prompt / REA guided workflow: `/mcp:<serverId>:<promptName> [args]`
      if (/^mcp:[^:\s]+:[^:\s]+$/i.test(cmd)) {
        // The names as typed: server ids and prompt names keep their capitals (hunt 61).
        const [, serverId, ...restParts] = head.split(':');
        const promptName = restParts.join(':');
        try {
          const expanded = await window.autobot.expandMcpPrompt({ serverId, name: promptName, argText, cwd });
          if (expanded && expanded.ok && expanded.prompt) {
            if (!streaming) send(expanded.prompt);
            else note(expanded.prompt);
            break;
          }
          if (expanded && expanded.error) {
            note('⚠️ ' + expanded.error);
            break;
          }
        } catch (e) {
          note('⚠️ ' + (e.message || 'MCP prompt expansion failed'));
          break;
        }
      }
      // Installed/built-in skill invocation: `/skill:<name> [args]`
      if (/^skill:.+$/i.test(cmd)) {
        const skillName = cmd.slice(6);
        try {
          const loaded = await window.autobot.loadSkill(skillName);
          if (loaded && loaded.content) {
            const prompt = `[Skill: ${skillName}]\n${loaded.content}\n\nUser request: ${argText || `Apply the ${skillName} skill to the current task in ${cwd || 'workspace'}.`}`;
            if (!streaming) send(prompt);
            else note('Loaded skill `' + skillName + '`.');
            break;
          }
        } catch (_) {}
      }
      // Project / user command: expand its markdown body into a real prompt.
      let hit = null;
      try { hit = await window.autobot.resolveCommand(cmd, argText, cwd); } catch (_) {}
      if (hit && hit.prompt) {
        send(hit.prompt);
      } else {
        // Never lose what was typed: put the text back in the box with the notice.
        try { if (inputRef && inputRef.current && !inputRef.current.value) { inputRef.current.value = '/' + body.trim(); inputRef.current.dispatchEvent(new Event('input', { bubbles: true })); } } catch (_) {}
        appendAssistant('Unknown slash command: `/' + cmd + '` (your text is back in the box).');
      }
    }
  }
}
