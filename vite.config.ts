import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Сборка интерфейса: два независимых окна — пульт (React) и плеер (чистый TypeScript).
 * Результат попадает в out/renderer и загружается через протокол flare-app://.
 */
export default defineConfig({
  root: 'src',
  base: './',
  plugins: [react()],
  build: {
    outDir: resolve(__dirname, 'out/renderer'),
    emptyOutDir: true,
    target: 'chrome130',
    rollupOptions: {
      input: {
        control: resolve(__dirname, 'src/control/index.html'),
        player: resolve(__dirname, 'src/player/index.html'),
      },
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
