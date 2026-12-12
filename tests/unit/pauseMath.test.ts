import { describe, expect, it } from 'vitest';
import {
  MAX_FADE,
  MIN_PAUSE_GAP,
  NEXT_EPS,
  findNextPause,
  findPauseAt,
  findPrevPause,
  getEffectivePauses,
  holdsHallFrame,
  isListPause,
  pauseLength,
  pauseVisualState,
  preRollPosition,
  resolveSeekTarget,
  sortPauses,
  suggestNewPause,
  testStartPosition,
  validatePauses,
} from '../../src/shared/pauseMath';
import type { PauseItem } from '../../src/shared/types';

const pause = (id: string, start: number, end: number, extra: Partial<PauseItem> = {}): PauseItem => ({
  id,
  name: id,
  start,
  end,
  musicId: null,
  volume: 0.8,
  fadeIn: 1.5,
  fadeOut: 1.5,
  ...extra,
});

const three = [pause('pau-1', 10, 20), pause('pau-2', 30, 35), pause('pau-3', 50, 55)];

describe('sortPauses', () => {
  it('упорядочивает паузы по началу, затем по концу, затем по идентификатору', () => {
    const input = [pause('b', 30, 35), pause('c', 10, 12), pause('a', 10, 12), pause('d', 10, 11)];
    expect(sortPauses(input).map((p) => p.id)).toEqual(['d', 'a', 'c', 'b']);
  });

  it('не изменяет исходный массив', () => {
    const input = [pause('b', 30, 35), pause('a', 10, 20)];
    sortPauses(input);
    expect(input.map((p) => p.id)).toEqual(['b', 'a']);
  });
});

describe('validatePauses', () => {
  it('не находит проблем в корректном наборе', () => {
    const r = validatePauses(three, 90, []);
    expect(r.issues).toEqual([]);
    expect(r.hasErrors).toBe(false);
  });

  it('требует, чтобы начало было раньше конца', () => {
    const r = validatePauses([pause('p', 20, 20)], null);
    expect(r.hasErrors).toBe(true);
    expect(r.byPause.p.map((i) => i.field)).toContain('end');
  });

  it('отклоняет слишком короткую паузу', () => {
    const r = validatePauses([pause('p', 10, 10 + MIN_PAUSE_GAP / 2)], null);
    expect(r.byPause.p.some((i) => i.field === 'gap')).toBe(true);
  });

  it('отклоняет отрицательное начало и нечисловые отметки', () => {
    const r = validatePauses([pause('p', -1, 5), pause('q', Number.NaN, 5)], null);
    expect(r.byPause.p.some((i) => i.field === 'start')).toBe(true);
    expect(r.byPause.q.some((i) => i.field === 'start')).toBe(true);
  });

  it('проверяет выход за пределы видео', () => {
    const r = validatePauses([pause('p', 95, 100), pause('q', 80, 95)], 90);
    expect(r.byPause.p.some((i) => i.field === 'range')).toBe(true);
    expect(r.byPause.q.some((i) => i.field === 'end')).toBe(true);
  });

  it('помечает пересечение обеих пауз', () => {
    const r = validatePauses([pause('a', 10, 20), pause('b', 15, 25)], null);
    expect(r.hasErrors).toBe(true);
    expect(r.byPause.a.some((i) => i.field === 'overlap')).toBe(true);
    expect(r.byPause.b.some((i) => i.field === 'overlap')).toBe(true);
  });

  it('соседние паузы без пересечения допустимы', () => {
    const r = validatePauses([pause('a', 10, 20), pause('b', 20, 25)], null);
    expect(r.hasErrors).toBe(false);
  });

  it('несуществующий трек — предупреждение, а не ошибка', () => {
    const r = validatePauses([pause('p', 10, 20, { musicId: 'trk-x' })], null, ['trk-1']);
    expect(r.hasErrors).toBe(false);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ field: 'music', severity: 'warning' });
  });

  it('пустое название — предупреждение', () => {
    const r = validatePauses([pause('p', 10, 20, { name: '  ' })], null);
    expect(r.hasErrors).toBe(false);
    expect(r.issues[0]).toMatchObject({ field: 'name', severity: 'warning' });
  });

  it('проверяет громкость и длительность переходов', () => {
    const r = validatePauses([pause('p', 10, 20, { volume: 1.5, fadeIn: -1, fadeOut: MAX_FADE + 1 })], null);
    const fields = r.byPause.p.map((i) => i.field);
    expect(fields).toContain('volume');
    expect(fields).toContain('fadeIn');
    expect(fields).toContain('fadeOut');
  });
});

describe('getEffectivePauses', () => {
  it('возвращает только корректные паузы в хронологическом порядке', () => {
    const input = [pause('c', 50, 55), pause('bad', 5, 5.01), pause('a', 10, 20), pause('neg', -3, 2)];
    expect(getEffectivePauses(input, 90).map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('пропускает паузу, пересекающую предыдущую', () => {
    const input = [pause('a', 10, 20), pause('b', 15, 25), pause('c', 25, 30)];
    expect(getEffectivePauses(input, 90).map((p) => p.id)).toEqual(['a', 'c']);
  });

  it('пропускает паузы, начинающиеся за пределами видео', () => {
    const input = [pause('a', 80, 95), pause('b', 95, 100)];
    expect(getEffectivePauses(input, 90).map((p) => p.id)).toEqual(['a']);
  });

  it('при неизвестной длительности принимает любые неотрицательные паузы', () => {
    expect(getEffectivePauses([pause('a', 1000, 1010)], null).map((p) => p.id)).toEqual(['a']);
  });
});

describe('поиск пауз', () => {
  it('findPauseAt: диапазон полуоткрытый [start, end)', () => {
    expect(findPauseAt(three, 10)?.id).toBe('pau-1');
    expect(findPauseAt(three, 19.99)?.id).toBe('pau-1');
    expect(findPauseAt(three, 20)).toBeNull();
    expect(findPauseAt(three, 25)).toBeNull();
  });

  it('findNextPause: пауза остаётся следующей, пока позиция не прошла её начало', () => {
    expect(findNextPause(three, 0)?.id).toBe('pau-1');
    expect(findNextPause(three, 10)?.id).toBe('pau-1');
    expect(findNextPause(three, 10 + NEXT_EPS / 2)?.id).toBe('pau-1');
    expect(findNextPause(three, 10.1)?.id).toBe('pau-2');
    expect(findNextPause(three, 55)).toBeNull();
  });

  it('findPrevPause: последняя пауза, начало которой заметно раньше позиции', () => {
    expect(findPrevPause(three, 27)?.id).toBe('pau-1');
    expect(findPrevPause(three, 31)?.id).toBe('pau-2');
    expect(findPrevPause(three, 10.2)).toBeNull();
    expect(findPrevPause(three, 5)).toBeNull();
  });
});

describe('resolveSeekTarget', () => {
  it('не меняет позицию вне пауз', () => {
    expect(resolveSeekTarget(three, 25)).toEqual({ position: 25, snapped: false, pause: null });
  });

  it('внутри паузы привязывает к ближайшей границе', () => {
    expect(resolveSeekTarget(three, 32).position).toBe(30);
    expect(resolveSeekTarget(three, 33).position).toBe(35);
    // Ровно посередине — к концу.
    expect(resolveSeekTarget(three, 32.5).position).toBe(35);
  });

  it('учитывает намерение перемотки', () => {
    expect(resolveSeekTarget(three, 32, 'forward').position).toBe(35);
    expect(resolveSeekTarget(three, 32, 'backward').position).toBe(30);
  });

  it('не считает конец паузы пропускаемым участком', () => {
    const r = resolveSeekTarget(three, 20);
    expect(r).toEqual({ position: 20, snapped: false, pause: null });
  });

  it('ограничивает позицию длительностью видео и нулём', () => {
    expect(resolveSeekTarget(three, -5).position).toBe(0);
    expect(resolveSeekTarget(three, 500, 'absolute', 90).position).toBe(90);
    expect(resolveSeekTarget([pause('p', 80, 200)], 150, 'forward', 90).position).toBe(90);
  });

  it('сообщает, какая пауза вызвала привязку', () => {
    const r = resolveSeekTarget(three, 52);
    expect(r.snapped).toBe(true);
    expect(r.pause?.id).toBe('pau-3');
  });
});

describe('preRollPosition и testStartPosition', () => {
  it('переходят за 3 и 10 секунд до начала паузы', () => {
    expect(preRollPosition(three, three[1])).toBe(27);
    expect(testStartPosition(three, three[2])).toBe(40);
  });

  it('не уходят в отрицательные значения', () => {
    expect(preRollPosition(three, three[0])).toBe(7);
    expect(testStartPosition(three, three[0])).toBe(0);
  });

  it('не попадают внутрь другой паузы', () => {
    const pauses = [pause('a', 0, 28), pause('b', 30, 40)];
    expect(preRollPosition(pauses, pauses[1])).toBe(28);
    expect(testStartPosition(pauses, pauses[1])).toBe(28);
  });
});

describe('pauseVisualState', () => {
  const p = three[0];
  it('различает состояния паузы на шкале', () => {
    expect(pauseVisualState(p, 5, null, 'pau-1')).toBe('next');
    expect(pauseVisualState(p, 12, 'pau-1', null)).toBe('active');
    expect(pauseVisualState(p, 25, null, null)).toBe('passed');
    expect(pauseVisualState(p, 5, null, null)).toBe('upcoming');
    expect(pauseVisualState(p, 5, null, null, false)).toBe('invalid');
  });

  it('после конца паузы — «пройдена», даже если позиция почти на границе', () => {
    expect(pauseVisualState(p, 20 - 1e-7, null, null)).toBe('passed');
    expect(pauseVisualState(p, 19.9, null, null)).toBe('upcoming');
  });
});

describe('pauseLength и suggestNewPause', () => {
  it('длина паузы не бывает отрицательной', () => {
    expect(pauseLength(pause('p', 10, 25))).toBe(15);
    expect(pauseLength(pause('p', 25, 10))).toBe(0);
  });

  it('предлагает паузу длиной 30 секунд от текущей позиции', () => {
    expect(suggestNewPause([], 22.34567, 90)).toEqual({ start: 22.346, end: 52.346 });
  });

  it('не заходит на следующую паузу и за конец видео', () => {
    expect(suggestNewPause(three, 25, 90)).toEqual({ start: 25, end: 30 });
    expect(suggestNewPause([], 80, 90)).toEqual({ start: 80, end: 90 });
  });

  it('не создаёт паузу внутри существующей и слишком короткую', () => {
    expect(suggestNewPause(three, 12, 90)).toBeNull();
    expect(suggestNewPause([], 89.95, 90)).toBeNull();
  });
});

describe('удержание кадра на паузе', () => {
  it('пауза из списка распознаётся по статусу', () => {
    expect(isListPause('pausing')).toBe(true);
    expect(isListPause('pauseActive')).toBe(true);
    expect(isListPause('resuming')).toBe(true);
    expect(isListPause('paused')).toBe(false);
    expect(isListPause('playing')).toBe(false);
    expect(isListPause('ended')).toBe(false);
  });

  it('кадр удерживается на паузе из списка и на ручной паузе со сдвинутой точкой', () => {
    expect(holdsHallFrame(true, 'pauseActive', null)).toBe(true);
    expect(holdsHallFrame(true, 'pausing', 4)).toBe(true);
    expect(holdsHallFrame(true, 'resuming', 4)).toBe(true);
    expect(holdsHallFrame(true, 'paused', 80)).toBe(true);
    expect(holdsHallFrame(true, 'paused', null)).toBe(false);
    expect(holdsHallFrame(true, 'playing', null)).toBe(false);
    expect(holdsHallFrame(true, 'ended', null)).toBe(false);
  });

  it('без настройки кадр не удерживается', () => {
    expect(holdsHallFrame(false, 'pauseActive', 4)).toBe(false);
    expect(holdsHallFrame(false, 'paused', 80)).toBe(false);
  });
});
