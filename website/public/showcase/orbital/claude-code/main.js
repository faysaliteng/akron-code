/* ==========================================================================
   ORBITAL — interactions + 3D scene
   Classic script (no module) so the page also works when opened via file://.
   Three.js is loaded on demand from a CDN at a pinned version.
   ========================================================================== */
(function () {
  'use strict';

  var THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

  var root = document.documentElement;
  root.classList.add('js');

  var reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  var finePointerQuery = window.matchMedia('(hover: hover) and (pointer: fine)');

  var money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

  /* ------------------------------------------------------------------------
     Small helpers
     ------------------------------------------------------------------------ */
  function $(sel, ctx) { return (ctx || document).querySelector(sel); }
  function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function smoothstep(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }

  /* ------------------------------------------------------------------------
     Header, navigation, section tracking
     ------------------------------------------------------------------------ */
  function initNavigation() {
    var header = $('[data-header]');
    var toggle = $('[data-nav-toggle]');
    var list = $('[data-nav-list]');

    function onScroll() {
      header.classList.toggle('is-scrolled', window.scrollY > 24);
    }
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });

    function setMenu(open) {
      toggle.setAttribute('aria-expanded', String(open));
      list.classList.toggle('is-open', open);
      header.classList.toggle('menu-open', open);
    }
    toggle.addEventListener('click', function () {
      setMenu(toggle.getAttribute('aria-expanded') !== 'true');
    });
    list.addEventListener('click', function (e) {
      if (e.target.closest('a')) setMenu(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
        setMenu(false);
        toggle.focus();
      }
    });
    document.addEventListener('click', function (e) {
      if (toggle.getAttribute('aria-expanded') === 'true' && !e.target.closest('.primary-nav')) setMenu(false);
    });
    window.matchMedia('(min-width: 761px)').addEventListener('change', function (e) {
      if (e.matches) setMenu(false);
    });

    // Highlight the section currently in view (nav + rail)
    var navLinks = $$('[data-nav-link]');
    var railLinks = $$('[data-rail]');
    var sections = $$('[data-scene]');
    if (!('IntersectionObserver' in window)) return;

    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        var id = entry.target.id;
        navLinks.forEach(function (a) {
          if (a.classList.contains('btn')) return;
          if (a.getAttribute('href') === '#' + id) a.setAttribute('aria-current', 'true');
          else a.removeAttribute('aria-current');
        });
        railLinks.forEach(function (a) {
          if (a.getAttribute('data-rail') === id) a.setAttribute('aria-current', 'true');
          else a.removeAttribute('aria-current');
        });
      });
    }, { rootMargin: '-45% 0px -54% 0px' });
    sections.forEach(function (s) { io.observe(s); });
  }

  /* ------------------------------------------------------------------------
     Reveal-on-scroll
     ------------------------------------------------------------------------ */
  function initReveal() {
    var items = $$('.reveal');
    // Stagger siblings that share a parent
    var counters = new Map();
    items.forEach(function (el) {
      var n = counters.get(el.parentElement) || 0;
      el.style.setProperty('--reveal-delay', Math.min(n, 5) * 90 + 'ms');
      counters.set(el.parentElement, n + 1);
    });

    if (!('IntersectionObserver' in window) || reducedMotionQuery.matches) {
      items.forEach(function (el) { el.classList.add('is-visible'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    items.forEach(function (el) { io.observe(el); });
  }

  /* ------------------------------------------------------------------------
     Pricing: payment-plan toggle
     ------------------------------------------------------------------------ */
  function initPricing() {
    var group = $('[data-billing]');
    if (!group) return;
    var amounts = $$('.price-amount[data-price]');
    var units = $$('[data-unit]');

    function render(plan, animate) {
      amounts.forEach(function (el) {
        var full = Number(el.getAttribute('data-price'));
        var value = plan === 'monthly' ? Math.round((full * 0.9) / 24) : full;
        var apply = function () {
          el.textContent = money.format(value);
          el.classList.remove('is-swapping');
        };
        if (animate && !reducedMotionQuery.matches) {
          el.classList.add('is-swapping');
          window.setTimeout(apply, 180);
        } else {
          apply();
        }
      });
      units.forEach(function (el) {
        el.textContent = plan === 'monthly' ? 'per month, after deposit' : 'per seat';
      });
    }
    group.addEventListener('change', function (e) {
      if (e.target.name === 'billing') render(e.target.value, true);
    });
  }

  /* ------------------------------------------------------------------------
     Booking form with client-side validation
     ------------------------------------------------------------------------ */
  function initBookingForm() {
    var form = $('#booking-form');
    if (!form) return;

    var success = $('#form-success');
    var summary = $('#form-errors');
    var summaryList = $('ul', summary);
    var estimate = $('#estimate');
    var dest = form.elements.destination;
    var guests = form.elements.guests;
    var date = form.elements.date;
    var notes = form.elements.notes;
    var notesCount = $('#f-notes-count');
    var submitBtn = $('button[type="submit"]', form);
    var stepButtons = $$('[data-step]', form);

    // Date window: 6 months → 3 years from today
    function iso(d) {
      var m = String(d.getMonth() + 1).padStart(2, '0');
      var day = String(d.getDate()).padStart(2, '0');
      return d.getFullYear() + '-' + m + '-' + day;
    }
    var today = new Date();
    var minDate = new Date(today.getFullYear(), today.getMonth() + 6, today.getDate());
    var maxDate = new Date(today.getFullYear() + 3, today.getMonth(), today.getDate());
    date.min = iso(minDate);
    date.max = iso(maxDate);
    var longDate = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    function formatIso(value) {
      var p = value.split('-');
      return longDate.format(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
    }

    var labels = {
      name: 'Full name',
      email: 'Email',
      destination: 'Destination',
      date: 'Preferred launch date',
      guests: 'Guests',
      terms: 'Medical and age confirmation'
    };

    var validators = {
      name: function (el) {
        var v = el.value.trim();
        if (!v) return 'Please enter your full name.';
        if (v.length < 2) return 'Your name needs at least 2 characters.';
        if (!/\p{L}/u.test(v)) return 'Your name should include letters.';
        return '';
      },
      email: function (el) {
        var v = el.value.trim();
        if (!v) return 'Please enter your email address.';
        if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$/.test(v)) return 'Enter a valid email, like name@example.com.';
        return '';
      },
      destination: function (el) {
        return el.value ? '' : 'Choose a destination.';
      },
      date: function (el) {
        var v = el.value;
        if (!v) {
          return el.validity && el.validity.badInput ? 'Enter a complete date.' : 'Choose a preferred launch date.';
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'Enter a date as YYYY-MM-DD.';
        if (v < el.min) return 'Launch dates open from ' + formatIso(el.min) + '.';
        if (v > el.max) return 'We currently schedule flights until ' + formatIso(el.max) + '.';
        return '';
      },
      guests: function (el) {
        var raw = el.value.trim();
        var n = Number(raw);
        if (!raw) return 'Enter how many guests are flying.';
        if (!Number.isInteger(n)) return 'Guests must be a whole number.';
        if (n < 1 || n > 6) return 'Each flight carries 1 to 6 guests.';
        return '';
      },
      terms: function (el) {
        return el.checked ? '' : 'Please confirm before sending your request.';
      }
    };

    var touched = {};

    function showError(name, message) {
      var el = form.elements[name];
      var err = document.getElementById(el.id + '-err');
      if (message) {
        el.setAttribute('aria-invalid', 'true');
      } else {
        el.removeAttribute('aria-invalid');
      }
      if (err && err.textContent !== message) err.textContent = message;
    }

    function validateField(name) {
      var message = validators[name](form.elements[name]);
      showError(name, message);
      return message;
    }

    Object.keys(validators).forEach(function (name) {
      var el = form.elements[name];
      el.addEventListener('blur', function () {
        // Don't nag on fields the user only tabbed through while empty
        if (el.type !== 'checkbox' && !el.value && !touched[name]) return;
        touched[name] = true;
        validateField(name);
      });
      var live = function () {
        if (touched[name] || el.getAttribute('aria-invalid') === 'true') validateField(name);
        if (!summary.hidden) refreshSummary();
      };
      el.addEventListener('input', live);
      el.addEventListener('change', function () {
        if (el.type === 'checkbox' || el.tagName === 'SELECT') touched[name] = true;
        live();
      });
    });

    function refreshSummary() {
      var errors = Object.keys(validators).map(function (name) {
        return { name: name, message: validators[name](form.elements[name]) };
      }).filter(function (e) { return e.message; });
      if (!errors.length) {
        summary.hidden = true;
        return errors;
      }
      summaryList.innerHTML = '';
      errors.forEach(function (e) {
        var li = document.createElement('li');
        var a = document.createElement('a');
        a.href = '#' + form.elements[e.name].id;
        a.textContent = labels[e.name] + ': ' + e.message;
        a.addEventListener('click', function (ev) {
          ev.preventDefault();
          form.elements[e.name].focus();
        });
        li.appendChild(a);
        summaryList.appendChild(li);
      });
      return errors;
    }

    // Guests stepper
    function syncStepper() {
      var n = Number(guests.value) || 0;
      stepButtons.forEach(function (b) {
        var step = Number(b.getAttribute('data-step'));
        b.disabled = step < 0 ? n <= 1 : n >= 6;
      });
    }
    stepButtons.forEach(function (b) {
      b.addEventListener('click', function () {
        var n = Math.round(Number(guests.value) || 0) + Number(b.getAttribute('data-step'));
        guests.value = String(clamp(n, 1, 6));
        guests.dispatchEvent(new Event('input', { bubbles: true }));
      });
    });

    // Live estimate
    function updateEstimate() {
      var opt = dest.options[dest.selectedIndex];
      var price = opt ? Number(opt.getAttribute('data-price')) : 0;
      var n = Number(guests.value);
      var cabin = form.elements.cabin.value;
      if (!price || !Number.isInteger(n) || n < 1 || n > 6) {
        estimate.textContent = '—';
        return;
      }
      var total = price * n * (cabin === 'window' ? 1.25 : 1);
      estimate.textContent = money.format(total);
    }

    function updateCount() {
      notesCount.textContent = notes.value.length + ' / ' + notes.maxLength;
    }

    form.addEventListener('input', function () { updateEstimate(); syncStepper(); updateCount(); });
    form.addEventListener('change', updateEstimate);

    // "Choose this flight" links preselect the destination
    $$('[data-pick]').forEach(function (link) {
      link.addEventListener('click', function () {
        dest.value = link.getAttribute('data-pick');
        touched.destination = true;
        validateField('destination');
        updateEstimate();
      });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      Object.keys(validators).forEach(function (name) {
        touched[name] = true;
        validateField(name);
      });
      var errors = refreshSummary();
      if (errors.length) {
        summary.hidden = false;
        summary.focus();
        return;
      }

      submitBtn.disabled = true;
      submitBtn.setAttribute('aria-busy', 'true');
      var originalLabel = submitBtn.innerHTML;
      submitBtn.textContent = 'Sending request…';

      window.setTimeout(function () {
        var data = new FormData(form);
        var first = String(data.get('name')).trim().split(/\s+/)[0];
        var destLabel = dest.options[dest.selectedIndex].text.split(' · ')[0];
        var n = Number(data.get('guests'));
        var ref = 'ORB-' + Math.random().toString(36).slice(2, 6).toUpperCase() + '-' + String(Date.now()).slice(-4);

        $('[data-success-message]', success).textContent =
          'Thank you, ' + first + '. A flight advisor will email ' + String(data.get('email')).trim() +
          ' within 48 hours to confirm ' + n + (n === 1 ? ' seat' : ' seats') + ' on the ' + destLabel +
          ', launching around ' + formatIso(String(data.get('date'))) + '.';
        $('[data-success-ref]', success).textContent = ref;

        form.hidden = true;
        success.hidden = false;
        success.focus();

        submitBtn.disabled = false;
        submitBtn.removeAttribute('aria-busy');
        submitBtn.innerHTML = originalLabel;
      }, 900);
    });

    $('[data-reset]', success).addEventListener('click', function () {
      form.reset();
      touched = {};
      Object.keys(validators).forEach(function (name) { showError(name, ''); });
      summary.hidden = true;
      success.hidden = true;
      form.hidden = false;
      updateEstimate();
      syncStepper();
      updateCount();
      form.elements.name.focus();
    });

    updateEstimate();
    syncStepper();
    updateCount();
  }

  /* ------------------------------------------------------------------------
     Misc
     ------------------------------------------------------------------------ */
  function initMisc() {
    var y = $('[data-year]');
    if (y) y.textContent = String(new Date().getFullYear());
  }

  /* ========================================================================
     3D SCENE
     ======================================================================== */

  function hasWebGL() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch (e) {
      return false;
    }
  }

  function useFallback() {
    root.classList.add('no-webgl');
  }

  // Shared GLSL: hash + value noise + fbm (procedural, no textures)
  var GLSL_NOISE = [
    'float hash13(vec3 p) {',
    '  p = fract(p * vec3(0.1031, 0.1030, 0.0973));',
    '  p += dot(p, p.yxz + 33.33);',
    '  return fract((p.x + p.y) * p.z);',
    '}',
    'float vnoise(vec3 x) {',
    '  vec3 i = floor(x);',
    '  vec3 f = fract(x);',
    '  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
    '  float n000 = hash13(i);',
    '  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));',
    '  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));',
    '  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));',
    '  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));',
    '  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));',
    '  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));',
    '  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));',
    '  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),',
    '             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);',
    '}',
    'float fbm(vec3 p, int octaves) {',
    '  float sum = 0.0;',
    '  float amp = 0.5;',
    '  float norm = 0.0;',
    '  for (int i = 0; i < 8; i++) {',
    '    if (i >= octaves) break;',
    '    sum += amp * vnoise(p);',
    '    norm += amp;',
    '    p = p * 2.02 + vec3(17.1, 31.7, 7.3);',
    '    amp *= 0.5;',
    '  }',
    '  return sum / norm;',
    '}',
    // Convert equirectangular UV (matching THREE.SphereGeometry) to a unit direction
    'vec3 uvToDir(vec2 uv) {',
    '  float phi = uv.x * 6.28318530718;',
    '  float theta = (1.0 - uv.y) * 3.14159265359;',
    '  return vec3(-cos(phi) * sin(theta), cos(theta), sin(phi) * sin(theta));',
    '}'
  ].join('\n');

  var BAKE_VERT = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

  // R = elevation, G = moisture, B = cloud cover, A = settlement density (city lights)
  var PLANET_BAKE_FRAG = [
    'precision highp float;',
    'varying vec2 vUv;',
    'uniform float uSeed;',
    GLSL_NOISE,
    'void main() {',
    '  vec3 p = uvToDir(vUv) + uSeed;',
    '  vec3 q = p * 1.35;',
    '  vec3 warp = vec3(fbm(q, 5), fbm(q + vec3(5.2, 1.3, 2.8), 5), fbm(q + vec3(9.1, 4.7, 7.3), 5)) - 0.5;',
    '  float h = fbm(p * 1.9 + warp * 1.6, 8);',
    '  float ridge = 1.0 - abs(vnoise(p * 7.0 + warp * 2.0) * 2.0 - 1.0);',
    '  h += (ridge * ridge - 0.35) * 0.07 * smoothstep(0.5, 0.62, h);',
    '  float moist = fbm(p * 2.6 + warp * 1.2 + vec3(13.7, 2.1, 5.5), 5);',
    '  vec3 cw = vec3(fbm(p * 3.0 + 11.0, 4), fbm(p * 3.0 + 23.0, 4), fbm(p * 3.0 + 37.0, 4)) - 0.5;',
    '  vec3 cp = p * vec3(3.2, 6.0, 3.2) + warp * 2.0 + cw * 3.2 + vec3(3.3, 8.1, 1.9);',
    '  float c = fbm(cp, 7);',
    '  float wisps = fbm(p * vec3(14.0, 26.0, 14.0) + cw * 6.0, 5);',
    '  float cloud = smoothstep(0.53, 0.72, c * 0.75 + wisps * 0.25) * (0.55 + 0.45 * wisps);',
    '  float city = pow(vnoise(p * 150.0), 3.0) * 2.2 * smoothstep(0.4, 0.8, vnoise(p * 22.0 + 3.0)) * smoothstep(0.35, 0.7, vnoise(p * 5.0 + 9.0));',
    '  gl_FragColor = vec4(h, moist, cloud, city);',
    '}'
  ].join('\n');

  // Moon: R = albedo, G = crater relief
  var MOON_BAKE_FRAG = [
    'precision highp float;',
    'varying vec2 vUv;',
    GLSL_NOISE,
    'vec3 hash33(vec3 p) {',
    '  return vec3(hash13(p), hash13(p + 19.19), hash13(p + 47.47));',
    '}',
    'float craters(vec3 p) {',
    '  vec3 i = floor(p); vec3 f = fract(p);',
    '  float relief = 0.0;',
    '  for (int x = -1; x <= 1; x++)',
    '  for (int y = -1; y <= 1; y++)',
    '  for (int z = -1; z <= 1; z++) {',
    '    vec3 g = vec3(float(x), float(y), float(z));',
    '    vec3 o = hash33(i + g);',
    '    float r = 0.18 + 0.32 * o.x;',
    '    float d = length(g + o - f) / r;',
    '    float bowl = smoothstep(1.0, 0.0, d) * -0.6;',
    '    float rim = exp(-pow((d - 1.0) * 5.0, 2.0)) * 0.35;',
    '    relief += (bowl + rim) * step(0.45, o.y);',
    '  }',
    '  return relief;',
    '}',
    'void main() {',
    '  vec3 p = uvToDir(vUv);',
    '  float maria = smoothstep(0.52, 0.6, fbm(p * 1.6 + 2.0, 5));',
    '  float base = fbm(p * 6.0, 6);',
    '  float relief = craters(p * 4.0) * 0.6 + craters(p * 11.0) * 0.3 + craters(p * 26.0) * 0.15;',
    '  float albedo = mix(0.62, 0.36, maria) * (0.8 + 0.4 * base);',
    '  gl_FragColor = vec4(albedo, relief * 0.5 + 0.5, 0.0, 1.0);',
    '}'
  ].join('\n');

  // Distant sky: faint nebulae + a dusty galactic band
  var SKY_BAKE_FRAG = [
    'precision highp float;',
    'varying vec2 vUv;',
    GLSL_NOISE,
    'void main() {',
    '  vec3 d = uvToDir(vUv);',
    '  vec3 bandN = normalize(vec3(0.35, 1.0, -0.25));',
    '  float band = exp(-pow(dot(d, bandN) * 3.2, 2.0));',
    '  float n1 = fbm(d * 2.2 + 1.0, 6);',
    '  float n2 = fbm(d * 3.6 + vec3(7.0, 3.0, 1.0), 6);',
    '  float dust = fbm(d * 9.0, 5);',
    '  vec3 col = vec3(0.010, 0.012, 0.030);',
    '  col += vec3(0.16, 0.10, 0.32) * pow(smoothstep(0.45, 0.85, n1), 2.0) * 0.55;',
    '  col += vec3(0.05, 0.22, 0.30) * pow(smoothstep(0.5, 0.9, n2), 2.0) * 0.45;',
    '  col += vec3(0.20, 0.19, 0.24) * band * (0.25 + 0.75 * smoothstep(0.4, 0.8, n2)) * 0.35;',
    '  col *= 1.0 - band * smoothstep(0.5, 0.75, dust) * 0.6;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var PLANET_VERT = [
    'varying vec2 vUv;',
    'varying vec3 vPosObj;',
    'varying vec3 vNormalW;',
    'varying vec3 vPosW;',
    'varying vec3 vEastW;',
    'void main() {',
    '  vUv = uv;',
    '  vPosObj = position;',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vPosW = wp.xyz;',
    '  vNormalW = normalize(mat3(modelMatrix) * normal);',
    '  vEastW = mat3(modelMatrix) * vec3(position.z, 0.0, -position.x);',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  var PLANET_FRAG = [
    'precision highp float;',
    'uniform sampler2D uMap;',
    'uniform vec3 uSun;',
    'uniform vec2 uTexel;',
    'uniform float uCloudOffset;',
    'varying vec2 vUv;',
    'varying vec3 vPosObj;',
    'varying vec3 vNormalW;',
    'varying vec3 vPosW;',
    'varying vec3 vEastW;',
    'const float SEA = 0.535;',
    'void main() {',
    '  vec4 d = texture2D(uMap, vUv);',
    '  float h = d.r;',
    '  vec3 n = normalize(vNormalW);',
    '  vec3 east = normalize(vEastW + vec3(1e-5));',
    '  vec3 north = normalize(cross(n, east));',
    '  float sinT = max(length(vPosObj.xz), 0.08);',
    // Height gradient in surface units → bump-mapped normal (land only)
    '  float hE = texture2D(uMap, vUv + vec2(uTexel.x, 0.0)).r - texture2D(uMap, vUv - vec2(uTexel.x, 0.0)).r;',
    '  float hN = texture2D(uMap, vUv + vec2(0.0, uTexel.y)).r - texture2D(uMap, vUv - vec2(0.0, uTexel.y)).r;',
    '  float dE = 2.0 * uTexel.x * 6.28318 * sinT;',
    '  float dN = 2.0 * uTexel.y * 3.14159;',
    '  float land = smoothstep(SEA, SEA + 0.006, h);',
    '  vec3 nb = normalize(n - 0.028 * land * ((hE / dE) * east + (hN / dN) * north));',
    '  float lat = abs(vPosObj.y);',
    '  float elev = clamp((h - SEA) / 0.22, 0.0, 1.0);',
    '  float depth = clamp((SEA - h) / 0.2, 0.0, 1.0);',
    // Ocean
    '  vec3 ocean = mix(vec3(0.035, 0.24, 0.40), vec3(0.008, 0.035, 0.12), pow(depth, 0.55));',
    '  ocean = mix(ocean, vec3(0.06, 0.42, 0.50), (1.0 - smoothstep(0.0, 0.035, SEA - h)) * 0.55);',
    // Land biomes
    '  float m = d.g;',
    '  vec3 desert = vec3(0.70, 0.55, 0.36);',
    '  vec3 grass = vec3(0.24, 0.36, 0.15);',
    '  vec3 forest = vec3(0.07, 0.20, 0.09);',
    '  vec3 rock = vec3(0.36, 0.31, 0.27);',
    '  vec3 tundra = vec3(0.42, 0.42, 0.37);',
    '  vec3 snow = vec3(0.93, 0.96, 1.0);',
    '  vec3 lc = mix(desert, mix(grass, forest, smoothstep(0.5, 0.62, m)), smoothstep(0.34, 0.45, m));',
    '  lc = mix(vec3(0.74, 0.68, 0.52), lc, smoothstep(0.0, 0.03, elev));',
    '  lc = mix(lc, rock, smoothstep(0.35, 0.65, elev));',
    '  lc = mix(lc, tundra, smoothstep(0.55, 0.72, lat));',
    '  float ice = smoothstep(0.80, 0.88, lat + (m - 0.5) * 0.18);',
    '  lc = mix(lc, snow, smoothstep(0.62, 0.85, elev));',
    '  vec3 albedo = mix(ocean, lc, land);',
    '  albedo = mix(albedo, snow, ice);',
    // Lighting
    '  vec3 L = normalize(uSun);',
    '  vec3 V = normalize(cameraPosition - vPosW);',
    '  float ndlGeo = dot(n, L);',
    '  float diff = clamp(dot(nb, L), 0.0, 1.0);',
    '  float cloudShadow = texture2D(uMap, vec2(vUv.x + uCloudOffset + 0.0025, vUv.y)).b;',
    '  vec3 col = albedo * diff * vec3(1.0, 0.97, 0.92) * 1.25 * (1.0 - cloudShadow * 0.45);',
    '  vec3 H = normalize(L + V);',
    '  float water = (1.0 - land) * (1.0 - ice);',
    '  col += vec3(1.0, 0.88, 0.72) * pow(max(dot(n, H), 0.0), 70.0) * water * smoothstep(0.0, 0.25, ndlGeo) * 0.7;',
    '  float term = smoothstep(-0.12, 0.04, ndlGeo) * (1.0 - smoothstep(0.04, 0.3, ndlGeo));',
    '  col += vec3(0.55, 0.22, 0.06) * term * 0.12;',
    // Night side city lights
    '  float night = 1.0 - smoothstep(-0.18, 0.06, ndlGeo);',
    '  float cities = smoothstep(0.08, 0.9, d.a) * land * (1.0 - ice) * (1.0 - smoothstep(0.15, 0.45, elev)) * (1.0 - smoothstep(0.5, 0.7, lat));',
    '  col += vec3(1.0, 0.7, 0.36) * cities * night * (1.0 - cloudShadow * 0.75) * 1.1;',
    // Inner atmosphere rim
    '  float fres = pow(1.0 - max(dot(n, V), 0.0), 2.6);',
    '  vec3 atm = mix(vec3(0.32, 0.62, 1.0), vec3(1.0, 0.55, 0.28), term);',
    '  col += atm * fres * smoothstep(-0.25, 0.45, ndlGeo) * 0.85;',
    '  col += albedo * 0.015;',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var CLOUD_FRAG = [
    'precision highp float;',
    'uniform sampler2D uMap;',
    'uniform vec3 uSun;',
    'uniform float uCloudOffset;',
    'varying vec2 vUv;',
    'varying vec3 vNormalW;',
    'varying vec3 vPosW;',
    'void main() {',
    '  float c = texture2D(uMap, vec2(vUv.x + uCloudOffset, vUv.y)).b;',
    '  vec3 n = normalize(vNormalW);',
    '  vec3 L = normalize(uSun);',
    '  vec3 V = normalize(cameraPosition - vPosW);',
    '  float ndl = dot(n, L);',
    '  float light = smoothstep(-0.12, 0.4, ndl);',
    '  float term = smoothstep(-0.12, 0.04, ndl) * (1.0 - smoothstep(0.04, 0.3, ndl));',
    '  vec3 col = mix(vec3(0.02, 0.025, 0.05), vec3(1.0, 0.99, 0.97), light);',
    '  col = mix(col, vec3(1.0, 0.62, 0.38), term * 0.6);',
    '  float edge = 1.0 - pow(1.0 - max(dot(n, V), 0.0), 4.0) * 0.7;',
    '  gl_FragColor = vec4(col, c * 0.92 * edge);',
    '}'
  ].join('\n');

  var ATMO_VERT = [
    'varying vec3 vPosW;',
    'void main() {',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vPosW = wp.xyz;',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  // Analytic glow: closest approach of the view ray to the planet centre
  var ATMO_FRAG = [
    'precision highp float;',
    'uniform vec3 uSun;',
    'uniform vec3 uCenter;',
    'uniform float uInner;',
    'uniform float uOuter;',
    'varying vec3 vPosW;',
    'void main() {',
    '  vec3 rd = normalize(vPosW - cameraPosition);',
    '  vec3 oc = uCenter - cameraPosition;',
    '  float t = dot(oc, rd);',
    '  vec3 closest = cameraPosition + rd * t - uCenter;',
    '  float b = length(closest);',
    '  float x = clamp((b - uInner) / (uOuter - uInner), 0.0, 1.0);',
    '  float glow = pow(1.0 - x, 3.2);',
    '  vec3 L = normalize(uSun);',
    '  float s = dot(normalize(closest), L);',
    '  float lit = smoothstep(-0.45, 0.35, s);',
    '  float dusk = smoothstep(0.35, -0.05, s) * lit;',
    // forward scattering when looking towards the sun through the limb
    '  float forward = pow(max(dot(rd, L), 0.0), 8.0);',
    '  vec3 col = mix(vec3(0.28, 0.58, 1.0), vec3(1.0, 0.56, 0.3), dusk);',
    '  vec3 outc = col * glow * (lit * 1.1 + forward * 1.6);',
    '  gl_FragColor = vec4(outc, 1.0);',
    '}'
  ].join('\n');

  var MOON_VERT = [
    'varying vec2 vUv;',
    'varying vec3 vNormalW;',
    'void main() {',
    '  vUv = uv;',
    '  vNormalW = normalize(mat3(modelMatrix) * normal);',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  var MOON_FRAG = [
    'precision highp float;',
    'uniform sampler2D uMap;',
    'uniform vec3 uSun;',
    'uniform vec2 uTexel;',
    'varying vec2 vUv;',
    'varying vec3 vNormalW;',
    'void main() {',
    '  vec4 d = texture2D(uMap, vUv);',
    '  float gx = texture2D(uMap, vUv + vec2(uTexel.x, 0.0)).g - texture2D(uMap, vUv - vec2(uTexel.x, 0.0)).g;',
    '  float gy = texture2D(uMap, vUv + vec2(0.0, uTexel.y)).g - texture2D(uMap, vUv - vec2(0.0, uTexel.y)).g;',
    '  vec3 n = normalize(vNormalW);',
    '  vec3 L = normalize(uSun);',
    '  float ndl = dot(n, L);',
    '  float shade = clamp(ndl + (gx + gy) * 1.6 * smoothstep(-0.1, 0.3, ndl), 0.0, 1.0);',
    '  vec3 col = vec3(d.r) * vec3(1.0, 0.98, 0.95) * shade * 1.35 + vec3(0.006, 0.008, 0.016);',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var STAR_VERT = [
    'attribute float aSize;',
    'attribute vec3 aColor;',
    'attribute float aPhase;',
    'uniform float uTime;',
    'uniform float uPixelRatio;',
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'void main() {',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  gl_Position = projectionMatrix * mv;',
    '  float twinkle = 0.72 + 0.28 * sin(uTime * (0.5 + aPhase * 1.8) + aPhase * 37.0);',
    '  float s = aSize * uPixelRatio * (70.0 / -mv.z);',
    '  vAlpha = clamp(s / (1.6 * uPixelRatio), 0.15, 1.0) * twinkle;',
    '  gl_PointSize = clamp(s, 1.6 * uPixelRatio, 9.0 * uPixelRatio);',
    '  vColor = aColor;',
    '}'
  ].join('\n');

  var STAR_FRAG = [
    'precision highp float;',
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'void main() {',
    '  float d = length(gl_PointCoord - 0.5);',
    '  float halo = smoothstep(0.5, 0.0, d);',
    '  float core = smoothstep(0.2, 0.0, d);',
    '  float a = (halo * halo * 0.6 + core) * vAlpha;',
    '  if (a < 0.003) discard;',
    '  gl_FragColor = vec4(vColor * a, 1.0);',
    '}'
  ].join('\n');

  var SUN_VERT = [
    'varying vec2 vUv;',
    'void main() {',
    '  vUv = uv;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  var SUN_FRAG = [
    'precision highp float;',
    'varying vec2 vUv;',
    'void main() {',
    '  vec2 p = vUv - 0.5;',
    '  float r = length(p) * 2.0;',
    '  float a = atan(p.y, p.x);',
    '  float core = smoothstep(0.08, 0.0, r);',
    '  float glow = exp(-r * 7.0) * 0.9 + exp(-r * 2.6) * 0.25;',
    '  float rays = pow(abs(cos(a * 3.0)), 40.0) * exp(-r * 3.5) * 0.35 + pow(abs(cos(a * 5.0 + 0.6)), 60.0) * exp(-r * 5.0) * 0.2;',
    '  vec3 col = vec3(1.0, 0.93, 0.82) * (core * 2.0 + glow + rays) * (1.0 - smoothstep(0.85, 1.0, r));',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  var TRAIL_VERT = [
    'attribute float aT;',
    'varying float vT;',
    'void main() {',
    '  vT = aT;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  var TRAIL_FRAG = [
    'precision highp float;',
    'uniform vec3 uColor;',
    'uniform float uOpacity;',
    'varying float vT;',
    'void main() {',
    '  gl_FragColor = vec4(uColor * pow(vT, 1.6) * uOpacity, 1.0);',
    '}'
  ].join('\n');

  var GLINT_FRAG = [
    'precision highp float;',
    'void main() {',
    '  float d = length(gl_PointCoord - 0.5);',
    '  float a = smoothstep(0.5, 0.0, d);',
    '  gl_FragColor = vec4(vec3(1.0, 0.86, 0.66) * (a * a + smoothstep(0.12, 0.0, d)), 1.0);',
    '}'
  ].join('\n');

  function initScene() {
    var canvas = document.getElementById('scene-canvas');
    var sceneEl = document.querySelector('.scene');
    if (!canvas || !hasWebGL()) { useFallback(); return; }

    import(THREE_URL).then(function (THREE) {
      try {
        buildScene(THREE, canvas, sceneEl);
      } catch (err) {
        console.warn('ORBITAL: 3D scene unavailable, using fallback.', err);
        useFallback();
      }
    }, function (err) {
      console.warn('ORBITAL: could not load Three.js, using fallback.', err);
      useFallback();
    });
  }

  function buildScene(THREE, canvas, sceneEl) {
    var renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance'
    });
    renderer.setClearColor(0x04050d, 1);

    var maxDpr = Math.min(window.devicePixelRatio || 1, 2);
    var dpr = maxDpr;
    renderer.setPixelRatio(dpr);

    var isSmall = Math.min(window.innerWidth, window.innerHeight) < 600;

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(40, 1, 0.05, 1000);
    var SUN = new THREE.Vector3(0.9, 0.32, 0.5).normalize();

    /* ---------- Procedural bakes (rendered once on the GPU) ---------- */
    var bakeScene = new THREE.Scene();
    var bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    var bakeQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    bakeScene.add(bakeQuad);
    var anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

    function bake(frag, w, h, uniforms) {
      var rt = new THREE.WebGLRenderTarget(w, h, {
        depthBuffer: false,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.ClampToEdgeWrapping
      });
      rt.texture.anisotropy = anisotropy;
      var mat = new THREE.ShaderMaterial({ vertexShader: BAKE_VERT, fragmentShader: frag, uniforms: uniforms || {} });
      bakeQuad.material = mat;
      renderer.setRenderTarget(rt);
      renderer.render(bakeScene, bakeCam);
      renderer.setRenderTarget(null);
      mat.dispose();
      return rt.texture;
    }

    var planetW = isSmall ? 1024 : 2048;
    var planetTex = bake(PLANET_BAKE_FRAG, planetW, planetW / 2, { uSeed: { value: 3.7 } });
    var moonTex = bake(MOON_BAKE_FRAG, 512, 256);
    var skyTex = bake(SKY_BAKE_FRAG, 1024, 512);
    bakeQuad.geometry.dispose();

    /* ---------- World ---------- */
    var world = new THREE.Group();
    scene.add(world);

    // Sky sphere
    var sky = new THREE.Mesh(
      new THREE.SphereGeometry(500, 48, 24),
      new THREE.ShaderMaterial({
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'precision highp float; uniform sampler2D uMap; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(uMap, vUv).rgb, 1.0); }',
        uniforms: { uMap: { value: skyTex } },
        side: THREE.BackSide,
        depthWrite: false
      })
    );
    sky.renderOrder = -10;
    scene.add(sky);

    // Planet (tilted axis)
    var planetPivot = new THREE.Group();
    planetPivot.rotation.z = 0.36;
    planetPivot.rotation.x = 0.12;
    world.add(planetPivot);

    var segs = isSmall ? 96 : 160;
    var sphereGeo = new THREE.SphereGeometry(1, segs, segs / 2);
    var sharedUniforms = {
      uMap: { value: planetTex },
      uSun: { value: SUN },
      uCloudOffset: { value: 0 }
    };
    var planet = new THREE.Mesh(sphereGeo, new THREE.ShaderMaterial({
      vertexShader: PLANET_VERT,
      fragmentShader: PLANET_FRAG,
      uniforms: {
        uMap: sharedUniforms.uMap,
        uSun: sharedUniforms.uSun,
        uCloudOffset: sharedUniforms.uCloudOffset,
        uTexel: { value: new THREE.Vector2(1 / planetW, 2 / planetW) }
      }
    }));
    planetPivot.add(planet);

    var clouds = new THREE.Mesh(sphereGeo, new THREE.ShaderMaterial({
      vertexShader: PLANET_VERT,
      fragmentShader: CLOUD_FRAG,
      uniforms: sharedUniforms,
      transparent: true,
      depthWrite: false
    }));
    clouds.scale.setScalar(1.012);
    planet.add(clouds);

    var ATMO_OUTER = 1.2;
    var atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(ATMO_OUTER, 96, 48),
      new THREE.ShaderMaterial({
        vertexShader: ATMO_VERT,
        fragmentShader: ATMO_FRAG,
        uniforms: {
          uSun: { value: SUN },
          uCenter: { value: new THREE.Vector3(0, 0, 0) },
          uInner: { value: 0.985 },
          uOuter: { value: ATMO_OUTER }
        },
        side: THREE.BackSide,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    world.add(atmosphere);

    // Moon
    var moon = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 64, 32),
      new THREE.ShaderMaterial({
        vertexShader: MOON_VERT,
        fragmentShader: MOON_FRAG,
        uniforms: { uMap: { value: moonTex }, uSun: { value: SUN }, uTexel: { value: new THREE.Vector2(1 / 512, 1 / 256) } }
      })
    );
    var MOON_BASE = new THREE.Vector3(-1.8, 1.85, 1.54);
    world.add(moon);

    // Flight path ring + capsule with a glowing trail
    var ringGroup = new THREE.Group();
    ringGroup.rotation.set(1.18, 0.0, -0.42);
    world.add(ringGroup);
    var RING_R = 1.42;
    var ringPts = [];
    for (var i = 0; i <= 256; i++) {
      var a = (i / 256) * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a) * RING_R, Math.sin(a) * RING_R, 0));
    }
    var ring = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(ringPts),
      new THREE.LineDashedMaterial({ color: 0x8fd3ff, transparent: true, opacity: 0.28, dashSize: 0.035, gapSize: 0.03, depthWrite: false })
    );
    ring.computeLineDistances();
    ringGroup.add(ring);

    var TRAIL_N = 48;
    var trailPos = new Float32Array(TRAIL_N * 3);
    var trailT = new Float32Array(TRAIL_N);
    for (var ti = 0; ti < TRAIL_N; ti++) trailT[ti] = ti / (TRAIL_N - 1);
    var trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
    trailGeo.setAttribute('aT', new THREE.BufferAttribute(trailT, 1));
    var trail = new THREE.Line(trailGeo, new THREE.ShaderMaterial({
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      uniforms: { uColor: { value: new THREE.Color(1.0, 0.8, 0.55) }, uOpacity: { value: 0.9 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    }));
    trail.frustumCulled = false;
    ringGroup.add(trail);

    var glintGeo = new THREE.BufferGeometry();
    glintGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    var glintMat = new THREE.ShaderMaterial({
      vertexShader: 'uniform float uSize; void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uSize; }',
      fragmentShader: GLINT_FRAG,
      uniforms: { uSize: { value: 14 * dpr } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    var glint = new THREE.Points(glintGeo, glintMat);
    glint.frustumCulled = false;
    ringGroup.add(glint);

    // Sun billboard
    var sun = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.ShaderMaterial({
        vertexShader: SUN_VERT,
        fragmentShader: SUN_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    sun.position.copy(SUN).multiplyScalar(120);
    sun.scale.setScalar(52);
    sun.renderOrder = -5;
    scene.add(sun);

    // Starfield with real depth: stars spread through a thick shell
    var STAR_N = isSmall ? 2600 : 5200;
    var sPos = new Float32Array(STAR_N * 3);
    var sCol = new Float32Array(STAR_N * 3);
    var sSize = new Float32Array(STAR_N);
    var sPhase = new Float32Array(STAR_N);
    var palette = [[0.7, 0.8, 1.0], [0.85, 0.9, 1.0], [1.0, 1.0, 1.0], [1.0, 0.94, 0.82], [1.0, 0.8, 0.6]];
    var v = new THREE.Vector3();
    for (var si = 0; si < STAR_N; si++) {
      v.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1);
      if (v.lengthSq() > 1 || v.lengthSq() < 0.0001) { si--; continue; }
      v.normalize().multiplyScalar(14 + Math.pow(Math.random(), 0.7) * 160);
      sPos[si * 3] = v.x; sPos[si * 3 + 1] = v.y; sPos[si * 3 + 2] = v.z;
      var c = palette[Math.floor(Math.pow(Math.random(), 1.4) * palette.length) % palette.length];
      var b = 0.55 + Math.random() * 0.45;
      sCol[si * 3] = c[0] * b; sCol[si * 3 + 1] = c[1] * b; sCol[si * 3 + 2] = c[2] * b;
      sSize[si] = 0.6 + Math.pow(Math.random(), 6) * 3.4;
      sPhase[si] = Math.random();
    }
    var starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(sCol, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(sSize, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(sPhase, 1));
    var starMat = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      uniforms: { uTime: { value: 0 }, uPixelRatio: { value: dpr } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    var stars = new THREE.Points(starGeo, starMat);
    stars.renderOrder = -8;
    scene.add(stars);

    /* ---------- Camera choreography ---------- */
    var sectionIds = ['top', 'destinations', 'experience', 'pricing', 'book'];
    var sectionEls = sectionIds.map(function (id) { return document.getElementById(id); });

    function V3(x, y, z) { return new THREE.Vector3(x, y, z); }

    // Sunrise pose: camera skims the night side looking along the limb toward the sun
    function sunrisePose(narrow) {
      var up = V3(0, 1, 0);
      var U = up.clone().sub(SUN.clone().multiplyScalar(up.dot(SUN))).normalize();
      var pos = SUN.clone().multiplyScalar(-1.65).add(U.clone().multiplyScalar(narrow ? 1.16 : 1.08));
      var target = pos.clone().add(SUN.clone().multiplyScalar(4)).add(U.clone().multiplyScalar(narrow ? 0.05 : -0.02));
      return { pos: pos, target: target };
    }

    function keyframes(aspect) {
      var narrow = aspect < 0.85;
      if (narrow) {
        return [
          { pos: V3(0.0, 0.35, 4.3), target: V3(0.15, 1.7, 0) },
          { pos: V3(-3.6, 1.6, 4.6), target: V3(0.2, 1.4, 0) },
          { pos: V3(1.9, 1.3, 2.4), target: V3(-1.4, 2.4, -1.0) },
          { pos: V3(-4.2, -0.6, -5.4), target: V3(0.0, 1.6, 0) },
          sunrisePose(true)
        ];
      }
      return [
        { pos: V3(0.0, 0.25, 4.7), target: V3(-1.25, 0.05, 0) },
        { pos: V3(-1.2, 0.9, 6.2), target: V3(-1.9, -0.75, 0) },
        { pos: V3(1.55, 0.95, 1.55), target: V3(-1.2, 1.9, -1.6) },
        { pos: V3(-3.6, -0.4, -4.2), target: V3(0.0, 0.7, 0) },
        sunrisePose(false)
      ];
    }

    var keys = keyframes(1.6);
    var anchors = [0, 1, 2, 3, 4];

    function measure() {
      var y = window.scrollY;
      anchors = sectionEls.map(function (el) {
        var r = el.getBoundingClientRect();
        return r.top + y + Math.min(r.height, window.innerHeight * 1.2) * 0.42;
      });
      anchors[0] = window.innerHeight * 0.5;
    }

    // Spherical interpolation of camera position around the planet so paths never cut through it
    var tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
    function slerpPos(a, b, t, out) {
      var ra = a.length(), rb = b.length();
      tmpA.copy(a).normalize();
      tmpB.copy(b).normalize();
      var dot = clamp(tmpA.dot(tmpB), -1, 1);
      var omega = Math.acos(dot);
      if (omega < 1e-4) { out.copy(a).lerp(b, t); return out; }
      var so = Math.sin(omega);
      var wa = Math.sin((1 - t) * omega) / so;
      var wb = Math.sin(t * omega) / so;
      out.copy(tmpA).multiplyScalar(wa).addScaledVector(tmpB, wb).normalize();
      // keep a safe distance while swinging around
      var r = ra + (rb - ra) * t + Math.sin(Math.PI * t) * 0.6;
      return out.multiplyScalar(r);
    }

    var goalPos = new THREE.Vector3(), goalTarget = new THREE.Vector3();
    function poseForScroll(outPos, outTarget, discrete) {
      var y = window.scrollY + window.innerHeight * 0.5;
      var last = anchors.length - 1;
      if (y <= anchors[0]) { outPos.copy(keys[0].pos); outTarget.copy(keys[0].target); return 0; }
      if (y >= anchors[last]) { outPos.copy(keys[last].pos); outTarget.copy(keys[last].target); return last; }
      for (var k = 0; k < last; k++) {
        if (y < anchors[k + 1]) {
          var t = (y - anchors[k]) / (anchors[k + 1] - anchors[k]);
          if (discrete) t = t < 0.5 ? 0 : 1;
          var e = smoothstep(0.08, 0.92, t);
          slerpPos(keys[k].pos, keys[k + 1].pos, e, outPos);
          outTarget.copy(keys[k].target).lerp(keys[k + 1].target, e);
          return k + e;
        }
      }
      return 0;
    }

    var camPos = new THREE.Vector3(), camTarget = new THREE.Vector3();

    /* ---------- Input ---------- */
    var mouse = { x: 0, y: 0, sx: 0, sy: 0 };
    window.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse') return;
      mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
      mouse.y = (e.clientY / window.innerHeight) * 2 - 1;
    }, { passive: true });
    document.addEventListener('mouseleave', function () { mouse.x = 0; mouse.y = 0; });

    /* ---------- Resize ---------- */
    function resize() {
      var w = canvas.clientWidth || window.innerWidth;
      var h = canvas.clientHeight || window.innerHeight;
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.fov = camera.aspect < 0.85 ? 50 : 40;
      camera.updateProjectionMatrix();
      keys = keyframes(camera.aspect);
      starMat.uniforms.uPixelRatio.value = dpr;
      glintMat.uniforms.uSize.value = 14 * dpr;
      measure();
      requestRender();
    }
    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(resize, 120);
    });
    // Layout can shift after first paint (fonts, reveal transforms don't affect layout, but images/fonts might)
    window.addEventListener('load', measure);

    /* ---------- Animation ---------- */
    var reduced = reducedMotionQuery.matches;
    var time = 0;
    var planetSpin = 2.2;
    var moonAngle = 2.35;
    var capsuleAngle = 0;
    var cloudOffset = 0;
    var running = false;
    var needsRender = true;
    var lastNow = 0;
    var frameTimes = [];
    var tmpUp = new THREE.Vector3(0, 1, 0);
    var right = new THREE.Vector3(), camUp = new THREE.Vector3(), viewDir = new THREE.Vector3();

    function updateCapsule() {
      for (var j = 0; j < TRAIL_N; j++) {
        var ang = capsuleAngle - (TRAIL_N - 1 - j) * 0.022;
        trailPos[j * 3] = Math.cos(ang) * RING_R;
        trailPos[j * 3 + 1] = Math.sin(ang) * RING_R;
        trailPos[j * 3 + 2] = 0;
      }
      trailGeo.attributes.position.needsUpdate = true;
      var gp = glintGeo.attributes.position;
      gp.setXYZ(0, Math.cos(capsuleAngle) * RING_R, Math.sin(capsuleAngle) * RING_R, 0);
      gp.needsUpdate = true;
    }

    function applyWorld() {
      planet.rotation.y = planetSpin;
      sharedUniforms.uCloudOffset.value = cloudOffset;
      moon.position.set(MOON_BASE.x + Math.cos(moonAngle) * 0.12, MOON_BASE.y + Math.sin(moonAngle * 1.3) * 0.06, MOON_BASE.z + Math.sin(moonAngle) * 0.12);
      moon.rotation.y = moonAngle * 0.5;
      starMat.uniforms.uTime.value = time;
      updateCapsule();
    }

    function placeCamera(pos, target, parallaxX, parallaxY) {
      camera.position.copy(pos);
      if (parallaxX || parallaxY) {
        viewDir.copy(target).sub(pos).normalize();
        right.crossVectors(viewDir, tmpUp).normalize();
        camUp.crossVectors(right, viewDir).normalize();
        camera.position.addScaledVector(right, parallaxX).addScaledVector(camUp, parallaxY);
      }
      camera.lookAt(target);
      sun.quaternion.copy(camera.quaternion);
    }

    function render() {
      renderer.render(scene, camera);
      if (!sceneEl.classList.contains('is-ready')) sceneEl.classList.add('is-ready');
    }

    function frame(now) {
      if (!running) return;
      var dt = lastNow ? Math.min((now - lastNow) / 1000, 0.1) : 0.016;
      lastNow = now;

      time += dt;
      planetSpin += dt * 0.03;
      cloudOffset += dt * 0.0016;
      moonAngle += dt * 0.05;
      capsuleAngle += dt * 0.32;
      applyWorld();

      poseForScroll(goalPos, goalTarget, false);
      var k = 1 - Math.exp(-dt * 3.2);
      camPos.lerp(goalPos, k);
      camTarget.lerp(goalTarget, k);

      var pk = 1 - Math.exp(-dt * 2.5);
      var parallaxOn = finePointerQuery.matches;
      mouse.sx += ((parallaxOn ? mouse.x : 0) - mouse.sx) * pk;
      mouse.sy += ((parallaxOn ? mouse.y : 0) - mouse.sy) * pk;
      var pScale = camPos.length() * 0.045;
      placeCamera(camPos, camTarget, mouse.sx * pScale, -mouse.sy * pScale * 0.7);

      render();
      adaptQuality(dt);
      window.requestAnimationFrame(frame);
    }

    // Lower the pixel ratio if the device struggles to hold ~50fps
    var qualityCooldown = 0;
    function adaptQuality(dt) {
      frameTimes.push(dt);
      if (frameTimes.length < 90) return;
      var avg = frameTimes.reduce(function (s, x) { return s + x; }, 0) / frameTimes.length;
      frameTimes.length = 0;
      if (qualityCooldown > 0) { qualityCooldown--; return; }
      if (avg > 1 / 48 && dpr > 1) {
        dpr = Math.max(1, dpr - 0.25);
        resize();
        qualityCooldown = 2;
      }
    }

    // Reduced motion: no continuous animation; camera jumps between section poses on scroll
    function requestRender() {
      if (running) return;
      needsRender = true;
      window.requestAnimationFrame(staticFrame);
    }
    function staticFrame() {
      if (running || !needsRender) return;
      needsRender = false;
      applyWorld();
      poseForScroll(camPos, camTarget, true);
      placeCamera(camPos, camTarget, 0, 0);
      render();
    }

    function start() {
      if (running) return;
      running = true;
      lastNow = 0;
      window.requestAnimationFrame(frame);
    }
    function stop() {
      running = false;
      requestRender();
    }

    window.addEventListener('scroll', function () { if (!running) requestRender(); }, { passive: true });

    function setMotion(isReduced) {
      reduced = isReduced;
      if (reduced) stop(); else start();
    }
    reducedMotionQuery.addEventListener('change', function (e) { setMotion(e.matches); });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { running = false; }
      else if (!reduced) { start(); }
    });

    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      running = false;
      useFallback();
    });

    // Initial state
    resize();
    poseForScroll(camPos, camTarget, reduced);
    applyWorld();
    placeCamera(camPos, camTarget, 0, 0);
    render();
    if (!reduced) start();
  }

  /* ------------------------------------------------------------------------
     Boot
     ------------------------------------------------------------------------ */
  function boot() {
    initNavigation();
    initReveal();
    initPricing();
    initBookingForm();
    initMisc();
    initScene();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
