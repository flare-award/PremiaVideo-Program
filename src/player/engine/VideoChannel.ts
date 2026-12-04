/**
 * Обёртка над HTMLVideoElement: точное позиционирование на кадр,
 * отслеживание реально показанных кадров (requestVideoFrameCallback)
 * и ожидание событий с таймаутами, чтобы плеер никогда не зависал.
 */

export interface FrameInfo {
  /** Временная метка (PTS) показанного кадра, секунды. */
  mediaTime: number;
  /** Сколько кадров показано с начала воспроизведения элемента. */
  presentedFrames: number;
  /** Ожидаемое время вывода кадра на экран (performance.now, мс). */
  expectedDisplayTime: number;
  /** Момент вызова обработчика, performance.now(), мс. */
  at: number;
}

type FrameListener = (info: FrameInfo) => void;

/**
 * Насколько показанный кадр может отличаться от цели перехода, чтобы считаться
 * относящимся к новой позиции. Переход в Chromium точный (до кадра), поэтому
 * запас нужен только на длительность кадра и особенности декодера.
 */
const SEEK_FRAME_TOLERANCE = 0.25;
/** Сколько после начала перехода проверять кадры на принадлежность к новой позиции. */
const SEEK_CHECK_MS = 1500;

interface Waiter {
  resolve: (info: FrameInfo) => void;
  timer: number;
}

export class VideoChannel {
  readonly index: number;
  readonly el: HTMLVideoElement;

  /** Последний реально показанный кадр. */
  frame: FrameInfo = { mediaTime: 0, presentedFrames: 0, expectedDisplayTime: 0, at: 0 };

  onFrame: FrameListener | null = null;
  onEnded: (() => void) | null = null;
  onError: ((message: string) => void) | null = null;
  onPause: (() => void) | null = null;
  onPlay: (() => void) | null = null;

  private readonly hasRvfc: boolean;
  /** Момент начала последнего перехода, который изменил позицию элемента. */
  private seekAt = 0;
  /**
   * Цель последнего перехода: кадр, показанный до перехода, но обработчик
   * которого вызван уже после его начала, не должен считаться текущим —
   * иначе автомат примет решение по кадру из прошлой позиции.
   */
  private seekTarget: number | null = null;
  private seekCheckUntil = 0;
  private rvfcId: number | null = null;
  private rafId: number | null = null;
  private waiters: Waiter[] = [];
  private disposed = false;

  constructor(index: number, el: HTMLVideoElement) {
    this.index = index;
    this.el = el;
    this.hasRvfc = typeof (el as HTMLVideoElement).requestVideoFrameCallback === 'function';
    el.addEventListener('ended', this.handleEnded);
    el.addEventListener('error', this.handleError);
    el.addEventListener('pause', this.handlePause);
    el.addEventListener('play', this.handlePlay);
    this.schedule();
  }

  // ─────────────── Кадры ───────────────

  /**
   * true, если последний показанный кадр относится к текущей позиции элемента.
   * После перехода на другую позицию кадр остаётся «старым», пока не будет
   * показан новый, — иначе автомат мог бы принять решение по кадру из прошлого.
   */
  get frameCurrent(): boolean {
    return this.frame.at >= this.seekAt;
  }

  /** Момент начала последнего перехода, изменившего позицию (для автомата). */
  get frameSeekAt(): number {
    return this.seekAt;
  }

  private schedule(): void {
    if (this.disposed) return;
    if (this.hasRvfc) {
      this.rvfcId = this.el.requestVideoFrameCallback(this.onRvfc);
    } else {
      this.rafId = requestAnimationFrame(this.onRaf);
    }
  }

  private onRvfc = (_now: number, meta: VideoFrameCallbackMetadata): void => {
    this.rvfcId = null;
    // Время фиксируем в момент вызова: метка кадра (now) может отставать от
    // реального времени, если основной поток был занят.
    const at = performance.now();
    if (this.seekTarget !== null) {
      if (at <= this.seekCheckUntil && Math.abs(meta.mediaTime - this.seekTarget) > SEEK_FRAME_TOLERANCE) {
        // Кадр прежней позиции (показан до перехода, обработчик вызван позже).
        this.schedule();
        return;
      }
      this.seekTarget = null;
    }
    this.publish({
      mediaTime: meta.mediaTime,
      presentedFrames: meta.presentedFrames,
      expectedDisplayTime: meta.expectedDisplayTime,
      at,
    });
    this.schedule();
  };

  private onRaf = (now: number): void => {
    this.rafId = null;
    const el = this.el;
    if (!el.paused || el.seeking) {
      this.publish({
        mediaTime: el.currentTime,
        presentedFrames: el.getVideoPlaybackQuality?.().totalVideoFrames ?? 0,
        expectedDisplayTime: now,
        at: now,
      });
    }
    this.schedule();
  };

  private publish(info: FrameInfo): void {
    this.frame = info;
    const waiters = this.waiters;
    if (waiters.length) {
      this.waiters = [];
      for (const w of waiters) {
        clearTimeout(w.timer);
        w.resolve(info);
      }
    }
    this.onFrame?.(info);
  }

  /** Следующий показанный кадр (или текущий по таймауту). */
  waitForFrame(timeoutMs: number): Promise<FrameInfo> {
    return new Promise((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: window.setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== waiter);
          resolve(this.frame);
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  // ─────────────── Загрузка ───────────────

  load(url: string, timeoutMs = 30000): Promise<boolean> {
    const el = this.el;
    // Кадры прежнего источника больше не относятся к элементу.
    this.seekAt = performance.now();
    this.seekTarget = null;
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        el.removeEventListener('loadeddata', onLoaded);
        el.removeEventListener('error', onError);
        resolve(ok);
      };
      const onLoaded = () => finish(true);
      const onError = () => finish(false);
      const timer = window.setTimeout(() => finish(false), timeoutMs);
      // На случай, если данные уже готовы и событие не придёт повторно.
      const poll = window.setInterval(() => {
        if (el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) finish(true);
      }, 100);
      el.addEventListener('loadeddata', onLoaded);
      el.addEventListener('error', onError);
      try {
        el.src = url;
        el.load();
      } catch {
        finish(false);
      }
    });
  }

  unload(): void {
    this.seekAt = performance.now();
    this.seekTarget = null;
    try {
      this.el.pause();
      this.el.removeAttribute('src');
      this.el.load();
    } catch {
      // ignore
    }
  }

  // ─────────────── Управление ───────────────

  play(): Promise<void> {
    return this.el.play();
  }

  pause(): void {
    try {
      this.el.pause();
    } catch {
      // ignore
    }
  }

  get paused(): boolean {
    return this.el.paused;
  }

  get currentTime(): number {
    return this.el.currentTime;
  }

  get duration(): number {
    const d = this.el.duration;
    return Number.isFinite(d) ? d : 0;
  }

  get ready(): boolean {
    return this.el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  }

  get errorMessage(): string | null {
    const err = this.el.error;
    if (!err) return null;
    return describeMediaError(err);
  }

  /**
   * Переход на указанную позицию. Промис разрешается после события seeked
   * (кадр готов к показу) либо false при ошибке/таймауте.
   */
  seek(target: number, timeoutMs = 8000): Promise<boolean> {
    const el = this.el;
    if (!el.src) return Promise.resolve(false);
    const dur = this.duration;
    const clamped = dur > 0 ? Math.min(Math.max(0, target), dur) : Math.max(0, target);
    const before = el.currentTime;
    if (Math.abs(clamped - before) > 0.001) {
      this.seekAt = performance.now();
      this.seekTarget = clamped;
      this.seekCheckUntil = this.seekAt + SEEK_CHECK_MS;
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        el.removeEventListener('seeked', onSeeked);
        el.removeEventListener('error', onError);
        resolve(ok);
      };
      const onSeeked = () => finish(true);
      const onError = () => finish(false);
      const timer = window.setTimeout(() => finish(false), timeoutMs);
      // Если браузер не генерирует seeked (позиция не изменилась), завершаем сами.
      const poll = window.setInterval(() => {
        if (!el.seeking && el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(el.currentTime - clamped) < 0.05) {
          finish(true);
        }
      }, 80);
      el.addEventListener('seeked', onSeeked);
      el.addEventListener('error', onError);
      try {
        el.currentTime = clamped;
      } catch {
        finish(false);
      }
    });
  }

  /**
   * Переход на позицию с ожиданием реального показа кадра.
   * Возвращает временную метку показанного кадра (PTS) или null, если кадр
   * не удалось подтвердить — тогда позиция всё равно установлена.
   *
   * @param frameDur ожидаемая длительность кадра (для проверки уже показанного кадра)
   */
  async seekToFrame(target: number, timeoutMs = 8000, tolerance = 0.3, frameDur = 1 / 30): Promise<number | null> {
    const startedAt = performance.now();
    const ok = await this.seek(target, timeoutMs);
    if (!ok) return null;
    const el = this.el;
    const deadline = performance.now() + Math.max(500, timeoutMs - (performance.now() - startedAt));
    let info = this.frame;
    for (;;) {
      if (!el.seeking && this.frameCurrent) {
        // Показанный кадр должен быть рядом с целью.
        if (Math.abs(info.mediaTime - target) <= tolerance) return info.mediaTime;
        // На остановленном элементе уже может находиться нужный кадр
        // (повторный переход на ту же позицию не вызывает нового показа).
        if (el.paused && target - info.mediaTime >= -0.002 && target - info.mediaTime <= frameDur + 0.002) return info.mediaTime;
      }
      if (performance.now() >= deadline) return null;
      info = await this.waitForFrame(100);
    }
  }

  // ─────────────── События элемента ───────────────

  private handleEnded = (): void => {
    this.onEnded?.();
  };

  private handleError = (): void => {
    this.onError?.(this.errorMessage ?? 'Неизвестная ошибка видео');
  };

  private handlePause = (): void => {
    this.onPause?.();
  };

  private handlePlay = (): void => {
    this.onPlay?.();
  };

  dispose(): void {
    this.disposed = true;
    if (this.rvfcId !== null && this.hasRvfc) {
      try {
        this.el.cancelVideoFrameCallback(this.rvfcId);
      } catch {
        // ignore
      }
    }
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      w.resolve(this.frame);
    }
    this.waiters = [];
    this.el.removeEventListener('ended', this.handleEnded);
    this.el.removeEventListener('error', this.handleError);
    this.el.removeEventListener('pause', this.handlePause);
    this.el.removeEventListener('play', this.handlePlay);
    this.onFrame = null;
  }
}

export function describeMediaError(err: MediaError | null): string {
  if (!err) return 'Неизвестная ошибка видео';
  switch (err.code) {
    case MediaError.MEDIA_ERR_ABORTED:
      return 'Загрузка видео была прервана';
    case MediaError.MEDIA_ERR_NETWORK:
      return 'Ошибка чтения видеофайла (файл недоступен или перемещён)';
    case MediaError.MEDIA_ERR_DECODE:
      return 'Ошибка декодирования: видеофайл повреждён';
    case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
      return 'Формат видео не поддерживается или файл не найден';
    default:
      return err.message || 'Неизвестная ошибка видео';
  }
}
