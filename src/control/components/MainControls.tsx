/**
 * Главные кнопки оператора: «ПРОДОЛЖИТЬ», Play, Pause, «ОСТАНОВИТЬ МУЗЫКУ».
 */

import type { JSX } from 'react';
import { formatTimecode } from '../../shared/timecode';
import { useStore } from '../store';
import { IconPause, IconPlay, IconStop } from './Icons';

export function MainControls(): JSX.Element {
  const status = useStore((s) => s.telemetry?.status ?? 'idle');
  const music = useStore((s) => s.telemetry?.music);
  const playerOpen = useStore((s) => s.player.open);
  const run = useStore((s) => s.run);
  const hold = useStore((s) => s.project.settings.holdFrameOnPause);
  const resumeTarget = useStore((s) => s.telemetry?.resumeTarget ?? null);

  const pauseActive = status === 'pauseActive' || status === 'pausing';
  const resuming = status === 'resuming';
  const canPlay = playerOpen && (status === 'paused' || status === 'ended');
  // Ручная пауза с удержанием: зрители видят кадр остановки, видео перейдёт на
  // выбранную точку после «Воспроизведение».
  const manualHold = status === 'paused' && hold && resumeTarget !== null;
  const canPause = playerOpen && status === 'playing';
  const musicActive = Boolean(music && (music.state === 'playing' || music.state === 'fadingIn' || music.state === 'fadingOut' || music.state === 'loading'));

  return (
    <div className="controls">
      <button
        type="button"
        className={`btn-continue${pauseActive ? ' is-live' : ''}`}
        disabled={!pauseActive}
        onClick={() => void run({ type: 'continue' })}
        data-testid="continue"
      >
        <span className="continue-title">{resuming ? 'ПРОДОЛЖЕНИЕ…' : 'ПРОДОЛЖИТЬ'}</span>
        <span className="continue-sub">
          {pauseActive
            ? hold && resumeTarget !== null
              ? `Музыка плавно затихнет, видео перейдёт на ${formatTimecode(resumeTarget)}`
              : 'Музыка плавно затихнет, видео перейдёт к концу паузы'
            : resuming
              ? 'Музыка затихает, выполняется переход'
              : manualHold
                ? `Видео перейдёт на ${formatTimecode(resumeTarget)} после «Воспроизведение»`
                : 'Кнопка активна только во время паузы'}
        </span>
        <kbd className="continue-kbd">Пробел</kbd>
      </button>

      <div className="controls-col">
        <button
          type="button"
          className={`btn btn-big${manualHold ? ' is-hold' : ''}`}
          disabled={!canPlay}
          onClick={() => void run({ type: 'play' })}
          data-testid="play"
          title={manualHold ? `Видео перейдёт на ${formatTimecode(resumeTarget)}` : undefined}
        >
          <IconPlay size={22} />
          <span>ВОСПРОИЗВЕДЕНИЕ</span>
          {manualHold && <span className="btn-tag" data-testid="play-from">с {formatTimecode(resumeTarget)}</span>}
        </button>
        <button type="button" className="btn btn-big" disabled={!canPause} onClick={() => void run({ type: 'pause' })} data-testid="pause">
          <IconPause size={22} />
          <span>ПАУЗА</span>
        </button>
      </div>

      <div className="controls-col">
        <button
          type="button"
          className={`btn btn-big btn-music${musicActive ? ' is-active' : ''}`}
          disabled={!playerOpen || !musicActive}
          onClick={() => void run({ type: 'stopMusic' })}
          data-testid="stop-music"
        >
          <IconStop size={20} />
          <span>ОСТАНОВИТЬ МУЗЫКУ</span>
        </button>
        <div className="music-inline">
          <span className="music-inline-label">Трек:</span>
          <span className="music-inline-name" title={music?.trackName ?? ''}>
            {musicActive && music?.trackName ? music.trackName : '—'}
          </span>
        </div>
      </div>
    </div>
  );
}
