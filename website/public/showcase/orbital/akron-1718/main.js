/* =========================================================
   ORBITAL — main.js
   Classic script (works from file:// and over HTTP).
   Three.js is loaded on demand from a pinned CDN build.
   ========================================================= */
(function () {
  'use strict';

  var THREE_URLS = [
    'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js',
    'https://unpkg.com/three@0.160.0/build/three.module.js'
  ];

  var root = document.documentElement;
  root.classList.add('js');

  var reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  var prefersReducedMotion = reduceMotionQuery.matches;

  /* -------------------------------------------------------
     Shared scroll state (read by the 3D scene)
     ------------------------------------------------------- */
  var sections = Array.prototype.slice.call(document.querySelectorAll('[data-scene]'));
  var anchors = [];
  var scrollState = { target: 0 };

  function measureAnchors() {
    var vh = window.innerHeight;
    var maxScroll = Math.max(0, document.documentElement.scrollHeight - vh);
    anchors = sections.map(function (el, i) {
      if (i === 0) return 0;
      var rect = el.getBoundingClientRect();
      var top = rect.top + window.scrollY;
      // Scroll position at which the section's heading area sits comfortably in view
      var a = top + Math.min(rect.height, vh) * 0.5 - vh * 0.5;
      return Math.min(Math.max(a, 0), maxScroll);
    });
    // Guarantee strictly increasing anchors
    for (var i = 1; i < anchors.length; i++) {
      if (anchors[i] <= anchors[i - 1]) anchors[i] = anchors[i - 1] + 1;
    }
    updateScrollTarget();
  }

  function smoothstep(e0, e1, x) {
    var t = Math.min(Math.max((x - e0) / (e1 - e0), 0), 1);
    return t * t * (3 - 2 * t);
  }

  function updateScrollTarget() {
    var y = window.scrollY;
    var n = anchors.length;
    if (!n) return;
    if (y <= anchors[0]) { scrollState.target = 0; return; }
    if (y >= anchors[n - 1]) { scrollState.target = n - 1; return; }
    for (var i = 0; i < n - 1; i++) {
      if (y >= anchors[i] && y < anchors[i + 1]) {
        var f = (y - anchors[i]) / (anchors[i + 1] - anchors[i]);
        // Ease so the camera "dwells" on each section and travels between them
        scrollState.target = i + smoothstep(0.1, 0.9, f);
        return;
      }
    }
  }

  /* -------------------------------------------------------
     Header + navigation
     ------------------------------------------------------- */
  var header = document.querySelector('.site-header');
  var navToggle = document.querySelector('.nav-toggle');
  var navLinks = document.getElementById('nav-links');

  function onScroll() {
    header.classList.toggle('is-scrolled', window.scrollY > 24);
    updateScrollTarget();
  }
  window.addEventListener('scroll', onScroll, { passive: true });

  function setNavOpen(open) {
    navToggle.setAttribute('aria-expanded', String(open));
    navLinks.classList.toggle('is-open', open);
  }
  navToggle.addEventListener('click', function () {
    setNavOpen(navToggle.getAttribute('aria-expanded') !== 'true');
  });
  navLinks.addEventListener('click', function (e) {
    if (e.target.closest('a')) setNavOpen(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
      setNavOpen(false);
      navToggle.focus();
    }
  });
  document.addEventListener('click', function (e) {
    if (navToggle.getAttribute('aria-expanded') === 'true' && !e.target.closest('.nav')) setNavOpen(false);
  });

  // Active section highlighting in the nav
  var navMap = {};
  Array.prototype.forEach.call(navLinks.querySelectorAll('a[href^="#"]'), function (a) {
    navMap[a.getAttribute('href').slice(1)] = a;
  });
  if ('IntersectionObserver' in window) {
    var activeIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        Object.keys(navMap).forEach(function (id) { navMap[id].removeAttribute('aria-current'); });
        var link = navMap[entry.target.id];
        if (link && !link.classList.contains('btn')) link.setAttribute('aria-current', 'true');
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    sections.forEach(function (s) { activeIO.observe(s); });
  }

  /* -------------------------------------------------------
     Reveal on scroll + counters
     ------------------------------------------------------- */
  var revealEls = Array.prototype.slice.call(document.querySelectorAll('.reveal'));
  // Stagger siblings inside grids
  revealEls.forEach(function (el) {
    var parent = el.parentElement;
    if (parent && (parent.matches('.dest-grid, .timeline, .price-grid'))) {
      var idx = Array.prototype.indexOf.call(parent.children, el);
      el.style.setProperty('--reveal-delay', (idx * 0.09).toFixed(2) + 's');
    } else if (el.closest('.hero')) {
      var hIdx = revealEls.filter(function (r) { return r.closest('.hero'); }).indexOf(el);
      el.style.setProperty('--reveal-delay', (0.15 + hIdx * 0.1).toFixed(2) + 's');
    }
  });

  function animateCount(el) {
    var end = parseInt(el.getAttribute('data-count'), 10);
    if (prefersReducedMotion || !isFinite(end)) { el.textContent = String(end); return; }
    var start = performance.now();
    var dur = 1600;
    function tick(now) {
      var t = Math.min((now - start) / dur, 1);
      var eased = 1 - Math.pow(1 - t, 4);
      el.textContent = String(Math.round(end * eased));
      if (t < 1) requestAnimationFrame(tick);
    }
    el.textContent = '0';
    requestAnimationFrame(tick);
  }

  if ('IntersectionObserver' in window && !prefersReducedMotion) {
    var revealIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        Array.prototype.forEach.call(entry.target.querySelectorAll('[data-count]'), animateCount);
        revealIO.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    revealEls.forEach(function (el) { revealIO.observe(el); });
  } else {
    revealEls.forEach(function (el) { el.classList.add('is-visible'); });
  }

  /* -------------------------------------------------------
     Pointer-tracked highlight on glass cards
     ------------------------------------------------------- */
  if (window.matchMedia('(hover: hover)').matches) {
    document.addEventListener('pointermove', function (e) {
      var card = e.target.closest && e.target.closest('.card');
      if (!card) return;
      var r = card.getBoundingClientRect();
      card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
      card.style.setProperty('--my', (e.clientY - r.top) + 'px');
    }, { passive: true });
  }

  /* -------------------------------------------------------
     Booking form
     ------------------------------------------------------- */
  var form = document.getElementById('booking-form');
  var statusBox = document.getElementById('form-status');
  var dialog = document.getElementById('success-dialog');
  var seatsInput = document.getElementById('f-seats');
  var notes = document.getElementById('f-notes');
  var notesCount = document.getElementById('f-notes-count');
  var dateInput = document.getElementById('f-date');
  var estimateEl = document.getElementById('estimate-total');
  var submitBtn = form.querySelector('button[type="submit"]');

  var BASE_PRICE = { karman: 148000, halo: 1200000, selene: 6800000, lagrange: 11500000 };
  var TIER_MULT = { window: 1, horizon: 2, zenith: 4.9 / 1.2 };
  var DEST_LABEL = { karman: 'Kármán Arc', halo: 'Halo Loop', selene: 'Selene Flyby', lagrange: 'Lagrange Haven' };
  var TIER_LABEL = { window: 'Window', horizon: 'Horizon', zenith: 'Zenith' };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function monthValue(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1); }
  var today = new Date();
  var minMonth = new Date(today.getFullYear(), today.getMonth() + 3, 1);
  var maxMonth = new Date(today.getFullYear() + 5, today.getMonth(), 1);
  dateInput.min = monthValue(minMonth);
  dateInput.max = monthValue(maxMonth);
  dateInput.placeholder = 'YYYY-MM';
  document.getElementById('f-date-hint').textContent =
    'Between ' + formatMonth(minMonth) + ' and ' + formatMonth(maxMonth) + '.';

  function formatMonth(d) {
    try {
      return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    } catch (e) { return monthValue(d); }
  }

  function formatMoney(v) {
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(v >= 1e7 ? 1 : 2).replace(/\.?0+$/, '') + 'M';
    return '$' + Math.round(v / 1000) + 'k';
  }

  var validators = {
    name: function (v) {
      v = v.trim();
      if (!v) return 'Please enter your full name.';
      if (v.length < 2) return 'Name should be at least 2 characters.';
      if (!/^[\p{L}][\p{L}\p{M}' .-]*$/u.test(v)) return 'Use letters, spaces, apostrophes or hyphens only.';
      return '';
    },
    email: function (v) {
      v = v.trim();
      if (!v) return 'Please enter your email address.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return 'Enter a valid email, like you@example.com.';
      return '';
    },
    destination: function (v) {
      return v ? '' : 'Choose where you would like to go.';
    },
    date: function (v) {
      if (!v) return 'Choose a preferred launch month.';
      var m = /^(\d{4})-(\d{2})$/.exec(v.trim());
      if (!m || +m[2] < 1 || +m[2] > 12) return 'Use the format YYYY-MM.';
      var d = new Date(+m[1], +m[2] - 1, 1);
      if (d < minMonth) return 'Training takes 90 days — pick ' + formatMonth(minMonth) + ' or later.';
      if (d > maxMonth) return 'We schedule up to five years ahead — pick ' + formatMonth(maxMonth) + ' or earlier.';
      return '';
    },
    tier: function () {
      return form.querySelector('input[name="tier"]:checked') ? '' : 'Select a cabin class.';
    },
    seats: function (v) {
      if (v === '') return 'Enter the number of seats.';
      var n = Number(v);
      if (!Number.isInteger(n)) return 'Seats must be a whole number.';
      if (n < 1 || n > 4) return 'You can reserve between 1 and 4 seats.';
      return '';
    },
    phone: function (v) {
      v = v.trim();
      if (!v) return '';
      var digits = v.replace(/\D/g, '');
      if (!/^[+()\d\s.-]+$/.test(v) || digits.length < 7 || digits.length > 15) return 'Enter a valid phone number, or leave it blank.';
      return '';
    },
    consent: function () {
      return form.elements.consent.checked ? '' : 'Please confirm to continue.';
    }
  };

  var touched = {};

  function fieldFor(name) {
    if (name === 'tier') return form.querySelector('.tier-field');
    return form.elements[name];
  }
  function errorFor(name) {
    var map = { name: 'f-name-err', email: 'f-email-err', destination: 'f-dest-err', date: 'f-date-err', tier: 'f-tier-err', seats: 'f-seats-err', phone: 'f-phone-err', consent: 'f-consent-err' };
    return document.getElementById(map[name]);
  }

  function validateField(name) {
    var el = fieldFor(name);
    var value = name === 'tier' || name === 'consent' ? '' : form.elements[name].value;
    var msg = validators[name](value);
    var err = errorFor(name);
    err.textContent = msg;
    if (name === 'tier') {
      el.setAttribute('data-invalid', msg ? 'true' : 'false');
      Array.prototype.forEach.call(el.querySelectorAll('input'), function (r) {
        r.setAttribute('aria-invalid', msg ? 'true' : 'false');
      });
    } else {
      el.setAttribute('aria-invalid', msg ? 'true' : 'false');
    }
    return !msg;
  }

  Object.keys(validators).forEach(function (name) {
    var target = name === 'tier' ? form.querySelectorAll('input[name="tier"]') : [form.elements[name]];
    Array.prototype.forEach.call(target, function (el) {
      el.addEventListener('blur', function () {
        if (name === 'tier') return;
        if (el.value !== '' || touched[name]) { touched[name] = true; validateField(name); }
      });
      el.addEventListener(el.type === 'radio' || el.type === 'checkbox' || el.tagName === 'SELECT' ? 'change' : 'input', function () {
        if (touched[name] || el.type === 'radio' || el.type === 'checkbox' || el.tagName === 'SELECT') {
          touched[name] = true;
          validateField(name);
        }
        updateEstimate();
      });
    });
  });

  // Seat stepper
  Array.prototype.forEach.call(form.querySelectorAll('.stepper-btn'), function (btn) {
    btn.addEventListener('click', function () {
      var cur = parseInt(seatsInput.value, 10);
      if (!isFinite(cur)) cur = 1;
      var next = Math.min(4, Math.max(1, cur + parseInt(btn.getAttribute('data-step'), 10)));
      seatsInput.value = String(next);
      touched.seats = true;
      validateField('seats');
      updateEstimate();
    });
  });

  notes.addEventListener('input', function () {
    notesCount.textContent = notes.value.length + ' / 500';
  });

  function updateEstimate() {
    var dest = form.elements.destination.value;
    var tierEl = form.querySelector('input[name="tier"]:checked');
    var seats = parseInt(seatsInput.value, 10);
    if (!dest || !tierEl || !(seats >= 1 && seats <= 4)) {
      estimateEl.textContent = '—';
      return;
    }
    estimateEl.textContent = formatMoney(BASE_PRICE[dest] * TIER_MULT[tierEl.value] * seats);
  }

  // Pricing CTAs preselect the tier
  Array.prototype.forEach.call(document.querySelectorAll('[data-tier]'), function (a) {
    a.addEventListener('click', function () {
      var radio = form.querySelector('input[name="tier"][value="' + a.getAttribute('data-tier') + '"]');
      if (radio) {
        radio.checked = true;
        touched.tier = true;
        validateField('tier');
        if (!form.elements.destination.value) form.elements.destination.value = 'halo';
        updateEstimate();
      }
    });
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var names = Object.keys(validators);
    var firstInvalid = null;
    var invalidCount = 0;
    names.forEach(function (name) {
      touched[name] = true;
      if (!validateField(name)) {
        invalidCount++;
        if (!firstInvalid) firstInvalid = name;
      }
    });

    if (invalidCount) {
      statusBox.hidden = false;
      statusBox.textContent = invalidCount === 1
        ? 'One field needs your attention before we can send your request.'
        : invalidCount + ' fields need your attention before we can send your request.';
      var focusEl = firstInvalid === 'tier' ? form.querySelector('input[name="tier"]') : form.elements[firstInvalid];
      focusEl.focus({ preventScroll: true });
      focusEl.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' });
      return;
    }

    statusBox.hidden = true;
    statusBox.textContent = '';
    submitBtn.setAttribute('aria-busy', 'true');
    submitBtn.disabled = true;
    submitBtn.querySelector('.btn-label').textContent = 'Transmitting…';

    var data = {
      name: form.elements.name.value.trim(),
      dest: form.elements.destination.value,
      tier: form.querySelector('input[name="tier"]:checked').value,
      seats: parseInt(seatsInput.value, 10),
      date: form.elements.date.value
    };

    // Simulated network round-trip — nothing leaves the browser.
    setTimeout(function () {
      var ref = 'ORB-' + Math.random().toString(36).slice(2, 6).toUpperCase() + '-' + (1000 + Math.floor(Math.random() * 9000));
      var parts = data.date.split('-');
      var monthLabel = formatMonth(new Date(+parts[0], +parts[1] - 1, 1));
      document.getElementById('dialog-body').textContent =
        'Thank you, ' + data.name.split(' ')[0] + '. We have logged a request for ' + data.seats + ' ' +
        TIER_LABEL[data.tier] + ' seat' + (data.seats > 1 ? 's' : '') + ' on the ' + DEST_LABEL[data.dest] +
        ', launching around ' + monthLabel + '. Estimated total ' + estimateEl.textContent + '.';
      document.getElementById('dialog-ref').textContent = ref;

      submitBtn.removeAttribute('aria-busy');
      submitBtn.disabled = false;
      submitBtn.querySelector('.btn-label').textContent = 'Request reservation';

      form.reset();
      touched = {};
      Array.prototype.forEach.call(form.querySelectorAll('[aria-invalid]'), function (el) { el.removeAttribute('aria-invalid'); });
      form.querySelector('.tier-field').removeAttribute('data-invalid');
      notesCount.textContent = '0 / 500';
      updateEstimate();

      if (typeof dialog.showModal === 'function') {
        dialog.showModal();
      } else {
        dialog.setAttribute('open', '');
      }
    }, 900);
  });

  dialog.addEventListener('close', function () { submitBtn.focus(); });
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) dialog.close();
  });

  /* -------------------------------------------------------
     Layout measurement
     ------------------------------------------------------- */
  measureAnchors();
  onScroll();
  window.addEventListener('resize', measureAnchors);
  window.addEventListener('load', measureAnchors);
  if ('ResizeObserver' in window) new ResizeObserver(measureAnchors).observe(document.body);

  /* -------------------------------------------------------
     3D scene
     ------------------------------------------------------- */
  function loadThree(i) {
    i = i || 0;
    return import(THREE_URLS[i]).catch(function (err) {
      if (i + 1 < THREE_URLS.length) return loadThree(i + 1);
      throw err;
    });
  }

  function webglAvailable() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGL2RenderingContext && c.getContext('webgl2'));
    } catch (e) { return false; }
  }

  if (webglAvailable()) {
    loadThree().then(initScene).catch(function (err) {
      console.warn('[ORBITAL] 3D scene unavailable, using static fallback.', err && err.message);
    });
  }

  /* ---------------- GLSL ---------------- */
  // 3D simplex noise — Ian McEwan / Ashima Arts (MIT)
  var NOISE_GLSL = [
    'vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}',
    'vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}',
    'vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}',
    'vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}',
    'float snoise(vec3 v){',
    '  const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);',
    '  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx);',
    '  vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);',
    '  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy;',
    '  i=mod289(i);',
    '  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));',
    '  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx;',
    '  vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);',
    '  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y);',
    '  vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);',
    '  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0));',
    '  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;',
    '  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);',
    '  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));',
    '  p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;',
    '  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m;',
    '  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));',
    '}',
    'float fbm(vec3 p,int oct){float a=0.5;float s=0.0;for(int i=0;i<10;i++){if(i>=oct)break;s+=a*snoise(p);p=p*2.03+vec3(1.7,9.2,3.1);a*=0.5;}return s;}'
  ].join('\n');

  var BAKE_VERT = [
    'varying vec2 vUv;',
    'void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }'
  ].join('\n');

  // Shared: direction on the unit sphere from equirectangular UV (matches THREE.SphereGeometry)
  var BAKE_COMMON = [
    NOISE_GLSL,
    'varying vec2 vUv;',
    'vec3 dirFromUv(vec2 uv){',
    '  float phi = uv.x * 6.28318530718;',
    '  float theta = (1.0 - uv.y) * 3.14159265359;',
    '  return vec3(-cos(phi)*sin(theta), cos(theta), sin(phi)*sin(theta));',
    '}',
    'float terrain(vec3 p, out vec3 warp){',
    '  vec3 q = p * 1.35 + vec3(11.3, 4.1, 7.7);',
    '  warp = vec3(fbm(q, 4), fbm(q + vec3(5.2,1.3,2.8), 4), fbm(q + vec3(1.7,9.2,3.1), 4));',
    '  return fbm(q + warp * 0.95, 8);',
    '}',
    'const float SEA = 0.04;'
  ].join('\n');

  var BAKE_SURFACE_FRAG = [
    BAKE_COMMON,
    'void main(){',
    '  vec3 p = dirFromUv(vUv);',
    '  vec3 warp; float h = terrain(p, warp);',
    '  float lat = abs(p.y);',
    '  float moist = fbm(p * 2.6 + vec3(20.0), 5) - lat * 0.35;',
    '  vec3 col; float ocean = 0.0;',
    '  if (h < SEA) {',
    '    float d = smoothstep(SEA, SEA - 0.45, h);',
    '    col = mix(vec3(0.07, 0.36, 0.52), vec3(0.012, 0.055, 0.17), pow(d, 0.7));',
    '    col = mix(col, vec3(0.1, 0.48, 0.55), smoothstep(SEA - 0.03, SEA, h) * 0.6);',
    '    ocean = 1.0;',
    '  } else {',
    '    float e = clamp((h - SEA) / 0.5, 0.0, 1.0);',
    '    vec3 desert = vec3(0.70, 0.55, 0.36);',
    '    vec3 steppe = vec3(0.46, 0.45, 0.28);',
    '    vec3 forest = vec3(0.12, 0.27, 0.16);',
    '    vec3 low = mix(desert, steppe, smoothstep(-0.25, 0.0, moist));',
    '    low = mix(low, forest, smoothstep(0.0, 0.25, moist));',
    '    col = mix(vec3(0.76, 0.68, 0.5), low, smoothstep(0.0, 0.035, e));',
    '    col = mix(col, vec3(0.36, 0.29, 0.25), smoothstep(0.3, 0.6, e));',
    '    col = mix(col, vec3(0.92, 0.93, 0.96), smoothstep(0.62, 0.8, e));',
    '    col *= 0.85 + 0.3 * fbm(p * 24.0, 3);',
    '  }',
    '  float ice = smoothstep(0.80, 0.87, lat + 0.07 * fbm(p * 5.0, 4));',
    '  col = mix(col, vec3(0.9, 0.95, 1.0), ice);',
    '  ocean *= 1.0 - ice;',
    '  gl_FragColor = vec4(col, ocean);',
    '}'
  ].join('\n');

  var BAKE_AUX_FRAG = [
    BAKE_COMMON,
    'void main(){',
    '  vec3 p = dirFromUv(vUv);',
    '  vec3 warp; float h = terrain(p, warp);',
    '  float lat = abs(p.y);',
    '  float land = step(SEA, h);',
    '  float ice = smoothstep(0.78, 0.86, lat);',
    // Clouds: banded, swirled
    '  vec3 cp = vec3(p.x * 1.6, p.y * 3.4, p.z * 1.6);',
    '  float swirl = fbm(p * 2.0 + vec3(3.0), 4);',
    '  float c = fbm(cp * 1.4 + vec3(swirl * 1.4), 7);',
    '  c = smoothstep(0.02, 0.5, c + 0.08 * sin(p.y * 9.0));',
    // City lights
    '  float clusters = smoothstep(0.15, 0.6, snoise(p * 4.5 + vec3(7.0)) * 0.5 + 0.5);',
    '  float dots = pow(smoothstep(0.45, 0.95, snoise(p * 70.0) * 0.5 + 0.5), 2.0);',
    '  float coast = smoothstep(0.3, 0.0, h - SEA);',
    '  float city = land * (1.0 - ice) * clusters * dots * (0.5 + 0.8 * coast);',
    '  gl_FragColor = vec4(c, city, 0.0, 1.0);',
    '}'
  ].join('\n');

  // Terrain slope map: east/north derivatives of the height field at full float precision
  var BAKE_NORMAL_FRAG = [
    BAKE_COMMON,
    'float landH(vec3 p){ vec3 w; return max(terrain(normalize(p), w), SEA); }',
    'void main(){',
    '  vec3 n = dirFromUv(vUv);',
    '  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(1e-5, 0.0, 0.0));',
    '  vec3 north = cross(n, east);',
    '  const float e = 0.0025;',
    '  float h0 = landH(n);',
    '  float se = (landH(n + east * e) - h0) / e;',
    '  float sn = (landH(n + north * e) - h0) / e;',
    '  vec2 s = clamp(vec2(se, sn) / 16.0, -1.0, 1.0);',
    '  gl_FragColor = vec4(s * 0.5 + 0.5, 0.0, 1.0);',
    '}'
  ].join('\n');

  var BAKE_NEBULA_FRAG = [
    BAKE_COMMON,
    'void main(){',
    '  vec3 d = dirFromUv(vUv);',
    '  float n1 = fbm(d * 1.8 + vec3(2.0), 6);',
    '  float n2 = fbm(d * 3.2 + vec3(10.0), 6);',
    '  vec3 bandAxis = normalize(vec3(0.35, 1.0, 0.25));',
    '  float band = exp(-pow(dot(d, bandAxis), 2.0) * 9.0);',
    '  float dust = fbm(d * 6.0, 5);',
    '  vec3 col = vec3(0.0);',
    '  col += vec3(0.20, 0.07, 0.34) * smoothstep(0.0, 0.7, n1);',
    '  col += vec3(0.02, 0.16, 0.30) * smoothstep(0.05, 0.75, n2);',
    '  col += vec3(0.16, 0.14, 0.20) * band * (0.55 + 0.6 * dust);',
    '  col *= 1.0 - 0.6 * smoothstep(0.1, 0.5, dust) * band;',
    '  gl_FragColor = vec4(col * 0.55, 1.0);',
    '}'
  ].join('\n');

  var PLANET_VERT = [
    'varying vec2 vUv;',
    'varying vec3 vNormalW;',
    'varying vec3 vNormalO;',
    'varying vec3 vPosW;',
    'void main(){',
    '  vUv = uv;',
    '  vNormalO = normal;',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vPosW = wp.xyz;',
    '  vNormalW = normalize(mat3(modelMatrix) * normal);',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  var PLANET_FRAG = [
    'uniform sampler2D uSurface;',
    'uniform sampler2D uAux;',
    'uniform sampler2D uSlope;',
    'uniform mat3 uNormalToWorld;',
    'uniform vec3 uSunDir;',
    'uniform float uCloudOffset;',
    'varying vec2 vUv;',
    'varying vec3 vNormalW;',
    'varying vec3 vNormalO;',
    'varying vec3 vPosW;',
    'void main(){',
    '  vec4 s = texture2D(uSurface, vUv);',
    '  vec4 a = texture2D(uAux, vUv);',
    '  vec2 cuv = vUv + vec2(uCloudOffset, 0.0);',
    '  float cloud = texture2D(uAux, cuv).r;',
    '  vec3 L = normalize(uSunDir);',
    '  float cShadow = texture2D(uAux, cuv + vec2(0.0035, 0.0025)).r;',
    '  vec3 N = normalize(vNormalW);',
    '  vec3 V = normalize(cameraPosition - vPosW);',
    // Relief from the baked slope map (tangent frame built analytically on the sphere)
    '  vec3 no = normalize(vNormalO);',
    '  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), no) + vec3(1e-5, 0.0, 0.0));',
    '  vec3 north = cross(no, east);',
    '  vec2 slope = (texture2D(uSlope, vUv).rg - 0.5) * 32.0;',
    '  vec3 Nb = normalize(uNormalToWorld * normalize(no - 0.035 * (slope.x * east + slope.y * north)));',
    '  float ndl = dot(N, L);',
    '  float ndlB = dot(Nb, L);',
    '  float day = smoothstep(-0.12, 0.22, ndl);',
    '  float diff = max(ndlB, 0.0);',
    '  vec3 albedo = s.rgb;',
    '  vec3 col = albedo * (0.015 + diff * 1.15);',
    '  col *= 1.0 - cShadow * 0.45 * day * (1.0 - cloud);',
    // Ocean specular glint
    '  vec3 H = normalize(L + V);',
    '  float spec = pow(max(dot(N, H), 0.0), 70.0) * 1.1 + pow(max(dot(N, H), 0.0), 12.0) * 0.08;',
    '  col += vec3(1.0, 0.86, 0.7) * spec * s.a * day * (1.0 - cloud);',
    // City lights on the night side
    '  float night = 1.0 - smoothstep(-0.25, 0.08, ndl);',
    '  col += vec3(1.0, 0.68, 0.32) * a.g * night * 2.2 * (1.0 - cloud * 0.85);',
    // Clouds
    '  vec3 cloudCol = vec3(1.0) * (0.02 + max(ndl, 0.0) * 1.1);',
    '  cloudCol += vec3(1.0, 0.5, 0.25) * 0.25 * smoothstep(0.25, 0.0, abs(ndl)) * day;',
    '  col = mix(col, cloudCol, cloud * 0.9);',
    // Atmospheric rim + scattering
    '  float fres = pow(1.0 - max(dot(N, V), 0.0), 2.6);',
    '  vec3 atm = mix(vec3(1.0, 0.45, 0.2), vec3(0.35, 0.65, 1.0), smoothstep(-0.1, 0.4, ndl));',
    '  col += atm * fres * smoothstep(-0.35, 0.5, ndl) * 1.1;',
    '  col = mix(col, col * vec3(0.75, 0.88, 1.0) + vec3(0.02, 0.05, 0.1) * day, 0.35);',
    // Filmic-ish tone curve
    '  col = col / (1.0 + col * 0.35);',
    '  col = pow(col, vec3(0.92));',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var ATMO_VERT = [
    'varying vec3 vNormalV;',
    'varying vec3 vNormalW;',
    'void main(){',
    '  vNormalV = normalize(normalMatrix * normal);',
    '  vNormalW = normalize(mat3(modelMatrix) * normal);',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  var ATMO_FRAG = [
    'uniform vec3 uSunDir;',
    'uniform float uIntensity;',
    'varying vec3 vNormalV;',
    'varying vec3 vNormalW;',
    'void main(){',
    '  float facing = clamp(-vNormalV.z, 0.0, 1.0);',
    '  float glow = pow(smoothstep(0.0, 0.62, facing), 2.2);',
    '  float sun = dot(normalize(vNormalW), normalize(uSunDir));',
    '  float lit = smoothstep(-0.55, 0.45, sun);',
    '  vec3 col = mix(vec3(1.0, 0.45, 0.25), vec3(0.32, 0.62, 1.0), smoothstep(-0.25, 0.35, sun));',
    '  float a = glow * (0.08 + lit * 0.92) * uIntensity;',
    '  gl_FragColor = vec4(col * a, a);',
    '}'
  ].join('\n');

  var RING_VERT = [
    'varying vec3 vPosL;',
    'varying vec3 vPosW;',
    'void main(){',
    '  vPosL = position;',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vPosW = wp.xyz;',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  var RING_FRAG = [
    'uniform vec3 uSunDir;',
    'uniform float uInner;',
    'uniform float uOuter;',
    'varying vec3 vPosL;',
    'varying vec3 vPosW;',
    'float hash(float n){ return fract(sin(n) * 43758.5453123); }',
    'float noise1(float x){ float i = floor(x); float f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }',
    'void main(){',
    '  float r = length(vPosL.xy);',
    '  float t = (r - uInner) / (uOuter - uInner);',
    '  if (t < 0.0 || t > 1.0) discard;',
    '  float bands = noise1(t * 38.0) * 0.45 + noise1(t * 95.0) * 0.15 + noise1(t * 11.0) * 0.6;',
    '  float gap = smoothstep(0.02, 0.0, abs(t - 0.62)) ;',
    '  float edge = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.85, t);',
    '  float alpha = clamp(bands - 0.25, 0.0, 1.0) * edge * (1.0 - gap * 0.9) * 0.4;',
    '  vec3 col = mix(vec3(0.85, 0.72, 0.58), vec3(0.62, 0.68, 0.82), noise1(t * 9.0 + 3.0));',
    // Planet shadow on the ring
    '  vec3 L = normalize(uSunDir);',
    '  float b = dot(vPosW, L);',
    '  float dPerp = length(vPosW - L * b);',
    '  float shadow = (b < 0.0) ? smoothstep(0.96, 1.04, dPerp) : 1.0;',
    '  col *= 0.12 + 0.95 * shadow;',
    '  gl_FragColor = vec4(col * alpha, alpha);',
    '}'
  ].join('\n');

  var MOON_FRAG = [
    NOISE_GLSL,
    'uniform vec3 uSunDir;',
    'varying vec3 vNormalW;',
    'varying vec3 vPosW;',
    'varying vec3 vPosL;',
    'void main(){',
    '  vec3 p = normalize(vPosL);',
    '  float n = fbm(p * 3.0, 5);',
    '  float maria = smoothstep(0.05, 0.25, fbm(p * 1.3 + vec3(4.0), 3));',
    '  float craters = smoothstep(0.55, 0.75, abs(snoise(p * 9.0)));',
    '  vec3 col = mix(vec3(0.72, 0.70, 0.68), vec3(0.38, 0.37, 0.4), maria);',
    '  col *= 0.85 + 0.3 * n - craters * 0.12;',
    '  vec3 N = normalize(vNormalW);',
    '  float d = max(dot(N, normalize(uSunDir)), 0.0);',
    '  vec3 V = normalize(cameraPosition - vPosW);',
    '  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.15;',
    '  gl_FragColor = vec4(col * (0.02 + d * 1.1) + rim * d, 1.0);',
    '}'
  ].join('\n');

  var MOON_VERT = [
    'varying vec3 vNormalW;',
    'varying vec3 vPosW;',
    'varying vec3 vPosL;',
    'void main(){',
    '  vPosL = position;',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vPosW = wp.xyz;',
    '  vNormalW = normalize(mat3(modelMatrix) * normal);',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  var STAR_VERT = [
    'attribute float aSize;',
    'attribute float aPhase;',
    'attribute vec3 aColor;',
    'uniform float uTime;',
    'uniform float uPixelRatio;',
    'uniform float uTwinkle;',
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'void main(){',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float size = aSize * uPixelRatio * (90.0 / -mv.z);',
    '  gl_PointSize = clamp(size, 1.0, 9.0 * uPixelRatio);',
    '  float tw = 0.72 + 0.28 * sin(uTime * (0.6 + fract(aPhase) * 1.8) + aPhase * 6.2831);',
    '  vAlpha = mix(1.0, tw, uTwinkle) * clamp(size, 0.25, 1.0);',
    '  vColor = aColor;',
    '}'
  ].join('\n');

  var STAR_FRAG = [
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'void main(){',
    '  vec2 c = gl_PointCoord - 0.5;',
    '  float d = length(c);',
    '  float core = smoothstep(0.5, 0.0, d);',
    '  float a = pow(core, 2.2) * vAlpha;',
    '  if (a < 0.003) discard;',
    '  gl_FragColor = vec4(vColor * a, a);',
    '}'
  ].join('\n');

  /* ---------------- Scene setup ---------------- */
  function initScene(THREE) {
    var canvas = document.getElementById('space');
    var isSmall = Math.min(window.innerWidth, window.innerHeight) < 600;

    var renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: !isSmall, alpha: false, powerPreference: 'high-performance' });
    } catch (e) {
      console.warn('[ORBITAL] WebGL renderer could not start.', e && e.message);
      return;
    }
    var maxDpr = isSmall ? 1.5 : 1.75;
    var dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    renderer.setPixelRatio(dpr);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.setClearColor(0x05060f, 1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // shaders output display-ready values

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.05, 1200);

    var SUN_DIR = new THREE.Vector3(-0.78, 0.32, 0.55).normalize();

    /* ---- Bake procedural textures (one time) ---- */
    var bakeScene = new THREE.Scene();
    var bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var bakeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    bakeQuad.frustumCulled = false;
    bakeScene.add(bakeQuad);
    var maxTex = renderer.capabilities.maxTextureSize;
    var texW = Math.min(isSmall ? 1024 : 2048, maxTex);

    function bake(frag, w, h) {
      var rt = new THREE.WebGLRenderTarget(w, h, {
        type: THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: false
      });
      var mat = new THREE.ShaderMaterial({ vertexShader: BAKE_VERT, fragmentShader: frag, depthTest: false, depthWrite: false });
      bakeQuad.material = mat;
      renderer.setRenderTarget(rt);
      renderer.render(bakeScene, bakeCam);
      renderer.setRenderTarget(null);
      mat.dispose();
      rt.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
      return rt.texture;
    }

    var surfaceTex = bake(BAKE_SURFACE_FRAG, texW, texW / 2);
    var auxTex = bake(BAKE_AUX_FRAG, texW, texW / 2);
    var slopeTex = bake(BAKE_NORMAL_FRAG, texW, texW / 2);
    var nebulaTex = bake(BAKE_NEBULA_FRAG, texW / 2, texW / 4);
    bakeQuad.geometry.dispose();

    /* ---- Planet system ---- */
    var system = new THREE.Group();
    scene.add(system);

    var planetUniforms = {
      uSurface: { value: surfaceTex },
      uAux: { value: auxTex },
      uSlope: { value: slopeTex },
      uNormalToWorld: { value: new THREE.Matrix3() },
      uSunDir: { value: SUN_DIR },
      uCloudOffset: { value: 0 }
    };
    var planet = new THREE.Mesh(
      new THREE.SphereGeometry(1, isSmall ? 96 : 160, isSmall ? 64 : 112),
      new THREE.ShaderMaterial({ uniforms: planetUniforms, vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG })
    );
    var tiltGroup = new THREE.Group();
    tiltGroup.rotation.z = -0.36;
    tiltGroup.rotation.x = 0.12;
    tiltGroup.add(planet);  // axial tilt lives on the wrapper
    system.add(tiltGroup);

    var atmoUniforms = { uSunDir: { value: SUN_DIR }, uIntensity: { value: 1.35 } };
    var atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(1.13, 96, 64),
      new THREE.ShaderMaterial({
        uniforms: atmoUniforms,
        vertexShader: ATMO_VERT,
        fragmentShader: ATMO_FRAG,
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor
      })
    );
    system.add(atmosphere);

    var RING_IN = 1.55, RING_OUT = 2.35;
    var ring = new THREE.Mesh(
      new THREE.RingGeometry(RING_IN, RING_OUT, 256, 1),
      new THREE.ShaderMaterial({
        uniforms: { uSunDir: { value: SUN_DIR }, uInner: { value: RING_IN }, uOuter: { value: RING_OUT } },
        vertexShader: RING_VERT,
        fragmentShader: RING_FRAG,
        side: THREE.DoubleSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor
      })
    );
    ring.rotation.x = -Math.PI / 2 + 0.12;
    var ringTilt = new THREE.Group();
    ringTilt.rotation.z = -0.36;
    ringTilt.add(ring);
    system.add(ringTilt);

    var moonPivot = new THREE.Group();
    moonPivot.rotation.z = 0.22;
    moonPivot.rotation.x = 0.1;
    var moon = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 48, 32),
      new THREE.ShaderMaterial({ uniforms: { uSunDir: { value: SUN_DIR } }, vertexShader: MOON_VERT, fragmentShader: MOON_FRAG })
    );
    moon.position.set(2.9, 0, 0);
    moonPivot.add(moon);
    moonPivot.rotation.y = 2.3;
    system.add(moonPivot);

    /* ---- Nebula backdrop ---- */
    var nebula = new THREE.Mesh(
      new THREE.SphereGeometry(600, 48, 32),
      new THREE.MeshBasicMaterial({ map: nebulaTex, side: THREE.BackSide, depthWrite: false, toneMapped: false })
    );
    nebula.renderOrder = -2;
    scene.add(nebula);

    /* ---- Sun glow sprite (procedural canvas texture) ---- */
    var glowCanvas = document.createElement('canvas');
    glowCanvas.width = glowCanvas.height = 256;
    var gctx = glowCanvas.getContext('2d');
    var grad = gctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgba(255,248,235,1)');
    grad.addColorStop(0.06, 'rgba(255,236,205,0.95)');
    grad.addColorStop(0.18, 'rgba(255,190,130,0.35)');
    grad.addColorStop(0.45, 'rgba(255,140,90,0.08)');
    grad.addColorStop(1, 'rgba(255,120,80,0)');
    gctx.fillStyle = grad;
    gctx.fillRect(0, 0, 256, 256);
    var sunTex = new THREE.CanvasTexture(glowCanvas);
    var sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: sunTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false }));
    sun.position.copy(SUN_DIR).multiplyScalar(300);
    sun.scale.set(70, 70, 1);
    sun.renderOrder = -1;
    scene.add(sun);

    /* ---- Starfield: three depth layers ---- */
    var starUniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: dpr },
      uTwinkle: { value: prefersReducedMotion ? 0 : 1 }
    };
    var starMat = new THREE.ShaderMaterial({
      uniforms: starUniforms,
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    var palette = [
      new THREE.Color(0xffffff), new THREE.Color(0xcfe3ff), new THREE.Color(0xa9c8ff),
      new THREE.Color(0xfff1d6), new THREE.Color(0xffd2a8)
    ];
    function makeStars(count, rMin, rMax, sizeMin, sizeMax) {
      var pos = new Float32Array(count * 3);
      var col = new Float32Array(count * 3);
      var size = new Float32Array(count);
      var phase = new Float32Array(count);
      for (var i = 0; i < count; i++) {
        // Uniform direction on a sphere
        var u = Math.random() * 2 - 1;
        var th = Math.random() * Math.PI * 2;
        var s = Math.sqrt(1 - u * u);
        var r = rMin + Math.pow(Math.random(), 0.7) * (rMax - rMin);
        pos[i * 3] = s * Math.cos(th) * r;
        pos[i * 3 + 1] = u * r;
        pos[i * 3 + 2] = s * Math.sin(th) * r;
        var c = palette[(Math.random() * palette.length) | 0];
        var b = 0.55 + Math.random() * 0.45;
        col[i * 3] = c.r * b; col[i * 3 + 1] = c.g * b; col[i * 3 + 2] = c.b * b;
        size[i] = sizeMin + Math.pow(Math.random(), 3) * (sizeMax - sizeMin);
        phase[i] = Math.random() * 10;
      }
      var g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
      var pts = new THREE.Points(g, starMat);
      pts.frustumCulled = false;
      return pts;
    }
    var starScale = isSmall ? 0.6 : 1;
    var starLayers = [
      { pts: makeStars(Math.round(5200 * starScale), 260, 520, 2.4, 9), parallax: 0.02 },
      { pts: makeStars(Math.round(1800 * starScale), 70, 200, 0.7, 3.4), parallax: 0.06 },
      { pts: makeStars(Math.round(260 * starScale), 14, 40, 0.15, 0.65), parallax: 0.14 }
    ];
    starLayers.forEach(function (l) { scene.add(l.pts); });

    /* ---- Camera path (one keyframe per section) ---- */
    function V(x, y, z) { return new THREE.Vector3(x, y, z); }
    var KEYS_WIDE = {
      pos: [V(0.0, 0.25, 4.9), V(3.1, 2.2, 3.4), V(-0.55, 0.9, 1.75), V(-3.7, 1.45, 5.6), V(2.3, 0.25, 3.9)],
      tgt: [V(-1.35, 0.05, 0), V(0.3, 1.5, 0.2), V(1.4, 1.75, -0.9), V(0.1, 0.35, 0), V(-1.15, 0.05, 0.65)]
    };
    var KEYS_TALL = {
      pos: [V(0.0, 0.15, 4.6), V(2.6, 2.6, 4.4), V(-0.55, 1.05, 1.85), V(-3.6, 1.6, 6.6), V(2.4, 0.4, 4.8)],
      tgt: [V(-0.75, -1.55, 0), V(0.2, 1.5, 0.2), V(1.2, 1.9, -0.9), V(0.0, -0.4, 0), V(0.3, -1.9, 0.4)]
    };
    var posCurve, tgtCurve;
    function buildCurves() {
      var tall = camera.aspect < 0.9;
      var keys = tall ? KEYS_TALL : KEYS_WIDE;
      posCurve = new THREE.CatmullRomCurve3(keys.pos, false, 'centripetal');
      tgtCurve = new THREE.CatmullRomCurve3(keys.tgt, false, 'centripetal');
    }

    function fitCamera() {
      var w = window.innerWidth, h = window.innerHeight;
      camera.aspect = w / h;
      // Keep a minimum horizontal field of view on portrait screens
      var minHFov = 44 * Math.PI / 180;
      var vFovForH = 2 * Math.atan(Math.tan(minHFov / 2) / camera.aspect) * 180 / Math.PI;
      camera.fov = Math.min(Math.max(45, vFovForH), 80);
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      buildCurves();
      needsRender = true;
    }

    /* ---- Pointer parallax ---- */
    var mouse = { x: 0, y: 0, sx: 0, sy: 0 };
    var finePointer = window.matchMedia('(pointer: fine)').matches;
    if (finePointer) {
      window.addEventListener('pointermove', function (e) {
        mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
        mouse.y = (e.clientY / window.innerHeight) * 2 - 1;
      }, { passive: true });
      document.addEventListener('pointerleave', function () { mouse.x = 0; mouse.y = 0; });
    }

    /* ---- Loop ---- */
    var needsRender = true;
    var progress = scrollState.target;
    var lastT = performance.now();
    var elapsed = 0;
    var camPos = new THREE.Vector3();
    var camTgt = new THREE.Vector3();
    var right = new THREE.Vector3();
    var up = new THREE.Vector3();
    var fwd = new THREE.Vector3();
    var lastScrollTarget = -1;

    reduceMotionQuery.addEventListener && reduceMotionQuery.addEventListener('change', function (e) {
      prefersReducedMotion = e.matches;
      starUniforms.uTwinkle.value = prefersReducedMotion ? 0 : 1;
      needsRender = true;
    });

    window.addEventListener('resize', fitCamera);
    fitCamera();

    function frame(now) {
      var dt = Math.min((now - lastT) / 1000, 0.1);
      lastT = now;
      var reduced = prefersReducedMotion;

      // Scroll-driven camera progress (damped unless reduced motion)
      var target = scrollState.target;
      if (reduced) {
        if (target !== lastScrollTarget) { progress = target; needsRender = true; }
      } else {
        progress += (target - progress) * (1 - Math.exp(-dt * 2.6));
      }
      lastScrollTarget = target;

      if (!reduced) {
        elapsed += dt;
        mouse.sx += (mouse.x - mouse.sx) * (1 - Math.exp(-dt * 2.2));
        mouse.sy += (mouse.y - mouse.sy) * (1 - Math.exp(-dt * 2.2));
        planet.rotation.y += dt * 0.035;
        planet.updateMatrixWorld(true);
        planetUniforms.uCloudOffset.value = elapsed * 0.0018;
        moonPivot.rotation.y += dt * 0.025;
        ring.rotation.z += dt * 0.01;
        starUniforms.uTime.value = elapsed;
        needsRender = true;
      } else {
        mouse.sx = 0; mouse.sy = 0;
      }

      if (needsRender) {
        var u = Math.min(Math.max(progress / (sections.length - 1), 0), 1);
        posCurve.getPoint(u, camPos);
        tgtCurve.getPoint(u, camTgt);

        // Parallax: nudge the camera in its own right/up plane
        fwd.subVectors(camTgt, camPos).normalize();
        right.crossVectors(fwd, camera.up).normalize();
        up.crossVectors(right, fwd).normalize();
        camPos.addScaledVector(right, mouse.sx * 0.22).addScaledVector(up, -mouse.sy * 0.14);
        camTgt.addScaledVector(right, mouse.sx * 0.06).addScaledVector(up, -mouse.sy * 0.04);
        camera.position.copy(camPos);
        camera.lookAt(camTgt);

        for (var i = 0; i < starLayers.length; i++) {
          var l = starLayers[i];
          l.pts.rotation.y = mouse.sx * l.parallax + elapsed * 0.002 * (i + 1);
          l.pts.rotation.x = mouse.sy * l.parallax * 0.6;
        }

        planet.updateMatrixWorld(true);
        planetUniforms.uNormalToWorld.value.setFromMatrix4(planet.matrixWorld);
        renderer.render(scene, camera);
        needsRender = false;
      }
      requestAnimationFrame(frame);
    }

    // Render the first frame before fading the canvas in
    renderer.compile(scene, camera);
    requestAnimationFrame(function (t) {
      lastT = t;
      frame(t);
      root.classList.add('is-3d-ready');
    });

    // Re-render after the tab returns (reduced-motion mode renders on demand)
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { lastT = performance.now(); needsRender = true; }
    });

    // Small debug/QA hook
    window.__orbital = { renderer: renderer, scene: scene, camera: camera };
  }
})();
