// What the app draws for its surface and background, from the stored settings. Shared by Settings →
// Appearance (ExtendedSettingsPanels.jsx) and the phone's settings page (phoneSettingsCatalog.js), so
// both show what is on screen.

// Owner, 4 Dec 18:18: "give back carbonfiber texure black and green design". Glossy Emerald Carbon is the
// default finish again (it was from 1.7.0 to 1.7.12; Clean was the default from 1.7.13 to 1.7.45).
// An install that got Clean without picking it (the 1.7.13 default, or the Akron look in the first run)
// moves back to carbon once; Clean picked in Surface Finish (keepClean) stays, and so does any other look.
export function surfaceFinishOf(settings = {}) {
  const stored = settings.surfaceFinish;
  if (!stored) return 'emerald-carbon';
  if (stored === 'clean' && !settings.keepClean && (settings.look || 'akron') === 'akron') return 'emerald-carbon';
  return stored;
}

// Item 91 F1 (hand test 4 Dec 18:45): the background pattern drawn. Clean has none. A "solid" stored by
// the clean default of 1.7.13–1.7.45 is read as the carbon weave, like the finish above; "Off" picked by
// hand (keepSolid) stays off.
export function bgPatternOf(settings = {}) {
  if (surfaceFinishOf(settings) === 'clean') return 'solid';
  const stored = settings.bgPattern;
  if (!stored) return 'carbon-weave';
  if (stored === 'solid' && !settings.keepSolid) return 'carbon-weave';
  return stored;
}
