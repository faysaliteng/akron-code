/* LUMEN One — product site
   Plain script (no build step). Three.js is loaded on demand from a pinned CDN
   version with a dynamic import, so the page also works when opened from disk. */
(function () {
  'use strict';

  const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

  document.documentElement.classList.add('js');

  /* ------------------------------------------------------------------ utils */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const easeInOutCubic = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = motionQuery.matches;
  const onMotionChange = (e) => { reducedMotion = e.matches; };
  if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
  else if (motionQuery.addListener) motionQuery.addListener(onMotionChange);

  /** Approximate black-body colour (Tanner Helland's fit). Returns 0–255 RGB. */
  function kelvinToRGB(kelvin) {
    const t = kelvin / 100;
    let r, g, b;
    if (t <= 66) {
      r = 255;
      g = 99.4708025861 * Math.log(t) - 161.1195681661;
      b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    } else {
      r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
      g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
      b = 255;
    }
    return [clamp(Math.round(r), 0, 255), clamp(Math.round(g), 0, 255), clamp(Math.round(b), 0, 255)];
  }

  function describeKelvin(k) {
    if (k < 3100) return 'Candlelit';
    if (k < 3700) return 'Warm';
    if (k < 4500) return 'Neutral';
    if (k < 5500) return 'Daylight';
    return 'Crisp';
  }

  /* ------------------------------------------------------------------ state */
  const PRICE = 249;
  const FINISHES = {
    graphite: { label: 'Graphite', color: '#3e4044', accent: '#1f2023', roughness: 0.36, metalness: 0.72, css: '#43464a' },
    sand:     { label: 'Sand',     color: '#cdb795', accent: '#8f7b5c', roughness: 0.58, metalness: 0.12, css: '#d2bf9e' },
    sage:     { label: 'Sage',     color: '#8a9b84', accent: '#5b6a57', roughness: 0.52, metalness: 0.12, css: '#93a48c' },
  };
  const MODES = { focus: 'Focus', ambient: 'Ambient' };

  const state = { kelvin: 4000, brightness: 80, finish: 'graphite', mode: 'focus' };
  const subscribers = [];
  function setState(patch) {
    const prev = Object.assign({}, state);
    Object.assign(state, patch);
    syncUI();
    subscribers.forEach((fn) => fn(state, prev));
  }

  /* --------------------------------------------------------- configurator UI */
  const ui = {
    kelvin: $('#kelvin'),
    kelvinOut: $('#kelvin-out'),
    brightness: $('#brightness'),
    brightnessOut: $('#brightness-out'),
    finishName: $('#finish-name'),
    lumen: $('#lumen-out'),
    watt: $('#watt-out'),
    mood: $('#mood-out'),
    status: $('#cfg-status'),
    formFinish: $('#f-finish'),
    summaryName: $('#summary-name'),
    summaryMeta: $('#summary-meta'),
  };
  const root = document.documentElement;

  function syncUI() {
    const k = state.kelvin;
    const b = state.brightness;
    const [r, g, bl] = kelvinToRGB(k);

    if (+ui.kelvin.value !== k) ui.kelvin.value = k;
    if (+ui.brightness.value !== b) ui.brightness.value = b;
    ui.kelvinOut.textContent = `${k} K`;
    ui.kelvin.setAttribute('aria-valuetext', `${k} kelvin, ${describeKelvin(k).toLowerCase()}`);
    ui.brightnessOut.textContent = b === 0 ? 'Off' : `${b}%`;
    ui.brightness.setAttribute('aria-valuetext', b === 0 ? 'Off' : `${b} percent`);
    ui.brightness.style.setProperty('--pct', `${b}%`);

    ui.lumen.textContent = `${Math.round(8 * b)} lm`;
    ui.watt.textContent = `${(0.3 + 0.117 * b).toFixed(1)} W`;
    ui.mood.textContent = b === 0 ? 'Off' : describeKelvin(k);

    const finish = FINISHES[state.finish];
    ui.finishName.textContent = finish.label;
    const finishRadio = $(`input[name="finish"][value="${state.finish}"]`);
    if (finishRadio && !finishRadio.checked) finishRadio.checked = true;
    const modeRadio = $(`input[name="mode"][value="${state.mode}"]`);
    if (modeRadio && !modeRadio.checked) modeRadio.checked = true;
    if (ui.formFinish.value !== state.finish) ui.formFinish.value = state.finish;

    ui.summaryName.textContent = `${finish.label} finish`;
    ui.summaryMeta.textContent = `${MODES[state.mode]} mode · ${k} K · ${b === 0 ? 'off' : b + '%'}`;

    root.style.setProperty('--lamp-rgb', `${r} ${g} ${bl}`);
    root.style.setProperty('--lamp-level', (b / 100).toFixed(2));
    root.style.setProperty('--finish-color', finish.css);
  }

  ui.kelvin.addEventListener('input', () => setState({ kelvin: +ui.kelvin.value }));
  ui.brightness.addEventListener('input', () => setState({ brightness: +ui.brightness.value }));
  $$('input[name="finish"]').forEach((el) =>
    el.addEventListener('change', () => { if (el.checked) setState({ finish: el.value }); })
  );
  $$('input[name="mode"]').forEach((el) =>
    el.addEventListener('change', () => {
      if (!el.checked) return;
      setState({ mode: el.value });
      ui.status.textContent = el.value === 'focus'
        ? 'Focus mode: the shade tilts down for a concentrated pool of light.'
        : 'Ambient mode: the lamp turns to wash the wall with soft, indirect light.';
    })
  );
  ui.formFinish.addEventListener('change', () => setState({ finish: ui.formFinish.value }));

  syncUI();

  /* ------------------------------------------------------------------ header */
  const header = $('#site-header');
  const menuToggle = $('.menu-toggle');
  const navList = $('#nav-list');

  function closeMenu(returnFocus) {
    if (menuToggle.getAttribute('aria-expanded') !== 'true') return;
    menuToggle.setAttribute('aria-expanded', 'false');
    navList.classList.remove('is-open');
    if (returnFocus) menuToggle.focus();
  }
  menuToggle.addEventListener('click', () => {
    const open = menuToggle.getAttribute('aria-expanded') !== 'true';
    menuToggle.setAttribute('aria-expanded', String(open));
    navList.classList.toggle('is-open', open);
    if (open) { const first = $('a', navList); if (first) first.focus(); }
  });
  navList.addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(true); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.site-nav')) closeMenu(false);
  });

  const navLinks = $$('.nav-list a');
  const sectionsForNav = ['design', 'light', 'specs', 'preorder'].map((id) => document.getElementById(id));

  /* ------------------------------------------------------ scroll-driven bits */
  const designSection = $('#design');
  const designSteps = $$('.design-step');
  const designProgressEl = $('.design-progress');
  let designProgress = 0;
  let activeStep = -1;

  function updateScroll() {
    const y = window.scrollY;
    header.classList.toggle('is-scrolled', y > 24);

    // Design section progress 0..1 across its sticky run
    const rect = designSection.getBoundingClientRect();
    const run = Math.max(1, rect.height - window.innerHeight);
    designProgress = clamp(-rect.top / run, 0, 1);
    designProgressEl.style.setProperty('--design-p', designProgress.toFixed(3));
    const step = clamp(Math.floor(((designProgress - 0.06) / 0.86) * 4), 0, 3);
    if (step !== activeStep) {
      activeStep = step;
      designSteps.forEach((el, i) => {
        el.classList.toggle('is-active', i === step);
        el.classList.toggle('is-past', i < step);
      });
    }

    // Current section in nav
    const mid = window.innerHeight * 0.4;
    let current = null;
    sectionsForNav.forEach((sec) => {
      const r = sec.getBoundingClientRect();
      if (r.top <= mid && r.bottom > mid) current = sec.id;
    });
    navLinks.forEach((a) => {
      if (a.getAttribute('href') === `#${current}`) a.setAttribute('aria-current', 'true');
      else a.removeAttribute('aria-current');
    });
  }
  let scrollQueued = false;
  function queueScroll() {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => { scrollQueued = false; updateScroll(); });
  }
  window.addEventListener('scroll', queueScroll, { passive: true });
  window.addEventListener('resize', queueScroll);
  updateScroll();

  // Reveal-on-scroll
  const revealEls = $$('[data-reveal]');
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) { entry.target.classList.add('is-visible'); io.unobserve(entry.target); }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    revealEls.forEach((el) => io.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }

  /* -------------------------------------------------- light-that-adapts demo */
  const day = {
    input: $('#daytime'),
    out: $('#day-out'),
    clock: $('#day-clock'),
    line: $('#day-line'),
    area: $('#day-area'),
    grad: $('#day-grad'),
    marker: $('#day-marker'),
    dot: $('#day-dot'),
    apply: $('#apply-day'),
  };
  const CH = { x0: 40, x1: 580, yTop: 30, yBot: 180 };

  function dayCurve(h) {
    const s = h > 6 && h < 20 ? Math.sin((Math.PI * (h - 6)) / 14) : 0;
    const kelvin = Math.round((2700 + 3800 * Math.pow(s, 1.4)) / 50) * 50;
    const brightness = Math.round(30 + 70 * Math.pow(s, 0.8));
    return { kelvin, brightness };
  }
  const xForHour = (h) => CH.x0 + ((CH.x1 - CH.x0) * h) / 24;
  const yForKelvin = (k) => CH.yBot - ((CH.yBot - CH.yTop) * (k - 2700)) / 3800;
  const fmtHour = (h) => {
    const hh = Math.floor(h) % 24;
    const mm = Math.round((h - Math.floor(h)) * 60);
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  };

  (function buildDayChart() {
    const svgNS = 'http://www.w3.org/2000/svg';
    let d = '';
    for (let i = 0; i <= 96; i++) {
      const h = (i / 96) * 24;
      d += `${i ? 'L' : 'M'}${xForHour(h).toFixed(1)} ${yForKelvin(dayCurve(h).kelvin).toFixed(1)} `;
    }
    day.line.setAttribute('d', d);
    day.area.setAttribute('d', `${d}L${CH.x1} ${CH.yBot} L${CH.x0} ${CH.yBot} Z`);
    const stops = [];
    for (let h = 0; h <= 24; h += 2) {
      const [r, g, b] = kelvinToRGB(dayCurve(h).kelvin);
      const stop = document.createElementNS(svgNS, 'stop');
      stop.setAttribute('offset', (h / 24).toFixed(3));
      stop.setAttribute('stop-color', `rgb(${r},${g},${b})`);
      day.grad.appendChild(stop);
      stops.push(`rgb(${r} ${g} ${b}) ${((h / 24) * 100).toFixed(1)}%`);
    }
    day.input.style.setProperty('--day-track', `linear-gradient(90deg, ${stops.join(', ')})`);
  })();

  function updateDay() {
    const h = +day.input.value;
    const { kelvin, brightness } = dayCurve(h);
    const [r, g, b] = kelvinToRGB(kelvin);
    const x = xForHour(h);
    const y = yForKelvin(kelvin);
    day.marker.setAttribute('x1', x); day.marker.setAttribute('x2', x);
    day.dot.setAttribute('cx', x); day.dot.setAttribute('cy', y);
    day.out.textContent = `${kelvin} K · ${brightness}%`;
    day.clock.textContent = fmtHour(h);
    day.input.setAttribute('aria-valuetext', `${fmtHour(h)}: ${kelvin} kelvin at ${brightness} percent`);
    root.style.setProperty('--day-rgb', `${r} ${g} ${b}`);
    root.style.setProperty('--day-level', (brightness / 100).toFixed(2));
    return { kelvin, brightness };
  }
  day.input.addEventListener('input', updateDay);
  updateDay();
  day.apply.addEventListener('click', () => {
    const { kelvin, brightness } = updateDay();
    setState({ kelvin, brightness });
    ui.status.textContent = `Configurator set to ${kelvin} kelvin at ${brightness} percent.`;
    document.getElementById('configure').scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth' });
    ui.kelvin.focus({ preventScroll: true });
  });

  /* ---------------------------------------------------------- pre-order form */
  const form = $('#preorder-form');
  const fields = {
    name: $('#f-name'),
    email: $('#f-email'),
    country: $('#f-country'),
    qty: $('#f-qty'),
    consent: $('#f-consent'),
  };
  const errorSummary = $('#error-summary');
  const errorList = $('#error-list');
  const success = $('#order-success');
  const stepBtns = $$('.stepper-btn');
  const touched = new Set();

  const validators = {
    name(v) {
      v = v.trim();
      if (!v) return 'Enter your full name.';
      if (v.length < 2) return 'Your name looks a little short.';
      return '';
    },
    email(v) {
      v = v.trim();
      if (!v) return 'Enter your email address.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return 'Enter an email address like name@example.com.';
      return '';
    },
    country(v) { return v ? '' : 'Choose the country we should ship to.'; },
    qty(v) {
      if (v === '') return 'Enter a quantity.';
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) return 'Quantity must be a whole number, at least 1.';
      if (n > 4) return 'You can reserve up to 4 lamps per order.';
      return '';
    },
    consent(_, el) { return el.checked ? '' : 'Please confirm you understand how pre-order payment works.'; },
  };

  function validateField(key) {
    const el = fields[key];
    const msg = validators[key](el.value, el);
    const errEl = document.getElementById(`err-${key}`);
    errEl.textContent = msg;
    if (msg) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
    return msg;
  }

  Object.keys(fields).forEach((key) => {
    const el = fields[key];
    const evt = el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener('blur', () => { if (el.value !== '' || el.type === 'checkbox') touched.add(key); if (touched.has(key)) validateField(key); });
    el.addEventListener(evt, () => {
      if (touched.has(key) || el.getAttribute('aria-invalid') === 'true') validateField(key);
      if (key === 'qty') updateSummary();
    });
  });

  function qtyValue() {
    const n = parseInt(fields.qty.value, 10);
    return Number.isFinite(n) ? clamp(n, 1, 4) : 1;
  }
  function updateSummary() {
    const q = qtyValue();
    $('#summary-qty').textContent = q;
    $('#summary-total').textContent = `$${(PRICE * q).toLocaleString('en-US')}`;
    stepBtns[0].disabled = q <= 1;
    stepBtns[1].disabled = q >= 4;
  }
  stepBtns.forEach((btn) => btn.addEventListener('click', () => {
    fields.qty.value = clamp(qtyValue() + Number(btn.dataset.step), 1, 4);
    validateField('qty');
    updateSummary();
    if (btn.disabled) fields.qty.focus();
  }));
  updateSummary();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const errors = [];
    Object.keys(fields).forEach((key) => {
      touched.add(key);
      const msg = validateField(key);
      if (msg) errors.push({ key, msg });
    });
    errorList.textContent = '';
    if (errors.length) {
      errors.forEach(({ key, msg }) => {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = `#${fields[key].id}`;
        a.textContent = msg;
        a.addEventListener('click', (ev) => { ev.preventDefault(); fields[key].focus(); });
        li.appendChild(a);
        errorList.appendChild(li);
      });
      errorSummary.hidden = false;
      errorSummary.setAttribute('role', 'alert');
      errorSummary.focus();
      return;
    }
    errorSummary.hidden = true;
    errorSummary.removeAttribute('role');

    const ref = 'LMN-' + Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, '7');
    const q = qtyValue();
    const finish = FINISHES[state.finish].label;
    const firstName = fields.name.value.trim().split(/\s+/)[0];
    $('#success-text').textContent =
      `Thanks, ${firstName}. We've reserved ${q} × LUMEN One in ${finish} for delivery to ${fields.country.value}. ` +
      `We'd email ${fields.email.value.trim()} before it ships — though in this demo, nothing has actually been sent.`;
    $('#success-ref').textContent = ref;
    form.hidden = true;
    success.hidden = false;
    $('#success-title').focus();
  });

  $('#order-again').addEventListener('click', () => {
    form.reset();
    touched.clear();
    Object.keys(fields).forEach((key) => {
      fields[key].removeAttribute('aria-invalid');
      document.getElementById(`err-${key}`).textContent = '';
    });
    ui.formFinish.value = state.finish;
    updateSummary();
    success.hidden = true;
    form.hidden = false;
    fields.name.focus();
  });

  /* ======================================================================
     3D
     ====================================================================== */
  const heroStage = $('#hero-stage');
  const designStage = $('#design-stage');

  function hasWebGL() {
    try {
      const c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) { return false; }
  }

  function showFallback() {
    root.classList.add('no-webgl');
    heroStage.removeAttribute('tabindex');
    heroStage.setAttribute('role', 'img');
    heroStage.setAttribute('aria-label', 'Illustration of the LUMEN One desk lamp. The interactive 3D preview is unavailable in this browser.');
    heroStage.removeAttribute('aria-roledescription');
    heroStage.removeAttribute('aria-describedby');
  }

  async function init3D() {
    if (!hasWebGL()) { showFallback(); return; }
    let THREE;
    try {
      THREE = await import(THREE_URL);
    } catch (err) {
      console.warn('LUMEN: 3D preview unavailable (could not load Three.js).', err);
      showFallback();
      return;
    }
    try {
      startScenes(THREE);
    } catch (err) {
      console.warn('LUMEN: 3D preview failed to start.', err);
      showFallback();
    }
  }

  /* ----------------------------------------------- procedural textures */
  function canvasTexture(THREE, size, draw, opts = {}) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    const tex = new THREE.CanvasTexture(c);
    if (opts.srgb !== false) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeGlowTexture(THREE) {
    return canvasTexture(THREE, 128, (ctx, s) => {
      const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.2, 'rgba(255,255,255,0.55)');
      g.addColorStop(0.5, 'rgba(255,255,255,0.12)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
    });
  }

  function makeShadowBlobTexture(THREE) {
    return canvasTexture(THREE, 128, (ctx, s) => {
      const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(0,0,0,0.85)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.35)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
    });
  }

  // Seeded PRNG so the wood looks the same on every load.
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeWoodTexture(THREE, renderer) {
    const rand = mulberry32(7);
    const tex = canvasTexture(THREE, 1024, (ctx, s) => {
      const base = ctx.createLinearGradient(0, 0, 0, s);
      base.addColorStop(0, '#5b3e2a');
      base.addColorStop(0.5, '#664631');
      base.addColorStop(1, '#573b28');
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, s, s);
      // planks
      const planks = 4;
      for (let p = 0; p < planks; p++) {
        const y0 = (p * s) / planks;
        ctx.fillStyle = `rgba(${rand() > 0.5 ? '255,220,180' : '30,15,5'},${0.03 + rand() * 0.05})`;
        ctx.fillRect(0, y0, s, s / planks);
      }
      // grain
      for (let i = 0; i < 260; i++) {
        const y = rand() * s;
        const amp = 2 + rand() * 9;
        const freq = 0.002 + rand() * 0.006;
        const phase = rand() * 10;
        const dark = rand() > 0.35;
        ctx.strokeStyle = dark ? `rgba(35,18,8,${0.06 + rand() * 0.16})` : `rgba(230,180,130,${0.03 + rand() * 0.07})`;
        ctx.lineWidth = 0.6 + rand() * 2.2;
        ctx.beginPath();
        for (let x = -10; x <= s + 10; x += 8) {
          const yy = y + Math.sin(x * freq + phase) * amp + Math.sin(x * freq * 3.7 + phase * 2) * amp * 0.25;
          if (x === -10) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      // plank seams
      ctx.strokeStyle = 'rgba(20,10,4,0.55)';
      ctx.lineWidth = 2;
      for (let p = 1; p < planks; p++) {
        ctx.beginPath(); ctx.moveTo(0, (p * s) / planks); ctx.lineTo(s, (p * s) / planks); ctx.stroke();
      }
    });
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return tex;
  }

  function makePlasterTexture(THREE) {
    const rand = mulberry32(21);
    const tex = canvasTexture(THREE, 256, (ctx, s) => {
      ctx.fillStyle = '#807466';
      ctx.fillRect(0, 0, s, s);
      const img = ctx.getImageData(0, 0, s, s);
      for (let i = 0; i < img.data.length; i += 4) {
        const n = (rand() - 0.5) * 18;
        img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n;
      }
      ctx.putImageData(img, 0, 0);
    });
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(6, 3);
    return tex;
  }

  /** A soft studio environment for reflections, built from a few glowing panels. */
  function makeEnvironment(THREE, renderer, warmth) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const env = new THREE.Scene();
    const room = new THREE.Mesh(
      new THREE.BoxGeometry(10, 10, 10),
      new THREE.MeshBasicMaterial({ color: new THREE.Color('#2a2521'), side: THREE.BackSide })
    );
    env.add(room);
    const panel = (hex, intensity, pos, scale) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(intensity), side: THREE.DoubleSide })
      );
      m.position.set(pos[0], pos[1], pos[2]);
      m.scale.set(scale[0], scale[1], 1);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    panel('#ffffff', 2.2, [0, 4.9, 0], [5, 5]);
    panel(warmth || '#ffd9b0', 2.0, [-4.9, 1.5, 1.5], [2.5, 5]);
    panel('#cfdcff', 1.2, [4.9, 2, -1], [2.5, 4]);
    panel('#ffffff', 0.8, [0, 1, 4.9], [6, 2]);
    const tex = pmrem.fromScene(env, 0.04).texture;
    pmrem.dispose();
    env.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    return tex;
  }

  /* ------------------------------------------------------- lamp model */
  const L1 = 3.2; // lower arm length
  const L2 = 3.0; // upper arm length
  const SHADE_TOP = -0.32;
  const SHADE_H = 1.05;
  const SHADE_R = 0.86;
  const BULB_Y = -0.92;

  // Poses: angles in radians. `shade` is the absolute shade angle (0 = straight down).
  const POSES = {
    focus:   { yaw: -0.3, a1: 0.34, a2: -2.02, shade: 0.16, spot: 0.6, penumbra: 0.6, amb: 0 },
    ambient: { yaw: 0.95, a1: 0.06, a2: -1.22, shade: 1.78, spot: 0.98, penumbra: 0.95, amb: 1 },
    studio:  { yaw: 0, a1: 0.22, a2: -1.62, shade: 0.5 },
  };

  function createMaterials(THREE) {
    const f = FINISHES[state.finish];
    return {
      finish: new THREE.MeshStandardMaterial({ color: f.color, roughness: f.roughness, metalness: f.metalness, envMapIntensity: 0.9 }),
      accent: new THREE.MeshStandardMaterial({ color: f.accent, roughness: 0.32, metalness: 0.8, envMapIntensity: 1 }),
      chrome: new THREE.MeshStandardMaterial({ color: '#e7e2da', roughness: 0.16, metalness: 1, envMapIntensity: 1.2 }),
      brass: new THREE.MeshStandardMaterial({ color: '#c9a36a', roughness: 0.3, metalness: 1, envMapIntensity: 1 }),
      rubber: new THREE.MeshStandardMaterial({ color: '#141414', roughness: 0.95, metalness: 0 }),
      inner: new THREE.MeshStandardMaterial({ color: '#f3efe8', roughness: 0.55, metalness: 0, side: THREE.BackSide, envMapIntensity: 0.4 }),
      bulb: new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffd7a8', emissiveIntensity: 4, roughness: 0.4 }),
      ring: new THREE.MeshBasicMaterial({ color: '#ffd7a8', toneMapped: false }),
    };
  }

  class HelixCurve {
    constructor(THREE, radius, length, turns) {
      const curve = new THREE.Curve();
      curve.getPoint = (t, target = new THREE.Vector3()) => {
        const a = t * turns * Math.PI * 2;
        return target.set(Math.cos(a) * radius, t * length, Math.sin(a) * radius);
      };
      return curve;
    }
  }

  function buildLamp(THREE, mats, opts) {
    const root = new THREE.Group();
    const parts = { hingeCaps: [], rods1: [], rods2: [] };
    const shadowy = (m) => { m.castShadow = true; m.receiveShadow = true; return m; };

    // --- Base
    const base = new THREE.Group();
    root.add(base);
    parts.base = base;
    const profile = [[0, 0], [1.16, 0], [1.24, 0.025], [1.27, 0.09], [1.25, 0.19], [1.17, 0.27], [0.95, 0.31], [0, 0.31]]
      .map(([x, y]) => new THREE.Vector2(x, y));
    base.add(shadowy(new THREE.Mesh(new THREE.LatheGeometry(profile, 80), mats.finish)));
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(1.18, 1.18, 0.03, 64), mats.rubber);
    foot.position.y = 0.01;
    base.add(foot);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.78, 0.016, 10, 96), mats.ring);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.312;
    base.add(ring);

    // --- Swivel hub
    const swivel = new THREE.Group();
    swivel.position.y = 0.31;
    root.add(swivel);
    parts.swivel = swivel;
    const hub = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.25, 0.34, 40), mats.accent));
    hub.position.y = 0.17;
    swivel.add(hub);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.04, 40), mats.brass);
    collar.position.y = 0.02;
    swivel.add(collar);

    function addHinge(group, r) {
      const knuckle = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.36, 32), mats.accent));
      knuckle.rotation.x = Math.PI / 2;
      group.add(knuckle);
      [-1, 1].forEach((s) => {
        const cap = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.07, 28), mats.brass));
        cap.rotation.x = Math.PI / 2;
        cap.userData.side = s;
        cap.userData.restZ = s * 0.215;
        cap.position.z = cap.userData.restZ;
        group.add(cap);
        parts.hingeCaps.push(cap);
      });
    }

    function addRods(group, length, list) {
      [-1, 1].forEach((s) => {
        const rod = shadowy(new THREE.Mesh(new THREE.CapsuleGeometry(0.052, length - 0.1, 6, 16), mats.finish));
        rod.position.set(0, length / 2, s * 0.13);
        rod.userData.side = s;
        group.add(rod);
        list.push(rod);
      });
    }

    // --- Shoulder + lower arm
    const shoulder = new THREE.Group();
    shoulder.position.y = 0.5;
    swivel.add(shoulder);
    parts.shoulder = shoulder;
    addHinge(shoulder, 0.15);
    addRods(shoulder, L1, parts.rods1);
    const spring = new THREE.Mesh(
      new THREE.TubeGeometry(new HelixCurve(THREE, 0.06, 1.5, 15), 360, 0.011, 6, false),
      mats.chrome
    );
    spring.position.y = 0.55;
    spring.castShadow = true;
    shoulder.add(spring);
    parts.spring = spring;
    const springRod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 2.4, 8), mats.chrome);
    springRod.position.y = 1.6;
    shoulder.add(springRod);

    // --- Elbow + upper arm
    const elbow = new THREE.Group();
    elbow.position.y = L1;
    shoulder.add(elbow);
    parts.elbow = elbow;
    addHinge(elbow, 0.14);
    addRods(elbow, L2, parts.rods2);

    // --- Head + shade
    const head = new THREE.Group();
    head.position.y = L2;
    elbow.add(head);
    parts.head = head;
    addHinge(head, 0.12);

    const shade = new THREE.Group();
    head.add(shade);
    parts.shadeGroup = shade;
    const neck = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.36, 20), mats.accent));
    neck.position.y = -0.17;
    shade.add(neck);

    const shell = new THREE.Group();
    shade.add(shell);
    parts.shell = shell;
    const shadeProfile = [
      [SHADE_R, 0], [SHADE_R * 0.985, 0.08], [SHADE_R * 0.9, 0.36], [SHADE_R * 0.72, 0.68],
      [SHADE_R * 0.46, 0.92], [SHADE_R * 0.22, 1.02], [0.001, SHADE_H],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const shadeGeo = new THREE.LatheGeometry(shadeProfile, 80);
    const outer = shadowy(new THREE.Mesh(shadeGeo, mats.finish));
    outer.position.y = SHADE_TOP - SHADE_H;
    shell.add(outer);
    const inner = new THREE.Mesh(shadeGeo, mats.inner);
    inner.scale.set(0.965, 0.975, 0.965);
    inner.position.y = SHADE_TOP - SHADE_H;
    shell.add(inner);
    const rim = shadowy(new THREE.Mesh(new THREE.TorusGeometry(SHADE_R, 0.022, 12, 96), mats.finish));
    rim.rotation.x = Math.PI / 2;
    rim.position.y = SHADE_TOP - SHADE_H;
    shell.add(rim);

    // LED module: heat sink + emitter
    const module = new THREE.Group();
    module.position.y = BULB_Y;
    shade.add(module);
    parts.module = module;
    const sink = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.14, 32), mats.accent);
    sink.position.y = 0.12;
    module.add(sink);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.26, 40, 20, 0, Math.PI * 2, Math.PI * 0.35, Math.PI * 0.65), mats.bulb);
    bulb.position.y = 0.12;
    module.add(bulb);
    parts.bulb = bulb;

    // Rest positions for the exploded view
    parts.rest = {
      baseY: base.position.y,
      swivelY: swivel.position.y,
      shoulderY: shoulder.position.y,
      elbowY: elbow.position.y,
      headY: head.position.y,
      moduleY: module.position.y,
      shellY: shell.position.y,
      springX: spring.position.x,
    };

    // --- Lights that live inside the shade
    if (opts.glowTexture) {
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: opts.glowTexture, color: '#ffd7a8', blending: THREE.AdditiveBlending,
        transparent: true, depthWrite: false, toneMapped: false,
      }));
      glow.position.y = BULB_Y - 0.08;
      glow.scale.setScalar(opts.glowSize || 1.6);
      shade.add(glow);
      parts.glow = glow;
    }
    if (opts.spot) {
      const spot = new THREE.SpotLight('#ffd7a8', 60, 0, POSES.focus.spot, POSES.focus.penumbra, 2);
      spot.position.y = BULB_Y + 0.05;
      spot.castShadow = true;
      spot.shadow.mapSize.set(1024, 1024);
      spot.shadow.camera.near = 0.3;
      spot.shadow.camera.far = 30;
      spot.shadow.bias = -0.0004;
      spot.shadow.normalBias = 0.03;
      spot.shadow.radius = 4;
      const target = new THREE.Object3D();
      target.position.y = -8;
      shade.add(spot, target);
      spot.target = target;
      parts.spot = spot;
    }
    if (opts.fill) {
      const fill = new THREE.PointLight('#ffd7a8', 3, 7, 2);
      fill.position.y = BULB_Y - 0.35;
      shade.add(fill);
      parts.fill = fill;
    }
    if (opts.beam) {
      parts.beam = makeBeam(THREE);
      parts.beam.position.y = SHADE_TOP - SHADE_H;
      shade.add(parts.beam);
    }

    return { root, parts };
  }

  /** Faint volumetric cone of light: a vertex-flared cylinder with a soft shader. */
  function makeBeam(THREE) {
    const H = 5.5;
    const geo = new THREE.CylinderGeometry(SHADE_R * 0.92, SHADE_R * 0.92, H, 64, 1, true);
    geo.translate(0, -H / 2, 0);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color('#ffd7a8') },
        uOpacity: { value: 0.12 },
        uSpread: { value: 2.5 },
      },
      vertexShader: /* glsl */`
        uniform float uSpread;
        varying float vFade;
        varying vec3 vNormalV;
        varying vec3 vViewDir;
        void main() {
          vec3 p = position;
          float along = uv.y;                 // 1 at the mouth, 0 at the far end
          p.xz *= 1.0 + (1.0 - along) * uSpread;
          vFade = along;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vNormalV = normalize(normalMatrix * normal);
          vViewDir = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vFade;
        varying vec3 vNormalV;
        varying vec3 vViewDir;
        void main() {
          float facing = abs(dot(normalize(vNormalV), normalize(vViewDir)));
          float a = pow(vFade, 1.8) * pow(facing, 1.6) * uOpacity;
          gl_FragColor = vec4(uColor * a, a);
        }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(geo, mat);
    beam.renderOrder = 2;
    beam.userData.length = H;
    return beam;
  }

  function applyPose(parts, p) {
    parts.swivel.rotation.y = p.yaw;
    parts.shoulder.rotation.z = p.a1;
    parts.elbow.rotation.z = p.a2;
    parts.head.rotation.z = p.shade - (p.a1 + p.a2);
  }

  function applyExplode(parts, t) {
    const r = parts.rest;
    parts.base.position.y = r.baseY - 0.75 * t;
    parts.swivel.position.y = r.swivelY + 0.15 * t;
    parts.shoulder.position.y = r.shoulderY + 0.55 * t;
    parts.elbow.position.y = r.elbowY + 0.85 * t;
    parts.head.position.y = r.headY + 0.8 * t;
    parts.module.position.y = r.moduleY - 1.45 * t;
    parts.shell.position.y = r.shellY - 0.25 * t;
    parts.spring.position.x = r.springX - 0.55 * t;
    parts.rods1.concat(parts.rods2).forEach((rod) => { rod.position.z = rod.userData.side * (0.13 + 0.32 * t); });
    parts.hingeCaps.forEach((cap) => { cap.position.z = cap.userData.restZ + cap.userData.side * 0.62 * t; });
  }

  /* ------------------------------------------------------- orbit control */
  function createOrbit(el, opts) {
    const o = {
      theta: opts.theta, phi: opts.phi, radius: opts.radius,
      home: { theta: opts.theta, phi: opts.phi },
      vt: 0, vp: 0, dragging: false, lastInteract: -Infinity,
    };
    const lim = opts.limits;
    let pid = null, px = 0, py = 0, lastMove = 0;

    const clampAngles = () => {
      o.theta = clamp(o.theta, lim.theta[0], lim.theta[1]);
      o.phi = clamp(o.phi, lim.phi[0], lim.phi[1]);
    };

    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('button')) return;
      pid = e.pointerId; px = e.clientX; py = e.clientY;
      o.dragging = true; o.vt = o.vp = 0; o.lastInteract = performance.now();
      try { el.setPointerCapture(pid); } catch (err) { /* ignore */ }
      el.classList.add('is-dragging');
    });
    el.addEventListener('pointermove', (e) => {
      if (!o.dragging || e.pointerId !== pid) return;
      const now = performance.now();
      const dt = Math.max(1, now - lastMove) / 1000;
      lastMove = now;
      const dx = e.clientX - px, dy = e.clientY - py;
      px = e.clientX; py = e.clientY;
      const k = 0.0062;
      o.theta -= dx * k;
      o.phi -= dy * k * 0.7;
      o.vt = lerp(o.vt, (-dx * k) / dt, 0.5);
      o.vp = lerp(o.vp, (-dy * k * 0.7) / dt, 0.5);
      clampAngles();
      o.lastInteract = now;
    });
    const end = (e) => {
      if (e.pointerId !== pid) return;
      o.dragging = false; pid = null;
      if (performance.now() - lastMove > 80) { o.vt = 0; o.vp = 0; }
      el.classList.remove('is-dragging');
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);

    el.addEventListener('keydown', (e) => {
      if (e.target !== el) return;
      const step = e.shiftKey ? 0.3 : 0.12;
      let handled = true;
      switch (e.key) {
        case 'ArrowLeft': o.theta += step; break;
        case 'ArrowRight': o.theta -= step; break;
        case 'ArrowUp': o.phi += step * 0.6; break;
        case 'ArrowDown': o.phi -= step * 0.6; break;
        case 'Home': o.reset(); break;
        default: handled = false;
      }
      if (handled) { e.preventDefault(); o.vt = o.vp = 0; clampAngles(); o.lastInteract = performance.now(); }
    });

    o.reset = () => { o.vt = o.vp = 0; o.targetHome = true; o.lastInteract = performance.now(); };

    o.update = (dt, now) => {
      if (o.targetHome) {
        const k = reducedMotion ? 1 : 1 - Math.exp(-dt * 6);
        o.theta = lerp(o.theta, o.home.theta, k);
        o.phi = lerp(o.phi, o.home.phi, k);
        if (Math.abs(o.theta - o.home.theta) < 0.001 && Math.abs(o.phi - o.home.phi) < 0.001) o.targetHome = false;
      } else if (!o.dragging) {
        o.theta += o.vt * dt;
        o.phi += o.vp * dt;
        const decay = Math.exp(-dt * 4.5);
        o.vt *= decay; o.vp *= decay;
        // gentle idle sway after a while without interaction
        if (!reducedMotion && now - o.lastInteract > 7000) {
          const target = o.home.theta + Math.sin(now * 0.00022) * 0.16;
          o.theta = lerp(o.theta, target, 1 - Math.exp(-dt * 0.4));
        }
      }
      clampAngles();
    };
    return o;
  }

  /* ------------------------------------------------------- scenes */
  function startScenes(THREE) {
    const mats = createMaterials(THREE);
    const glowTex = makeGlowTexture(THREE);
    const blobTex = makeShadowBlobTexture(THREE);

    // Shared animated values (smoothed towards `state`)
    const anim = {
      kelvin: state.kelvin,
      bright: state.brightness / 100,
      pose: Object.assign({}, POSES[state.mode]),
      tween: null,
      color: new THREE.Color(),
      finishColor: new THREE.Color(FINISHES[state.finish].color),
      accentColor: new THREE.Color(FINISHES[state.finish].accent),
    };

    subscribers.push((s, prev) => {
      if (s.mode !== prev.mode) {
        anim.tween = { from: Object.assign({}, anim.pose), to: POSES[s.mode], t0: performance.now(), dur: reducedMotion ? 0 : 1400 };
      }
      if (s.finish !== prev.finish) {
        anim.finishColor.set(FINISHES[s.finish].color);
        anim.accentColor.set(FINISHES[s.finish].accent);
      }
    });

    const tmpColor = new THREE.Color();
    function updateShared(dt, now) {
      const k = reducedMotion ? 1 : 1 - Math.exp(-dt * 9);
      anim.kelvin = lerp(anim.kelvin, state.kelvin, k);
      anim.bright = lerp(anim.bright, state.brightness / 100, k);
      const [r, g, b] = kelvinToRGB(anim.kelvin);
      anim.color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);

      if (anim.tween) {
        const tw = anim.tween;
        const t = tw.dur ? clamp((now - tw.t0) / tw.dur, 0, 1) : 1;
        const e = easeInOutCubic(t);
        // the swivel leads slightly, the shade follows: feels more mechanical
        const eYaw = easeInOutCubic(clamp(t * 1.15, 0, 1));
        const eShade = easeInOutCubic(clamp(t * 1.2 - 0.2, 0, 1));
        for (const key of Object.keys(tw.to)) {
          const ek = key === 'yaw' ? eYaw : key === 'shade' ? eShade : e;
          anim.pose[key] = lerp(tw.from[key], tw.to[key], ek);
        }
        if (t >= 1) anim.tween = null;
      }

      const f = FINISHES[state.finish];
      const fk = reducedMotion ? 1 : 1 - Math.exp(-dt * 7);
      mats.finish.color.lerp(anim.finishColor, fk);
      mats.finish.roughness = lerp(mats.finish.roughness, f.roughness, fk);
      mats.finish.metalness = lerp(mats.finish.metalness, f.metalness, fk);
      mats.accent.color.lerp(anim.accentColor, fk);

      const lvl = anim.bright;
      mats.bulb.emissive.copy(anim.color);
      mats.bulb.emissiveIntensity = 0.05 + 6 * lvl;
      tmpColor.copy(anim.color).multiplyScalar(0.15 + 0.85 * lvl);
      mats.ring.color.copy(tmpColor);
    }

    const hero = createHeroView(THREE, heroStage, mats, glowTex, blobTex, anim);
    const design = createDesignView(THREE, designStage, mats, glowTex, blobTex, anim);
    const views = [hero, design];

    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          const v = views.find((view) => view.el === entry.target);
          if (v) v.visible = entry.isIntersecting;
        });
      }, { rootMargin: '120px 0px' });
      views.forEach((v) => io.observe(v.el));
    } else {
      views.forEach((v) => { v.visible = true; });
    }

    let last = performance.now();
    function frame(now) {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      if (!document.hidden) {
        updateShared(dt, now);
        views.forEach((v) => { if (v.visible) v.render(dt, now); });
      }
      requestAnimationFrame(frame);
    }
    // render once synchronously so the canvas never fades in empty
    updateShared(0, last);
    views.forEach((v) => v.render(0, last));
    requestAnimationFrame(frame);
    root.classList.add('is-ready');
    heroStage.classList.add('is-ready');
  }

  function makeRenderer(THREE, canvas, opts = {}) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: !!opts.alpha, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, opts.maxDpr || 1.75));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = opts.exposure || 1;
    renderer.shadowMap.enabled = opts.shadows !== false;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    return renderer;
  }

  function observeSize(el, fn) {
    fn();
    if ('ResizeObserver' in window) new ResizeObserver(fn).observe(el);
    else window.addEventListener('resize', fn);
  }

  /* ---- Hero: the lamp on a desk in a room */
  function createHeroView(THREE, el, mats, glowTex, blobTex, anim) {
    const canvas = $('canvas', el);
    const renderer = makeRenderer(THREE, canvas, { exposure: 1.05 });
    const scene = new THREE.Scene();
    const bg = new THREE.Color('#110f0d');
    scene.background = bg;
    scene.fog = new THREE.Fog(bg, 20, 38);
    scene.environment = makeEnvironment(THREE, renderer);

    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    const target = new THREE.Vector3(-1.3, 2.6, 0.2);

    // Desk
    const wood = makeWoodTexture(THREE, renderer);
    wood.repeat.set(1, 1);
    const deskMat = new THREE.MeshStandardMaterial({ map: wood, roughness: 0.62, metalness: 0, envMapIntensity: 0.35 });
    const desk = new THREE.Mesh(new THREE.BoxGeometry(18, 0.5, 9.5), deskMat);
    desk.position.set(0, -0.25, 0);
    desk.receiveShadow = true;
    scene.add(desk);

    // Wall
    const wallMat = new THREE.MeshStandardMaterial({ color: '#d6c8b6', map: makePlasterTexture(THREE), roughness: 0.96, metalness: 0, envMapIntensity: 0.15 });
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(44, 22), wallMat);
    wall.position.set(0, 9, -4.75);
    wall.receiveShadow = true;
    scene.add(wall);

    // Props for scale
    const props = new THREE.Group();
    scene.add(props);
    const cover = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.12, 3.1), new THREE.MeshStandardMaterial({ color: '#7a3a2a', roughness: 0.85, envMapIntensity: 0.3 }));
    const pages = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.1, 3.0), new THREE.MeshStandardMaterial({ color: '#efe8da', roughness: 0.9, envMapIntensity: 0.3 }));
    const notebook = new THREE.Group();
    cover.position.y = 0.06; pages.position.set(0.03, 0.13, 0);
    const coverTop = cover.clone(); coverTop.position.y = 0.2; coverTop.scale.set(1, 0.4, 1);
    notebook.add(cover, pages, coverTop);
    notebook.position.set(0.2, 0, 1.2);
    notebook.rotation.y = 0.32;
    notebook.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    props.add(notebook);

    const pencil = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 2.2, 6), new THREE.MeshStandardMaterial({ color: '#d9b45a', roughness: 0.5 }));
    pencil.rotation.z = Math.PI / 2; pencil.rotation.y = -0.5;
    pencil.position.set(1.9, 0.045, 2.3);
    pencil.castShadow = true;
    props.add(pencil);

    const mugProfile = [[0, 0], [0.5, 0], [0.54, 0.04], [0.56, 0.9], [0.5, 0.9], [0.48, 0.1], [0, 0.1]].map(([x, y]) => new THREE.Vector2(x, y));
    const ceramic = new THREE.MeshStandardMaterial({ color: '#e9e3d7', roughness: 0.35, envMapIntensity: 0.6 });
    const mug = new THREE.Mesh(new THREE.LatheGeometry(mugProfile, 48), ceramic);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.05, 10, 24, Math.PI), ceramic);
    handle.rotation.z = -Math.PI / 2; handle.position.set(0.56, 0.45, 0);
    const mugGroup = new THREE.Group();
    mugGroup.add(mug, handle);
    mugGroup.position.set(3.9, 0, -1.3);
    mugGroup.rotation.y = -0.6;
    mugGroup.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    props.add(mugGroup);

    // Lamp
    const lamp = buildLamp(THREE, mats, { spot: true, fill: true, beam: true, glowTexture: glowTex, glowSize: 1.7 });
    lamp.root.position.set(-2.6, 0, 0.1);
    lamp.root.traverse((o) => { if (o.isMesh && o.material === mats.bulb) o.castShadow = false; });
    scene.add(lamp.root);

    const blob = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 3.6), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.6 }));
    blob.rotation.x = -Math.PI / 2;
    blob.position.set(lamp.root.position.x, 0.004, lamp.root.position.z);
    scene.add(blob);

    // Room light
    const hemi = new THREE.HemisphereLight('#c6cfdc', '#3a2a1e', 0.3);
    scene.add(hemi);
    const windowLight = new THREE.DirectionalLight('#a9b8cf', 0.5);
    windowLight.position.set(-9, 11, 7);
    windowLight.castShadow = true;
    windowLight.shadow.mapSize.set(1024, 1024);
    const sc = windowLight.shadow.camera;
    sc.left = -9; sc.right = 9; sc.top = 9; sc.bottom = -6; sc.near = 1; sc.far = 40;
    windowLight.shadow.bias = -0.0005;
    windowLight.shadow.normalBias = 0.03;
    windowLight.shadow.radius = 6;
    scene.add(windowLight, windowLight.target);

    const neutral = new THREE.Color('#c6cfdc');
    const groundBase = new THREE.Color('#3a2a1e');
    const tmp = new THREE.Color();

    const orbit = createOrbit(el, {
      theta: 0.18, phi: 1.24, radius: 14,
      limits: { theta: [-0.85, 0.95], phi: [0.72, 1.5] },
    });
    $('#reset-view').addEventListener('click', () => orbit.reset());

    // Frame the lamp inside the free area of the hero (beside the panel, below the headline)
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const lampArea = $('#hero-lamp-area');
    const frame = () => {
      const w = Math.max(1, el.clientWidth);
      const h = Math.max(1, el.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      const area = lampArea && lampArea.offsetParent ? lampArea.getBoundingClientRect() : null;
      const stageRect = el.getBoundingClientRect();
      let cx = w / 2, cy = h * 0.52, aw = w, ah = h * 0.9;
      if (area && area.width > 0 && area.height > 0) {
        cx = area.left - stageRect.left + area.width / 2;
        cy = area.top - stageRect.top + area.height / 2;
        aw = area.width; ah = area.height;
      }
      camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);
      camera.updateProjectionMatrix();
      // distance needed to fit ~6.4 units tall and ~8 units wide into the area
      const fitH = 2.95 / (tanHalf * (ah / h));
      const fitW = 3.9 / (tanHalf * camera.aspect * (aw / w));
      orbit.radius = clamp(Math.max(fitH, fitW), 11, 30);
      scene.fog.near = orbit.radius + 6;
      scene.fog.far = orbit.radius + 26;
    };
    observeSize(el, frame);
    if (lampArea && 'ResizeObserver' in window) new ResizeObserver(frame).observe(lampArea);

    const view = { el, visible: true };
    view.render = (dt, now) => {
      orbit.update(dt, now);
      camera.position.setFromSphericalCoords(orbit.radius, orbit.phi, orbit.theta).add(target);
      camera.lookAt(target);

      const p = lamp.parts;
      applyPose(p, anim.pose);
      const lvl = anim.bright;
      const amb = anim.pose.amb || 0;
      const on = lvl > 0.001;

      p.spot.color.copy(anim.color);
      p.spot.intensity = 120 * lvl * (1 + 0.6 * amb);
      p.spot.angle = anim.pose.spot;
      p.spot.penumbra = anim.pose.penumbra;
      p.spot.visible = on;
      p.fill.color.copy(anim.color);
      p.fill.intensity = 4.5 * lvl;
      p.glow.material.color.copy(anim.color);
      p.glow.material.opacity = Math.min(1, 0.12 + 0.95 * lvl);
      p.glow.scale.setScalar(0.9 + 1.2 * lvl);
      const beamU = p.beam.material.uniforms;
      beamU.uColor.value.copy(anim.color);
      beamU.uOpacity.value = 0.16 * lvl * (1 - 0.55 * amb);
      beamU.uSpread.value = (p.beam.userData.length * Math.tan(anim.pose.spot * 0.92)) / (SHADE_R * 0.92) - 1;
      p.beam.visible = lvl > 0.01;

      // Room responds to the lamp: brighter, tinted fill; ambient mode lifts it further.
      tmp.copy(neutral).lerp(anim.color, 0.45 + 0.25 * amb);
      hemi.color.copy(tmp);
      hemi.groundColor.copy(groundBase).lerp(anim.color, 0.25 * lvl);
      hemi.intensity = 0.22 + lvl * (0.4 + 0.7 * amb);
      windowLight.intensity = 0.7 - 0.3 * lvl;
      renderer.toneMappingExposure = 0.95 + 0.15 * lvl;

      renderer.render(scene, camera);
    };
    return view;
  }

  /* ---- Design: studio view with the exploded lamp */
  function createDesignView(THREE, el, mats, glowTex, blobTex, anim) {
    const canvas = $('canvas', el);
    const renderer = makeRenderer(THREE, canvas, { alpha: true, exposure: 1.1, shadows: false });
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    scene.environment = makeEnvironment(THREE, renderer);

    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    const target = new THREE.Vector3(0, 2.45, 0);

    const pivot = new THREE.Group();
    scene.add(pivot);
    const lamp = buildLamp(THREE, mats, { glowTexture: glowTex, glowSize: 1.3, fill: true });
    applyPose(lamp.parts, POSES.studio);
    lamp.root.traverse((o) => { if (o.isMesh && o.material === mats.bulb) o.castShadow = false; });
    pivot.add(lamp.root);
    lamp.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(lamp.root);
    lamp.root.position.set(-(box.min.x + box.max.x) / 2, 0, -(box.min.z + box.max.z) / 2);
    const shadeAnchor = new THREE.Object3D();
    shadeAnchor.position.set(SHADE_R * 0.6, SHADE_TOP - SHADE_H * 0.55, 0);
    lamp.parts.shell.add(shadeAnchor);

    // soft contact shadow that follows the (dropping) base
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 3.4), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, opacity: 0.7 }));
    blob.rotation.x = -Math.PI / 2;
    lamp.parts.base.add(blob);
    blob.position.y = 0.002;

    scene.add(new THREE.HemisphereLight('#fff6ea', '#2a221b', 0.55));
    const key = new THREE.DirectionalLight('#fff3e2', 1.8);
    key.position.set(5, 11, 7);
    scene.add(key, key.target);
    const rim = new THREE.DirectionalLight('#ffd9ad', 1.4);
    rim.position.set(-7, 5, -6);
    scene.add(rim);

    // HTML labels tracking parts
    const labels = $$('.part-label', el).map((node) => ({ node, part: node.dataset.part }));
    const anchors = {
      shade: () => shadeAnchor,
      joint: () => lamp.parts.elbow,
      arm: () => lamp.parts.spring,
      base: () => lamp.parts.base,
    };
    const stepToPart = ['shade', 'joint', 'arm', 'base'];
    const v3 = new THREE.Vector3();
    let size = { w: 1, h: 1 };
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    let radius = 17;

    observeSize(el, () => {
      size = { w: Math.max(1, el.clientWidth), h: Math.max(1, el.clientHeight) };
      renderer.setSize(size.w, size.h, false);
      camera.aspect = size.w / size.h;
      camera.updateProjectionMatrix();
      const fitH = 3.75 / tanHalf;
      const fitW = 3.9 / (tanHalf * camera.aspect);
      radius = Math.max(fitH, fitW);
    });

    let smoothP = designProgress;
    const view = { el, visible: false };
    view.render = (dt) => {
      smoothP = reducedMotion ? designProgress : lerp(smoothP, designProgress, 1 - Math.exp(-dt * 10));
      const p = smoothP;
      const t = smoothstep(0.04, 0.32, p) * (1 - smoothstep(0.86, 0.99, p));
      applyExplode(lamp.parts, t);
      pivot.rotation.y = -0.75 + p * 1.5;

      const phi = 1.22 - 0.08 * t;
      camera.position.setFromSphericalCoords(radius * (1 + 0.06 * t), phi, 0.35).add(target);
      camera.lookAt(target);

      const lp = lamp.parts;
      lp.glow.material.color.copy(anim.color);
      lp.glow.material.opacity = 0.25 + 0.7 * anim.bright;
      lp.fill.color.copy(anim.color);
      lp.fill.intensity = 2 + 3 * anim.bright;

      renderer.render(scene, camera);

      // Labels follow their parts once the lamp is exploded
      scene.updateMatrixWorld();
      const current = stepToPart[activeStep] || '';
      const placed = labels.map((l) => {
        anchors[l.part]().getWorldPosition(v3);
        v3.project(camera);
        return { l, x: (v3.x * 0.5 + 0.5) * size.w, y: (-v3.y * 0.5 + 0.5) * size.h };
      }).sort((a, b) => a.y - b.y);
      // keep labels from stacking on top of each other
      for (let i = 1; i < placed.length; i++) {
        const prev = placed[i - 1];
        if (placed[i].y - prev.y < 30) placed[i].y = prev.y + 30;
      }
      placed.forEach(({ l, x, y }) => {
        const { node, part } = l;
        const flip = x > size.w * 0.6;
        const tx = clamp(x + (flip ? -14 : 14), 8, size.w - 8);
        node.style.transform = `translate(${tx.toFixed(1)}px, ${(y - 12).toFixed(1)}px) translateX(${flip ? '-100%' : '0'})`;
        node.style.opacity = String(clamp((t - 0.55) / 0.35, 0, 1) * (part === current ? 1 : 0.7));
        node.classList.toggle('is-current', part === current);
      });
    };
    return view;
  }

  init3D();
})();
