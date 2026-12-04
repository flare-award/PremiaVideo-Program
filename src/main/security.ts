/**
 * Политика безопасности: приложение полностью автономно, поэтому любые
 * сетевые запросы блокируются, а страницы получают строгий CSP.
 */

import type { Session } from 'electron';
import { APP_SCHEME } from '../shared/mediaUrl';

export const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const DEV_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' ws: wss: http://localhost:* http://127.0.0.1:*",
  "font-src 'self' data:",
  "object-src 'none'",
  "frame-src 'none'",
].join('; ');

export function configureSession(ses: Session, devUrl: string | null): void {
  // Никаких разрешений (камера, микрофон, геолокация и т. д.) приложению не нужно.
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);

  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const allowed =
      url.startsWith(`${APP_SCHEME}://`) ||
      url.startsWith('devtools:') ||
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('chrome-extension:') ||
      (devUrl !== null && (url.startsWith(devUrl) || url.startsWith('ws://localhost') || url.startsWith('ws://127.0.0.1')));
    if (!allowed) {
      // eslint-disable-next-line no-console
      console.warn(`[security] Заблокирован сетевой запрос: ${url}`);
    }
    callback({ cancel: !allowed });
  });

  if (devUrl !== null) {
    ses.webRequest.onHeadersReceived((details, callback) => {
      if (!details.url.startsWith(devUrl)) {
        callback({});
        return;
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [DEV_CSP],
        },
      });
    });
  }
}
