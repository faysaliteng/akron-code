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

// A checkout, payment or billing page (URL or title): the lexical floor asks before anything is pressed there.
const CHECKOUT_RE = /checkout|payment|billing|\/pay\b|\bpay\b|purchase|order\/confirm|cart\/review|subscribe|wallet|invoice/i;
const TERMINAL_APPS = /\b(terminal|iterm|iterm2|warp|ghostty|kitty|alacritty|hyper|wezterm|tabby|rio|powershell|pwsh|command prompt|windows command processor|cmd|conhost|console window host|git bash|mintty|putty|mobaxterm)\b/i;
const CHAT_APPS = /\b(mail|messages|slack|discord|telegram|whatsapp|signal|teams|zoom|outlook|spark|airmail|mimestream|skype|wechat|line|messenger|x|twitter|mastodon|bluesky|linkedin)\b/i;

// The lexical floor: a control whose own label says one of these always asks.
const FLOOR = [
  ['send', /\b(send|reply|reply all|forward|submit|post|publish|tweet|share|invite)\b/i],
  ['pay', /\b(pay|buy|purchase|checkout|check out|place order|order now|subscribe|donate|transfer|withdraw|deposit|confirm payment|add to cart|complete purchase|upgrade plan)\b/i],
  ['delete', /\b(delete|remove|trash|erase|empty trash|uninstall|move to bin|discard|clear all|reset|wipe|format|revoke|unsubscribe|cancel subscription|deactivate|close account)\b/i],
  ['credential', /\b(password|passcode|sign in|log in|login|signin|authenticate|verify identity|security code|2fa|two-factor|one-time|otp|passkey|credit card|card number|cvv|iban|routing|ssn|social security)\b/i],
  ['quit', /\b(quit|force quit|shut down|restart|log out|sleep)\b/i],
];
// Round 21: the floor in the other languages Akron ships (and Polish). Latin words match as whole words
// (Unicode-aware), CJK by substring. A German "Senden" or a Chinese 发送 asks like "Send" does.
const LOCAL_FLOOR = {
  send: ['senden', 'absenden', 'antworten', 'allen antworten', 'weiterleiten', 'veröffentlichen', 'teilen', 'posten', 'einreichen',
    'enviar', 'responder', 'reenviar', 'publicar', 'compartir', 'envoyer', 'répondre', 'transférer', 'publier', 'partager', 'soumettre',
    'wyślij', 'wysłać', 'odpowiedz', 'przekaż', 'opublikuj', 'udostępnij', 'إرسال', 'أرسل', 'ارسال', 'نشر', 'مشاركة',
    'পাঠান', 'পাঠাও', 'প্রকাশ', 'শেয়ার', 'भेजें', 'भेजो', 'भेजना', 'प्रकाशित', 'साझा', '发送', '回复', '转发', '发布', '分享', '提交', '發送', '傳送'],
  pay: ['bezahlen', 'zahlen', 'kaufen', 'jetzt kaufen', 'zur kasse', 'bestellen', 'kostenpflichtig bestellen', 'abonnieren', 'überweisen', 'spenden',
    'pagar', 'comprar', 'realizar pedido', 'suscribirse', 'transferir', 'donar', 'payer', 'acheter', 'commander', "s'abonner", 'virement', 'faire un don',
    'zapłać', 'zapłacić', 'kup', 'kupuję', 'kup teraz', 'zamów', 'zamawiam', 'subskrybuj', 'przelew', 'ادفع', 'دفع', 'شراء', 'اشتر', 'اطلب', 'اشتراك', 'تحويل',
    'পেমেন্ট', 'কিনুন', 'অর্ডার', 'भुगतान', 'खरीदें', 'ऑर्डर', '支付', '付款', '购买', '購買', '下单', '订阅', '转账', '结账', '結帳'],
  delete: ['löschen', 'entfernen', 'papierkorb', 'leeren', 'deinstallieren', 'zurücksetzen', 'kündigen', 'eliminar', 'borrar', 'papelera', 'vaciar',
    'desinstalar', 'restablecer', 'supprimer', 'effacer', 'corbeille', 'vider', 'désinstaller', 'réinitialiser', 'usuń', 'usunąć', 'kosz', 'opróżnij',
    'odinstaluj', 'حذف', 'احذف', 'إزالة', 'مسح', 'মুছুন', 'মুছে ফেলুন', 'সরান', 'हटाएं', 'हटाएँ', 'मिटाएं', 'डिलीट', '删除', '刪除', '移除', '清空', '卸载', '废纸篓', '重置'],
  credential: ['anmelden', 'einloggen', 'passwort', 'kennwort', 'iniciar sesión', 'contraseña', 'connexion', 'se connecter', 'mot de passe',
    'zaloguj', 'hasło', 'تسجيل الدخول', 'كلمة المرور', 'সাইন ইন', 'লগ ইন', 'পাসওয়ার্ড', 'साइन इन', 'लॉग इन', 'पासवर्ड', '登录', '登入', '密码', '密碼', '验证码'],
  quit: ['beenden', 'neu starten', 'abmelden', 'ausschalten', 'salir', 'reiniciar', 'apagar', 'cerrar sesión', 'quitter', 'redémarrer', 'éteindre',
    'déconnexion', 'se déconnecter', 'zakończ', 'uruchom ponownie', 'wyloguj', 'wyłącz', 'إنهاء', 'خروج', 'إعادة التشغيل', 'প্রস্থান', 'লগ আউট', 'लॉग आउट', '退出', '重新启动', '关机', '注销'],
};
const LETTER = '[\\p{L}\\p{M}]';
function localRe(words) {
  const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const cjk = words.filter((w) => /[\u3400-\u9fff]/.test(w));
  const rest = words.filter((w) => !/[\u3400-\u9fff]/.test(w));
  const parts = [];
  if (rest.length) parts.push(`(?<!${LETTER})(?:${rest.map(esc).join('|')})(?!${LETTER})`);
  if (cjk.length) parts.push(`(?:${cjk.map(esc).join('|')})`);
  return new RegExp(parts.join('|'), 'iu');
}
const LOCAL_FLOOR_RE = Object.fromEntries(Object.entries(LOCAL_FLOOR).map(([k, v]) => [k, localRe(v)]));
const BROWSER_APPS = /\b(safari|chrome|chromium|firefox|edge|brave|arc|opera|vivaldi|orion|zen|webkit|akron browser)\b/i;

const HANDOVER = /\b(captcha|i'?m not a robot|verification code|one-time code|enter the code|authenticator|touch id|face id)\b/i;
const DANGEROUS_SHELL = [
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node)\b/i,
  /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(\/|~|\$HOME|\*)/i,
  /(^|[\s;&|])(sudo\s+)?(mkfs\b|diskutil\s+erase|dd\s+if=|format\s+[a-z]:|shred\b|wipefs\b)/i,
  /\b(sudo\s+)?(launchctl\s+unload|csrutil|spctl\s+--master-disable|defaults\s+write\s+.*Firewall|setenforce\s+0)\b/i,
  /powershell[^\n]*\s-(enc|encodedcommand)\b/i,
  /\b(chmod|chown)\s+-R\s+[0-7]*\s+\//i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  // Windows: whole drives and profiles, remote code, the shields.
  /\b(remove-item|ri|del|erase|rd|rmdir)\b(?=[^\n]*\s[-/](recurse|r|s)\b)[^\n]*\s["']?([a-z]:\\?(\*|users\b|windows\b)?|~|\$home|\$env:userprofile|%userprofile%|\*)["']?(\s|$)/i,
  /\b(irm|iwr|curl|wget|invoke-(restmethod|webrequest)|downloadstring)\b[^\n]*\|\s*(iex|invoke-expression)\b|\b(iex|invoke-expression)\b[^\n]*\b(irm|iwr|invoke-(restmethod|webrequest)|downloadstring)\b/i,
  /\bset-mppreference\b[^\n]*-disable|\bvssadmin\s+delete\b|\bbcdedit\s+\/(set|delete)\b|\breg\s+delete\s+hk(lm|ey_local_machine)\b|\bdiskpart\b|\bcipher\s+\/w\b|\b(clear-disk|format-volume)\b|netsh\s+advfirewall\s+set\s+\w+\s+state\s+off/i,
];

// What stands inside a text box is content, not what the control is for (a terminal's "Last login" is no sign-in).
const HOLDS_TEXT = /text ?(area|field|view)|AXText(Area|Field)|web ?area/i;
function wordsOf(el) { return el ? [el.label, HOLDS_TEXT.test(`${el.kind || ''} ${el.role || ''}`) ? '' : el.value, el.placeholder, el.kind, el.role].filter(Boolean).join(' ') : ''; }
function isTerminal(app) { return TERMINAL_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
function isChatApp(app) { return CHAT_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
function isBrowser(app) { return !!(app && app.kind === 'web') || BROWSER_APPS.test(String((app && (app.name || app.bundleId)) || app || '')); }
/** The web surface's page: a checkout page (URL or title) asks before anything is typed or pressed on it. */
function isCheckoutPage(app) {
  if (!app || app.kind !== 'web') return false;
  return CHECKOUT_RE.test(`${app.url || ''}\n${app.title || ''}`.toLowerCase());
}
function floorCategory(text) {
  for (const [cat, re] of FLOOR) if (re.test(text)) return cat;
  const t = String(text || '');
  for (const [cat] of FLOOR) if (LOCAL_FLOOR_RE[cat] && LOCAL_FLOOR_RE[cat].test(t)) return cat;
  return '';
}

/**
 * `open` only ever names an installed app (its name or bundle id), never a path, a file URL, a URL
 * scheme (smb:, vscode:, …) or anything with a path step: /usr/bin/open would run or mount those.
 */
function isSafeAppTarget(name) {
  const t = String(name == null ? '' : name).trim();
  if (!t || t.length > 120) return false;
  if (/[\/\\~:]|\.\.|[\x00-\x1f\x7f]|^[-.]/.test(t)) return false;
  return true;
}

/** The control under a screen point: the smallest element whose frame holds it. */
function elementAt(elements, x, y) {
  let best = null;
  for (const e of Array.isArray(elements) ? elements : []) {
    const f = e && e.frame;
    if (!f || !(f.w > 0) || !(f.h > 0)) continue;
    if (x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h && (!best || f.w * f.h < best.frame.w * best.frame.h)) best = e;
  }
  return best;
}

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
function decide({ command, element = null, app = null, focused = null, request = '', screenText = '', elements = null, focusKnown = null } = {}) {
  const c = command || {};
  const cmd = String(c.cmd || '');
  const pixel = (cmd === 'click' || cmd === 'double' || cmd === 'right') && !element && Number.isFinite(c.x) && Number.isFinite(c.y);
  // A bare coordinate is judged by the control under it, like an id is.
  const hit = pixel ? elementAt(elements, c.x, c.y) : null;
  const target = element || hit || (cmd === 'type' || cmd === 'key' ? focused : null);
  const words = wordsOf(target);
  const out = (verdict, rule, reason, category) => ({ verdict, rule, reason, category: category || floorCategory(words) || '' });

  if (['see', 'wait', 'say', 'done', 'ask', 'scroll', 'move'].includes(cmd)) return out('allow', 'read-only', 'looks, waits and words never ask');

  // 0a. `goto` opens a web page in Akron's own browser: http(s) only, and the Browser pane's own URL rules apply there.
  if (cmd === 'goto') {
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(String(c.url || ''))) return out('deny', 'goto-target', 'goto takes an http(s) address only.', 'open');
    return out('allow', 'goto-page', '', 'open');
  }

  // 0. `open` names an app, nothing else (the loop then asks for that app's grant).
  if (cmd === 'open') {
    if (!isSafeAppTarget(c.app)) return out('deny', 'open-target', 'Deepdive opens apps by name only, never a file, a folder or a link.', 'open');
    return out('allow', 'open-app', '', 'open');
  }

  // 1. Hand over: a human must do these.
  const keyCombo = cmd === 'key' ? String(c.combo || '').toLowerCase().replace(/\s+/g, '') : '';
  const harmlessKey = /^(shift\+)?tab$|^(escape|esc)$/.test(keyCombo);
  if (target && target.secure && (cmd === 'type' || cmd === 'press' || cmd === 'click' || cmd === 'double' || cmd === 'right' || (cmd === 'key' && !harmlessKey))) return out('handover', 'secure-field', 'That is a password field. Deepdive never fills secrets: the keyboard is yours.', 'credential');
  if (HANDOVER.test(screenText) && (cmd === 'type' || cmd === 'press' || cmd === 'click' || cmd === 'key')) return out('handover', 'captcha-or-code', 'The screen asks for a CAPTCHA or a one-time code. Deepdive stops here for you to answer it.', 'credential');

  // 2. Hard denies: shell lines that would damage the machine or run remote code.
  if (cmd === 'type' && c.text) {
    for (const re of DANGEROUS_SHELL) if (re.test(c.text)) return out('deny', 'dangerous-shell', 'That command could damage this computer or run remote code. Deepdive never types it.', 'shell');
  }

  // 3. Always-confirm combos.
  if (cmd === 'key' && c.combo) {
    const k = String(c.combo).toLowerCase().replace(/\s+/g, '');
    if (/^(cmd|command|meta|ctrl|control)\+q$|^alt\+f4$/.test(k)) return out('confirm', 'quit-combo', 'Quit the app?', 'quit');
    if (/^(cmd|command|meta)\+(shift\+)?(delete|backspace)$/.test(k) || /^((ctrl|control)\+)?shift\+(delete|backspace)$/.test(k) || (/^(ctrl\+d|del|delete)$/.test(k) && /^(file|windows) explorer$/i.test(String((app && app.name) || '')))) return out('confirm', 'delete-combo', 'Delete with a keyboard shortcut?', 'delete');
    if (/^(cmd|command|meta|ctrl|control)\+(return|enter)$/.test(k) && (isChatApp(app) || floorCategory(words) === 'send')) return out('confirm', 'send-combo', 'Send with ⌘↩?', 'send');
    if (/^(return|enter)$/.test(k) && (isChatApp(app) || isTerminal(app))) return out('confirm', 'return-sends', isTerminal(app) ? 'Run this line in the terminal?' : 'Press Return here? In this app that sends.', isTerminal(app) ? 'shell' : 'send');
    if (/^(cmd|command|meta)\+shift\+q$/.test(k) || /^(ctrl|control)\+(cmd|command)\+q$/.test(k) || /^(win|windows|super|meta)\+l$/.test(k)) return out('confirm', 'logout-combo', 'Log out or lock the screen?', 'quit');
  }

  // 3b. Return, Enter or Space act on the focused control: its own words decide, as for a press. In a
  // browser, Return submits the page's form (webmail, checkout) unless the focus is a search or address field.
  if (cmd === 'key' && /^(return|enter|space)$/.test(keyCombo)) {
    const cat = floorCategory(words);
    if (cat) return out('confirm', `key-floor-${cat}`, `Press ${keyCombo} on "${String((target && (target.label || target.placeholder)) || '').slice(0, 60)}"?`, cat);
    if (keyCombo !== 'space' && isBrowser(app) && !(target && /search|address|url|find|location|suche|buscar|recherche|szukaj|搜索|بحث|खोज|খুঁজ/i.test(`${target.kind || ''} ${target.label || ''} ${target.placeholder || ''}`))) {
      return out('confirm', 'browser-return', 'Press Return in this page? That can submit a form, send or pay.', 'send');
    }
  }
  // 3a. A web page that is a checkout (URL or title says so): every press and every typed field asks (the
  // browser bot's checkout guard, kept for the web surface).
  if (isCheckoutPage(app) && ['press', 'click', 'double', 'type'].includes(cmd)) return out('confirm', 'checkout-page', 'This page looks like a checkout. Continue here?', 'pay');
  // 3b2. The page's own human gate (login wall, CAPTCHA, 2FA) from the browser bot's detector: hand over.
  if (app && app.kind === 'web' && app.gate && (app.gate.captcha || app.gate.twoFactor || app.gate.kind === 'captcha' || app.gate.kind === '2fa') && ['press', 'click', 'type', 'key'].includes(cmd)) return out('handover', 'page-gate', 'The page asks for a CAPTCHA or a code. Deepdive stops here for you to answer it.', 'credential');
  // 3c. Typing with no idea where the focus is: ask (the text could land in a password or send field).
  if ((cmd === 'type' && !element && !focused && focusKnown === false)) return out('confirm', 'focus-unknown', 'Deepdive cannot tell which field has focus. Type there anyway?', '');

  // 4. Anything typed into a terminal asks (one approval per line).
  if (cmd === 'type' && isTerminal(app)) return out('confirm', 'terminal-type', 'Type this into the terminal?', 'shell');
  if (cmd === 'type' && /\n/.test(String(c.text || '')) && (isChatApp(app) || floorCategory(words) === 'send')) return out('confirm', 'newline-sends', 'The text has a line break, which sends in this app. Continue?', 'send');

  // 5. The lexical floor on the target's own words.
  if (['press', 'click', 'double', 'right', 'type'].includes(cmd) && target && !pixel) {
    const cat = floorCategory(words);
    if (cat) {
      const verb = { send: 'Send or post this?', pay: 'Pay, buy or move money?', delete: 'Delete or remove this?', credential: 'Sign in or enter credentials?', quit: 'Quit, restart or log out?' }[cat];
      return out('confirm', `floor-${cat}`, `${verb} The control says "${String(target.label || target.value || '').slice(0, 60)}".`, cat);
    }
  }
  // 5b. The same floor for a bare coordinate, on the control under it.
  if (pixel && hit) {
    const cat = floorCategory(words);
    if (cat) return out('confirm', `floor-${cat}`, `The point is on "${String(hit.label || hit.value || '').slice(0, 60)}". Continue?`, cat);
  }
  // 6. A pixel click with no element behind it is a blind click: ask, in every app.
  if (pixel && !hit) return out('confirm', 'blind-click', 'Click at a bare coordinate with no known control under it?', '');

  return out('allow', 'default', '');
}

module.exports = { decide, floorCategory, isTerminal, isChatApp, isBrowser, isCheckoutPage, isSafeAppTarget, elementAt, FLOOR, LOCAL_FLOOR, DANGEROUS_SHELL, HANDOVER };
