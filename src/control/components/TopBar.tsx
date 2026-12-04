/**
 * Верхняя панель: название, статус показа, управление окном плеера.
 */

import type { JSX } from 'react';
import { useNow } from '../hooks';
import { useStore } from '../store';
import type { PlayerTelemetry } from '../../shared/types';
import { IconAlert, IconFullscreen, IconFullscreenExit, IconPower, IconWindow, Logo } from './Icons';

export function videoStatus(t: PlayerTelemetry | null): { label: string; tone: string } {
  switch (t?.status) {
    case 'loading':
      return { label: 'ЗАГРУЗКА ВИДЕО', tone: 'info' };
    case 'paused':
      return { label: 'ОСТАНОВЛЕНО', tone: 'dim' };
    case 'playing':
      return { label: 'ИДЁТ ВОСПРОИЗВЕДЕНИЕ', tone: 'ok' };
    case 'pausing':
      return { label: 'ПАУЗА…', tone: 'accent' };
    case 'pauseActive':
      return { label: 'ПАУЗА АКТИВНА', tone: 'accent' };
    case 'resuming':
      return { label: 'ПРОДОЛЖЕНИЕ…', tone: 'accent' };
    case 'ended':
      return { label: 'ВИДЕО ЗАВЕРШЕНО', tone: 'dim' };
    case 'error':
      return { label: 'ОШИБКА ВИДЕО', tone: 'danger' };
    default:
      return { label: 'НЕТ ВИДЕО', tone: 'dim' };
  }
}

export function musicStatus(t: PlayerTelemetry | null): { label: string; tone: string } {
  switch (t?.music.state) {
    case 'loading':
      return { label: 'МУЗЫКА: ЗАГРУЗКА', tone: 'info' };
    case 'fadingIn':
      return { label: 'МУЗЫКА: ПЛАВНОЕ ВКЛЮЧЕНИЕ', tone: 'accent' };
    case 'playing':
      return { label: 'МУЗЫКА ИГРАЕТ', tone: 'accent' };
    case 'fadingOut':
      return { label: 'МУЗЫКА: ЗАТУХАНИЕ', tone: 'accent' };
    case 'stopped':
      return { label: 'МУЗЫКА ОСТАНОВЛЕНА', tone: 'dim' };
    case 'error':
      return { label: 'ОШИБКА МУЗЫКИ', tone: 'danger' };
    default:
      return { label: 'МУЗЫКА ВЫКЛ', tone: 'dim' };
  }
}

export function TopBar(): JSX.Element {
  const projectName = useStore((s) => s.project.name);
  const player = useStore((s) => s.player);
  const telemetry = useStore((s) => s.telemetry);
  const powerBlocked = useStore((s) => s.powerBlocked);
  const openPlayer = useStore((s) => s.openPlayer);
  const closePlayer = useStore((s) => s.closePlayer);
  const toggleFullscreen = useStore((s) => s.toggleFullscreen);
  const now = useNow(1000);

  const video = videoStatus(telemetry);
  const music = musicStatus(telemetry);
  const linkLost = player.open && (!telemetry || now - telemetry.sentAt > 3000);

  return (
    <header className="topbar">
      <div className="brand">
        <Logo />
        <div className="brand-text">
          <div className="brand-name">FLARE PLAYER</div>
          <div className="brand-sub" title={projectName}>
            {projectName}
          </div>
        </div>
      </div>

      <div className="chips">
        <span className={`chip chip-${linkLost ? 'danger' : video.tone}`}>
          <i className="dot" />
          {linkLost ? 'НЕТ СВЯЗИ С ПЛЕЕРОМ' : video.label}
        </span>
        <span className={`chip chip-${music.tone}`}>
          <i className="dot" />
          {music.label}
        </span>
        <span className={`chip chip-${player.open ? 'ok' : 'warn'}`}>
          <i className="dot" />
          {player.open ? (player.fullscreen ? 'ПЛЕЕР: ПОЛНЫЙ ЭКРАН' : 'ПЛЕЕР: ОКНО') : 'ПЛЕЕР ЗАКРЫТ'}
        </span>
        {powerBlocked && (
          <span className="chip chip-dim" title="Компьютер не перейдёт в спящий режим во время показа">
            <IconPower size={14} />
            СОН ЗАБЛОКИРОВАН
          </span>
        )}
      </div>

      <div className="topbar-actions">
        {player.open ? (
          <button type="button" className="btn btn-ghost" onClick={() => void closePlayer()} title="Закрыть окно плеера (позиция сохранится)" data-testid="close-player">
            <IconWindow size={16} />
            Закрыть плеер
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => void openPlayer()} title="Открыть окно плеера на выбранном мониторе" data-testid="open-player">
            <IconWindow size={16} />
            Открыть плеер
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => void toggleFullscreen()}
          disabled={!player.open}
          title="Полноэкранный режим плеера"
          data-testid="toggle-fullscreen"
        >
          {player.fullscreen ? <IconFullscreenExit size={16} /> : <IconFullscreen size={16} />}
          {player.fullscreen ? 'Обычный режим' : 'Полный экран'}
          <kbd>F</kbd>
        </button>
      </div>
    </header>
  );
}

export function Banners(): JSX.Element | null {
  const telemetry = useStore((s) => s.telemetry);
  const player = useStore((s) => s.player);
  const project = useStore((s) => s.project);
  const fileStatus = useStore((s) => s.fileStatus);
  const run = useStore((s) => s.run);
  const pickVideo = useStore((s) => s.pickVideo);
  const setTab = useStore((s) => s.setTab);

  const videoMissing = Boolean(project.video) && fileStatus.some((f) => f.kind === 'video' && !f.exists);
  const tracksMissing = fileStatus.filter((f) => f.kind === 'track' && !f.exists).length;
  const videoError = telemetry?.videoError ?? null;

  if (!player.open) {
    return (
      <div className="banner banner-warn">
        <IconAlert size={18} />
        <span>
          Окно плеера закрыто. Нажмите <b>«Открыть плеер»</b> — показ продолжится с сохранённой позиции.
        </span>
        <button type="button" className="btn btn-small btn-primary" onClick={() => void useStore.getState().openPlayer()}>
          Открыть плеер
        </button>
      </div>
    );
  }
  if (videoError) {
    return (
      <div className="banner banner-danger">
        <IconAlert size={18} />
        <span>Ошибка видео: {videoError}</span>
        <button type="button" className="btn btn-small" onClick={() => void run({ type: 'reload' })}>
          Перезагрузить видео
        </button>
        <button type="button" className="btn btn-small" onClick={() => void pickVideo()}>
          Выбрать другой файл
        </button>
      </div>
    );
  }
  if (videoMissing) {
    return (
      <div className="banner banner-danger">
        <IconAlert size={18} />
        <span>Файл видео не найден: {project.video?.path}</span>
        <button type="button" className="btn btn-small btn-primary" onClick={() => void pickVideo()}>
          Указать заново
        </button>
      </div>
    );
  }
  if (tracksMissing > 0) {
    return (
      <div className="banner banner-warn">
        <IconAlert size={18} />
        <span>
          Не найдено музыкальных файлов: {tracksMissing}. Паузы без музыки будут работать, но фоновая музыка не заиграет.
        </span>
        <button type="button" className="btn btn-small" onClick={() => setTab('files')}>
          Открыть файлы
        </button>
      </div>
    );
  }
  return null;
}
