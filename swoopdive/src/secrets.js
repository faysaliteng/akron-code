'use strict';
/**
 * Passwords and one-time codes that the user gives in their own words. SwoopDive types them where they belong, and keeps them
 * out of everything it writes down: the run log, the history, the box and its last message.
 */
const KINDS = ['password', 'passwort', 'kennwort', 'passcode', 'passphrase', 'passwd', 'pwd', 'mot de passe', 'contraseña', 'senha', 'palavra-passe', 'wachtwoord', 'hasło', 'şifre', 'parola', 'пароль', '密码', '密碼', 'パスワード', '비밀번호', 'كلمة المرور', 'كلمة السر', 'পাসওয়ার্ড', 'पासवर्ड',
  'pin(?: code)?', '(?:one[- ]time|verification|security|login|sms|2fa|authentication) code', 'otp'].join('|');
const IS = 'is|ist|lautet|est|es|è|é|to|jest|это|হলো|है';
const SPEAKS = new RegExp(`(?:^|[^\\p{L}])(?:${KINDS})(?![\\p{L}])`, 'iu');
const GIVEN = new RegExp(`((?:^|[^\\p{L}])(?:${KINDS}))(\\s*[:=：]\\s*|\\s+(?:${IS})\\s*:?\\s+|\\s+)(["'“„«]?)([^\\s"'”“»]+)`, 'giu');
const DOTS = '••••';

/** Do these words speak of a password or a code at all? */
const speaks = (words) => SPEAKS.test(String(words || ''));

/** Dots in place of a password: from the history, or read off the screen. */
const covered = (t) => /^[•●∙*]+\s*$/.test(String(t || ''));

/** Does `text` stand in the user's own words, whole? Only then is it theirs to be typed, not something a page or a model came up with. */
function holds(words, text) {
  const w = String(words || ''); const t = String(text || '').replace(/[\r\n]+$/, '');
  if (t.length < 3 || /[\r\n]/.test(t) || covered(t)) return false;
  const part = (c) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (let i = w.indexOf(t); i >= 0; i = w.indexOf(t, i + 1)) if (!part(w[i - 1]) && !part(w[i + t.length])) return true;
  return false;
}

/** The same words with every password and code in them covered; `known`: ones that were typed, covered wherever they stand. */
function hide(words, known = []) {
  let out = String(words == null ? '' : words);
  for (const k of known) if (k && k.length >= 3) out = out.split(k).join(DOTS);
  return out.replace(GIVEN, (all, kind, link, quote, value) => {
    const tail = (/[.,;)]+$/.exec(value) || [''])[0]; const v = tail ? value.slice(0, -tail.length) : value;
    // "the password and sign in" gives none: without "is", ":" or quotes it takes a digit or a sign to look like one.
    const looks = (/\S/.test(link) && !/^\s+to\s+$/i.test(link)) || quote || (v.length >= 4 && /[\d]|[^\p{L}\p{M}\d.,;:!?'’-]/u.test(v));
    return !v || !looks ? all : `${kind}${link}${quote}${DOTS}${tail}`;
  });
}

/** The passwords and codes that stand in these words. */
const given = (words) => [...String(words || '').matchAll(GIVEN)].filter(([all]) => hide(all) !== all).map((m) => m[4].replace(/[.,;)]+$/, ''));

module.exports = { speaks, holds, given, hide, covered, DOTS };
