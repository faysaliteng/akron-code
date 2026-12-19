import React from 'react';
import { ScmDiffView } from './ScmDiffView.jsx';
import { MergeEditor } from './MergeEditor.jsx';

/**
 * Editor-area host for Source Control views opened from the Source Control panel.
 * view: { kind: 'diff', mode: 'staged' | 'working', path, relPath } | { kind: 'merge', path, relPath }
 */
export function ScmEditorHost({ view, ...rest }) {
  if (!view) return null;
  if (view.kind === 'merge') return <MergeEditor key={'merge:' + view.path} view={view} {...rest} />;
  return <ScmDiffView key={'diff:' + view.mode + ':' + view.path} view={view} {...rest} />;
}
