import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Icon } from '../Icon.jsx';
import { renderMarkdown, copyTextToClipboard, cleanErr } from '../../utils/appHelpers.jsx';
import { isMarkdownPath, isHtmlPath, resolveAgainstCwd } from '../../utils/linkAndFileHelpers.js';

export function DocPreviewPane({ target, cwd = '', onOpenInIde, onOpenBrowser, onNotice }) {
  const rawPath = (target && target.path) ? String(target.path) : '';
  const resolvedPath = resolveAgainstCwd(rawPath, cwd);
  const baseName = resolvedPath.split(/[\\/]/).pop() || rawPath || 'Document';
  const isMd = isMarkdownPath(resolvedPath);

  const [mode, setMode] = useState(isMd ? 'rendered' : 'raw');
  const [loading, setLoading] = useState(false);
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  // Rendered once per text: renderMarkdown takes a fresh nonce each call, so calling it inline replaced
  // the whole preview DOM on every render of the pane (hunt 57 item 8).
  const mdHtml = useMemo(() => (isMd && mode === 'rendered' ? renderMarkdown(content) : ''), [isMd, mode, content]);

  // Hunt 50: switching files quickly let a slow read of the old file land last (its text under the new
  // name) and an early finish clear the spinner of the newer read. Only the latest request counts.
  const loadSeq = useRef(0);
  useEffect(() => () => { loadSeq.current += 1; }, []); // a read that ends after the pane closed sets nothing

  const loadFile = useCallback(async () => {
    const seq = ++loadSeq.current;
    const current = () => seq === loadSeq.current;
    // A preview tab can come back after a restart without its file (item 92 round 9, 5 Dec): that is an
    // empty pane, not a failure, so it says so plainly instead of drawing the red "Could not preview" card.
    // The latest request owns the spinner: an empty or unreadable one also ends an older read's spinner.
    setLoading(!!(resolvedPath && window.autobot && window.autobot.ideReadFile));
    if (!resolvedPath) {
      setError('');
      setContent('');
      return;
    }
    if (!window.autobot || !window.autobot.ideReadFile) {
      setError('No file selected.');
      return;
    }
    setError('');
    try {
      const r = await window.autobot.ideReadFile({ path: resolvedPath });
      if (!current()) return;
      if (!r || !r.ok) {
        setError(cleanErr((r && r.error) || `Could not open ${rawPath || resolvedPath}`));
        setContent('');
      } else if (r.binary) {
        setError('Binary file cannot be previewed as text.');
        setContent('');
      } else {
        setContent(String(r.content || ''));
      }
    } catch (e) {
      if (current()) setError(cleanErr(e && e.message ? e.message : String(e)));
    } finally {
      if (current()) setLoading(false);
    }
  }, [resolvedPath, rawPath]);

  useEffect(() => {
    setMode(isMarkdownPath(resolvedPath) ? 'rendered' : 'raw');
    loadFile();
  }, [resolvedPath, target?.at, loadFile]);

  const handleCopy = async () => {
    if (!content) return;
    const ok = await copyTextToClipboard(content).catch(() => false);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
      if (onNotice) onNotice(`Copied ${baseName} to clipboard.`);
    }
  };

  return (
    <div className="doc-preview-pane" data-testid="doc-preview-pane">
      <div className="doc-preview-head">
        <div className="doc-preview-meta" title={resolvedPath}>
          <Icon name="File" size={14} />
          <span className="doc-preview-name">{baseName}</span>
          <span className="doc-preview-path">{resolvedPath}</span>
        </div>
        <div className="doc-preview-actions">
          {isMd && (
            <div className="doc-preview-seg" role="group" aria-label="View mode">
              <button
                type="button"
                className={'btn-mini' + (mode === 'rendered' ? ' active' : '')}
                onClick={() => setMode('rendered')}
              >
                Rendered
              </button>
              <button
                type="button"
                className={'btn-mini' + (mode === 'raw' ? ' active' : '')}
                onClick={() => setMode('raw')}
              >
                Raw
              </button>
            </div>
          )}
          {isHtmlPath(resolvedPath) && onOpenBrowser && (
            <button type="button" className="btn-mini" onClick={() => onOpenBrowser(resolvedPath)} title="Open HTML in built-in Browser">
              <Icon name="Globe" size={12} /> Browser
            </button>
          )}
          {onOpenInIde && (
            <button type="button" className="btn-mini" onClick={() => onOpenInIde(resolvedPath, target?.line || null)} title="Open in Monaco IDE Editor">
              <Icon name="Code" size={12} /> IDE
            </button>
          )}
          <button type="button" className="btn-mini" onClick={handleCopy} disabled={!content} title="Copy file contents">
            <Icon name={copied ? 'Check' : 'Copy'} size={12} /> {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" className="icon-btn" onClick={loadFile} title="Reload from disk">
            <Icon name="Refresh" size={13} />
          </button>
        </div>
      </div>

      <div className="doc-preview-body">
        {loading && (
          <div className="env-empty"><Icon name="Spinner" size={14} className="spin" /> Opening {baseName}…</div>
        )}
        {!loading && !resolvedPath && (
          <div className="env-empty" data-testid="doc-preview-empty">No file selected.</div>
        )}
        {!loading && resolvedPath && error && (
          <div className="doc-preview-error">
            <Icon name="Warning" size={15} />
            <div>
              <div className="doc-preview-error-title">Could not preview {baseName}</div>
              <div className="doc-preview-error-msg">{error}</div>
            </div>
          </div>
        )}
        {!loading && resolvedPath && !error && (mode === 'rendered' && isMd ? (
          <div className="md doc-preview-md" dangerouslySetInnerHTML={{ __html: mdHtml }} />
        ) : (
          <pre className="doc-preview-raw"><code>{content || '(empty file)'}</code></pre>
        ))}
      </div>
    </div>
  );
}
