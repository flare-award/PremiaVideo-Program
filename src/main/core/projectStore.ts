/**
 * Хранение проекта на диске: автоматическое сохранение, резервная копия,
 * восстановление после повреждения файла и сохранение состояния сеанса.
 *
 * Модуль не зависит от Electron — он используется и приложением, и тестами.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { PROJECT_FILE_NAME, createDefaultProject, sanitizeProject } from '../../shared/project';
import type { Project, RecoveryInfo, SessionState } from '../../shared/types';

const BACKUP_FILE = 'project.bak.json';
const SESSION_FILE = 'session.json';
const TMP_SUFFIX = '.tmp';

const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null);

export interface PersistedSession extends SessionState {
  /** Приложение завершилось штатно. */
  cleanExit: boolean;
}

export interface LoadResult {
  project: Project;
  recovery: RecoveryInfo;
  warnings: string[];
}

type ReadResult = { ok: true; value: unknown } | { ok: false; error: string };

export class ProjectStore {
  private saveTimer: NodeJS.Timeout | null = null;
  private pending: Project | null = null;
  private lastSavedJson = '';

  constructor(
    private readonly dir: string,
    private readonly debounceMs = 400,
  ) {
    fs.mkdirSync(dir, { recursive: true });
  }

  get projectPath(): string {
    return path.join(this.dir, PROJECT_FILE_NAME);
  }

  get backupPath(): string {
    return path.join(this.dir, BACKUP_FILE);
  }

  get sessionPath(): string {
    return path.join(this.dir, SESSION_FILE);
  }

  /** Загружает проект (при повреждении — резервную копию) и состояние сеанса. */
  load(): LoadResult {
    const warnings: string[] = [];
    const recovery: RecoveryInfo = { recoveredFromBackup: false, uncleanShutdown: false };
    let project: Project | null = null;

    const main = this.readJson(this.projectPath);
    if (main.ok) {
      const s = sanitizeProject(main.value);
      project = s.project;
      warnings.push(...s.warnings);
    } else if (main.error !== 'missing') {
      warnings.push(`Файл проекта повреждён (${main.error})`);
    }

    if (!project) {
      const backup = this.readJson(this.backupPath);
      if (backup.ok) {
        const s = sanitizeProject(backup.value);
        project = s.project;
        recovery.recoveredFromBackup = true;
        recovery.message = 'Проект восстановлен из резервной копии';
        warnings.push(...s.warnings);
      } else if (backup.error !== 'missing') {
        warnings.push(`Резервная копия проекта повреждена (${backup.error})`);
      }
    }

    if (!project) project = createDefaultProject();
    this.lastSavedJson = JSON.stringify(project);

    const session = this.loadSession();
    if (session && session.cleanExit === false) recovery.uncleanShutdown = true;

    return { project, recovery, warnings };
  }

  /** Откладывает сохранение (вызывается при каждом изменении проекта). */
  scheduleSave(project: Project): void {
    this.pending = project;
    if (this.saveTimer !== null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const p = this.pending;
      this.pending = null;
      if (p) this.save(p);
    }, this.debounceMs);
    this.saveTimer.unref?.();
  }

  /** Немедленно записывает отложенные изменения. */
  flush(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const p = this.pending;
    this.pending = null;
    if (p) this.save(p);
  }

  /** Атомарная запись проекта с сохранением предыдущей версии в резервную копию. */
  save(project: Project): void {
    const json = JSON.stringify(project, null, 2);
    if (json === this.lastSavedJson) return;
    this.writeAtomic(this.projectPath, json, true);
    this.lastSavedJson = json;
  }

  exportTo(file: string, project: Project): void {
    this.writeAtomic(file, JSON.stringify(project, null, 2), false);
  }

  importFrom(file: string): { project: Project; warnings: string[] } {
    const raw = fs.readFileSync(file, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      throw new Error(`Файл не является корректным JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
    return sanitizeProject(parsed);
  }

  loadSession(): PersistedSession | null {
    const r = this.readJson(this.sessionPath);
    if (!r.ok || typeof r.value !== 'object' || r.value === null) return null;
    const v = r.value as Record<string, unknown>;
    const status = v.status;
    const validStatus =
      status === 'idle' || status === 'playing' || status === 'paused' || status === 'pauseActive' || status === 'ended' || status === 'error';
    return {
      position: typeof v.position === 'number' && Number.isFinite(v.position) ? Math.max(0, v.position) : 0,
      status: validStatus ? status : 'idle',
      activePauseId: typeof v.activePauseId === 'string' ? v.activePauseId : null,
      // Удержание кадра должно пережить перезапуск: зрители продолжают видеть
      // кадр остановки, а точка продолжения остаётся выбранной.
      resumeTarget: finiteOrNull(v.resumeTarget),
      holdFrameTime: finiteOrNull(v.holdFrameTime),
      updatedAt: typeof v.updatedAt === 'number' ? v.updatedAt : 0,
      cleanExit: v.cleanExit !== false,
    };
  }

  saveSession(session: SessionState, cleanExit: boolean): void {
    const data: PersistedSession = { ...session, cleanExit };
    try {
      this.writeAtomic(this.sessionPath, JSON.stringify(data), false);
    } catch {
      // Состояние сеанса не критично — не мешаем работе приложения.
    }
  }

  private writeAtomic(file: string, content: string, keepBackup: boolean): void {
    const tmp = `${file}${TMP_SUFFIX}`;
    fs.writeFileSync(tmp, content, 'utf8');
    if (keepBackup) {
      try {
        if (fs.existsSync(file)) fs.copyFileSync(file, this.backupPath);
      } catch {
        // ignore
      }
    }
    fs.renameSync(tmp, file);
  }

  private readJson(file: string): ReadResult {
    let raw: string;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return { ok: false, error: code === 'ENOENT' ? 'missing' : 'unreadable' };
    }
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch {
      return { ok: false, error: 'invalid json' };
    }
  }
}
