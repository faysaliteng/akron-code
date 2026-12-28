'use strict';
/**
 * SwoopDive phase 1: grounding. The model names an element id from the last view
 * (`e12`); this module turns it into an action on that very control.
 *
 * Order of preference, as in docs/SWOOPDIVE.md:
 *   1. the accessibility action on the element itself (AXPress / AXConfirm / AXPick,
 *      focus, set value): no pixel maths, works on a window that is not in front;
 *   2. a pixel click at the element's centre when it offers no such action (or for
 *      a double-click, which has no AX equivalent).
 *
 * Ids are only valid for the view they came from. When an id is used after the view
 * went stale the element is re-read first; if the app rebuilt it, a fresh view is
 * taken and the control is matched again by fingerprint (role + its own words),
 * never by position alone. A control that is gone is reported, not guessed.
 *
 * Pure JavaScript: the native adapter (`tree`, `node`, `clickAt`) is injected, so
 * tests run with fakes and the same code will drive Windows UIA and Linux AT-SPI.
 */
const snap = require('./ax-snapshot');

const AX_ACTIONS = new Set(['press', 'confirm', 'pick', 'open', 'showMenu', 'raise', 'increment', 'decrement', 'cancel', 'focus', 'setValue']);

function fail(code, message) { const e = new Error(message); e.code = code; return e; }

/**
 * @param {object} o
 * @param {object} o.native      `{ tree(args), node(args), clickAt({x,y,button,clicks}) }` (promises)
 * @param {Function} [o.now]     clock (tests)
 * @param {number} [o.staleMs]   a view older than this is re-checked before acting (default 1500)
 * @param {object} [o.journal]   `{ append(entry) }`: every see/act is recorded (never typed text)
 * @param {number} [o.maxElements]
 */
function createSwoopDive({ native, now = Date.now, staleMs = 1500, journal = null, maxElements = 150 } = {}) {
  if (!native || typeof native.tree !== 'function') throw new Error('createSwoopDive needs a native adapter with tree(), node() and clickAt()');
  let current = null; let covers = ''; let cards = []; let cardsAt = 0;

  function record(entry) { if (journal && typeof journal.append === 'function') { try { journal.append({ t: now(), ...entry }); } catch (_) {} } }

  /** Read the tree of `app` (or the frontmost app) and give every element a short id. */
  async function see(opts = {}) {
    const raw = await native.tree({
      app: String(opts.app || ''),
      budgetMs: opts.budgetMs,
      maxNodes: opts.maxNodes,
      includeMenus: Boolean(opts.includeMenus),
      focusedWindowOnly: Boolean(opts.focusedWindowOnly),
    });
    const s = snap.buildSnapshot(raw, { maxElements: opts.maxElements || maxElements, now: now(), full: !!opts.full, covers });
    Object.defineProperty(s, 'nodes', { value: (raw && raw.nodes) || [] }); // all that was read, for who needs a part that holds others (chess-board.js); it goes into no copy and to no AI
    // Where fields for a card stood a moment ago, and how long ago there were any: words read from the picture can be older than this look (screen-words.js).
    const t = now(); if (s.cardFrames) { cardsAt = t; cards.push(...s.cardFrames.map((f) => ({ f, t }))); } cards = cards.filter((c) => t - c.t < 3000); if (cardsAt) { s.cardsAgo = t - cardsAt; if (cards.length) s.cardsLately = cards.map((c) => c.f); }
    const prev = current;
    current = s;
    const diff = prev && prev.app.name === s.app.name ? snap.diffSnapshots(prev, s) : null;
    record({ kind: 'see', app: s.app.name, snap: s.snap, elements: s.elements.length, nodes: s.stats.nodes, ms: s.stats.elapsedMs, timedOut: s.stats.timedOut });
    return { snapshot: s, text: s.render({ maxLines: opts.maxLines, coordinates: opts.coordinates !== false }), marks: s.marks(), diff };
  }

  function fromNode(el, n) {
    return {
      ...el,
      frame: { x: Number(n.x), y: Number(n.y), w: Number(n.w), h: Number(n.h) },
      center: { x: Math.round(Number(n.x) + Number(n.w) / 2), y: Math.round(Number(n.y) + Number(n.h) / 2) },
      enabled: n.enabled !== false,
      focused: n.focused === true,
      value: el.card || el.secure ? '' : String(n.value || ''),
      actions: Array.isArray(n.actions) ? n.actions.slice() : el.actions,
    };
  }

  /** `el` came from `current`; make sure it is still that control before acting on it. */
  async function freshen(el) {
    if (now() - current.at <= staleMs) return { el, snapshot: current, refreshed: false, rematched: false };
    let r = null;
    try {
      r = await native.node({ snap: current.snap, index: el.index, action: 'refresh' });
    } catch (e) {
      if (!e || !['snap_gone', 'stale', 'bad_index'].includes(e.code)) throw e;
    }
    const n = r && r.node;
    if (n && snap.fingerprint(n) === el.fp && Number(n.w) > 0 && Number(n.h) > 0) {
      return { el: fromNode(el, n), snapshot: current, refreshed: true, rematched: false };
    }
    const again = await see({ app: current.app.name });
    const m = snap.rematch(el, again.snapshot);
    if (!m) throw fail('gone', `${el.id} (${el.kind} "${el.label}") is no longer on screen. Look again before acting.`);
    return { el: m, snapshot: again.snapshot, refreshed: true, rematched: true };
  }

  /**
   * Act on an element id from the last view.
   * @param {string} id
   * @param {object} [opts] `{ action='press'|confirm|pick|open|showMenu|raise|increment|decrement|cancel|focus|setValue|click,
   *                          value, double=false, button='left', allowPixel=true }`
   */
  async function act(id, opts = {}) {
    if (!current) throw fail('no_snapshot', 'Nothing has been seen yet: call see first.');
    const el0 = current.resolve(id);
    if (!el0) throw fail('unknown_id', `No element "${id}" in the last view (ids run e1…e${current.elements.length}).`);
    const action = String(opts.action || 'press');
    const wantDouble = Boolean(opts.double);
    const allowPixel = opts.allowPixel !== false;
    const { el, snapshot, refreshed, rematched } = await freshen(el0);
    if (!el.enabled && action !== 'focus') throw fail('disabled', `${el.id} (${el.kind} "${el.label}") is disabled.`);
    if (el.secure && action === 'setValue') throw fail('secure_field', `${el.id} is a password field: SwoopDive never fills secrets. Hand the keyboard to the user.`);

    let result = null;
    if (!wantDouble && AX_ACTIONS.has(action)) {
      try {
        const r = await native.node({ snap: snapshot.snap, index: el.index, action, value: opts.value });
        result = { via: (r && r.via) || 'ax-action', action: (r && r.action) || action };
      } catch (e) {
        const code = e && e.code;
        if (!allowPixel || !(code === 'no_action' || code === 'ax_error') || !(action === 'press' || action === 'showMenu')) throw e;
      }
    }
    if (!result) {
      if (!(action === 'press' || action === 'click' || action === 'showMenu' || wantDouble)) throw fail('no_action', `${el.id} (${el.kind} "${el.label}") offers no ${action}.`);
      if (!allowPixel) throw fail('no_action', `${el.id} (${el.kind} "${el.label}") offers no press action and pixel clicks are not allowed.`);
      // A context menu the element does not offer through AX is a right-click at its centre, never a left one.
      if (action === 'showMenu') opts = { ...opts, button: 'right' };
      await native.clickAt({ x: el.center.x, y: el.center.y, button: String(opts.button || 'left'), clicks: wantDouble ? 2 : 1, ...(opts.pid ? { pid: opts.pid } : {}) });
      result = { via: 'pixel', action: wantDouble ? 'double-click' : `${opts.button && opts.button !== 'left' ? `${opts.button}-` : ''}click` };
    }
    const out = {
      ok: true, id: el.id, element: { kind: el.kind, label: el.label || el.value || '', role: el.role }, via: result.via, action: result.action,
      point: el.center, snap: snapshot.snap, refreshed, rematched,
    };
    // The journal never holds typed text, only its length.
    record({ kind: 'act', app: snapshot.app.name, ...out, valueLen: opts.value != null ? String(opts.value).length : undefined });
    return out;
  }

  function status() {
    return { hasSnapshot: Boolean(current), snap: current ? current.snap : '', app: current ? current.app.name : '', elements: current ? current.elements.length : 0, ageMs: current ? now() - current.at : null, staleMs };
  }

  /** Digits that were typed out of the wallet: whatever a page shows of them once more is told to nobody. '' when the job is over. */
  const cover = (digits) => { covers = String(digits || ''); };
  return { see, act, status, cover, last: () => current, _reset: () => { current = null; } };
}

module.exports = { createSwoopDive, AX_ACTIONS };
