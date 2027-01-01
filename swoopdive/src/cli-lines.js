'use strict';
/**
 * Jobs in the hand language through the other command-line agents of this computer: Codex (the user's ChatGPT plan) over its
 * app-server, and every agent that speaks the Agent Client Protocol (Grok, GitHub Copilot, Cursor, Kimi, OpenCode). These are the ways their makers
 * offer to other programs; the agent itself runs unchanged and with its own sign-in, which this program never reads.
 *
 * The agent only thinks here, as Claude Code does in claude-lines.js: its own tools are off, or refused when it asks. Each of them is
 * put into the shape of a Claude Code process (one JSON line in, one out), so that one and the same driver works with all.
 */
const { spawn, spawnSync } = require('node:child_process'); const { EventEmitter } = require('node:events'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { createClaudeLines } = require('./claude-lines'); const { createAgentAsker } = require('./agent-asker'); const firstFile = require('./first-file');

const NAMES = { codex: 'Codex', grok: 'Grok', copilot: 'GitHub Copilot', cursor: 'Cursor', kimi: 'Kimi', opencode: 'OpenCode' };
/** Codex's own tools and extras. They are handed over when the talk begins, where a version that does not know one of them passes over it; as an argument an unknown name would keep it from starting. */
const CODEX_OFF = ['shell_tool', 'unified_exec', 'code_mode', 'code_mode_only', 'code_mode_host', 'apply_patch_freeform', 'view_image', 'apps', 'browser_use', 'browser_use_external', 'in_app_browser', 'computer_use', 'image_generation', 'multi_agent', 'multi_agent_v2', 'plugins', 'hooks', 'goals', 'tool_suggest', 'skill_mcp_dependency_install', 'memories', 'sleep_tool', 'shell_snapshot', 'workspace_dependencies', 'defer_async_user_messaging'];
/** The user's own MCP servers would put tools into its hands: their names, from its configuration file. */
function serversOf(env, home) {
  try {
    const text = fs.readFileSync(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'config.toml'), 'utf8');
    return [...new Set([...text.matchAll(/^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"\n]+)"|'([^'\n]+)'|([\w-]+))/gm)].map((m) => m[1] || m[2] || m[3]))].filter((n) => /^[\w-]+$/.test(n));
  } catch (_) { return []; }
}
const codexConfig = (servers = []) => ({ features: Object.fromEntries(CODEX_OFF.map((f) => [f, false])), web_search: 'disabled', project_doc_max_bytes: 0, notify: [], ...(servers.length ? { mcp_servers: Object.fromEntries(servers.map((n) => [n, { enabled: false }])) } : {}) });
/** What a turn may hold: words, and what it thinks. Should a version still have a tool in its hands and reach for it, the turn is broken off. */
const JUST_WORDS = /^(?:userMessage|agentMessage|reasoning|plan|contextCompaction|hookPrompt|error)$/;
/**
 * Ways to sign in that only take up what is there already. One that would open a page is never taken: that is for the person. Cursor's `cursor_login` is such a one, whatever its description says: with nobody
 * signed in it opens the maker's page in the browser, each time it is asked. Cursor does not need it either: who is signed in there is known to it from the start, and for anybody else a session is refused with a reason.
 */
const HAS_LOGIN = ['cached_token', 'xai.api_key', 'login', 'opencode-login'];
/** Grok without its shell, files, web and servers: a profile has to keep one tool, so it keeps the harmless list. */
const GROK_BARE = { name: 'swoopdive', description: 'Answers in lines, without tools', tools: ['todo_write'], disallowedTools: ['search_tool', 'use_tool'], prompt: 'Answer in lines.', mcpInheritance: 'none' };
const GROK_LIST = '\n\nThe tool todo_write is there for technical reasons only. Never call it: it does nothing here and costs time. Your whole answer is the lines, at once.';
const GROK_TALKS = { ...GROK_BARE, description: 'Answers in words, without tools', prompt: 'Answer in words.' };
/** How each agent is started as a server on its input and output, with as little in its hands as it lets itself be told. What it still asks for is refused. */
const ACP_ARGS = {
  grok: ({ model, effort }) => ['agent', '--no-leader', ...(model ? ['--model', model] : []), ...(effort ? ['--reasoning-effort', effort] : []), 'stdio'],
  copilot: ({ model, effort }) => ['--acp', ...(model ? ['--model', model] : []), ...(effort ? ['--reasoning-effort', effort] : []), '--disable-builtin-mcps', '--no-custom-instructions', '--deny-tool=shell', '--deny-tool=write'],
  cursor: ({ model }) => ['--trust', ...(model ? ['--model', model] : []), 'acp'], // it trusts the empty folder that SwoopDive has just made, nothing else (since December 2026 it does not begin without); its commands stay refused
  kimi: () => ['acp'], opencode: () => ['acp'],
};
/** OpenCode takes its settings from the environment: every tool denied, in the words of its first and of its second version. */
const ENV_MORE = { opencode: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: { '*': 'deny' }, permissions: [{ action: '*', resource: '*', effect: 'deny' }] }), OPENCODE_DISABLE_AUTOUPDATE: '1' } };

const SIGNED_OUT = /not (?:logged|signed) in|log ?in (?:again|required|first)|\/login|unauthori[sz]ed|authentication|auth_required|\b401\b/i;
const NO_PICTURE = '(There is a picture of the screen, but you cannot be shown one: go by the text.)';
const unseen = (content, i) => (content[i - 1] && content[i - 1].type === 'text' && /^From the file /.test(content[i - 1].text) ? '(You cannot be shown pictures. Go by its name, and by what the screen says when it is open; say so when that is not enough.)' : NO_PICTURE);

/**
 * What does not go through OpenCode: a Claude plan belongs in Claude's own program, and Google allows this use of its
 * Antigravity plan nowhere. OpenCode does not say whether an account is a plan or a key, so neither is taken.
 */
const NOT_THROUGH = /^anthropic\/|antigravity|gemini-cli/i;
const through = (kind, model) => !(kind === 'opencode' && NOT_THROUGH.test(String(model || '')));
const allowed = (kind, model) => { if (!through(kind, model)) throw new Error('Claude and Google Antigravity are not used through OpenCode here. Choose another model in OpenCode, or use Claude Code or an API key.'); };

/** A process that is spoken to in JSON lines: requests with answers, and what it tells by itself. */
function rpc(c, { told, asked }) {
  let buf = ''; let id = 0; const open = new Map(); c.stdout.setEncoding('utf8'); c.stdin.on('error', () => {});
  const send = (o) => { try { c.stdin.write(`${JSON.stringify(o)}\n`); } catch (_) {} };
  c.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch (_) { continue; } if (!m || typeof m !== 'object') continue;
      if (m.method && m.id !== undefined) { const r = asked(m.method, m.params || {}); send(r === undefined ? { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'This program has no such thing.' } } : { jsonrpc: '2.0', id: m.id, result: r }); } else if (m.method) told(m.method, m.params || {});
      else if (open.has(m.id)) { const [yes, no] = open.get(m.id); open.delete(m.id); if (m.error) no(new Error(String(m.error.message || 'refused') + (m.error.data && typeof m.error.data === 'string' ? `: ${m.error.data}` : ''))); else yes(m.result || {}); }
    }
  });
  return { tell: (method, params) => send({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }), ask: (method, params) => new Promise((yes, no) => { const n = ++id; open.set(n, [yes, no]); send({ jsonrpc: '2.0', id: n, method, params }); }) };
}

/** What both kinds have in common: the real process `c` inside, the face of a Claude Code process outside. `talk(face)` → { begin, send, cut, think }. One that has not begun after `startMs` hangs: it is said, not waited for. */
function dressed(c, { kind, startMs = 45000 }, talk) {
  const face = new EventEmitter(); const out = new EventEmitter(); out.setEncoding = () => {}; face.stdout = out; face.stderr = c.stderr; face.kill = (s) => c.kill(s); let used = {}; let text = false; let ended = true;
  const say = (o) => out.emit('data', `${JSON.stringify(o)}\n`); const event = (event1) => say({ type: 'stream_event', event: event1 });
  const me = {
    alive: () => event({ type: 'ping' }),
    piece() { if (!ended) { text = true; event({ type: 'content_block_start', content_block: { type: 'text', text: '' } }); } },
    words(t) { if (ended || !t) return; if (!text) me.piece(); event({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } }); },
    used(u) { used = u; }, blind: () => say({ type: 'system', subtype: 'no_pictures' }),
    over(bad) { if (ended) return; ended = true; event({ type: 'message_start', message: { usage: { input_tokens: Math.max(0, (used.in || 0) - (used.cached || 0)), cache_read_input_tokens: used.cached || 0 } } }); event({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: used.out || 0 } }); say(bad ? { type: 'result', subtype: 'error', is_error: true, result: String(bad) } : { type: 'result', subtype: 'success' }); },
  };
  const it = talk(me); let slow = null; const ready = Promise.race([it.begin(), new Promise((_, no) => { slow = setTimeout(() => no(new Error(`${NAMES[kind]} did not answer.`)), startMs); })]).finally(() => clearTimeout(slow)); ready.catch(() => {}); let line = Promise.resolve();
  face.stdin = {
    on() {}, end() { try { c.stdin.end(); } catch (_) {} },
    write(l) {
      const m = JSON.parse(l);
      if (m.type === 'user') { const content = m.message.content; line = line.then(() => ready).then(() => { ended = false; text = false; used = {}; return it.send(content); }).catch((e) => { ended = false; me.over(String((e && e.message) || e)); }); }
      if (m.type === 'control_request' && m.request.subtype === 'interrupt') it.cut();
      if (m.type === 'control_request' && m.request.subtype === 'apply_flag_settings') it.think(m.request.settings.effortLevel);
      return true;
    },
  };
  c.on('error', (e) => face.emit('error', e)); c.on('close', (code) => face.emit('close', code)); return face;
}

/** The quick looks (glances.js) want the shortest time to an answer: the large model takes 1.8 s for one, its smaller sister 1.2 s, and both saw the same things. → the newest of these on this plan, or ''. */
const quickEyes = (list, model) => (/^$|astra/i.test(model) ? ((m) => (m ? m.model || m.id : ''))((list || []).find((m) => m && !m.hidden && /-sol$/i.test(m.model || m.id) && (!Array.isArray(m.inputModalities) || m.inputModalities.includes('image')))) : '');
function codex(c, { dir, rules, model, effort, servers, sees, fast = false, quick = false, ...o }) {
  return dressed(c, o, (me) => {
    let thread = ''; let turn = ''; let done = null; let think = effort; let why = ''; let cut = false;
    const own = (x) => !thread || !x.threadId || x.threadId === thread;
    const { ask, tell } = rpc(c, {
      // Nothing it might want to do itself is allowed, and no question of its own is answered.
      asked: (method) => (/requestApproval$/i.test(method) ? { decision: 'decline' } : /^(?:execCommandApproval|applyPatchApproval)$/.test(method) ? { decision: 'denied' } : undefined),
      told: (method, x) => {
        if (!own(x)) return;
        if (method === 'turn/started') { turn = (x.turn && x.turn.id) || turn; if (cut) stop(); me.alive(); }
        else if (method === 'item/started' && x.item && x.item.type === 'agentMessage') me.piece();
        else if (method === 'item/started' && x.item && !JUST_WORDS.test(x.item.type)) { cut = true; stop(); }
        else if (method === 'item/agentMessage/delta') me.words(String(x.delta || ''));
        else if (/^item\/reasoning/.test(method)) me.alive();
        else if (method === 'thread/tokenUsage/updated') { const u = (x.tokenUsage && x.tokenUsage.last) || {}; me.used({ in: u.inputTokens, cached: u.cachedInputTokens, out: u.outputTokens }); }
        else if (method === 'error') { const said = String((x.error && x.error.message) || ''); if (!x.willRetry || SIGNED_OUT.test(said)) why = said || why; if (x.willRetry && SIGNED_OUT.test(said)) stop(); } // it would try five times more: a sign-in does not come back by itself
        else if (method === 'turn/completed') { const t = x.turn || {}; turn = ''; const bad = t.status === 'failed' || (why && !cut) ? String((t.error && t.error.message) || why || 'Codex did not finish its answer.') : ''; why = ''; me.over(bad); if (done) done(); }
      },
    });
    const stop = () => { if (turn) ask('turn/interrupt', { threadId: thread, turnId: turn }).catch(() => {}); };
    return {
      async begin() {
        await ask('initialize', { clientInfo: { name: 'swoopdive', title: 'SwoopDive', version: require('../package.json').version } }); tell('initialized');
        const who = await ask('account/read', { refreshToken: false }).catch(() => null); if (who && who.requiresOpenaiAuth && !who.account) throw new Error('not signed in');
        const open = (m) => ask('thread/start', { ...(m ? { model: m } : {}), ...(fast ? { serviceTier: 'fast' } : {}), cwd: dir, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, baseInstructions: rules, config: codexConfig(servers) });
        // An older Codex may take a model of its own that the plan no longer has: then the one its list names for this plan.
        const has = model && !quick ? null : ask('model/list', { limit: 100 }).then((x) => (x && x.data) || []).catch(() => []); const soon = () => Promise.race([has, new Promise((y) => { const t = setTimeout(() => y([]), 4000); if (t.unref) t.unref(); })]); const eyes = quick ? quickEyes(await soon(), model) : ''; let r = await open(eyes || model);
        if (has && !model && !eyes && r.model) { const list = await soon(); const seen = list.filter((m) => m && !m.hidden); if (seen.length && !list.some((m) => (m.model || m.id) === r.model)) { const m = seen.find((x) => x.isDefault) || seen[0]; r = await open(m.model || m.id); } }
        thread = (r.thread && r.thread.id) || '';
      },
      async send(content) {
        cut = false; const over = new Promise((r) => { done = r; });
        const r = await ask('turn/start', { threadId: thread, ...(think ? { effort: think } : {}), input: content.map((p, i) => (p.type === 'image' && !sees ? { type: 'text', text: unseen(content, i) } : p.type === 'image' ? { type: 'image', url: `data:${p.source.media_type};base64,${p.source.data}` } : { type: 'text', text: p.text })) });
        turn = turn || (r.turn && r.turn.id) || ''; if (cut) stop(); await over;
      },
      cut() { cut = true; stop(); }, think(x) { think = x; },
    };
  });
}

function acp(c, { dir, rules, kind, model, effort, sees: may, startMs, talks = false }) {
  return dressed(c, { kind, startMs }, (me) => {
    let session = ''; let sees = false; let first = true; let options = []; let wrote = false; let shut = false; let other = false; const own = (x) => !session || !x.sessionId || x.sessionId === session;
    const cancel = () => { if (session) tell('session/cancel', { sessionId: session }); };
    const { ask, tell } = rpc(c, {
      asked: (method, x) => { if (method !== 'session/request_permission') return undefined; const no = (x.options || []).find((o) => /^reject/.test(o.kind)) || (x.options || []).find((o) => /reject|deny/i.test(`${o.optionId} ${o.name}`)); return { outcome: no ? { outcome: 'selected', optionId: no.optionId } : { outcome: 'cancelled' } }; },
      told: (method, x) => {
        if (method !== 'session/update' || !own(x)) return; const u = x.update || {};
        if (u.sessionUpdate === 'agent_message_chunk') { const s = String((u.content && u.content.text) || ''); if (shut || !s) return; if (other && wrote) me.piece(); other = false; wrote = wrote || !!s.trim(); me.words(s); }
        // After its lines it keeps a list or reaches for something: the answer was over there. What it writes afterwards is the same once more, and would be done twice.
        else if (u.sessionUpdate === 'tool_call' && (wrote || (u.kind !== 'think' && !/todo|plan/i.test(String(u.title || ''))))) { if (wrote) shut = true; cancel(); }
        else if (u.sessionUpdate === 'agent_thought_chunk') { other = true; me.alive(); }
        else if (/^(?:tool_call|plan)/.test(String(u.sessionUpdate))) me.alive();
        // Everything else, such as its list of commands or a count of tokens, says nothing about this answer: a stuck one can go on sending it for ever.
      },
    });
    /** One of the choices the agent offers for a session, where it has this one. */
    const choose = async (what, value) => {
      const o = options.find((x) => x && (x.id === what[0] || what.includes(x.category))); const all = o ? (o.options || []).flatMap((x) => (x && x.options ? x.options : [x])).map((x) => x && x.value) : [];
      if (o && all.includes(value) && o.currentValue !== value) { const r = await ask('session/set_config_option', { sessionId: session, configId: o.id, value }); if (Array.isArray(r.configOptions)) options = r.configOptions; return true; }
      return !!o && o.currentValue === value;
    };
    return {
      async begin() {
        const i = await ask('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'swoopdive', title: 'SwoopDive', version: require('../package.json').version } });
        sees = may && !!(i.agentCapabilities && i.agentCapabilities.promptCapabilities && i.agentCapabilities.promptCapabilities.image);
        const have = (i.authMethods || []).find((m) => HAS_LOGIN.includes(m.id)); if (have) await ask('authenticate', { methodId: have.id });
        const r = await ask('session/new', { cwd: dir, mcpServers: [], ...(kind === 'grok' ? { _meta: { systemPromptOverride: rules + (talks ? GROK_LIST.replace('the lines, at once', 'what you write, at once') : GROK_LIST), agentProfile: talks ? GROK_TALKS : GROK_BARE } } : {}) }); session = r.sessionId || ''; options = Array.isArray(r.configOptions) ? r.configOptions : [];
        if (kind === 'grok') return; // it has had both on its command line
        if (!model) allowed(kind, (options.find((x) => x && x.id === 'model') || {}).currentValue || (r.models && r.models.currentModelId)); // its own choice
        if (model && !(await choose(['model'], model)) && r.models && (r.models.availableModels || []).some((x) => x.modelId === model) && r.models.currentModelId !== model) await ask('session/set_model', { sessionId: session, modelId: model });
        if (effort) await choose(['effort', 'thought_level'], effort).catch(() => {});
      },
      async send(content) {
        if (may && !sees && content.some((p, i) => p.type === 'image' && unseen(content, i) !== NO_PICTURE)) me.blind();
        const prompt = content.map((p, i) => (p.type !== 'image' ? { type: 'text', text: p.text } : sees ? { type: 'image', mimeType: p.source.media_type, data: p.source.data } : { type: 'text', text: unseen(content, i) }));
        // Where the protocol has no place for the rules they stand before the first message.
        if (first && kind !== 'grok') prompt.unshift({ type: 'text', text: `${rules}\n\nYou have no tools of your own here, and you must not try any: no shell, no files, no web.${talks ? '' : ' Answer with lines of the hand language only.'}` }); first = false; wrote = false; shut = false; other = false;
        const r = await ask('session/prompt', { sessionId: session, prompt }); const u = r.usage || (r._meta && r._meta.usage) || {}; me.used({ in: u.inputTokens || u.input_tokens, cached: u.cachedReadTokens || u.cachedInputTokens, out: u.outputTokens || u.output_tokens });
        me.over(r.stopReason === 'refusal' ? 'It refused to answer.' : '');
      },
      cut: cancel, think(x) { if (session) choose(['reasoning_effort', 'thought_level'], x).catch(() => {}); },
    };
  });
}

/** What the agent said went wrong, in words for the person. */
function wordsFor(name, text) {
  let t = String(text || '').replace(/\u001b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim();
  try { const o = JSON.parse(t); t = String((o.error && o.error.message) || o.message || t); } catch (_) {} // Codex hands the service's answer on as it is
  if (SIGNED_OUT.test(t)) return `${name} is not signed in on this computer. Press “Sign in” on the page AI, or say “Sign in to ${/^(?:Cursor|Grok|Kimi)$/.test(name) ? `the ${name} plan` : name}”.`; /* "Sign in to Grok" can mean the web page */
  if (/model is not supported when using Codex|requires a newer version of Codex/i.test(t)) return `${t.slice(0, 160)} The Codex on this computer may be too old for your plan: update it (npm install -g @openai/codex@latest), or pick another model in the settings.`;
  if (/usage limit|rate limit|limit reached|quota|\b429\b/i.test(t)) return `Your ${name} plan has reached its limit. ${t.slice(0, 160)}`;
  return t.slice(0, 300);
}

/** Cursor keeps a helper of its own running for every folder it was ever started in, and a folder in its own place as well: with a new folder for each start both grew with every job. So it always gets the same one, empty and the user's alone; anything odd about it, and it is a new one after all. */
function roomFor(kind, dir, tmp = os.tmpdir()) {
  if (kind !== 'cursor') return dir; const mine = process.getuid ? process.getuid() : ''; const room = path.join(tmp, `swoopdive-cursor${mine === '' ? '' : `-${mine}`}`);
  try { try { fs.mkdirSync(room, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; } const s = fs.lstatSync(room); return s.isDirectory() && (mine === '' || (s.uid === mine && !(s.mode & 0o022))) && !fs.readdirSync(room).length ? room : dir; } catch (_) { return dir; }
}

/** The program, started as a server in an empty folder. */
function started({ kind, command, model, effort, spawnFn, env, cwd }) {
  const args = kind === 'codex' ? [...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []), 'app-server'] : // an older Codex does not start at all where a newer one has written an effort into the settings that it does not know
    ACP_ARGS[kind]({ model, effort });
  const cmd = /\.(?:cmd|bat)$/i.test(command); const q = (a) => `"${String(a).replace(/"/g, '\\"')}"`; const clean = {}; for (const [k, v] of Object.entries({ ...env, ...ENV_MORE[kind] })) if (!/^(?:ELECTRON_RUN_AS_NODE|NODE_OPTIONS)$/.test(k)) clean[k] = v;
  const p = Object.keys(clean).find((k) => k.toLowerCase() === 'path') || 'PATH'; clean[p] = [path.dirname(command), clean[p]].filter((x) => x && x !== '.').join(path.delimiter);
  const c = spawnFn(cmd ? q(command) : command, cmd ? args.map(q) : args, { cwd, env: clean, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(cmd ? { shell: true } : {}) }); return withUs(c);
}
/** What was started here ends with this process, also when that ends in the middle of a question: a program that waits for something else does not see that nobody is there any more. */
const up = new Set(); let ends = false;
function withUs(c) { if (!ends) { ends = true; process.on('exit', () => { for (const x of up) { try { x.kill(); } catch (_) { /* gone */ } } }); } up.add(c); c.on('exit', () => up.delete(c)); c.on('close', () => up.delete(c)); c.on('error', () => { if (!c.pid) up.delete(c); }); return c; }

const COMMANDS = { codex: ['codex'], grok: ['grok'], copilot: ['copilot'], cursor: ['cursor-agent'], kimi: ['kimi'], opencode: ['opencode'] };
/** Where its program is on this computer; '' when it is not there. An app started from the Dock or the Start menu has no shell PATH, so the usual places are looked at too. */
function findAgent(kind, { env = process.env, home = os.homedir(), platform = process.platform, exists, names: inside = firstFile.namesIn, version = versionOf } = {}) {
  const win = platform === 'win32'; const p = win ? path.win32 : path.posix; const names = (COMMANDS[kind] || []).flatMap((n) => (win ? [`${n}.exe`, `${n}.cmd`] : [n])); if (win && kind === 'codex') names.push('codex-x86_64-pc-windows-msvc.exe', 'codex-aarch64-pc-windows-msvc.exe'); // WinGet leaves it that name where it may make no link
  const own = [p.join(home, '.local', 'bin'), p.join(home, `.${kind}`, 'bin'), ...(kind === 'kimi' ? [p.join(home, '.kimi-code', 'bin')] : [])]; const local = env.LOCALAPPDATA || p.join(home, 'AppData', 'Local'); if (kind === 'copilot') own.push(p.join(local, 'GitHubCopilotCLI'), p.join(local, 'Programs', 'Microsoft VS Code', 'bin', 'copilot-shim')); /* WinGet's, and the one that comes with VS Code */ const winget = p.join(local, 'Microsoft', 'WinGet');
  const shared = win ? [p.join(env.APPDATA || p.join(home, 'AppData', 'Roaming'), 'npm'), p.join(local, 'cursor-agent'), p.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'), p.join(winget, 'Links'), p.join(env.ProgramFiles || 'C:\\Program Files', 'WinGet', 'Links'), p.join(local, 'pnpm'), p.join(local, 'Volta', 'bin'), p.join(home, '.bun', 'bin'), p.join(home, 'scoop', 'shims'), p.join(env.ProgramData || 'C:\\ProgramData', 'chocolatey', 'bin'), ...inside(p.join(winget, 'Packages')).filter((n) => names.some((x) => n.toLowerCase().includes(x.replace(/\.\w+$/, '')))).map((n) => p.join(winget, 'Packages', n))]
    : ['/opt/homebrew/bin', '/usr/local/bin', p.join(home, '.volta', 'bin'), p.join(home, '.npm-global', 'bin'), p.join(home, '.bun', 'bin'), p.join(home, 'Library', 'pnpm')];
  const pick = (all) => (exists ? all.find(exists) || '' : firstFile(all)); const first = pick([...new Set([...String(env.PATH || env.Path || '').split(p.delimiter), ...own, ...shared])].filter((d) => d && p.isAbsolute(d)).flatMap((d) => names.map((n) => p.join(d, n))));
  if (kind !== 'codex') return first;
  // OpenAI's extension for VS Code brings a Codex of its own and keeps it up to date; one that was installed by hand once may know only models that a plan no longer has.
  const other = ['.vscode', '.vscode-insiders', '.cursor'].flatMap((x) => { const at = p.join(home, x, 'extensions'); return inside(at).filter((n) => /^openai\.chatgpt-/.test(n)).flatMap((n) => inside(p.join(at, n, 'bin')).map((m) => p.join(at, n, 'bin', m, win ? 'codex.exe' : 'codex'))); }).filter((f) => pick([f]));
  if (!other.length) return first; const rank = (f) => (/(\d+)\.(\d+)\.(\d+)/.exec(version(f) || '') || [0, 0, 0, 0]).slice(1).map(Number); const newer = (a, b) => { const x = rank(a); const y = rank(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  return other.reduce((best, f) => (!best || newer(f, best) ? f : best), first);
}
const versions = new Map();
/** What a program says of its version, asked once for each file as it is; one that gave no answer is asked again after a minute. On Windows a program from npm is a .cmd, and that needs a shell. */
function versionOf(file, run = spawnSync, now = Date.now) {
  try { const at = `${file}:${fs.statSync(file).mtimeMs}`; const had = versions.get(at); if (!had || (!had.says && now() - had.when > 60000)) { const cmd = /\.(?:cmd|bat)$/i.test(file); const r = run(cmd ? `"${file}"` : file, ['--version'], { ...(cmd ? { shell: true } : {}), encoding: 'utf8', timeout: 5000, windowsHide: true, env: { ...process.env, PATH: [path.dirname(file), process.env.PATH].filter(Boolean).join(path.delimiter) } }); versions.set(at, { says: r.status === 0 ? String(r.stdout || '') : '', when: now() }); } return versions.get(at).says; } catch (_) { return ''; }
}

/** The same for an app with a window: nothing stands still for it. '' until the program has said it; `news` is called then, and whoever needs the right one now waits for versionsKnown(). */
const soon = new Map();
function versionSoon(file, news = () => {}, start = spawn, now = Date.now) {
  let at; try { at = `${file}:${fs.statSync(file).mtimeMs}`; } catch (_) { return ''; } const had = versions.get(at); if (had && (had.says || now() - had.when <= 60000)) return had.says; if (soon.has(at)) return '';
  soon.set(at, new Promise((done) => {
    let out = ''; let c = null; let late = null; const over = (says) => { if (!soon.has(at)) return; clearTimeout(late); soon.delete(at); versions.set(at, { says, when: now() }); done(); if (says) news(); }; const cmd = /\.(?:cmd|bat)$/i.test(file);
    try { c = start(cmd ? `"${file}"` : file, ['--version'], { ...(cmd ? { shell: true } : {}), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: { ...process.env, PATH: [path.dirname(file), process.env.PATH].filter(Boolean).join(path.delimiter) } }); } catch (_) { setImmediate(over, ''); return; }
    late = setTimeout(() => { try { c.kill(); } catch (_) {} over(''); }, 10000); if (late.unref) late.unref(); c.stdout.on('data', (b) => { out += b; }); c.on('error', () => over('')); c.on('close', (code) => over(code === 0 ? out : ''));
  })); return '';
}
const versionsKnown = () => Promise.all([...soon.values()]);

/** Its models, as it lists them itself: `[{ id, name, own, sees }]`, `own` the one it takes when none is named. Nothing is asked of an AI. */
async function agentModels({ kind, command, spawnFn = spawn, env = process.env, ms = 20000 }) {
  if (!NAMES[kind]) throw new Error(`There is no way to ${kind}.`); const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-'));
  const at = roomFor(kind, cwd); const c = started({ kind, command, model: '', effort: '', spawnFn, env, cwd: at }); let late = null; const { ask, tell } = rpc(c, { told: () => {}, asked: () => undefined });
  const gone = new Promise((_, no) => { c.on('error', () => no(new Error(`${NAMES[kind]} could not be started.`))); c.on('close', () => no(new Error(`${NAMES[kind]} ended without an answer.`))); late = setTimeout(() => no(new Error(`${NAMES[kind]} did not answer.`)), ms); });
  const look = async () => {
    if (kind === 'codex') {
      await ask('initialize', { clientInfo: { name: 'swoopdive', title: 'SwoopDive', version: require('../package.json').version } }); tell('initialized'); const r = await ask('model/list', { limit: 100 });
      return (r.data || []).filter((m) => m && !m.hidden).map((m) => ({ id: m.model || m.id, name: m.displayName || m.model || m.id, own: !!m.isDefault, sees: !Array.isArray(m.inputModalities) || m.inputModalities.includes('image') }));
    }
    const i = await ask('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'swoopdive', title: 'SwoopDive', version: require('../package.json').version } });
    const have = (i.authMethods || []).find((m) => HAS_LOGIN.includes(m.id)); if (have) await ask('authenticate', { methodId: have.id }); const r = await ask('session/new', { cwd: at, mcpServers: [] });
    const o = (r.configOptions || []).find((x) => x && (x.id === 'model' || x.category === 'model')); const list = o ? (o.options || []).flatMap((x) => (x && x.options ? x.options : [x])).filter(Boolean).map((x) => ({ id: x.value, name: x.name || x.value, own: x.value === o.currentValue })) : ((r.models && r.models.availableModels) || []).map((x) => ({ id: x.modelId, name: x.name || x.modelId, own: x.modelId === r.models.currentModelId }));
    return list.filter((x) => through(kind, x.id)).map((x) => ({ ...x, sees: true }));
  };
  try { return await Promise.race([look(), gone]); } catch (e) { throw new Error(wordsFor(NAMES[kind], e && e.message)); } finally { clearTimeout(late); gone.catch(() => {}); try { c.stdin.end(); } catch (_) {} try { c.kill(); } catch (_) {} fs.rm(cwd, { recursive: true, force: true }, () => {}); }
}

/**
 * The same driver as createClaudeLines, over another agent.
 * @param {object} o
 * @param {'codex'|'grok'|'copilot'|'cursor'|'kimi'|'opencode'} o.kind
 * @param {string} o.command   its command
 * @param {string} [o.model]   one of its models; '' is its own choice
 * @param {boolean} [o.sees]   false: a model that takes no pictures
 */
function createCliLines({ kind, command, model = '', effort = 'low', harder = 'high', fast = false, sees = true, startMs = 45000, spawnFn = spawn, env = process.env, home = os.homedir(), ...rest }) {
  if (!NAMES[kind]) throw new Error(`There is no way to ${kind}.`); const name = NAMES[kind]; allowed(kind, model);
  const open = ({ dir, rules, quick = false }) => (kind === 'codex' ? codex : acp)(started({ kind, command, model, effort, spawnFn, env, cwd: roomFor(kind, dir) }), { dir: roomFor(kind, dir), rules, quick, model, effort: quick ? 'low' : effort, kind, sees, fast, startMs, servers: kind === 'codex' ? serversOf(env, home) : [] });
  return createClaudeLines({ again: kind === 'cursor', ...rest, command, model, effort, harder, env, open, name, plain: (t) => wordsFor(name, t) });
}
/** Does it answer, signed in and with this model? One word is asked for; nothing of the screen is sent. → what it said; throws what is wrong. */
async function askAgent({ kind, command, model = '', text = 'Answer with the one word: ready', rules = 'Answer in one word.', spawnFn = spawn, env = process.env, home = os.homedir(), ms = 60000 }) {
  if (!NAMES[kind]) throw new Error(`There is no way to ${kind}.`); allowed(kind, model); const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-'));
  const c = (kind === 'codex' ? codex : acp)(started({ kind, command, model, effort: 'low', spawnFn, env, cwd: roomFor(kind, cwd) }), { dir: roomFor(kind, cwd), rules, model, effort: 'low', kind, sees: true, servers: kind === 'codex' ? serversOf(env, home) : [] }); let late = null; let said = '';
  try {
    return await new Promise((yes, no) => {
      late = setTimeout(() => no(new Error(`${NAMES[kind]} did not answer.`)), ms); c.on('error', () => no(new Error(`${NAMES[kind]} could not be started.`))); c.on('close', () => no(new Error(`${NAMES[kind]} ended without an answer.`)));
      c.stdout.on('data', (l) => { const m = JSON.parse(l); const d = m.event && m.event.delta; if (d && d.type === 'text_delta') said += d.text; if (m.type === 'result') { if (m.is_error) no(new Error(wordsFor(NAMES[kind], m.result))); else yes(said.trim()); } });
      c.stdin.write(JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text }] } }));
    });
  } finally { clearTimeout(late); c.stdin.end(); c.kill(); fs.rm(cwd, { recursive: true, force: true }, () => {}); }
}

/** Answers that somebody waits for: see agent-asker.js. */
function createCliAsker({ kind, model = '', ...o }) {
  if (!NAMES[kind]) throw new Error(`There is no way to ${kind}.`); allowed(kind, model); const open = (x) => (kind === 'codex' ? codex : acp)(started({ ...x, cwd: roomFor(kind, x.dir) }), { ...x, dir: roomFor(kind, x.dir), sees: false, talks: true, servers: kind === 'codex' ? serversOf(x.env, x.home) : [] });
  return createAgentAsker({ ...o, kind, model, open, name: NAMES[kind], plain: (t) => wordsFor(NAMES[kind], t) });
}

module.exports = { createCliLines, createCliAsker, askAgent, findAgent, versionOf, versionSoon, versionsKnown, agentModels, through, NAMES, codexConfig, serversOf, wordsFor, roomFor };
