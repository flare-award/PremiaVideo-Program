/**
 * Создаёт тестовые медиафайлы для проверки (видео с таймкодом и музыка).
 * Запуск: npm run media [-- --force]
 */

import { ensureMedia } from '../tests/e2e/lib/media.mjs';

const t0 = Date.now();
ensureMedia({ force: process.argv.includes('--force') })
  .then((files) => {
    for (const [key, file] of Object.entries(files)) {
      console.log(`${key.padEnd(12)} ${file}`);
    }
    console.log(`Готово за ${((Date.now() - t0) / 1000).toFixed(1)} с`);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
