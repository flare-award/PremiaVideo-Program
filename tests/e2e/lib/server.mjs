/**
 * HTTP-сервер тестового стенда: отдаёт собранный интерфейс (out/renderer)
 * и медиафайлы через тот же код, что и протокол приложения (out/main/core/httpServe.js).
 */

import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OUT = path.resolve(process.cwd(), 'out');
const { serveMedia, serveStatic } = require(path.join(OUT, 'main/core/httpServe.js'));
const { PROD_CSP } = require(path.join(OUT, 'main/security.js'));

export async function startServer({ isAllowedMedia }) {
  const rendererDir = path.join(OUT, 'renderer');
  /** Счётчики ответов: сколько запросов медиа отдано целиком и по частям (Range). */
  const stats = { media: 0, partial: 0, full: 0, notFound: 0, forbidden: 0 };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    let web;
    if (url.pathname === '/__media__') {
      const headers = new Headers();
      if (req.headers.range) headers.set('range', req.headers.range);
      web = await serveMedia(new Request(url.toString(), { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers }), url, isAllowedMedia);
    } else {
      web = await serveStatic(rendererDir, url.pathname, { 'Content-Security-Policy': PROD_CSP });
    }
    if (url.pathname === '/__media__') {
      stats.media += 1;
      if (web.status === 206) stats.partial += 1;
      else if (web.status === 200) stats.full += 1;
      else if (web.status === 404) stats.notFound += 1;
      else if (web.status === 403) stats.forbidden += 1;
    }
    const out = {};
    web.headers.forEach((value, key) => {
      out[key] = value;
    });
    res.writeHead(web.status, out);
    // Тело читается через reader: отменить поток можно только через него же
    // (поток, занятый асинхронным итератором, cancel() не принимает).
    const reader = web.body ? web.body.getReader() : null;
    res.on('close', () => {
      if (!res.writableEnded && reader) reader.cancel().catch(() => undefined);
    });
    if (reader) {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || res.destroyed) break;
          if (!res.write(value)) {
            await new Promise((resolve) => {
              const finish = () => {
                res.off('drain', finish);
                res.off('close', finish);
                resolve();
              };
              res.once('drain', finish);
              res.once('close', finish);
            });
          }
        }
      } finally {
        reader.cancel().catch(() => undefined);
      }
    }
    if (!res.destroyed) res.end();
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    stats,
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
