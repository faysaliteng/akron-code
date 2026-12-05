// contributes.grammars[] fields -> vscode-textmate loadGrammarWithConfiguration options (pure; tested in node).

// vscode-textmate StandardTokenType
const TOKEN_TYPES = { other: 0, comment: 1, string: 2, regex: 3 };

/** loadGrammarWithConfiguration options for one contributed grammar. */
export function grammarConfiguration(g, languageNumber) {
  const embeddedLanguages = {};
  for (const [scope, lang] of Object.entries((g && g.embeddedLanguages) || {})) { const n = languageNumber(lang); if (n) embeddedLanguages[scope] = n; }
  const tokenTypes = {};
  for (const [scope, t] of Object.entries((g && g.tokenTypes) || {})) if (t in TOKEN_TYPES) tokenTypes[scope] = TOKEN_TYPES[t];
  const out = { embeddedLanguages, tokenTypes };
  if (g && g.balancedBracketScopes && g.balancedBracketScopes.length) out.balancedBracketSelectors = g.balancedBracketScopes;
  if (g && g.unbalancedBracketScopes && g.unbalancedBracketScopes.length) out.unbalancedBracketSelectors = g.unbalancedBracketScopes;
  return out;
}
