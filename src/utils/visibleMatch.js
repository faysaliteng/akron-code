// Once both workbenches have been opened, the chat and its composer stand in the document twice, and the hidden
// IDE copy comes first: getElementById and querySelector hand back that one, which has no size and cannot be
// scrolled to. This gives the first match the reader can see. (No React here: appHelpers.jsx uses it.)
export function visibleMatch(selector, root = document) {
  return [...root.querySelectorAll(selector)].find((el) => !el.closest('[data-workbench-hidden="true"]')) || null;
}
