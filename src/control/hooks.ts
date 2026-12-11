/**
 * Общие хуки пульта: горячие клавиши, текущее время, фокус.
 */

import { useEffect, useState } from 'react';
import { useStore } from './store';

/** Поле ввода текста — в нём горячие клавиши не должны срабатывать. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'range' && type !== 'checkbox' && type !== 'radio' && type !== 'button';
  }
  return false;
}

/** Текущее время с обновлением через заданный интервал (для обратного отсчёта). */
export function useNow(intervalMs = 500): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

let lastRepeat = 0;

/**
 * Горячие клавиши оператора:
 *  Space — «Продолжить» во время паузы, иначе Play/Pause;
 *  F — полноэкранный режим плеера; Esc — выход из полноэкранного режима;
 *  ←/→ — ±5 с; Shift+←/→ — ±10 с; N — добавить паузу в текущей позиции;
 *  T — выйти из тестового режима.
 * Используется e.code, поэтому клавиши работают при любой раскладке.
 */
export function useHotkeys(): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (isTypingTarget(e.target)) return;
      const s = useStore.getState();

      if (s.confirm) {
        if (e.key === 'Escape') {
          e.preventDefault();
          s.closeConfirm();
        }
        return;
      }

      const status = s.telemetry?.status ?? 'idle';
      switch (e.code) {
        case 'Space': {
          e.preventDefault();
          if (e.repeat) return;
          if (status === 'pauseActive' || status === 'pausing') void s.run({ type: 'continue' });
          else void s.run({ type: 'toggle' });
          break;
        }
        case 'KeyF': {
          e.preventDefault();
          if (e.repeat) return;
          void s.toggleFullscreen();
          break;
        }
        case 'Escape': {
          if (s.player.open && s.player.fullscreen) {
            e.preventDefault();
            void bridgeSetFullscreen(false);
          }
          break;
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          // Стрелки на ползунке перемотки двигают сам ползунок.
          if (e.target instanceof HTMLInputElement && e.target.type === 'range') return;
          e.preventDefault();
          const now = performance.now();
          if (e.repeat && now - lastRepeat < 140) return;
          lastRepeat = now;
          const sign = e.code === 'ArrowLeft' ? -1 : 1;
          void s.run({ type: 'skip', delta: sign * (e.shiftKey ? 10 : 5) });
          break;
        }
        case 'KeyN': {
          e.preventDefault();
          if (e.repeat) return;
          s.addPauseAtPosition();
          break;
        }
        case 'KeyT': {
          if (s.telemetry?.test) {
            e.preventDefault();
            if (e.repeat) return;
            void s.run({ type: 'cancelTest' });
          }
          break;
        }
        default:
          break;
      }
    };

    // Клавиша Space «нажимает» сфокусированную кнопку при отпускании —
    // дополнительно гасим это событие, чтобы не было двойного срабатывания.
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.code !== 'Space') return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
    };

    // После работы мышью фокус не остаётся на кнопках и ползунках,
    // чтобы горячие клавиши всегда срабатывали.
    const onPointerUp = (): void => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || el === document.body) return;
      const tag = el.tagName;
      if (tag === 'BUTTON' || (tag === 'INPUT' && (el as HTMLInputElement).type !== 'text')) el.blur();
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('pointerup', onPointerUp);
    };
  }, []);
}

async function bridgeSetFullscreen(on: boolean): Promise<void> {
  const s = useStore.getState();
  if (!s.player.open) return;
  try {
    await window.flare.setPlayerFullscreen(on);
  } catch {
    // ignore
  }
}
