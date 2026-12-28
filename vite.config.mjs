import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PATCHED_DOMPURIFY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'node_modules/dompurify/dist/purify.es.mjs');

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

export default defineConfig({
  plugins: [monacoPatchedDompurify, react()],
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
