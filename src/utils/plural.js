// "1 tool call", "2 tool calls": a count with the word that fits it (hand test 4 Dec 17:11: the live
// tool card read "1 lines", the audit drawer "1 tool calls"). The number is written the way the UI's
// language writes it and the form follows Intl.PluralRules (hunt 57 item 10); the words themselves
// are the English ones the caller gives. test/live-waiting-ok.test.js loads this file on its own, so
// it reads the language from <html lang> (set by src/i18n-dom.js) instead of importing src/utils/intl.js.
function uiLang() {
  try { return (typeof document !== 'undefined' && document.documentElement.lang) || 'en'; } catch (_) { return 'en'; }
}

export function countOf(n, one, many) {
  const k = Number(n) || 0;
  let num = String(k);
  let single = k === 1;
  try {
    const lang = uiLang();
    num = new Intl.NumberFormat(lang).format(k);
    single = new Intl.PluralRules(lang).select(k) === 'one';
  } catch (_) {}
  return `${num} ${single ? one : (many || `${one}s`)}`;
}
