'use strict';
/**
 * Is a model row usable with the accounts the user has right now? Shared by
 * the agent loop (orchestrator supervisor), Swarm (roster + supervisor) and
 * anything else that picks a model on the user's behalf.
 */

/**
 * True when a subscription row's account is known to be signed out or expired.
 * API-key rows and rows with no account information count as usable.
 */
function isSignedOutRow(row, accounts) {
  const op = String((row && row.oauthProvider) || '');
  if (!op || !Array.isArray(accounts) || !accounts.length) return false;
  const prov = op.split(':')[0].toLowerCase();
  const mine = accounts.filter((a) => a && (a.id === op || String(a.provider || '').toLowerCase() === prov));
  if (!mine.length) return false;
  return !mine.some((a) => !a.needsSignIn && !a.expired);
}

/** The user's accounts, or [] when they cannot be read (tests, early boot). */
function currentAccounts() {
  try { return require('./provider-oauth').listAccounts() || []; } catch (_) { return []; }
}

module.exports = { isSignedOutRow, currentAccounts };
