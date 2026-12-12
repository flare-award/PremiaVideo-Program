/**
 * Состояние сеанса: позиция воспроизведения и статус, которые сохраняются
 * между запусками и используются при повторном открытии окна плеера.
 */

import type { PlayerTelemetry, SessionState } from '../../shared/types';

export function statusFromTelemetry(t: Pick<PlayerTelemetry, 'status'>): SessionState['status'] {
  switch (t.status) {
    case 'playing':
    case 'pausing':
      return 'playing';
    case 'pauseActive':
    case 'resuming':
      return 'pauseActive';
    case 'ended':
      return 'ended';
    case 'error':
      return 'error';
    case 'idle':
      return 'idle';
    default:
      return 'paused';
  }
}

const resumeTargetOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null);
const holdFrameTimeOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null);

export class SessionTracker {
  private state: SessionState = { position: 0, status: 'idle', activePauseId: null, resumeTarget: null, holdFrameTime: null, updatedAt: Date.now() };

  get(): SessionState {
    return { ...this.state };
  }

  restore(saved: SessionState | null): void {
    if (!saved) return;
    this.state = {
      position: Number.isFinite(saved.position) ? Math.max(0, saved.position) : 0,
      status: saved.status,
      activePauseId: saved.activePauseId,
      resumeTarget: resumeTargetOf(saved.resumeTarget),
      holdFrameTime: holdFrameTimeOf(saved.holdFrameTime),
      updatedAt: Date.now(),
    };
  }

  /** Обновляет состояние по телеметрии плеера. Возвращает true, если статус изменился. */
  update(t: PlayerTelemetry): boolean {
    // Пока плеер загружает видео, состояние показа не определено: сохранённые
    // позиция и статус не затираются, иначе перезапуск окна плеера или
    // приложения во время загрузки потерял бы их (и автозапуск после восстановления).
    if (t.status === 'loading') return false;
    const status = statusFromTelemetry(t);
    const changed = status !== this.state.status || t.activePauseId !== this.state.activePauseId;
    if (!t.seeking && Number.isFinite(t.position)) this.state.position = Math.max(0, t.position);
    this.state.status = status;
    this.state.activePauseId = t.activePauseId;
    this.state.resumeTarget = resumeTargetOf(t.resumeTarget);
    this.state.holdFrameTime = holdFrameTimeOf(t.holdFrameTime);
    this.state.updatedAt = Date.now();
    return changed;
  }
}
