/* In the page's own script world, in every frame, before its own scripts: errors and warnings that the page writes to its
   console, and window.print(), which a WebView does not know. Both go to page-events.js, which tells the shell. */
(function () {
  'use strict';
  var doc = document;
  var early = [];
  var heard = false;
  function out(m) {
    var s = JSON.stringify(m);
    if (heard) doc.dispatchEvent(new CustomEvent('akron-page', { detail: s })); else if (early.length < 50) early.push(s);
  }
  doc.addEventListener('akron-page-ready', function () {
    if (heard) return;
    heard = true;
    early.splice(0).forEach(function (s) { doc.dispatchEvent(new CustomEvent('akron-page', { detail: s })); });
  });
  doc.dispatchEvent(new Event('akron-page-hello'));

  function one(v) {
    if (v instanceof Error) return String(v) + (v.stack ? '\n' + v.stack : '');
    try { return typeof v === 'symbol' ? v.toString() : String(v); } catch (_) { return Object.prototype.toString.call(v); }
  }
  /** As a console writes it: the first text may hold places (%s, %d, %o, %c) for the values behind it. */
  function words(list) {
    var a = Array.prototype.slice.call(list);
    if (typeof a[0] !== 'string') return a.map(one).join(' ');
    var first = a.shift().replace(/%([sdifoOc%])/g, function (all, t) {
      if (t === '%') return '%';
      if (!a.length) return all;
      var v = a.shift();
      return t === 'c' ? '' : (t === 'd' || t === 'i' ? String(parseInt(v, 10)) : one(v));
    });
    return [first].concat(a.map(one)).join(' ');
  }
  ['error', 'warn'].forEach(function (k) {
    var was = console[k];
    console[k] = function () {
      try { out({ k: 'console', level: k === 'warn' ? 'warning' : k, text: words(arguments).slice(0, 8000), source: location.href.slice(0, 500), line: 0 }); } catch (_) { /* the console works on */ }
      return was.apply(console, arguments);
    };
  });
  addEventListener('unhandledrejection', function (e) { // after the page's own listeners, one of which may have dealt with it
    setTimeout(function () { if (!e.defaultPrevented) out({ k: 'console', level: 'error', text: ('Uncaught (in promise) ' + one(e.reason)).slice(0, 8000), source: location.href.slice(0, 500), line: 0 }); }, 0);
  });
  window.print = function () { out({ k: 'print' }); };
})();
