// What the voice settings mean, in one place for the window, the composer and the settings page.

/** 'local': on this computer, live (the default; an older 'auto' means the same now). 'gateway': the provider's endpoint, after you stop. */
export const voiceEngineOf = (s) => ((s && s.voiceEngine) === 'gateway' ? 'gateway' : 'local');

/** The language you speak: 'de', or '' when the recogniser finds out by itself. 'en-US' was the old default, set for people who never chose it. */
export const voiceLangOf = (s) => { const l = String((s && s.voiceLang) || ''); return l === 'en-US' ? '' : l.toLowerCase().split(/[-_]/)[0]; };

/** Languages to choose from, in their own names; '' (find out by itself) comes first in the list on the page. */
export const VOICE_LANGS = [
  ['en', 'English'], ['de', 'Deutsch'], ['fr', 'Français'], ['es', 'Español'], ['it', 'Italiano'], ['pt', 'Português'], ['nl', 'Nederlands'], ['pl', 'Polski'], ['ru', 'Русский'], ['uk', 'Українська'], ['tr', 'Türkçe'],
  ['ar', 'العربية'], ['hi', 'हिन्दी'], ['bn', 'বাংলা'], ['zh', '中文'], ['ja', '日本語'], ['ko', '한국어'], ['sv', 'Svenska'], ['da', 'Dansk'], ['fi', 'Suomi'], ['cs', 'Čeština'], ['el', 'Ελληνικά'], ['ro', 'Română'], ['hu', 'Magyar'], ['id', 'Bahasa Indonesia'], ['vi', 'Tiếng Việt'], ['th', 'ไทย'], ['fa', 'فارسی'],
];

export const CALL_NAME = 'Akron';
/** The settings the voice service works with (electron/voice/service.js clean()). The standby is off until it is turned on. */
export const servicePatch = (s) => ({
  model: String((s && s.voiceModel) || ''), lang: voiceLangOf(s), wake: !!(s && s.voiceWake === true) && voiceEngineOf(s) === 'local', name: String((s && s.voiceName) || CALL_NAME),
  speaker: String((s && s.voiceSpeaker) || 'F5'), speed: Number(s && s.voiceSpeed) || 1,
});
/** The model that knows this language: the quick one for European languages, the exact one for the others. */
const QUICK = new Set(['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'sv', 'da', 'fi', 'cs', 'el', 'ro', 'hu', 'bg', 'hr', 'et', 'lv', 'lt', 'mt', 'sk', 'sl']);
export const modelForLang = (lang) => (!lang || QUICK.has(String(lang).toLowerCase().split(/[-_]/)[0]) ? 'quick' : 'precise');
