import React, { useEffect, useRef, useState } from 'react';

// Terminal Cmd-K (Cursor parity): a small box over the terminal. Type what you want in plain
// English, Enter asks the model (electron/ide/terminal-cmdk.js) for one command for this shell and
// OS, the command shows here for review (and can be edited), Enter again types it into the
// terminal at the prompt — it never runs by itself. Esc closes the box.
export function TerminalCmdK({ context, onInsert, onClose, Icon }) {
  const [query, setQuery] = useState('');
  const [asked, setAsked] = useState(''); // the request the shown command answers
  const [command, setCommand] = useState('');
  const [risky, setRisky] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef(null);
  const cmdRef = useRef(null);
  const reqRef = useRef('');

  useEffect(() => { setTimeout(() => inputRef.current && inputRef.current.focus(), 0); }, []);
  // Closing (or unmounting) while a request runs cancels it.
  useEffect(() => () => {
    if (reqRef.current && window.autobot && window.autobot.ideTerminalSuggestCancel) window.autobot.ideTerminalSuggestCancel(reqRef.current).catch(() => {});
  }, []);

  const ask = async () => {
    const q = query.trim();
    if (!q || busy || !window.autobot || !window.autobot.ideTerminalSuggest) return;
    const requestId = 'tcmdk-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    reqRef.current = requestId;
    setBusy(true);
    setError('');
    setCommand('');
    try {
      const ctx = typeof context === 'function' ? context() : (context || {});
      const r = await window.autobot.ideTerminalSuggest({ requestId, instruction: q, ...ctx });
      if (reqRef.current !== requestId) return;
      if (r && r.ok && r.command) {
        setCommand(r.command);
        setRisky(!!r.risky);
        setAsked(q);
        setTimeout(() => cmdRef.current && cmdRef.current.focus(), 0);
      } else if (!(r && r.canceled)) {
        setError((r && r.error) || 'No command came back. Try saying it another way.');
      }
    } catch (e) {
      setError(String((e && e.message) || e));
    } finally {
      if (reqRef.current === requestId) { reqRef.current = ''; setBusy(false); }
    }
  };

  const insert = () => {
    // Typed at the prompt as a paste: line breaks become spaces and control characters are dropped, so it cannot run by itself.
    const c = command.replace(/[\r\n]+/g, ' ').replace(/[\x00-\x1f\x7f]/g, '').trim();
    if (!c) return;
    onInsert(c);
  };

  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // A shown command for this same request: Enter types it in. A new request: ask again.
      if (command && (e.target === cmdRef.current || query.trim() === asked)) insert();
      else ask();
    }
  };

  return (
    <div className="ide-term-cmdk" role="dialog" aria-label="Generate a terminal command" onKeyDown={onKey}>
      <div className="ide-term-cmdk-row">
        {Icon ? <Icon name="Sparkles" size={12} /> : null}
        <input
          ref={inputRef}
          className="ide-term-cmdk-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Describe a command, for example: find files over 100 MB here"
          aria-label="Describe the command"
          spellCheck={false}
          maxLength={1000}
        />
        <button type="button" className="ide-icon-btn" title="Close (Esc)" aria-label="Close" onClick={onClose}>×</button>
      </div>
      {busy && <div className="ide-term-cmdk-note">Writing the command…</div>}
      {error && !busy && <div className="ide-term-cmdk-note err" role="alert">{error}</div>}
      {command && !busy && (
        <>
          <input
            ref={cmdRef}
            className="ide-term-cmdk-cmd"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            aria-label="Command to insert"
            spellCheck={false}
          />
          {risky && <div className="ide-term-cmdk-note warn" role="alert">Check this command carefully: it can delete data or change your system.</div>}
          <div className="ide-term-cmdk-foot">
            <span className="ide-term-cmdk-hint">Enter types it at the prompt. It does not run until you press Enter in the terminal.</span>
            <button type="button" className="ide-mini-action" onClick={insert}>Insert</button>
          </div>
        </>
      )}
    </div>
  );
}
