/**
 * Контракт взаимодействия окон с основным процессом.
 * Одинаковые имена каналов и типы используются preload-скриптом, окнами
 * и тестовым стендом (tests/e2e), который подменяет основной процесс.
 */

import type {
  BootstrapData,
  CommandResult,
  DisplayInfo,
  FileStatus,
  PickResult,
  PlayerCommand,
  PlayerEvent,
  PlayerTelemetry,
  PlayerWindowState,
  PreviewFrame,
  Project,
  ProjectPatch,
} from './types';

export const CH = {
  // Запросы (invoke)
  bootstrap: 'flare:bootstrap',
  projectUpdate: 'flare:project:update',
  projectExport: 'flare:project:export',
  projectImport: 'flare:project:import',
  projectNew: 'flare:project:new',
  projectCheckFiles: 'flare:project:check-files',
  filesPickVideo: 'flare:files:pick-video',
  filesPickMusic: 'flare:files:pick-music',
  filesPickTrack: 'flare:files:pick-track',
  windowsOpenPlayer: 'flare:windows:open-player',
  windowsClosePlayer: 'flare:windows:close-player',
  windowsSetFullscreen: 'flare:windows:set-fullscreen',
  windowsSetPlayerDisplay: 'flare:windows:set-player-display',
  windowsMoveControl: 'flare:windows:move-control',
  windowsGetDisplays: 'flare:windows:displays',
  appQuit: 'flare:app:quit',
  appOpenLogs: 'flare:app:open-logs',
  playerCommand: 'flare:player:command',
  playerCommandResult: 'flare:player:command-result',
  // Сообщения от плеера (send)
  playerTelemetry: 'flare:player:telemetry',
  playerPreview: 'flare:player:preview',
  playerEvent: 'flare:player:event',
  playerReady: 'flare:player:ready',
  log: 'flare:log',
  // События основного процесса (on)
  evtProjectChanged: 'flare:evt:project-changed',
  evtPlayerState: 'flare:evt:player-state',
  evtTelemetry: 'flare:evt:telemetry',
  evtPreview: 'flare:evt:preview',
  evtPlayerEvent: 'flare:evt:player-event',
  evtCommand: 'flare:evt:command',
  evtDisplays: 'flare:evt:displays',
  evtPower: 'flare:evt:power',
  evtFileStatus: 'flare:evt:file-status',
} as const;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** События, которые основной процесс отправляет окнам. */
export interface EventMap {
  [CH.evtProjectChanged]: Project;
  [CH.evtPlayerState]: PlayerWindowState;
  [CH.evtTelemetry]: PlayerTelemetry;
  [CH.evtPreview]: PreviewFrame;
  [CH.evtPlayerEvent]: PlayerEvent;
  [CH.evtCommand]: { id: number; cmd: PlayerCommand };
  [CH.evtDisplays]: DisplayInfo[];
  [CH.evtPower]: { blocked: boolean };
  [CH.evtFileStatus]: FileStatus[];
}

export type EventChannel = keyof EventMap;

/** API, доступный окнам через contextBridge (window.flare). */
export interface FlareBridge {
  getBootstrap(role: 'control' | 'player'): Promise<BootstrapData>;

  // Проект
  updateProject(patch: ProjectPatch): Promise<Project>;
  exportProject(): Promise<{ ok: boolean; path?: string; error?: string }>;
  importProject(): Promise<{ ok: boolean; project?: Project; error?: string; warnings?: string[] }>;
  newProject(): Promise<Project>;
  checkFiles(): Promise<FileStatus[]>;
  pickVideo(): Promise<PickResult>;
  pickMusic(): Promise<PickResult[]>;
  pickTrack(): Promise<PickResult>;

  // Окна
  openPlayer(): Promise<void>;
  closePlayer(): Promise<void>;
  setPlayerFullscreen(on: boolean): Promise<void>;
  setPlayerDisplay(displayId: number): Promise<void>;
  moveControlToDisplay(displayId: number): Promise<void>;
  getDisplays(): Promise<DisplayInfo[]>;
  quit(): Promise<void>;
  openLogs(): Promise<void>;

  // Управление плеером
  command(cmd: PlayerCommand): Promise<CommandResult>;

  // Сообщения от окна плеера
  sendTelemetry(telemetry: PlayerTelemetry): void;
  sendPreview(frame: PreviewFrame): void;
  sendEvent(event: PlayerEvent): void;
  sendCommandResult(id: number, result: CommandResult): void;
  notifyReady(): void;

  log(level: LogLevel, message: string, meta?: unknown): void;
  on<K extends EventChannel>(channel: K, handler: (payload: EventMap[K]) => void): () => void;
}
