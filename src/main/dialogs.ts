/**
 * Стандартные диалоги Windows для выбора файлов и сохранения проекта.
 *
 * Для автоматических тестов предусмотрен сценарий диалогов: если задана
 * переменная окружения FLARE_E2E_DIALOGS (путь к JSON-файлу), ответы
 * диалогов берутся из этого файла, а не показываются пользователю.
 */

import { dialog, type BrowserWindow } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { PickResult } from '../shared/types';

interface DialogScript {
  video?: string[];
  music?: string[];
  track?: string[];
  open?: string[];
  save?: string[];
}

function loadScript(): DialogScript | null {
  const file = process.env.FLARE_E2E_DIALOGS;
  if (!file) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as DialogScript;
  } catch {
    return null;
  }
}

function takeScripted(kind: keyof DialogScript, all: boolean): string[] | null {
  const script = loadScript();
  if (!script) return null;
  const list = script[kind];
  if (!Array.isArray(list) || list.length === 0) return null;
  const taken = all ? [...list] : [list[0]];
  script[kind] = all ? [] : list.slice(1);
  const file = process.env.FLARE_E2E_DIALOGS;
  try {
    if (file) fs.writeFileSync(file, JSON.stringify(script, null, 2), 'utf8');
  } catch {
    // ignore
  }
  return taken;
}

const toPick = (filePath: string): PickResult => ({ canceled: false, path: filePath, name: path.basename(filePath) });

type OpenOptions = Parameters<typeof dialog.showOpenDialog>[0];

async function openDialog(win: BrowserWindow | null, options: OpenOptions) {
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
}

async function saveDialog(win: BrowserWindow | null, options: Parameters<typeof dialog.showSaveDialog>[0]) {
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
}

export async function pickVideo(win: BrowserWindow | null): Promise<PickResult> {
  const scripted = takeScripted('video', false);
  if (scripted) return toPick(scripted[0]);
  const r = await openDialog(win, {
    title: 'Выберите видеофайл',
    properties: ['openFile'],
    filters: [
      {
        name: 'Видео',
        extensions: ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'ts', 'mts', 'm2ts', 'wmv', 'flv', 'mpeg', 'mpg', 'ogv'],
      },
      { name: 'Все файлы', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return { canceled: true };
  return toPick(r.filePaths[0]);
}

export async function pickMusic(win: BrowserWindow | null): Promise<PickResult[]> {
  const scripted = takeScripted('music', true);
  if (scripted) return scripted.map(toPick);
  const r = await openDialog(win, {
    title: 'Выберите музыкальные треки',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Аудио', extensions: ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'weba', 'wma', 'aiff', 'aif'] },
      { name: 'Все файлы', extensions: ['*'] },
    ],
  });
  if (r.canceled) return [];
  return r.filePaths.map(toPick);
}

/** Выбор одного музыкального файла (замена файла трека). */
export async function pickMusicSingle(win: BrowserWindow | null): Promise<PickResult> {
  const scripted = takeScripted('track', false);
  if (scripted) return toPick(scripted[0]);
  const r = await openDialog(win, {
    title: 'Выберите новый файл трека',
    properties: ['openFile'],
    filters: [
      { name: 'Аудио', extensions: ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'weba', 'wma', 'aiff', 'aif'] },
      { name: 'Все файлы', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return { canceled: true };
  return toPick(r.filePaths[0]);
}

export async function pickOpenJson(win: BrowserWindow | null): Promise<string | null> {
  const scripted = takeScripted('open', false);
  if (scripted) return scripted[0];
  const r = await openDialog(win, {
    title: 'Загрузить настройки проекта',
    properties: ['openFile'],
    filters: [
      { name: 'JSON', extensions: ['json'] },
      { name: 'Все файлы', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return r.filePaths[0];
}

export async function pickSaveJson(win: BrowserWindow | null, defaultName: string): Promise<string | null> {
  const scripted = takeScripted('save', false);
  if (scripted) return scripted[0];
  const r = await saveDialog(win, {
    title: 'Сохранить настройки проекта',
    defaultPath: defaultName,
    filters: [
      { name: 'JSON', extensions: ['json'] },
      { name: 'Все файлы', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePath) return null;
  return r.filePath;
}
