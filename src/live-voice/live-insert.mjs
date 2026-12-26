// Spoken words go into a text box while they are spoken, at the place where the cursor stood. The last words may still
// change; what the user types meanwhile is left alone, and speech goes on behind it.

const count = (t) => (String(t || '').match(/\S+/g) || []).length;
const dropWords = (t, n) => { let s = String(t || '').trimStart(); for (let i = 0; i < n && s; i++) s = s.replace(/^\S+\s*/, ''); return s; };
const joined = (a, b) => (a && b ? (/[\u3040-\u30ff\u4e00-\u9fff]$/.test(a) && /^[\u3040-\u30ff\u4e00-\u9fff]/.test(b) ? a + b : `${a} ${b}`) : a || b || '');

/**
 * @param {{ value: string, selectionStart?: number, selectionEnd?: number, setSelectionRange?: Function }} el
 * @param {(value: string) => void} changed   the box has another text now (its size, its buttons)
 */
export function createLiveInsert(el, changed = () => {}) {
  let before = ''; let after = ''; let shown = null; let skipChars = 0; let skipWords = 0; let last = { done: '', now: '' };
  function anchor() {
    const v = el.value || ''; const a = el.selectionStart == null ? v.length : el.selectionStart; const b = el.selectionEnd == null ? a : el.selectionEnd;
    before = v.slice(0, a); after = v.slice(Math.max(a, b)); shown = v;
  }
  anchor(); let put = '';
  /** The user changed the box: what stands there stays as it is, and only what is said from now on is added, at the cursor. */
  function edited() { skipChars = last.done.length; skipWords = count(last.now); anchor(); put = ''; }
  function show(text) {
    if (!text && !put) return; put = text; const a = before && text && !/\s$/.test(before) ? ' ' : ''; const z = after && text && !/^[\s.,;:!?)]/.test(after) ? ' ' : '';
    const v = before + a + text + z + after; if (v !== el.value) { el.value = v; const at = (before + a + text).length; try { el.setSelectionRange && el.setSelectionRange(at, at); } catch (_) {} } shown = v; changed(v);
  }
  return {
    /** done: written for good; now: may still change. Both hold everything since the beginning. */
    text({ done = '', now = '' }) {
      if ((el.value || '') !== shown) edited(); last = { done, now };
      show(dropWords(joined(done.slice(skipChars).trimStart(), now), skipWords));
    },
    /** The end: the final text of everything. */
    end(text) { this.text({ done: text, now: '' }); },
    /** Takes away what was written (it was sent, or not meant for the box). */
    remove() { if ((el.value || '') === shown && put) show(''); },
    touched: () => (el.value || '') !== shown, put: () => put,
  };
}

/**
 * The same for a box whose text a component keeps in its state: the words go to its end. set((text) => text).
 * What the user adds behind them stays, and speech goes on after it.
 */
export function createLiveAppend(set) {
  let was = '';
  const put = (words) => {
    const had = was; was = words; if (words === had) return;
    set((text) => {
      const t = text || ''; if (had && t.endsWith(had)) return t.slice(0, t.length - had.length) + words;
      const more = had ? (words.startsWith(had) ? words.slice(had.length).trim() : dropWords(words, count(had))) : words;
      return more ? t + (t && !/\s$/.test(t) ? ' ' : '') + more : t;
    });
  };
  return { text: ({ done = '', now = '' }) => put(joined(done, now)), end(text) { if (text) put(text); was = ''; } };
}
