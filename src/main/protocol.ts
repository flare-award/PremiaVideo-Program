/**
 * Собственный протокол flare-app:// — единый origin для интерфейса и медиа.
 *
 *  - /control/index.html, /player/index.html, /assets/* — файлы интерфейса;
 *  - /__media__?p=<путь> — видео и музыка проекта с поддержкой Range
 *    (частичная загрузка нужна для перемотки больших файлов).
 *
 * Медиафайлы отдаются только из списка файлов текущего проекта.
 */

import { protocol } from 'electron';
import { APP_HOST, APP_SCHEME, MEDIA_ROUTE } from '../shared/mediaUrl';
import { serveMedia, serveStatic } from './core/httpServe';
import { PROD_CSP } from './security';

export function registerAppProtocol(rendererDir: string, isAllowedMedia: (filePath: string) => boolean): void {
  protocol.handle(APP_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname !== APP_HOST) return new Response('Not found', { status: 404 });
      if (url.pathname === `/${MEDIA_ROUTE}`) return await serveMedia(request, url, isAllowedMedia);
      return await serveStatic(rendererDir, url.pathname, { 'Content-Security-Policy': PROD_CSP });
    } catch {
      return new Response('Internal error', { status: 500 });
    }
  });
}
