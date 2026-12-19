'use strict';
// Item 79c: the light build's extra gate (license-guard.js asks it): the protected core must be unlocked
// (signed packages, granted for this device) and the brand intact (brand-guard.js). Not used by the full build.
const core = require('./protected-core');

let brand = null;
function brandOk() {
  if (brand !== null) return brand;
  try { brand = Boolean(require('./brand-guard').verifyBrandIntegrity().ok); } catch (_) { brand = false; }
  return brand;
}
function coreOk() { return core.ready() && brandOk(); }
function status() { return { core: core.status(), brand: brandOk(), ok: coreOk() }; }

module.exports = { coreOk, brandOk, status };
