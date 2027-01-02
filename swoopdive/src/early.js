'use strict';
/**
 * A call that is carried out while the model is still writing it. The reader takes the finished steps out of the
 * unfinished text; the list hands them to the tools one after the other. A step is done as soon as the one after it is
 * known, so everything a whole list says about it holds here too. What cannot be taken back waits for the end of the
 * answer: it may still turn out to be broken off or refused.
 */
const { floorCategory } = require('./gate');
const MOST = 100; // steps in one call: with a call that is carried out while it is written, that is a flow and not a batch

/** `feed(text)` with all of the arguments so far. head: the fields before the steps, once they are complete; steps: the complete ones; ended: the list is closed. */
function createCallReader() {
  let i = 0; let depth = 0; let quoted = false; let skip = false; let from = 0; let word = null; let key = ''; let inSteps = false; let began = -1; let text = '';
  const r = { head: null, steps: [], ended: false, lost: false, feed };
  function feed(all) {
    text = String(all || ''); if (r.lost || r.ended) return r;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (skip) skip = false; else if (c === '\\') skip = true; else if (c === '"') { quoted = false; if (depth === 1 && !inSteps) word = [from, i + 1]; } continue; }
      if (c === '"') { quoted = true; from = i; if (inSteps && depth === 2) { r.lost = true; return r; } if (depth === 1 && key === 'steps') { r.lost = true; return r; } continue; } // steps as text: read when it is all there
      if (inSteps && depth === 2 && !/[\s,{[\]]/.test(c)) { r.lost = true; return r; }
      if (c === ':' && depth === 1 && word) {
        key = text.slice(word[0] + 1, word[1] - 1);
        if (key === 'steps') { try { r.head = JSON.parse(`${text.slice(0, word[0]).replace(/,\s*$/, '')}}`); } catch (_) { r.lost = true; return r; } }
        word = null; continue;
      }
      if (c === ',' && depth === 1) { key = ''; continue; }
      if (c === '{' || c === '[') { depth++; if (key === 'steps' && depth === 2 && c === '[') inSteps = true; else if (inSteps && depth === 3) began = i; continue; }
      if (c === '}' || c === ']') {
        depth--;
        if (inSteps && depth === 2) { try { r.steps.push(JSON.parse(text.slice(began, i + 1))); } catch (_) { r.lost = true; return r; } } else if (inSteps && depth === 1) { inSteps = false; r.ended = true; return r; }
      }
    }
    return r;
  }
  return r;
}

/** The list the tools work through while it is still growing. `ahead(steps)` hears what is written already and not begun yet. */
function createLiveList(head = {}, ahead = null) {
  const items = []; let coming = null; let ended = false; let waiting = []; const tell = () => { const w = waiting; waiting = []; for (const f of w) f(); };
  const until = async (f) => { while (!f()) await new Promise((res) => waiting.push(res)); };
  const list = {
    live: true, args: head, broken: false, begun: 0, asks: 0,
    start(i) { list.begun = Math.max(list.begun, i + 1); if (ahead) ahead(items.slice(list.begun)); },
    push(s) { items.push(s); tell(); if (ahead) ahead(items.slice(list.begun)); },
    /** What is still being written and is known for what it is already, as a long text: the step before it does not wait for its end. */
    soon(s) { const news = !coming || coming.at !== items.length; coming = { at: items.length, step: s }; if (news) tell(); },
    /** The answer is there as a whole: `args` are the other arguments as they turned out. */
    end(args) { if (args) list.args = args; ended = true; tell(); },
    /** The answer broke off or cannot be read: nothing more is done. */
    drop() { list.broken = true; ended = true; tell(); },
    /** Step i, once it is known; undefined when there is none. */
    async at(i) { if (i > list.asks) { list.asks = i; tell(); } await until(() => i < items.length || ended); return list.broken || i >= Math.min(items.length, MOST) ? undefined : items[i] || {}; },
    /** Step i as soon as it can be told what it is; what it says may not be all there yet (`coming`). */
    async near(i) { if (i > list.asks) { list.asks = i; tell(); } const there = () => !!coming && coming.at === i; await until(() => i < items.length || there() || ended); return i < items.length || ended ? list.at(i) : list.broken ? undefined : coming.step; },
    async all() { await until(() => ended); return items; },
    /** Resolves when the first n steps are over: the one after them is asked for. */
    async past(n) { await until(() => list.asks >= n || list.broken); return !list.broken; },
    /** The same list, up to the first step that `fits` does not take: `cut` says which one that was. */
    upTo(fits) {
      const part = Object.create(list); part.cut = -1; const over = (i) => part.cut >= 0 && i >= part.cut;
      part.at = async (i) => { if (over(i)) return undefined; const s = await list.at(i); if (s === undefined || over(i)) return undefined; if (fits(s)) return s; part.cut = i; return undefined; };
      part.near = async (i) => { if (over(i)) return undefined; const s = await list.near(i); return s && s.coming && !over(i) ? s : part.at(i); };
      part.all = async () => { await list.all(); for (let i = 0; i < items.length && part.cut < 0; i++) if (!fits(items[i] || {})) part.cut = i; if (part.cut >= 0) part.args = {}; return part.cut < 0 ? items : items.slice(0, part.cut); };
      return part;
    },
  };
  return list;
}

const FREE_KEYS = /^(?:(?:cmd|command|meta|ctrl|control)\+(?:shift\+)?[acflnot]|(?:cmd|command|meta|ctrl|control)\+(?:up|down|left|right|home|end)|(?:shift\+)?(?:tab|up|down|left|right|home|end|pageup|pagedown|page_up|page_down)|esc|escape|f\d{1,2})$/i;
const MORE = /^(ok|okay|yes|confirm|allow|don.t save|replace|overwrite|clear|empty|revert|merge|approve|install|archive|block|leave|call|end call)\b|\b(order|book|booking|reserve|bid)\b|[>›→]\s*(close|cut|clear|revert)\b/i;
/** Is this a step that changes something for good, so that it waits until the whole answer is there? */
function lasting(s = {}) {
  switch (s.action) {
    case 'open': case 'wait': case 'look': case 'scroll': case 'point': case 'turn': case 'draw': case 'picture': case 'film': return false;
    case 'type': return !!s.password || s.card != null || s.address != null || (s.given != null && s.given !== false) || /[\r\n\u2028\u2029]|\\[nr]|^\s+$|\t\s*$/.test(String(s.text == null ? '' : s.text));
    case 'key': return !FREE_KEYS.test(String(s.combo || '').replace(/\s+/g, ''));
    case 'click': return s.hover ? false : !!floorCategory(`${s.name || ''} ${s.target || ''}`) || MORE.test(String(s.name || s.target || '').normalize('NFC').trim()) || s.button === 'right' || !(s.name || s.target);
    case 'react': return s.when !== 'armed'; // made ready, not done
    default: return true;
  }
}
module.exports = { createCallReader, createLiveList, lasting, MOST };
