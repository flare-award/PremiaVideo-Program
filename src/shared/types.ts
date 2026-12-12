/**
 * Общие типы данных FLARE Player.
 * Используются основным процессом Electron, окном плеера и пультом управления.
 */

/** Описание одной интерактивной паузы. */
export interface PauseItem {
  id: string;
  /** Название паузы (показывается оператору). */
  name: string;
  /** Начало паузы, секунды. В этом месте видео останавливается. */
  start: number;
  /** Конец паузы, секунды. На эту отметку видео переходит после «Продолжить». */
  end: number;
  /** Идентификатор музыкального трека или null — пауза без музыки. */
  musicId: string | null;
  /** Громкость музыки, 0..1. */
  volume: number;
  /** Длительность плавного включения музыки, секунды. */
  fadeIn: number;
  /** Длительность плавного затухания музыки, секунды. */
  fadeOut: number;
}

/** Музыкальный трек, загруженный с компьютера. */
export interface MusicTrack {
  id: string;
  /** Отображаемое имя (обычно имя файла). */
  name: string;
  /** Абсолютный путь к файлу. */
  path: string;
}

/** Видеофайл проекта. */
export interface VideoFile {
  name: string;
  path: string;
}

export type EndBehavior = 'hold' | 'black';

/** Настройки проекта. */
export interface ProjectSettings {
  /** Идентификатор монитора для окна плеера (null — основной). */
  playerDisplayId: number | null;
  /** Идентификатор монитора для пульта (null — основной). */
  controlDisplayId: number | null;
  /** Открывать окно плеера при запуске приложения. */
  openPlayerOnStart: boolean;
  /** Открывать плеер сразу в полноэкранном режиме. */
  fullscreenOnOpen: boolean;
  /** Плеер поверх всех окон (только если пульт на другом мониторе). */
  playerAlwaysOnTop: boolean;
  /** Показывать в пульте превью «что дальше» (видео на 10 секунд вперёд). */
  previewEnabled: boolean;
  /** Выравнивать громкость звука видео (речь и музыка на одном уровне). */
  audioLeveling: boolean;
  /**
   * Во время паузы зрители продолжают видеть кадр остановки: перемотка
   * оператора видна только в пульте, а видео переходит на выбранную точку
   * после нажатия «Продолжить».
   */
  holdFrameOnPause: boolean;
  /** Что показывать после окончания видео. */
  endBehavior: EndBehavior;
  /** Громкость звука видео, 0..1. */
  videoVolume: number;
  /** Громкость музыки по умолчанию для новых пауз, 0..1. */
  defaultMusicVolume: number;
  /** Fade in по умолчанию, секунды. */
  defaultFadeIn: number;
  /** Fade out по умолчанию, секунды. */
  defaultFadeOut: number;
  /** Аппаратное ускорение (применяется после перезапуска). */
  hardwareAcceleration: boolean;
  /**
   * Режим демонстрации экрана: видео рисуется в основной слой окна, а не в
   * отдельный аппаратный слой поверх него. Захват экрана (Discord, Zoom, OBS)
   * передаёт при этом картинку без размытия и «блоков».
   */
  screenShareMode: boolean;
}

/** Проект церемонии. */
export interface Project {
  version: 1;
  name: string;
  video: VideoFile | null;
  tracks: MusicTrack[];
  pauses: PauseItem[];
  settings: ProjectSettings;
  updatedAt: string;
}

/** Состояние файла проекта. */
export interface FileStatus {
  kind: 'video' | 'track';
  id: string;
  path: string;
  exists: boolean;
  size: number | null;
}

/** Описание монитора. */
export interface DisplayInfo {
  id: number;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
  primary: boolean;
  internal: boolean;
}

/** Состояние окна плеера. */
export interface PlayerWindowState {
  open: boolean;
  ready: boolean;
  fullscreen: boolean;
  displayId: number | null;
}

/** Состояние воспроизведения, сохраняемое между запусками и при пересоздании окна плеера. */
export interface SessionState {
  position: number;
  status: 'idle' | 'playing' | 'paused' | 'pauseActive' | 'ended' | 'error';
  activePauseId: string | null;
  /** Точка продолжения, выбранная оператором во время паузы (null — конец паузы). */
  resumeTarget?: number | null;
  /** Кадр, удерживаемый на экране зала при ручной паузе с выбранной точкой. */
  holdFrameTime?: number | null;
  updatedAt: number;
}

/** Данные для инициализации окна. */
export interface BootstrapData {
  role: 'control' | 'player';
  project: Project;
  session: SessionState;
  player: PlayerWindowState;
  displays: DisplayInfo[];
  fileStatus: FileStatus[];
  app: AppInfo;
  recovery: RecoveryInfo;
}

export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  platform: string;
  isPackaged: boolean;
  userData: string;
  dev: boolean;
}

export interface RecoveryInfo {
  /** Проект был восстановлен из резервной копии после повреждения файла. */
  recoveredFromBackup: boolean;
  /** Приложение было закрыто аварийно (восстановлена позиция воспроизведения). */
  uncleanShutdown: boolean;
  message?: string;
}

// ───────────────────────── Состояние плеера ─────────────────────────

export type EngineStatus =
  | 'idle'       // видео не загружено
  | 'loading'    // загрузка файла
  | 'paused'     // видео остановлено оператором
  | 'playing'    // обычное воспроизведение
  | 'pausing'    // переход в паузу (подготовка точного кадра)
  | 'pauseActive'// пауза активна: кадр удерживается
  | 'resuming'   // нажато «Продолжить»: музыка затихает, готовится переход
  | 'ended'      // видео завершилось
  | 'error';     // ошибка видеофайла

export type MusicState =
  | 'off'        // музыка не играет
  | 'loading'    // загрузка/декодирование трека
  | 'fadingIn'   // плавное включение
  | 'playing'    // играет
  | 'fadingOut'  // плавное затухание
  | 'stopped'    // остановлена оператором
  | 'error';     // ошибка трека

export interface MusicSnapshot {
  state: MusicState;
  trackId: string | null;
  trackName: string | null;
  /** Текущий уровень сигнала 0..1 (для индикатора). */
  level: number;
  /** Сколько раз трек зациклился с начала воспроизведения. */
  loopCount: number;
  /** Громкость, на которую идёт плавный переход, 0..1. */
  gain: number;
  error: string | null;
  /** Используемый способ воспроизведения: буфер Web Audio / медиаэлемент / медиаэлемент без Web Audio. */
  backend: 'buffer' | 'element' | 'raw' | null;
}

export type LevelerMode = 'off' | 'worklet' | 'compressor';

/** Состояние выравнивания громкости звука видео. */
export interface LevelerSnapshot {
  /** Включено ли выравнивание в настройках. */
  enabled: boolean;
  /** Каким способом выполняется выравнивание. */
  mode: LevelerMode;
  /** Текущее усиление регулятора, дБ (0, если выравнивание не выполняется). */
  gainDb: number;
}

export type TestPhase = 'seek' | 'playing' | 'pause' | 'resumed' | 'done';

export interface TestSnapshot {
  pauseId: string;
  phase: TestPhase;
  /** Секунд до автоматического завершения теста после «Продолжить». */
  remaining: number | null;
}

/** Срез состояния плеера, передаваемый в пульт. */
export interface PlayerTelemetry {
  seq: number;
  status: EngineStatus;
  /** Текущая позиция, секунды. */
  position: number;
  /** Длительность видео, секунды (0, если неизвестна). */
  duration: number;
  /** Оценка частоты кадров исходного файла. */
  frameRate: number | null;
  /** Идёт ли перемотка (позиция на экране обновится после завершения). */
  seeking: boolean;
  activePauseId: string | null;
  nextPauseId: string | null;
  /** Время (mediaTime) кадра, который удерживается на экране во время паузы. */
  holdFrameTime: number | null;
  /**
   * Точка, с которой продолжится показ после «Продолжить»: оператор перемотал
   * её во время паузы (режим удержания кадра). null — конец паузы.
   */
  resumeTarget: number | null;
  /** Время первого кадра после перехода через паузу. */
  lastResumeFrameTime: number | null;
  music: MusicSnapshot;
  videoError: string | null;
  /** Состояние второго (резервного) видеоэлемента. */
  standby: 'idle' | 'preparing' | 'ready' | 'error';
  /** Экран затемнён (поведение после окончания видео). */
  blackout: boolean;
  markupMode: boolean;
  test: TestSnapshot | null;
  volume: number;
  muted: boolean;
  /** Выравнивание громкости звука видео. */
  leveler: LevelerSnapshot;
  /** Количество пропущенных кадров (по данным браузера). */
  droppedFrames: number;
  /** Метка времени отправки, мс. */
  sentAt: number;
}

// ───────────────────────── Команды пульта ─────────────────────────

export type SeekMode = 'absolute' | 'forward' | 'backward';

export type PlayerCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'toggle' }
  | { type: 'continue' }
  | { type: 'stopMusic' }
  | { type: 'seek'; time: number; mode?: SeekMode; play?: boolean }
  | { type: 'skip'; delta: number }
  | { type: 'gotoPause'; pauseId: string; edge: 'start' | 'end'; activate?: boolean }
  | { type: 'nextPause' }
  | { type: 'prevPause' }
  | { type: 'restart' }
  | { type: 'resetPosition' }
  | { type: 'stepFrame'; delta: number }
  | { type: 'startTest'; pauseId: string }
  | { type: 'cancelTest' }
  | { type: 'setMarkupMode'; on: boolean }
  | { type: 'setVolume'; volume: number }
  | { type: 'setMuted'; muted: boolean }
  | { type: 'reload' };

export interface CommandResult {
  ok: boolean;
  error?: string;
}

// ───────────────────────── События плеера ─────────────────────────

export type PlayerEvent =
  | { type: 'ready' }
  | { type: 'loaded'; duration: number }
  | { type: 'pauseTriggered'; pauseId: string; frameTime: number | null; exactFrame: boolean; musicError: string | null }
  | { type: 'pauseResumed'; pauseId: string; from: number; to: number; frameTime: number | null }
  /** Запуск после ручной паузы с удержанием кадра: переход на выбранную точку. */
  | { type: 'holdResumed'; from: number; to: number; frameTime: number | null }
  | { type: 'resumeCancelled'; pauseId: string }
  | { type: 'videoEnded' }
  | { type: 'videoError'; message: string }
  | { type: 'musicError'; pauseId: string; message: string }
  | { type: 'musicStopped'; pauseId: string | null }
  | { type: 'musicLoop'; pauseId: string; count: number }
  | { type: 'restored'; status: EngineStatus; position: number }
  | { type: 'testPhase'; pauseId: string; phase: TestPhase }
  | { type: 'testFinished'; pauseId: string; restoredPosition: number }
  | { type: 'standbyLate'; pauseId: string; seekMs: number }
  | { type: 'warning'; message: string };

export interface PickResult {
  canceled: boolean;
  path?: string;
  name?: string;
}

export interface ProjectPatch {
  name?: string;
  video?: VideoFile | null;
  tracks?: MusicTrack[];
  pauses?: PauseItem[];
  settings?: Partial<ProjectSettings>;
}
