import React, { useEffect, useState } from 'react';
import { recapFacts, factsBlock, groundSummary, dropEchoes, tidyChip } from '../../utils/recapFacts.js';
import { stripEchoedTrace } from '../../utils/traceSummary.js';

// Settings → Appearance → "Prompt suggestions" (Claude-app parity, off by
// default because it costs a small extra model call): after a reply finishes,
// offer up to three follow-up prompts. A click puts one in the composer; it is
// never sent on its own.

const cache = new Map(); // last assistant message id + mode -> { summary, items }

function parseSuggestions(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/^["']|["']$/g, '').trim())
    .filter((l) => l.length > 3 && l.length < 160)
    .slice(0, 3);
}

export function PromptSuggestions({ messages, enabled, withSummary = false, busy, provider, onPick }) {
  const last = Array.isArray(messages) && messages.length ? messages[messages.length - 1] : null;
  // No extra model call after a short reply with no work in it (a greeting, a
  // one-line answer): there is nothing to summarise and no next step to suggest.
  // Tools count only when they did something: a short refusal from a host action (best-of-N in
  // plan mode) got a Summary that said it "completed in a worktree" (item 38b).
  const lastFacts = last && last.role === 'assistant' ? recapFacts(last) : null;
  const didWork = Boolean(lastFacts && (lastFacts.changed.length || lastFacts.ran.length || lastFacts.unfinished));
  // A reply that did no work needs 400 characters to be worth a Summary: "You're welcome! …" after
  // "thanks!" (265 characters, 3 Dec 15:31) got one that said only that nothing was done.
  const worthIt = Boolean(last && (didWork || String(last.content || '').length >= 400));
  const lastId = last && last.role === 'assistant' && !last.error && worthIt ? last.id : '';
  const ck = lastId + (withSummary ? ':s' : '');
  const [data, setData] = useState(() => (ck && cache.get(ck)) || { summary: '', items: [] });
  const items = data.items;

  useEffect(() => {
    if (!enabled || busy || !lastId || !window.autobot || !window.autobot.chatOnce) { setData({ summary: '', items: [] }); return undefined; }
    if (cache.has(ck)) { setData(cache.get(ck)); return undefined; }
    // Clear first: switching to another conversation left the previous
    // conversation's summary and prompts on screen until (or if) a new one came.
    setData({ summary: '', items: [] });
    let alive = true;
    // The recap is told what the tools really did, and a summary naming a file
    // nobody touched is dropped (it once described the user's request instead).
    // Only the last exchange: with four messages the small local model recapped
    // an earlier request in the same chat instead of the reply just given.
    const facts = recapFacts(last);
    let from = messages.length - 1;
    while (from > 0 && messages[from].role !== 'user') from -= 1;
    const said = messages.slice(Math.max(0, from)).slice(-3).map((m) => `${m.role === 'user' ? 'USER' : 'ASSISTANT'}: ${stripEchoedTrace(String(m.content || '')).slice(0, 2500)}`).join('\n\n');
    const recent = said + factsBlock(facts);
    // What leaves for Akron's server names the files and programs only, and says whose chat it is: the handler sends
    // nothing when the chat's model, or the one that wrote this reply, runs on this computer.
    const recentBrief = said + factsBlock(facts, { brief: true });
    const ownComputer = Boolean(last && last.localModel);
    // A reply that is only a host action's report is summed up by that report, word for word.
    const grounded = (s) => (facts.hostSummary ? facts.hostSummary : groundSummary(s, facts, last && last.content));
    // A chip that only repeats the request just done is no next step (item 38b).
    const userAsked = from >= 0 && messages[from] && messages[from].role === 'user' ? String(messages[from].content || '') : '';
    const fresh = (list) => dropEchoes((Array.isArray(list) ? list : []).map(tidyChip).filter(Boolean), userAsked, facts.ran).slice(0, 3);
    // Akron Tiny (on Akron's server) writes the recap when it is reachable (no tokens);
    // otherwise the selected model does.
    const viaTiny = window.autobot.replyRecap
      ? window.autobot.replyRecap({ recent: recentBrief, withSummary, provider, ownComputer }).catch(() => null)
      : Promise.resolve(null);
    viaTiny.then((local) => {
      if (local && local.ok) {
        const next = { summary: withSummary ? grounded(local.summary) : '', items: fresh(local.prompts || []) };
        cache.set(ck, next);
        if (alive) setData(next);
        return null;
      }
      return window.autobot.chatOnce({
      provider,
      feature: withSummary ? 'reply-summary' : 'reply-suggestions', // item 72: the cheap helper lane
      maxTokens: withSummary ? 360 : 200,
      messages: [
        { role: 'system', content: withSummary
          ? 'First line: SUMMARY: one or two plain sentences, past tense and starting with the action (like "Added …; the tests pass."), on what was just done and where things stand, using only what ACTIONS and the assistant\'s own words show (never what the user merely asked for). Then exactly three short next-step prompts, one per line, no numbering, no quotes, under 90 characters each, written as the user would type them.'
          : 'Suggest the user\'s most useful next prompts. Reply with exactly three short prompts, one per line, no numbering, no quotes, each under 90 characters, written as the user would type them.' },
        { role: 'user', content: recent },
      ],
    }).then((r) => {
      const text = r && r.ok ? String(r.content || '') : '';
      const m = /^\s*SUMMARY:\s*(.+)$/im.exec(text);
      // No SUMMARY line from the model: a turn that did work still gets its facts (3 Dec 16:38, 38b).
      const summary = withSummary ? grounded(m ? m[1].trim() : '') : '';
      const list = parseSuggestions(text.replace(/^\s*SUMMARY:.*$/im, ''));
      const next = { summary, items: fresh(list) };
      cache.set(ck, next);
      if (alive) setData(next);
      // A cloud model wrote this recap: an example for Akron Tiny to learn from
      // (saved only when collecting is switched on in Settings).
      try { if (list.length >= 2 && !ownComputer && window.autobot.tinySample) window.autobot.tinySample({ kind: 'recap', recent: recentBrief, summary, prompts: list, provider }).catch(() => {}); } catch (_) {}
      }); // chatOnce
    }).catch(() => {});
    return () => { alive = false; };
  }, [enabled, busy, ck]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!enabled || busy || (!items.length && !data.summary)) return null;
  return (
    <div className="prompt-suggestions" aria-label="Suggested next prompts">
      {data.summary && <div className="prompt-summary"><b>Summary</b> {data.summary}</div>}
      {items.map((s) => (
        <button key={s} type="button" className="prompt-suggestion" onClick={() => onPick && onPick(s)} title="Put this in the composer">
          {s}
        </button>
      ))}
    </div>
  );
}
