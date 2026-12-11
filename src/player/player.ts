/**
 * Окно плеера (основной монитор).
 * Здесь живёт единственный видеоплеер и музыка; пульт только отправляет команды.
 */

import { CH, type FlareBridge } from '../shared/ipc';
import type { PlayerWindowState, Project } from '../shared/types';
import { PlaybackEngine } from './engine/PlaybackEngine';
import './player.css';

declare global {
  interface Window {
    __FLARE_PLAYER__?: PlaybackEngine['debug'];
  }
}

const bridge = window.flare;

function logError(scope: string, e: unknown): void {
  try {
    bridge.log('error', `[player:${scope}] ${e instanceof Error ? e.message : String(e)}`, e instanceof Error ? e.stack : undefined);
  } catch {
    // ignore
  }
}

async function main(): Promise<void> {
  const stage = document.getElementById('stage');
  if (!bridge) {
    // Preload-скрипт не выполнился: без моста к основному процессу плеер работать не может.
    if (stage) {
      stage.innerHTML =
        '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;' +
        'color:#e8e8e8;font:16px \'Segoe UI\',Arial,sans-serif;text-align:center;padding:24px">' +
        'Нет связи с основным процессом (preload). Перезапустите приложение.</div>';
    }
    return;
  }
  const boot = await bridge.getBootstrap('player');
  const blackout = document.getElementById('blackout');
  const videoA = document.getElementById('video-a') as HTMLVideoElement | null;
  const videoB = document.getElementById('video-b') as HTMLVideoElement | null;
  if (!stage || !blackout || !videoA || !videoB) throw new Error('Разметка окна плеера повреждена');

  let playerState: PlayerWindowState = boot.player;
  const applyWindowMode = (): void => {
    document.body.classList.toggle('windowed', !playerState.fullscreen);
  };
  applyWindowMode();

  // Режим демонстрации экрана: точка поверх видео (см. player.css) не даёт
  // Chromium вынести видео в отдельный аппаратный слой, который захват экрана
  // читает с потерями. Переключается настройкой проекта без перезапуска.
  let shareMode: boolean | null = null;
  const applyScreenShareMode = (project: Project): void => {
    const on = project.settings.screenShareMode !== false;
    document.body.classList.toggle('share-safe', on);
    if (shareMode !== on) {
      shareMode = on;
      bridge.log(
        'info',
        on
          ? 'Режим демонстрации экрана включён: видео рисуется в основной слой окна'
          : 'Режим демонстрации экрана выключен: видео может рисоваться в аппаратный слой поверх окна',
      );
    }
  };
  applyScreenShareMode(boot.project);

  // Журнал: размеры видео и окна. По ним видно, масштабируется ли картинка
  // (окно не совпадает с разрешением видео) — это важно для захвата экрана.
  const logVideoSize = (video: HTMLVideoElement): void => {
    bridge.log(
      'info',
      `Видео ${video.id}: ${video.videoWidth}×${video.videoHeight}, окно ${window.innerWidth}×${window.innerHeight}, масштаб ${window.devicePixelRatio}`,
    );
  };
  for (const video of [videoA, videoB]) {
    video.addEventListener('loadedmetadata', () => logVideoSize(video));
  }
  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      bridge.log('info', `Размер окна плеера: ${window.innerWidth}×${window.innerHeight}, масштаб ${window.devicePixelRatio}`);
    }, 500);
  });

  const engine = new PlaybackEngine({
    stage,
    blackout,
    videos: [videoA, videoB],
    bridge: {
      sendTelemetry: (telemetry) => bridge.sendTelemetry(telemetry),
      sendEvent: (event) => bridge.sendEvent(event),
      log: (level, message, meta) => bridge.log(level, message, meta),
    },
    project: boot.project,
    session: boot.session,
  });
  window.__FLARE_PLAYER__ = engine.debug;

  bridge.on(CH.evtProjectChanged, (project) => {
    applyScreenShareMode(project);
    engine.setProject(project);
  });
  bridge.on(CH.evtPlayerState, (state) => {
    playerState = state;
    applyWindowMode();
  });
  bridge.on(CH.evtCommand, ({ id, cmd }) => {
    void engine
      .handleCommand(cmd)
      .then((result) => bridge.sendCommandResult(id, result))
      .catch((e) => {
        logError('command', e);
        bridge.sendCommandResult(id, { ok: false, error: String(e) });
      });
  });

  // Окно зрителей не должно реагировать на мышь и показывать меню.
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('dragstart', (e) => e.preventDefault());
  window.addEventListener('selectstart', (e) => e.preventDefault());

  // Если фокус оказался на окне плеера, горячие клавиши работают так же, как на пульте.
  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const send = (cmd: Parameters<typeof engine.handleCommand>[0]): void => {
      e.preventDefault();
      void engine.handleCommand(cmd);
    };
    switch (e.code) {
      case 'Space':
        send({ type: 'toggle' });
        break;
      case 'KeyF':
        e.preventDefault();
        void bridge.setPlayerFullscreen(!playerState.fullscreen);
        break;
      case 'Escape':
        e.preventDefault();
        if (playerState.fullscreen) void bridge.setPlayerFullscreen(false);
        break;
      case 'ArrowLeft':
        send({ type: 'skip', delta: e.shiftKey ? -10 : -5 });
        break;
      case 'ArrowRight':
        send({ type: 'skip', delta: e.shiftKey ? 10 : 5 });
        break;
      default:
        break;
    }
  });

  await engine.init(boot.session);
  bridge.notifyReady();
}

window.addEventListener('error', (e) => logError('window', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => logError('promise', e.reason));

main().catch((e) => {
  logError('main', e);
  // Сообщаем пульту, что плеер не смог запуститься.
  try {
    bridge.sendEvent({ type: 'videoError', message: `Ошибка запуска плеера: ${e instanceof Error ? e.message : String(e)}` });
  } catch {
    // ignore
  }
});
