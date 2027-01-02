import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PATCHED_DOMPURIFY = path.resolve(HERE, 'node_modules/dompurify/dist/purify.es.mjs');

// Monaco ships its own copy of DOMPurify (3.4.17, below the 3.4.18 fix of GHSA advisories for that line). Point
// its import at the patched dompurify package we depend on, so the editor's markdown hovers are sanitised by it.
const monacoPatchedDompurify = {
  name: 'akron-monaco-patched-dompurify',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === './dompurify/dompurify.js' && importer && importer.replace(/\\/g, '/').includes('/monaco-editor/esm/vs/base/browser/')) {
      return PATCHED_DOMPURIFY;
    }
    return null;
  },
};

// Which npm packages are in dist/, by name and version: build/bundled-packages.json, which is not shipped. scripts/licenses.js
// puts the licences of these packages beside the app.
const listPackages = {
  name: 'akron-list-packages',
  apply: 'build',
  generateBundle() {
    const found = new Map();
    for (const id of this.getModuleIds()) {
      const m = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/?]+)/.exec(id.replace(/\\/g, '/'));
      if (!m || found.has(m[1]) || !fs.existsSync(`${m[1]}/package.json`)) continue;
      const { name, version } = JSON.parse(fs.readFileSync(`${m[1]}/package.json`, 'utf8'));
      found.set(m[1], `${name}@${version}`);
    }
    const list = [...new Set(found.values())].sort().map((n) => ({ name: n.slice(0, n.lastIndexOf('@')), version: n.slice(n.lastIndexOf('@') + 1) }));
    fs.writeFileSync(path.join(HERE, 'build', 'bundled-packages.json'), `${JSON.stringify(list, null, 1)}\n`);
  },
};

export default defineConfig({
  plugins: [monacoPatchedDompurify, listPackages, react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: ['chrome126', 'safari16.4'], // WebView2, and the WebKit of macOS 13.3, the oldest one the app opens on (src-tauri/src/older.rs)
    sourcemap: false,
    chunkSizeWarningLimit: 3500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id) return undefined;
          const norm = id.replace(/\\/g, '/');
          // Small helpers every chunk shares (Vite's preload helper, the CommonJS interop helper, DOMPurify)
          // get their own chunk. Left alone, Rollup puts each into the first vendor chunk that uses it, and the
          // app's entry then has to import that whole vendor chunk (Monaco, 14 MB) just for a helper.
          if (/vite\/preload-helper|commonjsHelpers|\/node_modules\/dompurify\//.test(norm)) return 'vendor-runtime';
          if (!norm.includes('node_modules')) return undefined;
          if (norm.includes('/monaco-editor/')) return 'vendor-monaco';
          if (/\/(mermaid|cytoscape|dagre|elkjs|khroma|stylis)\//.test(norm)) return 'vendor-diagrams';
          if (/\/(markmap-|katex|d3(-[a-z]+)?)\//.test(norm)) return 'vendor-math';
          if (/\/(xlsx|pdf-lib|docx|pptxgenjs|jszip|mammoth)\//.test(norm)) return 'vendor-office';
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
