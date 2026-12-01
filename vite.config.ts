import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  root: 'web',
  build: {
    outDir: '../dist', emptyOutDir: true, target: 'es2022',
    // The editor, and the presentation windows (slides and presenter view).
    rollupOptions: { input: {
      main: fileURLToPath(new URL('./web/index.html', import.meta.url)),
      present: fileURLToPath(new URL('./web/present.html', import.meta.url)),
    } },
  },
  define: { __APP_VERSION__: JSON.stringify(version) },
});
