import React from 'react';

// Akron's own file icons (the default File Icon Theme): a small coloured glyph per
// language/file kind, and tinted folders for the well-known project folders. Pure SVG,
// so it renders the same on every OS and in both light and dark UI.

const B = (label, color, fg = '#fff') => ({ label, color, fg });

const BY_NAME = {
  'package.json': B('npm', '#cb3837'),
  'package-lock.json': B('npm', '#8a8f98'),
  'yarn.lock': B('yarn', '#2c8ebb'),
  'pnpm-lock.yaml': B('pnpm', '#f69220'),
  'bun.lockb': B('bun', '#fbf0df', '#14151a'),
  dockerfile: B('🐳', '#1d63ed'),
  '.dockerignore': B('🐳', '#5a7fbf'),
  'docker-compose.yml': B('🐳', '#1d63ed'),
  'docker-compose.yaml': B('🐳', '#1d63ed'),
  '.gitignore': B('git', '#f05033'),
  '.gitattributes': B('git', '#f05033'),
  '.gitmodules': B('git', '#f05033'),
  '.env': B('env', '#e5c07b', '#14151a'),
  '.env.example': B('env', '#b8a46a', '#14151a'),
  '.editorconfig': B('ec', '#8a8f98'),
  '.npmrc': B('npm', '#8a8f98'),
  '.nvmrc': B('nvm', '#3fa037'),
  '.prettierrc': B('P', '#c596c7'),
  '.eslintrc': B('es', '#4b32c3'),
  'eslint.config.js': B('es', '#4b32c3'),
  'tsconfig.json': B('TS', '#3178c6'),
  'jsconfig.json': B('JS', '#d8b31a', '#14151a'),
  'vite.config.js': B('⚡', '#8e6cf0'),
  'vite.config.ts': B('⚡', '#8e6cf0'),
  makefile: B('mk', '#6d8086'),
  license: B('§', '#d0a215'),
  'license.md': B('§', '#d0a215'),
  'license.txt': B('§', '#d0a215'),
  'readme.md': B('i', '#2fa86b'),
  'agents.md': B('A', '#2fa86b'),
  'claude.md': B('A', '#d97757'),
  'akron.md': B('A', '#2fa86b'),
  'changelog.md': B('≡', '#5b8def'),
  'cargo.toml': B('RS', '#c8794a'),
  'go.mod': B('GO', '#00add8'),
  'requirements.txt': B('PY', '#3776ab'),
  'pyproject.toml': B('PY', '#3776ab'),
  gemfile: B('RB', '#cc342d'),
};

const BY_EXT = {
  js: B('JS', '#d8b31a', '#14151a'), mjs: B('JS', '#d8b31a', '#14151a'), cjs: B('JS', '#d8b31a', '#14151a'),
  jsx: B('⚛', '#149eca'), tsx: B('⚛', '#3178c6'),
  ts: B('TS', '#3178c6'), mts: B('TS', '#3178c6'), cts: B('TS', '#3178c6'),
  'd.ts': B('TS', '#5f8fcf'),
  json: B('{}', '#d19a3a', '#14151a'), jsonc: B('{}', '#d19a3a', '#14151a'), json5: B('{}', '#d19a3a', '#14151a'),
  md: B('M↓', '#4e8cc2'), mdx: B('M↓', '#f9ac00', '#14151a'), txt: B('txt', '#8a8f98'),
  html: B('<>', '#e44d26'), htm: B('<>', '#e44d26'), xml: B('<>', '#e37933'), svg: B('svg', '#ffb13b', '#14151a'),
  css: B('#', '#663399'), scss: B('#', '#c6538c'), sass: B('#', '#c6538c'), less: B('#', '#1d365d'),
  vue: B('V', '#41b883'), svelte: B('S', '#ff3e00'), astro: B('A', '#ff5d01'),
  py: B('PY', '#3776ab'), ipynb: B('nb', '#f37626'),
  go: B('GO', '#00add8'), rs: B('RS', '#c8794a'), java: B('J', '#e76f00'), kt: B('K', '#7f52ff'),
  c: B('C', '#5c6bc0'), h: B('H', '#7986cb'), cpp: B('C+', '#00599c'), cc: B('C+', '#00599c'), hpp: B('H+', '#00599c'),
  cs: B('C#', '#68217a'), swift: B('SW', '#f05138'), m: B('OC', '#438eff'), dart: B('D', '#0175c2'),
  rb: B('RB', '#cc342d'), php: B('php', '#777bb4'), lua: B('lua', '#2c2d72'), r: B('R', '#276dc3'),
  sh: B('$', '#3fa037'), bash: B('$', '#3fa037'), zsh: B('$', '#3fa037'), fish: B('$', '#3fa037'),
  ps1: B('PS', '#2671be'), bat: B('cmd', '#6d8086'), cmd: B('cmd', '#6d8086'),
  yml: B('Y', '#cb171e'), yaml: B('Y', '#cb171e'), toml: B('T', '#9c4221'), ini: B('ini', '#6d8086'),
  sql: B('SQL', '#e38c00'), db: B('db', '#6d8086'), sqlite: B('db', '#6d8086'), prisma: B('P', '#5a67d8'),
  graphql: B('GQ', '#e10098'), gql: B('GQ', '#e10098'), proto: B('pb', '#6d8086'),
  lock: B('🔒', '#8a8f98'), log: B('log', '#8a8f98'), env: B('env', '#e5c07b', '#14151a'),
  png: B('img', '#a074c4'), jpg: B('img', '#a074c4'), jpeg: B('img', '#a074c4'), gif: B('gif', '#a074c4'),
  webp: B('img', '#a074c4'), ico: B('ico', '#a074c4'), avif: B('img', '#a074c4'), bmp: B('img', '#a074c4'),
  mp4: B('▶', '#e0457b'), mov: B('▶', '#e0457b'), webm: B('▶', '#e0457b'), mp3: B('♪', '#e0457b'), wav: B('♪', '#e0457b'),
  pdf: B('pdf', '#d93831'), zip: B('zip', '#8a6d3b'), gz: B('zip', '#8a6d3b'), tar: B('zip', '#8a6d3b'),
  woff: B('Aa', '#6d8086'), woff2: B('Aa', '#6d8086'), ttf: B('Aa', '#6d8086'), otf: B('Aa', '#6d8086'),
  csv: B('csv', '#1f9d55'), xlsx: B('xls', '#1f7244'), docx: B('doc', '#2b579a'), pptx: B('ppt', '#d24726'),
  wasm: B('wa', '#654ff0'), dockerfile: B('🐳', '#1d63ed'), tf: B('tf', '#7b42bc'), nix: B('nix', '#5277c3'),
};

const FOLDERS = {
  src: '#4f9cf9', lib: '#4f9cf9', app: '#4f9cf9', source: '#4f9cf9',
  test: '#2fa86b', tests: '#2fa86b', __tests__: '#2fa86b', spec: '#2fa86b', e2e: '#2fa86b',
  '.github': '#9aa0a6', '.git': '#f05033', '.vscode': '#3b82f6', '.autobot': '#2fa86b', '.claude': '#d97757',
  public: '#e5a443', static: '#e5a443', assets: '#e5a443', images: '#a074c4', img: '#a074c4', media: '#a074c4',
  docs: '#5b8def', doc: '#5b8def', scripts: '#3fa037', bin: '#3fa037',
  node_modules: '#7a7f87', dist: '#b06a3b', build: '#b06a3b', out: '#b06a3b', release: '#b06a3b',
  components: '#14a5b8', pages: '#14a5b8', routes: '#14a5b8', api: '#e0457b', server: '#e0457b',
  config: '#8a8f98', electron: '#47848f', resources: '#e5a443', styles: '#c6538c', example: '#c596c7', examples: '#c596c7',
};

export function akronFileIconSpec(name, isDir) {
  const n = String(name || '').toLowerCase();
  if (isDir) return { folder: FOLDERS[n] || '' };
  if (BY_NAME[n]) return BY_NAME[n];
  if (n.endsWith('.d.ts')) return BY_EXT['d.ts'];
  if (n.startsWith('.env')) return BY_NAME['.env'];
  if (n.startsWith('dockerfile')) return BY_NAME.dockerfile;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(n)) return B('✓', '#2fa86b');
  const ext = n.includes('.') ? n.slice(n.lastIndexOf('.') + 1) : '';
  return BY_EXT[ext] || null;
}

/** 16px icon element for the Explorer, tabs and Quick Open. */
export function AkronFileIcon({ name, isDir = false, isOpen = false, size = 16 }) {
  const spec = akronFileIconSpec(name, isDir);
  if (isDir) {
    const c = (spec && spec.folder) || 'var(--ide-folder, #8b95a3)';
    return (
      <svg className="ide-tree-ico akron-ico" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
        {isOpen ? (
          <>
            <path d="M1.5 4.2c0-.8.6-1.4 1.4-1.4h3l1.4 1.5h5.6c.8 0 1.4.6 1.4 1.4v.8H4.2c-.6 0-1.1.4-1.3.9L1.5 11.3z" fill={c} opacity=".55" />
            <path d="M3 7c.2-.5.6-.8 1.2-.8h10.3c.6 0 1 .6.8 1.2l-1.6 4.9c-.2.5-.6.8-1.2.8H2.2c-.6 0-1-.6-.8-1.2z" fill={c} />
          </>
        ) : (
          <>
            <path d="M1.5 4.2c0-.8.6-1.4 1.4-1.4h3l1.4 1.5h5.8c.8 0 1.4.6 1.4 1.4v6.4c0 .8-.6 1.4-1.4 1.4H2.9c-.8 0-1.4-.6-1.4-1.4z" fill={c} />
            <path d="M1.5 6h13" stroke="rgba(0,0,0,.18)" strokeWidth="1" />
          </>
        )}
      </svg>
    );
  }
  if (!spec) {
    return (
      <svg className="ide-tree-ico akron-ico" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3.5 1.8h5.6l3.4 3.4v8.4c0 .4-.3.7-.7.7H3.5c-.4 0-.7-.3-.7-.7V2.5c0-.4.3-.7.7-.7z" fill="none" stroke="var(--ide-file, #8b95a3)" strokeWidth="1.1" />
        <path d="M9 1.9v3.4h3.4" fill="none" stroke="var(--ide-file, #8b95a3)" strokeWidth="1.1" />
      </svg>
    );
  }
  const label = spec.label;
  const emoji = /\p{Extended_Pictographic}/u.test(label) || label.length === 1 && /[^\x20-\x7e]/.test(label);
  const fs = emoji ? 10 : label.length >= 3 ? 5.6 : label.length === 2 ? 7 : 9;
  return (
    <svg className="ide-tree-ico akron-ico" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="1" y="1.5" width="14" height="13" rx="3.2" fill={spec.color} />
      <text x="8" y="8.4" textAnchor="middle" dominantBaseline="central" fontFamily="-apple-system, 'Segoe UI', Inter, system-ui, sans-serif" fontWeight="800" fontSize={fs} fill={spec.fg} letterSpacing={label.length >= 3 ? '-0.2' : '0'}>{label}</text>
    </svg>
  );
}
