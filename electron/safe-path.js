'use strict';
// Shared guards for names and ids that end up inside a filesystem path (5 Dec 2026 path-traversal audit).
// A chat id, run id, folder id or file name from the window or from an agent's tool call is never trusted
// to be a plain name: `..`, `.`, a leading dot, a slash or an absolute path must never step outside the
// folder it is meant to live in.

const path = require('path');

/**
 * Makes an already character-cleaned name safe as ONE path segment: an empty result becomes `fallback`,
 * and a name that starts with a dot (`.`, `..`, `.x`) gets a `_` in front (`..` -> `_..`). Names made of
 * letters, digits, `_`, `-` and inner dots come back unchanged, so existing folders keep their names.
 */
function noDotSegment(name, fallback = 'scratch') {
  const s = String(name == null ? '' : name);
  if (!s) return fallback;
  return s.startsWith('.') ? '_' + s : s;
}

/** True when `target` is strictly inside `parent` (never `parent` itself, never a sibling or above it). */
function isInside(parent, target) {
  if (!parent || !target) return false;
  const rel = path.relative(path.resolve(String(parent)), path.resolve(String(target)));
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** True when `target` is `parent` itself or inside it. */
function isInsideOrSame(parent, target) {
  if (!parent || !target) return false;
  return path.resolve(String(parent)) === path.resolve(String(target)) || isInside(parent, target);
}

/** True when `target` is a direct child of `parent` (one path segment below it). */
function isDirectChild(parent, target) {
  if (!parent || !target) return false;
  return path.dirname(path.resolve(String(target))) === path.resolve(String(parent)) && isInside(parent, target);
}

module.exports = { noDotSegment, isInside, isInsideOrSame, isDirectChild };
