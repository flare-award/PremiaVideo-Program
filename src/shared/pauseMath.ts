/**
 * Чистая логика работы с паузами: сортировка, проверка корректности,
 * поиск следующей паузы и правила перемотки.
 *
 * Все функции не зависят от DOM и Electron — их используют и плеер, и пульт,
 * и они же покрыты модульными тестами.
 */

import type { EngineStatus, PauseItem } from './types';

/** Минимальная длина паузы, секунды. */
export const MIN_PAUSE_GAP = 0.1;
/** Максимальная длительность плавного перехода, секунды. */
export const MAX_FADE = 30;
/**
 * Допуск, в пределах которого пауза считается «следующей», даже если позиция
 * уже на её начале (после перехода на конец предыдущей паузы).
 */
export const NEXT_EPS = 0.05;
/** Добавка к отметке при позиционировании на кадр (чтобы попасть в кадр, содержащий отметку). */
export const FRAME_SEEK_EPS = 0.001;
/** За сколько секунд до паузы переходит кнопка «Следующая/предыдущая пауза». */
export const PAUSE_PRE_ROLL = 3;
/** За сколько секунд до начала паузы стартует тестовый режим. */
export const TEST_PRE_ROLL = 10;
/** Через сколько секунд после «Продолжить» тест завершается автоматически. */
export const TEST_AUTO_FINISH = 8;
/** На сколько секунд впереди текущей позиции показывается превью «что дальше». */
export const LOOK_AHEAD = 10;

export type PauseIssueField =
  | 'name'
  | 'start'
  | 'end'
  | 'gap'
  | 'range'
  | 'overlap'
  | 'music'
  | 'volume'
  | 'fadeIn'
  | 'fadeOut';

export interface PauseIssue {
  pauseId: string;
  field: PauseIssueField;
  message: string;
  severity: 'error' | 'warning';
}

export interface PauseValidation {
  issues: PauseIssue[];
  /** Сообщения по каждой паузе. */
  byPause: Record<string, PauseIssue[]>;
  /** Есть ли ошибки (предупреждения не блокируют работу). */
  hasErrors: boolean;
}

export function sortPauses(pauses: readonly PauseItem[]): PauseItem[] {
  return [...pauses].sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Проверка корректности набора пауз.
 * @param duration длительность видео (null, если неизвестна)
 * @param trackIds идентификаторы существующих музыкальных треков
 */
export function validatePauses(
  pauses: readonly PauseItem[],
  duration: number | null,
  trackIds: readonly string[] = [],
): PauseValidation {
  const issues: PauseIssue[] = [];
  const sorted = sortPauses(pauses);
  const trackSet = new Set(trackIds);

  for (const p of sorted) {
    const add = (field: PauseIssueField, message: string, severity: 'error' | 'warning' = 'error') =>
      issues.push({ pauseId: p.id, field, message, severity });

    if (!p.name || !p.name.trim()) add('name', 'Укажите название паузы', 'warning');

    if (!isNum(p.start) || p.start < 0) {
      add('start', 'Начало паузы должно быть неотрицательным числом');
    }
    if (!isNum(p.end) || p.end < 0) {
      add('end', 'Конец паузы должен быть неотрицательным числом');
    }
    if (isNum(p.start) && isNum(p.end)) {
      if (p.end <= p.start) {
        add('end', 'Начало паузы должно быть раньше конца');
      } else if (p.end - p.start < MIN_PAUSE_GAP) {
        add('gap', `Пауза слишком короткая (минимум ${String(MIN_PAUSE_GAP).replace('.', ',')} с)`);
      }
      if (duration !== null && Number.isFinite(duration) && duration > 0) {
        if (p.start >= duration) {
          add('range', 'Начало паузы находится за пределами видео');
        } else if (p.end > duration + 1e-6) {
          add('end', 'Конец паузы выходит за пределы видео');
        }
      }
    }
    if (!isNum(p.volume) || p.volume < 0 || p.volume > 1) add('volume', 'Громкость должна быть от 0 до 100 %');
    if (!isNum(p.fadeIn) || p.fadeIn < 0 || p.fadeIn > MAX_FADE) add('fadeIn', `Fade in должен быть от 0 до ${MAX_FADE} с`);
    if (!isNum(p.fadeOut) || p.fadeOut < 0 || p.fadeOut > MAX_FADE) add('fadeOut', `Fade out должен быть от 0 до ${MAX_FADE} с`);
    if (p.musicId !== null && !trackSet.has(p.musicId)) {
      add('music', 'Выбранный музыкальный трек не найден — пауза будет без музыки', 'warning');
    }
  }

  // Пересечения соседних пауз (в хронологическом порядке).
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (!isNum(prev.start) || !isNum(prev.end) || !isNum(cur.start) || !isNum(cur.end)) continue;
    if (cur.start < prev.end - 1e-6) {
      const msg = `Пересечение с паузой «${prev.name || 'без названия'}» (${formatShort(prev.start)}–${formatShort(prev.end)})`;
      issues.push({ pauseId: cur.id, field: 'overlap', message: msg, severity: 'error' });
      const msg2 = `Пересечение с паузой «${cur.name || 'без названия'}» (${formatShort(cur.start)}–${formatShort(cur.end)})`;
      issues.push({ pauseId: prev.id, field: 'overlap', message: msg2, severity: 'error' });
    }
  }

  const byPause: Record<string, PauseIssue[]> = {};
  for (const issue of issues) {
    (byPause[issue.pauseId] ??= []).push(issue);
  }
  return { issues, byPause, hasErrors: issues.some((i) => i.severity === 'error') };
}

function formatShort(sec: number): string {
  if (!Number.isFinite(sec)) return '—';
  const total = Math.floor(sec);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

/**
 * Паузы, которые реально будет использовать плеер: корректные, хронологически
 * упорядоченные, без пересечений. Некорректные паузы пропускаются, чтобы
 * неверная настройка никогда не ломала показ.
 */
export function getEffectivePauses(pauses: readonly PauseItem[], duration: number | null): PauseItem[] {
  const result: PauseItem[] = [];
  let lastEnd = -Infinity;
  for (const p of sortPauses(pauses)) {
    if (!isNum(p.start) || !isNum(p.end)) continue;
    if (p.start < 0 || p.end - p.start < MIN_PAUSE_GAP) continue;
    if (duration !== null && Number.isFinite(duration) && duration > 0) {
      if (p.start >= duration) continue;
    }
    if (p.start < lastEnd - 1e-6) continue; // пересечение — игнорируем
    result.push(p);
    lastEnd = p.end;
  }
  return result;
}

/** Пауза, внутри диапазона которой находится позиция: start ≤ position < end. */
export function findPauseAt(pauses: readonly PauseItem[], position: number): PauseItem | null {
  for (const p of pauses) {
    if (position >= p.start && position < p.end) return p;
  }
  return null;
}

/**
 * Ближайшая следующая пауза после позиции.
 * Пауза считается следующей, пока позиция не прошла её начало более чем на NEXT_EPS.
 */
export function findNextPause(pauses: readonly PauseItem[], position: number): PauseItem | null {
  for (const p of pauses) {
    if (p.start > position - NEXT_EPS) return p;
  }
  return null;
}

/**
 * Позиция для превью «что будет дальше»: на LOOK_AHEAD секунд впереди текущей.
 * Пропускаемые участки пауз [start, end) зрители не увидят, поэтому, если
 * позиция попадает внутрь такого участка, показывается первый кадр после него.
 */
export function lookAheadPosition(pauses: readonly PauseItem[], position: number, duration: number | null, ahead = LOOK_AHEAD): number {
  let t = Math.max(0, position) + ahead;
  const hit = findPauseAt(pauses, t);
  if (hit) t = hit.end;
  if (duration !== null && Number.isFinite(duration) && duration > 0) t = Math.min(t, Math.max(0, duration - 0.05));
  return t;
}

/** Предыдущая пауза: последняя, начало которой раньше позиции. */
export function findPrevPause(pauses: readonly PauseItem[], position: number): PauseItem | null {
  let found: PauseItem | null = null;
  for (const p of pauses) {
    if (p.start < position - 0.5) found = p;
    else break;
  }
  return found;
}

export type SeekIntent = 'absolute' | 'forward' | 'backward';

export interface ResolvedSeek {
  position: number;
  /** Позиция была изменена, чтобы не попасть в пропускаемый участок. */
  snapped: boolean;
  /** Пауза, из-за которой позиция была скорректирована. */
  pause: PauseItem | null;
}

/**
 * Правила перемотки в режиме показа: участок [start, end) никогда не показывается.
 * - absolute: к ближайшей границе паузы;
 * - forward: к концу паузы;
 * - backward: к началу паузы.
 */
export function resolveSeekTarget(
  pauses: readonly PauseItem[],
  target: number,
  intent: SeekIntent = 'absolute',
  duration: number | null = null,
): ResolvedSeek {
  let position = Math.max(0, target);
  if (duration !== null && Number.isFinite(duration) && duration > 0) {
    position = Math.min(position, duration);
  }
  const hit = findPauseAt(pauses, position);
  if (!hit) return { position, snapped: false, pause: null };
  let snappedTo: number;
  if (intent === 'forward') snappedTo = hit.end;
  else if (intent === 'backward') snappedTo = hit.start;
  else snappedTo = position - hit.start < hit.end - position ? hit.start : hit.end;
  if (duration !== null && Number.isFinite(duration) && duration > 0) {
    snappedTo = Math.min(snappedTo, duration);
  }
  return { position: snappedTo, snapped: true, pause: hit };
}

/** Позиция для кнопок «Следующая/предыдущая пауза»: за PAUSE_PRE_ROLL до начала, но не внутри другой паузы. */
export function preRollPosition(pauses: readonly PauseItem[], pause: PauseItem): number {
  let target = Math.max(0, pause.start - PAUSE_PRE_ROLL);
  const hit = findPauseAt(pauses, target);
  if (hit && hit.id !== pause.id) target = hit.end;
  return target;
}

/** Позиция старта теста: за TEST_PRE_ROLL до начала паузы, но не внутри другой паузы. */
export function testStartPosition(pauses: readonly PauseItem[], pause: PauseItem): number {
  let target = Math.max(0, pause.start - TEST_PRE_ROLL);
  const hit = findPauseAt(pauses, target);
  if (hit && hit.id !== pause.id) target = hit.end;
  return target;
}

export type PauseVisualState = 'active' | 'next' | 'passed' | 'upcoming' | 'invalid';

/** Визуальное состояние паузы для шкалы и списка. */
export function pauseVisualState(
  pause: PauseItem,
  position: number,
  activePauseId: string | null,
  nextPauseId: string | null,
  valid = true,
): PauseVisualState {
  if (!valid) return 'invalid';
  if (activePauseId === pause.id) return 'active';
  if (nextPauseId === pause.id) return 'next';
  if (position >= pause.end - 1e-6) return 'passed';
  return 'upcoming';
}

/** Длина паузы, секунды. */
export function pauseLength(pause: PauseItem): number {
  return Math.max(0, pause.end - pause.start);
}

/**
 * Параметры новой паузы, создаваемой в текущей позиции.
 * Конец по умолчанию — через 30 секунд, но не дальше следующей паузы и конца видео.
 */
export function suggestNewPause(
  pauses: readonly PauseItem[],
  position: number,
  duration: number | null,
): { start: number; end: number } | null {
  const start = Math.max(0, Math.round(position * 1000) / 1000);
  if (findPauseAt(pauses, start)) return null;
  // Конец округляется до миллисекунд, как и начало: без этого в проекте
  // сохранялось бы число вроде 52.346000000000004.
  let end = Math.round((start + 30) * 1000) / 1000;
  const next = findNextPause(pauses, start + NEXT_EPS);
  if (next && next.start < end) end = next.start;
  if (duration !== null && Number.isFinite(duration) && duration > 0) end = Math.min(end, duration);
  if (end - start < MIN_PAUSE_GAP) return null;
  return { start, end };
}

// ───────────────────────── Удержание кадра на паузе ─────────────────────────

/** Пауза из списка: расписание остановило видео, играет музыка, активна «Продолжить». */
export function isListPause(status: EngineStatus): boolean {
  return status === 'pausing' || status === 'pauseActive' || status === 'resuming';
}

/**
 * Удерживается ли кадр на экране зрителей, пока оператор выбирает точку
 * продолжения: пауза из списка либо ручная пауза, на которой точка уже сдвинута.
 */
export function holdsHallFrame(hold: boolean, status: EngineStatus, resumeTarget: number | null): boolean {
  return hold && (isListPause(status) || (status === 'paused' && resumeTarget !== null));
}
