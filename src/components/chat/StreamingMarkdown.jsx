import React, { memo } from 'react';
import { renderMarkdown } from '../../utils/appHelpers.jsx';
import { splitStreamBlocks } from '../../utils/mdStreamBlocks.js';

const CARET = '<span class="cursor">▍</span>';

// One block's HTML, made again only when its text changes (React.memo): a finished block is turned
// into HTML once, and its DOM is left alone while later tokens arrive.
const MdChunk = memo(function MdChunk({ text, caret, last }) {
  return <div className="md-chunk" dangerouslySetInnerHTML={{ __html: (text ? renderMarkdown(text, { cache: !last }) : '') + (caret ? CARET : '') }} />;
});

/** A reply that is still streaming: finished blocks drawn once, only the last block redrawn. */
export function StreamingMarkdown({ text, caret = true, className = 'md streaming' }) {
  const { blocks, tail } = splitStreamBlocks(text);
  return (
    <div className={className}>
      {blocks.map((b, i) => <MdChunk key={i} text={b} />)}
      {(tail.trim() || caret) ? <MdChunk key={blocks.length} text={tail} caret={caret} last /> : null}
    </div>
  );
}

/** A finished text segment: its HTML is made once, not on every render of the chat. */
export const MarkdownBlock = memo(function MarkdownBlock({ text, className = 'md' }) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />;
});
