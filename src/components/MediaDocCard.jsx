import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon.jsx';
import { onActivateKey } from '../utils/a11y.js';
import { pathToFileUrl } from './mediaFileUrl.mjs';
import { isComposingEvent } from '../utils/imeGuard.js';
import { fmtNumber } from '../utils/intl.js';
import { createLatestGate } from '../utils/r0-hunt59.js';

const secs1 = (n) => `${fmtNumber(Number(n) || 0, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}s`;

const MEDIA_DOC_FILE_RE = /(?:^|[\s"'`(])([^\s"'`()<>]+\.(?:png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav|ogg|m4a|pdf|docx|xlsx|xls|csv|pptx|zip|tar\.gz|tgz))(?=$|[\s"'`),.;!?])/gi;
const STUDIO_TOOLS = new Set([
  'GenerateImage', 'create_image',
  'EditImage', 'edit_image',
  'GenerateVideo', 'generate_video',
  'EditVideo', 'edit_video',
  'GenerateDocument', 'generate_document', 'ReadDocument', 'read_document',
  'browser_screenshot', 'computer_screenshot',
]);

function classifyExt(filePath) {
  const lower = String(filePath || '').toLowerCase();
  if (/\.(png|jpe?g|webp|gif|svg|bmp|ico)$/.test(lower)) return 'image';
  if (/\.(mp4|webm|mov)$/.test(lower)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|flac)$/.test(lower)) return 'audio';
  if (/\.(xlsx|xls|xlsm|csv|tsv|ods)$/.test(lower)) return 'spreadsheet';
  if (/\.pdf$/.test(lower)) return 'pdf';
  if (/\.docx$/.test(lower)) return 'docx';
  if (/\.pptx$/.test(lower)) return 'pptx';
  if (/\.(zip|tar\.gz|tgz)$/.test(lower)) return 'archive';
  return 'document';
}

export function extractMediaDocTargets({ tools = [], content = '' } = {}) {
  const byKey = new Map();
  const out = [];
  const normKey = (p) => String(p || '').trim().replace(/^file:\/\//, '').replace(/\\/g, '/').replace(/^\.\//, '');
  const pushPath = (p, hintTool = '', extra = {}) => {
    const clean = String(p || '').trim().replace(/^file:\/\//, '');
    if (!clean || /^https?:\/\//i.test(clean) || /^data:/i.test(clean)) return;
    const n = normKey(clean);
    const leaf = n.split('/').pop() || n;
    // Deduplicate relative vs. absolute paths pointing to the same file or duplicate result cards
    const existing = byKey.get(n) || [...byKey.values()].find((item) => item.norm === n || (item.norm.endsWith('/' + n) || n.endsWith('/' + item.norm)) || (item.leaf === leaf && item.hintTool === hintTool));
    if (existing) {
      if (clean.length > existing.path.length) existing.path = clean;
      if (extra.previewDataUrl && !existing.previewDataUrl) existing.previewDataUrl = extra.previewDataUrl;
      if (extra.cachePath && !existing.cachePath) existing.cachePath = extra.cachePath;
      if (extra.model && !existing.model) existing.model = extra.model;
      if (extra.width && !existing.width) existing.width = extra.width;
      if (extra.height && !existing.height) existing.height = extra.height;
      return;
    }
    const entry = {
      path: clean,
      norm: n,
      leaf,
      kind: classifyExt(clean),
      hintTool,
      previewDataUrl: extra.previewDataUrl || '',
      cachePath: extra.cachePath || '',
      model: extra.model || '',
      width: extra.width || 0,
      height: extra.height || 0,
    };
    byKey.set(n, entry);
    out.push(entry);
  };

  for (const t of tools || []) {
    if (!t) continue;
    const name = String(t.name || '');
    const args = t.args || {};
    if (STUDIO_TOOLS.has(name)) {
      let yieldedFromResult = false;
      if (t.result && typeof t.result === 'string') {
        try {
          const parsed = JSON.parse(t.result);
          const meta = {
            previewDataUrl: parsed && parsed.previewDataUrl ? String(parsed.previewDataUrl) : '',
            cachePath: parsed && parsed.cachePath ? String(parsed.cachePath) : '',
            model: parsed && parsed.model ? String(parsed.model) : '',
            width: parsed && parsed.width ? Number(parsed.width) : 0,
            height: parsed && parsed.height ? Number(parsed.height) : 0,
          };
          if (parsed && parsed.path) { pushPath(parsed.path, name, meta); yieldedFromResult = true; }
          if (parsed && parsed.contact_sheet) { pushPath(parsed.contact_sheet, name, meta); yieldedFromResult = true; }
          if (Array.isArray(parsed && parsed.files)) {
            parsed.files.forEach((f, idx) => { pushPath(f, name, idx === 0 ? meta : {}); yieldedFromResult = true; });
          }
        } catch (_) {
          let m;
          const re = new RegExp(MEDIA_DOC_FILE_RE.source, 'gi');
          while ((m = re.exec(t.result))) {
            pushPath(m[1], name);
            yieldedFromResult = true;
          }
        }
      }
      // A failed call made nothing: no card for the path it was asked to write.
      const failed = t.isError === true || t.status === 'error' || /^\s*(Error|Tool error)\b/i.test(String(t.result || ''));
      if (!yieldedFromResult && !failed) {
        if (args.output_path) pushPath(args.output_path, name);
        else if (args.path) pushPath(args.path, name);
      }
    } else if (name === 'Write' && args.path) {
      if (/\.(svg|csv|pdf|docx|xlsx|pptx|zip)$/i.test(args.path)) pushPath(args.path, name);
    }
  }

  if (typeof content === 'string' && content) {
    let m;
    const re = new RegExp(MEDIA_DOC_FILE_RE.source, 'gi');
    while ((m = re.exec(content))) {
      // Only surface explicit paths with a slash or generated output names so generic prose like `logo.png` without location doesn't spam.
      if (m[1].includes('/') || m[1].includes('\\')) pushPath(m[1]);
    }
  }
  return out.slice(0, 8);
}

const AI_EDIT_MODELS = [
  { id: 'auto', label: 'Auto (Best AI)' },
  { id: 'grok-2-image', label: 'xAI Grok 2 Image' },
  { id: 'imagen-4.0-generate-001', label: 'Google Imagen 4' },
  { id: 'gemini-2.5-flash-image', label: 'Gemini 2.5 Flash Image' },
  { id: 'gpt-image-1', label: 'OpenAI GPT-Image-1' },
  { id: 'flux-1.1-pro', label: 'Flux 1.1 Pro' },
  { id: 'flux-1-schnell', label: 'Flux 1 Schnell (Free AI)' },
  { id: 'flux-realism', label: 'Flux Realism' },
  { id: 'flux-anime', label: 'Flux Anime' },
  { id: 'flux-3d', label: 'Flux 3D' },
];

export function MediaModelPicker({
  models = [],
  value = 'auto',
  onChange,
  onConfigure,
  unconfiguredLabel = 'Needs API Key',
  testIdPrefix = 'media-model',
  compact = false,
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Live status from the studio's model check (media-verify.js); falls back to the key-present flag.
  const badgeText = (m) => {
    const st = m.verify && m.verify.status;
    if (st === 'ok' || st === 'replaced') return 'Verified' + (m.badge ? ` · ${m.badge}` : '');
    if (st === 'free') return 'Free' + (m.badge ? ` · ${m.badge}` : '');
    if (st === 'local') return 'Offline' + (m.badge ? ` · ${m.badge}` : '');
    if (st === 'unverified') return 'Key saved' + (m.badge ? ` · ${m.badge}` : '');
    if (st === 'noquota') return 'No quota on this key';
    return 'Available' + (m.badge ? ` · ${m.badge}` : '');
  };
  const badgeTip = (m) => (m.verify && m.verify.detail) || '';
  const activeEntry = models.find((m) => m.id === value && m.available !== false)
    || models.find((m) => m.id === 'auto')
    || models.find((m) => m.available !== false)
    || models[0]
    || { id: 'auto', label: 'Auto (Best Available AI)', badge: 'Auto', available: true };

  return (
    <div ref={rootRef} className={'media-model-picker' + (compact ? ' is-compact' : '')} data-testid={`${testIdPrefix}-picker`}>
      <button
        type="button"
        className="media-model-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid={`${testIdPrefix}-trigger`}
      >
        <span className="media-model-trigger-label">{activeEntry.label}</span>
        <span className={'media-model-badge ' + ((activeEntry.verify && (activeEntry.verify.status === 'unverified' || activeEntry.verify.status === 'noquota')) ? 'is-warn' : 'is-ok')} title={badgeTip(activeEntry)}>{badgeText(activeEntry)}</span>
        <Icon name="ChevronDown" size={13} />
      </button>

      {open && (
        <div className="media-model-menu" role="listbox" data-testid={`${testIdPrefix}-menu`}>
          {models.map((m) => {
            const available = m.available !== false;
            const selected = available && activeEntry.id === m.id;
            return (
              <div
                key={m.id}
                role="option"
                aria-selected={selected}
                aria-disabled={!available}
                data-model-id={m.id}
                data-available={available ? 'true' : 'false'}
                className={
                  'media-model-option'
                  + (selected ? ' is-selected' : '')
                  + (!available ? ' is-disabled' : '')
                }
                tabIndex={available ? 0 : -1}
                onKeyDown={onActivateKey(() => { if (!available) return; if (onChange) onChange(m.id); setOpen(false); })}
                onClick={() => {
                  if (!available) return;
                  if (onChange) onChange(m.id);
                  setOpen(false);
                }}
                title={available
                  ? `${m.label} (${m.provider || 'Ready'})`
                  : `${m.label} requires ${m.requiredKeyLabel || 'an API key'} — click Configure to add it in Settings`}
              >
                <div className="media-model-option-main">
                  <span className="media-model-check" aria-hidden="true">
                    {selected ? <Icon name="Check" size={12} /> : (!available ? <Icon name="Lock" size={11} /> : null)}
                  </span>
                  <div className="media-model-option-text">
                    <div className="media-model-option-title">{m.label}</div>
                    <div className="media-model-option-sub">
                      {m.provider || ''}{!available && m.verify && /rejected|retired|offline|unavailable/.test(m.verify.status) ? ` · ${m.verify.detail}` : (!available && m.requiredKeyLabel ? ` · Requires ${m.requiredKeyLabel}` : '')}
                    </div>
                  </div>
                </div>
                <div className="media-model-option-right">
                  {available ? (
                    <span className={'media-model-badge ' + ((m.verify && (m.verify.status === 'unverified' || m.verify.status === 'noquota')) ? 'is-warn' : 'is-ok')} title={badgeTip(m)}>
                      {badgeText(m)}
                    </span>
                  ) : (
                    <>
                      <span className="media-model-badge is-needs" title={badgeTip(m)}>{m.statusLabel || unconfiguredLabel}</span>
                      <button
                        type="button"
                        className="media-model-config-btn"
                        data-testid={`configure-media-key-${m.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpen(false);
                          if (onConfigure) onConfigure(m.configKeyId || '');
                        }}
                      >
                        <Icon name="Settings" size={11} /> Config →
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function MediaDocCard({ target, cwd, onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey, onAnimateImage, onDelete }) {
  const propFilePath = typeof target === 'string' ? target : target.path;
  const propCachePath = typeof target === 'object' ? (target.cachePath || '') : '';
  const propPreview = typeof target === 'object' ? (target.previewDataUrl || '') : '';
  const propModel = typeof target === 'object' ? (target.model || '') : '';

  const [activePath, setActivePath] = useState(propFilePath);
  const [activeCachePath, setActiveCachePath] = useState(propCachePath);
  const [activePreview, setActivePreview] = useState(propPreview);
  const [activeModel, setActiveModel] = useState(propModel);
  const [historyStack, setHistoryStack] = useState([]);

  const [info, setInfo] = useState(null);
  const [missing, setMissing] = useState(false); // the file was never made (a failed tool, or a path named in prose)
  const [status, setStatus] = useState('');
  const [zoomOpen, setZoomOpen] = useState(false);
  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [aiEditPrompt, setAiEditPrompt] = useState('');
  const [aiEditModel, setAiEditModel] = useState('auto');
  const [catalogModels, setCatalogModels] = useState(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [slideIdx, setSlideIdx] = useState(0);
  const [showPdfEmbed, setShowPdfEmbed] = useState(false);
  const [videoTime, setVideoTime] = useState(0);
  const [videoDur, setVideoDur] = useState(0);
  const videoRef = useRef(null);

  useEffect(() => {
    setActivePath(propFilePath);
    setActiveCachePath(propCachePath);
    setActivePreview(propPreview);
    setActiveModel(propModel);
    setHistoryStack([]);
  }, [propFilePath, propCachePath]);

  const kind = (typeof target === 'object' && target.kind && activePath === propFilePath) ? target.kind : classifyExt(activePath);
  const fileName = String(activePath || '').split(/[\\/]/).pop() || activePath;
  const isSvg = /\.svg$/i.test(String(activePath || ''));

  // Hunt 59: an edit, a Revert or a quick change starts a new inspect while the last one runs; only the
  // newest answer may set the card (an older one showed the previous file's pixels under the new name).
  const inspectGateRef = useRef(null);
  if (!inspectGateRef.current) inspectGateRef.current = createLatestGate();
  const inspect = (p = activePath, cp = activeCachePath) => {
    if (!window.autobot || typeof window.autobot.studioInspect !== 'function') return;
    const gate = inspectGateRef.current;
    const n = gate.next();
    window.autobot.studioInspect({ path: p, cachePath: cp, cwd }).then((r) => {
      if (!gate.isLatest(n)) return;
      if (r && r.ok) { setInfo(r); setMissing(false); }
      else if (r && /File not found/i.test(String(r.error || '')) && !activePreview) setMissing(true);
    }).catch(() => {});
  };

  useEffect(() => {
    inspect(activePath, activeCachePath);
  }, [activePath, activeCachePath, cwd]);

  useEffect(() => {
    if (!editDrawerOpen) return undefined;
    if (!window.autobot || typeof window.autobot.mediaStudioCatalog !== 'function') return undefined;
    const loadInlineCatalog = () => {
      window.autobot.mediaStudioCatalog({ cwd }).then((res) => {
        if (res && res.ok && Array.isArray(res.imageModels)) {
          setCatalogModels(res.imageModels);
          setAiEditModel((prev) => {
            if (prev === 'auto') return prev;
            const hit = res.imageModels.find((m) => m.id === prev);
            return hit && hit.available === false ? 'auto' : prev;
          });
        }
      }).catch(() => {});
    };
    if (!catalogModels) loadInlineCatalog();
    window.addEventListener('akron:media-keys-updated', loadInlineCatalog);
    return () => window.removeEventListener('akron:media-keys-updated', loadInlineCatalog);
  }, [editDrawerOpen, catalogModels, cwd]);

  const imgSrc = (info && (info.dataUrl || info.fileUrl)) || activePreview || (activeCachePath ? pathToFileUrl(activeCachePath) : '');

  const runAction = async (action, extra = {}) => {
    if (!window.autobot || typeof window.autobot.studioAction !== 'function') return;
    setStatus('Working…');
    try {
      const payload = { action, path: activePath, cachePath: activeCachePath, cwd, ...extra };
      if (action === 'copy_image' && !payload.dataUrl && imgSrc) {
        payload.dataUrl = imgSrc;
      }
      const r = await window.autobot.studioAction(payload);
      if (r && r.canceled) { setStatus(''); return; }
      if (r && r.ok) {
        if (r.copied) {
          setStatus('Copied image to clipboard');
          setTimeout(() => setStatus((s) => (s === 'Copied image to clipboard' ? '' : s)), 2400);
          return;
        }
        // In-place live preview update when an image/video edit produces a new file
        if (r.path && ['remove_background', 'upscale', 'resize', 'ai_edit', 'to_gif'].includes(action)) {
          setHistoryStack((prev) => [...prev, { path: activePath, cachePath: activeCachePath, preview: activePreview, model: activeModel, info }]);
          setActivePath(r.path);
          if (r.cachePath) setActiveCachePath(r.cachePath);
          if (r.previewDataUrl) setActivePreview(r.previewDataUrl);
          if (r.model) setActiveModel(r.model);
          setInfo((prev) => ({
            ...(prev || {}),
            ok: true,
            path: r.path,
            name: r.path.split(/[\\/]/).pop(),
            width: r.width || (prev && prev.width) || 0,
            height: r.height || (prev && prev.height) || 0,
            size: r.size || (prev && prev.size) || 0,
            dataUrl: r.previewDataUrl || (prev && prev.dataUrl) || '',
            fileUrl: r.fileUrl || pathToFileUrl(r.path),
          }));
          if (action === 'ai_edit') setEditDrawerOpen(false);
          setStatus(`Updated in-place → ${r.path.split(/[\\/]/).pop()}`);
          return;
        }
        setStatus(r.path ? `Saved: ${r.path.split(/[\\/]/).pop()}` : 'Done');
        if (r.path && onPromptAction && !['saveAs', 'reveal', 'remove_background', 'upscale', 'resize', 'ai_edit'].includes(action)) {
          onPromptAction(`Created ${r.path}`);
        }
      } else {
        setStatus((r && r.error) || 'Failed');
      }
    } catch (e) {
      setStatus(e && e.message ? e.message : 'Error');
    }
  };

  const handleRevert = () => {
    if (!historyStack.length) return;
    const prev = historyStack[historyStack.length - 1];
    setHistoryStack((s) => s.slice(0, -1));
    setActivePath(prev.path);
    setActiveCachePath(prev.cachePath);
    setActivePreview(prev.preview);
    setActiveModel(prev.model);
    if (prev.info) setInfo(prev.info);
    setStatus('Reverted');
  };

  const extLabel = (fileName.split('.').pop() || kind).toUpperCase();
  const sizeLabel = info && info.size ? `${fmtNumber(Math.round(info.size / 1024) || 1)} KB` : (typeof target === 'object' && target.size ? `${fmtNumber(Math.round(target.size / 1024) || 1)} KB` : '');
  const dimsLabel = (info && info.width && info.height)
    ? `${info.width}×${info.height} · `
    : (typeof target === 'object' && target.width && target.height ? `${target.width}×${target.height} · ` : '');

  // No card for a file that does not exist: "I couldn't create ~/x/shop.png" showed one
  // with Copy, Edit and Upscale buttons for an image that was never made (2 Dec 2026).
  if (missing) return null;

  return (
    <div className="media-doc-card" data-media-kind={kind}>
      <div className="media-doc-head">
        <div className="media-doc-title-wrap">
          <span className="media-doc-badge">{extLabel}</span>
          <span className="media-doc-title" title={activePath}>{fileName}</span>
        </div>
        <span className="media-doc-meta">
          {activeModel ? `${activeModel} · ` : ''}
          {dimsLabel}
          {info && info.pageCount ? `${info.pageCount}p · ` : ''}
          {info && info.slideCount ? `${info.slideCount} slides · ` : ''}
          {info && info.duration ? `${secs1(info.duration)} · ` : ''}
          {sizeLabel}
        </span>
      </div>

      {kind === 'image' && imgSrc && (
        <div className="media-doc-img-wrap" onClick={() => setZoomOpen(true)} title="Click to zoom" role="button" tabIndex={0} onKeyDown={onActivateKey(() => setZoomOpen(true))}>
          <img src={imgSrc} alt={fileName} />
        </div>
      )}

      {kind === 'video' && (
        <>
          <video
            ref={videoRef}
            className="media-doc-video"
            controls
            playsInline
            src={(info && info.fileUrl) || pathToFileUrl(activePath)}
            onLoadedMetadata={(e) => setVideoDur(e.currentTarget.duration || 0)}
            onTimeUpdate={(e) => setVideoTime(e.currentTarget.currentTime || 0)}
          />
          {videoDur > 0 && (
            <div className="media-doc-scrubber">
              <span>{secs1(videoTime)}</span>
              <input aria-label="Video position"
                type="range"
                min={0}
                max={videoDur}
                step={0.05}
                value={videoTime}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  setVideoTime(t);
                  if (videoRef.current) videoRef.current.currentTime = t;
                }}
              />
              <span>{secs1(videoDur)}</span>
            </div>
          )}
        </>
      )}

      {kind === 'audio' && (
        <audio
          className="media-doc-audio"
          controls
          src={(info && info.fileUrl) || pathToFileUrl(activePath)}
        />
      )}

      {kind === 'spreadsheet' && info && Array.isArray(info.sheets) && info.sheets.length > 0 && (
        <>
          {info.sheets.length > 1 && (
            <div className="media-doc-tabs">
              {info.sheets.map((s, idx) => (
                <button key={s.name} type="button" className={'media-doc-tab' + (idx === sheetIdx ? ' on' : '')} onClick={() => setSheetIdx(idx)}>
                  {s.name}
                </button>
              ))}
            </div>
          )}
          {(() => {
            const sh = info.sheets[sheetIdx] || info.sheets[0];
            if (!sh) return null;
            return (
              <div className="media-doc-table-wrap">
                <table className="media-doc-table">
                  {sh.headers && sh.headers.length > 0 && (
                    <thead>
                      <tr>{sh.headers.map((h, i) => <th key={i}>{String(h)}</th>)}</tr>
                    </thead>
                  )}
                  <tbody>
                    {(sh.rows || []).slice(0, 50).map((row, ri) => (
                      <tr key={ri}>{(row || []).map((cell, ci) => <td key={ci}>{String(cell == null ? '' : cell)}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </>
      )}

      {kind === 'pdf' && info && (
        showPdfEmbed && info.fileUrl ? (
          <iframe className="media-doc-pdf-frame" src={info.fileUrl} title={fileName} />
        ) : (
          <div className="media-doc-preview-box">{String(info.text || info.markdown || '').slice(0, 1200) || '(PDF loaded)'}</div>
        )
      )}

      {kind === 'docx' && info && (
        <div className="media-doc-preview-box">{String(info.markdown || info.text || '').slice(0, 1400)}</div>
      )}

      {kind === 'pptx' && info && Array.isArray(info.slides) && info.slides.length > 0 && (
        <>
          <div className="media-doc-tabs">
            {info.slides.map((s, idx) => (
              <button key={idx} type="button" className={'media-doc-tab' + (idx === slideIdx ? ' on' : '')} onClick={() => setSlideIdx(idx)}>
                Slide {s.slideNumber}
              </button>
            ))}
          </div>
          {(() => {
            const sl = info.slides[slideIdx] || info.slides[0];
            if (!sl) return null;
            return (
              <div className="media-doc-preview-box">
                <strong>{sl.title}</strong>
                {sl.body && sl.body.length > 0 && `\n${sl.body.map((b) => `• ${b}`).join('\n')}`}
                {sl.notes && `\n\nNotes: ${sl.notes}`}
              </div>
            );
          })()}
        </>
      )}

      {kind === 'archive' && info && Array.isArray(info.entries) && (
        <div className="media-doc-preview-box">
          {info.entries.slice(0, 40).map((e) => `${e.isDirectory ? '📁' : '📄'} ${e.path}${e.isDirectory ? '' : ` (${e.size}b)`}`).join('\n')}
        </div>
      )}

      {status && <div className="media-doc-meta">{status}</div>}

      {kind === 'image' && editDrawerOpen && (
        <div className="media-doc-edit-drawer">
          <input aria-label="Describe AI edit"
            type="text"
            value={aiEditPrompt}
            onChange={(e) => setAiEditPrompt(e.target.value)}
            placeholder="Describe AI edit (e.g. Change lighting to emerald cyberpunk neon)…"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isComposingEvent(e) && aiEditPrompt.trim()) {
                runAction('ai_edit', { instruction: aiEditPrompt.trim(), model: aiEditModel });
              }
            }}
          />
          <MediaModelPicker
            models={catalogModels || AI_EDIT_MODELS}
            value={aiEditModel}
            onChange={setAiEditModel}
            onConfigure={onConfigureMediaKey}
            testIdPrefix="inline-ai-edit"
            compact
          />
          <button
            type="button"
            className="media-doc-btn"
            onClick={() => aiEditPrompt.trim() && runAction('ai_edit', { instruction: aiEditPrompt.trim(), model: aiEditModel })}
          >
            <Icon name="Sparkles" size={12} /> Apply Edit
          </button>
        </div>
      )}

      <div className="media-doc-actions">
        {kind === 'image' && (
          <>
            <button type="button" className="media-doc-btn" onClick={() => runAction('copy_image', { dataUrl: imgSrc })}>
              <Icon name="Copy" size={12} /> Copy Image
            </button>
            <button type="button" className="media-doc-btn" onClick={() => setEditDrawerOpen((v) => !v)}>
              <Icon name="Edit" size={12} /> Edit with AI
            </button>
            <button type="button" className="media-doc-btn" onClick={() => runAction('remove_background')}>Remove BG</button>
            <button type="button" className="media-doc-btn" onClick={() => runAction('upscale')}>Upscale 2×</button>
            <button
              type="button"
              className="media-doc-btn"
              onClick={() => runAction('resize', { width: Math.max(64, Math.round(((info && info.width) || 1024) / 2)) })}
            >Resize 50%</button>
            {onAnimateImage && (
              <button type="button" className="media-doc-btn" onClick={() => onAnimateImage(activePath)}>
                Animate Video
              </button>
            )}
          </>
        )}
        {kind === 'video' && (
          <>
            <button type="button" className="media-doc-btn" onClick={() => runAction('to_gif')}>Convert to GIF</button>
            <button type="button" className="media-doc-btn" onClick={() => runAction('extract_audio')}>Extract Audio</button>
            <button type="button" className="media-doc-btn" onClick={() => runAction('extract_frames')}>Extract Frames</button>
          </>
        )}
        {kind === 'audio' && (
          <button type="button" className="media-doc-btn" onClick={() => onPromptAction && onPromptAction(`Transcribe audio file ${activePath}`)}>
            Transcribe
          </button>
        )}
        {kind === 'pdf' && (
          <button type="button" className="media-doc-btn" onClick={() => setShowPdfEmbed((v) => !v)}>
            {showPdfEmbed ? 'Text View' : 'PDF Preview'}
          </button>
        )}
        {(kind === 'docx' || kind === 'pptx') && (
          <button type="button" className="media-doc-btn" onClick={() => runAction('export_pdf')}>Export PDF</button>
        )}
        {kind === 'archive' && (
          <button type="button" className="media-doc-btn" onClick={() => runAction('extract_archive')}>Extract to Workspace</button>
        )}
        {historyStack.length > 0 && (
          <button type="button" className="media-doc-btn" onClick={handleRevert} title="Revert to previous image">
            ↺ Original
          </button>
        )}
        <button type="button" className="media-doc-btn" onClick={() => runAction('reveal')}>
          Reveal in Finder
        </button>
        <button type="button" className="media-doc-btn" onClick={() => runAction('saveAs')}>
          <Icon name="Download" size={12} /> Save As…
        </button>
        {(kind === 'image' && !isSvg) || kind === 'video' || kind === 'audio' ? (
          onOpenMediaStudio ? (
            <button type="button" className="media-doc-btn" onClick={() => onOpenMediaStudio(activePath)}>
              <Icon name="Palette" size={12} /> Media Studio
            </button>
          ) : null
        ) : (
          onOpenInIde ? (
            <button type="button" className="media-doc-btn" onClick={() => onOpenInIde(activePath)}>
              Open in IDE
            </button>
          ) : null
        )}
        {onDelete && (
          <button type="button" className="media-doc-btn" onClick={() => onDelete(activePath)}>
            Delete
          </button>
        )}
      </div>

      {zoomOpen && imgSrc && createPortal(
        <div className="media-doc-lightbox" role="dialog" aria-modal="true" aria-label={fileName} onClick={() => setZoomOpen(false)}>
          <img src={imgSrc} alt={fileName} />
          <div className="media-doc-actions" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="media-doc-btn" onClick={() => runAction('copy_image', { dataUrl: imgSrc })}>Copy Image</button>
            <button type="button" className="media-doc-btn" onClick={() => runAction('saveAs')}>Save As…</button>
            <button type="button" className="media-doc-btn" data-dismiss onClick={() => setZoomOpen(false)}>Close</button>
          </div>
        </div>, document.body,
      )}
    </div>
  );
}

export function MediaDocCardList({ tools, content, cwd, onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey }) {
  const targets = extractMediaDocTargets({ tools, content });
  if (!targets.length) return null;
  return (
    <div className="media-doc-list">
      {targets.map((t) => (
        <MediaDocCard key={t.path} target={t} cwd={cwd} onPromptAction={onPromptAction} onOpenInIde={onOpenInIde} onOpenMediaStudio={onOpenMediaStudio} onConfigureMediaKey={onConfigureMediaKey} />
      ))}
    </div>
  );
}

export default MediaDocCardList;
