'use strict';
/**
 * "I am not a robot": who answers such a check. The user does, unless they have ticked "Allow SwoopDive to solve
 * CAPTCHAs" in the settings (`humanChecks: true`, `--allow-captcha`). Only the user can turn it on: no tool and no word on the
 * screen does, and the tick itself is a control SwoopDive hands to them. What the AI is told follows the same switch.
 */
const LEFT = 'A check that a person is there ("I am not a robot", reCAPTCHA, hCaptcha) is the user\'s own part: click its checkbox once, SwoopDive then asks the user to do it, waits, and goes on when they have. Never click its pictures, never type its letters and never look for a way around it.';
const OWN = 'A check that a person is there ("I am not a robot", reCAPTCHA, hCaptcha) is yours, the user has allowed it: click its checkbox, then look at the picture and click the tiles it asks for and its verify button.';
/** The instructions as they hold for this user. They are written with the safe sentence in them. */
const checksFor = (text, allowed) => (allowed === true ? String(text).split(LEFT).join(OWN) : String(text));
module.exports = { LEFT, OWN, checksFor };
