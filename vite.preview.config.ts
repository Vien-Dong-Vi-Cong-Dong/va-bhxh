// Build bản xem trước web tĩnh: `npm run build:preview` → dist-preview/
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig } from 'vite';

const stub = (f: string) => path.resolve(import.meta.dirname, 'preview/stubs', f);

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^node:async_hooks$/, replacement: stub('async_hooks.ts') },
      { find: /^node:fs$/, replacement: stub('fs.ts') },
      { find: /^node:path$/, replacement: stub('path.ts') },
      { find: /^node:crypto$/, replacement: stub('crypto.ts') },
      { find: /^pdfkit$/, replacement: path.resolve(import.meta.dirname, 'node_modules/pdfkit/js/pdfkit.browser.mjs') },
      { find: '@', replacement: path.resolve(import.meta.dirname, '.') },
    ],
  },
  build: {
    outDir: 'dist-preview',
    emptyOutDir: true,
    rollupOptions: { input: path.resolve(import.meta.dirname, 'preview.html') },
  },
});
