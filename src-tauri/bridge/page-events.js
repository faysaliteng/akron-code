/* What the shell hears from a page: where a right click hit, errors, files that did not load, a wish to print. The shell
   (src-tauri/src/ops/page) puts it into every frame, in a script world of its own: the page can neither see nor call it. */
(function () {
  'use strict';
  var g = globalThis;
  if (g.__akronEvents) return;
  g.__akronEvents = true;
  function send(m) {
    try {
      var s = JSON.stringify(m);
      if (g.akronPage) g.akronPage(s); // Windows: a binding of the developer tools protocol
      else {
        var answer = g.webkit.messageHandlers.akronPage.postMessage(s);
        if (answer && answer.catch) answer.catch(function () {}); // Linux, where nobody answers
      }
    } catch (_) { /* the window is closing */ }
  }
  var str = function (v) { return typeof v === 'string' ? v : ''; };
  var href = function (e) { return str(e.href && e.href.baseVal !== undefined ? e.href.baseVal : e.href); };
  // Chromium drops an address that is longer than it can carry; pictures inside the page are often such addresses.
  var address = function (u) { return u.length > 32e6 ? '' : u; };
  var TEXT = /^(text|search|url|tel|email|password|number|date|datetime-local|month|time|week|)$/;

  function command(name) { try { return document.queryCommandEnabled(name); } catch (_) { return false; } }

  // Linux and Windows: a right click only puts the caret there, and no word is marked. The word around the caret is remembered and
  // marked when a better one is chosen for it: one that is marked at once would be overwritten by "Paste".
  var LETTER = /[\p{L}\p{M}'’-]/u; var kept = null;
  function caretWord(el, field) {
    kept = null;
    var s = field ? null : g.getSelection(); var node = field ? el : s && s.anchorNode;
    if (!node || (!field && node.nodeType !== 3)) return '';
    var read = function () { return field ? el.value : node.data; };
    var text = read(); var a; try { a = field ? el.selectionStart : s.anchorOffset; } catch (_) { return ''; }
    if (typeof a !== 'number') return ''; // a kind of field that does not say it, such as "email"
    var b = a; while (a > 0 && LETTER.test(text[a - 1])) a -= 1; while (b < text.length && LETTER.test(text[b])) b += 1;
    var w = text.slice(a, b); if (!/^[\p{L}\p{M}'’-]{2,60}$/u.test(w)) return '';
    kept = function () {
      if (read().slice(a, b) !== w) return false; // it was changed in between
      if (field) { el.focus(); el.setSelectionRange(a, b); } else s.setBaseAndExtent(node, a, node, b);
      return true;
    };
    return w;
  }
  /** For the shell, before it puts the better word in. Without a remembered word the marked text is replaced. */
  g.__akronTakeWord = function () { var k = kept; kept = null; try { return k ? k() : String(g.getSelection() || '') !== '' || Boolean(document.activeElement && document.activeElement.selectionStart < document.activeElement.selectionEnd); } catch (_) { return false; } };

  /** The `params` of Electron's event 'context-menu', for the element that was hit. */
  function describe(e) {
    var el = (e.composedPath && e.composedPath()[0]) || e.target;
    if (el && el.nodeType !== 1) el = el.parentElement;
    var up = function (q) { for (var n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host)) if (n.matches && n.matches(q)) return n; return null; };
    var link = up('a[href], area[href], a[*|href]');
    var tag = el ? el.localName : '';
    var isImage = tag === 'img' || tag === 'image' || (tag === 'input' && el.type === 'image');
    var media = isImage ? 'image' : (tag === 'video' || tag === 'audio' || tag === 'canvas' ? tag : 'none');
    var src = isImage ? (tag === 'image' ? href(el) : str(el.currentSrc || el.src)) : (media === 'video' || media === 'audio' ? str(el.currentSrc) : '');
    var field = tag === 'textarea' || (tag === 'input' && TEXT.test(el.type));
    var editable = field ? !el.readOnly && !el.disabled : Boolean(el && el.isContentEditable);
    var secret = field && el.type === 'password';
    var marked = '';
    if (field) { try { marked = el.value.slice(el.selectionStart, el.selectionEnd); } catch (_) { marked = ''; } } else marked = String(g.getSelection() || '');
    var shown = secret ? '' : marked;
    var word = editable && !secret && /^[\p{L}\p{M}'’-]{2,60}$/u.test(shown.trim()) ? shown.trim() : '';
    kept = null;
    if (g.__akronWords && !word && !marked && editable && !secret && g === g.top && e.button === 2) word = caretWord(el, field);
    var name = link && str(link.download);
    if (!name && src && !/^(data|blob):/i.test(src)) { try { name = decodeURIComponent(new URL(src, location.href).pathname.split('/').pop()); } catch (_) { name = ''; } }
    return {
      x: Math.round(e.clientX), y: Math.round(e.clientY),
      linkURL: link ? address(href(link)) : '', linkText: link ? str(link.innerText || link.textContent).trim() : '',
      pageURL: g === g.top ? location.href : document.referrer, frameURL: g === g.top ? '' : location.href,
      srcURL: address(src), mediaType: media, hasImageContents: isImage && (tag === 'image' || (el.complete && el.naturalWidth > 0)),
      isEditable: editable, selectionText: shown, titleText: str(el && el.title), altText: isImage ? str(el.alt) : '', suggestedFilename: name || '',
      selectionStartOffset: 0, misspelledWord: '', dictionarySuggestions: [], frameCharset: document.characterSet,
      formControlType: tag === 'input' ? 'input-' + el.type : (tag === 'textarea' ? 'text-area' : 'none'),
      spellcheckEnabled: editable && el.spellcheck !== false, menuSourceType: e.button === 2 || e.ctrlKey ? 'mouse' : 'keyboard',
      editFlags: {
        canUndo: editable && command('undo'), canRedo: editable && command('redo'), canCut: editable && Boolean(shown), canCopy: Boolean(shown) || isImage,
        canPaste: editable, canDelete: editable && Boolean(marked), canSelectAll: true, canEditRichly: !field && editable && el.contentEditable !== 'plaintext-only',
      },
      word: word,
    };
  }

  // What was hit is told first. A page may keep the click for a menu of its own (preventDefault), and it decides that in
  // its listeners; one that is added now, on the way down, comes after all of them on the way up. Where the page stops the
  // event on its way, the WebView opens its menu, and the shell puts ours in its place.
  g.addEventListener('contextmenu', function (e) {
    if (!e.isTrusted) return;
    send({ k: 'hit', v: describe(e) });
    g.addEventListener('contextmenu', function (e2) {
      var kept = e2.defaultPrevented;
      e2.preventDefault();
      send({ k: kept ? 'kept' : 'menu' });
    }, { once: true });
  }, true);

  // The address changes within the page. The Stop button of the Computer Use sign (electron/computer-hud.js) speaks to the app
  // this way, from a page that has no other: pages that are not the app's own cannot call the shell.
  if (g === g.top) {
    var stood = location.href;
    var moved = function () { if (location.href !== stood) { stood = location.href; send({ k: 'moved', u: stood.slice(0, 32000) }); } };
    g.addEventListener('hashchange', moved); g.addEventListener('popstate', moved);
  }

  var where = function (e) { return { source: str(e.filename), line: e.lineno || 0 }; };
  g.addEventListener('error', function (e) {
    var t = e.target;
    if (!t || t === g || t.nodeType !== 1) { var w = where(e); send({ k: 'console', level: 'error', text: 'Uncaught ' + str(e.message), source: w.source, line: w.line }); return; }
    var url = str(t.currentSrc || t.src) || href(t);
    if (url && !status(url)) send({ k: 'resource', url: url.slice(0, 2000), type: { img: 'image', script: 'script', link: 'stylesheet', iframe: 'subFrame', video: 'media', audio: 'media', source: 'media' }[t.localName] || 'other', status: 0 });
  }, true);
  // An answer such as 404 is an error in Chromium's log, though not for the page.
  function status(url) { try { var e = performance.getEntriesByName(url).pop(); return e && e.responseStatus >= 400 ? e.responseStatus : 0; } catch (_) { return 0; } }
  try {
    new PerformanceObserver(function (l) {
      l.getEntries().forEach(function (e) { if (e.responseStatus >= 400) send({ k: 'resource', url: e.name.slice(0, 2000), type: { img: 'image', link: 'stylesheet', css: 'stylesheet', fetch: 'xhr', xmlhttprequest: 'xhr', navigation: 'mainFrame', iframe: 'subFrame' }[e.initiatorType] || e.initiatorType || 'other', status: e.responseStatus }); });
    }).observe({ type: 'resource', buffered: true });
  } catch (_) { /* an older WebKit */ }
  if (g === g.top) g.addEventListener('load', function () { var e = performance.getEntriesByType('navigation')[0]; if (e && e.responseStatus >= 400) send({ k: 'resource', url: location.href, type: 'mainFrame', status: e.responseStatus }); });
  document.addEventListener('securitypolicyviolation', function (e) {
    if (e.disposition !== 'report') send({ k: 'console', level: 'error', text: "Refused to load '" + e.blockedURI + "' because it violates the following Content Security Policy directive: \"" + e.effectiveDirective + '".', source: e.sourceFile || '', line: e.lineNumber || 0 });
  });

  // From page-console.js, which has to run in the page's own world.
  document.addEventListener('akron-page', function (e) { try { var m = JSON.parse(e.detail); if (m.k === 'console' || m.k === 'print') send(m); } catch (_) { /* not ours */ } });
  var ready = function () { document.dispatchEvent(new Event('akron-page-ready')); };
  document.addEventListener('akron-page-hello', ready);
  ready();

  // Where the system has no way to watch keys and clicks from outside the page (Windows).
  if (g.__akronInput) {
    var input = function (e) {
      if (!e.isTrusted) return;
      var mods = { shift: e.shiftKey, control: e.ctrlKey, alt: e.altKey, meta: e.metaKey };
      if (/^key/.test(e.type)) send({ k: 'input', v: { type: e.type === 'keydown' ? 'keyDown' : 'keyUp', key: e.key, code: e.code, isAutoRepeat: e.repeat, isComposing: e.isComposing, location: e.location, ...mods } });
      else send({ k: 'input', v: { type: e.type === 'mousedown' ? 'mouseDown' : 'mouseUp', x: Math.round(e.clientX), y: Math.round(e.clientY), button: ['left', 'middle', 'right'][e.button] || 'left', ...mods } });
    };
    ['keydown', 'keyup', 'mousedown', 'mouseup'].forEach(function (t) { g.addEventListener(t, input, true); });
  }
})();
