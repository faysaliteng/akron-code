// Source viewer for the showcase builds (showcase/source.html?b=<build>&f=<file>).
// Only the listed builds and files can be shown; the text is set as text, never HTML.
(function () {
  var NAMES = { 'akron-1718': 'Akron Code (solo)', 'akron': 'Akron Code (solo)', 'akron-team': 'Akron Code (forced team)', 'claude-code': 'Claude Code alone', 'antigravity': 'Google Antigravity alone', 'cursor': 'Cursor (Grok Build) alone' };
  var FILES = ['index.html', 'style.css', 'main.js'];
  var q = new URLSearchParams(location.search);
  var s = q.get('s') || 'orbital';
  var b = q.get('b');
  var f = q.get('f');
  if (!/^[a-z0-9-]{1,40}$/.test(s)) s = 'orbital';
  if (!/^[a-z0-9-]{1,40}$/.test(b || '') || b === 'shots') b = 'akron-1718';
  if (FILES.indexOf(f) < 0) f = 'index.html';
  var BUILDS = {}; BUILDS[b] = (NAMES[b] || b) + ' · ' + s.toUpperCase();
  var title = document.getElementById('src-title');
  var tabs = document.getElementById('src-tabs');
  var code = document.getElementById('src-code');
  var open = document.getElementById('src-open');
  title.textContent = BUILDS[b] + ' — ' + f;
  document.title = BUILDS[b] + ' — ' + f + ' — Akron Code showcase';
  open.href = '/showcase/' + s + '/' + b + '/index.html';
  FILES.forEach(function (name) {
    var a = document.createElement('a');
    a.href = '/showcase/source.html?s=' + encodeURIComponent(s) + '&b=' + encodeURIComponent(b) + '&f=' + encodeURIComponent(name);
    a.textContent = name;
    if (name === f) a.setAttribute('aria-current', 'page');
    tabs.appendChild(a);
  });
  fetch('/showcase/' + s + '/' + b + '/' + f, { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
    .then(function (t) { code.textContent = t; })
    .catch(function (e) { code.textContent = 'Could not load this file (' + e.message + ').'; });
})();
