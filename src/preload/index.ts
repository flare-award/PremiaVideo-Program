/**
 * Preload-скрипт: единственный мост между окнами и основным процессом.
 * Рендереры не имеют прямого доступа к Node.js и Electron.
 *
 * Окна создаются с `sandbox: true`. В песочнице preload-скрипту доступны
 * только встроенные модули (`electron`, `events`, `timers`, `url`): попытка
 * загрузить относительный модуль (`require('../shared/ipc')`) завершается
 * ошибкой «module not found», и preload не выполняется вовсе. Поэтому имена
 * каналов перечислены здесь явно, а `tests/unit/preload.test.ts` сверяет их
 * с `src/shared/ipc.ts` и проверяет, что других импортов у preload нет.
 */

import { contextBridge, ipcRenderer } from 'electron';
import type { FlareBridge } from '../shared/ipc';

const CH = {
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

const bridge: FlareBridge = {
  getBootstrap: (role) => ipcRenderer.invoke(CH.bootstrap, role),
  updateProject: (patch) => ipcRenderer.invoke(CH.projectUpdate, patch),
  exportProject: () => ipcRenderer.invoke(CH.projectExport),
  importProject: () => ipcRenderer.invoke(CH.projectImport),
  newProject: () => ipcRenderer.invoke(CH.projectNew),
  checkFiles: () => ipcRenderer.invoke(CH.projectCheckFiles),
  pickVideo: () => ipcRenderer.invoke(CH.filesPickVideo),
  pickMusic: () => ipcRenderer.invoke(CH.filesPickMusic),
  pickTrack: () => ipcRenderer.invoke(CH.filesPickTrack),
  openPlayer: () => ipcRenderer.invoke(CH.windowsOpenPlayer),
  closePlayer: () => ipcRenderer.invoke(CH.windowsClosePlayer),
  setPlayerFullscreen: (on) => ipcRenderer.invoke(CH.windowsSetFullscreen, on),
  setPlayerDisplay: (displayId) => ipcRenderer.invoke(CH.windowsSetPlayerDisplay, displayId),
  moveControlToDisplay: (displayId) => ipcRenderer.invoke(CH.windowsMoveControl, displayId),
  getDisplays: () => ipcRenderer.invoke(CH.windowsGetDisplays),
  quit: () => ipcRenderer.invoke(CH.appQuit),
  openLogs: () => ipcRenderer.invoke(CH.appOpenLogs),
  command: (cmd) => ipcRenderer.invoke(CH.playerCommand, cmd),
  sendTelemetry: (telemetry) => ipcRenderer.send(CH.playerTelemetry, telemetry),
  sendPreview: (frame) => ipcRenderer.send(CH.playerPreview, frame),
  sendEvent: (event) => ipcRenderer.send(CH.playerEvent, event),
  sendCommandResult: (id, result) => ipcRenderer.send(CH.playerCommandResult, id, result),
  notifyReady: () => ipcRenderer.send(CH.playerReady),
  log: (level, message, meta) => ipcRenderer.send(CH.log, level, message, meta),
  on: (channel, handler) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => {
      (handler as (p: unknown) => void)(payload);
    };
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  },
};

contextBridge.exposeInMainWorld('flare', bridge);
