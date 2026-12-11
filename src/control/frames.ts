/**
 * Захват кадров видео для пульта: миниатюры шкалы времени и превью «что дальше».
 *
 * Пульт не воспроизводит видео: скрытый элемент переводится на нужную позицию,
 * с неё снимается один кадр и элемент остаётся на паузе. Звук не используется.
 * Запросы одного экземпляра выполняются строго по очереди — одновременные
 * переходы одного элемента недопустимы.
 */

import { mediaUrl } from '../shared/mediaUrl';

export interface GrabOptions {
  width: number;
  height: number;
  /** MIME-тип результата (по умолчанию JPEG). */
  type?: string;
  quality?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

const LOAD_TIMEOUT_MS = 30000;
const SEEK_TIMEOUT_MS = 15000;
/** Сколько ждать кадр после перехода, если браузер не сообщил о новом кадре. */
const FRAME_TIMEOUT_MS = 200;

export class FrameGrabber {
  private readonly video: HTMLVideoElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private chain: Promise<unknown> = Promise.resolve();
  private path: string | null = null;
  private loading: Promise<boolean> | null = null;
  /** Номер поколения: запросы, поставленные до cancel(), не выполняются. */
  private generation = 0;
  private disposed = false;

  constructor() {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    video.playsInline = true;
    video.disablePictureInPicture = true;
    video.setAttribute('aria-hidden', 'true');
    video.tabIndex = -1;
    // Элемент должен находиться в документе: у отсоединённого элемента браузер
    // не обновляет текущий кадр, и снимок получается с предыдущей позиции.
    // Элемент невидим (прозрачность 0,01) и не участвует в навигации.
    video.style.cssText = 'position:fixed;left:0;top:0;width:160px;height:90px;opacity:0.01;pointer-events:none;z-index:-1';
    (document.body ?? document.documentElement).appendChild(video);
    this.video = video;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
  }

  /**
   * Кадр на заданной позиции в виде data URL или null, если кадр получить не
   * удалось (файл недоступен, переход не завершился, запрос отменён).
   */
  grab(path: string, time: number, options: GrabOptions): Promise<string | null> {
    if (this.disposed) return Promise.resolve(null);
    const generation = this.generation;
    const job = this.chain.then(
      () => (generation === this.generation ? this.grabBody(path, time, options) : null),
      () => null,
    );
    this.chain = job.catch(() => undefined);
    return job;
  }

  /** Отменяет запросы, которые ещё не начали выполняться. */
  cancel(): void {
    this.generation++;
  }

  dispose(): void {
    this.disposed = true;
    this.generation++;
    try {
      this.video.removeAttribute('src');
      this.video.load();
      this.video.remove();
    } catch {
      // ignore
    }
  }

  // ───────────────────────── Внутреннее ─────────────────────────

  private async grabBody(path: string, time: number, options: GrabOptions): Promise<string | null> {
    const { ctx } = this;
    if (this.disposed || !ctx) return null;
    if (!(await this.open(path)) || this.disposed) return null;
    if (!(await this.seekTo(time)) || this.disposed) return null;
    await this.waitForFrame();
    if (this.disposed) return null;

    const { width, height } = options;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!(vw > 0 && vh > 0)) return null;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;

    // Кадр вписывается в размеры результата по принципу «cover»: лишнее обрезается.
    const aspect = width / height;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (vw / vh > aspect) {
      sw = vh * aspect;
      sx = (vw - sw) / 2;
    } else {
      sh = vw / aspect;
      sy = (vh - sh) / 2;
    }
    try {
      ctx.drawImage(this.video, sx, sy, sw, sh, 0, 0, width, height);
      return this.canvas.toDataURL(options.type ?? 'image/jpeg', options.quality ?? 0.75);
    } catch {
      return null;
    }
  }

  /**
   * Ждёт кадр, соответствующий новой позиции: событие seeked приходит раньше,
   * чем браузер сменит текущий кадр элемента.
   */
  private waitForFrame(): Promise<void> {
    const video = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (typeof video.requestVideoFrameCallback !== 'function') return sleep(60);
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, FRAME_TIMEOUT_MS);
      try {
        video.requestVideoFrameCallback(() => finish());
      } catch {
        finish();
      }
    });
  }

  /** Загружает файл, если он ещё не загружен. */
  private open(path: string): Promise<boolean> {
    if (this.path === path && this.loading) return this.loading;
    this.path = path;
    const video = this.video;
    this.loading = new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        window.clearInterval(poll);
        video.removeEventListener('loadeddata', onLoad);
        video.removeEventListener('error', onError);
        resolve(ok);
      };
      const onLoad = (): void => finish(true);
      const onError = (): void => finish(false);
      const timer = window.setTimeout(() => finish(false), LOAD_TIMEOUT_MS);
      const poll = window.setInterval(() => {
        if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) finish(true);
      }, 100);
      video.addEventListener('loadeddata', onLoad);
      video.addEventListener('error', onError);
      try {
        video.src = mediaUrl(path);
        video.load();
      } catch {
        finish(false);
      }
    });
    return this.loading;
  }

  private seekTo(time: number): Promise<boolean> {
    const video = this.video;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const target = duration > 0 ? Math.min(Math.max(0, time), Math.max(0, duration - 0.001)) : Math.max(0, time);
    if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(video.currentTime - target) < 0.001) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        window.clearInterval(poll);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
        resolve(ok);
      };
      const onSeeked = (): void => finish(true);
      const onError = (): void => finish(false);
      const timer = window.setTimeout(() => finish(false), SEEK_TIMEOUT_MS);
      const poll = window.setInterval(() => {
        if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(video.currentTime - target) < 0.05) finish(true);
      }, 80);
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('error', onError);
      try {
        video.currentTime = target;
      } catch {
        finish(false);
      }
    });
  }
}
