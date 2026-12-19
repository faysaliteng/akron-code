'use strict';
/**
 * One list of secret shapes for everything that leaves the app as text: the debug log
 * (debug-logger.js), diagnostics bundles (diagnostics.js) and Report a Problem (report-problem.js).
 *
 * Covered: Anthropic (sk-ant-…), OpenAI and other sk-/sk_ keys (sk-proj-, sk_live_…), Stripe-style
 * pk_/rk_, Google (AIza…), xAI (xai-…), GitHub (ghp_/gho_/ghs_/ghu_/ghr_, github_pat_), GitLab (glpat-),
 * Slack (xox?-), Hugging Face (hf_), Groq (gsk_), Replicate (r8_), npm (npm_), NVIDIA (nvapi-),
 * Perplexity (pplx-), AWS access key ids, Telegram bot tokens, JWTs, Bearer/Basic authorization values,
 * credentials in URLs, Authorization header values of any scheme, NAME=/NAME: values whose name ends in
 * key, token, secret or password (query strings, JSON, headers, environment variables such as GITHUB_TOKEN=,
 * --token flags), and PEM private keys.
 *
 * Patterns are built from pieces so this file never trips a secret scanner.
 */

const P = (s) => s; // marks a piece of a pattern

// A setting or variable name that holds a secret. Only a letter or digit may not come before it, so it can
// end a longer name joined by _ or - (GITHUB_TOKEN, x-api-key). A lookbehind, not a prefix group: a prefix
// group backtracks quadratically on long a_b_c_… chains (7.5 s on 100 KB).
const SECRET_NAME = '(?<![A-Za-z0-9])(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|key|'
  + '(?:access|auth|refresh|id|bot)[_-]?token|token|secret|client[_-]?secret|password|passwd)';

const PATTERNS = [
  // PEM private key blocks.
  [new RegExp('-----BEGIN [A-Z ]*PRIVATE ' + 'KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE ' + 'KEY-----|$)', 'g'), '[REDACTED_PRIVATE_KEY]'],
  // Authorization header values.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED_TOKEN]'],
  [/\bBasic\s+(?=[A-Za-z0-9+/=]*\d)[A-Za-z0-9+/]{12,}={0,2}/g, 'Basic [REDACTED_TOKEN]'],
  // JSON Web Tokens (header.payload.signature).
  [/\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[REDACTED_JWT]'],
  // Vendor key prefixes.
  [new RegExp('\\b(?:' + [
    P('sk') + '-ant-[A-Za-z0-9_-]{8,}',
    P('sk') + '[-_][A-Za-z0-9_-]{12,}',
    '(?:' + P('pk') + '|' + P('rk') + ')_(?:live|test)_[A-Za-z0-9]{8,}',
    P('AI') + 'za[0-9A-Za-z_-]{20,}',
    P('xa') + 'i-[A-Za-z0-9_-]{16,}',
    P('gh') + '[pousr]_[A-Za-z0-9]{16,}',
    P('github') + '_pat_[A-Za-z0-9_]{16,}',
    P('glp') + 'at-[A-Za-z0-9_-]{16,}',
    P('xo') + 'x[abposr]-[A-Za-z0-9-]{10,}',
    P('hf') + '_[A-Za-z0-9]{20,}',
    P('gs') + 'k_[A-Za-z0-9]{20,}',
    P('r8') + '_[A-Za-z0-9]{20,}',
    P('np') + 'm_[A-Za-z0-9]{20,}',
    P('nva') + 'pi-[A-Za-z0-9_-]{20,}',
    P('ppl') + 'x-[A-Za-z0-9]{20,}',
    '(?:' + P('AK') + 'IA|' + P('AS') + 'IA)[0-9A-Z]{16}',
  ].join('|') + ')', 'g'), '[REDACTED_KEY]'],
  // Telegram bot token: <bot id>:<35 chars>.
  [/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '[REDACTED_TOKEN]'],
  // user:password@ in URLs.
  [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi, (m, scheme) => `${scheme}[REDACTED]@`],
  // Authorization: <any scheme> <value> (Token …, Digest …, a bare key), not only Bearer/Basic.
  [/(\bauthorization["']?\s*[:=]\s*["']?(?:[A-Za-z]+\s+)?)(?!\[REDACTED)([^\s"',;]{8,})/gi, (m, head) => `${head}[REDACTED]`],
  // NAME=… / NAME: … / "name": "…" / --name … in query strings, assignments, headers, JSON, environment
  // variables and command-line flags. The name may be the end of a longer one joined by _ or - (GITHUB_TOKEN=,
  // DATABASE_PASSWORD=, OPENAI_API_KEY=, x-api-key:, X-Goog-Api-Key:) or camelCase (secretKey, privateKey),
  // and may start the text. (Before 1.8.0 testing only a name right after ? & ; space " ' { , counted.)
  [new RegExp('(' + SECRET_NAME + '(?:\\\\*["\'])?\\s*[=:]\\s*(?:\\\\*["\'])?)(?!\\[REDACTED)([^\\s"\'\\\\&,;}]{8,})', 'gi'), (m, head) => `${head}[REDACTED]`],
  [new RegExp('((?<![\\w-])--' + SECRET_NAME + '\\s+["\']?)(?!\\[REDACTED)([^\\s"\'&,;}]{8,})', 'gi'), (m, head) => `${head}[REDACTED]`],
  // Hunt 53: camelCase names (apiToken, sessionToken, SecretAccessKey, accessKey). The lookbehind above
  // rejects any letter before the name, so these slipped through. Case-SENSITIVE on purpose: a lowercase
  // letter right before a capitalised Token/Key/Secret/Password is a camelCase boundary; `monkey =`,
  // `tokenizer`, `keyboard` and `Object.keys` have no such boundary and are left alone.
  [new RegExp('((?<=[a-z])(?:Token|Key|Secret|Password|Passwd)(?:\\\\*["\'])?\\s*[=:]\\s*(?:\\\\*["\'])?)(?!\\[REDACTED)([^\\s"\'\\\\&,;}]{8,})', 'g'), (m, head) => `${head}[REDACTED]`],
  // Hunt 53: Cookie / Set-Cookie header values (whole value: every cookie there is a credential).
  [/(\b(?:set-)?cookie["']?\s*[:=]\s*["']?)(?!\[REDACTED)([^\r\n"']{8,})/gi, (m, head) => `${head}[REDACTED]`],
  // Hunt 53: session ids in query strings and cookie strings (session=, sid=, PHPSESSID=, connect.sid=).
  // No whitespace around `=` so an ordinary `session = create()` in code is not touched.
  [/((?<![A-Za-z0-9_-])(?:connect\.sid|session(?:[_-]?id)?|sessid|sid|phpsessid|jsessionid)=)(?!\[REDACTED)([^\s"'&,;]{8,})/gi, (m, head) => `${head}[REDACTED]`],
];

/** Replace every known secret shape in `input` (any value; returns a string). */
function scrubSecrets(input) {
  let out = String(input == null ? '' : input);
  for (const [re, rep] of PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, rep);
  }
  return out;
}

/** True when `input` holds anything scrubSecrets would replace. */
function hasSecret(input) {
  const s = String(input == null ? '' : input);
  return scrubSecrets(s) !== s;
}

module.exports = { scrubSecrets, hasSecret };
