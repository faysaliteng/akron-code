'use strict';
/**
 * Plan item 46j — the desktop recorder and the replay driver, built only on
 * what Akron already has: System Events accessibility reads through JXA
 * (computer.js), lsappinfo for the front app, Electron's pointer position and
 * global shortcuts, and computer.js clicks/typing/keys for replay. No new
 * native code and no permission beyond Accessibility.
 *
 * Limitation (said in the UI too): Akron has no system-wide event tap, so it
 * cannot see every click and key by itself. It records by sampling: the user
 * presses a shortcut at each step and Akron reads the front app, its window and
 * the accessibility element under the pointer (or the focused field) at that
 * moment. Keys and scrolls are added with buttons or shortcuts.
 */
const ds = require('./desktop-skills');

const SHORTCUTS = {
  click: 'Control+Alt+Command+C',
  type: 'Control+Alt+Command+T',
  scrollDown: 'Control+Alt+Command+Down',
  scrollUp: 'Control+Alt+Command+Up',
  stop: 'Control+Alt+Command+S',
};

/**
 * JXA that reads (never changes) the front app's accessibility tree:
 * mode "point" → the smallest element under (x, y); mode "focused" → the
 * focused element. Returns app, window, element { role, subrole, title,
 * description, identifier, help, roleDescription, path, frame, secure } and,
 * for a focused non-secure field only, its value. A secure field's value is
 * never read.
 */
function captureScript({ mode = 'point', x = 0, y = 0 } = {}) {
  return `
const se = Application('System Events');
const MODE = ${JSON.stringify(mode === 'focused' ? 'focused' : 'point')};
let tx = ${Math.round(Number(x) || 0)}; let ty = ${Math.round(Number(y) || 0)};
const get = (fn) => { try { const v = fn(); return v == null ? '' : v; } catch (_) { return ''; } };
const attr = (n, name) => String(get(() => n.attributes.byName(name).value()));
const out = { app: '', window: '', element: null, value: null };
const proc = get(() => se.processes.whose({ frontmost: true })()[0]);
if (proc) {
  out.app = String(get(() => proc.name()));
  const wins = get(() => proc.windows()) || [];
  const win = wins.length ? wins[0] : null;
  if (win) out.window = String(get(() => win.name()) || attr(win, 'AXTitle'));
  const describe = (n) => {
    const role = String(get(() => n.role()));
    const subrole = attr(n, 'AXSubrole');
    const roleDescription = String(get(() => n.roleDescription()) || attr(n, 'AXRoleDescription'));
    const pos = get(() => n.position()) || null; const sz = get(() => n.size()) || null;
    const e = { role, subrole, roleDescription, title: String(get(() => n.title()) || attr(n, 'AXTitle')), description: attr(n, 'AXDescription'), identifier: attr(n, 'AXIdentifier'), help: attr(n, 'AXHelp') };
    if (pos && sz) e.frame = { x: Math.round(pos[0]), y: Math.round(pos[1]), width: Math.round(sz[0]), height: Math.round(sz[1]) };
    e.secure = /securetextfield/i.test(subrole) || /secure/i.test(roleDescription);
    return e;
  };
  let wantRole = '';
  if (MODE === 'focused') {
    const f = get(() => proc.attributes.byName('AXFocusedUIElement').value());
    if (f) {
      const e = describe(f);
      out.element = e;
      if (!e.secure) out.value = String(get(() => f.value())).slice(0, ${4000});
      if (e.frame) { tx = e.frame.x + e.frame.width / 2; ty = e.frame.y + e.frame.height / 2; }
      wantRole = e.role;
    }
  }
  if (win) {
    let best = null; let bestArea = Infinity; let inspected = 0;
    const queue = [{ node: win, depth: 0, path: [] }];
    while (queue.length && inspected < 700) {
      const item = queue.shift(); inspected++;
      const pos = get(() => item.node.position()); const sz = get(() => item.node.size());
      let inside = true; let area = Infinity;
      if (pos && sz && sz[0] > 0 && sz[1] > 0) {
        inside = tx >= pos[0] && tx <= pos[0] + sz[0] && ty >= pos[1] && ty <= pos[1] + sz[1];
        area = sz[0] * sz[1];
      }
      if (!inside) continue;
      if (item.depth > 0) {
        const r = String(get(() => item.node.role()));
        item.path[item.path.length - 1].role = r;
        if (area < bestArea && (!wantRole || r === wantRole)) { best = item; bestArea = area; }
      }
      if (item.depth < 14) {
        const kids = get(() => item.node.uiElements()) || [];
        for (let k = 0; k < Math.min(kids.length, 80); k++) queue.push({ node: kids[k], depth: item.depth + 1, path: item.path.concat([{ role: '', index: k }]) });
      }
    }
    if (best) {
      if (MODE === 'focused' && out.element) out.element.path = best.path;
      else { out.element = describe(best.node); out.element.path = best.path; }
    }
  }
}
JSON.stringify(out);
`;
}

/**
 * Turn one capture into a step (pure). Secure fields keep SECRET_MARK; a type
 * step's text is the field's value at capture time.
 */
function stepFromCapture(cap, { action = 'click', point = null } = {}) {
  const c = cap && typeof cap === 'object' ? cap : {};
  const el = c.element && typeof c.element === 'object' ? { ...c.element } : null;
  if (el) el.name = el.title || el.description || el.identifier || el.help || '';
  const base = { action, app: c.app || '', window: c.window || '', element: el, point };
  if (action === 'type') {
    const secure = ds.isSecureElement(el);
    const role = String((el && el.role) || '');
    return ds.normalizeStep({
      ...base,
      secret: secure,
      text: secure ? ds.SECRET_MARK : String(c.value == null ? '' : c.value),
      // A one-line field's value is the whole entry, so replay replaces it; a
      // text area keeps the rest of its text and only gets this typed in.
      replace: !secure && /AXTextField|AXComboBox|AXSearchField/i.test(role),
      point: point || (el && el.frame ? { x: el.frame.x + el.frame.width / 2, y: el.frame.y + el.frame.height / 2 } : null),
    });
  }
  return ds.normalizeStep(base);
}

function isAkron(app, bundleId) {
  return /^com\.akronbot\./i.test(String(bundleId || '')) || /^akron( code)?$/i.test(String(app || '').trim());
}

/**
 * The recorder. deps: { computer, electron, platform, onChange(state) }.
 * Steps are captured only when the user asks (shortcut or button).
 */
function createRecorder(deps = {}) {
  const platform = deps.platform || process.platform;
  const onChange = typeof deps.onChange === 'function' ? deps.onChange : () => {};
  let state = { recording: false, startedAt: 0, steps: [], message: '', shortcuts: { ok: [], failed: [] }, lastApp: '', lastWindow: '' };
  const emit = () => { try { onChange(status()); } catch (_) {} };
  const status = () => ({ ...state, steps: state.steps.slice(), platform, macOnly: platform !== 'darwin', shortcutKeys: SHORTCUTS });
  const say = (m) => { state.message = m; emit(); };
  const beep = () => { try { deps.electron && deps.electron.shell && deps.electron.shell.beep(); } catch (_) {} };

  const pointer = async () => {
    try {
      const p = deps.electron && deps.electron.screen && deps.electron.screen.getCursorScreenPoint();
      if (p && Number.isFinite(p.x)) return { x: Math.round(p.x), y: Math.round(p.y) };
    } catch (_) {}
    try { return await deps.computer.cursorPosition(); } catch (_) { return null; }
  };

  const capture = async (action) => {
    if (!state.recording) return { ok: false, error: 'Not recording.' };
    const pt = action === 'type' ? null : await pointer();
    let cap;
    try {
      const raw = await deps.computer.jxa(captureScript({ mode: action === 'type' ? 'focused' : 'point', x: pt ? pt.x : 0, y: pt ? pt.y : 0 }));
      cap = JSON.parse(raw || '{}');
    } catch (e) {
      const msg = /assistive|not allowed|-1719|-25211/i.test(String(e && e.message)) ? 'Accessibility permission is missing: System Settings › Privacy & Security › Accessibility › Akron Code.' : `Could not read the app under the pointer (${(e && e.message) || e}).`;
      say(msg);
      return { ok: false, error: msg };
    }
    let bundleId = '';
    try { bundleId = deps.computer.frontmostBundleId ? await deps.computer.frontmostBundleId() : ''; } catch (_) {}
    if (isAkron(cap.app, bundleId)) {
      say('Akron itself is in front. Switch to the app you are recording, then press the shortcut.');
      return { ok: false, error: state.message };
    }
    if (action === 'type' && !cap.element) {
      say('No text field has the keyboard focus. Click into the field you typed in, then press the shortcut.');
      return { ok: false, error: state.message };
    }
    const step = stepFromCapture(cap, { action: action === 'type' ? 'type' : (action === 'scrollUp' || action === 'scrollDown' ? 'scroll' : 'click'), point: pt });
    if (action === 'scrollUp' || action === 'scrollDown') { step.direction = action === 'scrollUp' ? 'up' : 'down'; step.amount = 3; }
    state.steps.push(step);
    state.lastApp = step.app; state.lastWindow = step.window;
    beep();
    say(`Step ${state.steps.length}: ${ds.describeStep(step)}`);
    return { ok: true, step };
  };

  const registerShortcuts = () => {
    const gs = deps.electron && deps.electron.globalShortcut;
    const ok = []; const failed = [];
    if (!gs) return { ok, failed: Object.values(SHORTCUTS) };
    const bind = (acc, fn) => {
      try { if (gs.register(acc, () => { fn().catch(() => {}); })) ok.push(acc); else failed.push(acc); } catch (_) { failed.push(acc); }
    };
    bind(SHORTCUTS.click, () => capture('click'));
    bind(SHORTCUTS.type, () => capture('type'));
    bind(SHORTCUTS.scrollDown, () => capture('scrollDown'));
    bind(SHORTCUTS.scrollUp, () => capture('scrollUp'));
    bind(SHORTCUTS.stop, async () => stop());
    return { ok, failed };
  };
  const unregisterShortcuts = () => {
    const gs = deps.electron && deps.electron.globalShortcut;
    if (!gs) return;
    for (const acc of Object.values(SHORTCUTS)) { try { gs.unregister(acc); } catch (_) {} }
  };

  function start() {
    if (platform !== 'darwin') return { ok: false, error: ds.MAC_ONLY, state: status() };
    if (state.recording) return { ok: true, state: status() };
    state = { recording: true, startedAt: Date.now(), steps: [], message: '', shortcuts: { ok: [], failed: [] }, lastApp: '', lastWindow: '' };
    state.shortcuts = registerShortcuts();
    state.message = state.shortcuts.failed.length
      ? `Recording. These shortcuts are taken by another app: ${state.shortcuts.failed.join(', ')}. Use the buttons here for those.`
      : 'Recording. Switch to your app and press a shortcut at each step.';
    emit();
    return { ok: true, state: status() };
  }

  function stop() {
    if (!state.recording) return { ok: true, state: status() };
    unregisterShortcuts();
    state.recording = false;
    state.message = state.steps.length ? `Stopped with ${state.steps.length} step${state.steps.length === 1 ? '' : 's'}. Review them, then save.` : 'Stopped. No steps were recorded.';
    emit();
    return { ok: true, state: status() };
  }

  /** Add a key or scroll step from the panel; it belongs to the app of the last captured step. */
  function addManual(raw = {}) {
    if (!state.recording) return { ok: false, error: 'Not recording.' };
    try {
      const step = ds.normalizeStep({ app: state.lastApp, window: state.lastWindow, ...raw });
      if (step.action === 'type' || step.action === 'click') return { ok: false, error: 'Clicks and typed text are captured from the app with the shortcuts.' };
      state.steps.push(step);
      say(`Step ${state.steps.length}: ${ds.describeStep(step)}`);
      return { ok: true, step };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  function removeLast() {
    if (!state.steps.length) return { ok: true, state: status() };
    state.steps.pop();
    say(`Removed the last step (${state.steps.length} left).`);
    return { ok: true, state: status() };
  }

  /** Forget a stopped recording once it is saved or discarded. */
  function clear() {
    if (state.recording) return { ok: false, error: 'Stop the recording first.' };
    state = { recording: false, startedAt: 0, steps: [], message: '', shortcuts: { ok: [], failed: [] }, lastApp: '', lastWindow: '' };
    emit();
    return { ok: true, state: status() };
  }

  return { start, stop, status, capture, addManual, removeLast, clear, _registerShortcuts: registerShortcuts };
}

/** The replay driver on computer.js (macOS). Every input goes through computer.js's own gate. */
function createMacDriver(computer) {
  return {
    async activate(app) { await computer.activateApp(app); },
    async find(step) {
      const el = step.element;
      if (el && (el.name || el.role)) {
        const items = await computer.axFind({ app: step.app, query: el.name || '', role: el.role || '', maxResults: 80 });
        const m = ds.pickElement(items, step);
        return m ? { found: true, x: m.centerX, y: m.centerY, how: 'accessibility' } : { found: false };
      }
      if (step.point) return { found: true, x: step.point.x, y: step.point.y, how: 'screen point' };
      return { found: false };
    },
    async click(x, y) { await computer.click(Number(x), Number(y)); },
    // A secret is typed key by key, never through the clipboard.
    async type(text, opts = {}) { await computer.type(String(text), undefined, opts.secret ? { viaClipboard: false } : {}); },
    async key(keys) { await computer.key(keys); },
    async scroll(direction, amount, x, y) { await computer.scroll(direction, amount, x != null && y != null ? { x, y } : {}); },
    async wait(ms) { await new Promise((r) => setTimeout(r, Math.max(0, Number(ms) || 0))); },
  };
}

module.exports = { SHORTCUTS, captureScript, stepFromCapture, isAkron, createRecorder, createMacDriver };
