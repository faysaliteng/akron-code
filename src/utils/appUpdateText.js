// The one line under "Akron Code v…" on Settings › Runtimes & Updates.
import { tf } from '../i18n-dom.js';

/** What the last check or download said. A download that failed is an `error` on a check that went well. */
export function appUpdateLine(upd) {
  if (upd.error) return upd.error;
  if (!upd.ok) return 'Could not check releases';
  if (upd.storeManaged) return upd.message || 'Updates for this copy come from the Microsoft Store.';
  if (!upd.updateAvailable) return tf('Up to date: v{version} is the latest version.', { version: upd.latestVersion || upd.currentVersion || '' });
  return upd.asset ? tf('New version v{version} is available.', { version: upd.latestVersion }) : (upd.message || tf('v{version} has no build for this computer yet.', { version: upd.latestVersion }));
}
