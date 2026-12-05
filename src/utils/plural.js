// "1 tool call", "2 tool calls": a count with the word that fits it (hand test 4 Dec 17:11: the live
// tool card read "1 lines", the audit drawer "1 tool calls").
export function countOf(n, one, many) {
  const k = Number(n) || 0;
  return `${k} ${k === 1 ? one : (many || `${one}s`)}`;
}
