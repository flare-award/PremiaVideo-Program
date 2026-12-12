import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LEVELER,
  LEVELER_BLOCK_SEC,
  SILENCE_LUFS,
  dbToLinear,
  kWeightingCoefficients,
  levelerStep,
  loudnessFromMeanSquare,
  type LevelerState,
} from '../../src/shared/loudness';

const close = (actual: number, expected: number, eps = 1e-9): void => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(eps);
};

/** Прогон регулятора на несколько секунд при постоянной громкости входа. */
function settle(loudness: number, seconds: number, start: LevelerState = { gainDb: 0, quiet: 0 }): LevelerState {
  let state = start;
  const steps = Math.round(seconds / LEVELER_BLOCK_SEC);
  for (let i = 0; i < steps; i++) state = levelerStep(state, loudness, LEVELER_BLOCK_SEC);
  return state;
}

describe('K-взвешивание (ITU-R BS.1770)', () => {
  it('на 48 кГц совпадает с табличными коэффициентами рекомендации', () => {
    const [shelf, highpass] = kWeightingCoefficients(48000);
    close(shelf.b0, 1.53512485958697, 1e-9);
    close(shelf.b1, -2.69169618940638, 1e-9);
    close(shelf.b2, 1.19839281085285, 1e-9);
    close(shelf.a1, -1.69065929318241, 1e-9);
    close(shelf.a2, 0.73248077421585, 1e-9);
    close(highpass.b0, 1, 1e-12);
    close(highpass.b1, -2, 1e-12);
    close(highpass.b2, 1, 1e-12);
    close(highpass.a1, -1.99004745483398, 1e-9);
    close(highpass.a2, 0.99007225036621, 1e-9);
  });

  it('на других частотах фильтры устойчивы', () => {
    for (const fs of [44100, 96000, 192000]) {
      for (const c of kWeightingCoefficients(fs)) {
        // Полюсы передаточной функции лежат внутри единичной окружности.
        const disc = c.a1 * c.a1 - 4 * c.a2;
        const roots = disc < 0 ? [(-c.a1 + Math.sqrt(-disc)) / 2, (-c.a1 - Math.sqrt(-disc)) / 2] : [(-c.a1 + Math.sqrt(disc)) / 2, (-c.a1 - Math.sqrt(disc)) / 2];
        for (const r of roots) {
          const magnitude = Number.isFinite(r) ? Math.abs(r) : 1 / Math.sqrt(Math.abs(c.a2));
          expect(magnitude).toBeLessThan(1);
        }
        for (const v of Object.values(c)) expect(Number.isFinite(v)).toBe(true);
      }
    }
  });
});

describe('loudnessFromMeanSquare', () => {
  it('синус амплитудой 1 в обоих каналах даёт −3,01 LUFS', () => {
    // Средний квадрат синуса амплитуды A равен A²/2; каналов два.
    close(loudnessFromMeanSquare(2 * 0.5), -0.691 + 10 * Math.log10(1), 1e-9);
  });

  it('тишина и некорректные значения дают нижнюю границу шкалы', () => {
    expect(loudnessFromMeanSquare(0)).toBe(SILENCE_LUFS);
    expect(loudnessFromMeanSquare(-1)).toBe(SILENCE_LUFS);
    expect(loudnessFromMeanSquare(Number.NaN)).toBe(SILENCE_LUFS);
  });
});

describe('levelerStep', () => {
  const p = DEFAULT_LEVELER;

  it('тихий сигнал поднимается до цели, но не выше максимума', () => {
    const s = settle(-30, 12);
    close(s.gainDb, p.target - -30, 0.2);
    expect(s.gainDb).toBeLessThanOrEqual(p.maxGainDb);
    expect(settle(-50, 30).gainDb).toBeCloseTo(p.maxGainDb, 6);
  });

  it('громкий сигнал опускается до цели, но не ниже минимума', () => {
    const s = settle(-8, 6);
    close(s.gainDb, p.target - -8, 0.1);
    expect(settle(0, 30).gainDb).toBeCloseTo(p.minGainDb, 6);
  });

  it('сигнал на цели не меняет усиление', () => {
    expect(settle(p.target, 5)).toEqual({ gainDb: 0, quiet: 0 });
  });

  it('тишина не поднимает усиление', () => {
    const s = settle(SILENCE_LUFS, 20, { gainDb: 6, quiet: 0 });
    expect(s.gainDb).toBe(6);
    expect(s.quiet).toBe(0);
  });

  it('усиление растёт только после паузы holdSec', () => {
    const first = levelerStep({ gainDb: 0, quiet: 0 }, -30, LEVELER_BLOCK_SEC);
    expect(first.gainDb).toBe(0);
    expect(first.quiet).toBeCloseTo(LEVELER_BLOCK_SEC, 6);
    const before = settle(-30, p.holdSec - LEVELER_BLOCK_SEC);
    expect(before.gainDb).toBe(0);
    const after = levelerStep(before, -30, LEVELER_BLOCK_SEC);
    expect(after.gainDb).toBeGreaterThan(0);
  });

  it('ослабление быстрее усиления', () => {
    const down = Math.abs(settle(-8, 1).gainDb);
    const up = settle(-28, 1.5).gainDb;
    expect(down).toBeGreaterThan(up);
  });

  it('короткий громкий всплеск не успевает раскачать усиление', () => {
    // Речь с паузами: тихий участок 0,3 с между словами не должен заметно менять усиление.
    let state: LevelerState = { gainDb: 5, quiet: 0 };
    for (let i = 0; i < 3; i++) state = levelerStep(state, -30, LEVELER_BLOCK_SEC);
    expect(state.gainDb).toBe(5);
  });

  it('устойчив к некорректным значениям', () => {
    expect(levelerStep({ gainDb: 3, quiet: 0 }, Number.NaN, 0.1)).toEqual({ gainDb: 3, quiet: 0 });
    expect(levelerStep({ gainDb: 3, quiet: 0 }, Number.POSITIVE_INFINITY, 0.1)).toEqual({ gainDb: 3, quiet: 0 });
  });
});

describe('перевод дБ ↔ линейное усиление', () => {
  it('0 дБ — единица, +6 дБ — примерно 2', () => {
    close(dbToLinear(0), 1, 1e-12);
    close(dbToLinear(6.0206), 2, 1e-4);
    close(dbToLinear(-20), 0.1, 1e-12);
  });
});
