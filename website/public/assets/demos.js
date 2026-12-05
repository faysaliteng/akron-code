// Homepage demonstrations (item 48): tabs, videos that play only while their panel is open and on
// screen (and never on their own with Reduce motion), and the before / after slider.
(function () {
  var root = document.getElementById('demos');
  if (!root) return;
  var tabs = Array.prototype.slice.call(root.querySelectorAll('.demo-tab'));
  var panels = tabs.map(function (t) { return document.getElementById(t.getAttribute('aria-controls')); });
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var visible = false;

  function videosOf(panel) { return panel ? Array.prototype.slice.call(panel.querySelectorAll('video')) : []; }
  function sync() {
    panels.forEach(function (p) {
      var on = p && !p.hidden && visible;
      videosOf(p).forEach(function (v) {
        if (reduce) { v.controls = true; return; }
        if (on) { if (v.preload === 'none') v.preload = 'metadata'; var r = v.play(); if (r && r.catch) r.catch(function () { v.controls = true; }); }
        else v.pause();
      });
    });
  }
  function select(i, focus) {
    tabs.forEach(function (t, j) {
      var on = i === j;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      if (panels[j]) panels[j].hidden = !on;
    });
    if (focus) tabs[i].focus();
    var r = root.getBoundingClientRect(); // a tab switch re-measures: the observer only reports crossings
    visible = r.top < (window.innerHeight || 0) && r.bottom > 0;
    sync();
  }
  tabs.forEach(function (t, i) {
    t.addEventListener('click', function () { select(i, false); });
    t.addEventListener('keydown', function (e) {
      var n = tabs.length;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); select((i + 1) % n, true); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); select((i - 1 + n) % n, true); }
      else if (e.key === 'Home') { e.preventDefault(); select(0, true); }
      else if (e.key === 'End') { e.preventDefault(); select(n - 1, true); }
    });
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(function (entries) { visible = entries[0].isIntersecting; sync(); }, { threshold: [0, 0.15] }).observe(root);
  } else { visible = true; sync(); }
  document.addEventListener('visibilitychange', function () { if (document.hidden) { visible = false; sync(); } });

  var cmp = root.querySelector('.demo-compare');
  var slider = cmp && cmp.querySelector('.demo-slider');
  if (slider) slider.addEventListener('input', function () { cmp.style.setProperty('--pos', slider.value + '%'); });
})();
