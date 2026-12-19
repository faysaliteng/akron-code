'use strict';
// Fill-in-the-middle (FIM) tab-completion pipeline.
//
//   window -> cache -> debounce -> pick provider -> native FIM request -> post-process
//
// * Native FIM wire formats where the provider has one:
//     DeepSeek   POST {root}/beta/completions      { prompt, suffix }
//     Mistral    POST {root}/v1/fim/completions    { prompt, suffix }   (Codestral)
//     Ollama     POST {root}/api/generate          { prompt, suffix }   (qwen2.5-coder, ...)
//   Raw prompt + verified FIM token template (FIM_TEMPLATES) where the server does no FIM itself:
//     OpenAI-compatible legacy  POST {base}/completions   (vLLM / LM Studio / llama.cpp hosting a code model)
//     Ollama raw                POST {root}/api/generate  { raw: true }  when the model's template has no .Suffix
//   Allowlisted instruction models (CHAT_FIM_ALLOWLIST) get an OpenAI-compatible chat instruction
//   prompt; any other model gets no FIM request at all.
//   completeOnce() is the one function that sends a FIM request; llm.complete() delegates to it.
// * Provider pick: a running local Ollama with a FIM-capable code model first,
//   then a native-FIM cloud row, then the orchestrator's `fast` tier, then the
//   main provider.
// * sha1(prefix + suffix + lang) LRU cache, "typing through" a cached completion,
//   ~150 ms debounce, and abort of the in-flight request when a newer keystroke
//   on the same channel arrives.
// * Re-rank/filter: one logical completion, suffix-overlap trimming, and drop a
//   completion that unbalances brackets/quotes or duplicates the following lines.
// * Output tokens are charged to a FIM pool from budget.js; a hard ceiling on
//   the global agent budget keeps paid providers out (local Ollama still works).

const crypto = require('crypto');
const path = require('path');
const budget = require('../budget');
const { isSensitivePath } = require('./secret-paths');

const DEFAULTS = {
  prefixChars: 3000,
  suffixChars: 1200,
  debounceMs: 150,
  maxTokensLine: 48,
  maxTokensBlock: 160,
  maxLines: 8,
  cacheSize: 256,
  ollamaURL: 'http://127.0.0.1:11434',
  probeTtlMs: 30000,
  probeTimeoutMs: 300,
  requestTimeoutMs: 6000,
};

// Ollama code models whose template understands `suffix` (FIM).
const OLLAMA_FIM_MODELS = [
  /qwen2\.5-coder/i, /qwen3-coder/i, /deepseek-coder/i, /codestral/i, /starcoder/i,
  /codegemma/i, /codellama.*code/i, /granite.*code/i, /stable-code/i, /codeqwen/i, /yi-coder/i,
];

// ---------------------------------------------------------------------------
// FIM token templates: model -> { pre, suf, mid, stop, order }
//
// Used for servers that take a raw prompt and do not apply FIM themselves:
// OpenAI-compatible legacy /completions (vLLM, LM Studio, llama.cpp server
// hosting a code model) and Ollama /api/generate with `raw: true` when the
// model's Ollama template has no `.Suffix`.
//
// Every entry is copied from the model's published tokenizer / model card and
// carries the exact URL(s) it was checked against. Do not add an entry from
// memory: a wrong token string makes the model write garbage, silently.
// order 'psm' = pre + prefix + suf + suffix + mid; 'spm' = suf + suffix + pre + prefix + mid.
// BOS is not part of the template: the server's tokenizer adds it (add_bos_token).
// ---------------------------------------------------------------------------
// FIM_TEMPLATES:BEGIN
const FIM_TEMPLATES = [
  {
    id: 'qwen2.5-coder',
    // Verified 2026-11-29:
    //   tokens + eos: https://huggingface.co/Qwen/Qwen2.5-Coder-7B/blob/main/tokenizer_config.json
    //     (151659 <|fim_prefix|>, 151660 <|fim_middle|>, 151661 <|fim_suffix|>, 151664 <|file_sep|>, eos <|endoftext|>)
    //   prompt order: https://github.com/QwenLM/Qwen2.5-Coder/blob/main/examples/Qwen2.5-Coder-fim.py
    // Base models only (the model card recommends base models for FIM).
    match: /^(?!.*instruct).*qwen2\.5-coder/i,
    pre: '<|fim_prefix|>', suf: '<|fim_suffix|>', mid: '<|fim_middle|>', order: 'psm',
    stop: ['<|endoftext|>', '<|file_sep|>'],
  },
  {
    id: 'starcoder2',
    // Verified 2026-11-29:
    //   tokens + eos: https://huggingface.co/bigcode/starcoder2-7b/blob/main/tokenizer_config.json
    //     (1 <fim_prefix>, 2 <fim_middle>, 3 <fim_suffix>, 6 <file_sep>, eos <|endoftext|>)
    //   prompt order (same tokens, BigCode model card): https://huggingface.co/bigcode/starcoder/blob/main/README.md
    match: /^(?!.*instruct).*starcoder2/i,
    pre: '<fim_prefix>', suf: '<fim_suffix>', mid: '<fim_middle>', order: 'psm',
    stop: ['<|endoftext|>', '<file_sep>'],
  },
  {
    id: 'deepseek-coder-v1-base',
    // Verified 2026-11-29:
    //   prompt + tokens: https://huggingface.co/deepseek-ai/deepseek-coder-6.7b-base/blob/main/README.md ("Code Insertion")
    //   token strings: https://huggingface.co/deepseek-ai/deepseek-coder-6.7b-base/blob/main/tokenizer.json
    //     (32015 <｜fim▁hole｜>, 32016 <｜fim▁begin｜>, 32017 <｜fim▁end｜>, 32021 <|EOT|>)
    //   eos: https://huggingface.co/deepseek-ai/deepseek-coder-6.7b-base/blob/main/tokenizer_config.json (<｜end▁of▁sentence｜>)
    // Fullwidth bar U+FF5C and U+2581 are written as escapes so they cannot be mistyped.
    match: /^(?!.*v2).*deepseek-coder.*base/i,
    pre: '<｜fim▁begin｜>', suf: '<｜fim▁hole｜>', mid: '<｜fim▁end｜>', order: 'psm',
    stop: ['<｜end▁of▁sentence｜>', '<|EOT|>'],
  },
  {
    id: 'codellama-infill',
    // Verified 2026-11-29:
    //   infilling supported on 7B/13B base + Instruct only ("[x] Infilling."), not Python / 34B / 70B:
    //     https://huggingface.co/codellama/CodeLlama-7b-hf/blob/main/README.md
    //     https://huggingface.co/codellama/CodeLlama-13b-hf/blob/main/README.md
    //     https://huggingface.co/codellama/CodeLlama-34b-hf/blob/main/README.md ("[ ] Infilling.")
    //   token pieces: https://huggingface.co/codellama/CodeLlama-7b-hf/blob/main/tokenizer.json
    //     (32007 ▁<PRE>, 32008 ▁<SUF>, 32009 ▁<MID>, 32010 ▁<EOT>)
    //   prompt format "<PRE> {pre} <SUF>{suf} <MID>": https://github.com/meta-llama/codellama/blob/main/llama/generation.py (infilling_prompt_tokens)
    match: /^(?!.*(python|34b|70b)).*code-?llama.*\b(7|13)b/i,
    pre: '<PRE> ', suf: ' <SUF>', mid: ' <MID>', order: 'psm',
    stop: ['<EOT>'],
  },
  {
    id: 'codestral-22b',
    // Verified 2026-11-29:
    //   tokens + eos: https://huggingface.co/mistralai/Codestral-22B-v0.1/blob/main/tokenizer_config.json
    //     (11 [PREFIX], 13 [SUFFIX], eos </s>)
    //   FIM usage: https://huggingface.co/mistralai/Codestral-22B-v0.1/blob/main/README.md (FIMRequest / encode_fim)
    //   order (BOS, [SUFFIX], suffix, [PREFIX], prefix; no [MIDDLE]):
    //     https://github.com/mistralai/mistral-common/blob/main/src/mistral_common/tokens/tokenizers/instruct.py (encode_fim)
    // The hosted API uses the native /v1/fim/completions shape instead (see buildFimRequest 'mistral').
    match: /codestral.*22b/i,
    pre: '[PREFIX]', suf: '[SUFFIX]', mid: '', order: 'spm',
    stop: ['</s>'],
  },
];
// FIM_TEMPLATES:END
// Considered and left out:
// deepseek-coder-v2: token template unverified — disabled
// codegemma: token template unverified — disabled (Ollama's own template still serves it via `suffix`)
// qwen2.5-coder-instruct / starcoder2-instruct: token template unverified for FIM — disabled

function fimTemplateFor(model) {
  const m = String(model || '');
  if (!m) return null;
  return FIM_TEMPLATES.find((t) => t.match.test(m)) || null;
}

function applyFimTemplate(tpl, prefix, suffix) {
  const pre = String(prefix || '');
  const suf = String(suffix || '');
  if (tpl.order === 'spm') return `${tpl.suf}${suf}${tpl.pre}${pre}${tpl.mid || ''}`;
  return `${tpl.pre}${pre}${tpl.suf}${suf}${tpl.mid || ''}`;
}

function templateStops(tpl) {
  if (!tpl) return [];
  return [...new Set([...(tpl.stop || []), tpl.pre.trim(), tpl.suf.trim(), (tpl.mid || '').trim()].filter(Boolean))];
}

// Instruction-tuned chat models that follow the "fill <CURSOR/>" instruction
// prompt well enough. Anything else (base models, embedding models, reasoning
// models that spend the budget thinking) gets no chat FIM.
const CHAT_FIM_ALLOWLIST = [
  /^gpt-4o/i, /^gpt-4\.1/i, /^gpt-5/i,
  /^claude-/i,
  /^gemini-/i,
  /^deepseek-(chat|v3)/i,
  /^(mistral-(small|medium|large)|codestral|devstral)/i,
  /^qwen.*(instruct|coder-plus|coder-turbo|coder-flash)/i, /^qwen3-coder/i,
  /^(meta-)?llama-?3.*instruct/i, /^llama3(\.\d+)?(:|$)/i,
  /^grok-(3|4|code)/i,
  /^kimi-k2/i,
  /^glm-4/i,
];

function isChatFimModel(model) {
  const m = String(model || '').split('/').pop();
  return CHAT_FIM_ALLOWLIST.some((re) => re.test(m));
}

function sha1(s) {
  return crypto.createHash('sha1').update(String(s)).digest('hex');
}

// Hunt 58 (d11): a prefix regex with no end boundary counted http://localhost.evil.com and
// http://127.0.0.1.evil.com as loopback, so such a provider needed no key and still got the open file when the cloud
// budget ran out. The parsed host name must BE a loopback name.
function isLoopback(u) {
  let url;
  try { url = new URL(String(u || '')); } catch (_) { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const h = url.hostname.toLowerCase().replace(/\.$/, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function originOf(u) {
  const m = /^(https?:\/\/[^/]+)/i.exec(String(u || ''));
  return m ? m[1] : '';
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

// Keep the text nearest the cursor, aligned to a line boundary so the model
// never sees half a token at the window edge.
function windowAround(prefix, suffix, opts = {}) {
  const pc = opts.prefixChars || DEFAULTS.prefixChars;
  const sc = opts.suffixChars || DEFAULTS.suffixChars;
  let pre = String(prefix || '');
  let suf = String(suffix || '');
  if (pre.length > pc) {
    pre = pre.slice(-pc);
    const nl = pre.indexOf('\n');
    if (nl >= 0 && nl < pre.length - 1) pre = pre.slice(nl + 1);
  }
  if (suf.length > sc) {
    suf = suf.slice(0, sc);
    const nl = suf.lastIndexOf('\n');
    if (nl > 0) suf = suf.slice(0, nl);
  }
  return { prefix: pre, suffix: suf };
}

function restOfLine(suffix) {
  const s = String(suffix || '');
  const i = s.indexOf('\n');
  return i < 0 ? s : s.slice(0, i);
}

function currentLinePrefix(prefix) {
  const s = String(prefix || '');
  return s.slice(s.lastIndexOf('\n') + 1);
}

// Mid-line (code after the cursor) -> single-line completion; otherwise allow a block.
function completionMode(prefix, suffix) {
  return restOfLine(suffix).trim() ? 'line' : 'block';
}

function stopSequences(mode) {
  return mode === 'line' ? ['\n'] : ['\n\n\n', '\n\n'];
}

function cacheKey(prefix, suffix, language) {
  return sha1(`${prefix}\u0000${suffix}\u0000${language || ''}`);
}

// ---------------------------------------------------------------------------
// Provider detection & request building (pure)
// ---------------------------------------------------------------------------

function isOllamaFimModel(model) {
  return OLLAMA_FIM_MODELS.some((re) => re.test(String(model || '')));
}

function isOllamaRow(p) {
  return /:11434\b/.test(String(p.baseURL || '')) || p.kind === 'ollama' || p.provider === 'ollama';
}

/**
 * Wire format for a provider row:
 *   deepseek | mistral      native FIM endpoints (prompt + suffix)
 *   ollama                  /api/generate with `suffix` (model template does FIM)
 *   ollama-raw              /api/generate raw:true + verified token template (chosen at request time)
 *   completions             OpenAI-style legacy /completions + verified token template
 *   chat                    /chat/completions instruction prompt (allowlisted instruct models only)
 *   none                    no safe way to do FIM with this model
 */
function detectFimFormat(provider) {
  const p = provider || {};
  if (p.fimFormat) return p.fimFormat;
  const url = String(p.baseURL || '');
  const model = String(p.model || '');
  if (/deepseek\.com/i.test(url)) return 'deepseek';
  if (/mistral\.ai/i.test(url)) return 'mistral';
  if (isOllamaRow(p)) {
    if (isOllamaFimModel(model) || fimTemplateFor(model)) return 'ollama';
    return isChatFimModel(model) ? 'chat' : 'none';
  }
  if (/^codestral/i.test(model) && !fimTemplateFor(model)) return 'mistral';
  if (fimTemplateFor(model)) return 'completions';
  return isChatFimModel(model) ? 'chat' : 'none';
}

const NATIVE_FORMATS = new Set(['deepseek', 'mistral', 'ollama', 'ollama-raw', 'completions']);

const CHAT_SYSTEM =
  'You are a code completion engine. Fill in the code at <CURSOR/>. Output ONLY the text that goes at the cursor: ' +
  'no markdown fences, no explanation, and do not repeat code that is already before or after the cursor. ' +
  'Finish one logical unit (the current statement, or a short block) and stop.';

function buildFimRequest({ provider, format, prefix, suffix, language = '', filePath = '', maxTokens = 64, stop = [], temperature = 0 }) {
  const p = provider || {};
  const fmt = format || detectFimFormat(p);
  const temp = Number.isFinite(Number(temperature)) ? Number(temperature) : 0;
  const headers = { 'Content-Type': 'application/json' };
  if (p.apiKey && fmt !== 'ollama' && fmt !== 'ollama-raw') headers.Authorization = `Bearer ${p.apiKey}`;
  const root = originOf(p.baseURL);

  if (fmt === 'none') {
    throw new Error(`FIM is not available for model "${p.model || '?'}": no native FIM endpoint, no verified token template, and not an allowlisted instruction model`);
  }
  if (fmt === 'deepseek') {
    const model = /^deepseek-(chat|coder)/i.test(p.model || '') ? p.model : 'deepseek-chat';
    return {
      format: fmt,
      url: `${root || 'https://api.deepseek.com'}/beta/completions`,
      headers,
      body: { model, prompt: prefix, suffix, max_tokens: maxTokens, temperature: temp, stop, stream: false },
    };
  }
  if (fmt === 'mistral') {
    const model = /codestral/i.test(p.model || '') ? p.model : 'codestral-latest';
    return {
      format: fmt,
      url: `${root || 'https://api.mistral.ai'}/v1/fim/completions`,
      headers,
      body: { model, prompt: prefix, suffix, max_tokens: maxTokens, temperature: temp, stop, stream: false },
    };
  }
  if (fmt === 'ollama') {
    return {
      format: fmt,
      url: `${root || DEFAULTS.ollamaURL}/api/generate`,
      headers,
      body: {
        model: p.model,
        prompt: prefix,
        suffix,
        stream: false,
        keep_alive: '15m',
        options: { num_predict: maxTokens, temperature: temp, stop },
      },
    };
  }
  if (fmt === 'ollama-raw' || fmt === 'completions') {
    const tpl = fimTemplateFor(p.model);
    if (!tpl) throw new Error(`No verified FIM token template for model "${p.model || '?'}"`);
    const prompt = applyFimTemplate(tpl, prefix, suffix);
    const allStop = [...new Set([...(stop || []), ...templateStops(tpl)])];
    if (fmt === 'ollama-raw') {
      return {
        format: fmt,
        template: tpl.id,
        url: `${root || DEFAULTS.ollamaURL}/api/generate`,
        headers,
        body: {
          model: p.model,
          prompt,
          raw: true,
          stream: false,
          keep_alive: '15m',
          options: { num_predict: maxTokens, temperature: temp, stop: allStop },
        },
      };
    }
    const base = String(p.baseURL || '').replace(/\/+$/, '').replace(/\/(chat\/)?completions$/, '');
    return {
      format: fmt,
      template: tpl.id,
      url: `${base}/completions`,
      headers,
      body: { model: p.model, prompt, max_tokens: maxTokens, temperature: temp, stop: allStop, stream: false },
    };
  }
  // chat: OpenAI-compatible instruction prompt
  const base = String(p.baseURL || '').replace(/\/+$/, '');
  const url = require('../local-router-url').routeLocal(/\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`);
  const file = filePath ? path.basename(filePath) : 'file';
  return {
    format: 'chat',
    url,
    headers,
    body: {
      model: p.model,
      messages: [
        { role: 'system', content: CHAT_SYSTEM },
        { role: 'user', content: `File: ${file} (${language || 'text'})\n\n${prefix}<CURSOR/>${suffix}` },
      ],
      max_tokens: maxTokens,
      temperature: temp,
      stop: (stop || []).filter((s) => s !== '\n'), // chat models may lead with a fence line; trim afterwards instead
      stream: false,
    },
  };
}

function parseFimResponse(format, json, model) {
  const j = json || {};
  let text = '';
  let tokens = 0;
  let finishReason = '';
  if (format === 'ollama' || format === 'ollama-raw') {
    text = typeof j.response === 'string' ? j.response : '';
    tokens = Number(j.eval_count) || 0;
    finishReason = j.done_reason || (j.done ? 'stop' : '');
  } else {
    const c = Array.isArray(j.choices) ? j.choices[0] : null;
    if (c) {
      text = typeof c.text === 'string' ? c.text : ((c.message && typeof c.message.content === 'string') ? c.message.content : '');
      finishReason = c.finish_reason || '';
    }
    tokens = Number(j.usage && j.usage.completion_tokens) || 0;
  }
  if (format === 'chat') {
    text = text.replace(/^\s*```[a-zA-Z0-9_+-]*\r?\n/, '').replace(/\r?\n?```\s*$/, '');
    text = text.replace(/<CURSOR\/?>/g, '');
  }
  if (format === 'ollama-raw' || format === 'completions') {
    // Servers that do not treat special tokens as stop strings can echo them: cut there.
    const tpl = fimTemplateFor(model);
    for (const t of templateStops(tpl)) {
      const i = text.indexOf(t);
      if (i >= 0) { text = text.slice(0, i); finishReason = finishReason || 'stop'; }
    }
  }
  if (!tokens) tokens = Math.ceil(text.length / 4);
  return { text, tokens, finishReason };
}

// Does this Ollama model's template handle `suffix`? null = unknown (probe failed).
const suffixProbeCache = new Map();
async function ollamaTemplateHasSuffix(baseURL, model, { fetchImpl = globalThis.fetch, signal, ttlMs = 10 * 60 * 1000 } = {}) {
  const root = originOf(baseURL) || DEFAULTS.ollamaURL;
  const key = `${root}|${model}`;
  const hit = suffixProbeCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  let value = null;
  try {
    const timeout = AbortSignal.timeout(1500);
    const sig = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : timeout;
    const r = await fetchImpl(`${root}/api/show`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }), signal: sig,
    });
    if (r && r.ok) {
      const j = await r.json();
      // No template at all (e.g. deepseek-coder:6.7b-base on the Ollama library) means plain
      // {{ .Prompt }}: Ollama rejects or ignores `suffix`, so raw + our template is needed.
      if (j && typeof j === 'object') value = typeof j.template === 'string' ? /\.Suffix\b/.test(j.template) : false;
    }
  } catch (_) {
    if (signal && signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  }
  suffixProbeCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * One FIM request, no cache/debounce: the single place that talks to a provider.
 * Shared by the ghost-text pipeline and llm.complete().
 *   { provider, prefix, suffix, model?, stop?, maxTokens?, temperature?, signal?, format?, fetchImpl?, timeoutMs? }
 *   -> { text, model, finishReason, raw, tokens, format, template? }
 */
async function completeOnce(opts = {}) {
  // Organisation policy: ghost text sends the open file, so it is held to the same provider rules as a chat turn.
  require('../org-policy').assertProviderAllowed(opts.provider);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');
  const prov = { ...(opts.provider || {}) };
  if (opts.model) prov.model = opts.model;
  if (!prov.model) throw new Error('FIM needs a model');
  let fmt = opts.format || prov.fimFormat || detectFimFormat(prov);
  if (fmt === 'ollama' && fimTemplateFor(prov.model) && prov.ollamaRaw !== false) {
    // We know the model's tokens, but its Ollama template may ignore `suffix`
    // (then Ollama would silently do plain left-to-right completion).
    const has = prov.ollamaRaw === true ? false : await ollamaTemplateHasSuffix(prov.baseURL, prov.model, { fetchImpl, signal: opts.signal });
    if (has === false) fmt = 'ollama-raw';
  }
  const req = buildFimRequest({
    provider: prov,
    format: fmt,
    prefix: String(opts.prefix || ''),
    suffix: String(opts.suffix || ''),
    language: opts.language,
    filePath: opts.filePath,
    maxTokens: Number(opts.maxTokens) > 0 ? Number(opts.maxTokens) : 64,
    stop: Array.isArray(opts.stop) ? opts.stop : (opts.stop ? [String(opts.stop)] : []),
    temperature: opts.temperature,
  });
  const timeout = AbortSignal.timeout(Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : DEFAULTS.requestTimeoutMs);
  const sig = opts.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([opts.signal, timeout]) : (opts.signal || timeout);
  const r = await fetchImpl(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body), signal: sig });
  if (!r || !r.ok) {
    const body = r && typeof r.text === 'function' ? await r.text().catch(() => '') : '';
    throw new Error(`FIM ${req.format} HTTP ${r ? r.status : '?'} ${body.slice(0, 160)}`);
  }
  const j = await r.json();
  const parsed = parseFimResponse(req.format, j, prov.model);
  // Item 72: every ghost-text request is metered in the side-call ledger (numbers only).
  try {
    const u = (j && j.usage) || (j && (j.prompt_eval_count != null || j.eval_count != null) ? { prompt_tokens: j.prompt_eval_count || 0, completion_tokens: j.eval_count || 0 } : null);
    require('../helper-lane').ledger.record({ feature: 'fim-complete', model: (j && j.model) || req.body.model || prov.model, usage: u || { completion_tokens: parsed.tokens || 0 } });
  } catch (_) {}
  return {
    text: parsed.text,
    model: (j && j.model) || req.body.model || prov.model,
    finishReason: parsed.finishReason,
    raw: j,
    tokens: parsed.tokens,
    format: req.format,
    template: req.template,
  };
}

// ---------------------------------------------------------------------------
// Post-processing / filters
// ---------------------------------------------------------------------------

const OPEN = { '(': ')', '[': ']', '{': '}' };
const CLOSE = { ')': '(', ']': '[', '}': '{' };
const PROSE_LANGS = /^(markdown|plaintext|text|mdx|restructuredtext|latex|tex)$/i;
const HASH_COMMENT_LANGS = /^(python|ruby|shell|shellscript|bash|sh|yaml|toml|perl|r|makefile|dockerfile|coffeescript|powershell|elixir|julia|nim)$/i;

// Scan code and keep a bracket stack, ignoring strings and comments.
// A closer that does not match the stack top (or hits an empty stack) counts as
// a mismatch. Returns { stack, str, block, mismatches }.
function scanBrackets(text, language = '', init = null) {
  const st = init ? { stack: init.stack.slice(), str: init.str, block: init.block } : { stack: [], str: '', block: false };
  const hashComments = HASH_COMMENT_LANGS.test(language);
  const s = String(text || '');
  let mismatches = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const nx = s[i + 1];
    if (st.block) {
      if (ch === '*' && nx === '/') { st.block = false; i++; }
      continue;
    }
    if (st.str) {
      if (ch === '\\') { i++; continue; }
      if (ch === st.str) st.str = '';
      else if (ch === '\n' && st.str !== '`') st.str = ''; // unterminated single-line string
      continue;
    }
    if (ch === '/' && nx === '/' && !hashComments) { const e = s.indexOf('\n', i); if (e < 0) break; i = e; continue; }
    if (ch === '#' && hashComments) { const e = s.indexOf('\n', i); if (e < 0) break; i = e; continue; }
    if (ch === '/' && nx === '*') { st.block = true; i++; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { st.str = ch; continue; }
    if (OPEN[ch]) st.stack.push(ch);
    else if (CLOSE[ch]) {
      if (st.stack.length && st.stack[st.stack.length - 1] === CLOSE[ch]) st.stack.pop();
      else {
        mismatches++;
        if (st.stack.length) st.stack.pop();
      }
    }
  }
  return { stack: st.stack, str: st.str, block: st.block, mismatches };
}

function lineHasOpenQuote(line, language = '') {
  const r = scanBrackets(line, language);
  return Boolean(r.str && r.str !== '`');
}

function firstNonEmptyLines(text, n) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, n);
}

/**
 * Trim a raw model completion to one logical completion and filter bad ones.
 * Returns { text, dropped?: reason }.
 */
function postProcess(raw, { prefix = '', suffix = '', language = '', mode, maxLines = DEFAULTS.maxLines } = {}) {
  let text = String(raw || '').replace(/\r\n/g, '\n');
  const m = mode || completionMode(prefix, suffix);
  const rol = restOfLine(suffix);
  const linePre = currentLinePrefix(prefix);

  // Model echoed the current line's prefix: drop the echo.
  if (linePre.trim() && text.startsWith(linePre)) text = text.slice(linePre.length);

  if (m === 'line') {
    text = text.split('\n')[0];
  } else {
    // One logical completion: stop at the first blank line, cap the line count,
    // and stop when a line dedents below the cursor line's indentation (that is
    // code belonging to the outer scope the suffix already has).
    const lines = text.split('\n');
    const baseIndent = (/^\s*/.exec(linePre.trim() ? linePre : (lines[0] || '')) || [''])[0].length;
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      if (i > 0 && !ln.trim()) break;
      if (i > 0) {
        const ind = (/^\s*/.exec(ln) || [''])[0].length;
        if (ind < baseIndent && !/^\s*[)\]}]/.test(ln)) break;
      }
      out.push(ln);
      if (out.length >= maxLines) break;
    }
    text = out.join('\n');
  }
  text = text.replace(/\s+$/, '');
  if (!text.trim()) return { text: '', dropped: 'empty' };

  // Suffix overlap: completion ends with what is already after the cursor.
  if (rol) {
    const r = rol.trimEnd();
    for (let k = Math.min(r.length, text.length); k > 0; k--) {
      if (text.endsWith(r.slice(0, k))) { text = text.slice(0, text.length - k); break; }
    }
    text = text.replace(/\s+$/, '');
    if (!text.trim()) return { text: '', dropped: 'suffix-overlap' };
  }

  // Duplicates the following lines.
  const compLines = firstNonEmptyLines(text, 3);
  const sufLines = firstNonEmptyLines(m === 'line' ? suffix.slice(rol.length) : suffix, 3);
  if (compLines.length && sufLines.length) {
    const lastComp = compLines[compLines.length - 1];
    if (compLines.length >= 1 && sufLines[0] === lastComp && lastComp.length > 2 && !/^[)\]};,]+$/.test(lastComp)) {
      return { text: '', dropped: 'duplicates-suffix' };
    }
    if (compLines.join('\n') === sufLines.slice(0, compLines.length).join('\n')) {
      return { text: '', dropped: 'duplicates-suffix' };
    }
  }

  // Bracket balance, relative to the document without the completion: the
  // completion must not add mismatched closers to itself + the code after the
  // cursor (e.g. `a, b)` before an auto-closed `)`), and must close what it
  // opens (a block opener ending a multi-line completion is allowed).
  const before = scanBrackets(prefix.slice(-4000), language);
  if (!PROSE_LANGS.test(language) && !before.block && !before.str) {
    const sufHead = String(suffix || '').slice(0, 600);
    const orig = scanBrackets(sufHead, language, before);
    const mid = scanBrackets(text, language, before);
    const next = scanBrackets(sufHead, language, mid);
    if (mid.mismatches + next.mismatches > orig.mismatches) return { text: '', dropped: 'unbalanced-brackets' };
    const openedByCompletion = mid.stack.length - before.stack.length;
    if (openedByCompletion > 0) {
      const blockOpener = m === 'block' && openedByCompletion === 1 && /[{([:]\s*$/.test(text);
      const restCloses = scanBrackets(rol, language, mid).stack.length <= before.stack.length;
      if (!blockOpener && !restCloses) return { text: '', dropped: 'unbalanced-brackets' };
    }
    // Quotes: no line touched by the completion may be left with an open string
    // that was not already open there.
    const lines = text.split('\n');
    const origLineOpen = lineHasOpenQuote(linePre + rol, language);
    for (let i = 0; i < lines.length; i++) {
      let ln = lines[i];
      if (i === 0) ln = linePre + ln;
      if (i === lines.length - 1) ln += rol;
      const touchesCursorLine = i === 0 || i === lines.length - 1;
      if (lineHasOpenQuote(ln, language) && !(touchesCursorLine && origLineOpen)) {
        return { text: '', dropped: 'unbalanced-quotes' };
      }
    }
  }

  return { text };
}

// ---------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------

function hasCredential(p) {
  return Boolean(p && p.baseURL && (p.apiKey || p.accessToken || isLoopback(p.baseURL)));
}

function directFetchable(p) {
  return Boolean(p && p.baseURL && !p.transport && !p.cliMode && !p.oauth);
}

function isLanguageDisabled(fimConfig, language) {
  const list = fimConfig && Array.isArray(fimConfig.disabledLanguages) ? fimConfig.disabledLanguages : [];
  const l = String(language || '').toLowerCase();
  return Boolean(l) && list.some((x) => String(x || '').toLowerCase() === l);
}

// settings.fim, cleaned: { mode, model, localModel?, disabledLanguages }
function sanitizeFimConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const mode = ['auto', 'local', 'cloud'].includes(String(c.mode || 'auto').toLowerCase()) ? String(c.mode || 'auto').toLowerCase() : 'auto';
  const model = typeof c.model === 'string' ? c.model.trim().slice(0, 200) : '';
  const langs = Array.isArray(c.disabledLanguages) ? c.disabledLanguages : [];
  const out = {
    mode,
    model: model && model.toLowerCase() !== 'auto' ? model : '',
    disabledLanguages: [...new Set(langs.map((l) => String(l || '').trim().toLowerCase()).filter((l) => /^[a-z0-9_.+#-]{1,40}$/.test(l)))].slice(0, 100),
  };
  if (typeof c.localModel === 'string' && c.localModel.trim()) out.localModel = c.localModel.trim().slice(0, 200);
  return out;
}

function createFimPipeline(options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const pool = options.pool || budget.createPool();
  if (options.tokenBudget) pool.setTotal(options.tokenBudget);
  const cache = new Map();
  const channels = new Map(); // channel -> { ac, timer, resolve }
  let lastServed = null; // { prefix, suffix, language, text } for typing-through
  let probe = { at: 0, models: null };
  const stats = { requests: 0, cacheHits: 0, aborted: 0, superseded: 0, dropped: 0 };

  function cacheGet(k) {
    if (!cache.has(k)) return undefined;
    const v = cache.get(k);
    cache.delete(k);
    cache.set(k, v);
    return v;
  }
  function cacheSet(k, v) {
    if (cache.has(k)) cache.delete(k);
    cache.set(k, v);
    while (cache.size > cfg.cacheSize) cache.delete(cache.keys().next().value);
  }

  async function probeOllama() {
    const now = Date.now();
    if (probe.models && now - probe.at < cfg.probeTtlMs) return probe.models;
    if (!probe.models && probe.at && now - probe.at < cfg.probeTtlMs) return [];
    probe = { at: now, models: null };
    if (options.disableLocalProbe || typeof fetchImpl !== 'function') return [];
    try {
      const r = await fetchImpl(`${cfg.ollamaURL}/api/tags`, { signal: AbortSignal.timeout(cfg.probeTimeoutMs) });
      if (!r || !r.ok) return [];
      const j = await r.json();
      const names = (Array.isArray(j && j.models) ? j.models : []).map((m) => m && (m.name || m.model)).filter(Boolean);
      probe = { at: Date.now(), models: names };
      return names;
    } catch (_) {
      return [];
    }
  }

  // Ordered candidates: fastest first.
  // fimConfig: { mode: auto|local|cloud, model: ''|'auto'|'ollama:<name>'|'<provider model id>',
  //              localModel (legacy), disabledLanguages: [] }
  async function pickProviders({ provider, orchestrator, fimConfig = {} } = {}) {
    const out = [];
    const seen = new Set();
    const push = (p, why) => {
      if (!p || !p.model) return;
      const k = `${p.baseURL}|${p.model}`;
      if (seen.has(k)) return;
      const fimFormat = detectFimFormat(p);
      // A directly fetched row with no safe FIM shape is skipped, not sent a chat prompt it can't follow.
      if (fimFormat === 'none' && directFetchable(p)) return;
      seen.add(k);
      out.push({ ...p, fimFormat, why });
    };
    const mode = String(fimConfig.mode || 'auto').toLowerCase();
    const sel = String(fimConfig.model || '').trim();
    const selLocal = /^ollama:/i.test(sel) ? sel.slice(7) : '';
    const selCloud = sel && !selLocal && sel.toLowerCase() !== 'auto' ? sel : '';

    const rows = [];
    if (provider) rows.push(provider);
    if (orchestrator && Array.isArray(orchestrator.providers)) rows.push(...orchestrator.providers);

    if (selCloud && mode !== 'local') {
      const hit = rows.find((r) => r && r.model === selCloud && (hasCredential(r) || !directFetchable(r)));
      if (hit) push(hit, 'selected');
    }
    if (mode !== 'cloud') {
      const local = await probeOllama();
      const want = selLocal || fimConfig.localModel;
      const pick = (want && local.find((n) => n === want || n.split(':')[0] === want))
        || local.find((n) => isOllamaFimModel(n))
        || local.find((n) => fimTemplateFor(n));
      if (pick) push({ baseURL: `${cfg.ollamaURL}/`, model: pick, apiKey: '', kind: 'ollama' }, selLocal && pick.startsWith(selLocal.split(':')[0]) ? 'selected' : 'local-ollama');
    }
    if (mode === 'local') return out;

    // Native FIM cloud endpoints are the next fastest (no chat template overhead).
    for (const r of rows) {
      const f = detectFimFormat(r);
      if (NATIVE_FORMATS.has(f) && hasCredential(r) && directFetchable(r)) push(r, 'native-fim');
    }
    if (orchestrator && orchestrator.enabled !== false) {
      try {
        const router = require('../orch-router');
        for (const r of router.resolve(orchestrator, 'fast', provider) || []) {
          if (hasCredential(r)) push(r, 'fast-tier');
        }
      } catch (_) {}
    }
    if (provider && (hasCredential(provider) || !directFetchable(provider))) push(provider, 'main');
    return out;
  }

  async function requestOnce(prov, { prefix, suffix, language, filePath, maxTokens, stop, signal }) {
    if (!directFetchable(prov)) {
      if (typeof options.chatFallback === 'function') {
        return options.chatFallback({ provider: prov, prefix, suffix, language, filePath, maxTokens, signal });
      }
      const ai = require('./ai-inline');
      const r = await ai.runInlineComplete({ provider: prov, filePath, language, prefix, suffix, signal });
      return { text: (r && r.insertText) || '', tokens: Math.ceil(((r && r.insertText) || '').length / 4) };
    }
    stats.requests++;
    const r = await completeOnce({
      provider: prov, format: prov.fimFormat, prefix, suffix, language, filePath, maxTokens, stop,
      temperature: 0, signal, fetchImpl, timeoutMs: cfg.requestTimeoutMs,
    });
    return { text: r.text, tokens: r.tokens, format: r.format };
  }

  function supersede(channel) {
    const prev = channels.get(channel);
    if (!prev) return;
    channels.delete(channel);
    if (prev.timer) {
      clearTimeout(prev.timer);
      stats.superseded++;
      prev.resolve({ ok: true, insertText: '', superseded: true });
    }
    if (prev.ac && !prev.ac.signal.aborted) {
      stats.aborted++;
      try { prev.ac.abort(); } catch (_) {}
    }
  }

  function cancel(channel = 'default') {
    supersede(channel);
    return { ok: true };
  }

  /**
   * complete({ prefix, suffix, language, filePath, provider, orchestrator, channel, debounceMs, fimConfig })
   * -> { ok, insertText, cached, superseded, aborted, dropped, provider, format, latencyMs }
   */
  async function complete(req = {}) {
    const t0 = Date.now();
    const channel = String(req.channel || 'default');
    const language = String(req.language || 'plaintext');
    const filePath = String(req.filePath || '');
    // IPC rejects a missing path too; direct pipeline callers that omit it (tests) stay allowed.
    if (req.filePath !== undefined && !filePath.trim()) return { ok: true, insertText: '', blocked: 'no-file' };
    if (isSensitivePath(filePath)) return { ok: true, insertText: '', blocked: 'sensitive-file' };
    if (isLanguageDisabled(req.fimConfig, language)) return { ok: true, insertText: '', blocked: 'language-disabled' };
    const win = windowAround(req.prefix, req.suffix, cfg);
    if (!win.prefix.trim()) return { ok: true, insertText: '' };

    const key = cacheKey(win.prefix, win.suffix, language);
    const hit = cacheGet(key);
    if (hit !== undefined) {
      stats.cacheHits++;
      supersede(channel);
      lastServed = { ...win, language, text: hit };
      return { ok: true, insertText: hit, cached: true, latencyMs: Date.now() - t0 };
    }
    // Typing through the last suggestion: the user typed its first chars.
    if (lastServed && lastServed.language === language && lastServed.suffix === win.suffix
      && win.prefix.startsWith(lastServed.prefix) && win.prefix.length > lastServed.prefix.length) {
      const typed = win.prefix.slice(lastServed.prefix.length);
      if (!typed.includes('\n') && lastServed.text.startsWith(typed) && lastServed.text.length > typed.length) {
        const rest = lastServed.text.slice(typed.length);
        stats.cacheHits++;
        supersede(channel);
        cacheSet(key, rest);
        return { ok: true, insertText: rest, cached: true, typedThrough: true, latencyMs: Date.now() - t0 };
      }
    }

    supersede(channel);
    const ac = new AbortController();
    const slot = { ac, timer: null, resolve: null };
    channels.set(channel, slot);
    if (req.signal) {
      if (req.signal.aborted) ac.abort();
      else req.signal.addEventListener('abort', () => ac.abort(), { once: true });
    }

    const debounceMs = req.debounceMs != null ? Number(req.debounceMs) : cfg.debounceMs;
    if (debounceMs > 0) {
      const go = await new Promise((resolve) => {
        slot.resolve = resolve;
        slot.timer = setTimeout(() => { slot.timer = null; resolve(null); }, debounceMs);
      });
      if (go && go.superseded) return go;
    }
    if (ac.signal.aborted || channels.get(channel) !== slot) return { ok: true, insertText: '', aborted: true };

    const mode = completionMode(win.prefix, win.suffix);
    const cap = mode === 'line' ? cfg.maxTokensLine : cfg.maxTokensBlock;
    const remaining = pool.remaining();
    if (remaining <= 0) { channels.delete(channel); return { ok: true, insertText: '', dropped: 'budget' }; }
    const maxTokens = Math.max(8, Math.min(cap, Number.isFinite(remaining) ? remaining : cap));
    const stop = stopSequences(mode);

    let candidates = await pickProviders(req);
    if (budget.exhausted()) candidates = candidates.filter((p) => isLoopback(p.baseURL));
    let lastErr = null;
    for (const prov of candidates) {
      if (ac.signal.aborted) break;
      try {
        const { text: raw, tokens, format: usedFormat } = await requestOnce(prov, { ...win, language, filePath, maxTokens, stop, signal: ac.signal });
        pool.addOutput(tokens);
        if (ac.signal.aborted || channels.get(channel) !== slot) return { ok: true, insertText: '', aborted: true };
        channels.delete(channel);
        const pp = postProcess(raw, { ...win, language, mode });
        if (pp.dropped) stats.dropped++;
        // Cache the filtered result (including "nothing"), so a re-ask is free.
        cacheSet(key, pp.text);
        if (pp.text) lastServed = { ...win, language, text: pp.text };
        return {
          ok: true,
          insertText: pp.text,
          cached: false,
          dropped: pp.dropped,
          provider: prov.why,
          model: prov.model,
          format: usedFormat || prov.fimFormat,
          latencyMs: Date.now() - t0,
        };
      } catch (err) {
        if (ac.signal.aborted) return { ok: true, insertText: '', aborted: true };
        lastErr = err;
      }
    }
    if (channels.get(channel) === slot) channels.delete(channel);
    if (ac.signal.aborted) return { ok: true, insertText: '', aborted: true };
    return { ok: !lastErr, insertText: '', error: lastErr ? String(lastErr.message || lastErr) : (candidates.length ? '' : 'No FIM provider configured') };
  }

  return {
    complete,
    cancel,
    pickProviders,
    probeOllama,
    stats: () => ({ ...stats, cacheSize: cache.size, budget: pool.snapshot() }),
    setTokenBudget: (n) => pool.setTotal(n),
    clearCache: () => { cache.clear(); lastServed = null; },
    resetProbe: () => { probe = { at: 0, models: null }; },
  };
}

let shared = null;
function getSharedPipeline() {
  if (!shared) shared = createFimPipeline();
  return shared;
}

module.exports = {
  isLoopback,
  DEFAULTS,
  windowAround,
  completionMode,
  stopSequences,
  cacheKey,
  detectFimFormat,
  isOllamaFimModel,
  isChatFimModel,
  isLanguageDisabled,
  sanitizeFimConfig,
  FIM_TEMPLATES,
  CHAT_FIM_ALLOWLIST,
  fimTemplateFor,
  applyFimTemplate,
  templateStops,
  ollamaTemplateHasSuffix,
  completeOnce,
  buildFimRequest,
  parseFimResponse,
  scanBrackets,
  postProcess,
  createFimPipeline,
  getSharedPipeline,
};
