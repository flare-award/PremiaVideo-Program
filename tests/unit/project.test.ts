import { describe, expect, it } from 'vitest';
import {
  PROJECT_FILE_NAME,
  PROJECT_VERSION,
  cloneProject,
  createDefaultProject,
  createDefaultSettings,
  createId,
  fileNameFromPath,
  sanitizeProject,
} from '../../src/shared/project';

describe('createId', () => {
  it('добавляет префикс и не повторяется', () => {
    const ids = new Set(Array.from({ length: 200 }, () => createId('pau')));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id.startsWith('pau_')).toBe(true);
  });
});

describe('fileNameFromPath', () => {
  it('работает с путями Windows и Unix', () => {
    expect(fileNameFromPath('C:\\Videos\\ceremony.mp4')).toBe('ceremony.mp4');
    expect(fileNameFromPath('/home/user/music/track.mp3')).toBe('track.mp3');
    expect(fileNameFromPath('track.mp3')).toBe('track.mp3');
  });
});

describe('значения по умолчанию', () => {
  it('настройки по умолчанию безопасны для показа', () => {
    const s = createDefaultSettings();
    expect(s).toMatchObject({
      openPlayerOnStart: true,
      fullscreenOnOpen: true,
      previewEnabled: true,
      endBehavior: 'hold',
      videoVolume: 1,
      defaultMusicVolume: 0.8,
      defaultFadeIn: 1.5,
      defaultFadeOut: 1.5,
    });
    expect(s.playerDisplayId).toBeNull();
    expect(s.controlDisplayId).toBeNull();
    // Во время паузы зрители видят кадр остановки, пока оператор не нажал «Продолжить».
    expect(s.holdFrameOnPause).toBe(true);
    // Захват экрана получает видео без потерь: без аппаратного слоя поверх окна.
    expect(s.screenShareMode).toBe(true);
  });

  it('новый проект пуст и имеет актуальную версию', () => {
    const p = createDefaultProject();
    expect(p.version).toBe(PROJECT_VERSION);
    expect(p.video).toBeNull();
    expect(p.tracks).toEqual([]);
    expect(p.pauses).toEqual([]);
    expect(PROJECT_FILE_NAME).toBe('project.json');
  });

  it('cloneProject делает глубокую копию', () => {
    const p = createDefaultProject();
    p.pauses.push({ id: 'pau-1', name: 'П', start: 1, end: 2, musicId: null, volume: 0.5, fadeIn: 0, fadeOut: 0 });
    const c = cloneProject(p);
    c.pauses[0].name = 'Другое';
    c.settings.videoVolume = 0.1;
    expect(p.pauses[0].name).toBe('П');
    expect(p.settings.videoVolume).toBe(1);
  });
});

describe('sanitizeProject', () => {
  it('принимает корректный проект без предупреждений', () => {
    const raw = {
      version: 1,
      name: 'Церемония',
      video: { path: '/media/video.mp4', name: 'video.mp4' },
      tracks: [{ id: 'trk-1', path: '/media/music.mp3', name: 'music.mp3' }],
      pauses: [
        { id: 'pau-1', name: 'Пауза', start: 10, end: 20, musicId: 'trk-1', volume: 0.5, fadeIn: 1, fadeOut: 2 },
      ],
      settings: { endBehavior: 'black', videoVolume: 0.7 },
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const { project, warnings } = sanitizeProject(raw);
    expect(warnings).toEqual([]);
    expect(project.name).toBe('Церемония');
    expect(project.video).toEqual({ path: '/media/video.mp4', name: 'video.mp4' });
    expect(project.tracks).toHaveLength(1);
    expect(project.pauses[0]).toEqual({
      id: 'pau-1',
      name: 'Пауза',
      start: 10,
      end: 20,
      musicId: 'trk-1',
      volume: 0.5,
      fadeIn: 1,
      fadeOut: 2,
    });
    expect(project.settings.endBehavior).toBe('black');
    expect(project.settings.videoVolume).toBe(0.7);
    // Неуказанные настройки берутся по умолчанию.
    expect(project.settings.defaultFadeIn).toBe(1.5);
  });

  it('для любых входных данных возвращает проект и не выбрасывает исключение', () => {
    for (const raw of [null, undefined, 42, 'строка', [], true]) {
      const { project, warnings } = sanitizeProject(raw);
      expect(project.version).toBe(PROJECT_VERSION);
      expect(warnings.length).toBeGreaterThan(0);
    }
  });

  it('пропускает некорректное видео', () => {
    const { project, warnings } = sanitizeProject({ video: { path: '   ' } });
    expect(project.video).toBeNull();
    expect(warnings.some((w) => w.includes('Видеофайл'))).toBe(true);
  });

  it('подставляет имя видео из пути', () => {
    const { project } = sanitizeProject({ video: { path: 'C:\\media\\clip.mp4' } });
    expect(project.video?.name).toBe('clip.mp4');
  });

  it('отбрасывает некорректные треки и исправляет дубликаты идентификаторов', () => {
    const { project, warnings } = sanitizeProject({
      tracks: [
        { id: 'trk-1', path: '/a.mp3' },
        { id: 'trk-1', path: '/b.mp3', name: 'B' },
        { path: '' },
        null,
        { id: 'trk-2' },
      ],
    });
    expect(project.tracks.map((t) => t.path)).toEqual(['/a.mp3', '/b.mp3']);
    expect(project.tracks[0].name).toBe('a.mp3');
    expect(new Set(project.tracks.map((t) => t.id)).size).toBe(2);
    expect(warnings.filter((w) => w.includes('трек')).length).toBeGreaterThanOrEqual(3);
  });

  it('пропускает паузы с некорректными отметками', () => {
    const { project, warnings } = sanitizeProject({
      pauses: [
        { id: 'ok', name: 'Ок', start: 1, end: 2 },
        { id: 'bad', name: 'Плохая', start: '1', end: 2 },
        { id: 'nan', name: 'NaN', start: Number.NaN, end: 2 },
        'строка',
      ],
    });
    expect(project.pauses.map((p) => p.id)).toEqual(['ok']);
    expect(warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('снимает ссылку на несуществующий трек', () => {
    const { project, warnings } = sanitizeProject({
      tracks: [{ id: 'trk-1', path: '/a.mp3' }],
      pauses: [{ id: 'p', name: 'П', start: 1, end: 2, musicId: 'trk-404' }],
    });
    expect(project.pauses[0].musicId).toBeNull();
    expect(warnings.some((w) => w.includes('музыкальный трек не найден'))).toBe(true);
  });

  it('ограничивает громкость и длительность переходов', () => {
    const { project } = sanitizeProject({
      pauses: [{ id: 'p', name: 'П', start: 1, end: 2, volume: 7, fadeIn: -3, fadeOut: 999 }],
    });
    expect(project.pauses[0]).toMatchObject({ volume: 1, fadeIn: 0, fadeOut: 30 });
  });

  it('берёт громкость и переходы из настроек проекта, если они не заданы', () => {
    const { project } = sanitizeProject({
      settings: { defaultMusicVolume: 0.3, defaultFadeIn: 0.2, defaultFadeOut: 0.4 },
      pauses: [{ id: 'p', name: 'П', start: 1, end: 2 }],
    });
    expect(project.pauses[0]).toMatchObject({ volume: 0.3, fadeIn: 0.2, fadeOut: 0.4 });
  });

  it('исправляет дублирующиеся идентификаторы пауз', () => {
    const { project, warnings } = sanitizeProject({
      pauses: [
        { id: 'p', name: 'А', start: 1, end: 2 },
        { id: 'p', name: 'Б', start: 3, end: 4 },
      ],
    });
    expect(new Set(project.pauses.map((p) => p.id)).size).toBe(2);
    expect(warnings.some((w) => w.includes('дублирующиеся'))).toBe(true);
  });

  it('нормализует настройки и игнорирует неизвестные поля', () => {
    const { project } = sanitizeProject({
      settings: {
        videoVolume: 5,
        defaultMusicVolume: -1,
        defaultFadeIn: 'долго',
        endBehavior: 'loop',
        openPlayerOnStart: 'да',
        somethingElse: 1,
      },
    });
    expect(project.settings.videoVolume).toBe(1);
    expect(project.settings.defaultMusicVolume).toBe(0);
    expect(project.settings.defaultFadeIn).toBe(1.5);
    expect(project.settings.endBehavior).toBe('hold');
    expect(project.settings.openPlayerOnStart).toBe(true);
    expect('somethingElse' in project.settings).toBe(false);
  });

  it('сохраняет настройку удержания кадра на паузе только как переключатель', () => {
    expect(sanitizeProject({ settings: { holdFrameOnPause: false } }).project.settings.holdFrameOnPause).toBe(false);
    expect(sanitizeProject({ settings: { holdFrameOnPause: true } }).project.settings.holdFrameOnPause).toBe(true);
    expect(sanitizeProject({ settings: { holdFrameOnPause: 'нет' } }).project.settings.holdFrameOnPause).toBe(true);
    expect(sanitizeProject({ settings: {} }).project.settings.holdFrameOnPause).toBe(true);
  });

  it('сохраняет режим демонстрации экрана только как переключатель', () => {
    expect(sanitizeProject({ settings: { screenShareMode: false } }).project.settings.screenShareMode).toBe(false);
    expect(sanitizeProject({ settings: { screenShareMode: true } }).project.settings.screenShareMode).toBe(true);
    expect(sanitizeProject({ settings: { screenShareMode: 'нет' } }).project.settings.screenShareMode).toBe(true);
    expect(sanitizeProject({ settings: {} }).project.settings.screenShareMode).toBe(true);
  });

  it('сохраняет отрицательные и дробные отметки как есть — их проверит плеер', () => {
    const { project } = sanitizeProject({ pauses: [{ id: 'p', name: 'П', start: -1.5, end: 2.25 }] });
    expect(project.pauses[0].start).toBe(-1.5);
    expect(project.pauses[0].end).toBe(2.25);
  });
});
