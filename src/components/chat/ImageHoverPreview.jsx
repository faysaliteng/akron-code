import React, { useEffect, useRef, useState } from 'react';

/**
 * Hover an image in the conversation for a moment and a larger floating preview
 * appears, with its caption and "n of m" within that message, as in the Claude app.
 * One delegated listener on the chat container; no per-image wiring.
 */
const HOVER_DELAY_MS = 350;
const MIN_SIZE = 40; // ignore icons, logos and avatars
const STALE_CHECK_MS = 200;

/**
 * True when the preview must close on its own: the hovered <img> sat inside a
 * dangerouslySetInnerHTML chunk that a streaming reply replaced, so the node is
 * detached and no mouseout will ever fire for it.
 */
export function previewIsStale(node) {
  return !node || node.isConnected === false;
}

export function ImageHoverPreview({ containerRef }) {
  const [preview, setPreview] = useState(null); // { src, caption, index, total, rect }
  const timer = useRef(null);
  const current = useRef(null);

  useEffect(() => {
    const root = containerRef && containerRef.current;
    if (!root) return undefined;
    const isPreviewable = (el) => el && el.tagName === 'IMG' && el.closest('.msg')
      && !el.closest('.media-doc-lightbox, .icon, .model-logo, .connector-logo')
      && el.naturalWidth >= MIN_SIZE && el.getBoundingClientRect().width >= 24;
    const hide = () => { clearTimeout(timer.current); current.current = null; setPreview(null); };
    const onOver = (e) => {
      const img = e.target;
      if (!isPreviewable(img) || current.current === img) return;
      clearTimeout(timer.current);
      current.current = img;
      timer.current = setTimeout(() => {
        if (current.current !== img || !img.isConnected) return;
        const msg = img.closest('.msg');
        const all = [...msg.querySelectorAll('img')].filter(isPreviewable);
        const r = img.getBoundingClientRect();
        // Only worth showing when it adds detail: the image is drawn smaller than it is.
        if (img.naturalWidth <= r.width * 1.15 && img.naturalHeight <= r.height * 1.15) return;
        setPreview({ src: img.currentSrc || img.src, caption: img.alt || img.title || '', index: all.indexOf(img) + 1, total: all.length, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
      }, HOVER_DELAY_MS);
    };
    const onOut = (e) => { if (e.target === current.current) hide(); };
    // The pointer left the chat altogether (onto the input bar, a pane, the
    // window edge): the last mouseout may have been for a detached node.
    const onLeave = () => { if (current.current) hide(); };
    root.addEventListener('mouseover', onOver);
    root.addEventListener('mouseout', onOut);
    root.addEventListener('mouseleave', onLeave);
    root.addEventListener('scroll', hide, true);
    window.addEventListener('blur', hide);
    return () => {
      clearTimeout(timer.current);
      root.removeEventListener('mouseover', onOver);
      root.removeEventListener('mouseout', onOut);
      root.removeEventListener('mouseleave', onLeave);
      root.removeEventListener('scroll', hide, true);
      window.removeEventListener('blur', hide);
    };
  }, [containerRef]);

  // While shown, close as soon as the tracked <img> is no longer in the document.
  useEffect(() => {
    if (!preview) return undefined;
    const check = () => {
      if (!previewIsStale(current.current)) return;
      clearTimeout(timer.current);
      current.current = null;
      setPreview(null);
    };
    const iv = setInterval(check, STALE_CHECK_MS);
    document.addEventListener('mousemove', check);
    return () => { clearInterval(iv); document.removeEventListener('mousemove', check); };
  }, [preview]);

  if (!preview) return null;
  const W = Math.min(520, window.innerWidth - 32);
  const H = Math.min(420, window.innerHeight - 32);
  const GAP = 10;
  const hasCap = Boolean(preview.caption || preview.total > 1);
  // Above the image when it fits, else whichever side has more room, shrunk to fit.
  // Only when the image fills the window does the card sit over it.
  const above = preview.rect.top - GAP - 16;
  const below = window.innerHeight - preview.rect.bottom - GAP - 16;
  const useAbove = above >= H || above >= below;
  const room = Math.min(H, useAbove ? above : below);
  const overlay = room < 180;
  const maxH = overlay ? H : room;
  const place = overlay ? { top: 16 } : useAbove ? { bottom: window.innerHeight - preview.rect.top + GAP } : { top: preview.rect.bottom + GAP };
  const left = Math.max(16, Math.min(window.innerWidth - W - 16, (preview.rect.left + preview.rect.right) / 2 - W / 2));
  const imgMax = Math.max(80, maxH - 16 - (hasCap ? 38 : 0));
  return (
    <div className="img-hover-preview" style={{ ...place, left, width: W, maxHeight: maxH }} role="tooltip">
      <div className="img-hover-frame"><img src={preview.src} alt={preview.caption} style={{ maxHeight: imgMax }} /></div>
      {hasCap && (
        <div className="img-hover-cap">
          <span className="img-hover-name">{preview.caption}</span>
          {preview.total > 1 && <span className="img-hover-count">{preview.index} of {preview.total}</span>}
        </div>
      )}
    </div>
  );
}
