import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProjectStore } from '../../src/main/core/projectStore';
import { createDefaultProject, sanitizeProject } from '../../src/shared/project';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flare-store-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const read = (file: string): string => fs.readFileSync(path.join(dir, file), 'utf8');

describe('ProjectStore: загрузка и сохранение', () => {
  it('без файлов возвращает проект по умолчанию', () => {
    const store = new ProjectStore(dir);
    const { project, recovery, warnings } = store.load();
    expect(project.name).toBe(createDefaultProject().name);
    expect(recovery).toEqual({ recoveredFromBackup: false, uncleanShutdown: false });
    expect(warnings).toEqual([]);
  });

  it('сохраняет проект и читает его обратно', () => {
    const store = new ProjectStore(dir);
    const project = createDefaultProject();
    project.name = 'Тест';
    project.video = { path: '/media/video.mp4', name: 'video.mp4' };
    store.save(project);

    const loaded = new ProjectStore(dir).load();
    expect(loaded.project.name).toBe('Тест');
    expect(loaded.project.video).toEqual(project.video);
    expect(loaded.recovery.recoveredFromBackup).toBe(false);
  });

  it('пишет файл атомарно и не оставляет временных файлов', () => {
    const store = new ProjectStore(dir);
    store.save({ ...createDefaultProject(), name: 'Атомарно' });
    expect(fs.readdirSync(dir).sort()).toEqual(['project.json']);
  });

  it('не перезаписывает файл, если проект не изменился', () => {
    const store = new ProjectStore(dir);
    const project = createDefaultProject();
    store.save(project);
    const before = fs.statSync(store.projectPath).mtimeMs;
    store.save(project);
    expect(fs.statSync(store.projectPath).mtimeMs).toBe(before);
    expect(fs.existsSync(store.backupPath)).toBe(false);
  });

  it('хранит предыдущую версию в резервной копии', () => {
    const store = new ProjectStore(dir);
    store.save({ ...createDefaultProject(), name: 'Первая' });
    store.save({ ...createDefaultProject(), name: 'Вторая' });
    expect(JSON.parse(read('project.bak.json')).name).toBe('Первая');
    expect(JSON.parse(read('project.json')).name).toBe('Вторая');
  });

  it('восстанавливает проект из резервной копии при повреждении основного файла', () => {
    const store = new ProjectStore(dir);
    store.save({ ...createDefaultProject(), name: 'Первая' });
    store.save({ ...createDefaultProject(), name: 'Вторая' });
    fs.writeFileSync(store.projectPath, '{ это не JSON', 'utf8');

    const loaded = new ProjectStore(dir).load();
    expect(loaded.project.name).toBe('Первая');
    expect(loaded.recovery.recoveredFromBackup).toBe(true);
    expect(loaded.recovery.message).toBeTruthy();
    expect(loaded.warnings.some((w) => w.includes('повреждён'))).toBe(true);
  });

  it('при повреждении обоих файлов возвращает проект по умолчанию', () => {
    const store = new ProjectStore(dir);
    store.save({ ...createDefaultProject(), name: 'Первая' });
    store.save({ ...createDefaultProject(), name: 'Вторая' });
    fs.writeFileSync(store.projectPath, '{', 'utf8');
    fs.writeFileSync(store.backupPath, ']', 'utf8');

    const loaded = new ProjectStore(dir).load();
    expect(loaded.project.name).toBe(createDefaultProject().name);
    expect(loaded.recovery.recoveredFromBackup).toBe(false);
    expect(loaded.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('сохраняет частично повреждённый проект, заменяя поля по умолчанию', () => {
    fs.writeFileSync(
      path.join(dir, 'project.json'),
      JSON.stringify({ name: 'X', video: { path: 5 }, pauses: [{ id: 'p', start: 1, end: 'два' }] }),
      'utf8',
    );
    const loaded = new ProjectStore(dir).load();
    expect(loaded.project.name).toBe('X');
    expect(loaded.project.video).toBeNull();
    expect(loaded.project.pauses).toEqual([]);
    expect(loaded.warnings.length).toBeGreaterThanOrEqual(2);
  });
});

describe('ProjectStore: отложенное сохранение', () => {
  it('scheduleSave записывает проект после паузы', async () => {
    const store = new ProjectStore(dir, 10);
    store.scheduleSave({ ...createDefaultProject(), name: 'Отложенный' });
    expect(fs.existsSync(store.projectPath)).toBe(false);
    await new Promise((r) => setTimeout(r, 40));
    expect(JSON.parse(read('project.json')).name).toBe('Отложенный');
  });

  it('несколько изменений подряд сохраняют только последнее', async () => {
    const store = new ProjectStore(dir, 10);
    store.scheduleSave({ ...createDefaultProject(), name: 'А' });
    store.scheduleSave({ ...createDefaultProject(), name: 'Б' });
    store.scheduleSave({ ...createDefaultProject(), name: 'В' });
    await new Promise((r) => setTimeout(r, 40));
    expect(JSON.parse(read('project.json')).name).toBe('В');
  });

  it('flush записывает немедленно и отменяет таймер', async () => {
    const store = new ProjectStore(dir, 1000);
    store.scheduleSave({ ...createDefaultProject(), name: 'Сразу' });
    store.flush();
    expect(JSON.parse(read('project.json')).name).toBe('Сразу');
    await new Promise((r) => setTimeout(r, 20));
    expect(fs.readdirSync(dir).sort()).toEqual(['project.json']);
  });

  it('flush без изменений ничего не пишет', () => {
    const store = new ProjectStore(dir);
    store.flush();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

describe('ProjectStore: состояние сеанса', () => {
  it('сохраняет и читает сеанс', () => {
    const store = new ProjectStore(dir);
    store.saveSession({ position: 42.5, status: 'pauseActive', activePauseId: 'pau-1', updatedAt: 123 }, false);
    expect(store.loadSession()).toEqual({
      position: 42.5,
      status: 'pauseActive',
      activePauseId: 'pau-1',
      resumeTarget: null,
      holdFrameTime: null,
      updatedAt: 123,
      cleanExit: false,
    });
  });

  it('сохраняет точку продолжения и удерживаемый на экране кадр', () => {
    const store = new ProjectStore(dir);
    store.saveSession({ position: 80, status: 'paused', activePauseId: null, resumeTarget: 80, holdFrameTime: 71.5, updatedAt: 5 }, false);
    expect(new ProjectStore(dir).loadSession()).toMatchObject({ position: 80, status: 'paused', resumeTarget: 80, holdFrameTime: 71.5 });
    fs.writeFileSync(
      path.join(dir, 'session.json'),
      JSON.stringify({ position: 1, status: 'paused', activePauseId: null, resumeTarget: 'нет', holdFrameTime: -3, updatedAt: 1 }),
      'utf8',
    );
    expect(new ProjectStore(dir).loadSession()).toMatchObject({ resumeTarget: null, holdFrameTime: 0 });
  });

  it('отмечает нештатное завершение', () => {
    const store = new ProjectStore(dir);
    store.saveSession({ position: 1, status: 'playing', activePauseId: null, updatedAt: 1 }, false);
    expect(store.load().recovery.uncleanShutdown).toBe(true);
    store.saveSession({ position: 1, status: 'paused', activePauseId: null, updatedAt: 2 }, true);
    expect(new ProjectStore(dir).load().recovery.uncleanShutdown).toBe(false);
  });

  it('нормализует повреждённое состояние сеанса', () => {
    fs.writeFileSync(
      path.join(dir, 'session.json'),
      JSON.stringify({ position: -5, status: 'летаю', activePauseId: 7, updatedAt: 'вчера', cleanExit: 'нет' }),
      'utf8',
    );
    expect(new ProjectStore(dir).loadSession()).toEqual({
      position: 0,
      status: 'idle',
      activePauseId: null,
      resumeTarget: null,
      holdFrameTime: null,
      updatedAt: 0,
      cleanExit: true,
    });
  });

  it('отсутствующий или битый файл сеанса не мешает работе', () => {
    expect(new ProjectStore(dir).loadSession()).toBeNull();
    fs.writeFileSync(path.join(dir, 'session.json'), 'не JSON', 'utf8');
    expect(new ProjectStore(dir).loadSession()).toBeNull();
    expect(new ProjectStore(dir).load().recovery.uncleanShutdown).toBe(false);
  });
});

describe('ProjectStore: экспорт и импорт', () => {
  it('экспортирует проект в отдельный файл', () => {
    const store = new ProjectStore(dir);
    const file = path.join(dir, 'export.json');
    store.exportTo(file, { ...createDefaultProject(), name: 'Экспорт' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).name).toBe('Экспорт');
    expect(fs.existsSync(store.projectPath)).toBe(false);
  });

  it('импортирует проект с нормализацией', () => {
    const store = new ProjectStore(dir);
    const file = path.join(dir, 'import.json');
    fs.writeFileSync(file, JSON.stringify({ name: 'Импорт', pauses: [{ id: 'p', start: 1, end: 2 }] }), 'utf8');
    const { project, warnings } = store.importFrom(file);
    expect(project.name).toBe('Импорт');
    expect(project.pauses).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it('сообщает понятную ошибку для файла не в формате JSON', () => {
    const store = new ProjectStore(dir);
    const file = path.join(dir, 'bad.json');
    fs.writeFileSync(file, 'не JSON', 'utf8');
    expect(() => store.importFrom(file)).toThrow(/корректным JSON/);
  });

  it('экспорт и импорт не теряют данные', () => {
    const store = new ProjectStore(dir);
    const project = sanitizeProject({
      name: 'Полный',
      video: { path: '/v.mp4', name: 'v.mp4' },
      tracks: [{ id: 't', path: '/m.mp3', name: 'm.mp3' }],
      pauses: [{ id: 'p', name: 'П', start: 10, end: 20, musicId: 't', volume: 0.4, fadeIn: 0.5, fadeOut: 0.6 }],
      settings: { endBehavior: 'black', videoVolume: 0.2 },
    }).project;
    const file = path.join(dir, 'roundtrip.json');
    store.exportTo(file, project);
    expect(store.importFrom(file).project).toEqual(project);
  });
});
