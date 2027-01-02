'use strict';
/**
 * SwoopDive is Akron's only computer use. The chat agent's way to it: `mcp__computer__swoopdive { task, app }` hands over a
 * whole job on the screen (any app, any browser, several of them) and answers when it has ended. The chat's own model
 * drives it, or the best signed-in one that can (swoopdive-chat.js runJob); the live model only when none of them can.
 *
 * It resolves to the executor `computer_swoopdive_run`, so tools.js gates it like every other Computer Use tool
 * (settings rules, plan mode, the "Allow Computer Use?" card at the full-control tier where the chat's mode asks).
 * The task text is written by the chat model, not by the user: paying is only taken as asked for when the user's
 * own message says so (`userWords`), else SwoopDive's own card asks first.
 *
 * With the SwoopDive button on, a chat's own model drives instead, step by step (`STEP_DEFS`, the package's MCP tools).
 *
 * ipc/ipc-swoopdive.js registers the running service here (one per app); without it (the headless CLI) the tool
 * is not offered and says so when called.
 */
const NAME = 'mcp__computer__swoopdive';
let service = null;

const DEFS = [
  {
    name: NAME,
    description: '[computer] Turn on SwoopDive, Akron\'s computer use, for one job on the user\'s screen: it sees the whole screen and works with a pointer of its own in any app and any browser, switching between them as needed. It is the only way to use the screen, so call it yourself whenever a request needs a desktop app or something only the screen shows; for files, code, commands and web pages your other tools are quicker. Give the complete task with every value it needs, the app to start in, and what the screen shows when it is finished. It works alone until the job has ended (9 minutes at most) and answers with how it ended; when the user takes the mouse or keyboard, it waits for them and goes on by itself. Check the result before you say that it is done. Never put passwords, codes or card numbers in the task.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete job in plain words, e.g. "In Numbers, open Budget, add a row Hosting 40 under Software, save it. Done when the total shows 1,240."' },
        app: { type: 'string', description: 'The app to start in, by its name, e.g. "Numbers". Leave out to start from what is in front.' },
        maxMinutes: { type: 'number', description: 'Stop after this many minutes (1 to 9, default 9)' },
      },
      required: ['task'],
    },
  },
];

// The steps themselves, for a chat with the SwoopDive button on (swoopdive-chat.js): its own model drives.
const STEP_PREFIX = 'mcp__computer__';
const STEP_DEFS = require('../swoopdive/src/mcp').TOOLS.map((t) => ({ name: STEP_PREFIX + t.name, description: `[computer] ${t.description}`, parameters: t.inputSchema }));
const STEP_NAMES = STEP_DEFS.map((d) => d.name);
const isStep = (name) => STEP_NAMES.includes(String(name || ''));
// Akron's older single tools (screenshot, click, type …) are gone since 1.8.60; a chat, skill or CLI may still name one.
const isRetired = (name) => /^(?:mcp__computer__|computer_)(?!swoopdive|replay_desktop_skill|desktop_record)/.test(String(name || ''));
const RETIRED_NOTE = 'That tool is gone: Akron uses the computer through SwoopDive only. Call mcp__computer__swoopdive with the whole job: { "task": "what to do, and what the screen shows when it is finished" }.';
/** Why no step can be done now, in words for the person, or ''. */
function stepsUnavailable(how) { try { return service && service.stepsUnavailable ? service.stepsUnavailable(how) : 'SwoopDive needs the Akron Code window; it is not available here.'; } catch (e) { return String((e && e.message) || e); } }
// The chat whose job is on the screen. Another chat neither steps in it nor ends it.
let owner = null; let driving = false; // owner: also read by swoopdive-abilities.js; driving: a driver of the package has the hands for a whole job
async function endSteps(conv = '') { if (owner !== String(conv || '')) return; owner = null; try { if (service && service.endSteps) await service.endSteps(); } catch (_) {} }
/** One step call: `{ content, imageDataUrl }`, the picture being what the screen shows after it. */
async function executeStep(name, args = {}, ctx = {}) {
  const chat = require('./swoopdive-chat');
  const who = String(ctx.convId || ctx.swoopdiveFor || '');
  if (who && !chat.allows(who)) return { content: 'SwoopDive is not switched on for this chat (the button at the message box).', isError: true };
  if (!service || !service.step) return { content: stepsUnavailable(), isError: true };
  if (owner !== null && owner !== who && (driving || (service.busy && service.busy()))) return { content: 'SwoopDive is working on another chat\'s job, and there is only one mouse. Tell the user to wait for that job or stop it.', isError: true };
  if (/_start$/.test(name) || owner === null) owner = who;
  const r = await service.step(name.slice(STEP_PREFIX.length), args, { signal: ctx.signal || null, words: chat.userWords(who) });
  const text = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  const pic = (r.content || []).find((c) => c.type === 'image');
  return { content: text || 'Done.', ...(r.isError ? { isError: true } : {}), ...(pic ? { imageDataUrl: `data:${pic.mimeType};base64,${pic.data}` } : {}) };
}

/** A whole job by a driver of the package (swoopdive-drive.js): `run(tools)` gets SwoopDive's hands, and no other chat steps in. → what `run` answers, or `{ busy }`. */
async function withHands(who, { signal = null, pause = null } = {}, run) {
  const chat = require('./swoopdive-chat'); const id = String(who || '');
  if (!service || !service.hands || !chat.allows(id)) return null;
  if (driving || (service.busy && service.busy())) return { busy: 'SwoopDive is already working on another job, and there is only one mouse. Wait for it, or stop it.' };
  owner = id; driving = true;
  try { return await run(() => service.hands({ words: chat.userWords(id), pause, signal })); } finally { await endSteps(id); driving = false; }
}

// A request that needs the screen: "use my computer", "in Calculator", "open DaVinci Resolve", in Akron's eight languages.
// Such a turn keeps Akron's full set of tools (a short request otherwise runs with a coding model's few), and this one is sent with it.
const DEVICE = '(?:computer|mac|macbook|imac|pc|laptop|desktop|mouse|keyboard|screen)';
const APPS = '(?:calculator|textedit|finder|(?:file|windows) explorer|notepad|ms ?paint|(?:microsoft|ms) (?:word|excel|powerpoint|outlook|teams|paint)|photoshop|illustrator|lightroom|davinci(?: resolve)?|final cut(?: pro)?|premiere(?: pro)?|after effects|imovie|garageband|logic pro|keynote|libreoffice|system settings|system preferences|control panel|task manager|activity monitor|apple (?:notes|music|mail|calendar|reminders|maps)|(?:spotify|slack|discord|zoom|whatsapp|telegram|figma|blender)(?! ?(?:api|bot|sdk|webhook|clone|oauth|integration|plugin|app(?:s|lication)? (?:in|with|using))))';
const WANTS_RE = [
  /\b(?:swoop|deep) ?dive\b(?! into)/i,
  new RegExp(`\\b(?:use|using|control|operate|drive|take over|move|work on)\\s+(?:my|the|this|your)\\s+${DEVICE}\\b`, 'i'),
  new RegExp(`\\b(?:open|launch|switch to|use|using|in|into|with|from)\\s+(?:the\\s+|my\\s+)?${APPS}\\b`, 'i'),
  /\b(?:open|launch|switch to)\s+(?:the\s+|my\s+)?(?:notes|calendar|reminders|mail|photos|music|maps|contacts|settings|numbers|pages|preview|camera|store|messages) app\b/i,
  /(?:usa|utiliza|controla) (?:mi|el) (?:ordenador|computadora|pantalla)|(?:utilise|contrôle) (?:mon|l['’])\s?(?:ordinateur|écran)|(?:benutze|nutze|steuere) (?:meinen|den) (?:computer|rechner|bildschirm)/i,
  /(?:আমার|এই) কম্পিউটার|(?:मेरे|मेरा|इस) कंप्यूटर|(?:使用|操作|控制|用)(?:我的|这台)?(?:电脑|计算机|屏幕)|(?:استخدم|تحكم في) (?:حاسوبي|جهازي|الحاسوب|الكمبيوتر|الشاشة)/,
];
function wantsComputer(text, convId = '') {
  if (convId && require('./swoopdive-abilities').now().chat(convId).answers) return true; // "yes, send it": the answer to what SwoopDive has ready on the screen
  const t = String(text || '').slice(0, 4000); return WANTS_RE.some((re) => re.test(t));
}

function setService(s) { service = s || null; }
/** Offered to a model only where it can run: switched on, on a platform with a helper. */
function offered() { try { return !!(service && service.ready()); } catch (_) { return false; } }

async function execute(args = {}, ctx = {}) {
  const no = (content) => ({ content, isError: true });
  if (!service) return no('SwoopDive needs the Akron app window; it is not available here.');
  const task = String(args.task || '').trim();
  if (!task) return no('SwoopDive needs a task: say what to do and what the screen shows when it is finished.');
  const by = ctx.swoopdiveTurn && typeof ctx.swoopdiveTurn.runAgent === 'function' ? ctx.swoopdiveTurn : typeof ctx.runAgent === 'function' ? ctx : null;
  if (by) {
    const r = await require('./swoopdive-chat').runJob({ task, app: typeof args.app === 'string' ? args.app.trim() : '', words: String(ctx.userWords || ''), cwd: ctx.cwd, signal: ctx.signal || null, runAgent: by.runAgent, provider: by.provider, orchestrator: by.poolOrchestrator || by.orchestrator, convId: ctx.convId || ctx.swoopdiveFor || '', maxMinutes: args.maxMinutes, show: typeof ctx.emit === 'function' ? ctx.emit : null });
    if (r.used && r.used.total_tokens > 0 && typeof ctx.emit === 'function') { try { ctx.emit({ type: 'usage', subagent: 'SwoopDive', usage: r.used, model: r.used.model }); } catch (_) {} }
    if (!r.noModel || !(service.live && service.live())) return r.ok ? r.text : no(r.text);
  }
  const minutes = Number(args.maxMinutes);
  const started = await service.start({ task, app: typeof args.app === 'string' ? args.app.trim() : '', words: String(ctx.userWords || ''), maxMs: (Number.isFinite(minutes) && minutes > 0 ? Math.min(10, Math.max(1, minutes)) : 5) * 60000, signal: ctx.signal || null });
  if (!started.ok) return no(started.error || 'SwoopDive could not start.');
  const e = await started.ended;
  const text = `SwoopDive ended (${e.status}): ${e.message || 'no message'} [${e.actions || 0} actions, ${((e.ms || 0) / 1000).toFixed(1)} s]`;
  if (e.status === 'done') return text;
  return no(`${text}${e.status === 'stopped' ? ' The user stopped it: do not start it again unless they ask.' : ''}`);
}

/** The window's button shows it while an agent's own job runs. */
function announce(evt) { try { if (service && service.announce) service.announce(evt); } catch (_) {} }
const busy = () => { try { return !!(service && service.busy && service.busy()); } catch (_) { return false; } };

/** How long, in ms and all together, the user has had the mouse or keyboard while a job waited for them. */
const handTime = () => { try { return (service && service.handTime && service.handTime()) || 0; } catch (_) { return 0; } };

module.exports = { onScreen: () => owner, handTime, isRetired, RETIRED_NOTE, announce, busy, NAME, DEFS, STEP_DEFS, STEP_NAMES, isStep, stepsUnavailable, endSteps, executeStep, withHands, wantsComputer, setService, offered, execute };
