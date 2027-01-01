'use strict';
const { contextBridge, ipcRenderer: rawIpc, webUtils } = require('electron');

// Electron prefixes every refused invoke with "Error invoking remote method '<channel>': Error: ".
// Screens show err.message, so drop that prefix here, once for every call.
const IPC_PREFIX_RE = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;
function cleanInvokeError(err) {
  const raw = String((err && err.message) || err || '');
  const msg = raw.replace(IPC_PREFIX_RE, '');
  return msg === raw ? err : new Error(msg);
}
const ipcRenderer = new Proxy(rawIpc, {
  get(target, key) {
    if (key === 'invoke') return (...args) => target.invoke(...args).catch((err) => { throw cleanInvokeError(err); });
    const v = target[key];
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

const mainNotices = []; // main-process notices not yet shown (see 'akron:notice' below)
try { ipcRenderer.setMaxListeners(40); } catch (_) {} // each part of the window listens for its own events
contextBridge.exposeInMainWorld('autobot', {
  rendererReady: () => ipcRenderer.invoke('autobot:rendererReady'),
  takeMainNotices: (only) => { if (typeof only !== 'string') return mainNotices.splice(0); const i = mainNotices.indexOf(only); return i < 0 ? [] : mainNotices.splice(i, 1); }, // 46s: the app collects notices sent before it mounted
  homeDir: String(process.env.HOME || process.env.USERPROFILE || ''), // for ~ in paths shown (item 107)
  storeCopy: Boolean(process.windowsStore || process.mas), // Microsoft Store copy: Windows owns startup and updates
  isTestEnv: Boolean(process.env.AKRON_NO_DIALOG === '1' || process.env.AKRON_COLD_BOOT_CHECK === '1' || process.env.NODE_ENV === 'test'),
  run: (payload) => ipcRenderer.invoke('autobot:run', payload),
  pause: (runId) => ipcRenderer.invoke('autobot:pause', runId),
  resume: (runId, steeringNote, typed) => ipcRenderer.invoke('autobot:resume', runId, steeringNote, typed),
  steerAgent: (runId, agent, note) => ipcRenderer.invoke('autobot:steerAgent', runId, agent, note), // item 81: a note for one agent
  busyNote: (runId, note) => ipcRenderer.invoke('autobot:busyNote', runId, note), // owner 7 Dec: Enter during work still gets an answer at once
  softGfx: () => ipcRenderer.invoke('autobot:softGfx'), // 9 Dec: no GPU compositing -> src/styles/soft-gfx.css
  cancel: (runId) => ipcRenderer.invoke('autobot:cancel', runId),
  // One-shot completion used by GUI slash commands (/compact, /btw, /recap,
  // /advisor). Same request path + retry semantics as a full run.
  chatOnce: (payload) => ipcRenderer.invoke('autobot:chatOnce', payload),
  compact: (payload) => ipcRenderer.invoke('autobot:compact', payload),
  testProvider: (provider) => ipcRenderer.invoke('autobot:testProvider', provider),
  probeProviders: (list) => ipcRenderer.invoke('autobot:probeProviders', list),
  ollamaModels: (baseURL, apiKey) => ipcRenderer.invoke('autobot:ollamaModels', baseURL, apiKey || ''),
  // The primary provider's own remote endpoint: main lists its /models with the key it holds for that base.
  primaryProviderModels: (baseURL) => ipcRenderer.invoke('autobot:primaryProviderModels', { baseURL: String(baseURL || '') }),
  ollamaServe: (action) => ipcRenderer.invoke('autobot:ollamaServe', action),
  onEvent: (cb) => {
    const handler = (event, payload) => cb(payload);
    ipcRenderer.on('autobot:event', handler);
    return () => ipcRenderer.removeListener('autobot:event', handler);
  },

  getMemory: () => ipcRenderer.invoke('autobot:getMemory'),
  addMemory: (content) => ipcRenderer.invoke('autobot:addMemory', content),
  clearMemory: (opts) => ipcRenderer.invoke('autobot:clearMemory', opts),
  deleteMemoryEntry: (p) => ipcRenderer.invoke('autobot:deleteMemoryEntry', p),
  projectMemoryList: (cwd) => ipcRenderer.invoke('autobot:projectMemoryList', cwd),
  projectMemoryWrite: (cwd, key, text) => ipcRenderer.invoke('autobot:projectMemoryWrite', cwd, key, text),
  projectMemoryRemoveLine: (cwd, key, line, text) => ipcRenderer.invoke('autobot:projectMemoryRemoveLine', cwd, key, line, text),
  autoCurateStatus: () => ipcRenderer.invoke('autobot:autoCurateStatus'),
  autoCurateNow: () => ipcRenderer.invoke('autobot:autoCurateNow'),
  getSkills: () => ipcRenderer.invoke('autobot:getSkills'),
  loadSkill: (name) => ipcRenderer.invoke('autobot:loadSkill', name),
  setSkillEnabled: (name, enabled) => ipcRenderer.invoke('autobot:setSkillEnabled', name, enabled),
  setAllSkillsEnabled: (enabled) => ipcRenderer.invoke('autobot:setAllSkillsEnabled', enabled),
  addSkill: (name, content) => ipcRenderer.invoke('autobot:addSkill', name, content),
  deleteSkill: (name) => ipcRenderer.invoke('autobot:deleteSkill', name),
  // Phase 10: organisation policies, shared items, CyberHunt (read-only views; enforced in main).
  orgStatus: () => ipcRenderer.invoke('autobot:orgStatus'),
  orgSync: () => ipcRenderer.invoke('autobot:orgSync'),
  cyberhuntStatus: () => ipcRenderer.invoke('autobot:cyberhuntStatus'),
  pickSkillFile: () => ipcRenderer.invoke('autobot:pickSkillFile'),

  listPlugins: (opts) => ipcRenderer.invoke('autobot:listPlugins', opts),
  pluginCategories: () => ipcRenderer.invoke('autobot:pluginCategories'),
  searchPlugins: (query, opts) => ipcRenderer.invoke('autobot:searchPlugins', query, opts),
  suggestPlugins: (goal, opts) => ipcRenderer.invoke('autobot:suggestPlugins', goal, opts),
  installPlugin: (id) => ipcRenderer.invoke('autobot:installPlugin', id),
  uninstallPlugin: (id) => ipcRenderer.invoke('autobot:uninstallPlugin', id),
  setPluginEnabled: (id, enabled) => ipcRenderer.invoke('autobot:setPluginEnabled', id, enabled),
  pluginStats: () => ipcRenderer.invoke('autobot:pluginStats'),
  refreshRegistry: (opts) => ipcRenderer.invoke('autobot:refreshRegistry', opts),
  registryStatus: () => ipcRenderer.invoke('autobot:registryStatus'),
  pluginAuthStart: (id, opts) => ipcRenderer.invoke('autobot:pluginAuthStart', id, opts),
  pluginAuthStatus: (id) => ipcRenderer.invoke('autobot:pluginAuthStatus', id),
  pluginSignOut: (id) => ipcRenderer.invoke('autobot:pluginSignOut', id),
  configurePlugin: (id, cfg) => ipcRenderer.invoke('autobot:configurePlugin', id, cfg),
  testPlugin: (id) => ipcRenderer.invoke('autobot:testPlugin', id),

  // Subscription accounts (Claude Max / ChatGPT / Antigravity / Grok). Only
  // non-secret status crosses the bridge; tokens stay in the main process.
  providerStatus: () => ipcRenderer.invoke('autobot:providerStatus'),
  activeRuns: () => ipcRenderer.invoke('autobot:activeRuns'),
  prewarmCli: (o) => ipcRenderer.invoke('autobot:prewarmCli', o),
  akronTiny: (action) => ipcRenderer.invoke('autobot:akronTiny', action),
  replyRecap: (payload) => ipcRenderer.invoke('autobot:replyRecap', payload),
  tinyData: (action) => ipcRenderer.invoke('autobot:tinyData', action),
  tinySample: (payload) => ipcRenderer.invoke('autobot:tinySample', payload),
  openSplit: (convId) => ipcRenderer.invoke('autobot:openSplit', convId),
  openPaneWindow: (payload) => ipcRenderer.invoke('autobot:openPaneWindow', payload),
  openChatWindow: (convId) => ipcRenderer.invoke('autobot:openChatWindow', convId), // item 54: a chat in its own window
  closeSplit: () => ipcRenderer.invoke('autobot:closeSplit'),
  keepAwakeFor: (key, on) => ipcRenderer.invoke('autobot:keepAwakeFor', key, on),
  closeCliSession: (convId) => ipcRenderer.invoke('autobot:closeCliSession', convId),
  providerModels: (id) => ipcRenderer.invoke('autobot:providerModels', id),
  refreshModelCatalogs: () => ipcRenderer.invoke('autobot:refreshModelCatalogs'),
  providerSignIn: (id) => ipcRenderer.invoke('autobot:providerSignIn', id),
  providerSignInCancel: (id) => ipcRenderer.invoke('autobot:providerSignInCancel', id),
  providerSignInState: (id) => ipcRenderer.invoke('autobot:providerSignInState', id),
  providerSignInManual: (id) => ipcRenderer.invoke('autobot:providerSignInManual', id),
  providerSubmitCode: (flowId, code) => ipcRenderer.invoke('autobot:providerSubmitCode', flowId, code),
  onProviderManualResult: (cb) => {
    const h = (e, flowId, result) => { try { cb(flowId, result); } catch (_) {} };
    ipcRenderer.on('autobot:providerManualResult', h);
    return () => ipcRenderer.removeListener('autobot:providerManualResult', h);
  },
  providerSignOut: (id, account) => ipcRenderer.invoke('autobot:providerSignOut', id, account),
  providerImport: () => ipcRenderer.invoke('autobot:providerImport'),
  providerAdoptClaude: () => ipcRenderer.invoke('autobot:providerAdoptClaude'),
  // Claude reconnect always goes through the owner (Claude Code CLI) so the two
  // never hold competing refresh tokens.
  providerReconnectClaude: () => ipcRenderer.invoke('autobot:providerReconnectClaude'),
  providerReconnectClaudeCode: (flowId, code) => ipcRenderer.invoke('autobot:providerReconnectClaudeCode', flowId, code),
  providerReconnectClaudeCancel: () => ipcRenderer.invoke('autobot:providerReconnectClaudeCancel'),
  providerReconnectState: () => ipcRenderer.invoke('autobot:providerReconnectState'),
  onProviderReconnectResult: (cb) => {
    const h = (e, flowId, result) => { try { cb(flowId, result); } catch (_) {} };
    ipcRenderer.on('autobot:providerReconnectResult', h);
    return () => ipcRenderer.removeListener('autobot:providerReconnectResult', h);
  },
  // The CLI's live chatter while a paste is being judged ("copy all of it…").
  // A rejected paste leaves the process waiting and emits no result event, so
  // without this the panel would show nothing at all.
  onProviderReconnectLine: (cb) => {
    const h = (e, flowId, payload) => { try { cb(flowId, payload); } catch (_) {} };
    ipcRenderer.on('autobot:providerReconnectLine', h);
    return () => ipcRenderer.removeListener('autobot:providerReconnectLine', h);
  },
  providerAddBearer: (id, token, label) => ipcRenderer.invoke('autobot:providerAddBearer', id, token, label),
  providerSetActive: (id, account) => ipcRenderer.invoke('autobot:providerSetActive', id, account),
  providerAutoHeal: (opts) => ipcRenderer.invoke('autobot:providerAutoHeal', opts),

  // Unified One-Click Native CLI Login across all subscription providers
  startCliLogin: (provider, opts) => ipcRenderer.invoke('oauth:startCliLogin', provider, opts),
  cancelCliLogin: (provider) => ipcRenderer.invoke('oauth:cancelCliLogin', provider),
  cliLoginState: (provider) => ipcRenderer.invoke('oauth:cliLoginState', provider),
  submitCliLoginCode: (flowId, code) => ipcRenderer.invoke('oauth:submitCliLoginCode', flowId, code),
  onCliLoginEvent: (cb) => {
    const h = (e, payload) => { try { cb(payload); } catch (_) {} };
    ipcRenderer.on('oauth:cli-login-event', h);
    return () => ipcRenderer.removeListener('oauth:cli-login-event', h);
  },

  // FreeLLMAPI — the local OpenAI-compatible router that aggregates the free
  // provider keys. Status/models never include key material.
  freellmStatus: () => ipcRenderer.invoke('autobot:freellmStatus'),
  freellmProviders: () => ipcRenderer.invoke('autobot:freellmProviders'),
  freellmSave: (patch) => ipcRenderer.invoke('autobot:freellmSave', patch),
  freellmCatalog: (opts) => ipcRenderer.invoke('autobot:freellmCatalog', opts),
  freellmDetect: () => ipcRenderer.invoke('autobot:freellmDetect'),
  freellmImportKeys: (input) => ipcRenderer.invoke('autobot:freellmImportKeys', input),
  freellmExportKeys: () => ipcRenderer.invoke('autobot:freellmExportKeys'),
  freellmLaunchDesktop: () => ipcRenderer.invoke('autobot:freellmLaunchDesktop'),
  freellmSaveSingleKey: (payload) => ipcRenderer.invoke('autobot:freellmSaveSingleKey', payload),

  // Bundled agent runtimes (Claude Code / Codex / Grok CLI). `runtimes` returns
  // non-secret status only: version, latest version, source, update availability.
  runtimes: () => ipcRenderer.invoke('autobot:runtimes'),
  parts: (action) => ipcRenderer.invoke('autobot:parts', action || 'status'),
  runtimesCheck: () => ipcRenderer.invoke('autobot:runtimesCheck'),
  runtimeResolve: (id) => ipcRenderer.invoke('autobot:runtimeResolve', id),
  cliResumeId: (convId, agentId, said) => ipcRenderer.invoke('autobot:cliResumeId', convId, agentId, said), // item 63; said: the chat's messages, to know what its session missed
  cliTerminalTurns: (agentId, opts) => ipcRenderer.invoke('autobot:cliTerminalTurns', agentId, opts), // item 63: Continue in chat
  cliAdoptSession: (convId, agentId, sessionId, history) => ipcRenderer.invoke('autobot:cliAdoptSession', convId, agentId, sessionId, history), // item 63
  perfReport: (r) => ipcRenderer.send('perf:report', r), // item 70: long tasks in the window → debug log
  // 1.8.1: the window's unhandled errors / rejections / error-boundary catches → opt-in crash reports
  // (electron/renderer-errors.js validates again; crash-report.js scrubs: type and Akron's frames only).
  // Only these four short strings cross; anything else in the object is dropped here.
  reportRendererError: (r) => {
    if (!r || typeof r !== 'object') return;
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    const kind = r.kind === 'rejection' || r.kind === 'boundary' ? r.kind : 'error';
    ipcRenderer.send('autobot:rendererError', { kind, name: str(r.name, 80), message: str(r.message, 2000), stack: str(r.stack, 8000), componentStack: str(r.componentStack, 4000) });
  },
  runtimesUpdate: (id, force) => ipcRenderer.invoke('autobot:runtimesUpdate', id, !!force),
  runtimesRollback: (id) => ipcRenderer.invoke('autobot:runtimesRollback', id),
  runtimesAutoUpdate: (on) => ipcRenderer.invoke('autobot:runtimesAutoUpdate', on),

  listScheduledTasks: () => ipcRenderer.invoke('autobot:listScheduledTasks'),
  createScheduledTask: (input) => ipcRenderer.invoke('autobot:createScheduledTask', input),
  updateScheduledTask: (id, patch) => ipcRenderer.invoke('autobot:updateScheduledTask', id, patch),
  deleteScheduledTask: (id) => ipcRenderer.invoke('autobot:deleteScheduledTask', id),
  runScheduledTask: (id) => ipcRenderer.invoke('autobot:runScheduledTask', id),
  listScheduledTaskRuns: (id, opts) => ipcRenderer.invoke('autobot:listScheduledTaskRuns', id, opts),
  eventHookInfo: () => ipcRenderer.invoke('autobot:eventHookInfo'),
  // Slack thread replies: masked token/secret only; a masked value sent back means unchanged.
  slackConfigGet: () => ipcRenderer.invoke('autobot:slackConfigGet'),
  slackConfigSet: (patch) => ipcRenderer.invoke('autobot:slackConfigSet', patch),
  slackTest: (token) => ipcRenderer.invoke('autobot:slackTest', token || ''),
  getSettings: () => ipcRenderer.invoke('autobot:getSettings'),
  getSandbox: () => ipcRenderer.invoke('autobot:getSandbox'),
  setSandbox: (patch) => ipcRenderer.invoke('autobot:setSandbox', patch),
  sandboxCheck: (payload) => ipcRenderer.invoke('autobot:sandboxCheck', payload),
  secretSet: (payload) => ipcRenderer.invoke('autobot:secretSet', payload),
  secretGet: (name) => ipcRenderer.invoke('autobot:secretGet', name),
  secretDelete: (name) => ipcRenderer.invoke('autobot:secretDelete', name),
  secretList: () => ipcRenderer.invoke('autobot:secretList'),
  secretStatus: () => ipcRenderer.invoke('autobot:secretStatus'),
  searchAll: (payload) => ipcRenderer.invoke('autobot:searchAll', payload),
  searchFiles: (payload) => ipcRenderer.invoke('autobot:searchFiles', payload),
  getMindmap: (cwd, mode) => ipcRenderer.invoke('autobot:getMindmap', cwd, mode),
  dbMigrate: (convs) => ipcRenderer.invoke('autobot:dbMigrate', convs),
  dbListConvs: (opts) => ipcRenderer.invoke('autobot:dbListConvs', opts),
  licenseStatus: () => ipcRenderer.invoke('autobot:licenseStatus'),
  licenseRefresh: () => ipcRenderer.invoke('autobot:licenseRefresh'),
  licenseStart: (email) => ipcRenderer.invoke('autobot:licenseStart', email),
  licenseVerify: (email, code, opts) => ipcRenderer.invoke('autobot:licenseVerify', email, code, opts || {}),
  licensePassword: (email, password, opts) => ipcRenderer.invoke('autobot:licensePassword', email, password, opts || {}),
  licenseLinkStart: () => ipcRenderer.invoke('autobot:licenseLinkStart'),
  licenseLinkPoll: (opts) => ipcRenderer.invoke('autobot:licenseLinkPoll', opts || {}),
  licenseSignOut: () => ipcRenderer.invoke('autobot:licenseSignOut'),
  // Item 79d: the light build's "Setting up Akron" screen.
  lightSetupStatus: () => ipcRenderer.invoke('autobot:lightSetupStatus'),
  lightSetupStart: () => ipcRenderer.invoke('autobot:lightSetupStart'),
  lightSetupPause: () => ipcRenderer.invoke('autobot:lightSetupPause'),
  onLightSetupEvent: (cb) => { const f = (_e, ev) => cb(ev); ipcRenderer.on('autobot:lightSetupEvent', f); return () => ipcRenderer.removeListener('autobot:lightSetupEvent', f); },
  netPolicyList: () => ipcRenderer.invoke('autobot:netPolicyList'),
  netPolicySet: (patch) => ipcRenderer.invoke('autobot:netPolicySet', patch),
  liveRunsPut: (windowId, entries) => ipcRenderer.invoke('autobot:liveRunsPut', windowId, entries),
  liveRunsList: () => ipcRenderer.invoke('autobot:liveRunsList'),
  liveRunsDrop: (pairs) => ipcRenderer.invoke('autobot:liveRunsDrop', pairs),
  dbGetConv: (id) => ipcRenderer.invoke('autobot:dbGetConv', id),
  dbUpsertConv: (conv) => ipcRenderer.invoke('autobot:dbUpsertConv', conv),
  claudeImportPending: (known) => ipcRenderer.invoke('autobot:claudeImportPending', known),
  claudeImportScan: (known) => ipcRenderer.invoke('autobot:claudeImportScan', known),
  claudeImportRun: (payload) => ipcRenderer.invoke('autobot:claudeImportRun', payload),
  dbDeleteConv: (id) => ipcRenderer.invoke('autobot:dbDeleteConv', id),
  dbTrashConv: (id, conv) => ipcRenderer.invoke('autobot:dbTrashConv', id, conv),
  dbRestoreConv: (id) => ipcRenderer.invoke('autobot:dbRestoreConv', id),
  dbListTrash: () => ipcRenderer.invoke('autobot:dbListTrash'),
  dbPurgeTrash: (opts) => ipcRenderer.invoke('autobot:dbPurgeTrash', opts),
  dbSearch: (query, opts) => ipcRenderer.invoke('autobot:dbSearch', query, opts),
  setSettings: (patch) => ipcRenderer.invoke('autobot:setSettings', patch),
  getVersion: () => ipcRenderer.invoke('autobot:getVersion'),
  getHooks: (cwd) => ipcRenderer.invoke('autobot:getHooks', cwd),

  // Example-parity config surface: the same `.claude/` files Claude Code reads.
  listCommands: (cwd) => ipcRenderer.invoke('autobot:listCommands', cwd),
  listSlashActions: (cwd) => ipcRenderer.invoke('autobot:listSlashActions', cwd),
  expandMcpPrompt: (payload) => ipcRenderer.invoke('autobot:expandMcpPrompt', payload),
  listWorkspaceFiles: (cwd, query, opts) => ipcRenderer.invoke('autobot:listWorkspaceFiles', cwd, query, opts),
  // @-mentions (Cursor parity): git, past chats, rules, and the @docs index.
  mentionGit: (cwd) => ipcRenderer.invoke('autobot:mentionGit', cwd),
  mentionChats: (query, opts) => ipcRenderer.invoke('autobot:mentionChats', query, opts),
  mentionRules: (cwd) => ipcRenderer.invoke('autobot:mentionRules', cwd),
  docsList: () => ipcRenderer.invoke('autobot:docsList'),
  docsAdd: (o) => ipcRenderer.invoke('autobot:docsAdd', o),
  docsReindex: (name) => ipcRenderer.invoke('autobot:docsReindex', name),
  docsStop: (name) => ipcRenderer.invoke('autobot:docsStop', name),
  docsRemove: (name) => ipcRenderer.invoke('autobot:docsRemove', name),
  gdriveStatus: () => ipcRenderer.invoke('autobot:gdriveStatus'),
  gdrivePickFolder: () => ipcRenderer.invoke('autobot:gdrivePickFolder'),
  gdriveConnect: (payload) => ipcRenderer.invoke('autobot:gdriveConnect', payload),
  gdriveDisconnect: () => ipcRenderer.invoke('autobot:gdriveDisconnect'),
  gdriveSearch: (query, opts) => ipcRenderer.invoke('autobot:gdriveSearch', query, opts),
  gdriveRead: (idOrPath) => ipcRenderer.invoke('autobot:gdriveRead', idOrPath),
  resolveCommand: (name, args, cwd) => ipcRenderer.invoke('autobot:resolveCommand', name, args, cwd),
  listAgentDefs: (cwd) => ipcRenderer.invoke('autobot:listAgentDefs', cwd),
  saveAgentDef: (payload) => ipcRenderer.invoke('autobot:saveAgentDef', payload),
  deleteAgentDef: (payload) => ipcRenderer.invoke('autobot:deleteAgentDef', payload),
  listOutputStyles: (cwd) => ipcRenderer.invoke('autobot:listOutputStyles', cwd),
  saveOutputStyle: (payload) => ipcRenderer.invoke('autobot:saveOutputStyle', payload),
  deleteOutputStyle: (payload) => ipcRenderer.invoke('autobot:deleteOutputStyle', payload),
  getProjectMemory: (cwd) => ipcRenderer.invoke('autobot:getProjectMemory', cwd),
  getPermissions: (cwd) => ipcRenderer.invoke('autobot:getPermissions', cwd),
  addPermissionRule: (payload) => ipcRenderer.invoke('autobot:addPermissionRule', payload),
  removePermissionRule: (payload) => ipcRenderer.invoke('autobot:removePermissionRule', payload),
  installStarterRules: () => ipcRenderer.invoke('autobot:installStarterRules'),
  saveCustomRule: (payload) => ipcRenderer.invoke('autobot:saveCustomRule', payload),
  deleteCustomRule: (payload) => ipcRenderer.invoke('autobot:deleteCustomRule', payload),
  verifyAuditLedger: () => ipcRenderer.invoke('autobot:verifyAuditLedger'),
  listAuditLedger: (limit) => ipcRenderer.invoke('autobot:listAuditLedger', limit),
  checkPermission: (toolName, toolArgs, cwd, mode) => ipcRenderer.invoke('autobot:checkPermission', toolName, toolArgs, cwd, mode),
  listCheckpoints: (convId) => ipcRenderer.invoke('autobot:listCheckpoints', convId),
  rewind: (convId, checkpointId) => ipcRenderer.invoke('autobot:rewind', convId, checkpointId),
  turnDiffs: (convId, checkpointId, cwd) => ipcRenderer.invoke('autobot:turnDiffs', convId, checkpointId, cwd),
  gitDiffFiles: (cwd) => ipcRenderer.invoke('autobot:gitDiffFiles', cwd),
  duetReview: (payload) => ipcRenderer.invoke('autobot:duetReview', payload),
  sessionHealth: (payload) => ipcRenderer.invoke('autobot:sessionHealth', payload),
  allSessionsHealth: (convsSummary) => ipcRenderer.invoke('autobot:allSessionsHealth', convsSummary),
  searchSessionIndex: (payload) => ipcRenderer.invoke('autobot:searchSessionIndex', payload),
  askHistory: (payload) => ipcRenderer.invoke('autobot:askHistory', payload),
  rebuildSessionIndex: () => ipcRenderer.invoke('autobot:rebuildSessionIndex'),
  proactiveState: () => ipcRenderer.invoke('autobot:proactiveState'),
  proactiveAction: (payload) => ipcRenderer.invoke('autobot:proactiveAction', payload),
  proactiveBrief: (payload) => ipcRenderer.invoke('autobot:proactiveBrief', payload),
  proactiveSuggest: (payload) => ipcRenderer.invoke('autobot:proactiveSuggest', payload),
  setQuietHours: (patch) => ipcRenderer.invoke('autobot:setQuietHours', patch),
  getCuratedMemory: () => ipcRenderer.invoke('autobot:getCuratedMemory'),
  setMemoryAutoCurate: (enabled) => ipcRenderer.invoke('autobot:setMemoryAutoCurate', enabled),
  curateMemory: (payload) => ipcRenderer.invoke('autobot:curateMemory', payload),
  updateCuratedMemory: (payload) => ipcRenderer.invoke('autobot:updateCuratedMemory', payload),
  deleteCuratedMemory: (id) => ipcRenderer.invoke('autobot:deleteCuratedMemory', id),
  learnSkill: (payload) => ipcRenderer.invoke('autobot:learnSkill', payload),
  pushGetConfig: () => ipcRenderer.invoke('autobot:pushGetConfig'),
  pushSaveConfig: (patch) => ipcRenderer.invoke('autobot:pushSaveConfig', patch),
  pushStartPairing: () => ipcRenderer.invoke('autobot:pushStartPairing'),
  pushVerifyPairing: (payload) => ipcRenderer.invoke('autobot:pushVerifyPairing', payload),
  pushTest: () => ipcRenderer.invoke('autobot:pushTest'),
  pushCommand: (text) => ipcRenderer.invoke('autobot:pushCommand', text),
  finishAlertGet: (convId) => ipcRenderer.invoke('autobot:finishAlertGet', convId), // item 46f
  finishAlertSet: (convId, on) => ipcRenderer.invoke('autobot:finishAlertSet', convId, on),
  remoteRelayStatus: () => ipcRenderer.invoke('autobot:remoteRelayStatus'),
  remoteRelayConfigure: (payload) => ipcRenderer.invoke('autobot:remoteRelayConfigure', payload),
  remoteKillSwitch: (active) => ipcRenderer.invoke('autobot:remoteKillSwitch', active),
  extBridgeStatus: () => ipcRenderer.invoke('autobot:extBridgeStatus'),
  extBridgeOpenFolder: () => ipcRenderer.invoke('autobot:extBridgeOpenFolder'),
  extBridgeInstallBrowser: (opts) => ipcRenderer.invoke('autobot:extBridgeInstallBrowser', opts),
  extBridgeLaunchBrowser: (opts) => ipcRenderer.invoke('autobot:extBridgeLaunchBrowser', opts),
  reaStatus: () => ipcRenderer.invoke('autobot:reaStatus'),
  reaConnect: () => ipcRenderer.invoke('autobot:reaConnect'),
  reaDoctor: () => ipcRenderer.invoke('autobot:reaDoctor'),
  reaInstall: () => ipcRenderer.invoke('autobot:reaInstall'),
  transcribeAudio: (payload) => ipcRenderer.invoke('autobot:transcribeAudio', payload),
  getOrchestrator: () => ipcRenderer.invoke('autobot:getOrchestrator'),
  setOrchestrator: (patch) => ipcRenderer.invoke('autobot:setOrchestrator', patch),
  autoRouterGet: () => ipcRenderer.invoke('autobot:autoRouterGet'),
  autoRouterSave: (payload) => ipcRenderer.invoke('autobot:autoRouterSave', payload),
  autoRouterClear: () => ipcRenderer.invoke('autobot:autoRouterClear'),
  autoRouterTest: (payload) => ipcRenderer.invoke('autobot:autoRouterTest', payload),
  // FreeLLMAPI role-pool preset ({ enabled, gateway, roles }) for Settings → Role pools.
  poolsPreset: () => ipcRenderer.invoke('autobot:poolsPreset'),
  poolStatus: () => ipcRenderer.invoke('autobot:poolStatus'),
  sessionLog: (convId, opts) => ipcRenderer.invoke('autobot:sessionLog', convId, opts),
  customToolList: () => ipcRenderer.invoke('autobot:customToolList'),
  customToolSave: (tool) => ipcRenderer.invoke('autobot:customToolSave', tool),
  customToolDelete: (name) => ipcRenderer.invoke('autobot:customToolDelete', name),
  getFeatures: () => ipcRenderer.invoke('autobot:getFeatures'),
  setFeatures: (patch) => ipcRenderer.invoke('autobot:setFeatures', patch),
  getDefaultCwd: (convId, title) => ipcRenderer.invoke('autobot:getDefaultCwd', convId, title),
  getWorkspace: (convId) => ipcRenderer.invoke('autobot:getWorkspace', convId),
  setWorkspace: (convId, dir) => ipcRenderer.invoke('autobot:setWorkspace', convId, dir),
  expandPath: (p) => ipcRenderer.invoke('autobot:expandPath', p),
  inferWorkspace: (paths) => ipcRenderer.invoke('autobot:inferWorkspace', paths),
  pickFolder: () => ipcRenderer.invoke('autobot:pickFolder'),
  extraFolders: (cwd) => ipcRenderer.invoke('autobot:extraFolders', cwd),
  extraFolderAdd: (cwd) => ipcRenderer.invoke('autobot:extraFolderAdd', cwd),
  extraFolderRemove: (cwd, dir) => ipcRenderer.invoke('autobot:extraFolderRemove', cwd, dir),
  bgList: (convId) => ipcRenderer.invoke('autobot:bgList', convId),
  bgStop: (convId, id) => ipcRenderer.invoke('autobot:bgStop', convId, id),
  bgStopAll: (convId) => ipcRenderer.invoke('autobot:bgStopAll', convId),
  phoneApprove: (on) => ipcRenderer.invoke('autobot:phoneApprove', on),
  pickFiles: () => ipcRenderer.invoke('autobot:pickFiles'),
  extractAttachment: (payload) => ipcRenderer.invoke('autobot:extractAttachment', payload),
  // Electron 32+ removed File.path: the real path of a dropped File comes from webUtils, and only here in the preload.
  getPathForFile: (file) => { try { return String((webUtils && webUtils.getPathForFile(file)) || ''); } catch (_) { return ''; } },
  studioInspect: (payload) => ipcRenderer.invoke('autobot:studioInspect', payload),
  studioAction: (payload) => ipcRenderer.invoke('autobot:studioAction', payload),
  mediaStudioCatalog: (payload) => ipcRenderer.invoke('autobot:mediaStudioCatalog', payload),
  mediaVerifyModels: (payload) => ipcRenderer.invoke('autobot:mediaVerifyModels', payload),
  enhancePrompt: (payload) => ipcRenderer.invoke('autobot:enhancePrompt', payload),
  mediaStudioGenerate: (payload) => ipcRenderer.invoke('autobot:mediaStudioGenerate', payload),
  mediaStudioDelete: (payload) => ipcRenderer.invoke('autobot:mediaStudioDelete', payload),
  mediaKeysGet: () => ipcRenderer.invoke('autobot:mediaKeysGet'),
  mediaKeysSave: (payload) => ipcRenderer.invoke('autobot:mediaKeysSave', payload),
  saveFile: (opts) => ipcRenderer.invoke('autobot:saveFile', opts),
  writeFile: (opts) => ipcRenderer.invoke('autobot:writeFile', opts),
  openExternal: (url) => ipcRenderer.invoke('autobot:openExternal', url),
  clipboardWrite: (text, html) => ipcRenderer.invoke('autobot:clipboardWrite', html ? { text, html } : text),
  clipboardRead: () => ipcRenderer.invoke('autobot:clipboardRead'),
  clipboardReadImage: () => ipcRenderer.invoke('autobot:clipboardReadImage'),
  clipboardWriteImage: (dataUrl) => ipcRenderer.invoke('autobot:clipboardWriteImage', dataUrl),
  archiveAppend: (convId, messages) => ipcRenderer.invoke('autobot:archiveAppend', convId, messages),
  archiveLoad: (convId) => ipcRenderer.invoke('autobot:archiveLoad', convId),
  archiveClear: (convId) => ipcRenderer.invoke('autobot:archiveClear', convId),
  speak: (text) => ipcRenderer.invoke('autobot:speak', text),
  stopSpeak: () => ipcRenderer.invoke('autobot:stopSpeak'),
  voiceStatus: () => ipcRenderer.invoke('autobot:voiceStatus'),
  // Voice on this computer (electron/voice/): { op, ... }; microphone samples go one way, and only after the app asked for them.
  voice: (op, payload) => ipcRenderer.invoke('autobot:voice', { ...(payload || {}), op: String(op || '') }),
  voiceSound: (samples) => ipcRenderer.send('autobot:voiceSound', samples),

  mcpConnect: (cfg) => ipcRenderer.invoke('autobot:mcpConnect', cfg),
  mcpListTools: (serverId) => ipcRenderer.invoke('autobot:mcpListTools', serverId),
  mcpCallTool: (serverId, name, args) => ipcRenderer.invoke('autobot:mcpCallTool', serverId, name, args),
  mcpDisconnect: (serverId) => ipcRenderer.invoke('autobot:mcpDisconnect', serverId),
  mcpListResources: (serverId) => ipcRenderer.invoke('autobot:mcpListResources', serverId),
  mcpReadResource: (serverId, uri) => ipcRenderer.invoke('autobot:mcpReadResource', serverId, uri),
  mcpStatus: () => ipcRenderer.invoke('autobot:mcpStatus'),
  mcpConfig: (cwd) => ipcRenderer.invoke('autobot:mcpConfig', cwd),
  projectTrustList: (cwd) => ipcRenderer.invoke('autobot:projectTrustList', cwd),
  projectTrustApprove: (cwd) => ipcRenderer.invoke('autobot:projectTrustApprove', cwd),
  projectTrustRevoke: (cwd) => ipcRenderer.invoke('autobot:projectTrustRevoke', cwd),

  answerQuestion: (id, answer) => ipcRenderer.invoke('autobot:answerQuestion', id, answer),
  answerPermission: (id, payload) => ipcRenderer.invoke('autobot:answerPermission', id, payload),
  phoneStatus: () => ipcRenderer.invoke('autobot:phoneStatus'),
  phoneStart: () => ipcRenderer.invoke('autobot:phoneStart'),
  phoneStop: () => ipcRenderer.invoke('autobot:phoneStop'),
  phoneReset: () => ipcRenderer.invoke('autobot:phoneReset'),
  phoneInvite: () => ipcRenderer.invoke('autobot:phoneInvite'),
  phoneInviteLink: () => ipcRenderer.invoke('autobot:phoneInviteLink'),
  phoneReply: (reqId, result) => ipcRenderer.invoke('autobot:phoneReply', reqId, result),
  taskNotifyDue: (taskId) => ipcRenderer.invoke('autobot:taskNotifyDue', taskId),
  planUsage: () => ipcRenderer.invoke('autobot:planUsage'),
  sideCalls: (action) => ipcRenderer.invoke('autobot:sideCalls', action), // item 72: helper calls ledger
  onPlanUsageChanged: (cb) => { // 84 F12: new figures arrived
    const h = () => { try { cb(); } catch (_) {} };
    ipcRenderer.on('autobot:planUsageChanged', h);
    return () => ipcRenderer.removeListener('autobot:planUsageChanged', h);
  },
  appMemory: () => ipcRenderer.invoke('autobot:appMemory'),
  // Item 69: the status bar's Ports segment and Help → Restart Akron.
  statusPorts: (projects) => ipcRenderer.invoke('autobot:statusPorts', { projects }),
  statusPortStop: (payload) => ipcRenderer.invoke('autobot:statusPortStop', payload),
  relaunchApp: () => ipcRenderer.invoke('autobot:relaunchApp'),
  // Item 46g: usage history by day, project, model, sub-agent and MCP server ({ from, to, groupBy }).
  usageHistory: (q) => ipcRenderer.invoke('autobot:usageHistory', q),
  notify: (payload) => ipcRenderer.invoke('autobot:notify', payload),

  listNotebooks: () => ipcRenderer.invoke('autobot:listNotebooks'),
  getNotebook: (name) => ipcRenderer.invoke('autobot:getNotebook', name),
  saveNotebook: (name, cells) => ipcRenderer.invoke('autobot:saveNotebook', name, cells),
  deleteNotebook: (name) => ipcRenderer.invoke('autobot:deleteNotebook', name),

  shellStart: (opts) => ipcRenderer.invoke('autobot:shellStart', opts),
  shellRun: (id, command, opts) => ipcRenderer.invoke('autobot:shellRun', id, command, opts),
  shellWrite: (id, data) => ipcRenderer.invoke('autobot:shellWrite', id, data),
  shellRead: (id) => ipcRenderer.invoke('autobot:shellRead', id),
  shellList: () => ipcRenderer.invoke('autobot:shellList'),
  shellKill: (id) => ipcRenderer.invoke('autobot:shellKill', id),

  gitInfo: (cwd) => ipcRenderer.invoke('autobot:gitInfo', cwd),
  worktreeList: (cwd) => ipcRenderer.invoke('autobot:worktreeList', cwd),
  worktreeAdd: (cwd, branch, targetDir) => ipcRenderer.invoke('autobot:worktreeAdd', cwd, branch, targetDir),
  worktreeRemove: (cwd, targetDir) => ipcRenderer.invoke('autobot:worktreeRemove', cwd, targetDir),
  // Item 57: safe delete / sleep / wake for worktrees, the Cmd+J palette's ports, old-session search and resume.
  worktreeCheck: (dir) => ipcRenderer.invoke('autobot:worktreeCheck', dir),
  worktreeSafeRemove: (dir, opts) => ipcRenderer.invoke('autobot:worktreeSafeRemove', dir, opts),
  worktreeSleep: (dir, opts) => ipcRenderer.invoke('autobot:worktreeSleep', dir, opts),
  worktreeWake: (dir) => ipcRenderer.invoke('autobot:worktreeWake', dir),
  worktreeSleeping: (mainRoot) => ipcRenderer.invoke('autobot:worktreeSleeping', mainRoot),
  // Item 46k: Merge into main from the chat's branch chip.
  worktreeMergePreview: (dir) => ipcRenderer.invoke('autobot:worktreeMergePreview', dir),
  worktreeMerge: (dir) => ipcRenderer.invoke('autobot:worktreeMerge', dir),
  // Item 46c: Specs pane.
  specsList: (cwd) => ipcRenderer.invoke('autobot:specsList', cwd),
  specsCreate: (cwd, o) => ipcRenderer.invoke('autobot:specsCreate', cwd, o),
  specsRead: (cwd, slug) => ipcRenderer.invoke('autobot:specsRead', cwd, slug),
  specsWrite: (cwd, slug, file, text) => ipcRenderer.invoke('autobot:specsWrite', cwd, slug, file, text),
  specsSetTask: (cwd, slug, line, done) => ipcRenderer.invoke('autobot:specsSetTask', cwd, slug, line, done),
  jumpPorts: (folders) => ipcRenderer.invoke('autobot:jumpPorts', folders),
  sessionSearch: (query, opts) => ipcRenderer.invoke('autobot:sessionSearch', query, opts),
  sessionResume: (id) => ipcRenderer.invoke('autobot:sessionResume', id),
  serverInfo: () => ipcRenderer.invoke('autobot:serverInfo'),
  gitRun: (cwd, args) => ipcRenderer.invoke('autobot:gitRun', cwd, args),
  diff: (oldText, newText, label) => ipcRenderer.invoke('autobot:diff', oldText, newText, label),

  browserRegister: (webContentsId) => ipcRenderer.invoke('autobot:browserRegister', webContentsId),
  browserUnregister: (webContentsId) => ipcRenderer.invoke('autobot:browserUnregister', webContentsId),
  browserLoadURL: (url) => ipcRenderer.invoke('autobot:browserLoadURL', url),
  resolveUrl: (url, cwd) => ipcRenderer.invoke('autobot:resolveUrl', url, cwd),
  browserGoBack: () => ipcRenderer.invoke('autobot:browserGoBack'),
  browserGoForward: () => ipcRenderer.invoke('autobot:browserGoForward'),
  browserReload: () => ipcRenderer.invoke('autobot:browserReload'),
  browserStop: () => ipcRenderer.invoke('autobot:browserStop'),
  browserGetURL: () => ipcRenderer.invoke('autobot:browserGetURL'),
  browserGetTitle: () => ipcRenderer.invoke('autobot:browserGetTitle'),
  browserRead: () => ipcRenderer.invoke('autobot:browserRead'),
  browserEval: (code, userGesture) => ipcRenderer.invoke('autobot:browserEval', code, userGesture),
  browserClick: (selector, index) => ipcRenderer.invoke('autobot:browserClick', selector, index),
  browserType: (selector, text) => ipcRenderer.invoke('autobot:browserType', selector, text),
  browserPress: (key) => ipcRenderer.invoke('autobot:browserPress', key),
  browserHover: (selector, index) => ipcRenderer.invoke('autobot:browserHover', selector, index),
  browserSelect: (selector, value) => ipcRenderer.invoke('autobot:browserSelect', selector, value),
  browserScroll: (direction, amount, selector) => ipcRenderer.invoke('autobot:browserScroll', direction, amount, selector),
  browserWaitFor: (selector, timeoutMs) => ipcRenderer.invoke('autobot:browserWaitFor', selector, timeoutMs),
  browserScreenshot: (fullPage, webContentsId) => ipcRenderer.invoke('autobot:browserScreenshot', fullPage, webContentsId),
  browserSyncTabs: (state) => ipcRenderer.invoke('autobot:browserSyncTabs', state),
  browserListTabs: () => ipcRenderer.invoke('autobot:browserListTabs'),
  browserInspectSet: (webContentsId, enabled) => ipcRenderer.invoke('autobot:browserInspectSet', webContentsId, enabled),
  browserCaptureElement: (webContentsId, rect) => ipcRenderer.invoke('autobot:browserCaptureElement', webContentsId, rect),
  browserToggleDevTools: (webContentsId) => ipcRenderer.invoke('autobot:browserToggleDevTools', webContentsId),
  browserOpenExternal: (url, profile) => ipcRenderer.invoke('autobot:browserOpenExternal', url, profile),
  browserSaveScreenshot: (name) => ipcRenderer.invoke('autobot:browserSaveScreenshot', name),
  browserOpenFile: () => ipcRenderer.invoke('autobot:browserOpenFile'),
  browserImportCookies: (partition) => ipcRenderer.invoke('autobot:browserImportCookies', partition),
  browserClearData: (partition) => ipcRenderer.invoke('autobot:browserClearData', partition),
  devServerDetect: (cwd) => ipcRenderer.invoke('autobot:devServerDetect', cwd),
  storage: (action, payload) => ipcRenderer.invoke('autobot:storage', { ...(payload || {}), action }),
  orchestratorAutoPick: (payload) => ipcRenderer.invoke('autobot:orchestratorAutoPick', payload || {}),
  pickerRules: (action, payload) => ipcRenderer.invoke('autobot:pickerRules', { ...(payload || {}), action }),
  swarmRules: (action, payload) => ipcRenderer.invoke('autobot:swarmRules', { ...(payload || {}), action }),
  onAutopickProgress: (cb) => { const h = (_e, evt) => cb(evt); ipcRenderer.on('autobot:autopickProgress', h); return () => ipcRenderer.removeListener('autobot:autopickProgress', h); },
  devServerStart: (cwd) => ipcRenderer.invoke('autobot:devServerStart', cwd),
  onBrowserEnsure: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('autobot:browserEnsure', handler);
    return () => ipcRenderer.removeListener('autobot:browserEnsure', handler);
  },
  onBrowserTabsCommand: (cb) => {
    const handler = (event, cmd) => cb(cmd);
    ipcRenderer.on('autobot:browserTabsCommand', handler);
    return () => ipcRenderer.removeListener('autobot:browserTabsCommand', handler);
  },

  openAbout: () => ipcRenderer.invoke('autobot:openAbout'),
  brandStatus: () => ipcRenderer.invoke('autobot:brandStatus'),
  getLegalDocs: () => ipcRenderer.invoke('autobot:getLegalDocs'),
  openLegalDoc: (which) => ipcRenderer.invoke('autobot:openLegalDoc', which),
  openQuickEntry: () => ipcRenderer.invoke('autobot:openQuickEntry'),
  quickSubmit: (payload) => ipcRenderer.invoke('autobot:quickSubmit', payload),
  openArtifactWindow: (payload) => ipcRenderer.invoke('autobot:openArtifactWindow', payload),
  artifactDocument: (payload) => ipcRenderer.invoke('autobot:artifactDocument', payload),
  artifactType: (payload) => ipcRenderer.invoke('autobot:artifactType', payload),
  artifactTypes: () => ipcRenderer.invoke('autobot:artifactTypes'),
  printToPdf: (payload) => ipcRenderer.invoke('autobot:printToPdf', payload),

  // ---- Canvas artifact edits (Design artboards / Slides decks) ----
  // The in-chat preview is a `srcdoc` iframe, so it posts edits to the app and
  // the app persists them here; the artifact window writes through its own
  // preload, and `onArtifactSaved` keeps both surfaces in sync.
  artifactSave: (key, edits) => ipcRenderer.invoke('autobot:artifactSave', { key, edits }),
  artifactGet: (key) => ipcRenderer.invoke('autobot:artifactGet', { key }),
  artifactReset: (key) => ipcRenderer.invoke('autobot:artifactReset', { key }),
  slidesUpload: (payload) => ipcRenderer.invoke('autobot:slidesUpload', payload),
  onArtifactSaved: (cb) => {
    const handler = (event, info) => cb(info);
    ipcRenderer.on('autobot:artifactSaved', handler);
    return () => ipcRenderer.removeListener('autobot:artifactSaved', handler);
  },

  // ---- Link unfurl (Desktop og / twitter / xlink parity) ----
  unfurl: (url) => ipcRenderer.invoke('autobot:unfurl', url),
  unfurlMany: (urls) => ipcRenderer.invoke('autobot:unfurlMany', urls),

  // ---- Organization compliance (Desktop `taint:*` parity) ----
  complianceGet: () => ipcRenderer.invoke('autobot:complianceGet'),
  complianceSet: (patch) => ipcRenderer.invoke('autobot:complianceSet', patch),
  complianceReset: () => ipcRenderer.invoke('autobot:complianceReset'),
  complianceDeleteCheck: (meta) => ipcRenderer.invoke('autobot:complianceDeleteCheck', meta),
  complianceAudit: (limit) => ipcRenderer.invoke('autobot:complianceAudit', limit),

  // ---- Computer Use (Desktop `computer:*` consent + `cu:*` capture) ----
  cuInvoke: (channel, payload) => ipcRenderer.invoke('autobot:cu', channel, payload || {}),
  computerUseStatus: () => ipcRenderer.invoke('autobot:computerUseStatus'),
  computerUseRequest: (tier) => ipcRenderer.invoke('autobot:computerUseRequest', tier),
  computerUseGrant: (tier, opts) => ipcRenderer.invoke('autobot:computerUseGrant', tier, opts),
  computerUseRevoke: (tier) => ipcRenderer.invoke('autobot:computerUseRevoke', tier),
  computerUsePermissions: (ask) => ipcRenderer.invoke('autobot:computerUsePermissions', !!ask),
  computerUseDoctor: () => ipcRenderer.invoke('autobot:computerUseDoctor'),
  computerUsePreviewHud: () => ipcRenderer.invoke('autobot:computerUsePreviewHud'),
  openComputerPanel: (payload) => ipcRenderer.invoke('autobot:openComputerPanel', payload || {}),
  agentsMdGet: (cwd) => ipcRenderer.invoke('autobot:agentsMdGet', cwd),
  agentsMdSave: (payload) => ipcRenderer.invoke('autobot:agentsMdSave', payload),
  agentsMdReset: (payload) => ipcRenderer.invoke('autobot:agentsMdReset', payload),
  onComputerUse: (cb) => {
    const handler = (event, evt) => { if (evt && evt.type === 'computerUse') cb(evt.state); };
    ipcRenderer.on('autobot:event', handler);
    return () => ipcRenderer.removeListener('autobot:event', handler);
  },
  // Item 46j: desktop Record & Replay (recorder: status|start|stop|removeLast|clear|addManual|captureIn;
  // skills: list|load|preview|save|delete|run|stopRun).
  desktopRec: (op, payload) => ipcRenderer.invoke('autobot:desktopRec', op, payload || {}),
  desktopSkills: (op, payload) => ipcRenderer.invoke('autobot:desktopSkills', op, payload || {}),
  swoopdive: (op, payload) => ipcRenderer.invoke('autobot:swoopdive', op, payload || {}), // SwoopDive prototype (feature flag `deepdive`, its name up to 1.8.61)
  onDesktopRecorder: (cb) => {
    const handler = (event, evt) => { if (evt && (evt.type === 'desktopRecorder' || evt.type === 'desktopReplay')) cb(evt); };
    ipcRenderer.on('autobot:event', handler);
    return () => ipcRenderer.removeListener('autobot:event', handler);
  },

  // ---- Hosted Chrome extensions (Desktop `extension-host` parity) ----
  extensionList: () => ipcRenderer.invoke('autobot:extensionList'),
  extensionScan: () => ipcRenderer.invoke('autobot:extensionScan'),
  extensionOpen: (payload) => ipcRenderer.invoke('autobot:extensionOpen', payload),
  extensionServePage: (input) => ipcRenderer.invoke('autobot:extensionServePage', input),
  extensionClose: (windowId) => ipcRenderer.invoke('autobot:extensionClose', windowId),
  extensionStatus: () => ipcRenderer.invoke('autobot:extensionStatus'),
  onExtensionWindowError: (cb) => {
    const handler = (event, evt) => {
      if (evt && evt.type === 'extension-window-error') cb(evt);
    };
    ipcRenderer.on('autobot:event', handler);
    return () => ipcRenderer.removeListener('autobot:event', handler);
  },
  onMenuCommand: (cb) => {
    const handler = (event, payload) => cb(payload || {});
    ipcRenderer.on('autobot:menuCommand', handler);
    return () => ipcRenderer.removeListener('autobot:menuCommand', handler);
  },
  onQuickEntry: (cb) => {
    const handler = (event, payload) => cb(payload);
    ipcRenderer.on('autobot:quickEntry', handler);
    return () => ipcRenderer.removeListener('autobot:quickEntry', handler);
  },

  // ---- IDE Workbench (Monaco, FS Watcher, Ripgrep Search, PTY, LSP, Cmd+K, Git) ----
  ideReadTree: (payload) => ipcRenderer.invoke('ide:readTree', payload),
  ideReadFile: (payload) => ipcRenderer.invoke('ide:readFile', payload),
  ideWriteFile: (payload) => ipcRenderer.invoke('ide:writeFile', payload),
  ideCreateEntry: (payload) => ipcRenderer.invoke('ide:createEntry', payload),
  ideRenameEntry: (payload) => ipcRenderer.invoke('ide:renameEntry', payload),
  ideDuplicateEntry: (payload) => ipcRenderer.invoke('ide:duplicateEntry', payload),
  ideDeleteEntry: (payload) => ipcRenderer.invoke('ide:deleteEntry', payload),
  ideRevealInOS: (payload) => ipcRenderer.invoke('ide:revealInOS', payload),
  ideWatchWorkspace: (payload) => ipcRenderer.invoke('ide:watchWorkspace', payload),
  ideUnwatchWorkspace: (payload) => ipcRenderer.invoke('ide:unwatchWorkspace', payload),
  onIdeFsChanged: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:fsChanged', h);
    return () => ipcRenderer.removeListener('ide:fsChanged', h);
  },

  ideSearch: (payload) => ipcRenderer.invoke('ide:search', payload),
  ideReplace: (payload) => ipcRenderer.invoke('ide:replace', payload),

  idePtyCreate: (payload) => ipcRenderer.invoke('ide:ptyCreate', payload),
  idePtyShells: () => ipcRenderer.invoke('ide:ptyShells'),
  ideAgentSnapshot: (snap) => ipcRenderer.invoke('ide:agentSnapshot', snap),
  ideAgentSnapshotClear: () => ipcRenderer.invoke('ide:agentSnapshotClear'),
  idePtyWrite: (payload) => ipcRenderer.invoke('ide:ptyWrite', payload),
  idePtyAck: (payload) => ipcRenderer.invoke('ide:ptyAck', payload), // so many characters of a terminal's output are drawn
  idePtyResize: (payload) => ipcRenderer.invoke('ide:ptyResize', payload),
  idePtyKill: (payload) => ipcRenderer.invoke('ide:ptyKill', payload),
  // Persistent terminals: reattach after a restart, name/colour kept with the shell, detach instead of end, the setting.
  idePtyRestore: (payload) => ipcRenderer.invoke('ide:ptyRestore', payload),
  idePtySetMeta: (payload) => ipcRenderer.invoke('ide:ptySetMeta', payload),
  idePtyRelease: (payload) => ipcRenderer.invoke('ide:ptyRelease', payload),
  idePtyPersistConfig: (payload) => ipcRenderer.invoke('ide:ptyPersistConfig', payload),
  idePtyList: () => ipcRenderer.invoke('ide:ptyList'),
  idePtyStatus: () => ipcRenderer.invoke('ide:ptyStatus'), // item 69: terminal sessions for the status bar
  onIdePtyData: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:ptyData', h);
    return () => ipcRenderer.removeListener('ide:ptyData', h);
  },
  onIdePtyExit: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:ptyExit', h);
    return () => ipcRenderer.removeListener('ide:ptyExit', h);
  },

  ideLspStatus: (payload) => ipcRenderer.invoke('ide:lspStatus', payload),
  ideLspEnsure: (payload) => ipcRenderer.invoke('ide:lspEnsure', payload),
  ideLspNotify: (payload) => ipcRenderer.invoke('ide:lspNotify', payload),
  ideLspRequest: (payload) => ipcRenderer.invoke('ide:lspRequest', payload),
  ideLspServers: (payload) => ipcRenderer.invoke('ide:lspServers', payload),
  ideLspRestart: (payload) => ipcRenderer.invoke('ide:lspRestart', payload),
  ideLspInstall: (payload) => ipcRenderer.invoke('ide:lspInstall', payload),
  onIdeLspInstallProgress: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:lspInstallProgress', h);
    return () => ipcRenderer.removeListener('ide:lspInstallProgress', h);
  },
  onIdeLspDiagnostics: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:lspDiagnostics', h);
    return () => ipcRenderer.removeListener('ide:lspDiagnostics', h);
  },

  ideInlineEdit: (payload) => ipcRenderer.invoke('ide:inlineEdit', payload),
  ideInlineEditCancel: (editId) => ipcRenderer.invoke('ide:inlineEditCancel', editId),
  ideInlineComplete: (payload) => ipcRenderer.invoke('ide:inlineComplete', payload),
  ideInlineCompleteCancel: () => ipcRenderer.invoke('ide:inlineCompleteCancel'),
  ideFimStatus: (payload) => ipcRenderer.invoke('ide:fimStatus', payload),
  ideFimConfig: (payload) => ipcRenderer.invoke('ide:fimConfig', payload),
  ideEmbedConfig: (payload) => ipcRenderer.invoke('ide:embedConfig', payload),
  ideGenerateCommitMsg: (payload) => ipcRenderer.invoke('ide:generateCommitMsg', payload),
  onIdeInlineEditDelta: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:inlineEditDelta', h);
    return () => ipcRenderer.removeListener('ide:inlineEditDelta', h);
  },

  ideGitStatus: (payload) => ipcRenderer.invoke('ide:gitStatus', payload),
  ideGitStage: (payload) => ipcRenderer.invoke('ide:gitStage', payload),
  ideGitUnstage: (payload) => ipcRenderer.invoke('ide:gitUnstage', payload),
  ideGitStagePatch: (payload) => ipcRenderer.invoke('ide:gitStagePatch', payload),
  ideGitDiscard: (payload) => ipcRenderer.invoke('ide:gitDiscard', payload),
  ideGitCommit: (payload) => ipcRenderer.invoke('ide:gitCommit', payload),
  ideGitBranches: (payload) => ipcRenderer.invoke('ide:gitBranches', payload),
  ideGitCheckout: (payload) => ipcRenderer.invoke('ide:gitCheckout', payload),
  ideGitFileAtIndex: (payload) => ipcRenderer.invoke('ide:gitFileAtIndex', payload),
  ideGitFileAtHead: (payload) => ipcRenderer.invoke('ide:gitFileAtHead', payload),
  ideScmDiffPair: (payload) => ipcRenderer.invoke('ide:scmDiffPair', payload),
  ideScmConflicts: (payload) => ipcRenderer.invoke('ide:scmConflicts', payload),
  ideScmMergeSides: (payload) => ipcRenderer.invoke('ide:scmMergeSides', payload),
  ideScmMarkResolved: (payload) => ipcRenderer.invoke('ide:scmMarkResolved', payload),
  ideScmCommitMessage: (payload) => ipcRenderer.invoke('ide:scmCommitMessage', payload),
  ideScmPrSummary: (payload) => ipcRenderer.invoke('ide:scmPrSummary', payload),
  gitAccounts: () => ipcRenderer.invoke('gitacct:list'),
  gitAccountAdd: (p) => ipcRenderer.invoke('gitacct:add', p),
  gitAccountRemove: (host) => ipcRenderer.invoke('gitacct:remove', { host }),
  gitAccountGhCli: () => ipcRenderer.invoke('gitacct:ghCli'),
  gitAccountDeviceStart: () => ipcRenderer.invoke('gitacct:deviceStart'),
  gitAccountDevicePoll: (deviceCode) => ipcRenderer.invoke('gitacct:devicePoll', { deviceCode }),
  gitRepos: () => ipcRenderer.invoke('gitacct:repos'),
  ideExtLoad: () => ipcRenderer.invoke('ideext:load'),
  ideExtOnigWasm: () => ipcRenderer.invoke('ideext:onigWasm'),
  ideExtIconTheme: (id) => ipcRenderer.invoke('ideext:iconTheme', { id }),
  ideExtIcons: (id, ids) => ipcRenderer.invoke('ideext:icons', { id, ids }),
  gitRemoteInfo: (p) => ipcRenderer.invoke('git:remoteInfo', p),
  gitPush: (p) => ipcRenderer.invoke('git:push', p),
  gitPull: (p) => ipcRenderer.invoke('git:pull', p),
  gitFetch: (p) => ipcRenderer.invoke('git:fetch', p),
  gitSync: (p) => ipcRenderer.invoke('git:sync', p),
  gitClone: (p) => ipcRenderer.invoke('git:clone', p),
  gitInit: (p) => ipcRenderer.invoke('git:init', p),
  gitPublish: (p) => ipcRenderer.invoke('git:publish', p),
  gitCreatePr: (p) => ipcRenderer.invoke('git:createPr', p),
  gitIssues: (p) => ipcRenderer.invoke('git:issues', p),
  gitPrStatus: (p) => ipcRenderer.invoke('git:prStatus', p),
  gitMergePr: (p) => ipcRenderer.invoke('git:mergePr', p),
  gitPrFeedback: (p) => ipcRenderer.invoke('git:prFeedback', p), // item 46b: Fix with agent
  prList: (p) => ipcRenderer.invoke('pr:list', p), // review others' pull requests (pr-review.js)
  prFiles: (p) => ipcRenderer.invoke('pr:files', p),
  prCheckout: (p) => ipcRenderer.invoke('pr:checkout', p),
  prPostReview: (p) => ipcRenderer.invoke('pr:postReview', p),
  gitWorkspaceMap: (p) => ipcRenderer.invoke('git:workspaceMap', p),
  ideLoadLayout: (payload) => ipcRenderer.invoke('ide:loadLayout', payload),
  ideSaveLayout: (payload) => ipcRenderer.invoke('ide:saveLayout', payload),
  ideNotebookStatus: (payload) => ipcRenderer.invoke('ide:notebookStatus', payload),
  ideNotebookExec: (payload) => ipcRenderer.invoke('ide:notebookExec', payload),
  ideNotebookInterrupt: (payload) => ipcRenderer.invoke('ide:notebookInterrupt', payload),
  ideNotebookRestart: (payload) => ipcRenderer.invoke('ide:notebookRestart', payload),
  ideDebugStart: (payload) => ipcRenderer.invoke('ide:debugStart', payload),
  ideDebugCommand: (payload) => ipcRenderer.invoke('ide:debugCommand', payload),
  ideDapAdapters: (payload) => ipcRenderer.invoke('ide:dapAdapters', payload),
  ideDapInstallAdapter: (payload) => ipcRenderer.invoke('ide:dapInstallAdapter', payload),
  ideDapConfigs: (payload) => ipcRenderer.invoke('ide:dapConfigs', payload),
  ideDapStart: (payload) => ipcRenderer.invoke('ide:dapStart', payload),
  ideDapCommand: (payload) => ipcRenderer.invoke('ide:dapCommand', payload),
  onIdeDapEvent: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:dapEvent', h);
    return () => ipcRenderer.removeListener('ide:dapEvent', h);
  },
  idePredictNextEdit: (payload) => ipcRenderer.invoke('ide:predictNextEdit', payload),
  ideLivePreviewNetWatch: (payload) => ipcRenderer.invoke('ide:livePreviewNetWatch', payload),
  onIdeLivePreviewNet: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:livePreviewNet', h);
    return () => ipcRenderer.removeListener('ide:livePreviewNet', h);
  },
  ideTestDetect: (payload) => ipcRenderer.invoke('ide:testDetect', payload),
  ideTestRun: (payload) => ipcRenderer.invoke('ide:testRun', payload),
  ideTestCancel: (payload) => ipcRenderer.invoke('ide:testCancel', payload),
  onIdeTestOutput: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:testOutput', h);
    return () => ipcRenderer.removeListener('ide:testOutput', h);
  },
  onIdeAgentDebug: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:agentDebug', h);
    return () => ipcRenderer.removeListener('ide:agentDebug', h);
  },
  onIdeDebugEvent: (cb) => {
    const h = (e, payload) => cb(payload);
    ipcRenderer.on('ide:debugEvent', h);
    return () => ipcRenderer.removeListener('ide:debugEvent', h);
  },

  // ---- Execution Environments (This Computer / SSH Host / Remote Server) ----
  envGetState: () => ipcRenderer.invoke('autobot:envGetState'),
  envSetActive: (spec) => ipcRenderer.invoke('autobot:envSetActive', spec),
  envSaveSsh: (profile) => ipcRenderer.invoke('autobot:envSaveSsh', profile),
  envDeleteSsh: (id) => ipcRenderer.invoke('autobot:envDeleteSsh', id),
  envTestSsh: (profileOrId) => ipcRenderer.invoke('autobot:envTestSsh', profileOrId),
  envSaveRemote: (profile) => ipcRenderer.invoke('autobot:envSaveRemote', profile),
  envDeleteRemote: (id) => ipcRenderer.invoke('autobot:envDeleteRemote', id),
  envTestRemote: (profileOrId) => ipcRenderer.invoke('autobot:envTestRemote', profileOrId),
  envToggleHostServer: (enabled, opts) => ipcRenderer.invoke('autobot:envToggleHostServer', enabled, opts),
  envGetHostToken: () => ipcRenderer.invoke('autobot:envGetHostToken'),
  // Dev containers and WSL environments (electron/ipc/ipc-exec-env.js)
  devcontainerDetect: (payload) => ipcRenderer.invoke('autobot:devcontainerDetect', payload),
  devcontainerUp: (payload) => ipcRenderer.invoke('autobot:devcontainerUp', payload),
  devcontainerStop: (payload) => ipcRenderer.invoke('autobot:devcontainerStop', payload),
  wslList: () => ipcRenderer.invoke('autobot:wslList'),
  onDevcontainerLog: (cb) => {
    const h = (_e, d) => cb(d);
    ipcRenderer.on('autobot:devcontainerLog', h);
    return () => ipcRenderer.removeListener('autobot:devcontainerLog', h);
  },
  // Phase 7: "Your server" (electron/ipc/ipc-cloud.js). None of these returns a key or the server token.
  cloudStatus: () => ipcRenderer.invoke('cloud:status'),
  cloudPair: (opts) => ipcRenderer.invoke('cloud:pair', opts),
  cloudUnpair: (opts) => ipcRenderer.invoke('cloud:unpair', opts),
  cloudListSendable: () => ipcRenderer.invoke('cloud:listSendable'),
  cloudSendKeys: (opts) => ipcRenderer.invoke('cloud:sendKeys', opts),
  cloudRevokeKey: (id) => ipcRenderer.invoke('cloud:revokeKey', id),
  cloudSubmitTask: (opts) => ipcRenderer.invoke('cloud:submitTask', opts),
  cloudListTasks: () => ipcRenderer.invoke('cloud:listTasks'),
  cloudCancelTask: (id) => ipcRenderer.invoke('cloud:cancelTask', id),
  cloudCollect: () => ipcRenderer.invoke('cloud:collect'),
  cloudPushSchedules: (opts) => ipcRenderer.invoke('cloud:pushSchedules', opts),
  cloudUnpushSchedule: (id) => ipcRenderer.invoke('cloud:unpushSchedule', id),
  cloudEnableSync: (opts) => ipcRenderer.invoke('cloud:enableSync', opts),
  cloudDisableSync: (opts) => ipcRenderer.invoke('cloud:disableSync', opts),
  cloudSyncNow: () => ipcRenderer.invoke('cloud:syncNow'),
  cloudAddSyncDevice: (opts) => ipcRenderer.invoke('cloud:addSyncDevice', opts),
  cloudPrepareJoin: () => ipcRenderer.invoke('cloud:prepareJoin'),
  cloudJoinSync: (opts) => ipcRenderer.invoke('cloud:joinSync', opts),
  cloudListSyncDevices: () => ipcRenderer.invoke('cloud:listSyncDevices'),
  cloudRevokeSyncDevice: (id) => ipcRenderer.invoke('cloud:revokeSyncDevice', id),
  sshValidateHost: (input) => ipcRenderer.invoke('autobot:sshValidateHost', input),
  sshTrustHostKey: (hostKey) => ipcRenderer.invoke('autobot:sshTrustHostKey', hostKey),
  sshListDir: (payload) => ipcRenderer.invoke('autobot:sshListDir', payload),
  vmDiscover: () => ipcRenderer.invoke('autobot:vmDiscover'),
  vmProbe: (opts) => ipcRenderer.invoke('autobot:vmProbe', opts),
  vmFrame: (opts) => ipcRenderer.invoke('autobot:vmFrame', opts),
  vmSnapshotBeforeRisky: (opts) => ipcRenderer.invoke('autobot:vmSnapshotBeforeRisky', opts),
  depsStatus: () => ipcRenderer.invoke('autobot:depsStatus'),
  depsInstallLsp: (id) => ipcRenderer.invoke('autobot:depsInstallLsp', id),
  listGitPlugins: () => ipcRenderer.invoke('autobot:listGitPlugins'),
  installGitPlugin: (payload) => ipcRenderer.invoke('autobot:installGitPlugin', payload),
  uninstallGitPlugin: (id) => ipcRenderer.invoke('autobot:uninstallGitPlugin', id),
  repoPacksList: () => ipcRenderer.invoke('autobot:repoPacksList'),
  repoPackInstall: (id) => ipcRenderer.invoke('autobot:repoPackInstall', id),
  repoPackUninstall: (id) => ipcRenderer.invoke('autobot:repoPackUninstall', id),
  projectsList: () => ipcRenderer.invoke('projects:list'),
  projectsAddFolder: (dir, opts) => ipcRenderer.invoke('projects:addFolder', dir, opts),
  projectsClone: (url, parent, name) => ipcRenderer.invoke('projects:clone', url, parent, name),
  projectsCreate: (name, parent) => ipcRenderer.invoke('projects:create', name, parent),
  projectsSetHidden: (id, hidden) => ipcRenderer.invoke('projects:setHidden', id, hidden),
  projectsRename: (id, name) => ipcRenderer.invoke('projects:rename', id, name),
  projectsSetGroup: (id, group) => ipcRenderer.invoke('projects:setGroup', id, group),
  projectsSetSettings: (id, settings) => ipcRenderer.invoke('projects:setSettings', id, settings),
  projectsReorder: (ids) => ipcRenderer.invoke('projects:reorder', ids),
  projectsRemove: (id) => ipcRenderer.invoke('projects:remove', id),
  projectsExisting: (paths) => ipcRenderer.invoke('projects:existing', paths),
  projectsWorkspaceSources: (id) => ipcRenderer.invoke('projects:workspaceSources', id),
  projectsNewWorkspace: (id, opts) => ipcRenderer.invoke('projects:newWorkspace', id, opts),
  teammatesList: () => ipcRenderer.invoke('teammates:list'),
  teammatesCreate: (input) => ipcRenderer.invoke('teammates:create', input),
  teammatesUpdate: (id, fields) => ipcRenderer.invoke('teammates:update', id, fields),
  teammatesSetPaused: (id, paused) => ipcRenderer.invoke('teammates:setPaused', id, !!paused),
  teammatesRemember: (id, line) => ipcRenderer.invoke('teammates:remember', id, line),
  teammatesRemove: (id) => ipcRenderer.invoke('teammates:remove', id),
  teammatesItems: (id, opts) => ipcRenderer.invoke('teammates:items', id, opts || {}),
  teammatesActivity: (id, opts) => ipcRenderer.invoke('teammates:activity', id, opts || {}),
  teammatesItemAdd: (id, fields) => ipcRenderer.invoke('teammates:itemAdd', id, fields || {}),
  teammatesItemMove: (id, n, status, reason) => ipcRenderer.invoke('teammates:itemMove', id, n, status, reason || ''),
  teammatesItemComment: (id, n, text) => ipcRenderer.invoke('teammates:itemComment', id, n, text),
  teammatesAnswer: (id, n, text) => ipcRenderer.invoke('teammates:answer', id, n, text),
  teammatesWorked: (id, ms, convId) => ipcRenderer.invoke('teammates:worked', id, ms, convId || ''),
  teammatesWorkerDone: (id, n, info) => ipcRenderer.invoke('teammates:workerDone', id, n, info || {}),
  teammatesTakeInbox: (id) => ipcRenderer.invoke('teammates:takeInbox', id),
  teammatesTurnDone: (id, info) => ipcRenderer.invoke('teammates:turnDone', id, info || {}),
  marketplaces: () => ipcRenderer.invoke('autobot:marketplaces'),
  marketplaceAdd: (spec) => ipcRenderer.invoke('autobot:marketplaceAdd', spec),
  marketplaceRefresh: (id) => ipcRenderer.invoke('autobot:marketplaceRefresh', id),
  marketplaceRemove: (id) => ipcRenderer.invoke('autobot:marketplaceRemove', id),
  marketplacePlugins: (id, opts) => ipcRenderer.invoke('autobot:marketplacePlugins', id, opts),
  marketplaceInstall: (id, name, opts) => ipcRenderer.invoke('autobot:marketplaceInstall', id, name, opts && opts.confirmOverwrite === true ? { confirmOverwrite: true } : undefined),
  marketplaceCheckUpdates: (id) => ipcRenderer.invoke('autobot:marketplaceCheckUpdates', id),
  marketplaceUpdate: (id, name) => ipcRenderer.invoke('autobot:marketplaceUpdate', id, name),
  reviewsSummary: (kind, keys) => ipcRenderer.invoke('reviews:summary', kind, keys),
  reviewsList: (kind, key, page) => ipcRenderer.invoke('reviews:list', kind, key, page),
  reviewsSave: (kind, key, rating, body) => ipcRenderer.invoke('reviews:save', kind, key, rating, body),
  reviewsRemove: (kind, key) => ipcRenderer.invoke('reviews:remove', kind, key),
  // Settings sync between machines (electron/settings-sync.js): end-to-end encrypted, opt-in.
  settingsSyncStatus: () => ipcRenderer.invoke('settingsSync:status'),
  settingsSyncEnable: (opts) => ipcRenderer.invoke('settingsSync:enable', opts || {}),
  settingsSyncDisable: () => ipcRenderer.invoke('settingsSync:disable'),
  settingsSyncNow: () => ipcRenderer.invoke('settingsSync:syncNow'),
  settingsSyncChangePassphrase: (opts) => ipcRenderer.invoke('settingsSync:changePassphrase', opts || {}),
  settingsSyncUpdatePassphrase: (opts) => ipcRenderer.invoke('settingsSync:updatePassphrase', opts || {}),
  onSettingsSyncProblem: (cb) => {
    const h = (e, info) => cb(info || {});
    ipcRenderer.on('autobot:settingsSyncProblem', h);
    return () => ipcRenderer.removeListener('autobot:settingsSyncProblem', h);
  },
  settingsSyncSetAuto: (on) => ipcRenderer.invoke('settingsSync:setAuto', on !== false),
  settingsSyncWipeRemote: () => ipcRenderer.invoke('settingsSync:wipeRemote'),
  settingsSyncAcceptPending: (id) => ipcRenderer.invoke('settingsSync:acceptPending', { id: String(id || '') }),
  settingsSyncDismissPending: (id) => ipcRenderer.invoke('settingsSync:dismissPending', { id: String(id || '') }),
  onSettingsSynced: (cb) => {
    const h = (e, info) => cb(info || {});
    ipcRenderer.on('autobot:settingsSynced', h);
    return () => ipcRenderer.removeListener('autobot:settingsSynced', h);
  },
  repoPackSetOptional: (id, patch) => ipcRenderer.invoke('autobot:repoPackSetOptional', id, patch),
  orcaPlugins: () => ipcRenderer.invoke('orca:list'),
  orcaInstallRepo: (spec, subdir, opts) => ipcRenderer.invoke('orca:installRepo', spec, subdir, opts && opts.confirmOverwrite === true ? { confirmOverwrite: true } : undefined),
  orcaRemove: (key) => ipcRenderer.invoke('orca:remove', key),
  orcaAppearance: () => ipcRenderer.invoke('orca:appearance'),
  repoPackAddWorkflow: (payload) => ipcRenderer.invoke('autobot:repoPackAddWorkflow', payload),
  checkPluginAndDepUpdates: (opts) => ipcRenderer.invoke('autobot:checkPluginAndDepUpdates', opts),
  updateCheck: (opts) => ipcRenderer.invoke('autobot:updateCheck', opts),
  updateDownload: (opts) => ipcRenderer.invoke('autobot:updateDownload', opts),
  updateApply: (stagedPath, opts) => ipcRenderer.invoke('autobot:updateApply', stagedPath, opts),
  paradevStatus: (opts) => ipcRenderer.invoke('autobot:paradevStatus', opts),
  paradevSaveConfig: (payload) => ipcRenderer.invoke('autobot:paradevSaveConfig', payload),
  // Linear "assign to Akron" (electron/ipc/ipc-linear.js); secrets come back masked.
  linearGetConfig: () => ipcRenderer.invoke('linear:getConfig'),
  linearSaveConfig: (patch) => ipcRenderer.invoke('linear:saveConfig', patch),
  linearTest: (payload) => ipcRenderer.invoke('linear:test', payload || {}),
  linearStatus: () => ipcRenderer.invoke('linear:status'),
  linearPollNow: () => ipcRenderer.invoke('linear:pollNow'),
  // BugBot through akroncode.dev's relay (electron/ipc/ipc-bugbot.js).
  bugbotStatus: () => ipcRenderer.invoke('bugbot:status'),
  bugbotServerStatus: () => ipcRenderer.invoke('bugbot:serverStatus'),
  bugbotSetup: () => ipcRenderer.invoke('bugbot:setup'),
  bugbotRemove: () => ipcRenderer.invoke('bugbot:remove'),
  bugbotRevealSecret: () => ipcRenderer.invoke('bugbot:revealSecret'),
  bugbotSetRepos: (list) => ipcRenderer.invoke('bugbot:setRepos', list),
  bugbotSetEnabled: (on) => ipcRenderer.invoke('bugbot:setEnabled', on),
  // Notepads (electron/ipc/ipc-notepads.js): per project and global markdown notes, @notepad:<name>.
  notepadsList: (cwd, query) => ipcRenderer.invoke('notepads:list', cwd || '', query || ''),
  notepadsRead: (o) => ipcRenderer.invoke('notepads:read', o),
  notepadsCreate: (o) => ipcRenderer.invoke('notepads:create', o),
  notepadsSave: (o) => ipcRenderer.invoke('notepads:save', o),
  notepadsRename: (o) => ipcRenderer.invoke('notepads:rename', o),
  notepadsRemove: (o) => ipcRenderer.invoke('notepads:remove', o),
  paradevTranscribe: (payload) => ipcRenderer.invoke('autobot:paradevTranscribe', payload),
  paradevWorkspaces: (payload) => ipcRenderer.invoke('autobot:paradevWorkspaces', payload),
  paradevTasks: (payload) => ipcRenderer.invoke('autobot:paradevTasks', payload),
  paradevAddMcp: () => ipcRenderer.invoke('autobot:paradevAddMcp'),
  tokenBudget: (payload) => ipcRenderer.invoke('autobot:tokenBudget', payload),
  setPreventSleep: (enabled) => ipcRenderer.invoke('autobot:setPreventSleep', enabled),
  browserRulesCheck: (payload) => ipcRenderer.invoke('autobot:browserRulesCheck', payload),
  generateDiagnostics: (payload) => ipcRenderer.invoke('autobot:generateDiagnostics', payload),
  // Akron Doctor (auto-heal) and Reset settings
  doctorList: () => ipcRenderer.invoke('autobot:doctorList'),
  doctorStatus: () => ipcRenderer.invoke('autobot:doctorStatus'),
  doctorRun: (opts) => ipcRenderer.invoke('autobot:doctorRun', opts),
  doctorOnError: (text) => ipcRenderer.invoke('autobot:doctorOnError', text),
  settingsDefaults: () => ipcRenderer.invoke('autobot:settingsDefaults'),
  settingsBackupList: () => ipcRenderer.invoke('autobot:settingsBackupList'),
  settingsBackupCreate: (payload) => ipcRenderer.invoke('autobot:settingsBackupCreate', payload),
  settingsBackupRestore: (payload) => ipcRenderer.invoke('autobot:settingsBackupRestore', payload),
  settingsResetFeatures: (payload) => ipcRenderer.invoke('autobot:settingsResetFeatures', payload),
  debugLogGet: (limit) => ipcRenderer.invoke('autobot:debugLogGet', limit),
  debugLogSetConfig: (patch) => ipcRenderer.invoke('autobot:debugLogSetConfig', patch),
  debugLogClear: () => ipcRenderer.invoke('autobot:debugLogClear'),
  debugLogSendReport: (payload) => ipcRenderer.invoke('autobot:debugLogSendReport', payload),
  migrationScan: (payload) => ipcRenderer.invoke('autobot:migrationScan', payload),
  migrationApply: (payload) => ipcRenderer.invoke('autobot:migrationApply', payload),
  orchPaidProvidersGet: () => ipcRenderer.invoke('autobot:orchPaidProvidersGet'),
  orchPaidProviderSave: (payload) => ipcRenderer.invoke('autobot:orchPaidProviderSave', payload),
  orchPaidProviderDelete: (payload) => ipcRenderer.invoke('autobot:orchPaidProviderDelete', payload),
  orchPaidProviderFetchModels: (payload) => ipcRenderer.invoke('autobot:orchPaidProviderFetchModels', payload),
  orchAutoDetectModels: (payload) => ipcRenderer.invoke('autobot:orchAutoDetectModels', payload),
  onEnvChanged: (cb) => {
    const h = (e, state) => cb(state);
    ipcRenderer.on('autobot:envChanged', h);
    return () => ipcRenderer.removeListener('autobot:envChanged', h);
  },
  // Custom keybindings (electron/keybindings.js, src/ide/keybindings.js) and Terminal Cmd-K.
  keybindingsGet: () => ipcRenderer.invoke('keybindings:get'),
  keybindingsSet: (bindings) => ipcRenderer.invoke('keybindings:set', bindings || {}),
  keybindingsReadVsCode: (opts) => ipcRenderer.invoke('keybindings:readVsCode', opts || {}),
  onKeybindingsChanged: (cb) => {
    const h = (e, info) => cb(info || {});
    ipcRenderer.on('autobot:keybindingsChanged', h);
    return () => ipcRenderer.removeListener('autobot:keybindingsChanged', h);
  },
  ideTerminalSuggest: (payload) => ipcRenderer.invoke('ide:terminalSuggest', payload || {}),
  ideTerminalSuggestCancel: (id) => ipcRenderer.invoke('ide:terminalSuggestCancel', id),
  // Security & Audit drawer (electron/audit-stream.js): batches of records.
  auditStream: {
    list: (opts) => ipcRenderer.invoke('autobot:auditStreamList', opts),
    exportJson: (opts) => ipcRenderer.invoke('autobot:auditStreamExport', opts),
    clear: () => ipcRenderer.invoke('autobot:auditStreamClear'),
    onEvents: (cb) => {
      const h = (e, batch) => cb(batch);
      ipcRenderer.on('autobot:auditStream', h);
      return () => ipcRenderer.removeListener('autobot:auditStream', h);
    },
  },
  // Swarm Team & Routing board (electron/swarm-routing.js).
  swarmRouting: {
    state: () => ipcRenderer.invoke('autobot:swarmRoutingState'),
    setOverride: (key, model) => ipcRenderer.invoke('autobot:swarmRoutingSetOverride', { key, model }),
    // Stop / Resume one worker, resume a stopped swarm, list or forget saved runs (swarm-control.js).
    control: (action, payload) => ipcRenderer.invoke('autobot:swarmControl', { ...(payload || {}), action }),
    onUpdate: (cb) => {
      const h = (e, batch) => cb(batch);
      ipcRenderer.on('autobot:swarmRouting', h);
      return () => ipcRenderer.removeListener('autobot:swarmRouting', h);
    },
  },
});

// A one-line notice from the main process (item 46s: the startup system check) reaches the page
// the same way the plan-lock notices do, so it shows in the app's normal notice toast.
// Kept until the app collects them (takeMainNotices): the sign-in screen comes before the app, and
// a notice posted while it shows had no listener and was lost (46s hand round, 5 Dec 20:13).
ipcRenderer.on('akron:notice', (_e, text) => {
  if (typeof text !== 'string' || !text.trim()) return;
  const t = text.slice(0, 600);
  mainNotices.push(t);
  if (mainNotices.length > 5) mainNotices.shift();
  try { window.postMessage({ type: 'akron:notice', text: t, fromMain: true }, '*'); } catch (_) {}
});

// Window modes (electron/window-modes.js): the compact Computer Use panel and
// split view restyle the page through classes on <html>.
ipcRenderer.on('autobot:windowMode', (_e, mode) => {
  const el = document.documentElement;
  if (!el || !mode) return;
  if ('compact' in mode) el.classList.toggle('akron-compact', !!mode.compact);
  if (mode.paneWindow) {
    el.classList.add('akron-pane-window');
    el.dataset.paneWindow = String(mode.paneWindow);
    try { window.dispatchEvent(new Event('akron:pane-window')); } catch (_) {}
  }
  if ('split' in mode) {
    el.classList.toggle('akron-split-left', mode.split === 'left');
    el.classList.toggle('akron-split-right', mode.split === 'right');
  }
});
