import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon.jsx';
import { renderMarkdown } from '../utils/appHelpers.jsx';
import { isExternalEditable, keysShouldReachDock, claimDockKey, permissionDockShowing, isImeKey } from './PermissionDock.jsx';
import { platformKeys } from '../ide/shortcuts.js';
import { useWorkbenchHiddenRef } from './KeepAlive.jsx';

// Item 95 F11: a multi-select answer is the ticks plus any typed text.
export function multiStepAnswer(picked, typed) {
  const arr = Array.isArray(picked) ? [...picked] : [];
  const t = String(typed || '').trim();
  if (t) arr.push(t);
  return arr;
}

/** Hunt 61: a step answered before (Back, then Next) already holds its typed text: keep the ticks and today's text, once each. */
export function onceEach(val, labels, typed) {
  const t = String(typed || '').trim();
  return Array.isArray(val) ? [...new Set(val)].filter((x) => labels.includes(x) || x === t) : val;
}

/** Enter on a focused button of the card that is not an option (Skip, Back, Send, a step) presses that button (hunt 61). */
export function enterIsForButton(active, dockEl) {
  if (!active || !dockEl || !dockEl.contains(active)) return false;
  return String(active.tagName || '').toUpperCase() === 'BUTTON' && !active.classList.contains('question-opt');
}

// A step pill or Back clicked with the mouse gives the focus back, so Enter then answers the shown question.
const releaseFocus = (e) => { if (e.detail) e.currentTarget.blur(); };

export default function QuestionDock({ queue = [], onAnswer }) {
  const item = queue && queue.length ? queue[0] : null;
  const isPlan = item && item.type === 'plan';
  const questions = useMemo(() => {
    if (!item || isPlan) return [];
    if (Array.isArray(item.questions) && item.questions.length) return item.questions;
    return [{
      id: 'q0',
      header: '',
      question: item.text || item.question || 'Continue?',
      options: item.options || [],
      multiSelect: Boolean(item.multiSelect),
    }];
  }, [item, isPlan]);

  const [stepIdx, setStepIdx] = useState(0);
  const [answers, setAnswers] = useState({});
  const [customByStep, setCustomByStep] = useState({});
  const [selectedOpt, setSelectedOpt] = useState(0);
  const [planNote, setPlanNote] = useState('');
  const dockRef = useRef(null);
  const shownAtRef = useRef(0); // hunt 53: when this card appeared (keys arm after DOCK_ARM_MS)

  useEffect(() => {
    setStepIdx(0);
    setAnswers({});
    setCustomByStep({});
    setSelectedOpt(0);
    setPlanNote('');
    shownAtRef.current = item ? Date.now() : 0;
  }, [item && item.id]);

  const curQ = questions[stepIdx] || questions[0] || null;
  const curId = curQ ? curQ.id : 'q0';
  const curOpts = (curQ && curQ.options) || [];
  const isMulti = Boolean(curQ && (curQ.isMultiSelect || curQ.multiSelect));
  const customVal = customByStep[curId] || '';
  const optLabel = (o) => o.cleanLabel || o.label || String(o);

  const submitAll = (nextMap) => {
    if (!item || !onAnswer) return;
    if (questions.length <= 1) {
      const val = nextMap[curId];
      const text = Array.isArray(val) ? val.join(', ') : String(val || '');
      onAnswer(item.id, { answers: nextMap, answer: text });
    } else {
      onAnswer(item.id, { answers: nextMap });
    }
  };

  const commitStepAnswer = (val) => {
    const next = { ...answers, [curId]: onceEach(val, curOpts.map(optLabel), customVal) };
    setAnswers(next);
    if (stepIdx + 1 < questions.length) {
      setStepIdx(stepIdx + 1);
      setSelectedOpt(0);
    } else {
      submitAll(next);
    }
  };

  const toggleMultiOption = (label) => {
    const prev = Array.isArray(answers[curId]) ? answers[curId] : [];
    const nextArr = prev.includes(label) ? prev.filter((x) => x !== label) : [...prev, label];
    setAnswers({ ...answers, [curId]: nextArr });
  };

  const wbHiddenRef = useWorkbenchHiddenRef();
  useEffect(() => {
    if (!item) return undefined;
    const onKeyDown = (e) => {
      if (wbHiddenRef.current) return; // item 117: this view is mounted but hidden
      // Hunt 53 items 1-4: no key reaches this card while an overlay is open, during IME composition,
      // with Cmd/Ctrl/Alt (the plan card's own Cmd/Ctrl+Enter aside), from a held key, or in its
      // first 300 ms; and the permission card, when one is up, is the head card and answers first.
      if (!keysShouldReachDock(e, { dockEl: dockRef.current, shownAt: shownAtRef.current, allowModifiers: isPlan && e.key === 'Enter' })) return;
      if (isExternalEditable(document.activeElement, dockRef.current)) return;
      if (permissionDockShowing(document)) return;
      const inCustom = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('question-dock-input');
      if (e.key === 'Escape') {
        if (!claimDockKey(e)) return;
        e.preventDefault();
        // Item 4: Esc while typing a custom answer only leaves the field (the draft and the question
        // stay; the Skip button in the head is the way out). It never skips or rejects from the input.
        if (inCustom) { document.activeElement.blur(); return; }
        if (isPlan) onAnswer(item.id, { approved: false, note: planNote.trim() });
        else onAnswer(item.id, { skipped: true });
        return;
      }
      if (isPlan) {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          if (!claimDockKey(e)) return;
          e.preventDefault();
          onAnswer(item.id, { approved: true, note: planNote.trim() });
        }
        return;
      }
      if (inCustom) return;
      if (!isMulti && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (curOpts[idx]) {
          if (!claimDockKey(e)) return;
          e.preventDefault();
          commitStepAnswer(curOpts[idx].cleanLabel || curOpts[idx].label);
        }
      } else if (e.key === 'ArrowDown' && curOpts.length) {
        if (!claimDockKey(e)) return;
        e.preventDefault();
        setSelectedOpt((s) => (s + 1) % curOpts.length);
      } else if (e.key === 'ArrowUp' && curOpts.length) {
        if (!claimDockKey(e)) return;
        e.preventDefault();
        setSelectedOpt((s) => (s - 1 + curOpts.length) % curOpts.length);
      } else if (e.key === 'Enter' && !isMulti && curOpts[selectedOpt]) {
        if (enterIsForButton(document.activeElement, dockRef.current)) return;
        if (!claimDockKey(e)) return;
        e.preventDefault();
        commitStepAnswer(curOpts[selectedOpt].cleanLabel || curOpts[selectedOpt].label);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [item && item.id, isPlan, isMulti, stepIdx, curOpts, selectedOpt, answers, planNote]);

  // The plan's Markdown is made once per text (renderMarkdown takes a fresh nonce each call, so an
  // inline call replaced the DOM on every keystroke in the note field; hunt 57 item 8).
  const planHtml = useMemo(() => (isPlan ? renderMarkdown(item.text || '') : ''), [isPlan, item && item.text]);

  if (!item) return null;

  return (
    <div className="question-dock" ref={dockRef} role="region" aria-label={isPlan ? 'Plan approval' : 'Agent question'}>
      <div className="question-dock-head">
        <div className="question-dock-title">
          <Icon name={isPlan ? 'CheckCircle' : 'Help'} size={15} />
          <span>{isPlan ? 'Plan Approval' : ((curQ && curQ.header) || 'Akron Code asks')}</span>
          {!isPlan && questions.length > 1 && (
            <span className="question-dock-badge">{stepIdx + 1} of {questions.length}</span>
          )}
          {queue.length > 1 && (
            <span className="question-dock-badge">+{queue.length - 1} queued</span>
          )}
        </div>
        <button
          type="button"
          className="media-doc-btn"
          title="Skip / Dismiss (Esc)"
          onClick={() => (isPlan ? onAnswer(item.id, { approved: false, note: '' }) : onAnswer(item.id, { skipped: true }))}
        >
          {isPlan ? 'Reject' : 'Skip (Esc)'}
        </button>
      </div>

      {isPlan ? (
        <>
          <div className="question-dock-plan-md md" dangerouslySetInnerHTML={{ __html: planHtml }} />
          <div className="question-dock-custom">
            <input aria-label="Optional steering note or requested changes…"
              className="question-dock-input"
              placeholder="Optional steering note or requested changes…"
              value={planNote}
              onChange={(e) => setPlanNote(e.target.value)}
            />
          </div>
          <div className="question-dock-foot">
            <span className="question-dock-hints">{platformKeys('⌘⏎ Approve & Execute · Esc Reject')}</span>
            <div className="question-dock-actions">
              <button
                type="button"
                className="media-doc-btn"
                onClick={() => onAnswer(item.id, { approved: false, note: planNote.trim() })}
              >
                Request Changes
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => onAnswer(item.id, { approved: true, note: planNote.trim() })}
              >
                Approve & Execute
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          {questions.length > 1 && (
            <div className="question-dock-steps">
              {questions.map((q, idx) => {
                const answered = answers[q.id] != null && String(answers[q.id]).length > 0;
                return (
                  <button
                    key={q.id}
                    type="button"
                    className={'question-step-pill' + (idx === stepIdx ? ' active' : '') + (answered ? ' answered' : '')}
                    onClick={(e) => { setStepIdx(idx); setSelectedOpt(0); releaseFocus(e); }}
                  >
                    {idx + 1}. {q.header || `Q${idx + 1}`}{answered ? ' ✓' : ''}
                  </button>
                );
              })}
            </div>
          )}

          {curQ && <div className="question-dock-prompt">{curQ.question}</div>}

          {curOpts.length > 0 && (
            <div className="question-dock-options">
              {curOpts.map((o, idx) => {
                const label = optLabel(o);
                const checked = isMulti
                  ? (Array.isArray(answers[curId]) && answers[curId].includes(label))
                  : (answers[curId] === label || idx === selectedOpt);
                return (
                  <button
                    key={idx}
                    type="button"
                    className={'question-opt' + (checked ? ' selected' : '')}
                    onFocus={() => setSelectedOpt(idx)}
                    onClick={() => (isMulti ? toggleMultiOption(label) : commitStepAnswer(label))}
                  >
                    <span className="question-opt-num">{isMulti ? (checked ? '✓' : ' ') : idx + 1}</span>
                    <div className="question-opt-body">
                      <div className="question-opt-label">
                        <span>{label}</span>
                        {o.recommended && <span className="question-rec-pill">Recommended</span>}
                      </div>
                      {o.description && <div className="question-opt-desc">{o.description}</div>}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <div className="question-dock-custom">
            {questions.length > 1 && stepIdx > 0 && (
              <button
                type="button"
                className="media-doc-btn"
                onClick={(e) => { setStepIdx((s) => Math.max(0, s - 1)); setSelectedOpt(0); releaseFocus(e); }}
              >
                Back
              </button>
            )}
            <input aria-label="Other / Type custom answer…"
              className="question-dock-input"
              placeholder="Other / Type custom answer…"
              value={customVal}
              onChange={(e) => setCustomByStep({ ...customByStep, [curId]: e.target.value })}
              onKeyDown={(e) => {
                if (isImeKey(e)) return; // hunt 53 item 3: an IME's Enter picks a candidate, it does not send
                if (e.key === 'Enter' && !e.shiftKey && customVal.trim()) {
                  e.preventDefault();
                  // Item 95 F11: on a multi-select, Enter sends the ticks with the typed text, like "Submit selected".
                  commitStepAnswer(isMulti ? multiStepAnswer(answers[curId], customVal) : customVal.trim());
                }
              }}
            />
            {isMulti ? (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  commitStepAnswer(multiStepAnswer(answers[curId], customVal));
                }}
              >
                {stepIdx + 1 < questions.length ? 'Next' : 'Submit selected'}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!customVal.trim()}
                onClick={() => customVal.trim() && commitStepAnswer(customVal.trim())}
              >
                {stepIdx + 1 < questions.length ? 'Next' : 'Send'}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
