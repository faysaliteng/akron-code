/* ==========================================================================
   LUMEN Model 01 — Interactive 3D Configurator, Scroll Exploded View & UI
   Works identically via direct file:// open or local HTTP server (npx serve).
   ========================================================================== */

(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     1. Application State & Finish Definitions
     ------------------------------------------------------------------------ */
  const UNIT_PRICE = 349;

  const FINISHES = {
    graphite: {
      name: 'Graphite',
      code: 'AN-01 · Bead-blasted Charcoal',
      hex: 0x2b2d31,
      roughness: 0.42,
      metalness: 0.62,
      jointHex: 0x92969e
    },
    sand: {
      name: 'Sand',
      code: 'AN-02 · Warm Limestone',
      hex: 0xd7cdbd,
      roughness: 0.46,
      metalness: 0.34,
      jointHex: 0xb79c76
    },
    sage: {
      name: 'Sage',
      code: 'AN-03 · Mineral Celadon',
      hex: 0x768877,
      roughness: 0.44,
      metalness: 0.42,
      jointHex: 0xaab5a8
    }
  };

  const PART_LABELS = [
    'PART 01 · CAST BALLAST & DIAL',
    'PART 02 · TWIN-SPAR ARMS & JOINTS',
    'PART 03 · SPUN SHADE & HEATSINK',
    'PART 04 · Ra 98 OPTICAL CORE'
  ];

  const state = {
    finish: 'graphite',
    mode: 'focus', // 'focus' | 'ambient'
    kelvin: 3800,
    brightness: 82, // 0 - 100
    quantity: 1,
    explodeTarget: 0,
    explodeCurrent: 0,
    activePartIndex: 0,
    activeCircadianPreset: {
      kelvin: 4800,
      brightness: 80,
      mode: 'focus'
    },
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches
  };

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  reducedMotionQuery.addEventListener('change', (e) => {
    state.reducedMotion = e.matches;
  });

  /* ------------------------------------------------------------------------
     2. Optical & Colour-Temperature Utilities
     ------------------------------------------------------------------------ */
  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  /**
   * Converts correlated colour temperature (2700K - 6500K) into perceptual
   * architectural RGB [0..255] for UI & Three.js lighting.
   */
  function kelvinToRGB255(kelvin) {
    const k = clamp(kelvin, 2700, 6500);
    // Piecewise smooth interpolation anchored at studio reference white points:
    // 2700K: (255, 168, 86)  - Warm Candle / Incandescent
    // 3800K: (255, 214, 166) - Warm Architectural Neutral
    // 5000K: (255, 244, 234) - Pure Gallery Daylight
    // 6500K: (206, 228, 255) - Crisp North-Sky Daylight
    const stops = [
      { k: 2700, r: 255, g: 168, b: 86 },
      { k: 3800, r: 255, g: 214, b: 166 },
      { k: 5000, r: 255, g: 244, b: 234 },
      { k: 6500, r: 206, g: 228, b: 255 }
    ];

    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i];
      const b = stops[i + 1];
      if (k >= a.k && k <= b.k) {
        const t = (k - a.k) / (b.k - a.k);
        return {
          r: Math.round(a.r + (b.r - a.r) * t),
          g: Math.round(a.g + (b.g - a.g) * t),
          b: Math.round(a.b + (b.b - a.b) * t)
        };
      }
    }
    return { r: 255, g: 214, b: 166 };
  }

  function describeKelvin(kelvin) {
    if (kelvin <= 3000) return 'Candlelight Warm';
    if (kelvin <= 3600) return 'Golden Evening';
    if (kelvin <= 4300) return 'Warm Neutral';
    if (kelvin <= 5300) return 'Natural Studio';
    return 'Crisp Daylight';
  }

  function brightnessToLumens(pct) {
    return Math.round((pct / 100) * 950);
  }

  /* ------------------------------------------------------------------------
     3. DOM References & Synchronous UI Initialization
     ------------------------------------------------------------------------ */
  const dom = {
    canvas: document.getElementById('lumen-canvas'),
    canvasShell: document.getElementById('canvas-shell'),
    webglFallback: document.getElementById('webgl-fallback'),
    hudTelemetry: document.getElementById('hud-telemetry-text'),
    explodedBadge: document.getElementById('exploded-badge'),
    explodedBadgeText: document.getElementById('exploded-badge-text'),
    resetCameraBtn: document.getElementById('reset-camera-btn'),

    swatchBtns: Array.from(document.querySelectorAll('.swatch-btn')),
    finishLabelReadout: document.getElementById('finish-label-readout'),
    finishCodeReadout: document.getElementById('finish-code-readout'),

    modeFocusBtn: document.getElementById('mode-focus-btn'),
    modeAmbientBtn: document.getElementById('mode-ambient-btn'),
    modeAngleReadout: document.getElementById('mode-angle-readout'),

    kelvinSlider: document.getElementById('kelvin-slider'),
    kelvinOutput: document.getElementById('kelvin-output'),
    brightnessSlider: document.getElementById('brightness-slider'),
    brightnessOutput: document.getElementById('brightness-output'),

    designSection: document.getElementById('design'),
    designSteps: Array.from(document.querySelectorAll('.design-step')),

    presetCards: Array.from(document.querySelectorAll('.preset-card')),
    circadianPanel: document.getElementById('circadian-stage-panel'),
    circadianTimeBadge: document.getElementById('circadian-time-badge'),
    circadianLuxBadge: document.getElementById('circadian-lux-badge'),
    circadianMarker: document.getElementById('circadian-marker'),
    circadianMarkerCore: document.getElementById('circadian-marker-core'),
    circadianMarkerHalo: document.getElementById('circadian-marker-halo'),
    circadianTitle: document.getElementById('circadian-detail-title'),
    circadianBody: document.getElementById('circadian-detail-body'),
    applyPresetBtn: document.getElementById('apply-preset-btn'),

    navLinks: Array.from(document.querySelectorAll('.nav-link')),
    revealSections: Array.from(document.querySelectorAll('.reveal-section')),

    // Pre-order elements
    summarySwatchDot: document.getElementById('summary-swatch-dot'),
    summaryModelLine: document.getElementById('summary-model-line'),
    summaryPresetLine: document.getElementById('summary-preset-line'),
    summaryQtyText: document.getElementById('summary-qty-text'),
    summaryTotalPrice: document.getElementById('summary-total-price'),
    submitPriceBadge: document.getElementById('submit-price-badge'),

    orderForm: document.getElementById('preorder-form'),
    orderFinish: document.getElementById('order-finish'),
    orderQty: document.getElementById('order-qty'),
    orderName: document.getElementById('order-name'),
    orderEmail: document.getElementById('order-email'),
    orderAddress: document.getElementById('order-address'),
    orderPostal: document.getElementById('order-postal'),
    orderPlug: document.getElementById('order-plug'),
    orderTerms: document.getElementById('order-terms'),

    orderConfirmation: document.getElementById('order-confirmation'),
    confirmMessage: document.getElementById('confirm-message'),
    confirmRef: document.getElementById('confirm-ref'),
    confirmConfig: document.getElementById('confirm-config'),
    confirmLight: document.getElementById('confirm-light'),
    confirmTotal: document.getElementById('confirm-total'),
    resetOrderBtn: document.getElementById('reset-order-btn')
  };

  let requestSceneWake = () => {};

  function syncUIWithState() {
    const finishInfo = FINISHES[state.finish];
    const rgb = kelvinToRGB255(state.kelvin);
    const lumens = brightnessToLumens(state.brightness);
    const modeTitle = state.mode === 'focus' ? 'Focus' : 'Ambient';
    const kelvinDesc = describeKelvin(state.kelvin);

    // Update CSS custom properties for reactive ambient UI glow
    const alpha = (0.05 + (state.brightness / 100) * 0.24).toFixed(3);
    document.documentElement.style.setProperty('--lamp-rgb', `${rgb.r}, ${rgb.g}, ${rgb.b}`);
    document.documentElement.style.setProperty('--lamp-alpha', alpha);

    // Stage HUD
    dom.hudTelemetry.textContent = `${state.kelvin} K · ${lumens} lm · ${modeTitle}`;

    // Swatches
    dom.finishLabelReadout.textContent = finishInfo.name;
    dom.finishCodeReadout.textContent = finishInfo.code;
    dom.swatchBtns.forEach((btn) => {
      const selected = btn.dataset.finish === state.finish;
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-checked', String(selected));
    });

    // Mode toggle
    const isFocus = state.mode === 'focus';
    dom.modeFocusBtn.classList.toggle('is-active', isFocus);
    dom.modeFocusBtn.setAttribute('aria-pressed', String(isFocus));
    dom.modeAmbientBtn.classList.toggle('is-active', !isFocus);
    dom.modeAmbientBtn.setAttribute('aria-pressed', String(!isFocus));
    dom.modeAngleReadout.textContent = isFocus ? '−14° Task Cone' : '+72° Indirect Uplight';

    // Sliders & Accessible Outputs
    dom.kelvinSlider.value = String(state.kelvin);
    dom.kelvinSlider.setAttribute('aria-valuetext', `${state.kelvin} Kelvin, ${kelvinDesc}`);
    dom.kelvinOutput.textContent = `${state.kelvin} K · ${kelvinDesc}`;

    dom.brightnessSlider.value = String(state.brightness);
    dom.brightnessSlider.setAttribute('aria-valuetext', `${state.brightness} percent brightness, ${lumens} lumens`);
    dom.brightnessOutput.textContent = `${state.brightness}% · ${lumens} lm`;

    // Pre-order Live Sync
    if (dom.orderFinish.value !== state.finish) {
      dom.orderFinish.value = state.finish;
    }
    dom.summarySwatchDot.dataset.finish = state.finish;
    dom.summaryModelLine.textContent = `LUMEN Model 01 — ${finishInfo.name}`;
    dom.summaryPresetLine.textContent = `Calibrated preset: ${state.kelvin} K · ${state.brightness}% · ${modeTitle}`;

    const totalFormatted = `$${(state.quantity * UNIT_PRICE).toLocaleString('en-US')}`;
    dom.summaryQtyText.textContent = state.quantity === 1 ? '1 unit' : `${state.quantity} units`;
    dom.summaryTotalPrice.textContent = totalFormatted;
    dom.submitPriceBadge.textContent = totalFormatted;

    requestSceneWake();
  }

  /* ------------------------------------------------------------------------
     4. Bind Configurator, Adaptive Light, Scroll & Pre-Order Events
     ------------------------------------------------------------------------ */
  function bindUIEvents() {
    // Finish Swatches (click + arrow key radiogroup support)
    dom.swatchBtns.forEach((btn, index) => {
      btn.addEventListener('click', () => {
        state.finish = btn.dataset.finish;
        syncUIWithState();
      });

      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          const next = dom.swatchBtns[(index + 1) % dom.swatchBtns.length];
          next.focus();
          next.click();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          const prev = dom.swatchBtns[(index - 1 + dom.swatchBtns.length) % dom.swatchBtns.length];
          prev.focus();
          prev.click();
        }
      });
    });

    // Focus / Ambient Mode Toggle
    dom.modeFocusBtn.addEventListener('click', () => {
      state.mode = 'focus';
      syncUIWithState();
    });
    dom.modeAmbientBtn.addEventListener('click', () => {
      state.mode = 'ambient';
      syncUIWithState();
    });

    // Kelvin & Brightness Sliders
    dom.kelvinSlider.addEventListener('input', (e) => {
      state.kelvin = Number(e.target.value);
      syncUIWithState();
    });

    dom.brightnessSlider.addEventListener('input', (e) => {
      state.brightness = Number(e.target.value);
      syncUIWithState();
    });

    // Circadian Preset Tabs (#light)
    dom.presetCards.forEach((card, idx) => {
      card.addEventListener('click', () => {
        dom.presetCards.forEach((c) => {
          const active = c === card;
          c.classList.toggle('is-active', active);
          c.setAttribute('aria-selected', String(active));
        });

        dom.circadianPanel.setAttribute('aria-labelledby', card.id);

        const kelvin = Number(card.dataset.kelvin);
        const brightness = Number(card.dataset.brightness);
        const mode = card.dataset.mode;
        const x = Number(card.dataset.x);
        const y = Number(card.dataset.y);
        const rgb = kelvinToRGB255(kelvin);
        const cssRgb = `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;

        state.activeCircadianPreset = { kelvin, brightness, mode };

        dom.circadianTimeBadge.textContent = `${card.dataset.time} · ${card.dataset.title.toUpperCase()}`;
        dom.circadianLuxBadge.textContent = `Target: ${card.dataset.lux}`;
        dom.circadianTitle.textContent = `${card.dataset.title} · ${kelvin} K`;
        dom.circadianBody.textContent = card.dataset.desc;

        dom.circadianMarker.setAttribute('transform', `translate(${x}, ${y})`);
        dom.circadianMarkerCore.setAttribute('fill', cssRgb);
        dom.circadianMarkerHalo.setAttribute('fill', cssRgb);
      });

      card.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          e.preventDefault();
          const next = dom.presetCards[(idx + 1) % dom.presetCards.length];
          next.focus();
          next.click();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          e.preventDefault();
          const prev = dom.presetCards[(idx - 1 + dom.presetCards.length) % dom.presetCards.length];
          prev.focus();
          prev.click();
        }
      });
    });

    // Apply Circadian Preset to 3D Lamp
    dom.applyPresetBtn.addEventListener('click', () => {
      state.kelvin = state.activeCircadianPreset.kelvin;
      state.brightness = state.activeCircadianPreset.brightness;
      state.mode = state.activeCircadianPreset.mode;
      syncUIWithState();
      document.getElementById('configurator').scrollIntoView({
        behavior: state.reducedMotion ? 'auto' : 'smooth'
      });
    });

    // Pre-order Finish & Quantity Sync
    dom.orderFinish.addEventListener('change', (e) => {
      state.finish = e.target.value;
      syncUIWithState();
    });

    dom.orderQty.addEventListener('change', (e) => {
      state.quantity = Number(e.target.value);
      syncUIWithState();
    });

    // Pre-order Form Validation
    setupFormValidation();

    // Scroll Progress & Section Reveals
    setupScrollTracking();
  }

  /* ------------------------------------------------------------------------
     5. Scroll-Driven Exploded View Progress & Section Highlighting
     ------------------------------------------------------------------------ */
  function updateScrollDrivenState() {
    if (!dom.designSection) return;

    const vh = window.innerHeight || 800;
    const rect = dom.designSection.getBoundingClientRect();

    // Ramp explosion 0 -> 1 as #design enters viewport, hold through the 4 part cards,
    // and keep exploded until the bottom of #design scrolls off.
    const entryProgress = smoothstep(vh * 0.84, vh * 0.22, rect.top);
    const exitHold = smoothstep(vh * 0.08, vh * 0.48, rect.bottom);
    const target = entryProgress * exitHold;

    state.explodeTarget = target;
    if (state.reducedMotion) {
      state.explodeCurrent = target;
    }

    // Highlight whichever design step card is nearest the reading zone
    let bestIdx = 0;
    let bestDist = Infinity;
    const readingLine = vh * 0.56;
    dom.designSteps.forEach((stepEl, idx) => {
      const sRect = stepEl.getBoundingClientRect();
      const center = sRect.top + sRect.height * 0.5;
      const dist = Math.abs(center - readingLine);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });

    if (bestIdx !== state.activePartIndex) {
      state.activePartIndex = bestIdx;
      dom.designSteps.forEach((el, idx) => {
        el.classList.toggle('is-current', idx === bestIdx);
      });
    }

    // Update Exploded HUD Badge
    const pct = Math.round(target * 100);
    if (pct >= 6) {
      dom.explodedBadge.classList.add('is-visible');
      dom.explodedBadge.setAttribute('aria-hidden', 'false');
      dom.explodedBadgeText.textContent = `${PART_LABELS[state.activePartIndex]} · ${pct}%`;
    } else {
      dom.explodedBadge.classList.remove('is-visible');
      dom.explodedBadge.setAttribute('aria-hidden', 'true');
    }

    // Update active primary nav link
    const sections = ['configurator', 'design', 'light', 'specs'];
    let currentSectionId = 'configurator';
    for (const id of sections) {
      const el = document.getElementById(id);
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.top <= vh * 0.42) {
          currentSectionId = id;
        }
      }
    }
    dom.navLinks.forEach((link) => {
      link.classList.toggle('is-active', link.getAttribute('href') === `#${currentSectionId}`);
    });

    requestSceneWake();
  }

  function setupScrollTracking() {
    window.addEventListener('scroll', updateScrollDrivenState, { passive: true });
    window.addEventListener('resize', updateScrollDrivenState, { passive: true });

    // Reveal sections gently as they enter viewport
    if ('IntersectionObserver' in window && !state.reducedMotion) {
      const revealObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-revealed');
              revealObserver.unobserve(entry.target);
            }
          });
        },
        { threshold: 0.1 }
      );
      dom.revealSections.forEach((sec) => revealObserver.observe(sec));
    } else {
      dom.revealSections.forEach((sec) => sec.classList.add('is-revealed'));
    }

    updateScrollDrivenState();
  }

  /* ------------------------------------------------------------------------
     6. Accessible Client-Side Pre-Order Form Validation
     ------------------------------------------------------------------------ */
  function setupFormValidation() {
    const validators = [
      {
        input: dom.orderName,
        errorEl: document.getElementById('error-name'),
        validate: (el) => {
          const val = el.value.trim();
          if (!val) return 'Please enter your full name.';
          if (val.length < 2) return 'Name must be at least 2 characters.';
          return '';
        }
      },
      {
        input: dom.orderEmail,
        errorEl: document.getElementById('error-email'),
        validate: (el) => {
          const val = el.value.trim();
          if (!val) return 'Please enter an email address for your receipt.';
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val)) {
            return 'Please enter a valid email address (for example, name@domain.com).';
          }
          return '';
        }
      },
      {
        input: dom.orderAddress,
        errorEl: document.getElementById('error-address'),
        validate: (el) => {
          const val = el.value.trim();
          if (!val) return 'Please enter your street shipping address.';
          if (val.length < 5) return 'Please enter a complete street address.';
          return '';
        }
      },
      {
        input: dom.orderPostal,
        errorEl: document.getElementById('error-postal'),
        validate: (el) => {
          const val = el.value.trim();
          if (!val) return 'Please enter your city and postal code.';
          if (val.length < 3) return 'Please enter a valid city and postal code.';
          return '';
        }
      },
      {
        input: dom.orderPlug,
        errorEl: document.getElementById('error-plug'),
        validate: (el) => {
          if (!el.value) return 'Please choose a wall adapter plug region.';
          return '';
        }
      },
      {
        input: dom.orderTerms,
        errorEl: document.getElementById('error-terms'),
        validate: (el) => {
          if (!el.checked) return 'Please confirm the refundable Batch 01 reservation terms.';
          return '';
        }
      }
    ];

    function checkField(item) {
      const msg = item.validate(item.input);
      item.errorEl.textContent = msg;
      if (msg) {
        item.input.setAttribute('aria-invalid', 'true');
      } else {
        item.input.removeAttribute('aria-invalid');
      }
      return !msg;
    }

    validators.forEach((item) => {
      const eventType = item.input.type === 'checkbox' || item.input.tagName === 'SELECT' ? 'change' : 'blur';
      item.input.addEventListener(eventType, () => checkField(item));
      item.input.addEventListener('input', () => {
        if (item.input.getAttribute('aria-invalid') === 'true') {
          checkField(item);
        }
      });
    });

    dom.orderForm.addEventListener('submit', (e) => {
      e.preventDefault();
      let firstInvalid = null;

      validators.forEach((item) => {
        const valid = checkField(item);
        if (!valid && !firstInvalid) {
          firstInvalid = item.input;
        }
      });

      if (firstInvalid) {
        firstInvalid.focus();
        return;
      }

      // Valid submission: build confirmation receipt
      const finishInfo = FINISHES[state.finish];
      const modeTitle = state.mode === 'focus' ? 'Focus' : 'Ambient';
      const totalFormatted = `$${(state.quantity * UNIT_PRICE).toLocaleString('en-US')}`;
      const refNum = `LMN-01-${Math.floor(1000 + Math.random() * 9000)}`;

      dom.confirmRef.textContent = refNum;
      dom.confirmConfig.textContent = `${state.quantity} × ${finishInfo.name} · ${dom.orderPlug.value}`;
      dom.confirmLight.textContent = `${state.kelvin} K · ${state.brightness}% · ${modeTitle}`;
      dom.confirmTotal.textContent = totalFormatted;
      dom.confirmMessage.textContent = `Reserved for ${dom.orderName.value.trim()}. A calibration dossier has been prepared for ${dom.orderEmail.value.trim()}.`;

      dom.orderForm.hidden = true;
      dom.orderConfirmation.hidden = false;
      dom.orderConfirmation.focus();
    });

    dom.resetOrderBtn.addEventListener('click', () => {
      dom.orderConfirmation.hidden = true;
      dom.orderForm.hidden = false;
      dom.orderName.focus();
    });
  }

  /* ------------------------------------------------------------------------
     7. Procedural Textures for Three.js (Zero External Images)
     ------------------------------------------------------------------------ */
  function createWoodDeskTextures(THREE) {
    const size = 512;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size;
    colorCanvas.height = size;
    const ctx = colorCanvas.getContext('2d');

    // Warm architectural smoked-oak base
    ctx.fillStyle = '#3a2e24';
    ctx.fillRect(0, 0, size, size);

    // Subtle longitudinal wood grain fibers
    for (let y = 0; y < size; y++) {
      const wave = Math.sin(y * 0.045) * 8 + Math.sin(y * 0.13) * 3;
      const lum = Math.sin((y + wave) * 0.22) * 7 + Math.cos(y * 0.65) * 3;
      const r = clamp(Math.round(59 + lum), 38, 82);
      const g = clamp(Math.round(46 + lum * 0.78), 28, 66);
      const b = clamp(Math.round(35 + lum * 0.58), 20, 52);
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.fillRect(0, y, size, 1);
    }

    // Fine organic wood pores
    for (let i = 0; i < 1600; i++) {
      const x = (Math.sin(i * 12.9898) * 43758.5453 % 1 + 1) % 1 * size;
      const y = (Math.sin(i * 78.233) * 29432.1234 % 1 + 1) % 1 * size;
      const len = 10 + (i % 26);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(26, 19, 14, 0.22)' : 'rgba(92, 74, 57, 0.14)';
      ctx.fillRect(x, y, len, 1);
    }

    const colorTex = new THREE.CanvasTexture(colorCanvas);
    colorTex.colorSpace = THREE.SRGBColorSpace;
    colorTex.wrapS = THREE.RepeatWrapping;
    colorTex.wrapT = THREE.RepeatWrapping;
    colorTex.repeat.set(2.5, 2.0);
    colorTex.anisotropy = 4;

    return colorTex;
  }

  function createKnurlBumpTexture(THREE) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, 256, 64);

    for (let x = 0; x < 256; x += 4) {
      ctx.fillStyle = x % 8 === 0 ? '#dadada' : '#2b2b2b';
      ctx.fillRect(x, 4, 2, 56);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.repeat.set(3, 1);
    return tex;
  }

  function createPrismaticTexture(THREE) {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#b8b8b8';
    ctx.fillRect(0, 0, 256, 256);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    for (let r = 14; r < 126; r += 12) {
      ctx.beginPath();
      ctx.arc(128, 128, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    return tex;
  }

  function createBeamAlphaTexture(THREE) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');

    // Soft vertical fade at both ends so zero sharp rim appears at shade or desk
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    grad.addColorStop(0.12, 'rgba(255, 255, 255, 0.55)');
    grad.addColorStop(0.48, 'rgba(255, 255, 255, 0.22)');
    grad.addColorStop(0.85, 'rgba(255, 255, 255, 0.04)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');

    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 256);

    const tex = new THREE.CanvasTexture(canvas);
    return tex;
  }

  /* ------------------------------------------------------------------------
     8. Three.js 3D Lamp Configurator & Exploded-View Scene
     ------------------------------------------------------------------------ */
  async function initThreeScene() {
    let THREE;
    let OrbitControls;
    let RoomEnvironment;

    try {
      const [threeMod, controlsMod, envMod] = await Promise.all([
        import('three'),
        import('three/addons/controls/OrbitControls.js'),
        import('three/addons/environments/RoomEnvironment.js')
      ]);
      THREE = threeMod;
      OrbitControls = controlsMod.OrbitControls;
      RoomEnvironment = envMod.RoomEnvironment;
    } catch (err) {
      dom.webglFallback.hidden = false;
      return;
    }

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas: dom.canvas,
        antialias: true,
        powerPreference: 'high-performance'
      });
    } catch (err) {
      dom.webglFallback.hidden = false;
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x161412);
    scene.fog = new THREE.FogExp2(0x161412, 0.12);

    // Procedural Studio Reflections (zero external HDR assets)
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmremGenerator.fromScene(roomEnv, 0.03);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.42;
    roomEnv.dispose();
    pmremGenerator.dispose();

    // Camera & Accessible OrbitControls
    const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 25);
    const defaultCameraDir = new THREE.Vector3(1.52, 0.72, 1.88).normalize();
    const baseTarget = new THREE.Vector3(0.05, 0.46, 0.0);
    camera.position.copy(baseTarget).addScaledVector(defaultCameraDir, 2.48);

    const controls = new OrbitControls(camera, dom.canvas);
    controls.target.copy(baseTarget);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.enablePan = false;
    controls.enableZoom = false; // Never hijack page wheel/pinch scroll
    controls.minPolarAngle = 0.32;
    controls.maxPolarAngle = Math.PI * 0.485; // Stay cleanly above desk plane
    controls.rotateSpeed = 0.78;
    controls.update();

    // Keyboard rotation accessibility when canvas is focused
    dom.canvas.addEventListener('keydown', (e) => {
      const step = 0.14;
      const offset = camera.position.clone().sub(controls.target);
      const spherical = new THREE.Spherical().setFromVector3(offset);
      let handled = true;

      if (e.key === 'ArrowLeft') spherical.theta -= step;
      else if (e.key === 'ArrowRight') spherical.theta += step;
      else if (e.key === 'ArrowUp') spherical.phi = clamp(spherical.phi - step * 0.7, 0.35, Math.PI * 0.48);
      else if (e.key === 'ArrowDown') spherical.phi = clamp(spherical.phi + step * 0.7, 0.35, Math.PI * 0.48);
      else handled = false;

      if (handled) {
        e.preventDefault();
        offset.setFromSpherical(spherical);
        camera.position.copy(controls.target).add(offset);
        controls.update();
        requestSceneWake();
      }
    });

    /* ----------------------------------------------------------------------
       Materials Library
       ---------------------------------------------------------------------- */
    const woodColorTex = createWoodDeskTextures(THREE);
    const knurlTex = createKnurlBumpTexture(THREE);
    const prismTex = createPrismaticTexture(THREE);
    const beamAlphaTex = createBeamAlphaTexture(THREE);

    const initialFinish = FINISHES[state.finish];

    // Recolorable anodized body material (shared across base shell, twin spars, upper arm, shade)
    const bodyMat = new THREE.MeshStandardMaterial({
      color: initialFinish.hex,
      roughness: initialFinish.roughness,
      metalness: initialFinish.metalness,
      side: THREE.DoubleSide
    });

    // Machined metallic hardware (joints, counterweight, dial, pins)
    const jointMat = new THREE.MeshStandardMaterial({
      color: initialFinish.jointHex,
      roughness: 0.28,
      metalness: 0.84
    });

    const knurledMat = new THREE.MeshStandardMaterial({
      color: initialFinish.jointHex,
      roughness: 0.34,
      metalness: 0.82,
      bumpMap: knurlTex,
      bumpScale: 0.008
    });

    const ballastMat = new THREE.MeshStandardMaterial({
      color: 0x1f2022,
      roughness: 0.65,
      metalness: 0.75
    });

    const copperCoilMat = new THREE.MeshStandardMaterial({
      color: 0xb87344,
      roughness: 0.32,
      metalness: 0.88
    });

    const elastomerMat = new THREE.MeshStandardMaterial({
      color: 0x141414,
      roughness: 0.9,
      metalness: 0.05
    });

    const cordMat = new THREE.MeshStandardMaterial({
      color: 0x23211f,
      roughness: 0.85,
      metalness: 0.08
    });

    // Shade inner high-reflectance warm baffle
    const shadeInnerMat = new THREE.MeshStandardMaterial({
      color: 0xf5efe4,
      roughness: 0.55,
      metalness: 0.05,
      emissive: new THREE.Color(0xffcfa0),
      emissiveIntensity: 0.35,
      side: THREE.DoubleSide
    });

    // Glowing Bulb & Prismatic Optic Materials
    const bulbMat = new THREE.MeshStandardMaterial({
      color: 0xfffaf2,
      roughness: 0.18,
      metalness: 0.02,
      emissive: new THREE.Color(0xffd2a1),
      emissiveIntensity: 2.6
    });

    const diffuserMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.26,
      metalness: 0.0,
      transmission: 0.55,
      transparent: true,
      opacity: 0.86,
      bumpMap: prismTex,
      bumpScale: 0.004,
      emissive: new THREE.Color(0xffd2a1),
      emissiveIntensity: 0.55
    });

    const dialLedMat = new THREE.MeshBasicMaterial({
      color: 0xffd2a1
    });

    const beamMat = new THREE.MeshBasicMaterial({
      color: 0xffd2a1,
      alphaMap: beamAlphaTex,
      transparent: true,
      opacity: 0.075,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide
    });

    /* ----------------------------------------------------------------------
       Desk & Studio Room Environment (Receives Soft Shadows & Room Bounce)
       ---------------------------------------------------------------------- */
    const envGroup = new THREE.Group();
    scene.add(envGroup);

    // Architectural Smoked-Oak Desk Slab (top surface at y = 0)
    const deskMat = new THREE.MeshStandardMaterial({
      map: woodColorTex,
      roughness: 0.62,
      metalness: 0.05
    });
    const deskGeo = new THREE.CylinderGeometry(2.35, 2.35, 0.08, 64);
    const deskMesh = new THREE.Mesh(deskGeo, deskMat);
    deskMesh.position.set(0.05, -0.04, 0.0);
    deskMesh.receiveShadow = true;
    envGroup.add(deskMesh);

    // Seamless 360° Architectural Studio Cyclorama Backdrop (catches Ambient uplight wash!)
    const backdropMat = new THREE.MeshStandardMaterial({
      color: 0x23201d,
      roughness: 0.92,
      metalness: 0.0
    });
    const backdropGeo = new THREE.CylinderGeometry(4.4, 4.4, 5.2, 64, 1, true);
    const backdropMesh = new THREE.Mesh(backdropGeo, backdropMat);
    backdropMesh.position.set(0.0, 1.8, 0.0);
    backdropMesh.material.side = THREE.BackSide;
    backdropMesh.receiveShadow = true;
    envGroup.add(backdropMesh);

    // Minimalist Studio Props on Desk (Linen Sketchbook + Brass Stylus for scale & soft shadow play)
    const propsGroup = new THREE.Group();
    propsGroup.position.set(0.56, 0.0, 0.24);
    propsGroup.rotation.y = -0.28;
    envGroup.add(propsGroup);

    const bookCoverMat = new THREE.MeshStandardMaterial({ color: 0x262523, roughness: 0.82, metalness: 0.04 });
    const bookPaperMat = new THREE.MeshStandardMaterial({ color: 0xeae2d3, roughness: 0.78, metalness: 0.0 });
    const bookBottom = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.008, 0.44), bookCoverMat);
    bookBottom.position.y = 0.004;
    bookBottom.castShadow = true;
    bookBottom.receiveShadow = true;
    propsGroup.add(bookBottom);

    const bookPages = new THREE.Mesh(new THREE.BoxGeometry(0.325, 0.022, 0.425), bookPaperMat);
    bookPages.position.y = 0.019;
    bookPages.castShadow = true;
    bookPages.receiveShadow = true;
    propsGroup.add(bookPages);

    const bookTop = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.007, 0.44), bookCoverMat);
    bookTop.position.y = 0.0335;
    bookTop.castShadow = true;
    bookTop.receiveShadow = true;
    propsGroup.add(bookTop);

    const stylusMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0065, 0.0065, 0.26, 16),
      copperCoilMat
    );
    stylusMesh.rotation.z = Math.PI * 0.5;
    stylusMesh.rotation.y = 0.14;
    stylusMesh.position.set(-0.23, 0.0065, 0.04);
    stylusMesh.castShadow = true;
    propsGroup.add(stylusMesh);

    /* ----------------------------------------------------------------------
       Construct LUMEN Model 01 from Primitives (Articulated + Explodable)
       ---------------------------------------------------------------------- */
    const lampRoot = new THREE.Group();
    lampRoot.position.set(-0.18, 0.0, -0.02);
    scene.add(lampRoot);

    // Explodable sub-groups dictionary
    const ex = {};

    // --- PART 01: Base Assembly ---
    ex.footPad = new THREE.Group();
    lampRoot.add(ex.footPad);
    const footMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.25, 0.012, 48), elastomerMat);
    footMesh.position.y = 0.006;
    footMesh.castShadow = true;
    footMesh.receiveShadow = true;
    ex.footPad.add(footMesh);

    // Internal Cast-Iron Ballast Core + Copper Inductive Ring (Revealed in Exploded View!)
    ex.ballastCore = new THREE.Group();
    lampRoot.add(ex.ballastCore);
    const ballastCylinder = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.215, 0.032, 40), ballastMat);
    ballastCylinder.position.y = 0.026;
    ballastCylinder.castShadow = true;
    ex.ballastCore.add(ballastCylinder);

    const copperRing = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.009, 14, 40), copperCoilMat);
    copperRing.rotation.x = Math.PI * 0.5;
    copperRing.position.y = 0.044;
    ex.ballastCore.add(copperRing);

    // Chamfered Anodized Outer Base Shell (Wound bottom-to-top so outer & top normals face outward/+Y)
    ex.baseShell = new THREE.Group();
    lampRoot.add(ex.baseShell);
    const baseProfile = [
      new THREE.Vector2(0.242, 0.012),
      new THREE.Vector2(0.254, 0.012),
      new THREE.Vector2(0.252, 0.046),
      new THREE.Vector2(0.238, 0.058),
      new THREE.Vector2(0.0, 0.058)
    ];
    const baseShellGeo = new THREE.LatheGeometry(baseProfile, 56);
    const baseShellMesh = new THREE.Mesh(baseShellGeo, bodyMat);
    baseShellMesh.castShadow = true;
    baseShellMesh.receiveShadow = true;
    ex.baseShell.add(baseShellMesh);

    // Turret Riser on Base
    const turretMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.068, 28), bodyMat);
    turretMesh.position.set(-0.08, 0.084, 0.0);
    turretMesh.castShadow = true;
    turretMesh.receiveShadow = true;
    ex.baseShell.add(turretMesh);

    // Tactile Knurled Rotary Dial + Live Kelvin Status Micro-LED
    ex.rotaryDial = new THREE.Group();
    ex.rotaryDial.position.set(0.125, 0.058, 0.095);
    ex.baseShell.add(ex.rotaryDial);

    const dialBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.038, 0.005, 28), jointMat);
    dialBezel.position.y = 0.0025;
    ex.rotaryDial.add(dialBezel);

    const dialKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 32), knurledMat);
    dialKnob.position.y = 0.013;
    dialKnob.castShadow = true;
    ex.rotaryDial.add(dialKnob);

    const dialLed = new THREE.Mesh(new THREE.SphereGeometry(0.0045, 12, 12), dialLedMat);
    dialLed.position.set(0.048, 0.003, 0.0);
    ex.rotaryDial.add(dialLed);

    // --- PART 02: Base Joint & Twin-Spar Lower Arm ---
    const lowerJointOrigin = new THREE.Group();
    lowerJointOrigin.position.set(-0.08, 0.118, 0.0);
    ex.baseShell.add(lowerJointOrigin);

    const lowerPivotHub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.032, 0.032, 0.064, 28),
      jointMat
    );
    lowerPivotHub.rotation.x = Math.PI * 0.5;
    lowerPivotHub.castShadow = true;
    lowerJointOrigin.add(lowerPivotHub);

    // Exploding Left/Right Friction Tension Caps on Base Joint
    ex.lowerCapPosZ = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 24), knurledMat);
    ex.lowerCapPosZ.rotation.x = Math.PI * 0.5;
    ex.lowerCapPosZ.position.z = 0.038;
    lowerJointOrigin.add(ex.lowerCapPosZ);

    ex.lowerCapNegZ = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.012, 24), knurledMat);
    ex.lowerCapNegZ.rotation.x = Math.PI * 0.5;
    ex.lowerCapNegZ.position.z = -0.038;
    lowerJointOrigin.add(ex.lowerCapNegZ);

    // Lower Arm Pivot (Tilted slightly backward for poised architectural stance)
    const lowerArmPivot = new THREE.Group();
    lowerArmPivot.rotation.z = 0.34; // ~19.5 deg backward lean
    lowerJointOrigin.add(lowerArmPivot);

    ex.lowerArmLift = new THREE.Group();
    lowerArmPivot.add(ex.lowerArmLift);

    const lowerArmLength = 0.56;
    // Twin parallel extruded aluminum spars (separate slightly along Z in exploded view!)
    const sparGeo = new THREE.BoxGeometry(0.022, lowerArmLength, 0.013);
    ex.lowerSparFront = new THREE.Mesh(sparGeo, bodyMat);
    ex.lowerSparFront.position.set(0, lowerArmLength * 0.5, 0.021);
    ex.lowerSparFront.castShadow = true;
    ex.lowerSparFront.receiveShadow = true;
    ex.lowerArmLift.add(ex.lowerSparFront);

    ex.lowerSparBack = new THREE.Mesh(sparGeo, bodyMat);
    ex.lowerSparBack.position.set(0, lowerArmLength * 0.5, -0.021);
    ex.lowerSparBack.castShadow = true;
    ex.lowerSparBack.receiveShadow = true;
    ex.lowerArmLift.add(ex.lowerSparBack);

    // Central Braided Cable & Cross Spacers between twin spars
    const innerCord = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0045, 0.0045, lowerArmLength * 0.92, 12),
      cordMat
    );
    innerCord.position.set(0, lowerArmLength * 0.5, 0);
    ex.lowerArmLift.add(innerCord);

    for (const frac of [0.28, 0.72]) {
      const tiePin = new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.042, 12), jointMat);
      tiePin.rotation.x = Math.PI * 0.5;
      tiePin.position.set(0, lowerArmLength * frac, 0);
      ex.lowerArmLift.add(tiePin);
    }

    // --- Elbow Precision Friction Joint & Upper Cantilever Arm ---
    const elbowOrigin = new THREE.Group();
    elbowOrigin.position.set(0, lowerArmLength, 0);
    ex.lowerArmLift.add(elbowOrigin);

    const elbowHub = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.068, 28), jointMat);
    elbowHub.rotation.x = Math.PI * 0.5;
    elbowHub.castShadow = true;
    elbowOrigin.add(elbowHub);

    ex.elbowThumbwheel = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.015, 28), knurledMat);
    ex.elbowThumbwheel.rotation.x = Math.PI * 0.5;
    ex.elbowThumbwheel.position.z = 0.041;
    ex.elbowThumbwheel.castShadow = true;
    elbowOrigin.add(ex.elbowThumbwheel);

    const upperArmPivot = new THREE.Group();
    // Cantilevered forward over the desk center
    const upperBaseAngle = -1.56;
    upperArmPivot.rotation.z = upperBaseAngle;
    elbowOrigin.add(upperArmPivot);

    ex.upperArmLift = new THREE.Group();
    upperArmPivot.add(ex.upperArmLift);

    // Dorsal Counterweight Rod + Machined Counterweight Cylinder behind elbow
    ex.counterweight = new THREE.Group();
    ex.upperArmLift.add(ex.counterweight);

    const tailRod = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.13, 16), jointMat);
    tailRod.position.y = -0.065;
    tailRod.castShadow = true;
    ex.counterweight.add(tailRod);

    const tailMass = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.075, 28), knurledMat);
    tailMass.position.y = -0.135;
    tailMass.castShadow = true;
    ex.counterweight.add(tailMass);

    // Sleek Tapered Upper Boom
    const upperArmLength = 0.62;
    const upperSparFront = new THREE.Mesh(new THREE.BoxGeometry(0.02, upperArmLength, 0.012), bodyMat);
    upperSparFront.position.set(0, upperArmLength * 0.5, 0.017);
    upperSparFront.castShadow = true;
    upperSparFront.receiveShadow = true;
    ex.upperArmLift.add(upperSparFront);

    const upperSparBack = new THREE.Mesh(new THREE.BoxGeometry(0.02, upperArmLength, 0.012), bodyMat);
    upperSparBack.position.set(0, upperArmLength * 0.5, -0.017);
    upperSparBack.castShadow = true;
    upperSparBack.receiveShadow = true;
    ex.upperArmLift.add(upperSparBack);

    const upperBridge = new THREE.Mesh(new THREE.BoxGeometry(0.014, upperArmLength * 0.86, 0.024), bodyMat);
    upperBridge.position.set(0, upperArmLength * 0.5, 0);
    upperBridge.castShadow = true;
    ex.upperArmLift.add(upperBridge);

    // --- PART 03 & 04: Wrist Gimbal, Heatsink, Spun Shade, Bulb & Prismatic Optic ---
    const wristOrigin = new THREE.Group();
    wristOrigin.position.set(0, upperArmLength, 0);
    ex.upperArmLift.add(wristOrigin);

    const wristJoint = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.052, 24), jointMat);
    wristJoint.rotation.x = Math.PI * 0.5;
    wristJoint.castShadow = true;
    wristOrigin.add(wristJoint);

    // Shade Pivot: Animates smoothly between Focus (downward desk task cone) & Ambient (upward room wash)
    // Compensate lower+upper angles so angle 0 = straight vertical down in world space:
    // lowerArm (+0.34) + upperArm (-1.56) = -1.22 rad; adding +1.22 aligns local -Y with world -Y!
    const shadeNeutralAngle = 1.22;
    const FOCUS_SHADE_OFFSET = -0.14; // Poised downward onto desk center
    const AMBIENT_SHADE_OFFSET = 1.38; // Dramatic +79 deg tilt upward into indirect wall/ceiling wash!

    const shadePivot = new THREE.Group();
    shadePivot.rotation.z = shadeNeutralAngle + FOCUS_SHADE_OFFSET;
    wristOrigin.add(shadePivot);

    ex.shadeStack = new THREE.Group();
    shadePivot.add(ex.shadeStack);

    // Gimbal Neck Stem
    const neckStem = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.016, 0.048, 20), jointMat);
    neckStem.position.y = -0.022;
    neckStem.castShadow = true;
    ex.shadeStack.add(neckStem);

    // Acoustic/Thermal Radial Heatsink Crown (lifts upward in exploded view!)
    ex.heatsinkCrown = new THREE.Group();
    ex.heatsinkCrown.position.y = -0.052;
    ex.shadeStack.add(ex.heatsinkCrown);

    const crownCore = new THREE.Mesh(new THREE.CylinderGeometry(0.082, 0.098, 0.022, 36), jointMat);
    crownCore.castShadow = true;
    ex.heatsinkCrown.add(crownCore);

    // Radial cooling fins around crown
    const finGeo = new THREE.BoxGeometry(0.188, 0.026, 0.004);
    for (let i = 0; i < 9; i++) {
      const fin = new THREE.Mesh(finGeo, jointMat);
      fin.rotation.y = (i / 9) * Math.PI;
      ex.heatsinkCrown.add(fin);
    }

    // Thick-Walled Spun-Aluminum Outer Shade (LatheGeometry)
    ex.outerShade = new THREE.Group();
    ex.outerShade.position.y = -0.064;
    ex.shadeStack.add(ex.outerShade);

    const shadeOuterPoints = [
      new THREE.Vector2(0.02, -0.008),
      new THREE.Vector2(0.098, -0.014),
      new THREE.Vector2(0.156, -0.145),
      new THREE.Vector2(0.166, -0.145),
      new THREE.Vector2(0.169, -0.138),
      new THREE.Vector2(0.112, -0.012),
      new THREE.Vector2(0.098, 0.0),
      new THREE.Vector2(0.02, 0.0)
    ];
    const outerShadeMesh = new THREE.Mesh(new THREE.LatheGeometry(shadeOuterPoints, 56), bodyMat);
    outerShadeMesh.castShadow = true;
    outerShadeMesh.receiveShadow = true;
    ex.outerShade.add(outerShadeMesh);

    // Inner High-Reflectance Baffle Cone (clean clearance inside outer shell; separates downward in exploded view)
    ex.innerBaffle = new THREE.Group();
    ex.innerBaffle.position.y = -0.068;
    ex.shadeStack.add(ex.innerBaffle);

    const baffleGeo = new THREE.CylinderGeometry(0.088, 0.142, 0.118, 48, 1, true);
    const baffleMesh = new THREE.Mesh(baffleGeo, shadeInnerMat);
    baffleMesh.position.y = -0.066;
    ex.innerBaffle.add(baffleMesh);

    // Glowing Borosilicate Bulb Core (PART 04 — drops cleanly out in Exploded View!)
    ex.glowingBulb = new THREE.Group();
    ex.glowingBulb.position.y = -0.098;
    ex.shadeStack.add(ex.glowingBulb);

    const bulbSocket = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.024, 28), copperCoilMat);
    bulbSocket.position.y = 0.012;
    ex.glowingBulb.add(bulbSocket);

    const bulbDome = new THREE.Mesh(new THREE.SphereGeometry(0.052, 32, 24), bulbMat);
    bulbDome.scale.set(1.0, 0.78, 1.0);
    bulbDome.position.y = -0.014;
    ex.glowingBulb.add(bulbDome);

    const emitterRing = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.008, 14, 36), bulbMat);
    emitterRing.rotation.x = Math.PI * 0.5;
    emitterRing.position.y = -0.016;
    ex.glowingBulb.add(emitterRing);

    // Micro-Prismatic Honeycomb Diffuser & Machined Retaining Bezel
    ex.diffuserOptic = new THREE.Group();
    ex.diffuserOptic.position.y = -0.175;
    ex.shadeStack.add(ex.diffuserOptic);

    const diffuserDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.138, 0.138, 0.008, 44), diffuserMat);
    ex.diffuserOptic.add(diffuserDisc);

    const opticBezel = new THREE.Mesh(new THREE.TorusGeometry(0.141, 0.005, 12, 48), jointMat);
    opticBezel.rotation.x = Math.PI * 0.5;
    ex.diffuserOptic.add(opticBezel);

    // Subtle Atmospheric Light Frustum starting directly at the shade aperture
    const beamConeGeo = new THREE.CylinderGeometry(0.136, 0.39, 0.62, 48, 1, true);
    const beamCone = new THREE.Mesh(beamConeGeo, beamMat);
    beamCone.position.y = -0.49;
    ex.shadeStack.add(beamCone);

    // Precision CAD Exploded-View Axis Guide Lines (fade in smoothly on scroll into #design)
    const cadLineMat = new THREE.LineBasicMaterial({
      color: 0xe5a95c,
      transparent: true,
      opacity: 0.0
    });
    const baseAxisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.01, 0),
      new THREE.Vector3(0, 0.34, 0)
    ]);
    const baseAxisLine = new THREE.Line(baseAxisGeo, cadLineMat);
    lampRoot.add(baseAxisLine);

    const shadeAxisGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.14, 0),
      new THREE.Vector3(0, -0.56, 0)
    ]);
    const shadeAxisLine = new THREE.Line(shadeAxisGeo, cadLineMat);
    ex.shadeStack.add(shadeAxisLine);

    /* ----------------------------------------------------------------------
       Scene Lighting Rig (Lamp SpotLight + Bulb Fill + Room Ambient & Bounce)
       ---------------------------------------------------------------------- */
    // 1. Primary Lamp SpotLight mounted inside shade, casting soft shadows on desk & props
    const lampSpotLight = new THREE.SpotLight(0xffd6a6, 9.5, 4.8, 0.72, 0.68, 1.65);
    lampSpotLight.position.set(0, -0.11, 0);
    lampSpotLight.castShadow = true;
    lampSpotLight.shadow.mapSize.width = 1024;
    lampSpotLight.shadow.mapSize.height = 1024;
    lampSpotLight.shadow.camera.near = 0.12;
    lampSpotLight.shadow.camera.far = 4.2;
    lampSpotLight.shadow.bias = -0.0004;
    lampSpotLight.shadow.radius = 4.5; // Crisp near contact, soft penumbra on desk

    const lampSpotTarget = new THREE.Object3D();
    lampSpotTarget.position.set(0, -1.2, 0);
    ex.shadeStack.add(lampSpotLight);
    ex.shadeStack.add(lampSpotTarget);
    lampSpotLight.target = lampSpotTarget;

    // 2. Local Warm Bulb PointLight inside Shade
    const bulbFillLight = new THREE.PointLight(0xffd6a6, 1.4, 2.2, 1.8);
    bulbFillLight.position.set(0, -0.18, 0);
    ex.shadeStack.add(bulbFillLight);

    // 3. Room Ambient Hemisphere Light (tints & scales with Kelvin + Brightness!)
    const roomHemiLight = new THREE.HemisphereLight(0xffe9cf, 0x221d18, 0.62);
    scene.add(roomHemiLight);

    // 4. Studio Key / Architectural Rim Light (subtle soft sculptural definition + soft secondary shadow)
    const studioKeyLight = new THREE.DirectionalLight(0xf6efe6, 0.72);
    studioKeyLight.position.set(-1.6, 2.6, 1.8);
    studioKeyLight.castShadow = true;
    studioKeyLight.shadow.mapSize.width = 1024;
    studioKeyLight.shadow.mapSize.height = 1024;
    studioKeyLight.shadow.camera.near = 0.5;
    studioKeyLight.shadow.camera.far = 7.5;
    studioKeyLight.shadow.camera.left = -1.6;
    studioKeyLight.shadow.camera.right = 1.6;
    studioKeyLight.shadow.camera.top = 1.6;
    studioKeyLight.shadow.camera.bottom = -1.6;
    studioKeyLight.shadow.bias = -0.0005;
    studioKeyLight.shadow.radius = 5.0;
    scene.add(studioKeyLight);

    // 5. Indirect Room Wall/Ceiling Bounce Light (amplified in Ambient Mode!)
    const roomBounceLight = new THREE.PointLight(0xffd6a6, 1.2, 6.5, 1.5);
    roomBounceLight.position.set(0.15, 1.85, -0.85);
    scene.add(roomBounceLight);

    /* ----------------------------------------------------------------------
       Reset Camera Handler & Responsive Resize
       ---------------------------------------------------------------------- */
    let resettingCamera = false;

    dom.resetCameraBtn.addEventListener('click', () => {
      resettingCamera = true;
      requestSceneWake();
    });

    function resizeRenderer() {
      const rect = dom.canvasShell.getBoundingClientRect();
      const width = Math.max(1, Math.floor(rect.width));
      const height = Math.max(1, Math.floor(rect.height));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      requestSceneWake();
    }

    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(() => resizeRenderer());
      ro.observe(dom.canvasShell);
    } else {
      window.addEventListener('resize', resizeRenderer);
    }
    resizeRenderer();

    /* ----------------------------------------------------------------------
       Animation Loop (Interpolates Finish, Shade Mode, Lighting & Explosion)
       ---------------------------------------------------------------------- */
    const targetBodyColor = new THREE.Color();
    const targetJointColor = new THREE.Color();
    const lightColor = new THREE.Color();
    const roomSkyColor = new THREE.Color();
    const neutralSky = new THREE.Color(0xdad6cf);
    const baseBackdropColor = new THREE.Color(0x1b1917);
    const currentBackdropColor = new THREE.Color();

    let currentShadeOffset = FOCUS_SHADE_OFFSET;
    let currentUpperLiftAngle = 0;
    let currentAmbientMix = 0;
    let isCanvasVisible = true;
    let rafId = null;

    if ('IntersectionObserver' in window) {
      const visObserver = new IntersectionObserver(
        (entries) => {
          isCanvasVisible = entries[0]?.isIntersecting ?? true;
          if (isCanvasVisible) requestSceneWake();
        },
        { threshold: 0.01 }
      );
      visObserver.observe(dom.canvasShell);
    }

    function applyExplodedOffsets(e) {
      // e in [0..1]
      ex.footPad.position.y = -0.04 * e;
      ex.ballastCore.position.y = 0.055 * e;
      ex.baseShell.position.y = 0.175 * e;
      ex.rotaryDial.position.y = 0.058 + 0.095 * e;

      ex.lowerCapPosZ.position.z = 0.038 + 0.11 * e;
      ex.lowerCapNegZ.position.z = -0.038 - 0.11 * e;

      ex.lowerArmLift.position.y = 0.08 * e;
      ex.lowerSparFront.position.z = 0.021 + 0.042 * e;
      ex.lowerSparBack.position.z = -0.021 - 0.042 * e;

      ex.elbowThumbwheel.position.z = 0.041 + 0.12 * e;
      ex.counterweight.position.y = -0.11 * e;
      ex.upperArmLift.position.y = 0.11 * e;

      ex.shadeStack.position.y = 0.08 * e;
      ex.heatsinkCrown.position.y = -0.052 + 0.15 * e;
      ex.outerShade.position.y = -0.064 + 0.02 * e;
      ex.innerBaffle.position.y = -0.068 - 0.105 * e;
      ex.glowingBulb.position.y = -0.098 - 0.23 * e;
      ex.diffuserOptic.position.y = -0.175 - 0.35 * e;

      cadLineMat.opacity = 0.42 * e;
    }

    function renderFrame() {
      rafId = null;
      if (!isCanvasVisible) return;

      const damp = state.reducedMotion ? 1.0 : 0.1;
      const fastDamp = state.reducedMotion ? 1.0 : 0.14;

      // 1. Finish Recolouring
      const fin = FINISHES[state.finish];
      targetBodyColor.setHex(fin.hex);
      targetJointColor.setHex(fin.jointHex);
      bodyMat.color.lerp(targetBodyColor, fastDamp);
      bodyMat.roughness += (fin.roughness - bodyMat.roughness) * fastDamp;
      bodyMat.metalness += (fin.metalness - bodyMat.metalness) * fastDamp;
      jointMat.color.lerp(targetJointColor, fastDamp);
      knurledMat.color.lerp(targetJointColor, fastDamp);

      // 2. Focus vs Ambient Shade Posture Animation
      const targetAmbientMix = state.mode === 'ambient' ? 1.0 : 0.0;
      currentAmbientMix += (targetAmbientMix - currentAmbientMix) * damp;

      // Ease-back towards neutral slightly during full exploded view so shade parts frame cleanly
      const explodeEase = state.explodeCurrent;
      const desiredShadeOffset =
        (FOCUS_SHADE_OFFSET + (AMBIENT_SHADE_OFFSET - FOCUS_SHADE_OFFSET) * currentAmbientMix) *
        (1 - explodeEase * 0.65);
      const desiredUpperOffset = 0.08 * currentAmbientMix * (1 - explodeEase * 0.5);

      currentShadeOffset += (desiredShadeOffset - currentShadeOffset) * damp;
      currentUpperLiftAngle += (desiredUpperOffset - currentUpperLiftAngle) * damp;

      shadePivot.rotation.z = shadeNeutralAngle + currentShadeOffset;
      upperArmPivot.rotation.z = upperBaseAngle + currentUpperLiftAngle;

      // 3. Scroll-Driven Exploded View Interpolation & Camera Framing
      state.explodeCurrent += (state.explodeTarget - state.explodeCurrent) * damp;
      if (Math.abs(state.explodeTarget - state.explodeCurrent) < 0.0005) {
        state.explodeCurrent = state.explodeTarget;
      }
      applyExplodedOffsets(state.explodeCurrent);

      // Gently frame taller silhouette on narrow viewports or during exploded view
      const isCompact = dom.canvasShell.clientWidth < 520;
      const targetLookY = (isCompact ? 0.44 : 0.46) + state.explodeCurrent * (isCompact ? 0.28 : 0.2);
      const desiredDist = (isCompact ? 2.86 : 2.48) + state.explodeCurrent * (isCompact ? 0.82 : 0.44);

      controls.target.y += (targetLookY - controls.target.y) * damp;

      const camOffset = camera.position.clone().sub(controls.target);
      if (resettingCamera) {
        const goalOffset = defaultCameraDir.clone().multiplyScalar(desiredDist);
        camOffset.lerp(goalOffset, state.reducedMotion ? 1.0 : 0.15);
        if (camOffset.distanceTo(goalOffset) < 0.015) {
          resettingCamera = false;
        }
      } else {
        const curLen = camOffset.length() || desiredDist;
        camOffset.setLength(curLen + (desiredDist - curLen) * damp);
      }
      camera.position.copy(controls.target).add(camOffset);

      // 4. Kelvin Colour Temperature & Brightness -> Lamp + Room Lighting
      const rgb = kelvinToRGB255(state.kelvin);
      lightColor.setRGB(rgb.r / 255, rgb.g / 255, rgb.b / 255, THREE.SRGBColorSpace);

      const bNorm = state.brightness / 100; // 0.0 .. 1.0
      const bCurved = Math.pow(bNorm, 1.35);

      // Lamp primary directional beam & local bulb glow
      lampSpotLight.color.copy(lightColor);
      lampSpotLight.angle = 0.72 + currentAmbientMix * 0.28;
      lampSpotLight.penumbra = 0.68 + currentAmbientMix * 0.22;
      lampSpotLight.intensity = bCurved * (11.5 - currentAmbientMix * 2.5);

      bulbFillLight.color.copy(lightColor);
      bulbFillLight.intensity = bCurved * 2.1;

      bulbMat.emissive.copy(lightColor);
      bulbMat.emissiveIntensity = 0.08 + bCurved * 3.1;

      diffuserMat.emissive.copy(lightColor);
      diffuserMat.emissiveIntensity = 0.02 + bCurved * 0.75;

      shadeInnerMat.emissive.copy(lightColor);
      shadeInnerMat.emissiveIntensity = bCurved * 0.45;

      dialLedMat.color.copy(lightColor).multiplyScalar(0.28 + bNorm * 0.72);

      beamMat.color.copy(lightColor);
      beamMat.opacity = bCurved * (0.032 - state.explodeCurrent * 0.028);
      beamCone.visible = beamMat.opacity > 0.003;

      // Room ambient & wall bounce lighting reactive to Kelvin + Brightness + Focus/Ambient
      roomSkyColor.copy(neutralSky).lerp(lightColor, 0.58);
      roomHemiLight.color.copy(roomSkyColor);
      roomHemiLight.intensity = 0.22 + bNorm * (0.58 + currentAmbientMix * 0.26);

      studioKeyLight.intensity = 0.34 + bNorm * 0.52;
      scene.environmentIntensity = 0.22 + bNorm * 0.32;

      roomBounceLight.color.copy(lightColor);
      roomBounceLight.intensity = bCurved * (0.85 + currentAmbientMix * 3.1);

      currentBackdropColor
        .copy(baseBackdropColor)
        .lerp(lightColor, bCurved * (0.06 + currentAmbientMix * 0.12));
      backdropMat.color.copy(currentBackdropColor);

      const controlsMoving = controls.update();
      renderer.render(scene, camera);

      // Keep animating smoothly while transitions settle, then idle cleanly to save laptop battery
      const colorDelta =
        Math.abs(bodyMat.color.r - targetBodyColor.r) +
        Math.abs(bodyMat.color.g - targetBodyColor.g) +
        Math.abs(bodyMat.color.b - targetBodyColor.b);

      const stillSettling =
        controlsMoving ||
        resettingCamera ||
        Math.abs(targetAmbientMix - currentAmbientMix) > 0.002 ||
        Math.abs(desiredShadeOffset - currentShadeOffset) > 0.002 ||
        Math.abs(state.explodeTarget - state.explodeCurrent) > 0.001 ||
        colorDelta > 0.002;

      if (stillSettling) {
        rafId = requestAnimationFrame(renderFrame);
      }
    }

    requestSceneWake = function wakeLoop() {
      if (rafId === null && isCanvasVisible) {
        rafId = requestAnimationFrame(renderFrame);
      }
    };

    controls.addEventListener('change', requestSceneWake);
    controls.addEventListener('start', requestSceneWake);

    requestSceneWake();
  }

  /* ------------------------------------------------------------------------
     9. Boot Application
     ------------------------------------------------------------------------ */
  bindUIEvents();
  syncUIWithState();
  initThreeScene();
})();
