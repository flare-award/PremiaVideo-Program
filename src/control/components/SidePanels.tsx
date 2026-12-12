/**
 * Правая колонка: кадр «что дальше», следующая пауза с обратным отсчётом,
 * состояние фоновой музыки.
 */

import { type JSX, useEffect, useMemo, useRef, useState } from 'react';
import { LOOK_AHEAD, findNextPause, getEffectivePauses, holdsHallFrame, isListPause, lookAheadPosition, pauseLength } from '../../shared/pauseMath';
import { formatDuration, formatSeconds, formatTimecode } from '../../shared/timecode';
import { useFrameAt, useLookAheadFrame } from '../frameHooks';
import { useNow } from '../hooks';
import { useStore } from '../store';
import { IconMusic, IconTarget, IconTest } from './Icons';

/**
 * Кадр, который окажется на экране зала через LOOK_AHEAD секунд: на эту
 * позицию пульт переходит в скрытом элементе и снимает один кадр.
 */
export function Preview(): JSX.Element {
  const enabled = useStore((s) => s.project.settings.previewEnabled);
  const path = useStore((s) => s.project.video?.path ?? null);
  const pauses = useStore((s) => s.project.pauses);
  const telemetry = useStore((s) => s.telemetry);
  const duration = telemetry?.duration ?? 0;
  const position = telemetry?.position ?? 0;
  const ready = Boolean(path) && duration > 0;
  const target = ready ? lookAheadPosition(getEffectivePauses(pauses, duration), position, duration) : 0;
  const { src, time: frameTime } = useLookAheadFrame(path, target, enabled && ready);

  let sub = 'превью отключено';
  if (enabled) sub = ready ? `через ${LOOK_AHEAD} с · ${formatTimecode(target)}` : path ? 'загрузка видео…' : 'видео не выбрано';

  return (
    <div className="preview card" data-testid="preview" data-preview-time={ready ? target.toFixed(3) : ''}>
      <div className="card-head">
        <span className="card-title">ЧТО ДАЛЬШЕ</span>
        <span className="card-sub">{sub}</span>
      </div>
      <div className="preview-frame">
        {src && <img src={src} alt="" className="preview-img" draggable={false} data-testid="preview-img" data-frame-time={frameTime ?? ''} />}
        {!enabled && <div className="preview-overlay">Превью отключено в настройках</div>}
        {enabled && !ready && <div className="preview-overlay">{path ? 'Загрузка видео…' : 'Видео не выбрано'}</div>}
        {enabled && ready && !src && <div className="preview-overlay">Подготовка кадра…</div>}
      </div>
    </div>
  );
}

/**
 * Кадр на текущей позиции во время паузы — только для оператора. В режиме
 * удержания это точка, с которой продолжится показ: зрители в этот момент
 * видят кадр остановки. Ползунок и кнопки перематывают точку продолжения,
 * не трогая экран зала; переход произойдёт после «ПРОДОЛЖИТЬ».
 */
export function PausePreview(): JSX.Element | null {
  const path = useStore((s) => s.project.video?.path ?? null);
  const telemetry = useStore((s) => s.telemetry);
  const hold = useStore((s) => s.project.settings.holdFrameOnPause);
  const run = useStore((s) => s.run);
  const status = telemetry?.status ?? 'idle';
  const listPause = isListPause(status);
  // Ручная пауза с удержанием: карточка появляется, как только сдвинута точка.
  const inPause = listPause || (status === 'paused' && holdsHallFrame(hold, status, telemetry?.resumeTarget ?? null));
  const duration = telemetry?.duration ?? 0;
  const position = telemetry?.position ?? 0;
  const ready = Boolean(path) && duration > 0;
  const { src, pending, time: frameTime } = useFrameAt(path, position, inPause && ready, 150, 0.05);

  const [drag, setDrag] = useState<number | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const seekTimer = useRef<number | null>(null);
  const lastSent = useRef(0);

  const send = (time: number): void => {
    lastSent.current = performance.now();
    pendingSeek.current = null;
    void run({ type: 'seek', time: Math.round(time * 1000) / 1000, mode: 'absolute' });
  };
  // Перемотка отправляется не чаще одного раза в 120 мс, а последнее положение
  // ползунка отправляется обязательно.
  const flush = (): void => {
    if (seekTimer.current !== null) {
      window.clearTimeout(seekTimer.current);
      seekTimer.current = null;
    }
    if (pendingSeek.current !== null) send(pendingSeek.current);
    setDrag(null);
  };
  const scrub = (time: number): void => {
    setDrag(time);
    pendingSeek.current = time;
    if (performance.now() - lastSent.current >= 120) {
      send(time);
      return;
    }
    if (seekTimer.current !== null) window.clearTimeout(seekTimer.current);
    seekTimer.current = window.setTimeout(() => {
      seekTimer.current = null;
      if (pendingSeek.current !== null) send(pendingSeek.current);
    }, 130);
  };
  // Незавершённая перемотка при закрытии карточки не отправляется: пауза уже
  // закончилась, и команда ушла бы в обычное воспроизведение.
  useEffect(
    () => () => {
      if (seekTimer.current !== null) window.clearTimeout(seekTimer.current);
    },
    [],
  );

  if (!inPause || !ready) return null;
  const hall = telemetry?.holdFrameTime ?? position;
  const moved = hold && Math.abs(hall - position) > 0.05;
  const shown = drag ?? position;

  return (
    <div className="preview card preview-now" data-testid="pause-preview" data-preview-time={position.toFixed(3)}>
      <div className="card-head">
        <span className="card-title">СЕЙЧАС НА ПАУЗЕ</span>
        <span className="card-sub">{formatTimecode(shown)}</span>
      </div>
      <div className="preview-frame">
        {src && <img src={src} alt="" className={`preview-img${pending ? ' is-pending' : ''}`} draggable={false} data-testid="pause-preview-img" data-frame-time={frameTime ?? ''} />}
        {!src && <div className="preview-overlay">Подготовка кадра…</div>}
      </div>
      <div className="preview-seek">
        <button type="button" className="btn btn-small btn-ghost" onClick={() => void run({ type: 'skip', delta: -5 })} title="На 5 с назад">
          −5
        </button>
        <input
          type="range"
          className="range preview-range"
          data-testid="pause-preview-seek"
          min={0}
          max={duration}
          step={0.1}
          value={Math.min(shown, duration)}
          aria-label="Перемотка во время паузы"
          onChange={(e) => scrub(Number(e.target.value))}
          onPointerUp={flush}
          onKeyUp={flush}
          onBlur={flush}
        />
        <button type="button" className="btn btn-small btn-ghost" onClick={() => void run({ type: 'skip', delta: 5 })} title="На 5 с вперёд">
          +5
        </button>
      </div>
      <div className="preview-note" data-testid="pause-preview-note">
        {moved ? `На экране зала остаётся кадр ${formatTimecode(hall)} — переход после ${listPause ? '«ПРОДОЛЖИТЬ»' : 'запуска'}` : 'На экране зала этот кадр'}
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
  const hold = useStore((s) => s.project.settings.holdFrameOnPause);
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
    const resumeFrom = telemetry?.resumeTarget ?? active.end;
    const moved = hold && Math.abs(resumeFrom - active.end) > 1e-3;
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
          {hold && (
            <div className="next-row">
              <span>Продолжить с</span>
              <b data-testid="resume-from">{formatTimecode(resumeFrom)}</b>
            </div>
          )}
        </div>
        <div className="next-hint">
          {moved
            ? 'Нажмите «ПРОДОЛЖИТЬ» или пробел — музыка затихнет, видео перейдёт на выбранную точку.'
            : hold
              ? 'Нажмите «ПРОДОЛЖИТЬ» или пробел — музыка затихнет, видео перейдёт к концу паузы. Перемотка сейчас видна только в пульте.'
              : 'Нажмите «ПРОДОЛЖИТЬ» или пробел — музыка затихнет, видео перейдёт к концу паузы.'}
        </div>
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
