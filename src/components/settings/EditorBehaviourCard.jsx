import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { normalizeEditorPrefs, normalizeTerminalPrefs } from '../../editorPrefs.js';
import { isComposingEvent } from '../../utils/imeGuard.js';

// Settings › Appearance: how the code editor and the terminal behave (settings.editorPrefs and
// settings.terminalPrefs, src/editorPrefs.js). Import & Migrate fills these from VS Code.
const linesOf = (text) => String(text || '').split('\n').map((s) => s.trim()).filter(Boolean);

/**
 * Hunt 59 (r1, item 14): a field that saves on blur loses its text when the Settings modal closes
 * with Escape (unmounting fires no blur). Mark it dirty while typing and save the latest text on
 * unmount; blur clears the mark after its own save.
 */
export function useUnmountCommit() {
  const ref = useRef({ dirty: false, commit: null });
  useEffect(() => () => {
    const r = ref.current;
    if (!r.dirty || typeof r.commit !== 'function') return;
    r.dirty = false;
    try { r.commit(); } catch (_) {}
  }, []);
  return ref;
}

function GlobList({ label, value, onCommit, sample }) {
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => { setText(value.join('\n')); }, [value.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const pending = useUnmountCommit();
  pending.current.commit = () => onCommit(linesOf(text));
  return (
    <label style={{ display: 'block', marginTop: 8 }}>
      {label}
      <textarea rows={3} value={text} spellCheck={false} placeholder={sample} aria-label={label}
        onChange={(e) => { pending.current.dirty = true; setText(e.target.value); }} onBlur={() => { pending.current.dirty = false; onCommit(linesOf(text)); }}
        style={{ width: '100%', fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 12 }} />
    </label>
  );
}

// Hunt 50: a number field keeps what is typed as a draft. Saving (and so clamping) on every keystroke
// turned "16" into the minimum after the "1". A typed value is saved only once it is in range; blur or
// Enter saves the clamped value (or, with clamp off, puts back the saved one when it is out of range);
// an empty field puts back the saved value unless emptyValue is given. A spinner click or arrow key
// (an input event with no inputType) saves at once, as before.
export function numberDraftCommit(raw, { min = -Infinity, max = Infinity, integer = false, clamp = true, emptyValue } = {}) {
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return emptyValue === undefined ? null : emptyValue;
  let n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (integer && !Number.isInteger(n)) { if (!clamp) return null; n = Math.round(n); }
  if (n < min || n > max) { if (!clamp) return null; n = Math.min(max, Math.max(min, n)); }
  return n;
}

/** The value to save while typing (null: keep it as a draft). A step event saves at once. */
export function numberDraftLive(raw, opts = {}, isStep = false) {
  if (isStep) return numberDraftCommit(raw, opts);
  if (opts.live === false) return null;
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (opts.integer && !Number.isInteger(n)) return null;
  if (n < (opts.min ?? -Infinity) || n > (opts.max ?? Infinity)) return null;
  return n;
}

/** Hunt 51: what a live={false} field saves when it goes away (the modal closed with Escape) with an
 * edited draft still in it. null: nothing to save (no edit, an invalid draft, or the saved value). */
export function numberDraftUnmountCommit(raw, value, opts = {}, dirty = false) {
  if (!dirty || opts.live !== false) return null;
  const n = numberDraftCommit(raw, opts);
  return n === null || n === value ? null : n;
}

const fmtNum = (v) => (v == null || v === '' || (typeof v === 'number' && !Number.isFinite(v)) ? '' : String(v));

export function NumberDraftInput({ value, onCommit, min, max, integer = false, clamp = true, emptyValue, live = true, displayEmptyAs, ...rest }) {
  const shown = (v) => (displayEmptyAs !== undefined && v === displayEmptyAs ? '' : fmtNum(v));
  const [draft, setDraft] = useState(shown(value));
  const focused = useRef(false);
  const dirty = useRef(false); // typed since the last blur / Enter
  const latest = useRef(null);
  useEffect(() => { if (!focused.current) setDraft(shown(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const opts = { min, max, integer, clamp, emptyValue, live };
  const save = (n) => { if (n !== null && n !== value) onCommit(n); };
  const commitFinal = (raw) => {
    dirty.current = false;
    const n = numberDraftCommit(raw, opts);
    if (n === null) { setDraft(shown(value)); return; }
    setDraft(shown(n));
    save(n);
  };
  // Hunt 51: closing the modal (Escape) unmounts the field without a blur, so a live={false} draft
  // would be lost. Keep the latest draft in a ref and save a valid one on unmount.
  latest.current = { draft, value, opts, onCommit };
  useEffect(() => () => {
    const l = latest.current;
    if (!l) return;
    const n = numberDraftUnmountCommit(l.draft, l.value, l.opts, dirty.current);
    dirty.current = false;
    if (n !== null) { try { l.onCommit(n); } catch (_) {} }
  }, []);
  return (
    <input
      type="number"
      min={min}
      max={max}
      {...rest}
      value={draft}
      onFocus={(e) => { focused.current = true; if (rest.onFocus) rest.onFocus(e); }}
      onChange={(e) => {
        const raw = e.target.value;
        dirty.current = true;
        setDraft(raw);
        const ne = e.nativeEvent;
        save(numberDraftLive(raw, opts, !!ne && !ne.inputType));
      }}
      onBlur={(e) => { focused.current = false; commitFinal(e.target.value); }}
      onKeyDown={(e) => { if (!isComposingEvent(e)) { if (e.key === 'Enter') commitFinal(e.currentTarget.value); } if (rest.onKeyDown) rest.onKeyDown(e); }}
    />
  );
}

/**
 * Hunt 61: a text field whose saved value is trimmed. Saved (and so trimmed) on every keystroke, the
 * space of "Fira Code" vanished as it was typed. The draft keeps it; the trimmed text applies live.
 */
export function TrimDraftInput({ value, onCommit, ...rest }) {
  const saved = String(value || '');
  const [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft((d) => (d.trim() === saved ? d : saved)); }, [saved]);
  return (
    <input type="text" {...rest} value={draft}
      onChange={(e) => { const v = e.target.value; setDraft(v); if (v.trim() !== saved) onCommit(v.trim()); }}
      onBlur={() => setDraft(saved)} />
  );
}

export function EditorBehaviourCard({ settings, setSettings }) {
  const ed = normalizeEditorPrefs(settings.editorPrefs);
  const term = normalizeTerminalPrefs(settings.terminalPrefs);
  // Hunt 59 (r1, item 14): updaters read the newest settings, so several fields saved together on
  // unmount (Escape) do not overwrite each other with the snapshot they were drawn from.
  const patchEd = (p) => setSettings((s) => ({ ...s, editorPrefs: normalizeEditorPrefs({ ...normalizeEditorPrefs(s.editorPrefs), ...p }) }));
  const patchTerm = (p) => setSettings((s) => ({ ...s, terminalPrefs: normalizeTerminalPrefs({ ...normalizeTerminalPrefs(s.terminalPrefs), ...p }) }));
  const [rulers, setRulers] = useState(ed.rulers.join(', '));
  useEffect(() => { setRulers(ed.rulers.join(', ')); }, [ed.rulers.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  const rulersOf = (text) => text.split(/[,\s]+/).filter(Boolean).map(Number);
  const rulersPending = useUnmountCommit();
  rulersPending.current.commit = () => patchEd({ rulers: rulersOf(rulers) });

  return (
    <div className="settings-card" data-testid="editor-behaviour-card">
      <h3><Icon name="Code" size={14} /> Code editor and terminal</h3>
      <p className="muted" style={{ margin: '0 0 8px' }}>Cursor, whitespace, rulers, saving and the terminal. Import &amp; Migrate can copy these from VS Code.</p>
      <div className="typo-size-row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <label>
          Cursor
          <select value={ed.cursorStyle} onChange={(e) => patchEd({ cursorStyle: e.target.value })} aria-label="Editor cursor style">
            <option value="line">Line</option>
            <option value="line-thin">Thin line</option>
            <option value="block">Block</option>
            <option value="block-outline">Block outline</option>
            <option value="underline">Underline</option>
            <option value="underline-thin">Thin underline</option>
          </select>
        </label>
        <label>
          Blinking
          <select value={ed.cursorBlinking} onChange={(e) => patchEd({ cursorBlinking: e.target.value })} aria-label="Editor cursor blinking">
            <option value="blink">Blink</option>
            <option value="smooth">Smooth</option>
            <option value="phase">Phase</option>
            <option value="expand">Expand</option>
            <option value="solid">Solid</option>
          </select>
        </label>
        <label>
          Show whitespace
          <select value={ed.renderWhitespace} onChange={(e) => patchEd({ renderWhitespace: e.target.value })} aria-label="Show whitespace">
            <option value="selection">In selection</option>
            <option value="boundary">Between words</option>
            <option value="trailing">Trailing</option>
            <option value="all">All</option>
            <option value="none">None</option>
          </select>
        </label>
        <label>
          Rulers
          <input value={rulers} onChange={(e) => { rulersPending.current.dirty = true; setRulers(e.target.value); }} placeholder="80, 120" aria-label="Rulers (columns)" style={{ width: 90, display: 'block' }}
            onBlur={() => { rulersPending.current.dirty = false; patchEd({ rulers: rulersOf(rulers) }); }} />
        </label>
      </div>
      <div className="typo-size-row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
        <label>
          Auto save
          <select value={ed.autoSave} onChange={(e) => patchEd({ autoSave: e.target.value })} aria-label="Auto save">
            <option value="off">Off</option>
            <option value="afterDelay">After a pause</option>
            <option value="onFocusChange">When the editor loses focus</option>
            <option value="onWindowChange">When the window loses focus</option>
          </select>
        </label>
        {ed.autoSave === 'afterDelay' && (
          <label>
            Pause (ms)
            <NumberDraftInput min={200} max={60000} step={100} integer value={ed.autoSaveDelay} onCommit={(n) => patchEd({ autoSaveDelay: n })} aria-label="Auto save pause in milliseconds" style={{ width: 90 }} />
          </label>
        )}
      </div>
      <label className="check" style={{ marginTop: 6 }}>
        <input type="checkbox" checked={ed.formatOnSave} onChange={(e) => patchEd({ formatOnSave: e.target.checked })} />
        Format the file when saving (when its language has a formatter)
      </label>
      <GlobList label="Hide from the file tree, Quick Open and project search" value={ed.filesExclude} sample={'**/.DS_Store\n**/*.pyc'} onCommit={(list) => patchEd({ filesExclude: list })} />
      <GlobList label="Leave out of project search" value={ed.searchExclude} sample={'**/dist\n**/*.min.js'} onCommit={(list) => patchEd({ searchExclude: list })} />
      <div className="typo-size-row" style={{ flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
        <label>
          Terminal font
          <TrimDraftInput value={term.fontFamily} placeholder="Same as the code font" onCommit={(v) => patchTerm({ fontFamily: v })} aria-label="Terminal font" style={{ width: 170 }} />
        </label>
        <label>
          Size
          <NumberDraftInput min={8} max={32} step={0.5} value={term.fontSize} displayEmptyAs={0} emptyValue={0} placeholder="Auto" onCommit={(n) => patchTerm({ fontSize: n })} aria-label="Terminal font size" style={{ width: 70 }} />
        </label>
        <label>
          Terminal cursor
          <select value={term.cursorStyle} onChange={(e) => patchTerm({ cursorStyle: e.target.value })} aria-label="Terminal cursor style">
            <option value="block">Block</option>
            <option value="bar">Bar</option>
            <option value="underline">Underline</option>
          </select>
        </label>
        <label>
          Default shell
          <TrimDraftInput value={term.defaultProfile} placeholder="System shell" onCommit={(v) => patchTerm({ defaultProfile: v })} aria-label="Default terminal shell" style={{ width: 130 }} />
        </label>
      </div>
      <label className="check" style={{ marginTop: 6 }}>
        <input type="checkbox" checked={term.cursorBlink} onChange={(e) => patchTerm({ cursorBlink: e.target.checked })} />
        Blinking terminal cursor
      </label>
    </div>
  );
}
