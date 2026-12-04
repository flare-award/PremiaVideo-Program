/**
 * Preload-скрипт: единственный мост между окнами и основным процессом.
 * Рендереры не имеют прямого доступа к Node.js и Electron.
 */

import { contextBridge, ipcRenderer } from 'electron';
import { CH, type FlareBridge } from '../shared/ipc';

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
