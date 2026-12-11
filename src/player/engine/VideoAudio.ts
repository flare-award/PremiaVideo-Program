/**
 * Звук видео: выравнивание громкости.
 *
 * Звук обоих видеоэлементов проходит через одну цепочку Web Audio:
 *
 *   элементы → вход → регулятор громкости → ограничитель → громкость оператора → выход
 *                   ↘ (выравнивание выключено) ───────────→ громкость оператора → выход
 *
 * Регулятор — AudioWorklet (leveler.worklet.ts): он измеряет громкость по
 * ITU-R BS.1770 и плавно подстраивает усиление, поэтому тихая речь и громкая
 * музыка звучат на одном уровне. Если AudioWorklet недоступен, используется
 * компрессор DynamicsCompressorNode. Если Web Audio недоступен вовсе, звук
 * идёт напрямую через громкость видеоэлементов (без выравнивания).
 *
 * После подключения элементов их собственная громкость не используется:
 * она применяется в конце цепочки, уже после выравнивания.
 */

import { DEFAULT_LEVELER } from '../../shared/loudness';
import type { LevelerMode, LevelerSnapshot } from '../../shared/types';
import { resumeAudioContext } from './audioContext';
import levelerUrl from './leveler.worklet.ts?worker&url';

export interface VideoAudioOptions {
  enabled: boolean;
  volume: number;
  muted: boolean;
}

export interface VideoAudioDebug extends LevelerSnapshot {
  attached: boolean;
  /** Громкость входа, LUFS (последнее измерение регулятора). */
  loudness: number;
  /** Сколько видеоэлементов подключено к цепочке. */
  routed: number;
  /** Текущее усиление на выходе цепочки (громкость оператора × выключение звука). */
  outGain: number | null;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

export class VideoAudio {
  private attached = false;
  private preparing: Promise<boolean> | null = null;
  private enabled: boolean;
  private volume: number;
  private muted: boolean;
  private mode: Exclude<LevelerMode, 'off'> | 'off' = 'off';
  private readonly sources: MediaElementAudioSourceNode[] = [];
  private readonly routed = new Set<HTMLVideoElement>();
  private input: GainNode | null = null;
  private leveler: AudioWorkletNode | null = null;
  private wet: GainNode | null = null;
  private dry: GainNode | null = null;
  private out: GainNode | null = null;
  private meter = { gainDb: 0, loudness: -120 };
  private disposed = false;

  constructor(
    private readonly elements: readonly HTMLVideoElement[],
    opts: VideoAudioOptions,
  ) {
    this.enabled = opts.enabled;
    this.volume = clamp01(opts.volume);
    this.muted = opts.muted;
    this.applyToElements();
  }

  /** Подключены ли элементы к цепочке выравнивания. */
  get isAttached(): boolean {
    return this.attached;
  }

  /**
   * Готовит цепочку к воспроизведению: создаёт AudioContext, загружает регулятор
   * и подключает видеоэлементы. Возвращает false, если звук пойдёт без выравнивания.
   * Повторные вызовы (каждый запуск воспроизведения) только «будит» контекст.
   */
  async prepare(): Promise<boolean> {
    if (this.disposed || !this.enabled) return false;
    if (this.attached) return (await resumeAudioContext()) !== null;
    if (!this.preparing) {
      this.preparing = this.setup().finally(() => {
        this.preparing = null;
      });
    }
    return this.preparing;
  }

  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    if (this.attached) this.applyMix();
  }

  setVolume(volume: number, muted: boolean): void {
    this.volume = clamp01(volume);
    this.muted = muted;
    if (this.out) {
      const ctx = this.out.context;
      this.out.gain.setTargetAtTime(this.muted ? 0 : this.volume, ctx.currentTime, 0.015);
    }
    this.applyToElements();
  }

  snapshot(): LevelerSnapshot {
    const active = this.attached && this.enabled;
    return {
      enabled: this.enabled,
      mode: active ? this.mode : 'off',
      gainDb: active && this.mode === 'worklet' ? this.meter.gainDb : 0,
    };
  }

  debug(): VideoAudioDebug {
    return {
      ...this.snapshot(),
      attached: this.attached,
      loudness: this.meter.loudness,
      routed: this.routed.size,
      outGain: this.out ? this.out.gain.value : null,
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.leveler) this.leveler.port.onmessage = null;
    for (const node of [...this.sources, this.input, this.leveler, this.wet, this.dry, this.out]) {
      try {
        node?.disconnect();
      } catch {
        // ignore
      }
    }
    this.sources.length = 0;
    this.input = this.leveler = this.wet = this.dry = this.out = null;
    this.attached = false;
  }

  // ───────────────────────── Внутреннее ─────────────────────────

  private async setup(): Promise<boolean> {
    const ctx = await resumeAudioContext();
    if (!ctx || this.disposed) return false;

    let leveler: AudioWorkletNode | null = null;
    try {
      if (!ctx.audioWorklet) throw new Error('AudioWorklet недоступен');
      await ctx.audioWorklet.addModule(levelerUrl);
      if (this.disposed) return false;
      leveler = new AudioWorkletNode(ctx, 'flare-loudness-leveler', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        processorOptions: { ...DEFAULT_LEVELER },
      });
      leveler.port.onmessage = (e: MessageEvent<{ gainDb?: unknown; loudness?: unknown }>) => {
        const d = e.data;
        if (d && typeof d.gainDb === 'number' && typeof d.loudness === 'number') this.meter = { gainDb: d.gainDb, loudness: d.loudness };
      };
    } catch {
      // Регулятор недоступен — ниже используется компрессор.
      leveler = null;
    }

    const input = ctx.createGain();
    const out = ctx.createGain();
    const wet = ctx.createGain();
    const dry = ctx.createGain();
    out.gain.value = this.muted ? 0 : this.volume;
    wet.gain.value = this.enabled ? 1 : 0;
    dry.gain.value = this.enabled ? 0 : 1;
    input.connect(dry);
    dry.connect(out);

    if (leveler) {
      // Ограничитель: выравнивание поднимает тихие места, а пики не должны
      // уходить в перегруз.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -2;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.1;
      input.connect(leveler);
      leveler.connect(limiter);
      limiter.connect(wet);
      this.mode = 'worklet';
    } else {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -30;
      comp.knee.value = 20;
      comp.ratio.value = 12;
      comp.attack.value = 0.005;
      comp.release.value = 0.3;
      input.connect(comp);
      comp.connect(wet);
      this.mode = 'compressor';
    }
    wet.connect(out);
    out.connect(ctx.destination);

    // Источники подключаются последними: с этого момента звук элементов идёт
    // только через цепочку, а их собственная громкость не используется.
    for (const el of this.elements) {
      try {
        const src = ctx.createMediaElementSource(el);
        src.connect(input);
        this.sources.push(src);
        this.routed.add(el);
        el.volume = 1;
        el.muted = false;
      } catch {
        // Элемент остаётся со своей громкостью (см. applyToElements).
      }
    }

    this.input = input;
    this.leveler = leveler;
    this.wet = wet;
    this.dry = dry;
    this.out = out;
    this.attached = true;
    return true;
  }

  private applyMix(): void {
    if (!this.wet || !this.dry) return;
    const now = this.wet.context.currentTime;
    this.wet.gain.setTargetAtTime(this.enabled ? 1 : 0, now, 0.03);
    this.dry.gain.setTargetAtTime(this.enabled ? 0 : 1, now, 0.03);
  }

  /** Громкость элементов, которые не подключены к цепочке. */
  private applyToElements(): void {
    for (const el of this.elements) {
      if (this.routed.has(el)) continue;
      el.volume = this.volume;
      el.muted = this.muted;
    }
  }
}
