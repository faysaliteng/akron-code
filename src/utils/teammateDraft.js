// Item 66: the Teammates page's "Instructions & memory" form (components/teammates/TeammatesPage.jsx).
// Pure helpers, so the form never writes back old text (hand test F15, F16).

/** What the "Instructions & memory" form edits. */
export function editableFields(t) {
  return t ? { name: t.name || '', folder: t.folder || '', checkin: t.checkin || 'off', soul: t.soul || '', memory: t.memory || '' } : null;
}
/** The form after the files changed underneath: your edits stay, everything else takes the new text. */
export function mergeDraft(draft, oldBase, fresh) {
  if (!fresh) return null;
  if (!draft || !oldBase) return fresh;
  const next = { ...fresh };
  for (const k of Object.keys(fresh)) if (draft[k] !== oldBase[k]) next[k] = draft[k];
  return next;
}
/** Only the fields you changed, for Save. */
export function draftChanges(draft, base) {
  const out = {};
  if (!draft) return out;
  for (const k of Object.keys(draft)) if (!base || draft[k] !== base[k]) out[k] = draft[k];
  return out;
}
