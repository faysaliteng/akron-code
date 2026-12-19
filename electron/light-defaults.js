'use strict';
// Item 79d: the best default settings, applied by "Setting up Akron". The defaults package (made by
// scripts/light/export-defaults.js from the owner's settings with every personal value removed) arrives like
// every other package: listed in the signed manifest and checked by size and SHA-256 before use. Applying it
// fills only the settings this user has not set; nothing the user chose is changed.
const fs = require('fs');
const path = require('path');

const FILES = ['settings.json', 'features.json', 'orchestrator.json'];

const isPlainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Fills only what `current` does not have; objects are merged key by key, anything set is kept. (tested) */
function applyDefaults(current, defaults) {
  if (current === undefined) return defaults;
  if (!isPlainObject(current) || !isPlainObject(defaults)) return current;
  const out = { ...current };
  for (const [k, v] of Object.entries(defaults)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = applyDefaults(current[k], v);
  }
  return out;
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return e && e.code === 'ENOENT' ? undefined : null; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.defaults.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Applies a defaults package ({ format: 'akron-defaults-v1', files: { 'settings.json': {...}, ... } }) to the
 * data folder. Only the known settings files; a file the user has but that cannot be read is left alone.
 * Returns { applied: [file names], added: number of settings filled in }.
 */
function applyDefaultsPackage(dataDir, pkg) {
  if (!isPlainObject(pkg) || pkg.format !== 'akron-defaults-v1' || !isPlainObject(pkg.files)) throw new Error('defaults: not an Akron defaults package');
  const applied = [];
  let added = 0;
  for (const name of FILES) {
    const d = pkg.files[name];
    if (!isPlainObject(d)) continue;
    const file = path.join(dataDir, name);
    const current = readJson(file);
    if (current === null || (current !== undefined && !isPlainObject(current))) continue; // unreadable: never overwrite
    const next = applyDefaults(current === undefined ? {} : current, d);
    const n = countAdded(current === undefined ? {} : current, next);
    if (!n) continue;
    writeJson(file, next);
    applied.push(name);
    added += n;
  }
  return { applied, added };
}

function countAdded(before, after) {
  let n = 0;
  for (const [k, v] of Object.entries(after)) {
    if (!(k in before)) n++;
    else if (isPlainObject(v) && isPlainObject(before[k])) n += countAdded(before[k], v);
  }
  return n;
}

module.exports = { applyDefaults, applyDefaultsPackage, FILES };
