/**
 * Обработчики IPC: проект, файлы, окна, команды плеера и телеметрия.
 */

import { ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { CH, type LogLevel } from '../shared/ipc';
import { cloneProject, createDefaultProject, sanitizeProject } from '../shared/project';
import type {
  AppInfo,
  BootstrapData,
  CommandResult,
  PlayerCommand,
  PlayerEvent,
  PlayerTelemetry,
  PreviewFrame,
  Project,
  ProjectPatch,
  RecoveryInfo,
} from '../shared/types';
import type { CommandRouter } from './core/commandRouter';
import { checkFiles } from './core/mediaFiles';
import type { ProjectStore } from './core/projectStore';
import type { SessionTracker } from './core/session';
import { pickMusic, pickMusicSingle, pickOpenJson, pickSaveJson, pickVideo } from './dialogs';
import { listDisplays } from './displays';
import type { Logger } from './logger';
import type { PowerGuard } from './power';
import type { WindowManager } from './windows';

export interface HubContext {
  store: ProjectStore;
  session: SessionTracker;
  router: CommandRouter;
  windows: WindowManager;
  logger: Logger;
  power: PowerGuard;
  getProject(): Project;
  setProject(project: Project): void;
  resetSession(): void;
  getRecovery(): RecoveryInfo;
  getWarnings(): string[];
  getAppInfo(): AppInfo;
  quit(): void;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function isTelemetry(t: unknown): t is PlayerTelemetry {
  if (!t || typeof t !== 'object') return false;
  const o = t as Record<string, unknown>;
  if (typeof o.status !== 'string' || typeof o.position !== 'number' || typeof o.duration !== 'number') return false;
  const music = o.music as Record<string, unknown> | undefined;
  if (!music || typeof music !== 'object' || typeof music.state !== 'string') return false;
  return true;
}

export class IpcHub {
  private lastSessionSave = 0;

  constructor(private readonly ctx: HubContext) {}

  register(): void {
    const on = ipcMain.handle.bind(ipcMain);

    on(CH.bootstrap, (e, role: unknown) => {
      this.requireWindow(e);
      return this.buildBootstrap(role === 'player' ? 'player' : 'control');
    });

    // Проект
    on(CH.projectUpdate, (e, patch: ProjectPatch) => {
      this.requireControl(e);
      return this.updateProject(patch);
    });
    on(CH.projectExport, async (e) => {
      this.requireControl(e);
      try {
        const file = await pickSaveJson(this.ctx.windows.control, 'flare-project.json');
        if (!file) return { ok: false };
        this.ctx.store.exportTo(file, this.ctx.getProject());
        this.ctx.logger.write('info', 'project', `Проект экспортирован: ${file}`);
        return { ok: true, path: file };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    });
    on(CH.projectImport, async (e) => {
      this.requireControl(e);
      try {
        const file = await pickOpenJson(this.ctx.windows.control);
        if (!file) return { ok: false };
        const { project, warnings } = this.ctx.store.importFrom(file);
        this.ctx.resetSession();
        this.ctx.setProject(project);
        this.ctx.logger.write('info', 'project', `Проект импортирован: ${file}`);
        return { ok: true, project, warnings };
      } catch (err) {
        return { ok: false, error: message(err) };
      }
    });
    on(CH.projectNew, (e) => {
      this.requireControl(e);
      const next = createDefaultProject();
      next.settings = { ...this.ctx.getProject().settings };
      this.ctx.resetSession();
      this.ctx.setProject(next);
      this.ctx.logger.write('info', 'project', 'Создан новый проект');
      return next;
    });
    on(CH.projectCheckFiles, (e) => {
      this.requireControl(e);
      return checkFiles(this.ctx.getProject());
    });

    // Файлы
    on(CH.filesPickVideo, (e) => {
      this.requireControl(e);
      return pickVideo(this.ctx.windows.control);
    });
    on(CH.filesPickMusic, (e) => {
      this.requireControl(e);
      return pickMusic(this.ctx.windows.control);
    });
    on(CH.filesPickTrack, (e) => {
      this.requireControl(e);
      return pickMusicSingle(this.ctx.windows.control);
    });

    // Окна
    on(CH.windowsOpenPlayer, (e) => {
      this.requireControl(e);
      const s = this.ctx.getProject().settings;
      this.ctx.windows.openPlayer(s.playerDisplayId, s.fullscreenOnOpen);
    });
    on(CH.windowsClosePlayer, (e) => {
      this.requireControl(e);
      this.ctx.windows.closePlayer();
    });
    on(CH.windowsSetFullscreen, (e, value: unknown) => {
      this.requireWindow(e);
      this.ctx.windows.setPlayerFullscreen(Boolean(value));
    });
    on(CH.windowsSetPlayerDisplay, (e, id: unknown) => {
      this.requireControl(e);
      this.ctx.windows.setPlayerDisplay(Number(id));
    });
    on(CH.windowsMoveControl, (e, id: unknown) => {
      this.requireControl(e);
      this.ctx.windows.moveControl(Number(id));
    });
    on(CH.windowsGetDisplays, (e) => {
      this.requireControl(e);
      return listDisplays();
    });
    on(CH.appQuit, (e) => {
      this.requireControl(e);
      this.ctx.quit();
    });
    on(CH.appOpenLogs, async (e) => {
      this.requireControl(e);
      await shell.openPath(this.ctx.logger.directory);
    });

    // Команды плеера
    on(CH.playerCommand, (e, cmd: PlayerCommand) => {
      this.requireControl(e);
      if (!cmd || typeof cmd.type !== 'string') return { ok: false, error: 'Некорректная команда' } satisfies CommandResult;
      return this.ctx.router.send(cmd);
    });

    // Сообщения от плеера
    ipcMain.on(CH.playerTelemetry, (e, t: PlayerTelemetry) => this.onTelemetry(e, t));
    ipcMain.on(CH.playerPreview, (e, frame: PreviewFrame) => {
      if (this.isPlayer(e) && frame && typeof frame.data === 'string') this.ctx.windows.sendToControl(CH.evtPreview, frame);
    });
    ipcMain.on(CH.playerEvent, (e, event: PlayerEvent) => this.onPlayerEvent(e, event));
    ipcMain.on(CH.playerReady, (e) => {
      if (!this.isPlayer(e)) return;
      this.ctx.windows.setPlayerReady();
      this.ctx.logger.write('info', 'player', 'Окно плеера готово');
    });
    ipcMain.on(CH.playerCommandResult, (e, id: unknown, result: CommandResult) => {
      if (!this.isPlayer(e)) return;
      this.ctx.router.complete(Number(id), result ?? { ok: false, error: 'Пустой ответ' });
    });
    ipcMain.on(CH.log, (e, level: LogLevel, text: unknown, meta: unknown) => {
      const role = this.isPlayer(e) ? 'player' : this.isControl(e) ? 'control' : 'unknown';
      const lvl: LogLevel = level === 'error' || level === 'warn' || level === 'debug' ? level : 'info';
      this.ctx.logger.write(lvl, `renderer:${role}`, String(text ?? ''), meta);
    });
  }

  // ───────────────────────── Внутреннее ─────────────────────────

  private isControl(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const wc = this.ctx.windows.control?.webContents;
    return Boolean(wc && e.sender === wc);
  }

  private isPlayer(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
    const wc = this.ctx.windows.playerWebContents;
    return Boolean(wc && e.sender === wc);
  }

  private requireControl(e: IpcMainInvokeEvent): void {
    if (!this.isControl(e)) throw new Error('Операция доступна только пульту управления');
  }

  private requireWindow(e: IpcMainInvokeEvent): void {
    if (!this.isControl(e) && !this.isPlayer(e)) throw new Error('Неизвестное окно');
  }

  private buildBootstrap(role: 'control' | 'player'): BootstrapData {
    return {
      role,
      project: this.ctx.getProject(),
      session: this.ctx.session.get(),
      player: { ...this.ctx.windows.playerState },
      displays: listDisplays(),
      fileStatus: checkFiles(this.ctx.getProject()),
      app: this.ctx.getAppInfo(),
      recovery: this.ctx.getRecovery(),
    };
  }

  private updateProject(patch: ProjectPatch): Project {
    const current = cloneProject(this.ctx.getProject());
    if (patch && typeof patch === 'object') {
      if (patch.name !== undefined) current.name = String(patch.name);
      if (patch.video !== undefined) current.video = patch.video;
      if (patch.tracks !== undefined) current.tracks = patch.tracks;
      if (patch.pauses !== undefined) current.pauses = patch.pauses;
      if (patch.settings !== undefined) current.settings = { ...current.settings, ...patch.settings };
    }
    current.updatedAt = new Date().toISOString();
    const { project, warnings } = sanitizeProject(current);
    if (warnings.length) this.ctx.logger.write('warn', 'project', 'Нормализация проекта', warnings);
    this.ctx.setProject(project);
    return project;
  }

  private onTelemetry(e: IpcMainEvent, t: PlayerTelemetry): void {
    // Данные от плеера проверяются по форме: некорректный пакет не должен ломать пульт.
    if (!this.isPlayer(e) || !isTelemetry(t)) return;
    const statusChanged = this.ctx.session.update(t);
    const music = t.music?.state;
    const live =
      t.status === 'playing' ||
      t.status === 'pausing' ||
      t.status === 'pauseActive' ||
      t.status === 'resuming' ||
      music === 'playing' ||
      music === 'fadingIn' ||
      music === 'fadingOut' ||
      t.test !== null;
    if (live !== this.ctx.power.blocked) {
      this.ctx.power.setBlocked(live);
      this.ctx.windows.sendToControl(CH.evtPower, { blocked: live });
    }
    const now = Date.now();
    if (statusChanged || now - this.lastSessionSave > 2000) {
      this.lastSessionSave = now;
      this.ctx.store.saveSession(this.ctx.session.get(), false);
    }
    this.ctx.windows.sendToControl(CH.evtTelemetry, t);
  }

  private onPlayerEvent(e: IpcMainEvent, event: PlayerEvent): void {
    if (!this.isPlayer(e) || !event || typeof event.type !== 'string') return;
    this.ctx.logger.write('info', 'player', event.type, event);
    this.ctx.windows.sendToControl(CH.evtPlayerEvent, event);
  }
}
