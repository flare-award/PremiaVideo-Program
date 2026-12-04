/**
 * Правая колонка: превью экрана зала, следующая пауза с обратным отсчётом,
 * состояние фоновой музыки.
 */

import { type JSX, useEffect, useMemo, useRef, useState } from 'react';
import { CH } from '../../shared/ipc';
import { findNextPause, getEffectivePauses, pauseLength } from '../../shared/pauseMath';
import { formatDuration, formatSeconds, formatTimecode } from '../../shared/timecode';
import { bridge } from '../bridge';
import { useNow } from '../hooks';
import { useStore } from '../store';
import { IconMusic, IconTarget, IconTest } from './Icons';

export function Preview(): JSX.Element {
  const enabled = useStore((s) => s.project.settings.previewEnabled);
  const playerOpen = useStore((s) => s.player.open);
  const run = useStore((s) => s.run);
  const imgRef = useRef<HTMLImageElement>(null);
  const [black, setBlack] = useState(false);
  const blackRef = useRef(false);

  useEffect(() => {
    const off = bridge.on(CH.evtPreview, (frame) => {
      const img = imgRef.current;
      if (!img) return;
      img.src = `data:${frame.mime || 'image/jpeg'};base64,${frame.data}`;
      if (frame.black !== blackRef.current) {
        blackRef.current = frame.black;
        setBlack(frame.black);
      }
    });
    return off;
  }, []);

  useEffect(() => {
    if (enabled && playerOpen) void run({ type: 'requestFrame' }, { quiet: true });
  }, [enabled, playerOpen, run]);

  return (
    <div className="preview card">
      <div className="card-head">
        <span className="card-title">ЭКРАН ЗАЛА</span>
        <span className="card-sub">{enabled ? (playerOpen ? 'прямое превью' : 'плеер закрыт') : 'превью отключено'}</span>
      </div>
      <div className="preview-frame">
        <img ref={imgRef} alt="" className={`preview-img${black ? ' is-black' : ''}`} draggable={false} />
        {!playerOpen && <div className="preview-overlay">Окно плеера закрыто</div>}
        {playerOpen && !enabled && <div className="preview-overlay">Превью отключено в настройках</div>}
      </div>
    </div>
  );
}

const clock = (d: Date): string =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

export function NextPauseCard(): JSX.Element {
  const project = useStore((s) => s.project);
  const telemetry = useStore((s) => s.telemetry);
  const run = useStore((s) => s.run);
  const now = useNow(250);

  const duration = telemetry?.duration ?? 0;
  const position = telemetry?.position ?? 0;
  const status = telemetry?.status ?? 'idle';
  const pauses = useMemo(() => getEffectivePauses(project.pauses, duration > 0 ? duration : null), [project.pauses, duration]);

  const active = pauses.find((p) => p.id === telemetry?.activePauseId) ?? null;
  const next = telemetry
    ? (pauses.find((p) => p.id === telemetry.nextPauseId) ?? null)
    : (findNextPause(pauses, position) ?? null);

  const playing = status === 'playing' || status === 'pausing';
  const remaining = next ? Math.max(0, next.start - position) : 0;
  const startAt = next && playing ? clock(new Date(now + remaining * 1000)) : null;
  const trackName = (id: string | null): string => (id ? (project.tracks.find((t) => t.id === id)?.name ?? 'трек не найден') : 'без музыки');
  const ready = status !== 'idle' && status !== 'loading' && status !== 'error';

  if (active) {
    return (
      <div className="next card next-active" data-testid="active-pause">
        <div className="card-head">
          <span className="card-title">АКТИВНАЯ ПАУЗА</span>
          <span className="badge badge-active">идёт пауза</span>
        </div>
        <div className="next-name">{active.name || 'без названия'}</div>
        <div className="next-rows">
          <div className="next-row">
            <span>Отметки</span>
            <b>
              {formatTimecode(active.start)} – {formatTimecode(active.end)}
            </b>
          </div>
          <div className="next-row">
            <span>Длительность</span>
            <b>{formatDuration(pauseLength(active))}</b>
          </div>
          <div className="next-row">
            <span>Музыка</span>
            <b className="ellipsis" title={trackName(active.musicId)}>
              {trackName(active.musicId)}
            </b>
          </div>
        </div>
        <div className="next-hint">Нажмите «ПРОДОЛЖИТЬ» или пробел — музыка затихнет, видео перейдёт к концу паузы.</div>
      </div>
    );
  }

  if (!next) {
    return (
      <div className="next card">
        <div className="card-head">
          <span className="card-title">СЛЕДУЮЩАЯ ПАУЗА</span>
        </div>
        <div className="next-empty">{pauses.length ? 'Все паузы пройдены' : 'Паузы не заданы'}</div>
        <div className="next-hint">Добавьте паузу кнопкой «+ Пауза» или клавишей N.</div>
      </div>
    );
  }

  return (
    <div className="next card" data-testid="next-pause">
      <div className="card-head">
        <span className="card-title">СЛЕДУЮЩАЯ ПАУЗА</span>
        <span className="badge badge-next">через {formatDuration(remaining)}</span>
      </div>
      <div className="next-name" data-testid="next-pause-name">
        {next.name || 'без названия'}
      </div>
      <div className="next-countdown" data-testid="countdown">
        {formatDuration(remaining)}
      </div>
      <div className="next-rows">
        <div className="next-row">
          <span>Начало в</span>
          <b data-testid="start-clock">{startAt ?? 'после запуска видео'}</b>
        </div>
        <div className="next-row">
          <span>Отметка</span>
          <b>{formatTimecode(next.start, { ms: true })}</b>
        </div>
        <div className="next-row">
          <span>Пропуск</span>
          <b>
            {formatTimecode(next.start)} – {formatTimecode(next.end)} ({formatDuration(pauseLength(next))})
          </b>
        </div>
        <div className="next-row">
          <span>Музыка</span>
          <b className="ellipsis" title={trackName(next.musicId)}>
            {trackName(next.musicId)}
          </b>
        </div>
      </div>
      <div className="next-actions">
        <button type="button" className="btn btn-small btn-ghost" disabled={!ready} onClick={() => void run({ type: 'gotoPause', pauseId: next.id, edge: 'start' })} title="Перейти к кадру начала паузы">
          <IconTarget size={14} /> К началу
        </button>
        <button type="button" className="btn btn-small btn-ghost" disabled={!ready} onClick={() => void run({ type: 'startTest', pauseId: next.id })} title="Проверить паузу: за 10 с до неё, с музыкой и продолжением">
          <IconTest size={14} /> ТЕСТ
        </button>
      </div>
    </div>
  );
}

const MUSIC_LABEL: Record<string, string> = {
  off: 'выключена',
  loading: 'загрузка…',
  fadingIn: 'плавное включение',
  playing: 'играет',
  fadingOut: 'затухание',
  stopped: 'остановлена',
  error: 'ошибка',
};

export function MusicCard(): JSX.Element {
  const music = useStore((s) => s.telemetry?.music);
  const state = music?.state ?? 'off';
  const active = state === 'playing' || state === 'fadingIn' || state === 'fadingOut' || state === 'loading';
  const level = active ? Math.min(1, Math.max(0, music?.level ?? 0)) : 0;

  return (
    <div className={`music card${active ? ' is-active' : ''}`}>
      <div className="card-head">
        <span className="card-title">
          <IconMusic size={15} /> ФОНОВАЯ МУЗЫКА
        </span>
        <span className={`badge ${active ? 'badge-active' : 'badge-dim'}`}>{MUSIC_LABEL[state] ?? state}</span>
      </div>
      <div className="music-track ellipsis" title={music?.trackName ?? ''} data-testid="music-track">
        {active && music?.trackName ? music.trackName : 'Нет активного трека'}
      </div>
      <div className="meter" aria-label="Уровень сигнала">
        <div className="meter-fill" style={{ width: `${Math.round(level * 100)}%` }} />
      </div>
      <div className="music-meta">
        <span>Громкость: {active ? `${Math.round((music?.gain ?? 0) * 100)} %` : '—'}</span>
        <span>Повторов: {active ? music?.loopCount ?? 0 : '—'}</span>
      </div>
      {music?.error && <div className="music-error">{music.error}</div>}
    </div>
  );
}

export function TestBanner(): JSX.Element | null {
  const test = useStore((s) => s.telemetry?.test ?? null);
  const pauses = useStore((s) => s.project.pauses);
  const run = useStore((s) => s.run);
  if (!test) return null;
  const pause = pauses.find((p) => p.id === test.pauseId);
  const phaseText: Record<string, string> = {
    seek: 'Переход к началу теста…',
    playing: 'Воспроизведение до паузы — остановка произойдёт автоматически',
    pause: 'Пауза активна — нажмите «ПРОДОЛЖИТЬ» (или пробел)',
    resumed: 'Продолжение после паузы — тест завершится автоматически',
    done: 'Тест завершён',
  };
  return (
    <div className="test-banner" data-testid="test-banner">
      <span className="test-tag">ТЕСТОВЫЙ РЕЖИМ</span>
      <span className="test-name">Пауза «{pause?.name || 'без названия'}»</span>
      <span className="test-phase">{phaseText[test.phase] ?? test.phase}</span>
      {test.remaining !== null && <span className="test-remaining">автозавершение через {test.remaining} с</span>}
      <button type="button" className="btn btn-small" onClick={() => void run({ type: 'cancelTest' })} data-testid="cancel-test">
        Выйти из теста <kbd>T</kbd>
      </button>
    </div>
  );
}

export function formatPauseLength(seconds: number): string {
  return formatSeconds(seconds);
}
