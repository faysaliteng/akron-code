'use strict';
/**
 * Akron Browser Bot 2.0 Core Helpers:
 *  - Compact Accessibility-Tree Snapshots (@e1, @e2...) with semantic fingerprints
 *  - Set-of-Marks (SoM) canvas/SVG visual badge fallback
 *  - Zero-exposure Secret Vault autofill + RFC 6238 TOTP generator
 *  - CAPTCHA / 2FA / Checkout Human Handoff detection & pause/resume
 */
const crypto = require('crypto');
const secretstore = require('./secretstore');

// ---------- 1. Compact AX Snapshots (@e12 refs) ----------

function normalizeRefId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.startsWith('@') ? s.slice(1) : s;
}

// One shared "is this a secret field" rule. These are real functions on purpose: .toString() embeds the exact
// same source in the page scripts below, and the unit tests call them directly with fake elements.
function akronIsSecret(el) {
  try {
    if (!el || el.nodeType !== 1) return false;
    var g = typeof window !== 'undefined' ? window : globalThis;
    if (g.__akronSecrets && g.__akronSecrets.has(el)) return true;
    var tag = String(el.tagName || '').toLowerCase();
    if (tag !== 'input' && tag !== 'textarea') return false;
    var attr = function (n) { return (el.getAttribute && el.getAttribute(n)) || ''; };
    var type = String(el.type || attr('type') || '').toLowerCase();
    if (type === 'password') return true;
    if (el.hasAttribute && el.hasAttribute('data-akron-vault')) return true;
    if (/password|one-time-code|cc-(number|csc|exp|exp-month|exp-year|name)/i.test(attr('autocomplete'))) return true;
    if (/^(checkbox|radio|submit|button|image|reset|hidden|file|range|color)$/.test(type)) return false;
    var hay = (attr('name') + ' ' + attr('id') + ' ' + attr('aria-label')).replace(/([a-z])([A-Z])/g, '$1 $2');
    return /password|passwd|passphrase|passcode|pwd|(^|[^a-z])pass([^a-z]|$)|card.?num|cc.?num|cvc|cvv|csc|security.?code|iban/i.test(hay);
  } catch (e) { return false; }
}

function akronMarkSecret(el) {
  try {
    var g = typeof window !== 'undefined' ? window : globalThis;
    if (!g.__akronSecrets) g.__akronSecrets = new WeakSet();
    g.__akronSecrets.add(el);
  } catch (e) {}
}

// Simple, visible-element hints for the human-gate detector: iframe srcs, captcha-ish classes/ids, input attributes.
function akronGateHints() {
  var vis = function (el) {
    try {
      var st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      var r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    } catch (e) { return false; }
  };
  var frames = [];
  try {
    Array.prototype.slice.call(document.querySelectorAll('iframe')).forEach(function (f) {
      if (frames.length < 12 && vis(f)) frames.push(String(f.getAttribute('src') || '').slice(0, 200));
    });
    Array.prototype.slice.call(document.querySelectorAll('[class*="recaptcha" i],[class*="hcaptcha" i],[class*="turnstile" i],[id*="recaptcha" i],[id*="hcaptcha" i],[id*="turnstile" i]')).forEach(function (e) {
      if (frames.length < 24 && vis(e)) frames.push((e.getAttribute('class') || '') + ' ' + (e.id || ''));
    });
  } catch (e) {}
  var inputs = [];
  try {
    Array.prototype.slice.call(document.querySelectorAll('input:not([type=hidden]), textarea')).forEach(function (i) {
      if (inputs.length < 40 && vis(i)) inputs.push('ac=' + (i.getAttribute('autocomplete') || '') + ' n=' + (i.getAttribute('name') || '') + ' id=' + (i.id || ''));
    });
  } catch (e) {}
  return { frames: frames, inputs: inputs };
}

const PAGE_HELPERS_JS = [akronIsSecret, akronMarkSecret, akronGateHints].map((f) => f.toString()).join('\n');
/** The page helpers as script text (a function: protected core modules export only functions). */
function pageHelpersJs() { return PAGE_HELPERS_JS; }

function nodeLooksSecret(n) {
  const type = String(n.type || '').toLowerCase();
  if (n.secret || type === 'password') return true;
  if (/password|one-time-code|cc-(number|csc|exp|exp-month|exp-year|name)/i.test(String(n.autocomplete || ''))) return true;
  if (/^(checkbox|radio|submit|button|image|reset|hidden|file|range|color)$/.test(type)) return false;
  if (n.tag && !/^(input|textarea)$/.test(String(n.tag).toLowerCase())) return false;
  const hay = `${n.nameAttr || ''} ${n.id || ''} ${n.ariaLabel || ''}`.replace(/([a-z])([A-Z])/g, '$1 $2');
  return /password|passwd|passphrase|passcode|pwd|(^|[^a-z])pass([^a-z]|$)|card.?num|cc.?num|cvc|cvv|csc|security.?code|iban/i.test(hay);
}

function buildCompactAxSnapshot(nodes = [], meta = {}) {
  const list = Array.isArray(nodes) ? nodes : [];
  const refs = [];
  const refMap = Object.create(null);
  const lines = [];
  if (meta.title || meta.url) {
    lines.push(`PAGE: ${String(meta.title || '(untitled)')} (${String(meta.url || '')})`);
  }

  let idx = 1;
  for (const n of list) {
    if (!n || typeof n !== 'object') continue;
    const role = String(n.role || n.tag || 'control').toLowerCase();
    const name = String(n.name || n.label || n.ariaLabel || n.placeholder || n.text || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    const interactive = n.interactive !== false;
    if (!interactive && !name) continue;

    const bareId = `e${idx++}`;
    const refId = `@${bareId}`;
    const fp = {
      ref: refId,
      bareRef: bareId,
      role,
      tag: String(n.tag || '').toLowerCase(),
      name,
      id: n.id ? String(n.id) : '',
      testId: n.testId ? String(n.testId) : '',
      ariaLabel: n.ariaLabel ? String(n.ariaLabel) : '',
      placeholder: n.placeholder ? String(n.placeholder) : '',
      nameAttr: n.nameAttr ? String(n.nameAttr) : '',
      href: n.href ? String(n.href) : '',
      type: n.type ? String(n.type).toLowerCase() : '',
      // A password field, or a field the vault filled, never shows its value to the model (any length).
      autocomplete: n.autocomplete ? String(n.autocomplete) : '',
      secret: nodeLooksSecret(n),
      value: nodeLooksSecret(n)
        ? (n.value ? '[redacted]' : '')
        : (n.value != null ? String(n.value).slice(0, 60) : ''),
      checked: typeof n.checked === 'boolean' ? n.checked : undefined,
      disabled: !!n.disabled,
      selector: n.selector ? String(n.selector) : '',
      bbox: n.bbox && typeof n.bbox === 'object'
        ? {
            x: Math.round(Number(n.bbox.x) || 0),
            y: Math.round(Number(n.bbox.y) || 0),
            w: Math.round(Number(n.bbox.w || n.bbox.width) || 0),
            h: Math.round(Number(n.bbox.h || n.bbox.height) || 0),
          }
        : null,
    };
    refs.push(fp);
    refMap[refId] = fp;
    refMap[bareId] = fp;

    const attrs = [];
    if (fp.type && fp.type !== role) attrs.push(`type=${fp.type}`);
    if (fp.value && !fp.secret) attrs.push(`val=${JSON.stringify(fp.value)}`);
    if (fp.secret && fp.value) attrs.push('val="[redacted]"');
    if (typeof fp.checked === 'boolean') attrs.push(fp.checked ? 'checked' : 'unchecked');
    if (fp.disabled) attrs.push('disabled');
    if (fp.href) attrs.push(`href=${fp.href.slice(0, 80)}`);

    lines.push(`${refId} [${role}]${name ? ' ' + JSON.stringify(name) : ''}${attrs.length ? ' (' + attrs.join(', ') + ')' : ''}`);
  }

  return {
    ok: true,
    url: String(meta.url || ''),
    title: String(meta.title || ''),
    count: refs.length,
    sparseAx: refs.length < 3,
    refs,
    refMap,
    snapshotText: lines.join('\n'),
  };
}

function buildAxCollectScript(options = {}) {
  const maxItems = Math.min(Math.max(Number(options.maxItems) || 120, 10), 300);
  const includeText = options.includeText !== false;
  return `(function () {
    ${PAGE_HELPERS_JS}
    const MAX = ${maxItems};
    const isVis = (el) => {
      if (!el || !el.isConnected) return false;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const esc = (v) => (window.CSS && CSS.escape) ? CSS.escape(v) : String(v).replace(/[^a-zA-Z0-9_-]/g, '\\\\$&');
    const buildSel = (el) => {
      if (el.getAttribute('data-testid')) return '[data-testid="' + el.getAttribute('data-testid').replace(/"/g, '\\\\"') + '"]';
      if (el.id) return '#' + esc(el.id);
      if (el.name) return el.tagName.toLowerCase() + '[name="' + String(el.name).replace(/"/g, '\\\\"') + '"]';
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && parts.length < 4) {
        let p = cur.tagName.toLowerCase();
        if (cur.id) { parts.unshift('#' + esc(cur.id)); break; }
        const sibs = cur.parentElement ? Array.from(cur.parentElement.children).filter(c => c.tagName === cur.tagName) : [];
        if (sibs.length > 1) p += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
        parts.unshift(p);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    };
    // Hunt 58 (d4): refs from an earlier snapshot (or a Set-of-Marks overlay, which numbers a different list) stay
    // on their elements; querySelector('[data-akron-ref="@e5"]') then found the OLD @e5 first and the agent clicked
    // the wrong thing. Every snapshot starts from a clean page.
    try { document.querySelectorAll('[data-akron-ref]').forEach((n) => n.removeAttribute('data-akron-ref')); } catch (_) {}
    const candidates = Array.from(document.querySelectorAll(
      'a[href], button, input:not([type=hidden]), select, textarea, [role="button"], [role="link"], [role="textbox"], [role="combobox"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [tabindex]:not([tabindex="-1"]), canvas, svg[role], [contenteditable="true"]'
    )).filter(isVis).slice(0, MAX);

    const nodes = candidates.map((el, i) => {
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role')
        || (tag === 'a' ? 'link'
          : tag === 'button' ? 'button'
          : tag === 'select' ? 'combobox'
          : tag === 'textarea' ? 'textbox'
          : tag === 'canvas' ? 'canvas'
          : tag === 'input' ? (el.type === 'checkbox' ? 'checkbox' : el.type === 'radio' ? 'radio' : (el.type === 'submit' || el.type === 'button' ? 'button' : 'textbox'))
          : 'control');
      const r = el.getBoundingClientRect();
      let labelText = el.getAttribute('aria-label') || '';
      if (!labelText && el.id) {
        const lbl = document.querySelector('label[for="' + el.id.replace(/"/g, '\\\\"') + '"]');
        if (lbl) labelText = lbl.innerText || '';
      }
      const secret = akronIsSecret(el);
      if (secret) akronMarkSecret(el);
      const text = (labelText || (secret ? '' : (el.innerText || el.value)) || el.getAttribute('placeholder') || el.getAttribute('title') || '').trim();
      const refTag = '@e' + (i + 1);
      try { el.setAttribute('data-akron-ref', refTag); } catch (_) {}
      return {
        role,
        tag,
        name: text.slice(0, 90),
        ariaLabel: el.getAttribute('aria-label') || '',
        placeholder: el.getAttribute('placeholder') || '',
        id: el.id || '',
        testId: el.getAttribute('data-testid') || el.getAttribute('data-test') || '',
        nameAttr: el.getAttribute('name') || '',
        autocomplete: el.getAttribute('autocomplete') || '',
        href: el.getAttribute('href') || '',
        type: (el.getAttribute('type') || '').toLowerCase(),
        secret: !!secret,
        value: secret ? (el.value ? '[redacted]' : '') : (el.value != null ? String(el.value).slice(0, 60) : ''),
        checked: (el.type === 'checkbox' || el.type === 'radio') ? !!el.checked : undefined,
        disabled: !!el.disabled,
        interactive: true,
        selector: '[data-akron-ref="' + refTag + '"]',
        fallbackSelector: buildSel(el),
        bbox: { x: r.left, y: r.top, w: r.width, h: r.height },
      };
    });
    return {
      title: document.title || '',
      url: location.href || '',
      textSummary: ${includeText ? '(document.body ? document.body.innerText : "").slice(0, 4000)' : '""'},
      hints: akronGateHints(),
      nodes,
    };
  })()`;
}

// ---------- 2. Set-of-Marks Visual Fallback ----------

function buildSomOverlayScript(action = 'show') {
  if (action === 'clear') {
    return `(function () {
      const el = document.getElementById('__akron_som_layer__');
      if (el) el.remove();
      return { ok: true, cleared: true };
    })()`;
  }
  return `(function () {
    const old = document.getElementById('__akron_som_layer__');
    if (old) old.remove();
    const layer = document.createElement('div');
    layer.id = '__akron_som_layer__';
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
    try { document.querySelectorAll('[data-akron-ref]').forEach((n) => n.removeAttribute('data-akron-ref')); } catch (_) {} // no stale refs (d4)
    const targets = Array.from(document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, [role="button"], canvas, [tabindex]:not([tabindex="-1"])'));
    const marks = [];
    let idx = 1;
    for (const el of targets) {
      if (marks.length >= 80) break;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > window.innerHeight) continue;
      const ref = '@e' + idx++;
      try { el.setAttribute('data-akron-ref', ref); } catch (_) {}
      const badge = document.createElement('div');
      badge.textContent = ref;
      badge.style.cssText = 'position:fixed;left:' + Math.max(2, Math.round(r.left)) + 'px;top:' + Math.max(2, Math.round(r.top)) + 'px;background:#0f766e;color:#ecfdf5;font:700 10px/1.1 ui-monospace,monospace;padding:2px 4px;border-radius:4px;border:1px solid #34d399;box-shadow:0 2px 6px rgba(0,0,0,.45);';
      layer.appendChild(badge);
      marks.push({ ref, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height), tag: el.tagName.toLowerCase() });
    }
    document.documentElement.appendChild(layer);
    return { ok: true, count: marks.length, marks };
  })()`;
}

// ---------- 3. RFC 6238 TOTP + Zero-Exposure Secret Vault Autofill ----------

const BASE32_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function decodeBase32(input) {
  const clean = String(input || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHA.indexOf(clean[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function parseTotpUri(raw) {
  const s = String(raw || '').trim();
  if (/^otpauth:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      return {
        secret: u.searchParams.get('secret') || '',
        digits: Number(u.searchParams.get('digits')) || 6,
        period: Number(u.searchParams.get('period')) || 30,
        algorithm: (u.searchParams.get('algorithm') || 'sha1').toLowerCase(),
      };
    } catch (_) {}
  }
  return { secret: s, digits: 6, period: 30, algorithm: 'sha1' };
}

function computeTotp(secretOrUri, opts = {}) {
  const parsed = parseTotpUri(secretOrUri);
  const key = decodeBase32(parsed.secret);
  if (!key.length) throw new Error('Invalid Base32 TOTP secret');
  const digits = Math.min(8, Math.max(6, Number(opts.digits || parsed.digits) || 6));
  const period = Math.max(5, Number(opts.period || parsed.period) || 30);
  const algo = ['sha1', 'sha256', 'sha512'].includes(String(opts.algorithm || parsed.algorithm).toLowerCase())
    ? String(opts.algorithm || parsed.algorithm).toLowerCase()
    : 'sha1';
  const nowSec = Math.floor((opts.nowMs != null ? Number(opts.nowMs) : Date.now()) / 1000);
  const counter = Math.floor(nowSec / period);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac(algo, key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const codeInt = (
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  ) % Math.pow(10, digits);
  return {
    code: String(codeInt).padStart(digits, '0'),
    digits,
    period,
    remainingSec: period - (nowSec % period),
  };
}

/**
 * Exact http(s) origin of a URL, or '' when there is none. A scheme-less bare host ("example.com",
 * "example.com:8443/x") is taken as https://. Anything else (other schemes, free text) gives ''.
 */
function normalizeOrigin(urlOrOrigin) {
  const raw = String(urlOrOrigin == null ? '' : urlOrOrigin).trim();
  if (!raw || /[\s\u0000-\u001f]/.test(raw)) return '';
  let candidate = raw;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    candidate = raw;
  } else if (/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?::\d{1,5})?(?:[/?#].*)?$/i.test(raw) || /^localhost(?::\d{1,5})?(?:[/?#].*)?$/i.test(raw)) {
    candidate = 'https://' + raw;
  } else {
    return '';
  }
  try {
    const u = new URL(candidate);
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.host || u.username || u.password) return '';
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch (_) { return ''; }
}

function isOriginAllowedForVault(pageUrl, expectedOrigin) {
  const pageOrig = normalizeOrigin(pageUrl);
  const expOrig = normalizeOrigin(expectedOrigin);
  if (!pageOrig || !expOrig) return false;
  return pageOrig === expOrig;
}

/**
 * Decide which origin a fill may use. `tabUrl` must be the URL of the tab that is really being filled,
 * read by the app right before the fill (never a value a caller or a model typed). It has to be http(s);
 * the origin is its exact scheme+host+port. A caller-given expectedOrigin is only an extra constraint.
 */
function decideVaultOrigin({ tabUrl, expectedOrigin } = {}) {
  let u;
  try { u = new URL(String(tabUrl || '')); } catch (_) { u = null; }
  if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:') || !u.host) {
    return { ok: false, blocked: true, error: 'Vault autofill needs the real http(s) URL of the tab being filled' };
  }
  const origin = `${u.protocol}//${u.host}`.toLowerCase();
  if (expectedOrigin && !isOriginAllowedForVault(origin, expectedOrigin)) {
    return { ok: false, blocked: true, error: `Origin mismatch: tab is "${origin}", caller expected "${normalizeOrigin(expectedOrigin)}"` };
  }
  return { ok: true, origin };
}

// What a field must look like before the vault types a username or a one-time code into it. A model can pass its
// own selectors, and a filled field can be read back from a screenshot, so a selector may not point at any text box.
const OTP_NAME_RE = /otp|totp|2fa|mfa|one[-_ ]?time|verification|auth.*code|security[-_ ]?code/;
const NOT_OTP_RE = /promo|coupon|zip|postal|post_code|discount|gift|referral|country|cvc|cvv|csc|card/;
const USER_NAME_RE = /user|email|login|account/;
const DEFAULT_TOTP_SELECTOR = 'input[autocomplete="one-time-code"], input[name*="otp" i], input[name*="totp" i], input[name*="2fa" i], input[name*="mfa" i], input[name*="verification" i], input[name*="one-time" i], input[name*="one_time" i], input[name*="auth" i][name*="code" i], input[id*="otp" i], input[id*="totp" i], input[id*="2fa" i], input[id*="mfa" i], input[id*="verification" i], input[aria-label*="verification code" i], input[aria-label*="one-time" i], input[placeholder*="verification code" i]';

/**
 * ONE script that fills every field. It re-checks the top frame and `location.origin` itself, so a tab that
 * navigated after the URL was read gets nothing. The password goes only into input[type=password];
 * username and one-time code only into <input> text-like fields. Values use the native setter + input/change
 * events, and filled fields are marked data-akron-vault so snapshots redact them.
 */
function buildVaultFillScript(origin, assignments) {
  const list = (Array.isArray(assignments) ? assignments : []).map((a) => ({
    field: String(a.field), selector: String(a.selector || '').slice(0, 500), value: String(a.value),
  }));
  return `(function () {
    ${PAGE_HELPERS_JS}
    var EXPECTED = ${JSON.stringify(String(origin))};
    var ITEMS = ${JSON.stringify(list)};
    var OTP_RE = new RegExp(${JSON.stringify(OTP_NAME_RE.source)}, 'i');
    var NOT_OTP_RE = new RegExp(${JSON.stringify(NOT_OTP_RE.source)}, 'i');
    var USER_RE = new RegExp(${JSON.stringify(USER_NAME_RE.source)}, 'i');
    function attr(el, n) { return String(el.getAttribute(n) || ''); }
    function looksOtp(el) {
      var ac = attr(el, 'autocomplete').toLowerCase();
      if (ac.indexOf('one-time-code') >= 0) return true;
      if (/(^|\\s)cc-/.test(ac)) return false;
      var hay = [attr(el, 'name'), attr(el, 'id'), attr(el, 'aria-label'), attr(el, 'placeholder')].join(' ');
      if (!OTP_RE.test(hay) || NOT_OTP_RE.test(hay)) return false;
      var ml = el.maxLength, im = attr(el, 'inputmode').toLowerCase(), ty = String(el.type || '').toLowerCase();
      return (ml > 0 && ml <= 8) || im === 'numeric' || im === 'decimal' || ty === 'number' || ty === 'tel';
    }
    function looksUser(el) {
      var ty = String(el.type || '').toLowerCase();
      if (ty === 'email') return true;
      if (/username|email/i.test(attr(el, 'autocomplete'))) return true;
      return USER_RE.test(attr(el, 'name') + ' ' + attr(el, 'id'));
    }
    var out = { ok: true, applied: [], refused: [], missing: [] };
    try {
      if (window.top !== window.self || location.origin !== EXPECTED) return JSON.stringify({ ok: false, applied: [], refused: [], reason: 'origin' });
      var setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      var TEXTY = ['text', 'email', 'tel', 'number', 'search', 'url', ''];
      for (var i = 0; i < ITEMS.length; i++) {
        var it = ITEMS[i];
        if (window.top !== window.self || location.origin !== EXPECTED) break;
        var el = null;
        var check = it.field === 'totp' ? looksOtp : (it.field === 'username' ? looksUser : null);
        try {
          if (check) {
            var all = document.querySelectorAll(it.selector), anyInput = false;
            for (var k = 0; k < all.length; k++) {
              var c = all[k];
              if (!c || c.tagName !== 'INPUT' || c.disabled || c.readOnly) continue;
              // Only fields a person could type into are candidates (round 17): a hidden user_id or a
              // remember_user checkbox earlier in the page must not hide the real login box.
              if (TEXTY.indexOf(String(c.type || '').toLowerCase()) < 0) continue;
              anyInput = true;
              if (check(c)) { el = c; break; }
            }
            if (!el && anyInput) { out.refused.push(it.field); continue; }
          } else { el = document.querySelector(it.selector); }
        } catch (e) { el = null; }
        if (!el || el.tagName !== 'INPUT' || el.disabled || el.readOnly) { out.missing.push(it.field); continue; }
        var t = String(el.type || '').toLowerCase();
        if (it.field === 'password') { if (t !== 'password') { out.missing.push(it.field); continue; } }
        else if (TEXTY.indexOf(t) < 0) { out.missing.push(it.field); continue; }
        el.focus();
        setter.call(el, it.value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.setAttribute('data-akron-vault', '1');
        akronMarkSecret(el);
        out.applied.push(it.field);
      }
    } catch (e) { out.ok = false; out.reason = 'error'; }
    return JSON.stringify(out);
  })()`;
}

/** Read what a tool returned (string, or an object with result/value/text) as a plain value. */
function unwrapToolValue(out) {
  let v = out;
  for (let i = 0; i < 3 && v && typeof v === 'object' && !Array.isArray(v); i++) {
    if ('result' in v) v = v.result;
    else if ('value' in v) v = v.value;
    else if ('text' in v) v = v.text;
    else if ('output' in v) v = v.output;
    else break;
  }
  return v;
}

function parseVaultFillResult(out) {
  let v = unwrapToolValue(out);
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { return { ok: false, applied: [] }; } }
  if (!v || typeof v !== 'object') return { ok: false, applied: [] };
  return { ok: v.ok !== false, applied: Array.isArray(v.applied) ? v.applied.map(String) : [], refused: Array.isArray(v.refused) ? v.refused.map(String) : [], missing: Array.isArray(v.missing) ? v.missing.map(String) : [], reason: v.reason };
}

/** Fill through the extension: read the tab's real URL right before, fill with one guarded script. */
async function vaultAutofillViaTool({ callTool, tabId, expectedOrigin, selectors, store, nowMs } = {}) { // registry bucket 'ext'
  if (typeof callTool !== 'function') return { ok: false, error: 'No browser connection for vault autofill' };
  let tabUrl = '';
  try {
    const raw = unwrapToolValue(await callTool('execute_javascript', { code: 'location.href', expression: 'location.href' }, tabId));
    tabUrl = typeof raw === 'string' ? raw.replace(/^"|"$/g, '') : '';
  } catch (e) { return { ok: false, error: `Could not read the tab URL: ${e.message}` }; }
  return vaultAutofill({
    tabUrl, expectedOrigin, selectors, store, nowMs, registryKey: 'ext',
    injectFn: async (assignments, { origin }) => {
      const code = buildVaultFillScript(origin, assignments);
      let res;
      try { res = await callTool('execute_javascript', { code, expression: code }, tabId); } catch (e) { return { ok: false, applied: [], reason: String((e && e.message) || e || 'the browser call failed').slice(0, 200) }; }
      return parseVaultFillResult(res);
    },
  });
}

/** Fill the in-app browser pane: URL from the pane's own webview, one guarded script. */
async function vaultAutofillInApp({ getURL, executeJS, expectedOrigin, selectors, store, nowMs } = {}) {
  return vaultAutofill({
    tabUrl: typeof getURL === 'function' ? getURL() : '', expectedOrigin, selectors, store, nowMs, registryKey: 'app',
    injectFn: async (assignments, { origin }) => {
      const r = await executeJS(buildVaultFillScript(origin, assignments));
      return r && r.ok ? parseVaultFillResult(r.result) : { ok: false, applied: [], reason: String((r && r.error) || 'the page script did not run').slice(0, 200) };
    },
  });
}

function setVaultCredential({ origin, username = '', password = '', totpSecret = '', store = secretstore } = {}) {
  const orig = normalizeOrigin(origin);
  if (!orig) throw new Error('A valid http(s) origin is required (for example https://example.com)');
  if (username) store.set(`vault:${orig}:username`, String(username));
  if (password) store.set(`vault:${orig}:password`, String(password));
  if (totpSecret) store.set(`vault:${orig}:totp`, String(totpSecret));
  return { ok: true, origin: orig, hasUsername: !!username, hasPassword: !!password, hasTotp: !!totpSecret };
}

/**
 * Remove every vault:<origin>:* secret of a site (username, password, totp and anything else stored under that
 * exact origin) and forget what was filled for it, so removing a site leaves nothing behind.
 */
function deleteVaultCredential(origin, { store = secretstore } = {}) {
  const orig = normalizeOrigin(origin);
  if (!orig) return { ok: false, error: 'A valid http(s) origin is required', removed: [] };
  const prefix = `vault:${orig}:`;
  const names = new Set(['username', 'password', 'totp'].map((n) => prefix + n));
  try {
    const rows = typeof store.list === 'function' ? store.list() : [];
    for (const r of Array.isArray(rows) ? rows : []) {
      const name = typeof r === 'string' ? r : (r && r.name);
      // The part after the prefix has no ':' so "https://a.test" never matches "https://a.test:8443".
      if (typeof name === 'string' && name.startsWith(prefix) && !name.slice(prefix.length).includes(':')) names.add(name);
    }
  } catch (_) {}
  const del = typeof store.del === 'function' ? store.del.bind(store) : (typeof store.delete === 'function' ? store.delete.bind(store) : null);
  const removed = [];
  for (const n of names) {
    let had = false;
    try { had = store.get(n) != null && store.get(n) !== ''; } catch (_) {}
    try { if (del) del(n); else if (typeof store.set === 'function') store.set(n, ''); } catch (_) {}
    if (had) removed.push(n.slice(prefix.length));
  }
  forgetVaultOrigin(orig);
  return { ok: true, origin: orig, removed };
}

/**
 * Resolve & inject vault credentials into the active page WITHOUT returning
 * plaintext secret values to the model.
 */
async function vaultAutofill({
  tabUrl,
  expectedOrigin,
  selectors = {},
  injectFn,
  store = secretstore,
  nowMs,
  registryKey = 'app',
} = {}) {
  // Only the real tab URL counts. A page URL typed by a caller or a model (pageUrl) is never trusted.
  const decision = decideVaultOrigin({ tabUrl, expectedOrigin });
  if (!decision.ok) return decision;
  const orig = decision.origin;
  const username = store.get(`vault:${orig}:username`);
  const password = store.get(`vault:${orig}:password`);
  const totpRaw = store.get(`vault:${orig}:totp`);
  if (!username && !password && !totpRaw) {
    return { ok: false, origin: orig, error: `No vault credentials saved for ${orig}` };
  }

  let totpCode = null;
  if (totpRaw) {
    try { totpCode = computeTotp(totpRaw, { nowMs }).code; } catch (_) {}
  }

  const filledFields = [];
  const refused = [];
  const missing = [];
  let aborted = '';
  if (typeof injectFn === 'function') {
    const assignments = [];
    if (username && (selectors.username || 'input[type="email"], input[name*="user" i], input[name*="email" i], input[autocomplete="username"]')) {
      assignments.push({ field: 'username', selector: selectors.username || 'input[type="email"], input[name*="user" i], input[name*="email" i], input[autocomplete="username"]', value: username });
    }
    if (password) {
      assignments.push({ field: 'password', selector: selectors.password || 'input[type="password"], input[autocomplete="current-password"]', value: password });
    }
    if (totpCode) {
      assignments.push({ field: 'totp', selector: selectors.totp || DEFAULT_TOTP_SELECTOR, value: totpCode });
    }
    const res = await injectFn(assignments, { origin: orig });
    const applied = Array.isArray(res && res.applied) ? res.applied : [];
    filledFields.push(...applied);
    // Keep what was filled in main memory only, so browser_js / execute_javascript results can be scrubbed.
    const filledValues = { username, password, totp: totpCode };
    for (const f of applied) rememberVaultFilled(registryKey, orig, filledValues[f]);
    if (res && Array.isArray(res.refused)) refused.push(...res.refused.map(String));
    if (res && Array.isArray(res.missing)) missing.push(...res.missing.map(String).filter((f) => !applied.includes(f)));
    if (!res || res.ok === false) aborted = (res && res.reason) || 'the fill script did not run'; // round 18: say why
  } else {
    if (username) filledFields.push('username');
    if (password) filledFields.push('password');
    if (totpCode) filledFields.push('totp');
  }

  const out = {
    ok: filledFields.length > 0 && !refused.length && !aborted, // a fill that stopped half way is not a success
    origin: orig,
    filledFields,
    totpApplied: filledFields.includes('totp'),
    masked: true,
    // Security invariant: never expose plaintext credential material in return payload.
  };
  if (refused.length) {
    out.refused = refused;
    out.error = `Refused to fill: the ${refused.join(' and ')} selector points at a field that is not a ${refused.map((f) => (f === 'totp' ? 'one-time-code' : 'username/email/login')).join(' / ')} field.`;
  }
  // A saved value with no field on this page (two-step sign-in, or the field is not shown yet) is said, not hidden.
  if (aborted && !out.error) out.error = `Fill stopped (${aborted === 'origin' ? 'the tab left the saved site or the form is in a frame' : aborted}); nothing more was typed.`;
  if (missing.length) { out.missing = missing; out.note = `No fillable ${missing.join(' / ')} field on this page yet; it was not filled.`; }
  return out;
}

// ---------- 4. Human Handoff Pause / Resume (CAPTCHA / 2FA / Checkout) ----------

const pendingHandoffs = new Map();

const CAPTCHA_WIDGET_RE = /recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha|geetest/;
const CAPTCHA_URL_RE = /captcha|__cf_chl|cdn-cgi\/challenge-platform|arkoselabs/;
const CAPTCHA_TEXT_RE = /verify you are human|verify you are not a robot|are you a robot|i'?m not a robot|i am not a robot|(solve|complete|answer) (the |this )?(re|h)?captcha/;
// A page that plainly asks for a sign-in code (no labelled input needed); a page that only mentions 2FA does not count.
const CODE_TEXT_RE = /(two-factor|two-step|2-step|2fa|multi-factor) (verification|authentication|security|login)? ?code (is )?(required|needed|sent)|enter the (6-digit |verification |security |authentication )?code (we|that we) (sent|texted|emailed)/;
const CODE_FIELD_RE = /one-time-code|(^|[^a-z])(otp|totp|mfa|2fa)([^a-z]|$)|(verification|authentication|authenticator|sms|login|confirmation)[-_ ]?code|passcode/;
// Card fields (cc-csc, cvc, securityCode on a payment form) are never a 2FA prompt.
const CARD_HINT_RE = /cc-|cvc|cvv|csc|card/;

/** Does the vault hold a TOTP secret for this page's origin? (Then the bot fills the code itself, no human needed.) */
function vaultHasTotp(url, store = secretstore) {
  try {
    const orig = normalizeOrigin(url);
    return !!(orig && store.get(`vault:${orig}:totp`));
  } catch (_) { return false; }
}

// A gate needs a visible challenge signal. "Protected by reCAPTCHA" fine print or an article that mentions
// two-factor login is not a gate. Hints: iframe srcs / element classes+ids (frames, selectors) and input
// attributes (inputs), from the snapshot. hasTotp = the vault can fill the code, so no human is needed.
const CHECKOUT_PAGE_RE = /\/checkout\b|place your order|confirm payment|credit card number|cardnumber|cvc|stripe-card/;

function detectHumanGate({ url = '', title = '', text = '', selectors = [], frames = [], inputs = [], hasTotp = false } = {}) {
  const hay = `${url}\n${title}\n${text}`.toLowerCase();
  const widgetHints = [].concat(selectors || [], frames || []).map(String).join(' ').toLowerCase().replace(/grecaptcha-badge/g, '');
  if (CAPTCHA_WIDGET_RE.test(widgetHints) || CAPTCHA_URL_RE.test(String(url).toLowerCase()) || CAPTCHA_TEXT_RE.test(`${title}\n${text}`.toLowerCase())) {
    return { gated: true, gateType: 'captcha', reason: 'CAPTCHA or anti-bot challenge detected; human completion required.' };
  }
  const inputHints = (Array.isArray(inputs) ? inputs : []).map(String).join('\n').toLowerCase();
  const codeHints = inputHints.split('\n').filter((h) => !CARD_HINT_RE.test(h)).join('\n');
  if (!hasTotp && (CODE_FIELD_RE.test(codeHints) || CODE_TEXT_RE.test(`${title}\n${text}`.toLowerCase()))) {
    return { gated: true, gateType: '2fa', reason: '2FA/OTP authentication prompt detected; waiting for human confirmation.' };
  }
  // Owner rule (12 Dec 2026): the bot may type the emails, passwords and card details the user gave it, so card
  // fields no longer stop the run. Only the final click that pays or places the order needs the user's yes.
  if (CHECKOUT_PAGE_RE.test(hay)) {
    return { gated: false, gateType: 'checkout', reason: '', note: 'Checkout page: fill in the email, address and card details the user gave you, then ask the user before the final Place order / Pay click. That click (also Enter in the card form, or a script that submits) is blocked until the user approves it.' };
  }
  return { gated: false, gateType: null, reason: '' };
}

// Hunt 58 (d18): with no `signal`, a CAPTCHA / 2FA gate the user never resumed kept the tool call and its
// pendingHandoffs entry waiting forever. A handoff now ends by itself after timeoutMs (default 15 minutes).
const HANDOFF_TIMEOUT_MS = 15 * 60 * 1000;
function requestHumanHandoff({ pauseId, gateType = 'manual', reason = 'Waiting for human intervention', url = '', signal, timeoutMs = HANDOFF_TIMEOUT_MS } = {}) {
  const id = String(pauseId || `handoff_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const entry = {
      id,
      gateType,
      reason,
      url,
      createdAt: Date.now(),
      resolve: (outcome) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (pendingHandoffs.get(id) === entry) pendingHandoffs.delete(id);
        resolve(outcome);
      },
    };
    pendingHandoffs.set(id, entry);
    const ms = Number(timeoutMs);
    if (Number.isFinite(ms) && ms > 0) {
      timer = setTimeout(() => entry.resolve({ ok: false, resumed: false, action: 'timeout', pauseId: id }), ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }
    if (signal) {
      if (signal.aborted) {
        entry.resolve({ ok: false, resumed: false, action: 'aborted' });
        return;
      }
      signal.addEventListener('abort', () => entry.resolve({ ok: false, resumed: false, action: 'aborted' }), { once: true });
    }
  });
}

function resumeHumanGate(pauseId, action = 'continue') {
  const entry = pendingHandoffs.get(String(pauseId || ''));
  if (!entry) return { ok: false, error: 'No pending human handoff with that id' };
  const ok = action !== 'cancel' && action !== 'abort';
  entry.resolve({ ok, resumed: ok, action: String(action || 'continue'), pauseId: entry.id });
  return { ok: true, pauseId: entry.id, action: String(action || 'continue') };
}

function listPendingHandoffs() {
  return [...pendingHandoffs.values()].map((h) => ({
    id: h.id,
    gateType: h.gateType,
    reason: h.reason,
    url: h.url,
    createdAt: h.createdAt,
  }));
}


// ---------- 5. Vault values stay out of the model (re-hunt 9) ----------
// Main-memory only: what the vault filled into a pane, so a later browser_js result that reads the field back
// (input.value, innerHTML, a JSON dump of the form) is scrubbed before the model sees it.
const VAULT_HIDDEN = '[vault value hidden]';
// Safety TTL only: an origin's values are kept while a tab/pane is still on that origin, and every use refreshes it.
const VAULT_TTL_MS = 24 * 60 * 60 * 1000;
const VAULT_OPEN_GRACE_MS = 3000; // a fill is never dropped by a tab list read a moment before it
// key ('app' | 'ext') -> Map<origin, { at, values:Set<string> }>
const vaultFilled = new Map();
// key -> Set<origin> of the tabs/panes open right now, or absent when not known (then only the TTL applies)
const vaultOpen = new Map();

function liveOrigins(key) {
  const k = String(key);
  const m = vaultFilled.get(k);
  if (!m) return null;
  const now = Date.now();
  const open = vaultOpen.get(k);
  for (const [o, e] of m) {
    if (now - e.at > VAULT_TTL_MS || (open && !open.has(o) && now - e.filledAt > VAULT_OPEN_GRACE_MS)) m.delete(o);
  }
  if (!m.size) { vaultFilled.delete(k); return null; }
  return m;
}

function rememberVaultFilled(key, origin, value) {
  if (value == null || value === '') return;
  const k = String(key || 'app');
  const o = normalizeOrigin(origin) || String(origin || '');
  let m = vaultFilled.get(k);
  if (!m) { m = new Map(); vaultFilled.set(k, m); }
  let e = m.get(o);
  if (!e) { e = { at: Date.now(), filledAt: Date.now(), values: new Set() }; m.set(o, e); }
  e.at = e.filledAt = Date.now();
  e.values.add(String(value));
  const open = vaultOpen.get(k);
  if (open && o) open.add(o); // the tab being filled is open by definition
}
function forgetVaultFilled(key) {
  if (key == null) { vaultFilled.clear(); vaultOpen.clear(); } else { vaultFilled.delete(String(key)); vaultOpen.delete(String(key)); }
}
/** Forget one site's remembered values in every bucket (used when its credentials are deleted). */
function forgetVaultOrigin(origin) {
  const o = normalizeOrigin(origin) || String(origin || '');
  for (const [k, m] of vaultFilled) { m.delete(o); if (!m.size) vaultFilled.delete(k); }
}
/**
 * Tell the registry which pages are open now (the URLs of every tab/pane of this bucket). An origin whose last tab
 * closed or navigated away is dropped; pass null when the list is not known (only the safety TTL then applies).
 */
function noteVaultOpenTabs(key, urls) {
  const k = String(key || 'app');
  if (!Array.isArray(urls)) { vaultOpen.delete(k); return; }
  const set = new Set();
  for (const u of urls) { const o = normalizeOrigin(u); if (o) set.add(o); }
  vaultOpen.set(k, set);
  liveOrigins(k);
}

/** True while the vault holds filled values in this bucket (for `origin`, when given: that tab's own origin). */
function vaultBucketLive(key = 'app', origin = null) {
  const m = liveOrigins(key);
  if (!m) return false;
  if (origin) {
    const e = m.get(normalizeOrigin(origin) || String(origin));
    if (!e || !e.values.size) return false;
    e.at = Date.now();
    return true;
  }
  for (const e of m.values()) if (e.values.size) { e.at = Date.now(); return true; }
  return false;
}
/**
 * Does opening this URL carry a remembered vault value out to ANOTHER origin? (re-hunt 11)
 * Only values of 6+ characters count (a short name or "yes" is not a secret worth blocking a site for), and only
 * when the destination origin differs from the origin the vault filled them on (a value in a query/path to its own
 * site is the site's own business). Plain, URL-decoded and encoded forms are checked, in both buckets.
 */
const VAULT_URL_MIN_LEN = 6;
function urlLeaksVault(url) {
  const s = String(url == null ? '' : url);
  if (!s) return false;
  const forms = [s];
  try { forms.push(decodeURIComponent(s)); } catch (_) {}
  try { forms.push(decodeURIComponent(s.replace(/\+/g, ' '))); } catch (_) {}
  let dest = null;
  try { dest = new URL(s).origin; } catch (_) { dest = null; }
  if (dest === 'null') dest = null;
  for (const key of ['app', 'ext']) {
    const m = liveOrigins(key);
    if (!m) continue;
    for (const [fillOrigin, e] of m) {
      if (dest && dest === fillOrigin) continue; // same site as the fill: not a leak
      for (const v of e.values) {
        if (String(v).length < VAULT_URL_MIN_LEN) continue;
        for (const variant of secretVariants(v)) {
          if (variant.length < VAULT_URL_MIN_LEN) continue;
          if (forms.some((f) => f.includes(variant))) return true;
        }
      }
    }
  }
  return false;
}

function secretVariants(v) {
  const out = new Set([v]);
  try { out.add(JSON.stringify(v).slice(1, -1)); } catch (_) {}
  try { out.add(encodeURIComponent(v)); } catch (_) {}
  try { const b = Buffer.from(v, 'utf8').toString('base64'); out.add(b); out.add(b.replace(/=+$/, '')); } catch (_) {}
  out.add(v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'));
  return [...out].filter((x) => x && x.length >= 1);
}

/**
 * Replace every vault value filled in this pane (plain, JSON-escaped, URL/base64/HTML-encoded, inside longer
 * strings) with "[vault value hidden]". `result` may be any JSON-able value. Returns the same type back.
 * opts.origin is accepted for callers but never limits the scrub (values leave only with their tab, the safety TTL, or forgetVaultFilled).
 */
function scrubVaultValues(result, { key = 'app', origin = null } = {}) {
  const keys = key === 'ext' ? ['ext'] : [String(key)];
  const secrets = [];
  for (const k of keys) {
    // Union of every live origin's values. A different origin (a 3DS redirect, a payment provider's page) is
    // scrubbed all the same: over-scrubbing is harmless. An origin leaves only when its last tab is gone or its TTL ends.
    const m = liveOrigins(k);
    if (!m) continue;
    for (const e of m.values()) { e.at = Date.now(); for (const v of e.values) if (v.length >= 3 || k === 'app' || k === 'ext') secrets.push(v); }
  }
  if (!secrets.length || result == null) return result;
  const variants = [];
  for (const v of secrets) {
    for (const x of secretVariants(v)) variants.push(x);
    // A 1-2 character secret would shred every result; only the exact whole value is hidden then.
  }
  variants.sort((a, b) => b.length - a.length);
  const scrubStr = (str) => {
    let t = String(str);
    for (const v of variants) { if (v.length < 3 && t !== v) continue; if (t.includes(v)) t = t.split(v).join(VAULT_HIDDEN); }
    return t;
  };
  if (typeof result === 'string') return scrubStr(result);
  if (typeof result === 'object') {
    let json;
    try { json = JSON.stringify(result); } catch (_) { return VAULT_HIDDEN; }
    if (typeof json !== 'string') return result;
    const cleaned = scrubStr(json);
    if (cleaned === json) return result;
    try { return JSON.parse(cleaned); } catch (_) { return cleaned; }
  }
  return typeof result === 'number' || typeof result === 'boolean' ? (scrubStr(String(result)) === String(result) ? result : VAULT_HIDDEN) : result;
}

// ---------- 6. Checkout enforcement (re-hunt 9) ----------
// Final-payment actions on a checkout page never run on the model's say-so: the executors ask the user first.
const PAY_TARGET_RE = new RegExp([
  '\\bpay(?:ing)?\\b', '\\bpay ?now\\b', 'place (?:your |my |the )?order', 'buy ?now', 'purchase', 'confirm (?:your |my |the )?(?:order|payment|purchase)',
  'complete (?:your |my |the )?(?:order|purchase|payment|checkout)', 'submit (?:your |my |the )?(?:order|payment)', '\\bcheck ?out\\b', 'order now', 'pay securely', 'make payment',
  // de
  'bezahlen', 'jetzt kaufen', 'kostenpflichtig bestellen', 'zahlungspflichtig', 'bestellung aufgeben', 'jetzt bestellen', 'kaufen',
  // es
  'pagar', 'comprar ahora', 'comprar', 'realizar (?:el )?pedido', 'confirmar (?:el )?(?:pedido|pago|compra)', 'finalizar compra',
  // fr
  'payer', 'acheter', 'passer la commande', 'valider (?:la |ma )?commande', 'confirmer (?:la |ma )?(?:commande|paiement)', 'finaliser',
  // zh, hi, bn, ar
  '支付', '付款', '下单', '提交订单', '立即购买', '购买', '结算', 'भुगतान', 'खरीद', 'ऑर्डर', 'পেমেন্ট', 'কিনু', 'অর্ডার', 'ادفع', 'الدفع', 'شراء', 'اطلب', 'تأكيد الطلب',
].join('|'), 'i');
const SUBMIT_JS_RE = /submit\s*\(|\.submit\b|requestSubmit|\.click\b|dispatchEvent|\[\s*['"`]click['"`]\s*\]|location(?:\.href)?\s*=|new\s+MouseEvent|fetch\s*\(|XMLHttpRequest|sendBeacon/;
const ENTER_KEY_RE = /^(enter|return|numpadenter)$/i;

/** Is this label (text / aria-label / value / id / name / title) a final-payment control? */
function isPayActionLabel(label) { return PAY_TARGET_RE.test(String(label || '')); }
function isEnterKey(key) { return ENTER_KEY_RE.test(String(key || '').trim()); }
function isSubmitJs(code) { return SUBMIT_JS_RE.test(String(code || '')); }
/** URL / title only (no page JS). Widened in re-hunt 11: any page that looks like a place where money changes hands. */
const PAYMENT_URL_RE = new RegExp([
  '/check-?out', '/pay(?:ment|ments|ing)?(?:[/?#_.\\n-]|$)', '(?:^|[/.])pay\\.', '(?:^|[/.])checkout\\.', 'payment', '/billing', 'billing[-_ ]', '/subscribe', '/subscription', '/orders?(?:[/?#_.\\n-]|$)',
  '/cart/(?:confirm|checkout|review)', 'purchase', 'place[-_ ]?(?:your[-_ ])?order', 'confirm[-_ ](?:your[-_ ])?(?:order|payment)', '/buy(?:[/?#_.\\n-]|$)', '/upgrade', '/donate', '/invoice',
  'paypal\\.com', 'stripe\\.com', 'credit card number', 'cardnumber', 'cvc', 'stripe-card', '/kasse', '/bestellung', '/zahlung', '/paiement', '/pago', '/basket',
].join('|'), 'i');
function looksLikeCheckoutUrl(url, title) { return PAYMENT_URL_RE.test(`${url || ''}\n${title || ''}`.toLowerCase()); }
const PAY_FRAME_RE = /stripe|adyen|braintree|checkout\.com|paypal|klarna|square/i;
function isPayFrameSrc(src) { return PAY_FRAME_RE.test(String(src || '')); }
/** Payment page = card fields, a payment iframe, or a payment-like URL/title, or the old text patterns. */
function isCheckoutPage({ url = '', title = '', text = '', inputs = [], hasCardField = false, payFrame = false } = {}) {
  if (hasCardField || payFrame) return true;
  if (looksLikeCheckoutUrl(url, title)) return true;
  return CHECKOUT_PAGE_RE.test(`${url}\n${title}\n${text}\n${(inputs || []).join(' ')}`.toLowerCase());
}

/**
 * Read-only page script? (re-hunt 11) A tiny allowlist: no assignment, no regex/template literals, every name
 * and every call must be a known reading API. Anything else is "not read-only" and asks on a payment page.
 */
const RO_IDENTS = new Set(('document window location href title URL origin pathname search hash host hostname referrer body documentElement ' +
  'querySelector querySelectorAll getElementById getElementsByTagName getElementsByClassName getElementsByName getAttribute hasAttribute ' +
  'textContent innerText innerHTML outerHTML value checked length map filter slice join trim JSON stringify Array from Object keys values entries ' +
  'forEach some every find includes indexOf toLowerCase toUpperCase split String Number Boolean tagName id name type className children parentElement parentNode ' +
  'forms elements closest matches classList contains dataset placeholder disabled hidden nextElementSibling previousElementSibling firstElementChild ' +
  'innerWidth innerHeight scrollY scrollX readyState selectedIndex options text label return const let var function true false null undefined').split(/\s+/));
function isReadOnlyJs(code) {
  const src = String(code == null ? '' : code);
  if (!src.trim() || src.length > 600) return false;
  // Skeleton: strings become "", comments vanish; a "/" outside a comment (regex / division) or a backtick fails closed.
  let sk = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) { if (src[j] === '\\') j++; if (src[j] === '\n') return false; j++; }
      if (j >= src.length) return false;
      sk += '""'; i = j; continue;
    }
    if (c === '/') {
      if (src[i + 1] === '/') { const j = src.indexOf('\n', i); if (j < 0) break; i = j; sk += '\n'; continue; }
      if (src[i + 1] === '*') { const j = src.indexOf('*/', i + 2); if (j < 0) return false; i = j + 1; sk += ' '; continue; }
      return false;
    }
    if (c === '`') return false;
    sk += c;
  }
  sk = sk.replace(/\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=(?!=)/g, ' ').replace(/\}\s*\)\s*\(\s*\)/g, '}) ');
  if (/(^|[^=!<>])=(?![=>])/.test(sk)) return false;
  if (/[\])]\s*\(/.test(sk)) return false;
  // `?.(` is a call and `?.[` a computed member (`x?.["click"]?.()`): neither can be told apart from a write-like call.
  if (/\?\.\s*[(\[]/.test(sk)) return false;
  // A computed member access (`x[...]`) takes only a number or a plain name: never a string, expression or call.
  for (let i = sk.indexOf('['); i >= 0; i = sk.indexOf('[', i + 1)) {
    const before = sk.slice(0, i).replace(/\s+$/, '');
    const prev = before.slice(-1);
    const word = /([A-Za-z_$][\w$]*)$/.exec(before);
    const isMember = prev && (/[)\]"]/.test(prev) || (/[\w$]/.test(prev) && !(word && /^(?:return|in|of|typeof|void|else|case)$/.test(word[1]))));
    if (!isMember) continue;
    const close = sk.indexOf(']', i);
    const inner = close < 0 ? null : sk.slice(i + 1, close);
    if (inner == null || !/^\s*(?:\d+|[A-Za-z_$][\w$]*)\s*$/.test(inner)) return false;
  }
  const re = /(?<![\w$])[A-Za-z_$][\w$]*/g;
  let m;
  while ((m = re.exec(sk))) {
    const id = m[0];
    if (RO_IDENTS.has(id)) continue;
    if (id.length <= 2 && !/^\s*\(/.test(sk.slice(re.lastIndex))) continue; // a short local name (e, el, i), never called
    return false;
  }
  return true;
}

/**
 * Page script: what the click / Enter / script would hit, and whether the page is a payment page. Never reads field values.
 * mode: 'click' (selector + index), 'press' (the focused element), 'point' (x, y in page pixels), 'page' (state only).
 */
function buildCheckoutProbeScript(mode, selector, index, point) {
  const pt = point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) ? { x: Number(point.x), y: Number(point.y) } : null;
  return `(function () {
    try {
      function cardish(i) {
        var ac = String(i.getAttribute('autocomplete') || '').toLowerCase();
        if (ac.indexOf('cc-') === 0) return true;
        var n = (String(i.name || '') + ' ' + String(i.id || '')).toLowerCase();
        return /(^|[^a-z])(cc|card|cvc|cvv|csc)([^a-z]|$)/.test(n) || /cardnumber|cardnum|creditcard|ccnumber|cvcode/.test(n);
      }
      // A control that only takes focus / text / a toggle: clicking it can never submit a payment.
      function focusOnly(n) {
        if (!n) return false;
        var t = String(n.tagName || '').toUpperCase();
        if (t === 'TEXTAREA' || t === 'SELECT') return true;
        if (t === 'INPUT') return /^(text|email|password|tel|number|search|url|date|datetime-local|month|week|time|checkbox|radio)$/.test(String(n.type || 'text').toLowerCase());
        if (t === 'LABEL') { var c = n.control; return !c || (String(c.tagName || '').toUpperCase() !== 'LABEL' && focusOnly(c)); }
        return !!n.isContentEditable;
      }
      var inputs = Array.prototype.slice.call(document.querySelectorAll('input, select')).filter(function (i) { return String(i.type).toLowerCase() !== 'hidden'; });
      var hasCard = inputs.some(cardish);
      var payFrame = false;
      try {
        payFrame = Array.prototype.slice.call(document.querySelectorAll('iframe')).some(function (f) { return /stripe|adyen|braintree|checkout\\.com|paypal|klarna|square/i.test(String((f.getAttribute && f.getAttribute('src')) || f.src || '')); });
      } catch (e) {}
      var out = { url: location.href, title: document.title || '', text: String((document.body && document.body.innerText) || '').slice(0, 20000), hasCardField: hasCard, payFrame: payFrame, found: false, labels: [], inCardForm: false, submitLike: false, focusOnly: false };
      var el = null;
      var m = ${JSON.stringify(String(mode))};
      if (m === 'click') {
        try { el = document.querySelectorAll(${JSON.stringify(String(selector || ''))})[${Number(index) || 0}] || null; } catch (e) { el = null; }
      } else if (m === 'point') {
        try { el = ${pt ? `document.elementFromPoint(${pt.x}, ${pt.y})` : 'null'}; } catch (e) { el = null; }
      } else if (m === 'press') { el = document.activeElement; }
      if (!el) return out;
      out.found = true;
      var cands = [el];
      var up = el.closest && el.closest('button, a, [role=button], input, select, textarea, label, [onclick]');
      if (up && up !== el) cands.push(up);
      cands.forEach(function (c) {
        ['innerText', 'value', 'id', 'name', 'title'].forEach(function (p) { try { var v = c[p]; if (v && typeof v === 'string') out.labels.push(v.slice(0, 200)); } catch (e) {} });
        ['aria-label', 'data-testid', 'data-test', 'data-qa'].forEach(function (a) { var v = c.getAttribute && c.getAttribute(a); if (v) out.labels.push(String(v).slice(0, 200)); });
        if (c.getAttribute && /^(submit)$/i.test(c.getAttribute('type') || '') ) out.submitLike = true;
        if (c.tagName === 'BUTTON' && !(c.getAttribute('type'))) out.submitLike = true;
      });
      var target = up || el;
      out.focusOnly = focusOnly(target) && !(target.getAttribute && target.getAttribute('onclick'));
      var form = target.closest ? target.closest('form') : null;
      if (form) out.inCardForm = Array.prototype.slice.call(form.querySelectorAll('input, select')).some(cardish);
      out.tag = el.tagName;
      out.editable = String(el.tagName || '').toUpperCase() === 'TEXTAREA' || !!el.isContentEditable;
      return out;
    } catch (e) { return { error: String(e && e.message) }; }
  })()`;
}

module.exports = {
  normalizeRefId,
  buildCompactAxSnapshot,
  buildAxCollectScript,
  buildSomOverlayScript,
  decodeBase32,
  parseTotpUri,
  computeTotp,
  normalizeOrigin,
  isOriginAllowedForVault,
  decideVaultOrigin,
  buildVaultFillScript,
  parseVaultFillResult,
  vaultAutofillViaTool,
  vaultAutofillInApp,
  setVaultCredential,
  deleteVaultCredential,
  noteVaultOpenTabs,
  forgetVaultOrigin,
  vaultAutofill,
  detectHumanGate,
  vaultHasTotp,
  akronIsSecret,
  scrubVaultValues, rememberVaultFilled, forgetVaultFilled, vaultBucketLive, urlLeaksVault, unwrapToolValue, looksLikeCheckoutUrl, vaultHiddenText: () => VAULT_HIDDEN,
  isPayActionLabel, isEnterKey, isSubmitJs, isCheckoutPage, buildCheckoutProbeScript, isReadOnlyJs, isPayFrameSrc,
  akronMarkSecret,
  pageHelpersJs,
  requestHumanHandoff,
  resumeHumanGate,
  listPendingHandoffs,
};
