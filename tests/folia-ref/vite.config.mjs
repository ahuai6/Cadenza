import { defineConfig } from 'vite';
import { resolve } from 'node:path';
import tailwind from '@tailwindcss/postcss';
// Data sources only, never drawing code: the drum hits come in the way they do in Cadenza's port (its shim), so the
// two sides read the same hits instead of Folia's in-browser stem separation.
const SHIM = process.env.CADENZA_FOLIA_SHIM;
if (!SHIM) throw new Error('CADENZA_FOLIA_SHIM must point to the Cadenza fixture shim');
// Folia's settings store (町景's runtime reads the smart-beat setting from it) imports its translations as virtual
// modules its own build makes; the reference page draws no text from them, so each is an empty table.
const locales = {
  name: 'folia-locales',
  resolveId: (id) => (id.startsWith('virtual:folia-') ? '\0' + id : null),
  load: (id) => (id.startsWith('\0virtual:folia-') ? 'export default {};' : null),
};
export default defineConfig({
  root: import.meta.dirname,
  plugins: [locales],
  // (Tailwind for the DOM styles' utilities, from the checkout's own @tailwindcss/postcss)
  css: { postcss: { plugins: [tailwind()] } },
  resolve: {
    alias: [
      { find: /^.*services\/analysis\/drumHits$/, replacement: resolve(SHIM, 'drumHits.ts') },
      { find: '@', replacement: resolve(import.meta.dirname, '../src') },
    ],
  },
  build: {
    outDir: resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: { index: resolve(import.meta.dirname, 'index.html'), bg: resolve(import.meta.dirname, 'bg.html') },
    },
  },
  logLevel: 'warn',
});
