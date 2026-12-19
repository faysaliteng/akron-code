'use strict';
/**
 * Should a second launch of Akron bring the open window forward?
 *
 * Yes when the person started Akron again (Start menu, taskbar, Dock, a
 * shortcut). No when the launch was a program run by mistake on Akron's own
 * exe, e.g. a script path such as `...\dist\main.mjs provider list --json`:
 * release builds ignore ELECTRON_RUN_AS_NODE, so such a run boots the app,
 * finds it already open and quits, and focusing then would steal the
 * person's keyboard (owner's Windows 11 report, 9 Dec 2026).
 */
const SCRIPT = /\.(c|m)?js$/i;

function isStrayLaunch(argv) {
  const args = (Array.isArray(argv) ? argv : []).slice(1).map(String);
  return args.some((a) => !a.startsWith('-') && SCRIPT.test(a.replace(/["']/g, '')));
}

function shouldFocusOnSecondInstance(argv) {
  return !isStrayLaunch(argv);
}

module.exports = { isStrayLaunch, shouldFocusOnSecondInstance };
