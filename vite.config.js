import { defineConfig } from 'vite';

export default defineConfig(async ({ command }) => ({
  // Relative asset paths so the built site works from any folder on any static host
  // (GitHub Pages serves it from /oshkosh/)
  base: './',
  build: {
    chunkSizeWarningLimit: 1000, // three.js is one large chunk; that's expected
  },
  // In-app editor on the dev server only (copy, styles, settings). It's a local linked
  // package, so builds (including CI, which doesn't have it) never load it.
  plugins:
    command === 'serve'
      ? [
          (await import('carto-dev-editor/vite')).default({
            copy: ['src/strings.js'],
            css: ['src/style.css'],
            config: ['src/config.js'],
          }),
        ]
      : [],
}));
