/**
 * Управление окнами: пульт оператора и окно плеера.
 *
 * Плеер — отдельное безрамочное окно на выбранном мониторе. Его закрытие
 * не завершает приложение: пульт остаётся и позволяет открыть плеер заново
 * с сохранением позиции и состояния.
 */

import { BrowserWindow, app, dialog, screen, type Display, type WebContents } from 'electron';
import * as path from 'node:path';
import { CH, type LogLevel } from '../shared/ipc';
import { appUrl } from '../shared/mediaUrl';
import type { DisplayInfo, PlayerWindowState } from '../shared/types';
import { displayExists, findDisplay, listDisplays } from './displays';

export interface WindowManagerOptions {
  preloadPath: string;
  devUrl: string | null;
  allowDevTools: boolean;
  /** Идёт ли показ (видео играет или активна пауза). */
  isShowLive: () => boolean;
  playerAlwaysOnTop: () => boolean;
  logger: { write(level: LogLevel, scope: string, message: string, meta?: unknown): void; directory: string };
  onPlayerClosed: () => void;
  onControlClosed: () => void;
  onDisplaysChanged: (displays: DisplayInfo[]) => void;
  onPlayerDisplayLost: (displayId: number) => void;
  onPlayerCrash: (details: Electron.RenderProcessGoneDetails) => void;
  onControlCrash: (details: Electron.RenderProcessGoneDetails) => void;
}

type Role = 'control' | 'player';

/** Через сколько миллисекунд скрытое окно показывается, даже если интерфейс не отрисован. */
const REVEAL_TIMEOUT_MS = 6000;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

function centeredBounds(d: Display, ratio: number): Electron.Rectangle {
  const b = d.bounds;
  const width = Math.max(320, Math.round(b.width * ratio));
  const height = Math.max(180, Math.round(b.height * ratio));
  return {
    x: b.x + Math.round((b.width - width) / 2),
    y: b.y + Math.round((b.height - height) / 2),
    width,
    height,
  };
}

export class WindowManager {
  control: BrowserWindow | null = null;
  player: BrowserWindow | null = null;
  readonly playerState: PlayerWindowState = { open: false, ready: false, fullscreen: false, displayId: null };

  private quitting = false;
  private started = false;
  private closeDialogOpen = false;
  private controlDisplayId: number | null = null;
  private readonly unresponsiveTimers = new Map<number, NodeJS.Timeout>();
  private readonly crashTimes: number[] = [];
  /** Функции показа скрытых окон: вызываются при готовности интерфейса или при сбое загрузки. */
  private readonly revealers = new WeakMap<WebContents, (why: string) => void>();

  // Конструктор намеренно не обращается к модулям Electron: WindowManager создаётся
  // до события ready, а screen до него бросает исключение.
  constructor(private readonly opts: WindowManagerOptions) {}

  /**
   * Подписка на изменения мониторов. Модуль screen доступен только после события
   * ready приложения, поэтому метод вызывается из точки входа после app.whenReady().
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    screen.on('display-added', () => this.handleDisplayChange());
    screen.on('display-removed', () => this.handleDisplayChange());
    screen.on('display-metrics-changed', () => this.handleDisplayChange());
  }

  get isQuitting(): boolean {
    return this.quitting;
  }

  get playerWebContents(): WebContents | null {
    const p = this.player;
    return p && !p.isDestroyed() ? p.webContents : null;
  }

  // ───────────────────────── Создание окон ─────────────────────────

  createControl(displayId: number | null): BrowserWindow {
    if (this.control && !this.control.isDestroyed()) return this.control;
    const displays = screen.getAllDisplays();
    const d = findDisplay(displayId);
    const multi = displays.length > 1;
    const bounds = centeredBounds(d, 0.86);
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 1000,
      minHeight: 640,
      // Пульт показывается сразу. Скрытое окно, которое ждёт готовности интерфейса,
      // при сбое загрузки остаётся невидимым, а приложение — «висящим» в фоне.
      show: true,
      title: 'FLARE Player — Пульт управления',
      backgroundColor: '#0A0A0A',
      autoHideMenuBar: true,
      webPreferences: this.webPreferences('control'),
    });
    win.setMenu(null);
    this.attachGuards(win, 'control');
    if (displayId !== null || multi) {
      try {
        win.setBounds(d.workArea);
        win.maximize();
      } catch {
        // ignore
      }
    }
    win.on('close', (e) => {
      if (this.quitting) return;
      e.preventDefault();
      void this.confirmControlClose();
    });
    win.on('closed', () => {
      this.control = null;
      this.opts.onControlClosed();
    });
    win.on('maximize', () => this.refreshAlwaysOnTop());
    win.on('unmaximize', () => this.refreshAlwaysOnTop());
    this.control = win;
    this.controlDisplayId = displayId !== null && displayExists(displayId) ? displayId : null;
    void this.load(win, 'control/index.html');
    return win;
  }

  openPlayer(displayId: number | null, fullscreen: boolean): BrowserWindow {
    const existing = this.player;
    if (existing && !existing.isDestroyed()) {
      if (!existing.isVisible()) existing.show();
      return existing;
    }
    const d = findDisplay(displayId);
    const win = new BrowserWindow({
      ...centeredBounds(d, 0.8),
      show: false,
      frame: false,
      title: 'FLARE Player',
      backgroundColor: '#000000',
      autoHideMenuBar: true,
      skipTaskbar: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: true,
      webPreferences: this.webPreferences('player'),
    });
    win.setMenu(null);
    this.attachGuards(win, 'player');
    this.revealWhenReady(win, 'player', () => {
      if (fullscreen) {
        try {
          win.setFullScreen(true);
        } catch {
          // ignore
        }
      }
      this.refreshAlwaysOnTop();
    });
    win.on('enter-full-screen', () => {
      this.refreshAlwaysOnTop();
      this.updatePlayerState({ fullscreen: true });
    });
    win.on('leave-full-screen', () => {
      this.refreshAlwaysOnTop();
      this.updatePlayerState({ fullscreen: false });
    });
    win.on('closed', () => {
      if (this.player === win) this.player = null;
      this.updatePlayerState({ open: false, ready: false, fullscreen: false });
      this.opts.onPlayerClosed();
    });
    this.player = win;
    this.updatePlayerState({ open: true, ready: false, fullscreen: false, displayId: d.id });
    void this.load(win, 'player/index.html');
    return win;
  }

  closePlayer(): void {
    const p = this.player;
    if (p && !p.isDestroyed()) p.close();
  }

  setPlayerFullscreen(on: boolean): void {
    const p = this.player;
    if (!p || p.isDestroyed()) return;
    try {
      if (on && !p.isFullScreen()) {
        p.setBounds(centeredBounds(findDisplay(this.playerState.displayId), 0.8));
        p.setFullScreen(true);
      } else if (!on && p.isFullScreen()) {
        p.setFullScreen(false);
      }
    } catch (e) {
      this.opts.logger.write('warn', 'windows', 'Не удалось переключить полноэкранный режим', e);
    }
  }

  setPlayerDisplay(displayId: number): void {
    const d = findDisplay(displayId);
    this.playerState.displayId = d.id;
    const p = this.player;
    if (p && !p.isDestroyed()) {
      try {
        const wasFullscreen = p.isFullScreen();
        if (wasFullscreen) p.setFullScreen(false);
        p.setBounds(centeredBounds(d, 0.8));
        if (wasFullscreen) p.setFullScreen(true);
      } catch (e) {
        this.opts.logger.write('warn', 'windows', 'Не удалось переместить плеер', e);
      }
    }
    this.refreshAlwaysOnTop();
    this.updatePlayerState({ displayId: d.id });
  }

  moveControl(displayId: number): void {
    const d = findDisplay(displayId);
    this.controlDisplayId = d.id;
    const c = this.control;
    if (c && !c.isDestroyed()) {
      try {
        if (c.isMaximized()) c.unmaximize();
        c.setBounds(d.workArea);
        c.maximize();
        c.focus();
      } catch (e) {
        this.opts.logger.write('warn', 'windows', 'Не удалось переместить пульт', e);
      }
    }
    this.refreshAlwaysOnTop();
  }

  /** Повторно открывает плеер после аварийного завершения (не чаще 3 раз в минуту). */
  recoverPlayer(): boolean {
    const now = Date.now();
    while (this.crashTimes.length && now - this.crashTimes[0] > 60000) this.crashTimes.shift();
    if (this.crashTimes.length >= 3) return false;
    this.crashTimes.push(now);
    const displayId = this.playerState.displayId;
    const fullscreen = this.playerState.fullscreen;
    setTimeout(() => {
      if (this.quitting) return;
      const crashed = this.player;
      this.player = null;
      if (crashed && !crashed.isDestroyed()) {
        try {
          crashed.destroy();
        } catch {
          // ignore
        }
      }
      this.openPlayer(displayId, fullscreen);
    }, 400);
    return true;
  }

  // ───────────────────────── Обмен сообщениями ─────────────────────────

  sendToControl(channel: string, payload?: unknown): void {
    const wc = this.control?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  }

  sendToPlayer(channel: string, payload?: unknown): boolean {
    const wc = this.playerWebContents;
    if (!wc) return false;
    wc.send(channel, payload);
    return true;
  }

  broadcast(channel: string, payload?: unknown): void {
    this.sendToControl(channel, payload);
    this.sendToPlayer(channel, payload);
  }

  setPlayerReady(): void {
    this.updatePlayerState({ ready: true });
  }

  quit(): void {
    this.quitting = true;
    app.quit();
  }

  // ───────────────────────── Внутреннее ─────────────────────────

  private webPreferences(role: Role): Electron.WebPreferences {
    return {
      preload: this.opts.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
      devTools: this.opts.allowDevTools,
      autoplayPolicy: 'no-user-gesture-required',
      webSecurity: true,
      // Плеер работает с локальными медиафайлами — доступ к файловой системе не нужен.
      webviewTag: false,
      ...(role === 'control' ? {} : { disableDialogs: true }),
    };
  }

  private async load(win: BrowserWindow, page: string): Promise<void> {
    const url = this.opts.devUrl ? `${this.opts.devUrl}/${page}` : appUrl(page);
    try {
      await win.loadURL(url);
    } catch (e) {
      this.opts.logger.write('error', 'windows', `Не удалось загрузить ${page}`, e);
    }
  }

  private attachGuards(win: BrowserWindow, role: Role): void {
    const wc = win.webContents;
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('render-process-gone', (_e, details) => {
      this.opts.logger.write('error', 'windows', `Процесс окна ${role} аварийно завершён`, details);
      if (role === 'player') this.opts.onPlayerCrash(details);
      else this.opts.onControlCrash(details);
    });
    wc.on('unresponsive', () => this.handleUnresponsive(win, role));
    wc.on('responsive', () => this.clearUnresponsive(wc.id));
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (code === -3) return; // ERR_ABORTED — обычная отмена загрузки
      this.opts.logger.write('error', 'windows', `Ошибка загрузки окна ${role}: ${description} (${code}) ${url}`);
      // Страница ошибки уже показана — повторно не перезагружаем, иначе сбой её загрузки зациклится.
      if (isMainFrame === false || url.startsWith('data:')) return;
      this.showLoadError(win, role, `${description} (${code})`, url);
      this.revealers.get(wc)?.('did-fail-load');
    });
    wc.on('preload-error', (_e, preloadPath, error) => {
      this.opts.logger.write('error', 'windows', `Preload окна ${role} не выполнен: ${preloadPath}`, error);
    });
    wc.on('console-message', (event) => {
      const level = event.level;
      if (level === 'error' || level === 'warning') {
        this.opts.logger.write(level === 'error' ? 'error' : 'warn', `renderer:${role}`, event.message);
      }
    });
  }

  /**
   * Показывает скрытое окно, когда интерфейс отрисован. Если интерфейс не
   * загрузился или не отрисовался, окно всё равно будет показано — по событию
   * did-finish-load, по ошибке загрузки или по таймеру.
   */
  private revealWhenReady(win: BrowserWindow, role: Role, beforeShow: () => void): void {
    const wc = win.webContents;
    let shown = false;
    const reveal = (why: string): void => {
      if (shown || win.isDestroyed()) return;
      shown = true;
      clearTimeout(timer);
      this.revealers.delete(wc);
      try {
        beforeShow();
      } catch {
        // ignore
      }
      try {
        win.show();
      } catch (e) {
        this.opts.logger.write('error', 'windows', `Не удалось показать окно ${role}`, e);
        return;
      }
      this.opts.logger.write('info', 'windows', `Окно ${role} показано (${why})`);
    };
    const timer = setTimeout(() => reveal('таймер'), REVEAL_TIMEOUT_MS);
    timer.unref?.();
    this.revealers.set(wc, reveal);
    win.once('ready-to-show', () => reveal('ready-to-show'));
    wc.once('did-finish-load', () => reveal('did-finish-load'));
    win.once('closed', () => clearTimeout(timer));
  }

  /** Понятная страница ошибки вместо стандартной страницы Chromium. */
  private showLoadError(win: BrowserWindow, role: Role, text: string, url: string): void {
    if (win.isDestroyed()) return;
    const what = role === 'control' ? 'пульта управления' : 'плеера';
    const logFile = path.join(this.opts.logger.directory, 'flare-player.log');
    const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>FLARE Player</title>
<style>
  html, body { margin: 0; height: 100%; background: #0a0a0a; color: #e8e8e8; font: 14px/1.5 "Segoe UI", Arial, sans-serif; }
  .box { max-width: 720px; margin: 8vh auto; padding: 24px 28px; border: 1px solid #333; border-radius: 12px; background: #141414; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  p { margin: 8px 0; }
  pre { white-space: pre-wrap; word-break: break-word; margin: 12px 0; padding: 12px; border: 1px solid #2a2a2a; border-radius: 8px; background: #0a0a0a; }
  .path { color: #9fb4c8; word-break: break-all; }
</style>
</head>
<body>
<div class="box">
  <h1>Не удалось загрузить интерфейс ${what}</h1>
  <p>Перезапустите приложение. Если ошибка повторяется, сообщите разработчику текст ниже и журнал.</p>
  <pre>${escapeHtml(text)}</pre>
  <p>Адрес: <span class="path">${escapeHtml(url)}</span></p>
  <p>Журнал: <span class="path">${escapeHtml(logFile)}</span></p>
</div>
</body>
</html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch((e: unknown) => {
      this.opts.logger.write('error', 'windows', 'Не удалось показать страницу ошибки', e);
    });
  }

  private handleUnresponsive(win: BrowserWindow, role: Role): void {
    const wc = win.webContents;
    this.clearUnresponsive(wc.id);
    const timer = setTimeout(() => {
      this.unresponsiveTimers.delete(wc.id);
      if (win.isDestroyed() || this.quitting) return;
      if (role === 'player') {
        this.opts.logger.write('warn', 'windows', 'Плеер не отвечает — перезагрузка окна');
        try {
          wc.reload();
        } catch {
          // ignore
        }
      } else {
        void dialog
          .showMessageBox(win, {
            type: 'warning',
            title: 'FLARE Player',
            message: 'Пульт управления не отвечает',
            detail: 'Интерфейс можно перезагрузить — показ при этом не прервётся.',
            buttons: ['Подождать', 'Перезагрузить пульт'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          })
          .then(({ response }) => {
            if (response === 1 && !win.isDestroyed()) wc.reload();
          })
          .catch(() => undefined);
      }
    }, role === 'player' ? 4000 : 2500);
    this.unresponsiveTimers.set(wc.id, timer);
  }

  private clearUnresponsive(id: number): void {
    const timer = this.unresponsiveTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.unresponsiveTimers.delete(id);
    }
  }

  private updatePlayerState(patch: Partial<PlayerWindowState>): void {
    Object.assign(this.playerState, patch);
    this.broadcast(CH.evtPlayerState, { ...this.playerState });
  }

  private async confirmControlClose(): Promise<void> {
    if (this.closeDialogOpen) return;
    const win = this.control;
    if (!win || win.isDestroyed()) {
      this.quit();
      return;
    }
    if (!this.opts.isShowLive()) {
      this.quit();
      return;
    }
    this.closeDialogOpen = true;
    try {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'FLARE Player',
        message: 'Закрыть пульт управления?',
        detail: 'Идёт показ видео. Закрытие приложения остановит воспроизведение и музыку.',
        buttons: ['Отмена', 'Свернуть пульт', 'Закрыть приложение'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (response === 1) {
        win.minimize();
      } else if (response === 2) {
        this.quit();
      }
    } catch {
      // ignore
    } finally {
      this.closeDialogOpen = false;
    }
  }

  private handleDisplayChange(): void {
    const displays = listDisplays();
    this.opts.onDisplaysChanged(displays);

    const p = this.player;
    if (p && !p.isDestroyed()) {
      const cur = this.playerState.displayId;
      if (cur !== null && !displayExists(cur)) {
        const d = findDisplay(null);
        try {
          const wasFullscreen = p.isFullScreen();
          if (wasFullscreen) p.setFullScreen(false);
          p.setBounds(centeredBounds(d, 0.8));
          if (wasFullscreen) p.setFullScreen(true);
        } catch {
          // ignore
        }
        this.playerState.displayId = d.id;
        this.updatePlayerState({ displayId: d.id });
        this.opts.onPlayerDisplayLost(cur);
      }
    }

    const c = this.control;
    if (c && !c.isDestroyed() && this.controlDisplayId !== null && !displayExists(this.controlDisplayId)) {
      this.controlDisplayId = null;
      try {
        if (c.isMaximized()) c.unmaximize();
        c.setBounds(screen.getPrimaryDisplay().workArea);
        c.maximize();
      } catch {
        // ignore
      }
    }
    this.refreshAlwaysOnTop();
  }

  /** Плеер закрепляется поверх всех окон только если пульт на другом мониторе. */
  private refreshAlwaysOnTop(): void {
    const p = this.player;
    if (!p || p.isDestroyed()) return;
    const pd = this.playerState.displayId;
    const cd = this.controlDisplayId;
    const want = this.opts.playerAlwaysOnTop() && p.isFullScreen() && pd !== null && (cd === null || pd !== cd);
    try {
      p.setAlwaysOnTop(want, want ? 'screen-saver' : 'normal');
    } catch {
      // ignore
    }
  }
}

export function resolvePreloadPath(): string {
  return path.join(__dirname, '..', 'preload', 'index.js');
}
