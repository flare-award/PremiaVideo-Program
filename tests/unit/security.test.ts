import { describe, expect, it, vi } from 'vitest';
import type { Session } from 'electron';
import { DEV_CSP, PROD_CSP, configureSession } from '../../src/main/security';

function directives(csp: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of csp.split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length) out[tokens[0]] = tokens.slice(1);
  }
  return out;
}

interface FakeSession {
  permissionRequest: ((wc: unknown, permission: string, cb: (ok: boolean) => void) => void) | null;
  permissionCheck: (() => boolean) | null;
  beforeRequest: ((details: { url: string }, cb: (r: { cancel: boolean }) => void) => void) | null;
  headersReceived:
    | ((details: { url: string; responseHeaders?: Record<string, string[]> }, cb: (r: unknown) => void) => void)
    | null;
}

function fakeSession(): { hooks: FakeSession; ses: Session } {
  const hooks: FakeSession = { permissionRequest: null, permissionCheck: null, beforeRequest: null, headersReceived: null };
  const ses = {
    setPermissionRequestHandler: (h: FakeSession['permissionRequest']) => {
      hooks.permissionRequest = h;
    },
    setPermissionCheckHandler: (h: FakeSession['permissionCheck']) => {
      hooks.permissionCheck = h;
    },
    webRequest: {
      onBeforeRequest: (h: FakeSession['beforeRequest']) => {
        hooks.beforeRequest = h;
      },
      onHeadersReceived: (h: FakeSession['headersReceived']) => {
        hooks.headersReceived = h;
      },
    },
  };
  return { hooks, ses: ses as unknown as Session };
}

describe('политика безопасности содержимого (CSP)', () => {
  it('рабочий CSP запрещает встроенные скрипты, eval и любые внешние ресурсы', () => {
    const d = directives(PROD_CSP);
    expect(d['default-src']).toEqual(["'self'"]);
    expect(d['script-src']).toEqual(["'self'"]);
    expect(d['connect-src']).toEqual(["'self'"]);
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['frame-src']).toEqual(["'none'"]);
    expect(d['base-uri']).toEqual(["'none'"]);
    expect(d['form-action']).toEqual(["'none'"]);
    expect(d['img-src']).toEqual(["'self'", 'data:', 'blob:']);
    expect(d['media-src']).toEqual(["'self'", 'blob:']);
    expect(PROD_CSP).not.toContain('unsafe-eval');
    expect(d['style-src']).toEqual(["'self'", "'unsafe-inline'"]);
    expect(PROD_CSP).not.toMatch(/https?:/);
    expect(PROD_CSP).not.toContain('*');
  });

  it('CSP для разработки разрешает только локальный сервер и его websocket', () => {
    const d = directives(DEV_CSP);
    expect(d['script-src']).toContain("'unsafe-eval'");
    expect(d['connect-src']).toEqual(expect.arrayContaining(['ws:', 'wss:', 'http://localhost:*', 'http://127.0.0.1:*']));
    expect(d['object-src']).toEqual(["'none'"]);
    expect(d['frame-src']).toEqual(["'none'"]);
    expect(DEV_CSP).not.toMatch(/https:/);
  });
});

describe('configureSession', () => {
  it('запрещает все разрешения и блокирует любые запросы, кроме ресурсов приложения', () => {
    const { hooks, ses } = fakeSession();
    configureSession(ses, null);
    expect(hooks.permissionRequest).toBeTypeOf('function');
    expect(hooks.permissionCheck).toBeTypeOf('function');

    const granted = vi.fn();
    hooks.permissionRequest?.({}, 'media', granted);
    expect(granted).toHaveBeenCalledWith(false);
    expect(hooks.permissionCheck?.()).toBe(false);

    const blocked = (url: string): boolean => {
      const cb = vi.fn();
      hooks.beforeRequest?.({ url }, cb);
      expect(cb).toHaveBeenCalledTimes(1);
      return cb.mock.calls[0][0].cancel;
    };
    expect(blocked('flare-app://bundle/control/index.html')).toBe(false);
    expect(blocked('flare-app://bundle/__media__?p=C%3A%5Cvideo.mp4')).toBe(false);
    expect(blocked('data:image/png;base64,AAAA')).toBe(false);
    expect(blocked('blob:flare-app://bundle/1234')).toBe(false);
    expect(blocked('devtools://devtools/bundled/inspector.html')).toBe(false);
    expect(blocked('chrome-extension://abcdef/page.html')).toBe(false);
    expect(blocked('https://example.com/')).toBe(true);
    expect(blocked('http://127.0.0.1:5173/control/index.html')).toBe(true);
    expect(blocked('ws://localhost:5173/')).toBe(true);
    expect(blocked('file:///C:/Windows/System32/cmd.exe')).toBe(true);
    expect(blocked('flare-app-evil://bundle/index.html')).toBe(true);

    // В рабочем режиме заголовки ответов не подменяются.
    expect(hooks.headersReceived).toBeNull();
  });

  it('в режиме разработки разрешает сервер Vite и добавляет к его ответам CSP', () => {
    const { hooks, ses } = fakeSession();
    const devUrl = 'http://localhost:5173';
    configureSession(ses, devUrl);

    const blocked = (url: string): boolean => {
      const cb = vi.fn();
      hooks.beforeRequest?.({ url }, cb);
      return cb.mock.calls[0][0].cancel;
    };
    expect(blocked(`${devUrl}/control/index.html`)).toBe(false);
    expect(blocked('ws://localhost:5173/')).toBe(false);
    expect(blocked('ws://127.0.0.1:5173/')).toBe(false);
    expect(blocked('http://example.com/')).toBe(true);
    expect(blocked('ws://example.com/')).toBe(true);

    const cbDev = vi.fn();
    hooks.headersReceived?.({ url: `${devUrl}/control/index.html`, responseHeaders: { 'X-Test': ['1'] } }, cbDev);
    expect(cbDev).toHaveBeenCalledWith({
      responseHeaders: { 'X-Test': ['1'], 'Content-Security-Policy': [DEV_CSP] },
    });

    const cbApp = vi.fn();
    hooks.headersReceived?.({ url: 'flare-app://bundle/control/index.html', responseHeaders: {} }, cbApp);
    expect(cbApp).toHaveBeenCalledWith({});
  });
});
