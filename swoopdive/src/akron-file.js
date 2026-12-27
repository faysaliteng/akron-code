'use strict';
/**
 * Files that end in .akron: jobs without an AI, one or several together, as SwoopDive and Akron Code give them on. Exactly how such a file is built stands in docs/akron-file.md, with two files to
 * compare another program with. Free of Electron and without a file of its own: bytes go in, jobs come out.
 *
 * Always encrypted (AES-256-GCM), in one of two ways:
 *   without a password: the key is built into the apps, and these are open to be read by everybody. Other programs show nothing and a changed file is refused, but it is no protection for a secret.
 *   with a password: only who has it can open the file. Passwords, cards and API keys go into a file only in this way.
 */
const crypto = require('crypto'); const zlib = require('zlib');
const MAGIC = Buffer.from([0x89, 0x41, 0x4b, 0x52, 0x4f, 0x4e, 0x0d, 0x0a]); const VERSION = 1; const HEAD = 52; const TAG = 16; const KINDS = { jobs: 1 }; const OPEN = 0; const WORD = 1;
/** This key is no secret: it stands here for everybody to read. SHA-256 of the words "akron file 1: this key is public and protects nothing". */
const BUILT_IN = crypto.createHash('sha256').update('akron file 1: this key is public and protects nothing').digest(); const INFO = Buffer.from('akron file 1 open');
const COST = 17; const COSTS = [14, 18]; const MOST = { file: 20 << 20, content: 50 << 20, jobs: 5000, steps: 3000, all: 200000, line: 20000, secrets: 500 };
const TELLS = {
  foreign: 'This is not a file of SwoopDive or Akron Code.', newer: 'This file was made by a newer version. Update this app, then open it again.', kind: 'This file holds something that this version does not know. Update this app, then open it again.', damaged: 'This file is damaged or was changed, so it is not opened.',
  password: 'This file has a password.', wrong: 'The password is not right, or the file is damaged.', big: 'This file is too big to be opened here.', secrets: 'Passwords, cards and API keys go into a file only with a password.', empty: 'There is no job to put into a file.', many: 'That is too much for one file. Export fewer jobs at once.',
};
const no = (code) => { throw Object.assign(new Error(TELLS[code]), { code: `akron_${code}`, akron: true }); };
const text = (t, most) => String(t == null ? '' : t).replace(/[\u0000-\u0008\u000a-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, most); // no signs that nobody sees or that turn the words round
const word = (p) => Buffer.from(String(p).normalize('NFC'), 'utf8');
/** HKDF and HMAC with SHA-256, made of the hash alone: 32 bytes are one round. Everything else that is needed is scrypt and aes-256-gcm of the system underneath, asked for only when a file is made or opened. */
const sha = (...l) => { const h = crypto.createHash('sha256'); for (const x of l) h.update(x); return h.digest(); }; const hmac = (key, ...l) => { const k = Buffer.alloc(64); key.copy(k); return sha(k.map((x) => x ^ 0x5c), sha(k.map((x) => x ^ 0x36), ...l)); }; const hkdf = (key, salt, info) => hmac(hmac(salt, key), info, Buffer.from([1]));
const scrypt = (w, salt, cost) => new Promise((yes, no1) => { crypto.scrypt(w, salt, 32, { N: 2 ** cost, r: 8, p: 1, maxmem: 256 * 8 * 2 ** cost }, (e, k) => (e ? no1(e) : yes(k))); });
const keyOf = async (way, salt, password, cost) => { if (way === OPEN) return hkdf(BUILT_IN, salt, INFO); const w = word(password); try { return await scrypt(w, salt, cost); } finally { w.fill(0); } };

/** Only what a job may hold, each of it in its right form. Everything else that stands there falls out. */
function jobOf(j) {
  if (!j || typeof j !== 'object' || !Array.isArray(j.lines) || typeof j.name !== 'string' || !j.lines.every((l) => typeof l === 'string')) return null; if (j.lines.length > MOST.steps) no('big');
  const x = { name: text(j.name, 60).trim() || 'A job', lines: j.lines.map((l) => text(l, MOST.line)) }; if (j.say) x.say = text(j.say, 80); if (j.ai === true) x.ai = true;
  const plans = (Array.isArray(j.plans) ? j.plans : []).filter((p) => p && typeof p === 'object').slice(0, 20).map((p) => JSON.parse(JSON.stringify(p, (k, v) => (typeof v === 'string' ? text(v, 300) : typeof v === 'function' ? undefined : v)))); if (plans.length) x.plans = plans; return x;
}
const flat = (o, keys, most = 4000) => Object.fromEntries(keys.filter((k) => o[k] !== undefined && o[k] !== null && ['string', 'number', 'boolean'].includes(typeof o[k])).map((k) => [k, typeof o[k] === 'string' ? o[k].slice(0, most) : o[k]]));
/** The part with what must stay secret: passwords, cards, addresses, API keys. null when there is nothing in it. */
function secretsOf(s) {
  if (!s || typeof s !== 'object') return null; const list = (k, f) => (Array.isArray(s[k]) ? s[k] : []).filter((x) => x && typeof x === 'object').slice(0, MOST.secrets).map(f);
  const out = { passwords: list('passwords', (x) => flat(x, ['site', 'user', 'secret'])), cards: list('cards', (x) => flat(x, ['name', 'number', 'holder', 'code', 'month', 'year'])), addresses: list('addresses', (x) => ({ ...flat(x, ['name', 'use']), lines: flat(x.lines && typeof x.lines === 'object' ? x.lines : {}, ['name', 'street', 'postcode', 'town', 'region', 'country', 'phone', 'mail']) })), keys: list('keys', (x) => flat(x, ['id', 'name', 'key', 'url', 'model', 'format'])) };
  return Object.values(out).some((l) => l.length) ? out : null;
}
const count = (jobs) => jobs.reduce((n, j) => n + j.lines.length, 0);

/**
 * Jobs → the bytes of a file. `password`: only with it can it be opened again; `secrets`: { passwords, cards, addresses, keys }, refused without a password; `by`: which app made it, told when it is
 * opened; `at`: when. `salt`, `nonce`: only for the files that programs are compared with; every other file gets fresh ones.
 */
async function pack(jobs, { password = '', secrets = null, by = '', at = 0, salt = crypto.randomBytes(16), nonce = crypto.randomBytes(12), kind = 'jobs' } = {}) {
  const list = (Array.isArray(jobs) ? jobs : [jobs]).map(jobOf).filter(Boolean); const hid = secretsOf(secrets); if (!list.length && !hid) no('empty'); if (hid && !password) no('secrets'); if (list.length > MOST.jobs || count(list) > MOST.all) no('many');
  const body = Buffer.from(JSON.stringify({ kind, ...(by ? { by: text(by, 80) } : {}), ...(at ? { at: Number(at) } : {}), jobs: list, ...(hid ? { secrets: hid } : {}) }), 'utf8'); let small = null; let key = null;
  try {
    if (body.length > MOST.content) no('many'); small = zlib.deflateRawSync(body, { level: 9 }); const way = password ? WORD : OPEN; const head = Buffer.alloc(HEAD); MAGIC.copy(head); head[8] = VERSION; head[9] = way; head[10] = KINDS[kind] || no('kind'); head[11] = way === WORD ? COST : 0; salt.copy(head, 12); nonce.copy(head, 28); head.writeUInt32BE(small.length, 40); head.writeUInt32BE(body.length, 44); // 48 to 51: nothing yet
    key = await keyOf(way, salt, password, COST); const c = crypto.createCipheriv('aes-256-gcm', key, nonce); c.setAAD(head); const out = Buffer.concat([head, c.update(small), c.final(), c.getAuthTag()]); if (out.length > MOST.file) no('many'); return out;
  } finally { body.fill(0); if (small) small.fill(0); if (key) key.fill(0); }
}
/** What can be told of a file without opening it: { version, locked, kind }. It says why, when it is none or a newer one. */
function peek(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []); if (b.length < 9 || !b.subarray(0, 8).equals(MAGIC)) no('foreign'); if (b[8] > VERSION) no('newer'); if (b[8] < 1 || b.length < HEAD + TAG) no('damaged'); if (b.length > MOST.file) no('big'); const kind = Object.keys(KINDS).find((k) => KINDS[k] === b[10]); if (![OPEN, WORD].includes(b[9])) no('newer'); if (!kind) no('kind');
  if (b.readUInt32BE(40) !== b.length - HEAD - TAG || b.readUInt32BE(48) !== 0) no('damaged'); if (b.readUInt32BE(44) > MOST.content) no('big'); if (b[9] === WORD && (b[11] < COSTS[0] || b[11] > COSTS[1])) no('damaged'); return { version: b[8], locked: b[9] === WORD, kind };
}
/** The bytes of a file → { kind, by, at, jobs, secrets }. Every changed byte is noticed. */
async function open(bytes, { password = '' } = {}) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []); const p = peek(b); if (p.locked && !password) no('password'); const bad = p.locked ? 'wrong' : 'damaged'; let key = null; let small = null; let body = null;
  try {
    key = await keyOf(b[9], b.subarray(12, 28), password, b[11]); const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(28, 40)); d.setAAD(b.subarray(0, HEAD)); d.setAuthTag(b.subarray(b.length - TAG)); try { small = Buffer.concat([d.update(b.subarray(HEAD, b.length - TAG)), d.final()]); } catch (_) { no(bad); }
    const size = b.readUInt32BE(44); try { body = zlib.inflateRawSync(small, { maxOutputLength: Math.max(1, size) }); } catch (_) { no('damaged'); } if (body.length !== size) no('damaged'); let x = null; try { x = JSON.parse(body.toString('utf8')); } catch (_) { no('damaged'); } if (!x || typeof x !== 'object' || !Array.isArray(x.jobs) || x.kind !== p.kind) no('damaged');
    if (x.jobs.length > MOST.jobs) no('big'); const jobs = x.jobs.map(jobOf).filter(Boolean); if (count(jobs) > MOST.all) no('big'); const secrets = p.locked ? secretsOf(x.secrets) : null; if (!jobs.length && !secrets) no('damaged'); return { kind: p.kind, by: text(x.by, 80).trim(), at: Number(x.at) || 0, jobs, ...(secrets ? { secrets } : {}) };
  } finally { for (const z of [key, small, body]) if (z) z.fill(0); }
}
/** A calm word when a password is very short. It may be taken all the same. */
const weak = (password) => ([...String(password || '')].length < 8 ? 'This password is short. A longer one is much harder to guess.' : '');
module.exports = { pack, open, peek, weak, MOST, TELLS, KINDS, HEAD };
