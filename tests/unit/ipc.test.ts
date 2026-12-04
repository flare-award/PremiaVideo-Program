import { beforeEach, describe, expect, it, vi } from 'vitest';

const { handle, on, openPath } = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn(), openPath: vi.fn() }));

vi.mock('electron', () => ({ ipcMain: { handle, on }, shell: { openPath } }));
vi.mock('../../src/main/dialogs', () => ({
  pickVideo: vi.fn(),
  pickMusic: vi.fn(),
  pickMusicSingle: vi.fn(),
  pickOpenJson: vi.fn(),
  pickSaveJson: vi.fn(),
}));
vi.mock('../../src/main/displays', () => ({
  listDisplays: () => [{ id: 1, label: 'Монитор 1', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true, internal: false }],
}));

import { IpcHub, type HubContext } from '../../src/main/ipc';
import { SessionTracker } from '../../src/main/core/session';
import { CH } from '../../src/shared/ipc';
import { createDefaultProject } from '../../src/shared/project';
import type { PlayerTelemetry } from '../../src/shared/types';

const controlWc = { id: 'control' };
const playerWc = { id: 'player' };
const fromControl = { sender: controlWc };
const fromPlayer = { sender: playerWc };
const fromAlien = { sender: { id: 'alien' } };

function makeContext() {
  const ctx = {
    store: { exportTo: vi.fn(), importFrom: vi.fn(), saveSession: vi.fn() },
    session: new SessionTracker(),
    router: { send: vi.fn(async () => ({ ok: true })), complete: vi.fn() },
    windows: {
      control: { webContents: controlWc },
      playerWebContents: playerWc,
      playerState: { open: true, ready: true, fullscreen: false, displayId: 1 },
      sendToControl: vi.fn(),
      openPlayer: vi.fn(),
      closePlayer: vi.fn(),
      setPlayerFullscreen: vi.fn(),
      setPlayerDisplay: vi.fn(),
      moveControl: vi.fn(),
      setPlayerReady: vi.fn(),
    },
    logger: { write: vi.fn(), directory: '/logs' },
    power: { blocked: false, setBlocked: vi.fn() },
    project: createDefaultProject(),
    getProject() {
      return this.project;
    },
    setProject(p: unknown) {
      this.project = p as typeof this.project;
    },
    resetSession: vi.fn(),
    getRecovery: () => ({ recoveredFromBackup: false, uncleanShutdown: false }),
    getWarnings: () => [],
    getAppInfo: () => ({ version: '1.0.0', electron: 'test', chrome: 'test', platform: 'win32', isPackaged: false, userData: '/data', dev: false }),
    quit: vi.fn(),
  };
  ctx.power.setBlocked.mockImplementation((v: boolean) => {
    ctx.power.blocked = v;
  });
  return ctx;
}

type Ctx = ReturnType<typeof makeContext>;
let ctx: Ctx;
let invoke: (channel: string) => (e: unknown, ...args: unknown[]) => unknown;
let send: (channel: string) => (e: unknown, ...args: unknown[]) => void;

function telemetry(patch: Partial<PlayerTelemetry> = {}): PlayerTelemetry {
  return {
    seq: 1,
    status: 'playing',
    position: 12.5,
    duration: 90,
    frameRate: 30,
    seeking: false,
    activePauseId: null,
    nextPauseId: null,
    holdFrameTime: null,
    lastResumeFrameTime: null,
    music: { state: 'off', trackId: null, trackName: null, level: 0, loopCount: 0, gain: 0, error: null, backend: null },
    videoError: null,
    standby: 'idle',
    blackout: false,
    markupMode: false,
    test: null,
    volume: 1,
    muted: false,
    droppedFrames: 0,
    sentAt: Date.now(),
    ...patch,
  };
}

beforeEach(() => {
  handle.mockClear();
  on.mockClear();
  ctx = makeContext();
  new IpcHub(ctx as unknown as HubContext).register();
  invoke = (channel) => handle.mock.calls.find(([ch]) => ch === channel)?.[1] as (e: unknown, ...args: unknown[]) => unknown;
  send = (channel) => on.mock.calls.find(([ch]) => ch === channel)?.[1] as (e: unknown, ...args: unknown[]) => void;
});

describe('IpcHub: роли окон', () => {
  it('изменять проект может только пульт', () => {
    const update = invoke(CH.projectUpdate);
    const project = update(fromControl, { name: 'Новый проект' }) as { name: string };
    expect(project.name).toBe('Новый проект');
    expect(ctx.project.name).toBe('Новый проект');
    expect(() => update(fromPlayer, { name: 'Взлом' })).toThrow(/только пульту/i);
    expect(() => update(fromAlien, { name: 'Взлом' })).toThrow(/только пульту/i);
    expect(ctx.project.name).toBe('Новый проект');
  });

  it('команды плееру принимаются только от пульта и проверяются на форму', async () => {
    const command = invoke(CH.playerCommand);
    expect(() => command(fromPlayer, { type: 'play' })).toThrow(/только пульту/i);
    expect(ctx.router.send).not.toHaveBeenCalled();

    await expect(command(fromControl, { type: 'play' })).resolves.toEqual({ ok: true });
    expect(ctx.router.send).toHaveBeenCalledWith({ type: 'play' });

    ctx.router.send.mockClear();
    expect(command(fromControl, null)).toEqual({ ok: false, error: 'Некорректная команда' });
    expect(command(fromControl, { time: 5 })).toEqual({ ok: false, error: 'Некорректная команда' });
    expect(ctx.router.send).not.toHaveBeenCalled();
  });

  it('управлять окнами плеера может только пульт', () => {
    const open = invoke(CH.windowsOpenPlayer);
    const close = invoke(CH.windowsClosePlayer);
    const display = invoke(CH.windowsSetPlayerDisplay);
    const quit = invoke(CH.appQuit);
    for (const fn of [open, close, display, quit]) {
      expect(() => fn(fromPlayer)).toThrow(/только пульту/i);
      expect(() => fn(fromAlien)).toThrow(/только пульту/i);
    }
    open(fromControl);
    expect(ctx.windows.openPlayer).toHaveBeenCalledWith(ctx.project.settings.playerDisplayId, ctx.project.settings.fullscreenOnOpen);
    close(fromControl);
    expect(ctx.windows.closePlayer).toHaveBeenCalledTimes(1);
    display(fromControl, '2');
    expect(ctx.windows.setPlayerDisplay).toHaveBeenCalledWith(2);
    quit(fromControl);
    expect(ctx.quit).toHaveBeenCalledTimes(1);
  });

  it('начальные данные выдаются только окнам приложения', () => {
    const bootstrap = invoke(CH.bootstrap);
    expect(() => bootstrap(fromAlien, 'control')).toThrow(/Неизвестное окно/);
    expect((bootstrap(fromControl, 'control') as { role: string }).role).toBe('control');
    expect((bootstrap(fromPlayer, 'player') as { role: string }).role).toBe('player');
  });
});

describe('IpcHub: сообщения от плеера', () => {
  it('телеметрия принимается только от плеера и только корректной формы', () => {
    const telemetryHandler = send(CH.playerTelemetry);
    const valid = telemetry();

    telemetryHandler(fromControl, valid);
    expect(ctx.windows.sendToControl).not.toHaveBeenCalled();
    expect(ctx.session.get().status).toBe('idle');

    for (const bad of [null, 'строка', 42, {}, { status: 'playing' }, { status: 'playing', position: 1, duration: 2 }, { status: 1, position: 1, duration: 2, music: { state: 'off' } }]) {
      telemetryHandler(fromPlayer, bad);
    }
    expect(ctx.windows.sendToControl).not.toHaveBeenCalled();
    expect(ctx.session.get().position).toBe(0);

    telemetryHandler(fromPlayer, valid);
    expect(ctx.session.get()).toMatchObject({ status: 'playing', position: 12.5 });
    expect(ctx.windows.sendToControl).toHaveBeenCalledWith(CH.evtTelemetry, valid);
    expect(ctx.power.setBlocked).toHaveBeenLastCalledWith(true);
    expect(ctx.store.saveSession).toHaveBeenCalled();

    // На паузе без музыки и теста блокировка спящего режима снимается.
    const paused = telemetry({ seq: 2, status: 'paused', position: 20 });
    telemetryHandler(fromPlayer, paused);
    expect(ctx.power.setBlocked).toHaveBeenLastCalledWith(false);
    expect(ctx.windows.sendToControl).toHaveBeenLastCalledWith(CH.evtTelemetry, paused);
  });

  it('превью, события и результаты команд принимаются только от плеера', () => {
    const preview = { seq: 1, mime: 'image/jpeg', data: 'AAAA', width: 480, height: 270, position: 1, black: false };
    send(CH.playerPreview)(fromControl, preview);
    send(CH.playerPreview)(fromPlayer, { ...preview, data: 42 as unknown as string });
    expect(ctx.windows.sendToControl).not.toHaveBeenCalled();
    send(CH.playerPreview)(fromPlayer, preview);
    expect(ctx.windows.sendToControl).toHaveBeenCalledWith(CH.evtPreview, preview);

    send(CH.playerEvent)(fromControl, { type: 'ready' });
    send(CH.playerEvent)(fromPlayer, { type: 42 });
    expect(ctx.windows.sendToControl).toHaveBeenCalledTimes(1);
    send(CH.playerEvent)(fromPlayer, { type: 'ready' });
    expect(ctx.windows.sendToControl).toHaveBeenLastCalledWith(CH.evtPlayerEvent, { type: 'ready' });

    send(CH.playerReady)(fromControl);
    expect(ctx.windows.setPlayerReady).not.toHaveBeenCalled();
    send(CH.playerReady)(fromPlayer);
    expect(ctx.windows.setPlayerReady).toHaveBeenCalledTimes(1);

    send(CH.playerCommandResult)(fromControl, 7, { ok: true });
    expect(ctx.router.complete).not.toHaveBeenCalled();
    send(CH.playerCommandResult)(fromPlayer, 7, { ok: true });
    expect(ctx.router.complete).toHaveBeenCalledWith(7, { ok: true });
    send(CH.playerCommandResult)(fromPlayer, 8, null);
    expect(ctx.router.complete).toHaveBeenLastCalledWith(8, { ok: false, error: 'Пустой ответ' });
  });

  it('журнал отмечает, из какого окна пришла запись', () => {
    const log = send(CH.log);
    log(fromPlayer, 'error', 'сбой', { a: 1 });
    expect(ctx.logger.write).toHaveBeenLastCalledWith('error', 'renderer:player', 'сбой', { a: 1 });
    log(fromControl, 'unknown-level', 'сообщение', undefined);
    expect(ctx.logger.write).toHaveBeenLastCalledWith('info', 'renderer:control', 'сообщение', undefined);
    log(fromAlien, 'warn', 5, undefined);
    expect(ctx.logger.write).toHaveBeenLastCalledWith('warn', 'renderer:unknown', '5', undefined);
  });
});
