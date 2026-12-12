/**
 * Модель проекта: значения по умолчанию, создание и безопасная нормализация
 * (используется при загрузке файла проекта и импорте JSON).
 */

import { MAX_FADE } from './pauseMath';
import type { MusicTrack, PauseItem, Project, ProjectSettings, VideoFile } from './types';

export const PROJECT_VERSION = 1 as const;
export const PROJECT_FILE_NAME = 'project.json';

export function createId(prefix = 'id'): string {
  try {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return `${prefix}_${c.randomUUID()}`;
    if (c && typeof c.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      c.getRandomValues(bytes);
      return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    }
  } catch {
    // fallthrough
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function fileNameFromPath(path: string): string {
  const parts = String(path).split(/[\\/]/);
  return parts[parts.length - 1] || String(path);
}

export function createDefaultSettings(): ProjectSettings {
  return {
    playerDisplayId: null,
    controlDisplayId: null,
    openPlayerOnStart: true,
    fullscreenOnOpen: true,
    playerAlwaysOnTop: true,
    previewEnabled: true,
    audioLeveling: true,
    holdFrameOnPause: true,
    endBehavior: 'hold',
    videoVolume: 1,
    defaultMusicVolume: 0.8,
    defaultFadeIn: 1.5,
    defaultFadeOut: 1.5,
    hardwareAcceleration: true,
    screenShareMode: true,
  };
}

export function createDefaultProject(): Project {
  return {
    version: PROJECT_VERSION,
    name: 'Церемония FLARE',
    video: null,
    tracks: [],
    pauses: [],
    settings: createDefaultSettings(),
    updatedAt: new Date().toISOString(),
  };
}

export function cloneProject(project: Project): Project {
  return JSON.parse(JSON.stringify(project)) as Project;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);
const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
const clampNum = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

function sanitizeSettings(raw: unknown): ProjectSettings {
  const d = createDefaultSettings();
  if (!isRecord(raw)) return d;
  return {
    playerDisplayId: typeof raw.playerDisplayId === 'number' && Number.isFinite(raw.playerDisplayId) ? raw.playerDisplayId : null,
    controlDisplayId: typeof raw.controlDisplayId === 'number' && Number.isFinite(raw.controlDisplayId) ? raw.controlDisplayId : null,
    openPlayerOnStart: bool(raw.openPlayerOnStart, d.openPlayerOnStart),
    fullscreenOnOpen: bool(raw.fullscreenOnOpen, d.fullscreenOnOpen),
    playerAlwaysOnTop: bool(raw.playerAlwaysOnTop, d.playerAlwaysOnTop),
    previewEnabled: bool(raw.previewEnabled, d.previewEnabled),
    audioLeveling: bool(raw.audioLeveling, d.audioLeveling),
    holdFrameOnPause: bool(raw.holdFrameOnPause, d.holdFrameOnPause),
    endBehavior: raw.endBehavior === 'black' ? 'black' : 'hold',
    videoVolume: clampNum(num(raw.videoVolume, d.videoVolume), 0, 1),
    defaultMusicVolume: clampNum(num(raw.defaultMusicVolume, d.defaultMusicVolume), 0, 1),
    defaultFadeIn: clampNum(num(raw.defaultFadeIn, d.defaultFadeIn), 0, MAX_FADE),
    defaultFadeOut: clampNum(num(raw.defaultFadeOut, d.defaultFadeOut), 0, MAX_FADE),
    hardwareAcceleration: bool(raw.hardwareAcceleration, d.hardwareAcceleration),
    screenShareMode: bool(raw.screenShareMode, d.screenShareMode),
  };
}

export interface SanitizeResult {
  project: Project;
  warnings: string[];
}

/**
 * Приводит произвольные данные к корректному проекту.
 * Никогда не выбрасывает исключение: повреждённые поля заменяются значениями
 * по умолчанию, а проблемы собираются в warnings.
 */
export function sanitizeProject(raw: unknown): SanitizeResult {
  const warnings: string[] = [];
  const base = createDefaultProject();
  if (!isRecord(raw)) {
    return { project: base, warnings: ['Файл проекта повреждён: ожидается объект JSON'] };
  }

  const settings = sanitizeSettings(raw.settings);

  let video: VideoFile | null = null;
  if (isRecord(raw.video) && typeof raw.video.path === 'string' && raw.video.path.trim()) {
    video = {
      path: raw.video.path,
      name: str(raw.video.name, '').trim() || fileNameFromPath(raw.video.path),
    };
  } else if (raw.video != null) {
    warnings.push('Видеофайл в проекте указан некорректно и был пропущен');
  }

  const tracks: MusicTrack[] = [];
  const trackIds = new Set<string>();
  if (Array.isArray(raw.tracks)) {
    for (const item of raw.tracks) {
      if (!isRecord(item) || typeof item.path !== 'string' || !item.path.trim()) {
        warnings.push('Один из музыкальных треков указан некорректно и был пропущен');
        continue;
      }
      let id = typeof item.id === 'string' && item.id ? item.id : createId('trk');
      if (trackIds.has(id)) {
        warnings.push('Обнаружены дублирующиеся идентификаторы треков — созданы новые');
        id = createId('trk');
      }
      trackIds.add(id);
      tracks.push({
        id,
        path: item.path,
        name: str(item.name, '').trim() || fileNameFromPath(item.path),
      });
    }
  }

  const pauses: PauseItem[] = [];
  const pauseIds = new Set<string>();
  if (Array.isArray(raw.pauses)) {
    for (const item of raw.pauses) {
      if (!isRecord(item)) {
        warnings.push('Одна из пауз указана некорректно и была пропущена');
        continue;
      }
      const start = item.start;
      const end = item.end;
      if (typeof start !== 'number' || !Number.isFinite(start) || typeof end !== 'number' || !Number.isFinite(end)) {
        warnings.push(`Пауза «${str(item.name, 'без названия')}» пропущена: некорректные временные отметки`);
        continue;
      }
      let id = typeof item.id === 'string' && item.id ? item.id : createId('pau');
      if (pauseIds.has(id)) {
        warnings.push('Обнаружены дублирующиеся идентификаторы пауз — созданы новые');
        id = createId('pau');
      }
      pauseIds.add(id);
      let musicId: string | null = typeof item.musicId === 'string' && item.musicId ? item.musicId : null;
      if (musicId && !trackIds.has(musicId)) {
        warnings.push(`Пауза «${str(item.name, 'без названия')}»: музыкальный трек не найден`);
        musicId = null;
      }
      pauses.push({
        id,
        name: str(item.name, ''),
        start,
        end,
        musicId,
        volume: clampNum(num(item.volume, settings.defaultMusicVolume), 0, 1),
        fadeIn: clampNum(num(item.fadeIn, settings.defaultFadeIn), 0, MAX_FADE),
        fadeOut: clampNum(num(item.fadeOut, settings.defaultFadeOut), 0, MAX_FADE),
      });
    }
  }

  const project: Project = {
    version: PROJECT_VERSION,
    name: str(raw.name, base.name).trim() || base.name,
    video,
    tracks,
    pauses,
    settings,
    updatedAt: str(raw.updatedAt, base.updatedAt),
  };
  return { project, warnings };
}
