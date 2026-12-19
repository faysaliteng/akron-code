'use strict';
/**
 * Relevant code at the start of a coding turn (roadmap Phase 4). Before the model reads the request,
 * Akron asks its code index (ide/codebase-index.js) for the files and symbols that rank highest for it
 * and adds a short <relevant_code> block, so the model starts where the work is instead of spending
 * its first steps on grep. Size-capped, time-boxed and skipped for trivial turns, for projects without
 * an index (a git project gets one built in the background for its next turn) and when switched off
 * (Settings feature `relevantCode: false`).
 */
const fs = require('fs');
const path = require('path');

const MAX_CHARS = 2400;
const TIME_BOX_MS = 2500;
const LIMIT = 6;

/** Is this request worth a code lookup? (pure) */
function wantsCode(text) {
  const s = String(text || '').trim();
  if (s.length < 16 || s.split(/\s+/).length < 4) return false;
  if (/^(hi|hello|hey|thanks|thank you|ok|okay|yes|no|good (morning|evening))\b/i.test(s) && s.length < 60) return false;
  return /\b(fix|bug|error|fail|crash|broken|add|implement|change|update|refactor|rename|remove|delete|move|extract|optimi[sz]e|speed up|test|tests|where|how does|why does|explain|function|class|method|module|component|endpoint|api|handler|route|hook|config|build|feature|support)\b/i.test(s)
    || /[\w$]+\(\)|[\w-]+\.(js|ts|tsx|jsx|py|go|rs|java|rb|php|css|html)\b|\b[a-z]+[A-Z]\w+\b|\b\w+_\w+\b/.test(s);
}

const PRIVATE_PATH = /(^|[\\/])(\.env[^\\/]*|.*secret.*|.*credential.*|id_rsa[^\\/]*)$/i;
// Plus the shared list the index and FIM use (.npmrc, *.pem, *.key, .ssh/…): 11 Dec, hits from an index
// built before a file joined that list passed this narrower regex alone.
const { isSensitivePath } = require('./ide/secret-paths');
const isPrivate = (f) => PRIVATE_PATH.test(f) || isSensitivePath(f);

/** The <relevant_code> block from search hits (pure). */
function formatBlock(hits, { maxChars = MAX_CHARS } = {}) {
  const rows = [];
  const seenFiles = new Set();
  for (const h of hits || []) {
    if (!h || !h.file || isPrivate(h.file)) continue;
    const key = `${h.file}:${h.startLine}`;
    if (seenFiles.has(key)) continue;
    seenFiles.add(key);
    const syms = (h.symbols || []).slice(0, 4).map((s) => `${s.kind || 'symbol'} ${s.name}`).join(', ');
    const head = `- ${h.file}:${h.startLine}-${h.endLine}${h.breadcrumb ? ` ${h.breadcrumb}` : (syms ? ` [${syms}]` : '')}`;
    const snippet = String(h.snippet || '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim()).slice(0, 3).map((l) => `    ${l.slice(0, 140)}`).join('\n');
    rows.push(snippet ? `${head}\n${snippet}` : head);
  }
  if (!rows.length) return '';
  const open = '<relevant_code>\nThe code index ranks these places highest for this request (a starting point, not the whole picture; read before you edit):';
  const close = '</relevant_code>';
  let body = '';
  for (const r of rows) {
    if (open.length + body.length + r.length + close.length + 2 > maxChars) break;
    body += `\n${r}`;
  }
  return body ? `${open}${body}\n${close}` : '';
}

function looksLikeProject(cwd) {
  return ['.git', 'package.json', 'pyproject.toml', 'go.mod', 'Cargo.toml'].some((f) => { try { return fs.existsSync(path.join(cwd, f)); } catch (_) { return false; } });
}

/**
 * The block for one turn ('' when skipped). deps (tests): { index, live, search, timeBoxMs }.
 */
async function relevantCodeBlock(cwd, text, { maxChars = MAX_CHARS, limit = LIMIT, timeBoxMs = TIME_BOX_MS, deps = {} } = {}) {
  if (!cwd || !wantsCode(text)) return '';
  try { if (require('./store').getFeatures().relevantCode === false) return ''; } catch (_) {}
  const root = path.resolve(cwd);
  const index = deps.index || require('./ide/codebase-index');
  const home = require('os').homedir();
  if (root === path.parse(root).root || root === home) return ''; // never index a whole disk or home folder
  if (!index.hasIndex(root)) {
    // First coding turn in a project: build the index in the background for the next turns.
    if (fs.existsSync(path.join(root, '.git')) && looksLikeProject(root)) {
      Promise.resolve().then(() => index.indexWorkspace(root)).then(() => { try { (deps.live || require('./code-index-live')).startLiveIndex(root); } catch (_) {} }).catch(() => {});
    }
    return '';
  }
  try { (deps.live || require('./code-index-live')).startLiveIndex(root); } catch (_) {}
  const search = deps.search || ((q) => index.searchCodebase(root, q, { limit }));
  let timer = null;
  const res = await Promise.race([
    Promise.resolve().then(() => search(String(text).slice(0, 600))).catch(() => null),
    new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeBoxMs); if (timer.unref) timer.unref(); }),
  ]);
  if (timer) clearTimeout(timer);
  if (!res || !res.ok || !Array.isArray(res.hits) || !res.hits.length) return '';
  return formatBlock(res.hits.slice(0, limit), { maxChars });
}

module.exports = { relevantCodeBlock, formatBlock, wantsCode, MAX_CHARS, TIME_BOX_MS };
