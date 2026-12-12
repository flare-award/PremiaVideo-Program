/**
 * Измерение громкости и закон управления усилением для выравнивания звука.
 *
 * Чистые функции без Web Audio: их использует обработчик AudioWorklet
 * (src/player/engine/leveler.worklet.ts), модульные тесты и запасной режим.
 *
 * За основу взята рекомендация ITU-R BS.1770: сигнал взвешивается K-фильтром
 * (два биквадратных звена), после чего измеряется его мощность в окне 400 мс.
 * Усиление плавно подстраивается так, чтобы громкость держалась на одной цели:
 * тихая речь поднимается, громкая музыка опускается.
 */

/** Коэффициенты биквадратного фильтра (прямая форма I, знаменатель нормирован). */
export interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Коэффициенты K-взвешивания для произвольной частоты дискретизации.
 * Первое звено — полочный фильтр высоких частот (+4 дБ), второе — фильтр
 * верхних частот (срез инфранизких частот).
 */
export function kWeightingCoefficients(sampleRate: number): [BiquadCoeffs, BiquadCoeffs] {
  const fs = Number.isFinite(sampleRate) && sampleRate > 8000 ? sampleRate : 48000;

  // Полка: f0 = 1681,97 Гц, усиление +4 дБ, добротность 0,707.
  const f1 = 1681.974450955533;
  const g1 = 3.999843853973347;
  const q1 = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f1) / fs);
  const vh = Math.pow(10, g1 / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a01 = 1 + k1 / q1 + k1 * k1;
  const shelf: BiquadCoeffs = {
    b0: (vh + (vb * k1) / q1 + k1 * k1) / a01,
    b1: (2 * (k1 * k1 - vh)) / a01,
    b2: (vh - (vb * k1) / q1 + k1 * k1) / a01,
    a1: (2 * (k1 * k1 - 1)) / a01,
    a2: (1 - k1 / q1 + k1 * k1) / a01,
  };

  // Фильтр верхних частот: f0 = 38,14 Гц, добротность 0,5.
  const f2 = 38.13547087602444;
  const q2 = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f2) / fs);
  const a02 = 1 + k2 / q2 + k2 * k2;
  const highpass: BiquadCoeffs = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k2 * k2 - 1)) / a02,
    a2: (1 - k2 / q2 + k2 * k2) / a02,
  };

  return [shelf, highpass];
}

/** Длительность подблока измерения, секунды. */
export const LEVELER_BLOCK_SEC = 0.1;
/** Сколько подблоков входит в окно измерения (4 × 100 мс = 400 мс). */
export const LEVELER_WINDOW_BLOCKS = 4;

/** Нижняя граница шкалы, LUFS (для тишины). */
export const SILENCE_LUFS = -120;

/**
 * Громкость (LUFS) по сумме средних квадратов K-взвешенных каналов.
 * Для стереосигнала суммируются мощности левого и правого каналов.
 */
export function loudnessFromMeanSquare(sum: number): number {
  if (!Number.isFinite(sum) || sum <= 0) return SILENCE_LUFS;
  return -0.691 + 10 * Math.log10(sum);
}

export interface LevelerParams {
  /** Целевая громкость, LUFS. */
  target: number;
  /** Максимальное ослабление, дБ. */
  minGainDb: number;
  /** Максимальное усиление, дБ. */
  maxGainDb: number;
  /** Ниже этой громкости сигнал считается тишиной: усиление не меняется. */
  gate: number;
  /** Постоянная времени ослабления (сигнал стал громче), секунды. */
  tauDown: number;
  /** Постоянная времени усиления (сигнал стал тише), секунды. */
  tauUp: number;
  /** Сколько секунд сигнал должен оставаться тише цели, прежде чем усиление начнёт расти. */
  holdSec: number;
}

export const DEFAULT_LEVELER: LevelerParams = {
  target: -18,
  minGainDb: -12,
  maxGainDb: 15,
  gate: -55,
  tauDown: 0.3,
  tauUp: 1.2,
  holdSec: 0.5,
};

export interface LevelerState {
  /** Текущее усиление, дБ. */
  gainDb: number;
  /** Сколько секунд подряд сигнал остаётся тише цели. */
  quiet: number;
}

const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/**
 * Один шаг регулятора (раз в LEVELER_BLOCK_SEC).
 *
 * - тишина (ниже порога) — усиление сохраняется, чтобы не поднимать шум;
 * - сигнал громче цели — усиление быстро уменьшается;
 * - сигнал тише цели — усиление растёт медленно и только после паузы holdSec,
 *   чтобы не «дышать» в промежутках между словами.
 */
export function levelerStep(state: LevelerState, loudness: number, dt: number, params: LevelerParams = DEFAULT_LEVELER): LevelerState {
  const { gainDb, quiet } = state;
  if (!Number.isFinite(loudness) || loudness < params.gate) return { gainDb, quiet: 0 };
  const desired = clamp(params.target - loudness, params.minGainDb, params.maxGainDb);
  if (desired < gainDb) {
    return { gainDb: gainDb + (desired - gainDb) * (1 - Math.exp(-dt / Math.max(1e-3, params.tauDown))), quiet: 0 };
  }
  if (desired > gainDb) {
    const q = quiet + dt;
    if (q < params.holdSec - 1e-6) return { gainDb, quiet: q };
    return { gainDb: gainDb + (desired - gainDb) * (1 - Math.exp(-dt / Math.max(1e-3, params.tauUp))), quiet: q };
  }
  return { gainDb, quiet: 0 };
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export function linearToDb(linear: number): number {
  return linear > 0 ? 20 * Math.log10(linear) : SILENCE_LUFS;
}
