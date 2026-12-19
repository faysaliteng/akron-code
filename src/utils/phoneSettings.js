/**
 * The computer's Settings, for the paired phone (plan item 9b; owner, 3 Dec 14:45: "app must have
 * all kinds of settings remote control").
 *
 * The window describes its Settings as sections of entries; the phone draws them and sends back one
 * change at a time (`setting` over the end-to-end encrypted link). Every change is checked here
 * before it reaches the same setter the Settings page uses.
 *
 * What never goes to the phone: keys, tokens, passwords and sign-ins. What the phone sees but
 * cannot change ("locked"): anything that lets the agent do more without asking, turns a protection
 * off, or opens this computer to the network. Those stay a choice made at the computer.
 *
 * Pure: the window passes `ctx` (current values and setters), so Node tests run it without React.
 */

export const AT_COMPUTER = 'Change this on the computer: it lets Akron do more without asking.';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Coerce and check a value from the phone against one entry. Returns { value } or { error }. */
export function checkPhoneValue(entry, raw) {
  if (!entry) return { error: 'unknown setting' };
  switch (entry.type) {
    case 'toggle':
      if (typeof raw !== 'boolean') return { error: 'expected on or off' };
      return { value: raw };
    case 'choice': {
      const hit = (entry.choices || []).find(([v]) => String(v) === String(raw));
      if (!hit) return { error: 'not one of the choices' };
      return { value: hit[0] };
    }
    case 'number': {
      // Only a number, or text that is one: Number('') / Number(null) are 0 and Number(true) is 1,
      // which set a limit to its lowest value (0 = no limit) from a malformed message (hunt 59 r4, item 20).
      const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() ? Number(raw.trim()) : NaN);
      if (!Number.isFinite(n)) return { error: 'expected a number' };
      if (entry.min != null && n < entry.min) return { error: `the lowest is ${entry.min}` };
      if (entry.max != null && n > entry.max) return { error: `the highest is ${entry.max}` };
      return { value: entry.step && Number.isInteger(entry.step) ? Math.round(n) : n };
    }
    case 'text': {
      if (typeof raw !== 'string') return { error: 'expected text' };
      const t = raw.trim();
      if (t.length > (entry.maxLength || 200)) return { error: 'too long' };
      if (entry.pattern && t && !entry.pattern.test(t)) return { error: entry.patternHint || 'not a valid value' };
      return { value: t };
    }
    default:
      return { error: 'this one can only be read' };
  }
}

/** The list the phone draws: sections with their entries' current values. */
export function phoneSettingsList(ctx, sections, entries) {
  const out = [];
  for (const sec of sections) {
    const items = [];
    for (const e of entries) {
      if (e.section !== sec.id) continue;
      if (typeof e.when === 'function' && !e.when(ctx)) continue;
      let value;
      try { value = e.get(ctx); } catch (_) { value = null; }
      const locked = typeof e.locked === 'function' ? e.locked(ctx, value) : (e.locked || '');
      const item = { id: e.id, label: e.label, type: e.type, value: value === undefined ? null : value };
      if (e.sub) item.sub = e.sub;
      if (e.group) item.group = e.group;
      if (e.choices) item.choices = e.choices.map(([v, t]) => [v, t]);
      if (e.min != null) item.min = e.min;
      if (e.max != null) item.max = e.max;
      if (e.step != null) item.step = e.step;
      if (e.placeholder) item.placeholder = e.placeholder;
      if (locked) item.locked = locked;
      items.push(item);
    }
    if (items.length) out.push({ id: sec.id, title: sec.title, sub: sec.sub || '', items });
  }
  return { sections: out };
}

/** Apply one change from the phone. Resolves to { ok: true } or { error }. */
export async function applyPhoneSetting(ctx, entries, id, raw) {
  const e = entries.find((x) => x.id === id);
  if (!e || (typeof e.when === 'function' && !e.when(ctx))) return { error: 'unknown setting' };
  let cur;
  try { cur = e.get(ctx); } catch (_) { cur = null; }
  const locked = typeof e.locked === 'function' ? e.locked(ctx, cur) : (e.locked || '');
  // A locked entry may still be turned toward safety from the phone (for example a protection
  // turned back on): `safe(value)` says which values are allowed while locked.
  const checked = checkPhoneValue(e, raw);
  if (checked.error) return checked;
  if (locked && !(typeof e.safe === 'function' && e.safe(checked.value, ctx))) return { error: locked };
  try {
    const r = await e.set(ctx, checked.value);
    if (isObj(r) && r.error) return { error: String(r.error) };
    if (isObj(r) && r.ok === false) return { error: 'the computer did not accept it' };
    return { ok: true };
  } catch (err) {
    return { error: (err && err.message) || 'could not change it' };
  }
}
