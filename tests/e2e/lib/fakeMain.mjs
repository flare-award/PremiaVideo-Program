/**
 * Замена основного процесса для тестового стенда на Chromium.
 *
 * Реализует тот же контракт window.flare, что и настоящее приложение,
 * и использует те же модули ядра (хранилище проекта, сеанс, маршрутизатор
 * команд, проверка файлов). Окна заменяют вкладки браузера.
 */

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const OUT = path.resolve(process.cwd(), 'out');
const { ProjectStore } = require(path.join(OUT, 'main/core/projectStore.js'));
const { SessionTracker } = require(path.join(OUT, 'main/core/session.js'));
const { CommandRouter } = require(path.join(OUT, 'main/core/commandRouter.js'));
const { checkFiles, isAllowedMediaPath } = require(path.join(OUT, 'main/core/mediaFiles.js'));
const { createDefaultProject, sanitizeProject, cloneProject } = require(path.join(OUT, 'shared/project.js'));
const { CH } = require(path.join(OUT, 'shared/ipc.js'));

const DEFAULT_DISPLAYS = [
  { id: 1, label: 'Монитор 1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true, internal: false },
  { id: 2, label: 'Монитор 2', bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: false, internal: false },
];

/** Скрипт, который выполняется в окне до загрузки приложения. */
export const BRIDGE_SCRIPT = `
(() => {
  const listeners = {};
  window.__flareEmit = (channel, payload) => {
    const set = listeners[channel];
    if (set) for (const fn of [...set]) { try { fn(payload); } catch (e) { console.error(e); } }
  };
  const call = (name) => (...args) => window['__flare_' + name](...args);
  window.flare = {
    getBootstrap: call('getBootstrap'),
    updateProject: call('updateProject'),
    exportProject: call('exportProject'),
    importProject: call('importProject'),
    newProject: call('newProject'),
    checkFiles: call('checkFiles'),
    pickVideo: call('pickVideo'),
    pickMusic: call('pickMusic'),
    pickTrack: call('pickTrack'),
    openPlayer: call('openPlayer'),
    closePlayer: call('closePlayer'),
    setPlayerFullscreen: call('setPlayerFullscreen'),
    setPlayerDisplay: call('setPlayerDisplay'),
    moveControlToDisplay: call('moveControlToDisplay'),
    getDisplays: call('getDisplays'),
    quit: call('quit'),
    openLogs: call('openLogs'),
    command: call('command'),
    sendTelemetry: call('sendTelemetry'),
    sendPreview: call('sendPreview'),
    sendEvent: call('sendEvent'),
    sendCommandResult: call('sendCommandResult'),
    notifyReady: call('notifyReady'),
    log: call('log'),
    on: (channel, handler) => {
      (listeners[channel] ??= new Set()).add(handler);
      return () => { listeners[channel]?.delete(handler); };
    },
  };
  window.__FLARE_MEDIA_URL__ = (p) => '/__media__?p=' + encodeURIComponent(p);
})();
`;

export class FakeMain {
  constructor({ userDataDir, dialogScript = {}, displays = DEFAULT_DISPLAYS }) {
    this.userDataDir = userDataDir;
    this.store = new ProjectStore(userDataDir, 30);
    const loaded = this.store.load();
    this.project = loaded.project;
    this.recovery = loaded.recovery;
    this.warnings = loaded.warnings;
    this.session = new SessionTracker();
    this.session.restore(this.store.loadSession());
    this.playerState = { open: false, ready: false, fullscreen: false, displayId: 1 };
    this.displays = displays;
    this.pages = { control: null, player: null };
    this.telemetry = null;
    this.events = [];
    this.previewFrames = 0;
    this.lastPreview = null;
    this.logs = [];
    this.dialogScript = { video: [], music: [], track: [], open: [], save: [], ...dialogScript };
    this.quitRequested = false;
    this.openPlayerHandler = null;
    this.closePlayerHandler = null;
    this.lastSessionSave = 0;
    this.powerBlocked = false;
    this.router = new CommandRouter((id, cmd) => this.emit('player', CH.evtCommand, { id, cmd }), 20000);
  }

  emit(role, channel, payload) {
    const page = this.pages[role];
    if (!page || page.isClosed?.()) return false;
    page.evaluate((ch, p) => window.__flareEmit(ch, p), channel, payload).catch(() => undefined);
    return true;
  }

  broadcast(channel, payload) {
    this.emit('control', channel, payload);
    this.emit('player', channel, payload);
  }

  /** Регистрирует страницу как окно и подключает мост. */
  async attach(role, page) {
    for (const [name, fn] of Object.entries(this.bridge)) {
      if (name === 'on') continue;
      await page.exposeFunction(`__flare_${name}`, (...args) => fn(role, ...args));
    }
    this.pages[role] = page;
    page.on('close', () => {
      if (this.pages[role] !== page) return;
      this.pages[role] = null;
      if (role === 'player') this.onPlayerClosed();
    });
  }

  onPlayerClosed() {
    this.router.cancelAll('Окно плеера закрыто');
    this.playerState = { ...this.playerState, open: false, ready: false, fullscreen: false };
    this.powerBlocked = false;
    this.store.saveSession(this.session.get(), false);
    this.broadcast(CH.evtPlayerState, { ...this.playerState });
    this.broadcast(CH.evtPower, { blocked: false });
  }

  takeDialog(kind, all) {
    const list = this.dialogScript[kind];
    if (!Array.isArray(list) || list.length === 0) return null;
    const taken = all ? [...list] : [list[0]];
    this.dialogScript[kind] = all ? [] : list.slice(1);
    return taken;
  }

  setProject(project) {
    this.project = project;
    this.store.scheduleSave(project);
    this.broadcast(CH.evtProjectChanged, project);
    this.broadcast(CH.evtFileStatus, checkFiles(project));
  }

  /** Открытие плеера основным процессом при запуске приложения. */
  openPlayerAtStartup() {
    this.playerState.open = true;
    this.playerState.fullscreen = Boolean(this.project.settings.fullscreenOnOpen);
    this.openPlayerHandler?.();
  }

  /** Прямая установка проекта (до открытия окон). */
  setProjectNow(project) {
    this.project = sanitizeProject(project).project;
    this.store.save(this.project);
  }

  get bridge() {
    const toPick = (p) => ({ canceled: false, path: p, name: path.basename(p) });
    return {
      getBootstrap: (role) => ({
        role,
        project: this.project,
        session: this.session.get(),
        player: { ...this.playerState },
        displays: this.displays,
        fileStatus: checkFiles(this.project),
        app: { version: 'test', electron: 'test', chrome: 'test', platform: process.platform, isPackaged: false, userData: this.userDataDir, dev: false },
        recovery: this.recovery,
      }),
      updateProject: (role, patch) => {
        if (role !== 'control') throw new Error('Только пульт');
        const cur = cloneProject(this.project);
        if (patch && typeof patch === 'object') {
          if (patch.name !== undefined) cur.name = String(patch.name);
          if (patch.video !== undefined) cur.video = patch.video;
          if (patch.tracks !== undefined) cur.tracks = patch.tracks;
          if (patch.pauses !== undefined) cur.pauses = patch.pauses;
          if (patch.settings !== undefined) cur.settings = { ...cur.settings, ...patch.settings };
        }
        cur.updatedAt = new Date().toISOString();
        const { project } = sanitizeProject(cur);
        this.setProject(project);
        return project;
      },
      exportProject: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        const file = this.takeDialog('save', false)?.[0] ?? path.join(this.userDataDir, 'export.json');
        this.store.exportTo(file, this.project);
        return { ok: true, path: file };
      },
      importProject: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        const file = this.takeDialog('open', false)?.[0];
        if (!file) return { ok: false };
        const { project, warnings } = this.store.importFrom(file);
        this.session.restore({ position: 0, status: 'paused', activePauseId: null, updatedAt: Date.now() });
        this.setProject(project);
        return { ok: true, project, warnings };
      },
      newProject: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        const next = createDefaultProject();
        next.settings = { ...this.project.settings };
        this.session.restore({ position: 0, status: 'paused', activePauseId: null, updatedAt: Date.now() });
        this.setProject(next);
        return next;
      },
      checkFiles: () => checkFiles(this.project),
      pickVideo: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        const f = this.takeDialog('video', false)?.[0];
        return f ? toPick(f) : { canceled: true };
      },
      pickMusic: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        const files = this.takeDialog('music', true);
        return files ? files.map(toPick) : [];
      },
      pickTrack: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        const f = this.takeDialog('track', false)?.[0];
        return f ? toPick(f) : { canceled: true };
      },
      openPlayer: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        this.playerState.open = true;
        this.playerState.fullscreen = Boolean(this.project.settings.fullscreenOnOpen);
        this.openPlayerHandler?.();
      },
      closePlayer: (role) => {
        if (role !== 'control') throw new Error('Только пульт');
        this.closePlayerHandler?.();
      },
      setPlayerFullscreen: (_role, on) => {
        this.playerState.fullscreen = Boolean(on);
        this.broadcast(CH.evtPlayerState, { ...this.playerState });
      },
      setPlayerDisplay: (_role, id) => {
        this.playerState.displayId = Number(id);
        this.broadcast(CH.evtPlayerState, { ...this.playerState });
      },
      moveControlToDisplay: () => undefined,
      getDisplays: () => this.displays,
      quit: () => {
        this.quitRequested = true;
      },
      openLogs: () => undefined,
      command: (role, cmd) => {
        if (role !== 'control') throw new Error('Только пульт');
        return this.router.send(cmd);
      },
      sendTelemetry: (role, t) => {
        if (role !== 'player') return;
        this.session.update(t);
        this.telemetry = t;
        const now = Date.now();
        if (now - this.lastSessionSave > 1000) {
          this.lastSessionSave = now;
          this.store.saveSession(this.session.get(), false);
        }
        this.emit('control', CH.evtTelemetry, t);
      },
      sendPreview: (role, frame) => {
        if (role !== 'player') return;
        this.previewFrames += 1;
        this.lastPreview = frame;
        this.emit('control', CH.evtPreview, frame);
      },
      sendEvent: (role, event) => {
        if (role !== 'player') return;
        this.events.push(event);
        this.emit('control', CH.evtPlayerEvent, event);
      },
      sendCommandResult: (role, id, result) => {
        if (role !== 'player') return;
        this.router.complete(id, result);
      },
      notifyReady: (role) => {
        if (role !== 'player') return;
        this.playerState.ready = true;
        this.broadcast(CH.evtPlayerState, { ...this.playerState });
      },
      log: (_role, level, message, meta) => {
        this.logs.push({ level, message, meta });
        if (level === 'error') console.error(`[renderer] ${message}`);
      },
      on: () => () => undefined,
    };
  }
}
