/**
 * Отдача файлов интерфейса и медиафайлов по HTTP-семантике (Range, HEAD).
 * Не зависит от Electron: используется протоколом приложения и тестовым стендом.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FileHandle } from 'node:fs/promises';
import { mimeFor } from './mediaFiles';

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Отдача файла интерфейса из каталога сборки. */
export async function serveStatic(dir: string, pathname: string, extraHeaders: Record<string, string> = {}): Promise<Response> {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const root = path.resolve(dir);
  const file = path.resolve(root, `.${rel.startsWith('/') ? rel : `/${rel}`}`);
  if (file !== root && !file.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
  let data: Buffer;
  try {
    data = await fs.promises.readFile(file);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      'Content-Type': STATIC_MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ...extraHeaders,
    },
  });
}

function rangeNotSatisfiable(total: number): Response {
  return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
}

/**
 * Страховка на случай, если поток ответа будет брошен без отмены (например,
 * клиент оборвал соединение, а обработчик протокола не вызвал cancel):
 * дескриптор файла закрывается при сборке мусора.
 */
const orphanHandles = new FinalizationRegistry<FileHandle>((h) => {
  void h.close().catch(() => undefined);
});

/** Через сколько миллисекунд без чтения закрывать дескриптор файла. */
const IDLE_CLOSE_MS = 30000;

/**
 * Потоковое чтение диапазона файла с точным контролем границ: читается ровно
 * запрошенное число байт и не дальше конца диапазона (в отличие от обёрток
 * над потоками Node, которые при усечённом файле могут отдать лишнее).
 */
function streamFile(file: string, start: number, end: number): ReadableStream<Uint8Array> {
  const CHUNK = 1024 * 1024;
  let handle: FileHandle | null = null;
  let pos = start;
  /** Поток завершён или отменён — чтение больше не выполняется. */
  let closed = false;
  let idleTimer: NodeJS.Timeout | null = null;

  const closeHandle = async (): Promise<void> => {
    const h = handle;
    handle = null;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (h) {
      orphanHandles.unregister(stream);
      await h.close().catch(() => undefined);
    }
  };
  const finish = async (): Promise<void> => {
    closed = true;
    await closeHandle();
  };
  const touch = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      void closeHandle();
    }, IDLE_CLOSE_MS);
    idleTimer.unref?.();
  };

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed) return;
      touch();
      try {
        if (!handle) {
          handle = await fs.promises.open(file, 'r');
          orphanHandles.register(stream, handle);
        }
        const length = Math.min(CHUNK, end - pos + 1);
        if (length <= 0) {
          await finish();
          controller.close();
          return;
        }
        const chunk = new Uint8Array(length);
        const { bytesRead } = await handle.read(chunk, 0, length, pos);
        if (closed) {
          // Поток отменён, пока шло чтение.
          await closeHandle();
          return;
        }
        if (bytesRead <= 0) {
          // Файл закончился раньше, чем ожидалось (например, был усечён).
          await finish();
          controller.close();
          return;
        }
        pos += bytesRead;
        controller.enqueue(bytesRead === length ? chunk : chunk.subarray(0, bytesRead));
        if (pos > end) {
          await finish();
          controller.close();
        }
      } catch (e) {
        await finish();
        try {
          controller.error(e);
        } catch {
          // Поток уже закрыт.
        }
      }
    },
    cancel() {
      return finish();
    },
  });
  return stream;
}

/**
 * Отдача медиафайла с поддержкой частичных запросов (Range).
 * Без этого перемотка многочасового видео требовала бы чтения файла целиком.
 */
export async function serveMedia(request: Request, url: URL, isAllowed: (filePath: string) => boolean): Promise<Response> {
  const filePath = url.searchParams.get('p');
  if (!filePath || !isAllowed(filePath)) return new Response('Forbidden', { status: 403 });
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!stat.isFile()) return new Response('Not found', { status: 404 });

  const total = stat.size;
  const headers = new Headers({
    'Content-Type': mimeFor(filePath),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  });

  if (request.method === 'HEAD' || total === 0) {
    headers.set('Content-Length', String(total));
    return new Response(null, { status: 200, headers });
  }

  const range = request.headers.get('range');
  if (!range) {
    headers.set('Content-Length', String(total));
    return new Response(streamFile(filePath, 0, total - 1), { status: 200, headers });
  }

  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m || (m[1] === '' && m[2] === '')) return rangeNotSatisfiable(total);
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number.parseInt(m[2], 10);
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number.parseInt(m[1], 10);
    end = m[2] === '' ? total - 1 : Math.min(Number.parseInt(m[2], 10), total - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
    return rangeNotSatisfiable(total);
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(streamFile(filePath, start, end), { status: 206, headers });
}
