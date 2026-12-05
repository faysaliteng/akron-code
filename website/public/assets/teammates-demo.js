// The live Teammates mock on /teammates.html (item 66 j). The visitor presses one of the two answers
// and the mock plays what the app does next: the answer goes to the teammate's chat, the item moves,
// a worker chat starts under the teammate in the sidebar, finishes, and the teammate reports back.
// Plain DOM, no libraries, no network. Reduced motion plays every step at once.
(function () {
  'use strict';
  var root = document.getElementById('tm-demo');
  if (!root) return;
  var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var $ = function (sel) { return root.querySelector(sel); };
  var chat = $('.tmd-chat');
  var ask = $('.tmd-ask');
  var start = root.innerHTML; // the first state, for Play again
  var timers = [];

  var ICON = {
    move: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4"/></svg>',
    branch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 7.1c0 2.6-2.2 3-5.6 3.9"/></svg>',
    ok: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"/></svg>',
    you: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="5.5" r="2.6"/><path d="M3 13.5c.8-2.4 2.7-3.6 5-3.6s4.2 1.2 5 3.6"/></svg>',
  };

  var STORY = {
    ship: {
      reply: 'Shipping to everyone, then. A worker will make the branch ready to merge: rebased on <code>main</code>, the full suite, a changelog line.',
      task: 'make <code>cass/12-split-cents-q7tm</code> ready to merge',
      wtitle: '#12 Ready the branch to merge',
      took: '1m 48s', tests: '112 tests pass',
      report: '<b>#12</b> is ready to merge on <code>cass/12-split-cents-q7tm</code>: 2 files changed, a changelog line, all 112 tests pass. Merging is yours; I close #12 when <code>main</code> is green.',
      sub: ['cass/12-split-cents-q7tm', '112 tests pass'],
    },
    flag: {
      reply: 'Behind the setting, then. A worker will add <b>Exact cents</b> to Settings, off by default, and keep the old rounding while it is off.',
      task: 'put the fix behind the <b>Exact cents</b> setting',
      wtitle: '#12 Exact cents setting',
      took: '2m 40s', tests: '114 tests pass',
      report: '<b>#12</b> is ready on <code>cass/12-split-cents-q7tm</code>: the new rounding sits behind Settings › Exact cents, off by default, with tests for both ways. All 114 pass. Merge it when you like.',
      sub: ['cass/12-split-cents-q7tm', 'off by default', '114 tests pass'],
    },
  };

  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function say(node) { if (!calm) node.classList.add('tmd-new'); chat.appendChild(node); }
  function act(kind, icon, html) { say(el('div', 'tmd-act' + (kind ? ' ' + kind : ''), ICON[icon] + '<span>' + html + '</span>')); }
  function msg(html, you) { say(el('div', 'tmd-msg' + (you ? ' you' : ''), html)); }
  function later(ms, fn) { if (calm) fn(); else timers.push(setTimeout(fn, ms)); }

  function mateState(text, opts) {
    var st = $('.tmd-mate.on .st');
    st.textContent = text;
    st.classList.toggle('needs', !!(opts && opts.needs));
    var badge = $('.tmd-mate.on .tmd-badge');
    if (badge) badge.remove();
    var spin = $('.tmd-mate.on .tmd-spin');
    if (opts && opts.spin && !spin) $('.tmd-mate.on').appendChild(el('span', 'tmd-spin'));
    if (!(opts && opts.spin) && spin) spin.remove();
  }

  function moveItem(col, cls, subs) {
    var item = $('[data-item="12"]');
    var from = item.parentNode;
    var to = $('[data-col="' + col + '"] ul');
    item.className = 'tmd-item' + (cls ? ' ' + cls : '');
    var sub = item.querySelector('.sub');
    sub.innerHTML = '';
    subs.forEach(function (s, i) { sub.appendChild(el('span', i === 0 && /\//.test(s) ? 'chip' : '', null)).textContent = s; });
    to.appendChild(item);
    if (!calm) { item.classList.add('tmd-new'); }
    [from, to].forEach(function (list) {
      var col = list.closest('.tmd-col');
      var n = list.querySelectorAll('.tmd-item').length;
      col.querySelector('h4 i').textContent = String(n);
      var empty = col.querySelector('.empty');
      if (empty) empty.hidden = n > 0;
    });
  }

  function play(which) {
    var s = STORY[which];
    var btns = ask.querySelectorAll('button[data-answer]');
    btns.forEach(function (b) { b.disabled = true; if (b.getAttribute('data-answer') === which) b.classList.add('pick'); });
    ask.setAttribute('data-done', '');
    var picked = ask.querySelector('button.pick').textContent;

    msg(picked, true);
    later(700, function () { ask.hidden = true; });
    act('', 'you', 'You answered #12');
    mateState('Working now', { spin: true });
    moveItem('doing', '', ['worker starting']);

    later(900, function () { msg(s.reply); });
    later(1600, function () {
      act('', 'branch', 'Worker started on #12 · ' + s.task);
      mateState('1 worker running', { spin: true });
      var li = el('li', null, '<span class="tmd-spin" aria-label="Running"></span><span></span><span class="age">now</span>');
      li.children[1].textContent = s.wtitle;
      li.setAttribute('data-new', '');
      $('.tmd-workers').insertBefore(li, $('.tmd-workers').firstChild);
      $('[data-item="12"] .sub').innerHTML = '<span class="chip">cass/12-split-cents-q7tm</span><span>worker running</span>';
    });
    later(4100, function () {
      act('ok', 'ok', 'Worker finished in ' + s.took + ' · ' + s.tests);
      var w = $('.tmd-workers li[data-new] .tmd-spin');
      if (w) w.outerHTML = ICON.branch.replace('<svg ', '<svg class="tmd-br" ');
      mateState('Working now', { spin: true });
    });
    later(4900, function () {
      msg(s.report);
      act('', 'move', '#12 moved to Waiting · on your merge');
      moveItem('waiting', 'waiting', s.sub);
      mateState('2 open items · now');
      var again = el('button', 'tmd-replay', 'Play again');
      again.type = 'button';
      again.addEventListener('click', reset);
      root.appendChild(again);
      again.focus({ preventScroll: true });
    });
  }

  function wire() {
    chat = $('.tmd-chat');
    ask = $('.tmd-ask');
    ask.querySelectorAll('button[data-answer]').forEach(function (b) {
      b.addEventListener('click', function () { if (!ask.hasAttribute('data-done')) play(b.getAttribute('data-answer')); });
    });
  }

  function reset() {
    timers.forEach(clearTimeout);
    timers = [];
    root.innerHTML = start;
    wire();
    var first = ask.querySelector('button[data-answer]');
    if (first) first.focus({ preventScroll: true });
  }

  wire();
})();
