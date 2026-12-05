/* ==========================================================================
   ORBITAL — Sovereign Space Tourism
   main.js · Three.js Procedural Planet + Scroll Camera Rig + UI & Validation
   ========================================================================== */

(function () {
  'use strict';

  document.documentElement.classList.add('js-enabled');

  /* ------------------------------------------------------------------------
     Domain Data — Fictional Destinations & Suite Tiers
     ------------------------------------------------------------------------ */
  const DESTINATIONS = {
    aurelia: {
      id: 'aurelia',
      code: 'LEO',
      shortName: 'Aurelia Ring',
      fullName: 'Aurelia Ring Sanctuary',
      apogee: '420 KM',
      period: '92.8 MIN',
      incl: '51.6° N/S',
      duration: '4 DAYS',
      flightCode: 'ORB-27A',
      orbitIndex: 0,
      allowedTiers: ['horizon', 'zenith', 'sovereign']
    },
    caelum: {
      id: 'caelum',
      code: 'HEO',
      shortName: 'Caelum Conservatory',
      fullName: 'Caelum High-Orbit Conservatory',
      apogee: '12,400 KM',
      period: '7.1 HOURS',
      incl: '28.5° EQ',
      duration: '6 DAYS',
      flightCode: 'ORB-27C',
      orbitIndex: 1,
      allowedTiers: ['zenith', 'sovereign']
    },
    selene: {
      id: 'selene',
      code: 'LUN',
      shortName: 'Selene Free-Return',
      fullName: 'Selene Cislunar Loop',
      apogee: '384,400 KM',
      period: '192 HOURS',
      incl: 'FREE-RETURN',
      duration: '8 DAYS',
      flightCode: 'ORB-27S',
      orbitIndex: 2,
      allowedTiers: ['zenith', 'sovereign']
    },
    lagrange: {
      id: 'lagrange',
      code: 'L2',
      shortName: 'Lagrange L2 Vault',
      fullName: 'Lagrange L2 Deep-Field Charter',
      apogee: '1,500,000 KM',
      period: 'HALO EQUILIBRIUM',
      incl: 'ECLIPTIC L2',
      duration: '14 DAYS',
      flightCode: 'ORB-27L',
      orbitIndex: 3,
      allowedTiers: ['sovereign']
    }
  };

  const TIERS = {
    horizon: {
      id: 'horizon',
      name: 'Horizon Cabin',
      price: 285000,
      perCraft: false
    },
    zenith: {
      id: 'zenith',
      name: 'Zenith Suite',
      price: 640000,
      perCraft: false
    },
    sovereign: {
      id: 'sovereign',
      name: 'Sovereign Charter',
      price: 2400000,
      perCraft: true
    }
  };

  /* ------------------------------------------------------------------------
     Shared Application & Motion State
     ------------------------------------------------------------------------ */
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  const appState = {
    reducedMotion: motionQuery.matches,
    selectedOrbitIndex: 0,
    scrollStage: 0,        // Continuous stage 0..4 mapped across Hero + 4 sections
    targetStage: 0,
    globalScrollRatio: 0,  // 0..1 overall page scroll
    pointerX: 0,           // Normalized -1..1
    pointerY: 0,
    smoothPointerX: 0,
    smoothPointerY: 0,
    pageHidden: document.hidden
  };

  motionQuery.addEventListener('change', (e) => {
    appState.reducedMotion = e.matches;
    if (appState.reducedMotion) {
      appState.pointerX = 0;
      appState.pointerY = 0;
      appState.smoothPointerX = 0;
      appState.smoothPointerY = 0;
      document.querySelectorAll('.reveal').forEach((el) => el.classList.add('is-visible'));
    }
  });

  document.addEventListener('visibilitychange', () => {
    appState.pageHidden = document.hidden;
  });

  /* ------------------------------------------------------------------------
     Utility Helpers
     ------------------------------------------------------------------------ */
  function clamp(val, min, max) {
    return Math.min(Math.max(val, min), max);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep01(t) {
    const x = clamp(t, 0, 1);
    return x * x * (3 - 2 * x);
  }

  function formatUSD(amount) {
    return '$' + Math.round(amount).toLocaleString('en-US');
  }

  /* ------------------------------------------------------------------------
     Scroll Metrics & Section-Aware Camera Stage Calculation
     ------------------------------------------------------------------------ */
  const stageSections = [];
  const hudBar = document.getElementById('hud-progress-bar');
  const hudRegime = document.getElementById('hud-regime');
  const hudAltitude = document.getElementById('hud-altitude');
  const headerCoords = document.getElementById('header-coords');
  const siteHeader = document.getElementById('site-header');
  const navLinks = Array.from(document.querySelectorAll('.nav-link[data-nav]'));

  const STAGE_TELEMETRY = [
    { regime: 'LEO INSERTION', altKm: 420, coords: 'INCL 51.6° · 7.66 KM/S' },
    { regime: 'ORBITAL SURVEY', altKm: 12400, coords: 'INCL 28.5° · 4.72 KM/S' },
    { regime: 'CUPOLA GRAZE', altKm: 390, coords: 'NADIR LOCK · 7.68 KM/S' },
    { regime: 'ZENITH APOGEE', altKm: 384400, coords: 'CISLUNAR · 1.02 KM/S' },
    { regime: 'MANIFEST DOCK', altKm: 420, coords: 'PORT MERIDIANA · READY' }
  ];

  function collectSections() {
    stageSections.length = 0;
    document.querySelectorAll('[data-camera-stage]').forEach((sec) => {
      stageSections.push({
        el: sec,
        id: sec.id,
        stage: Number(sec.dataset.cameraStage) || 0,
        top: 0
      });
    });
    measureSectionPositions();
  }

  function measureSectionPositions() {
    const scrollY = window.scrollY || window.pageYOffset || 0;
    stageSections.forEach((item) => {
      const rect = item.el.getBoundingClientRect();
      item.top = rect.top + scrollY;
    });
  }

  function updateScrollState() {
    const scrollY = window.scrollY || window.pageYOffset || 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    appState.globalScrollRatio = clamp(scrollY / maxScroll, 0, 1);

    if (siteHeader) {
      siteHeader.classList.toggle('is-scrolled', scrollY > 24);
    }

    // Compute continuous camera stage (0..4) anchored to each section's scroll offset
    const headerOffset = 88;
    const anchorY = scrollY + headerOffset;
    let computedStage = 0;

    if (stageSections.length > 0 && scrollY > 4) {
      if (anchorY <= stageSections[0].top + headerOffset) {
        computedStage = 0;
      } else {
        const lastIdx = stageSections.length - 1;
        if (anchorY >= stageSections[lastIdx].top) {
          computedStage = stageSections[lastIdx].stage;
        } else {
          for (let i = 0; i < lastIdx; i++) {
            const currTop = i === 0 ? 0 : stageSections[i].top;
            const nextTop = stageSections[i + 1].top;
            if (anchorY >= currTop && anchorY < nextTop) {
              const span = Math.max(1, nextTop - currTop);
              const localT = clamp((anchorY - currTop) / span, 0, 1);
              computedStage = lerp(stageSections[i].stage, stageSections[i + 1].stage, localT);
              break;
            }
          }
        }
      }
    }

    appState.targetStage = computedStage;
    if (appState.reducedMotion) {
      appState.scrollStage = computedStage;
    }

    // Update active navigation link
    let activeId = '';
    const spyOffset = scrollY + window.innerHeight * 0.36;
    for (let i = 0; i < stageSections.length; i++) {
      if (spyOffset >= stageSections[i].top) {
        activeId = stageSections[i].id;
      }
    }
    navLinks.forEach((link) => {
      link.classList.toggle('is-active', link.dataset.nav === activeId);
    });

    // Update Telemetry HUD
    const stageIdx = clamp(Math.round(computedStage), 0, STAGE_TELEMETRY.length - 1);
    const lowIdx = clamp(Math.floor(computedStage), 0, STAGE_TELEMETRY.length - 1);
    const highIdx = clamp(Math.ceil(computedStage), 0, STAGE_TELEMETRY.length - 1);
    const frac = computedStage - lowIdx;
    const interpolatedAlt = Math.round(
      lerp(STAGE_TELEMETRY[lowIdx].altKm, STAGE_TELEMETRY[highIdx].altKm, smoothstep01(frac))
    );

    if (hudBar) {
      hudBar.style.width = `${Math.round(appState.globalScrollRatio * 100)}%`;
    }
    if (hudRegime) {
      hudRegime.textContent = STAGE_TELEMETRY[stageIdx].regime;
    }
    if (hudAltitude) {
      hudAltitude.textContent = `ALT ${interpolatedAlt.toLocaleString('en-US')} KM`;
    }
    if (headerCoords) {
      headerCoords.textContent = STAGE_TELEMETRY[stageIdx].coords;
    }
  }

  /* ------------------------------------------------------------------------
     UI Interactions — Mobile Drawer, Reveal Observer, Destination & Pricing
     ------------------------------------------------------------------------ */
  function initUI() {
    collectSections();
    updateScrollState();

    window.addEventListener('scroll', updateScrollState, { passive: true });
    window.addEventListener('resize', () => {
      measureSectionPositions();
      updateScrollState();
    });

    // Pointer tracking for subtle 3D parallax
    window.addEventListener(
      'pointermove',
      (e) => {
        if (appState.reducedMotion || e.pointerType === 'touch') return;
        appState.pointerX = (e.clientX / window.innerWidth) * 2 - 1;
        appState.pointerY = (e.clientY / window.innerHeight) * 2 - 1;
      },
      { passive: true }
    );

    // Mobile Navigation Menu
    const menuBtn = document.getElementById('mobile-menu-btn');
    const mobileDrawer = document.getElementById('mobile-drawer');

    function closeMobileMenu() {
      if (!menuBtn || !mobileDrawer) return;
      menuBtn.setAttribute('aria-expanded', 'false');
      mobileDrawer.hidden = true;
    }

    if (menuBtn && mobileDrawer) {
      menuBtn.addEventListener('click', () => {
        const isOpen = menuBtn.getAttribute('aria-expanded') === 'true';
        menuBtn.setAttribute('aria-expanded', String(!isOpen));
        mobileDrawer.hidden = isOpen;
      });

      mobileDrawer.querySelectorAll('a').forEach((link) => {
        link.addEventListener('click', closeMobileMenu);
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && menuBtn.getAttribute('aria-expanded') === 'true') {
          closeMobileMenu();
          menuBtn.focus();
        }
      });

      window.addEventListener('resize', () => {
        if (window.innerWidth > 860) closeMobileMenu();
      });
    }

    // Progressive Scroll Reveal Observer
    const revealEls = document.querySelectorAll('.reveal');
    if (appState.reducedMotion || !('IntersectionObserver' in window)) {
      revealEls.forEach((el) => el.classList.add('is-visible'));
    } else {
      const observer = new IntersectionObserver(
        (entries, obs) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting) {
              entry.target.classList.add('is-visible');
              obs.unobserve(entry.target);
            }
          });
        },
        { rootMargin: '0px 0px -8% 0px', threshold: 0.08 }
      );
      revealEls.forEach((el) => observer.observe(el));
    }

    // Destination Selection & Telemetry Console Sync
    const destCards = Array.from(document.querySelectorAll('.dest-card'));
    const activeNameEl = document.getElementById('active-dest-name');
    const activeApogeeEl = document.getElementById('active-dest-apogee');
    const activePeriodEl = document.getElementById('active-dest-period');
    const activeInclEl = document.getElementById('active-dest-incl');
    const activeDurationEl = document.getElementById('active-dest-duration');

    function activateDestinationCard(destId) {
      const info = DESTINATIONS[destId];
      if (!info) return;

      appState.selectedOrbitIndex = info.orbitIndex;

      if (activeNameEl) activeNameEl.textContent = info.fullName;
      if (activeApogeeEl) activeApogeeEl.textContent = info.apogee;
      if (activePeriodEl) activePeriodEl.textContent = info.period;
      if (activeInclEl) activeInclEl.textContent = info.incl;
      if (activeDurationEl) activeDurationEl.textContent = info.duration;

      destCards.forEach((card) => {
        const match = card.dataset.destId === destId;
        card.classList.toggle('is-selected', match);
        const btn = card.querySelector('.dest-focus-btn');
        if (btn) btn.setAttribute('aria-pressed', String(match));
      });
    }

    destCards.forEach((card) => {
      const destId = card.dataset.destId;
      const focusBtn = card.querySelector('[data-select-dest]');
      const bookBtn = card.querySelector('[data-book-dest]');

      if (focusBtn) {
        focusBtn.addEventListener('click', () => activateDestinationCard(destId));
      }

      card.addEventListener('click', (e) => {
        if (e.target.closest('button, a')) return;
        activateDestinationCard(destId);
      });

      if (bookBtn) {
        bookBtn.addEventListener('click', () => {
          activateDestinationCard(destId);
          applyBookingSelection({ destination: destId, scrollToForm: true });
        });
      }
    });

    // Pricing Tier Selection Buttons
    document.querySelectorAll('[data-select-tier]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tierId = btn.dataset.selectTier;
        applyBookingSelection({ tier: tierId, scrollToForm: true });
      });
    });

    initBookingForm(activateDestinationCard);
  }

  /* ------------------------------------------------------------------------
     Booking Form, Tariff Reconciliation & Client-Side Validation
     ------------------------------------------------------------------------ */
  let applyBookingSelection = function () {};

  function initBookingForm(syncDestinationCard) {
    const form = document.getElementById('booking-form');
    const confirmBox = document.getElementById('booking-confirmation');
    const resetBtn = document.getElementById('reset-booking-btn');
    const statusBanner = document.getElementById('form-status-banner');

    if (!form) return;

    const nameInput = document.getElementById('passenger-name');
    const emailInput = document.getElementById('passenger-email');
    const phoneInput = document.getElementById('passenger-phone');
    const windowSelect = document.getElementById('launch-window');
    const destSelect = document.getElementById('destination-select');
    const tierSelect = document.getElementById('tier-select');
    const seatInput = document.getElementById('seat-count');
    const seatDecBtn = document.getElementById('seat-dec');
    const seatIncBtn = document.getElementById('seat-inc');
    const notesInput = document.getElementById('mission-notes');
    const notesCounter = document.getElementById('notes-counter');
    const consentInput = document.getElementById('medical-consent');

    // Boarding Pass Live Summary Elements
    const sumFlightCode = document.getElementById('summary-flight-code');
    const sumDestCode = document.getElementById('summary-dest-code');
    const sumDestName = document.getElementById('summary-dest-name');
    const sumPassenger = document.getElementById('summary-passenger');
    const sumTier = document.getElementById('summary-tier');
    const sumWindow = document.getElementById('summary-window');
    const sumSeats = document.getElementById('summary-seats');
    const sumTotal = document.getElementById('summary-total');
    const sumDeposit = document.getElementById('summary-deposit');
    const sumNote = document.getElementById('summary-note');

    function setFieldError(inputEl, errorId, message) {
      const errEl = document.getElementById(errorId);
      if (message) {
        inputEl.setAttribute('aria-invalid', 'true');
        if (errEl) errEl.textContent = message;
        return false;
      }
      inputEl.removeAttribute('aria-invalid');
      if (errEl) errEl.textContent = '';
      return true;
    }

    function validateName() {
      const val = nameInput.value.trim();
      if (!val) {
        return setFieldError(nameInput, 'error-passenger-name', 'Please enter your full legal name.');
      }
      if (val.length < 2 || !/[A-Za-zÀ-ÖØ-öø-ÿ]/.test(val)) {
        return setFieldError(nameInput, 'error-passenger-name', 'Enter at least 2 alphabetic characters.');
      }
      return setFieldError(nameInput, 'error-passenger-name', '');
    }

    function validateEmail() {
      const val = emailInput.value.trim();
      if (!val) {
        return setFieldError(emailInput, 'error-passenger-email', 'Please provide an email address for your dossier.');
      }
      const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
      if (!emailPattern.test(val)) {
        return setFieldError(emailInput, 'error-passenger-email', 'Enter a valid email address (e.g. name@domain.com).');
      }
      return setFieldError(emailInput, 'error-passenger-email', '');
    }

    function validatePhone() {
      const val = phoneInput.value.trim();
      if (!val) {
        return setFieldError(phoneInput, 'error-passenger-phone', 'Please enter a direct or satellite telephone number.');
      }
      const digits = val.replace(/\D/g, '');
      if (!/^[+\d\s().-]+$/.test(val) || digits.length < 7 || digits.length > 16) {
        return setFieldError(phoneInput, 'error-passenger-phone', 'Enter a valid phone number (7 to 16 digits).');
      }
      return setFieldError(phoneInput, 'error-passenger-phone', '');
    }

    function validateCompatibility() {
      const dest = DESTINATIONS[destSelect.value];
      const tier = TIERS[tierSelect.value];
      if (!dest) {
        return setFieldError(destSelect, 'error-destination-select', 'Please choose an orbital destination.');
      }
      setFieldError(destSelect, 'error-destination-select', '');

      if (!tier) {
        return setFieldError(tierSelect, 'error-tier-select', 'Please select a suite classification.');
      }
      if (!dest.allowedTiers.includes(tier.id)) {
        const requiredTier = dest.allowedTiers[0] === 'sovereign' ? 'Sovereign Charter' : 'Zenith Suite or Sovereign Charter';
        return setFieldError(
          tierSelect,
          'error-tier-select',
          `${dest.shortName} requires ${requiredTier}.`
        );
      }
      return setFieldError(tierSelect, 'error-tier-select', '');
    }

    function validateSeats() {
      const raw = seatInput.value.trim();
      const num = Number(raw);
      if (!raw || !Number.isInteger(num) || num < 1 || num > 6) {
        return setFieldError(seatInput, 'error-seat-count', 'Manifest capacity is 1 to 6 passengers.');
      }
      return setFieldError(seatInput, 'error-seat-count', '');
    }

    function validateConsent() {
      if (!consentInput.checked) {
        return setFieldError(
          consentInput,
          'error-medical-consent',
          'Please confirm aerospace medical & 2.8 G readiness to proceed.'
        );
      }
      return setFieldError(consentInput, 'error-medical-consent', '');
    }

    function calculateTariff() {
      const dest = DESTINATIONS[destSelect.value] || DESTINATIONS.aurelia;
      const tier = TIERS[tierSelect.value] || TIERS.zenith;
      const seats = clamp(parseInt(seatInput.value, 10) || 1, 1, 6);
      const total = tier.perCraft ? tier.price : tier.price * seats;
      const deposit = Math.round(total * 0.1);
      return { dest, tier, seats, total, deposit };
    }

    function updateLiveManifest(noteOverride) {
      const { dest, tier, seats, total, deposit } = calculateTariff();
      const cleanName = nameInput.value.trim();

      if (sumFlightCode) sumFlightCode.textContent = dest.flightCode;
      if (sumDestCode) sumDestCode.textContent = dest.code;
      if (sumDestName) sumDestName.textContent = dest.shortName;
      if (sumPassenger) sumPassenger.textContent = cleanName || 'Awaiting Manifest Entry';
      if (sumTier) sumTier.textContent = tier.name;
      if (sumWindow) sumWindow.textContent = windowSelect.value;
      if (sumSeats) {
        sumSeats.textContent = tier.perCraft
          ? `${seats} ${seats === 1 ? 'Guest' : 'Guests'} (Whole Craft)`
          : `${seats} ${seats === 1 ? 'Passenger' : 'Passengers'}`;
      }
      if (sumTotal) sumTotal.textContent = formatUSD(total);
      if (sumDeposit) sumDeposit.textContent = formatUSD(deposit);
      if (sumNote) {
        if (noteOverride) {
          sumNote.textContent = noteOverride;
        } else if (tier.perCraft) {
          sumNote.textContent = 'Sovereign Charter covers all 6 suites privately at a flat whole-vessel tariff.';
        } else {
          sumNote.textContent = '100% refundable escrow deposit held until T−90 days before departure.';
        }
      }
    }

    // External trigger from Destination or Pricing cards
    applyBookingSelection = function ({ destination, tier, scrollToForm }) {
      let note = '';

      if (destination && DESTINATIONS[destination]) {
        destSelect.value = destination;
        const destObj = DESTINATIONS[destination];
        if (!destObj.allowedTiers.includes(tierSelect.value)) {
          tierSelect.value = destObj.allowedTiers[0];
          note = `Suite automatically upgraded to ${TIERS[tierSelect.value].name} for ${destObj.shortName} eligibility.`;
        }
      }

      if (tier && TIERS[tier]) {
        tierSelect.value = tier;
        const currDest = DESTINATIONS[destSelect.value];
        if (currDest && !currDest.allowedTiers.includes(tier)) {
          destSelect.value = 'aurelia';
          syncDestinationCard('aurelia');
          note = 'Destination set to Aurelia Ring (LEO) for Horizon Cabin compatibility.';
        }
      }

      // Restore form if confirmation screen was open
      if (confirmBox && !confirmBox.hidden) {
        confirmBox.hidden = true;
        form.hidden = false;
      }

      validateCompatibility();
      updateLiveManifest(note);

      if (scrollToForm) {
        const bookSec = document.getElementById('book');
        if (bookSec) {
          bookSec.scrollIntoView({ behavior: appState.reducedMotion ? 'auto' : 'smooth' });
        }
      }
    };

    // Field event listeners (blur + live clearing)
    nameInput.addEventListener('blur', validateName);
    nameInput.addEventListener('input', () => {
      if (nameInput.hasAttribute('aria-invalid')) validateName();
      updateLiveManifest();
    });

    emailInput.addEventListener('blur', validateEmail);
    emailInput.addEventListener('input', () => {
      if (emailInput.hasAttribute('aria-invalid')) validateEmail();
    });

    phoneInput.addEventListener('blur', validatePhone);
    phoneInput.addEventListener('input', () => {
      if (phoneInput.hasAttribute('aria-invalid')) validatePhone();
    });

    windowSelect.addEventListener('change', () => updateLiveManifest());

    destSelect.addEventListener('change', () => {
      const destObj = DESTINATIONS[destSelect.value];
      let note = '';
      if (destObj) {
        syncDestinationCard(destObj.id);
        if (!destObj.allowedTiers.includes(tierSelect.value)) {
          tierSelect.value = destObj.allowedTiers[0];
          note = `Suite updated to ${TIERS[tierSelect.value].name} for ${destObj.shortName} orbital regime.`;
        }
      }
      validateCompatibility();
      updateLiveManifest(note);
    });

    tierSelect.addEventListener('change', () => {
      validateCompatibility();
      updateLiveManifest();
    });

    seatInput.addEventListener('blur', validateSeats);
    seatInput.addEventListener('input', () => {
      if (seatInput.hasAttribute('aria-invalid')) validateSeats();
      updateLiveManifest();
    });

    if (seatDecBtn) {
      seatDecBtn.addEventListener('click', () => {
        const current = parseInt(seatInput.value, 10) || 1;
        seatInput.value = String(clamp(current - 1, 1, 6));
        validateSeats();
        updateLiveManifest();
      });
    }

    if (seatIncBtn) {
      seatIncBtn.addEventListener('click', () => {
        const current = parseInt(seatInput.value, 10) || 1;
        seatInput.value = String(clamp(current + 1, 1, 6));
        validateSeats();
        updateLiveManifest();
      });
    }

    if (notesInput && notesCounter) {
      notesInput.addEventListener('input', () => {
        notesCounter.textContent = `${notesInput.value.length} / 400`;
      });
    }

    consentInput.addEventListener('change', validateConsent);

    // Form Submission
    form.addEventListener('submit', (e) => {
      e.preventDefault();

      const checks = [
        { valid: validateName(), el: nameInput },
        { valid: validateEmail(), el: emailInput },
        { valid: validatePhone(), el: phoneInput },
        { valid: validateCompatibility(), el: tierSelect },
        { valid: validateSeats(), el: seatInput },
        { valid: validateConsent(), el: consentInput }
      ];

      const firstInvalid = checks.find((c) => !c.valid);

      if (firstInvalid) {
        if (statusBanner) {
          statusBanner.textContent = 'Please review the highlighted manifest fields below before locking your berth.';
          statusBanner.hidden = false;
        }
        firstInvalid.el.focus();
        return;
      }

      if (statusBanner) {
        statusBanner.hidden = true;
        statusBanner.textContent = '';
      }

      const { dest, tier, seats, deposit } = calculateTariff();
      const refNum = Math.floor(1000 + ((Date.now() % 8999)));
      const refCode = `${dest.flightCode}-${refNum}`;

      const confirmName = document.getElementById('confirm-name');
      const confirmRef = document.getElementById('confirm-ref');
      const confirmEmail = document.getElementById('confirm-email');
      const confirmDest = document.getElementById('confirm-dest');
      const confirmTier = document.getElementById('confirm-tier');
      const confirmWindow = document.getElementById('confirm-window');
      const confirmDeposit = document.getElementById('confirm-deposit');

      if (confirmName) confirmName.textContent = nameInput.value.trim();
      if (confirmRef) confirmRef.textContent = refCode;
      if (confirmEmail) confirmEmail.textContent = emailInput.value.trim();
      if (confirmDest) confirmDest.textContent = `${dest.shortName} (${dest.apogee})`;
      if (confirmTier) confirmTier.textContent = `${tier.name} · ${seats} ${seats === 1 ? 'Guest' : 'Guests'}`;
      if (confirmWindow) confirmWindow.textContent = windowSelect.value;
      if (confirmDeposit) confirmDeposit.textContent = formatUSD(deposit);

      form.hidden = true;
      if (confirmBox) {
        confirmBox.hidden = false;
        if (resetBtn) resetBtn.focus();
      }
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        if (confirmBox) confirmBox.hidden = true;
        form.hidden = false;
        nameInput.focus();
      });
    }

    updateLiveManifest();
  }

  /* ------------------------------------------------------------------------
     Three.js Procedural 3D Scene (Planet, Clouds, Atmosphere, Orbits & Stars)
     ------------------------------------------------------------------------ */
  const GLSL_SIMPLEX_NOISE = /* glsl */ `
    vec4 permute(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
    vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

    float snoise(vec3 v) {
      const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
      const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);

      vec3 i  = floor(v + dot(v, C.yyy));
      vec3 x0 = v - i + dot(i, C.xxx);

      vec3 g = step(x0.yzx, x0.xyz);
      vec3 l = 1.0 - g;
      vec3 i1 = min(g.xyz, l.zxy);
      vec3 i2 = max(g.xyz, l.zxy);

      vec3 x1 = x0 - i1 + C.xxx;
      vec3 x2 = x0 - i2 + C.yyy;
      vec3 x3 = x0 - D.yyy;

      i = mod(i, 289.0);
      vec4 p = permute(permute(permute(
                i.z + vec4(0.0, i1.z, i2.z, 1.0))
              + i.y + vec4(0.0, i1.y, i2.y, 1.0))
              + i.x + vec4(0.0, i1.x, i2.x, 1.0));

      float n_ = 1.0 / 7.0;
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
      p0 *= norm.x;
      p1 *= norm.y;
      p2 *= norm.z;
      p3 *= norm.w;

      vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
      m = m * m;
      return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
    }

    float fbm5(vec3 p) {
      float sum = 0.0;
      float amp = 0.5;
      float freq = 1.0;
      for (int i = 0; i < 5; i++) {
        sum += amp * snoise(p * freq);
        freq *= 2.06;
        amp *= 0.5;
      }
      return sum;
    }

    float fbm3(vec3 p) {
      float sum = 0.0;
      float amp = 0.5;
      float freq = 1.0;
      for (int i = 0; i < 3; i++) {
        sum += amp * snoise(p * freq);
        freq *= 2.12;
        amp *= 0.5;
      }
      return sum;
    }
  `;

  function initThreeScene() {
    const THREE = window.THREE;
    const canvas = document.getElementById('orbital-canvas');
    if (!THREE || !canvas) return;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance'
      });
    } catch (_err) {
      // Graceful fallback to CSS cosmic gradient if WebGL context is unavailable
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(
      42,
      window.innerWidth / window.innerHeight,
      0.1,
      260
    );

    // Master rig groups
    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    const planetSystem = new THREE.Group();
    // Subtle axial tilt (23.4 deg)
    planetSystem.rotation.z = THREE.MathUtils.degToRad(21.5);
    planetSystem.rotation.x = THREE.MathUtils.degToRad(6.0);
    worldGroup.add(planetSystem);

    const sunDirection = new THREE.Vector3(1.15, 0.42, 0.68).normalize();

    /* ----------------------------------------------------------------------
       1. Procedural Planet Surface (Continents, Bathymetry, Specular Ocean,
          Polar Caps, Twilight Rim & Night-Side Golden Constellation Cities)
       ---------------------------------------------------------------------- */
    const PLANET_RADIUS = 2.25;
    const planetGeo = new THREE.SphereGeometry(PLANET_RADIUS, 128, 128);

    const planetMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDirection.clone() },
        uTime: { value: 0 }
      },
      vertexShader: /* glsl */ `
        varying vec3 vObjNormal;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        varying vec3 vWorldT;
        varying vec3 vWorldB;

        void main() {
          vec3 p = normalize(normal);
          vObjNormal = p;
          vec3 upRef = abs(p.y) < 0.98 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 objT = normalize(cross(upRef, p));
          vec3 objB = cross(p, objT);
          mat3 m3 = mat3(modelMatrix);
          vWorldT = normalize(m3 * objT);
          vWorldB = normalize(m3 * objB);
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          vWorldNormal = normalize(m3 * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform float uTime;

        varying vec3 vObjNormal;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        varying vec3 vWorldT;
        varying vec3 vWorldB;

        ${GLSL_SIMPLEX_NOISE}

        float terrainHeight(vec3 dir) {
          vec3 warp = vec3(
            fbm3(dir * 2.1 + vec3(1.7, 3.2, 0.6)),
            fbm3(dir * 2.1 + vec3(5.2, 1.3, 2.8)),
            fbm3(dir * 2.1 + vec3(2.4, 6.1, 4.1))
          );
          float macro = fbm5(dir * 1.65 + warp * 0.42);
          float detail = fbm3(dir * 7.8 + warp * 0.6) * 0.18;
          return macro + detail;
        }

        void main() {
          vec3 p = normalize(vObjNormal);
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          float h = terrainHeight(p);
          float seaLevel = 0.045;
          float landMask = smoothstep(seaLevel - 0.018, seaLevel + 0.022, h);

          // Analytical tangent normal relief for crisp mountain & coastal lighting
          vec3 upRef = abs(p.y) < 0.98 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 T = normalize(cross(upRef, p));
          vec3 B = cross(p, T);
          float eps = 0.008;
          float hT = fbm3((p + T * eps) * 5.2);
          float hB = fbm3((p + B * eps) * 5.2);
          float hC = fbm3(p * 5.2);
          vec3 worldT = normalize(vWorldT);
          vec3 worldB = normalize(vWorldB);
          float bumpScale = mix(0.03, 0.28, landMask);
          vec3 bumpedN = normalize(N - (worldT * (hT - hC) + worldB * (hB - hC)) * (bumpScale / eps) * 0.045);

          // Bathymetry & Continental Albedo Palette
          float oceanDepth = clamp((seaLevel - h) * 3.2, 0.0, 1.0);
          vec3 deepOcean = vec3(0.016, 0.052, 0.135);
          vec3 midOcean  = vec3(0.032, 0.118, 0.245);
          vec3 shelfCyan = vec3(0.068, 0.255, 0.365);
          vec3 oceanCol  = mix(shelfCyan, mix(midOcean, deepOcean, oceanDepth), smoothstep(0.0, 0.68, oceanDepth));

          float elev = clamp((h - seaLevel) * 2.4, 0.0, 1.0);
          float aridity = smoothstep(-0.25, 0.35, fbm3(p * 3.4 + vec3(8.1, 2.0, 4.3)));
          vec3 coastalLush = vec3(0.095, 0.175, 0.128);
          vec3 temperate   = vec3(0.148, 0.205, 0.145);
          vec3 aridOchre   = vec3(0.365, 0.295, 0.215);
          vec3 alpineRock  = vec3(0.285, 0.285, 0.305);
          vec3 snowPeak    = vec3(0.84, 0.87, 0.91);

          vec3 biome = mix(coastalLush, temperate, smoothstep(0.02, 0.35, elev));
          biome = mix(biome, aridOchre, aridity * (1.0 - smoothstep(0.35, 0.72, elev)));
          biome = mix(biome, alpineRock, smoothstep(0.45, 0.76, elev));
          biome = mix(biome, snowPeak, smoothstep(0.74, 0.95, elev));

          // Polar ice caps modulated by coastline noise
          float lat = abs(p.y) + fbm3(p * 6.0) * 0.08;
          float polarIce = smoothstep(0.76, 0.89, lat);

          vec3 surfaceAlbedo = mix(oceanCol, biome, landMask);
          surfaceAlbedo = mix(surfaceAlbedo, vec3(0.86, 0.90, 0.95), polarIce);

          // Illumination & Twilight Scattering
          float ndotlRaw = dot(N, L);
          float ndotlBump = dot(bumpedN, L);
          float dayFactor = smoothstep(-0.08, 0.22, ndotlBump);
          float diffuse = max(ndotlBump, 0.0);

          // Warm golden-amber twilight belt along terminator
          float twilightBand = exp(-pow((ndotlRaw - 0.02) * 8.5, 2.0));
          vec3 twilightCol = vec3(0.92, 0.48, 0.22) * twilightBand * 0.34;

          // Specular sun glint across oceans & ice
          vec3 H = normalize(L + V);
          float specPower = mix(72.0, 18.0, landMask);
          float specStrength = mix(0.62, 0.04, landMask) * (1.0 - polarIce * 0.6);
          float spec = pow(max(dot(bumpedN, H), 0.0), specPower) * specStrength * smoothstep(-0.02, 0.25, ndotlRaw);
          vec3 specCol = mix(vec3(0.95, 0.82, 0.62), vec3(0.72, 0.88, 1.0), smoothstep(0.0, 0.45, ndotlRaw)) * spec;

          // Rayleigh atmospheric blue haze toward planet limb
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
          vec3 limbScatter = mix(vec3(0.18, 0.48, 0.88), vec3(0.95, 0.62, 0.34), twilightBand) * fresnel * smoothstep(-0.22, 0.38, ndotlRaw) * 0.72;

          // Night-side coastal & urban golden constellation lights
          float nightMask = smoothstep(0.08, -0.18, ndotlRaw);
          float coastalBand = landMask * (1.0 - smoothstep(0.02, 0.34, elev)) * (1.0 - polarIce);
          float urbanCluster = smoothstep(0.24, 0.56, snoise(p * 18.0)) * smoothstep(0.10, 0.52, snoise(p * 52.0 + 3.1));
          float fineGrid = 0.65 + 0.35 * sin(uTime * 0.6 + snoise(p * 90.0) * 6.0);
          vec3 cityLights = vec3(1.0, 0.74, 0.40) * coastalBand * urbanCluster * nightMask * fineGrid * 1.45;

          // Subtle night-side starlight ambient so dark limb keeps depth
          vec3 nightAmbient = surfaceAlbedo * vec3(0.035, 0.055, 0.105) * (1.0 - dayFactor);

          vec3 litColor = surfaceAlbedo * (diffuse * 1.18 + 0.03 * dayFactor)
                        + specCol
                        + twilightCol
                        + limbScatter
                        + nightAmbient
                        + cityLights;

          gl_FragColor = vec4(litColor, 1.0);
        }
      `
    });

    const planetMesh = new THREE.Mesh(planetGeo, planetMat);
    planetSystem.add(planetMesh);

    /* ----------------------------------------------------------------------
       2. Procedural Cloud Layer (Rotating Trade-Wind Cyclones & Sunset Tint)
       ---------------------------------------------------------------------- */
    const cloudGeo = new THREE.SphereGeometry(PLANET_RADIUS * 1.014, 96, 96);
    const cloudMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uSunDir: { value: sunDirection.clone() },
        uTime: { value: 0 }
      },
      vertexShader: /* glsl */ `
        varying vec3 vObjPos;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        void main() {
          vObjPos = normalize(position);
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        uniform float uTime;

        varying vec3 vObjPos;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        ${GLSL_SIMPLEX_NOISE}

        void main() {
          vec3 p = normalize(vObjPos);
          vec3 N = normalize(vWorldNormal);
          vec3 L = normalize(uSunDir);
          vec3 V = normalize(cameraPosition - vWorldPos);

          // Swirl domain warp for cyclonic trade-wind cloud bands
          vec3 swirl = vec3(
            fbm3(p * 2.4 + vec3(uTime * 0.008, 0.0, 1.2)),
            fbm3(p * 2.4 + vec3(3.4, uTime * 0.006, 2.7)),
            fbm3(p * 2.4 + vec3(1.9, 4.1, -uTime * 0.007))
          );

          float c1 = fbm5(p * 3.1 + swirl * 0.55);
          float c2 = fbm3(p * 8.5 - swirl * 0.35) * 0.28;
          float density = smoothstep(0.06, 0.52, c1 + c2);

          float ndotl = dot(N, L);
          float dayLight = smoothstep(-0.16, 0.28, ndotl);
          float sunsetBand = exp(-pow((ndotl - 0.0) * 7.5, 2.0));

          vec3 dayCloud = vec3(0.95, 0.97, 1.0);
          vec3 sunsetCloud = vec3(0.98, 0.63, 0.38);
          vec3 nightCloud = vec3(0.03, 0.05, 0.09);

          vec3 col = mix(nightCloud, dayCloud, dayLight);
          col = mix(col, sunsetCloud, sunsetBand * 0.55);

          // Fade slightly at extreme grazing limb for airy softness
          float edgeFade = smoothstep(0.02, 0.22, max(dot(N, V), 0.0));
          float alpha = density * 0.58 * mix(0.28, 1.0, dayLight) * edgeFade;

          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
    planetSystem.add(cloudMesh);

    /* ----------------------------------------------------------------------
       3. Outer Rayleigh / Mie Atmosphere Glow Halo
       ---------------------------------------------------------------------- */
    const atmoGeo = new THREE.SphereGeometry(PLANET_RADIUS * 1.135, 96, 96);
    const atmoMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uSunDir: { value: sunDirection.clone() }
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        void main() {
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPos.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * worldPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;

        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          // BackSide normal faces inward toward planet center; viewdot measures halo falloff
          float viewDot = clamp(dot(-N, V), 0.0, 1.0);
          float rim = pow(1.0 - viewDot, 3.6);

          float sunAlign = dot(N, L);
          float sunMask = smoothstep(-0.42, 0.55, sunAlign);
          float horizonGold = exp(-pow((sunAlign + 0.04) * 4.5, 2.0));

          vec3 rayleighBlue = vec3(0.26, 0.66, 1.0);
          vec3 horizonAmber = vec3(0.96, 0.68, 0.36);
          vec3 glowCol = mix(rayleighBlue, horizonAmber, horizonGold * 0.42);

          float intensity = rim * (0.14 + 0.92 * sunMask);
          gl_FragColor = vec4(glowCol * intensity, intensity);
        }
      `
    });

    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    planetSystem.add(atmoMesh);

    /* ----------------------------------------------------------------------
       4. Procedural Cislunar Moon ("Selene") in Deep Orbit
       ---------------------------------------------------------------------- */
    const moonGeo = new THREE.SphereGeometry(0.42, 64, 64);
    const moonMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDirection.clone() }
      },
      vertexShader: /* glsl */ `
        varying vec3 vObjPos;
        varying vec3 vWorldNormal;

        void main() {
          vObjPos = normalize(position);
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uSunDir;
        varying vec3 vObjPos;
        varying vec3 vWorldNormal;

        ${GLSL_SIMPLEX_NOISE}

        void main() {
          vec3 p = normalize(vObjPos);
          vec3 N = normalize(vWorldNormal);
          vec3 L = normalize(uSunDir);

          float mare = smoothstep(-0.15, 0.25, fbm5(p * 2.2));
          float craters = abs(snoise(p * 11.0)) * 0.6 + abs(snoise(p * 24.0)) * 0.4;
          vec3 basalt = vec3(0.26, 0.27, 0.30);
          vec3 highland = vec3(0.62, 0.61, 0.58);
          vec3 albedo = mix(basalt, highland, mare) * (0.78 + 0.32 * craters);

          float diff = max(dot(N, L), 0.0);
          vec3 col = albedo * (diff * 1.12 + 0.025);
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });

    const moonMesh = new THREE.Mesh(moonGeo, moonMat);
    moonMesh.position.set(-5.2, 1.75, -6.4);
    worldGroup.add(moonMesh);

    /* ----------------------------------------------------------------------
       5. Four 3D Orbital Trajectory Rings + Active Station Beacon
       ---------------------------------------------------------------------- */
    const orbitGroup = new THREE.Group();
    worldGroup.add(orbitGroup);

    const orbitConfigs = [
      // 0: Aurelia LEO
      { rx: 2.66, rz: 2.66, tiltX: 0.42, tiltZ: -0.34, y: 0.0 },
      // 1: Caelum HEO
      { rx: 3.38, rz: 3.18, tiltX: -0.28, tiltZ: 0.26, y: 0.05 },
      // 2: Selene Lunar Transfer Ellipse
      { rx: 5.4, rz: 3.6, tiltX: 0.18, tiltZ: -0.22, y: 0.35, offsetX: -1.4, offsetZ: -1.6 },
      // 3: Lagrange Deep Halo
      { rx: 6.8, rz: 5.2, tiltX: -0.14, tiltZ: 0.15, y: -0.2, offsetX: -0.8, offsetZ: -2.2 }
    ];

    const orbitLines = [];
    const goldColor = new THREE.Color('#f3cc86');
    const cyanColor = new THREE.Color('#6bc0ff');

    orbitConfigs.forEach((cfg, idx) => {
      const segments = 180;
      const pts = [];
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        pts.push(
          new THREE.Vector3(
            Math.cos(theta) * cfg.rx + (cfg.offsetX || 0),
            cfg.y,
            Math.sin(theta) * cfg.rz + (cfg.offsetZ || 0)
          )
        );
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: idx === 0 ? goldColor.clone() : cyanColor.clone(),
        transparent: true,
        opacity: idx === 0 ? 0.62 : 0.16,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      const loop = new THREE.Line(geo, mat);
      loop.rotation.x = cfg.tiltX;
      loop.rotation.z = cfg.tiltZ;
      orbitGroup.add(loop);
      orbitLines.push({ mesh: loop, mat, cfg });
    });

    // Luminous Station Beacon gliding along Aurelia LEO ring
    const beaconGeo = new THREE.SphereGeometry(0.036, 16, 16);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xf6d592 });
    const stationBeacon = new THREE.Mesh(beaconGeo, beaconMat);
    orbitLines[0].mesh.add(stationBeacon);

    /* ----------------------------------------------------------------------
       6. Multi-Depth Scintillating 3D Starfield
       ---------------------------------------------------------------------- */
    const STAR_COUNT = 3400;
    const starPositions = new Float32Array(STAR_COUNT * 3);
    const starColors = new Float32Array(STAR_COUNT * 3);
    const starSizes = new Float32Array(STAR_COUNT);
    const starPhases = new Float32Array(STAR_COUNT);

    const palette = [
      new THREE.Color('#dceaff'), // O/B blue-white
      new THREE.Color('#f6f3ec'), // A/F starlight ivory
      new THREE.Color('#ffe5b8'), // G/K warm solar gold
      new THREE.Color('#9ecbff')  // crisp cyan star
    ];

    for (let i = 0; i < STAR_COUNT; i++) {
      // Three radial shells for parallax depth: near (13..26), mid (26..58), far (58..115)
      const tierRoll = Math.random();
      let radius;
      if (tierRoll < 0.22) {
        radius = 13 + Math.random() * 13;
      } else if (tierRoll < 0.65) {
        radius = 26 + Math.random() * 32;
      } else {
        radius = 58 + Math.random() * 57;
      }

      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);

      starPositions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta);
      starPositions[i * 3 + 2] = radius * Math.cos(phi);

      const c = palette[Math.floor(Math.random() * palette.length)];
      starColors[i * 3] = c.r;
      starColors[i * 3 + 1] = c.g;
      starColors[i * 3 + 2] = c.b;

      starSizes[i] = (0.7 + Math.pow(Math.random(), 2.6) * 2.5) * (radius < 26 ? 1.25 : 1.0);
      starPhases[i] = Math.random() * Math.PI * 2;
    }

    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    starGeo.setAttribute('aColor', new THREE.BufferAttribute(starColors, 3));
    starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSizes, 1));
    starGeo.setAttribute('aPhase', new THREE.BufferAttribute(starPhases, 1));

    const starMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) }
      },
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aPhase;

        uniform float uTime;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vTwinkle;

        void main() {
          vColor = aColor;
          vTwinkle = 0.76 + 0.24 * sin(uTime * 1.6 + aPhase);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          float distScale = clamp(24.0 / max(-mvPosition.z, 1.0), 0.45, 2.2);
          gl_PointSize = aSize * distScale * uPixelRatio * 2.1;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vTwinkle;

        void main() {
          vec2 uv = gl_PointCoord - vec2(0.5);
          float d = length(uv);
          if (d > 0.5) discard;
          float core = exp(-d * d * 22.0);
          float halo = smoothstep(0.5, 0.0, d) * 0.45;
          float alpha = (core + halo) * vTwinkle;
          gl_FragColor = vec4(vColor, alpha);
        }
      `
    });

    const starField = new THREE.Points(starGeo, starMat);
    worldGroup.add(starField);

    /* ----------------------------------------------------------------------
       7. Scroll-Driven Camera Keyframes (5 Stages: Hero -> Book a Seat)
       ---------------------------------------------------------------------- */
    // Desktop widescreen keyframes (portrait mobile adapts framing dynamically)
    const CAMERA_KEYFRAMES = [
      // Stage 0: Hero — Dramatic horizon & sunlit crescent poised right of headline
      {
        pos: new THREE.Vector3(-0.95, 0.32, 6.25),
        look: new THREE.Vector3(-1.18, 0.05, 0.0),
        sun: new THREE.Vector3(1.15, 0.42, 0.68)
      },
      // Stage 1: Destinations — Wide inclined orbital survey revealing trajectories & Selene moon
      {
        pos: new THREE.Vector3(1.65, 2.35, 8.2),
        look: new THREE.Vector3(-0.65, 0.22, -0.8),
        sun: new THREE.Vector3(1.05, 0.55, 0.52)
      },
      // Stage 2: The Experience — Low-orbit Cupola Graze skimming glowing twilight limb & city lights
      {
        pos: new THREE.Vector3(2.45, 0.92, 3.38),
        look: new THREE.Vector3(0.42, 0.42, -0.35),
        sun: new THREE.Vector3(0.58, 0.35, -0.74)
      },
      // Stage 3: Pricing — Serene high-apogee crown vista above the sunlit polar arc
      {
        pos: new THREE.Vector3(-0.35, 3.85, 5.65),
        look: new THREE.Vector3(0.0, -0.35, 0.0),
        sun: new THREE.Vector3(0.92, 0.72, 0.48)
      },
      // Stage 4: Book a Seat — Calm equatorial horizon cradle beneath the manifest console
      {
        pos: new THREE.Vector3(0.0, 1.48, 5.85),
        look: new THREE.Vector3(0.0, 0.88, 0.0),
        sun: new THREE.Vector3(0.25, 0.88, 0.45)
      }
    ];

    const tempPos = new THREE.Vector3();
    const tempLook = new THREE.Vector3();
    const tempSun = new THREE.Vector3();

    function handleResize() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
      // Slightly wider FOV on narrow portrait viewports so planet curvature frames gracefully
      camera.fov = w < 640 ? 48 : 42;
      camera.updateProjectionMatrix();
      const pr = Math.min(window.devicePixelRatio || 1, 2);
      renderer.setPixelRatio(pr);
      renderer.setSize(w, h, false);
      starMat.uniforms.uPixelRatio.value = pr;
    }

    window.addEventListener('resize', handleResize);
    handleResize();

    /* ----------------------------------------------------------------------
       8. Animation Loop (Smooth Damping, Orbit Highlight, Reduced Motion Respect)
       ---------------------------------------------------------------------- */
    const clock = new THREE.Clock();
    let elapsed = 0;

    function animate() {
      requestAnimationFrame(animate);
      if (appState.pageHidden) {
        clock.getDelta();
        return;
      }

      const dt = Math.min(clock.getDelta(), 0.05);

      if (!appState.reducedMotion) {
        elapsed += dt;
        // Smoothly damp scroll stage & mouse parallax
        const damp = 1 - Math.exp(-dt * 5.2);
        appState.scrollStage = lerp(appState.scrollStage, appState.targetStage, damp);
        appState.smoothPointerX = lerp(appState.smoothPointerX, appState.pointerX, damp);
        appState.smoothPointerY = lerp(appState.smoothPointerY, appState.pointerY, damp);

        // Majestic slow planetary & cloud rotation
        planetMesh.rotation.y += dt * 0.042;
        cloudMesh.rotation.y += dt * 0.058;
        moonMesh.rotation.y += dt * 0.025;
        starField.rotation.y += dt * 0.0035;
      } else {
        appState.scrollStage = appState.targetStage;
        appState.smoothPointerX = 0;
        appState.smoothPointerY = 0;
      }

      // Advance time uniforms (frozen when reduced-motion is enabled)
      planetMat.uniforms.uTime.value = elapsed;
      cloudMat.uniforms.uTime.value = elapsed;
      starMat.uniforms.uTime.value = elapsed;

      // Move station beacon smoothly along LEO trajectory
      const beaconAngle = elapsed * 0.28 + 0.85;
      stationBeacon.position.set(
        Math.cos(beaconAngle) * orbitConfigs[0].rx,
        0,
        Math.sin(beaconAngle) * orbitConfigs[0].rz
      );

      // Smoothly highlight selected destination's 3D orbital ring
      orbitLines.forEach((item, idx) => {
        const isSelected = idx === appState.selectedOrbitIndex;
        const targetOp = isSelected ? 0.72 : 0.15;
        const targetColor = isSelected ? goldColor : cyanColor;
        if (appState.reducedMotion) {
          item.mat.opacity = targetOp;
          item.mat.color.copy(targetColor);
        } else {
          item.mat.opacity = lerp(item.mat.opacity, targetOp, dt * 6.0);
          item.mat.color.lerp(targetColor, dt * 6.0);
        }
      });

      // Interpolate Camera Keyframes based on scrollStage (0..4)
      const maxIdx = CAMERA_KEYFRAMES.length - 1;
      const clampedStage = clamp(appState.scrollStage, 0, maxIdx);
      const idxA = Math.floor(clampedStage);
      const idxB = Math.min(idxA + 1, maxIdx);
      const t = smoothstep01(clampedStage - idxA);

      const kfA = CAMERA_KEYFRAMES[idxA];
      const kfB = CAMERA_KEYFRAMES[idxB];

      tempPos.lerpVectors(kfA.pos, kfB.pos, t);
      tempLook.lerpVectors(kfA.look, kfB.look, t);
      tempSun.lerpVectors(kfA.sun, kfB.sun, t).normalize();

      // Portrait phone framing adjustment: center planet horizontally and give breathing room
      const portraitBlend = clamp((1.0 - camera.aspect) * 1.6, 0, 1);
      if (portraitBlend > 0) {
        tempPos.x = lerp(tempPos.x, tempPos.x * 0.35, portraitBlend);
        tempLook.x = lerp(tempLook.x, 0.0, portraitBlend);
        tempPos.z += portraitBlend * 1.15;
      }

      // Apply subtle mouse parallax offset
      const px = appState.smoothPointerX * 0.32;
      const py = -appState.smoothPointerY * 0.22;
      camera.position.set(tempPos.x + px, tempPos.y + py, tempPos.z);
      camera.lookAt(tempLook.x + px * 0.25, tempLook.y + py * 0.25, tempLook.z);

      // Sync sun direction across planet, clouds, atmosphere & moon
      planetMat.uniforms.uSunDir.value.copy(tempSun);
      cloudMat.uniforms.uSunDir.value.copy(tempSun);
      atmoMat.uniforms.uSunDir.value.copy(tempSun);
      moonMat.uniforms.uSunDir.value.copy(tempSun);

      renderer.render(scene, camera);
    }

    animate();
  }

  /* ------------------------------------------------------------------------
     Boot Sequence (Works identically on file:// and npx serve)
     ------------------------------------------------------------------------ */
  function boot() {
    initUI();
    if (window.THREE) {
      initThreeScene();
    } else {
      window.addEventListener('three-ready', initThreeScene, { once: true });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
