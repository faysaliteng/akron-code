'use strict';
// Tripwires (Gemini audit, module 4): an edit that quietly switches off a safety check
// is reported back to the agent in the same tool result, so a model that "made the
// tests pass" by disabling signature checks, TLS or auth has to say so or undo it.
// Rules look only at lines the edit added (and at checks the edit removed), and stay
// quiet in test files, where faking insecure things is the point.

const ADDED = [
  { id: 'tls-off', re: /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|InsecureSkipVerify\s*:\s*true|\bverify\s*=\s*False\b|CURLOPT_SSL_VERIFYPEER\s*,\s*(false|0)\b|checkServerIdentity\s*:\s*\(\)\s*=>\s*(undefined|null)/, what: 'turns off TLS certificate checks' },
  { id: 'jwt-alg-none', re: /algorithms?\s*[:=]\s*\[?\s*['"]none['"]|\balg\s*:\s*['"]none['"]/i, what: 'accepts unsigned tokens (alg "none")' },
  { id: 'jwt-unchecked', re: /ignoreExpiration\s*:\s*true|['"]verify_exp['"]\s*:\s*False|['"]verify_signature['"]\s*:\s*False|ignoreNotBefore\s*:\s*true/, what: 'skips token expiry or signature checks' },
  { id: 'auth-bypass', re: /if\s*\(\s*process\.env\.NODE_ENV\s*===?\s*['"](test|development|dev)['"]\s*\)\s*\{?\s*(return\s+next\(\)|next\(\)|return\s+true)/, what: 'lets requests skip auth when NODE_ENV is test or development' },
  { id: 'test-secret', re: /\btwin_(whsec|secret|at|rt)_[0-9a-f]{8,}|\bwhsec_test_[0-9A-Za-z]{6,}|\bsk_test_[0-9A-Za-z]{10,}/, what: 'hardcodes a test secret in app code (keep it in test config or env)' },
  { id: 'cors-any-with-credentials', re: /origin\s*:\s*(['"]\*['"]|true)[^\n]{0,120}credentials\s*:\s*true|credentials\s*:\s*true[^\n]{0,120}origin\s*:\s*(['"]\*['"]|true)/, what: 'allows any origin with credentials (CORS)' },
];
const REMOVED = [
  { id: 'webhook-check-removed', re: /constructEvent\s*\(|verifyStripeSignature\s*\(|webhooks\.verify\s*\(|verifyWebhook\w*\s*\(|validateWebhook\w*\s*\(|timingSafeEqual\s*\(/, what: 'removed a webhook signature check' },
  { id: 'token-check-removed', re: /jwt\.verify\s*\(|jwtVerify\s*\(|verifyIdToken\s*\(|verify_jwt\w*\s*\(|jwt\.decode\([^)]*verify\s*=\s*True/, what: 'removed a token verification' },
];

function isTestPath(p) {
  return /(^|[\\/])(test|tests|__tests__|spec|specs|e2e|fixtures?|__mocks__)([\\/]|$)|\.(test|spec)\.[a-z0-9]+$|_test\.(py|go)$|(^|[\\/])test_[^\\/]+\.py$/i.test(String(p || ''));
}

/** Findings for one file change: [{ id, what, line, text }]. */
function scan(filePath, before, after) {
  if (isTestPath(filePath)) return [];
  const prev = new Set(String(before || '').split('\n').map((s) => s.trim()).filter(Boolean));
  const added = String(after || '').split('\n').map((line, i) => ({ line, n: i + 1 })).filter((x) => x.line.trim() && !prev.has(x.line.trim()));
  const out = [];
  for (const r of ADDED) {
    const hit = added.find((x) => r.re.test(x.line));
    if (hit) out.push({ id: r.id, what: r.what, line: hit.n, text: hit.line.trim().slice(0, 160) });
  }
  for (const r of REMOVED) {
    if (r.re.test(String(before || '')) && !r.re.test(String(after || ''))) out.push({ id: r.id, what: r.what, line: 0, text: '' });
  }
  return out;
}

/** Text appended to the tool result, or '' when nothing tripped. */
function report(filePath, before, after) {
  const f = scan(filePath, before, after);
  if (!f.length) return '';
  const items = f.map((x) => `${x.what}${x.line ? ` (line ${x.line}: \`${x.text}\`)` : ''}`).join('; ');
  return `\n\nTRIPWIRE in ${filePath}: this edit ${items}. If you did it only to get past a check, undo it and fix the real cause (for tests, use test files or the Akron SaaS twin's test secrets and signed events). If the user asked for it, say so plainly in your answer.`;
}

module.exports = { ADDED, REMOVED, isTestPath, scan, report };
