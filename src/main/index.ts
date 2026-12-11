/**
 * Точка входа основного процесса Electron.
 * Здесь собираются хранилище проекта, окна, протокол и обработчики IPC.
 */

import { app, dialog, nativeTheme, protocol, session } from 'electron';
import * as path from 'node:path';
import { CH } from '../shared/ipc';
import { APP_SCHEME } from '../shared/mediaUrl';
import type { PlayerEvent, Project } from '../shared/types';
import { CommandRouter } from './core/commandRouter';
import { checkFiles, isAllowedMediaPath } from './core/mediaFiles';
import { ProjectStore } from './core/projectStore';
import { SessionTracker } from './core/session';
import { IpcHub, type HubContext } from './ipc';
import { Logger } from './logger';
import { PowerGuard } from './power';
import { registerAppProtocol } from './protocol';
import { configureSession } from './security';
import { WindowManager, resolvePreloadPath } from './windows';

const devUrl = process.env.FLARE_DEV_SERVER_URL?.replace(/\/+$/, '') ?? null;
const userData = app.getPath('userData');
const store = new ProjectStore(userData);
const loaded = store.load();

if (!loaded.project.settings.hardwareAcceleration) {
  app.disableHardwareAcceleration();
}

// Приложение работает без сети: отключаем фоновые сетевые функции Chromium.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,Translate,MediaRouter,OptimizationHints');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('no-proxy-server');

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

function bootstrap(): void {
  const logger = new Logger(path.join(userData, 'logs'));
  const logFile = path.join(logger.directory, 'flare-player.log');
  /** true после появления окна пульта: до этого сбой считается фатальным для запуска. */
  let started = false;

  const describe = (e: unknown): string => (e instanceof Error ? (e.stack ?? e.message) : String(e));

  // Сбой до появления окна нельзя оставлять безмолвным: Electron не завершает
  // процесс при необработанном исключении, и приложение осталось бы «висеть»
  // в фоне без единого окна.
  const report = (what: string, e: unknown): void => {
    logger.write('error', 'main', what, e);
    if (started) return;
    try {
      dialog.showErrorBox('FLARE Player', `${what}:\n${describe(e)}\n\nЖурнал: ${logFile}`);
    } catch {
      // ignore
    }
    app.exit(1);
  };

  process.on('uncaughtException', (e) => report('Необработанное исключение', e));
  process.on('unhandledRejection', (reason) => report('Необработанное отклонение промиса', reason));

  let project: Project = loaded.project;
  const sessionTracker = new SessionTracker();
  sessionTracker.restore(store.loadSession());
  const power = new PowerGuard();

  let windows: WindowManager;
  const router = new CommandRouter((id, cmd) => windows.sendToPlayer(CH.evtCommand, { id, cmd }));

  const ctx: HubContext = {
    store,
    session: sessionTracker,
    router,
    power,
    logger,
    get windows(): WindowManager {
      return windows;
    },
    getProject: () => project,
    setProject: (next) => {
      project = next;
      store.scheduleSave(next);
      windows.broadcast(CH.evtProjectChanged, next);
      windows.broadcast(CH.evtFileStatus, checkFiles(next));
    },
    resetSession: () => {
      sessionTracker.restore({ position: 0, status: 'paused', activePauseId: null, updatedAt: Date.now() });
    },
    getRecovery: () => loaded.recovery,
    getWarnings: () => loaded.warnings,
    getAppInfo: () => ({
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      platform: process.platform,
      isPackaged: app.isPackaged,
      userData,
      dev: devUrl !== null,
    }),
    quit: () => windows.quit(),
  };

  windows = new WindowManager({
    preloadPath: resolvePreloadPath(),
    devUrl,
    allowDevTools: !app.isPackaged || process.env.FLARE_DEVTOOLS === '1',
    isShowLive: () => {
      const status = sessionTracker.get().status;
      return status === 'playing' || status === 'pauseActive';
    },
    playerAlwaysOnTop: () => project.settings.playerAlwaysOnTop,
    logger,
    onPlayerClosed: () => {
      router.cancelAll('Окно плеера закрыто');
      power.setBlocked(false);
      store.saveSession(sessionTracker.get(), false);
      logger.write('info', 'player', 'Окно плеера закрыто');
    },
    onControlClosed: () => {
      logger.write('info', 'control', 'Пульт управления закрыт');
    },
    onDisplaysChanged: (displays) => {
      windows.broadcast(CH.evtDisplays, displays);
    },
    onPlayerDisplayLost: () => {
      const event: PlayerEvent = {
        type: 'warning',
        message: 'Монитор плеера отключён — плеер перемещён на основной монитор',
      };
      windows.sendToControl(CH.evtPlayerEvent, event);
    },
    onPlayerCrash: (details) => {
      if (details.reason === 'clean-exit') return;
      if (!windows.recoverPlayer()) {
        dialog.showErrorBox('FLARE Player', 'Окно плеера аварийно завершилось несколько раз подряд. Перезапустите приложение.');
      }
    },
    onControlCrash: (details) => {
      if (details.reason === 'clean-exit' || windows.isQuitting) return;
      setTimeout(() => {
        const c = windows.control;
        if (c && !c.isDestroyed()) c.webContents.reload();
      }, 300);
    },
  });

  app.on('second-instance', () => {
    const c = windows.control;
    if (c && !c.isDestroyed()) {
      if (c.isMinimized()) c.restore();
      c.focus();
    } else {
      windows.createControl(project.settings.controlDisplayId);
    }
  });

  app.whenReady()
    .then(() => {
      logger.write(
        'info',
        'main',
        `Запуск: v${app.getVersion()}, Electron ${process.versions.electron}, платформа ${process.platform}, packaged=${app.isPackaged}`,
      );
      if (!loaded.project.settings.hardwareAcceleration) {
        logger.write('warn', 'main', 'Аппаратное ускорение отключено настройкой проекта: видео декодируется и рисуется программно и нагружает процессор');
      }
      nativeTheme.themeSource = 'dark';
      registerAppProtocol(path.join(__dirname, '..', 'renderer'), (filePath) => isAllowedMediaPath(project, filePath));
      configureSession(session.defaultSession, devUrl);
      new IpcHub(ctx).register();
      // Модуль screen доступен только после ready — подписка на мониторы до создания окон.
      windows.start();
      // До штатного завершения сеанс считается не закрытым — это позволяет
      // восстановить позицию после аварийного закрытия приложения.
      store.saveSession(sessionTracker.get(), false);
      windows.createControl(project.settings.controlDisplayId);
      started = true;
      if (project.video && project.settings.openPlayerOnStart) {
        windows.openPlayer(project.settings.playerDisplayId, project.settings.fullscreenOnOpen);
      }
      logger.write('info', 'main', `FLARE Player запущен (v${app.getVersion()})`);
    })
    .catch((e: unknown) => {
      logger.write('error', 'main', 'Ошибка запуска', e);
      try {
        dialog.showErrorBox('FLARE Player', `Не удалось запустить приложение:\n${describe(e)}\n\nЖурнал: ${logFile}`);
      } catch {
        // ignore
      }
      if (started) windows.quit();
      else app.exit(1);
    });

  app.on('before-quit', () => {
    store.flush();
    store.saveSession(sessionTracker.get(), true);
    power.setBlocked(false);
    logger.write('info', 'main', 'Завершение работы');
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}

// Один экземпляр приложения: два плеера одновременно недопустимы.
// Второй экземпляр завершается сразу же — в нём нет ни окон, ни несохранённых данных.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  try {
    bootstrap();
  } catch (e) {
    // Исключение до ready (например, обращение к модулю, который доступен только
    // после ready): показываем его и выходим, а не остаёмся в фоне без окон.
    try {
      dialog.showErrorBox(
        'FLARE Player',
        `Не удалось запустить приложение:\n${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n\nЖурнал: ${path.join(userData, 'logs', 'flare-player.log')}`,
      );
    } catch {
      // ignore
    }
    app.exit(1);
  }
}
