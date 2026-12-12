/**
 * Обработчик AudioWorklet: автоматическое выравнивание громкости.
 *
 * Каждые 100 мс измеряет громкость сигнала (K-взвешивание, окно 400 мс —
 * как в ITU-R BS.1770) и плавно подстраивает усиление так, чтобы громкость
 * держалась на одной цели: тихая речь поднимается, громкая музыка опускается.
 * В тишине усиление не меняется, чтобы не поднимать шум.
 *
 * Модуль собирается отдельным файлом (см. VideoAudio.ts) и загружается через
 * audioWorklet.addModule().
 */

import {
  DEFAULT_LEVELER,
  LEVELER_BLOCK_SEC,
  LEVELER_WINDOW_BLOCKS,
  dbToLinear,
  kWeightingCoefficients,
  levelerStep,
  loudnessFromMeanSquare,
  type BiquadCoeffs,
  type LevelerParams,
} from '../../shared/loudness';

// В lib.dom.d.ts этих объявлений нет — они существуют только в AudioWorkletGlobalScope.
declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
  abstract process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean;
}
declare function registerProcessor(name: string, processor: new (options?: unknown) => AudioWorkletProcessor): void;
declare const sampleRate: number;

/** Сообщение раз в 200 мс: текущее усиление и измеренная громкость входа. */
export interface LevelerMessage {
  gainDb: number;
  loudness: number;
}

const CHANNELS = 2;
/** Число коэффициентов состояния одного звена (x1, x2, y1, y2). */
const STATE = 4;

class LoudnessLevelerProcessor extends AudioWorkletProcessor {
  private readonly params: LevelerParams;
  private readonly stages: BiquadCoeffs[];
  /** Состояние фильтров: канал × звено × 4. */
  private readonly state = new Float64Array(CHANNELS * 2 * STATE);
  private readonly hop: number;
  /** Суммы квадратов последних подблоков (кольцевой буфер). */
  private readonly subs = new Float64Array(LEVELER_WINDOW_BLOCKS);
  private subIndex = 0;
  private filled = 0;
  private acc = 0;
  private pos = 0;
  private gainDb = 0;
  private quiet = 0;
  private loudness = -120;
  /** Усиление в начале и в конце текущего подблока (линейное сглаживание). */
  private g0 = 1;
  private g1 = 1;
  private ticks = 0;

  constructor(options?: unknown) {
    super();
    const processorOptions = (options as { processorOptions?: Partial<LevelerParams> } | undefined)?.processorOptions;
    this.params = { ...DEFAULT_LEVELER, ...(processorOptions ?? {}) };
    this.stages = kWeightingCoefficients(sampleRate);
    this.hop = Math.max(1, Math.round(sampleRate * LEVELER_BLOCK_SEC));
  }

  /** K-взвешивание одного отсчёта канала. */
  private weight(channel: number, x: number): number {
    let v = x;
    for (let s = 0; s < this.stages.length; s++) {
      const c = this.stages[s];
      const o = (channel * this.stages.length + s) * STATE;
      const y = c.b0 * v + c.b1 * this.state[o] + c.b2 * this.state[o + 1] - c.a1 * this.state[o + 2] - c.a2 * this.state[o + 3];
      this.state[o + 1] = this.state[o];
      this.state[o] = v;
      this.state[o + 3] = this.state[o + 2];
      this.state[o + 2] = y;
      v = y;
    }
    return v;
  }

  private endBlock(): void {
    this.subs[this.subIndex] = this.acc;
    this.subIndex = (this.subIndex + 1) % LEVELER_WINDOW_BLOCKS;
    if (this.filled < LEVELER_WINDOW_BLOCKS) this.filled++;
    this.acc = 0;
    this.pos = 0;
    if (this.filled < LEVELER_WINDOW_BLOCKS) return;

    let sum = 0;
    for (let i = 0; i < LEVELER_WINDOW_BLOCKS; i++) sum += this.subs[i];
    this.loudness = loudnessFromMeanSquare(sum / (LEVELER_WINDOW_BLOCKS * this.hop));

    const next = levelerStep({ gainDb: this.gainDb, quiet: this.quiet }, this.loudness, LEVELER_BLOCK_SEC, this.params);
    this.gainDb = next.gainDb;
    this.quiet = next.quiet;
    this.g0 = this.g1;
    this.g1 = dbToLinear(this.gainDb);

    if (++this.ticks % 2 === 0) {
      const message: LevelerMessage = { gainDb: this.gainDb, loudness: this.loudness };
      this.port.postMessage(message);
    }
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const input = inputs[0];
    const frames = output[0].length;
    const audible = Boolean(input && input.length > 0 && input[0] && input[0].length > 0);
    for (let i = 0; i < frames; i++) {
      // Усиление линейно меняется внутри подблока: так переходы не дают щелчков.
      const g = this.g0 + (this.g1 - this.g0) * (this.pos / this.hop);
      let power = 0;
      for (let c = 0; c < output.length; c++) {
        const src = audible && c < input.length ? input[c] : null;
        const x = src ? src[i] : 0;
        if (c < CHANNELS) {
          const w = this.weight(c, x);
          power += w * w;
        }
        output[c][i] = x * g;
      }
      this.acc += power;
      if (++this.pos >= this.hop) this.endBlock();
    }
    return true;
  }
}

registerProcessor('flare-loudness-leveler', LoudnessLevelerProcessor);
