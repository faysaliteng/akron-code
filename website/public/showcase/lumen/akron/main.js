/* LUMEN — product site script
   Classic script (works from file://). Three.js is loaded on demand from a
   pinned CDN build via dynamic import(). */
(() => {
  'use strict';

  const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
  const PRICE = 249;
  const FINISHES = {
    graphite: { name: 'Graphite', color: 0x3b3e44, rough: 0.48 },
    sand: { name: 'Sand', color: 0xcdb894, rough: 0.6 },
    sage: { name: 'Sage', color: 0x8c9e86, rough: 0.58 },
  };

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const smoothstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  /* ---------------------------------------------------------------- state */
  const state = { kelvin: 4000, brightness: 0.8, finish: 'graphite', mode: 'focus' };
  const subscribers = [];
  const subscribe = (fn) => subscribers.push(fn);
  const setState = (patch) => { Object.assign(state, patch); subscribers.forEach((fn) => fn(state, patch)); };

  const reduceMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reducedMotion = reduceMQ.matches;
  reduceMQ.addEventListener?.('change', (e) => { reducedMotion = e.matches; });

  /* Kelvin → sRGB (0-255), after Tanner Helland's approximation */
  function kelvinToRGB(k) {
    const t = k / 100;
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
    return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)].map(Math.round);
  }

  /* ---------------------------------------------------------------- configurator UI */
  function initControls() {
    const kelvin = $('#kelvin');
    const bright = $('#brightness');
    const kOut = $('#kelvin-out');
    const bOut = $('#brightness-out');
    const status = $('#config-status');
    const root = document.documentElement;
    let statusTimer;

    const announce = (msg) => {
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { status.textContent = msg; }, 350);
    };

    kelvin.addEventListener('input', () => setState({ kelvin: +kelvin.value }));
    bright.addEventListener('input', () => setState({ brightness: +bright.value / 100 }));
    $$('input[name="finish"]').forEach((r) => r.addEventListener('change', () => r.checked && setState({ finish: r.value })));
    $$('input[name="mode"]').forEach((r) => r.addEventListener('change', () => r.checked && setState({ mode: r.value })));

    subscribe((s, patch) => {
      const [r, g, b] = kelvinToRGB(s.kelvin);
      root.style.setProperty('--lamp', `${r} ${g} ${b}`);
      root.style.setProperty('--lamp-strength', (0.25 + s.brightness * 0.75).toFixed(3));

      const pct = Math.round(s.brightness * 100);
      kelvin.value = s.kelvin;
      bright.value = pct;
      bright.style.setProperty('--fill', pct + '%');
      kOut.textContent = `${s.kelvin} K`;
      bOut.textContent = pct === 0 ? 'Off' : `${pct}%`;
      kelvin.setAttribute('aria-valuetext', `${s.kelvin} kelvin, ${s.kelvin < 3500 ? 'warm' : s.kelvin < 5000 ? 'neutral' : 'cool'} white`);
      bright.setAttribute('aria-valuetext', pct === 0 ? 'off' : `${pct} percent`);
      $('#readout-kelvin').textContent = `${s.kelvin} K`;
      $('#readout-lumen').textContent = `${Math.round(900 * s.brightness)} lm`;

      $(`input[name="finish"][value="${s.finish}"]`).checked = true;
      $(`input[name="mode"][value="${s.mode}"]`).checked = true;
      $('#finish-name').textContent = FINISHES[s.finish].name;

      if ('finish' in patch) {
        const pf = $(`input[name="pfinish"][value="${s.finish}"]`);
        if (pf && !pf.checked) { pf.checked = true; pf.dispatchEvent(new Event('change', { bubbles: true })); }
        announce(`Finish: ${FINISHES[s.finish].name}`);
      }
      if ('mode' in patch) announce(s.mode === 'focus' ? 'Focus mode: shade angled down onto the desk' : 'Ambient mode: shade tilted up to wash the room');
    });

    // Presets in the "Light that adapts" section
    $$('.presets [data-kelvin]').forEach((btn) => {
      btn.addEventListener('click', () => {
        setState({ kelvin: +btn.dataset.kelvin, brightness: +btn.dataset.brightness / 100, mode: btn.dataset.mode });
        const target = $('#configure');
        target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'start' });
        setTimeout(() => $('#stage-config').focus({ preventScroll: true }), reducedMotion ? 0 : 700);
        announce(`Applied ${btn.closest('.preset-card').querySelector('h3').textContent} preset: ${btn.dataset.kelvin} kelvin, ${btn.dataset.brightness} percent`);
      });
    });
  }

  /* ---------------------------------------------------------------- page chrome */
  function initChrome() {
    const header = $('.site-header');
    const onScroll = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    // Active nav link
    const links = new Map($$('.site-nav a').map((a) => [a.getAttribute('href').slice(1), a]));
    const navIO = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        links.forEach((a) => a.removeAttribute('aria-current'));
        const a = links.get(e.target.id);
        if (a) a.setAttribute('aria-current', 'true');
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    ['configure', 'design', 'adapt', 'specs', 'preorder'].forEach((id) => { const el = document.getElementById(id); if (el) navIO.observe(el); });

    // Reveal on scroll
    const revealIO = new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-visible'); revealIO.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    $$('.reveal').forEach((el) => revealIO.observe(el));
  }

  /* ---------------------------------------------------------------- daylight curve */
  function initDayCurve() {
    const pts = [[0, 2700], [5, 2750], [7, 3600], [9, 5000], [11.5, 6200], [13, 6500], [15, 6100], [17, 4800], [19, 3500], [21, 2800], [22.5, 2700], [24, 2700]];
    const X = (h) => 40 + h * (560 / 24);
    const Y = (k) => 220 - ((k - 2700) / 3800) * 180;
    const P = pts.map(([h, k]) => [X(h), Y(k)]);
    // Catmull-Rom → cubic Bézier
    let d = `M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;
    for (let i = 0; i < P.length - 1; i++) {
      const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      d += ` C${c1[0].toFixed(1)},${clamp(c1[1], 40, 220).toFixed(1)} ${c2[0].toFixed(1)},${clamp(c2[1], 40, 220).toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    $('#curve-line').setAttribute('d', d);
    $('#curve-fill').setAttribute('d', `${d} L600,220 L40,220 Z`);

    const update = () => {
      const now = new Date();
      const h = now.getHours() + now.getMinutes() / 60;
      let i = 0;
      while (i < pts.length - 2 && pts[i + 1][0] < h) i++;
      const [h0, k0] = pts[i], [h1, k1] = pts[i + 1];
      const t = smoothstep(0, 1, (h - h0) / (h1 - h0));
      const k = Math.round((k0 + (k1 - k0) * t) / 100) * 100;
      const g = $('#curve-now');
      const x = X(h), y = Y(k);
      g.querySelector('line').setAttribute('x1', x);
      g.querySelector('line').setAttribute('x2', x);
      g.querySelector('circle').setAttribute('cx', x);
      g.querySelector('circle').setAttribute('cy', y);
      const txt = g.querySelector('text');
      txt.setAttribute('x', clamp(x, 70, 570));
      txt.textContent = `Now · ${k} K`;
    };
    update();
    setInterval(update, 60000);
  }

  /* ---------------------------------------------------------------- pre-order form */
  function initForm() {
    const form = $('#preorder-form');
    const success = $('#form-success');
    const summary = $('#error-summary');
    const qty = $('#f-qty');
    const fields = {
      name: { el: $('#f-name'), err: $('#f-name-err'), check: (v) => (!v.trim() ? 'Please enter your name.' : v.trim().length < 2 ? 'Your name needs at least 2 characters.' : '') },
      email: { el: $('#f-email'), err: $('#f-email-err'), check: (v) => (!v.trim() ? 'Please enter your email address.' : !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? 'Enter an email like name@example.com.' : '') },
      country: { el: $('#f-country'), err: $('#f-country-err'), check: (v) => (!v ? 'Choose where we should ship it.' : '') },
      quantity: { el: qty, err: $('#f-qty-err'), check: (v) => (!/^\d+$/.test(v) || +v < 1 || +v > 5 ? 'Choose between 1 and 5 lamps.' : '') },
      consent: { el: $('#f-consent'), err: $('#f-consent-err'), check: (_, el) => (!el.checked ? 'Please confirm you understand the reservation terms.' : '') },
    };
    const touched = new Set();

    const validate = (key) => {
      const f = fields[key];
      const msg = f.check(f.el.value, f.el);
      f.err.textContent = msg;
      f.el.setAttribute('aria-invalid', msg ? 'true' : 'false');
      return !msg;
    };

    Object.entries(fields).forEach(([key, f]) => {
      f.el.addEventListener('blur', () => { if (f.el.value || touched.has(key)) { touched.add(key); validate(key); } });
      f.el.addEventListener(f.el.type === 'checkbox' || f.el.tagName === 'SELECT' ? 'change' : 'input', () => { if (touched.has(key)) validate(key); });
    });

    const updateSummary = () => {
      const n = clamp(parseInt(qty.value, 10) || 1, 1, 5);
      const fin = $('input[name="pfinish"]:checked').value;
      $('#sum-finish').textContent = FINISHES[fin].name;
      $('#sum-qty').textContent = n;
      $('#sum-total').textContent = `$${(PRICE * n).toLocaleString('en-US')}`;
    };
    qty.addEventListener('input', updateSummary);
    $$('input[name="pfinish"]').forEach((r) => r.addEventListener('change', () => {
      updateSummary();
      if (r.checked && state.finish !== r.value) setState({ finish: r.value });
    }));
    $$('.stepper-btn').forEach((b) => b.addEventListener('click', () => {
      qty.value = clamp((parseInt(qty.value, 10) || 1) + +b.dataset.step, 1, 5);
      updateSummary();
      if (touched.has('quantity')) validate('quantity');
    }));

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      Object.keys(fields).forEach((k) => touched.add(k));
      const results = Object.keys(fields).map((k) => [k, validate(k)]);
      const firstBad = results.find(([, ok]) => !ok);
      if (firstBad) {
        summary.hidden = false;
        fields[firstBad[0]].el.focus();
        return;
      }
      summary.hidden = true;
      const n = parseInt(qty.value, 10);
      const fin = FINISHES[$('input[name="pfinish"]:checked').value].name;
      const ref = 'LMN-' + Math.random().toString(36).slice(2, 7).toUpperCase();
      const first = fields.name.el.value.trim().split(/\s+/)[0];
      $('#success-text').textContent = `Thanks, ${first}. We've reserved ${n} × LUMEN One in ${fin} (reference ${ref}). We'll email ${fields.email.el.value.trim()} before it ships.`;
      form.hidden = true;
      success.hidden = false;
      success.focus();
    });

    $('#order-again').addEventListener('click', () => {
      form.reset();
      touched.clear();
      Object.values(fields).forEach((f) => { f.err.textContent = ''; f.el.removeAttribute('aria-invalid'); });
      $(`input[name="pfinish"][value="${state.finish}"]`).checked = true;
      updateSummary();
      success.hidden = true;
      form.hidden = false;
      fields.name.el.focus();
    });

    updateSummary();
  }

  /* ---------------------------------------------------------------- design scroll progress */
  const scroll = { design: 0 };
  function initDesignScroll() {
    const section = $('#design');
    const steps = $$('.design-step');
    const bar = $('#design-progress-bar');
    let active = 0;
    const update = () => {
      const r = section.getBoundingClientRect();
      const total = r.height - window.innerHeight;
      const p = total > 0 ? clamp(-r.top / total, 0, 1) : 0;
      scroll.design = p;
      bar.style.transform = `scaleX(${p.toFixed(4)})`;
      const idx = Math.min(steps.length - 1, Math.floor(p * steps.length * 0.999));
      if (idx !== active) {
        steps[active].classList.remove('is-active');
        steps[idx].classList.add('is-active');
        active = idx;
      }
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
  }

  /* ---------------------------------------------------------------- 3D */
  function showFallback(message) {
    const fb = $('#stage-config .stage-fallback');
    fb.hidden = false;
    fb.innerHTML = `<div>
      <svg class="fallback-lamp" viewBox="0 0 200 200" aria-hidden="true">
        <defs><radialGradient id="fbg"><stop offset="0" stop-color="rgb(var(--lamp))" stop-opacity=".7"/><stop offset="1" stop-color="rgb(var(--lamp))" stop-opacity="0"/></radialGradient></defs>
        <ellipse cx="128" cy="168" rx="60" ry="14" fill="url(#fbg)"/>
        <rect x="40" y="170" width="60" height="10" rx="5" fill="#55575c"/>
        <path d="M70 170 L58 100 L120 66" stroke="#8a8c90" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M108 60 h34 l14 34 h-62z" fill="#3b3e44" transform="rotate(20 125 77)"/>
        <circle cx="128" cy="104" r="7" fill="rgb(var(--lamp))"/>
      </svg>
      <p>${message}</p></div>`;
    $('#stage-hint').hidden = true;
  }

  async function initThree() {
    const stageConfig = $('#stage-config');
    const stageDesign = $('#stage-design');

    let THREE;
    try {
      THREE = await import(THREE_URL);
    } catch (err) {
      showFallback('The 3D preview needs an internet connection to load. Every control still updates the light colour on this page.');
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    } catch (err) {
      showFallback('Your browser could not start WebGL, so the 3D preview is unavailable.');
      return;
    }
    stageConfig.appendChild(canvas);
    let rafId = 0, lastFrame = performance.now(), settleFrames = 0; // render-loop state (declared early: requestRender is used during setup)

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100);
    scene.fog = new THREE.Fog(0x111114, 18, 34);
    const bg = new THREE.Color(0x111114);
    scene.background = bg;

    /* --- procedural textures --- */
    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    function canvasTex(w, h, draw, srgb = true) {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      draw(c.getContext('2d'), w, h);
      const t = new THREE.CanvasTexture(c);
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = Math.min(8, maxAniso);
      return t;
    }
    // seeded RNG so the wood looks the same every load
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

    const woodTex = canvasTex(1024, 1024, (g, w, h) => {
      g.fillStyle = '#6b4a33';
      g.fillRect(0, 0, w, h);
      // planks
      const planks = 4;
      for (let p = 0; p < planks; p++) {
        const y0 = (p * h) / planks;
        const tone = 0.85 + rnd() * 0.3;
        g.fillStyle = `rgba(${Math.round(120 * tone)},${Math.round(84 * tone)},${Math.round(58 * tone)},1)`;
        g.fillRect(0, y0, w, h / planks);
        // grain lines
        for (let i = 0; i < 90; i++) {
          const yy = y0 + rnd() * (h / planks);
          const amp = 2 + rnd() * 6;
          const freq = 0.004 + rnd() * 0.01;
          const ph = rnd() * 10;
          g.strokeStyle = rnd() > 0.5 ? `rgba(60,38,24,${0.08 + rnd() * 0.18})` : `rgba(170,128,92,${0.05 + rnd() * 0.12})`;
          g.lineWidth = 0.6 + rnd() * 1.8;
          g.beginPath();
          for (let x = 0; x <= w; x += 8) {
            const y = yy + Math.sin(x * freq + ph) * amp + Math.sin(x * freq * 3.1 + ph) * amp * 0.25;
            x === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
          }
          g.stroke();
        }
        g.fillStyle = 'rgba(25,15,8,0.55)';
        g.fillRect(0, y0, w, 2);
      }
    });
    woodTex.repeat.set(1.6, 1.6);

    const noiseTex = canvasTex(256, 256, (g, w, h) => {
      const img = g.createImageData(w, h);
      for (let i = 0; i < img.data.length; i += 4) {
        const v = 110 + rnd() * 50;
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }, false);
    noiseTex.repeat.set(6, 6);

    const glowTex = canvasTex(128, 128, (g, w, h) => {
      const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
      grd.addColorStop(0, 'rgba(255,255,255,1)');
      grd.addColorStop(0.25, 'rgba(255,255,255,0.45)');
      grd.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = grd;
      g.fillRect(0, 0, w, h);
    });

    /* --- environment for metal reflections (procedural softbox room) --- */
    {
      const envScene = new THREE.Scene();
      const room = new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.MeshBasicMaterial({ side: THREE.BackSide, vertexColors: true }));
      const pos = room.geometry.attributes.position;
      const cols = [];
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) / 10;
        const c = 0.05 + Math.max(0, y) * 0.35;
        cols.push(c, c * 0.97, c * 0.93);
      }
      room.geometry.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      envScene.add(room);
      const box = new THREE.Mesh(new THREE.PlaneGeometry(6, 3), new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide }));
      box.position.set(-5, 6, 3); box.lookAt(0, 0, 0); envScene.add(box);
      const box2 = box.clone(); box2.material = box.material.clone(); box2.material.color.setScalar(0.5);
      box2.position.set(6, 3, -2); box2.lookAt(0, 0, 0); envScene.add(box2);
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(envScene, 0.04).texture;
      pmrem.dispose();
    }

    /* --- room --- */
    const deskMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.62, metalness: 0, envMapIntensity: 0.3 });
    const desk = new THREE.Mesh(new THREE.BoxGeometry(16, 0.4, 9), deskMat);
    desk.position.set(0, -0.2, 0.5);
    desk.receiveShadow = true;
    scene.add(desk);

    const wallMat = new THREE.MeshStandardMaterial({ color: 0x8d8a85, roughness: 0.95, bumpMap: noiseTex, bumpScale: 0.6, envMapIntensity: 0.15 });
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 20), wallMat);
    wall.position.set(0, 6, -4);
    wall.receiveShadow = true;
    scene.add(wall);

    // A few desk props for scale (book stack + mug) — simple primitives
    const props = new THREE.Group();
    const bookCols = [0x2f4a5a, 0x9a5b3c, 0xd9d2c3];
    bookCols.forEach((c, i) => {
      const b = new THREE.Mesh(new THREE.BoxGeometry(1.9 - i * 0.12, 0.22, 1.35 - i * 0.06), new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 }));
      b.position.set(0, 0.11 + i * 0.22, 0);
      b.rotation.y = (i - 1) * 0.12;
      b.castShadow = b.receiveShadow = true;
      props.add(b);
    });
    props.position.set(2.3, 0, 1.3);
    props.rotation.y = -0.4;
    scene.add(props);
    const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.27, 0.62, 40, 1, true), new THREE.MeshStandardMaterial({ color: 0xe8e2d8, roughness: 0.35, side: THREE.DoubleSide }));
    mug.position.set(-2.9, 0.31, 0.6);
    mug.castShadow = mug.receiveShadow = true;
    const mugBottom = new THREE.Mesh(new THREE.CircleGeometry(0.27, 32), mug.material);
    mugBottom.rotation.x = -Math.PI / 2; mugBottom.position.y = -0.28;
    mug.add(mugBottom);
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.15, 0.04, 12, 24, Math.PI), mug.material);
    handle.position.set(0.3, 0.02, 0); handle.rotation.z = -Math.PI / 2;
    handle.castShadow = true;
    mug.add(handle);
    scene.add(mug);

    /* --- lights --- */
    const hemi = new THREE.HemisphereLight(0x9aa4b8, 0x2a1f18, 0.5);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xbcc8ff, 0.6);
    key.position.set(-6, 9, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -6; key.shadow.camera.right = 6;
    key.shadow.camera.top = 7; key.shadow.camera.bottom = -4;
    key.shadow.camera.near = 1; key.shadow.camera.far = 25;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    scene.add(key);

    /* --- the lamp --- */
    const finishMat = new THREE.MeshStandardMaterial({ color: FINISHES.graphite.color, roughness: 0.5, metalness: 0.12, bumpMap: noiseTex, bumpScale: 0.25, envMapIntensity: 0.9 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0xcfd0d2, roughness: 0.28, metalness: 1, envMapIntensity: 1 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1b1b1d, roughness: 0.7, metalness: 0.2 });
    const corkMat = new THREE.MeshStandardMaterial({ color: 0x9c7752, roughness: 1, bumpMap: noiseTex, bumpScale: 1 });
    const linerMat = new THREE.MeshStandardMaterial({ color: 0xf6f1e7, roughness: 0.9, metalness: 0, side: THREE.BackSide, emissive: 0xffffff, emissiveIntensity: 0.5 });
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });

    const shadowy = (m) => { m.castShadow = true; m.receiveShadow = true; return m; };
    const lamp = new THREE.Group();
    const DEFAULT_YAW = -2.2; // three-quarter profile; ambient mode washes the back wall
    lamp.rotation.y = DEFAULT_YAW;
    scene.add(lamp);

    const L1 = 2.6, L2 = 2.45;
    const explodeParts = []; // { obj, base: Vector3, dir: Vector3 }
    const addExplode = (obj, dir) => explodeParts.push({ obj, base: obj.position.clone(), dir: new THREE.Vector3(...dir) });

    // Base
    const baseGroup = new THREE.Group();
    lamp.add(baseGroup);
    const cork = new THREE.Mesh(new THREE.CylinderGeometry(0.96, 0.96, 0.03, 64), corkMat);
    cork.position.y = 0.015; cork.receiveShadow = true;
    baseGroup.add(cork);
    const baseShell = shadowy(new THREE.Mesh(new THREE.LatheGeometry([
      new THREE.Vector2(0, 0), new THREE.Vector2(0.98, 0), new THREE.Vector2(1.02, 0.025), new THREE.Vector2(1.03, 0.1),
      new THREE.Vector2(1.0, 0.16), new THREE.Vector2(0.88, 0.2), new THREE.Vector2(0.3, 0.215), new THREE.Vector2(0, 0.215),
    ], 72), finishMat));
    baseShell.position.y = 0.03;
    baseGroup.add(baseShell);
    const dimRing = new THREE.Mesh(new THREE.TorusGeometry(1.015, 0.012, 8, 96), metalMat);
    dimRing.rotation.x = Math.PI / 2; dimRing.position.y = 0.14;
    baseGroup.add(dimRing);
    const turret = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.2, 0.32, 40), metalMat));
    turret.position.y = 0.4;
    baseGroup.add(turret);

    function knuckle(parent, size = 1) {
      const g = new THREE.Group();
      const core = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.13 * size, 0.13 * size, 0.3, 40), darkMat));
      core.rotation.x = Math.PI / 2;
      g.add(core);
      [-1, 1].forEach((s) => {
        const cap = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.15 * size, 0.15 * size, 0.06, 40), metalMat));
        cap.rotation.x = Math.PI / 2;
        cap.position.z = s * 0.18;
        g.add(cap);
        addExplode(cap, [0, 0, s * 0.45]);
      });
      parent.add(g);
      return g;
    }
    function twinRods(parent, len) {
      [-1, 1].forEach((s) => {
        const rod = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, len - 0.2, 20), finishMat));
        rod.position.set(0, len / 2, s * 0.085);
        parent.add(rod);
      });
      const brace = shadowy(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.24), finishMat));
      brace.position.y = len * 0.5;
      parent.add(brace);
    }

    const lowerPivot = new THREE.Group();
    lowerPivot.position.y = 0.66;
    lamp.add(lowerPivot);
    addExplode(lowerPivot, [0, 0.8, 0]);
    knuckle(lowerPivot);
    twinRods(lowerPivot, L1);

    const upperPivot = new THREE.Group();
    upperPivot.position.y = L1;
    lowerPivot.add(upperPivot);
    addExplode(upperPivot, [0, 0.7, 0]);
    knuckle(upperPivot);
    twinRods(upperPivot, L2);

    const headPivot = new THREE.Group();
    headPivot.position.y = L2;
    upperPivot.add(headPivot);
    addExplode(headPivot, [0, 0.7, 0]);
    knuckle(headPivot, 0.85);

    const shadeGroup = new THREE.Group();
    shadeGroup.position.y = -0.08;
    headPivot.add(shadeGroup);
    addExplode(shadeGroup, [0, -0.35, 0]);
    const neck = shadowy(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.22, 24), metalMat));
    neck.position.y = -0.11;
    shadeGroup.add(neck);

    // Lathe points run bottom → top so the outer faces point outwards
    const shadeProfile = [
      new THREE.Vector2(0.75, -1.0), new THREE.Vector2(0.74, -0.98), new THREE.Vector2(0.66, -0.74), new THREE.Vector2(0.5, -0.42),
      new THREE.Vector2(0.34, -0.26), new THREE.Vector2(0.2, -0.21), new THREE.Vector2(0.001, -0.2),
    ];
    const shade = shadowy(new THREE.Mesh(new THREE.LatheGeometry(shadeProfile, 72), finishMat));
    shadeGroup.add(shade);
    const liner = new THREE.Mesh(new THREE.LatheGeometry(shadeProfile.map((v) => new THREE.Vector2(v.x * 0.965, v.y - 0.012)), 72), linerMat);
    shadeGroup.add(liner);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.745, 0.014, 8, 96), metalMat);
    rim.rotation.x = Math.PI / 2; rim.position.y = -1.0;
    shadeGroup.add(rim);

    const bulbGroup = new THREE.Group();
    bulbGroup.position.y = -0.5;
    shadeGroup.add(bulbGroup);
    addExplode(bulbGroup, [0, -1.1, 0]);
    const socket = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 0.18, 24), darkMat);
    socket.position.y = 0.12;
    bulbGroup.add(socket);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.17, 32, 16), bulbMat);
    bulbGroup.add(bulb);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
    glow.scale.setScalar(1.5);
    bulbGroup.add(glow);

    const spot = new THREE.SpotLight(0xffffff, 40, 0, 0.62, 0.55, 2);
    spot.position.set(0, -0.55, 0);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.camera.near = 0.2;
    spot.shadow.camera.far = 16;
    spot.shadow.bias = -0.0006;
    spot.shadow.normalBias = 0.03;
    shadeGroup.add(spot);
    spot.target.position.set(0, -6, 0);
    shadeGroup.add(spot.target);

    // soft bounce from the lit area (no shadow) — this is what brightens the "room"
    const bounce = new THREE.PointLight(0xffffff, 0, 0, 2);
    scene.add(bounce);

    // Pose presets: angles are relative rotations about each joint's Z axis
    const POSES = {
      focus: { a1: 0.36, a2: -1.62, a3: 1.42, spotAngle: 0.6, bounce: 1 },
      ambient: { a1: 0.34, a2: -1.72, a3: 5.32, spotAngle: 1.0, bounce: 2.6 }, // shade swings up & back over the joint
    };
    const pose = { ...POSES.focus };

    /* --- applying state to the scene --- */
    const lampColor = new THREE.Color();
    const tmpColor = new THREE.Color();
    const baseBg = new THREE.Color(0x0f0f12);
    const baseSky = new THREE.Color(0x6f7890);
    let lightTarget = { b: state.brightness };
    let lightCur = { b: state.brightness };

    function applyFinish(name) {
      const f = FINISHES[name];
      finishMat.color.setHex(f.color);
      finishMat.roughness = f.rough;
    }
    function applyLight(b) {
      const [r, g, bl] = kelvinToRGB(state.kelvin);
      lampColor.setRGB(r / 255, g / 255, bl / 255, THREE.SRGBColorSpace);
      const amb = state.mode === 'ambient' ? 1 : 0;

      spot.color.copy(lampColor);
      spot.intensity = (55 + amb * 45) * b;
      bounce.color.copy(lampColor);
      bounce.intensity = (4 + amb * 10) * b;

      bulbMat.color.copy(lampColor).lerp(tmpColor.setRGB(1, 1, 1), 0.35).multiplyScalar(0.25 + 0.75 * Math.sqrt(b));
      linerMat.emissive.copy(lampColor);
      linerMat.emissiveIntensity = 0.08 + 1.6 * b;
      glow.material.color.copy(lampColor);
      glow.material.opacity = Math.min(1, b * 1.1);
      glow.scale.setScalar(0.9 + b * 1.1);

      hemi.color.copy(baseSky).lerp(lampColor, 0.45 * b);
      hemi.groundColor.setRGB(0.16, 0.12, 0.09).lerp(lampColor, 0.25 * b).multiplyScalar(0.6);
      hemi.intensity = 0.28 + (0.45 + amb * 0.5) * b;
      key.intensity = 0.55 - 0.2 * b;

      bg.copy(baseBg).lerp(tmpColor.copy(lampColor).multiplyScalar(0.16), 0.25 + 0.6 * b);
      scene.fog.color.copy(bg);
      renderer.toneMappingExposure = 0.95 + 0.15 * b;
    }

    applyFinish(state.finish);
    applyLight(state.brightness);
    subscribe((s, patch) => {
      if ('finish' in patch) applyFinish(s.finish);
      lightTarget.b = s.brightness;
      if (reducedMotion) lightCur.b = s.brightness;
      applyLight(lightCur.b);
      requestRender();
    });

    /* --- camera rig --- */
    const views = {
      config: { target: new THREE.Vector3(-0.3, 2.15, 0.2), radius: 12.5, elev: 0.28, azim: 0.62 },
      design: { target: new THREE.Vector3(-0.2, 2.75, 0), radius: 15, elev: 0.2, azim: 0.45 },
    };
    const cam = { target: views.config.target.clone(), radius: views.config.radius, elev: views.config.elev, azim: views.config.azim };
    let userElev = 0;        // user-driven offset on top of the view elevation
    let yawTarget = lamp.rotation.y, yawVel = 0;
    let activeStage = 'config';

    /* --- interaction --- */
    const hint = $('#stage-hint');
    let dragging = false, lastX = 0, lastY = 0, lastT = 0, interacted = false;
    const markInteracted = () => { if (!interacted) { interacted = true; hint.classList.add('is-hidden'); } };

    stageConfig.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      dragging = true; lastX = e.clientX; lastY = e.clientY; lastT = performance.now();
      yawVel = 0;
      stageConfig.setPointerCapture?.(e.pointerId);
      markInteracted();
    });
    stageConfig.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const now = performance.now();
      const dx = e.clientX - lastX, dy = e.clientY - lastY;
      const dt = Math.max(1, now - lastT);
      const w = stageConfig.clientWidth || 600;
      const dYaw = (dx / w) * Math.PI * 1.6;
      yawTarget += dYaw;
      yawVel = (dYaw / dt) * 16;
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') userElev = clamp(userElev + dy * 0.004, -0.22, 0.6);
      lastX = e.clientX; lastY = e.clientY; lastT = now;
      requestRender();
    });
    const endDrag = () => { dragging = false; };
    stageConfig.addEventListener('pointerup', endDrag);
    stageConfig.addEventListener('pointercancel', endDrag);
    stageConfig.addEventListener('lostpointercapture', endDrag);
    stageConfig.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.5 : 0.18;
      let used = true;
      switch (e.key) {
        case 'ArrowLeft': yawTarget -= step; break;
        case 'ArrowRight': yawTarget += step; break;
        case 'ArrowUp': userElev = clamp(userElev + 0.08, -0.22, 0.6); break;
        case 'ArrowDown': userElev = clamp(userElev - 0.08, -0.22, 0.6); break;
        case 'Home': yawTarget = DEFAULT_YAW; userElev = 0; break;
        default: used = false;
      }
      if (used) { e.preventDefault(); yawVel = 0; markInteracted(); requestRender(); }
    });

    /* --- stage switching: one renderer, canvas moves between stages --- */
    const visible = { config: false, design: false };
    const stageIO = new IntersectionObserver((entries) => {
      entries.forEach((e) => { visible[e.target === stageConfig ? 'config' : 'design'] = e.isIntersecting && e.intersectionRatio > 0; });
      let next = activeStage;
      if (visible.design && !visible.config) next = 'design';
      else if (visible.config && !visible.design) next = 'config';
      else if (visible.config && visible.design) {
        const rc = stageConfig.getBoundingClientRect(), rd = stageDesign.getBoundingClientRect();
        const vis = (r) => Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        next = vis(rd) > vis(rc) ? 'design' : 'config';
      }
      if (next !== activeStage) {
        activeStage = next;
        (next === 'design' ? stageDesign : stageConfig).appendChild(canvas);
        resize();
      }
      requestRender();
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
    stageIO.observe(stageConfig);
    stageIO.observe(stageDesign);

    function resize() {
      const host = activeStage === 'design' ? stageDesign : stageConfig;
      const w = host.clientWidth, h = host.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    }
    const ro = new ResizeObserver(resize);
    ro.observe(stageConfig);
    ro.observe(stageDesign);
    resize();

    /* --- loop --- */
    function requestRender() {
      settleFrames = 90; // keep animating ~1.5s after any change so easing completes
      if (!rafId) { lastFrame = performance.now(); rafId = requestAnimationFrame(frame); }
    }
    document.addEventListener('visibilitychange', () => { if (!document.hidden) requestRender(); });
    window.addEventListener('scroll', () => { if (visible.design || visible.config) requestRender(); }, { passive: true });

    const ease = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
    let explodeCur = 0;
    let time = 0;

    function frame(now) {
      rafId = 0;
      if (document.hidden || !(visible.config || visible.design)) return;
      const dt = Math.min(0.05, (now - lastFrame) / 1000);
      lastFrame = now;
      time += dt;
      const rm = reducedMotion;
      const k = (rate) => (rm ? 1 : 1 - Math.exp(-rate * dt));

      // pose (mode animation)
      const P = POSES[state.mode];
      for (const key of ['a1', 'a2', 'a3', 'spotAngle', 'bounce']) pose[key] += (P[key] - pose[key]) * k(3.2);
      lowerPivot.rotation.z = pose.a1;
      upperPivot.rotation.z = pose.a2;
      headPivot.rotation.z = pose.a3;
      spot.angle = pose.spotAngle;

      // brightness easing
      lightCur.b += (lightTarget.b - lightCur.b) * k(8);
      applyLight(lightCur.b);

      // exploded view, driven by scroll through #design
      const inDesign = activeStage === 'design';
      const explodeTarget = inDesign ? smoothstep(0.04, 0.42, scroll.design) : 0;
      explodeCur += (explodeTarget - explodeCur) * k(7);
      for (const p of explodeParts) p.obj.position.copy(p.base).addScaledVector(p.dir, explodeCur);

      // yaw: inertia when released, gentle auto-turn in design view
      if (!dragging) {
        if (Math.abs(yawVel) > 0.0001 && !rm) { yawTarget += yawVel; yawVel *= Math.pow(0.9, dt * 60); }
        if (inDesign && !rm) yawTarget = ease(yawTarget, DEFAULT_YAW + 0.5 + (scroll.design - 0.5) * 1.4, 2, dt);
      }
      lamp.rotation.y += (yawTarget - lamp.rotation.y) * k(10);

      // camera
      const v = views[activeStage];
      const narrow = camera.aspect < 1 ? 1 + (1 - camera.aspect) * 1.05 : 1;
      cam.target.lerp(v.target, k(4));
      cam.radius += (v.radius * narrow - cam.radius) * k(4);
      cam.elev += (v.elev + (inDesign ? 0 : userElev) - cam.elev) * k(6);
      cam.azim += (v.azim - cam.azim) * k(4);
      camera.position.set(
        cam.target.x + cam.radius * Math.cos(cam.elev) * Math.sin(cam.azim),
        cam.target.y + cam.radius * Math.sin(cam.elev),
        cam.target.z + cam.radius * Math.cos(cam.elev) * Math.cos(cam.azim),
      );
      camera.lookAt(cam.target);

      // bounce light sits where the beam lands
      lamp.updateMatrixWorld(true);
      const head = new THREE.Vector3();
      spot.getWorldPosition(head);
      const tgt = new THREE.Vector3();
      spot.target.getWorldPosition(tgt);
      const dir = tgt.sub(head).normalize();
      const tHit = dir.y < -0.05 ? clamp(-head.y / dir.y, 0, 6) : 2.5;
      bounce.position.copy(head).addScaledVector(dir, tHit * 0.8);
      bounce.position.y = Math.max(bounce.position.y, 0.6);

      renderer.render(scene, camera);

      const moving = dragging || Math.abs(yawVel) > 0.0005 || Math.abs(yawTarget - lamp.rotation.y) > 0.0005 || Math.abs(explodeTarget - explodeCur) > 0.0005;
      if (moving) settleFrames = Math.max(settleFrames, 10);
      if (settleFrames-- > 0 || inDesign) rafId = requestAnimationFrame(frame);
    }

    requestRender();
    document.documentElement.classList.add('three-ready');
  }

  /* ---------------------------------------------------------------- boot */
  function boot() {
    initControls();
    initChrome();
    initDayCurve();
    initForm();
    initDesignScroll();
    setState({}); // paint initial UI from state
    initThree();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
