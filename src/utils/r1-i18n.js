// Hunt 59 (round 21, group r1, items 16 and 17): sentences built at run time, translated. Each
// template is one catalog string (src/i18n-dom.js tf), numbers are written the way the UI's
// language writes them, and the English singular/plural form is picked by Intl.PluralRules for
// the UI's language (Arabic "few"/"many" fall back to the "other" template).
//
// src/i18n-dom.js is loaded lazily: it reads the locale files through Vite's import.meta.glob,
// which does not exist when a test bundles a panel with esbuild for Node. Until it has loaded
// (one microtask in the app) and wherever it cannot load, the English template is filled in.
import { fmtNumber, pluralPick } from './intl.js';

const fill = (tpl, vars) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) && vars[k] != null ? String(vars[k]) : m));
let impl = null;

/** Install the translator by hand (tests; the lazy import below does it in the app). */
export function setTranslator(fn) { impl = typeof fn === 'function' ? fn : null; }

try {
  import('../i18n-dom.js').then((m) => { if (!impl && m && typeof m.tf === 'function') impl = m.tf; }).catch(() => {});
} catch (_) { /* no dynamic import here: English templates */ }

/** tr('{name} is ready.', { name }) -> the template in the UI's language, filled in. */
export function tr(template, vars) {
  if (impl) {
    try { const out = impl(template, vars); if (typeof out === 'string') return out; } catch (_) { /* fall through */ }
  }
  return fill(template, vars);
}

/** tfCount(3, { one: '{n} file', other: '{n} files' }) -> "3 files", in the UI's language. */
export function tfCount(n, forms, vars) {
  const v = Number(n) || 0;
  return tr(pluralPick(v, forms), { ...(vars || {}), n: fmtNumber(v) });
}

/** A decimal such as a rating or seconds, with the locale's decimal mark ("4,3" in French). */
export function fmtDecimal(n, digits = 1) {
  return fmtNumber(Number(n) || 0, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
