// Hero: the main idea in a small drawing of Akron's chat, on the right of the hero (owner, 5 Dec 05:31 and
// 05:55: "showcase the main usage, the main feature, and good animation"; "on the right side of the hero, a small
// main concept demo like before"; "do not duplicate anything"). You ask once; Auto reads the request and your
// plans and picks Claude; the agent reads, edits and runs the tests (the output plays under the row); Claude
// reaches its 5-hour limit and Codex carries on in the same chat until the tests pass. The full app (editor,
// terminal, sidebar) is the tour further down, so it is not drawn twice. One scene, not a slide show (item 109):
// the page's HTML is the last frame. The first time it is on screen it plays in once and holds; Replay plays it
// again. With reduced motion, or without scripts, the last frame shows at once. Text only, never markup.
(() => {
  const root = document.getElementById('hero-run');
  if (!root) return;
  const $ = (s, el) => (el || root).querySelector(s);
  const $$ = (s, el) => Array.from((el || root).querySelectorAll(s));
  const win = $('.tw');
  const msgs = $('.tw-msgs');
  const input = $('.hr-input');
  const send = $('.tw-boxrow .send');
  const items = $$('.hr-m');
  const answer = $('.hr-answer');
  const replay = $('.hr-replay');
  if (!win || !msgs || !input || !items.length) return;

  // The last frame, read from the HTML so the two can never disagree.
  const S = {
    placeholder: input.textContent,
    ask: items[0].firstChild ? items[0].firstChild.textContent.trim() : '',
    st: new Map(items.map((row) => { const st = $('.st', row); return [row, st ? st.className : '']; })),
    meters: $$('.tw-status .meter[data-p]').map((el) => ({
      el, p: el.dataset.p, start: Number(el.dataset.start || 0), cls: el.className,
      bar: $('.bar i', el), label: $('b', el),
    })),
  };
  S.meters.forEach((m) => { m.v = m.bar.style.getPropertyValue('--v'); m.text = m.label.textContent; });

  const still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const meter = (p) => S.meters.find((m) => m.p === p);
  function setMeter(p, v) {
    const m = meter(p);
    if (!m) return;
    if (v === 'end') { m.el.className = m.cls; m.bar.style.setProperty('--v', m.v); m.label.textContent = m.text; return; }
    m.el.classList.remove('limit');
    m.bar.style.setProperty('--v', String(v));
    m.label.textContent = `${Math.round(Number(v) * 100)}%`;
  }
  const apply = (row) => { const [p, v] = String(row.dataset.meter || '').split(':'); if (p && v) setMeter(p, v); };
  const toEnd = (smooth) => {
    const top = msgs.scrollHeight;
    if (smooth && msgs.scrollTo) msgs.scrollTo({ top, behavior: 'smooth' }); else msgs.scrollTop = top;
  };
  const pop = (el) => { if (!el) return; el.classList.remove('hr-hide', 'hr-pop'); void el.offsetWidth; el.classList.add('hr-pop'); };

  // The answer streams word by word: each word becomes its own span (text nodes only).
  const words = [];
  function splitWords(node) {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 1) { splitWords(child); continue; }
      if (child.nodeType !== 3) continue;
      const frag = document.createDocumentFragment();
      for (const part of child.textContent.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { frag.appendChild(document.createTextNode(part)); continue; }
        const w = document.createElement('span');
        w.className = 'hr-w';
        w.textContent = part;
        frag.appendChild(w);
        words.push(w);
      }
      node.replaceChild(frag, child);
    }
  }

  /** The last frame: what the HTML shows. */
  function show() {
    delete root.dataset.stage;
    input.textContent = S.placeholder; input.classList.remove('hr-typed');
    $$('.hr-hide, .hr-pop').forEach((el) => el.classList.remove('hr-hide', 'hr-pop'));
    words.forEach((w) => w.classList.remove('hr-dim'));
    items.forEach((row) => { row.classList.remove('hr-busy'); const st = $('.st', row); if (st) st.className = S.st.get(row); });
    S.meters.forEach((m) => setMeter(m.p, 'end'));
    toEnd(false);
  }

  /** The start of the play-in: an empty chat, nothing picked, the plans as they were. */
  function reset() {
    root.dataset.stage = 'auto';
    input.textContent = S.placeholder; input.classList.remove('hr-typed');
    items.forEach((row) => { row.classList.add('hr-hide'); row.classList.remove('hr-pop', 'hr-busy'); });
    $$('.hr-chips > span, .hr-pick, .hr-limit-b, .hr-out .tl').forEach((el) => el.classList.add('hr-hide'));
    words.forEach((w) => w.classList.add('hr-dim'));
    S.meters.forEach((m) => { m.el.classList.remove('on'); setMeter(m.p, m.start); });
    msgs.scrollTop = 0;
  }

  /** A tool works (spinner, no result yet), then shows its result. */
  async function work(row, ms) {
    const st = $('.st', row);
    row.classList.add('hr-busy'); if (st) st.className = 'st run';
    pop(row); toEnd(true);
    await wait(ms);
    const lines = $$('.hr-out .tl', row);
    for (const l of lines) { pop(l); toEnd(true); await wait(360); }
    row.classList.remove('hr-busy'); if (st) st.className = S.st.get(row);
    apply(row); await wait(420);
  }

  async function step(row) {
    const k = row.classList;
    if (k.contains('tw-user-msg')) { pop(row); await wait(600); return; }
    if (k.contains('hr-route')) {
      pop(row); toEnd(true); await wait(420);
      for (const c of $$('.hr-chips > span', row)) { pop(c); await wait(240); }
      await wait(360);
      // The pick: the model is named in the chat, the composer and its meter at once, not before.
      pop($('.hr-pick', row));
      root.dataset.stage = 'claude';
      if (meter('claude')) meter('claude').el.classList.add('on');
      toEnd(true); await wait(800); return;
    }
    if (k.contains('hr-tool') || k.contains('hr-run')) { await work(row, k.contains('hr-run') ? 700 : 620); return; }
    if (k.contains('hr-limit')) {
      pop(row); apply(row); toEnd(true); await wait(1300);
      pop($('.hr-limit-b', row));
      root.dataset.stage = 'end';
      if (meter('codex')) meter('codex').el.classList.add('on');
      toEnd(true); await wait(900); return;
    }
    if (k.contains('hr-answer')) {
      pop(row); toEnd(true);
      for (const w of words) { w.classList.remove('hr-dim'); await wait(30); }
      await wait(300); return;
    }
    pop(row); apply(row); toEnd(true); await wait(200);
  }

  let playing = false;
  async function play() {
    playing = true;
    if (replay) replay.hidden = true;
    reset();
    await wait(500);
    // you ask
    input.textContent = ''; input.classList.add('hr-typed');
    for (const ch of S.ask) { input.textContent += ch; await wait(26); }
    await wait(300);
    if (send) { send.classList.add('hr-sent'); setTimeout(() => send.classList.remove('hr-sent'), 170); }
    input.textContent = S.placeholder; input.classList.remove('hr-typed');
    for (const row of items) await step(row);
    playing = false;
    if (replay) replay.hidden = false;
  }

  // ---------- once, the first time it is on screen ----------
  const canPlay = !still && 'IntersectionObserver' in window;
  if (!canPlay) { show(); return; }
  if (answer) splitWords(answer);
  reset(); // before the first look, so the play-in starts from an empty chat
  const go = () => { if (playing) return; play().catch(() => { playing = false; show(); }); };
  const io = new IntersectionObserver((es) => {
    if (!es.some((e) => e.isIntersecting)) return;
    io.disconnect();
    go();
  }, { threshold: 0.3 });
  io.observe(win);
  if (replay) replay.addEventListener('click', go);
})();
