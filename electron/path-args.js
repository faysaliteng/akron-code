'use strict';
// Hunt 53 / hunt 58 (d2): the one list of a tool call's path-like arguments, shared by tools.js (plan gate,
// checkpoints via the agent loop) and auto-review.js (which paths a call touches). Kept in its own small module
// so auto-review does not load tools.js.
//
// PATH_ARG_KEYS: the keys an executor may take its target file from (tools.js resolveTargetPath picks one of
// them; a gate refuses when ANY of them points somewhere else, so {file:'PLAN.md', filename:'src/a.js'} cannot
// pass plan mode and write src/a.js).
// EXTRA_PATH_ARG_KEYS: the media and document tools also read (and pack) files named under these keys: a zip's
// `source_dir`, a PDF's `merge_paths`, a video's `extra_inputs`, `image_path` / `mask_path` / `audio_path`.
// pathArgValues used to skip them and every array, so the plan gate and auto-review never saw those paths.
const PATH_ARG_KEYS = Object.freeze(['path', 'file_path', 'filePath', 'filename', 'file', 'input_path', 'notebook_path']);
const EXTRA_PATH_ARG_KEYS = Object.freeze(['source_dir', 'merge_paths', 'extra_inputs', 'image_path', 'mask_path', 'audio_path']);
const MAX_ITEMS = 500;

/** Every path-like argument value of the call, array items included (strings and numbers only). */
function pathArgValues(_toolName, args) {
  if (!args || typeof args !== 'object') return [];
  const out = [];
  const add = (v) => { if (v !== undefined && v !== null && v !== '' && typeof v !== 'object') out.push(String(v)); };
  for (const k of [...PATH_ARG_KEYS, ...EXTRA_PATH_ARG_KEYS]) {
    const v = args[k];
    if (Array.isArray(v)) v.slice(0, MAX_ITEMS).forEach(add);
    else add(v);
  }
  return out;
}

module.exports = { PATH_ARG_KEYS, EXTRA_PATH_ARG_KEYS, pathArgValues };
