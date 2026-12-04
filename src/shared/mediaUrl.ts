/**
 * Формирование URL для локальных медиафайлов.
 *
 * В приложении используется собственный протокол flare-app:// с поддержкой
 * дозагрузки (Range): это позволяет перематывать многочасовые файлы без
 * полного чтения в память и не требует отключать webSecurity. Медиафайлы
 * отдаются с того же origin, что и интерфейс, поэтому Web Audio может
 * работать с ними без ограничений CORS.
 */

export const APP_SCHEME = 'flare-app';
export const APP_HOST = 'bundle';
export const MEDIA_ROUTE = '__media__';

type UrlOverride = (path: string) => string;

declare global {
  // Тестовый стенд может подменить построитель URL на HTTP-маршрут.
  // eslint-disable-next-line no-var
  var __FLARE_MEDIA_URL__: UrlOverride | undefined;
}

export function appUrl(path: string): string {
  return `${APP_SCHEME}://${APP_HOST}/${path.replace(/^\/+/, '')}`;
}

export function mediaUrl(path: string): string {
  const override = globalThis.__FLARE_MEDIA_URL__;
  if (typeof override === 'function') return override(path);
  return `${APP_SCHEME}://${APP_HOST}/${MEDIA_ROUTE}?p=${encodeURIComponent(path)}`;
}
