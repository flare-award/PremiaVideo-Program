/**
 * Панель перемотки: текущая позиция, шаги ±5/±10 с, покадровый шаг,
 * переход к следующей/предыдущей паузе, перезапуск и сброс позиции.
 */

import type { JSX } from 'react';
import { holdsHallFrame, isListPause } from '../../shared/pauseMath';
import { formatTimecode } from '../../shared/timecode';
import { useStore } from '../store';
import { IconFrame, IconRestart, IconSkipEnd, IconSkipStart } from './Icons';

export function SeekBar(): JSX.Element {
  const telemetry = useStore((s) => s.telemetry);
  const playerOpen = useStore((s) => s.player.open);
  const run = useStore((s) => s.run);
  const askConfirm = useStore((s) => s.askConfirm);

  const position = telemetry?.position ?? 0;
  const duration = telemetry?.duration ?? 0;
  const status = telemetry?.status ?? 'idle';
  const ready = playerOpen && status !== 'idle' && status !== 'loading' && status !== 'error';
  const seeking = telemetry?.seeking ?? false;
  const hold = useStore((s) => s.project.settings.holdFrameOnPause);
  const resumeTarget = useStore((s) => s.telemetry?.resumeTarget ?? null);
  // В режиме удержания кадра перемотка во время паузы видна только в пульте:
  // видео перейдёт к выбранной точке лишь после «Продолжить» (пауза из списка)
  // или «Воспроизведение» (ручная пауза).
  const holdPause = hold && isListPause(status);
  const manualHold = status === 'paused' && holdsHallFrame(hold, status, resumeTarget);
  const after = holdPause ? '«Продолжить»' : '«Воспроизведение»';

  const skip = (delta: number): void => {
    void run({ type: 'skip', delta });
  };

  return (
    <div className="seekbar card">
      <div className="position">
        <div className="position-time" data-testid="position">
          {formatTimecode(position)}
          <span className="position-ms">.{String(Math.floor((position % 1) * 1000)).padStart(3, '0')}</span>
        </div>
        <div className="position-total">
          из <span data-testid="duration">{formatTimecode(duration)}</span>
          {seeking && <span className="position-seeking">перемотка…</span>}
        </div>
      </div>

      <div className="seek-buttons">
        <button type="button" className="btn btn-seek" disabled={!ready} onClick={() => skip(-10)} title="−10 с (Shift+←)">
          −10
        </button>
        <button type="button" className="btn btn-seek" disabled={!ready} onClick={() => skip(-5)} title="−5 с (←)">
          −5
        </button>
        <button type="button" className="btn btn-seek btn-frame" disabled={!ready} onClick={() => void run({ type: 'stepFrame', delta: -1 })} title="На один кадр назад">
          <IconFrame size={15} /> −1 кадр
        </button>
        <button type="button" className="btn btn-seek btn-frame" disabled={!ready} onClick={() => void run({ type: 'stepFrame', delta: 1 })} title="На один кадр вперёд">
          +1 кадр <IconFrame size={15} />
        </button>
        <button type="button" className="btn btn-seek" disabled={!ready} onClick={() => skip(5)} title="+5 с (→)">
          +5
        </button>
        <button type="button" className="btn btn-seek" disabled={!ready} onClick={() => skip(10)} title="+10 с (Shift+→)">
          +10
        </button>
      </div>

      <div className="seek-pauses">
        <button type="button" className="btn btn-ghost" disabled={!ready} onClick={() => void run({ type: 'prevPause' })} title="Перейти к предыдущей паузе (за 3 с до неё)">
          <IconSkipStart size={16} /> Пред. пауза
        </button>
        <button type="button" className="btn btn-ghost" disabled={!ready} onClick={() => void run({ type: 'nextPause' })} title="Перейти к следующей паузе (за 3 с до неё)">
          След. пауза <IconSkipEnd size={16} />
        </button>
      </div>

      <div className="seek-danger">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!ready}
          onClick={() =>
            askConfirm({
              title: 'Начать воспроизведение заново?',
              message: holdPause || manualHold ? `Точка продолжения вернётся к началу, видео запустится после ${after}.` : 'Видео вернётся к началу и сразу запустится.',
              detail: holdPause || manualHold ? 'Сейчас на экране зала остаётся кадр остановки. Паузы и настройки не изменятся.' : 'Паузы и настройки не изменятся.',
              confirmLabel: 'Начать заново',
              onConfirm: () => {
                void run({ type: 'restart' });
              },
            })
          }
          title="Вернуться к началу и запустить видео"
        >
          <IconRestart size={16} /> Заново
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!ready}
          onClick={() =>
            askConfirm({
              title: 'Сбросить позицию?',
              message: holdPause || manualHold ? 'Точка продолжения вернётся к началу.' : 'Видео вернётся к началу и останется остановленным.',
              detail: holdPause || manualHold ? `Видео перейдёт к началу после ${after}. Паузы и настройки не изменятся.` : 'Паузы и настройки не изменятся.',
              confirmLabel: 'Сбросить позицию',
              onConfirm: () => {
                void run({ type: 'resetPosition' });
              },
            })
          }
          title="Вернуться к началу без запуска"
        >
          <IconSkipStart size={16} /> Сброс позиции
        </button>
      </div>
    </div>
  );
}
