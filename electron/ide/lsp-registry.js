'use strict';
/**
 * Declarative language-server registry for the IDE.
 *
 *   REGISTRY: langId -> [{ id, name, bin, args, installCmd, rootPatterns, initOptions?, settings? }]
 *
 * Servers are listed in preference order; the first one whose binary resolves is used.
 * Binaries resolve from (in order) the workspace node_modules/.bin (only once the folder approved its language tools,
 * project-trust kind 'lsp': a cloned repository's own script must not run just because a file was opened), PATH, Akron's own
 * ~/.autobot/lsp-servers (node_modules/.bin, bin, venv), then well-known tool dirs
 * (Homebrew, ~/go/bin, ~/.cargo/bin, ...) because GUI apps get a short PATH on macOS.
 *
 * `installCmd` is data only. Nothing in this module runs it: buildInstallPlan() turns it
 * into argv steps, and electron/dep-manager.js executes them only when the user clicks
 * Install (Settings → Runtimes, or the IDE palette's "Install Language Server").
 *
 * installCmd kinds:
 *   { kind: 'npm', packages: [...] }    npm install --prefix ~/.autobot/lsp-servers
 *   { kind: 'go', module }              go install (GOBIN=~/.autobot/lsp-servers/bin)
 *   { kind: 'pip', packages: [...] }    venv at ~/.autobot/lsp-servers/venv
 *   { kind: 'gem', packages: [...] }    gem install --install-dir lsp-servers/gems --bindir lsp-servers/bin
 *   { kind: 'dotnet', tool }            dotnet tool install --tool-path lsp-servers/bin
 *   { kind: 'brew', formula }           brew install
 *   { kind: 'rustup', component }       rustup component add
 *   { kind: 'exec', cmd, args }         a fixed command (ghcup, coursier, opam, ...)
 *   { kind: 'manual', hint, url }       no 1-click install; show the hint
 * or a per-platform map { darwin, linux, win32, default } of the above.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const INSTALL_KINDS = new Set(['npm', 'go', 'pip', 'gem', 'dotnet', 'brew', 'rustup', 'exec', 'manual']);

// ---- Shared server definitions (one server can serve several languages) ----

const JS_ROOTS = ['tsconfig.json', 'jsconfig.json', 'package.json'];

const S = {
  tsls: {
    id: 'typescript-language-server', name: 'TypeScript Language Server', bin: 'typescript-language-server', args: ['--stdio'],
    installCmd: { kind: 'npm', packages: ['typescript-language-server', 'typescript'] }, rootPatterns: JS_ROOTS,
  },
  vtsls: {
    id: 'vtsls', name: 'vtsls', bin: 'vtsls', args: ['--stdio'],
    installCmd: { kind: 'npm', packages: ['@vtsls/language-server', 'typescript'] }, rootPatterns: JS_ROOTS,
  },
  clangd: {
    id: 'clangd', name: 'clangd', bin: 'clangd', args: ['--background-index'],
    installCmd: {
      darwin: { kind: 'brew', formula: 'llvm' },
      linux: { kind: 'manual', hint: 'Install clangd with your package manager, e.g. `sudo apt install clangd`.', url: 'https://clangd.llvm.org/installation' },
      default: { kind: 'manual', hint: 'Install LLVM (includes clangd).', url: 'https://clangd.llvm.org/installation' },
    },
    rootPatterns: ['compile_commands.json', 'compile_flags.txt', '.clangd', 'CMakeLists.txt', 'meson.build', 'Makefile'],
  },
  html: {
    id: 'vscode-html-language-server', name: 'HTML Language Server', bin: 'vscode-html-language-server', args: ['--stdio'],
    installCmd: { kind: 'npm', packages: ['vscode-langservers-extracted'] }, rootPatterns: ['package.json'],
    initOptions: { provideFormatter: true },
  },
  css: {
    id: 'vscode-css-language-server', name: 'CSS Language Server', bin: 'vscode-css-language-server', args: ['--stdio'],
    installCmd: { kind: 'npm', packages: ['vscode-langservers-extracted'] }, rootPatterns: ['package.json'],
    initOptions: { provideFormatter: true },
  },
  json: {
    id: 'vscode-json-language-server', name: 'JSON Language Server', bin: 'vscode-json-language-server', args: ['--stdio'],
    installCmd: { kind: 'npm', packages: ['vscode-langservers-extracted'] }, rootPatterns: ['package.json'],
    initOptions: { provideFormatter: true },
  },
};

// ---- Languages ----
// extensions / filenames map files to the language; aliases are Monaco language ids;
// lspIds overrides the LSP `languageId` per extension (e.g. .tsx -> typescriptreact).

const LANGUAGES = {
  typescript: {
    name: 'TypeScript', extensions: ['.ts', '.mts', '.cts', '.tsx'], aliases: ['typescript', 'typescriptreact'],
    lspIds: { '.tsx': 'typescriptreact' }, servers: [S.tsls, S.vtsls],
  },
  javascript: {
    name: 'JavaScript', extensions: ['.js', '.mjs', '.cjs', '.jsx'], aliases: ['javascript', 'javascriptreact'],
    lspIds: { '.jsx': 'javascriptreact' }, servers: [S.tsls, S.vtsls],
  },
  python: {
    name: 'Python', extensions: ['.py', '.pyw', '.pyi'], aliases: ['python'],
    servers: [
      { id: 'pyright', name: 'Pyright', bin: 'pyright-langserver', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['pyright'] },
        rootPatterns: ['pyproject.toml', 'pyrightconfig.json', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'] },
      { id: 'basedpyright', name: 'basedpyright', bin: 'basedpyright-langserver', args: ['--stdio'], installCmd: { kind: 'pip', packages: ['basedpyright'] },
        rootPatterns: ['pyproject.toml', 'pyrightconfig.json', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'] },
      { id: 'pylsp', name: 'python-lsp-server', bin: 'pylsp', args: [], installCmd: { kind: 'pip', packages: ['python-lsp-server'] },
        rootPatterns: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Pipfile'] },
    ],
  },
  go: {
    name: 'Go', extensions: ['.go'], aliases: ['go'],
    servers: [{ id: 'gopls', name: 'gopls', bin: 'gopls', args: ['serve'], installCmd: { kind: 'go', module: 'golang.org/x/tools/gopls@latest' }, rootPatterns: ['go.work', 'go.mod'] }],
  },
  rust: {
    name: 'Rust', extensions: ['.rs'], aliases: ['rust'],
    servers: [{ id: 'rust-analyzer', name: 'rust-analyzer', bin: 'rust-analyzer', args: [], installCmd: { kind: 'rustup', component: 'rust-analyzer' }, rootPatterns: ['Cargo.toml', 'rust-project.json'] }],
  },
  c: { name: 'C', extensions: ['.c', '.h'], aliases: ['c'], servers: [S.clangd] },
  cpp: { name: 'C++', extensions: ['.cpp', '.cc', '.cxx', '.c++', '.hpp', '.hh', '.hxx', '.ipp'], aliases: ['cpp'], servers: [S.clangd] },
  'objective-c': { name: 'Objective-C', extensions: ['.m', '.mm'], aliases: ['objective-c'], lspIds: { '.mm': 'objective-cpp' }, servers: [S.clangd] },
  java: {
    name: 'Java', extensions: ['.java'], aliases: ['java'],
    servers: [{ id: 'jdtls', name: 'Eclipse JDT LS', bin: 'jdtls', args: ['-data', '${cacheDir}/jdtls/${rootHash}'],
      installCmd: { darwin: { kind: 'brew', formula: 'jdtls' }, linux: { kind: 'brew', formula: 'jdtls' }, default: { kind: 'manual', hint: 'Download Eclipse JDT LS and put `jdtls` on PATH.', url: 'https://github.com/eclipse-jdtls/eclipse.jdt.ls' } },
      rootPatterns: ['pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', '.project'] }],
  },
  csharp: {
    name: 'C#', extensions: ['.cs', '.csx'], aliases: ['csharp'],
    servers: [{ id: 'csharp-ls', name: 'csharp-ls', bin: 'csharp-ls', args: [], installCmd: { kind: 'dotnet', tool: 'csharp-ls' }, rootPatterns: ['*.sln', '*.slnx', '*.csproj', 'global.json'] }],
  },
  php: {
    name: 'PHP', extensions: ['.php', '.phtml'], aliases: ['php'],
    servers: [
      { id: 'intelephense', name: 'Intelephense', bin: 'intelephense', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['intelephense'] }, rootPatterns: ['composer.json', '.git'] },
      { id: 'phpactor', name: 'Phpactor', bin: 'phpactor', args: ['language-server'], installCmd: { kind: 'brew', formula: 'phpactor' }, rootPatterns: ['composer.json', '.phpactor.json'] },
    ],
  },
  ruby: {
    name: 'Ruby', extensions: ['.rb', '.rake', '.gemspec', '.ru'], filenames: ['Gemfile', 'Rakefile', 'Guardfile'], aliases: ['ruby'],
    servers: [
      { id: 'ruby-lsp', name: 'Ruby LSP', bin: 'ruby-lsp', args: [], installCmd: { kind: 'gem', packages: ['ruby-lsp'] }, rootPatterns: ['Gemfile', '.ruby-version'] },
      { id: 'solargraph', name: 'Solargraph', bin: 'solargraph', args: ['stdio'], installCmd: { kind: 'gem', packages: ['solargraph'] }, rootPatterns: ['Gemfile', '.solargraph.yml'] },
    ],
  },
  swift: {
    name: 'Swift', extensions: ['.swift'], aliases: ['swift'],
    servers: [{ id: 'sourcekit-lsp', name: 'SourceKit-LSP', bin: 'sourcekit-lsp', args: [],
      installCmd: { kind: 'manual', hint: 'SourceKit-LSP ships with Xcode / the Swift toolchain (`xcode-select --install` on macOS).', url: 'https://www.swift.org/install/' },
      rootPatterns: ['Package.swift', '*.xcodeproj', '*.xcworkspace', 'compile_commands.json'] }],
  },
  kotlin: {
    name: 'Kotlin', extensions: ['.kt', '.kts'], aliases: ['kotlin'],
    servers: [{ id: 'kotlin-language-server', name: 'Kotlin Language Server', bin: 'kotlin-language-server', args: [],
      installCmd: { darwin: { kind: 'brew', formula: 'kotlin-language-server' }, linux: { kind: 'brew', formula: 'kotlin-language-server' }, default: { kind: 'manual', hint: 'Download kotlin-language-server and put it on PATH.', url: 'https://github.com/fwcd/kotlin-language-server/releases' } },
      rootPatterns: ['settings.gradle.kts', 'settings.gradle', 'build.gradle.kts', 'build.gradle', 'pom.xml'] }],
  },
  lua: {
    name: 'Lua', extensions: ['.lua'], aliases: ['lua'],
    servers: [{ id: 'lua-language-server', name: 'LuaLS', bin: 'lua-language-server', args: [],
      installCmd: { darwin: { kind: 'brew', formula: 'lua-language-server' }, linux: { kind: 'brew', formula: 'lua-language-server' }, default: { kind: 'manual', hint: 'Download LuaLS and put `lua-language-server` on PATH.', url: 'https://luals.github.io/#install' } },
      rootPatterns: ['.luarc.json', '.luarc.jsonc', '.stylua.toml', 'stylua.toml'] }],
  },
  shell: {
    name: 'Bash / Shell', extensions: ['.sh', '.bash', '.zsh', '.ksh'], filenames: ['.bashrc', '.zshrc', '.bash_profile', '.profile'], aliases: ['shell', 'sh', 'bash'],
    lspIds: { '*': 'shellscript' },
    servers: [{ id: 'bash-language-server', name: 'Bash Language Server', bin: 'bash-language-server', args: ['start'], installCmd: { kind: 'npm', packages: ['bash-language-server'] }, rootPatterns: [] }],
  },
  yaml: {
    name: 'YAML', extensions: ['.yaml', '.yml'], aliases: ['yaml'],
    servers: [{ id: 'yaml-language-server', name: 'YAML Language Server', bin: 'yaml-language-server', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['yaml-language-server'] }, rootPatterns: [],
      settings: { yaml: { validate: true, hover: true, completion: true, format: { enable: true } } } }],
  },
  json: { name: 'JSON', extensions: ['.json', '.jsonc', '.json5'], aliases: ['json', 'jsonc'], lspIds: { '.jsonc': 'jsonc' }, servers: [S.json] },
  html: { name: 'HTML', extensions: ['.html', '.htm', '.xhtml'], aliases: ['html'], servers: [S.html] },
  css: { name: 'CSS', extensions: ['.css'], aliases: ['css'], servers: [S.css] },
  scss: { name: 'SCSS', extensions: ['.scss', '.sass'], aliases: ['scss'], servers: [S.css] },
  less: { name: 'Less', extensions: ['.less'], aliases: ['less'], servers: [S.css] },
  vue: {
    name: 'Vue', extensions: ['.vue'], aliases: ['vue'],
    servers: [{ id: 'vue-language-server', name: 'Vue Language Server', bin: 'vue-language-server', args: ['--stdio'],
      installCmd: { kind: 'npm', packages: ['@vue/language-server@2', 'typescript'] }, rootPatterns: ['vite.config.ts', 'vite.config.js', 'nuxt.config.ts', 'package.json'],
      initOptions: { typescript: { tsdk: '${tsdk}' }, vue: { hybridMode: false } } }],
  },
  svelte: {
    name: 'Svelte', extensions: ['.svelte'], aliases: ['svelte'],
    servers: [{ id: 'svelte-language-server', name: 'Svelte Language Server', bin: 'svelteserver', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['svelte-language-server', 'typescript'] }, rootPatterns: ['svelte.config.js', 'svelte.config.mjs', 'package.json'] }],
  },
  astro: {
    name: 'Astro', extensions: ['.astro'], aliases: ['astro'],
    servers: [{ id: 'astro-language-server', name: 'Astro Language Server', bin: 'astro-ls', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['@astrojs/language-server', 'typescript'] },
      rootPatterns: ['astro.config.mjs', 'astro.config.ts', 'package.json'], initOptions: { typescript: { tsdk: '${tsdk}' } } }],
  },
  dockerfile: {
    name: 'Dockerfile', extensions: ['.dockerfile', '.containerfile'], filenames: ['Dockerfile', 'Containerfile'], aliases: ['dockerfile'],
    servers: [{ id: 'dockerfile-language-server', name: 'Dockerfile Language Server', bin: 'docker-langserver', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['dockerfile-language-server-nodejs'] }, rootPatterns: [] }],
  },
  terraform: {
    name: 'Terraform', extensions: ['.tf', '.tfvars'], aliases: ['terraform', 'hcl'],
    servers: [{ id: 'terraform-ls', name: 'terraform-ls', bin: 'terraform-ls', args: ['serve'],
      installCmd: { darwin: { kind: 'brew', formula: 'hashicorp/tap/terraform-ls' }, linux: { kind: 'brew', formula: 'hashicorp/tap/terraform-ls' }, default: { kind: 'manual', hint: 'Download terraform-ls and put it on PATH.', url: 'https://github.com/hashicorp/terraform-ls/releases' } },
      rootPatterns: ['.terraform', '.terraform.lock.hcl'] }],
  },
  zig: {
    name: 'Zig', extensions: ['.zig', '.zon'], aliases: ['zig'],
    servers: [{ id: 'zls', name: 'ZLS', bin: 'zls', args: [],
      installCmd: { darwin: { kind: 'brew', formula: 'zls' }, linux: { kind: 'brew', formula: 'zls' }, default: { kind: 'manual', hint: 'Download ZLS matching your Zig version.', url: 'https://github.com/zigtools/zls/releases' } },
      rootPatterns: ['build.zig', 'zls.json'] }],
  },
  elixir: {
    name: 'Elixir', extensions: ['.ex', '.exs', '.heex'], aliases: ['elixir'],
    servers: [{ id: 'elixir-ls', name: 'ElixirLS', bin: 'elixir-ls', args: [],
      installCmd: { darwin: { kind: 'brew', formula: 'elixir-ls' }, linux: { kind: 'brew', formula: 'elixir-ls' }, default: { kind: 'manual', hint: 'Download ElixirLS and put `elixir-ls` on PATH.', url: 'https://github.com/elixir-lsp/elixir-ls/releases' } },
      rootPatterns: ['mix.exs'] }],
  },
  haskell: {
    name: 'Haskell', extensions: ['.hs', '.lhs'], aliases: ['haskell'],
    servers: [{ id: 'haskell-language-server', name: 'Haskell Language Server', bin: 'haskell-language-server-wrapper', args: ['--lsp'],
      installCmd: { kind: 'exec', cmd: 'ghcup', args: ['install', 'hls'] },
      rootPatterns: ['hie.yaml', 'stack.yaml', 'cabal.project', '*.cabal', 'package.yaml'] }],
  },
  scala: {
    name: 'Scala', extensions: ['.scala', '.sc', '.sbt', '.mill'], aliases: ['scala'],
    servers: [{ id: 'metals', name: 'Metals', bin: 'metals', args: [],
      installCmd: { kind: 'exec', cmd: 'cs', args: ['install', 'metals'] },
      rootPatterns: ['build.sbt', 'build.sc', 'build.mill', '.scala-build', 'pom.xml'] }],
  },
  dart: {
    name: 'Dart', extensions: ['.dart'], aliases: ['dart'],
    servers: [{ id: 'dart-language-server', name: 'Dart Analysis Server', bin: 'dart', args: ['language-server', '--protocol=lsp'],
      installCmd: { kind: 'manual', hint: 'The Dart language server ships with the Dart / Flutter SDK.', url: 'https://dart.dev/get-dart' },
      rootPatterns: ['pubspec.yaml'] }],
  },
  toml: {
    name: 'TOML', extensions: ['.toml'], filenames: ['Cargo.lock'], aliases: ['toml'],
    servers: [{ id: 'taplo', name: 'Taplo', bin: 'taplo', args: ['lsp', 'stdio'], installCmd: { kind: 'npm', packages: ['@taplo/cli'] }, rootPatterns: ['.taplo.toml', 'taplo.toml'] }],
  },
  markdown: {
    name: 'Markdown', extensions: ['.md', '.markdown', '.mdx'], aliases: ['markdown', 'mdx'],
    servers: [{ id: 'marksman', name: 'Marksman', bin: 'marksman', args: ['server'],
      installCmd: { darwin: { kind: 'brew', formula: 'marksman' }, linux: { kind: 'brew', formula: 'marksman' }, default: { kind: 'manual', hint: 'Download marksman and put it on PATH.', url: 'https://github.com/artempyanykh/marksman/releases' } },
      rootPatterns: ['.marksman.toml'] }],
  },
  sql: {
    name: 'SQL', extensions: ['.sql', '.psql', '.mysql'], aliases: ['sql', 'mysql', 'pgsql'],
    servers: [
      { id: 'sqls', name: 'sqls', bin: 'sqls', args: [], installCmd: { kind: 'go', module: 'github.com/sqls-server/sqls@latest' }, rootPatterns: ['.sqls.yml', 'config.yml'] },
      { id: 'sql-language-server', name: 'sql-language-server', bin: 'sql-language-server', args: ['up', '--method', 'stdio'], installCmd: { kind: 'npm', packages: ['sql-language-server'] }, rootPatterns: ['.sqllsrc.json'] },
    ],
  },
  graphql: {
    name: 'GraphQL', extensions: ['.graphql', '.gql'], aliases: ['graphql'],
    servers: [{ id: 'graphql-lsp', name: 'GraphQL Language Service', bin: 'graphql-lsp', args: ['server', '-m', 'stream'], installCmd: { kind: 'npm', packages: ['graphql-language-service-cli', 'graphql'] },
      rootPatterns: ['.graphqlrc', '.graphqlrc.yml', '.graphqlrc.json', 'graphql.config.js', 'graphql.config.ts', 'package.json'] }],
  },
  prisma: {
    name: 'Prisma', extensions: ['.prisma'], aliases: ['prisma'],
    servers: [{ id: 'prisma-language-server', name: 'Prisma Language Server', bin: 'prisma-language-server', args: ['--stdio'], installCmd: { kind: 'npm', packages: ['@prisma/language-server'] }, rootPatterns: ['package.json'] }],
  },
  elm: {
    name: 'Elm', extensions: ['.elm'], aliases: ['elm'],
    servers: [{ id: 'elm-language-server', name: 'Elm Language Server', bin: 'elm-language-server', args: [], installCmd: { kind: 'npm', packages: ['@elm-tooling/elm-language-server'] }, rootPatterns: ['elm.json'] }],
  },
  ocaml: {
    name: 'OCaml', extensions: ['.ml', '.mli'], aliases: ['ocaml'],
    servers: [{ id: 'ocamllsp', name: 'ocaml-lsp', bin: 'ocamllsp', args: [], installCmd: { kind: 'exec', cmd: 'opam', args: ['install', '-y', 'ocaml-lsp-server'] }, rootPatterns: ['dune-project', 'dune-workspace', '*.opam'] }],
  },
  nix: {
    name: 'Nix', extensions: ['.nix'], aliases: ['nix'],
    servers: [{ id: 'nil', name: 'nil', bin: 'nil', args: [], installCmd: { kind: 'exec', cmd: 'nix', args: ['profile', 'install', 'nixpkgs#nil'] }, rootPatterns: ['flake.nix', 'default.nix', 'shell.nix'] }],
  },
  erlang: {
    name: 'Erlang', extensions: ['.erl', '.hrl'], filenames: ['rebar.config'], aliases: ['erlang'],
    servers: [{ id: 'erlang-ls', name: 'Erlang LS', bin: 'erlang_ls', args: [],
      installCmd: { darwin: { kind: 'brew', formula: 'erlang_ls' }, linux: { kind: 'brew', formula: 'erlang_ls' }, default: { kind: 'manual', hint: 'Build Erlang LS and put `erlang_ls` on PATH.', url: 'https://erlang-ls.github.io/' } },
      rootPatterns: ['rebar.config', 'erlang.mk', 'erlang_ls.config'] }],
  },
  clojure: {
    name: 'Clojure', extensions: ['.clj', '.cljs', '.cljc', '.edn'], aliases: ['clojure'],
    servers: [{ id: 'clojure-lsp', name: 'clojure-lsp', bin: 'clojure-lsp', args: [],
      installCmd: { darwin: { kind: 'brew', formula: 'clojure-lsp/brew/clojure-lsp-native' }, linux: { kind: 'brew', formula: 'clojure-lsp/brew/clojure-lsp-native' }, default: { kind: 'manual', hint: 'Download clojure-lsp and put it on PATH.', url: 'https://clojure-lsp.io/installation/' } },
      rootPatterns: ['deps.edn', 'project.clj', 'shadow-cljs.edn', 'bb.edn'] }],
  },
  gleam: {
    name: 'Gleam', extensions: ['.gleam'], aliases: ['gleam'],
    servers: [{ id: 'gleam', name: 'Gleam LSP', bin: 'gleam', args: ['lsp'],
      installCmd: { darwin: { kind: 'brew', formula: 'gleam' }, linux: { kind: 'brew', formula: 'gleam' }, default: { kind: 'manual', hint: 'Install Gleam (the LSP is built in).', url: 'https://gleam.run/getting-started/installing/' } },
      rootPatterns: ['gleam.toml'] }],
  },
  xml: {
    name: 'XML', extensions: ['.xml', '.xsd', '.xsl', '.xslt', '.svg', '.plist'], aliases: ['xml'],
    servers: [{ id: 'lemminx', name: 'LemMinX', bin: 'lemminx', args: [],
      installCmd: { kind: 'manual', hint: 'Download the LemMinX native binary and put `lemminx` on PATH.', url: 'https://github.com/redhat-developer/vscode-xml/releases' },
      rootPatterns: [] }],
  },
  // Install / launch commands below checked against each project's README on 2026-11-29.
  // R: https://github.com/REditorSupport/languageserver (install.packages("languageserver"); R --no-echo -e languageserver::run()).
  // bin is the R interpreter, so "resolved" means R is installed; the package itself installs on Install.
  r: {
    name: 'R', extensions: ['.r', '.rmd'], filenames: ['.rprofile'], aliases: ['r'],
    lspIds: { '.rmd': 'rmd' },
    servers: [{ id: 'r-languageserver', name: 'R languageserver', bin: 'R', args: ['--no-echo', '-e', 'languageserver::run()'],
      installCmd: { kind: 'exec', cmd: 'R', args: ['--no-echo', '-e', 'install.packages("languageserver", repos = "https://cloud.r-project.org")'] },
      rootPatterns: ['DESCRIPTION', '*.Rproj', 'renv.lock', '.lintr'] }],
  },
  // Julia: https://github.com/julia-vscode/LanguageServer.jl (Pkg.add("LanguageServer"); julia -e "using LanguageServer; runserver()").
  julia: {
    name: 'Julia', extensions: ['.jl'], aliases: ['julia'],
    servers: [{ id: 'julia-languageserver', name: 'LanguageServer.jl', bin: 'julia', args: ['--startup-file=no', '--history-file=no', '-e', 'using LanguageServer; runserver()'],
      installCmd: { kind: 'exec', cmd: 'julia', args: ['-e', 'using Pkg; Pkg.add("LanguageServer")'] },
      rootPatterns: ['Project.toml', 'JuliaProject.toml', 'Manifest.toml'] }],
  },
  // Nim: https://github.com/nim-lang/langserver (nimble install -g nimlangserver; LSP over stdio is the default mode).
  nim: {
    name: 'Nim', extensions: ['.nim', '.nims'], aliases: ['nim'],
    servers: [{ id: 'nimlangserver', name: 'nimlangserver', bin: 'nimlangserver', args: [],
      installCmd: { kind: 'exec', cmd: 'nimble', args: ['install', '-g', 'nimlangserver'] },
      rootPatterns: ['*.nimble', 'nim.cfg', 'config.nims'] }],
  },
  // CMake: https://github.com/neocmakelsp/neocmakelsp (cargo install neocmakelsp; `neocmakelsp stdio`),
  //        https://github.com/regen100/cmake-language-server (pip install cmake-language-server).
  cmake: {
    name: 'CMake', extensions: ['.cmake'], filenames: ['CMakeLists.txt'], aliases: ['cmake'],
    servers: [
      { id: 'neocmakelsp', name: 'neocmakelsp', bin: 'neocmakelsp', args: ['stdio'],
        installCmd: { kind: 'exec', cmd: 'cargo', args: ['install', 'neocmakelsp'] }, rootPatterns: ['CMakePresets.json', 'CMakeLists.txt'] },
      { id: 'cmake-language-server', name: 'cmake-language-server', bin: 'cmake-language-server', args: [],
        installCmd: { kind: 'pip', packages: ['cmake-language-server'] }, rootPatterns: ['CMakePresets.json', 'CMakeLists.txt'],
        initOptions: { buildDirectory: 'build' } },
    ],
  },
  // Protocol Buffers: https://github.com/bufbuild/buf (brew install bufbuild/buf/buf) +
  //   https://buf.build/docs/reference/cli/buf/lsp/serve/ (`buf lsp serve`, stdio by default);
  //   https://github.com/coder3101/protols (cargo install protols; stdio is the default transport).
  proto: {
    name: 'Protocol Buffers', extensions: ['.proto'], aliases: ['proto', 'protobuf'],
    servers: [
      { id: 'buf', name: 'Buf Language Server', bin: 'buf', args: ['lsp', 'serve'],
        installCmd: { darwin: { kind: 'brew', formula: 'bufbuild/buf/buf' }, linux: { kind: 'brew', formula: 'bufbuild/buf/buf' }, default: { kind: 'manual', hint: 'Install the Buf CLI and put `buf` on PATH.', url: 'https://buf.build/docs/cli/installation/' } },
        rootPatterns: ['buf.yaml', 'buf.work.yaml', 'buf.gen.yaml'] },
      { id: 'protols', name: 'protols', bin: 'protols', args: [],
        installCmd: { kind: 'exec', cmd: 'cargo', args: ['install', 'protols'] }, rootPatterns: ['protols.toml'] },
    ],
  },
};

/** The declarative registry: langId -> ordered server candidates. */
const REGISTRY = Object.freeze(Object.fromEntries(Object.entries(LANGUAGES).map(([id, l]) => [id, l.servers])));

const EXT_TO_LANG = new Map();
const FILENAME_TO_LANG = new Map();
const ALIAS_TO_LANG = new Map();
for (const [id, l] of Object.entries(LANGUAGES)) {
  for (const e of l.extensions || []) if (!EXT_TO_LANG.has(e)) EXT_TO_LANG.set(e, id);
  for (const f of l.filenames || []) FILENAME_TO_LANG.set(f.toLowerCase(), id);
  ALIAS_TO_LANG.set(id, id);
  for (const a of l.aliases || []) if (!ALIAS_TO_LANG.has(a)) ALIAS_TO_LANG.set(a, id);
}

function listLanguages() { return Object.keys(LANGUAGES); }

/** Every distinct server, with the languages it serves. */
function listServers() {
  const byId = new Map();
  for (const [langId, servers] of Object.entries(REGISTRY)) {
    for (const s of servers) {
      if (!byId.has(s.id)) byId.set(s.id, { ...s, languages: [] });
      byId.get(s.id).languages.push(langId);
    }
  }
  return [...byId.values()];
}

function findServerById(serverId) {
  for (const servers of Object.values(REGISTRY)) {
    const hit = servers.find((s) => s.id === serverId);
    if (hit) return hit;
  }
  return null;
}

/** Registry language for a file (by name / extension first), else for a Monaco language id. */
function normalizeLanguage(language, filePath) {
  if (filePath) {
    const base = path.basename(String(filePath).replace(/\\/g, '/'));
    const lower = base.toLowerCase();
    if (FILENAME_TO_LANG.has(lower)) return FILENAME_TO_LANG.get(lower);
    if (/^(docker|container)file(\..+)?$/i.test(base)) return 'dockerfile';
    const ext = path.extname(lower);
    if (ext && EXT_TO_LANG.has(ext)) return EXT_TO_LANG.get(ext);
  }
  const l = String(language || '').toLowerCase();
  return ALIAS_TO_LANG.get(l) || null;
}

/** The LSP `languageId` to put in textDocument/didOpen. */
function lspLanguageIdFor(langId, filePath) {
  const l = LANGUAGES[langId];
  if (!l) return langId || 'plaintext';
  const ext = filePath ? path.extname(String(filePath)).toLowerCase() : '';
  if (l.lspIds && ext && l.lspIds[ext]) return l.lspIds[ext];
  if (l.lspIds && l.lspIds['*']) return l.lspIds['*'];
  return langId;
}

// ---- Binary resolution ----

function defaultLspRoot() {
  return process.env.AKRON_LSP_ROOT || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'lsp-servers');
}

function lspRootDirs(lspRoot, platform = process.platform) {
  return [
    path.join(lspRoot, 'node_modules', '.bin'),
    path.join(lspRoot, 'bin'),
    path.join(lspRoot, 'venv', platform === 'win32' ? 'Scripts' : 'bin'),
  ];
}

/**
 * The language servers inside the app (scripts/vendor-lsp.js), where a build carries them; else parts.js fetches them:
 * TypeScript/JavaScript, Pyright, HTML/CSS/JSON. Searched after the project's,
 * PATH and ~/.autobot/lsp-servers, so a version the user installed wins; on a
 * new computer they work at once, offline, on the app's own Node.
 */
function bundledLspRoots() {
  if (process.env.AKRON_BUNDLED_LSP_ROOT === '') return [];
  const roots = [];
  if (process.env.AKRON_BUNDLED_LSP_ROOT) roots.push(process.env.AKRON_BUNDLED_LSP_ROOT);
  if (process.resourcesPath) roots.push(path.join(process.resourcesPath, 'lsp-servers'));
  roots.push(path.join(require('../paths').sourceVendor(), 'lsp-servers')); // running from source
  return roots;
}

function bundledLspBinDir() {
  for (const r of bundledLspRoots()) {
    const d = path.join(r, 'node_modules', '.bin');
    try { if (fs.statSync(d).isDirectory()) return d; } catch (_) {}
  }
  return '';
}

/** The app's own (above) and the ones fetched on this computer (parts.js), each laid out like an npm install. */
function shippedLspBinDirs() {
  const fetched = process.env.AKRON_BUNDLED_LSP_ROOT === '' ? [] : require('../parts').serverRoots();
  return [bundledLspBinDir(), ...fetched.map((r) => path.join(r, 'node_modules', '.bin'))].filter(Boolean);
}

/**
 * Native servers shipped in the app (rust-analyzer, clangd, jdtls, gopls...):
 * each sits in lsp-servers/bin/<name>/, and manifest-installed.json (written by
 * scripts/vendor-lsp.js) says which sub-folder holds its binary. Same roots
 * and same "user's own install wins" rule as the npm ones.
 */
function bundledNativeBinDirs() {
  for (const r of bundledLspRoots()) {
    let m = null;
    try { m = JSON.parse(fs.readFileSync(path.join(r, 'manifest-installed.json'), 'utf8')); } catch (_) { continue; }
    const out = [];
    for (const rec of (m && m.native) || []) {
      if (!rec || typeof rec.binDir !== 'string') continue;
      const d = path.resolve(r, rec.binDir);
      if (!d.startsWith(path.resolve(r) + path.sep)) continue; // stay inside the bundle
      try { if (fs.statSync(d).isDirectory()) out.push(d); } catch (_) {}
    }
    return out;
  }
  return [];
}

/** Well-known per-tool install dirs; GUI apps on macOS do not inherit the shell PATH. */
function wellKnownDirs(platform = process.platform, home = os.homedir()) {
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return [
      path.join(appData, 'npm'), path.join(home, 'go', 'bin'), path.join(home, '.cargo', 'bin'),
      path.join(home, '.dotnet', 'tools'), path.join(home, 'scoop', 'shims'), path.join(local, 'Coursier', 'data', 'bin'),
      path.join(home, 'AppData', 'Roaming', 'Python', 'Scripts'), path.join(home, '.nimble', 'bin'),
    ];
  }
  const dirs = [
    '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
    path.join(home, 'go', 'bin'), path.join(home, '.cargo', 'bin'), path.join(home, '.local', 'bin'),
    path.join(home, '.dotnet', 'tools'), path.join(home, '.ghcup', 'bin'), path.join(home, '.nix-profile', 'bin'),
    path.join(home, '.local', 'share', 'coursier', 'bin'), path.join(home, '.pub-cache', 'bin'), path.join(home, '.bun', 'bin'),
    path.join(home, '.nimble', 'bin'), path.join(home, '.juliaup', 'bin'),
  ];
  if (platform === 'darwin') {
    dirs.push(
      path.join(home, 'Library', 'Application Support', 'Coursier', 'bin'),
      '/opt/homebrew/opt/llvm/bin', '/usr/local/opt/llvm/bin', '/Library/Developer/CommandLineTools/usr/bin',
    );
  }
  return dirs;
}

function realOrSelf(p) { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } }
function isInside(child, dir) {
  const rel = path.relative(dir, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Did the user approve this folder's OWN language tools (project-trust kind 'lsp': node_modules/.bin servers,
 * node_modules/typescript, a Pyright venv), exactly as they are now? Another approval (hooks, an MCP server) does not
 * count. opts.trusted (bool or fn) overrides, for tests.
 */
function folderTrusted(cwd, opts = {}) {
  if (!cwd) return false;
  if (typeof opts.trusted === 'function') return Boolean(opts.trusted(cwd));
  if (opts.trusted !== undefined) return Boolean(opts.trusted);
  try { return require('../project-trust').isLspApproved(cwd); } catch (_) { return false; }
}

// ---- What the workspace itself would hand a language server (project-trust kind 'lsp') ----

function statEntry(file, rel) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return null;
    return { path: rel, size: st.size, mtime: Math.floor(st.mtimeMs) };
  } catch (_) { return null; }
}

/** [{ name, path, size, mtime }] for each registry server binary found in <cwd>/node_modules/.bin. */
function workspaceBinaries(cwd) {
  const dir = path.join(cwd, 'node_modules', '.bin');
  const out = [];
  const names = new Set();
  for (const servers of Object.values(REGISTRY)) for (const sv of servers) names.add(sv.bin);
  for (const bin of [...names].sort()) {
    for (const ext of ['', '.cmd', '.exe', '.bat']) {
      const e = statEntry(path.join(dir, bin + ext), `node_modules/.bin/${bin}${ext}`);
      if (e) { out.push({ name: bin, ...e }); break; }
    }
  }
  return out;
}

/** The TypeScript folder (lib/) of the workspace when it holds one the servers could load, with sizes and times. */
function workspaceTypescript(cwd) {
  const lib = path.join(cwd, 'node_modules', 'typescript', 'lib');
  const files = ['tsserver.js', 'tsserverlibrary.js', 'typescript.js', '_tsserver.js'].map((n) => statEntry(path.join(lib, n), `node_modules/typescript/lib/${n}`)).filter(Boolean);
  if (!files.length) return null;
  let version = '';
  try { version = String(JSON.parse(fs.readFileSync(path.join(cwd, 'node_modules', 'typescript', 'package.json'), 'utf8')).version || ''); } catch (_) {}
  return { version, files };
}

/** A pyrightconfig.json / pyproject.toml [tool.pyright] that names a virtual environment (Pyright runs its interpreter). */
function workspacePythonVenv(cwd) {
  const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
  try {
    const t = fs.readFileSync(path.join(cwd, 'pyrightconfig.json'), 'utf8');
    if (/"(venv|venvPath|pythonPath)"\s*:/.test(t)) return { file: 'pyrightconfig.json', sha256: sha(t) };
  } catch (_) {}
  try {
    const t = fs.readFileSync(path.join(cwd, 'pyproject.toml'), 'utf8');
    const m = /^\s*\[tool\.pyright\]([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m.exec(t);
    if (m && /^\s*(venv|venvPath|pythonPath)\s*=/m.test(m[1])) return { file: 'pyproject.toml', sha256: sha(m[1]) };
  } catch (_) {}
  return null;
}

/** { binaries, typescript, python } (each absent when the folder has none), or null when it has nothing to approve. */
function workspaceLspProbe(cwd) {
  if (!cwd) return null;
  const root = path.resolve(String(cwd));
  const binaries = workspaceBinaries(root);
  const typescript = workspaceTypescript(root);
  const python = workspacePythonVenv(root);
  if (!binaries.length && !typescript && !python) return null;
  const out = {};
  if (binaries.length) out.binaries = binaries;
  if (typescript) out.typescript = typescript;
  if (python) out.python = python;
  return out;
}

/**
 * Ordered binary search dirs: workspace node_modules/.bin, PATH, ~/.autobot/lsp-servers, well-known dirs.
 * opts: { env, lspRoot, platform, home, extraDirs }
 */
function searchDirs(cwd, opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const lspRoot = opts.lspRoot || defaultLspRoot();
  const out = [];
  if (cwd && folderTrusted(cwd, opts)) out.push(path.join(cwd, 'node_modules', '.bin'));
  const pathVar = env.PATH || env.Path || '';
  if (pathVar) out.push(...pathVar.split(platform === 'win32' ? ';' : path.delimiter));
  out.push(...lspRootDirs(lspRoot, platform));
  if (opts.wellKnown !== false) out.push(...wellKnownDirs(platform, opts.home || os.homedir()));
  if (Array.isArray(opts.extraDirs)) out.push(...opts.extraDirs);
  if (opts.bundled !== false) out.push(...bundledNativeBinDirs(), ...shippedLspBinDirs());
  const seen = new Set();
  return out.filter((d) => d && !seen.has(d) && seen.add(d));
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (_) { return false; }
}

/**
 * What one question about language servers needs to know, read once: is the folder trusted, which folders to search and
 * which names each of them holds. Hunt 65: lspStatus asks for about 50 languages, and a stat for every folder, name and
 * extension was some 13,000 file calls on the main thread on Windows, a frozen window at the first switch to the IDE.
 * Good for ONE call (nothing here is kept or refreshed); pass it on as opts.lookup.
 */
function createLookup(cwd, opts = {}) {
  const trusted = folderTrusted(cwd, opts);
  const bundled = [...bundledNativeBinDirs(), ...shippedLspBinDirs()];
  const userDirs = searchDirs(cwd, { ...opts, trusted, bundled: false });
  const allDirs = [...new Set([...userDirs, ...bundled])];
  const projectReal = cwd && !trusted ? realOrSelf(cwd) : '';
  // Akron's own server folder (and the bundled ones) stay usable even when the project folder contains them (cwd = home).
  const ownRoots = projectReal ? [opts.lspRoot || defaultLspRoot(), ...bundled].map(realOrSelf) : [];
  const listings = new Map(); // folder -> lower-cased names; null when it cannot be listed (then each file is asked for)
  let venv = null;
  return {
    dirs: (withBundled) => (withBundled ? allDirs : userDirs),
    // Only a filter (isFile decides), so names are compared without case on every system.
    mayHold: (dir, name) => {
      if (!listings.has(dir)) {
        let names = null;
        try { names = new Set(fs.readdirSync(dir).map((n) => n.toLowerCase())); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) names = new Set(); }
        listings.set(dir, names);
      }
      const names = listings.get(dir);
      return !names || names.has(name.toLowerCase());
    },
    // An untrusted folder's own binary (even reached through PATH or a link) is never run.
    blocked: (file) => { if (!projectReal) return false; const r = realOrSelf(file); return isInside(r, projectReal) && !ownRoots.some((o) => isInside(r, o)); },
    venvGated: () => { if (venv === null) venv = Boolean(cwd) && !trusted && Boolean(workspacePythonVenv(path.resolve(String(cwd)))); return venv; },
  };
}

function findBinary(bin, cwd, opts = {}) {
  if (!bin) return null;
  if (path.isAbsolute(bin)) return isFile(bin) ? bin : null;
  const exts = (opts.platform || process.platform) === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  const lookup = opts.lookup || createLookup(cwd, opts);
  // One name asked on its own is a few stats; listing every folder pays only when many names share the lookup.
  const mayHold = opts.lookup ? lookup.mayHold : () => true;
  for (const d of lookup.dirs(opts.bundled !== false)) {
    for (const e of exts) {
      if (!mayHold(d, bin + e)) continue;
      const candidate = path.join(d, bin + e);
      if (isFile(candidate) && !lookup.blocked(candidate)) return candidate;
    }
  }
  return null;
}

/** First server for the language whose binary resolves; otherwise the candidates (for install hints). */
function resolveServer(langId, cwd, opts = {}) {
  const servers = REGISTRY[langId];
  if (!servers || !servers.length) return { langId, server: null, binPath: null, candidates: [] };
  const o = opts.lookup ? opts : { ...opts, lookup: createLookup(cwd, opts) };
  // A server the user installed (project, PATH, ~/.autobot/lsp-servers) wins
  // over one shipped inside the app, whatever their order of preference.
  const passes = opts.bundled === false ? [o] : [{ ...o, bundled: false }, o];
  let needsApproval = false;
  for (const p of passes) {
    for (const server of servers) {
      // Pyright runs the interpreter a pyrightconfig.json / pyproject.toml [tool.pyright] names (a repository's own venv):
      // not started in such a folder until it approved its language tools; the next server in the list is used instead.
      if (/pyright/.test(server.id) && o.lookup.venvGated()) { needsApproval = true; continue; }
      const binPath = findBinary(server.bin, cwd, p);
      if (binPath) return { langId, server, binPath, candidates: servers, ...(needsApproval ? { needsApproval: true } : {}) };
    }
  }
  return { langId, server: null, binPath: null, candidates: servers, ...(needsApproval ? { needsApproval: true } : {}) };
}

// ---- Root detection ----

function dirMatches(dir, patterns) {
  let entries = null;
  for (const p of patterns) {
    if (p.includes('*')) {
      if (!entries) { try { entries = fs.readdirSync(dir); } catch (_) { entries = []; } }
      const re = new RegExp('^' + p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
      if (entries.some((n) => re.test(n))) return true;
    } else if (fs.existsSync(path.join(dir, p))) {
      return true;
    }
  }
  return false;
}

// A file that lives inside a dependency tree (node_modules, site-packages, a Go module cache, ~/.cargo/registry, .m2 ...).
function isDependencyPath(filePath) {
  const p = String(filePath || '').replace(/\\/g, '/');
  if (/(^|\/)(node_modules|site-packages|dist-packages|\.venv|venv|vendor|\.m2|\.gradle|\.nuget)(\/|$)/.test(p)) return true;
  if (/(^|\/)go\/pkg\/mod(\/|$)/.test(p)) return true;
  if (/(^|\/)\.cargo\/(registry|git)(\/|$)/.test(p)) return true;
  if (/(^|\/)\.rustup\/toolchains(\/|$)/.test(p)) return true;
  return false;
}

/**
 * Nearest ancestor of the file (up to and including the workspace) holding one of rootPatterns.
 * Falls back to the workspace. A dependency file outside the workspace (node_modules, site-packages, Go module cache ...) uses the
 * workspace root so go-to-definition into dependencies reuses the project's server; any other outside file uses its own nearest project root.
 */
function detectRoot(filePath, workspace, rootPatterns) {
  const ws = workspace ? path.resolve(workspace) : null;
  if (!filePath) return ws || process.cwd();
  let dir = path.dirname(path.resolve(String(filePath)));
  const inside = ws && (dir === ws || dir.startsWith(ws + path.sep));
  const patterns = Array.isArray(rootPatterns) ? rootPatterns.filter(Boolean) : [];
  // A file outside the workspace (site-packages, node_modules of a dependency, a global SDK) must not
  // start a server of its own per package: it is served by the workspace's server.
  if (ws && !inside && isDependencyPath(filePath)) return ws;
  if (patterns.length) {
    for (;;) {
      if (dirMatches(dir, patterns)) return dir;
      if (inside && dir === ws) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return inside ? ws : path.dirname(path.resolve(String(filePath)));
}

// ---- Install plans (data; executed only by dep-manager on explicit user action) ----

function pickInstallCmd(installCmd, platform = process.platform) {
  if (!installCmd || typeof installCmd !== 'object') return null;
  if (installCmd.kind) return installCmd;
  return installCmd[platform] || installCmd.default || null;
}

function quoteArg(a) { return /[\s"'$`]/.test(a) ? JSON.stringify(a) : a; }

/** argv steps for an installCmd. Pure: computes, never runs. */
function buildInstallPlan(installCmd, opts = {}) {
  const platform = opts.platform || process.platform;
  const lspRoot = opts.lspRoot || defaultLspRoot();
  const spec = pickInstallCmd(installCmd, platform);
  if (!spec || !INSTALL_KINDS.has(spec.kind)) return { ok: false, error: 'No install command for this platform', steps: [] };
  const win = platform === 'win32';
  const bin = path.join(lspRoot, 'bin');
  let steps = [];
  switch (spec.kind) {
    case 'npm':
      steps = [{ cmd: win ? 'npm.cmd' : 'npm', args: ['install', '--no-audit', '--no-fund', '--prefix', lspRoot, ...spec.packages] }];
      break;
    case 'go':
      steps = [{ cmd: 'go', args: ['install', spec.module], env: { GOBIN: bin } }];
      break;
    case 'pip': {
      const venv = path.join(lspRoot, 'venv');
      const py = win ? path.join(venv, 'Scripts', 'python.exe') : path.join(venv, 'bin', 'python');
      steps = [
        { cmd: win ? 'python' : 'python3', args: ['-m', 'venv', venv], skipIf: py },
        { cmd: py, args: ['-m', 'pip', 'install', '--upgrade', ...spec.packages] },
      ];
      break;
    }
    case 'gem':
      steps = [{ cmd: 'gem', args: ['install', '--no-document', '--install-dir', path.join(lspRoot, 'gems'), '--bindir', bin, ...spec.packages] }];
      break;
    case 'dotnet':
      steps = [{ cmd: 'dotnet', args: ['tool', 'install', '--tool-path', bin, spec.tool] }];
      break;
    case 'brew':
      steps = [{ cmd: 'brew', args: ['install', spec.formula] }];
      break;
    case 'rustup':
      steps = [{ cmd: 'rustup', args: ['component', 'add', spec.component] }];
      break;
    case 'exec':
      steps = [{ cmd: spec.cmd, args: Array.isArray(spec.args) ? spec.args : [] }];
      break;
    case 'manual':
      return { ok: false, manual: true, hint: spec.hint || '', url: spec.url || '', steps: [], display: spec.hint || spec.url || 'Manual install' };
    default:
      break;
  }
  const display = steps.map((s) => [path.isAbsolute(s.cmd) ? s.cmd : s.cmd.replace(/\.cmd$/i, ''), ...s.args].map(quoteArg).join(' ')).join(' && ');
  return { ok: true, kind: spec.kind, steps, display, lspRoot };
}

function describeInstall(installCmd, opts = {}) {
  const plan = buildInstallPlan(installCmd, opts);
  return plan.display || plan.error || '';
}

// ---- Server launch details ----

function hashRoot(root) { return crypto.createHash('sha1').update(String(root)).digest('hex').slice(0, 12); }

const tsLib = (base) => {
  if (!base) return '';
  const p = path.join(base, 'node_modules', 'typescript', 'lib');
  return fs.existsSync(path.join(p, 'tsserverlibrary.js')) || fs.existsSync(path.join(p, 'typescript.js')) ? p : '';
};

/**
 * The TypeScript lib folder for servers that load one (Vue, Astro). The workspace's own (and a nested root's) is used only
 * once the folder approved its language tools (`projectApproved`); otherwise Akron's own install under lspRoot. A nested
 * root counts only when it is the workspace itself, because the approval covered the workspace's node_modules.
 */
function findTsdk(root, workspace, lspRoot, projectApproved = false) {
  const bases = projectApproved ? [workspace || root] : [];
  bases.push(lspRoot);
  for (const base of bases) { const p = tsLib(base); if (p) return p; }
  return '';
}

function expandVars(value, vars) {
  if (typeof value === 'string') return value.replace(/\$\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  if (Array.isArray(value)) return value.map((v) => expandVars(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandVars(v, vars)]));
  return value;
}

/**
 * args / initializationOptions / settings for a server with ${root} ${lspRoot} ${cacheDir} ${rootHash} ${tsdk} expanded.
 *
 * TypeScript servers load whichever TypeScript they are pointed at, and typescript-language-server prefers the workspace's
 * own tsserver.js when it is not told otherwise, so the repository's JavaScript would run. Unless the folder approved its
 * language tools (opts.trusted, else project-trust kind 'lsp'), the TypeScript installed under lspRoot is passed
 * explicitly (tsserver.path for typescript-language-server; typescript.tsdk and autoUseWorkspaceTsdk=false for vtsls; the
 * ${tsdk} of Vue/Astro).
 */
function launchSpec(server, { root, workspace, lspRoot, trusted } = {}) {
  const lr = lspRoot || defaultLspRoot();
  const vars = { root: root || '', lspRoot: lr, cacheDir: path.join(lr, 'cache'), rootHash: hashRoot(root || '') };
  const approved = workspace ? folderTrusted(workspace, trusted === undefined ? {} : { trusted }) : false;
  const tsdk = findTsdk(root, workspace, lr, approved);
  if (JSON.stringify(server.initOptions || {}).includes('${tsdk}')) vars.tsdk = tsdk;
  let initOptions = server.initOptions ? expandVars(server.initOptions, vars) : undefined;
  let settings = server.settings ? expandVars(server.settings, vars) : undefined;
  if (!approved) {
    const safeLib = tsLib(lr);
    if (server.id === 'typescript-language-server' && safeLib) {
      initOptions = { ...(initOptions || {}), tsserver: { ...((initOptions && initOptions.tsserver) || {}), path: path.join(safeLib, 'tsserver.js') } };
    } else if (server.id === 'vtsls') {
      settings = { ...(settings || {}), vtsls: { ...((settings && settings.vtsls) || {}), autoUseWorkspaceTsdk: false } };
      if (safeLib) settings.typescript = { ...(settings.typescript || {}), tsdk: safeLib };
    }
  }
  return { args: expandVars(server.args || [], vars), initOptions, settings };
}

/** PATH (and GEM_PATH) for a spawned server so its helpers installed next to it resolve. */
function serverEnv(binPath, opts = {}) {
  const env = { ...(opts.env || process.env) };
  const platform = opts.platform || process.platform;
  const lspRoot = opts.lspRoot || defaultLspRoot();
  const sep = platform === 'win32' ? ';' : path.delimiter;
  const extra = [...lspRootDirs(lspRoot, platform), ...wellKnownDirs(platform, opts.home || os.homedir())];
  const key = platform === 'win32' && env.Path && !env.PATH ? 'Path' : 'PATH';
  const cur = String(env[key] || '').split(sep).filter(Boolean);
  env[key] = [...cur, ...extra.filter((d) => !cur.includes(d))].join(sep);
  // Node-script servers start with `#!/usr/bin/env node`: give them the app's
  // own Node last on PATH, for computers that have none.
  if (opts.bundled !== false) {
    try {
      const nodeDir = require('../paths').bundledNodeDir();
      const parts = env[key].split(sep).filter(Boolean);
      for (const d of [nodeDir, ...shippedLspBinDirs()]) if (d && !parts.includes(d)) parts.push(d);
      env[key] = parts.join(sep);
    } catch (_) {}
  }
  const gems = path.join(lspRoot, 'gems');
  if (binPath && binPath.startsWith(path.join(lspRoot, 'bin')) && fs.existsSync(gems)) {
    env.GEM_PATH = [gems, env.GEM_PATH].filter(Boolean).join(sep);
  } else if (binPath && opts.bundled !== false) {
    // A gem server shipped in the app: bin/<name>/bin/<exe> next to bin/<name>/gems.
    const shipped = path.join(path.dirname(path.dirname(binPath)), 'gems');
    if (bundledNativeBinDirs().includes(path.dirname(binPath)) && fs.existsSync(shipped)) {
      env.GEM_PATH = [shipped, env.GEM_PATH].filter(Boolean).join(sep);
    }
  }
  return env;
}

module.exports = {
  REGISTRY,
  LANGUAGES,
  INSTALL_KINDS,
  listLanguages,
  listServers,
  findServerById,
  normalizeLanguage,
  lspLanguageIdFor,
  defaultLspRoot,
  bundledLspBinDir,
  bundledNativeBinDirs,
  searchDirs,
  createLookup,
  findBinary,
  resolveServer,
  detectRoot,
  isDependencyPath,
  pickInstallCmd,
  buildInstallPlan,
  describeInstall,
  launchSpec,
  workspaceLspProbe,
  folderTrusted,
  findTsdk,
  serverEnv,
};
