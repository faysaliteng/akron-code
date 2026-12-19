// The note of what the tools did in an earlier turn, carried as text for models that do not keep the
// turn's transcript (CLI sessions started fresh, another model, a new thread).
// 3 Dec 17:35 (plan item 45): a Read of a picture put the start of the picture's base64 into this
// note ("Read → [{"type":"image","source":{"type":"base64","data":"ylzIm7Sw…"), and a Read showed
// no file name (Claude's Read names it `file_path`). A picture now reads "[image]" and the file shows.

const IMAGE_RESULT_RE = /"type"\s*:\s*"(?:image|input_image)"|^\s*data:image\//;

function clip(v, n) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return ''; } })();
  if (IMAGE_RESULT_RE.test(s || '')) return '[image]';
  // Any other long run of base64 (an encoded file in a result) is not text the model can use.
  return (s || '').replace(/[A-Za-z0-9+/=]{200,}/g, '[…]').replace(/\s+/g, ' ').trim().slice(0, n || 420);
}

export function summarizeTrace(tools) {
  const list = Array.isArray(tools) ? tools.filter((t) => t && t.name) : [];
  if (!list.length) return '';
  const lines = list.slice(-30).map((t) => {
    const a = t.args || {};
    const target = a.path || a.file_path || a.filePath || a.file || a.TargetFile || a.AbsolutePath || a.command || a.query || a.url || a.name || a.description || a.prompt || '';
    const bad = /^(Error|Tool error)/i.test(String(t.result || '').trim());
    const lim = /^(Task|Agent|Swarm|Workflow)$/.test(t.name) ? 1200 : 420;
    return `- ${t.name}${target ? '(' + clip(target, 90) + ')' : ''} → ${bad ? 'ERROR: ' : ''}${clip(t.result, lim) || '(completed, empty output)'}`;
  });
  return '\n\n[Tool actions taken in your previous turn — this already happened, do not redo it]\n' + lines.join('\n');
}

// Owner, 13 Dec 2026 (hand test 07:41): qwen4-35b ended a finished answer with its own
// "[Tool actions taken in your previous turn …]" block, a dozen lines of raw test output. A small model
// copies what its earlier replies look like, and this note used to sit at the end of those replies.
// The note now rides on the next user message (buildPayloadMessages), and a block a model echoed anyway
// is cut from its text, so it is never shown and never fed back.
const ECHO_RE = /\n*\[Tool actions taken in (?:your|my|the) previous turn[^\]\n]*\][\s\S]*$/;

export function stripEchoedTrace(text) {
  const s = typeof text === 'string' ? text : '';
  return ECHO_RE.test(s) ? s.replace(ECHO_RE, '').replace(/\s+$/, '') : s;
}
