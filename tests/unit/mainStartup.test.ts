/**
 * Запуск основного процесса на поддельном Electron.
 *
 * Эти сценарии не могли быть проверены E2E-стендом: он подменяет основной
 * процесс (FakeMain в браузере), поэтому точка входа, WindowManager, протокол
 * и IPC оставались непроверенными. Здесь используется заглушка Electron, которая
 * ведёт себя как настоящий модуль в важных местах:
 *   - screen бросает исключение до события ready (как в Electron);
 *   - ready-to-show приходит от webContents и пересылается окну;
 *   - окно создаётся скрытым, если show: false.
 */

import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CH } from '../../src/shared/ipc';

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FakeDisplay {
  id: number;
  label: string;
  bounds: Rect;
  workArea: Rect;
  scaleFactor: number;
  internal: boolean;
}

class FakeWebContents extends EventEmitter {
  static nextId = 1;
  readonly id = FakeWebContents.nextId++;
  readonly sent: { channel: string; payload: unknown }[] = [];
  destroyed = false;
  reloads = 0;
  windowOpenHandler: unknown = null;

  constructor(readonly owner: FakeWindow) {
    super();
    // Electron пересылает ready-to-show от webContents окну (lib/browser/api/web-contents.ts).
    this.on('ready-to-show', () => {
      queueMicrotask(() => {
        if (!this.owner.destroyed) this.owner.emit('ready-to-show');
      });
    });
  }

  setWindowOpenHandler(fn: unknown): void {
    this.windowOpenHandler = fn;
  }

  send(channel: string, payload?: unknown): void {
    this.sent.push({ channel, payload });
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  reload(): void {
    this.reloads++;
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents = new FakeWebContents(this);
  readonly options: Record<string, unknown>;
  visible: boolean;
  destroyed = false;
  maximized = false;
  minimized = false;
  fullscreen = false;
  alwaysOnTop: boolean | null = null;
  bounds: Rect | null = null;
  readonly loadedUrls: string[] = [];
  loadError: Error | null = null;
  readonly show = vi.fn(() => {
    this.visible = true;
  });
  readonly focus = vi.fn();
  readonly close = vi.fn(() => this.destroy());

  constructor(options: Record<string, unknown>) {
    super();
    this.options = options;
    this.visible = options.show === true;
    state.windows.push(this);
  }

  setMenu(): void {}
  isVisible(): boolean {
    return this.visible && !this.destroyed;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  isMaximized(): boolean {
    return this.maximized;
  }
  isFullScreen(): boolean {
    return this.fullscreen;
  }
  restore(): void {
    this.minimized = false;
  }
  minimize(): void {
    this.minimized = true;
  }
  maximize(): void {
    this.maximized = true;
  }
  unmaximize(): void {
    this.maximized = false;
  }
  setBounds(b: Rect): void {
    this.bounds = { ...b };
  }
  setFullScreen(on: boolean): void {
    this.fullscreen = on;
    this.emit(on ? 'enter-full-screen' : 'leave-full-screen');
  }
  setAlwaysOnTop(on: boolean): void {
    this.alwaysOnTop = on;
  }
  loadURL(url: string): Promise<void> {
    this.loadedUrls.push(url);
    if (this.loadError) return Promise.reject(this.loadError);
    return Promise.resolve();
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.visible = false;
    this.webContents.destroyed = true;
    this.emit('closed');
  }
}

function makeDisplay(id: number, x = 0): FakeDisplay {
  return {
    id,
    label: `Монитор ${id}`,
    bounds: { x, y: 0, width: 1920, height: 1080 },
    workArea: { x, y: 40, width: 1920, height: 1040 },
    scaleFactor: 1,
    internal: false,
  };
}

function createFakeElectron(userData: string) {
  state = {
    isReady: false,
    windows: [],
    displays: [makeDisplay(1)],
    screenListeners: [] as string[],
    privileged: [] as { scheme: string; privileges: Record<string, unknown> }[],
    protocolHandlers: new Map<string, (request: Request) => Promise<Response> | Response>(),
    ipcHandlers: new Map<string, (...args: unknown[]) => unknown>(),
    ipcListeners: new Map<string, (...args: unknown[]) => void>(),
    errorBoxes: [] as { title: string; content: string }[],
    exitCodes: [] as number[],
    quitCalls: 0,
    readyResolvers: [] as (() => void)[],
    protocolHandleThrows: false,
  };

  const app = new EventEmitter() as EventEmitter & Record<string, unknown>;
  Object.assign(app, {
    isPackaged: true,
    getPath: (name: string) => (name === 'userData' ? userData : path.join(userData, name)),
    getVersion: () => '9.9.9',
    disableHardwareAcceleration: vi.fn(),
    commandLine: { appendSwitch: vi.fn() },
    requestSingleInstanceLock: vi.fn(() => true),
    quit: vi.fn(() => {
      state.quitCalls++;
    }),
    exit: vi.fn((code: number) => {
      state.exitCodes.push(code);
    }),
    whenReady: () =>
      new Promise<void>((resolve) => {
        state.readyResolvers.push(resolve);
      }),
  });

  // Настоящий screen — прокси, который создаётся при первом обращении и бросает
  // исключение до события ready (shell/browser/api/electron_api_screen.cc).
  const screenImpl: Record<string, unknown> = {
    getAllDisplays: () => state.displays,
    getPrimaryDisplay: () => state.displays[0],
    on: (event: string) => {
      state.screenListeners.push(event);
      return screen;
    },
    removeListener: () => screen,
  };
  const screen = new Proxy(
    {},
    {
      get(_target, prop) {
        if (!state.isReady) throw new Error("The 'screen' module can't be used before the app 'ready' event");
        return screenImpl[prop as string];
      },
    },
  );

  const dialog = {
    showErrorBox: vi.fn((title: string, content: string) => {
      state.errorBoxes.push({ title, content });
    }),
    showMessageBox: vi.fn(async () => ({ response: 0 })),
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true, filePath: undefined })),
  };

  const protocol = {
    registerSchemesAsPrivileged: vi.fn((schemes: { scheme: string; privileges: Record<string, unknown> }[]) => {
      state.privileged.push(...schemes);
    }),
    handle: vi.fn((scheme: string, handler: (request: Request) => Promise<Response> | Response) => {
      if (state.protocolHandleThrows) throw new Error('Не удалось зарегистрировать протокол');
      state.protocolHandlers.set(scheme, handler);
    }),
  };

  const session = {
    defaultSession: {
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() },
    },
  };

  const ipcMain = {
    handle: vi.fn((channel: string, fn: (...args: unknown[]) => unknown) => {
      state.ipcHandlers.set(channel, fn);
    }),
    on: vi.fn((channel: string, fn: (...args: unknown[]) => void) => {
      state.ipcListeners.set(channel, fn);
    }),
  };

  return {
    api: {
      app,
      BrowserWindow: FakeWindow,
      screen,
      dialog,
      nativeTheme: { themeSource: 'system' },
      protocol,
      session,
      ipcMain,
      shell: { openPath: vi.fn() },
      powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn() },
    },
    /** Имитирует событие ready приложения. */
    ready(): void {
      state.isReady = true;
      for (const resolve of state.readyResolvers.splice(0)) resolve();
    },
  };
}

type FakeElectron = ReturnType<typeof createFakeElectron>;

let state: {
  isReady: boolean;
  windows: FakeWindow[];
  displays: FakeDisplay[];
  screenListeners: string[];
  privileged: { scheme: string; privileges: Record<string, unknown> }[];
  protocolHandlers: Map<string, (request: Request) => Promise<Response> | Response>;
  ipcHandlers: Map<string, (...args: unknown[]) => unknown>;
  ipcListeners: Map<string, (...args: unknown[]) => void>;
  errorBoxes: { title: string; content: string }[];
  exitCodes: number[];
  quitCalls: number;
  readyResolvers: (() => void)[];
  protocolHandleThrows: boolean;
};
let dir: string;
let fake: FakeElectron;

// Каждый тест заново загружает точку входа, которая подписывается на события процесса.
process.setMaxListeners(50);

// Фабрика заглушки выполняется один раз на файл, поэтому возвращаем прокси,
// который каждый раз отдаёт API текущей заглушки из globalThis.
vi.mock('electron', () => {
  const current = (): FakeElectron['api'] =>
    (globalThis as { __FLARE_FAKE_ELECTRON__?: FakeElectron }).__FLARE_FAKE_ELECTRON__!.api;
  return new Proxy(
    {},
    {
      get: (_target, prop) => current()[prop as keyof FakeElectron['api']],
      has: () => true,
    },
  );
});

beforeEach(() => {
  vi.resetModules();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flare-main-'));
  fake = createFakeElectron(dir);
  (globalThis as { __FLARE_FAKE_ELECTRON__?: FakeElectron }).__FLARE_FAKE_ELECTRON__ = fake;
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
  delete (globalThis as { __FLARE_FAKE_ELECTRON__?: FakeElectron }).__FLARE_FAKE_ELECTRON__;
});

async function startApp(): Promise<FakeWindow> {
  // До ready обращение к screen бросает исключение — импорт не должен его вызвать.
  await import('../../src/main/index');
  expect(state.windows).toHaveLength(0);
  fake.ready();
  await vi.waitFor(() => expect(state.windows.length).toBe(1));
  return state.windows[0];
}

describe('Запуск основного процесса', () => {
  it('не обращается к screen до ready и сразу показывает окно пульта', async () => {
    const win = await startApp();

    expect(win.visible).toBe(true);
    expect(win.options.title).toBe('FLARE Player — Пульт управления');
    expect(win.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    });
    expect(win.loadedUrls).toEqual(['flare-app://bundle/control/index.html']);
    expect(state.screenListeners).toEqual(['display-added', 'display-removed', 'display-metrics-changed']);
  });

  it('регистрирует привилегии протокола до ready, а обработчик — после', async () => {
    await import('../../src/main/index');
    expect(state.privileged).toEqual([
      { scheme: 'flare-app', privileges: expect.objectContaining({ standard: true, secure: true }) },
    ]);
    expect(state.protocolHandlers.size).toBe(0);
    fake.ready();
    await vi.waitFor(() => expect(state.protocolHandlers.has('flare-app')).toBe(true));
  });

  it('отдаёт пульту стартовые данные через IPC', async () => {
    const win = await startApp();
    const bootstrap = state.ipcHandlers.get(CH.bootstrap);
    expect(bootstrap).toBeDefined();

    const data = bootstrap({ sender: win.webContents }, 'control') as {
      role: string;
      app: { version: string; isPackaged: boolean };
      displays: unknown[];
      player: { open: boolean };
    };
    expect(data.role).toBe('control');
    expect(data.app).toMatchObject({ version: '9.9.9', isPackaged: true });
    expect(data.displays).toHaveLength(1);
    expect(data.player.open).toBe(false);

    // Чужое окно не получает доступ к операциям пульта.
    expect(() => bootstrap?.({ sender: {} }, 'control')).toThrow();
  });

  it('при сбое загрузки показывает в окне понятную страницу ошибки', async () => {
    const win = await startApp();
    win.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'flare-app://bundle/control/index.html', true, 1, 1);
    await vi.waitFor(() => expect(win.loadedUrls.length).toBe(2));

    const page = decodeURIComponent(win.loadedUrls[1]);
    expect(page.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    expect(page).toContain('Не удалось загрузить интерфейс пульта управления');
    expect(page).toContain('ERR_FILE_NOT_FOUND');
    expect(page).toContain(path.join(dir, 'logs', 'flare-player.log'));
  });

  it('повторный запуск фокусирует уже открытый пульт', async () => {
    const win = await startApp();
    fake.api.app.emit('second-instance');
    expect(win.focus).toHaveBeenCalledTimes(1);
    expect(state.windows).toHaveLength(1);

    // Если пульт закрыт, повторный запуск открывает его заново.
    win.destroy();
    fake.api.app.emit('second-instance');
    await vi.waitFor(() => expect(state.windows.length).toBe(2));
  });

  it('сбой до появления окна показывается пользователю и завершает приложение', async () => {
    await import('../../src/main/index');
    state.protocolHandleThrows = true;
    fake.ready();
    await vi.waitFor(() => expect(state.exitCodes.length).toBe(1));

    expect(state.exitCodes).toEqual([1]);
    expect(state.errorBoxes).toHaveLength(1);
    expect(state.errorBoxes[0].content).toContain('Не удалось запустить приложение');
    expect(state.errorBoxes[0].content).toContain(path.join(dir, 'logs', 'flare-player.log'));
    expect(state.windows).toHaveLength(0);
  });
});

describe('Окно плеера', () => {
  function openPlayer(control: FakeWindow): FakeWindow {
    const open = state.ipcHandlers.get(CH.windowsOpenPlayer);
    expect(open).toBeDefined();
    open?.({ sender: control.webContents });
    expect(state.windows).toHaveLength(2);
    return state.windows[1];
  }

  it('скрыто до готовности интерфейса и показывается по ready-to-show', async () => {
    const control = await startApp();
    const player = openPlayer(control);
    expect(player.options).toMatchObject({ show: false, frame: false, skipTaskbar: true });
    expect(player.visible).toBe(false);
    expect(player.loadedUrls).toEqual(['flare-app://bundle/player/index.html']);

    player.webContents.emit('ready-to-show');
    await vi.waitFor(() => expect(player.visible).toBe(true));
    expect(player.show).toHaveBeenCalledTimes(1);
  });

  it('показывается по таймеру, если интерфейс не отрисовался', async () => {
    const control = await startApp();
    vi.useFakeTimers();
    const player = openPlayer(control);
    expect(player.visible).toBe(false);

    vi.advanceTimersByTime(6000);
    expect(player.visible).toBe(true);
  });

  it('при сбое загрузки показывается со страницей ошибки', async () => {
    const control = await startApp();
    const player = openPlayer(control);
    player.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'flare-app://bundle/player/index.html', true, 1, 1);

    await vi.waitFor(() => expect(player.visible).toBe(true));
    expect(decodeURIComponent(player.loadedUrls[1])).toContain('Не удалось загрузить интерфейс плеера');
  });

  it('закрытие плеера не завершает приложение', async () => {
    const control = await startApp();
    const player = openPlayer(control);
    player.close();
    expect(state.quitCalls).toBe(0);
    expect(control.isDestroyed()).toBe(false);

    // Состояние окна плеера рассылается пульту.
    const stateEvent = control.webContents.sent.filter((m) => m.channel === CH.evtPlayerState).at(-1);
    expect(stateEvent?.payload).toMatchObject({ open: false, ready: false });
  });
});
