'use strict';
/**
 * A calculator has a button for every sign. What is to be typed there is clicked on its buttons, so that the person sees the
 * pointer do it instead of digits that come from nowhere. A sign without a button of its own is typed.
 */
const SIGNS = [
  ['=', /^(equals?|=|ist gleich|igual( a)?|égale?|est égal( à)?)$/i], ['+', /^(plus|add|addition|\+|más|sumar|addieren)$/i], ['-', /^(minus|subtract|subtraction|[-−–]|menos|restar|moins|subtrahieren)$/i],
  ['*', /^(multiply( by)?|times|multiplication|[*×x]|multiplizieren( mit)?|mal|multiplicar( por)?|por|multiplier( par)?|fois)$/i], ['/', /^(divide( by)?|division|[/÷]|dividieren( durch)?|geteilt durch|dividir( por)?|entre|diviser( par)?|divisé par)$/i],
  ['.', /^(point|decimal( point| separator)?|[.,]|komma|dezimaltrennzeichen|separador decimal|coma|virgule|séparateur décimal)$/i], ['%', /^(percent(age)?|per cent|%|prozent|por ciento|porcentaje|pour ?cent(age)?)$/i],
];
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** The sign a button stands for, or ''. */
function signOf(label) {
  const l = String(label || '').trim(); if (/^\d$/.test(l)) return l;
  const n = WORDS.indexOf(l.toLowerCase()); if (n >= 0) return String(n);
  const s = SIGNS.find(([, re]) => re.test(l)); return s ? s[0] : '';
}
const isCalculator = (app) => !!app && (/^(com\.apple\.calculator|(win32calc|calc|calculator|calculatorapp)\.exe)$/i.test(app.bundleId || '') || /^(windows[ -])?(calculator|calc|rechner|taschenrechner|calculadora|calculatrice|calculette)$/i.test(String(app.name || '').trim()));
/** The signs of a text as the calculator has them, or null when there is anything else in it. */
function signsIn(text) {
  const t = String(text || ''); if (!t.trim() || t.length > 60 || !/^[\d+\-−*×x/÷=.,%\s]+$/i.test(t)) return null;
  return [...t.replace(/[ \t\r]/g, '')].map((c) => ({ '\n': '=', '−': '-', '×': '*', x: '*', X: '*', '÷': '/', ',': '.' }[c] || c));
}
/** sign → where its button is, in the window that is in front. */
function padOf(snapshot, front) {
  const pad = new Map(); const twice = new Set();
  for (const e of (snapshot && snapshot.elements) || []) {
    if (!/button/.test(e.kind) || e.enabled === false || !e.center || (front && e.windowIndex !== front)) continue;
    const s = signOf(e.label); if (!s) continue; if (pad.has(s)) twice.add(s); else pad.set(s, { x: Math.round(e.center.x), y: Math.round(e.center.y), label: e.label });
  }
  for (const s of twice) pad.delete(s);
  return pad.size >= 10 ? pad : null;
}
module.exports = { signOf, signsIn, padOf, isCalculator };
