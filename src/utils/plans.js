// Plans v2 (plan item 46u, docs/PLANS-V2.md): the renderer side of Free · Pro · Lifetime.
// The main process enforces every lock (electron/entitlements.js); this only spots its
// upgrade message and opens the billing page.

/** Every locked feature answers with this phrase (electron/entitlements.js upgradeMessage). */
export const UPGRADE_RE = /is part of Pro and Lifetime/;

export function isUpgradeText(text) {
  return UPGRADE_RE.test(String(text || ''));
}

/** Opens the account's billing page in the browser. */
export async function openBilling() {
  const a = typeof window !== 'undefined' ? window.autobot : null;
  let url = 'https://akroncode.dev/app/billing';
  try { const s = a && a.licenseStatus ? await a.licenseStatus() : null; if (s && s.billingUrl) url = s.billingUrl; } catch (_) {}
  try { if (a && a.openExternal) a.openExternal(url); else window.open(url, '_blank'); } catch (_) {}
  return url;
}

/** Is Auto mode locked for this account (Free)? status: the licenseStatus() answer. */
export function autoLocked(status) {
  return Boolean(status && status.gate && status.tier === 'free');
}
