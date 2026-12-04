/**
 * Превью для пульта: уменьшенные кадры того, что сейчас на основном мониторе.
 *
 * Кадр снимается прямо с видеоэлемента плеера (без второго декодера),
 * уменьшается и кодируется в JPEG. Тяжёлая часть (масштабирование, чтение
 * пикселей, сжатие) выполняется в воркере, чтобы подготовка превью не
 * задерживала основной поток плеера: на машинах без аппаратного ускорения
 * синхронное кодирование в основном потоке занимало сотни миллисекунд и
 * сбивало расписание пауз. Если воркер недоступен, используется прежний путь
 * через холст в основном потоке.
 *
 * Во время паузы один и тот же кадр не пересылается повторно.
 */

import type { PreviewFrame } from '../../shared/types';
import type { PreviewWorkerRequest, PreviewWorkerResponse } from './preview.worker';

export interface PreviewSource {
  video: HTMLVideoElement | null;
  black: boolean;
  position: number;
}

/** Качество JPEG-превью. */
const JPEG_QUALITY = 0.72;
/** Сколько ждать ответа воркера, прежде чем перейти на основной поток. */
const WORKER_TIMEOUT_MS = 2000;
/**
 * Если кодирование дорогое (программный рендеринг без GPU), превью не должно
 * занимать больше ~1/6 времени: интервал до следующего кадра не меньше шести
 * длительностей последнего кодирования.
 */
const DUTY_FACTOR = 6;
/** Минимальная частота превью при любой стоимости кодирования — 1 кадр/с. */
const MAX_INTERVAL_MS = 1000;

interface Encoded {
  mime: string;
  data: string;
}

interface Waiting {
  resolve: (value: { mime: string; buffer: ArrayBuffer }) => void;
  reject: (error: Error) => void;
  timer: number;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk) as unknown as number[]);
  }
  return btoa(binary);
}

export class PreviewPublisher {
  private readonly canvas: OffscreenCanvas | HTMLCanvasElement;
  private readonly ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  private timer: number | null = null;
  private busy = false;
  private pending = false;
  private enabled = true;
  private seq = 0;
  private lastKey = '';
  private readonly intervalMs: number;
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  /** Момент, раньше которого следующий кадр не снимается (ограничение нагрузки). */
  private nextAt = 0;

  /** Статистика для диагностики и тестов. */
  readonly stats = { sent: 0, maxDrawMs: 0, lastDrawMs: 0, errors: 0, mode: 'main' as 'worker' | 'main' };

  constructor(
    private readonly width: number,
    private readonly height: number,
    private readonly getSource: () => PreviewSource,
    private readonly send: (frame: PreviewFrame) => void,
    fps = 12,
  ) {
    this.intervalMs = Math.round(1000 / fps);
    try {
      if (typeof OffscreenCanvas !== 'undefined') {
        this.canvas = new OffscreenCanvas(width, height);
        this.ctx = this.canvas.getContext('2d', { alpha: false, willReadFrequently: true });
      } else {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        this.canvas = c;
        this.ctx = c.getContext('2d', { alpha: false, willReadFrequently: true });
      }
    } catch {
      this.canvas = document.createElement('canvas');
      this.ctx = null;
    }
    this.initWorker();
  }

  start(): void {
    if (this.timer !== null) return;
    this.timer = window.setInterval(this.pump, this.intervalMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Полная остановка: таймер и воркер. */
  dispose(): void {
    this.stop();
    this.dropWorker(new Error('превью остановлено'));
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    this.lastKey = '';
    if (on) this.requestFrame();
  }

  /** Запросить отправку кадра (после смены состояния или переключения элементов). */
  requestFrame(): void {
    this.pending = true;
    // Смена состояния (переключение слоёв, чёрный экран) — отправляем сразу.
    this.nextAt = 0;
    this.pump();
  }

  // ───────────────────────── Воркер ─────────────────────────

  private initWorker(): void {
    if (typeof Worker === 'undefined' || typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return;
    try {
      const worker = new Worker(new URL('./preview.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event: MessageEvent<PreviewWorkerResponse>) => {
        const msg = event.data;
        const w = this.waiting.get(msg.id);
        if (!w) return;
        this.waiting.delete(msg.id);
        window.clearTimeout(w.timer);
        if (msg.ok) w.resolve({ mime: msg.mime, buffer: msg.buffer });
        else w.reject(new Error(msg.error));
      };
      worker.onerror = (event) => {
        event.preventDefault?.();
        this.dropWorker(new Error('воркер превью недоступен'));
      };
      worker.onmessageerror = () => this.dropWorker(new Error('ошибка сообщения воркера'));
      this.worker = worker;
      this.stats.mode = 'worker';
    } catch {
      this.worker = null;
      this.stats.mode = 'main';
    }
  }

  /** Отказаться от воркера и перейти на кодирование в основном потоке. */
  private dropWorker(error: Error): void {
    const worker = this.worker;
    this.worker = null;
    this.stats.mode = 'main';
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        // ignore
      }
    }
    for (const w of this.waiting.values()) {
      window.clearTimeout(w.timer);
      w.reject(error);
    }
    this.waiting.clear();
  }

  private encodeInWorker(bitmap: ImageBitmap | null, black: boolean): Promise<{ mime: string; buffer: ArrayBuffer }> {
    return new Promise((resolve, reject) => {
      const worker = this.worker;
      if (!worker) {
        bitmap?.close();
        reject(new Error('воркер превью недоступен'));
        return;
      }
      const id = this.nextId++;
      const timer = window.setTimeout(() => this.dropWorker(new Error('тайм-аут кодирования превью')), WORKER_TIMEOUT_MS);
      this.waiting.set(id, { resolve, reject, timer });
      const request: PreviewWorkerRequest = { id, bitmap, black, width: this.width, height: this.height, quality: JPEG_QUALITY };
      worker.postMessage(request, bitmap ? [bitmap] : []);
    });
  }

  // ───────────────────────── Кодирование ─────────────────────────

  private toBlob(): Promise<Blob> {
    if (typeof OffscreenCanvas !== 'undefined' && this.canvas instanceof OffscreenCanvas) {
      return this.canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
    }
    return new Promise((resolve, reject) => {
      (this.canvas as HTMLCanvasElement).toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('toBlob failed'))),
        'image/jpeg',
        JPEG_QUALITY,
      );
    });
  }

  private noteDraw(ms: number): void {
    this.stats.lastDrawMs = ms;
    if (ms > this.stats.maxDrawMs) this.stats.maxDrawMs = ms;
  }

  /** Снять текущий кадр и закодировать его в JPEG. */
  private async capture(video: HTMLVideoElement, black: boolean): Promise<Encoded> {
    const t0 = performance.now();
    if (this.worker) {
      // Снимок кадра — дешёвая операция (ссылка на кадр); всё остальное в воркере.
      const bitmap = black ? null : await createImageBitmap(video);
      this.noteDraw(performance.now() - t0);
      const encoded = await this.encodeInWorker(bitmap, black);
      return { mime: encoded.mime, data: toBase64(encoded.buffer) };
    }
    const ctx = this.ctx;
    if (!ctx) throw new Error('нет холста для превью');
    if (black) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, this.width, this.height);
    } else {
      // Уменьшение кадра выполняется асинхронно, чтобы не блокировать основной
      // поток на время чтения кадра видео.
      let bitmap: ImageBitmap | null = null;
      if (typeof createImageBitmap === 'function') {
        try {
          bitmap = await createImageBitmap(video, { resizeWidth: this.width, resizeHeight: this.height, resizeQuality: 'low' });
        } catch {
          bitmap = null;
        }
      }
      try {
        ctx.drawImage(bitmap ?? video, 0, 0, this.width, this.height);
      } finally {
        bitmap?.close();
      }
    }
    this.noteDraw(performance.now() - t0);
    const blob = await this.toBlob();
    return { mime: blob.type || 'image/jpeg', data: toBase64(await blob.arrayBuffer()) };
  }

  private pump = (): void => {
    if (!this.enabled || this.busy) return;
    if (performance.now() < this.nextAt) return;
    const source = this.getSource();
    const video = source.video;
    if (!video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      this.pending = true;
      return;
    }
    const key = `${source.black ? 'b' : 'v'}|${video.currentTime.toFixed(3)}|${video.paused ? 'p' : 'r'}`;
    if (video.paused && key === this.lastKey && !this.pending) return;
    this.busy = true;
    this.pending = false;
    const started = performance.now();
    void (async () => {
      try {
        const encoded = await this.capture(video, source.black);
        this.lastKey = key;
        this.stats.sent += 1;
        this.send({
          seq: ++this.seq,
          mime: encoded.mime,
          data: encoded.data,
          width: this.width,
          height: this.height,
          position: source.position,
          black: source.black,
        });
      } catch {
        this.stats.errors += 1;
      } finally {
        const cost = performance.now() - started;
        this.nextAt = performance.now() + Math.min(MAX_INTERVAL_MS, Math.max(this.intervalMs, cost * DUTY_FACTOR));
        this.busy = false;
        if (this.pending) this.pump();
      }
    })();
  };
}
