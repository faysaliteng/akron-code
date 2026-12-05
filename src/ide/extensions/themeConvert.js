// VS Code color theme JSON -> Monaco theme (pure; tested in node).

function hex(c) {
  if (typeof c !== 'string') return '';
  const s = c.trim();
  if (/^#[0-9a-f]{3}$/i.test(s)) return '#' + s.slice(1).split('').map((x) => x + x).join('');
  if (/^#[0-9a-f]{4}$/i.test(s)) return '#' + s.slice(1).split('').map((x) => x + x).join('');
  if (/^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)) return s;
  return '';
}

// Monaco tokens (built-in tokenizers) and the TextMate scopes that color them.
const TOKEN_SCOPES = [
  ['comment', ['comment']],
  ['string', ['string']],
  ['string.escape', ['constant.character.escape', 'string']],
  ['regexp', ['string.regexp', 'string']],
  ['keyword', ['keyword.control', 'keyword', 'storage.type', 'storage']],
  ['keyword.flow', ['keyword.control', 'keyword']],
  ['operator', ['keyword.operator', 'keyword']],
  ['delimiter', ['punctuation', 'meta.brace']],
  ['number', ['constant.numeric', 'constant']],
  ['constant', ['constant.language', 'constant']],
  ['type', ['entity.name.type', 'support.type', 'entity.name.class', 'support.class', 'storage.type']],
  ['type.identifier', ['entity.name.type', 'entity.name.class', 'support.class', 'support.type']],
  ['identifier', ['variable.other', 'variable']],
  ['variable', ['variable']],
  ['variable.predefined', ['variable.language', 'support.variable', 'variable']],
  ['predefined', ['support.function', 'entity.name.function', 'support']],
  ['tag', ['entity.name.tag']],
  ['metatag', ['meta.tag', 'entity.name.tag', 'meta.preprocessor']],
  ['attribute.name', ['entity.other.attribute-name']],
  ['attribute.value', ['string.quoted', 'string']],
  ['string.key.json', ['support.type.property-name', 'meta.object-literal.key', 'string']],
  ['string.value.json', ['string']],
  ['annotation', ['meta.decorator', 'entity.name.function.decorator', 'storage.type.annotation']],
];

function scopesOf(entry) {
  const s = entry && entry.scope;
  if (!s) return [];
  return (Array.isArray(s) ? s : String(s).split(',')).map((x) => String(x).trim()).filter(Boolean);
}

/** Best tokenColors setting for a list of wanted scopes (most specific wins). */
function pick(tokenColors, wanted) {
  for (const w of wanted) {
    let best = null; let bestLen = -1;
    for (const e of tokenColors) {
      for (const sc of scopesOf(e)) {
        const plain = sc.split(/\s+/).pop(); // ignore parent selectors ("source.js keyword")
        if ((w === plain || w.startsWith(plain + '.')) && plain.length > bestLen && e.settings) { best = e.settings; bestLen = plain.length; }
      }
    }
    if (best) return best;
  }
  return null;
}

export function vscodeThemeToMonaco(data, uiTheme) {
  const base = uiTheme === 'vs' || uiTheme === 'hc-light' ? (uiTheme === 'hc-light' ? 'hc-light' : 'vs') : (uiTheme === 'hc-black' ? 'hc-black' : 'vs-dark');
  const colors = {};
  for (const [k, v] of Object.entries((data && data.colors) || {})) { const h = hex(v); if (h) colors[k] = h; }
  const tc = Array.isArray(data && data.tokenColors) ? data.tokenColors : [];
  const rules = [];
  const global = tc.find((e) => !e.scope && e.settings);
  if (global && global.settings.foreground && hex(global.settings.foreground)) rules.push({ token: '', foreground: hex(global.settings.foreground).slice(1), background: hex(global.settings.background || '').slice(1) || undefined });
  else if (colors['editor.foreground']) rules.push({ token: '', foreground: colors['editor.foreground'].slice(1) });
  for (const [token, wanted] of TOKEN_SCOPES) {
    const s = pick(tc, wanted);
    if (!s) continue;
    const rule = { token };
    const fg = hex(s.foreground);
    if (fg) rule.foreground = fg.slice(1, 7);
    if (typeof s.fontStyle === 'string' && s.fontStyle.trim()) rule.fontStyle = s.fontStyle.trim();
    if (rule.foreground || rule.fontStyle) rules.push(rule);
  }
  // Raw TextMate scopes too, for languages highlighted by a TextMate grammar (tokens are scope names).
  const seen = new Set(rules.map((r) => r.token));
  for (const e of tc) {
    if (!e || !e.settings) continue;
    for (const sc of scopesOf(e)) {
      const plain = sc.split(/\s+/).pop();
      if (!plain || seen.has(plain) || /[^\w.-]/.test(plain)) continue;
      const fg = hex(e.settings.foreground);
      const rule = { token: plain };
      if (fg) rule.foreground = fg.slice(1, 7);
      if (typeof e.settings.fontStyle === 'string' && e.settings.fontStyle.trim()) rule.fontStyle = e.settings.fontStyle.trim();
      if (rule.foreground || rule.fontStyle) { rules.push(rule); seen.add(plain); }
    }
  }
  if (!colors['editor.background'] && global && hex(global.settings.background)) colors['editor.background'] = hex(global.settings.background);
  return { base, inherit: true, rules, colors };
}


/** Monaco theme name for an extension theme id (shared by monacoSetup and the extension host). */
export function monacoThemeName(id) {
  return 'ext-' + String(id || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 80);
}
