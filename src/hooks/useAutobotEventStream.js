import { useEffect, useRef } from 'react';
import { appText } from '../utils/ownWords.js';
import { looksLikeEnvError } from '../utils/doctorReport.js';
import { persistArchive } from '../utils/chatArchive.js';
import { summarizeChangedFiles } from '../components/LiveProgress.jsx';
import { reduceProgress, feedLine, pushFeed } from '../utils/liveStatus.js';
import { uid, cleanErr, sendDesktopNotification, usedTokens, recordConvUsage, buildLocalCompactDigest } from '../utils/appHelpers.jsx';
import { recordRescue, clearIfRan } from '../utils/modelRescue.js';
import { feedAgentTerminal, feedAgentStatus, toolArgText } from '../utils/agentTerminals.js';
import { noticeOpts } from '../utils/settingsFocus.js';
import { parseDeepLink } from '../utils/deepLink.js';
import { appendThinking, pendingTextAdd, pendingTextDrain } from '../utils/imageAttach.js';
import { keepLocalChat } from '../utils/r2-guards.js';
import { swoopdiveState } from '../utils/swoopdiveChat.js';

/**
 * Which pending permission/question cards a finished run takes with it. An item goes only when it
 * belongs to that run: the same runId, or (when either side has no runId) the same chat. A card of
 * another chat's run, or one with no owner at all, stays. Pure; exported for tests.
 */
export function dropRunItems(queue, evt, targetConv) {
  const list = Array.isArray(queue) ? queue : [];
  const runId = evt && evt.runId;
  return list.filter((p) => {
    if (!p) return false;
    if (runId && p.runId) return p.runId !== runId;
    return !(targetConv && p.convId && p.convId === targetConv);
  });
}

/** The text of a thinking event, '' when it carries none (never the word "undefined"). */
// Hunt 53 item 8: a provider that reuses call ids (call_0, call_0, ...) used to overwrite the first
// card, and its result closed the wrong one. A card keeps the provider's id in callId when its own
// key had to be disambiguated; events are routed by the provider id to the newest open card.
export function toolCallId(t) { return t ? (t.callId || t.id) : undefined; }

/** The card a provider's call id refers to now: its newest open card, else its newest card, else null. Pure. */
export function toolRowFor(tools, id) {
  const list = Array.isArray(tools) ? tools : [];
  if (!id) return null;
  for (let i = list.length - 1; i >= 0; i--) if (toolCallId(list[i]) === id && list[i].status === 'running') return list[i];
  for (let i = list.length - 1; i >= 0; i--) if (toolCallId(list[i]) === id) return list[i];
  return null;
}

/** The key a new `tool` event gets: the id itself, or `${id}#n` when a card already holds it. Pure. */
export function toolCardKey(tools, id) {
  const list = Array.isArray(tools) ? tools : [];
  const n = list.filter((t) => toolCallId(t) === id).length;
  return n ? `${id}#${n + 1}` : id;
}

/** `tool` reducer over one live state (pure; exported for tests). */
export function addToolCard(base, evt, fallbackId, now = Date.now()) {
  const existing = evt.id ? toolRowFor(base.tools, evt.id) : null;
  // CLI providers announce a call twice: when it starts (no args yet) and again with the full
  // arguments. Same id, card still open -> same row. A closed card with that id is an earlier call.
  if (existing && existing.status === 'running') {
    const hasArgs = evt.args && typeof evt.args === 'object' && Object.keys(evt.args).length > 0;
    if (!hasArgs) return base;
    return { ...base, tools: base.tools.map((t) => (t === existing ? { ...t, args: evt.args } : t)) };
  }
  const tid = evt.id ? toolCardKey(base.tools, evt.id) : fallbackId;
  const segments = (base.segments || []).slice();
  const last = segments[segments.length - 1];
  if (last && last.type === 'tools') segments[segments.length - 1] = { type: 'tools', ids: [...last.ids, tid] };
  else segments.push({ type: 'tools', ids: [tid] });
  const st = base.streamingTool;
  const seededBytes = (st && (st.id === evt.id || st.id === tid || st.name === evt.name)) ? st.bytes : 0;
  const seededLines = (st && (st.id === evt.id || st.id === tid || st.name === evt.name)) ? st.lines : 0;
  return {
    ...base,
    streamingTool: null,
    wait: null,
    tools: [...(base.tools || []), {
      id: tid, name: evt.name, args: evt.args, result: null, status: 'running', startedAt: now, liveBytes: seededBytes, liveLines: seededLines,
      ...(evt.id && tid !== evt.id ? { callId: evt.id } : null),
      ...(evt.parentToolUseId ? { parentId: String(evt.parentToolUseId) } : null), // item 89: a helper's own call keeps its Agent call's id
    }],
    segments,
  };
}

/** A sub-agent's activity rows with this result closed: that call's row; without an id, the oldest open one of that name (hunt 61; as liveStatus.js reduceProgress). */
export function closeToolRow(rows, evt) {
  const log = (rows || []).slice();
  let at = evt.id ? log.findIndex((e) => e.id === evt.id) : -1;
  if (at < 0) at = log.findIndex((e) => !e.done && e.name === evt.name && !(evt.id && e.id));
  if (at >= 0) log[at] = { ...log[at], done: true, isError: !!evt.isError };
  return log;
}

/** `toolResult` reducer over the tool list: closes the newest open card for the id (pure; exported for tests). */
export function closeToolCard(tools, evt) {
  const list = Array.isArray(tools) ? tools : [];
  const row = toolRowFor(list, evt.id);
  if (!row) return list;
  return list.map((t) => (t === row
    ? { ...t, result: evt.result, status: evt.isError ? 'error' : 'done', ...(evt.agent ? { agent: evt.agent } : null), ...(evt.lines ? { lines: evt.lines } : null), ...(evt.patch ? { patch: evt.patch } : null) }
    : t));
}

export function thinkingText(evt) {
  return String((evt && evt.text) || '');
}

export function useAutobotEventStream({
  runsByConvRef, resolveConvForEvent, isEventForLiveRun, updateSessionRun, commitSessionLive,
  activeIdRef, settingsRef,
  setPermError, setPermissionQueue, setLastUsage,
  setError, setModelMenuOpen, setQuestionQueue,
  setShowSettings, setPanel, setActiveId, setConvs, setCuConsent,
  setPermissions, setPlanMode, setArtifactsExplicit, setNotice, setFeatures, setOrchestrator,
  openPreview, setCwd, setGoal, setCompliance, selectConv, newChat, inputRef,
  onTurnEnd = null, // plan item 27: a chat's goal decides whether to continue (src/utils/goals.js)
}) {
  const turnEndRef = useRef(onTurnEnd);
  turnEndRef.current = onTurnEnd;
  // The subscription below is set up once; these refs keep it calling the latest callbacks, not the
  // first render's (a stale commitSessionLive held the first chat's id, so scroll state never reset).
  const cbRef = useRef({});
  cbRef.current = { commitSessionLive, selectConv, newChat, openPreview, setCwd };
  const reportTurnEnd = (info) => { try { if (typeof turnEndRef.current === 'function') turnEndRef.current(info); } catch (_) {} };
  useEffect(() => {
    // Streamed text is applied to the chat once per frame, not once per token (perf budgets, 11 Dec
    // 2026): each update re-rendered the app, so 500 tokens were 500 renders where the screen shows
    // about 60 a second. Any other event first applies the text waiting, so the order never changes.
    const pendingText = new Map(); // run key -> text not yet in the chat
    let flushTimers = null;
    const flushText = () => {
      if (flushTimers) { try { cancelAnimationFrame(flushTimers.raf); } catch (_) {} clearTimeout(flushTimers.t); flushTimers = null; }
      if (!pendingText.size) return;
      const items = pendingTextDrain(pendingText, (rid) => { try { return !!isEventForLiveRun({ runId: rid, type: 'delta' }); } catch (_) { return true; } });
      for (const { chatKey: key, text } of items) {
        updateSessionRun(key, (r) => {
          const base = r.live || { content: '', tools: [], segments: [] };
          const segments = (base.segments || []).slice();
          const last = segments[segments.length - 1];
          if (last && last.type === 'text') segments[segments.length - 1] = { type: 'text', text: last.text + text };
          else segments.push({ type: 'text', text });
          return { ...r, thinking: '', live: { ...base, content: base.content + text, segments, streamingTool: null, wait: null } };
        });
      }
    };
    const queueText = (key, text, runId) => {
      pendingTextAdd(pendingText, key, runId, text);
      if (flushTimers) return;
      // The frame, or 50 ms when no frame comes (a hidden window draws none).
      let raf = 0; try { raf = requestAnimationFrame(flushText); } catch (_) {}
      flushTimers = { raf, t: setTimeout(flushText, 50) };
    };
    const offEvents = window.autobot.onEvent((evt) => {
      if (!evt || typeof evt !== 'object') return;
      // The latest callbacks for this event (these names shadow the first render's copies above).
      const { commitSessionLive, selectConv, newChat, openPreview, setCwd } = cbRef.current;
      if (evt.type !== 'delta' && pendingText.size) flushText();
      if (evt.runId && !isEventForLiveRun(evt)
        && /^(delta|thinking|tool|toolStream|toolResult|done|complete|cancelled|error|notice|limit|retry|usage|subagent|swarm|paused)$/.test(evt.type)) {
        return;
      }

      const resolvedConv = resolveConvForEvent(evt);
      // Never fall back to activeIdRef.current for run-scoped events — otherwise clicking
      // "+ New chat" (activeId=null) or switching to Tab B routes stray events onto the wrong tab.
      const targetConv = resolvedConv || (!evt.runId ? (activeIdRef.current || null) : null);
      const runSnap = targetConv ? (runsByConvRef.current[targetConv] || null) : null;
      const runRefKey = targetConv || evt.runId || null;
      // Item 81: the same events draw each agent's live terminal (src/utils/agentTerminals.js).
      if (targetConv) {
        try { if (evt.type === 'subagent') feedAgentStatus(targetConv, evt); else feedAgentTerminal(targetConv, evt); } catch (_) {}
      }

      const patchLive = (fn) => {
        if (!runRefKey) return;
        updateSessionRun(runRefKey, (r) => {
          const prevLive = r.live || { content: '', tools: [], segments: [] };
          const nextLive = typeof fn === 'function' ? fn(prevLive) : fn;
          return { ...r, live: nextLive };
        });
      };

      const subTag = evt.subagent != null ? String(evt.subagent) : (evt.agentId != null ? String(evt.agentId) : '');
      // The team run's activity feed: one plain line per thing that happened.
      const feedText = feedLine(evt, subTag);
      if (feedText && runRefKey) setTimeout(() => updateSessionRun(runRefKey, (r) => (r.swarmInfo ? { ...r, swarmInfo: pushFeed(r.swarmInfo, feedText) } : r)), 0);
      if (subTag && evt.type === 'checkpoint') {
        const cp = { id: evt.id || 'turn', path: evt.path || '', existed: !!evt.existed, at: evt.at || Date.now() };
        patchLive((l) => ({ ...l, checkpointId: cp.id, checkpoints: [...(l.checkpoints || []), cp] }));
        return;
      }
      if (subTag && !/^(question|plan|permission|computerUseConsent|permissionMode|planMode|artifact|preview|subagent|swarm|cwd|deeplink|compliance)$/.test(evt.type)) {
        const agentKey = evt.agentId != null ? String(evt.agentId) : '';
        const normHandle = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
        if (runRefKey) {
          updateSessionRun(runRefKey, (r) => ({
            ...r,
            // The Supervisor has no worker row while it plans or reviews: keep its
            // progress on swarmInfo so its card can say what it is doing.
            ...(subTag === 'supervisor' && r.swarmInfo && r.swarmInfo.supervisor && /^(delta|thinking|tool|toolResult)$/.test(evt.type)
              ? { swarmInfo: { ...r.swarmInfo, supervisor: { ...r.swarmInfo.supervisor, progress: reduceProgress(r.swarmInfo.supervisor.progress, evt) } } } : {}),
            subAgents: (r.subAgents || []).map((a) => {
              const hit = a.key === subTag || a.name === subTag || (agentKey && a.key === agentKey) || (a.handle && a.handle === normHandle(subTag));
              if (!hit) return a;
              const p = a.progress || { chars: 0, tools: 0, last: '', log: [] };
              switch (evt.type) {
                case 'delta': {
                  const chars = p.chars + String(evt.text || '').length;
                  return { ...a, progress: { ...p, chars, last: (p.last + String(evt.text || '')).slice(-500) } };
                }
                case 'thinking': return { ...a, progress: { ...p, think: (p.think || 0) + String(evt.text || '').length } };
                case 'tool': {
                  const shortArg = toolArgText(evt.args);
                  const seen = evt.id ? (p.log || []).findIndex((e) => e.id === evt.id) : -1;
                  if (seen >= 0) {
                    // Second announcement of the same call: fill in its argument only.
                    if (!shortArg) return a;
                    const log = (p.log || []).slice();
                    log[seen] = { ...log[seen], arg: shortArg };
                    return { ...a, progress: { ...p, currentTool: { name: evt.name, arg: shortArg }, log } };
                  }
                  const entry = { kind: 'tool', id: evt.id || '', name: evt.name, arg: shortArg, at: Date.now() };
                  const log = [...(p.log || []), entry].slice(-20);
                  return { ...a, progress: { ...p, tools: p.tools + 1, currentTool: { name: evt.name, arg: shortArg }, log } }; // no "using X" placeholder in last: the worker's next words ran on from it ("using run_commandThe files")
                }
                case 'toolResult': {
                  return { ...a, progress: { ...p, log: closeToolRow(p.log, evt) } };
                }
                case 'orchestrator':
                  return {
                    ...a,
                    model: evt.to || a.model,
                    failover: { from: evt.from, to: evt.to, reason: evt.reason, count: ((a.failover && a.failover.count) || 0) + 1 },
                  };
                case 'retry': return { ...a, progress: { ...p, retried: (p.retried || 0) + 1 } };
                case 'notice': return { ...a, progress: { ...p, notice: String(evt.text || '') } };
                case 'error': return { ...a, status: 'error', progress: { ...p, last: String(evt.message || 'error').slice(-400) } };
                default: return a;
              }
            }),
          }));
        }
        return;
      }

      switch (evt.type) {
        case 'retry':
          patchLive((l) => {
            if (!l) return l;
            const segments = (l.segments || []).slice();
            let text = Number(evt.chars) || 0;
            let think = Number(evt.thinkingChars) || 0;
            for (let i = segments.length - 1; i >= 0 && (text > 0 || think > 0); i--) {
              const seg = segments[i];
              if (seg.type === 'text' && text > 0) {
                const drop = Math.min(text, seg.text.length);
                text -= drop;
                segments[i] = { ...seg, text: seg.text.slice(0, seg.text.length - drop) };
              } else if (seg.type === 'thinking' && think > 0) {
                const drop = Math.min(think, seg.text.length);
                think -= drop;
                segments[i] = { ...seg, text: seg.text.slice(0, seg.text.length - drop) };
              }
            }
            const kept = segments.filter((s) => s.type === 'tools' || (s.text && s.text.trim()));
            const content = kept.filter((s) => s.type === 'text').map((s) => s.text).join('');
            return { ...l, content, segments: kept };
          });
          break;
        case 'delta':
          if (runRefKey) queueText(runRefKey, String(evt.text || ''), evt.runId);
          break;
        case 'thinking': {
          const t = thinkingText(evt);
          if (!t) break;
          if (runRefKey) {
            updateSessionRun(runRefKey, (r) => {
              const base = r.live || { content: '', tools: [], segments: [] };
              const segments = (base.segments || []).slice();
              const last = segments[segments.length - 1];
              const GROW = 12000;
              if (last && last.type === 'thinking') {
                const merged = last.text + t;
                segments[segments.length - 1] = { type: 'thinking', text: merged.length > GROW ? merged.slice(-GROW) : merged };
              } else {
                segments.push({ type: 'thinking', text: t });
              }
              return { ...r, thinking: appendThinking(r.thinking, t), live: { ...base, segments, wait: null } };
            });
          }
          break;
        }
        case 'toolStream':
          if (evt.phase === 'quiet') {
            // A quiet command's status line (owner, 7 Dec 2026): "No output for 2m 50s · …/Qwen4 4.2 GB, +31 MB/s · CPU 14%".
            // It only adds the note; the output, bytes and timer stay as they are.
            patchLive((base) => ({
              ...base,
              tools: (base.tools || []).map((t) => (evt.id && toolCallId(t) === evt.id && t.status === 'running' ? { ...t, liveNote: String(evt.note || '') } : t)),
              streamingTool: base.streamingTool && (!evt.id || base.streamingTool.id === evt.id) ? { ...base.streamingTool, note: String(evt.note || '') } : base.streamingTool,
            }));
            break;
          }
          patchLive((base) => {
            const prev = base.streamingTool;
            const startedAt = (prev && prev.name === evt.name && (!evt.id || prev.id === evt.id)) ? prev.startedAt : Date.now();
            const tools = Array.isArray(base.tools) && evt.id
              ? base.tools.map((t) => (toolCallId(t) === evt.id && t.status === 'running'
                ? { ...t, liveBytes: Number(evt.bytes) || 0, liveLines: Number(evt.lines) || 0, livePreview: evt.preview || t.livePreview || '', liveNote: '' }
                : t))
              : (base.tools || []);
            return {
              ...base,
              tools,
              streamingTool: {
                id: evt.id || '',
                name: evt.name || '',
                bytes: Number(evt.bytes) || 0,
                lines: Number(evt.lines) || 0,
                target: evt.target || '',
                preview: evt.preview || '',
                phase: evt.phase || 'args',
                startedAt,
                at: Date.now(),
              },
            };
          });
          break;
        case 'tool': {
          const fallbackId = evt.id ? '' : uid();
          patchLive((base) => addToolCard(base, evt, fallbackId)); // hunt 53 item 8: a reused id after a closed card is a new card
          break;
        }
        case 'paused':
          if (runRefKey) updateSessionRun(runRefKey, (r) => {
            const note = String(evt.steeringNote || '').trim();
            if (!note) return { ...r, paused: !!evt.paused };
            // A message sent while the agent works: show it in the stream at once,
            // so it is clear it was received and will be read at the next step.
            const base = r.live || { content: '', tools: [], segments: [] };
            const quote = `\n\n> **You, while it was working:** ${note.replace(/\n+/g, ' ')}\n\n`;
            return { ...r, paused: !!evt.paused, live: { ...base, content: (base.content || '') + quote, segments: [...(base.segments || []), { type: 'text', text: quote }] } };
          });
          break;
        case 'status': // retry waits and compaction (llm.js, agent-loop.js, Claude Code): the activity line says so
          if (!subTag) patchLive((l) => ({ ...l, wait: evt.text ? { phase: String(evt.phase || ''), text: String(evt.text), at: Date.now(), untilMs: Number(evt.untilMs) || 0 } : null }));
          break;
        case 'statusAsk':
          // A status question sent with plain Enter during work: shown like a note, answered by busyReply next.
          if (runRefKey) updateSessionRun(runRefKey, (r) => {
            const note = String(evt.text || '').trim();
            if (!note) return r;
            const base = r.live || { content: '', tools: [], segments: [] };
            const quote = `\n\n> **You, while it was working:** ${note.replace(/\n+/g, ' ')}\n\n`;
            return { ...r, live: { ...base, content: (base.content || '') + quote, segments: [...(base.segments || []), { type: 'text', text: quote }] } };
          });
          break;
        case 'busyReply':
          // Owner, 7 Dec 2026: "what is the update?" sent during a two-hour download got no answer.
          // Akron answers at once from what it sees of the run (electron/busy-reply.js).
          if (runRefKey) updateSessionRun(runRefKey, (r) => {
            const text = String(evt.text || '').trim();
            if (!text) return r;
            const base = r.live || { content: '', tools: [], segments: [] };
            const line = `> **Akron:** ${text.replace(/\n+/g, ' ')}\n\n`;
            return { ...r, live: { ...base, content: (base.content || '') + line, segments: [...(base.segments || []), { type: 'text', text: line }] } };
          });
          break;
        case 'toolResult':
          // Item 89: an Agent call's result brings its helper's type, tokens, time and call count.
          // Item 96: Claude Code's own patch counts (a Write over an existing file reads as its real change).
          // Hunt 53 item 8: the result goes to the newest open card for its id (closeToolCard).
          patchLive((l) => ({ ...l, tools: closeToolCard(l.tools, evt) }));
          break;
        case 'subagent_model': // item 89: the model a Claude Code helper really runs on, on its Agent call
          if (evt.id && evt.model) patchLive((l) => { const row = l ? toolRowFor(l.tools, evt.id) : null; return row ? { ...l, tools: l.tools.map((t) => (t === row ? { ...t, subModel: String(evt.model) } : t)) } : l; });
          break;
        case 'done':
        case 'complete': {
          setPermError('');
          setPermissionQueue((q) => dropRunItems(q, evt, targetConv));
          setQuestionQueue((q) => dropRunItems(q, evt, targetConv));
          if (evt && evt.usage) {
            setLastUsage((prev) => {
              const incomingCtx = usedTokens(evt.usage);
              const prevCtx = (prev && (!prev.convId || prev.convId === targetConv)) ? usedTokens(prev) : 0;
              const next = {
                ...(incomingCtx <= 0 && prevCtx > 0 ? prev : {}),
                ...evt.usage,
                ...(incomingCtx <= 0 && prevCtx > 0 ? { context_tokens: prevCtx, prompt_tokens: Math.max(Number(evt.usage.prompt_tokens) || 0, Number(prev.prompt_tokens) || 0) } : {}),
                model: evt.usage.model || evt.model || (prev && prev.model) || null,
                convId: targetConv,
                at: Date.now(),
              };
              recordConvUsage(targetConv, next);
              return next;
            });
          }
          const snapTools = (runSnap && runSnap.live && runSnap.live.tools) || [];
          const snapCps = (runSnap && runSnap.live && runSnap.live.checkpoints) || [];
          const elapsedSec = (runSnap && runSnap.startedAt) ? Math.max(1, Math.round((Date.now() - runSnap.startedAt) / 1000)) : 0;
          const touched = summarizeChangedFiles(snapTools, snapCps).files.length;
          const summaryBits = [
            elapsedSec ? `Finished in ${elapsedSec}s` : 'Agent finished working in your workspace',
            touched > 0 ? `${touched} file${touched === 1 ? '' : 's'} updated` : '',
          ].filter(Boolean);
          const committed = commitSessionLive(targetConv, evt.runId);
          if (committed && !swoopdiveState.of(targetConv).quiet) { // not into a call that SwoopDive has just started
            sendDesktopNotification('agent', 'Akron Code', summaryBits.join(' · ') + '.', settingsRef.current, { convId: targetConv });
          }
          reportTurnEnd({ convId: targetConv, runId: evt.runId, status: 'done', toolCount: snapTools.length, text: (runSnap && runSnap.live && runSnap.live.content) || '' });
          break;
        }
        case 'cancelled':
          setPermError('');
          setPermissionQueue((q) => dropRunItems(q, evt, targetConv));
          setQuestionQueue((q) => dropRunItems(q, evt, targetConv));
          commitSessionLive(targetConv, evt.runId, '', { stopped: Boolean(evt.immediate) }); // a real cancel (from the phone, say) reads "Stopped by you" too; a dropped connection does not
          reportTurnEnd({ convId: targetConv, runId: evt.runId, status: 'cancelled', toolCount: 0, text: '' });
          break;
        case 'error':
          setPermError('');
          setPermissionQueue((q) => dropRunItems(q, evt, targetConv));
          setQuestionQueue((q) => dropRunItems(q, evt, targetConv));
          // One place per error: the failed reply in the chat. The banner only when
          // nothing reached the chat; a notice only for a chat you are not looking at.
          const inChat = commitSessionLive(targetConv, evt.runId, cleanErr(evt.message));
          if (!targetConv || targetConv === activeIdRef.current) { if (!inChat) setError(cleanErr(evt.message)); }
          else setNotice(`${cleanErr(evt.message)}`);
          sendDesktopNotification('errors', 'Akron Code · Error', cleanErr(evt.message), settingsRef.current, { convId: targetConv });
          reportTurnEnd({ convId: targetConv, runId: evt.runId, status: 'error', toolCount: 0, text: '' });
          if (evt.needsSignIn) setModelMenuOpen(true);
          // Environment failure (missing CLI, busy port, crashed connector…): let Akron Doctor run its safe repairs.
          if (looksLikeEnvError(evt.message)) { try { window.autobot.doctorOnError?.(String(evt.message || '')); } catch (_) {} }
          break;
        case 'question': {
          const item = {
            id: evt.id,
            runId: evt.runId || (runSnap && runSnap.runId) || null,
            convId: targetConv,
            type: 'question',
            text: evt.question,
            questions: Array.isArray(evt.questions) && evt.questions.length ? evt.questions : null,
            options: evt.options || [],
          };
          setQuestionQueue((q) => (q.some((x) => x.id === item.id) ? q : [...q, item]));
          sendDesktopNotification('questions', 'Akron Code needs input', evt.question, settingsRef.current, { convId: targetConv });
          break;
        }
        case 'plan': {
          const item = {
            id: evt.id,
            runId: evt.runId || (runSnap && runSnap.runId) || null,
            convId: targetConv,
            type: 'plan',
            text: evt.plan,
            allowedPrompts: evt.allowedPrompts || [],
            options: [],
          };
          setQuestionQueue((q) => (q.some((x) => x.id === item.id) ? q : [...q, item]));
          sendDesktopNotification('questions', 'Akron Code · Plan approval', 'Review proposed execution plan.', settingsRef.current, { convId: targetConv });
          break;
        }
        case 'questionCleared':
          setQuestionQueue((q) => q.filter((x) => {
            if (evt.id) return x.id !== evt.id;
            if (evt.runId) return x.runId !== evt.runId;
            return false;
          }));
          break;
        case 'permission': {
          const item = {
            id: evt.id,
            runId: evt.runId || (runSnap && runSnap.runId) || null,
            convId: targetConv,
            tool: evt.tool,
            args: evt.args || {},
            summary: evt.summary || '',
            suggestedRule: evt.suggestedRule || null,
            toolUseId: evt.toolUseId || null,
          };
          setPermError('');
          setPermissionQueue((q) => (q.some((x) => x.id === item.id) ? q : [...q, item]));
          sendDesktopNotification('permissions', 'Permission required', `${evt.tool}: ${evt.summary || 'approval needed'}`, settingsRef.current, { convId: item.convId });
          break;
        }
        case 'permissionCleared':
          setPermError('');
          setPermissionQueue((q) => q.filter((p) => {
            if (evt.id) return p.id !== evt.id;
            if (evt.runId) return p.runId !== evt.runId;
            return false;
          }));
          break;
        case 'notificationClick':
          setShowSettings(false);
          setPanel('chats');
          if (evt.convId) setActiveId(evt.convId);
          break;
        case 'computerUseConsent':
          setCuConsent({ id: evt.id, tier: evt.tier || 'access', tool: evt.tool || '', sensitive: !!evt.sensitive });
          sendDesktopNotification('permissions', 'SwoopDive approval needed', `Allow ${evt.tier || 'access'} for ${evt.tool || 'desktop action'}?`, settingsRef.current, { convId: targetConv });
          break;
        case 'permissionMode':
          // A background chat's or a sub-agent's mode change must not move the picker on screen.
          if (evt.mode && !(Number(evt.depth) > 0) && (!targetConv || targetConv === activeIdRef.current)) setPermissions(evt.mode);
          break;
        case 'planMode':
          // The banner belongs to the chat on screen, not to one running in the background.
          if (!targetConv || targetConv === activeIdRef.current) setPlanMode(evt.active ? { active: true, file: evt.file || 'PLAN.md' } : null);
          break;
        case 'orchestrator':
          if (evt.orchestrator && typeof setOrchestrator === 'function') {
            setOrchestrator(evt.orchestrator);
            try { localStorage.setItem('autobot:orchestrator', JSON.stringify(evt.orchestrator)); } catch (_) {}
          } else {
            patchLive((l) => (l ? { ...l, failover: { from: evt.from, to: evt.to, reason: evt.reason }, model: evt.to || l.model } : l));
          }
          break;
        case 'model':
          if (evt.model) {
            setLastUsage((u) => {
              const sameConv = !u || !u.convId || u.convId === targetConv;
              return { ...(sameConv && u ? u : {}), model: evt.model, convId: targetConv, at: (sameConv && u && u.at) || Date.now() };
            });
          }
          patchLive((l) => (l ? {
            ...l,
            model: evt.model || l.model || '',
            autoRouted: evt.autoRouted || l.autoRouted || null,
            modelsUsed: Array.isArray(evt.modelsUsed) && evt.modelsUsed.length ? evt.modelsUsed : l.modelsUsed,
            localModel: evt.ownComputer === true || l.localModel, // part of this reply was written by a model on this computer
          } : l));
          break;
        case 'own-computer': // before the first word of a model on this computer: a reply that is stopped has its mark, too
          patchLive((l) => (l && !l.localModel ? { ...l, localModel: true } : l));
          break;
        case 'prompt-breakdown': // what the context is made of (llm.js promptBreakdown)
          if (evt.parts && !evt.subagent) patchLive((l) => (l ? { ...l, promptBreakdown: evt.parts } : l));
          break;
        case 'steer_receipt': {
          // Item 81: a note typed into one worker's terminal shows in its card too.
          if (!runRefKey || evt.state !== 'queued' || !evt.to || !evt.text || evt.to === 'supervisor') break;
          updateSessionRun(runRefKey, (r) => ({
            ...r,
            subAgents: (r.subAgents || []).map((a) => (((evt.key && a.key === String(evt.key)) || a.name === evt.to)
              ? { ...a, progress: { ...(a.progress || { chars: 0, tools: 0, last: '', log: [] }), log: [...((a.progress && a.progress.log) || []), { kind: 'note', id: 'note-' + (evt.id || ''), name: 'You', arg: String(evt.text).replace(/\s+/g, ' ').slice(0, 80), done: true, at: Date.now() }].slice(-20) } }
              : a)),
          }));
          break;
        }
        case 'dispatch': // the dispatcher's plan for this turn (who plans, who works, why)
          if (evt.text) patchLive((l) => (l ? { ...l, plan: String(evt.text) } : l));
          break;
        case 'checkpoint': {
          const cp = { id: evt.id || 'turn', path: evt.path || '', existed: !!evt.existed, at: evt.at || Date.now() };
          patchLive((base) => ({ ...base, checkpointId: cp.id, checkpoints: [...(base.checkpoints || []), cp] }));
          break;
        }
        case 'subagent': {
          const key = String(evt.id || evt.name || 'agent');
          const status = evt.status === 'started' || evt.status === 'running' ? 'running'
            : evt.status === 'queued' ? 'queued'
              : evt.status === 'waiting' ? 'waiting'
                : evt.status === 'error' ? 'error'
                  : evt.status === 'killed' ? 'killed'
                    : evt.status === 'stopped' ? 'stopped' : 'done';
          const handle = String(evt.name || evt.id || 'worker').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
          if (runRefKey) {
            updateSessionRun(runRefKey, (r) => {
              if ((key === 'supervisor' || evt.role === 'supervisor') && r.swarmInfo) {
                return {
                  ...r,
                  swarmInfo: {
                    ...r.swarmInfo,
                    supervisorState: status,
                    supervisor: { ...(r.swarmInfo.supervisor || {}), model: evt.model || (r.swarmInfo.supervisor && r.swarmInfo.supervisor.model) },
                  },
                };
              }
              const next = [...(r.subAgents || [])];
              const i = next.findIndex((a) => a.key === key);
              const cur = i >= 0 ? next[i] : null;
              const row = {
                // Keep fields set by other events (tokens/cost/provider from 'agent-usage').
                ...(cur || {}),
                key,
                handle: (cur && cur.handle) || handle,
                name: evt.name || (cur ? cur.name : key),
                status,
                role: evt.role || (cur ? cur.role : null),
                jobRole: evt.jobRole || (cur ? cur.jobRole : null),
                model: evt.model || (cur ? cur.model : null),
                tier: evt.tier || (cur ? cur.tier : null),
                round: evt.round || (cur ? cur.round : 1),
                ms: evt.ms != null ? evt.ms : (cur ? cur.ms : null),
                startedAt: (cur && cur.startedAt) || Date.now(),
                failover: cur ? cur.failover : null,
                posts: cur ? cur.posts || 0 : 0,
                progress: cur ? cur.progress : undefined,
                // Skills/persona matched to this worker's subtask (swarm-skills.js).
                skills: evt.skills || (cur ? cur.skills : null),
              };
              if (i >= 0) next[i] = row; else next.push(row);
              return { ...r, subAgents: next };
            });
          }
          if (evt.background && (status === 'done' || status === 'error')) {
            sendDesktopNotification(
              status === 'error' ? 'errors' : 'agent',
              status === 'error' ? 'Akron Code · Background agent error' : 'Akron Code · Background agent complete',
              `${evt.name || 'Sub-agent'} ${status === 'error' ? 'failed' : 'finished'}.`,
              settingsRef.current,
              { convId: targetConv }
            );
          }
          break;
        }
        case 'swarm': {
          if (!runRefKey) break;
          updateSessionRun(runRefKey, (r) => {
            // Per-agent tokens/cost for the Mission Control card.
            if (evt.phase === 'agent-usage') {
              const u = { tokens: Number(evt.tokens) || 0, prompt: Number(evt.prompt) || 0, completion: Number(evt.completion) || 0, costUsd: Number(evt.costUsd) || 0 };
              if (String(evt.id) === 'supervisor') {
                const sup = (r.swarmInfo && r.swarmInfo.supervisor) || {};
                return { ...r, swarmInfo: { ...(r.swarmInfo || {}), supervisor: { ...sup, ...u, model: sup.model || evt.model, provider: evt.provider || sup.provider } } };
              }
              const list = (r.subAgents || []).map((a) => (a.key === String(evt.id)
                ? { ...a, ...u, model: evt.model || a.model, provider: evt.provider || a.provider }
                : a));
              return { ...r, subAgents: list };
            }
            if (evt.phase === 'start') {
              return {
                ...r,
                // Keep the pre-flight result: it arrives before 'start'.
                swarmInfo: { supervisor: evt.supervisor, roster: evt.roster || [], pools: !!evt.pools, phase: 'planning', wave: 0, startedAt: Date.now(), ...(r.swarmInfo && r.swarmInfo.preflight ? { preflight: r.swarmInfo.preflight } : {}) },
                swarmBoard: [],
              };
            }
            if (evt.phase === 'preflight') {
              return { ...r, swarmInfo: { ...(r.swarmInfo || {}), preflight: { checked: evt.checked, live: evt.live, accounts: evt.accounts || [] } } };
            }
            if (evt.phase === 'planned') {
              const byKey = new Map((r.subAgents || []).map((a) => [a.key, a]));
              (evt.tasks || []).forEach((t) => {
                const key = String(t.id);
                const cur = byKey.get(key);
                const handle = String(t.title || t.id || 'worker').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
                byKey.set(key, {
                  ...(cur || {}),
                  key,
                  handle: (cur && cur.handle) || handle,
                  name: t.title || t.id,
                  status: cur && cur.status !== 'queued' ? cur.status : 'queued',
                  role: 'worker',
                  jobRole: t.role || (cur && cur.jobRole) || null,
                  model: t.model || (cur && cur.model) || null,
                  tier: t.tier || (cur && cur.tier) || null,
                  taskKey: t.taskKey || (cur && cur.taskKey) || null,
                  round: (cur && cur.round) || 1,
                  ms: cur && cur.ms != null ? cur.ms : null,
                  startedAt: (cur && cur.startedAt) || Date.now(),
                  failover: cur ? cur.failover : null,
                  posts: (cur && cur.posts) || 0,
                  progress: cur ? cur.progress : undefined,
                });
              });
              return { ...r, swarmInfo: { ...(r.swarmInfo || {}), phase: 'dispatch', taskCount: (evt.tasks || []).length, supervisor: { ...((r.swarmInfo && r.swarmInfo.supervisor) || {}), progress: null } }, subAgents: [...byKey.values()] };
            }
            if (evt.phase === 'board' && evt.msg) {
              const prev = r.swarmBoard || [];
              if (prev.some((m) => m.seq === evt.msg.seq)) return r;
              return { ...r, swarmBoard: [...prev, evt.msg].slice(-200) };
            }
            if (evt.phase === 'member' && evt.member) {
              const mem = evt.member;
              if (mem.name === 'supervisor') {
                return { ...r, swarmInfo: { ...(r.swarmInfo || {}), supervisorState: mem.state, phase: mem.state === 'reviewing' ? 'review' : (r.swarmInfo && r.swarmInfo.phase) } };
              }
              const next = [...(r.subAgents || [])];
              const idx = next.findIndex((a) => a.handle === mem.name || a.key === mem.name || a.name === mem.name);
              const mapped = mem.state === 'working' ? 'running'
                : mem.state === 'pending' ? 'queued'
                  : (mem.state === 'waiting' || mem.state === 'done' || mem.state === 'error' || mem.state === 'stopped' || mem.state === 'killed') ? mem.state
                    : null;
              if (idx >= 0) {
                const cur = next[idx];
                next[idx] = { ...cur, status: mapped || cur.status, posts: mem.posts != null ? mem.posts : cur.posts, model: mem.model || cur.model };
              } else {
                next.push({
                  key: mem.name, handle: mem.name, name: mem.name, status: mapped || 'queued',
                  role: mem.role || 'worker', jobRole: mem.jobRole || null, model: mem.model || null,
                  tier: mem.tier || null, posts: mem.posts || 0, startedAt: Date.now(),
                });
              }
              return { ...r, subAgents: next };
            }
            if (evt.phase === 'monitor') {
              return { ...r, swarmInfo: { ...(r.swarmInfo || {}), phase: 'wakeup', wave: evt.wave || ((r.swarmInfo && r.swarmInfo.wave) || 0) + 1 } };
            }
            if (evt.phase === 'dispatched') {
              let nextAgents = r.subAgents || [];
              if (Array.isArray(evt.results) && evt.results.length) {
                const resMap = new Map(evt.results.map((x) => [String(x.id || x.title || ''), x]));
                nextAgents = nextAgents.map((a) => {
                  const hit = resMap.get(String(a.key || '')) || resMap.get(String(a.name || ''));
                  if (!hit) return a;
                  const st = hit.status === 'done' ? 'done'
                    : (hit.status === 'error' ? 'error' : (hit.status === 'killed' ? 'killed' : (hit.status === 'stopped' ? 'stopped' : a.status)));
                  return { ...a, status: st, model: hit.model || a.model, ms: hit.ms != null ? hit.ms : a.ms };
                });
              }
              return { ...r, swarmInfo: { ...(r.swarmInfo || {}), phase: 'review' }, subAgents: nextAgents };
            }
            if (evt.phase === 'done') {
              return { ...r, swarmInfo: { ...(r.swarmInfo || {}), phase: 'done', ms: evt.ms } };
            }
            return r;
          });
          if (evt.phase === 'monitor') {
            const who = [...(evt.stalled || []), ...(evt.addressed || [])].filter((v, i, a) => a.indexOf(v) === i);
            if (who.length) setNotice(`Team monitor: re-briefing ${who.join(', ')} (${evt.stalled && evt.stalled.length ? 'no board report' : 'addressed on the board'}).`);
          }
          break;
        }
        case 'artifact':
          setArtifactsExplicit((a) => [...a.filter((x) => x.name !== evt.name), { name: evt.name, language: evt.language, content: evt.content, path: evt.path }]);
          setNotice(`Artifact created: ${evt.name || evt.language || 'code'} (view in Artifacts panel)`);
          if (evt.path && /\.html?$/i.test(evt.name || evt.path) && (!targetConv || targetConv === activeIdRef.current)) {
            openPreview(evt.path, { newTab: true, artifactPreview: true });
          }
          break;
        case 'preview':
          if (evt.url && (!targetConv || targetConv === activeIdRef.current)) openPreview(evt.url, { newTab: !!evt.newTab, reload: !!evt.reload });
          break;
        case 'cwd':
          if (evt.dir) {
            // The folder the run really works in (it can differ from the one the
            // chat started with: the prompt may name a folder). `setCwd` is the
            // per-conversation setter, so the IDE, the Environment panel and the
            // composer all follow; before, only a global value changed and the IDE
            // kept showing the previous folder with none of the new files.
            if (targetConv) setCwd(evt.dir, targetConv);
            else setCwd(evt.dir);
          }
          break;
        case 'userMessage':
          setNotice(String(evt.text || ''));
          break;
        case 'goal':
          setGoal(String(evt.goal || ''));
          setNotice('Goal: ' + evt.goal);
          break;
        case 'auto-compact': {
          const acMeta = {
            beforeTokens: Number(evt.beforeTokens) || 0,
            afterTokens: Number(evt.afterTokens) || 0,
            contextWindow: Number(evt.contextWindow) || 0,
            dropped: Number(evt.dropped) || 0,
            trigger: evt.trigger || 'auto',
            at: Number(evt.at) || Date.now(),
          };
          setLastUsage((prev) => {
            const sameConv = !prev || !prev.convId || prev.convId === targetConv;
            const next = {
              ...(sameConv && prev ? prev : {}),
              context_tokens: acMeta.afterTokens > 0 ? acMeta.afterTokens : 1,
              prompt_tokens: acMeta.afterTokens > 0 ? acMeta.afterTokens : 1,
              compacted: true,
              lastAutoCompact: acMeta,
              model: evt.model || (sameConv && prev && prev.model) || null,
              convId: targetConv,
              at: acMeta.at,
            };
            recordConvUsage(targetConv, next);
            return next;
          });
          if (targetConv && typeof setConvs === 'function') {
            setConvs((cs) => cs.map((c) => {
              if (c.id !== targetConv) return c;
              const msgs = Array.isArray(c.messages) ? c.messages : [];
              if (msgs.length >= 3) {
                const dig = buildLocalCompactDigest(msgs, 2, acMeta.contextWindow || 1000000);
                if (dig.droppedCount > 0) {
                  // Hunt 43: a kept message the digest shortened is archived whole too (its middle was lost).
                  const toArchive = [...msgs.slice(0, Math.max(0, msgs.length - 2)), ...(dig.archiveExtra || [])];
                  return {
                    ...c,
                    messages: dig.messages,
                    archivedMessages: [...(c.archivedMessages || []), ...toArchive].slice(-400),
                    ...(persistArchive(c, toArchive, setConvs), {}),
                    compactedAt: acMeta.at,
                    lastAutoCompact: acMeta,
                  };
                }
              }
              return { ...c, compactedAt: acMeta.at, lastAutoCompact: acMeta };
            }));
          }
          break;
        }
        case 'usage':
          // A sub-agent's own usage (task tool, cowork, workflows, swarm workers):
          // tally it per agent for the answer's token chip, but never let it
          // replace the main turn's usage, model label or context meter.
          if (evt.subagent && evt.usage) {
            // Swarm agents are counted by 'agent-usage' on their Mission Control card.
            if (!evt.agentId && evt.role !== 'supervisor') {
              const u = evt.usage;
              const key = String(evt.subagent);
              patchLive((l) => (l ? { ...l, subUsage: { ...(l.subUsage || {}), [key]: { name: key, model: evt.model || u.model || '', provider: u.provider || '', total: Number(u.total_tokens) || 0, prompt: Number(u.prompt_tokens) || 0, completion: Number(u.completion_tokens) || 0 } } } : l));
            }
            break;
          }
          if (evt.usage) {
            setLastUsage((prev) => {
              const incomingCtx = usedTokens(evt.usage);
              const prevCtx = (prev && (!prev.convId || prev.convId === targetConv)) ? usedTokens(prev) : 0;
              const isPostCompact = Boolean(evt.usage.compacted);
              const keepPrevCtx = !isPostCompact && ((evt.subrun && prevCtx > 0) || (incomingCtx <= 0 && prevCtx > 0));
              const effCtx = isPostCompact
                ? incomingCtx
                : (evt.subrun ? Math.max(incomingCtx, prevCtx) : (incomingCtx > 0 ? incomingCtx : prevCtx));
              const next = {
                ...(keepPrevCtx && prev ? prev : {}),
                ...evt.usage,
                ...(effCtx > 0 ? { context_tokens: effCtx } : {}),
                lastAutoCompact: evt.usage.lastAutoCompact || (prev && prev.lastAutoCompact) || undefined,
                model: evt.subrun && prev && prev.model ? prev.model : (evt.model || (evt.usage && evt.usage.model) || (prev && prev.model) || null),
                convId: targetConv,
                at: Date.now(),
              };
              if (!evt.live) recordConvUsage(targetConv, next); // a running count changes every second
              // The chosen model ran again: the chip stops saying the chat moved (modelRescue.js).
              if (!evt.live && !evt.subrun && clearIfRan(targetConv, next.model)) { try { window.dispatchEvent(new CustomEvent('akron:rescue', { detail: { convId: targetConv } })); } catch (_) {} }
              return next;
            });
          }
          if (evt.model) patchLive((l) => (l ? { ...l, model: evt.model || l.model } : l));
          // The turn's running total (main agent only; swarm agents report on their cards).
          if (evt.usage && !evt.subrun && evt.usage.total_tokens > 0) {
            const lastRow = evt.usage.byModel ? Object.values(evt.usage.byModel).pop() : null;
            patchLive((l) => (l ? { ...l, turnUsage: { total: evt.usage.total_tokens, prompt: evt.usage.prompt_tokens, completion: evt.usage.completion_tokens, cached: Number(evt.usage.cached_prompt_tokens) || Number(evt.usage.cache_read_tokens) || (l.turnUsage && l.turnUsage.cached) || 0, cacheWrite: Number(evt.usage.cache_write_tokens) || (l.turnUsage && l.turnUsage.cacheWrite) || 0, context: Number(evt.usage.context_tokens) || 0, byModel: evt.usage.byModel || null }, provider: evt.usage.provider || (lastRow && lastRow.provider) || l.provider || '' } : l));
          }
          break;
        case 'notice': // an action (item 46p: "Add a key") becomes a button on the notice
          setNotice(String(evt.text || ''), noticeOpts(evt));
          break;
        case 'provider_rescued': // the chosen model could not run; the turn moved to another account
          recordRescue(targetConv, evt);
          try { window.dispatchEvent(new CustomEvent('akron:rescue', { detail: { convId: targetConv } })); } catch (_) {}
          break;
        case 'conversations-imported': // Claude Code sessions brought in (claude-import.js)
          if (evt.source === 'cli-inbox' && Array.isArray(evt.conversations) && evt.conversations.length && typeof setConvs === 'function') {
            // Chats the `akron` CLI saved: add only what the open copy lacks. The open chat is never replaced by
            // the database copy (it may hold messages the app has not saved yet).
            const inKey = (m) => `${m && m.role}|${m && m.ts}|${String((m && m.content) || '').slice(0, 4000)}`;
            const metaOk = (k) => !['id', 'messages', '_inbox', 'createdAt', 'updatedAt'].includes(k);
            setConvs((cs) => {
              const list = Array.isArray(cs) ? cs : [];
              const byId = new Map(evt.conversations.filter((c) => c && c.id).map((c) => [String(c.id), c]));
              const kept = list.map((c) => {
                const inc = byId.get(String(c.id));
                if (!inc) return c;
                const have = new Set((Array.isArray(c.messages) ? c.messages : []).map(inKey));
                const add = (Array.isArray(inc.appended) ? inc.appended : (inc.conv && Array.isArray(inc.conv.messages) ? inc.conv.messages : [])).filter((m) => !have.has(inKey(m)));
                const next = { ...c };
                for (const k of Object.keys(inc.meta || {})) if (metaOk(k)) next[k] = inc.meta[k];
                if (add.length) next.messages = [...(Array.isArray(c.messages) ? c.messages : []), ...add];
                next.updatedAt = Math.max(Number(c.updatedAt || 0), Number(inc.updatedAt || 0));
                return next;
              });
              const fresh = [...byId.values()].filter((c) => c.conv && !list.some((x) => String(x.id) === String(c.id))).map((c) => c.conv);
              return fresh.length ? [...fresh, ...kept] : kept;
            });
            break;
          }
          if (Array.isArray(evt.conversations) && evt.conversations.length && typeof setConvs === 'function') {
            const incoming = new Map(evt.conversations.filter((c) => c && c.id).map((c) => [c.id, c]));
            // An imported chat works in the folder the Claude Code session used,
            // unless the user already chose one (an automatic ~/Akron Bot folder
            // is not a choice).
            for (const c of incoming.values()) {
              if (!c.cwd) continue;
              let saved = '';
              try { saved = JSON.parse(localStorage.getItem('autobot:workspace:' + c.id) || '""') || ''; } catch (_) { saved = ''; }
              if (saved && !/[\\/]Akron Bot[\\/]/.test(String(saved))) continue;
              try { localStorage.setItem('autobot:workspace:' + c.id, JSON.stringify(c.cwd)); } catch (_) {}
              try { window.autobot && window.autobot.setWorkspace && window.autobot.setWorkspace(c.id, c.cwd); } catch (_) {}
            }
            setConvs((cs) => {
              const list = Array.isArray(cs) ? cs : [];
              // The open copy wins when the user continued the chat here (more, newer or Akron-made
              // messages, some maybe not saved yet): the import never replaces that history.
              const kept = list.map((c) => (incoming.has(c.id) && !keepLocalChat(c, incoming.get(c.id)) ? { ...c, ...incoming.get(c.id), pinned: c.pinned, archived: c.archived } : c));
              const fresh = [...incoming.values()].filter((c) => !list.some((x) => x.id === c.id));
              return [...fresh, ...kept];
            });
          }
          break;
        case 'scheduled-session':
          if (evt.conversation && evt.conversation.id && typeof setConvs === 'function') {
            setConvs((cs) => [evt.conversation, ...(Array.isArray(cs) ? cs : []).filter((c) => c.id !== evt.conversation.id)]);
          }
          break;
        case 'limit':
          setNotice(`Paused after ${evt.steps} tool turns — the runaway safety valve, not a step limit. Say "continue" to carry on.`);
          break;
        case 'compliance':
          if (evt.state) setCompliance((prev) => ({ ...(prev || { profile: null, catalog: [] }), state: evt.state }));
          break;
        case 'features':
          if (evt.features && typeof setFeatures === 'function') {
            setFeatures(evt.features);
            try { localStorage.setItem('autobot:features', JSON.stringify(evt.features)); } catch (_) {}
          }
          break;
        case 'deeplink': {
          const link = parseDeepLink(evt.url);
          if (link.action === 'chat') selectConv(link.id);
          else if (link.action === 'newChat') newChat();
          else if (link.action === 'search') setPanel('search');
          else if (link.action === 'settings') setShowSettings(true);
          else if (link.action === 'confirm') {
            // helio://open?path=/abs/folder — a new chat in that folder (like `code .`). A link can come from any
            // web page, so the user confirms the exact folder first. Nothing is sent or run.
            const dir = link.dir;
            let ok = false;
            try { ok = window.confirm('Open the folder ' + dir + ' from a link?'); } catch (_) { ok = false; }
            if (ok && window.autobot && window.autobot.ideReadTree) {
              window.autobot.ideReadTree({ cwd: dir })
                .then((r) => {
                  if (r && r.ok !== false && !r.error) { setCwd(dir); newChat(); setNotice('Opened ' + dir); }
                  else setNotice('Folder not found: ' + dir);
                })
                .catch(() => setNotice('Folder not found: ' + dir));
            }
          } else if (link.action === 'ask') {
            // The prompt is only put in the composer; the user still presses Send.
            newChat();
            const q = link.q;
            if (q) setNotice(`Prompt loaded — press Enter to send: ${q}`);
            setTimeout(() => { const el = inputRef.current; if (el) { el.value = appText(q); el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); } }, 60);
          }
          break;
        }
        default:
          break;
      }
    });
    return () => { try { offEvents(); } finally { flushText(); } };
  }, []);
}
