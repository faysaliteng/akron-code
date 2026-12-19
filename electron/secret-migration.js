'use strict';
/**
 * Roadmap Phase 9: move secrets still in plain JSON files into the secret store, once.
 *
 *   settings.json       provider.apiKey, providerKeys{}, any apiKey / accessToken / refreshToken
 *   orchestrator.json   every pool row's apiKey / token
 *   push-channels.json  ntfy token, Telegram bot token, webhook signing secret
 *   phone-link.json     the phone pairing secret
 *
 * Each file: read, store the secrets, read them back, and only then rewrite the file without them
 * (secret-fields.js migrateJsonFile). If the store cannot take them the file stays as it was and the
 * next start tries again. Called from a background timer a few seconds after start-up, never on the
 * start-up path, so the first window never waits on it. Nothing here logs a value.
 */
let ran = null;

function runAll() {
  const results = [];
  const step = (label, fn) => {
    try {
      const r = fn();
      for (const x of Array.isArray(r) ? r : [r]) results.push({ label, moved: (x && x.moved) || 0, ok: Boolean(x && x.ok), reason: (x && x.reason) || '' });
    } catch (e) {
      results.push({ label, moved: 0, ok: false, reason: String((e && e.message) || e).slice(0, 200) });
    }
  };
  step('provider keys', () => require('./store').migrateSecrets());
  step('push tokens', () => require('./push-channels').migrateSecrets());
  step('phone pairing secret', () => require('./phone-link').migrateSecret());
  const moved = results.reduce((n, r) => n + r.moved, 0);
  const failed = results.filter((r) => !r.ok);
  if (moved || failed.length) {
    try {
      require('./debug-logger').record(failed.length ? 'warn' : 'info', 'security', 'secret-migration', {
        moved, failed: failed.map((r) => `${r.label}: ${r.reason}`),
      });
    } catch (_) {}
  }
  return { moved, results };
}

/** Run once per process (later calls return the first result). */
function runOnce() {
  if (!ran) ran = runAll();
  return ran;
}

module.exports = { runAll, runOnce };
