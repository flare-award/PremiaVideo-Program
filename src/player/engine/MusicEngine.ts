/**
 * Фоновая музыка пауз.
 *
 * Громкость управляется через Web Audio API (AudioParam): плавные переходы
 * выполняются кривыми setValueCurveAtTime без скачков. Поддерживается три
 * способа воспроизведения, выбираемых автоматически:
 *
 *  1. buffer  — трек декодируется в AudioBuffer и зацикливается без зазора
 *               (основной путь; используется для треков до 10 минут);
 *  2. element — HTMLAudioElement + MediaElementAudioSourceNode (для длинных
 *               треков или если декодирование не удалось);
 *  3. raw     — HTMLAudioElement с плавной громкостью через element.volume,
 *               если AudioContext недоступен (страховка).
 */

import { mediaUrl } from '../../shared/mediaUrl';
import type { MusicSnapshot, MusicState } from '../../shared/types';

/** Максимальная длительность трека для декодирования в память, секунды. */
export const MAX_BUFFER_DURATION = 600;
/** Сколько декодированных треков держать в памяти. */
const BUFFER_CACHE_SIZE = 2;
/** Запас для хвостового события после кривой, секунды. */
const CURVE_TAIL_MARGIN = 0.02;

export interface MusicPlayOptions {
  trackId: string;
  trackName: string;
  path: string;
  volume: number;
  fadeIn: number;
  onLoop?: (count: number) => void;
  onError?: (message: string) => void;
}

interface Backend {
  readonly kind: 'buffer' | 'element' | 'raw';
  readonly duration: number;
  start(offset: number): Promise<void>;
  stop(): void;
  loopCount(): number;
}

interface Fader {
  set(value: number): void;
  rampTo(target: number, duration: number): void;
  cancel(): void;
  value(): number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

// ───────────────────────── Плавное изменение громкости ─────────────────────────

/** Косинусная кривая: плавный старт и плавное окончание без изломов. */
function buildCurve(from: number, to: number, points = 48): Float32Array {
  const curve = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1);
    const k = 0.5 - 0.5 * Math.cos(Math.PI * x);
    curve[i] = from + (to - from) * k;
  }
  curve[0] = from;
  curve[points - 1] = to;
  return curve;
}

export class ParamFader implements Fader {
  /** Последняя ошибка планирования перехода (для диагностики и тестов). */
  error: string | null = null;

  constructor(
    private readonly ctx: AudioContext,
    private readonly param: AudioParam,
  ) {}

  set(value: number): void {
    const now = this.ctx.currentTime;
    try {
      this.param.cancelScheduledValues(0);
    } catch {
      // ignore
    }
    this.param.setValueAtTime(value, now);
  }

  rampTo(target: number, duration: number): void {
    const param = this.param;
    const dur = Math.max(0.005, duration);
    const current = param.value;
    const curve = buildCurve(current, target);
    // Время читаем непосредственно перед планированием: чем меньше окно между
    // чтением и вызовом, тем меньше расхождение с аудиопотоком.
    const now = this.ctx.currentTime;
    try {
      // Удерживаем текущее значение, даже если предыдущий переход ещё идёт.
      const hold = param.cancelAndHoldAtTime as ((t: number) => AudioParam) | undefined;
      if (typeof hold === 'function') {
        hold.call(param, now);
      } else {
        param.cancelScheduledValues(now);
        param.setValueAtTime(current, now);
      }
    } catch {
      try {
        param.cancelScheduledValues(now);
        param.setValueAtTime(current, now);
      } catch {
        // ignore
      }
    }
    this.error = null;
    let scheduled = false;
    try {
      param.setValueCurveAtTime(curve, now, dur);
      scheduled = true;
    } catch (e) {
      this.error = `кривая: ${errorText(e)} (now=${now}, dur=${dur}, current=${current}, цель=${target})`;
    }
    if (scheduled) {
      // Chrome сдвигает начало кривой вперёд до фактического текущего времени
      // аудиопотока, которое может отличаться от прочитанного на main thread.
      // Поэтому хвост ставим с запасом: его сдвиг вперёд безопасен, а попадание
      // внутрь кривой отменило бы её.
      try {
        param.setValueAtTime(target, Math.max(now, this.ctx.currentTime) + dur + CURVE_TAIL_MARGIN);
      } catch {
        // Кривая сама удерживает конечное значение — хвост не обязателен.
      }
      return;
    }
    try {
      param.cancelScheduledValues(now);
      param.setValueAtTime(current, now);
      param.linearRampToValueAtTime(target, now + dur);
    } catch (e) {
      this.error += ` | линейная: ${errorText(e)}`;
    }
  }

  cancel(): void {
    try {
      this.param.cancelScheduledValues(0);
    } catch {
      // ignore
    }
  }

  value(): number {
    return this.param.value;
  }
}

class VolumeFader implements Fader {
  private timer: number | null = null;

  constructor(private readonly el: HTMLMediaElement) {}

  set(value: number): void {
    this.cancel();
    this.el.volume = Math.min(1, Math.max(0, value));
  }

  rampTo(target: number, duration: number): void {
    this.cancel();
    const from = this.el.volume;
    const start = performance.now();
    const dur = Math.max(0.005, duration) * 1000;
    this.timer = window.setInterval(() => {
      const x = Math.min(1, (performance.now() - start) / dur);
      const k = 0.5 - 0.5 * Math.cos(Math.PI * x);
      this.el.volume = Math.min(1, Math.max(0, from + (target - from) * k));
      if (x >= 1) this.cancel();
    }, 16);
  }

  cancel(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  value(): number {
    return this.el.volume;
  }
}

// ───────────────────────── Способы воспроизведения ─────────────────────────

class BufferBackend implements Backend {
  readonly kind = 'buffer' as const;
  private source: AudioBufferSourceNode | null = null;
  private startedAt = 0;

  constructor(
    private readonly ctx: AudioContext,
    private readonly dest: AudioNode,
    private readonly buffer: AudioBuffer,
  ) {}

  get duration(): number {
    return this.buffer.duration;
  }

  async start(offset: number): Promise<void> {
    const source = this.ctx.createBufferSource();
    source.buffer = this.buffer;
    source.loop = true;
    source.connect(this.dest);
    const o = this.buffer.duration > 0 ? offset % this.buffer.duration : 0;
    source.start(0, o);
    this.source = source;
    this.startedAt = this.ctx.currentTime - o;
  }

  stop(): void {
    try {
      this.source?.stop();
    } catch {
      // ignore
    }
    try {
      this.source?.disconnect();
    } catch {
      // ignore
    }
    this.source = null;
  }

  loopCount(): number {
    const d = this.buffer.duration;
    return d > 0 ? Math.max(0, Math.floor((this.ctx.currentTime - this.startedAt) / d)) : 0;
  }
}

class ElementBackend implements Backend {
  readonly kind = 'element' as const;
  readonly element: HTMLAudioElement;
  private node: MediaElementAudioSourceNode | null = null;

  constructor(
    ctx: AudioContext,
    dest: AudioNode,
    private readonly url: string,
  ) {
    this.element = new Audio();
    this.element.preload = 'auto';
    this.element.loop = true;
    this.node = ctx.createMediaElementSource(this.element);
    this.node.connect(dest);
  }

  get duration(): number {
    return Number.isFinite(this.element.duration) ? this.element.duration : 0;
  }

  async start(offset: number): Promise<void> {
    this.element.src = this.url;
    if (offset > 0) this.element.currentTime = offset;
    await this.element.play();
  }

  stop(): void {
    try {
      this.element.pause();
    } catch {
      // ignore
    }
    try {
      this.node?.disconnect();
    } catch {
      // ignore
    }
    this.node = null;
    this.element.removeAttribute('src');
    this.element.load();
  }

  loopCount(): number {
    const d = this.duration;
    return d > 0 ? Math.floor(this.element.currentTime / d) : 0;
  }
}

class RawBackend implements Backend {
  readonly kind = 'raw' as const;
  readonly element: HTMLAudioElement;

  constructor(private readonly url: string) {
    this.element = new Audio();
    this.element.preload = 'auto';
    this.element.loop = true;
  }

  get duration(): number {
    return Number.isFinite(this.element.duration) ? this.element.duration : 0;
  }

  async start(offset: number): Promise<void> {
    this.element.src = this.url;
    if (offset > 0) this.element.currentTime = offset;
    await this.element.play();
  }

  stop(): void {
    try {
      this.element.pause();
    } catch {
      // ignore
    }
    this.element.removeAttribute('src');
    this.element.load();
  }

  loopCount(): number {
    const d = this.duration;
    return d > 0 ? Math.floor(this.element.currentTime / d) : 0;
  }
}

/** Длительность трека без полной загрузки (через метаданные медиаэлемента). */
function probeDuration(url: string, timeoutMs = 8000): Promise<number | null> {
  return new Promise((resolve) => {
    const a = new Audio();
    let done = false;
    const finish = (value: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      a.removeAttribute('src');
      try {
        a.load();
      } catch {
        // ignore
      }
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    a.preload = 'metadata';
    a.addEventListener('loadedmetadata', () => finish(Number.isFinite(a.duration) && a.duration > 0 ? a.duration : null));
    a.addEventListener('error', () => finish(null));
    a.src = url;
  });
}

// ───────────────────────── Движок музыки ─────────────────────────

export class MusicEngine {
  private ctx: AudioContext | null = null;
  private input: GainNode | null = null;
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Float32Array<ArrayBuffer> | null = null;

  private backend: Backend | null = null;
  private fader: Fader | null = null;

  private state: MusicState = 'off';
  private trackId: string | null = null;
  private trackName: string | null = null;
  private error: string | null = null;
  private gain = 0;
  private loops = 0;
  private lastLoop = 0;
  private token = 0;

  private fadeTimer: number | null = null;
  private loopTimer: number | null = null;
  private onLoop: ((count: number) => void) | null = null;
  private onError: ((message: string) => void) | null = null;

  private readonly cache = new Map<string, AudioBuffer>();
  private readonly decoding = new Map<string, Promise<AudioBuffer | null>>();
  private disposed = false;

  // ─────────────── Публичный интерфейс ───────────────

  /** Музыка сейчас играет, загружается или плавно включается. */
  isActive(): boolean {
    return this.state === 'loading' || this.state === 'fadingIn' || this.state === 'playing' || this.state === 'fadingOut';
  }

  getState(): MusicState {
    return this.state;
  }

  /** Заранее декодирует трек, чтобы музыка стартовала без задержки. */
  async prepare(trackId: string, path: string): Promise<boolean> {
    const key = `${trackId}|${path}`;
    if (this.cache.has(key)) return true;
    const ctx = await this.ensureContext();
    if (!ctx) return false;
    const buffer = await this.decode(path, key);
    return buffer !== null;
  }

  /** Запускает трек с плавным включением. */
  async play(opts: MusicPlayOptions): Promise<void> {
    if (this.disposed) return;
    const token = ++this.token;
    this.teardown();
    this.clearFadeTimer();
    this.state = 'loading';
    this.trackId = opts.trackId;
    this.trackName = opts.trackName;
    this.error = null;
    this.loops = 0;
    this.lastLoop = 0;
    this.onLoop = opts.onLoop ?? null;
    this.onError = opts.onError ?? null;

    try {
      const ctx = await this.ensureContext();
      const key = `${opts.trackId}|${opts.path}`;
      let backend: Backend;
      let fader: Fader;
      if (ctx && this.input && this.master) {
        let buffer: AudioBuffer | null = this.cache.get(key) ?? null;
        if (buffer) this.touch(key);
        else buffer = await this.decode(opts.path, key);
        if (token !== this.token) return;
        if (buffer) {
          backend = new BufferBackend(ctx, this.input, buffer);
        } else {
          backend = new ElementBackend(ctx, this.input, mediaUrl(opts.path));
        }
        fader = new ParamFader(ctx, this.master.gain);
      } else {
        const raw = new RawBackend(mediaUrl(opts.path));
        backend = raw;
        fader = new VolumeFader(raw.element);
      }

      fader.cancel();
      fader.set(0);
      await backend.start(0);
      if (token !== this.token) {
        backend.stop();
        return;
      }
      this.backend = backend;
      this.fader = fader;
      this.gain = opts.volume;
      fader.rampTo(opts.volume, opts.fadeIn);
      this.state = 'fadingIn';
      this.fadeTimer = window.setTimeout(() => {
        if (token === this.token && this.state === 'fadingIn') this.state = 'playing';
      }, Math.max(0, opts.fadeIn) * 1000 + 20);
      this.startLoopWatch(token);
    } catch (e) {
      if (token !== this.token) return;
      this.teardown();
      this.fail(token, `Не удалось воспроизвести музыку: ${errorText(e)}`);
    }
  }

  /** Плавно затихает музыку за указанное время и останавливает её. */
  async fadeOutAndStop(duration: number): Promise<void> {
    const token = this.token;
    const backend = this.backend;
    const fader = this.fader;
    if (!backend || !fader || !this.isActive() || this.state === 'loading') {
      // Музыка ещё не стартовала или уже остановлена — отменяем запуск.
      this.token++;
      this.teardown();
      this.state = 'off';
      this.gain = 0;
      return;
    }
    this.state = 'fadingOut';
    this.clearFadeTimer();
    this.stopLoopWatch();
    const d = Math.max(0.05, duration);
    fader.rampTo(0, d);
    await this.waitAudio(d);
    if (token !== this.token) return;
    this.teardown();
    this.state = 'off';
    this.gain = 0;
  }

  /** Экстренная остановка: короткое затухание без щелчка. */
  async stopNow(fade = 0.08): Promise<void> {
    this.token++;
    const backend = this.backend;
    const fader = this.fader;
    this.clearFadeTimer();
    this.stopLoopWatch();
    if (backend && fader && this.state !== 'off') {
      this.state = 'fadingOut';
      fader.rampTo(0, fade);
      await sleep(fade * 1000 + 30);
      if (backend === this.backend) this.teardown();
    } else {
      this.teardown();
    }
    this.state = 'stopped';
    this.gain = 0;
    this.error = null;
  }

  /** Мгновенная остановка без звука (сброс состояния). */
  cancel(): void {
    this.token++;
    this.clearFadeTimer();
    this.stopLoopWatch();
    this.teardown();
    this.state = 'off';
    this.gain = 0;
    this.error = null;
    this.trackId = null;
    this.trackName = null;
  }

  /** Меняет громкость уже играющей музыки (например, оператор поправил настройки). */
  setVolume(volume: number, ramp = 0.3): void {
    if (!this.fader || !this.isActive() || this.state === 'fadingOut') return;
    this.gain = volume;
    this.fader.rampTo(volume, ramp);
  }

  /** Текущий уровень сигнала 0..1 для индикатора. */
  getLevel(): number {
    if (this.state === 'off' || this.state === 'stopped' || this.state === 'error' || this.state === 'loading') return 0;
    if (this.analyser && this.timeData) {
      this.analyser.getFloatTimeDomainData(this.timeData);
      let sum = 0;
      for (let i = 0; i < this.timeData.length; i++) sum += this.timeData[i] * this.timeData[i];
      return Math.min(1, Math.sqrt(sum / this.timeData.length) * 3);
    }
    return this.fader ? this.fader.value() * 0.5 : 0;
  }

  snapshot(): MusicSnapshot {
    return {
      state: this.state,
      trackId: this.trackId,
      trackName: this.trackName,
      level: this.getLevel(),
      loopCount: this.loops,
      gain: this.gain,
      error: this.error,
      backend: this.backend?.kind ?? null,
    };
  }

  /** Узел, с которого можно снять сигнал для диагностики и тестов. */
  debugTap(): { ctx: AudioContext | null; input: GainNode | null; master: GainNode | null; backend: Backend | null; faderError: string | null } {
    return { ctx: this.ctx, input: this.input, master: this.master, backend: this.backend, faderError: this.fader instanceof ParamFader ? this.fader.error : null };
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
    this.cache.clear();
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined);
      this.ctx = null;
    }
  }

  // ─────────────── Внутреннее ───────────────

  private async ensureContext(): Promise<AudioContext | null> {
    if (this.disposed) return null;
    if (!this.ctx) {
      const AC: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      try {
        const ctx = new AC({ latencyHint: 'interactive' });
        const input = ctx.createGain();
        const master = ctx.createGain();
        master.gain.value = 0;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        input.connect(master);
        master.connect(ctx.destination);
        input.connect(analyser);
        this.ctx = ctx;
        this.input = input;
        this.master = master;
        this.analyser = analyser;
        this.timeData = new Float32Array(analyser.fftSize);
      } catch {
        this.ctx = null;
        return null;
      }
    }
    if (this.ctx.state !== 'running') {
      try {
        await Promise.race([this.ctx.resume(), sleep(700)]);
      } catch {
        // ignore
      }
    }
    return this.ctx.state === 'running' ? this.ctx : null;
  }

  private decode(path: string, key: string): Promise<AudioBuffer | null> {
    const existing = this.decoding.get(key);
    if (existing) return existing;
    const promise = (async (): Promise<AudioBuffer | null> => {
      try {
        const url = mediaUrl(path);
        const duration = await probeDuration(url);
        if (duration === null || duration > MAX_BUFFER_DURATION) return null;
        const ctx = this.ctx;
        if (!ctx) return null;
        const response = await fetch(url);
        if (!response.ok) throw new Error(`файл недоступен (${response.status})`);
        const data = await response.arrayBuffer();
        if (this.disposed) return null;
        const buffer = await ctx.decodeAudioData(data.slice(0));
        this.store(key, buffer);
        return buffer;
      } catch {
        return null;
      } finally {
        this.decoding.delete(key);
      }
    })();
    this.decoding.set(key, promise);
    return promise;
  }

  private store(key: string, buffer: AudioBuffer): void {
    this.cache.set(key, buffer);
    while (this.cache.size > BUFFER_CACHE_SIZE) {
      const oldest = this.cache.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private touch(key: string): void {
    const buffer = this.cache.get(key);
    if (!buffer) return;
    this.cache.delete(key);
    this.cache.set(key, buffer);
  }

  private teardown(): void {
    const backend = this.backend;
    this.backend = null;
    this.fader?.cancel();
    this.fader = null;
    backend?.stop();
  }

  private fail(token: number, message: string): void {
    if (token !== this.token) return;
    this.state = 'error';
    this.error = message;
    this.gain = 0;
    this.onError?.(message);
  }

  private clearFadeTimer(): void {
    if (this.fadeTimer !== null) {
      clearTimeout(this.fadeTimer);
      this.fadeTimer = null;
    }
  }

  private startLoopWatch(token: number): void {
    this.stopLoopWatch();
    this.loopTimer = window.setInterval(() => {
      if (token !== this.token || !this.backend) return;
      const count = this.backend.loopCount();
      if (count > this.lastLoop) {
        this.lastLoop = count;
        this.loops = count;
        this.onLoop?.(count);
      }
    }, 200);
  }

  private stopLoopWatch(): void {
    if (this.loopTimer !== null) {
      clearInterval(this.loopTimer);
      this.loopTimer = null;
    }
  }

  /** Ожидание по аудио-часам (с запасным вариантом по настенным часам). */
  private async waitAudio(seconds: number): Promise<void> {
    const wall = performance.now() + seconds * 1000 + 60;
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') {
      await sleep(seconds * 1000 + 30);
      return;
    }
    const target = ctx.currentTime + seconds;
    while (ctx.currentTime < target && performance.now() < wall) {
      await sleep(12);
    }
  }
}
