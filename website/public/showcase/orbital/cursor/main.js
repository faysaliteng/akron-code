/* ORBITAL — Three.js hero + scroll storytelling + booking form */
(function () {
  "use strict";

  if (typeof THREE === "undefined") {
    console.error("Three.js failed to load from CDN.");
    return;
  }

  const yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ---------- Navigation ---------- */
const navToggle = document.querySelector(".nav-toggle");
const siteNav = document.getElementById("site-nav");

function setNavOpen(open) {
  if (!navToggle || !siteNav) return;
  navToggle.setAttribute("aria-expanded", open ? "true" : "false");
  navToggle.setAttribute("aria-label", open ? "Close menu" : "Open menu");
  siteNav.classList.toggle("is-open", open);
}

if (navToggle && siteNav) {
  navToggle.addEventListener("click", () => {
    setNavOpen(navToggle.getAttribute("aria-expanded") !== "true");
  });
  siteNav.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => setNavOpen(false));
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setNavOpen(false);
  });
}

/* ---------- Scroll reveals ---------- */
const revealTargets = document.querySelectorAll(
  ".glass-card, .panel-copy, .panel-lede, .eyebrow, .panel h2"
);
revealTargets.forEach((el) => el.classList.add("reveal"));

if (!reduceMotion && "IntersectionObserver" in window) {
  const io = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          io.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -8% 0px" }
  );
  revealTargets.forEach((el) => io.observe(el));
} else {
  revealTargets.forEach((el) => el.classList.add("is-visible"));
}

/* ---------- Booking form ---------- */
const form = document.getElementById("booking-form");
const formStatus = document.getElementById("form-status");
const departInput = document.getElementById("depart");

if (departInput) {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const iso = tomorrow.toISOString().slice(0, 10);
  departInput.min = iso;
  if (!departInput.value) departInput.value = iso;
}

document.querySelectorAll("[data-package]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const dest = document.getElementById("destination");
    const pkg = btn.getAttribute("data-package");
    if (dest && pkg) dest.value = pkg;
  });
});

function setFieldError(id, message) {
  const field =
    document.getElementById(id)?.closest(".field") ||
    document.getElementById(id)?.closest(".consent");
  const error = document.getElementById(id + "-error");
  if (field) field.classList.toggle("is-invalid", Boolean(message));
  if (error) {
    if (message) {
      error.hidden = false;
      error.textContent = message;
    } else {
      error.hidden = true;
      error.textContent = "";
    }
  }
}

function validateEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validateForm() {
  let ok = true;
  const fullName = document.getElementById("full-name");
  const email = document.getElementById("email");
  const destination = document.getElementById("destination");
  const travelers = document.getElementById("travelers");
  const depart = document.getElementById("depart");
  const consent = document.getElementById("consent");

  setFieldError("full-name", "");
  setFieldError("email", "");
  setFieldError("destination", "");
  setFieldError("travelers", "");
  setFieldError("depart", "");
  setFieldError("consent", "");

  if (!fullName.value.trim() || fullName.value.trim().length < 2) {
    setFieldError("full-name", "Please enter your full name.");
    ok = false;
  }

  if (!email.value.trim() || !validateEmail(email.value.trim())) {
    setFieldError("email", "Enter a valid email address.");
    ok = false;
  }

  if (!destination.value) {
    setFieldError("destination", "Choose a destination.");
    ok = false;
  }

  if (!travelers.value) {
    setFieldError("travelers", "Select number of travelers.");
    ok = false;
  }

  if (!depart.value) {
    setFieldError("depart", "Pick a preferred departure date.");
    ok = false;
  } else if (depart.min && depart.value < depart.min) {
    setFieldError("depart", "Departure must be tomorrow or later.");
    ok = false;
  }

  if (!consent.checked) {
    setFieldError("consent", "Please confirm to continue.");
    ok = false;
  }

  return ok;
}

if (form) {
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!validateForm()) {
      if (formStatus) {
        formStatus.hidden = false;
        formStatus.className = "form-status is-error";
        formStatus.textContent = "Please fix the highlighted fields.";
      }
      const firstInvalid = form.querySelector(
        ".is-invalid input, .is-invalid select, .consent.is-invalid input"
      );
      if (firstInvalid) firstInvalid.focus();
      return;
    }

    form.classList.add("is-success");
    if (formStatus) {
      formStatus.hidden = false;
      formStatus.className = "form-status is-success";
      formStatus.textContent =
        "Request received. An ORBITAL concierge will reply within two business days.";
    }
    form.querySelectorAll("input, select, button").forEach((el) => {
      if (el.type !== "hidden") el.disabled = true;
    });
  });

  form.addEventListener("input", (e) => {
    const t = e.target;
    if (t && t.id) setFieldError(t.id, "");
    if (formStatus && formStatus.classList.contains("is-error")) {
      formStatus.hidden = true;
    }
  });
}

/* ---------- Three.js scene ---------- */
const canvas = document.getElementById("space-canvas");
if (!canvas) {
  throw new Error("Missing #space-canvas");
}

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x04060a, 0.012);

  const camera = new THREE.PerspectiveCamera(
    42,
    window.innerWidth / window.innerHeight,
    0.1,
    500
  );
  camera.position.set(0, 0.35, 6.2);

  const ambient = new THREE.AmbientLight(0x1a2233, 0.55);
  scene.add(ambient);

  const keyLight = new THREE.DirectionalLight(0xffe2c8, 1.55);
  keyLight.position.set(5, 2.5, 4);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x6ec8c0, 0.65);
  rimLight.position.set(-4, -1, -2);
  scene.add(rimLight);

  const fillLight = new THREE.PointLight(0xd4a574, 0.4, 40);
  fillLight.position.set(-3, 2, 5);
  scene.add(fillLight);

  /* Starfield with depth layers */
  function createStarLayer(count, radius, size, opacity) {
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const r = radius * (0.65 + Math.random() * 0.35);
      positions[i3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i3 + 1] = r * Math.sin(phi) * Math.sin(theta);
      positions[i3 + 2] = r * Math.cos(phi);

      const tint = 0.75 + Math.random() * 0.25;
      const cool = Math.random() > 0.7;
      colors[i3] = cool ? tint * 0.85 : tint;
      colors[i3 + 1] = cool ? tint * 0.92 : tint * 0.95;
      colors[i3 + 2] = tint;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.PointsMaterial({
      size,
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    return new THREE.Points(geo, mat);
  }

  const starsNear = createStarLayer(900, 55, 0.085, 0.9);
  const starsMid = createStarLayer(1600, 90, 0.055, 0.65);
  const starsFar = createStarLayer(2200, 140, 0.04, 0.4);
  scene.add(starsNear, starsMid, starsFar);

  /* Planet shaders */
  const planetUniforms = {
    uTime: { value: 0 },
    uLightDir: { value: new THREE.Vector3(5, 2.5, 4).normalize() },
  };

  const planetVert = /* glsl */ `
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying vec3 vLocalPos;

    void main() {
      vNormal = normalize(normalMatrix * normal);
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorldPos = world.xyz;
      vLocalPos = position;
      gl_Position = projectionMatrix * viewMatrix * world;
    }
  `;

  const planetFrag = /* glsl */ `
    uniform float uTime;
    uniform vec3 uLightDir;
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    varying vec3 vLocalPos;

    float hash(vec3 p) {
      p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
      p *= 17.0;
      return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
    }

    float noise(vec3 x) {
      vec3 i = floor(x);
      vec3 f = fract(x);
      f = f * f * (3.0 - 2.0 * f);
      return mix(
        mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
            mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
        mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
            mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
        f.z
      );
    }

    float fbm(vec3 p) {
      float v = 0.0;
      float a = 0.5;
      for (int i = 0; i < 5; i++) {
        v += a * noise(p);
        p = p * 2.05 + vec3(1.7, 9.2, 2.3);
        a *= 0.5;
      }
      return v;
    }

    void main() {
      vec3 n = normalize(vNormal);
      vec3 L = normalize(uLightDir);
      float ndl = clamp(dot(n, L), 0.0, 1.0);
      float wrap = clamp(dot(n, L) * 0.55 + 0.45, 0.0, 1.0);

      vec3 p = normalize(vLocalPos);
      float continents = fbm(p * 3.2 + vec3(0.0, uTime * 0.015, 0.0));
      float detail = fbm(p * 8.0 + continents);
      float landMask = smoothstep(0.42, 0.58, continents + detail * 0.15);
      float poles = smoothstep(0.62, 0.92, abs(p.y));
      float clouds = fbm(p * 5.5 + vec3(uTime * 0.03, 0.0, uTime * 0.02));
      clouds = smoothstep(0.55, 0.75, clouds) * 0.35;

      vec3 ocean = vec3(0.03, 0.08, 0.18);
      vec3 oceanDeep = vec3(0.01, 0.04, 0.12);
      vec3 land = vec3(0.18, 0.28, 0.22);
      vec3 landDry = vec3(0.35, 0.28, 0.18);
      vec3 ice = vec3(0.78, 0.84, 0.9);

      vec3 surface = mix(oceanDeep, ocean, noise(p * 6.0));
      vec3 terrain = mix(land, landDry, detail);
      surface = mix(surface, terrain, landMask);
      surface = mix(surface, ice, poles * (0.55 + landMask * 0.45));
      surface += clouds * vec3(0.85, 0.9, 0.95);

      float fresnel = pow(1.0 - max(dot(n, normalize(-vWorldPos)), 0.0), 2.8);
      vec3 rim = vec3(0.35, 0.7, 0.72) * fresnel * 0.55;

      vec3 lit = surface * (0.12 + wrap * 0.95) + surface * ndl * 0.35;
      float night = smoothstep(0.15, -0.05, dot(n, L));
      float cities = step(0.82, noise(p * 40.0)) * night * landMask * 0.55;
      lit += vec3(1.0, 0.75, 0.45) * cities;
      lit += rim;

      gl_FragColor = vec4(lit, 1.0);
    }
  `;

  const planetMat = new THREE.ShaderMaterial({
    uniforms: planetUniforms,
    vertexShader: planetVert,
    fragmentShader: planetFrag,
  });

  const planet = new THREE.Mesh(
    new THREE.SphereGeometry(1.65, 96, 96),
    planetMat
  );
  planet.position.set(1.35, -0.15, 0);
  scene.add(planet);

  /* Atmosphere glow */
  const atmoVert = /* glsl */ `
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    void main() {
      vNormal = normalize(normalMatrix * normal);
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorldPos = world.xyz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }
  `;

  const atmoFrag = /* glsl */ `
    varying vec3 vNormal;
    varying vec3 vWorldPos;
    void main() {
      vec3 n = normalize(vNormal);
      vec3 view = normalize(cameraPosition - vWorldPos);
      float fresnel = pow(1.0 - abs(dot(view, n)), 3.2);
      float rim = pow(1.0 - max(dot(view, n), 0.0), 2.0);
      vec3 color = mix(vec3(0.25, 0.55, 0.7), vec3(0.85, 0.65, 0.45), rim * 0.35);
      float alpha = fresnel * 0.7;
      gl_FragColor = vec4(color, alpha);
    }
  `;

  const atmosphere = new THREE.Mesh(
    new THREE.SphereGeometry(1.78, 64, 64),
    new THREE.ShaderMaterial({
      vertexShader: atmoVert,
      fragmentShader: atmoFrag,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
    })
  );
  atmosphere.position.copy(planet.position);
  scene.add(atmosphere);

  const atmosphereInner = new THREE.Mesh(
    new THREE.SphereGeometry(1.68, 64, 64),
    new THREE.ShaderMaterial({
      vertexShader: atmoVert,
      fragmentShader: /* glsl */ `
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          vec3 n = normalize(vNormal);
          vec3 view = normalize(cameraPosition - vWorldPos);
          float f = pow(1.0 - max(dot(view, n), 0.0), 4.0);
          gl_FragColor = vec4(vec3(0.45, 0.75, 0.8) * f, f * 0.35);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.FrontSide,
      blending: THREE.AdditiveBlending,
    })
  );
  atmosphereInner.position.copy(planet.position);
  scene.add(atmosphereInner);

  /* Soft orbital ring */
  const ringGeo = new THREE.RingGeometry(2.35, 2.55, 128);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xd4a574,
    transparent: true,
    opacity: 0.18,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = Math.PI / 2.4;
  ring.rotation.z = 0.35;
  ring.position.copy(planet.position);
  scene.add(ring);

  /* Scroll camera keyframes */
  const cameraPath = [
    { scroll: 0, pos: new THREE.Vector3(0.15, 0.35, 6.2), look: new THREE.Vector3(1.1, -0.1, 0), fov: 42 },
    { scroll: 0.22, pos: new THREE.Vector3(-1.8, 0.6, 4.4), look: new THREE.Vector3(1.2, 0, 0), fov: 40 },
    { scroll: 0.45, pos: new THREE.Vector3(0.4, -0.9, 3.6), look: new THREE.Vector3(1.3, -0.1, 0), fov: 38 },
    { scroll: 0.68, pos: new THREE.Vector3(2.4, 0.9, 4.8), look: new THREE.Vector3(1.0, 0, 0), fov: 36 },
    { scroll: 1, pos: new THREE.Vector3(-0.6, 0.2, 7.5), look: new THREE.Vector3(0.8, -0.2, 0), fov: 44 },
  ];

  function getScrollProgress() {
    const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    return Math.min(1, Math.max(0, window.scrollY / max));
  }

  function lerpVec(a, b, t) {
    return new THREE.Vector3(
      a.x + (b.x - a.x) * t,
      a.y + (b.y - a.y) * t,
      a.z + (b.z - a.z) * t
    );
  }

  function sampleCamera(progress) {
    let i = 0;
    while (i < cameraPath.length - 1 && progress > cameraPath[i + 1].scroll) i++;
    const a = cameraPath[i];
    const b = cameraPath[Math.min(i + 1, cameraPath.length - 1)];
    const span = Math.max(0.0001, b.scroll - a.scroll);
    const t = Math.min(1, Math.max(0, (progress - a.scroll) / span));
    const ease = t * t * (3 - 2 * t);
    return {
      pos: lerpVec(a.pos, b.pos, ease),
      look: lerpVec(a.look, b.look, ease),
      fov: a.fov + (b.fov - a.fov) * ease,
    };
  }

  /* Mouse parallax */
  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  window.addEventListener(
    "pointermove",
    (e) => {
      if (reduceMotion) return;
      mouse.tx = (e.clientX / window.innerWidth) * 2 - 1;
      mouse.ty = (e.clientY / window.innerHeight) * 2 - 1;
    },
    { passive: true }
  );

  /* Resize */
  function onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
  }
  window.addEventListener("resize", onResize, { passive: true });

  /* Animation loop */
  const clock = new THREE.Clock();
  const camPos = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  let scrollProgress = 0;
  let targetScroll = 0;

  function animate() {
    requestAnimationFrame(animate);
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    targetScroll = getScrollProgress();
    if (reduceMotion) {
      scrollProgress = targetScroll;
    } else {
      scrollProgress += (targetScroll - scrollProgress) * Math.min(1, dt * 3.2);
    }

    mouse.x += (mouse.tx - mouse.x) * (reduceMotion ? 1 : 0.06);
    mouse.y += (mouse.ty - mouse.y) * (reduceMotion ? 1 : 0.06);

    const cam = sampleCamera(scrollProgress);
    const parallaxScale = reduceMotion ? 0 : 0.22;
    camPos.copy(cam.pos);
    camPos.x += mouse.x * parallaxScale;
    camPos.y += -mouse.y * parallaxScale * 0.7;
    camLook.copy(cam.look);
    camLook.x += mouse.x * 0.08;
    camLook.y += -mouse.y * 0.05;

    camera.position.copy(camPos);
    camera.lookAt(camLook);
    if (Math.abs(camera.fov - cam.fov) > 0.01) {
      camera.fov = cam.fov;
      camera.updateProjectionMatrix();
    }

    const spin = reduceMotion ? 0 : 1;
    planet.rotation.y = t * 0.08 * spin;
    atmosphere.rotation.y = planet.rotation.y;
    atmosphereInner.rotation.y = planet.rotation.y * 0.9;
    ring.rotation.z = 0.35 + t * 0.02 * spin;

    planetUniforms.uTime.value = t;

    starsNear.rotation.y = t * 0.004 * spin + mouse.x * 0.02;
    starsNear.rotation.x = mouse.y * 0.015;
    starsMid.rotation.y = t * 0.002 * spin + mouse.x * 0.01;
    starsFar.rotation.y = t * 0.001 * spin;

    const zoomPull = scrollProgress * 0.15;
    planet.scale.setScalar(1 + zoomPull * 0.08);

    renderer.render(scene, camera);
  }

  animate();
})();
