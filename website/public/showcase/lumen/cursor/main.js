/* LUMEN — Three.js lamp configurator + page interactions */

(function () {
  "use strict";

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* -------------------------------------------------------------------------- */
  /* Kelvin → RGB (approximation for display)                                   */
  /* -------------------------------------------------------------------------- */
  function kelvinToRgb(kelvin) {
    const temp = kelvin / 100;
    let r;
    let g;
    let b;

    if (temp <= 66) {
      r = 255;
      g = 99.4708025861 * Math.log(temp) - 161.1195681661;
    } else {
      r = 329.698727446 * Math.pow(temp - 60, -0.1332047592);
      g = 288.1221695283 * Math.pow(temp - 60, -0.0755148492);
    }

    if (temp >= 66) {
      b = 255;
    } else if (temp <= 19) {
      b = 0;
    } else {
      b = 138.5177312231 * Math.log(temp - 10) - 305.0447927307;
    }

    const clamp = (v) => Math.min(255, Math.max(0, v)) / 255;
    return { r: clamp(r), g: clamp(g), b: clamp(b) };
  }

  /* -------------------------------------------------------------------------- */
  /* Finish palettes                                                            */
  /* -------------------------------------------------------------------------- */
  const FINISHES = {
    graphite: {
      metal: 0x3a3d42,
      metalRough: 0.42,
      metalMetalness: 0.75,
      shade: 0x2e3136,
      shadeRough: 0.78,
      joint: 0x1e2023,
    },
    sand: {
      metal: 0xc4b49a,
      metalRough: 0.55,
      metalMetalness: 0.35,
      shade: 0xb5a48a,
      shadeRough: 0.82,
      joint: 0x8a7d68,
    },
    sage: {
      metal: 0x7a8b74,
      metalRough: 0.5,
      metalMetalness: 0.4,
      shade: 0x667860,
      shadeRough: 0.8,
      joint: 0x4f5c4a,
    },
  };

  /* -------------------------------------------------------------------------- */
  /* UI: header, nav, reveals                                                   */
  /* -------------------------------------------------------------------------- */
  function initChrome() {
    const header = document.querySelector(".site-header");
    const toggle = document.querySelector(".nav-toggle");
    const mobileNav = document.getElementById("mobile-nav");

    const onScroll = () => {
      if (!header) return;
      header.classList.toggle("is-scrolled", window.scrollY > 12);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });

    if (toggle && mobileNav) {
      toggle.addEventListener("click", () => {
        const open = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!open));
        toggle.setAttribute("aria-label", open ? "Open menu" : "Close menu");
        mobileNav.hidden = open;
      });

      mobileNav.querySelectorAll("a").forEach((link) => {
        link.addEventListener("click", () => {
          toggle.setAttribute("aria-expanded", "false");
          toggle.setAttribute("aria-label", "Open menu");
          mobileNav.hidden = true;
        });
      });
    }

    document.querySelectorAll(".config, .section, .site-footer").forEach((el) => {
      el.classList.add("reveal");
    });

    if (!reducedMotion && "IntersectionObserver" in window) {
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
      document.querySelectorAll(".reveal").forEach((el) => io.observe(el));
    } else {
      document.querySelectorAll(".reveal").forEach((el) => el.classList.add("is-visible"));
    }

    const design = document.querySelector("[data-explode]");
    if (design) {
      if (!reducedMotion && "IntersectionObserver" in window) {
        const explodeIo = new IntersectionObserver(
          (entries) => {
            entries.forEach((entry) => {
              design.classList.toggle("is-exploded", entry.isIntersecting && entry.intersectionRatio > 0.35);
            });
          },
          { threshold: [0.2, 0.35, 0.5, 0.7] }
        );
        explodeIo.observe(design);
      } else {
        design.classList.add("is-exploded");
      }
    }
  }

  /* -------------------------------------------------------------------------- */
  /* Pre-order form                                                             */
  /* -------------------------------------------------------------------------- */
  function initForm() {
    const form = document.getElementById("preorder-form");
    if (!form) return;

    const fields = {
      name: {
        el: form.querySelector("#name"),
        error: form.querySelector("#name-error"),
        validate(v) {
          if (!v.trim()) return "Please enter your name.";
          if (v.trim().length < 2) return "Name must be at least 2 characters.";
          return "";
        },
      },
      email: {
        el: form.querySelector("#email"),
        error: form.querySelector("#email-error"),
        validate(v) {
          if (!v.trim()) return "Please enter your email.";
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) return "Enter a valid email address.";
          return "";
        },
      },
      finish: {
        el: form.querySelector("#finish-select"),
        error: form.querySelector("#finish-error"),
        validate(v) {
          if (!v) return "Please choose a finish.";
          return "";
        },
      },
    };

    const success = document.getElementById("form-success");

    function showError(field, message) {
      field.el.classList.toggle("is-invalid", Boolean(message));
      field.el.setAttribute("aria-invalid", message ? "true" : "false");
      if (field.error) {
        field.error.hidden = !message;
        field.error.textContent = message;
      }
    }

    function validateField(key) {
      const field = fields[key];
      const message = field.validate(field.el.value);
      showError(field, message);
      return !message;
    }

    Object.keys(fields).forEach((key) => {
      const field = fields[key];
      const eventName = field.el.tagName === "SELECT" ? "change" : "blur";
      field.el.addEventListener(eventName, () => validateField(key));
      field.el.addEventListener("input", () => {
        if (field.el.classList.contains("is-invalid")) validateField(key);
      });
    });

    // Sync finish radio → select
    document.querySelectorAll('input[name="finish"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        if (radio.checked && fields.finish.el) {
          fields.finish.el.value = radio.value;
          showError(fields.finish, "");
        }
      });
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const ok = Object.keys(fields).every(validateField);
      if (!ok) {
        const firstInvalid = form.querySelector(".is-invalid");
        if (firstInvalid) firstInvalid.focus();
        return;
      }
      if (success) {
        success.hidden = false;
        success.focus();
      }
      form.querySelectorAll("input:not([type=checkbox]), select, button[type=submit]").forEach((el) => {
        if (el.type === "submit") {
          el.disabled = true;
          el.textContent = "Reserved";
        } else {
          el.disabled = true;
        }
      });
    });
  }

  /* -------------------------------------------------------------------------- */
  /* Three.js scene                                                             */
  /* -------------------------------------------------------------------------- */
  function initLamp() {
    if (typeof THREE === "undefined") {
      console.error("Three.js failed to load.");
      return null;
    }

    const canvas = document.getElementById("lamp-canvas");
    if (!canvas) return null;

    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if ("outputColorSpace" in renderer && THREE.SRGBColorSpace) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    } else if (THREE.sRGBEncoding) {
      renderer.outputEncoding = THREE.sRGBEncoding;
    }
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
    camera.position.set(1.55, 1.35, 2.35);

    const pivot = new THREE.Group();
    scene.add(pivot);

    const lampRoot = new THREE.Group();
    pivot.add(lampRoot);
    // Horizontal offset tuned in resize() so the lamp clears hero copy
    let lampX = 0.35;

    // Lights
    const hemi = new THREE.HemisphereLight(0xe8eee8, 0x8a9088, 0.45);
    scene.add(hemi);

    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(-2.5, 4, 1.5);
    scene.add(fill);

    const key = new THREE.DirectionalLight(0xfff6ea, 0.25);
    key.position.set(3, 3, 2);
    scene.add(key);

    const bulbLight = new THREE.SpotLight(0xffe0b0, 2.2, 12, Math.PI / 5, 0.45, 1.2);
    bulbLight.castShadow = true;
    bulbLight.shadow.mapSize.set(1024, 1024);
    bulbLight.shadow.bias = -0.0002;
    bulbLight.shadow.normalBias = 0.02;
    scene.add(bulbLight);
    scene.add(bulbLight.target);

    const bulbPoint = new THREE.PointLight(0xffe0b0, 0.55, 4, 2);
    scene.add(bulbPoint);

    // Desk
    const deskMat = new THREE.MeshStandardMaterial({
      color: 0xd8d2c6,
      roughness: 0.72,
      metalness: 0.05,
    });
    const desk = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 2.4, 0.06, 64), deskMat);
    desk.position.y = -0.03;
    desk.receiveShadow = true;
    scene.add(desk);

    const deskEdge = new THREE.Mesh(
      new THREE.TorusGeometry(2.4, 0.02, 8, 64),
      new THREE.MeshStandardMaterial({ color: 0xc4bdb0, roughness: 0.6, metalness: 0.1 })
    );
    deskEdge.rotation.x = Math.PI / 2;
    deskEdge.position.y = 0.01;
    deskEdge.receiveShadow = true;
    scene.add(deskEdge);

    // Materials (mutable)
    const metalMat = new THREE.MeshStandardMaterial({
      color: FINISHES.graphite.metal,
      roughness: FINISHES.graphite.metalRough,
      metalness: FINISHES.graphite.metalMetalness,
    });
    const shadeMat = new THREE.MeshStandardMaterial({
      color: FINISHES.graphite.shade,
      roughness: FINISHES.graphite.shadeRough,
      metalness: 0.15,
      side: THREE.DoubleSide,
    });
    const jointMat = new THREE.MeshStandardMaterial({
      color: FINISHES.graphite.joint,
      roughness: 0.35,
      metalness: 0.85,
    });
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfff2d6,
      emissive: 0xffd090,
      emissiveIntensity: 1.4,
      roughness: 0.35,
      metalness: 0,
    });
    const innerShadeMat = new THREE.MeshStandardMaterial({
      color: 0xf5efe4,
      roughness: 0.9,
      metalness: 0,
      side: THREE.BackSide,
    });

    function castReceive(mesh) {
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      return mesh;
    }

    // --- Lamp assembly ---
    // Base
    const baseGroup = new THREE.Group();
    lampRoot.add(baseGroup);

    const basePlate = castReceive(new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.48, 0.07, 48), metalMat));
    basePlate.position.y = 0.035;
    baseGroup.add(basePlate);

    const baseDome = castReceive(new THREE.Mesh(new THREE.SphereGeometry(0.28, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), metalMat));
    baseDome.position.y = 0.07;
    baseGroup.add(baseDome);

    const stem = castReceive(new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.055, 0.18, 24), metalMat));
    stem.position.y = 0.2;
    baseGroup.add(stem);

    // Lower joint + arm
    const lowerJoint = new THREE.Group();
    lowerJoint.position.y = 0.3;
    lampRoot.add(lowerJoint);

    lowerJoint.add(castReceive(new THREE.Mesh(new THREE.SphereGeometry(0.07, 24, 24), jointMat)));

    const lowerArm = castReceive(new THREE.Mesh(new THREE.CapsuleGeometry(0.035, 0.55, 6, 16), metalMat));
    lowerArm.position.set(0.28, 0.22, 0);
    lowerArm.rotation.z = -Math.PI / 3.2;
    lowerJoint.add(lowerArm);

    // Mid joint + upper arm
    const midJoint = new THREE.Group();
    midJoint.position.set(0.52, 0.42, 0);
    lowerJoint.add(midJoint);

    midJoint.add(castReceive(new THREE.Mesh(new THREE.SphereGeometry(0.06, 24, 24), jointMat)));

    const upperArm = castReceive(new THREE.Mesh(new THREE.CapsuleGeometry(0.03, 0.48, 6, 16), metalMat));
    upperArm.position.set(0.12, 0.28, 0);
    upperArm.rotation.z = -Math.PI / 8;
    midJoint.add(upperArm);

    // Head joint + shade
    const headJoint = new THREE.Group();
    headJoint.position.set(0.22, 0.52, 0);
    midJoint.add(headJoint);

    headJoint.add(castReceive(new THREE.Mesh(new THREE.SphereGeometry(0.055, 20, 20), jointMat)));

    const shadePivot = new THREE.Group();
    shadePivot.position.set(0.05, 0.02, 0);
    // Focus: shade aimed down; Ambient: more open / upward
    shadePivot.rotation.z = -0.55;
    headJoint.add(shadePivot);

    const shade = castReceive(new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.32, 0.28, 40, 1, true), shadeMat));
    shade.position.y = -0.1;
    shadePivot.add(shade);

    const shadeInner = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.31, 0.27, 40, 1, true), innerShadeMat);
    shadeInner.position.y = -0.1;
    shadePivot.add(shadeInner);

    const shadeRing = castReceive(new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.012, 8, 40), jointMat));
    shadeRing.rotation.x = Math.PI / 2;
    shadeRing.position.y = -0.24;
    shadePivot.add(shadeRing);

    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.085, 24, 24), bulbMat);
    bulb.position.y = -0.12;
    shadePivot.add(bulb);

    // Explode rest positions for 3D (subtle when Design scrolls — we also use SVG)
    const explodeTargets = [
      { obj: baseGroup, home: new THREE.Vector3(0, 0, 0), out: new THREE.Vector3(0, -0.15, 0) },
      { obj: lowerJoint, home: new THREE.Vector3(0, 0.3, 0), out: new THREE.Vector3(-0.08, 0.18, 0) },
      { obj: midJoint, home: new THREE.Vector3(0.52, 0.42, 0), out: new THREE.Vector3(0.62, 0.55, 0.05) },
      { obj: headJoint, home: new THREE.Vector3(0.22, 0.52, 0), out: new THREE.Vector3(0.28, 0.72, 0) },
    ];

    // Position light relative to bulb
    const bulbWorld = new THREE.Vector3();
    const targetWorld = new THREE.Vector3();

    function updateBulbLight() {
      bulb.getWorldPosition(bulbWorld);
      bulbLight.position.copy(bulbWorld);
      bulbPoint.position.copy(bulbWorld);
      targetWorld.set(bulbWorld.x, 0.02, bulbWorld.z + 0.15);
      // Aim spot along shade axis
      const dir = new THREE.Vector3(0, -1, 0).applyQuaternion(shadePivot.getWorldQuaternion(new THREE.Quaternion()));
      bulbLight.target.position.copy(bulbWorld).add(dir.multiplyScalar(1.2));
      bulbLight.target.updateMatrixWorld();
    }

    // State
    const state = {
      temp: 4000,
      brightness: 0.7,
      finish: "graphite",
      mode: "focus",
      shadeAngle: -0.55,
      shadeTarget: -0.55,
      explode: 0,
      explodeTarget: 0,
      orbitYaw: 0.35,
      orbitPitch: 0.22,
      targetYaw: 0.35,
      targetPitch: 0.22,
      autoRotate: true,
    };

    const MODE_ANGLES = {
      focus: -0.55,
      ambient: 0.35,
    };

    function applyFinish(name) {
      const f = FINISHES[name] || FINISHES.graphite;
      state.finish = name;
      metalMat.color.setHex(f.metal);
      metalMat.roughness = f.metalRough;
      metalMat.metalness = f.metalMetalness;
      shadeMat.color.setHex(f.shade);
      shadeMat.roughness = f.shadeRough;
      jointMat.color.setHex(f.joint);
    }

    function applyLighting() {
      const rgb = kelvinToRgb(state.temp);
      const color = new THREE.Color(rgb.r, rgb.g, rgb.b);
      bulbLight.color.copy(color);
      bulbPoint.color.copy(color);
      bulbMat.emissive.copy(color);
      bulbMat.color.copy(color).lerp(new THREE.Color(0xffffff), 0.35);

      const b = state.brightness;
      bulbLight.intensity = 1.2 + b * 2.8;
      bulbPoint.intensity = 0.25 + b * 0.7;
      bulbMat.emissiveIntensity = 0.6 + b * 1.6;
      hemi.intensity = 0.22 + b * 0.35;
      fill.intensity = 0.18 + b * 0.25;
      key.intensity = 0.12 + b * 0.2;
      renderer.toneMappingExposure = 0.85 + b * 0.35;

      if (state.mode === "focus") {
        bulbLight.angle = Math.PI / 5.5;
        bulbLight.penumbra = 0.35;
      } else {
        bulbLight.angle = Math.PI / 3.2;
        bulbLight.penumbra = 0.65;
      }
    }

    applyFinish("graphite");
    applyLighting();

    // Orbit controls (pointer)
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let lastInteract = performance.now();

    function pointerDown(e) {
      dragging = true;
      state.autoRotate = false;
      lastInteract = performance.now();
      const p = e.touches ? e.touches[0] : e;
      lastX = p.clientX;
      lastY = p.clientY;
      canvas.setPointerCapture?.(e.pointerId);
    }

    function pointerMove(e) {
      if (!dragging) return;
      const p = e.touches ? e.touches[0] : e;
      const dx = p.clientX - lastX;
      const dy = p.clientY - lastY;
      lastX = p.clientX;
      lastY = p.clientY;
      state.targetYaw += dx * 0.005;
      state.targetPitch += dy * 0.004;
      state.targetPitch = Math.max(-0.35, Math.min(0.75, state.targetPitch));
      lastInteract = performance.now();
    }

    function pointerUp(e) {
      dragging = false;
      try {
        canvas.releasePointerCapture?.(e.pointerId);
      } catch (_) {
        /* ignore */
      }
    }

    canvas.addEventListener("pointerdown", pointerDown);
    canvas.addEventListener("pointermove", pointerMove);
    canvas.addEventListener("pointerup", pointerUp);
    canvas.addEventListener("pointercancel", pointerUp);
    canvas.addEventListener("pointerleave", () => {
      dragging = false;
    });

    // Resize + responsive framing
    let viewRadius = 2.6;
    let lookY = 0.55;
    function resize() {
      const wrap = canvas.parentElement;
      const w = wrap.clientWidth || window.innerWidth;
      const h = wrap.clientHeight || window.innerHeight * 0.8;
      renderer.setSize(w, h, false);
      camera.aspect = w / Math.max(h, 1);
      const narrow = w < 720;
      const tall = h / Math.max(w, 1) > 1.15;
      camera.fov = narrow ? 38 : 38;
      viewRadius = narrow ? (tall ? 3.9 : 3.4) : 2.7;
      lookY = narrow ? 0.55 : 0.55;
      lampX = narrow ? 0.15 : 0.55;
      const lampScale = narrow ? 0.88 : 1;
      lampRoot.scale.setScalar(lampScale);
      lampRoot.position.x = lampX;
      desk.position.x = lampX * 0.35;
      desk.scale.setScalar(narrow ? 0.92 : 1);
      deskEdge.position.x = desk.position.x;
      deskEdge.scale.setScalar(narrow ? 0.92 : 1);
      camera.updateProjectionMatrix();
    }
    resize();
    window.addEventListener("resize", resize);

    // Config controls
    const tempSlider = document.getElementById("temp-slider");
    const tempValue = document.getElementById("temp-value");
    const brightSlider = document.getElementById("brightness-slider");
    const brightValue = document.getElementById("brightness-value");

    if (tempSlider) {
      const onTemp = () => {
        state.temp = Number(tempSlider.value);
        tempSlider.setAttribute("aria-valuenow", String(state.temp));
        tempSlider.setAttribute("aria-valuetext", state.temp + " kelvin");
        if (tempValue) tempValue.textContent = state.temp + "K";
        applyLighting();
      };
      tempSlider.addEventListener("input", onTemp);
      onTemp();
    }

    if (brightSlider) {
      const onBright = () => {
        const pct = Number(brightSlider.value);
        state.brightness = pct / 100;
        brightSlider.setAttribute("aria-valuenow", String(pct));
        brightSlider.setAttribute("aria-valuetext", pct + " percent");
        if (brightValue) brightValue.textContent = pct + "%";
        applyLighting();
      };
      brightSlider.addEventListener("input", onBright);
      onBright();
    }

    document.querySelectorAll('input[name="finish"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        if (radio.checked) applyFinish(radio.value);
      });
    });

    const modeHint = document.getElementById("mode-hint");
    const modeHints = {
      focus: "Directed beam for deep work.",
      ambient: "Open shade for a softer room glow.",
    };

    document.querySelectorAll(".mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.getAttribute("data-mode");
        state.mode = mode;
        state.shadeTarget = MODE_ANGLES[mode];
        document.querySelectorAll(".mode-btn").forEach((b) => {
          const active = b === btn;
          b.classList.toggle("is-active", active);
          b.setAttribute("aria-pressed", String(active));
        });
        if (modeHint) modeHint.textContent = modeHints[mode];
        applyLighting();
      });
    });

    // Sync 3D explode with Design section
    const designSection = document.querySelector("[data-explode]");
    if (designSection && "IntersectionObserver" in window) {
      const io = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            state.explodeTarget = entry.isIntersecting && entry.intersectionRatio > 0.4 ? 1 : 0;
          });
        },
        { threshold: [0.25, 0.4, 0.55] }
      );
      io.observe(designSection);
    }

    // Hide orbit hint after first drag
    const hint = document.getElementById("orbit-hint");
    let hintHidden = false;
    function maybeHideHint() {
      if (hintHidden || !hint) return;
      if (!state.autoRotate) {
        hint.style.opacity = "0";
        hintHidden = true;
      }
    }

    const clock = new THREE.Clock();

    function animate() {
      requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;

      if (state.autoRotate && !reducedMotion && performance.now() - lastInteract > 4000) {
        state.targetYaw += dt * 0.15;
      }

      const lerp = reducedMotion ? 1 : 1 - Math.pow(0.001, dt);
      state.orbitYaw += (state.targetYaw - state.orbitYaw) * Math.min(1, lerp * 8);
      state.orbitPitch += (state.targetPitch - state.orbitPitch) * Math.min(1, lerp * 8);
      state.shadeAngle += (state.shadeTarget - state.shadeAngle) * (reducedMotion ? 1 : 1 - Math.pow(0.02, dt));
      state.explode += (state.explodeTarget - state.explode) * (reducedMotion ? 1 : 1 - Math.pow(0.04, dt));

      shadePivot.rotation.z = state.shadeAngle;

      explodeTargets.forEach(({ obj, home, out }) => {
        obj.position.lerpVectors(home, out, state.explode);
      });

      // Gentle idle sway when not exploding
      if (!reducedMotion) {
        lampRoot.position.y = Math.sin(t * 0.7) * 0.008 * (1 - state.explode);
      }

      const radius = viewRadius;
      const cp = state.orbitPitch;
      const cy = state.orbitYaw;
      camera.position.set(
        Math.sin(cy) * Math.cos(cp) * radius,
        lookY + 0.35 + Math.sin(cp) * radius * 0.55,
        Math.cos(cy) * Math.cos(cp) * radius
      );
      camera.lookAt(lampX * 0.65, lookY, 0);

      updateBulbLight();
      maybeHideHint();
      renderer.render(scene, camera);
    }

    animate();

    return {
      setFinish: applyFinish,
      setTemp(k) {
        state.temp = k;
        applyLighting();
      },
      setBrightness(b) {
        state.brightness = b;
        applyLighting();
      },
    };
  }

  /* -------------------------------------------------------------------------- */
  /* Boot                                                                       */
  /* -------------------------------------------------------------------------- */
  function boot() {
    initChrome();
    initForm();
    initLamp();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
