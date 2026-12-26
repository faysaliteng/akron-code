'use strict';

// Item 46f: a "finished" push alert per run.
//
// Who decides: the default lives with the push channels (push-channels.json →
// events.finishMode: 'off' | 'long' | 'every'; 'long' — 30 s or more — is what
// Akron always did). A chat can ask for an alert on every run with the bell in the
// composer; that choice is remembered per chat in finish-alerts.json. An
// automation asks with its own "finished alert" option (task.pushAlert).
//
// What is sent: which chat (its title), whether it succeeded or failed, how long it
// took, and one short line (the first line of the reply, or of the error). Never
// the prompt, file contents, paths or tool arguments.

const fs = require('fs');
const os = require('os');
const path = require('path');

const LONG_RUN_MS = 30000;
const MODES = ['off', 'long', 'every'];
const MAX_CHATS = 2000;
const TITLE_MAX = 60;
const SUMMARY_MAX = 110;

function home() { return process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'); }
function chatStorePath() { return path.join(home(), 'finish-alerts.json'); }
function pushStorePath() { return path.join(home(), 'push-channels.json'); }

// The default for runs nobody asked about. A config from before 46f has only
// events.longRuns; false there meant "no long-run alert", so it reads as 'off'.
function finishModeOf(cfg) {
  const ev = (cfg && cfg.events) || {};
  if (MODES.includes(ev.finishMode)) return ev.finishMode;
  return ev.longRuns === false ? 'off' : 'long';
}

function pushReady(cfg) {
  if (!cfg || !cfg.enabled) return false;
  return Boolean((cfg.ntfy && cfg.ntfy.enabled && cfg.ntfy.topicUrl)
    || (cfg.telegram && cfg.telegram.enabled && cfg.telegram.botToken && cfg.telegram.chatId)
    || (cfg.webhook && cfg.webhook.enabled && cfg.webhook.url));
}

function readChats(storePath = chatStorePath()) {
  try {
    const p = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    if (p && p.chats && typeof p.chats === 'object') return p.chats;
  } catch (_) {}
  return {};
}

function getChatAlert(convId, { storePath = chatStorePath() } = {}) {
  if (!convId) return false;
  const rec = readChats(storePath)[String(convId)];
  return Boolean(rec && rec.on);
}

function setChatAlert(convId, on, { storePath = chatStorePath(), nowMs = Date.now() } = {}) {
  const id = String(convId || '').trim();
  if (!id || id.length > 200) return { ok: false, error: 'No chat to remember this for.' };
  const chats = readChats(storePath);
  if (on) chats[id] = { on: true, at: nowMs };
  else delete chats[id];
  const ids = Object.keys(chats);
  if (ids.length > MAX_CHATS) {
    ids.sort((a, b) => (chats[a].at || 0) - (chats[b].at || 0));
    for (const old of ids.slice(0, ids.length - MAX_CHATS)) delete chats[old];
  }
  fs.mkdirSync(path.dirname(storePath), { recursive: true, mode: 0o700 });
  const tmp = `${storePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify({ chats }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, storePath);
  return { ok: true, on: Boolean(on) };
}

function shouldAlert({ mode = 'long', elapsedMs = 0, asked = false, cancelled = false } = {}) {
  if (cancelled) return false; // the user pressed Stop; they already know
  if (asked) return true;
  if (mode === 'every') return true;
  if (mode === 'long') return Number(elapsedMs) >= LONG_RUN_MS;
  return false;
}

function fmtDuration(ms) {
  const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

function clip(text, max) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

// The folder part of an absolute path (/…/, ~/…/, C:\…\) that starts a word; the file or last folder name stays.
const ABS_PATH_DIRS = /(^|[\s("'`<[])(?:~|[A-Za-z]:)?[\\/](?:[^\s\\/]+[\\/])+(?=[^\s\\/"'`)\]>])/g;

// Hunt 58: a failed run's error went to ntfy / Telegram / a webhook (possibly public) with only URLs and
// paths stripped; provider errors quote the key ("Incorrect API key provided: sk-…") or a bearer token.
// Known token shapes go through the audit stream's redactor, then anything key-like that is left:
// a prefixed key even when masked (`sk-proj-****abcd`), and any long hex / base64 run.
const KEYLIKE = [
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|ghr|github_pat|xox[a-z]|glpat|hf)[-_][^\s"'`,;)]{6,}/g,
  /\b(?:Bearer|Basic)\s+[^\s"'`,;)]{8,}/gi,
];
// A long run of key characters that mixes letters and digits (hex, base64, a raw token); plain long words stay.
const LONG_RUN = /[A-Za-z0-9+/_=-]{32,}/g;
function redactKeys(text) {
  let t = String(text || '');
  try { t = require('./audit-stream').redactSecrets(t).text; } catch (_) {}
  t = t.replace(/\[REDACTED:[a-z_]+\]/g, '[redacted]');
  for (const re of KEYLIKE) t = t.replace(re, '[redacted]');
  return t.replace(LONG_RUN, (m) => (/[0-9]/.test(m) && /[A-Za-z]/.test(m) ? '[redacted]' : m));
}

// First meaningful line of a reply or error, without markdown marks, code, links, folder paths or keys.
function firstLine(text) {
  const src = String(text || '').replace(/```[\s\S]*?(```|$)/g, '\n');
  for (const raw of src.split(/\r?\n/)) {
    const line0 = raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      // A full path names the user's folders (and their account name) on a push service that may
      // be public; keep only the last part: "/Users/me/proj/src/app.js" → "app.js".
      .replace(ABS_PATH_DIRS, '$1');
    // Keys go before the markdown marks are dropped (`sk_live_…` loses its underscores after that).
    const safe = redactKeys(line0)
      .replace(/^[\s>#*\-+|]+/, '')
      .replace(/[*_`~]/g, '')
      .trim();
    const line = safe;
    if (line && /[\p{L}\p{N}]/u.test(line)) return clip(line, SUMMARY_MAX);
  }
  return '';
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p && (p.type === 'text' || p.type === 'output_text') ? p.text : '')).filter(Boolean).join('\n');
  return '';
}

function lastReplyText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.role === 'assistant') {
      const t = textOf(m.content);
      if (t.trim()) return t;
    }
  }
  return '';
}

function buildFinishAlert({ title = '', ok = true, elapsedMs = 0, summary = '', source = 'chat' } = {}) {
  const name = clip(title, TITLE_MAX) || (source === 'automation' ? 'Automation' : 'Untitled chat');
  const took = fmtDuration(elapsedMs);
  const what = source === 'automation' ? 'Automation' : 'Chat';
  const line = firstLine(summary);
  return {
    kind: ok ? 'finished' : 'failed',
    title: `Akron Code · ${ok ? 'Finished' : 'Failed'}`,
    body: `${what} “${name}” ${ok ? `finished in ${took}` : `failed after ${took}`}.${line ? `\n${line}` : ''}`,
  };
}

function loadPush(deps) {
  return (deps && deps.push) || require('./push-channels');
}

// Called once when a chat turn ends (main.js, autobot:run). Never throws.
async function afterChatRun({ convId, title, elapsedMs, outcome, cancelled = false, deps = {} } = {}) {
  try {
    if (require('./swoopdive-abilities').now().chat(convId).quiet) return { ok: false, skipped: 'in_a_call' }; // no sound into a call that SwoopDive has just started
    const push = loadPush(deps);
    const cfg = push.loadConfig(deps.pushStorePath || pushStorePath());
    const asked = getChatAlert(convId, { storePath: deps.chatStorePath || chatStorePath() });
    if (!outcome || !shouldAlert({ mode: finishModeOf(cfg), elapsedMs, asked, cancelled })) return { ok: false, skipped: 'not_wanted' };
    const ok = outcome.ok !== false;
    const alert = buildFinishAlert({ title: title || convId, ok, elapsedMs, summary: ok ? lastReplyText(outcome.messages) : outcome.error });
    return await push.sendPushAlert({ ...alert, ...(deps.send || {}) });
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Called once when an automation run ends (ipc-runtimes). Its own option asks for
// every run; otherwise only an "every run" default sends one, as before 46f.
async function afterAutomationRun({ task, ok, elapsedMs, output = '', error = '', quiet = false, deps = {} } = {}) {
  try {
    const push = loadPush(deps);
    const cfg = push.loadConfig(deps.pushStorePath || pushStorePath());
    const asked = Boolean(task && task.pushAlert);
    const mode = finishModeOf(cfg) === 'every' ? 'every' : 'off';
    if (!shouldAlert({ mode, elapsedMs, asked })) return { ok: false, skipped: 'not_wanted' };
    if (quiet && ok) return { ok: false, skipped: 'quiet_hours' };
    const alert = buildFinishAlert({ title: (task && task.name) || '', ok, elapsedMs, summary: ok ? output : error, source: 'automation' });
    return await push.sendPushAlert({ ...alert, ...(deps.send || {}) });
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

function registerIpc(ipcMain) {
  const state = (convId) => {
    let cfg = null;
    try { cfg = require('./push-channels').loadConfig(); } catch (_) {}
    return { on: getChatAlert(convId), mode: finishModeOf(cfg), pushReady: pushReady(cfg) };
  };
  ipcMain.handle('autobot:finishAlertGet', (e, convId) => { try { return { ok: true, ...state(convId) }; } catch (err) { return { ok: false, error: String(err && err.message) }; } });
  ipcMain.handle('autobot:finishAlertSet', (e, convId, on) => {
    try { const r = setChatAlert(convId, Boolean(on)); return r.ok ? { ...r, ...state(convId) } : r; } catch (err) { return { ok: false, error: String(err && err.message) }; }
  });
}

module.exports = {
  LONG_RUN_MS,
  MODES,
  finishModeOf,
  pushReady,
  getChatAlert,
  setChatAlert,
  shouldAlert,
  fmtDuration,
  firstLine,
  lastReplyText,
  buildFinishAlert,
  afterChatRun,
  afterAutomationRun,
  registerIpc,
};
