// Pure text helpers shared by the renderer and the headless E2E suite.
//
// Endpoints without native function calling emit tool calls inside fenced
// ```tool blocks / <tool_use> tags (see TEXT_TOOL_PROTOCOL in electron/llm.js).
// Those calls are rendered as tool cards, so the raw protocol text must be
// stripped before the assistant message is rendered as Markdown.
//
// The old two-regex version only removed *complete* fenced blocks and complete
// <tool_use> pairs. Three ways raw JSON still reached the transcript:
//   1. mid-stream — the closing ``` had not arrived yet;
//   2. a model that ignored the fence and printed the call as bare JSON;
//   3. a truncated call sliced by the output-token ceiling.
// All three are handled below.

// Walk `s` from index `at` (a "{") to the matching close brace, honouring
// strings and escapes. Returns the index just past the object, or s.length when
// the object was cut off (which is exactly the truncated-call case).
function endOfObject(s, at) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = at; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return s.length; // unterminated — drop to the end
}

// The call shape the text tool protocol asks for: {"name": "...", "arguments": {...}} (or the
// "tool" / "input" / "parameters" spellings models use), and nothing else at the top level. A JSON
// example in an answer (an OpenAI {"type":"function","function":{…}} call, a Claude tool_use block
// with "type" and "id") has other keys or nests the name, so it stays in the answer.
const CALL_KEYS = new Set(['name', 'tool', 'arguments', 'input', 'parameters']);
const CALL_PREFIX = /^\{\s*"(?:name|tool)"\s*:\s*"[^"\\]*"\s*,\s*"(?:arguments|input|parameters)"\s*:/;
export const looksLikeToolCall = (body) => {
  const t = String(body || '').trim();
  if (!t.startsWith('{')) return false;
  let o = null;
  try { o = JSON.parse(t); } catch (_) {
    // Cut off (still streaming, or sliced by the token ceiling): judge by the prompted opening.
    return CALL_PREFIX.test(t);
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
  const keys = Object.keys(o);
  if (!keys.length || !keys.every((k) => CALL_KEYS.has(k))) return false;
  const name = typeof o.name === 'string' ? o.name : o.tool;
  if (typeof name !== 'string' || !name) return false;
  return keys.some((k) => k === 'arguments' || k === 'input' || k === 'parameters');
};

function stripBareToolJson(s) {
  let out = '';
  let i = 0;
  while (i < s.length) {
    const at = s.indexOf('{', i);
    if (at < 0) { out += s.slice(i); break; }
    out += s.slice(i, at);
    const end = endOfObject(s, at);
    const body = s.slice(at, end);
    if (looksLikeToolCall(body)) {
      // Also swallow a trailing newline so we do not leave a blank gap.
      i = end + (s[end] === '\n' ? 1 : 0);
      continue;
    }
    out += s.slice(at, Math.max(end, at + 1));
    i = Math.max(end, at + 1);
  }
  return out;
}

// Applies `fn` to the parts of `s` outside fenced and inline code.
function outsideCode(s, fn) {
  const re = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    out += fn(s.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
    if (!m[0].length) re.lastIndex++;
  }
  return out + fn(s.slice(last));
}

export function stripToolProtocol(md) {
  let s = String(md || '');
  // 1. Complete fenced protocol blocks.
  s = s.replace(/```[ \t]*tool[^\n]*\n[\s\S]*?```/gi, '');
  // 2. Complete <tool_use> pairs, then an unterminated one while streaming.
  s = s.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, '');
  s = s.replace(/<tool_use>[\s\S]*$/i, '');
  // 3. A plain or ```json fenced block whose body is exactly one call (the fences the text protocol's
  //    parser reads as calls; a ```js or ```python example is never one).
  s = s.replace(/```[ \t]*(json|tool_use|tool_call)?[ \t]*\r?\n([\s\S]*?)```/gi, (m, _lang, body) => (looksLikeToolCall(body) ? '' : m));
  // 4. A ```tool fence still open at the end of a partial stream.
  s = s.replace(/```[ \t]*tool[^\n]*\n[\s\S]*$/i, '');
  // 5. Bare tool-call JSON printed without a fence (or cut off mid-object). Code the answer shows in
  //    a fence (closed, or still open while streaming) or in `inline code` is left as written.
  s = outsideCode(s, stripBareToolJson);
  return s;
}

export default { stripToolProtocol };
