import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const tauriConf = JSON.parse(readFileSync(new URL('./src-tauri/tauri.conf.json', import.meta.url), 'utf8'));

// Tauri expects a fixed dev port and must not have Vite watch the Rust side.
export default defineConfig({
  clearScreen: false,
  define: {
    __APP_VERSION__: JSON.stringify(tauriConf.version ?? ''),
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    target: 'es2022', // WebView2 is Chromium
    outDir: 'dist',
  },
});
