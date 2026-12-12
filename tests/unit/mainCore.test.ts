import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveMedia, serveStatic } from '../../src/main/core/httpServe';
import { checkFiles, isAllowedMediaPath, mimeFor, normalizeMediaPath, projectMediaPaths } from '../../src/main/core/mediaFiles';
import { SessionTracker, statusFromTelemetry } from '../../src/main/core/session';
import type { PlayerTelemetry, Project } from '../../src/shared/types';

let dir: string;
let mediaFile: string;
let staticDir: string;
const CONTENT = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flare-http-'));
  mediaFile = path.join(dir, 'clip.mp4');
  fs.writeFileSync(mediaFile, CONTENT);
  fs.writeFileSync(path.join(dir, 'empty.mp3'), Buffer.alloc(0));
  staticDir = path.join(dir, 'renderer');
  fs.mkdirSync(path.join(staticDir, 'player'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>Пульт</title>');
  fs.writeFileSync(path.join(staticDir, 'player', 'index.html'), '<!doctype html><title>Плеер</title>');
  fs.writeFileSync(path.join(staticDir, 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'секрет');
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const mediaUrl = (p: string): URL => new URL(`http://localhost/__media__?p=${encodeURIComponent(p)}`);
const allow = (p: string): boolean => p === mediaFile || p === path.join(dir, 'empty.mp3');
const body = async (res: Response): Promise<Buffer> => Buffer.from(await res.arrayBuffer());

describe('serveMedia', () => {
  it('отдаёт файл целиком', async () => {
    const res = await serveMedia(new Request('http://localhost/__media__'), mediaUrl(mediaFile), allow);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('video/mp4');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Content-Length')).toBe(String(CONTENT.length));
    expect(await body(res)).toEqual(CONTENT);
  });

  it('поддерживает частичные запросы', async () => {
    const req = (range: string): Request => new Request('http://localhost/__media__', { headers: { Range: range } });
    let res = await serveMedia(req('bytes=0-9'), mediaUrl(mediaFile), allow);
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe(`bytes 0-9/${CONTENT.length}`);
    expect(res.headers.get('Content-Length')).toBe('10');
    expect((await body(res)).toString()).toBe('0123456789');

    res = await serveMedia(req('bytes=30-'), mediaUrl(mediaFile), allow);
    expect(res.status).toBe(206);
    expect((await body(res)).toString()).toBe('uvwxyz');

    res = await serveMedia(req('bytes=-6'), mediaUrl(mediaFile), allow);
    expect(res.status).toBe(206);
    expect((await body(res)).toString()).toBe('uvwxyz');

    res = await serveMedia(req('bytes=10-9999'), mediaUrl(mediaFile), allow);
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe(`bytes 10-${CONTENT.length - 1}/${CONTENT.length}`);
    expect((await body(res)).toString()).toBe('abcdefghijklmnopqrstuvwxyz');
  });

  it('отвечает 416 на некорректный диапазон', async () => {
    for (const range of ['bytes=9999-', 'bytes=20-10', 'bytes=-', 'bytes=abc', 'items=0-5']) {
      const res = await serveMedia(new Request('http://localhost/__media__', { headers: { Range: range } }), mediaUrl(mediaFile), allow);
      expect(res.status, range).toBe(416);
      expect(res.headers.get('Content-Range')).toBe(`bytes */${CONTENT.length}`);
    }
  });

  it('на HEAD возвращает только заголовки', async () => {
    const res = await serveMedia(new Request('http://localhost/__media__', { method: 'HEAD' }), mediaUrl(mediaFile), allow);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Length')).toBe(String(CONTENT.length));
    expect(await body(res)).toHaveLength(0);
  });

  it('пустой файл отдаётся без ошибки', async () => {
    const res = await serveMedia(new Request('http://localhost/__media__'), mediaUrl(path.join(dir, 'empty.mp3')), allow);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(res.headers.get('Content-Length')).toBe('0');
  });

  it('запрещает доступ к файлам вне проекта', async () => {
    const secret = path.join(dir, 'secret.txt');
    expect((await serveMedia(new Request('http://localhost/__media__'), mediaUrl(secret), allow)).status).toBe(403);
    const noParam = new URL('http://localhost/__media__');
    expect((await serveMedia(new Request('http://localhost/__media__'), noParam, () => true)).status).toBe(403);
  });

  it('доступ определяется переданной проверкой: разрешённый файл отдаётся', async () => {
    const secret = path.join(dir, 'secret.txt');
    const res = await serveMedia(new Request('http://localhost/__media__'), mediaUrl(secret), () => true);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
  });

  it('возвращает 404 для отсутствующего файла и каталога', async () => {
    expect((await serveMedia(new Request('http://localhost/__media__'), mediaUrl(path.join(dir, 'нет.mp4')), () => true)).status).toBe(404);
    expect((await serveMedia(new Request('http://localhost/__media__'), mediaUrl(dir), () => true)).status).toBe(404);
  });
});

describe('serveStatic', () => {
  it('отдаёт файлы интерфейса с правильным типом', async () => {
    const res = await serveStatic(staticDir, '/index.html');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(await res.text()).toContain('Пульт');

    const js = await serveStatic(staticDir, '/app.js');
    expect(js.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
  });

  it('по пути каталога отдаёт index.html', async () => {
    expect(await (await serveStatic(staticDir, '/')).text()).toContain('Пульт');
    expect(await (await serveStatic(staticDir, '/player/')).text()).toContain('Плеер');
  });

  it('возвращает 404 для отсутствующих файлов', async () => {
    expect((await serveStatic(staticDir, '/нет.html')).status).toBe(404);
  });

  it('не выпускает за пределы каталога сборки', async () => {
    for (const p of ['/../secret.txt', '/player/../../secret.txt', '/..%2Fsecret.txt']) {
      const res = await serveStatic(staticDir, p);
      expect(res.status, p).toBe(403);
    }
  });

  it('добавляет переданные заголовки', async () => {
    const res = await serveStatic(staticDir, '/index.html', { 'Content-Security-Policy': "default-src 'self'" });
    expect(res.headers.get('Content-Security-Policy')).toBe("default-src 'self'");
  });
});

describe('mediaFiles', () => {
  it('определяет типы файлов', () => {
    expect(mimeFor('a.MP4')).toBe('video/mp4');
    expect(mimeFor('a.mkv')).toBe('video/x-matroska');
    expect(mimeFor('a.mp3')).toBe('audio/mpeg');
    expect(mimeFor('a.flac')).toBe('audio/flac');
    expect(mimeFor('a.bin')).toBe('application/octet-stream');
    expect(mimeFor('без расширения')).toBe('application/octet-stream');
  });

  it('разрешает только файлы проекта', () => {
    const project: Project = {
      version: 1,
      name: 'П',
      video: { path: mediaFile, name: 'clip.mp4' },
      tracks: [{ id: 't1', path: '/music/a.mp3', name: 'a.mp3' }],
      pauses: [],
      settings: {
        playerDisplayId: null,
        controlDisplayId: null,
        openPlayerOnStart: true,
        fullscreenOnOpen: true,
        playerAlwaysOnTop: true,
        previewEnabled: true,
        endBehavior: 'hold',
        videoVolume: 1,
        defaultMusicVolume: 0.8,
        defaultFadeIn: 1.5,
        defaultFadeOut: 1.5,
        hardwareAcceleration: true,
      },
      updatedAt: '',
    };
    expect(projectMediaPaths(project)).toEqual([mediaFile, '/music/a.mp3']);
    expect(isAllowedMediaPath(project, mediaFile)).toBe(true);
    expect(isAllowedMediaPath(project, '/music/a.mp3')).toBe(true);
    expect(isAllowedMediaPath(project, path.join(dir, 'secret.txt'))).toBe(false);
    expect(isAllowedMediaPath(project, `${mediaFile}/../../secret.txt`)).toBe(false);
    expect(isAllowedMediaPath(project, '')).toBe(false);
    expect(normalizeMediaPath('/a/../b/./c.mp4')).toBe(path.normalize('/b/c.mp4'));
  });

  it('проверяет наличие файлов проекта', () => {
    const project = {
      version: 1,
      name: 'П',
      video: { path: mediaFile, name: 'clip.mp4' },
      tracks: [
        { id: 't1', path: path.join(dir, 'нет.mp3'), name: 'нет.mp3' },
        { id: 't2', path: dir, name: 'каталог' },
      ],
      pauses: [],
      settings: {} as Project['settings'],
      updatedAt: '',
    } as Project;
    const statuses = checkFiles(project);
    expect(statuses).toHaveLength(3);
    expect(statuses[0]).toMatchObject({ kind: 'video', id: 'video', exists: true, size: CONTENT.length });
    expect(statuses[1]).toMatchObject({ kind: 'track', id: 't1', exists: false, size: null });
    expect(statuses[2]).toMatchObject({ kind: 'track', id: 't2', exists: false, size: null });
  });
});

describe('состояние сеанса', () => {
  it('переводит статусы плеера в статусы сеанса', () => {
    expect(statusFromTelemetry({ status: 'playing' })).toBe('playing');
    expect(statusFromTelemetry({ status: 'pausing' })).toBe('playing');
    expect(statusFromTelemetry({ status: 'pauseActive' })).toBe('pauseActive');
    expect(statusFromTelemetry({ status: 'resuming' })).toBe('pauseActive');
    expect(statusFromTelemetry({ status: 'ended' })).toBe('ended');
    expect(statusFromTelemetry({ status: 'error' })).toBe('error');
    expect(statusFromTelemetry({ status: 'idle' })).toBe('idle');
    expect(statusFromTelemetry({ status: 'paused' })).toBe('paused');
    expect(statusFromTelemetry({ status: 'loading' })).toBe('paused');
  });

  it('обновляет состояние по телеметрии и сообщает об изменении статуса', () => {
    const tracker = new SessionTracker();
    const telemetry = (over: Partial<PlayerTelemetry>): PlayerTelemetry => ({ status: 'paused', position: 0, seeking: false, activePauseId: null, ...over }) as PlayerTelemetry;
    expect(tracker.update(telemetry({ status: 'playing', position: 12.5 }))).toBe(true);
    expect(tracker.get()).toMatchObject({ position: 12.5, status: 'playing', activePauseId: null });
    expect(tracker.update(telemetry({ status: 'playing', position: 13 }))).toBe(false);
    // Во время перехода позиция не фиксируется.
    expect(tracker.update(telemetry({ status: 'playing', position: 99, seeking: true }))).toBe(false);
    expect(tracker.get().position).toBe(13);
    expect(tracker.update(telemetry({ status: 'pauseActive', position: 10, activePauseId: 'pau-1' }))).toBe(true);
    expect(tracker.get()).toMatchObject({ status: 'pauseActive', activePauseId: 'pau-1' });
    expect(tracker.update(telemetry({ status: 'playing', position: 10, activePauseId: 'pau-1' }))).toBe(true);
  });

  it('не затирает сохранённое состояние, пока плеер загружает видео', () => {
    const tracker = new SessionTracker();
    tracker.restore({ position: 12.5, status: 'playing', activePauseId: null, updatedAt: 1 });
    const loading = { status: 'loading', position: 0, seeking: false, activePauseId: null } as PlayerTelemetry;
    expect(tracker.update(loading)).toBe(false);
    expect(tracker.get()).toMatchObject({ position: 12.5, status: 'playing', activePauseId: null });
  });

  it('восстанавливает сохранённое состояние', () => {
    const tracker = new SessionTracker();
    tracker.restore({ position: -5, status: 'pauseActive', activePauseId: 'pau-1', updatedAt: 1 });
    expect(tracker.get()).toMatchObject({ position: 0, status: 'pauseActive', activePauseId: 'pau-1' });
    tracker.restore(null);
    expect(tracker.get()).toMatchObject({ position: 0, status: 'pauseActive' });
  });

  it('сохраняет точку продолжения, выбранную оператором во время паузы', () => {
    const tracker = new SessionTracker();
    const telemetry = (over: Partial<PlayerTelemetry>): PlayerTelemetry => ({ status: 'paused', position: 0, seeking: false, activePauseId: null, ...over }) as PlayerTelemetry;
    tracker.update(telemetry({ status: 'pauseActive', position: 10, activePauseId: 'pau-1' }));
    expect(tracker.get().resumeTarget).toBeNull();
    tracker.update(telemetry({ status: 'pauseActive', position: 4, activePauseId: 'pau-1', resumeTarget: 4 }));
    expect(tracker.get()).toMatchObject({ position: 4, status: 'pauseActive', activePauseId: 'pau-1', resumeTarget: 4 });
    tracker.update(telemetry({ status: 'playing', position: 4.2, activePauseId: null, resumeTarget: null }));
    expect(tracker.get().resumeTarget).toBeNull();

    // После перезапуска точка продолжения восстанавливается вместе с паузой.
    tracker.restore({ position: 4, status: 'pauseActive', activePauseId: 'pau-1', resumeTarget: 4, updatedAt: 1 });
    expect(tracker.get().resumeTarget).toBe(4);
    tracker.restore({ position: 4, status: 'pauseActive', activePauseId: 'pau-1', resumeTarget: Number.NaN, updatedAt: 1 });
    expect(tracker.get().resumeTarget).toBeNull();
    tracker.restore({ position: 4, status: 'pauseActive', activePauseId: 'pau-1', updatedAt: 1 });
    expect(tracker.get().resumeTarget).toBeNull();
  });

  it('сохраняет кадр, удерживаемый на экране при ручной паузе', () => {
    const tracker = new SessionTracker();
    const telemetry = (over: Partial<PlayerTelemetry>): PlayerTelemetry => ({ status: 'paused', position: 0, seeking: false, activePauseId: null, ...over }) as PlayerTelemetry;
    tracker.update(telemetry({ status: 'paused', position: 71.5 }));
    expect(tracker.get().holdFrameTime).toBeNull();
    tracker.update(telemetry({ status: 'paused', position: 80, resumeTarget: 80, holdFrameTime: 71.5 }));
    expect(tracker.get()).toMatchObject({ position: 80, status: 'paused', resumeTarget: 80, holdFrameTime: 71.5 });
    tracker.update(telemetry({ status: 'playing', position: 80.4, resumeTarget: null, holdFrameTime: null }));
    expect(tracker.get().holdFrameTime).toBeNull();

    // После перезапуска удержание восстанавливается вместе с точкой продолжения.
    tracker.restore({ position: 80, status: 'paused', activePauseId: null, resumeTarget: 80, holdFrameTime: 71.5, updatedAt: 1 });
    expect(tracker.get().holdFrameTime).toBe(71.5);
    tracker.restore({ position: 80, status: 'paused', activePauseId: null, resumeTarget: 80, holdFrameTime: Number.NaN, updatedAt: 1 });
    expect(tracker.get().holdFrameTime).toBeNull();
  });
});
