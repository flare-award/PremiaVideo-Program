import { describe, expect, it } from 'vitest';
import { clamp, formatDuration, formatSeconds, formatTimecode, parseTimecode } from '../../src/shared/timecode';

describe('formatTimecode', () => {
  it('форматирует секунды как ЧЧ:ММ:СС', () => {
    expect(formatTimecode(332.04)).toBe('00:05:32');
    expect(formatTimecode(0)).toBe('00:00:00');
    expect(formatTimecode(3661)).toBe('01:01:01');
    expect(formatTimecode(36000)).toBe('10:00:00');
  });

  it('по запросу показывает миллисекунды', () => {
    expect(formatTimecode(332.04, { ms: true })).toBe('00:05:32.040');
    expect(formatTimecode(9.9667, { ms: true })).toBe('00:00:09.967');
  });

  it('округляет до миллисекунд без переноса через 60', () => {
    expect(formatTimecode(59.9996, { ms: true })).toBe('00:01:00.000');
    expect(formatTimecode(59.9996)).toBe('00:01:00');
  });

  it('может скрывать часы, если их нет', () => {
    expect(formatTimecode(332, { hours: false })).toBe('05:32');
    expect(formatTimecode(3661, { hours: false })).toBe('01:01:01');
  });

  it('устойчив к отрицательным и нечисловым значениям', () => {
    expect(formatTimecode(-5)).toBe('00:00:00');
    expect(formatTimecode(Number.NaN)).toBe('00:00:00');
    expect(formatTimecode(Number.POSITIVE_INFINITY)).toBe('00:00:00');
  });
});

describe('formatDuration', () => {
  it('округляет вверх, чтобы таймер не показывал 00:00 раньше времени', () => {
    expect(formatDuration(134.2)).toBe('02:15');
    expect(formatDuration(134)).toBe('02:14');
    expect(formatDuration(0.4)).toBe('00:01');
    expect(formatDuration(0)).toBe('00:00');
  });

  it('показывает часы только при необходимости', () => {
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(59)).toBe('00:59');
  });

  it('устойчив к отрицательным и нечисловым значениям', () => {
    expect(formatDuration(-10)).toBe('00:00');
    expect(formatDuration(Number.NaN)).toBe('00:00');
  });
});

describe('parseTimecode', () => {
  it('разбирает основные форматы', () => {
    expect(parseTimecode('00:05:32')).toBe(332);
    expect(parseTimecode('00:05:32.040')).toBe(332.04);
    expect(parseTimecode('5:32')).toBe(332);
    expect(parseTimecode('332')).toBe(332);
    expect(parseTimecode('332.5')).toBe(332.5);
    expect(parseTimecode('332,5')).toBe(332.5);
    expect(parseTimecode('1:00:00')).toBe(3600);
  });

  it('игнорирует пробелы вокруг', () => {
    expect(parseTimecode('  10  ')).toBe(10);
    expect(parseTimecode(' 00 : 01 : 02 ')).toBe(62);
  });

  it('отклоняет некорректные строки', () => {
    expect(parseTimecode('')).toBeNull();
    expect(parseTimecode('   ')).toBeNull();
    expect(parseTimecode('abc')).toBeNull();
    expect(parseTimecode('-5')).toBeNull();
    expect(parseTimecode('1:2:3:4')).toBeNull();
    expect(parseTimecode('5:60')).toBeNull();
    expect(parseTimecode('1:60:00')).toBeNull();
    expect(parseTimecode('1.5:2')).toBeNull();
    expect(parseTimecode('1:2.5:3')).toBeNull();
    expect(parseTimecode('1..2')).toBeNull();
  });

  it('parseTimecode и formatTimecode согласованы', () => {
    for (const s of [0, 1.5, 59.999, 332.04, 3599.999, 3600, 36000]) {
      expect(parseTimecode(formatTimecode(s, { ms: true }))).toBeCloseTo(Math.round(s * 1000) / 1000, 6);
    }
  });
});

describe('clamp и formatSeconds', () => {
  it('clamp ограничивает значение', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });

  it('formatSeconds использует запятую как десятичный разделитель', () => {
    expect(formatSeconds(1.5)).toBe('1,5 с');
    expect(formatSeconds(0.25)).toBe('0,25 с');
    expect(formatSeconds(2)).toBe('2 с');
    expect(formatSeconds(Number.NaN)).toBe('0 с');
  });
});
