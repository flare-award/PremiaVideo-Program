#!/usr/bin/env node
/**
 * Режим разработки FLARE Player:
 *   1. компилирует основной процесс и preload с отслеживанием изменений (tsc --watch);
 *   2. поднимает сервер Vite для интерфейса (пульт и плеер);
 *   3. запускает Electron, загружая окна с сервера разработки.
 *
 * После изменения файлов интерфейса окна обновляются сами (HMR Vite).
 * После изменения основного процесса перезапустите `npm run dev`.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const children = new Set();
let viteServer = null;
let shuttingDown = false;

function stopAll(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      /* процесс уже завершился */
    }
  }
  void viteServer?.close();
  process.exit(code);
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

function resolveElectron() {
  try {
    // Пакет electron экспортирует путь к исполняемому файлу.
    const binary = require('electron');
    if (typeof binary === 'string' && existsSync(binary)) return binary;
  } catch {
    /* пакет не установлен */
  }
  return null;
}

async function waitForFiles(files, timeoutMs, isAlive) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (files.every((f) => existsSync(path.join(root, f)))) return true;
    if (!isAlive()) return false;
    await sleep(200);
  }
  return false;
}

async function main() {
  // ── 1. Основной процесс ────────────────────────────────────────────────
  const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tscBin)) {
    console.error('Не найден TypeScript. Выполните: npm install');
    process.exit(1);
  }
  let tscAlive = true;
  const tsc = spawn(process.execPath, [tscBin, '-p', 'tsconfig.main.json', '--watch', '--preserveWatchOutput'], {
    cwd: root,
    stdio: 'inherit',
  });
  children.add(tsc);
  tsc.on('exit', (code) => {
    tscAlive = false;
    children.delete(tsc);
    if (!shuttingDown) {
      console.error(`Компиляция основного процесса завершилась с кодом ${code ?? 0}.`);
      stopAll(code ?? 1);
    }
  });

  // ── 2. Интерфейс ───────────────────────────────────────────────────────
  const { createServer } = await import('vite');
  viteServer = await createServer({
    root,
    configFile: path.join(root, 'vite.config.ts'),
    logLevel: 'info',
    // Порт из конфигурации preferred, но если он занят — берём следующий свободный.
    server: { strictPort: false, host: '127.0.0.1' },
  });
  await viteServer.listen();
  const devUrl = (viteServer.resolvedUrls?.local?.[0] ?? `http://localhost:${viteServer.config.server.port}/`).replace(/\/+$/, '');
  console.log(`\nСервер разработки интерфейса: ${devUrl}`);

  // ── 3. Electron ────────────────────────────────────────────────────────
  const built = await waitForFiles(['out/main/index.js', 'out/preload/index.js'], 90_000, () => tscAlive);
  if (!built) {
    console.error('Не удалось собрать основной процесс (out/main, out/preload).');
    stopAll(1);
    return;
  }

  const electronBin = resolveElectron();
  if (!electronBin) {
    console.error(
      [
        '',
        'Исполняемый файл Electron не найден (пакет electron установлен без бинарного файла).',
        'Установите его: npm install',
        'Если загрузка с GitHub недоступна, задайте зеркало, например:',
        '  ELECTRON_MIRROR=https://registry.npmmirror.com/-/binary/electron/ npm install',
        '',
      ].join('\n'),
    );
    stopAll(1);
    return;
  }

  console.log('Запуск Electron…\n');
  const electron = spawn(electronBin, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      FLARE_DEV_SERVER_URL: devUrl,
      FLARE_DEVTOOLS: process.env.FLARE_DEVTOOLS ?? '1',
    },
  });
  children.add(electron);
  electron.on('exit', (code) => {
    children.delete(electron);
    stopAll(code ?? 0);
  });
  electron.on('error', (e) => {
    console.error('Не удалось запустить Electron:', e.message);
    stopAll(1);
  });
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack ?? e.message : String(e));
  stopAll(1);
});
