// An input-method editor (Chinese, Japanese, Korean, …) is composing: Enter picks a candidate and
// must not submit, pick a row or close anything (hunt 57, item 4). React synthetic events carry the
// flag on nativeEvent; some IMEs only report keyCode 229.
export function isComposingEvent(e) {
  if (!e) return false;
  if (e.isComposing || (e.nativeEvent && e.nativeEvent.isComposing)) return true;
  return Boolean(e.keyCode === 229 || (e.nativeEvent && e.nativeEvent.keyCode === 229));
}
