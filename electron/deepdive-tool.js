'use strict';
/**
 * The chat agent's way to use Deepdive: `mcp__computer__deepdive { task, app }` hands a whole job on the screen
 * (any app, any browser, several of them) to the live agent and answers when it has ended.
 *
 * It resolves to the executor `computer_deepdive_run`, so tools.js gates it like every other Computer Use tool
 * (settings rules, plan mode, the "Allow Computer Use?" card at the full-control tier where the chat's mode asks).
 * The task text is written by the chat model, not by the user: paying is only taken as asked for when the user's
 * own message says so (`userWords`), else Deepdive's own card asks first.
 *
 * ipc/ipc-deepdive.js registers the running service here (one per app); without it (the headless CLI) the tool
 * is not offered and says so when called.
 */
const NAME = 'mcp__computer__deepdive';
let service = null;

const DEFS = [
  {
    name: NAME,
    description: '[computer] Hand a whole job on the user\'s screen to Deepdive, Akron\'s fast live computer agent: it watches the screen as it changes and uses the real mouse and keyboard in any app and any browser, switching between them as needed. Prefer it to single click/type calls when a job takes more than two or three steps in desktop apps. Give the complete task with every value it needs, the app to start in, and what the screen shows when it is finished. It works alone until the job has ended (up to 10 minutes) and answers with how it ended; check the result before you say that it is done. Never put passwords, codes or card numbers in the task.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'The complete job in plain words, e.g. "In Numbers, open Budget, add a row Hosting 40 under Software, save it. Done when the total shows 1,240."' },
        app: { type: 'string', description: 'The app to start in, by its name, e.g. "Numbers". Leave out to start from what is in front.' },
        maxMinutes: { type: 'number', description: 'Stop after this many minutes (1 to 10, default 5)' },
      },
      required: ['task'],
    },
  },
];

// A request that needs the screen: "use my computer", "in Calculator", "open DaVinci Resolve", in Akron's eight languages.
// Such a turn keeps Akron's full set of tools (a short request otherwise runs with a coding model's few), and this one is sent with it.
const DEVICE = '(?:computer|mac|macbook|imac|pc|laptop|desktop|mouse|keyboard|screen)';
const APPS = '(?:calculator|textedit|finder|(?:file|windows) explorer|notepad|ms ?paint|(?:microsoft|ms) (?:word|excel|powerpoint|outlook|teams|paint)|photoshop|illustrator|lightroom|davinci(?: resolve)?|final cut(?: pro)?|premiere(?: pro)?|after effects|imovie|garageband|logic pro|keynote|libreoffice|system settings|system preferences|control panel|task manager|activity monitor|apple (?:notes|music|mail|calendar|reminders|maps)|(?:spotify|slack|discord|zoom|whatsapp|telegram|figma|blender)(?! ?(?:api|bot|sdk|webhook|clone|oauth|integration|plugin|app(?:s|lication)? (?:in|with|using))))';
const WANTS_RE = [
  /\bdeep ?dive\b(?! into)/i,
  new RegExp(`\\b(?:use|using|control|operate|drive|take over|move|work on)\\s+(?:my|the|this|your)\\s+${DEVICE}\\b`, 'i'),
  new RegExp(`\\b(?:open|launch|switch to|use|using|in|into|with|from)\\s+(?:the\\s+|my\\s+)?${APPS}\\b`, 'i'),
  /\b(?:open|launch|switch to)\s+(?:the\s+|my\s+)?(?:notes|calendar|reminders|mail|photos|music|maps|contacts|settings|numbers|pages|preview|camera|store|messages) app\b/i,
  /(?:usa|utiliza|controla) (?:mi|el) (?:ordenador|computadora|pantalla)|(?:utilise|contrôle) (?:mon|l['’])\s?(?:ordinateur|écran)|(?:benutze|nutze|steuere) (?:meinen|den) (?:computer|rechner|bildschirm)/i,
  /(?:আমার|এই) কম্পিউটার|(?:मेरे|मेरा|इस) कंप्यूटर|(?:使用|操作|控制|用)(?:我的|这台)?(?:电脑|计算机|屏幕)|(?:استخدم|تحكم في) (?:حاسوبي|جهازي|الحاسوب|الكمبيوتر|الشاشة)/,
];
function wantsComputer(text) { const t = String(text || '').slice(0, 4000); return WANTS_RE.some((re) => re.test(t)); }

function setService(s) { service = s || null; }
/** Offered to a model only where it can run: switched on, on a platform with a helper. */
function offered() { try { return !!(service && service.ready()); } catch (_) { return false; } }

async function execute(args = {}, ctx = {}) {
  const no = (content) => ({ content, isError: true });
  if (!service) return no('Deepdive needs the Akron app window; it is not available here.');
  const task = String(args.task || '').trim();
  if (!task) return no('Deepdive needs a task: say what to do and what the screen shows when it is finished.');
  const minutes = Number(args.maxMinutes);
  const started = await service.start({ task, app: typeof args.app === 'string' ? args.app.trim() : '', words: String(ctx.userWords || ''), maxMs: (Number.isFinite(minutes) && minutes > 0 ? Math.min(10, Math.max(1, minutes)) : 5) * 60000, signal: ctx.signal || null });
  if (!started.ok) return no(started.error || 'Deepdive could not start.');
  const e = await started.ended;
  const text = `Deepdive ended (${e.status}): ${e.message || 'no message'} [${e.actions || 0} actions, ${((e.ms || 0) / 1000).toFixed(1)} s]`;
  if (e.status === 'done') return text;
  return no(`${text}${e.status === 'stopped' ? ' The user stopped it: do not start it again unless they ask.' : ''}`);
}

module.exports = { NAME, DEFS, wantsComputer, setService, offered, execute };
