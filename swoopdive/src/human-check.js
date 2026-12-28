'use strict';
/**
 * "I am not a robot": who answers such a check. The user does, unless they have ticked "Allow SwoopDive to solve
 * CAPTCHAs" in the settings (`humanChecks: true`, `--allow-captcha`). Only the user can turn it on: no tool and no word on the
 * screen does, and the tick itself is a control SwoopDive hands to them. What the AI is told follows the same switch.
 *
 * `onCheck` says whether a step lands on such a check, however its target was found. It only ever makes SwoopDive stop.
 */
const LEFT = 'A check that a person is there ("I am not a robot", reCAPTCHA, hCaptcha) is the user\'s own part: click its checkbox once, SwoopDive then asks the user to do it, waits, and goes on when they have. Never click its pictures, never type its letters and never look for a way around it.';
const OWN = 'A check that a person is there ("I am not a robot", reCAPTCHA, hCaptcha) is yours, the user has allowed it: click its checkbox, then look at the picture and click the tiles it asks for and its verify button.';
/** The instructions as they hold for this user. They are written with the safe sentence in them. */
const checksFor = (text, allowed) => (allowed === true ? String(text).split(LEFT).join(OWN) : String(text));

/** What a person says of themselves there. These words name the check also where they stand beside its box; "CAPTCHA" alone may be any sentence about it. */
const STATES = /not a (?:ro)?bot|\bi(?:'| a)m (?:a )?human|(?:verify|verifying|confirm|prove|check|checking)(?: that| if| whether)? you(?:'| a)re (?:a )?(?:human|not a)|human verification|kein roboter|pas un robot|no soy un robot|non sono un robot|n[ãa]o sou um rob[ôo]|nie jestem robotem|я не робот|robot de[ğg]ilim|geen robot|不是机器人|不是機器人|ロボットではありません|로봇이 아닙니다|لست (?:برنامج )?روبوت|रोबोट नहीं|রোবট নই/i;
const HUMAN_CHECK = new RegExp(`captcha|${STATES.source}`, 'i');
// The words over the pictures of a check, the names its frames carry, and where these come from.
const OVER = /select all (?:the )?(?:images|squares|pictures|tiles)|click each image|w[äa]hlen sie alle (?:bilder|felder)|s[ée]lectionnez toutes les (?:images|cases)|selecciona(?:r)? todas las (?:im[áa]genes|casillas)|seleziona tutt[ei] (?:le immagini|i riquadri)|selecione todas as imagens|выберите все (?:изображения|квадраты)|选择(?:所有|包含)|すべて選択/i;
const FRAME = /^\W*(?:re|h)?captcha\W*$|captcha\b.{0,60}\b(?:challenge|widget|expires|checkbox)|(?:challenge|widget|checkbox)\b.{0,60}captcha|security challenge/i;
const FROM = /^https?:\/\/(?:[^/]*\.)?(?:(?:google\.com|recaptcha\.net)\/recaptcha\/|hcaptcha\.com\/|challenges\.cloudflare\.com\/|arkoselabs\.com\/|funcaptcha\.com\/|geetest\.com\/)/i;

const plain = (t) => String(t || '').replace(/[\u2018\u2019\u00b4\u0060]/g, "'").replace(/\s+/g, ' ').trim(); const count = (t) => (t ? t.split(' ').length : 0);
const kindOf = (e) => `${e.kind || ''} ${String(e.role || '').replace(/^AX/, '').replace(/([a-z])([A-Z])/g, '$1 $2')}`.toLowerCase();
const LINK = /\blink\b/; const TEXT = /\btext\b(?! ?(?:field|area|view))/; const PAGE = /web ?area|\bdocument\b/; const HOLDS = /\b(?:group|canvas|frame|pane|unknown|custom|element|image|graphic|layout area)\b/;
/** What is no control of a page, whatever its words are: a title, an entry of a list or a menu, a tab, a whole window, a field for long texts or to search in. */
const NEVER = /\b(?:link|heading|menu|menu item|menu bar item|tab|tab button|row|cell|window|scroll area|tool ?bar|outline|list|table|text ?area|text ?view|search field|article|paragraph)\b|web ?area|\bdocument\b/;
const CONTROL = /button|check ?box|radio|switch|toggle|field|combo|pop ?-?up|slider|\blink\b|\btab\b|menu/;
/** The name that a control has of its own. A box without one tells only whether it is ticked. */
const nameOf = (e) => { const t = plain(`${e.label || ''} ${e.placeholder && e.placeholder !== e.label ? e.placeholder : ''}`); return /^(?:[01]|true|false|on|off)$/i.test(t) ? '' : t; };
/** A control of such a check. A link that only speaks of it ("What is reCAPTCHA?") is an ordinary link, and so is a sentence about it. */
const isCheck = (e) => { if (!e) return false; const k = kindOf(e); const t = nameOf(e); return !!t && !NEVER.test(k) && !/^\S+\.\w{2,4}$/.test(t) && (TEXT.test(k) ? count(t) < 10 && STATES.test(t) : count(t) < 15 ? HUMAN_CHECK.test(t) : STATES.test(t) && /check ?box/.test(k)); };

const holds = (f, p, by = 0) => !!f && !!p && p.x >= f.x - by && p.x <= f.x + f.w + by && p.y >= f.y - by && p.y <= f.y + f.h + by; const size = (e) => e.frame.w * e.frame.h;
const small = (f) => f.w <= 700 && f.h <= 800; // the frame of the check, not a whole page that speaks of one
const same = (a, b) => !!a && !!b && ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 3);
/** Does one of these points lie inside such a check? Its tiles have no words of their own, so what stands around them decides. */
function nearCheck(elements, points) {
  const all = (Array.isArray(elements) ? elements : []).filter((e) => e && e.frame); const pages = all.filter((e) => PAGE.test(kindOf(e)));
  const around = all.filter((e) => { const k = kindOf(e); const t = plain(`${e.label || ''} ${e.value || ''}`.slice(0, 400)); return (OVER.test(t) && (TEXT.test(k) || /heading/.test(k))) || (small(e.frame) && FRAME.test(t) && (PAGE.test(k) ? pages.some((q) => q !== e && size(q) > size(e) && holds(q.frame, { x: e.frame.x + e.frame.w / 2, y: e.frame.y + e.frame.h / 2 })) : HOLDS.test(k))); });
  return around.length > 0 && (points || []).filter(Boolean).some((p) => around.some((e) => { const f = e.frame; const k = kindOf(e); return holds(f, p) || (!HOLDS.test(k) && !PAGE.test(k) && p.y > f.y && p.y - f.y <= 560 && Math.abs(p.x - (f.x + f.w / 2)) <= 260); }));
}
/** The frames of such checks among the raw nodes of a window, for the list of its controls: they are told by no element of that list. `outer(n)`: does it stand in another page? */
const framesOf = (nodes, outer) => nodes.filter((n) => Number(n.w) > 0 && Number(n.h) > 0 && small(n) && /^AX(?:WebArea|Group|ScrollArea|Image|Canvas|Unknown)$/.test(n.role) && (FROM.test(n.url || '') || FRAME.test(plain(`${n.title || ''} ${n.desc || ''}`))) && (n.role !== 'AXWebArea' || outer(n)));

/** The words that stand beside a point or a box without a name, in the same line: those behind it first. */
function beside(texts, box) {
  const y = box.y + box.h / 2; const line = texts.filter((t) => Math.abs(t.y + t.h / 2 - y) <= Math.max(10, t.h / 2)); const next = (gap) => line.map((t) => ({ t, d: gap(t) })).filter((x) => x.d >= -6 && x.d <= 48).sort((a, b) => a.d - b.d)[0];
  return ((next((t) => t.x - box.x - box.w) || next((t) => box.x - t.x - t.w) || {}).t || {}).text || '';
}
const states = (t) => count(plain(t)) < 12 && STATES.test(plain(t));
/** The AI speaks of something near it, not of the check itself. */
const NEAR = /\b(?:above|below|under|close|dismiss|about|info\w*|help|article|result|link|tab|privacy|terms)\b/i;
/**
 * @param {object} o
 * @param {object} [o.element]  what lies under the point, or has the keyboard
 * @param {object} [o.meant]    the control that the command named, as the list of the window tells it
 * @param {string[]} [o.said]   the AI's own words for its target, and what was read there
 * @param {Array}  [o.points]   where the step lands: a click its point, a drag both ends, a key the middle of what has the keyboard
 * @param {object} [o.view]     the window as it was last looked at (ax-snapshot.js)
 * @param {Array}  [o.lines]    the words that were read in the picture `{ text, x, y, w, h }`
 */
function onCheck({ element: el = null, meant = null, said = [], points = [], view = null, lines = [] } = {}) {
  if (el && LINK.test(kindOf(el))) return false;
  const list = ((view && view.elements) || []).filter((e) => e && e.frame && e.frame.w > 0 && !e.off); const paged = list.some((e) => e.page); const outside = (e) => paged && !!e && e.page !== true; // of the browser itself: a tab, a bookmark
  const twin = el && el.frame ? list.find((e) => same(e.frame, el.frame) && nameOf(e) === nameOf(el)) || null : null; if ((isCheck(el) && !outside(twin)) || (isCheck(meant) && !outside(meant))) return true;
  const own = !!el && !!nameOf(el) && !HOLDS.test(kindOf(el).replace(/image|graphic/g, '')) && !PAGE.test(kindOf(el)) && !/window/.test(kindOf(el)); const elsewhere = own && !!twin && twin.check !== true; let other = own;
  for (const p of points.filter(Boolean)) {
    if (!elsewhere && ((view && view.checks) || []).some((f) => holds(f, p))) return true; if (nearCheck(list.filter((e) => !outside(e)), [p])) return true; if (own && CONTROL.test(kindOf(el))) continue;
    // The smallest thing with a name around the point is what is pressed there: the check, or something else that has nothing to do with it.
    const here = list.filter((e) => holds(e.frame, p) && ((CONTROL.test(kindOf(e)) && nameOf(e)) || isCheck(e))).sort((a, b) => size(a) - size(b))[0]; if (here) { if (isCheck(here) && !outside(here)) return true; other = true; continue; } if (own) continue;
    const box = [el, ...list].filter((e) => e && e.frame && e.frame.w > 0 && e.frame.h <= 60 && e.frame.w <= 90 && holds(e.frame, p)).map((e) => e.frame).sort((a, b) => a.w * a.h - b.w * b.h)[0] || { x: p.x, y: p.y, w: 0, h: 0 };
    const texts = list.filter((e) => TEXT.test(kindOf(e))).map((e) => ({ text: e.label || e.value, ...e.frame })); if (states(beside(texts, box)) || states(beside(lines, box)) || lines.some((l) => states(l.text) && holds(l, p, 4))) return true;
  }
  return !other && [].concat(said).map(plain).some((t) => !!t && count(t) < 25 && HUMAN_CHECK.test(t) && !(NEAR.test(t) && !/check ?box|tick/i.test(t)));
}
/** Is there such a check anywhere in this window? Asked where nobody can tell what has the keyboard. */
const anyCheck = (view) => { const list = ((view && view.elements) || []).filter((e) => e && !e.off); const paged = list.some((e) => e.page); return !!view && ((view.checks || []).length > 0 || list.some((e) => (!paged || e.page) && isCheck(e))); };
module.exports = { LEFT, OWN, checksFor, HUMAN_CHECK, isCheck, nearCheck, onCheck, anyCheck, framesOf };
