/* Akron Code website — small, dependency-free behaviour:
   theme toggle, mobile nav, OS-aware download label, demo videos that play only
   while visible (never with prefers-reduced-motion), print button for the paper.
   The saved theme is applied before paint by /assets/theme.js. */
(function () {
  'use strict';
  var doc = document.documentElement;
  doc.classList.add('js');

  var store = {
    get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } }
  };

  var saved = store.get('akron-theme');
  if (saved === 'light' || saved === 'dark') doc.setAttribute('data-theme', saved);
  function currentTheme() {
    var t = doc.getAttribute('data-theme');
    if (t) return t;
    return 'dark'; // dark is the default; light only when the visitor picks it
  }
  function syncThemeButtons() {
    var t = currentTheme();
    document.querySelectorAll('.theme-toggle').forEach(function (b) {
      var label = t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      b.setAttribute('aria-label', label);
      b.setAttribute('title', label);
    });
  }

  ready(function () {
    syncThemeButtons();
    document.querySelectorAll('.theme-toggle').forEach(function (b) {
      b.addEventListener('click', function () {
        var next = currentTheme() === 'dark' ? 'light' : 'dark';
        doc.setAttribute('data-theme', next);
        store.set('akron-theme', next);
        syncThemeButtons();
      });
    });

    /* ---------- Mobile nav ---------- */
    var header = document.querySelector('.site-header');
    var menuBtn = document.querySelector('.menu-toggle');
    if (header && menuBtn) {
      var close = function () {
        header.classList.remove('open');
        menuBtn.setAttribute('aria-expanded', 'false');
      };
      menuBtn.addEventListener('click', function () {
        var open = header.classList.toggle('open');
        menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      header.querySelectorAll('.nav-links a').forEach(function (a) { a.addEventListener('click', close); });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && header.classList.contains('open')) { close(); menuBtn.focus(); }
      });
      window.addEventListener('resize', function () { if (window.innerWidth > 1080) close(); });
    }

    /* ---------- "Report a problem" from the app: /contact?title=…&body=… ----------
       Shows the report the app prepared (already scrubbed of keys, paths and emails) and a
       button that opens it as an email to support. Nothing is sent automatically. */
    (function () {
      if (!/^\/contact(\.html)?$/.test(location.pathname)) return;
      var q = new URLSearchParams(location.search);
      var body = q.get('body'); if (!body) return;
      var title = q.get('title') || 'Akron Code problem report';
      var main = document.querySelector('main') || document.body;
      var box = document.createElement('section');
      box.className = 'report-box container';
      box.innerHTML = '<h2>Your problem report</h2><p>Akron Code prepared this report. Check it, then email it to us. Nothing has been sent yet.</p>';
      var ta = document.createElement('textarea'); ta.readOnly = true; ta.rows = 10; ta.value = body; ta.className = 'report-text';
      var a = document.createElement('a'); a.className = 'btn btn-primary';
      a.href = 'mailto:support@akroncode.dev?subject=' + encodeURIComponent(title) + '&body=' + encodeURIComponent(body.slice(0, 1800));
      a.textContent = 'Email this report to support';
      box.appendChild(ta); box.appendChild(a);
      main.insertBefore(box, main.firstChild);
    })();

    /* ---------- Downloads: detect OS + chip, send each button to the exact installer ----------
       Primary buttons (data-os-label) go straight to /download/<platform>, which counts the
       download and serves the latest release from akroncode.dev. The download page lists every
       build. Without JavaScript the buttons fall back to the download page. */
    var dl = (function () {
      var ua = navigator.userAgent || '';
      var plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
      var both = ua + ' ' + plat;
      // iPadOS Safari says "Macintosh"; a Mac has no multi-touch screen.
      var ipad = /Mac/i.test(both) && (navigator.maxTouchPoints || 0) > 1;
      var mobile = ipad || /iPhone|iPad|iPod|Android/i.test(ua) || !!(navigator.userAgentData && navigator.userAgentData.mobile);
      var os = mobile ? '' : /Mac/i.test(both) ? 'mac' : /Win/i.test(both) ? 'windows' : /Linux|X11|CrOS/i.test(both) ? 'linux' : '';
      return { os: os, arm: /aarch64|arm64|armv8/i.test(ua), mobile: mobile };
    })();
    function dlTarget() {
      if (dl.os === 'mac') return { slug: 'mac', label: 'Download for macOS', icon: 'apple' };
      if (dl.os === 'windows') return { slug: dl.arm ? 'windows-arm' : 'windows', label: 'Download for Windows' + (dl.arm ? ' (ARM)' : ''), icon: 'windows' };
      if (dl.os === 'linux') return { slug: dl.arm ? 'linux-arm' : 'linux', label: 'Download for Linux' + (dl.arm ? ' (ARM)' : ''), icon: 'linux' };
      return null;
    }
    function applyDl() {
      var t = dlTarget();
      document.querySelectorAll('[data-os-label]').forEach(function (el) {
        var a = el.closest('a');
        if (!t) { if (a) a.setAttribute('href', '/download'); return; }
        el.textContent = t.label;
        var prev = el.parentNode.querySelector(':scope > .bi'); if (prev) prev.remove();
        var b = document.createElement('span'); b.className = 'bi bi-' + t.icon; b.setAttribute('aria-hidden', 'true');
        el.parentNode.insertBefore(b, el);
        if (a) a.setAttribute('href', '/download/' + t.slug);
      });
      // The header button on every page: the visitor's OS icon, straight to its installer.
      document.querySelectorAll('.nav-cta a.btn-primary[href^="/download"]').forEach(function (a) {
        var old = a.querySelector('.bi'); if (old) old.remove();
        if (!t) { a.setAttribute('href', '/download'); a.removeAttribute('title'); return; }
        var b = document.createElement('span'); b.className = 'bi bi-' + t.icon; b.setAttribute('aria-hidden', 'true');
        a.insertBefore(b, a.firstChild);
        a.setAttribute('href', '/download/' + t.slug);
        a.setAttribute('title', t.label);
      });
      // Download page: the visitor's system first and marked, without waiting for the release lookup.
      var mine = dl.os ? document.querySelector('.dl-os[data-os="' + dl.os + '"]') : null;
      if (mine) {
        document.querySelectorAll('.dl-os.is-yours').forEach(function (s) { if (s !== mine) s.classList.remove('is-yours'); });
        mine.classList.add('is-yours');
        var first = document.querySelector('.dl-os');
        if (first && first !== mine) first.parentNode.insertBefore(mine, first);
      }
      document.documentElement.setAttribute('data-dl-os', dl.os || 'other');
    }
    applyDl();
    // Chromium can tell ARM from x64 for sure; refine once it answers.
    if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues) {
      navigator.userAgentData.getHighEntropyValues(['architecture']).then(function (v) {
        var arm = v && v.architecture === 'arm';
        if (arm !== dl.arm) { dl.arm = arm; applyDl(); }
      }, function () {});
    }

    /* ---------- Download page: fill every build from the live release ---------- */
    (function () {
      if (!document.querySelector('[data-asset]')) return;
      var t = dlTarget();
      var rec = document.getElementById('dl-rec');
      if (rec) rec.hidden = !t;
      fetch('/api/releases/latest', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (rel) {
        if (!rel) return;
        var v = document.getElementById('dl-version'); if (v) v.textContent = rel.tag_name.replace(/^v/, '') + ' · ' + new Date(rel.published_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
        var mb = function (n) { return n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : n >= 1048576 ? Math.round(n / 1048576) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; };
        var size = {}; rel.assets.forEach(function (a) { size[a.name] = a.size; });
        document.querySelectorAll('[data-asset]').forEach(function (row) {
          var re = new RegExp(row.getAttribute('data-asset'));
          var a = rel.assets.find(function (x) { return re.test(x.name) && !/blockmap|\.yml$/.test(x.name); });
          if (!a) { row.hidden = true; return; }
          var link = row.querySelector('a.dl-file'); if (link) link.href = '/download/f/' + encodeURIComponent(a.name);
          var nm = row.querySelector('.dl-name'); if (nm) nm.textContent = a.name;
          var sz = row.querySelector('.dl-size'); if (sz) sz.textContent = mb(a.size);
        });
      }).catch(function () {});
    })();

    /* ---------- Demo videos ----------
       Muted, looping product demos play only while on screen. With
       prefers-reduced-motion they never autoplay: the poster shows with a Play button. */
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var demos = Array.prototype.slice.call(document.querySelectorAll('.demo-video video'));
    function tryPlay(v) { var p = v.play(); if (p && p.catch) p.catch(function () { showPlay(v); }); }
    function showPlay(v) {
      var box = v.closest('.demo-video');
      if (!box) return;
      var btn = box.querySelector('.demo-play');
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'demo-play';
        btn.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><span>Play video</span>';
        btn.addEventListener('click', function () {
          v.setAttribute('controls', '');
          box.classList.remove('show-play');
          tryPlay(v);
        });
        box.appendChild(btn);
      }
      box.classList.add('show-play');
    }
    if (reduce) {
      demos.forEach(function (v) { v.removeAttribute('autoplay'); v.autoplay = false; v.pause(); showPlay(v); });
    } else if ('IntersectionObserver' in window) {
      var vio = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          var v = en.target;
          if (en.isIntersecting) { if (v.paused) tryPlay(v); }
          else if (!v.paused) v.pause();
        });
      }, { threshold: 0.25 });
      demos.forEach(function (v) { vio.observe(v); });
    } else {
      demos.forEach(function (v) { tryPlay(v); });
    }

    /* ---------- Inside Akron Code: the feature rail (item 51) ----------
       Click or arrow keys pick a feature; it moves on by itself every 8 s with a
       progress line, pauses while pointed at or off screen, and never moves by
       itself with prefers-reduced-motion. */
    (function () {
      var tour = document.querySelector('.tour');
      if (!tour) return;
      var tabs = Array.prototype.slice.call(tour.querySelectorAll('.tour-tab'));
      var win = tour.querySelector('.tw');
      var cap = tour.querySelector('.tour-cap');
      var MS = 11000, i = 0, timer = null, hover = false, seen = false;
      tour.style.setProperty('--tour-ms', MS + 'ms');
      // Item 51 (owner, 19:45): each step plays a short scene of a real Akron flow.
      //   data-at="ms"      hidden until then, then fades in
      //   data-type         its text types in (from data-at, about 22 ms a letter)
      //   data-steps='[{"t":ms,"text":"…","add":"done","rm":"run"}]'  timed changes
      //   data-scene="orch" an element outside the panel (the sidebar) that belongs to that step's scene
      // With prefers-reduced-motion every scene shows its final state at once.
      var timers = [];
      function sceneEls(id) {
        var panel = document.getElementById(id);
        var own = panel ? Array.prototype.slice.call(panel.querySelectorAll('[data-at],[data-type],[data-steps]')) : [];
        var key = id.replace(/^tp-/, '');
        var shared = Array.prototype.slice.call(tour.querySelectorAll('[data-scene]'));
        return { own: own.concat(shared.filter(function (e) { return e.getAttribute('data-scene') === key; })), other: shared.filter(function (e) { return e.getAttribute('data-scene') !== key; }) };
      }
      function stepsOf(el) { try { return JSON.parse(el.getAttribute('data-steps') || '[]'); } catch (e) { return []; } }
      function remember(el) {
        if (el.__orig) return;
        el.__orig = { cls: el.className, text: el.children.length ? null : el.textContent };
      }
      function applyStep(el, st) {
        if (st.text != null && !el.children.length) el.textContent = st.text;
        if (st.add) st.add.split(' ').forEach(function (c) { if (c) el.classList.add(c); });
        if (st.rm) st.rm.split(' ').forEach(function (c) { if (c) el.classList.remove(c); });
      }
      function finalState(el) {
        remember(el);
        el.className = el.__orig.cls; if (el.__orig.text != null) el.textContent = el.__orig.text;
        if (el.hasAttribute('data-at')) el.classList.add('tw-wait', 'tw-on');
        stepsOf(el).forEach(function (st) { applyStep(el, st); });
      }
      function play(id) {
        timers.forEach(clearTimeout); timers = [];
        var set = sceneEls(id);
        set.other.forEach(finalState);
        set.own.forEach(function (el) {
          remember(el);
          el.className = el.__orig.cls; if (el.__orig.text != null) el.textContent = el.__orig.text;
          if (reduce) { finalState(el); return; }
          var at = Number(el.getAttribute('data-at')) || 0;
          if (el.hasAttribute('data-at')) { el.classList.add('tw-wait'); el.classList.remove('tw-on'); timers.push(setTimeout(function () { el.classList.add('tw-on'); }, at)); }
          if (el.hasAttribute('data-type') && el.__orig.text != null) {
            var full = el.__orig.text; el.textContent = '';
            for (var k = 1; k <= full.length; k++) (function (k) { timers.push(setTimeout(function () { el.textContent = full.slice(0, k); }, at + k * 22)); })(k);
          }
          stepsOf(el).forEach(function (st) { timers.push(setTimeout(function () { applyStep(el, st); }, Number(st.t) || 0)); });
        });
      }
      function show(n, focus) {
        i = (n + tabs.length) % tabs.length;
        tabs.forEach(function (t, k) {
          var on = k === i;
          t.setAttribute('aria-selected', on ? 'true' : 'false');
          t.tabIndex = on ? 0 : -1;
          var p = document.getElementById(t.getAttribute('aria-controls'));
          if (p) p.hidden = !on;
        });
        var id = tabs[i].getAttribute('aria-controls');
        if (win) win.setAttribute('data-tab', id.replace(/^tp-/, ''));
        var d = tabs[i].querySelector('.d');
        if (cap && d) cap.textContent = d.textContent;
        if (focus) tabs[i].focus();
        play(id);
        restart();
      }
      function restart() {
        clearTimeout(timer);
        tour.classList.remove('is-playing');
        if (reduce || hover || !seen || document.hidden) return;
        void tour.offsetWidth; // restart the progress line
        tour.classList.add('is-playing');
        timer = setTimeout(function () { show(i + 1); }, MS);
      }
      tabs.forEach(function (t, k) {
        t.addEventListener('click', function () { show(k); });
        t.addEventListener('keydown', function (e) {
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); show(i + 1, true); }
          else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); show(i - 1, true); }
          else if (e.key === 'Home') { e.preventDefault(); show(0, true); }
          else if (e.key === 'End') { e.preventDefault(); show(tabs.length - 1, true); }
        });
      });
      [win, tour.querySelector('.tour-rail')].forEach(function (el) {
        if (!el) return;
        el.addEventListener('mouseenter', function () { hover = true; restart(); });
        el.addEventListener('mouseleave', function () { hover = false; restart(); });
      });
      document.addEventListener('visibilitychange', restart);
      if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (en) { seen = en[0].isIntersecting; restart(); }, { threshold: 0.3 }).observe(tour);
      } else { seen = true; }
      show(0);
    })();

    /* ---------- Print (research paper PDF) ---------- */
    document.querySelectorAll('[data-print]').forEach(function (b) {
      b.addEventListener('click', function () { window.print(); });
    });
  });

  function ready(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }
})();
