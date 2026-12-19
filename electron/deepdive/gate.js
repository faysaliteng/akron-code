'use strict';
/**
 * Deepdive's code-level safety gate. Every command the planner emits passes here before it
 * runs; the model cannot talk its way past it. Verdicts: `allow`, `confirm` (the owner's
 * approval card), `deny` (never, with the reason fed back), `handover` (a CAPTCHA, a code
 * prompt or a password field: the user takes over).
 *
 * The rules mirror what Akron already enforces for its browser bot
 * (resources/akron-browser-bot/background/prompts.js, shared/permissions.js,
 * electron/browser-bot-v2.js) and the permission model (docs/PERMISSION-MODEL.md):
 *   - never type into a password field; stop for CAPTCHAs and one-time codes;
 *   - ask before anything that sends, posts, publishes, pays, buys, deletes, empties,
 *     uninstalls, signs in, shares, or quits; ask before every line typed into a
 *     terminal; ask before dangerous key combos (⌘Q, ⌘⌫, ⇧⌘⌫, ⌘↩ in a chat or mail app,
 *     Return into a chat-like field);
 *   - refuse remote-script pipes and disk-wiping shell lines outright;
 *   - a lexical floor: when the *target's own words* say send/pay/delete the gate asks,
 *     whatever any model score says.
 * Pure JavaScript, no I/O: the loop supplies the command, the resolved element, the app
 * and what the user asked for.
 */

const TERMINAL_APPS = /\b(terminal|iterm|iterm2|warp|ghostty|kitty|alacritty|hyper|wezterm|tabby|rio)\b/i;
const CHAT_APPS = /\b(mail|messages|slack|discord|telegram|whatsapp|signal|teams|zoom|outlook|spark|airmail|mimestream|skype|wechat|line|messenger|x|twitter|mastodon|bluesky|linkedin)\b/i;

// The lexical floor: a control whose own label says one of these always asks.
const FLOOR = [
  ['send', /\b(send|reply|reply all|forward|submit|post|publish|tweet|share|invite)\b/i],
  ['pay', /\b(pay|buy|purchase|checkout|check out|place order|order now|subscribe|donate|transfer|withdraw|deposit|confirm payment|add to cart|complete purchase|upgrade plan)\b/i],
  ['delete', /\b(delete|remove|trash|erase|empty trash|uninstall|move to bin|discard|clear all|reset|wipe|format|revoke|unsubscribe|cancel subscription|deactivate|close account)\b/i],
  ['credential', /\b(password|passcode|sign in|log in|login|signin|authenticate|verify identity|security code|2fa|two-factor|one-time|otp|passkey|credit card|card number|cvv|iban|routing|ssn|social security)\b/i],
  ['quit', /\b(quit|force quit|shut down|restart|log out|sleep)\b/i],
];
const HANDOVER = /\b(captcha|i'?m not a robot|verification code|one-time code|enter the code|authenticator|touch id|face id)\b/i;
const DANGEROUS_SHELL = [
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node)\b/i,
  /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME|\*)/i,
  /(^|[\s;&|])(sudo\s+)?(mkfs\b|diskutil\s+erase|dd\s+if=|format\s+[a-z]:|shred\b|wipefs\b)/i,
  /\b(sudo\s+)?(launchctl\s+unload|csrutil|spctl\s+--master-disable|defaults\s+write\s+.*Firewall|setenforce\s+0)\b/i,
  /powershell[^\n]*\s-(enc|encodedcommand)\b/i,
  /\b(chmod|chown)\s+-R\s+[0-7]*\s+\//i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
];

function wordsOf(el) { return el ? [el.label, el.value, el.placeholder, el.kind, el.role].filter(Boolean).join(' ') : ''; }
function isTerminal(app) { return TERMINAL_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
function isChatApp(app) { return CHAT_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
function floorCategory(text) { for (const [cat, re] of FLOOR) if (re.test(text)) return cat; return ''; }

/**
 * @param {object} o
 * @param {object} o.command  parsed planner command `{ cmd, id, text, combo, x, y, app, ... }`
 * @param {object} [o.element] resolved element from the view (`{ label, kind, role, secure, value, placeholder }`)
 * @param {object} [o.app]     `{ name, bundleId }` of the app the action targets
 * @param {object} [o.focused] the focused element of the view (for `type`/`key` without an id)
 * @param {string} [o.request] what the user asked for (names an action → still asks; kept for the card text)
 * @param {string} [o.screenText] rendered view text, scanned for CAPTCHA / code prompts
 * @returns {{verdict:string, rule:string, reason:string, category?:string}}
 */
function decide({ command, element = null, app = null, focused = null, request = '', screenText = '' } = {}) {
  const c = command || {};
  const cmd = String(c.cmd || '');
  const target = element || (cmd === 'type' || cmd === 'key' ? focused : null);
  const words = wordsOf(target);
  const out = (verdict, rule, reason, category) => ({ verdict, rule, reason, category: category || floorCategory(words) || '' });

  if (['see', 'wait', 'say', 'done', 'ask', 'scroll', 'move'].includes(cmd)) return out('allow', 'read-only', 'looks, waits and words never ask');

  // 1. Hand over: a human must do these.
  if (target && target.secure && (cmd === 'type' || cmd === 'press' || cmd === 'click' || cmd === 'double')) return out('handover', 'secure-field', 'That is a password field. Deepdive never fills secrets: the keyboard is yours.', 'credential');
  if (HANDOVER.test(screenText) && (cmd === 'type' || cmd === 'press' || cmd === 'click' || cmd === 'key')) return out('handover', 'captcha-or-code', 'The screen asks for a CAPTCHA or a one-time code. Deepdive stops here for you to answer it.', 'credential');

  // 2. Hard denies: shell lines that would damage the machine or run remote code.
  if (cmd === 'type' && c.text) {
    for (const re of DANGEROUS_SHELL) if (re.test(c.text)) return out('deny', 'dangerous-shell', 'That command could damage this computer or run remote code. Deepdive never types it.', 'shell');
  }

  // 3. Always-confirm combos.
  if (cmd === 'key' && c.combo) {
    const k = String(c.combo).toLowerCase().replace(/\s+/g, '');
    if (/^(cmd|command|meta)\+q$/.test(k)) return out('confirm', 'quit-combo', 'Quit the app?', 'quit');
    if (/^(cmd|command|meta)\+(shift\+)?(delete|backspace)$/.test(k) || /^shift\+(delete|backspace)$/.test(k)) return out('confirm', 'delete-combo', 'Delete with a keyboard shortcut?', 'delete');
    if (/^(cmd|command|meta)\+(return|enter)$/.test(k) && (isChatApp(app) || floorCategory(words) === 'send')) return out('confirm', 'send-combo', 'Send with ⌘↩?', 'send');
    if (/^(return|enter)$/.test(k) && (isChatApp(app) || isTerminal(app))) return out('confirm', 'return-sends', isTerminal(app) ? 'Run this line in the terminal?' : 'Press Return here? In this app that sends.', isTerminal(app) ? 'shell' : 'send');
    if (/^(cmd|command|meta)\+shift\+q$/.test(k) || /^(ctrl|control)\+(cmd|command)\+q$/.test(k)) return out('confirm', 'logout-combo', 'Log out or lock the screen?', 'quit');
  }

  // 4. Anything typed into a terminal asks (one approval per line).
  if (cmd === 'type' && isTerminal(app)) return out('confirm', 'terminal-type', 'Type this into the terminal?', 'shell');
  if (cmd === 'type' && /\n/.test(String(c.text || '')) && (isChatApp(app) || floorCategory(words) === 'send')) return out('confirm', 'newline-sends', 'The text has a line break, which sends in this app. Continue?', 'send');

  // 5. The lexical floor on the target's own words.
  if (['press', 'click', 'double', 'right', 'type'].includes(cmd) && target) {
    const cat = floorCategory(words);
    if (cat) {
      const verb = { send: 'Send or post this?', pay: 'Pay, buy or move money?', delete: 'Delete or remove this?', credential: 'Sign in or enter credentials?', quit: 'Quit, restart or log out?' }[cat];
      return out('confirm', `floor-${cat}`, `${verb} The control says "${String(target.label || target.value || '').slice(0, 60)}".`, cat);
    }
  }
  // 6. A pixel click with no element behind it in a chat or terminal app is a blind click: ask.
  if ((cmd === 'click' || cmd === 'double') && !element && Number.isFinite(c.x) && (isChatApp(app) || isTerminal(app))) return out('confirm', 'blind-click', 'Click at a bare coordinate in this app?', '');

  return out('allow', 'default', '');
}

module.exports = { decide, floorCategory, isTerminal, isChatApp, FLOOR, DANGEROUS_SHELL, HANDOVER };
