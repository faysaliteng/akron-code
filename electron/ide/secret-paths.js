'use strict';
// Files whose contents must never leave the machine: not as FIM context, not as
// next-edit context, and not as cloud embedding input.

const SENSITIVE_BASENAME = [
  /^\.env(\..*)?$/i, // .env, .env.local, .env.production
  /^\.envrc$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^\.git-credentials$/i,
  /^\.htpasswd$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks|kdbx|gpg|asc)$/i,
  /^credentials?(\.[a-z0-9]+)?$/i, // credentials, credentials.json
  /^secrets?(\.[a-z0-9]+)?$/i, // secrets.yaml, secret.json
  /^service[-_]?account.*\.json$/i,
  /^auth\.json$/i,
  /^\.aws$/i,
];

const SENSITIVE_DIR = /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.autobot[\\/]secrets?)([\\/]|$)/i;

function isSensitivePath(p) {
  const s = String(p || '');
  if (!s) return false;
  if (SENSITIVE_DIR.test(s)) return true;
  const base = s.split(/[\\/]/).pop() || '';
  return SENSITIVE_BASENAME.some((re) => re.test(base));
}

module.exports = { isSensitivePath };
