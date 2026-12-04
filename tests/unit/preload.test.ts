/**
 * Preload-скрипт исполняется в песочнице окна (sandbox: true). В песочнице
 * preload может загружать только встроенные модули Electron/Node, поэтому
 * относительный импорт (`require('../shared/ipc')`) завершается ошибкой
 * «module not found», и preload не выполняется вовсе — окно остаётся без
 * моста к основному процессу. Тесты проверяют, что:
 *   - preload не тянет ничего, кроме 'electron';
 *   - каждый метод моста обращается к каналу из src/shared/ipc.ts.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CH, type FlareBridge } from '../../src/shared/ipc';

interface Recorded {
  method: 'invoke' | 'send' | 'on' | 'removeListener';
  channel: string;
  args: unknown[];
}

const mocks = vi.hoisted(() => ({
  calls: [] as Recorded[],
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  exposed: undefined as unknown,
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn((key: string, value: unknown) => {
      if (key === 'flare') mocks.exposed = value;
    }),
  },
  ipcRenderer: {
    invoke: vi.fn((channel: string, ...args: unknown[]) => {
      mocks.calls.push({ method: 'invoke', channel, args });
      return Promise.resolve({});
    }),
    send: vi.fn((channel: string, ...args: unknown[]) => {
      mocks.calls.push({ method: 'send', channel, args });
    }),
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      mocks.calls.push({ method: 'on', channel, args: [] });
      const set = mocks.listeners.get(channel) ?? new Set<(...args: unknown[]) => void>();
      set.add(listener);
      mocks.listeners.set(channel, set);
    }),
    removeListener: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      mocks.calls.push({ method: 'removeListener', channel, args: [] });
      mocks.listeners.get(channel)?.delete(listener);
    }),
  },
}));

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '../../src/preload/index.ts'), 'utf8');

let bridge: FlareBridge;

beforeEach(async () => {
  vi.resetModules();
  mocks.calls.length = 0;
  mocks.listeners.clear();
  mocks.exposed = undefined;
  await import('../../src/preload/index');
  bridge = mocks.exposed as FlareBridge;
});

describe('Preload-скрипт', () => {
  it('загружает только electron — относительные модули в песочнице недоступны', () => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const imports = [...code.matchAll(/import\s+(type\s+)?[^;]+?from\s+['"]([^'"]+)['"]/g)].map((m) => ({
      typeOnly: Boolean(m[1]),
      from: m[2],
    }));
    expect(imports.length).toBeGreaterThan(0);
    for (const imp of imports) {
      expect(imp.typeOnly || imp.from === 'electron').toBe(true);
    }

    // То же самое для результата компиляции: в песочнице доступен только встроенный require.
    const js = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        removeComments: true,
      },
    }).outputText;
    const requires = [...js.matchAll(/require\((['"])([^'"]+)\1\)/g)].map((m) => m[2]);
    expect(requires).toEqual(['electron']);
  });

  it('открывает мост под именем flare', () => {
    expect(bridge).toBeTypeOf('object');
    expect(Object.keys(bridge).sort()).toEqual(
      [
        'checkFiles',
        'closePlayer',
        'command',
        'exportProject',
        'getBootstrap',
        'getDisplays',
        'importProject',
        'log',
        'moveControlToDisplay',
        'newProject',
        'notifyReady',
        'on',
        'openLogs',
        'openPlayer',
        'pickMusic',
        'pickTrack',
        'pickVideo',
        'quit',
        'sendCommandResult',
        'sendEvent',
        'sendPreview',
        'sendTelemetry',
        'setPlayerDisplay',
        'setPlayerFullscreen',
        'updateProject',
      ].sort(),
    );
  });

  it('каждый метод моста использует канал из shared/ipc', () => {
    const used = new Map<string, string>();
    for (const [name, fn] of Object.entries(bridge)) {
      if (name === 'on') continue;
      mocks.calls.length = 0;
      (fn as (...args: unknown[]) => unknown)();
      expect(mocks.calls, name).toHaveLength(1);
      used.set(mocks.calls[0].channel, name);
    }
    const expected = Object.entries(CH)
      .filter(([key]) => !key.startsWith('evt'))
      .map(([, channel]) => channel)
      .sort();
    expect([...used.keys()].sort()).toEqual(expected);
    expect(used.get(CH.bootstrap)).toBe('getBootstrap');
    expect(used.get(CH.playerCommand)).toBe('command');
    expect(used.get(CH.playerCommandResult)).toBe('sendCommandResult');
    expect(used.get(CH.log)).toBe('log');
  });

  it('передаёт аргументы в основной процесс без изменений', () => {
    bridge.getBootstrap('player');
    bridge.command({ type: 'seek', position: 12.5 });
    bridge.setPlayerFullscreen(true);
    bridge.sendCommandResult(7, { ok: true });
    bridge.log('warn', 'текст', { a: 1 });
    expect(mocks.calls).toEqual([
      { method: 'invoke', channel: CH.bootstrap, args: ['player'] },
      { method: 'invoke', channel: CH.playerCommand, args: [{ type: 'seek', position: 12.5 }] },
      { method: 'invoke', channel: CH.windowsSetFullscreen, args: [true] },
      { method: 'send', channel: CH.playerCommandResult, args: [7, { ok: true }] },
      { method: 'send', channel: CH.log, args: ['warn', 'текст', { a: 1 }] },
    ]);
  });

  it('подписка на событие возвращает функцию отписки', () => {
    const handler = vi.fn();
    const off = bridge.on(CH.evtCommand, handler);
    const listener = [...(mocks.listeners.get(CH.evtCommand) ?? [])][0];
    expect(listener).toBeTypeOf('function');

    listener({}, { id: 3, cmd: { type: 'toggle' } });
    expect(handler).toHaveBeenCalledWith({ id: 3, cmd: { type: 'toggle' } });

    off();
    expect(mocks.calls.at(-1)).toEqual({ method: 'removeListener', channel: CH.evtCommand, args: [] });
    expect(mocks.listeners.get(CH.evtCommand)?.size).toBe(0);
  });
});
