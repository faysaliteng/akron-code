// Hunt 58 (d2): the artifact languages that open the Design canvas or the Slides deck. The main process
// resolves them with electron/artifacttypes.js keyFor (type key or one of its aliases); the Artifacts panel
// used to know only six of the names, so `wireframe`, `mockup`, `ppt` and the rest built a canvas in the
// artifact window but showed plain code in the panel. This list mirrors artifacttypes.js TYPES and its
// aliases (test/hunt58-d2.test.js fails when the two drift apart); it stays renderer-safe (no Node).
export const CANVAS_TYPES = Object.freeze({
  design: Object.freeze(['canvas', 'artboard', 'artboards', 'wireframe', 'mockup', 'design-canvas']),
  slides: Object.freeze(['deck', 'presentation', 'presentations', 'ppt', 'deck-canvas']),
});

/** 'design' | 'slides' | null for an artifact language, the way artifacttypes.js keyFor answers. */
export function canvasKind(language) {
  const l = String(language == null ? '' : language).trim().toLowerCase();
  if (!l) return null;
  for (const key of Object.keys(CANVAS_TYPES)) {
    if (l === key || CANVAS_TYPES[key].includes(l)) return key;
  }
  return null;
}
