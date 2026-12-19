'use strict';
const EVENTS = ['verifyPass', 'verifyFail', 'reviewHigh', 'reviewClean', 'revert'];
function modelKey(model) {
  return String(model || '').trim().toLowerCase().replace(/^.*\//, '').replace(/-(low|medium|high|xhigh|max)$/, '').slice(0, 120);
}
function decayed(counts, at, now, halfLifeDays = 21) {
  const f = Math.pow(0.5, Math.max(0, now - at) / (halfLifeDays * 86400000));
  const out = {};
  for (const [k, v] of Object.entries(counts || {})) if (EVENTS.includes(k)) out[k] = (Number(v) || 0) * f;
  return out;
}
function score(s) {
  const g = (k) => Number((s || {})[k]) || 0;
  const good = g('verifyPass') + g('reviewClean');
  const bad = g('verifyFail') + 0.5 * g('reviewHigh') + 2 * g('revert');
  return (good + 2) / (good + bad + 4);
}
function adjustment(s, { weight = 12, minEvidence = 5 } = {}) {
  const total = EVENTS.reduce((a, k) => a + (Number((s || {})[k]) || 0), 0);
  if (total <= 0) return 0;
  return Math.round(weight * (score(s) - 0.5) * 2 * Math.min(1, total / minEvidence) * 10) / 10;
}
module.exports = { modelKey, decayed, score, adjustment };
