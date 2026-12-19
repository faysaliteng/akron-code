'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_SKILLS_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'skills');

const KEY_TOKEN_RE = new RegExp(
  '(?<![A-Za-z0-9])(?:' +
    ['sk', 'ant'].join('-') + '|' +
    ['sk', 'proj'].join('-') + '|' +
    ['sk', 'live'].join('-') + '|' +
    ['sk', 'test'].join('-') + '|' +
    // Hunt 58: Stripe keys use underscores (sk_live_…, sk_test_…, rk_live_…); only the dashed forms matched.
    '(?:sk|rk)_(?:live|test)_' + '|' +
    ['gh', 'p_'].join('') + '|' +
    ['gh', 'o_'].join('') + '|' +
    ['gh', 'u_'].join('') + '|' +
    ['gh', 's_'].join('') + '|' +
    ['xox', 'b-'].join('') + '|' +
    ['xox', 'p-'].join('') + '|' +
    ['AK', 'IA'].join('') + '|' +
    ['A', 'Iza'].join('') +
  ')[A-Za-z0-9_.-]{8,}',
  'g'
);

const EXTRA_TOKEN_RE = new RegExp(
  '(?:' +
    '\\bsk-[A-Za-z0-9]{48}(?![A-Za-z0-9])|' +
    ['github', 'pat_'].join('_') + '[A-Za-z0-9_]{20,}|' +
    ['gl', 'pat-'].join('') + '[A-Za-z0-9_-]{16,}|' +
    '\\b' + ['npm', ''].join('_') + '[A-Za-z0-9]{30,}|' +
    '\\b' + ['hf', ''].join('_') + '[A-Za-z0-9]{30,}|' +
    '\\b' + ['ya', '29.'].join('') + '[A-Za-z0-9_.-]{20,}|' +
    '\\b' + ['xox', '[aser]-'].join('') + '[A-Za-z0-9-]{8,}|' +
    '\\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}|' +
    '\\b' + ['gh', '[pousr]_'].join('') + '[A-Za-z0-9]{16,}|' +
    '\\b' + ['AK', 'IA'].join('') + '[0-9A-Z]{16}(?![0-9A-Z])|' +
    '\\b' + ['xa', 'i-'].join('') + '[A-Za-z0-9_-]{16,}|' +
    '\\b' + ['gs', 'k_'].join('') + '[A-Za-z0-9]{20,}|' +
    '\\beyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}|' +
    '\\b' + ['wh', 'sec_'].join('') + '[A-Za-z0-9]{8,}' +
  ')',
  'g'
);

const PRIVATE_KEY_BLOCK_RE = new RegExp(
  '-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY-----',
  'g'
);

/**
 * True when `text` holds an API key or token in any shape these patterns know (the one shared list: the curated
 * memory store uses it too, so a key pasted in chat is never saved there or written into a learned skill).
 */
function containsKeyToken(text) {
  const s = String(text == null ? '' : text);
  if (!s) return false;
  for (const re of [KEY_TOKEN_RE, EXTRA_TOKEN_RE, PRIVATE_KEY_BLOCK_RE]) {
    re.lastIndex = 0;
    const hit = re.test(s);
    re.lastIndex = 0;
    if (hit) return true;
  }
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s);
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function luhnOk(d) {
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = d.charCodeAt(d.length - 1 - i) - 48;
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}

const NAME_STOPWORDS = new Set(['The', 'This', 'That', 'These', 'Those', 'Default', 'Defaults', 'A', 'An', 'It', 'Its', 'Our', 'Your', 'Their', 'My', 'His', 'Her', 'Each', 'Every', 'Any', 'All', 'Some', 'No', 'One', 'Using', 'Following', 'Running', 'Setting', 'Calling', 'Adding', 'Removing', 'Hand', 'Design', 'Convention']);

const CARD_WORD_RE = /\b(?:card|visa|mastercard|master card|amex|american express|cc|pan)\W{0,20}$/i;

function isCardNumber(m, whole, off) {
  const digits = m.replace(/\D/g, '');
  if (!luhnOk(digits)) return false;
  const near = CARD_WORD_RE.test(String(whole || '').slice(Math.max(0, off - 24), off));
  const grouped = /^\d{4}([ .\/-])\d{4}\1\d{4}\1\d{1,7}$/.test(m) || /^\d{4}([ .\/-])\d{6}\1\d{5}$/.test(m);
  if (digits.length === 13 && /^(?:1[5-9]|2)/.test(digits)) return false; // epoch-ms look-alike
  if (near) return true;
  if (grouped) return true;
  // an unbroken run only when it also starts like a real card (Visa, Mastercard, Amex, Discover)
  return /^\d+$/.test(m) && /^(?:4\d{12}(?:\d{3})?|5[1-5]\d{14}|2(?:2[2-9]|[3-6]\d|7[01])\d{13}|3[47]\d{13}|35\d{14}|3[68]\d{12}|30[0-5]\d{11}|62\d{14,17}|6(?:011|5\d\d)\d{12})$/.test(digits);
}

/** Scrub a card-like run; if the whole run fails, try windows cut at group boundaries (13-19 digits). */
function scrubCardRun(m, whole, off) {
  if (isCardNumber(m, whole, off)) return '<card_number>';
  const digitIdx = [];
  for (let i = 0; i < m.length; i++) if (/\d/.test(m[i])) digitIdx.push(i);
  const starts = [0];
  const ends = [];
  for (let k = 1; k < digitIdx.length; k++) if (digitIdx[k] !== digitIdx[k - 1] + 1) { starts.push(digitIdx[k]); ends.push(digitIdx[k - 1] + 1); }
  ends.push(m.length);
  let best = null;
  for (const st of starts) {
    for (const en of ends) {
      if (en <= st || (st === 0 && en === m.length)) continue;
      const sub = m.slice(st, en);
      const n = sub.replace(/\D/g, '').length;
      if (n < 13 || n > 19) continue;
      if (!isCardNumber(sub, whole, off + st)) continue;
      if (!best || n > best.n) best = { st, en, n };
    }
  }
  if (!best) return m;
  return m.slice(0, best.st) + '<card_number>' + m.slice(best.en);
}

function isPlaceholderValue(v) {
  const t = String(v == null ? '' : v).trim();
  if (!t) return true;
  if (/^(?:string|str|number|int|integer|bool|boolean|true|false|null|none|undefined|nil|required|optional|secret|text|value|password|object|any)$/i.test(t)) return true;
  if (/^\$\{[^}]*\}$|^\$[A-Za-z_]\w*$|^<[^>]*>$|^\{\{[^}]*\}\}$|^%[A-Za-z_]\w*%?$/.test(t)) return true;
  if (/^[*•x]{3,}$/i.test(t)) return true;
  if (/^\d{1,5}$/.test(t)) return true;
  return false;
}

const TYPED_PLACEHOLDER = '<typed text>';
// Tools that put text, secrets or vault values into a page, field or the keyboard.
const INPUT_TOOL_RE = /(?:^|[_:.\-\s])(type|typing|fill|input|paste|keyboard|keystroke|keys|autofill|vault|secret|secrets|password|credential|credentials|login|set_?value|enter_?text|sidepanel_send)(?:$|[_:.\-\s])|ExtType|FormFill/i;
const KEEP_ARG_KEYS = /^(selector|ref|target|element|index|url|origin|role|label|tabId|tab_id|frame|x|y|action|id|name)$/i;
const SECRET_ARG_KEYS = /^(text|value|values|password|passwd|pwd|secret|token|otp|totp|code|cvv|cvc|card|cardnumber|keys|key_text|input|content|data|fields|credentials)$/i;

function isInputTool(name) {
  return INPUT_TOOL_RE.test(String(name || ''));
}

/** Tool args with the typed text of input tools replaced by a placeholder. */
function redactToolArgs(name, args) {
  if (args == null) return args;
  if (typeof args !== 'object') return isInputTool(name) ? TYPED_PLACEHOLDER : args;
  if (Array.isArray(args)) return args.map((a) => redactToolArgs(name, a));
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (SECRET_ARG_KEYS.test(k) || (isInputTool(name) && !KEEP_ARG_KEYS.test(k))) {
      out[k] = TYPED_PLACEHOLDER;
    } else if (v && typeof v === 'object') {
      out[k] = redactToolArgs(name, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** One value for a YAML frontmatter line: JSON string, one line, no control characters. */
function yamlStr(v) {
  return JSON.stringify(String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim());
}

function scrubPii(text, { extraNames = [] } = {}) {
  let out = String(text || '');
  if (!out) return '';

  out = out.replace(PRIVATE_KEY_BLOCK_RE, '<private_key>');
  out = out.replace(KEY_TOKEN_RE, '<api_key>');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{10,}(?![A-Za-z0-9._~+/=-])/gi, 'Bearer <api_key>');
  out = out.replace(EXTRA_TOKEN_RE, '<api_key>');
  // AWS secret access key pairs (40-char value), then generic secret-ish key/value and Authorization pairs
  out = out.replace(/\b(aws_?secret_?access_?key)(["']?\s*[:=]\s*["']?)[A-Za-z0-9\/+=]{40}(?![A-Za-z0-9\/+=])/gi, '$1$2<api_key>');
  out = out.replace(/\bauthorization(["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token)\s+)?[^\s"',;]{8,}/gi,
    (m, sep) => (/<api_key>|<password>/.test(m) ? m : 'Authorization' + sep + '<api_key>'));
  out = out.replace(/(?<![A-Za-z0-9])((?:[A-Za-z0-9]+[_-])*(?:secret|token|api[_-]?key|apikey|bearer))(["']?\s*[:=]\s*["']?)(\$\{[^}\n]*\}|\{\{[^}\n]*\}\}|[^\s"',;}]{8,})/gi,
    (m, k, sep, v) => (isPlaceholderValue(v) || (/^[A-Za-z]+$/.test(v) && v.length < 20) || /^<[a-z_]+>$/.test(v) || /^[\w$.]*\(/.test(v) || /^(?:process\.env|os\.environ|env\b)/i.test(v) ? m : `${k}${sep}<api_key>`));
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '<api_key>');

  // Card-like numbers (13-19 digits, Luhn-valid, grouped like a card or near a card word), CVV/CVC and password pairs
  out = out.replace(/(?<![\d])\d(?:[ -]?\d){12,18}(?![\d])/g, (m, off, whole) => scrubCardRun(m, whole, off));
  // Dotted / slashed cards: exactly 4-4-4-4 or 4-6-5 groups and Luhn-valid (versions and dates never pass)
  out = out.replace(/(?<![\d.\/])(?:\d{4}([.\/])\d{4}\1\d{4}\1\d{4}|\d{4}([.\/])\d{6}\2\d{5})(?![\d]|[.\/]\d)/g,
    (m, a, b, off, whole) => (luhnOk(m.replace(/\D/g, '')) ? '<card_number>' : m));
  out = out.replace(/\b(cvv2?|cvc2?|cid|security code)\b(["']?\s*[:=]\s*)["']?\d{3,4}\b["']?/gi, '$1$2<cvv>');
  out = out.replace(/\b(password|passwd|passphrase|pwd)\b(["']?\s*[:=]\s*)(?:"([^"\n]*)"|'([^'\n]*)'|(\$\{[^}\n]*\}|\{\{[^}\n]*\}\}|<[^>\n]*>|[^\s,;"'}]+))/gi,
    (m, k, sep, d, s1, bare) => (isPlaceholderValue(d != null ? d : s1 != null ? s1 : bare) ? m : `${k}${sep}<password>`));

  // Emails
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '<email>');

  // OS home directory paths (macOS / Linux / Windows)
  out = out.replace(/\/Users\/[A-Za-z0-9._-]+/g, '~');
  out = out.replace(/\/home\/[A-Za-z0-9._-]+/g, '~');
  out = out.replace(/[A-Za-z]:\\Users\\[A-Za-z0-9._ -]+/gi, '~');

  // UUIDs & account/order/customer IDs
  out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>');
  out = out.replace(/\b(order|account|acct|customer|cust|invoice|inv|user|org)[-_:# ]+(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{4,}\b/gi, '$1-<id>');

  // IPv4 addresses (real dotted quads only) and phone numbers
  out = out.replace(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)/g, (m, off, whole) => {
    if (!m.split('.').every((o) => Number(o) <= 255)) return m;
    if (/(?<![A-Za-z0-9])(?:v|ver\.?\s*|version\s*)$/i.test(whole.slice(Math.max(0, off - 12), off))) {
      const parts = m.split('.').map(Number);
      // A 4-part version has small parts (or a 0 build); anything else is a real address.
      if (parts.every((o) => o <= 99) || parts[3] === 0) return m;
    }
    return '<ip_address>';
  });
  out = out.replace(/(?<![\w.+-])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?![\w]|\.\d)/g, (m, off, whole) => {
    if (/[+\s.()-]/.test(m.trim())) return '<phone>';
    return /(?:phone|tel|mobile|cell|call|fax)\W{0,6}$/i.test(whole.slice(Math.max(0, off - 20), off)) ? '<phone>' : m;
  });

  // Explicit personal names (plus current OS username if distinct & non-generic)
  const names = new Set((Array.isArray(extraNames) ? extraNames : []).map((n) => String(n || '').trim()).filter((n) => n.length >= 2));
  const introRx = /(?:\b[Mm]y name is|\b[Aa]uthor:|\b(?:[Ww]ritten|[Cc]reated|[Aa]uthored) by)[ \t]+([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+)?)/g;
  let m;
  while ((m = introRx.exec(out))) {
    const parts = (m[1] || '').split(/\s+/);
    if (!parts[0] || NAME_STOPWORDS.has(parts[0])) continue;
    names.add(parts.length > 1 && NAME_STOPWORDS.has(parts[1]) ? parts[0] : parts.join(' '));
  }
  if (names.size) {
    const alt = [...names].sort((x, y) => y.length - x.length).map(escapeRegex).join('|');
    out = out.replace(new RegExp('(?<![A-Za-z0-9_])(?:' + alt + ')(?![A-Za-z0-9_])', 'g'), '<name>');
  }

  return out;
}

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || ('learned-skill-' + Date.now().toString(36));
}

async function extractLearnedSkill({
  name = '',
  messages = [],
  cwd = null,
  extraNames = [],
  chatFn = null,
  provider = null,
  skillsDir = DEFAULT_SKILLS_DIR,
} = {}) {
  const userPrompts = [];
  const toolSteps = [];
  const assistantNotes = [];

  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    const raw = typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join(' ')
        : '';
    if (m.role === 'user' && raw.trim()) userPrompts.push(raw.trim());
    if (m.role === 'assistant' && raw.trim()) assistantNotes.push(raw.trim());
    if (Array.isArray(m.tools)) {
      for (const t of m.tools) {
        if (!t || !t.name) continue;
        const argStr = t.args ? JSON.stringify(redactToolArgs(t.name, t.args)).slice(0, 140) : '';
        toolSteps.push(`${t.name}(${argStr})${t.isError ? ' [failed before retry]' : ''}`);
      }
    }
  }

  let title = scrubPii(name || userPrompts[0] || 'Solved Workflow', { extraNames }).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 72);
  let bodyContent = '';

  if (typeof chatFn === 'function' || (provider && (provider.apiKey || provider.oauthAccount || provider.baseUrl || provider.provider === 'ollama'))) {
    const invoke = chatFn || require('./helper-lane').chatFnFor('skill-extract');
    const prompt = [
      'Distill this solved task into a reusable general engineering skill in Markdown.',
      'Replace all personal details, emails, tokens, home paths, and order/account IDs with generic <placeholders>.',
      `GOAL/TITLE HINT: ${title}`,
      `USER REQUESTS: ${scrubPii(userPrompts.join('\n').slice(0, 2000), { extraNames })}`,
      `TOOL TRACE: ${scrubPii(toolSteps.slice(-15).join('\n'), { extraNames })}`,
      `OUTCOME: ${scrubPii(assistantNotes.slice(-2).join('\n').slice(0, 2000), { extraNames })}`,
    ].join('\n\n');
    try {
      const res = await invoke({ provider, messages: [{ role: 'user', content: prompt }], maxTokens: 1200 });
      if (res && res.content) bodyContent = scrubPii(String(res.content), { extraNames });
    } catch (_) {}
  }

  if (!bodyContent) {
    const cleanGoal = scrubPii(userPrompts[0] || 'Completed engineering workflow', { extraNames });
    const cleanSteps = toolSteps.length
      ? toolSteps.slice(0, 12).map((s, i) => `${i + 1}. \`${scrubPii(s, { extraNames })}\``)
      : assistantNotes.slice(-1).map((a, i) => `${i + 1}. ${scrubPii(a.slice(0, 300), { extraNames })}`);
    const cleanOutcome = scrubPii((assistantNotes.slice(-1)[0] || 'Verify build and tests pass cleanly.').slice(0, 400), { extraNames });
    bodyContent = [
      `# ${title}`,
      '',
      cleanGoal,
      '',
      '## When to Use',
      `- When handling tasks similar to: ${cleanGoal.slice(0, 140)}`,
      '',
      '## Steps',
      ...(cleanSteps.length ? cleanSteps : ['1. Reproduce and isolate root cause before editing.']),
      '',
      '## Verification',
      cleanOutcome,
    ].join('\n');
  }

  const scrubbedTitle = scrubPii(title, { extraNames }).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  const baseSlug = slugify(name || scrubbedTitle);
  const dir = skillsDir || DEFAULT_SKILLS_DIR;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const body = scrubPii(bodyContent, { extraNames });
  let slug = baseSlug;
  let filePath = '';
  let fullMarkdown = '';
  let saved = false;
  // Never overwrite an existing skill (even a user-authored one): take slug-2, slug-3, ...
  for (let n = 1; n < 1000; n++) {
    slug = n === 1 ? baseSlug : `${baseSlug}-${n}`;
    filePath = path.join(dir, `${slug}.md`);
    if (fs.existsSync(filePath) || fs.existsSync(path.join(dir, slug))) continue;
    fullMarkdown = [
      '---',
      `name: ${slug}`,
      `description: ${yamlStr(scrubbedTitle.slice(0, 120))}`,
      'learned: true',
      `createdAt: ${new Date().toISOString()}`,
      '---',
      '',
      body,
      '',
    ].join('\n');
    const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmp, fullMarkdown, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.linkSync(tmp, filePath); // fails with EEXIST if another writer took the name: never overwrites
      } catch (e) {
        if (e && e.code === 'EEXIST') throw e;
        // exFAT / FAT / SMB / cloud folders have no hard links: write the file directly, still never overwriting
        fs.writeFileSync(filePath, fullMarkdown, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      }
      try { fs.unlinkSync(tmp); } catch (_) {}
      saved = true;
      break;
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (_) {}
      if (e && e.code === 'EEXIST') continue;
      throw e;
    }
  }
  if (!saved) return { ok: false, error: 'Every skill name is already taken.', slug: baseSlug, title: scrubbedTitle, cwd };

  return { ok: true, slug, title: scrubbedTitle, filePath, markdown: fullMarkdown, cwd };
}

module.exports = {
  DEFAULT_SKILLS_DIR,
  scrubPii,
  containsKeyToken,
  luhnOk,
  isCardNumber,
  redactToolArgs,
  isInputTool,
  yamlStr,
  extractLearnedSkill,
};
