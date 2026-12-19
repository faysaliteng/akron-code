/**
 * Which of the computer's Settings the paired phone may see and change (plan item 9b; owner,
 * 3 Dec 14:45: "app must have all kinds of settings remote control"). Built from an inventory of
 * every control in the Settings window (SettingsModalBody, ExtendedSettingsPanels,
 * SettingsSections, NetworkPrivacyCard, FirstRunSettings); each `set` calls the same setter the
 * Settings page uses.
 *
 * Rules (owner's hard limits and docs/PRODUCTION-READY.md item 9b):
 *  - keys, tokens, passwords, sign-ins and endpoint URLs never reach the phone;
 *  - a switch that lets the agent do more without asking, opens a connection or sends data off this
 *    computer can be turned OFF from the phone but only turned ON at the computer (`locked` while
 *    off, `safe` = the value allowed while locked); a protection can be turned ON from the phone
 *    but only turned OFF at the computer.
 *
 * `ctx` (from App.jsx): settings, patch(next), features, saveFeat(next), provider, setProvider(fn),
 * orchestrator, saveOrch(next), orchConfigured(), permissions, setPermissions(v), skills,
 * normalizeTypography, main { tiny, tinyData, quietHours, net, curated, linkOpen }, and ipc
 * { akronTiny, tinyData, setQuietHours, netPolicySet, setMemoryAutoCurate, setSkillEnabled,
 * setPreventSleep, setLinkOpen, setLocal, setCodeTheme }.
 */
import { LOOKS, LAYOUTS, lookSettings } from '../components/firstrun/firstRun.js';
import { surfaceFinishOf, bgPatternOf } from './surfaceFinish.js';

export const PHONE_SECTIONS = [
  { id: 'appearance', title: 'Appearance', sub: 'Look, colours, theme, layout, fonts' },
  { id: 'chat', title: 'Chat view', sub: 'Messages, widths, timestamps, buttons' },
  { id: 'notifications', title: 'Notifications', sub: 'Desktop alerts, sounds, quiet hours' },
  { id: 'models', title: 'Models & routing', sub: 'Thinking, tools, Auto, Orchestrator, Akron Tiny' },
  { id: 'agents', title: 'Agents & tools', sub: 'Profile, review, Swarm limits, sub-agents' },
  { id: 'security', title: 'Security & privacy', sub: 'Permissions, computer use, connections' },
  { id: 'voice', title: 'Voice', sub: 'Dictation engine and language' },
  { id: 'memory', title: 'Memory', sub: 'Long-term memory' },
  { id: 'skills', title: 'Skills', sub: 'Turn skills on or off' },
  { id: 'git', title: 'Worktrees', sub: 'Branch names' },
  { id: 'updates', title: 'Updates', sub: 'Channel and checks' },
  { id: 'system', title: 'System', sub: 'Language, startup, sleep, tray' },
];

const ON_AT_COMPUTER = 'Turn this on at the computer: it lets Akron do more without asking.';
const NET_AT_COMPUTER = 'Turn this on at the computer: it opens a connection to the internet.';
const SEND_AT_COMPUTER = 'Turn this on at the computer: it sends data off this computer.';
const OPEN_AT_COMPUTER = 'Turn this on at the computer: it opens this computer to other devices.';
const PROTECT_AT_COMPUTER = 'Turn this off at the computer: it protects you.';
const VOICE_AT_COMPUTER = 'Sending your voice off this computer is chosen at the computer.';

const S = (ctx) => ctx.settings || {};
const F = (ctx) => ctx.features || {};
const P = (ctx) => ctx.provider || {};
const M = (ctx) => ctx.main || {};

// A setting stored straight in `settings`.
function st(id, section, label, type, key, extra = {}) {
  return { id, section, label, type, get: (ctx) => S(ctx)[key], set: (ctx, v) => ctx.patch({ [key]: v }), ...extra };
}
// A switch that may only be turned on at the computer.
const onAtComputer = (msg = ON_AT_COMPUTER) => ({ locked: (_ctx, v) => (v ? '' : msg), safe: (v) => v === false });
// A protection that may only be turned off at the computer.
const offAtComputer = (msg = PROTECT_AT_COMPUTER) => ({ locked: (_ctx, v) => (v ? msg : ''), safe: (v) => v === true });

function typo(ctx, key, v) {
  const cur = S(ctx).typography || {};
  const norm = typeof ctx.normalizeTypography === 'function' ? ctx.normalizeTypography : (t) => t;
  ctx.patch({ typography: norm({ ...cur, [key]: v }) });
}

const ACCENTS = [['#10b981', 'Emerald'], ['#06b6d4', 'Cyan'], ['#3b82f6', 'Blue'], ['#8b5cf6', 'Violet'], ['#f59e0b', 'Amber'], ['#f43f5e', 'Rose']];
const SOUNDS = [['staplebops-01', 'Staplebops 01'], ['staplebops-02', 'Staplebops 02'], ['staplebops-05', 'Staplebops 05'], ['aurora-01', 'Aurora Chime'], ['soft-pulse', 'Soft Pulse'], ['none', 'None (muted)']];
const NOTIF_DEFAULTS = { agent: true, permissions: true, questions: true, errors: false, notifyWhenFocused: false, sound: false };
const SOUND_DEFAULTS = { agent: 'staplebops-01', permissions: 'staplebops-02', questions: 'staplebops-05', errors: 'none' };
const SUBAGENTS = [['Explore', 'Explore'], ['Plan', 'Plan'], ['Bash', 'Bash'], ['verifier', 'Verifier'], ['code-reviewer', 'Code reviewer']];
const PERMS = [['ask', 'Ask first'], ['auto', 'Auto'], ['acceptEdits', 'Edits only'], ['plan', 'Plan']];
// How much each mode lets Akron do without asking; the same order as App.jsx and the main process.
const PERM_RANK = { plan: 0, ask: 1, acceptEdits: 2, auto: 3, bypass: 4 };
const permRank = (m) => (Object.prototype.hasOwnProperty.call(PERM_RANK, m) ? PERM_RANK[m] : 4);
const LOOSER_AT_COMPUTER = 'Modes that ask less are chosen at the computer.';
// Hunt 59 r4, item 2: the phone may make Akron ask more, never less. It is offered only the
// current mode and the stricter ones, and `set` refuses a looser one even if one is sent.
export function phonePermissionChoices(current) {
  const cur = String(current || 'ask');
  const out = PERMS.filter(([v]) => permRank(v) <= permRank(cur));
  if (cur === 'bypass') out.push(['bypass', 'Full access (set at the computer)']);
  return out;
}

export function buildPhoneEntries(ctx) {
  const E = [];
  // ---------- Appearance ----------
  const lookChoices = LOOKS.map((l) => [l.id, l.label]);
  E.push({ id: 'appearance.look', section: 'appearance', group: 'Look', label: 'Look', type: 'choice', choices: lookChoices,
    get: (c) => S(c).look || 'akron',
    set: (c, v) => { c.patch(lookSettings(v)); } });
  E.push(st('appearance.theme', 'appearance', 'Theme', 'choice', 'theme', { group: 'Look', choices: [['auto', 'System'], ['dark', 'Dark'], ['light', 'Light']] }));
  const acc = String(S(ctx).accentColor || '').toLowerCase();
  E.push({ id: 'appearance.accent', section: 'appearance', group: 'Look', label: 'Accent colour', type: 'choice',
    choices: ACCENTS.some(([v]) => v === acc) || !acc ? ACCENTS : [...ACCENTS, [acc, `Custom (${acc})`]],
    get: (c) => String(S(c).accentColor || '').toLowerCase(), set: (c, v) => c.patch({ accentColor: v }) });
  E.push(st('appearance.accentCustom', 'appearance', 'Custom accent colour', 'text', 'accentColor', { group: 'Look', sub: 'A colour like #10b981', placeholder: '#10b981', maxLength: 7, pattern: /^#[0-9a-fA-F]{6}$/, patternHint: 'Use a colour like #10b981' }));
  E.push({ ...st('appearance.surface', 'appearance', 'Surface finish', 'choice', 'surfaceFinish', { group: 'Look', choices: [['clean', 'Clean'], ['emerald-carbon', 'Emerald carbon'], ['matte-obsidian', 'Matte obsidian'], ['midnight-glass', 'Midnight glass'], ['minimal-slate', 'Minimal slate']] }),
    // Item 91 F1: the phone shows what the computer draws, and Clean or Solid picked here stays.
    get: (c) => surfaceFinishOf(S(c)),
    set: (c, v) => c.patch({ surfaceFinish: v, keepClean: v === 'clean', keepEmerald: v === 'emerald-carbon' }) });
  E.push({ ...st('appearance.bgPattern', 'appearance', 'Background', 'choice', 'bgPattern', { group: 'Look', choices: [['carbon-weave', 'Carbon weave'], ['ambient-glow', 'Ambient glow'], ['solid', 'Solid']] }),
    get: (c) => bgPatternOf(S(c)),
    set: (c, v) => c.patch({ bgPattern: v, keepSolid: v === 'solid' }) });
  E.push(st('appearance.glow', 'appearance', 'Accent glow', 'choice', 'accentGlow', { group: 'Look', choices: [['none', 'None'], ['subtle', 'Subtle'], ['vibrant', 'Vibrant']] }));
  E.push(st('appearance.blur', 'appearance', 'Glass blur', 'choice', 'glassBlur', { group: 'Look', choices: [['off', 'Off'], ['standard', 'Standard'], ['deep', 'Deep']] }));
  E.push({ ...st('appearance.codeTheme', 'appearance', 'Code theme', 'choice', 'codeTheme', { group: 'Look', choices: [['akron', 'Akron'], ['github-dark', 'GitHub dark'], ['one-dark', 'One dark'], ['light', 'Light']] }),
    get: (c) => S(c).codeTheme || 'akron',
    set: (c, v) => { c.patch({ codeTheme: v }); if (c.ipc && c.ipc.setCodeTheme) c.ipc.setCodeTheme(v); } });
  E.push(st('appearance.layout', 'appearance', 'Layout', 'choice', 'layout', { group: 'Layout', choices: LAYOUTS.map((l) => [l.id, l.label]) }));
  E.push({ ...st('appearance.radius', 'appearance', 'Corner radius', 'choice', 'borderRadius', { group: 'Layout', choices: [['sharp', 'Sharp'], ['balanced', 'Balanced'], ['rounded', 'Rounded']] }) });
  E.push(st('appearance.sidebarWidth', 'appearance', 'Sidebar width', 'number', 'sidebarWidth', { group: 'Layout', min: 240, max: 560, step: 4, sub: 'Pixels' }));
  E.push(st('appearance.uiFont', 'appearance', 'Interface font', 'choice', 'uiFontFamily', { group: 'Text', choices: [['inter', 'Inter'], ['jakarta', 'Jakarta'], ['mono', 'Mono']] }));
  E.push(st('appearance.chatFontSize', 'appearance', 'Chat font size', 'number', 'chatFontSize', { group: 'Text', min: 12, max: 18, step: 0.5 }));
  E.push(st('appearance.codeFontSize', 'appearance', 'Code font size', 'number', 'codeFontSize', { group: 'Text', min: 11, max: 16, step: 0.5 }));
  E.push({ id: 'appearance.lineHeight', section: 'appearance', group: 'Text', label: 'Line height', type: 'choice', choices: [[1.4, 'Tight'], [1.58, 'Normal'], [1.75, 'Relaxed']],
    get: (c) => Number(S(c).lineHeight) || 1.58, set: (c, v) => c.patch({ lineHeight: Number(v) }) });
  const T = (c) => S(c).typography || {};
  E.push({ id: 'appearance.typo.ui', section: 'appearance', group: 'Typography', label: 'Font family', type: 'choice',
    choices: [['system', 'System'], ['inter', 'Inter'], ['geist', 'Geist'], ['ibm-plex-sans', 'IBM Plex Sans'], ['segoe-ui', 'Segoe UI'], ...(T(ctx).uiPreset === 'custom' ? [['custom', `Custom (${T(ctx).uiCustomFont || 'set at the computer'})`]] : [])],
    get: (c) => T(c).uiPreset || 'system', set: (c, v) => typo(c, 'uiPreset', v) });
  E.push({ id: 'appearance.typo.uiSize', section: 'appearance', group: 'Typography', label: 'Interface and chat size', type: 'number', min: 12, max: 18, step: 0.5, get: (c) => T(c).uiSize, set: (c, v) => typo(c, 'uiSize', v) });
  E.push({ id: 'appearance.typo.mono', section: 'appearance', group: 'Typography', label: 'Code font', type: 'choice',
    choices: [['system', 'System'], ['jetbrains-mono', 'JetBrains Mono'], ['fira-code', 'Fira Code'], ['cascadia-code', 'Cascadia Code'], ['menlo-monaco', 'Menlo / Monaco'], ...(T(ctx).monoPreset === 'custom' ? [['custom', `Custom (${T(ctx).monoCustomFont || 'set at the computer'})`]] : [])],
    get: (c) => T(c).monoPreset || 'system', set: (c, v) => typo(c, 'monoPreset', v) });
  E.push({ id: 'appearance.typo.monoSize', section: 'appearance', group: 'Typography', label: 'Code and editor size', type: 'number', min: 11, max: 20, step: 0.5, get: (c) => T(c).monoSize, set: (c, v) => typo(c, 'monoSize', v) });
  E.push({ id: 'appearance.typo.ligatures', section: 'appearance', group: 'Typography', label: 'Code font ligatures', type: 'toggle', get: (c) => T(c).ligatures !== false, set: (c, v) => typo(c, 'ligatures', v) });

  // ---------- Chat view ----------
  E.push({ ...st('chat.transcript', 'chat', 'Transcript view', 'choice', 'transcriptView', { group: 'Messages', choices: [['normal', 'Normal'], ['thinking', 'Thinking'], ['verbose', 'Verbose']] }),
    get: (c) => S(c).transcriptView || 'normal',
    set: (c, v) => { if (c.ipc && c.ipc.setLocal) c.ipc.setLocal('autobot:transcriptView', v); c.patch({ transcriptView: v }); } });
  E.push(st('chat.suggestions', 'chat', 'Prompt suggestions', 'toggle', 'promptSuggestions', { group: 'Messages', get: (c) => Boolean(S(c).promptSuggestions) }));
  E.push(st('chat.summary', 'chat', 'Summary and next steps', 'toggle', 'summaryNextSteps', { group: 'Messages', get: (c) => Boolean(S(c).summaryNextSteps) }));
  E.push({ ...st('chat.statusLabels', 'chat', 'Label sessions by status', 'toggle', 'statusLabels', { group: 'Messages' }),
    get: (c) => S(c).statusLabels !== false,
    set: (c, v) => { if (c.ipc && c.ipc.setLocal) c.ipc.setLocal('autobot:statusLabels', v ? '1' : '0'); c.patch({ statusLabels: v }); } });
  E.push(st('chat.style', 'chat', 'Message layout', 'choice', 'messageStyle', { group: 'Messages', choices: [['editorial', 'Editorial'], ['bubbles', 'Bubbles']] }));
  E.push(st('chat.density', 'chat', 'Message density', 'choice', 'uiDensity', { group: 'Messages', choices: [['compact', 'Compact'], ['comfortable', 'Comfortable'], ['spacious', 'Spacious']] }));
  E.push(st('chat.gap', 'chat', 'Space between messages', 'number', 'messageGap', { group: 'Messages', min: 8, max: 32, step: 2, sub: 'Pixels' }));
  E.push({ id: 'chat.codeMax', section: 'chat', group: 'Messages', label: 'Code block height', type: 'choice', choices: [[0, 'No limit'], [360, '360 px'], [520, '520 px'], [720, '720 px']],
    get: (c) => Number(S(c).codeBlockMaxHeight) || 0, set: (c, v) => c.patch({ codeBlockMaxHeight: Number(v) }) });
  E.push({ ...st('chat.timestamps', 'chat', 'Timestamps', 'choice', 'messageTimestamps', { group: 'Messages', choices: [['both', 'Both'], ['output', 'Replies'], ['hover', 'On hover'], ['hidden', 'Hidden']] }),
    set: (c, v) => c.patch({ messageTimestamps: v, showTimestamps: v !== 'hidden' }) });
  E.push(st('chat.timeFormat', 'chat', 'Timestamp format', 'choice', 'timestampFormat', { group: 'Messages', choices: [['date-time', 'Date and time'], ['12h', '12-hour'], ['24h', '24-hour'], ['relative', 'Relative'], ['iso', 'ISO']] }));
  E.push(st('chat.modelBadge', 'chat', 'Show which model answered', 'toggle', 'showModelBadge', { group: 'Messages', get: (c) => S(c).showModelBadge !== false }));
  E.push(st('chat.avatars', 'chat', 'Message avatars', 'toggle', 'showAvatars', { group: 'Messages', get: (c) => S(c).showAvatars !== false }));
  E.push(st('chat.toolbar', 'chat', 'Floating toolbar (old style)', 'toggle', 'showFloatingToolbar', { group: 'Messages', get: (c) => Boolean(S(c).showFloatingToolbar) }));
  E.push(st('chat.btnScale', 'chat', 'Action button size', 'choice', 'actionButtonScale', { group: 'Messages', choices: [['ultra-compact', 'Smallest'], ['compact', 'Compact'], ['standard', 'Standard']] }));
  E.push(st('chat.btnStyle', 'chat', 'Action buttons', 'choice', 'actionBarStyle', { group: 'Messages', choices: [['compact', 'Compact'], ['icons-only', 'Icons only'], ['hover', 'On hover']] }));
  E.push(st('chat.width', 'chat', 'Chat width', 'choice', 'chatWidth', { group: 'Width', choices: [['narrow', 'Narrow'], ['focused', 'Focused'], ['standard', 'Standard'], ['spacious', 'Spacious'], ['wide', 'Wide'], ['ultra', 'Ultra'], ['full', 'Full'], ['custom', 'Custom']] }));
  E.push({ ...st('chat.customWidth', 'chat', 'Custom chat width', 'number', 'chatCustomWidth', { group: 'Width', min: 600, max: 1800, step: 16, sub: 'Pixels; sets the width to Custom' }),
    set: (c, v) => c.patch({ chatWidth: 'custom', chatCustomWidth: v }) });
  E.push(st('chat.outputMode', 'chat', 'Reply width', 'choice', 'outputWidthMode', { group: 'Width', choices: [['match', 'Same as chat'], ['custom', 'Custom']] }));
  E.push({ ...st('chat.outputWidth', 'chat', 'Custom reply width', 'number', 'outputCustomWidth', { group: 'Width', min: 600, max: 1800, step: 16, sub: 'Pixels; sets the reply width to Custom' }),
    set: (c, v) => c.patch({ outputWidthMode: 'custom', outputCustomWidth: v }) });
  E.push(st('chat.sidePad', 'chat', 'Left and right spacing', 'number', 'chatSidePadding', { group: 'Width', min: 16, max: 220, step: 4, sub: 'Pixels' }));
  E.push(st('chat.outPad', 'chat', 'Reply inner padding', 'number', 'outputSidePadding', { group: 'Width', min: 0, max: 48, step: 2, sub: 'Pixels' }));
  E.push(st('chat.promptAlign', 'chat', 'Your messages', 'choice', 'userPromptAlign', { group: 'Width', choices: [['antigravity', 'Card'], ['left', 'Left']] }));
  E.push(st('chat.align', 'chat', 'Wide screens', 'choice', 'chatAlignment', { group: 'Width', choices: [['centered', 'Centred'], ['left', 'Left']] }));

  // ---------- Notifications ----------
  const N = (c) => ({ ...NOTIF_DEFAULTS, ...(S(c).notifications || {}) });
  for (const [k, label] of [['agent', 'When an agent finishes'], ['permissions', 'When Akron asks to allow something'], ['questions', 'When Akron asks a question'], ['errors', 'Errors'], ['notifyWhenFocused', 'Also while Akron is in front'], ['sound', 'Play the system sound']]) {
    E.push({ id: `notif.${k}`, section: 'notifications', group: 'Desktop alerts', label, type: 'toggle', get: (c) => Boolean(N(c)[k]), set: (c, v) => c.patch({ notifications: { ...N(c), [k]: v } }) });
  }
  const SND = (c) => ({ ...SOUND_DEFAULTS, ...(S(c).sounds || {}) });
  for (const [k, label] of [['agent', 'Agent finished'], ['permissions', 'Asks to allow'], ['questions', 'Asks a question'], ['errors', 'Error']]) {
    E.push({ id: `notif.sound.${k}`, section: 'notifications', group: 'Sounds', label, type: 'choice', choices: SOUNDS, get: (c) => SND(c)[k], set: (c, v) => c.patch({ sounds: { ...SND(c), [k]: v } }) });
  }
  const QH = (c) => ({ enabled: false, start: '22:00', end: '08:00', ...(M(c).quietHours || {}) });
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  E.push({ id: 'notif.quiet', section: 'notifications', group: 'Quiet hours', label: 'Hold nudges overnight', type: 'toggle', get: (c) => Boolean(QH(c).enabled), set: (c, v) => c.ipc.setQuietHours({ ...QH(c), enabled: v }) });
  E.push({ id: 'notif.quietStart', section: 'notifications', group: 'Quiet hours', label: 'Starts', type: 'text', placeholder: '22:00', maxLength: 5, pattern: HHMM, patternHint: 'Use a time like 22:00', get: (c) => QH(c).start, set: (c, v) => c.ipc.setQuietHours({ ...QH(c), start: v }) });
  E.push({ id: 'notif.quietEnd', section: 'notifications', group: 'Quiet hours', label: 'Ends', type: 'text', placeholder: '08:00', maxLength: 5, pattern: HHMM, patternHint: 'Use a time like 08:00', get: (c) => QH(c).end, set: (c, v) => c.ipc.setQuietHours({ ...QH(c), end: v }) });

  // ---------- Models & routing ----------
  E.push({ id: 'models.reasoning', section: 'models', group: 'This chat\'s model', label: 'Thinking level', type: 'choice', choices: [['auto', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']],
    get: (c) => P(c).reasoningLevel || 'auto', set: (c, v) => c.setProvider((p) => ({ ...p, reasoningLevel: v })) });
  E.push({ id: 'models.tools', section: 'models', group: 'This chat\'s model', label: 'Let the model use tools', type: 'toggle',
    get: (c) => P(c).supportsTools !== false, set: (c, v) => c.setProvider((p) => ({ ...p, supportsTools: v })) });
  E.push({ id: 'models.temperature', section: 'models', group: 'This chat\'s model', label: 'Temperature', type: 'number', min: 0, max: 2, step: 0.1,
    get: (c) => (P(c).temperature === '' || P(c).temperature == null ? null : Number(P(c).temperature)), set: (c, v) => c.setProvider((p) => ({ ...p, temperature: String(v) })) });
  E.push({ id: 'models.maxTokens', section: 'models', group: 'This chat\'s model', label: 'Longest reply (tokens)', type: 'number', min: 256, max: 1000000, step: 1,
    get: (c) => (P(c).maxTokens == null || P(c).maxTokens === '' ? null : Number(P(c).maxTokens)), set: (c, v) => c.setProvider((p) => ({ ...p, maxTokens: String(v) })) });
  E.push({ id: 'models.auto', section: 'models', group: 'Routing', label: 'Auto picks the model for each message', type: 'toggle',
    get: (c) => P(c).routingMode === 'auto',
    set: (c, v) => c.setProvider((p) => ({ ...p, routingMode: v ? 'auto' : ((c.orchestrator && c.orchestrator.enabled) ? 'orchestrator' : 'direct') })) });
  E.push({ id: 'models.orchestrator', section: 'models', group: 'Routing', label: 'Orchestrator', sub: 'A planner hands work to a pool of models', type: 'toggle',
    get: (c) => Boolean(c.orchestrator && c.orchestrator.enabled),
    set: (c, v) => {
      if (v && typeof c.orchConfigured === 'function' && !c.orchConfigured()) return { error: 'Add models to the Orchestrator pool on the computer first (Settings → Orchestrator).' };
      c.saveOrch({ ...(c.orchestrator || {}), enabled: v });
      return null;
    } });
  E.push({ id: 'models.pools', section: 'models', group: 'Routing', label: 'Role pools', sub: 'Several models per role, run side by side', type: 'toggle',
    get: (c) => Boolean(c.orchestrator && c.orchestrator.pools && c.orchestrator.pools.enabled),
    set: (c, v) => c.saveOrch({ ...(c.orchestrator || {}), pools: { ...((c.orchestrator && c.orchestrator.pools) || {}), enabled: v } }) });
  E.push({ id: 'models.tiny', section: 'models', group: 'Akron Tiny', label: 'Akron Tiny', sub: "The free small model on Akron's server: small talk and reply recaps", type: 'toggle',
    get: (c) => Boolean(M(c).tiny && M(c).tiny.enabled), set: (c, v) => c.ipc.akronTiny(v ? 'enable' : 'disable') });
  E.push({ id: 'models.tinyCollect', section: 'models', group: 'Akron Tiny', label: 'Collect examples to train it', sub: 'Stays on this computer', type: 'toggle',
    get: (c) => Boolean(M(c).tinyData && M(c).tinyData.collecting), set: (c, v) => c.ipc.tinyData(v ? 'on' : 'off') });
  E.push({ id: 'models.tinyShare', section: 'models', group: 'Akron Tiny', label: 'Share my examples to help train Akron Tiny', type: 'toggle', ...onAtComputer(SEND_AT_COMPUTER),
    get: (c) => Boolean(M(c).tinyData && M(c).tinyData.share && M(c).tinyData.share.share), set: (c, v) => c.ipc.tinyData(v ? 'share-on' : 'share-off') });

  // ---------- Agents & tools ----------
  E.push(st('agents.profile', 'agents', 'Harness profile', 'choice', 'harnessProfile', { group: 'Agents', choices: [['full', 'Full'], ['fast', 'Fast'], ['architect', 'Architect'], ['security', 'Security']], get: (c) => S(c).harnessProfile || 'full' }));
  E.push({ id: 'agents.review', section: 'agents', group: 'Agents', label: 'Second-model review', sub: 'Another model checks the changes', type: 'toggle',
    get: (c) => F(c).reviewChanges !== false, set: (c, v) => c.saveFeat({ ...F(c), reviewChanges: v }) });
  E.push({ id: 'agents.swarmTokens', section: 'agents', group: 'Swarm limits', label: 'Most tokens per run', sub: '0 means no limit', type: 'number', min: 0, max: 100000000, step: 1,
    get: (c) => Number(F(c).swarmBudgetTokens) || 0, set: (c, v) => c.saveFeat({ ...F(c), swarmBudgetTokens: Math.max(0, Math.round(v)) }) });
  E.push({ id: 'agents.swarmMinutes', section: 'agents', group: 'Swarm limits', label: 'Most minutes per run', sub: '0 means no limit', type: 'number', min: 0, max: 1440, step: 1,
    get: (c) => Number(F(c).swarmBudgetMinutes) || 0, set: (c, v) => c.saveFeat({ ...F(c), swarmBudgetMinutes: Math.max(0, Math.round(v)) }) });
  E.push({ id: 'agents.swarmUsd', section: 'agents', group: 'Swarm limits', label: 'Most dollars per run', sub: '0 means no limit; a warning at 80%', type: 'number', min: 0, max: 100000, step: 0.5,
    get: (c) => Number(F(c).swarmBudgetUsd) || 0, set: (c, v) => c.saveFeat({ ...F(c), swarmBudgetUsd: Math.max(0, Math.round(Number(v) * 100) / 100) }) });
  for (const [name, label] of SUBAGENTS) {
    E.push({ id: `agents.sub.${name}`, section: 'agents', group: 'Sub-agent models', label, type: 'choice', choices: [['', 'Default'], ['fast', 'Fast'], ['strong', 'Strong'], ['inherit', 'Same as the chat'], ['off', 'Off']],
      get: (c) => ((F(c).subagentModels || {})[name]) || '',
      set: (c, v) => { const next = { ...(F(c).subagentModels || {}) }; if (v) next[name] = v; else delete next[name]; c.saveFeat({ ...F(c), subagentModels: next }); } });
  }
  E.push({ id: 'agents.buddy', section: 'agents', group: 'Extras', label: 'Buddy', type: 'toggle', get: (c) => Boolean(F(c).buddy), set: (c, v) => c.saveFeat({ ...F(c), buddy: v }) });
  E.push({ id: 'agents.extensions', section: 'agents', group: 'Extras', label: 'Extensions (custom tools, MCP servers)', type: 'toggle', ...onAtComputer('Turn this on at the computer: it loads tools made by other people.'),
    get: (c) => Boolean(F(c).extensions), set: (c, v) => c.saveFeat({ ...F(c), extensions: v }) });
  E.push({ id: 'agents.developer', section: 'agents', group: 'Extras', label: 'Developer mode', type: 'toggle', ...onAtComputer(),
    get: (c) => Boolean(F(c).developerMode), set: (c, v) => c.saveFeat({ ...F(c), developerMode: v }) });
  E.push({ id: 'agents.remote', section: 'agents', group: 'Extras', label: 'Remote Control server', type: 'toggle', ...onAtComputer(OPEN_AT_COMPUTER),
    get: (c) => Boolean(F(c).remoteControl), set: (c, v) => c.saveFeat({ ...F(c), remoteControl: v }) });

  // ---------- Security & privacy ----------
  const perm = String(ctx.permissions || 'ask');
  E.push({ id: 'security.permissions', section: 'security', group: 'Permissions', label: 'When Akron wants to act', type: 'choice',
    ...(perm !== 'plan' && perm !== 'bypass' ? { sub: LOOSER_AT_COMPUTER } : {}),
    choices: phonePermissionChoices(perm),
    get: (c) => String(c.permissions || 'ask'),
    set: (c, v) => (permRank(v) > permRank(String(c.permissions || 'ask')) ? { error: LOOSER_AT_COMPUTER } : c.setPermissions(v)) });
  for (const [key, label, deflt] of [['trustedFolders', 'Trusted folders run commands without asking', false], ['computerUse', 'Computer use (screen, mouse, keyboard)', true], ['autoApproveAgentTools', 'Always allow everything', false], ['computerUseTeach', 'Computer use: teach and record', false], ['chrome', 'Chrome control', false], ['bridges', 'Bot bridges (webhook server)', false]]) {
    E.push({ id: `security.${key}`, section: 'security', group: 'What Akron may do', label, type: 'toggle', ...onAtComputer(key === 'bridges' ? OPEN_AT_COMPUTER : ON_AT_COMPUTER),
      get: (c) => (deflt ? F(c)[key] !== false : Boolean(F(c)[key])), set: (c, v) => c.saveFeat({ ...F(c), [key]: v }) });
  }
  E.push({ id: 'security.autoReview', section: 'security', group: 'What Akron may do', label: 'Check risky actions in Auto mode', type: 'toggle', ...offAtComputer(),
    get: (c) => F(c).autoReview !== false, set: (c, v) => c.saveFeat({ ...F(c), autoReview: v }) });
  const net = M(ctx).net;
  if (net && Array.isArray(net.optional)) {
    E.push({ id: 'security.localOnly', section: 'security', group: 'Internet connections', label: 'Local-only', sub: 'Turns off every optional connection', type: 'toggle', ...offAtComputer('Turn this off at the computer: it allows connections to the internet.'),
      get: (c) => Boolean(M(c).net && M(c).net.localOnly), set: (c, v) => c.ipc.netPolicySet({ localOnly: v }) });
    for (const opt of net.optional) {
      if (!opt || !opt.id) continue;
      E.push({ id: `security.net.${opt.id}`, section: 'security', group: 'Internet connections', label: String(opt.label || opt.id), type: 'toggle',
        locked: (c, v) => ((M(c).net && M(c).net.localOnly) ? 'Local-only is on.' : (v ? '' : NET_AT_COMPUTER)),
        safe: (v, c) => v === false && !(M(c).net && M(c).net.localOnly), // greyed out at the computer too while Local-only is on
        get: (c) => { const o = ((M(c).net && M(c).net.optional) || []).find((x) => x.id === opt.id); return Boolean(o && o.on); },
        set: (c, v) => c.ipc.netPolicySet({ id: opt.id, on: v }) });
    }
  }

  // ---------- Voice, memory, skills, git, updates, system ----------
  // Hunt 59: the Browser section ("Open links", "Downloads folder") is gone with its desktop controls:
  // nothing read browserLinkMode or browserDownloadsDir, so changing them from the phone did nothing.
  // 'auto' tries the gateway first, so only 'local' keeps the recording on this computer: once it
  // is chosen, sending voice out again is chosen at the computer (hunt 59 r4, item 2).
  E.push(st('voice.engine', 'voice', 'Recognition', 'choice', 'voiceEngine', { choices: [['auto', 'Auto'], ['local', 'On this computer'], ['gateway', 'Akron gateway']], get: (c) => S(c).voiceEngine || 'auto',
    locked: (_c, v) => (v === 'local' ? VOICE_AT_COMPUTER : ''), safe: (v) => v === 'local' }));
  E.push(st('voice.lang', 'voice', 'Dictation language', 'choice', 'voiceLang', { choices: [['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['pl-PL', 'Polski'], ['de-DE', 'Deutsch'], ['es-ES', 'Español'], ['fr-FR', 'Français'], ['ja-JP', '日本語'], ['zh-CN', '中文']], get: (c) => S(c).voiceLang || 'en-US' }));
  E.push(st('memory.use', 'memory', 'Use long-term memory in prompts', 'toggle', 'useMemory', { get: (c) => S(c).useMemory !== false }));
  E.push({ id: 'memory.autoCurate', section: 'memory', label: 'Learn from my messages', sub: 'Keeps notes from what you tell Akron', type: 'toggle',
    get: (c) => Boolean(M(c).curated && M(c).curated.autoCurate), set: (c, v) => c.ipc.setMemoryAutoCurate(v) });
  for (const sk of (Array.isArray(ctx.skills) ? ctx.skills : []).slice(0, 150)) {
    if (!sk || !sk.name) continue;
    const about = String(sk.description || '').replace(/\s+/g, ' ').trim();
    E.push({ id: `skills.${sk.name}`, section: 'skills', label: String(sk.name), sub: about.length > 110 ? `${about.slice(0, 110).replace(/\s+\S*$/, '')}…` : about, type: 'toggle',
      get: (c) => { const s = (c.skills || []).find((x) => x && x.name === sk.name); return Boolean(s && s.enabled); },
      set: (c, v) => c.ipc.setSkillEnabled(sk.name, v) });
  }
  E.push({ ...st('git.prefix', 'git', 'Branch name prefix', 'text', 'branchPrefix', { placeholder: 'akron/', maxLength: 60, get: (c) => S(c).branchPrefix || '' }),
    set: (c, v) => c.patch({ branchPrefix: v.replace(/[^\w./-]+/g, '-') }) });
  E.push({ ...st('updates.channel', 'updates', 'Release channel', 'choice', 'updateChannel', { choices: [['stable', 'Stable'], ['prerelease', 'Pre-release']], get: (c) => S(c).updateChannel || 'stable' }),
    locked: (_c, v) => (v === 'stable' ? 'Pre-release builds are chosen at the computer.' : ''), safe: (v) => v === 'stable' });
  E.push(st('updates.auto', 'updates', 'Check for updates every 4 hours', 'toggle', 'autoUpdateScheduler', { get: (c) => S(c).autoUpdateScheduler !== false }));
  E.push(st('system.locale', 'system', 'Language', 'choice', 'locale', { choices: [['en', 'English'], ['bn', 'বাংলা'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['hi', 'हिन्दी'], ['zh-CN', '中文'], ['ar', 'العربية']], get: (c) => S(c).locale || 'en' }));
  E.push({ id: 'system.linkOpen', section: 'system', label: 'Links in chats open', type: 'choice', choices: [['app', 'In Akron'], ['browser', 'In your browser']],
    get: (c) => M(c).linkOpen || 'app', set: (c, v) => c.ipc.setLinkOpen(v) });
  E.push(st('system.surface', 'system', 'New chats open as', 'choice', 'defaultSurface', { choices: [['chat', 'Chat'], ['terminal', 'Terminal']], get: (c) => S(c).defaultSurface || 'chat' }));
  E.push(st('system.login', 'system', 'Open Akron Code at login', 'toggle', 'launchAtLogin', { get: (c) => Boolean(S(c).launchAtLogin) }));
  E.push({ id: 'system.quickEntry', section: 'system', label: 'Quick Entry shortcut', type: 'toggle', get: (c) => F(c).quickEntry !== false, set: (c, v) => c.saveFeat({ ...F(c), quickEntry: v }) });
  E.push({ ...st('system.sleep', 'system', 'Keep the computer awake while agents run', 'toggle', 'preventSleep', { get: (c) => Boolean(S(c).preventSleep) }),
    set: (c, v) => { c.patch({ preventSleep: v }); if (c.ipc && c.ipc.setPreventSleep) c.ipc.setPreventSleep(v); } });
  E.push(st('system.tray', 'system', 'Keep running in the tray when the window closes', 'toggle', 'keepInTray', { get: (c) => Boolean(S(c).keepInTray) }));
  return E;
}
