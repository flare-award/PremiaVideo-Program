/**
 * Состояние пульта управления (zustand): проект, телеметрия плеера, окна,
 * диалоги подтверждения и уведомления.
 */

import { create } from 'zustand';
import { CH } from '../shared/ipc';
import { sortPauses, suggestNewPause } from '../shared/pauseMath';
import { createDefaultProject, createId, fileNameFromPath } from '../shared/project';
import { formatTimecode } from '../shared/timecode';
import type {
  AppInfo,
  CommandResult,
  DisplayInfo,
  FileStatus,
  MusicTrack,
  PauseItem,
  PlayerCommand,
  PlayerEvent,
  PlayerTelemetry,
  PlayerWindowState,
  Project,
  ProjectPatch,
  ProjectSettings,
  RecoveryInfo,
  SessionState,
} from '../shared/types';
import { bridge, errorMessage, reportError } from './bridge';

export type Tab = 'pauses' | 'files' | 'project';
export type Tone = 'info' | 'success' | 'warn' | 'error';

export interface Toast {
  id: number;
  kind: Tone;
  text: string;
  /** Время создания, мс (для защиты от повторных уведомлений). */
  at: number;
  actionLabel?: string;
  onAction?: () => void;
  sticky?: boolean;
}

export interface ConfirmRequest {
  title: string;
  message: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  extraLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onExtra?: () => void | Promise<void>;
}

export interface JournalEntry {
  id: number;
  at: number;
  kind: Tone;
  text: string;
}

export interface ControlState {
  ready: boolean;
  bootError: string | null;
  project: Project;
  session: SessionState | null;
  telemetry: PlayerTelemetry | null;
  player: PlayerWindowState;
  displays: DisplayInfo[];
  fileStatus: FileStatus[];
  app: AppInfo | null;
  recovery: RecoveryInfo | null;
  powerBlocked: boolean;
  /** Есть изменения, которые ещё не экспортированы в файл. */
  dirty: boolean;
  tab: Tab;
  draft: PauseItem | null;
  toasts: Toast[];
  confirm: ConfirmRequest | null;
  journal: JournalEntry[];

  init(): Promise<void>;
  subscribe(): () => void;
  setTab(tab: Tab): void;
  toast(kind: Tone, text: string, opts?: { actionLabel?: string; onAction?: () => void; sticky?: boolean }): void;
  dismissToast(id: number): void;
  askConfirm(req: ConfirmRequest): void;
  closeConfirm(): void;
  log(kind: Tone, text: string): void;
  patch(patch: ProjectPatch, markDirty?: boolean): Promise<boolean>;
  setSetting<K extends keyof ProjectSettings>(key: K, value: ProjectSettings[K]): void;

  pickVideo(): Promise<void>;
  removeVideo(): Promise<void>;
  addTracks(): Promise<void>;
  replaceTrack(id: string): Promise<void>;
  removeTrack(id: string): Promise<void>;

  openDraft(pause: PauseItem): void;
  closeDraft(): void;
  addPauseAtPosition(): void;
  savePause(pause: PauseItem): Promise<boolean>;
  deletePause(id: string): void;
  deleteAllPauses(): void;

  exportProject(): Promise<boolean>;
  importProject(): Promise<void>;
  newProject(): void;
  quit(): void;

  run(cmd: PlayerCommand, opts?: { quiet?: boolean }): Promise<CommandResult>;
  openPlayer(): Promise<void>;
  closePlayer(): Promise<void>;
  toggleFullscreen(): Promise<void>;
  setPlayerDisplay(id: number): void;
  moveControl(id: number): void;
  refreshFiles(): Promise<void>;
}

const MAX_JOURNAL = 300;
let seq = 1;
const uid = (): number => seq++;

const normalize = (project: Project): Project => ({ ...project, pauses: sortPauses(project.pauses) });

function applyPatch(project: Project, patch: ProjectPatch): Project {
  const next: Project = { ...project };
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.video !== undefined) next.video = patch.video;
  if (patch.tracks !== undefined) next.tracks = patch.tracks;
  if (patch.pauses !== undefined) next.pauses = patch.pauses;
  if (patch.settings !== undefined) next.settings = { ...project.settings, ...patch.settings };
  return normalize(next);
}

const STATUS_LABEL: Record<PlayerTelemetry['status'], string> = {
  idle: 'нет видео',
  loading: 'загрузка',
  paused: 'остановлено',
  playing: 'воспроизведение',
  pausing: 'пауза',
  pauseActive: 'пауза активна',
  resuming: 'продолжение',
  ended: 'завершено',
  error: 'ошибка',
};

const TEST_LABEL: Record<string, string> = {
  seek: 'переход к началу теста',
  playing: 'воспроизведение до паузы',
  pause: 'пауза активна — нажмите «Продолжить»',
  resumed: 'продолжение после паузы',
  done: 'завершён',
};

export const useStore = create<ControlState>()((set, get) => {
  const toast = (kind: Tone, text: string, opts: { actionLabel?: string; onAction?: () => void; sticky?: boolean } = {}): void => {
    const now = Date.now();
    const duplicate = get().toasts.some((t) => t.text === text && now - t.at < 2500);
    if (duplicate) return;
    const id = uid();
    const item: Toast = { id, kind, text, at: now, ...opts };
    set((s) => ({ toasts: [...s.toasts.slice(-5), item] }));
    if (!opts.sticky) {
      window.setTimeout(() => get().dismissToast(id), opts.actionLabel ? 10000 : kind === 'error' ? 8000 : 5000);
    }
  };

  const log = (kind: Tone, text: string): void => {
    set((s) => ({ journal: [{ id: uid(), at: Date.now(), kind, text }, ...s.journal].slice(0, MAX_JOURNAL) }));
  };

  const handlePlayerEvent = (e: PlayerEvent): void => {
    const pauses = get().project.pauses;
    const nameOf = (id: string): string => pauses.find((p) => p.id === id)?.name || 'без названия';
    switch (e.type) {
      case 'ready':
        log('info', 'Плеер готов');
        break;
      case 'loaded':
        log('info', `Видео загружено, длительность ${formatTimecode(e.duration)}`);
        break;
      case 'pauseTriggered':
        log(
          'success',
          `Пауза «${nameOf(e.pauseId)}» активирована · кадр ${formatTimecode(e.frameTime ?? 0, { ms: true })}${e.exactFrame ? '' : ' (приблизительно)'}`,
        );
        break;
      case 'pauseResumed':
        log('success', `Продолжение: переход ${formatTimecode(e.from)} → ${formatTimecode(e.to)}`);
        break;
      case 'holdResumed':
        log('success', `Запуск: переход ${formatTimecode(e.from)} → ${formatTimecode(e.to)}`);
        break;
      case 'resumeCancelled':
        log('warn', 'Продолжение отменено — пауза остаётся активной');
        break;
      case 'videoEnded':
        log('info', 'Видео завершено');
        break;
      case 'videoError':
        log('error', `Ошибка видео: ${e.message}`);
        toast('error', `Ошибка видео: ${e.message}`);
        break;
      case 'musicError':
        log('warn', `Музыка паузы «${nameOf(e.pauseId)}»: ${e.message}`);
        toast('warn', `Музыка: ${e.message}`);
        break;
      case 'musicStopped':
        log('info', 'Музыка остановлена оператором');
        break;
      case 'musicLoop':
        log('info', `Музыка зациклилась (повтор ${e.count})`);
        break;
      case 'restored':
        log('info', `Состояние восстановлено: ${STATUS_LABEL[e.status]}, позиция ${formatTimecode(e.position)}`);
        break;
      case 'testPhase':
        log('info', `Тест паузы «${nameOf(e.pauseId)}»: ${TEST_LABEL[e.phase] ?? e.phase}`);
        break;
      case 'testFinished':
        log('success', `Тест паузы «${nameOf(e.pauseId)}» завершён, позиция ${formatTimecode(e.restoredPosition)}`);
        toast('success', 'Тест завершён — управление возвращено в обычный режим');
        break;
      case 'standbyLate':
        log('warn', `Резервный кадр паузы «${nameOf(e.pauseId)}» подготовлен с опозданием (${e.seekMs} мс)`);
        break;
      case 'warning':
        log('warn', e.message);
        toast('warn', e.message);
        break;
      default:
        break;
    }
  };

  const run = async (cmd: PlayerCommand, opts: { quiet?: boolean } = {}): Promise<CommandResult> => {
    if (!get().player.open) {
      if (!opts.quiet) toast('warn', 'Окно плеера закрыто — откройте плеер');
      return { ok: false, error: 'Окно плеера закрыто' };
    }
    try {
      const result = await bridge.command(cmd);
      if (!result.ok && result.error && !opts.quiet) toast('error', result.error);
      return result;
    } catch (e) {
      reportError(`command:${cmd.type}`, e);
      const error = errorMessage(e);
      if (!opts.quiet) toast('error', error);
      return { ok: false, error };
    }
  };

  const patch = async (p: ProjectPatch, markDirty = true): Promise<boolean> => {
    set((s) => ({ project: applyPatch(s.project, p), dirty: markDirty ? true : s.dirty }));
    try {
      const project = await bridge.updateProject(p);
      set({ project: normalize(project) });
      return true;
    } catch (e) {
      reportError('updateProject', e);
      toast('error', `Не удалось сохранить изменение: ${errorMessage(e)}`);
      return false;
    }
  };

  const pickVideo = async (): Promise<void> => {
    try {
      const r = await bridge.pickVideo();
      if (r.canceled || !r.path) return;
      const ok = await patch({ video: { path: r.path, name: r.name || fileNameFromPath(r.path) } });
      if (ok) {
        log('info', `Выбран видеофайл: ${r.path}`);
        toast('success', `Видео: ${r.name || fileNameFromPath(r.path)}`);
      }
    } catch (e) {
      reportError('pickVideo', e);
      toast('error', `Не удалось выбрать видео: ${errorMessage(e)}`);
    }
  };

  const addTracks = async (): Promise<void> => {
    try {
      const picks = await bridge.pickMusic();
      if (!picks.length) return;
      const existing = new Set(get().project.tracks.map((t) => t.path));
      const added: MusicTrack[] = [];
      for (const p of picks) {
        if (!p.path || existing.has(p.path)) continue;
        existing.add(p.path);
        added.push({ id: createId('trk'), path: p.path, name: p.name || fileNameFromPath(p.path) });
      }
      if (!added.length) {
        toast('info', 'Выбранные файлы уже добавлены');
        return;
      }
      const ok = await patch({ tracks: [...get().project.tracks, ...added] });
      if (ok) {
        for (const t of added) log('info', `Добавлен трек: ${t.path}`);
        toast('success', added.length === 1 ? `Трек добавлен: ${added[0].name}` : `Добавлено треков: ${added.length}`);
      }
    } catch (e) {
      reportError('pickMusic', e);
      toast('error', `Не удалось добавить треки: ${errorMessage(e)}`);
    }
  };

  const replaceTrack = async (id: string): Promise<void> => {
    try {
      const r = await bridge.pickTrack();
      const filePath = r.path;
      if (r.canceled || !filePath) return;
      const tracks = get().project.tracks.map((t) => (t.id === id ? { ...t, path: filePath, name: r.name || fileNameFromPath(filePath) } : t));
      const ok = await patch({ tracks });
      if (ok) {
        log('info', `Трек заменён: ${filePath}`);
        toast('success', `Файл трека заменён: ${r.name || fileNameFromPath(filePath)}`);
      }
    } catch (e) {
      reportError('replaceTrack', e);
      toast('error', `Не удалось заменить файл: ${errorMessage(e)}`);
    }
  };

  const removeTrack = async (id: string): Promise<void> => {
    const track = get().project.tracks.find((t) => t.id === id);
    if (!track) return;
    const used = get().project.pauses.filter((p) => p.musicId === id).length;
    const ok = await patch({ tracks: get().project.tracks.filter((t) => t.id !== id) });
    if (ok) {
      log('warn', `Трек удалён: ${track.name}`);
      toast(
        'info',
        used > 0 ? `Трек «${track.name}» удалён — ${used} пауз(ы) остались без музыки` : `Трек «${track.name}» удалён`,
        {
          actionLabel: 'Отменить',
          onAction: () => {
            void patch({ tracks: [...get().project.tracks, track] });
          },
        },
      );
    }
  };

  const removeVideo = async (): Promise<void> => {
    const video = get().project.video;
    if (!video) return;
    const ok = await patch({ video: null });
    if (ok) {
      log('warn', `Видеофайл убран из проекта: ${video.name}`);
      toast('info', `Видео «${video.name}» убрано из проекта`, {
        actionLabel: 'Отменить',
        onAction: () => {
          void patch({ video });
        },
      });
    }
  };

  const addPauseAtPosition = (): void => {
    const s = get();
    if (s.draft) {
      toast('info', 'Сначала сохраните или отмените редактирование паузы');
      return;
    }
    const duration = s.telemetry && s.telemetry.duration > 0 ? s.telemetry.duration : null;
    const position = s.telemetry?.position ?? 0;
    const suggestion = suggestNewPause(s.project.pauses, position, duration);
    if (!suggestion) {
      toast('warn', 'В текущей позиции паузу добавить нельзя (внутри другой паузы или у конца видео)');
      return;
    }
    const settings = s.project.settings;
    const draft: PauseItem = {
      id: createId('pau'),
      name: `Пауза ${s.project.pauses.length + 1}`,
      start: suggestion.start,
      end: suggestion.end,
      musicId: s.project.tracks[0]?.id ?? null,
      volume: settings.defaultMusicVolume,
      fadeIn: settings.defaultFadeIn,
      fadeOut: settings.defaultFadeOut,
    };
    set({ draft, tab: 'pauses' });
    log('info', `Создана пауза «${draft.name}» (${formatTimecode(draft.start)} – ${formatTimecode(draft.end)})`);
  };

  const savePause = async (pause: PauseItem): Promise<boolean> => {
    const pauses = sortPauses([...get().project.pauses.filter((p) => p.id !== pause.id), pause]);
    const ok = await patch({ pauses });
    if (ok) {
      log('info', `Сохранена пауза «${pause.name}» (${formatTimecode(pause.start)} – ${formatTimecode(pause.end)})`);
      set({ draft: null });
      toast('success', `Пауза «${pause.name || 'без названия'}» сохранена`);
    }
    return ok;
  };

  const deletePause = (id: string): void => {
    const pause = get().project.pauses.find((p) => p.id === id);
    if (!pause) return;
    void (async () => {
      const ok = await patch({ pauses: get().project.pauses.filter((p) => p.id !== id) });
      if (!ok) return;
      if (get().draft?.id === id) set({ draft: null });
      log('warn', `Пауза удалена: «${pause.name}»`);
      toast('info', `Пауза «${pause.name || 'без названия'}» удалена`, {
        actionLabel: 'Отменить',
        onAction: () => {
          void patch({ pauses: [...get().project.pauses, pause] });
        },
      });
    })();
  };

  const deleteAllPauses = (): void => {
    const count = get().project.pauses.length;
    if (count === 0) return;
    const backup = get().project.pauses;
    get().askConfirm({
      title: 'Удалить все паузы?',
      message: `Будут удалены все паузы проекта (${count}).`,
      detail: 'Видео и музыкальные файлы не затрагиваются. Действие можно отменить сразу после удаления.',
      confirmLabel: 'Удалить все паузы',
      danger: true,
      onConfirm: async () => {
        const ok = await patch({ pauses: [] });
        if (!ok) return;
        set({ draft: null });
        log('warn', `Удалены все паузы (${count})`);
        toast('info', `Удалено пауз: ${count}`, {
          actionLabel: 'Отменить',
          onAction: () => {
            void patch({ pauses: backup });
          },
        });
      },
    });
  };

  const exportProject = async (): Promise<boolean> => {
    try {
      const r = await bridge.exportProject();
      if (!r.ok) {
        if (r.error) toast('error', `Экспорт не выполнен: ${r.error}`);
        return false;
      }
      set({ dirty: false });
      log('success', `Настройки экспортированы: ${r.path}`);
      toast('success', 'Настройки проекта сохранены в файл');
      return true;
    } catch (e) {
      reportError('exportProject', e);
      toast('error', `Экспорт не выполнен: ${errorMessage(e)}`);
      return false;
    }
  };

  const importProject = async (): Promise<void> => {
    try {
      const r = await bridge.importProject();
      if (!r.ok) {
        if (r.error) toast('error', `Импорт не выполнен: ${r.error}`);
        return;
      }
      if (r.project) set({ project: normalize(r.project) });
      set({ dirty: false, draft: null });
      log('success', 'Настройки проекта загружены из файла');
      toast('success', 'Настройки проекта загружены');
      for (const w of r.warnings ?? []) toast('warn', w);
    } catch (e) {
      reportError('importProject', e);
      toast('error', `Импорт не выполнен: ${errorMessage(e)}`);
    }
  };

  const createNewProject = async (): Promise<void> => {
    try {
      const project = await bridge.newProject();
      set({ project: normalize(project), dirty: false, draft: null });
      log('warn', 'Создан новый проект');
      toast('success', 'Создан новый проект');
    } catch (e) {
      reportError('newProject', e);
      toast('error', `Не удалось создать проект: ${errorMessage(e)}`);
    }
  };

  const newProject = (): void => {
    if (!get().dirty) {
      void createNewProject();
      return;
    }
    get().askConfirm({
      title: 'Закрыть проект?',
      message: 'Есть изменения, которые не экспортированы в файл.',
      detail: 'Проект сохранён автоматически и не потеряется, но внешний файл настроек не обновлён.',
      confirmLabel: 'Экспортировать и создать новый',
      extraLabel: 'Создать без экспорта',
      cancelLabel: 'Отмена',
      onConfirm: async () => {
        if (await exportProject()) await createNewProject();
      },
      onExtra: () => createNewProject(),
    });
  };

  const quit = (): void => {
    const s = get();
    const live = s.telemetry?.status === 'playing' || s.telemetry?.status === 'pauseActive' || s.telemetry?.status === 'resuming';
    if (!s.dirty && !live) {
      void bridge.quit();
      return;
    }
    s.askConfirm({
      title: 'Выйти из FLARE Player?',
      message: live ? 'Идёт показ видео — приложение будет закрыто.' : 'Есть изменения, которые не экспортированы в файл.',
      detail: 'Позиция воспроизведения и проект сохраняются автоматически.',
      confirmLabel: s.dirty ? 'Экспортировать и выйти' : 'Выйти',
      extraLabel: s.dirty ? 'Выйти без экспорта' : undefined,
      danger: true,
      onConfirm: async () => {
        if (s.dirty && !(await exportProject())) return;
        await bridge.quit();
      },
      onExtra: () => bridge.quit(),
    });
  };

  return {
    ready: false,
    bootError: null,
    project: createDefaultProject(),
    session: null,
    telemetry: null,
    player: { open: false, ready: false, fullscreen: false, displayId: null },
    displays: [],
    fileStatus: [],
    app: null,
    recovery: null,
    powerBlocked: false,
    dirty: false,
    tab: 'pauses',
    draft: null,
    toasts: [],
    confirm: null,
    journal: [],

    init: async () => {
      try {
        const boot = await bridge.getBootstrap('control');
        set({
          ready: true,
          project: normalize(boot.project),
          session: boot.session,
          player: boot.player,
          displays: boot.displays,
          fileStatus: boot.fileStatus,
          app: boot.app,
          recovery: boot.recovery,
        });
        if (boot.recovery.recoveredFromBackup) {
          toast('warn', boot.recovery.message ?? 'Проект восстановлен из резервной копии');
        }
        if (boot.recovery.uncleanShutdown) {
          toast('info', 'Приложение было закрыто нештатно — позиция воспроизведения восстановлена');
        }
      } catch (e) {
        reportError('bootstrap', e);
        set({ bootError: errorMessage(e) });
      }
    },

    subscribe: () => {
      const offs = [
        bridge.on(CH.evtProjectChanged, (p) => set({ project: normalize(p) })),
        bridge.on(CH.evtPlayerState, (s) => set({ player: s })),
        bridge.on(CH.evtTelemetry, (t) => set({ telemetry: t })),
        bridge.on(CH.evtDisplays, (d) => set({ displays: d })),
        bridge.on(CH.evtPower, (p) => set({ powerBlocked: p.blocked })),
        bridge.on(CH.evtFileStatus, (f) => set({ fileStatus: f })),
        bridge.on(CH.evtPlayerEvent, handlePlayerEvent),
      ];
      return () => {
        for (const off of offs) off();
      };
    },

    setTab: (tab) => set({ tab }),
    toast,
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
    askConfirm: (req) => set({ confirm: req }),
    closeConfirm: () => set({ confirm: null }),
    log,
    patch,
    setSetting: (key, value) => {
      void patch({ settings: { [key]: value } as Partial<ProjectSettings> });
    },

    pickVideo,
    removeVideo,
    addTracks,
    replaceTrack,
    removeTrack,

    openDraft: (pause) => set({ draft: pause, tab: 'pauses' }),
    closeDraft: () => set({ draft: null }),
    addPauseAtPosition,
    savePause,
    deletePause,
    deleteAllPauses,

    exportProject,
    importProject,
    newProject,
    quit,

    run,
    openPlayer: async () => {
      try {
        await bridge.openPlayer();
      } catch (e) {
        reportError('openPlayer', e);
        toast('error', `Не удалось открыть плеер: ${errorMessage(e)}`);
      }
    },
    closePlayer: async () => {
      try {
        await bridge.closePlayer();
      } catch (e) {
        reportError('closePlayer', e);
      }
    },
    toggleFullscreen: async () => {
      const { player } = get();
      if (!player.open) {
        toast('warn', 'Окно плеера закрыто — откройте плеер');
        return;
      }
      try {
        await bridge.setPlayerFullscreen(!player.fullscreen);
      } catch (e) {
        reportError('fullscreen', e);
      }
    },
    setPlayerDisplay: (id) => {
      set((s) => ({ project: { ...s.project, settings: { ...s.project.settings, playerDisplayId: id } } }));
      void bridge.setPlayerDisplay(id).catch((e: unknown) => reportError('setPlayerDisplay', e));
      void patch({ settings: { playerDisplayId: id } }, false);
    },
    refreshFiles: async () => {
      try {
        const files = await bridge.checkFiles();
        set({ fileStatus: files });
        const missing = files.filter((f) => !f.exists).length;
        toast(missing ? 'warn' : 'success', missing ? `Не найдено файлов: ${missing}` : 'Все файлы проекта на месте');
      } catch (e) {
        reportError('checkFiles', e);
        toast('error', `Не удалось проверить файлы: ${errorMessage(e)}`);
      }
    },
    moveControl: (id) => {
      set((s) => ({ project: { ...s.project, settings: { ...s.project.settings, controlDisplayId: id } } }));
      void bridge.moveControlToDisplay(id).catch((e: unknown) => reportError('moveControl', e));
      void patch({ settings: { controlDisplayId: id } }, false);
    },
  };
});
