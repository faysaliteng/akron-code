/* ORBITAL — main.js
 * 1. UI: navigation, reveal-on-scroll, tier preselect
 * 2. Booking form validation (no network)
 * 3. Three.js scene: procedural planet, atmosphere, moon, starfield, scroll camera
 *
 * Three.js is loaded with a dynamic import (resolved by the page's import map)
 * so that the navigation and the form keep working if the CDN or WebGL fails.
 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ------------------------------------------------------------------ */
/* Reduced motion                                                      */
/* ------------------------------------------------------------------ */

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reducedMotion = motionQuery.matches;
const motionListeners = [];

function applyMotionPreference() {
  reducedMotion = motionQuery.matches;
  document.body.classList.toggle('reduced-motion', reducedMotion);
  motionListeners.forEach((fn) => fn(reducedMotion));
}
applyMotionPreference();
if (motionQuery.addEventListener) motionQuery.addEventListener('change', applyMotionPreference);
else if (motionQuery.addListener) motionQuery.addListener(applyMotionPreference);

/* ------------------------------------------------------------------ */
/* Navigation                                                          */
/* ------------------------------------------------------------------ */

function initNav() {
  const toggle = $('.nav-toggle');
  const menu = $('#nav-menu');
  if (!toggle || !menu) return;

  const setOpen = (open) => {
    document.body.classList.toggle('nav-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  };
  const isOpen = () => document.body.classList.contains('nav-open');
  setOpen(false);

  toggle.addEventListener('click', () => setOpen(!isOpen()));
  menu.addEventListener('click', (event) => {
    if (event.target.closest('a')) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) {
      setOpen(false);
      toggle.focus();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Reveal on scroll                                                    */
/* ------------------------------------------------------------------ */

function initReveal() {
  const items = $$('.reveal');
  if (!items.length) return;
  if (!('IntersectionObserver' in window)) {
    items.forEach((el) => el.classList.add('is-visible'));
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-visible');
        observer.unobserve(entry.target);
      });
    },
    { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }
  );
  items.forEach((el) => observer.observe(el));
}

/* ------------------------------------------------------------------ */
/* Booking form                                                        */
/* ------------------------------------------------------------------ */

const MIN_LEAD_DAYS = 30;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9\s().-]{7,20}$/;

function isoDate(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function earliestDate() {
  const d = new Date();
  d.setDate(d.getDate() + MIN_LEAD_DAYS);
  return isoDate(d);
}

function longDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function bookingReference() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let code = '';
  bytes.forEach((b) => {
    code += alphabet[b % alphabet.length];
  });
  return `ORB-${code}`;
}

const validators = {
  name(el) {
    const v = el.value.trim();
    if (!v) return 'Enter your full name.';
    if (v.length < 2) return 'Your name needs at least 2 characters.';
    return '';
  },
  email(el) {
    const v = el.value.trim();
    if (!v) return 'Enter your email address.';
    if (!EMAIL_RE.test(v)) return 'Enter a valid email, like ada@example.com.';
    return '';
  },
  phone(el) {
    const v = el.value.trim();
    if (!v) return '';
    const digits = v.replace(/\D/g, '').length;
    if (!PHONE_RE.test(v) || digits < 7 || digits > 15) {
      return 'Enter a valid phone number, like +1 555 010 2030, or leave it empty.';
    }
    return '';
  },
  tier(el) {
    return el.value ? '' : 'Choose a flight tier.';
  },
  date(el) {
    const v = el.value;
    if (!v) return 'Choose a launch date.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'Enter the date as YYYY-MM-DD.';
    const [y, m, d] = v.split('-').map(Number);
    const parsed = new Date(y, m - 1, d);
    if (parsed.getMonth() !== m - 1 || parsed.getDate() !== d) return 'That date does not exist.';
    const min = earliestDate();
    if (v < min) {
      return `Launches need ${MIN_LEAD_DAYS} days of preparation. Pick ${longDate(min)} or later.`;
    }
    return '';
  },
  passengers(el) {
    const v = el.value.trim();
    if (!v) return 'Enter the number of passengers.';
    if (!/^\d+$/.test(v)) return 'Passengers must be a whole number.';
    const n = Number(v);
    if (n < 1 || n > 4) return 'A booking holds 1 to 4 passengers.';
    return '';
  },
  consent(el) {
    return el.checked ? '' : 'Please accept the terms to continue.';
  },
};

const FIELD_IDS = Object.keys(validators);

function initForm() {
  const form = $('#booking-form');
  const tierSelect = $('#tier');

  // Price cards preselect the tier even if the form markup is still loading in.
  $$('a[data-tier]').forEach((link) => {
    link.addEventListener('click', () => {
      if (!tierSelect) return;
      const wanted = String(link.dataset.tier || '').toLowerCase();
      const option = Array.from(tierSelect.options).find(
        (o) => o.value.toLowerCase() === wanted || o.text.trim().toLowerCase() === wanted
      );
      if (!option) return;
      tierSelect.value = option.value;
      tierSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });

  if (!form) return;
  form.noValidate = true;

  const status = $('#form-status');
  if (status && !status.hasAttribute('role') && !status.hasAttribute('aria-live')) {
    status.setAttribute('role', 'status');
  }

  const fields = FIELD_IDS.map((id) => {
    const el = form.querySelector(`#${id}`) || document.getElementById(id);
    if (!el) return null;
    const error = document.getElementById(`${id}-error`);
    if (error) {
      const described = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      if (!described.includes(error.id)) {
        described.push(error.id);
        el.setAttribute('aria-describedby', described.join(' '));
      }
    }
    return { id, el, error, wrapper: el.closest('.field'), touched: false };
  }).filter(Boolean);

  const dateField = fields.find((f) => f.id === 'date');
  const setDateMin = () => {
    if (dateField) dateField.el.min = earliestDate();
  };
  setDateMin();

  const setStatus = (message, kind) => {
    if (!status) return;
    status.classList.remove('success', 'error');
    if (kind) status.classList.add(kind);
    status.textContent = message;
  };

  const clearField = (field) => {
    field.touched = false;
    field.el.removeAttribute('aria-invalid');
    if (field.wrapper) field.wrapper.classList.remove('invalid', 'valid');
    if (field.error) field.error.textContent = '';
  };

  const validateField = (field) => {
    const message = validators[field.id](field.el);
    const empty = field.el.type === 'checkbox' ? !field.el.checked : !field.el.value.trim();
    field.touched = true;
    field.el.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (field.wrapper) {
      field.wrapper.classList.toggle('invalid', Boolean(message));
      // An empty optional field is neither valid nor invalid.
      field.wrapper.classList.toggle('valid', !message && !empty);
    }
    if (field.error) field.error.textContent = message;
    return !message;
  };

  fields.forEach((field) => {
    field.el.addEventListener('blur', () => validateField(field));
    const live = () => {
      if (field.touched) validateField(field);
    };
    field.el.addEventListener('input', live);
    field.el.addEventListener('change', () => {
      // Selects, dates and checkboxes commit on change, so validate right away.
      if (field.el.tagName === 'SELECT' || field.el.type === 'checkbox' || field.el.type === 'date') {
        validateField(field);
      } else {
        live();
      }
    });
  });

  form.addEventListener('reset', () => {
    // Runs before the browser clears the values; tidy up afterwards.
    window.setTimeout(() => {
      fields.forEach(clearField);
      setDateMin();
    }, 0);
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    setDateMin();
    const invalid = fields.filter((field) => !validateField(field));

    if (invalid.length) {
      setStatus(
        invalid.length === 1
          ? 'One field needs your attention before we can reserve your seat.'
          : `${invalid.length} fields need your attention before we can reserve your seat.`,
        'error'
      );
      invalid[0].el.focus();
      return;
    }

    const value = (id) => {
      const field = fields.find((f) => f.id === id);
      return field ? field.el.value.trim() : '';
    };
    const firstName = value('name').split(/\s+/)[0];
    const tierText = tierSelect && tierSelect.selectedOptions[0] ? tierSelect.selectedOptions[0].text.split(/\s[—–-]\s/)[0].trim() : '';
    const seats = Number(value('passengers')) || 1;
    const reference = bookingReference();
    const when = value('date') ? longDate(value('date')) : '';

    form.reset();
    setStatus(
      `Seat request received, ${firstName}. Your booking reference is ${reference}` +
        `${tierText ? ` for ${tierText}` : ''}${when ? ` on ${when}` : ''}` +
        ` (${seats} ${seats === 1 ? 'passenger' : 'passengers'}). ` +
        'This is a demonstration, so nothing was sent or charged.',
      'success'
    );
  });
}

/* ------------------------------------------------------------------ */
/* Shaders                                                             */
/* ------------------------------------------------------------------ */

// 3D simplex noise (Ian McEwan / Ashima Arts, MIT licence) plus fbm.
const NOISE_GLSL = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
      i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

float fbm5(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 5; i++) {
    sum += amp * snoise(p);
    p = p * 2.03 + vec3(17.1, 3.7, 9.2);
    amp *= 0.5;
  }
  return sum;
}

float fbm3(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * snoise(p);
    p = p * 2.11 + vec3(5.3, 21.7, 13.1);
    amp *= 0.5;
  }
  return sum;
}
`;

const BODY_VERTEX = /* glsl */ `
varying vec3 vObjPos;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vObjPos = position;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const PLANET_FRAGMENT = /* glsl */ `
precision highp float;

uniform float uTime;
uniform vec3 uLightDir;

varying vec3 vObjPos;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

${NOISE_GLSL}

void main() {
  vec3 p = normalize(vObjPos);
  vec3 N = normalize(vWorldNormal);
  vec3 L = normalize(uLightDir);
  vec3 V = normalize(cameraPosition - vWorldPos);

  // --- Terrain -----------------------------------------------------
  vec3 warp = vec3(snoise(p * 1.3 + 4.0), snoise(p * 1.3 + 19.0), snoise(p * 1.3 + 31.0));
  float h = fbm5(p * 1.55 + warp * 0.22 + 11.0);
  float detail = snoise(p * 14.0 + 40.0);
  float lat = abs(p.y);

  float sea = 0.015;
  float land = smoothstep(sea, sea + 0.025, h);

  vec3 oceanDeep = vec3(0.012, 0.045, 0.16);
  vec3 oceanShallow = vec3(0.03, 0.30, 0.46);
  vec3 ocean = mix(oceanDeep, oceanShallow, smoothstep(-0.32, sea, h));

  float elev = clamp((h - sea) / 0.5, 0.0, 1.0);
  float arid = smoothstep(0.05, 0.6, elev + detail * 0.07 - lat * 0.25 + 0.12);
  vec3 lowland = vec3(0.07, 0.27, 0.15);
  vec3 dryland = vec3(0.50, 0.38, 0.21);
  vec3 rock = vec3(0.36, 0.30, 0.28);
  vec3 ground = mix(lowland, dryland, arid);
  ground = mix(ground, rock, smoothstep(0.5, 0.82, elev + detail * 0.05));
  ground = mix(ground, vec3(0.90, 0.93, 0.96), smoothstep(0.84, 0.97, elev + detail * 0.04));
  ground *= 0.86 + 0.14 * detail;

  vec3 surface = mix(ocean, ground, land);

  // --- Ice caps by latitude ------------------------------------------
  float ice = smoothstep(0.74, 0.83, lat + h * 0.16 + detail * 0.02);
  surface = mix(surface, vec3(0.86, 0.92, 0.98), ice);

  // --- Clouds ------------------------------------------------------
  vec3 cp = p * 2.5 + vec3(uTime * 0.012, 0.0, uTime * 0.007);
  float c = fbm3(cp + warp * 0.5) + 0.25 * snoise(cp * 4.5);
  float cloud = smoothstep(0.12, 0.62, c) * 0.88;

  // --- Lighting ----------------------------------------------------
  float ndl = dot(N, L);
  float day = smoothstep(-0.12, 0.28, ndl);
  float diffuse = max(ndl, 0.0);

  vec3 H = normalize(L + V);
  float ndh = max(dot(N, H), 0.0);
  float water = (1.0 - land) * (1.0 - ice);
  float spec = (pow(ndh, 90.0) * 0.9 + pow(ndh, 14.0) * 0.10) * water * (1.0 - cloud) * day;

  vec3 lit = mix(surface, vec3(1.0), cloud);
  vec3 color = lit * (0.025 + diffuse * 1.08);
  color += vec3(1.0, 0.93, 0.80) * spec;

  // Warm scattering along the terminator.
  float twilight = smoothstep(-0.2, 0.05, ndl) * (1.0 - smoothstep(0.05, 0.4, ndl));
  color += vec3(0.85, 0.34, 0.14) * twilight * 0.11 * (0.4 + cloud);

  // Settlements on the night side.
  float cities = smoothstep(0.35, 0.8, snoise(p * 34.0)) * smoothstep(0.1, 0.5, snoise(p * 7.0 + 3.0) + 0.25);
  color += vec3(1.0, 0.70, 0.36) * cities * land * (1.0 - ice) * (1.0 - cloud) * (1.0 - day) * 0.75;

  // Atmospheric haze toward the limb.
  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  color += vec3(0.24, 0.55, 1.0) * rim * (0.05 + 0.85 * day);

  gl_FragColor = vec4(color, 1.0);
}
`;

const ATMOSPHERE_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec3 uLightDir;
uniform float uInner;

varying vec3 vObjPos;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

void main() {
  vec3 N = normalize(vWorldNormal);
  vec3 V = normalize(cameraPosition - vWorldPos);
  vec3 L = normalize(uLightDir);

  // Back faces: 0 at the outer silhouette, rising toward the planet's limb.
  float facing = clamp(-dot(N, V) / uInner, 0.0, 1.0);
  float glow = pow(facing, 2.6);

  // Light the halo on the sunward side only.
  vec3 limb = normalize(N - V * dot(N, V) + vec3(1e-5));
  float sun = smoothstep(-0.55, 0.65, dot(limb, L));

  vec3 tint = mix(vec3(0.16, 0.42, 1.0), vec3(0.50, 0.82, 1.0), glow);
  float alpha = glow * (0.07 + 0.93 * sun);
  gl_FragColor = vec4(tint * alpha * 1.25, alpha);
}
`;

const MOON_FRAGMENT = /* glsl */ `
precision highp float;

uniform vec3 uLightDir;

varying vec3 vObjPos;
varying vec3 vWorldNormal;
varying vec3 vWorldPos;

${NOISE_GLSL}

void main() {
  vec3 p = normalize(vObjPos);
  float n = fbm3(p * 3.2 + 7.0);
  float craters = smoothstep(0.25, 0.6, snoise(p * 9.0 + 2.0));
  vec3 base = mix(vec3(0.34, 0.33, 0.36), vec3(0.66, 0.64, 0.62), n * 0.5 + 0.5);
  base *= 1.0 - craters * 0.28;
  float ndl = dot(normalize(vWorldNormal), normalize(uLightDir));
  float light = smoothstep(-0.05, 0.35, ndl) * max(ndl, 0.0);
  gl_FragColor = vec4(base * (0.02 + light * 1.15), 1.0);
}
`;

const STAR_VERTEX = /* glsl */ `
attribute float aSize;
attribute float aPhase;
attribute vec3 aColor;

uniform float uTime;
uniform float uScale;
uniform float uTwinkle;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  float wave = sin(uTime * (0.6 + fract(aPhase * 3.17) * 1.7) + aPhase * 6.2832);
  float twinkle = 1.0 + uTwinkle * 0.42 * wave;
  float size = aSize * uScale / max(-mv.z, 0.001);
  // Sub-pixel stars keep a 1px footprint and fade instead of flickering.
  vAlpha = clamp(size, 0.25, 1.0) * twinkle;
  vColor = aColor;
  gl_PointSize = max(size * (0.85 + 0.15 * twinkle), 1.0);
  gl_Position = projectionMatrix * mv;
}
`;

const STAR_FRAGMENT = /* glsl */ `
precision mediump float;

varying vec3 vColor;
varying float vAlpha;

void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  a *= a;
  gl_FragColor = vec4(vColor * a * vAlpha, a * vAlpha);
}
`;

/* ------------------------------------------------------------------ */
/* Scene                                                               */
/* ------------------------------------------------------------------ */

// Camera keyframes, one per .section[data-scene]. The planet is a unit sphere at the origin.
const KEYFRAMES = [
  { pos: [0.1, 0.25, 3.3], look: [-0.75, 0.12, 0.0] }, // hero: close-up
  { pos: [3.7, 1.5, 4.3], look: [0.85, -0.05, 0.0] }, // destinations: pull back and orbit
  { pos: [-4.7, 0.35, 1.7], look: [0.0, 0.0, -0.75] }, // experience: side view, crescent
  { pos: [0.4, 2.7, 8.6], look: [0.0, 0.35, 0.0] }, // pricing: wide shot
  { pos: [1.35, -0.45, 2.35], look: [-0.55, 0.1, 0.0] }, // book: dramatic approach
];

function showFallback(canvas) {
  const fallback = $('.no-webgl');
  if (fallback) fallback.hidden = false;
  if (canvas) canvas.style.display = 'none';
}

function webglAvailable() {
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch (err) {
    return false;
  }
}

async function initScene() {
  const canvas = $('#bg-canvas');
  if (!canvas) return;
  if (!webglAvailable()) {
    showFallback(canvas);
    return;
  }

  let THREE;
  let renderer;
  try {
    THREE = await import('three');
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
  } catch (err) {
    showFallback(canvas);
    return;
  }

  const smallScreen = () => Math.min(window.innerWidth, window.innerHeight) < 600 || window.innerWidth < 768;
  const pixelRatio = () => Math.min(window.devicePixelRatio || 1, smallScreen() ? 1.5 : 2);

  renderer.setClearColor(0x02030a, 1);

  const scene = new THREE.Scene();
  const FOV = 45;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 600);

  const lightDir = new THREE.Vector3(0.82, 0.36, 0.62).normalize();

  /* --- Planet ------------------------------------------------------ */
  const system = new THREE.Group();
  system.rotation.z = 0.36; // axial tilt
  scene.add(system);

  const planetMaterial = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uLightDir: { value: lightDir } },
    vertexShader: BODY_VERTEX,
    fragmentShader: PLANET_FRAGMENT,
  });
  const planet = new THREE.Mesh(new THREE.SphereGeometry(1, 128, 96), planetMaterial);
  planet.rotation.y = 0.6;
  system.add(planet);

  /* --- Atmosphere -------------------------------------------------- */
  const ATMOSPHERE_RADIUS = 1.2;
  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(ATMOSPHERE_RADIUS, 96, 64),
    new THREE.ShaderMaterial({
      uniforms: {
        uLightDir: { value: lightDir },
        uInner: { value: Math.sqrt(1 - 1 / (ATMOSPHERE_RADIUS * ATMOSPHERE_RADIUS)) },
      },
      vertexShader: BODY_VERTEX,
      fragmentShader: ATMOSPHERE_FRAGMENT,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    })
  );
  scene.add(atmosphere);

  /* --- Moon -------------------------------------------------------- */
  const moonPivot = new THREE.Group();
  moonPivot.rotation.x = 0.22;
  moonPivot.rotation.y = 2.2;
  scene.add(moonPivot);
  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(0.11, 40, 28),
    new THREE.ShaderMaterial({
      uniforms: { uLightDir: { value: lightDir } },
      vertexShader: BODY_VERTEX,
      fragmentShader: MOON_FRAGMENT,
    })
  );
  moon.position.set(2.5, 0, 0);
  moonPivot.add(moon);

  /* --- Starfield --------------------------------------------------- */
  const starLayers = [
    { share: 0.42, near: 28, far: 60 },
    { share: 0.34, near: 60, far: 120 },
    { share: 0.24, near: 120, far: 240 },
  ];
  const starTotal = smallScreen() ? 3200 : 5200;
  const starPositions = new Float32Array(starTotal * 3);
  const starSizes = new Float32Array(starTotal);
  const starPhases = new Float32Array(starTotal);
  const starColors = new Float32Array(starTotal * 3);
  const palette = [
    [1.0, 1.0, 1.0],
    [0.78, 0.86, 1.0],
    [0.66, 0.78, 1.0],
    [1.0, 0.92, 0.80],
    [1.0, 0.80, 0.66],
  ];
  let starIndex = 0;
  starLayers.forEach((layer, layerIndex) => {
    const count =
      layerIndex === starLayers.length - 1 ? starTotal - starIndex : Math.floor(starTotal * layer.share);
    for (let n = 0; n < count; n++, starIndex++) {
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const s = Math.sqrt(1 - u * u);
      const radius = layer.near + Math.random() * (layer.far - layer.near);
      starPositions[starIndex * 3] = s * Math.cos(theta) * radius;
      starPositions[starIndex * 3 + 1] = u * radius;
      starPositions[starIndex * 3 + 2] = s * Math.sin(theta) * radius;
      // Mostly faint stars with a few bright ones.
      starSizes[starIndex] = 0.045 + Math.pow(Math.random(), 5) * 0.34 + Math.random() * 0.05;
      starPhases[starIndex] = Math.random();
      const tint = palette[Math.random() < 0.5 ? 0 : Math.floor(Math.random() * palette.length)];
      const brightness = 0.6 + Math.random() * 0.4;
      starColors[starIndex * 3] = tint[0] * brightness;
      starColors[starIndex * 3 + 1] = tint[1] * brightness;
      starColors[starIndex * 3 + 2] = tint[2] * brightness;
    }
  });
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  starGeometry.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
  starGeometry.setAttribute('aPhase', new THREE.BufferAttribute(starPhases, 1));
  starGeometry.setAttribute('aColor', new THREE.BufferAttribute(starColors, 3));
  const starMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 1 },
      uTwinkle: { value: reducedMotion ? 0 : 1 },
    },
    vertexShader: STAR_VERTEX,
    fragmentShader: STAR_FRAGMENT,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const stars = new THREE.Points(starGeometry, starMaterial);
  stars.frustumCulled = false;
  scene.add(stars);

  /* --- Scroll storytelling ----------------------------------------- */
  const sections = $$('.section[data-scene]')
    .map((el) => ({ el, scene: Number(el.dataset.scene) }))
    .filter((s) => Number.isFinite(s.scene))
    .sort((a, b) => a.scene - b.scene);
  let stops = []; // { y: document offset of the section centre, scene }

  const measureSections = () => {
    const scrollY = window.scrollY || window.pageYOffset || 0;
    stops = sections.map((s) => {
      const rect = s.el.getBoundingClientRect();
      return { y: rect.top + scrollY + rect.height / 2, scene: s.scene };
    });
  };

  const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const maxScene = KEYFRAMES.length - 1;

  // Scene progress (0..4, fractional) for the current scroll position.
  const scrollProgress = () => {
    if (!stops.length) return 0;
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const doc = document.documentElement;
    const maxScroll = Math.max(doc.scrollHeight - window.innerHeight, 0);
    // Guarantee the first and last keyframes are reached at the page ends,
    // whatever the height of the first and last sections.
    if (scrollY <= 1) return Math.min(stops[0].scene, maxScene);
    if (maxScroll > 0 && scrollY >= maxScroll - 1) return Math.min(stops[stops.length - 1].scene, maxScene);
    const y = scrollY + window.innerHeight / 2;
    if (y <= stops[0].y) return Math.min(stops[0].scene, maxScene);
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      if (y < b.y) {
        const t = (y - a.y) / Math.max(b.y - a.y, 1);
        return Math.min(a.scene + (b.scene - a.scene) * t, maxScene);
      }
    }
    return Math.min(stops[stops.length - 1].scene, maxScene);
  };

  const keyPos = KEYFRAMES.map((k) => new THREE.Vector3(...k.pos));
  const keyLook = KEYFRAMES.map((k) => new THREE.Vector3(...k.look));
  const basePos = new THREE.Vector3();
  const baseLook = new THREE.Vector3();
  const right = new THREE.Vector3();
  const up = new THREE.Vector3();

  let progress = 0;
  let fit = 1; // pulls the camera back on narrow viewports
  let offsetScale = 1; // centres the planet on narrow viewports

  const placeCamera = (p, px, py) => {
    const clamped = Math.min(Math.max(p, 0), maxScene);
    const i = Math.min(Math.floor(clamped), maxScene - 1);
    const t = smoother(clamped - i);
    basePos.lerpVectors(keyPos[i], keyPos[i + 1], t).multiplyScalar(fit);
    baseLook.lerpVectors(keyLook[i], keyLook[i + 1], t);
    baseLook.x *= offsetScale;
    baseLook.z *= offsetScale;

    camera.position.copy(basePos);
    camera.lookAt(baseLook);
    if (px !== 0 || py !== 0) {
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      up.setFromMatrixColumn(camera.matrixWorld, 1);
      const reach = 0.06 * basePos.length();
      camera.position.addScaledVector(right, px * reach).addScaledVector(up, py * reach * 0.7);
      camera.lookAt(baseLook);
    }
  };

  /* --- Pointer parallax -------------------------------------------- */
  const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
      pointer.y = -((event.clientY / window.innerHeight) * 2 - 1);
    },
    { passive: true }
  );
  document.documentElement.addEventListener('pointerleave', () => {
    pointer.x = 0;
    pointer.y = 0;
  });

  /* --- Resize ------------------------------------------------------ */
  let resizeQueued = false;
  let dirty = true;

  const resize = () => {
    resizeQueued = false;
    const width = Math.max(window.innerWidth, 1);
    const height = Math.max(window.innerHeight, 1);
    const ratio = pixelRatio();
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    fit = 1 + Math.max(0, 1 - camera.aspect) * 0.55;
    offsetScale = Math.min(Math.max((camera.aspect - 0.7) / 0.7, 0), 1);
    starMaterial.uniforms.uScale.value = (height * ratio) / (2 * Math.tan((FOV * Math.PI) / 360));
    measureSections();
    dirty = true;
  };
  const queueResize = () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(resize);
  };
  window.addEventListener('resize', queueResize, { passive: true });
  window.addEventListener('orientationchange', queueResize, { passive: true });
  window.addEventListener('load', queueResize);
  if ('ResizeObserver' in window) {
    // Section offsets shift when fonts load or content reflows.
    let lastHeight = 0;
    new ResizeObserver(() => {
      const h = document.documentElement.scrollHeight;
      if (h === lastHeight) return;
      lastHeight = h;
      measureSections();
      dirty = true;
    }).observe(document.body);
  }
  window.addEventListener(
    'scroll',
    () => {
      dirty = true;
    },
    { passive: true }
  );

  /* --- Render loop ------------------------------------------------- */
  let frame = 0;
  let last = 0;
  let time = 0;
  let contextLost = false;

  const render = (now) => {
    frame = requestAnimationFrame(render);
    if (contextLost) return;
    const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;

    const target = scrollProgress();
    if (reducedMotion) {
      if (!dirty && target === progress) return; // static scene: draw only on change
      progress = target;
      pointer.sx = 0;
      pointer.sy = 0;
    } else {
      time += dt;
      const damp = 1 - Math.exp(-dt * 3.2);
      progress += (target - progress) * damp;
      if (Math.abs(target - progress) < 0.0002) progress = target;
      const ease = 1 - Math.exp(-dt * 2.4);
      pointer.sx += (pointer.x - pointer.sx) * ease;
      pointer.sy += (pointer.y - pointer.sy) * ease;

      planet.rotation.y += dt * 0.028;
      moonPivot.rotation.y += dt * 0.045;
      moon.rotation.y += dt * 0.02;
      stars.rotation.y += dt * 0.0016;
      planetMaterial.uniforms.uTime.value = time;
      starMaterial.uniforms.uTime.value = time;
    }
    dirty = false;

    placeCamera(progress, pointer.sx, pointer.sy);
    renderer.render(scene, camera);
  };

  const start = () => {
    if (frame || document.hidden) return;
    last = 0;
    frame = requestAnimationFrame(render);
  };
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stop();
    else {
      dirty = true;
      start();
    }
  });

  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    contextLost = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    dirty = true;
  });

  motionListeners.push((reduced) => {
    starMaterial.uniforms.uTwinkle.value = reduced ? 0 : 1;
    dirty = true;
  });

  try {
    resize();
    progress = scrollProgress();
    placeCamera(progress, 0, 0);
    renderer.render(scene, camera); // compiles shaders; throws here if the GPU rejects them
  } catch (err) {
    stop();
    renderer.dispose();
    showFallback(canvas);
    return;
  }
  document.body.classList.add('webgl-ready');
  start();
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

function boot() {
  initNav();
  initReveal();
  initForm();
  initScene();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
else boot();
