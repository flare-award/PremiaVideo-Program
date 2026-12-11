/**
 * Хуки пульта для кадров видео: лента миниатюр шкалы времени и кадр «что дальше».
 */

import { useEffect, useRef, useState } from 'react';
import { FrameGrabber } from './frames';

/** Размер миниатюры шкалы времени. */
export const THUMB_WIDTH = 192;
export const THUMB_HEIGHT = 108;
/** Размер кадра превью. */
export const PREVIEW_WIDTH = 480;
export const PREVIEW_HEIGHT = 270;
/** Не чаще одного захвата кадра превью в указанное число миллисекунд. */
const PREVIEW_INTERVAL_MS = 900;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

/**
 * Лента миниатюр: по одному кадру на каждое деление шкалы. Кадры снимаются
 * последовательно; миниатюры появляются по мере готовности.
 */
export function useFrameStrip(path: string | null, duration: number, slots: number): (string | null)[] {
  const [frames, setFrames] = useState<(string | null)[]>([]);
  const key = path && duration > 0 && slots > 0 ? `${path}|${duration.toFixed(1)}|${slots}` : '';

  useEffect(() => {
    setFrames(new Array<string | null>(slots).fill(null));
    if (!key || !path) return;
    const grabber = new FrameGrabber();
    let alive = true;
    for (let i = 0; i < slots; i++) {
      const time = ((i + 0.5) / slots) * duration;
      void grabber.grab(path, time, { width: THUMB_WIDTH, height: THUMB_HEIGHT }).then((src) => {
        if (!alive || !src) return;
        setFrames((prev) => {
          if (prev.length !== slots) return prev;
          const next = prev.slice();
          next[i] = src;
          return next;
        });
      });
    }
    return () => {
      alive = false;
      grabber.dispose();
    };
    // Зависимости перечислены в key: смена файла, длительности или числа делений.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return frames;
}

/**
 * Кадр на заданной позиции для превью. Пока идёт захват, новые запросы не
 * ставятся в очередь: после завершения берётся последняя запрошенная позиция.
 *
 * @param intervalMs минимальный интервал между захватами
 * @param quantum шаг округления позиции, секунды
 */
export function useFrameAt(
  path: string | null,
  time: number,
  enabled: boolean,
  intervalMs = PREVIEW_INTERVAL_MS,
  quantum = 0.5,
): { src: string | null; pending: boolean; time: number | null } {
  const [src, setSrc] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [shownTime, setShownTime] = useState<number | null>(null);
  const want = useRef<number | null>(null);
  const shown = useRef<number | null>(null);
  const lastAt = useRef(0);
  const pump = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    setSrc(null);
    setPending(false);
    setShownTime(null);
    want.current = null;
    shown.current = null;
    if (!enabled || !path) return;
    const grabber = new FrameGrabber();
    let alive = true;
    let running = false;
    const run = async (): Promise<void> => {
      if (running) return;
      running = true;
      try {
        while (alive) {
          if (want.current === null) break;
          const wait = lastAt.current + intervalMs - performance.now();
          if (wait > 0) await sleep(wait);
          const t = want.current;
          if (!alive || t === null) break;
          want.current = null;
          lastAt.current = performance.now();
          setPending(true);
          const frame = await grabber.grab(path, t, { width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT });
          if (!alive) break;
          setPending(false);
          if (frame) {
            shown.current = t;
            setSrc(frame);
            setShownTime(t);
          }
        }
      } finally {
        running = false;
        if (alive) setPending(false);
      }
    };
    pump.current = run;
    return () => {
      alive = false;
      pump.current = null;
      grabber.dispose();
    };
  }, [path, enabled, intervalMs, quantum]);

  useEffect(() => {
    if (!enabled || !path) return;
    // Позиция округляется до шага: при воспроизведении кадр обновляется
    // примерно два раза в секунду, а не с каждым пакетом телеметрии.
    const q = Math.round(Math.round(time / quantum) * quantum * 1000) / 1000;
    if (q === want.current || q === shown.current) return;
    want.current = q;
    void pump.current?.();
  }, [enabled, path, time, quantum]);

  return { src, pending, time: shownTime };
}

/** Кадр «что дальше»: обновляется не чаще одного раза в 0,9 с, позиция — до 0,5 с. */
export function useLookAheadFrame(path: string | null, time: number, enabled: boolean): { src: string | null; pending: boolean; time: number | null } {
  return useFrameAt(path, time, enabled);
}
