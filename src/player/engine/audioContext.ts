/**
 * Единый AudioContext окна плеера.
 *
 * Звук видео (выравнивание громкости) и музыка пауз работают через один
 * контекст: так нет рассинхронизации и лишних аудиопотоков. Контекст создаётся
 * по первому обращению — до тех пор, пока звук не нужен, ресурсы не занимаются.
 */

let ctx: AudioContext | null = null;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Контекст (создаётся при первом вызове) или null, если Web Audio недоступен. */
export function getAudioContext(): AudioContext | null {
  if (ctx) return ctx;
  const AC: typeof AudioContext | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC({ latencyHint: 'interactive' });
  } catch {
    ctx = null;
  }
  return ctx;
}

/**
 * Контекст в состоянии «работает» или null, если звук через Web Audio сейчас
 * недоступен (тогда вызывающий код использует запасной путь без обработки).
 */
export async function resumeAudioContext(): Promise<AudioContext | null> {
  const c = getAudioContext();
  if (!c) return null;
  if (c.state !== 'running') {
    try {
      await Promise.race([c.resume(), sleep(700)]);
    } catch {
      // ignore
    }
  }
  return c.state === 'running' ? c : null;
}

export async function closeAudioContext(): Promise<void> {
  const c = ctx;
  ctx = null;
  if (!c) return;
  try {
    await c.close();
  } catch {
    // ignore
  }
}
