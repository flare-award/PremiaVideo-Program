/**
 * Ядро плеера: конечный автомат воспроизведения, два видеоэлемента для
 * покадровых переходов, расписание пауз и фоновая музыка.
 *
 * Ключевые гарантии:
 *  - участок [start, end) паузы никогда не показывается: активный элемент
 *    останавливается заранее (с запасом по длительности кадра), а точный кадр
 *    начала паузы заранее готовится вторым элементом;
 *  - при «Продолжить» музыка плавно затихает, второй элемент заранее
 *    позиционируется на конец паузы, и только затем выполняется переключение;
 *  - ни один переход не показывает чёрный экран: оба элемента всё время
 *    находятся в сцене, переключается только порядок слоёв.
 */

import type { LogLevel } from '../../shared/ipc';
import { mediaUrl } from '../../shared/mediaUrl';
import {
  FRAME_SEEK_EPS,
  TEST_AUTO_FINISH,
  findNextPause,
  findPauseAt,
  findPrevPause,
  getEffectivePauses,
  lookAheadPosition,
  preRollPosition,
  resolveSeekTarget,
  testStartPosition,
  type SeekIntent,
} from '../../shared/pauseMath';
import { clamp } from '../../shared/timecode';
import type {
  CommandResult,
  EngineStatus,
  MusicSnapshot,
  PauseItem,
  PlayerCommand,
  PlayerEvent,
  PlayerTelemetry,
  Project,
  SessionState,
  TestPhase,
} from '../../shared/types';
import { MusicEngine } from './MusicEngine';
import { VideoAudio } from './VideoAudio';
import { VideoChannel, type FrameInfo } from './VideoChannel';

// ───────────────────────── Константы ─────────────────────────

/** Длительность кадра по умолчанию (до первых измерений) — 24 кадр/с. */
const DEFAULT_FRAME_DUR = 1 / 24;
const MIN_FRAME_DUR = 1 / 60;
const MAX_FRAME_DUR = 0.25;
/** За сколько секунд до паузы готовить резервный элемент. */
const DEFAULT_LOOKAHEAD = 5;
const MIN_LOOKAHEAD = 4;
const MAX_LOOKAHEAD = 20;
/**
 * Запас на обработку события, секунды.
 */
const TRIGGER_SLACK = 0.001;
/**
 * На сколько кадров раньше целевого кадра срабатывает остановка: как только
 * показан кадр, непосредственно предшествующий целевому (start − 1,25 кадра).
 */
const TRIGGER_LEAD = 1.25;
/**
 * На сколько кадров раньше обычного можно остановить элемент, если вывод
 * кадров нестабилен (задержки декодера или композитора).
 */
const MAX_EARLY_FRAMES = 4;
/** По скольким последним кадрам оценивается стабильность вывода. */
const GAP_WINDOW = 12;
/** Кадр считается задержавшимся, если его нет дольше этого времени (мс). */
const STALL_MIN_MS = 12;
/** Запас по медиа-часам при задержке кадра (в кадрах). */
const STALL_LEAD = 2;
/** Период проверки расписания (страховка к requestVideoFrameCallback). */
const TICK_MS = 8;
/** Частота телеметрии при движении и в покое. */
const TELEMETRY_FAST_MS = 50;
const TELEMETRY_SLOW_MS = 500;
/** Ключ подготовки резервного элемента для ручной паузы (активной паузы нет). */
const MANUAL_HOLD = 'manual-hold';

export interface PlayerBridge {
  sendTelemetry(telemetry: PlayerTelemetry): void;
  sendEvent(event: PlayerEvent): void;
  log(level: LogLevel, message: string, meta?: unknown): void;
}

export interface EngineInit {
  stage: HTMLElement;
  blackout: HTMLElement;
  videos: [HTMLVideoElement, HTMLVideoElement];
  bridge: PlayerBridge;
  project: Project;
  session: SessionState;
}

interface StandbyState {
  targetId: string | null;
  ready: boolean;
  preparing: boolean;
  frameTime: number | null;
  promise: Promise<boolean> | null;
  /** Когда последний раз подготовка не удалась (для повтора с паузой). */
  failedAt: number;
}

interface ResumeState {
  /** Пауза из списка (её идентификатор) либо MANUAL_HOLD для ручной паузы. */
  key: string | null;
  /** Позиция, на которую подготовлен резервный элемент. */
  position: number | null;
  ready: boolean;
  frameTime: number | null;
}

/** Параметры восстановления состояния при загрузке видео. */
interface RestoreState {
  position: number;
  status: SessionState['status'];
  activePauseId: string | null;
  /** Точка продолжения, выбранная оператором во время паузы. */
  resumeTarget?: number | null;
  /** Кадр, удерживаемый на экране зала при ручной паузе. */
  holdFrameTime?: number | null;
}

interface CommandTraceEntry {
  at: number;
  type: string;
  before: string;
  after: string;
  pos: number;
  ok: boolean | null;
  error: string | null;
  note: string | null;
}

interface TestState {
  pauseId: string;
  phase: TestPhase;
  savedPosition: number;
  remaining: number | null;
  timer: number | null;
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

function playErrorText(e: unknown): string {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError') return 'Браузер запретил автозапуск. Кликните по окну плеера и повторите.';
  if (name === 'AbortError') return 'Воспроизведение было прервано';
  return `Не удалось запустить видео: ${errorText(e)}`;
}

/** Причина остановки активного элемента перед паузой. */
type StopReason = 'frame' | 'stall' | 'clock';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

export class PlaybackEngine {
  private readonly stage: HTMLElement;
  private readonly blackoutEl: HTMLElement;
  private readonly bridge: PlayerBridge;
  private readonly channels: [VideoChannel, VideoChannel];
  /** Журнал отправленных событий с отметками времени (для диагностики). */
  private readonly eventLog: { at: number; wall: number; type: string }[] = [];
  private readonly music = new MusicEngine();
  private readonly audio: VideoAudio;

  private topIndex = 0;
  private project: Project;
  private pauses: PauseItem[] = [];
  private nextPause: PauseItem | null = null;
  private activePause: PauseItem | null = null;
  private status: EngineStatus = 'idle';
  private duration = 0;
  private videoPath: string | null = null;
  private videoError: string | null = null;
  private markupMode = false;
  private volume: number;
  private muted = false;
  private blackout = false;
  private holdFrameTime: number | null = null;
  private lastResumeFrameTime: number | null = null;
  private seeking = false;
  private reportedPosition = 0;

  private frameDur = DEFAULT_FRAME_DUR;
  private guardDur = DEFAULT_FRAME_DUR * 1.5;
  private readonly frameDeltas: number[] = [];
  private lastMediaTime: number | null = null;
  /** Интервалы (мс) между последними показанными кадрами — для оценки стабильности. */
  private readonly frameGaps: number[] = [];
  private lastFrameAt = 0;
  /** Журнал последних кадров: момент, PTS, интервал и показание медиа-часов. */
  private readonly frameLog: Array<{ at: number; t: number; gap: number; clock: number }> = [];
  /** Последнее решение об остановке перед паузой (для диагностики и тестов). */
  private lastStop: {
    reason: StopReason;
    at: number;
    pauseId: string;
    topIndex: number;
    target: number;
    lead: number;
    frameDur: number;
    frameTime: number;
    frameAt: number;
    frameCurrent: boolean;
    clock: number;
  } | null = null;
  private lastTickAt = 0;
  private tickGapMax = 0;
  private readonly tickGaps: Array<{ at: number; gap: number }> = [];
  private lookahead = DEFAULT_LOOKAHEAD;

  private standby: StandbyState = { targetId: null, ready: false, preparing: false, frameTime: null, promise: null, failedAt: 0 };
  private resume: ResumeState = { key: null, position: null, ready: false, frameTime: null };
  /**
   * Точка, с которой продолжится показ после «Продолжить»: оператор перемотал
   * её во время паузы в режиме удержания кадра. null — конец паузы.
   */
  private holdTarget: number | null = null;
  /** Фоновая подготовка резервного элемента к точке продолжения. */
  private resumePrepWanted = false;
  private resumePrepRunning = false;
  private resumePrepPromise: Promise<void> = Promise.resolve();
  /** Идёт переход после «Продолжить»: резервный элемент занят им. */
  private resumeBusy = false;

  private busy = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private opToken = 0;
  private resumeToken = 0;
  private seq = 0;
  private lastEmitAt = 0;
  private disposed = false;

  private test: TestState | null = null;
  private preloadedMusicKey: string | null = null;

  private tickTimer: number | null = null;
  private readonly commandLog: CommandTraceEntry[] = [];
  /** Расписание остановило видео на паузе; команда triggerPause уже ждёт в очереди. */
  private pauseRequested = false;
  /** Элемент уже остановлен расписанием, triggerPause поставлен в очередь. */
  private stopPending = false;
  private telemetryTimer: number | null = null;

  constructor(init: EngineInit) {
    this.stage = init.stage;
    this.blackoutEl = init.blackout;
    this.bridge = init.bridge;
    this.project = init.project;
    this.volume = clamp(init.project.settings.videoVolume, 0, 1);

    this.channels = [new VideoChannel(0, init.videos[0]), new VideoChannel(1, init.videos[1])];
    for (const ch of this.channels) {
      ch.onFrame = (info) => this.handleFrame(ch, info);
      ch.onEnded = () => this.handleEnded(ch);
      ch.onError = (message) => this.handleError(ch, message);
      ch.onPause = () => this.handleExternalPause(ch);
      ch.onPlay = () => this.handleExternalPlay(ch);
    }

    this.audio = new VideoAudio(
      [init.videos[0], init.videos[1]],
      {
        enabled: init.project.settings.audioLeveling,
        volume: this.volume,
        muted: this.muted,
      },
    );
    this.applyLayers();
    this.applyVolume();
    this.setupMediaSession();
  }

  // ───────────────────────── Инициализация ─────────────────────────

  async init(session: SessionState): Promise<void> {
    this.tickTimer = window.setInterval(this.tick, TICK_MS);
    this.telemetryTimer = window.setInterval(this.telemetryTick, TELEMETRY_FAST_MS);
    this.recomputePauses();
    const video = this.project.video;
    if (video) {
      await this.loadVideoBody(video.path, {
        position: session.position,
        status: session.status,
        activePauseId: session.activePauseId,
        resumeTarget: session.resumeTarget ?? null,
        holdFrameTime: session.holdFrameTime ?? null,
      });
    } else {
      this.status = 'idle';
      this.emit();
    }
    this.emitEvent({ type: 'ready' });
  }

  dispose(): void {
    this.disposed = true;
    if (this.tickTimer !== null) clearInterval(this.tickTimer);
    if (this.telemetryTimer !== null) clearInterval(this.telemetryTimer);
    this.clearTestTimer();
    this.music.dispose();
    this.audio.dispose();
    for (const ch of this.channels) ch.dispose();
  }

  // ───────────────────────── Проект ─────────────────────────

  setProject(project: Project): void {
    if (this.disposed) return;
    const prev = this.project;
    this.project = project;
    this.recomputePauses();
    this.audio.setEnabled(project.settings.audioLeveling);

    const active = this.activePause;
    if (active) {
      const now = this.pauses.find((x) => x.id === active.id);
      if (!now) {
        void this.exitPause();
      } else {
        this.activePause = now;
        if (now.musicId !== active.musicId) this.startPauseMusic(now);
        else if (now.volume !== active.volume) this.music.setVolume(now.volume);
        // Выбранная точка продолжения могла оказаться внутри изменившейся паузы,
        // а при выключенной настройке она больше не применяется.
        if (this.holdTarget !== null) this.holdTarget = this.holdMode ? this.resolveTarget(this.holdTarget, 'absolute') : null;
        if (this.resume.key !== now.id || this.resume.position !== this.resumeTargetFor(now)) this.startResumePrep();
      }
    }

    // Ручная пауза с удержанием: список пауз мог измениться, а при выключенной
    // настройке удержание больше не применяется — выбранная точка сразу
    // показывается зрителям.
    if (!this.activePause && this.status === 'paused' && this.holdTarget !== null) {
      if (!this.holdMode) {
        void this.seek(this.holdTarget, 'absolute', false);
      } else {
        this.holdTarget = this.resolveTarget(this.holdTarget, 'absolute');
        if (this.resume.key !== MANUAL_HOLD || this.resume.position !== this.holdTarget) this.startResumePrep();
      }
    }

    const prevVideo = prev.video?.path ?? null;
    const nextVideo = project.video?.path ?? null;
    if (prevVideo !== nextVideo) {
      if (nextVideo) {
        void this.loadVideo(nextVideo, {
          position: this.currentPosition(),
          status: this.sessionStatus(),
          activePauseId: this.activePause?.id ?? null,
          resumeTarget: this.holdTarget,
          holdFrameTime: this.holdFrameTime,
        });
      } else {
        void this.unloadVideo();
      }
    } else {
      this.recomputeNext();
      if (this.status === 'ended') this.applyEndBehavior();
      this.emit();
    }
  }

  // ───────────────────────── Команды ─────────────────────────

  async handleCommand(cmd: PlayerCommand): Promise<CommandResult> {
    if (this.disposed) return { ok: false, error: 'Плеер остановлен' };
    const entry = this.trace(cmd.type);
    const finish = (result: CommandResult): CommandResult => {
      entry.after = this.status;
      entry.pos = Number(this.currentPosition().toFixed(3));
      entry.ok = result.ok;
      entry.error = result.ok ? null : (result.error ?? null);
      return result;
    };
    try {
      return finish(await this.runCommand(cmd));
    } catch (e) {
      this.logError(`command:${(cmd as { type: string }).type}`, e);
      return finish({ ok: false, error: errorText(e) });
    }
  }

  /** Запись в журнал команд и событий автомата (для диагностики и тестов). */
  private trace(type: string): CommandTraceEntry {
    const entry: CommandTraceEntry = {
      at: Math.round(performance.now()),
      type,
      before: this.status,
      after: this.status,
      pos: Number(this.currentPosition().toFixed(3)),
      ok: null,
      error: null,
      note: null,
    };
    this.commandLog.push(entry);
    if (this.commandLog.length > 80) this.commandLog.shift();
    return entry;
  }

  private async runCommand(cmd: PlayerCommand): Promise<CommandResult> {
    try {
      switch (cmd.type) {
        case 'play':
          return await this.play();
        case 'pause':
          return await this.pause();
        case 'toggle':
          return await this.toggle();
        case 'continue':
          return await this.continue();
        case 'stopMusic':
          return await this.stopMusic();
        case 'seek':
          return await this.seek(cmd.time, cmd.mode ?? 'absolute', cmd.play);
        case 'skip': {
          const position = this.currentPosition();
          return await this.seek(position + cmd.delta, cmd.delta >= 0 ? 'forward' : 'backward');
        }
        case 'gotoPause':
          return await this.gotoPause(cmd.pauseId, cmd.edge, cmd.activate ?? false);
        case 'nextPause':
          return await this.jumpPause(1);
        case 'prevPause':
          return await this.jumpPause(-1);
        case 'restart':
          return await this.seek(0, 'absolute', true);
        case 'resetPosition':
          return await this.seek(0, 'absolute', false);
        case 'stepFrame':
          return await this.seek(this.currentPosition() + cmd.delta * this.frameDur, 'absolute');
        case 'startTest':
          return await this.startTest(cmd.pauseId);
        case 'cancelTest':
          return await this.cancelTest();
        case 'setMarkupMode':
          return await this.setMarkupMode(cmd.on);
        case 'setVolume':
          this.volume = clamp(cmd.volume, 0, 1);
          this.applyVolume();
          this.emit();
          return { ok: true };
        case 'setMuted':
          this.muted = cmd.muted;
          this.applyVolume();
          this.emit();
          return { ok: true };
        case 'reload':
          return await this.reload();
        default:
          return { ok: false, error: 'Неизвестная команда' };
      }
    } catch (e) {
      this.logError(`command:${(cmd as { type: string }).type}`, e);
      return { ok: false, error: errorText(e) };
    }
  }

  private play(): Promise<CommandResult> {
    return this.enqueue(async () => {
      if (this.status === 'playing' || this.status === 'resuming') return { ok: true };
      if (this.status === 'pauseActive' || this.status === 'pausing') {
        return { ok: false, error: 'Активна пауза — нажмите «Продолжить»' };
      }
      if (this.status === 'ended') return this.seekBody(0, 'absolute', true);
      return this.playBody();
    });
  }

  private pause(): Promise<CommandResult> {
    return this.enqueue(async () => {
      if (this.status === 'resuming') {
        this.cancelResume();
        return { ok: true };
      }
      return this.pauseBody();
    });
  }

  private toggle(): Promise<CommandResult> {
    return this.enqueue(async () => {
      switch (this.status) {
        case 'playing':
          return this.pauseBody();
        case 'paused':
          return this.playBody();
        case 'ended':
          return this.seekBody(0, 'absolute', true);
        case 'pauseActive':
        case 'pausing':
        case 'resuming':
          return this.continueBody();
        default:
          return { ok: false, error: 'Видео не готово' };
      }
    });
  }

  private continue(): Promise<CommandResult> {
    return this.enqueue(() => this.continueBody());
  }

  private stopMusic(): Promise<CommandResult> {
    return this.enqueue(async () => {
      if (!this.music.isActive()) return { ok: false, error: 'Музыка не воспроизводится' };
      const pauseId = this.activePause?.id ?? null;
      await this.music.stopNow(0.08);
      this.emit();
      this.emitEvent({ type: 'musicStopped', pauseId });
      return { ok: true };
    });
  }

  private seek(time: number, intent: SeekIntent, play?: boolean): Promise<CommandResult> {
    return this.enqueue(() => this.seekBody(time, intent, play));
  }

  private gotoPause(pauseId: string, edge: 'start' | 'end', activate: boolean): Promise<CommandResult> {
    return this.enqueue(async () => {
      const p = this.pauses.find((x) => x.id === pauseId);
      if (!p) return { ok: false, error: 'Пауза не найдена' };
      if (edge === 'end') return this.seekBody(p.end, 'forward');
      if (!activate) return this.seekBody(p.start, 'backward');
      return this.activatePauseBody(p);
    });
  }

  private jumpPause(dir: 1 | -1): Promise<CommandResult> {
    return this.enqueue(async () => {
      const p = dir === 1 ? this.nextPause : findPrevPause(this.pauses, this.currentPosition());
      if (!p) {
        if (dir === -1) return this.seekBody(0, 'absolute');
        return { ok: false, error: 'Следующей паузы нет' };
      }
      return this.seekBody(preRollPosition(this.pauses, p), 'absolute');
    });
  }

  private startTest(pauseId: string): Promise<CommandResult> {
    return this.enqueue(() => this.startTestBody(pauseId));
  }

  private cancelTest(): Promise<CommandResult> {
    return this.enqueue(() => this.cancelTestBody());
  }

  private setMarkupMode(on: boolean): Promise<CommandResult> {
    return this.enqueue(async () => {
      if (this.markupMode === on) return { ok: true };
      this.markupMode = on;
      this.opToken++;
      this.resetStandby();
      if (!on) {
        const hit = findPauseAt(this.pauses, this.currentPosition());
        if (hit) return this.seekBody(hit.end, 'forward');
      }
      this.recomputeNext();
      this.emit();
      return { ok: true };
    });
  }

  private reload(): Promise<CommandResult> {
    return this.enqueue(async () => {
      if (!this.videoPath) return { ok: false, error: 'Видео не выбрано' };
      const restore: RestoreState = {
        position: this.currentPosition(),
        status: this.sessionStatus(),
        activePauseId: this.activePause?.id ?? null,
        resumeTarget: this.holdTarget,
        holdFrameTime: this.holdFrameTime,
      };
      return this.loadVideoBody(this.videoPath, restore);
    });
  }

  // ───────────────────────── Тела команд (выполняются в очереди) ─────────────────────────

  private async playBody(): Promise<CommandResult> {
    if (this.status === 'loading' || this.status === 'idle') return { ok: false, error: 'Видео не готово' };
    if (this.status === 'error') return { ok: false, error: this.videoError ?? 'Ошибка видео' };
    if (this.status === 'playing' || this.status === 'resuming') return { ok: true };
    if (this.status === 'pauseActive' || this.status === 'pausing') {
      return { ok: false, error: 'Активна пауза — нажмите «Продолжить»' };
    }
    // Ручная пауза с удержанием: зрители видят кадр остановки, поэтому сначала
    // выполняется переход на выбранную точку.
    if (this.holdTarget !== null) return this.playFromHold();
    this.busy++;
    try {
      this.setBlackout(false);
      this.resetFrameHistory();
      this.stopPending = false;
      // Состояние «воспроизводится» выставляется до запуска элемента: расписание
      // пауз должно сработать на первом же показанном кадре, не дожидаясь,
      // пока браузер подтвердит старт воспроизведения (это занимает несколько
      // кадров, за которые видео успело бы уйти за начало паузы).
      this.status = 'playing';
      this.recomputeNext();
      this.preloadNextMusic();
      this.emit();
      await this.prepareAudio();
      try {
        await this.playTop();
      } catch (e) {
        // Запуск мог быть прерван остановкой на паузе — тогда паузой занимается triggerPause.
        if (!this.pauseRequested) throw e;
      }
      return { ok: true };
    } catch (e) {
      this.status = 'paused';
      this.emit();
      return { ok: false, error: playErrorText(e) };
    } finally {
      this.busy--;
    }
  }

  private pauseBody(): CommandResult {
    if (this.status !== 'playing') return { ok: false, error: 'Видео не воспроизводится' };
    this.top.pause();
    this.status = 'paused';
    this.emit();
    return { ok: true };
  }

  private async continueBody(): Promise<CommandResult> {
    const p = this.activePause;
    if (!p || (this.status !== 'pauseActive' && this.status !== 'pausing')) {
      return { ok: false, error: 'Нет активной паузы' };
    }
    // Повторное нажатие «Продолжить» во время затухания музыки игнорируется.
    if ((this.status as EngineStatus) === 'resuming') return { ok: true };
    this.status = 'resuming';
    const token = ++this.resumeToken;
    this.emit();
    const fade = this.music.isActive() ? p.fadeOut : 0;
    void this.music
      .fadeOutAndStop(fade)
      .then(() => this.finishResume(p, token))
      .catch((e) => this.logError('resume', e));
    return { ok: true };
  }

  /** Отмена начатого продолжения: пауза остаётся активной, музыка включается заново. */
  private cancelResume(): void {
    const p = this.activePause;
    this.resumeToken++;
    this.status = 'pauseActive';
    void this.music
      .stopNow(0.06)
      .then(() => {
        if (this.status === 'pauseActive' && p && this.activePause?.id === p.id) this.startPauseMusic(p);
      })
      .catch((e) => this.logError('cancelResume', e));
    this.emit();
    this.emitEvent({ type: 'resumeCancelled', pauseId: p?.id ?? '' });
  }

  private finishResume(p: PauseItem, token: number): Promise<void> {
    return this.enqueue(async () => {
      if (this.disposed || token !== this.resumeToken || this.activePause?.id !== p.id || this.status !== 'resuming') return;
      this.busy++;
      try {
        const cur = this.activePause ?? p;
        const stale = (): boolean => this.disposed || token !== this.resumeToken || this.status !== 'resuming' || this.activePause?.id !== p.id;
        // Дожидаемся фоновой подготовки резервного элемента, чтобы не искать
        // кадр одновременно с ней.
        this.resumePrepWanted = false;
        await this.resumePrepPromise;
        if (stale()) return;
        const target = this.resumeTargetFor(cur);
        let ok = this.resume.key === p.id && this.resume.ready && this.resume.position === target;
        let frameTime: number | null = ok ? this.resume.frameTime : null;
        // Пока идёт переход, фоновая подготовка не трогает резервный элемент.
        this.resumeBusy = true;
        try {
          if (ok) {
            this.swap();
          } else {
            const ft = await this.seekToResumePoint(this.idle, target, 6000);
            if (stale()) return;
            if (ft !== null) {
              this.resume.frameTime = ft;
              this.swap();
              ok = true;
              frameTime = ft;
            } else {
              // Резервный элемент не справился — переходим на текущем, чтобы
              // пропущенный участок всё равно не был показан.
              const ft2 = await this.seekToResumePoint(this.top, target, 6000);
              if (stale()) return;
              ok = ft2 !== null;
              frameTime = ft2;
            }
          }
        } finally {
          this.resumeBusy = false;
        }
        const from = cur.start;
        this.lastResumeFrameTime = frameTime ?? this.top.frame.mediaTime;
        this.activePause = null;
        this.holdFrameTime = null;
        this.holdTarget = null;
        this.resetStandby();
        this.resetResume();
        if (!ok) {
          this.status = 'paused';
          this.recomputeNext();
          this.emit();
          this.emitEvent({ type: 'warning', message: 'Не удалось перейти к точке продолжения — видео остановлено на паузе' });
          return;
        }
        this.status = 'playing';
        this.resetFrameHistory();
        this.recomputeNext();
        this.emit();
        this.emitEvent({ type: 'pauseResumed', pauseId: p.id, from, to: target, frameTime: this.lastResumeFrameTime });
        if (this.test?.pauseId === p.id) this.setTestPhase('resumed');
        await this.prepareAudio();
        try {
          await this.playTop();
        } catch (e) {
          // Запуск мог быть прерван остановкой на следующей паузе.
          if (!this.pauseRequested) {
            this.status = 'paused';
            this.emit();
            this.logError('resumePlay', e);
            return;
          }
        }
        this.recomputeNext();
        this.preloadNextMusic();
        this.emit();
      } finally {
        this.busy--;
      }
    }).catch((e) => this.logError('finishResume', e));
  }

  private async seekBody(time: number, intent: SeekIntent, play?: boolean, opts: { leavePause?: boolean } = {}): Promise<CommandResult> {
    if (!this.videoPath || this.status === 'loading' || this.status === 'idle') {
      return { ok: false, error: 'Видео не загружено' };
    }
    if (this.status === 'error') return { ok: false, error: this.videoError ?? 'Ошибка видео' };

    const inPause = this.status === 'pauseActive' || this.status === 'pausing' || this.status === 'resuming';
    // Режим удержания: пауза не снимается, зрители продолжают видеть кадр
    // остановки, а перемотка меняет только точку продолжения. Ручная пауза
    // удерживается так же, как пауза из списка; исключение — тест паузы, который
    // должен показать переход сразу.
    const listHold = inPause && this.holdMode && !opts.leavePause && this.activePause !== null;
    const manualHold = this.status === 'paused' && this.holdMode && !opts.leavePause && this.test === null;
    if (listHold || manualHold) return this.holdSeekBody(time, intent);

    const wasPlaying = this.status === 'playing';
    this.opToken++;
    this.resumeToken++;
    this.resumePrepWanted = false;
    this.holdTarget = null;
    this.holdFrameTime = null;
    if (inPause) {
      void this.music.stopNow(0.12).catch(() => undefined);
      this.activePause = null;
    }

    const target = this.resolveTarget(time, intent);
    // Переход ровно на конец паузы должен показать первый кадр после неё,
    // а не последний кадр паузы (сетка кадров может быть не выровнена по границе).
    const boundary = this.pauses.find((p) => Math.abs(p.end - target) < 1e-6)?.end ?? null;

    this.busy++;
    const top = this.top;
    try {
      this.seeking = true;
      this.setBlackout(false);
      top.pause();
      const ok =
        boundary !== null
          ? (await this.seekAfterBoundary(top, boundary, 10000, Math.max(0.3, this.guardDur * 2))) !== null
          : await top.seek(target, 10000);
      this.resetStandby();
      this.resetResume();
      this.resetFrameHistory();
      this.seeking = false;
      this.reportedPosition = top.currentTime;
      this.recomputeNext();
      const shouldPlay = play ?? wasPlaying;
      if (shouldPlay) {
        this.status = 'playing';
        this.preloadNextMusic();
        await this.prepareAudio();
        try {
          await this.playTop();
        } catch (e) {
          // Запуск мог быть прерван остановкой на паузе, начало которой совпало
          // с точкой перехода, — тогда паузой занимается triggerPause.
          if (!this.pauseRequested) {
            this.status = 'paused';
            this.emit();
            return { ok: false, error: playErrorText(e) };
          }
        }
      } else {
        this.status = 'paused';
      }
      this.emit();
      return ok ? { ok: true } : { ok: false, error: 'Не удалось перейти на указанную позицию' };
    } finally {
      this.busy--;
      this.seeking = false;
    }
  }

  /**
   * Перемотка во время паузы в режиме удержания кадра: зрители продолжают
   * видеть кадр остановки, меняется только точка, с которой продолжится показ.
   */
  private async holdSeekBody(time: number, intent: SeekIntent): Promise<CommandResult> {
    const target = this.resolveTarget(time, intent);
    if (this.status === 'resuming') this.cancelResume();
    // При ручной паузе кадр, который видят зрители, запоминается в момент
    // первого сдвига точки продолжения.
    if (!this.activePause && this.holdFrameTime === null) {
      const top = this.top;
      this.holdFrameTime = top.frameCurrent ? top.frame.mediaTime : top.currentTime;
    }
    this.holdTarget = target;
    this.reportedPosition = target;
    this.recomputeNext();
    this.startResumePrep();
    this.emit();
    return { ok: true };
  }

  /**
   * Запуск после ручной паузы с удержанием кадра: зрители до сих пор видят
   * кадр остановки, поэтому сначала выполняется переход на выбранную точку
   * (по возможности на уже подготовленном резервном элементе), и только затем
   * начинается воспроизведение.
   */
  private async playFromHold(): Promise<CommandResult> {
    const target = this.holdTarget;
    const from = this.holdFrameTime ?? this.top.frame.mediaTime;
    const stale = (): boolean => this.disposed || this.status !== 'paused' || this.holdTarget === null || this.activePause !== null;
    this.busy++;
    try {
      // Дожидаемся фоновой подготовки резервного элемента, чтобы не искать
      // кадр одновременно с ней.
      this.resumePrepWanted = false;
      await this.resumePrepPromise;
      if (stale() || target === null) return { ok: false, error: 'Удержание кадра отменено' };
      let ok = this.resume.key === MANUAL_HOLD && this.resume.ready && this.resume.position === target;
      let frameTime: number | null = ok ? this.resume.frameTime : null;
      // Пока идёт переход, фоновая подготовка не трогает резервный элемент.
      this.resumeBusy = true;
      try {
        if (ok) {
          this.swap();
        } else {
          const ft = await this.seekToResumePoint(this.idle, target, 6000);
          if (stale()) return { ok: false, error: 'Удержание кадра отменено' };
          if (ft !== null) {
            this.resume.frameTime = ft;
            this.swap();
            ok = true;
            frameTime = ft;
          } else {
            // Резервный элемент не справился — переходим на текущем.
            const ft2 = await this.seekToResumePoint(this.top, target, 6000);
            if (stale()) return { ok: false, error: 'Удержание кадра отменено' };
            ok = ft2 !== null;
            frameTime = ft2;
          }
        }
      } finally {
        this.resumeBusy = false;
      }
      this.lastResumeFrameTime = frameTime ?? this.top.frame.mediaTime;
      this.holdTarget = null;
      this.holdFrameTime = null;
      this.resetStandby();
      this.resetResume();
      if (!ok) {
        this.status = 'paused';
        this.recomputeNext();
        this.emit();
        this.emitEvent({ type: 'warning', message: 'Не удалось перейти к выбранной точке — видео остановлено на паузе' });
        return { ok: false, error: 'Не удалось перейти к выбранной точке' };
      }
      this.status = 'playing';
      this.resetFrameHistory();
      this.stopPending = false;
      this.recomputeNext();
      this.emit();
      this.emitEvent({ type: 'holdResumed', from, to: target, frameTime: this.lastResumeFrameTime });
      await this.prepareAudio();
      try {
        await this.playTop();
      } catch (e) {
        // Запуск мог быть прерван остановкой на паузе, начало которой совпало
        // с точкой перехода, — тогда паузой занимается triggerPause.
        if (!this.pauseRequested) throw e;
      }
      this.recomputeNext();
      this.preloadNextMusic();
      this.emit();
      return { ok: true };
    } catch (e) {
      this.status = 'paused';
      this.emit();
      this.logError('playFromHold', e);
      return { ok: false, error: playErrorText(e) };
    } finally {
      this.busy--;
    }
  }

  private async activatePauseBody(p: PauseItem): Promise<CommandResult> {
    if (!this.videoPath || this.status === 'loading' || this.status === 'idle') {
      return { ok: false, error: 'Видео не загружено' };
    }
    if (this.status === 'error') return { ok: false, error: this.videoError ?? 'Ошибка видео' };
    this.opToken++;
    this.resumeToken++;
    this.resumePrepWanted = false;
    this.holdTarget = null;
    void this.music.stopNow(0.1).catch(() => undefined);
    this.busy++;
    const top = this.top;
    try {
      this.seeking = true;
      this.setBlackout(false);
      top.pause();
      const ft = await top.seekToFrame(p.start + FRAME_SEEK_EPS, 10000, Math.max(0.3, this.guardDur * 2), this.frameDur);
      this.resetStandby();
      this.resetResume();
      this.resetFrameHistory();
      this.seeking = false;
      this.reportedPosition = top.currentTime;
      this.activePause = p;
      this.holdFrameTime = ft ?? top.frame.mediaTime;
      this.status = 'pauseActive';
      this.recomputeNext();
      this.startPauseMusic(p);
      this.emit();
      this.emitEvent({ type: 'pauseTriggered', pauseId: p.id, frameTime: this.holdFrameTime, exactFrame: ft !== null, musicError: null });
      if (this.test?.pauseId === p.id) this.setTestPhase('pause');
      this.startResumePrep();
      return { ok: true };
    } finally {
      this.busy--;
      this.seeking = false;
    }
  }

  private exitPause(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.activePause) return;
      this.opToken++;
      this.resumeToken++;
      this.resumePrepWanted = false;
      void this.music.stopNow(0.1).catch(() => undefined);
      this.activePause = null;
      this.holdFrameTime = null;
      this.holdTarget = null;
      this.resetResume();
      this.status = 'paused';
      this.recomputeNext();
      this.emit();
    }).catch((e) => this.logError('exitPause', e));
  }

  private loadVideo(path: string, restore: RestoreState): Promise<CommandResult> {
    return this.enqueue(() => this.loadVideoBody(path, restore)).catch((e) => {
      this.logError('loadVideo', e);
      return { ok: false, error: errorText(e) };
    });
  }

  private async loadVideoBody(path: string, restore: RestoreState): Promise<CommandResult> {
    this.opToken++;
    this.resumeToken++;
    this.resumePrepWanted = false;
    this.holdTarget = null;
    this.music.cancel();
    this.clearTestTimer();
    this.test = null;
    this.activePause = null;
    this.holdFrameTime = null;
    this.lastResumeFrameTime = null;
    this.resetStandby();
    this.resetResume();
    this.resetFrameHistory();
    this.status = 'loading';
    this.videoError = null;
    this.setBlackout(false);
    this.videoPath = path;
    this.duration = 0;
    this.reportedPosition = 0;
    this.recomputePauses();
    this.emit();
    this.busy++;
    try {
      const url = mediaUrl(path);
      const [okTop] = await Promise.all([this.top.load(url), this.idle.load(url)]);
      const top = this.top;
      const err = top.errorMessage;
      if (!okTop || err) {
        this.status = 'error';
        this.videoError = err ?? 'Не удалось открыть видеофайл. Проверьте, что файл существует и поддерживается.';
        this.emit();
        this.emitEvent({ type: 'videoError', message: this.videoError });
        return { ok: false, error: this.videoError };
      }
      this.duration = top.duration;
      this.recomputePauses();
      this.applyVolume();

      const pause = restore.activePauseId ? (this.pauses.find((x) => x.id === restore.activePauseId) ?? null) : null;
      // Ручная пауза с удержанием: на экране зала должен остаться кадр остановки,
      // а выбранная оператором точка продолжения — лечь в резервный элемент.
      const holdFrame =
        !pause && this.holdMode && restore.status === 'paused' && restore.resumeTarget != null && restore.holdFrameTime != null ? restore.holdFrameTime : null;
      let position = this.duration > 0 ? clamp(restore.position, 0, this.duration) : Math.max(0, restore.position);
      if (pause) position = pause.start + FRAME_SEEK_EPS;
      else if (holdFrame !== null) position = this.duration > 0 ? clamp(holdFrame, 0, this.duration) : Math.max(0, holdFrame);
      else if (restore.status === 'ended' && this.duration > 0) position = Math.max(0, this.duration - 0.001);
      const tolerance = Math.max(0.3, this.guardDur * 2);
      const idlePosition = holdFrame !== null && restore.resumeTarget != null ? restore.resumeTarget : position;
      await Promise.all([top.seekToFrame(position, 20000, tolerance, this.frameDur), this.idle.seek(idlePosition, 20000)]);
      this.reportedPosition = top.currentTime;
      this.resetFrameHistory();

      if (pause) {
        this.activePause = pause;
        this.status = 'pauseActive';
        this.holdFrameTime = top.frame.mediaTime;
        if (this.holdMode && restore.resumeTarget != null) this.holdTarget = this.resolveTarget(restore.resumeTarget, 'absolute');
        this.startPauseMusic(pause);
        this.startResumePrep();
      } else if (holdFrame !== null && restore.resumeTarget != null) {
        this.status = 'paused';
        this.holdFrameTime = top.frame.mediaTime;
        this.holdTarget = this.resolveTarget(restore.resumeTarget, 'absolute');
        this.reportedPosition = this.holdTarget;
        this.startResumePrep();
      } else if (restore.status === 'playing') {
        // Сеанс сохранён во время воспроизведения — показ продолжается сам.
        this.status = 'playing';
        await this.prepareAudio();
        try {
          await this.playTop();
        } catch (e) {
          this.status = 'paused';
          this.logError('restorePlay', e);
          this.emitEvent({ type: 'warning', message: 'Не удалось запустить видео автоматически — нажмите «Play»' });
        }
      } else if (restore.status === 'ended') {
        this.status = 'ended';
        this.applyEndBehavior();
      } else {
        this.status = 'paused';
      }
      this.recomputeNext();
      this.preloadNextMusic();
      this.emit();
      this.emitEvent({ type: 'loaded', duration: this.duration });
      this.emitEvent({ type: 'restored', status: this.status, position: this.currentPosition() });
      return { ok: true };
    } finally {
      this.busy--;
    }
  }

  private unloadVideo(): Promise<void> {
    return this.enqueue(async () => {
      this.opToken++;
      this.resumeToken++;
      this.resumePrepWanted = false;
      this.holdTarget = null;
      this.music.cancel();
      this.clearTestTimer();
      this.test = null;
      this.activePause = null;
      this.holdFrameTime = null;
      this.lastResumeFrameTime = null;
      this.resetStandby();
      this.resetResume();
      for (const ch of this.channels) ch.unload();
      this.videoPath = null;
      this.duration = 0;
      this.reportedPosition = 0;
      this.videoError = null;
      this.status = 'idle';
      this.setBlackout(false);
      this.recomputePauses();
      this.recomputeNext();
      this.emit();
    }).catch((e) => this.logError('unloadVideo', e));
  }

  // ───────────────────────── Тестовый режим ─────────────────────────

  private async startTestBody(pauseId: string): Promise<CommandResult> {
    const p = this.pauses.find((x) => x.id === pauseId);
    if (!p) return { ok: false, error: 'Пауза не найдена' };
    if (this.activePause) return { ok: false, error: 'Сначала завершите активную паузу' };
    if (!this.videoPath || this.status === 'loading' || this.status === 'idle' || this.status === 'error') {
      return { ok: false, error: 'Видео не загружено' };
    }
    this.clearTestTimer();
    const savedPosition = this.currentPosition();
    this.test = { pauseId, phase: 'seek', savedPosition, remaining: null, timer: null };
    this.emit();
    this.emitEvent({ type: 'testPhase', pauseId, phase: 'seek' });
    const start = testStartPosition(this.pauses, p);
    const result = await this.seekBody(start, 'absolute', true);
    if (this.test?.pauseId !== pauseId) return result;
    if (!result.ok) {
      this.test = null;
      this.emit();
      return result;
    }
    this.setTestPhase('playing');
    return result;
  }

  private async cancelTestBody(): Promise<CommandResult> {
    const t = this.test;
    if (!t) return { ok: true };
    this.clearTestTimer();
    this.test = null;
    // Выход из теста всегда снимает паузу — даже в режиме удержания кадра.
    const result = await this.seekBody(t.savedPosition, 'absolute', false, { leavePause: true });
    this.emit();
    this.emitEvent({ type: 'testFinished', pauseId: t.pauseId, restoredPosition: this.currentPosition() });
    return result;
  }

  private setTestPhase(phase: TestPhase): void {
    const t = this.test;
    if (!t) return;
    t.phase = phase;
    if (phase === 'resumed') {
      t.remaining = TEST_AUTO_FINISH;
      this.clearTestTimer();
      t.timer = window.setInterval(() => {
        if (this.test !== t) return;
        t.remaining = Math.max(0, (t.remaining ?? 0) - 1);
        this.emit();
        if (t.remaining <= 0) void this.cancelTest();
      }, 1000);
    }
    this.emit();
    this.emitEvent({ type: 'testPhase', pauseId: t.pauseId, phase });
  }

  private clearTestTimer(): void {
    if (this.test?.timer !== null && this.test?.timer !== undefined) {
      clearInterval(this.test.timer);
      this.test.timer = null;
    }
  }

  // ───────────────────────── Расписание пауз ─────────────────────────

  private tick = (): void => {
    // Расписание работает сразу после запуска воспроизведения; переходы
    // (this.seeking) и остальные состояния автомата его не касаются.
    if (this.disposed || this.status !== 'playing' || this.seeking) return;
    const now = performance.now();
    if (this.lastTickAt > 0) {
      const gap = now - this.lastTickAt;
      if (gap > this.tickGapMax) this.tickGapMax = gap;
      if (gap > 40) {
        this.tickGaps.push({ at: Math.round(now), gap: Math.round(gap) });
        if (this.tickGaps.length > 40) this.tickGaps.shift();
      }
    }
    this.lastTickAt = now;
    const p = this.nextPause;
    if (!p || this.markupMode) return;
    const top = this.top;
    const dist = p.start - top.currentTime;

    // Заранее готовим точный кадр начала паузы на резервном элементе.
    const st = this.standby;
    const needsPrep = st.targetId !== p.id || (!st.ready && !st.preparing && now - st.failedAt > 1000);
    if (dist <= this.lookahead && needsPrep && !st.preparing) {
      void this.prepareStandby(p, false);
    }

    // Точка остановки определяется по кадру, который реально выведен на экран.
    // Как только на экране оказывается кадр, непосредственно предшествующий
    // целевому (началу паузы), активный элемент останавливается и в том же
    // цикле отрисовки слои переключаются на резервный элемент с точным кадром.
    // Поэтому целевой кадр и всё, что после него, не попадают на экран даже
    // при задержке декодирования, а перед паузой нет пропуска кадров.
    const target = st.targetId === p.id && st.frameTime !== null ? st.frameTime : p.start;
    const frameMs = this.frameDur * 1000;
    const lead = this.currentLead();
    // Кадр пригоден для решения, только если он относится к текущей позиции
    // (после перехода старый кадр игнорируется) и был показан недавно.
    const frameFresh = top.frameCurrent && now - top.frame.at < 500;
    if (frameFresh) {
      if (top.frame.mediaTime < target - this.frameDur * lead - TRIGGER_SLACK) {
        // Кадр ещё далеко от точки остановки. Но если следующий кадр задерживается,
        // а медиа-часы уже подошли к цели, элемент останавливается сразу: после
        // задержки декодер показывает сразу несколько кадров и может «перепрыгнуть»
        // через начало паузы.
        const overdue = now - top.frame.at - frameMs;
        if (overdue > Math.max(STALL_MIN_MS, frameMs * 0.5) && top.currentTime >= target - this.frameDur * STALL_LEAD - TRIGGER_SLACK) {
          this.stopForPause(
            p,
            'stall',
            target,
            lead,
            `задержка кадра ${overdue.toFixed(0)} мс, часы ${top.currentTime.toFixed(4)} (цель ${target.toFixed(4)}, кадр ${top.frame.mediaTime.toFixed(4)}, запас ${lead.toFixed(2)} кадра)`,
          );
        }
        return;
      }
      this.stopForPause(
        p,
        'frame',
        target,
        lead,
        `по кадру ${top.frame.mediaTime.toFixed(4)} (цель ${target.toFixed(4)}, кадр показан ${(now - top.frame.at).toFixed(0)} мс назад, запас ${lead.toFixed(2)} кадра, шаг кадра ${frameMs.toFixed(1)} мс)`,
      );
      return;
    }
    // Кадров нет: сразу после перехода браузер может не сообщать о кадрах
    // несколько первых, а при скрытом окне или сбое композитора — не сообщать
    // вовсе. Тогда остановка выполняется по медиа-часам за один кадр до цели.
    if (top.currentTime >= target - this.frameDur - TRIGGER_SLACK) {
      this.stopForPause(
        p,
        'clock',
        target,
        lead,
        `по часам ${top.currentTime.toFixed(4)} (цель ${target.toFixed(4)}, кадров нет ${(now - Math.max(top.frame.at, top.frameSeekAt)).toFixed(0)} мс)`,
      );
    }
  };

  /** Остановка активного элемента расписанием (до постановки triggerPause в очередь). */
  private stopForPause(p: PauseItem, reason: StopReason, target: number, lead: number, note: string): void {
    if (this.stopPending) return;
    this.stopPending = true;
    this.pauseRequested = true;
    const top = this.top;
    this.lastStop = {
      reason,
      at: Math.round(performance.now()),
      pauseId: p.id,
      topIndex: this.topIndex,
      target,
      lead,
      frameDur: this.frameDur,
      frameTime: top.frame.mediaTime,
      frameAt: Math.round(top.frame.at),
      frameCurrent: top.frameCurrent,
      clock: top.currentTime,
    };
    top.pause();
    const entry = this.trace(`~stop:${p.id}`);
    entry.note = note;
    void this.triggerPause(p);
  }

  /**
   * Запас остановки в кадрах: чем больше недавние разрывы между показанными
   * кадрами, тем раньше останавливается элемент. При стабильном выводе запас
   * равен TRIGGER_LEAD и перед паузой нет пропущенных кадров.
   */
  private currentLead(): number {
    let worst = 0;
    for (const g of this.frameGaps) if (g > worst) worst = g;
    const ratio = worst / (this.frameDur * 1000);
    const extra = Math.min(MAX_EARLY_FRAMES, Math.max(0, Math.ceil(ratio - 1.2)));
    return TRIGGER_LEAD + extra;
  }

  private triggerPause(p: PauseItem): Promise<void> {
    return this.enqueue(async () => {
      const requested = this.pauseRequested;
      this.pauseRequested = false;
      this.stopPending = false;
      if (this.disposed || this.status !== 'playing' || this.activePause || this.seeking) return;
      if (this.markupMode || this.nextPause?.id !== p.id) {
        // Пауза отменена, пока команда ждала в очереди: видео уже остановлено,
        // поэтому переводим автомат в «на паузе», но только если элемент стоит.
        if (requested && this.top.paused) {
          this.status = 'paused';
          this.emit();
        }
        return;
      }
      this.trace(`~pause:${p.id}`);
      const token = this.opToken;
      const top = this.top;
      this.busy++;
      this.status = 'pausing';
      top.pause();
      this.activePause = p;
      this.holdFrameTime = null;
      this.emit();
      this.startPauseMusic(p);
      try {
        const exact = await this.prepareStandby(p, true);
        if (this.disposed || token !== this.opToken) return;
        if (exact) this.swap();
        else {
          this.emitEvent({
            type: 'warning',
            message: `Точный кадр паузы «${p.name || 'без названия'}» не удалось подготовить заранее — остановка выполнена на ближайшем кадре`,
          });
        }
        this.holdFrameTime = this.top.frame.mediaTime;
        this.status = 'pauseActive';
        this.recomputeNext();
        this.emit();
        this.emitEvent({
          type: 'pauseTriggered',
          pauseId: p.id,
          frameTime: this.holdFrameTime,
          exactFrame: exact,
          musicError: null,
        });
        if (this.test?.pauseId === p.id) this.setTestPhase('pause');
        this.startResumePrep();
      } finally {
        this.busy--;
      }
    }).catch((e) => this.logError('triggerPause', e));
  }

  private prepareStandby(p: PauseItem, urgent: boolean): Promise<boolean> {
    const st = this.standby;
    if (st.preparing && st.promise) {
      if (!urgent) return st.promise;
      return st.promise.then(() => (st.targetId === p.id && st.ready ? true : this.prepareStandby(p, true)));
    }
    if (st.targetId === p.id && st.ready) return Promise.resolve(true);

    const idle = this.idle;
    const token = this.opToken;
    st.targetId = p.id;
    st.ready = false;
    st.preparing = true;
    st.frameTime = null;
    const t0 = performance.now();
    const tolerance = Math.max(0.3, this.guardDur * 2);
    const promise = (async (): Promise<boolean> => {
      try {
        // Резервный элемент мог остаться занят подготовкой к продолжению паузы.
        await this.resumePrepPromise;
        const ft = await idle.seekToFrame(p.start + FRAME_SEEK_EPS, urgent ? 5000 : 10000, tolerance, this.frameDur);
        const ms = performance.now() - t0;
        if (this.disposed || token !== this.opToken) {
          st.preparing = false;
          st.targetId = null;
          st.ready = false;
          st.promise = null;
          return false;
        }
        st.preparing = false;
        st.promise = null;
        if (ft === null) {
          st.ready = false;
          st.failedAt = performance.now();
          return false;
        }
        st.ready = true;
        st.frameTime = ft;
        const need = (ms / 1000) * 2.5 + 1;
        if (need > this.lookahead) this.lookahead = clamp(need, MIN_LOOKAHEAD, MAX_LOOKAHEAD);
        if (ms > 2000) this.emitEvent({ type: 'standbyLate', pauseId: p.id, seekMs: Math.round(ms) });
        this.emit();
        return true;
      } catch (e) {
        st.preparing = false;
        st.ready = false;
        st.promise = null;
        this.logError('prepareStandby', e);
        return false;
      }
    })();
    st.promise = promise;
    return promise;
  }

  /**
   * Переход к первому кадру, метка которого не раньше границы (конец паузы).
   * Сетка кадров может быть не выровнена по границе: кадр, текущий на
   * границе + eps, может всё ещё лежать внутри паузы. Тогда шагаем вперёд
   * на половину длительности кадра, пока кадр не окажется за границей.
   * Возвращает метку показанного кадра либо null, если подтвердить кадр
   * не удалось — показывать кадр внутри паузы в этом случае нельзя.
   */
  private async seekAfterBoundary(channel: VideoChannel, boundary: number, timeoutMs: number, tolerance: number): Promise<number | null> {
    const deadline = performance.now() + timeoutMs;
    const step = this.frameDur / 2;
    let target = boundary + FRAME_SEEK_EPS;
    let ft = await channel.seekToFrame(target, timeoutMs, tolerance, this.frameDur);
    for (let i = 0; i < 16 && ft !== null && ft < boundary - 1e-4; i++) {
      const left = deadline - performance.now();
      if (left <= 0) break;
      target += step;
      ft = await channel.seekToFrame(target, left, tolerance, this.frameDur);
    }
    return ft !== null && ft >= boundary - 1e-4 ? ft : null;
  }

  /**
   * Готовит резервный элемент к точке продолжения (в фоне). Запросы не
   * накапливаются: пока идёт переход, запоминается только последняя цель.
   */
  private startResumePrep(): void {
    if (this.status !== 'pauseActive' && this.status !== 'pausing' && this.status !== 'paused') return;
    this.resumePrepWanted = true;
    if (this.resumePrepRunning) return;
    this.resumePrepRunning = true;
    this.resumePrepPromise = this.runResumePrep().finally(() => {
      this.resumePrepRunning = false;
    });
  }

  private async runResumePrep(): Promise<void> {
    while (this.resumePrepWanted && !this.disposed) {
      this.resumePrepWanted = false;
      const p = this.activePause;
      // Ручная пауза с удержанием: активной паузы нет, точка продолжения выбрана.
      const manual = (): boolean => !this.activePause && this.status === 'paused' && this.holdTarget !== null;
      // Во время остановки на паузе резервный элемент готовит точный кадр
      // начала паузы — подготовка продолжения ждёт конца остановки.
      if (p ? this.status !== 'pauseActive' : !manual()) return;
      // Идёт переход после «Продолжить» (возможно, уже отменённый).
      while (this.resumeBusy && !this.disposed) await new Promise<void>((resolve) => window.setTimeout(resolve, 15));
      if (this.disposed) return;
      if (p ? this.activePause?.id !== p.id : !manual()) return;
      if (!p) {
        // Резервный элемент мог остаться занят подготовкой кадра следующей паузы.
        const st = this.standby;
        if (st.preparing && st.promise) await st.promise;
        if (this.disposed || !manual()) return;
      }
      const target = p ? this.resumeTargetFor(p) : this.holdTarget;
      if (target === null) return;
      const token = this.opToken;
      const r = this.resume;
      r.key = p ? p.id : MANUAL_HOLD;
      r.position = target;
      r.ready = false;
      r.frameTime = null;
      let ft: number | null = null;
      try {
        ft = await this.seekToResumePoint(this.idle, target, 8000);
      } catch (e) {
        this.logError('prepareResume', e);
      }
      const outdated = p ? this.activePause?.id !== p.id || this.resumeTargetFor(p) !== target : !manual() || this.holdTarget !== target;
      if (this.disposed || token !== this.opToken || outdated) continue;
      r.ready = ft !== null;
      r.frameTime = ft;
      this.emit();
    }
  }

  /**
   * Переход элемента на точку продолжения. Для конца паузы это первый кадр
   * после неё: сетка кадров может быть не выровнена по границе.
   */
  private seekToResumePoint(channel: VideoChannel, target: number, timeoutMs: number): Promise<number | null> {
    const boundary = this.pauses.find((p) => Math.abs(p.end - target) < 1e-6)?.end ?? null;
    const tolerance = Math.max(0.3, this.guardDur * 2);
    return boundary !== null
      ? this.seekAfterBoundary(channel, boundary, timeoutMs, tolerance)
      : channel.seekToFrame(target, timeoutMs, tolerance, this.frameDur);
  }

  // ───────────────────────── Музыка ─────────────────────────

  private startPauseMusic(p: PauseItem): void {
    const track = p.musicId ? (this.project.tracks.find((t) => t.id === p.musicId) ?? null) : null;
    if (!track) {
      this.music.cancel();
      return;
    }
    void this.music
      .play({
        trackId: track.id,
        trackName: track.name,
        path: track.path,
        volume: p.volume,
        fadeIn: p.fadeIn,
        onLoop: (count) => {
          if (this.activePause?.id === p.id) this.emitEvent({ type: 'musicLoop', pauseId: p.id, count });
        },
        onError: (message) => {
          if (this.activePause?.id === p.id) {
            this.emitEvent({ type: 'musicError', pauseId: p.id, message });
            this.emit();
          }
        },
      })
      .catch((e) => this.logError('music', e));
  }

  private preloadNextMusic(): void {
    const p = this.nextPause;
    if (!p || !p.musicId) return;
    const track = this.project.tracks.find((t) => t.id === p.musicId);
    if (!track) return;
    const key = `${track.id}|${track.path}`;
    if (this.preloadedMusicKey === key) return;
    this.preloadedMusicKey = key;
    window.setTimeout(() => {
      if (this.disposed) return;
      void this.music.prepare(track.id, track.path).catch(() => undefined);
    }, 1500);
  }

  // ───────────────────────── События видеоэлементов ─────────────────────────

  private handleFrame(ch: VideoChannel, info: FrameInfo): void {
    if (ch.index !== this.topIndex) return;
    if (this.status === 'playing' && !this.seeking) {
      this.recordFrameDelta(info.mediaTime);
      const gap = this.lastFrameAt > 0 ? info.at - this.lastFrameAt : 0;
      this.lastFrameAt = info.at;
      if (gap > 0) {
        this.frameGaps.push(gap);
        if (this.frameGaps.length > GAP_WINDOW) this.frameGaps.shift();
      }
      this.frameLog.push({
        at: Math.round(info.at),
        t: Number(info.mediaTime.toFixed(4)),
        gap: Math.round(gap),
        clock: Number(ch.currentTime.toFixed(4)),
      });
      if (this.frameLog.length > 60) this.frameLog.shift();
      this.tick();
    }
  }

  private handleEnded(ch: VideoChannel): void {
    if (ch.index !== this.topIndex || this.busy > 0 || this.status !== 'playing') return;
    if (!ch.el.ended) return;
    this.status = 'ended';
    this.recomputeNext();
    this.applyEndBehavior();
    this.emit();
    this.emitEvent({ type: 'videoEnded' });
  }

  private handleError(ch: VideoChannel, message: string): void {
    if (this.status === 'loading' || this.status === 'idle') return;
    if (ch.index !== this.topIndex) {
      this.standby.ready = false;
      return;
    }
    this.opToken++;
    this.resumeToken++;
    this.resumePrepWanted = false;
    this.holdTarget = null;
    this.music.cancel();
    this.activePause = null;
    this.holdFrameTime = null;
    this.status = 'error';
    this.videoError = message;
    this.emit();
    this.emitEvent({ type: 'videoError', message });
  }

  private handleExternalPause(ch: VideoChannel): void {
    if (ch.index !== this.topIndex || this.busy > 0 || this.status !== 'playing') return;
    queueMicrotask(() => {
      if (this.status === 'playing' && this.busy === 0 && ch.el.paused && !ch.el.ended) {
        this.status = 'paused';
        this.emit();
      }
    });
  }

  private handleExternalPlay(ch: VideoChannel): void {
    if (ch.index !== this.topIndex || this.busy > 0 || this.status !== 'paused') return;
    queueMicrotask(() => {
      if (this.status === 'paused' && this.busy === 0 && !ch.el.paused) {
        this.status = 'playing';
        this.recomputeNext();
        this.emit();
      }
    });
  }

  // ───────────────────────── Вспомогательное ─────────────────────────

  private get top(): VideoChannel {
    return this.channels[this.topIndex];
  }

  private get idle(): VideoChannel {
    return this.channels[1 - this.topIndex];
  }

  /** Включено ли удержание кадра остановки во время паузы. */
  private get holdMode(): boolean {
    return this.project.settings.holdFrameOnPause;
  }

  /** Точка, с которой продолжится показ после «Продолжить». */
  private resumeTargetFor(p: PauseItem): number {
    return this.holdTarget !== null && this.activePause?.id === p.id ? this.holdTarget : p.end;
  }

  /** Позиция перехода с учётом границ видео и пропускаемых участков пауз. */
  private resolveTarget(time: number, intent: SeekIntent): number {
    let target = Number.isFinite(time) ? Math.max(0, time) : 0;
    if (this.duration > 0) target = Math.min(target, this.duration);
    if (!this.markupMode) target = resolveSeekTarget(this.pauses, target, intent, this.duration > 0 ? this.duration : null).position;
    return target;
  }

  private currentPosition(): number {
    // Во время паузы в режиме удержания текущей считается точка продолжения,
    // выбранная оператором: зрители в этот момент видят кадр остановки.
    if (this.holdTarget !== null) return this.holdTarget;
    if (this.videoPath && this.top.el.readyState >= HTMLMediaElement.HAVE_METADATA) {
      const t = this.top.currentTime;
      if (Number.isFinite(t)) return t;
    }
    return this.reportedPosition;
  }

  private sessionStatus(): SessionState['status'] {
    switch (this.status) {
      case 'playing':
      case 'pausing':
        return 'playing';
      case 'pauseActive':
      case 'resuming':
        return 'pauseActive';
      case 'ended':
        return 'ended';
      case 'error':
        return 'error';
      default:
        return 'paused';
    }
  }

  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const result = this.chain.then(task, task);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async playTop(): Promise<void> {
    const p = this.top.play();
    await Promise.race([
      p,
      sleep(8000).then(() => {
        throw new Error('Превышено время ожидания запуска видео');
      }),
    ]);
  }

  private swap(): void {
    this.topIndex = 1 - this.topIndex;
    this.applyLayers();
  }

  /**
   * Подготовка звука перед запуском видео. Сбой подготовки не отменяет показ:
   * звук пойдёт напрямую, без выравнивания громкости.
   */
  private async prepareAudio(): Promise<void> {
    if (!this.project.settings.audioLeveling) return;
    try {
      await this.audio.prepare();
    } catch (e) {
      this.logError('audio', e);
    }
  }

  private applyLayers(): void {
    this.channels[0].el.style.zIndex = this.topIndex === 0 ? '2' : '1';
    this.channels[1].el.style.zIndex = this.topIndex === 1 ? '2' : '1';
  }

  private applyVolume(): void {
    this.audio.setVolume(this.volume, this.muted);
  }

  private setBlackout(on: boolean): void {
    if (this.blackout === on) return;
    this.blackout = on;
    this.applyBlackout();
  }

  private applyBlackout(): void {
    this.blackoutEl.style.display = this.blackout ? 'block' : 'none';
  }

  private applyEndBehavior(): void {
    this.setBlackout(this.status === 'ended' && this.project.settings.endBehavior === 'black');
  }

  private resetStandby(): void {
    this.standby = { targetId: null, ready: false, preparing: false, frameTime: null, promise: null, failedAt: 0 };
  }

  private resetResume(): void {
    this.resume = { key: null, position: null, ready: false, frameTime: null };
  }

  private resetFrameHistory(): void {
    this.frameDeltas.length = 0;
    this.lastMediaTime = null;
    this.frameGaps.length = 0;
    this.lastFrameAt = 0;
    this.lastTickAt = 0;
  }

  private recordFrameDelta(mediaTime: number): void {
    const last = this.lastMediaTime;
    if (last !== null && mediaTime > last) {
      const d = mediaTime - last;
      if (d > 0.001 && d < 0.5) {
        this.frameDeltas.push(d);
        if (this.frameDeltas.length > 40) this.frameDeltas.shift();
        this.updateFrameDur();
      }
    }
    this.lastMediaTime = mediaTime;
  }

  private updateFrameDur(): void {
    const n = this.frameDeltas.length;
    if (n < 3) return;
    const sorted = [...this.frameDeltas].sort((a, b) => a - b);
    const q = (x: number): number => sorted[Math.min(n - 1, Math.max(0, Math.floor(n * x)))];
    // Длительность кадра — мода распределения интервалов: при постоянной частоте
    // кадров интервалы равны длительности кадра, а при пропусках — кратны ей.
    // Мода устойчива и к пропускам кадров, и к случайным коротким интервалам.
    const buckets = new Map<number, number[]>();
    for (const d of this.frameDeltas) {
      const key = Math.round(d * 1000);
      const list = buckets.get(key);
      if (list) list.push(d);
      else buckets.set(key, [d]);
    }
    let mode: number[] = [];
    for (const key of [...buckets.keys()].sort((a, b) => a - b)) {
      const list = buckets.get(key) as number[];
      if (list.length > mode.length) mode = list;
    }
    const ms = [...mode].sort((a, b) => a - b);
    this.frameDur = clamp(ms[Math.floor(ms.length / 2)], MIN_FRAME_DUR, MAX_FRAME_DUR);
    // Запас на переменную частоту кадров (используется только для допусков при поиске кадра).
    this.guardDur = clamp(Math.max(q(0.9), this.frameDur * 1.5), MIN_FRAME_DUR, MAX_FRAME_DUR);
  }

  private recomputePauses(): void {
    this.pauses = getEffectivePauses(this.project.pauses, this.duration > 0 ? this.duration : null);
  }

  private recomputeNext(): void {
    const from = this.activePause ? this.activePause.end : this.currentPosition();
    this.nextPause = findNextPause(this.pauses, from);
  }

  private setupMediaSession(): void {
    const ms = navigator.mediaSession;
    if (!ms) return;
    const noop = (): void => undefined;
    try {
      // Медиаклавиши ОС не должны напрямую управлять видеоэлементом в обход автомата.
      ms.setActionHandler('play', () => void this.handleCommand({ type: 'toggle' }));
      ms.setActionHandler('pause', () => void this.handleCommand({ type: 'toggle' }));
      ms.setActionHandler('stop', noop);
      ms.setActionHandler('previoustrack', noop);
      ms.setActionHandler('nexttrack', noop);
      ms.setActionHandler('seekbackward', noop);
      ms.setActionHandler('seekforward', noop);
      ms.setActionHandler('seekto', noop);
    } catch {
      // ignore
    }
  }

  private logError(scope: string, e: unknown): void {
    this.bridge.log('error', `[engine:${scope}] ${errorText(e)}`, e instanceof Error ? e.stack : undefined);
  }

  // ───────────────────────── Телеметрия ─────────────────────────

  private snapshot(): PlayerTelemetry {
    const top = this.top;
    const position = this.seeking ? this.reportedPosition : this.currentPosition();
    const quality = top.el.getVideoPlaybackQuality?.();
    let standby: PlayerTelemetry['standby'] = 'idle';
    if (this.standby.preparing) standby = 'preparing';
    else if (this.standby.ready) standby = 'ready';
    else if (this.standby.targetId) standby = 'error';
    const music: MusicSnapshot = this.music.snapshot();
    return {
      seq: ++this.seq,
      status: this.status,
      position: Number.isFinite(position) ? position : 0,
      duration: this.duration,
      frameRate: this.frameDur > 0 ? Math.round(1000 / this.frameDur) / 1000 : null,
      seeking: this.seeking,
      activePauseId: this.activePause?.id ?? null,
      nextPauseId: this.nextPause?.id ?? null,
      holdFrameTime: this.holdFrameTime,
      resumeTarget: this.holdTarget,
      lastResumeFrameTime: this.lastResumeFrameTime,
      music,
      videoError: this.videoError,
      standby,
      blackout: this.blackout,
      markupMode: this.markupMode,
      test: this.test ? { pauseId: this.test.pauseId, phase: this.test.phase, remaining: this.test.remaining } : null,
      volume: this.volume,
      muted: this.muted,
      leveler: this.audio.snapshot(),
      droppedFrames: quality?.droppedVideoFrames ?? 0,
      sentAt: Date.now(),
    };
  }

  private emit(): void {
    if (this.disposed) return;
    this.lastEmitAt = performance.now();
    this.bridge.sendTelemetry(this.snapshot());
  }

  private emitEvent(event: PlayerEvent): void {
    if (this.disposed) return;
    this.eventLog.push({ at: Math.round(performance.now()), wall: Date.now(), type: event.type });
    if (this.eventLog.length > 60) this.eventLog.shift();
    this.bridge.sendEvent(event);
  }

  private telemetryTick = (): void => {
    const fast =
      this.status === 'playing' ||
      this.status === 'pausing' ||
      this.status === 'resuming' ||
      this.seeking ||
      this.music.isActive();
    if (fast || performance.now() - this.lastEmitAt >= TELEMETRY_SLOW_MS) this.emit();
  };

  // ───────────────────────── Диагностика ─────────────────────────

  /** Доступ к внутреннему состоянию для тестов и диагностики (только чтение). */
  readonly debug = {
    snapshot: (): PlayerTelemetry => this.snapshot(),
    state: () => ({
      status: this.status,
      topIndex: this.topIndex,
      busy: this.busy,
      lookahead: this.lookahead,
      frameDur: this.frameDur,
      guardDur: this.guardDur,
      lead: this.currentLead(),
      frameGaps: [...this.frameGaps],
      tickGapMax: this.tickGapMax,
      tickGaps: [...this.tickGaps],
      standby: { ...this.standby, promise: undefined },
      resume: { ...this.resume },
      holdTarget: this.holdTarget,
      holdMode: this.holdMode,
      test: this.test ? { ...this.test } : null,
      activePauseId: this.activePause?.id ?? null,
      nextPauseId: this.nextPause?.id ?? null,
      pauseIds: this.pauses.map((p) => p.id),
      blackout: this.blackout,
      markupMode: this.markupMode,
    }),
    channels: () =>
      this.channels.map((c) => ({
        index: c.index,
        currentTime: c.currentTime,
        paused: c.paused,
        ready: c.ready,
        ended: c.el.ended,
        seeking: c.el.seeking,
        frame: { ...c.frame },
        zIndex: c.el.style.zIndex,
        volume: c.el.volume,
        muted: c.el.muted,
        readyState: c.el.readyState,
        networkState: c.el.networkState,
        error: c.errorMessage,
      })),
    commands: () => this.commandLog.map((e) => ({ ...e })),
    events: () => this.eventLog.map((e) => ({ ...e })),
    lastStop: () => (this.lastStop ? { ...this.lastStop } : null),
    frames: () => this.frameLog.map((e) => ({ ...e })),
    music: () => this.music.debugTap(),
    audio: () => this.audio.debug(),
    stage: () => this.stage,
  };
}
