/**
 * Работа с медиафайлами проекта: проверка существования и список путей,
 * которые разрешено отдавать окну плеера через собственный протокол.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FileStatus, Project } from '../../shared/types';

const isWindows = process.platform === 'win32';

export function normalizeMediaPath(p: string): string {
  const normalized = path.normalize(p);
  return isWindows ? normalized.toLowerCase() : normalized;
}

/** Все медиафайлы проекта (видео и музыка). */
export function projectMediaPaths(project: Project): string[] {
  const paths: string[] = [];
  if (project.video?.path) paths.push(project.video.path);
  for (const t of project.tracks) if (t.path) paths.push(t.path);
  return paths;
}

/** Проверка, что файл входит в проект (защита от чтения произвольных файлов через протокол). */
export function isAllowedMediaPath(project: Project, filePath: string): boolean {
  if (!filePath) return false;
  const target = normalizeMediaPath(filePath);
  return projectMediaPaths(project).some((p) => normalizeMediaPath(p) === target);
}

export function checkFiles(project: Project): FileStatus[] {
  const result: FileStatus[] = [];
  const check = (kind: FileStatus['kind'], id: string, p: string): void => {
    let exists = false;
    let size: number | null = null;
    try {
      const st = fs.statSync(p);
      exists = st.isFile();
      size = exists ? st.size : null;
    } catch {
      exists = false;
    }
    result.push({ kind, id, path: p, exists, size });
  };
  if (project.video?.path) check('video', 'video', project.video.path);
  for (const t of project.tracks) check('track', t.id, t.path);
  return result;
}

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.mpeg': 'video/mpeg',
  '.mpg': 'video/mpeg',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.weba': 'audio/webm',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
};

export function mimeFor(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}
