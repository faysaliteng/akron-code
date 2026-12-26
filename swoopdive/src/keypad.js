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
const isCalculator = (app) => !!app && (/^(com\.apple\.calculator|(win32calc|calc|calculator|calculatorapp)\.exe|(org\.gnome\.|gnome-|mate-)calculator|galculator|kcalc|qalculate(-gtk|-qt)?|io\.elementary\.calculator)$/i.test(app.bundleId || '') || /^(windows[ -])?(calculator|calc|rechner|taschenrechner|calculadora|calculatrice|calculette)$/i.test(String(app.name || '').trim()));
/** Of the points and commas in a number only the one before the decimals has a button; the others part its thousands. "1,250" can be both: then it counts what the button is called. */
function ungrouped(n, comma) {
  const marks = n.match(/[.,]/g) || []; const end = marks[marks.length - 1]; const alone = marks.filter((m) => m === end).length === 1;
  if (!alone || (marks.length === 1 && end === ',' && !comma && /^[1-9]\d{0,2},\d{3}$/.test(n))) return n.replace(/[.,]/g, '');
  const at = n.lastIndexOf(end); return n.slice(0, at).replace(/[.,]/g, '') + n.slice(at);
}
/** The signs of a text as the calculator has them, or null when there is anything else in it. `point` is the name of its button for the decimals. */
function signsIn(text, point = '') {
  const t = String(text || ''); if (!t.trim() || t.length > 60 || !/^[\d+\-−*×x/÷=.,%\s]+$/i.test(t)) return null;
  return [...t.replace(/[ \t\r]/g, '').replace(/\d[\d.,]*[.,][\d.,]*/g, (n) => ungrouped(n, /^(?:,|komma|dezimaltrennzeichen|coma|separador decimal|virgule|séparateur décimal)$/i.test(String(point).trim())))].map((c) => ({ '\n': '=', '−': '-', '×': '*', x: '*', X: '*', '÷': '/', ',': '.' }[c] || c));
}
/** sign → where its button is, in the window that is in front. */
function padOf(snapshot, front) {
  const pad = new Map(); const twice = new Set();
  for (const e of (snapshot && snapshot.elements) || []) {
    if (!/button/.test(e.kind) || e.enabled === false || !e.center || (front && e.windowIndex !== front)) continue;
    const s = signOf(e.label); if (!s) continue; if (pad.has(s)) twice.add(s); else pad.set(s, { x: Math.round(e.center.x), y: Math.round(e.center.y), label: e.label });
  }
  for (const s of twice) pad.delete(s);
  // Buttons that all lie at one place are not where the system says they are (a window that is only just being built): then the signs are typed.
  if (new Set([...pad.values()].map((p) => `${p.x},${p.y}`)).size < pad.size) return null;
  return pad.size >= 10 ? pad : null;
}
module.exports = { signOf, signsIn, padOf, isCalculator };
