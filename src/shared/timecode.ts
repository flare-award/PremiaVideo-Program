/**
 * Форматирование и разбор временных отметок.
 * Основной формат — ЧЧ:ММ:СС, для точной разметки — ЧЧ:ММ:СС.ммм.
 */

const pad = (n: number, len = 2): string => String(n).padStart(len, '0');

export interface TimecodeOptions {
  /** Показывать миллисекунды. */
  ms?: boolean;
  /** Всегда показывать часы (по умолчанию — да). */
  hours?: boolean;
}

/** 332.04 → "00:05:32.040" */
export function formatTimecode(seconds: number, opts: TimecodeOptions = {}): string {
  let value = Number.isFinite(seconds) ? seconds : 0;
  if (value < 0) value = 0;
  const totalMs = Math.round(value * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  const showHours = opts.hours !== false;
  const base = showHours || h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  return opts.ms ? `${base}.${pad(ms, 3)}` : base;
}

/** Компактная длительность для таймеров: "02:14" или "1:02:14". */
export function formatDuration(seconds: number): string {
  let value = Number.isFinite(seconds) ? seconds : 0;
  if (value < 0) value = 0;
  const total = Math.ceil(value - 1e-6);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * Разбор временной отметки.
 * Принимает: "00:05:32", "00:05:32.040", "5:32", "332", "332.5".
 * Возвращает секунды или null, если строка некорректна.
 */
export function parseTimecode(input: string): number | null {
  const raw = String(input ?? '').trim().replace(',', '.');
  if (!raw) return null;
  const parts = raw.split(':');
  if (parts.length > 3) return null;
  const nums: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    const isLast = i === parts.length - 1;
    const re = isLast ? /^(\d{1,5})(\.\d{1,6})?$/ : /^(\d{1,3})$/;
    const m = re.exec(p);
    if (!m) return null;
    nums.push(Number(m[1]) + (m[2] ? Number(m[2]) : 0));
  }
  let h = 0;
  let m = 0;
  let s = 0;
  if (nums.length === 3) [h, m, s] = nums;
  else if (nums.length === 2) [m, s] = nums;
  else [s] = nums;
  if (nums.length > 1 && (m >= 60 || s >= 60)) return null;
  if (nums.length === 3 && m >= 60) return null;
  const total = h * 3600 + m * 60 + s;
  return Number.isFinite(total) ? total : null;
}

export function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** "1,5 с" / "0,25 с" — подпись длительности. */
export function formatSeconds(value: number): string {
  if (!Number.isFinite(value)) return '0 с';
  const rounded = Math.round(value * 100) / 100;
  return `${String(rounded).replace('.', ',')} с`;
}
