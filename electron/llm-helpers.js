'use strict';
// Self-contained helpers of the agent loop, moved out of llm.js (Gemini audit,
// claim 12: llm.js was over 5,000 lines). Pure functions apart from fs/path;
// llm.js imports and re-exports them, so callers are unchanged.

const fs = require('fs');
const path = require('path');

// Extract tool calls from an assistant text reply (fenced ```tool blocks or
// <tool_use> tags). Returns the same shape as native tool_calls.
function parseTextToolCalls(text, opts = {}) {
  if (!text || typeof text !== 'string') return [];
  // Reasoning models leave <think> blocks in content; a call quoted inside the
  // model's own deliberation is not a call.
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const out = [];
  let seq = 0;
  const push = (raw) => {
    let o;
    try { o = JSON.parse(raw); } catch { return; }
    if (!o || typeof o !== 'object') return;
    const name = o.name || o.tool || (o.function && o.function.name);
    if (!name || typeof name !== 'string') return;
    let args = o.arguments != null ? o.arguments
      : o.input != null ? o.input
      : o.parameters != null ? o.parameters
      : o.function && o.function.arguments != null ? o.function.arguments
      : {};
    if (typeof args === 'string') {
      const s = args.trim();
      if (!s) args = {};
      else {
        try { args = JSON.parse(s); } catch { return; } // cut off mid-JSON — never run it as {}
      }
    }
    if (!args || typeof args !== 'object') args = {};
    seq++;
    out.push({ id: 'txt_' + seq + '_' + Math.random().toString(36).slice(2, 7), type: 'function', function: { name, arguments: JSON.stringify(args) } });
  };
  let m;
  // Native mode only falls back to unambiguous call syntax: a ```json example
  // in an explanation must never execute.
  if (!opts.nativeFallback) {
    const fence = /```[ \t]*(?:tool|tool_use|json)?[ \t]*\r?\n([\s\S]*?)```/g;
    while ((m = fence.exec(text))) {
      const body = m[1].trim();
      if (/"(?:name|tool)"\s*:/.test(body)) push(body);
    }
  }
  const tag = /<tool_use>([\s\S]*?)<\/tool_use>/g;
  while ((m = tag.exec(text))) push(m[1].trim());
  // Qwen3-Coder / Llama style: <function=Write><parameter=path>…</parameter>…</function>
  // or <function=Write>{json}</function>, usually inside <tool_call>…</tool_call>.
  let rest = text;
  const fn = /<function=([A-Za-z0-9_.:-]+)>([\s\S]*?)<\/function>/g;
  while ((m = fn.exec(text))) {
    const nm = m[1];
    const body = m[2].trim();
    let args = null;
    if (/<parameter=/.test(body)) {
      args = {};
      const pr = /<parameter=([A-Za-z0-9_.-]+)>\r?\n?([\s\S]*?)\r?\n?<\/parameter>/g;
      let q;
      while ((q = pr.exec(body))) {
        const v = q[2];
        const t = v.trim();
        if (/^(-?\d+(\.\d+)?|true|false|null)$/.test(t) || /^[[{]/.test(t)) {
          try { args[q[1]] = JSON.parse(t); continue; } catch (_) { /* keep as string */ }
        }
        args[q[1]] = v;
      }
    } else if (body) {
      try { args = JSON.parse(body); } catch (_) { args = null; }
    } else {
      args = {};
    }
    if (args && typeof args === 'object') push(JSON.stringify({ name: nm, arguments: args }));
    rest = rest.replace(m[0], '');
  }
  // Hermes / Qwen: <tool_call>{"name":…,"arguments":…}</tool_call>
  const tcall = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  while ((m = tcall.exec(rest))) {
    const body = m[1].trim();
    if (body.startsWith('{')) push(body);
  }
  // A reply that is nothing but one call object.
  if (!out.length) {
    const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
    if (t.startsWith('{') && t.endsWith('}') && /"name"\s*:/.test(t) && /"(?:arguments|parameters|input)"\s*:/.test(t)) push(t);
  }
  return out;
}

function sanitizeOpenAIWireMessages(messages, provider) {
  const hay = `${(provider && provider.baseURL) || ''} ${(provider && provider.model) || ''}`;
  const keepReasoning = /deepseek|moonshot|kimi/i.test(hay);
  const idMap = new Map();
  let seq = 0;
  return (messages || []).map((m) => {
    if (!m || typeof m !== 'object') return m;
    const copy = { ...m };
    if (!keepReasoning && 'reasoning_content' in copy) delete copy.reasoning_content;
    if (copy.role === 'assistant' && Array.isArray(copy.tool_calls)) {
      copy.tool_calls = copy.tool_calls.map((tc) => {
        if (!tc || typeof tc !== 'object') return tc;
        const rawId = tc.id || '';
        const cleanId = rawId && /^[A-Za-z0-9_-]{1,64}$/.test(rawId)
          ? rawId
          : (String(rawId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || ('call_akron_' + (++seq)));
        if (rawId) idMap.set(rawId, cleanId);
        const fn = tc.function || {};
        return {
          id: cleanId,
          type: 'function',
          function: {
            name: String(fn.name || tc.name || 'tool'),
            arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {}),
          },
        };
      });
    }
    if (copy.role === 'tool') {
      const rawId = copy.tool_call_id || copy.toolCallId || '';
      if (rawId && idMap.has(rawId)) copy.tool_call_id = idMap.get(rawId);
      else if (rawId) copy.tool_call_id = String(rawId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
    }
    return copy;
  });
}

// True when the provider has suspended or disabled the whole account (Google:
// "This service has been disabled in this account for violation of Terms of
// Service"). Nothing on that login will answer until the owner appeals.
function isAccountSuspended(e) {
  if (e && e.accountSuspended === true) return true;
  const msg = String((e && e.message) || e || '');
  return /disabled in this account|violation of (?:the )?terms of service|account (?:has been |was |is )?(?:suspended|disabled|banned|deactivated)|submit an appeal/i.test(msg);
}

// Provider errors carry whatever the gateway felt like sending: nginx HTML,
// Cloudflare JS-wrapped JSON, a bare stack trace. None of that belongs in the
// chat. Strip markup, collapse whitespace, and say what actually happened.
// No connection, in words: the chat read "This reply failed: fetch failed" or "getaddrinfo ENOTFOUND api.example.com". The code
// stays in brackets, for whoever helps. Only what Node itself says when a connection fails; a provider's own words stay as they are.
const TRANSPORT_RE = /^\s*(?:TypeError: )?(?:fetch failed$|getaddrinfo E|connect E|read E|write E|socket hang up$|terminated$|other side closed$)/i;
function connectionInWords(e, raw) {
  if (!TRANSPORT_RE.test(raw.trim())) return '';
  let code = ''; let host = ''; let detail = '';
  for (let x = e, i = 0; x && i < 4; x = x.cause, i += 1) {
    const t = String(x.message || x);
    code = code || String(x.code || (/\bE[A-Z]{4,}(?:_[A-Z]+)*\b/.exec(t) || [])[0] || '');
    host = host || (/\b(?:ENOTFOUND|EAI_AGAIN) ([\w.-]+)/.exec(t) || /\bconnect E[A-Z]+ ([\w.:[\]-]+)/.exec(t) || [])[1] || '';
    if (i > 0 && t) detail = t.slice(0, 80);
  }
  const why = code || detail ? ` (${code || detail})` : '';
  const who = host || 'the provider';
  if (/REFUSED/.test(code)) return /^(?:127\.|localhost|\[?::1)/.test(host) ? `Nothing answers at ${host}${why}. Start the local model server, then try again.` : `No connection to ${who}${why}. It refused the connection; try again in a moment.`;
  if (/TIMEDOUT|TIMEOUT/.test(code)) return `No answer from ${who} in time${why}. Check the internet connection, then try again.`;
  if (/RESET|EPIPE|UND_ERR_SOCKET/.test(code) || /^(?:socket hang up|terminated|other side closed)$/i.test(raw.trim())) return `The connection to ${who} broke off${why}. Try again.`;
  return `No connection to ${who}${why}. Check the internet connection, then try again.`;
}

function humanizeLLMError(e) {
  const raw = String((e && e.message) || e || 'unknown error');
  const offline = e && e.status ? '' : connectionInWords(e, raw);
  if (offline) return offline;
  // Already human, already actionable (credential problems are worded upstream).
  if (e && e.code === 'provider_needs_signin') return raw;
  if (isAccountSuspended(e)) {
    const who = /gemini|antigravity|agy|google/i.test(raw + ' ' + String((e && e.provider) || '')) ? 'Google' : 'The provider';
    return `${who} has suspended this account ("${raw.replace(/\s+/g, ' ').trim().slice(0, 160)}"). Only the account owner can appeal. Use Switch account in Models & Accounts, or tick another model in Orchestrator & Swarm so Akron can carry on without it.`;
  }
  const status = Number((e && e.status) || (/^\s*LLM\s+(\d{3})\b/.exec(raw) || [])[1] || 0);
  // Drop HTML tags + the CSS/JS inside <style>/<script>, decode the few
  // entities that matter, and fold newlines.
  let body = raw
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/^\s*LLM\s+\d{3}\s*:?\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  const friendly = {
    400: 'The provider rejected the request',
    401: 'The API key was rejected',
    402: 'This account is out of credit for that provider',
    403: 'The provider refused access to this model',
    404: 'The provider says that model or endpoint does not exist',
    408: 'The provider timed out',
    413: 'The request was too large for this provider',
    422: 'The provider could not process the request',
    429: 'The provider is rate limiting this key',
    500: 'The provider hit an internal error',
    502: 'The provider’s gateway returned 502 Bad Gateway',
    503: 'The provider is temporarily unavailable (503)',
    504: 'The provider’s gateway timed out (504)',
    529: 'The provider is overloaded (529)',
  }[status];
  // The adapters format their own HTTP failures, and `chatWithFailover` then
  // formats the wrapper — without this, the banner read
  // "…rate limiting this key — …rate limiting this key — {json}".
  if (friendly && body.toLowerCase().startsWith(friendly.toLowerCase())) {
    body = body.slice(friendly.length).replace(/^\s*[—–-]+\s*/, '');
  }
  // Vendor error envelopes are JSON, not prose. Lift the message so the banner
  // says something useful instead of quoting the envelope.
  try {
    const j = JSON.parse(body);
    if (j && typeof j === 'object') {
      const msg = (j.error && (j.error.message || j.error.error)) || j.message || j.detail || j.error;
      if (typeof msg === 'string' && msg.trim()) body = msg.trim();
    }
  } catch (_) {}
  // A transport that knows the real cause can hand us prose instead of the
  // vendor's envelope (Grok 402 → allowance %, reset date, prepaid balance).
  const hint = String((e && (e.hint || e.creditHint)) || '').trim();
  if (hint) body = hint;
  // A plan that does not include the agent (Kimi Code, 26 Dec) is not an empty account: the maker's own sentence says it best.
  const notInPlan = (status === 402 || status === 403) && /[^.:\n]*\bsubscription (?:does not|doesn['\u2019]t) have access\b[\s\S]*/i.exec(body);
  if (notInPlan) { const said = notInPlan[0].trim(); return said.length > 240 ? said.slice(0, 237).trimEnd() + '\u2026' : said; }
  // A spent subscription allowance is not a rate limit to wait out — the reset
  // time is known, so the allowance read-out is the whole message. Prefixing it
  // with "rate limiting this key" told the user to retry a request that cannot
  // succeed for the next few hours.
  if (hint && e && e.retryHopeless) {
    const sentence = body.charAt(0).toUpperCase() + body.slice(1);
    return sentence.length > 200 ? sentence.slice(0, 197).trimEnd() + '…' : sentence;
  }
  // A 429 that names a credit wall is not a rate limit to wait out. Anthropic
  // answers a long-context request above the plan allowance with
  // `429 rate_limit_error: "Usage credits are required for long context
  // requests."` — telling the user their key is being throttled would send them
  // to retry a request that cannot succeed until credits are added.
  const creditWall = status === 429 &&
    /usage credits|credits? (?:are|is) required|out of credit|insufficient (?:credit|balance)|credits? balance|balance is too low|billing (?:hard )?limit/i.test(body);
  // A 429 that says a usage or quota limit was reached (OpenCode's free models: "Free usage limit
  // reached", 5 Dec) is not this key being throttled, and a CLI has no key at all.
  const usageWall = status === 429 && !creditWall &&
    /usage limit (?:reached|exceeded)|(?:free|daily|monthly|weekly) (?:usage|limit|quota)|quota (?:exceeded|reached|exhausted)|limit (?:reached|exceeded) for/i.test(body);
  const friendlyText = creditWall ? 'This account needs usage credits for that request'
    : (usageWall ? 'The usage limit for this model was reached' : friendly);
  // The hint is our own prose and may already lead with the friendly phrase
  // ("This account is out of credit for that provider — …"), which the earlier
  // dedupe could not see. Strip it again so the banner never repeats itself.
  if (friendlyText && body.toLowerCase().startsWith(friendlyText.toLowerCase())) {
    body = body.slice(friendlyText.length).replace(/^\s*[—–-]+\s*/, '');
  }
  if (body.length > 200) body = body.slice(0, 197).trimEnd() + '…';
  // A 404 is the only status whose prose cannot be trusted on its own: "model
  // or endpoint does not exist" covers a wrong path, a gateway that has never
  // heard of the id, and a genuinely retired model. Name the URL that answered
  // so the next person can tell those apart without a packet capture.
  let where = '';
  if (status === 404 && e && e.endpoint) {
    try {
      const u = new URL(String(e.endpoint));
      where = ' (asked ' + u.host + u.pathname + ')';
    } catch (_) {}
  }
  const head = friendlyText
    ? friendlyText + where
    : (status ? `The provider returned HTTP ${status}` : raw.split('\n')[0].slice(0, 120));
  // Only append the scrubbed detail when it is prose, not boilerplate. Gateway
  // pages are the status phrase repeated a few times with the server name, so
  // strip those tokens and see whether anything of substance is left.
  const residue = body
    .replace(/\b(?:50[0-9]|52[0-9])\b/g, ' ')
    .replace(/bad gateway|gateway time-?out|service (?:temporarily )?unavailable|temporarily unavailable|internal server error|application error|overloaded|upstream (?:error|unavailable)|nginx|cloudflare|the page you are looking for|could not be found|error|ok|undefined/gi, ' ')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim();
  const noisy = residue.length < 4 || body === head;
  // With no status or friendly text the head is just the body's first line;
  // "X — X and the rest" read as a doubled message, so show the body once.
  if (!noisy && !friendlyText && !status && body.startsWith(head.trim())) return body;
  return noisy ? head : `${head} — ${body}`;
}

// Parse tool_calls arguments (JSON string) safely. Providers differ: some
// double-encode the arguments (a JSON string literal containing JSON), some
// send an object, some send a whole object under a wrapper key, and some emit
// "[object Object]" after a bad string concat. Every one of those used to
// surface as `{ _raw: ... }`, which made Write/Edit fail and sent the model
// thrashing into bash heredocs. Recover what we can here.
// `schema` (optional) is the tool's own input schema (`parameters` / `input_schema`): a one-key
// object whose key is one of the tool's declared properties is the genuine arguments, never an
// envelope. Hunt 53: an MCP tool whose only parameter is `input` (an object) had its arguments
// unwrapped here, so the tool received the inner object instead of `{ input: {...} }`.
function parseArgs(raw, schema) {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw;
  const s = String(raw).trim();
  if (!s) return {};
  const tryParse = (x) => { try { return JSON.parse(x); } catch { return undefined; } };
  const isPlainObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
  const props = schema && typeof schema === 'object' && isPlainObject(schema.properties) ? schema.properties : null;
  const schemaKnown = Boolean(props);
  const schemaHas = (key) => Boolean(props && Object.prototype.hasOwnProperty.call(props, key));
  const normalize = (v) => {
    // Unwrap a one-key envelope only when it is clearly the model's mistake, never a tool parameter:
    //  - {"function": {"name": ..., "arguments": ...}}: a whole tool call pasted as the arguments;
    //  - {"arguments": "{...}"} / {"input": "{...}"}: the real arguments double-encoded inside;
    //  - {"arguments": {...}}: the OpenAI field name wrapped around the object;
    //  - {"input"|"parameters"|"args": {...}}: only when the tool's schema is known and has no such
    //    property. Without a schema an object under one of those keys is kept as it is.
    if (isPlainObject(v)) {
      const keys = Object.keys(v);
      if (keys.length !== 1) return v;
      const key = keys[0];
      const inner = v[key];
      if (schemaHas(key)) return v;
      if (/^function$/i.test(key) && isPlainObject(inner) && typeof inner.name === 'string' && inner.name) {
        if (typeof inner.arguments === 'string') { const a = tryParse(inner.arguments); return isPlainObject(a) ? a : v; }
        if (isPlainObject(inner.arguments)) return inner.arguments;
        return v;
      }
      if (!/^(arguments|input|parameters|args)$/i.test(key)) return v;
      if (typeof inner === 'string') { const a = tryParse(inner); return isPlainObject(a) ? a : v; }
      if (!isPlainObject(inner)) return v;
      if (/^arguments$/i.test(key)) return inner;
      return schemaKnown ? inner : v;
    }
    return v;
  };
  let v = tryParse(s);
  // Double-encoded: a JSON string whose decoded value is more JSON.
  if (typeof v === 'string') {
    const inner = tryParse(v);
    if (inner !== undefined) v = inner;
  }
  // Trailing prose after the object: grab the outermost {...} and retry.
  if (v === undefined && s.startsWith('{')) {
    const end = s.lastIndexOf('}');
    if (end > 0) v = tryParse(s.slice(0, end + 1));
  }
  // A bare "[object Object]" is unrecoverable — say so clearly.
  if (/^\[object \w+\]$/.test(s) || (typeof v === 'string' && /^\[object \w+\]$/.test(v))) {
    return { _raw: raw, _parse_error: 'arguments arrived as "[object Object]" (provider serialized them as an object instead of JSON text)' };
  }
  if (v !== undefined && v !== null && typeof v === 'object') {
    const n = normalize(v);
    if (n !== v) return n;
    if (Array.isArray(n)) return { _raw: raw, _parse_error: 'arguments were a JSON array, not an object' };
    return n;
  }
  // Last resort: strip one stray outer quote layer, then parse.
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    const v3 = tryParse(s.replace(/^"(.*)"$/s, '$1'));
    if (v3 !== undefined) return v3;
  }
  return { _raw: raw, _parse_error: 'arguments were not valid JSON' };
}

// If a coding turn ends with the code only pasted in chat (no Write/Edit and no
// Artifact call), the user sees text and no website — the exact "it doesn't
// build anything" complaint. Capture the largest runnable fenced block, write
// it into the project, and emit a live-preview Artifact so the deliverable
// always exists on disk.
function autoCaptureArtifacts(content, cwd, emit) {
  if (!content || typeof content !== 'string') return [];
  const fence = /```([a-zA-Z0-9+#.-]*)[ \t]*\r?\n([\s\S]*?)```/g;
  const blocks = [];
  let m;
  while ((m = fence.exec(content))) {
    const lang = (m[1] || '').toLowerCase();
    const body = m[2] || '';
    const isHtml = lang === 'html' || lang === 'htm' || /<!doctype html|<html[\s>]/i.test(body);
    const isSvg = lang === 'svg' || /^<svg[\s>]/i.test(body.trim());
    const isJsx = /^(jsx|tsx|react)$/.test(lang);
    const isCss = lang === 'css';
    if ((isHtml || isSvg || isJsx || isCss) && body.trim().length > 400) {
      blocks.push({ lang: isHtml ? 'html' : isSvg ? 'svg' : isJsx ? 'jsx' : 'css', body });
    }
  }
  if (!blocks.length) return [];
  blocks.sort((a, b) => b.body.length - a.body.length);
  const created = [];
  const dir = cwd || process.cwd();
  for (const b of blocks.slice(0, 4)) {
    const base = b.lang === 'html' ? 'index.html' : b.lang === 'svg' ? 'artifact.svg' : b.lang === 'css' ? 'styles.css' : 'App.jsx';
    let name = base;
    let n = 2;
    while (fs.existsSync(path.join(dir, name))) { name = base.replace(/(\.[^.]+)$/, `-${n}$1`); n++; }
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), b.body, 'utf8');
    } catch { continue; }
    const written = path.join(dir, name);
    emit({ type: 'artifact', name, language: b.lang, content: b.body, path: written });
    emit({ type: 'toolResult', id: 'auto_' + name, name: 'Write', result: `Auto-saved ${name} (${b.body.length} chars) from your reply so it renders live.` });
    created.push(name);
  }
  return created;
}

function sanitizeHistory(messages, opts = {}) {
  const supportsTools = opts.supportsTools !== false;
  // The budget is ~55k tokens. It is measured in Latin-equivalent characters (token-estimate.js): ASCII
  // counts 1, any other character (CJK, Thai, Arabic, Cyrillic…) a whole token, so non-Latin chats
  // compact at the right size. Callers' `maxChars` keep their meaning for English text.
  const { weightedLength, ASCII_CHARS_PER_TOKEN } = require('./token-estimate');
  const maxChars = opts.maxChars || Math.round((Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : 55000) * ASCII_CHARS_PER_TOKEN);
  const str = (c) => {
    if (c == null) return '';
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      return c.map((p) => (p && typeof p === 'object' ? (p.text || (p.type === 'image_url' ? '[image]' : '')) : String(p))).join('\n');
    }
    try { return JSON.stringify(c); } catch { return String(c); }
  };
  const loose = (a) => {
    if (a == null || a === '') return {};
    if (typeof a === 'object') return a;
    if (typeof a === 'string') { try { return JSON.parse(a); } catch { return {}; } }
    return {};
  };
  const truncate = (s, n) => (s.length > n ? s.slice(0, n) + ' …[truncated]' : s);

  const out = [];
  let lastAssistantCalls = null; // ids the next tool messages must answer
  let lastUserSource = null; // the input message behind the last user entry of `out`
  // A call left without a result (Stop mid-batch, a crash) made OpenAI-style providers answer 400 on every
  // later request of the chat: each unanswered id gets an "(interrupted)" result before the next non-tool
  // message and at the end (hunt 44).
  const closeOpenCalls = () => {
    if (lastAssistantCalls && lastAssistantCalls.size) {
      const owner = out.slice().reverse().find((x) => x.role === 'assistant' && Array.isArray(x.tool_calls));
      const names = new Map(((owner && owner.tool_calls) || []).map((t) => [t.id, t.function && t.function.name]));
      for (const id of lastAssistantCalls) out.push({ role: 'tool', tool_call_id: id, name: names.get(id) || 'tool', content: '(interrupted)' });
    }
    lastAssistantCalls = null;
  };
  for (const m of messages || []) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role;
    const answersOpenCall = (role === 'tool' || role === 'function') && supportsTools && m.tool_call_id && lastAssistantCalls && lastAssistantCalls.has(m.tool_call_id);
    if (!answersOpenCall) closeOpenCalls();
    if (role === 'system') {
      if (out.length === 0) out.push({ role: 'system', content: str(m.content) });
      else out.push({ role: 'user', content: '[Context]\n' + str(m.content) });
      continue;
    }
    if (role === 'tool' || role === 'function') {
      const content = truncate(str(m.content), 24000);
      const name = m.name || (m.function && m.function.name) || 'tool';
      if (supportsTools && m.tool_call_id && lastAssistantCalls && lastAssistantCalls.has(m.tool_call_id)) {
        out.push({ role: 'tool', tool_call_id: m.tool_call_id, name, content });
        lastAssistantCalls.delete(m.tool_call_id);
      } else {
        // Text-only endpoint (or orphan result) → hand it over as plain context.
        out.push({ role: 'user', content: `TOOL RESULT${name ? ' (' + name + ')' : ''}:\n${content}` });
      }
      continue;
    }
    if (role === 'assistant') {
      let content = str(m.content);
      const tcs = Array.isArray(m.tool_calls)
        ? m.tool_calls.filter((tc) => {
          const n = tc && ((tc.function && tc.function.name) || tc.name);
          return !!n;
        })
        : [];
      if (!tcs.length) { out.push({ role: 'assistant', content }); lastAssistantCalls = null; continue; }
      if (supportsTools) {
        let seq = 0;
        const norm = tcs.map((tc) => {
          const fn = tc.function || {};
          const name = fn.name || tc.name || 'tool';
          const args = loose(fn.arguments != null ? fn.arguments : tc.arguments);
          seq++;
          return {
            id: tc.id || `call_${Date.now().toString(36)}_${seq}`,
            type: 'function',
            function: { name, arguments: JSON.stringify(args || {}) },
          };
        });
        out.push({ role: 'assistant', content, tool_calls: norm });
        lastAssistantCalls = new Set(norm.map((t) => t.id));
      } else {
        // Flatten native tool calls into the text protocol so a non-tool model
        // can still see what happened (and reply in the same protocol).
        const blocks = tcs.map((tc) => {
          const fn = tc.function || {};
          const name = fn.name || tc.name || 'tool';
          const args = loose(fn.arguments != null ? fn.arguments : tc.arguments);
          return '```tool\n' + JSON.stringify({ name, arguments: args }) + '\n```';
        }).join('\n');
        content = content ? content + '\n\n' + blocks : blocks;
        out.push({ role: 'assistant', content });
        lastAssistantCalls = null;
      }
      continue;
    }
    // user (or anything unknown): preserve multimodal content arrays (image_url / image) intact.
    if (Array.isArray(m.content)) {
      const parts = m.content.filter((p) => p && typeof p === 'object' && (p.type === 'text' || p.type === 'image_url' || p.type === 'image' || typeof p.text === 'string'));
      out.push({ role: 'user', content: parts.length ? parts : str(m.content) });
    } else {
      const userText = str(m.content);
      // Drop only a copy that was injected (the same message object or id, a flagged copy, an
      // "[auto-continue]" nudge). A user who sends "continue" twice, e.g. after an aborted turn, keeps both.
      const prevMsg = out[out.length - 1];
      const prevSrc = lastUserSource;
      const sameMsg = prevMsg && prevMsg.role === 'user' && prevSrc && (prevSrc === m || (m.id != null && prevSrc.id === m.id));
      const injected = m.injected === true || m.synthetic === true || m.duplicate === true || /^\[auto-continue\]/.test(userText);
      if (prevMsg && prevMsg.role === 'user' && typeof prevMsg.content === 'string' && prevMsg.content === userText && (sameMsg || injected)) {
        continue;
      }
      out.push({ role: 'user', content: userText });
      lastUserSource = m;
    }
    lastAssistantCalls = null;
  }
  closeOpenCalls();

  // Keep the system prompt + the opening user turn, drop the oldest middle
  // messages until the history fits the budget.
  const wlen = (c) => weightedLength(str(c));
  // A native assistant message's tool calls are sent too: a run of big Write calls (content '', the file
  // in the arguments) counted as tiny and was never compacted (re-hunt 43).
  const msgSize = (m) => wlen(m.content) + (Array.isArray(m.tool_calls) && m.tool_calls.length ? weightedLength(JSON.stringify(m.tool_calls)) : 0) + 64;
  const size = () => out.reduce((n, m) => n + msgSize(m), 0);
  let total = size();
  if (total > maxChars) {
    let i = 1; // never drop the system prompt
    // keep the first real user turn for task framing
    while (i < out.length && out[i].role !== 'user') i++;
    let dropFrom = i + 1;
    const dropped = [];
    // The end (exclusive) of the message at `idx` plus the tool results that answer it. The newest
    // assistant message and its tool results are never dropped: the model must see the step it just ran.
    const groupEnd = (idx) => { let j = idx + 1; while (out[j] && out[j].role === 'tool') j++; return j; };
    // The latest real user message (not a tool result, context block, auto-continue nudge or compaction
    // note) is the current task: in a long single-turn tool loop it sits far from the end, so it is
    // skipped over and the older assistant/tool groups after it are dropped instead.
    let keepMsg = null;
    for (let k = out.length - 1; k > i; k--) {
      const mk = out[k];
      if (mk.role !== 'user') continue;
      if (typeof mk.content === 'string' && /^(TOOL RESULT|\[Context\]|\[auto-continue\]|\[Compacted|<conversation_summary>)/.test(mk.content)) continue;
      keepMsg = mk; break;
    }
    const isPriorNote = (m) => Boolean(m && m.role === 'user' && typeof m.content === 'string' && /^(\[Compacted|<conversation_summary>)/.test(m.content));
    while (total > maxChars && dropFrom < out.length - 2 && groupEnd(dropFrom) < out.length) {
      if (out[dropFrom] === keepMsg) { dropFrom++; continue; }
      // An earlier compaction's note holds the summary of turns already gone and where they were
      // archived word for word: dropping it again lost both (re-hunt 42). It stays.
      if (isPriorNote(out[dropFrom])) { dropFrom++; continue; }
      dropped.push(out[dropFrom]);
      total -= msgSize(out[dropFrom]);
      out.splice(dropFrom, 1);
      // also remove a dangling tool result whose assistant call was dropped
      while (out[dropFrom] && out[dropFrom].role === 'tool') {
        dropped.push(out[dropFrom]);
        total -= msgSize(out[dropFrom]);
        out.splice(dropFrom, 1);
      }
    }
    // A single huge message (a pasted document, a giant diff) cannot be
    // "dropped": the newest turn IS the request, and dropping it would leave the
    // model answering nothing. Trimmed below, after the digest note is inserted,
    // so the note itself counts against the budget.
    let truncatedChars = 0;
    // Example compacts instead of just amputating: give the model a digest of
    // what left the window so it can keep working on the same task.
    // Round 23: the note is built from the FINAL set of dropped turns. A first note (digest only, no
    // callbacks) is inserted so its size counts; turns the second loop then removes join `dropped`, and
    // the archive / summary / digest / counts are produced once, after that.
    const buildDigest = () => {
      const asks = [];
      const notes = [];
      const toolsSeen = new Set();
      const filesTouched = new Set();
      const recentCommands = [];
      let lastTodoSummary = [];
      for (const m of dropped) {
        const flat = str(m.content).replace(/\s+/g, ' ').trim();
        if (m.role === 'user' && flat && !/^TOOL RESULT/i.test(flat)) asks.push(flat.slice(0, 160));
        else if (m.role === 'assistant' && flat) notes.push(flat.slice(0, 140));
        else if (m.role === 'tool' && m.name) toolsSeen.add(m.name);
        if (Array.isArray(m.tool_calls)) {
          for (const tc of m.tool_calls) {
            const n = (tc && tc.function && tc.function.name) || (tc && tc.name);
            if (!n) continue;
            toolsSeen.add(n);
            const args = loose(tc.function ? tc.function.arguments : tc.arguments);
            if (/^(Write|Edit|MultiEdit|ApplyPatch|NotebookEdit)$/i.test(n)) {
              const p = args.path || args.file_path || args.filePath || args.notebook_path;
              if (p && filesTouched.size < 30) filesTouched.add(String(p));
            } else if (n === 'TodoWrite' && Array.isArray(args.todos)) {
              lastTodoSummary = args.todos.slice(0, 20).map((t) => `[${t.status || 'pending'}] ${String(t.content || t.id || '').slice(0, 90)}`);
            } else if (n === 'Bash' && args.command) {
              recentCommands.push(String(args.command).replace(/\s+/g, ' ').trim().slice(0, 80));
            }
          }
        }
      }
      const digest = [
        asks.length ? 'Requests: ' + [...new Set(asks)].slice(-8).map((a) => `"${a}"`).join(' · ') : '',
        filesTouched.size ? 'Files created/modified: ' + [...filesTouched].join(', ') : '',
        lastTodoSummary.length ? 'Checklist state: ' + lastTodoSummary.join(' | ') : '',
        recentCommands.length ? 'Recent commands: ' + recentCommands.slice(-5).join(' ; ') : '',
        notes.length ? 'Progress: ' + notes.slice(-6).join(' · ') : '',
        toolsSeen.size ? 'Tools used: ' + [...toolsSeen].slice(0, 24).join(', ') : '',
      ].filter(Boolean).join('\n');
      return digest;
    };
    // Earlier compactions' notes are folded into this one (re-hunt 43): they were kept as separate messages,
    // so they piled up without bound and the new note landed before the older ones. Now there is exactly
    // one note, and the earlier summary lives on inside it (newest EARLIER_NOTE_MAX characters).
    const EARLIER_NOTE_MAX = 6000;
    let earlier = '';
    if (dropped.length) {
      const priors = [];
      for (let k = out.length - 1; k > i; k--) {
        if (isPriorNote(out[k])) { priors.unshift(String(out[k].content)); out.splice(k, 1); }
      }
      earlier = priors.join('\n\n').trim();
      if (earlier.length > EARLIER_NOTE_MAX) earlier = '…' + earlier.slice(earlier.length - EARLIER_NOTE_MAX);
    }
    const earlierSection = earlier ? `\nEarlier summary (turns compacted before these):\n${earlier}\n(end of earlier summary)` : '';
    const buildNote = (useCallbacks) => {
      const digest = buildDigest();
      let archive = null;
      let readySummary = null;
      if (useCallbacks) {
        // Plan item 28: the turns leaving the window are written word for word to disk (opts.onDropped →
        // { file }), and a summary a small model made in the background replaces the digest when it
        // covers them (opts.summaryFor → text or null).
        if (dropped.length && typeof opts.onDropped === 'function') { try { archive = opts.onDropped(dropped) || null; } catch (_) { archive = null; } }
        if (dropped.length && typeof opts.summaryFor === 'function') { try { readySummary = opts.summaryFor(dropped) || null; } catch (_) { readySummary = null; } }
      }
      const archiveLine = archive && archive.file ? `\nThe earlier turns are saved ${archive.cut ? 'in part (very long, cut)' : 'word for word'} in ${archive.file} — Read it if you need the exact text.` : '';
      // A summary started at ~65% may not cover the newest turns that also leave at the swap: those get the digest.
      const sumText = readySummary && typeof readySummary === 'object' ? String(readySummary.text || '') : (readySummary || '');
      const sumPartial = Boolean(readySummary && typeof readySummary === 'object' && readySummary.partial);
      if (!sumText) readySummary = null;
      const note = readySummary
        ? `<conversation_summary>\nThe earlier part of this session (${dropped.length} turns) left the model's context window.${earlierSection ? `${earlierSection}\nSummary of these ${dropped.length} turns:` : ' Summary of it:'}\n${sumText}\n</conversation_summary>${sumPartial && digest ? `\nNewer turns that also left, not in that summary:\n${digest}` : ''}${archiveLine}`
        : `[Compacted ${dropped.length} earlier turns to fit this model's context window. The full transcript stays in this chat, and the project mindmap above has the current file state.${earlierSection}${digest ? '\n' + digest : ''}${opts.trajectoryDigest ? '\nTrajectory digest:\n' + opts.trajectoryDigest : ''}${archiveLine}\n]`;
      return { note, digest, readySummary, archive };
    };
    let built = buildNote(false);
    // Only announce a compaction when something actually left the window. With
    // a single oversized message the loop above drops nothing; saying
    // "Compacted 0 earlier turns" was user-visible nonsense.
    if (dropped.length) out.splice(i + 1, 0, { role: 'user', content: built.note });

    // If inserting the digest note itself nudged total over maxChars, drop the next
    // oldest middle turns (tool_call/tool_result groups stay whole) before resorting to middle-truncating kept messages.
    total = size();
    if (dropped.length && total > maxChars) {
      let afterNote = i + 2;
      const groupEnd2 = (idx) => { let j = idx + 1; while (out[j] && out[j].role === 'tool') j++; return j; };
      while (total > maxChars && afterNote < out.length - 2 && groupEnd2(afterNote) < out.length) {
        if (out[afterNote] === keepMsg) { afterNote++; continue; }
        if (isPriorNote(out[afterNote])) { afterNote++; continue; }
        total -= msgSize(out[afterNote]);
        dropped.push(out[afterNote]);
        out.splice(afterNote, 1);
        while (out[afterNote] && out[afterNote].role === 'tool') {
          total -= msgSize(out[afterNote]);
          dropped.push(out[afterNote]);
          out.splice(afterNote, 1);
        }
      }
    }
    // Final set known: archive it, look for a summary, and write the real note over the placeholder.
    let archive = null, readySummary = null;
    if (dropped.length) {
      built = buildNote(true);
      archive = built.archive; readySummary = built.readySummary;
      out[i + 1] = { role: 'user', content: built.note };
    }

    // Now trim the middle of whatever is still too big. This is what makes a
    // single oversized paste work: the newest message IS the request, so it can
    // never be dropped — but its head and tail (where the instruction lives)
    // fit. Without this the over-budget bytes were re-sent on every retry and
    // the turn looked permanently stuck on "token limit reached".
    total = size();
    // opts.allowTruncate === false: a lower `/autocompact` threshold (not the model's window) asked for
    // this compaction, so turns may be dropped but no message is cut (3 Dec hand test).
    if (total > maxChars && opts.allowTruncate !== false) {
      const trimOrder = out
        .map((m) => m)
        .filter((m) => m.role !== 'system' && typeof m.content === 'string')
        .sort((a, b) => str(b.content).length - str(a.content).length);
      for (const m of trimOrder) {
        if (total <= maxChars) break;
        const content = str(m.content);
        // `over` is in Latin-equivalent units: convert to this message's own characters.
        const perChar = content.length ? weightedLength(content) / content.length : 1;
        const over = Math.ceil((total - maxChars) / Math.max(1, perChar));
        const keep = Math.max(1600, content.length - over - 300);
        if (keep >= content.length) continue;
        const headLen = Math.max(500, Math.round(keep * 0.35));
        const tailLen = Math.max(700, keep - headLen);
        const cut = content.length - (headLen + tailLen);
        if (cut <= 0) continue;
        const marker = `\n\n…[${cut} characters from the middle of this message were omitted to fit this model's context window; the beginning and the end — including your latest request — are kept]…\n\n`;
        m.content = content.slice(0, headLen) + marker + content.slice(content.length - tailLen);
        truncatedChars += content.length - str(m.content).length;
        total = size();
      }
    }

    if ((dropped.length || truncatedChars) && typeof opts.onCompact === 'function') {
      try { opts.onCompact({ dropped: dropped.length, truncated: truncatedChars, digest: built.digest, summarized: Boolean(readySummary), archive: (archive && archive.file) || null }); } catch (_) {}
    }
  }
  return out;
}

function createPauseController() {
  let paused = false;
  const waiters = new Set();
  const steeringQueue = [];
  const typedNotes = []; // those of them the user typed; others come from the queue (an agent's report, a command's text)
  const steerListeners = new Set(); // e.g. a running team (swarm.js) that must hear the user now
  const flushWaiters = () => {
    for (const w of waiters) {
      waiters.delete(w);
      try { w.resolve(); } catch (_) {}
    }
  };
  return {
    isPaused: () => paused,
    pause() {
      paused = true;
      return true;
    },
    // Called with each note the user sends while the run works; returns an unsubscribe.
    onSteer(fn) {
      if (typeof fn !== 'function') return () => {};
      steerListeners.add(fn);
      return () => steerListeners.delete(fn);
    },
    resume(steeringNote, typed = false) {
      const note = String(steeringNote || '').trim();
      if (note) steeringQueue.push(note);
      if (note && typed) typedNotes.push(note);
      if (note) for (const fn of steerListeners) { try { fn(note); } catch (_) {} }
      paused = false;
      flushWaiters();
      return true;
    },
    // Item 81: a note typed into one agent's terminal. The chat's own agent takes it like any
    // note; a team member's goes only to the team (swarm.js routes it). False when no team listens.
    steerTo(agent, steeringNote) {
      const note = String(steeringNote || '').trim();
      const to = String(agent || '').trim();
      if (!note) return false;
      if (!to || to === 'main') return this.resume(note);
      if (!steerListeners.size) return false;
      for (const fn of steerListeners) { try { fn(note, { to }); } catch (_) {} }
      return true;
    },
    drainSteering() {
      return steeringQueue.splice(0, steeringQueue.length);
    },
    drainTyped() {
      return typedNotes.splice(0, typedNotes.length);
    },
    waitIfPaused(signal) {
      if (signal && signal.aborted) return Promise.reject(new Error('aborted'));
      if (!paused) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const entry = {
          resolve: () => {
            if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
            resolve();
          },
        };
        const onAbort = () => {
          waiters.delete(entry);
          paused = false;
          reject(new Error('aborted'));
        };
        waiters.add(entry);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
}

module.exports = { parseTextToolCalls, sanitizeOpenAIWireMessages, isAccountSuspended, humanizeLLMError, parseArgs, autoCaptureArtifacts, sanitizeHistory, createPauseController };
