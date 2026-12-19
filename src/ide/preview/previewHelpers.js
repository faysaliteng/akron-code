// Live Preview pure helpers: URL allowlisting, dev-server detection, the
// element-picker selector builder, React fiber reading and agent-prompt
// formatting. Nothing here touches the network, Electron or React, so it is
// unit-tested in test/live-preview.test.js.
//
// buildUniqueSelector() and readReactInfo() are also serialised with
// Function#toString() into the script injected into the preview page, so they
// must stay self-contained: no outer references, no imports, no object
// spread / optional chaining (bundler helpers would not exist in the page).

export const PICK_PREFIX = '__AKRON_LP_PICK__:';
export const NET_PREFIX = '__AKRON_LP_NET__:';
export const PREVIEW_PARTITION = 'persist:akron-live-preview';
export const OUTER_HTML_MAX = 4096;

export const DEVICE_PRESETS = [
  { id: 'mobile', label: '375', width: 375, title: 'Mobile (375px)' },
  { id: 'tablet', label: '768', width: 768, title: 'Tablet (768px)' },
  { id: 'desktop', label: 'Desktop', width: 0, title: 'Desktop (full width)' },
];

// ---------------------------------------------------------------------------
// URL allowlisting
// ---------------------------------------------------------------------------

function ipv4Parts(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

/** 'loopback' | 'lan' | 'remote' for a URL hostname (lower-case, IPv6 may be bracketed). */
export function hostKind(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return 'remote';
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '0.0.0.0' || host === '::') return 'loopback';
  const v4 = ipv4Parts(host);
  if (v4) {
    const [a, b] = v4;
    if (a === 127) return 'loopback';
    if (a === 10) return 'lan';
    if (a === 192 && b === 168) return 'lan';
    if (a === 172 && b >= 16 && b <= 31) return 'lan';
    if (a === 169 && b === 254) return 'lan';
    if (a === 100 && b >= 64 && b <= 127) return 'lan'; // CGNAT / Tailscale
    return 'remote';
  }
  if (host.includes(':')) {
    // IPv6: link-local fe80::/10 and unique-local fc00::/7
    if (/^fe[89ab][0-9a-f]?:/i.test(host) || /^f[cd][0-9a-f]{0,2}:/i.test(host)) return 'lan';
    return 'remote';
  }
  if (!host.includes('.')) return 'lan'; // single-label intranet name ("devbox")
  if (/\.(local|lan|internal|home\.arpa|test)$/.test(host)) return 'lan';
  return 'remote';
}

/**
 * Normalise what the user typed into the URL field and decide whether the
 * preview may load it. Local and LAN hosts are allowed; other hosts are
 * allowed only with a warning the UI shows; non-http(s) schemes are refused.
 */
export function classifyPreviewUrl(input) {
  let raw = String(input == null ? '' : input).trim();
  if (!raw) return { ok: false, error: 'Enter a URL, e.g. http://localhost:5173' };
  if (/^\d{2,5}$/.test(raw)) raw = 'localhost:' + raw;
  if (/^:\d{2,5}/.test(raw)) raw = 'localhost' + raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    // "javascript:", "data:", "file:" … (a scheme not followed by a port number)
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw)) return { ok: false, error: 'Only http:// and https:// pages can be previewed.' };
    raw = 'http://' + raw;
  }
  let u;
  try { u = new URL(raw); } catch (_) { return { ok: false, error: 'That is not a valid URL.' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'Only http:// and https:// pages can be previewed.' };
  if (u.username || u.password) return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  if (!u.hostname) return { ok: false, error: 'That URL has no host.' };
  if (u.hostname === '0.0.0.0' || u.hostname === '[::]') u.hostname = 'localhost';
  const host = u.hostname.toLowerCase();
  const kind = hostKind(host);
  return {
    ok: true,
    url: u.href,
    host,
    port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
    kind,
    allowed: kind !== 'remote',
    warning: kind === 'remote'
      ? `${host} is not a local or LAN address. Live Preview is meant for your dev server; only continue if you trust this site.`
      : '',
  };
}

// ---------------------------------------------------------------------------
// Dev server detection
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

export function stripAnsi(text) {
  return String(text || '').replace(ANSI_RE, '');
}

const OUTPUT_URL_RE = /\bhttps?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d{2,5})?(?:\/[^\s'"<>`)\]]*)?/gi;
const NOT_DEV_LINE = /debugger|devtools|inspector|websocket|\bws:\/\/|hmr\b|livereload|ollama|metrics|telemetry/i;

/**
 * Find the dev-server URL a terminal printed ("Local: http://localhost:5173/",
 * "Listening on port 3000", Django/Rails/Python banners). Returns
 * { url, port, host } for the most relevant, most recent hit, or null.
 */
export function detectDevUrlFromOutput(text) {
  const clean = stripAnsi(text).replace(/\r/g, '\n');
  const lines = clean.split('\n');
  let best = null;
  lines.forEach((line, idx) => {
    if (!line || NOT_DEV_LINE.test(line)) return;
    OUTPUT_URL_RE.lastIndex = 0;
    let m;
    while ((m = OUTPUT_URL_RE.exec(line))) {
      const rawUrl = m[0].replace(/[.,;:!?]+$/, '');
      const c = classifyPreviewUrl(rawUrl);
      if (!c.ok) continue;
      let score = 1;
      if (/\blocal\b\s*:/i.test(line)) score += 3;
      if (/network\s*:/i.test(line)) score -= 1;
      if (c.kind === 'loopback') score += 2;
      if (!best || score > best.score || (score === best.score && idx >= best.idx)) {
        best = { score, idx, url: c.url, port: c.port, host: c.host };
      }
    }
  });
  if (!best) {
    const portRe = /(?:listening|running|started|serving|ready|available)\b[^\n]*?\b(?:on|at)\s+(?:port\s+)?:?(\d{2,5})\b/i;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || NOT_DEV_LINE.test(line)) continue;
      const pm = portRe.exec(line) || /\bport\s+(\d{2,5})\b[^\n]*\b(?:listening|ready|started)\b/i.exec(line);
      if (pm) {
        const port = Number(pm[1]);
        if (port >= 80 && port <= 65535) best = { score: 0, idx: i, url: `http://localhost:${port}/`, port, host: 'localhost' };
        break;
      }
    }
  }
  return best ? { url: best.url, port: best.port, host: best.host } : null;
}

const SCRIPT_ORDER = ['dev', 'start', 'serve', 'develop', 'preview', 'watch'];

// [pattern on the script command, framework label, default port]
const SCRIPT_FRAMEWORKS = [
  [/\bvite\s+preview\b/, 'Vite preview', 4173],
  [/\bvite\b/, 'Vite', 5173],
  [/\bsvelte-kit\s+dev\b/, 'SvelteKit', 5173],
  [/\bnext\b/, 'Next.js', 3000],
  [/\breact-scripts\s+start\b/, 'Create React App', 3000],
  [/\bastro\b/, 'Astro', 4321],
  [/\bng\s+serve\b/, 'Angular', 4200],
  [/\bember\s+serve\b/, 'Ember', 4200],
  [/\bnux[ti]\b/, 'Nuxt', 3000],
  [/\bremix\b/, 'Remix', 3000],
  [/\bgatsby\s+develop\b/, 'Gatsby', 8000],
  [/\bdocusaurus\s+start\b/, 'Docusaurus', 3000],
  [/\bstorybook\b/, 'Storybook', 6006],
  [/\bvue-cli-service\s+serve\b/, 'Vue CLI', 8080],
  [/\bwebpack(?:-dev-server|\s+serve)\b/, 'Webpack', 8080],
  [/\bparcel\b/, 'Parcel', 1234],
  [/\beleventy\b.*--serve/, 'Eleventy', 8080],
  [/\bexpo\s+start\b/, 'Expo', 8081],
  [/\blive-server\b/, 'live-server', 8080],
  [/\bhttp-server\b/, 'http-server', 8080],
  [/\bserve\b/, 'serve', 3000],
];

const DEP_FRAMEWORKS = [
  ['next', 'Next.js', 3000], ['vite', 'Vite', 5173], ['astro', 'Astro', 4321], ['@angular/core', 'Angular', 4200],
  ['nuxt', 'Nuxt', 3000], ['react-scripts', 'Create React App', 3000], ['gatsby', 'Gatsby', 8000], ['parcel', 'Parcel', 1234],
];

/**
 * Infer the dev server URL from package.json (object or JSON text) without
 * running anything: an explicit --port / -p / PORT= wins, else the
 * framework's default port. Returns null when there is no usable script.
 */
export function detectDevServerFromPackageJson(pkgInput) {
  let pkg = pkgInput;
  if (typeof pkg === 'string') {
    try { pkg = JSON.parse(pkg); } catch (_) { return null; }
  }
  if (!pkg || typeof pkg !== 'object' || !pkg.scripts || typeof pkg.scripts !== 'object') return null;
  const name = SCRIPT_ORDER.find((n) => typeof pkg.scripts[n] === 'string' && pkg.scripts[n].trim());
  if (!name) return null;
  const command = pkg.scripts[name].trim();
  let framework = '';
  let port = null;
  for (const [re, label, p] of SCRIPT_FRAMEWORKS) {
    if (re.test(command)) { framework = label; port = p; break; }
  }
  if (!framework) {
    const deps = Object.assign({}, pkg.dependencies || {}, pkg.devDependencies || {});
    for (const [dep, label, p] of DEP_FRAMEWORKS) {
      if (deps[dep]) { framework = label; port = p; break; }
    }
  }
  const explicit = /(?:^|\s)(?:--port|-p)(?:=|\s+)(\d{2,5})\b/.exec(command)
    || /(?:^|[\s;&])PORT=(\d{2,5})\b/.exec(command);
  if (explicit) port = Number(explicit[1]);
  if (!port) return { script: name, command, framework: framework || 'dev server', port: null, url: null };
  let host = 'localhost';
  const hm = /(?:^|\s)--host(?:=|\s+)([0-9.]+|localhost)\b/.exec(command);
  if (hm && hostKind(hm[1]) === 'loopback' && hm[1] !== '0.0.0.0') host = hm[1];
  return { script: name, command, framework: framework || 'dev server', port, url: `http://${host}:${port}/` };
}

// ---------------------------------------------------------------------------
// Console / network problems
// ---------------------------------------------------------------------------

/** Electron <=34 reports 0..3, newer versions 'info' | 'warning' | 'error' | 'debug'. */
export function normalizeConsoleLevel(level) {
  if (typeof level === 'number') return ['verbose', 'info', 'warning', 'error'][level] || 'info';
  const s = String(level || '').toLowerCase();
  if (s === 'warn' || s === 'warning') return 'warning';
  if (s === 'error') return 'error';
  if (s === 'debug' || s === 'verbose') return 'verbose';
  return 'info';
}

function problemKey(p) {
  return [p.kind, p.level, p.status || '', p.method || '', p.url || '', p.message || '', p.source || '', p.line || ''].join('|');
}

/** Append a problem, folding exact repeats into a counter; keeps the newest `max`. */
export function addPreviewProblem(list, problem, max = 200) {
  const prev = Array.isArray(list) ? list : [];
  if (!problem) return prev;
  const p = Object.assign({ count: 1, at: Date.now() }, problem);
  p.message = String(p.message || '').slice(0, 2000);
  const key = problemKey(p);
  const idx = prev.findIndex((x) => problemKey(x) === key);
  if (idx >= 0) {
    const merged = Object.assign({}, prev[idx], { count: (prev[idx].count || 1) + 1, at: p.at });
    return [...prev.slice(0, idx), ...prev.slice(idx + 1), merged].slice(-max);
  }
  return [...prev, p].slice(-max);
}

/** Origin-relative, query-free source path: "http://localhost:5173/src/App.jsx?t=1" → "/src/App.jsx". */
export function prettySourcePath(src) {
  const s = String(src || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:') return decodeURIComponent(u.pathname);
    if (u.protocol === 'file:') return decodeURIComponent(u.pathname);
    if (u.protocol === 'webpack:' || u.protocol === 'webpack-internal:') return s.replace(/^webpack(?:-internal)?:\/\/\/?(?:\(\w+\)\/)?/, '');
  } catch (_) {}
  return s.split('?')[0];
}

function problemLine(p) {
  const n = p.count > 1 ? ` (x${p.count})` : '';
  if (p.kind === 'network') {
    const status = p.status ? String(p.status) : (p.errorText || 'failed');
    return `- [network ${p.level}] ${p.method || 'GET'} ${status} ${p.url || ''}${p.resourceType ? ` (${p.resourceType})` : ''}${n}`;
  }
  const src = p.source ? ` (${prettySourcePath(p.source)}${p.line ? ':' + p.line : ''})` : '';
  return `- [console ${p.level}] ${String(p.message || '').replace(/\s+\n/g, '\n').slice(0, 600)}${src}${n}`;
}

// ---------------------------------------------------------------------------
// Prompt safety: everything below comes from the previewed page (console text, URLs, element HTML),
// so none of it may end the wrapper block or a code fence and speak to the agent as the user.
// ---------------------------------------------------------------------------

/** "</live_preview_problems>" (and any opening tag of ours) inside page text becomes "&lt;/live_preview_…". */
export function neutralizePromptTags(text) {
  return String(text == null ? '' : text).replace(/<(\s*\/?\s*live_preview_)/gi, '&lt;$1');
}

/** Breaks runs of three or more backticks, so page text cannot open or close a Markdown fence. */
export function breakBacktickRuns(text) {
  return String(text == null ? '' : text).replace(/`{3,}/g, (m) => m.split('').join('\u200b'));
}

/** One page value on one line: no line breaks, no fence, no wrapper tag. */
export function inlinePageText(v, max = 2000) {
  return breakBacktickRuns(neutralizePromptTags(String(v == null ? '' : v).replace(/[\r\n\u2028\u2029]+/g, ' '))).slice(0, max);
}

/** A URL for an attribute value: quotes, angle brackets, backticks and spaces percent-encoded. */
export function attrSafeUrl(url) {
  return String(url == null ? '' : url).replace(/["'<>`\s]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')).slice(0, 2000);
}

/** A Markdown fence longer than any backtick run in `body` (at least three), so the body cannot close it. */
export function fenceFor(body) {
  let longest = 0;
  for (const m of String(body || '').match(/`+/g) || []) longest = Math.max(longest, m.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

export function formatProblemsForAgent(problems, { url = '', title = '' } = {}) {
  const list = (Array.isArray(problems) ? problems : []).slice(-40);
  const body = breakBacktickRuns(neutralizePromptTags(list.map(problemLine).join('\n')));
  const safeUrl = attrSafeUrl(url);
  return [
    `Fix these problems reported by the Live Preview of ${safeUrl || 'my app'}${title ? ` ("${inlinePageText(title, 300)}")` : ''}:`,
    '',
    `<live_preview_problems url="${safeUrl}" count="${list.length}">`,
    body || '- (none)',
    '</live_preview_problems>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Element picker
// ---------------------------------------------------------------------------

/**
 * A short CSS selector that matches exactly `el`. Prefers a stable #id, then
 * test attributes, then a tag/class/:nth-of-type path anchored at the nearest
 * unique ancestor id. `opts.isUnique(selector)` (document.querySelectorAll in
 * the page) lets the path stop as soon as it is unique; without it the
 * structural rules alone guarantee uniqueness.
 */
export function buildUniqueSelector(el, opts) {
  var o = opts || {};
  var isUnique = typeof o.isUnique === 'function' ? o.isUnique : null;
  var maxDepth = o.maxDepth || 14;
  if (!el || el.nodeType !== 1) return '';

  function lower(t) { return String(t || '').toLowerCase(); }
  function esc(s) {
    s = String(s);
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') return CSS.escape(s);
    var out = s.replace(/[^a-zA-Z0-9_-]/g, function (c) { return '\\' + c; });
    if (/^\d/.test(out)) out = '\\3' + out.charAt(0) + ' ' + out.slice(1);
    else if (/^-\d/.test(out)) out = '-\\3' + out.charAt(1) + ' ' + out.slice(2);
    return out;
  }
  function escAttr(v) { return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"'); }
  function kids(node) {
    var c = node && node.children;
    if (!c) return [];
    return Array.prototype.slice.call(c).filter(function (k) { return k && k.nodeType === 1; });
  }
  function attr(node, name) {
    if (!node || typeof node.getAttribute !== 'function') return null;
    var v = node.getAttribute(name);
    return v == null ? null : String(v);
  }
  var top = el;
  while (top.parentElement) top = top.parentElement;
  function count(pred) {
    var n = 0;
    var stack = [top];
    while (stack.length) {
      var cur = stack.pop();
      if (pred(cur)) n++;
      var ch = kids(cur);
      for (var i = 0; i < ch.length; i++) stack.push(ch[i]);
    }
    return n;
  }
  function unique(sel, pred) {
    if (isUnique) {
      try { return !!isUnique(sel); } catch (_) { return false; }
    }
    return count(pred) === 1;
  }
  function stableId(id) {
    if (!id || id.length > 64) return false;
    if (/^:r[0-9a-z]*:$|^«r[0-9a-z]*»$/i.test(id)) return false; // React useId
    if (/^(?:ember|ext-gen|yui_|radix-|headlessui-|mui-|react-aria|rc_|__akron)/i.test(id)) return false;
    if (/\d{4,}/.test(id) || /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(id)) return false;
    return true;
  }
  function stableClasses(node) {
    var raw = typeof node.className === 'string' ? node.className : (attr(node, 'class') || '');
    return raw.trim().split(/\s+/).filter(function (c) {
      if (!c || c.length > 40 || c.indexOf('__akron') === 0) return false;
      if (/[:\/[\]().%!@#,]/.test(c)) return false; // Tailwind variants, arbitrary values
      if (/^(?:css|sc|jsx|emotion|svelte|astro)-[a-z0-9]+$/i.test(c)) return false; // CSS-in-JS hashes
      var hm = /[-_]([a-z0-9]{5,})$/i.exec(c); // CSS-modules hash suffix: Button_root__a1b2c
      if (hm && /\d/.test(hm[1]) && /[a-z]/i.test(hm[1])) return false;
      return true;
    });
  }

  var tag = lower(el.tagName);
  if (tag === 'html' || tag === 'body' || tag === 'head') return tag;

  if (el.id && stableId(el.id)) {
    var idSel = '#' + esc(el.id);
    var theId = el.id;
    if (unique(idSel, function (n) { return n.id === theId; })) return idSel;
  }

  var ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa', 'name', 'aria-label'];
  for (var a = 0; a < ATTRS.length; a++) {
    var name = ATTRS[a];
    var v = attr(el, name);
    if (!v || v.length > 80) continue;
    var prefix = name.indexOf('data-') === 0 ? '' : tag;
    var sel = prefix + '[' + name + '="' + escAttr(v) + '"]';
    var want = v;
    if (unique(sel, function (n) { return attr(n, name) === want && (!prefix || lower(n.tagName) === prefix); })) return sel;
  }

  var parts = [];
  var cur = el;
  var depth = 0;
  while (cur && cur.nodeType === 1 && depth < maxDepth) {
    var t = lower(cur.tagName);
    if (t === 'body' || t === 'html') { parts.unshift(t); break; }
    if (cur !== el && cur.id && stableId(cur.id)) {
      var anc = '#' + esc(cur.id);
      var ancId = cur.id;
      if (unique(anc, function (n) { return n.id === ancId; })) { parts.unshift(anc); break; }
    }
    var seg = t;
    var cls = stableClasses(cur).slice(0, 2);
    if (cls.length) seg += '.' + cls.map(esc).join('.');
    var parent = cur.parentElement;
    if (parent) {
      var curTag = cur.tagName;
      var same = kids(parent).filter(function (k) { return k.tagName === curTag; });
      if (same.length > 1) seg += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
    }
    parts.unshift(seg);
    if (isUnique && parts.length < 8) {
      var partial = parts.join(' > ');
      try { if (isUnique(partial)) return partial; } catch (_) {}
    }
    cur = parent;
    depth++;
  }
  return parts.join(' > ');
}

/**
 * Read the React component behind a DOM node in a dev build: nearest
 * component name, JSX source (React <=18 `_debugSource`, React 19
 * `_debugStack`) and the owner chain. Returns null for non-React pages.
 */
export function readReactInfo(el) {
  if (!el) return null;
  var key = null;
  try {
    var keys = Object.keys(el);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0 || keys[i].indexOf('__reactInternalInstance$') === 0) { key = keys[i]; break; }
    }
  } catch (_) { return null; }
  if (!key) return null;
  var fiber = el[key];
  if (!fiber) return null;

  function nameOf(type, depth) {
    if (!type || (depth || 0) > 4) return '';
    if (typeof type === 'string') return '';
    if (typeof type === 'function') return type.displayName || type.name || '';
    if (typeof type === 'object') {
      if (type.displayName) return String(type.displayName);
      if (type.render) return nameOf(type.render, (depth || 0) + 1);
      if (type.type) return nameOf(type.type, (depth || 0) + 1);
      if (type._payload && type._payload.value) return nameOf(type._payload.value, (depth || 0) + 1);
    }
    return '';
  }
  function fromStack(stack) {
    var lines = String(stack || '').split('\n');
    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];
      if (!/:\d+:\d+/.test(line)) continue;
      if (/node_modules|react-dom|react\.development|react-jsx|jsx-dev-runtime|\/\.vite\/deps\/|chunk-[A-Z0-9]+\.js/i.test(line)) continue;
      var m = /\(?((?:https?|file|webpack(?:-internal)?):\/\/[^\s)]+?):(\d+):(\d+)\)?\s*$/.exec(line);
      if (m) return { fileName: m[1], lineNumber: Number(m[2]), columnNumber: Number(m[3]) };
    }
    return null;
  }
  function srcOf(f) {
    if (!f) return null;
    var ds = f._debugSource;
    if (ds && ds.fileName) return { fileName: String(ds.fileName), lineNumber: ds.lineNumber || null, columnNumber: ds.columnNumber || null };
    var st = f._debugStack;
    if (st) return fromStack(typeof st === 'string' ? st : st.stack);
    return null;
  }

  var comp = null;
  var f = fiber;
  var guard = 0;
  while (f && guard++ < 60) {
    if (nameOf(f.type)) { comp = f; break; }
    f = f.return;
  }
  var owners = [];
  var o = fiber._debugOwner;
  guard = 0;
  while (o && guard++ < 10 && owners.length < 6) {
    var on = nameOf(o.type) || (typeof o.name === 'string' ? o.name : '');
    if (on && owners.indexOf(on) < 0) owners.push(on);
    o = o._debugOwner || o.owner || null;
  }
  if (!owners.length && comp) {
    f = comp;
    guard = 0;
    while (f && guard++ < 80 && owners.length < 6) {
      var nn = nameOf(f.type);
      if (nn && owners.indexOf(nn) < 0) owners.push(nn);
      f = f.return;
    }
  }
  var props = null;
  if (comp && comp.memoizedProps && typeof comp.memoizedProps === 'object') {
    props = Object.keys(comp.memoizedProps).filter(function (k) { return k !== 'children'; }).slice(0, 12);
  }
  return {
    component: comp ? nameOf(comp.type) : '',
    source: srcOf(fiber) || srcOf(comp),
    componentSource: comp && comp !== fiber ? srcOf(comp) : null,
    owners: owners,
    propNames: props,
  };
}

export function truncateHtml(html, max = OUTER_HTML_MAX) {
  const s = String(html || '');
  if (s.length <= max) return { html: s, truncated: false };
  return { html: s.slice(0, max) + '\n<!-- …truncated -->', truncated: true };
}

// ---------------------------------------------------------------------------
// Picker messages: the page could log anything, so a pick is accepted only with this inspect
// session's nonce and only in the shape the picker script sends (numbers, short strings).
// ---------------------------------------------------------------------------

/** A random per-inspect-session nonce (hex). */
export function newPickNonce() {
  const bytes = new Uint8Array(16);
  try { globalThis.crypto.getRandomValues(bytes); } catch (_) { for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256); }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
function strList(v, maxItems, maxLen) {
  return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, maxItems).map((x) => x.slice(0, maxLen)) : [];
}
function strMap(v, keyRe, maxKeys, maxLen) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  let n = 0;
  for (const [k, val] of Object.entries(v)) {
    if (n >= maxKeys) break;
    if (!keyRe.test(k) || typeof val !== 'string') continue;
    out[k] = val.slice(0, maxLen);
    n += 1;
  }
  return out;
}
function srcInfo(v) {
  if (!v || typeof v !== 'object' || typeof v.fileName !== 'string') return null;
  return { fileName: v.fileName.slice(0, 500), lineNumber: num(v.lineNumber) || null, columnNumber: num(v.columnNumber) || null };
}

/** The picker payload with only the fields and types the pane renders; null when it is not a pick. */
export function sanitizePick(data) {
  if (!data || typeof data !== 'object' || data.type !== 'pick') return null;
  const rect = data.rect && typeof data.rect === 'object' ? data.rect : {};
  const vp = data.viewport && typeof data.viewport === 'object' ? data.viewport : {};
  const tag = typeof data.tag === 'string' && /^[a-z][a-z0-9-]{0,40}$/i.test(data.tag) ? data.tag.toLowerCase() : 'element';
  const r = data.react && typeof data.react === 'object' ? data.react : null;
  return {
    type: 'pick',
    url: str(data.url, 2000),
    title: str(data.title, 300),
    selector: str(data.selector, 1000),
    tag,
    id: str(data.id, 200),
    classes: strList(data.classes, 24, 200),
    attributes: strMap(data.attributes, /^[a-z][a-z0-9-]{0,40}$/i, 20, 200),
    rect: { x: num(rect.x), y: num(rect.y), width: num(rect.width), height: num(rect.height) },
    viewport: { width: num(vp.width), height: num(vp.height), dpr: num(vp.dpr) || 1, scrollX: num(vp.scrollX), scrollY: num(vp.scrollY) },
    styles: strMap(data.styles, /^[a-z-]{1,40}$/, 40, 160),
    text: str(data.text, 300),
    outerHTML: str(data.outerHTML, OUTER_HTML_MAX),
    outerHTMLTruncated: data.outerHTMLTruncated === true,
    outerHTMLLength: num(data.outerHTMLLength),
    react: r && typeof r.component === 'string' ? {
      component: r.component.slice(0, 200),
      source: srcInfo(r.source),
      componentSource: srcInfo(r.componentSource),
      owners: strList(r.owners, 12, 200),
      propNames: r.propNames == null ? null : strList(r.propNames, 40, 200),
    } : null,
  };
}

/**
 * A console message from the preview page, read as a picker message. null when it is not one for
 * this session (no nonce running, another nonce, bad JSON); { type: 'cancel' } or a sanitized pick.
 */
export function readPickMessage(msg, nonce) {
  const s = String(msg || '');
  if (!nonce || !s.startsWith(PICK_PREFIX)) return null;
  const rest = s.slice(PICK_PREFIX.length);
  if (!rest.startsWith(nonce + ':')) return null;
  let data = null;
  try { data = JSON.parse(rest.slice(nonce.length + 1)); } catch (_) { return null; }
  if (data && data.type === 'cancel') return { type: 'cancel' };
  return sanitizePick(data);
}

/** In-page script that installs the hover overlay and reports one click via console.debug, tagged with `nonce`. */
export function buildPickerScript(nonce = '') {
  return `(function () {
  var PREFIX = ${JSON.stringify(PICK_PREFIX + (nonce ? String(nonce).replace(/[^0-9a-f]/gi, '') + ':' : ''))};
  var MAX_HTML = ${OUTER_HTML_MAX};
  if (typeof window.__AKRON_LP_PICKER_CLEANUP__ === 'function') window.__AKRON_LP_PICKER_CLEANUP__();
  var buildUniqueSelector = (${buildUniqueSelector.toString()});
  var readReactInfo = (${readReactInfo.toString()});
  var root = document.createElement('div');
  root.id = '__akron_lp_root__';
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
  var box = document.createElement('div');
  box.style.cssText = 'position:fixed;display:none;border:2px solid #10b981;background:rgba(16,185,129,0.13);border-radius:3px;pointer-events:none;box-sizing:border-box;';
  var tip = document.createElement('div');
  tip.style.cssText = 'position:fixed;display:none;padding:3px 7px;border-radius:4px;background:#0f172a;color:#a7f3d0;border:1px solid #10b981;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;pointer-events:none;max-width:70vw;overflow:hidden;text-overflow:ellipsis;';
  root.appendChild(box); root.appendChild(tip);
  (document.documentElement || document.body).appendChild(root);
  var hovered = null;
  function isOurs(n) { return n && (n === root || root.contains(n)); }
  function label(el, r) {
    var cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).map(function (c) { return '.' + c; }).join('') : '';
    var rc = null; try { rc = readReactInfo(el); } catch (_) {}
    return (rc && rc.component ? '<' + rc.component + '> ' : '') + el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls + '  ' + Math.round(r.width) + '×' + Math.round(r.height);
  }
  function show(el) {
    if (!el || el.nodeType !== 1 || isOurs(el)) return;
    hovered = el;
    var r = el.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = r.left + 'px'; box.style.top = r.top + 'px';
    box.style.width = Math.max(2, r.width) + 'px'; box.style.height = Math.max(2, r.height) + 'px';
    tip.textContent = label(el, r);
    tip.style.display = 'block';
    tip.style.top = (r.top >= 26 ? r.top - 24 : Math.min(window.innerHeight - 24, r.bottom + 4)) + 'px';
    tip.style.left = Math.max(2, Math.min(window.innerWidth - 220, r.left)) + 'px';
  }
  function at(e) { var n = document.elementFromPoint(e.clientX, e.clientY); return isOurs(n) ? hovered : (n || e.target); }
  function onMove(e) { show(at(e)); }
  function block(e) { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); }
  var STYLE_KEYS = ['display', 'position', 'box-sizing', 'width', 'height', 'margin', 'padding', 'border', 'border-radius', 'color', 'background-color', 'background-image', 'font-family', 'font-size', 'font-weight', 'line-height', 'text-align', 'flex-direction', 'justify-content', 'align-items', 'gap', 'grid-template-columns', 'overflow', 'opacity', 'z-index', 'box-shadow', 'transform'];
  var DEFAULTS = { 'background-image': 'none', 'box-shadow': 'none', 'transform': 'none', 'opacity': '1', 'z-index': 'auto', 'gap': 'normal', 'grid-template-columns': 'none' };
  function styles(el) {
    var out = {};
    try {
      var cs = window.getComputedStyle(el);
      for (var i = 0; i < STYLE_KEYS.length; i++) {
        var k = STYLE_KEYS[i];
        var v = cs.getPropertyValue(k);
        if (v && v !== DEFAULTS[k]) out[k] = String(v).slice(0, 160);
      }
    } catch (_) {}
    return out;
  }
  function attrs(el) {
    var out = {};
    var names = ['href', 'src', 'type', 'role', 'alt', 'aria-label', 'placeholder', 'name', 'data-testid', 'for', 'value'];
    for (var i = 0; i < names.length; i++) { var v = el.getAttribute(names[i]); if (v != null && v !== '') out[names[i]] = String(v).slice(0, 200); }
    return out;
  }
  function onClick(e) {
    block(e);
    var el = at(e);
    if (!el || el.nodeType !== 1) return;
    var r = el.getBoundingClientRect();
    var html = String(el.outerHTML || '');
    var react = null; try { react = readReactInfo(el); } catch (_) {}
    var payload = {
      type: 'pick',
      url: location.href,
      title: document.title || '',
      selector: buildUniqueSelector(el, { isUnique: function (s) { return document.querySelectorAll(s).length === 1; } }),
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      classes: typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 24) : [],
      attributes: attrs(el),
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) },
      styles: styles(el),
      text: String(el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300),
      outerHTML: html.length > MAX_HTML ? html.slice(0, MAX_HTML) : html,
      outerHTMLTruncated: html.length > MAX_HTML,
      outerHTMLLength: html.length,
      react: react
    };
    cleanup();
    console.debug(PREFIX + JSON.stringify(payload));
  }
  function onKey(e) { if (e.key === 'Escape') { block(e); cleanup(); console.debug(PREFIX + '{"type":"cancel"}'); } }
  var evs = [['mousemove', onMove], ['mouseover', onMove], ['pointerdown', block], ['mousedown', block], ['mouseup', block], ['pointerup', block], ['click', onClick], ['auxclick', block], ['contextmenu', block], ['keydown', onKey]];
  function cleanup() {
    for (var i = 0; i < evs.length; i++) document.removeEventListener(evs[i][0], evs[i][1], true);
    try { root.remove(); } catch (_) {}
    window.__AKRON_LP_PICKER_CLEANUP__ = undefined;
  }
  for (var i = 0; i < evs.length; i++) document.addEventListener(evs[i][0], evs[i][1], true);
  window.__AKRON_LP_PICKER_CLEANUP__ = cleanup;
  return true;
})()`;
}

export const PICKER_CLEANUP_SCRIPT = `(function () {
  if (typeof window.__AKRON_LP_PICKER_CLEANUP__ === 'function') { window.__AKRON_LP_PICKER_CLEANUP__(); return true; }
  var r = document.getElementById('__akron_lp_root__'); if (r) r.remove();
  return false;
})()`;

/**
 * Fallback network watcher used only when the main-process debugger could
 * not attach (e.g. DevTools already owns the page): reports failed fetch /
 * XHR / resource loads through console.debug.
 */
export const NET_FALLBACK_SCRIPT = `(function () {
  if (window.__AKRON_LP_NET__) return false;
  window.__AKRON_LP_NET__ = true;
  var P = ${JSON.stringify(NET_PREFIX)};
  function report(o) { try { console.debug(P + JSON.stringify(o)); } catch (_) {} }
  var of = window.fetch;
  if (typeof of === 'function') {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input);
      var method = (init && init.method) || (input && input.method) || 'GET';
      return of.apply(this, arguments).then(function (res) {
        if (res && res.status >= 400) report({ url: res.url || url, method: method, status: res.status, statusText: res.statusText, resourceType: 'fetch' });
        return res;
      }, function (err) {
        report({ url: url, method: method, errorText: String(err && err.message || err), resourceType: 'fetch' });
        throw err;
      });
    };
  }
  var X = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (X) {
    var oo = X.open, os = X.send;
    X.open = function (m, u) { this.__akronLp = { method: m, url: String(u) }; return oo.apply(this, arguments); };
    X.send = function () {
      var x = this;
      x.addEventListener('loadend', function () {
        var i = x.__akronLp || {};
        if (x.status === 0) report({ url: i.url, method: i.method, errorText: 'net::ERR_FAILED', resourceType: 'xhr' });
        else if (x.status >= 400) report({ url: i.url, method: i.method, status: x.status, statusText: x.statusText, resourceType: 'xhr' });
      });
      return os.apply(this, arguments);
    };
  }
  window.addEventListener('error', function (e) {
    var t = e && e.target;
    if (t && t !== window && t.tagName) report({ url: t.src || t.href || '', method: 'GET', errorText: 'Failed to load resource', resourceType: String(t.tagName).toLowerCase() });
  }, true);
  return true;
})()`;

function fmtSource(src) {
  if (!src || !src.fileName) return '';
  return prettySourcePath(src.fileName) + (src.lineNumber ? ':' + src.lineNumber + (src.columnNumber ? ':' + src.columnNumber : '') : '');
}

export function elementOpenTag(info) {
  if (!info) return '';
  const cls = Array.isArray(info.classes) && info.classes.length ? ` class="${info.classes.join(' ')}"` : '';
  return `<${info.tag || 'element'}${info.id ? ` id="${info.id}"` : ''}${cls}>`;
}

/** Structured prompt block for one picked element. */
export function formatElementForAgent(info, note = '') {
  if (!info) return '';
  const lines = [];
  lines.push(`page: ${info.url || ''}${info.title ? ` ("${info.title}")` : ''}`);
  lines.push(`selector: ${info.selector || ''}`);
  lines.push(`element: ${elementOpenTag(info)}`);
  const r = info.react;
  if (r && r.component) {
    const src = fmtSource(r.componentSource || r.source);
    lines.push(`react_component: <${r.component}>${src ? ` (${src})` : ''}`);
    if (r.source && r.componentSource && fmtSource(r.source) !== fmtSource(r.componentSource)) lines.push(`jsx_source: ${fmtSource(r.source)}`);
    if (Array.isArray(r.owners) && r.owners.length) lines.push(`owners: ${r.owners.join(' < ')}`);
    if (Array.isArray(r.propNames) && r.propNames.length) lines.push(`props: ${r.propNames.join(', ')}`);
  }
  const rect = info.rect || {};
  const vp = info.viewport || {};
  lines.push(`box: x=${rect.x} y=${rect.y} width=${rect.width} height=${rect.height}${vp.width ? ` (viewport ${vp.width}x${vp.height}${vp.dpr && vp.dpr !== 1 ? ` @${vp.dpr}x` : ''})` : ''}`);
  const attrs = info.attributes && Object.keys(info.attributes).length
    ? Object.entries(info.attributes).map(([k, v]) => `${k}="${v}"`).join(' ')
    : '';
  if (attrs) lines.push(`attributes: ${attrs}`);
  if (info.text) lines.push(`text: ${JSON.stringify(info.text)}`);
  const styleEntries = info.styles ? Object.entries(info.styles) : [];
  if (styleEntries.length) {
    lines.push('computed_styles:');
    for (const [k, v] of styleEntries) lines.push(`  ${k}: ${v};`);
  }
  // Page values: one line each, with no wrapper tag and no fence in them.
  const head = lines.map((l) => (l.startsWith('  ') ? '  ' + inlinePageText(l.slice(2)) : inlinePageText(l, 4000)));
  const { html, truncated } = truncateHtml(info.outerHTML || '');
  const safeHtml = neutralizePromptTags(html);
  const fence = fenceFor(safeHtml); // longer than any backtick run in the HTML, so the HTML cannot close it
  head.push(`outer_html${truncated || info.outerHTMLTruncated ? ` (first ${OUTER_HTML_MAX} of ${Number(info.outerHTMLLength) || html.length} chars)` : ''}:`);
  head.push(fence + 'html');
  head.push(safeHtml);
  head.push(fence);
  const ask = String(note || '').trim()
    || 'Here is an element I picked in the Live Preview. Find where it is rendered in the source and help me with it.';
  return `${ask}\n\n<live_preview_element>\n${head.join('\n')}\n</live_preview_element>`;
}
