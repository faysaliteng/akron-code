// The language tag for dictation (Web Speech API) from the UI's language (round 21, group r3).
// Speech recognition wants a full BCP-47 tag with a region ("de-DE"); the UI locale is often just
// the language ("de"). English keeps the system's own English ("en-GB" stays "en-GB").

const REGION = {
  ar: 'ar-SA', bn: 'bn-IN', de: 'de-DE', en: 'en-US', es: 'es-ES', fr: 'fr-FR', hi: 'hi-IN',
  it: 'it-IT', ja: 'ja-JP', ko: 'ko-KR', nl: 'nl-NL', pl: 'pl-PL', pt: 'pt-BR', ru: 'ru-RU',
  tr: 'tr-TR', uk: 'uk-UA', zh: 'zh-CN',
};

/** 'de' -> 'de-DE', 'zh-CN' -> 'zh-CN', 'pt_BR' -> 'pt-BR', '' -> 'en-US'. */
export function speechLangFor(code) {
  const raw = String(code || '').trim().replace(/_/g, '-');
  if (!raw) return 'en-US';
  const parts = raw.split('-').filter(Boolean);
  const lang = (parts[0] || '').toLowerCase();
  if (!/^[a-z]{2,3}$/.test(lang)) return 'en-US';
  if (parts.length > 1 && /^[A-Za-z]{2}$|^\d{3}$/.test(parts[parts.length - 1])) return `${lang}-${parts[parts.length - 1].toUpperCase()}`;
  return REGION[lang] || lang;
}
