// Next-edit prediction UI for one Monaco editor: a subtle gutter arrow on the
// predicted line, Tab to jump there (the edit is then shown as ghost text:
// removed text struck through, new text injected), Tab again to apply, Esc to dismiss.

/** Smallest changed span between two versions of a line (1-based Monaco columns). */
export function lineGhostParts(oldLine, newLine) {
  const a = String(oldLine || '');
  const b = String(newLine || '');
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { startCol: p + 1, endCol: a.length - s + 1, insert: b.slice(p, b.length - s), removed: a.slice(p, a.length - s) };
}

export function createNextEditController(ed, monaco, { onDone } = {}) {
  const pendingKey = ed.createContextKey('akronNextEditPending', false);
  const decos = ed.createDecorationsCollection([]);
  let pred = null;
  let phase = 'pending';

  const lineOf = () => {
    const model = ed.getModel();
    if (!model || !pred) return 0;
    return Math.max(1, Math.min(model.getLineCount(), Number(pred.line) || 1));
  };

  // A prediction is stale once its target line no longer holds the text it was made for.
  const isStale = () => {
    const model = ed.getModel();
    const ln = lineOf();
    if (!model || !ln) return true;
    return typeof pred.oldLineText === 'string' && model.getLineContent(ln) !== pred.oldLineText;
  };

  const render = () => {
    if (!pred) { decos.clear(); return; }
    const ln = lineOf();
    const hover = { value: `**Next edit:** ${pred.reason || 'related change'} — Tab to ${phase === 'shown' ? 'apply' : 'jump'}, Esc to dismiss` };
    const list = [{
      range: new monaco.Range(ln, 1, ln, 1),
      options: {
        isWholeLine: true,
        glyphMarginClassName: 'akron-ne-glyph',
        glyphMarginHoverMessage: hover,
        className: phase === 'shown' ? 'akron-ne-line' : undefined,
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      },
    }];
    if (phase === 'shown' && typeof pred.replacementLineText === 'string') {
      const g = lineGhostParts(pred.oldLineText ?? ed.getModel().getLineContent(ln), pred.replacementLineText);
      list.push({
        range: new monaco.Range(ln, g.startCol, ln, g.endCol),
        options: {
          inlineClassName: g.removed ? 'akron-ne-old' : undefined,
          hoverMessage: hover,
          showIfCollapsed: true,
          after: g.insert ? { content: g.insert, inlineClassName: 'akron-ne-ghost' } : undefined,
        },
      });
    }
    decos.set(list);
  };

  const clear = (notify = false) => {
    pred = null;
    phase = 'pending';
    pendingKey.set(false);
    decos.clear();
    if (notify && typeof onDone === 'function') onDone();
  };

  const set = (next) => {
    if (!next || !next.line) { clear(false); return; }
    pred = { ...next };
    phase = 'pending';
    if (isStale()) { clear(false); return; }
    pendingKey.set(true);
    render();
  };

  // Tab: first jump & preview, then apply. Returns false when there is nothing to do.
  const tab = () => {
    if (!pred) return false;
    if (isStale()) { clear(true); return false; }
    const ln = lineOf();
    if (phase === 'pending') {
      const g = lineGhostParts(pred.oldLineText ?? ed.getModel().getLineContent(ln), pred.replacementLineText || '');
      phase = 'shown';
      ed.setPosition({ lineNumber: ln, column: g.startCol });
      ed.revealLineInCenterIfOutsideViewport(ln);
      render();
      return true;
    }
    const model = ed.getModel();
    const done = pred;
    clear(true); // before the edit: the content listener would otherwise see a "stale" prediction mid-apply
    if (typeof done.replacementLineText === 'string') {
      ed.executeEdits('akron-next-edit', [{ range: new monaco.Range(ln, 1, ln, model.getLineMaxColumn(ln)), text: done.replacementLineText }]);
      const g = lineGhostParts(done.oldLineText || '', done.replacementLineText);
      ed.setPosition({ lineNumber: ln, column: g.startCol + g.insert.length });
    }
    return true;
  };

  const sub = ed.onDidChangeModelContent(() => { if (pred && isStale()) clear(true); });

  ed.addCommand(monaco.KeyCode.Tab, () => { if (!tab()) ed.trigger('keyboard', 'tab', null); },
    'akronNextEditPending && !inlineSuggestionVisible && !suggestWidgetVisible && !editorTabMovesFocus && !inSnippetMode');
  ed.addCommand(monaco.KeyCode.Escape, () => clear(true),
    'akronNextEditPending && !inlineSuggestionVisible && !suggestWidgetVisible');

  return {
    set,
    tab,
    clear: () => clear(false),
    dispose: () => { try { sub.dispose(); } catch (_) {} try { decos.clear(); } catch (_) {} },
  };
}
