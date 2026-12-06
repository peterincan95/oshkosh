import { defineConfig } from 'vite';
import devEditor from 'carto-dev-editor/vite';

export default defineConfig({
  // Relative asset paths so the built site works from any folder on any static host
  base: './',
  build: {
    chunkSizeWarningLimit: 1000, // three.js is one large chunk; that's expected
  },
  plugins: [
    // In-app editor on the dev server only (copy, styles, settings); nothing reaches a build
    devEditor({
      copy: ['src/strings.js'],
      css: ['src/style.css'],
      config: ['src/config.js'],
    }),
  ],
});
