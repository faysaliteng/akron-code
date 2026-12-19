// TextMate grammars from VS Code extensions -> Monaco tokens, using VS Code's
// own tokenizer (vscode-textmate + the Oniguruma regex engine as WASM).
// Loaded lazily, only when an enabled extension brings a grammar for a
// language (extensionHost.js decides which languages). Tokens are full
// TextMate scopes ("keyword.control.yaml"), which theme rules match by prefix.
// Injection grammars (contributes.grammars[].injectTo) are handed to the
// registry via getInjections; embeddedLanguages / tokenTypes / bracket scopes
// go to loadGrammarWithConfiguration as in VS Code.
import { Registry, INITIAL, parseRawGrammar } from 'vscode-textmate';
import * as onig from 'vscode-oniguruma';
import { grammarConfiguration } from './grammarConfig.js';

let onigLib = null;
function loadOnig() {
  if (!onigLib) {
    // The app loads from file://, where fetch() cannot read files: the main
    // process reads the WASM from node_modules and sends the bytes.
    onigLib = window.autobot.ideExtOnigWasm()
      .then((bytes) => onig.loadWASM(bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes).buffer))
      .then(() => ({ createOnigScanner: (s) => new onig.OnigScanner(s), createOnigString: (s) => new onig.OnigString(s) }));
  }
  return onigLib;
}

class TMState {
  constructor(ruleStack) { this.ruleStack = ruleStack; }
  clone() { return new TMState(this.ruleStack); }
  equals(o) { return o instanceof TMState && (o.ruleStack === this.ruleStack || Boolean(this.ruleStack && this.ruleStack.equals(o.ruleStack))); }
}

/** Register grammars for `languages` (Set of language ids). Returns the number applied. */
export async function registerGrammars(monaco, grammars, languages, disposables, errors, injections = {}) {
  // Last grammar for a language wins (VS Code: later contributions override).
  const byLang = new Map();
  for (const g of grammars || []) if (g && g.language && languages.has(g.language)) byLang.set(g.language, g);
  const wanted = [...byLang.values()];
  if (!wanted.length) return 0;
  const byScope = new Map((grammars || []).filter((g) => g && g.scopeName).map((g) => [g.scopeName, g]));
  const langIds = monaco.languages.getLanguages().map((l) => l.id);
  const languageNumber = (id) => { const i = langIds.indexOf(id); return i >= 0 ? i + 1 : 0; };
  const registry = new Registry({
    onigLib: loadOnig(),
    loadGrammar: async (scopeName) => {
      const g = byScope.get(scopeName);
      return g ? parseRawGrammar(g.content, g.path) : null;
    },
    getInjections: (scopeName) => (injections && injections[scopeName]) || [],
  });
  let n = 0;
  for (const g of wanted) {
    try {
      const grammar = await registry.loadGrammarWithConfiguration(g.scopeName, languageNumber(g.language), grammarConfiguration(g, languageNumber));
      if (!grammar) continue;
      disposables.push(monaco.languages.setTokensProvider(g.language, {
        getInitialState: () => new TMState(INITIAL),
        tokenize(line, state) {
          const r = grammar.tokenizeLine(line, state.ruleStack, 500);
          return { endState: new TMState(r.ruleStack), tokens: r.tokens.map((t) => ({ startIndex: t.startIndex, scopes: t.scopes[t.scopes.length - 1] })) };
        },
      }));
      n++;
    } catch (e) {
      errors.push(`${g.extension || g.scopeName}: grammar — ${e.message || e}`);
    }
  }
  return n;
}
