// Intercom Messenger (with the Fin AI agent) on akroncode.dev. Loaded from a file because the
// site's Content-Security-Policy allows no inline scripts. Signed-in visitors are identified
// with a short-lived JWT signed by our server (/api/support/token); visitors stay anonymous.
(function () {
  var APP_ID = 'w7mp2cyy';
  var w = window;
  if (typeof w.Intercom === 'function') return;
  var i = function () { i.c(arguments); };
  i.q = []; i.c = function (args) { i.q.push(args); };
  w.Intercom = i;
  function load() {
    var s = document.createElement('script');
    s.async = true; s.src = 'https://widget.intercom.io/widget/' + APP_ID;
    document.head.appendChild(s);
  }
  function boot(token) {
    var o = { api_base: 'https://api-iam.intercom.io', app_id: APP_ID, session_duration: 86400000 };
    if (token) o.intercom_user_jwt = token;
    w.Intercom('boot', o);
  }
  function start() {
    load();
    fetch('/api/support/token', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { boot(j && j.token); })
      .catch(function () { boot(null); });
  }
  if (document.readyState === 'complete') start(); else w.addEventListener('load', start, { once: true });
})();
