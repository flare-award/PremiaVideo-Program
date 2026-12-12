/**
 * Вспомогательные функции тестового стенда: ожидание условий, набор проверок,
 * подготовка проекта и удобные обёртки над окнами.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { decodePng, readFrameNumber } from './png.mjs';
import { RECORDER_SCRIPT } from './recorder.mjs';

const require = createRequire(import.meta.url);
const { createDefaultProject, createId, fileNameFromPath } = require(path.resolve(process.cwd(), 'out/shared/project.js'));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 20000, interval = 40, message = 'условие' } = {}) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    if (Date.now() - start > timeout) {
      const extra = last instanceof Error ? ` (${last.message})` : last === undefined ? '' : ` (последнее значение: ${JSON.stringify(last)})`;
      throw new Error(`Тайм-аут ожидания: ${message}${extra}`);
    }
    await sleep(interval);
  }
}

export class Checks {
  constructor(id, title) {
    this.id = id;
    this.title = title;
    this.items = [];
    this.startedAt = Date.now();
  }

  ok(cond, title, detail = '') {
    const pass = Boolean(cond);
    this.items.push({ title, pass, detail: String(detail) });
    return pass;
  }

  eq(actual, expected, title) {
    return this.ok(Object.is(actual, expected) || JSON.stringify(actual) === JSON.stringify(expected), title, `получено ${JSON.stringify(actual)}, ожидалось ${JSON.stringify(expected)}`);
  }

  near(actual, expected, tol, title) {
    const a = Number(actual);
    return this.ok(Number.isFinite(a) && Math.abs(a - expected) <= tol, title, `${a.toFixed(4)} ≈ ${expected} ± ${tol}`);
  }

  info(title, detail) {
    this.items.push({ title, pass: true, detail: String(detail), info: true });
    return true;
  }

  get failed() {
    return this.items.filter((i) => !i.pass);
  }
}

export const DEFAULT_SETTINGS = {
  ...createDefaultProject().settings,
  openPlayerOnStart: true,
  fullscreenOnOpen: true,
};

export function makeProject({ video = null, tracks = [], pauses = [], settings = {}, name = 'E2E' } = {}) {
  return {
    version: 1,
    name,
    video: video ? { path: video, name: fileNameFromPath(video) } : null,
    tracks: tracks.map((t) => ({ id: t.id ?? createId('trk'), path: t.path, name: t.name ?? fileNameFromPath(t.path) })),
    pauses: pauses.map((p) => ({
      id: p.id ?? createId('pau'),
      name: p.name ?? 'Пауза',
      start: p.start,
      end: p.end,
      musicId: p.musicId ?? null,
      volume: p.volume ?? 0.8,
      fadeIn: p.fadeIn ?? 1.5,
      fadeOut: p.fadeOut ?? 1.5,
    })),
    settings: { ...DEFAULT_SETTINGS, ...settings },
    updatedAt: new Date().toISOString(),
  };
}

export function seedProject(dir, project) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project, null, 2), 'utf8');
}

export function makeTempDir(prefix = 'flare-e2e-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export const fpsOf = (file) => (file.includes('1h') ? 15 : 30);

export class Session {
  constructor(driver, dir) {
    this.driver = driver;
    this.dir = dir;
  }

  get control() {
    return this.driver.controlPage;
  }

  get player() {
    return this.driver.playerPage;
  }

  /** Открывает пульт и дожидается готовности интерфейса. */
  async openControl() {
    const page = await this.driver.openControl();
    await waitFor(() => page.evaluate(() => document.querySelector('.app') !== null), { message: 'загрузка пульта', timeout: 30000 });
    return page;
  }

  /** Открывает плеер (через пульт) и дожидается загрузки видео. */
  async openPlayer({ viaUi = false } = {}) {
    if (!this.driver.playerPage) {
      if (viaUi) await this.control.click('[data-testid="open-player"]');
      else await this.control.evaluate(() => window.flare.openPlayer());
    }
    const page = await waitFor(() => this.driver.playerPage, { message: 'открытие окна плеера', timeout: 30000 });
    await waitFor(
      async () => {
        const d = await this.debug();
        return d && d.state.busy === 0 && ['paused', 'playing', 'pauseActive', 'resuming', 'ended', 'error'].includes(d.state.status);
      },
      { message: 'готовность плеера', timeout: 60000 },
    );
    return page;
  }

  async debug() {
    if (!this.driver.playerPage) return null;
    return this.driver.playerPage.evaluate(() => {
      const d = window.__FLARE_PLAYER__;
      if (!d) return null;
      const m = d.music();
      return {
        snap: d.snapshot(),
        state: d.state(),
        channels: d.channels(),
        audio: d.audio(),
        commands: d.commands(),
        frames: d.frames(),
        events: d.events(),
        lastStop: d.lastStop(),
        music: {
          ctx: m.ctx ? m.ctx.state : null,
          ctxTime: m.ctx ? m.ctx.currentTime : null,
          backend: m.backend ? m.backend.kind : null,
          gain: m.master ? m.master.gain.value : null,
          faderError: m.faderError ?? null,
        },
      };
    });
  }

  async obs(which = 'player') {
    const page = which === 'player' ? this.driver.playerPage : this.driver.controlPage;
    if (!page) return null;
    return page.evaluate(() => {
      const o = window.__obs;
      return {
        frames: o.frames,
        z: o.z,
        gain: o.gain,
        events: o.events,
        telemetry: o.telemetry,
        leveler: o.leveler,
        audioContexts: o.audioContexts,
        audioElements: o.audioElements,
        mediaElementSources: o.mediaElementSources,
        workletModules: o.workletModules,
        workletNodes: o.workletNodes,
        csp: o.csp,
        pageErrors: o.pageErrors,
      };
    });
  }

  /** Текущее время страницы (мс, performance.now). */
  async now(which = 'player') {
    const page = which === 'player' ? this.driver.playerPage : this.driver.controlPage;
    return page.evaluate(() => performance.now());
  }

  clearObs(which = 'player', what = ['frames', 'gain', 'events']) {
    const page = which === 'player' ? this.driver.playerPage : this.driver.controlPage;
    return page.evaluate((keys) => {
      for (const k of keys) window.__obs[k].length = 0;
    }, what);
  }

  /** Команда плееру через пульт (реальный путь IPC). */
  async command(cmd) {
    return this.control.evaluate((c) => window.flare.command(c), cmd);
  }

  async commandOk(cmd) {
    const r = await this.command(cmd);
    if (!r || !r.ok) {
      let extra = '';
      try {
        const log = (await this.debug()).commands.slice(-10);
        extra = ` | журнал: ${log.map((e) => `${e.type}[${e.before}→${e.after} @${e.pos} ${e.ok === null ? '…' : e.ok ? 'ok' : '✗'}${e.note ? ` ${e.note}` : ''}]`).join(' ')}`;
      } catch {
        /* журнал недоступен */
      }
      throw new Error(`Команда ${cmd.type} не выполнена: ${r?.error ?? 'нет ответа'}${extra}`);
    }
    return r;
  }

  /** Сколько событий уже записано в пульте — метка для waitEvent({ since }). */
  async mark() {
    return (await this.obs('control')).events.length;
  }

  /**
   * Команда и событие, которое она вызывает. Метка снимается до отправки команды:
   * плеер может отправить событие раньше, чем придёт ответ на команду.
   */
  async commandThenEvent(cmd, type, opts = {}) {
    const since = await this.mark();
    await this.commandOk(cmd);
    return this.waitEvent(type, { timeout: 15000, ...opts, since });
  }

  /**
   * Дополняет ошибку ожидания журналом команд, состоянием плеера и последними
   * событиями — чтобы по сообщению сразу было видно, что делал плеер.
   */
  async explain(e, context = '') {
    try {
      const d = await this.debug();
      const log = d.commands.slice(-12);
      const parts = [
        ...(context ? [context] : []),
        `журнал: ${log.map((x) => `${x.at}:${x.type}[${x.before}→${x.after} @${x.pos} ${x.ok === null ? '…' : x.ok ? 'ok' : '✗'}${x.note ? ` ${x.note}` : ''}]`).join(' ')}`,
        `музыка: ${JSON.stringify(d.snap.music)}`,
        `события плеера: ${d.events.map((ev) => `${ev.type}@${ev.at}`).join(' ')}`,
        `остановка: ${JSON.stringify(d.lastStop)}`,
        `кадры: ${d.frames.slice(-10).map((f) => `${f.t.toFixed(3)}@${f.at.toFixed(0)}`).join(' ')}`,
        `состояние: ${d.state.status}, резерв: ${JSON.stringify(d.state.resume)}, standby: ${JSON.stringify(d.state.standby)}`,
        `элементы: ${d.channels
          .map((ch) => `#${ch.index} @${ch.currentTime.toFixed(3)} ready=${ch.readyState} seeking=${ch.seeking} paused=${ch.paused} кадр=${ch.frame.mediaTime.toFixed(3)}@${ch.frame.at.toFixed(0)} z=${ch.zIndex}`)
          .join('; ')}`,
      ];
      const o = await this.obs('control');
      // Задержка доставки событий плеера на пульт (системные часы обеих страниц общие).
      parts.push(
        `события: ${o.events
          .map((ev) => {
            const sent = [...d.events].reverse().find((x) => x.type === ev.type && x.wall <= (ev.at ?? Infinity));
            const lag = sent && ev.at ? Math.round(ev.at - sent.wall) : null;
            return ev.type + (ev.message ? `(${ev.message})` : '') + (lag !== null ? `+${lag}мс` : '');
          })
          .join(', ')}`,
      );
      e.message = `${e.message} | ${parts.join(' | ')}`;
    } catch {
      /* плеер недоступен */
    }
    return e;
  }

  async waitEvent(type, { timeout = 15000, since = 0, predicate, context = '' } = {}) {
    try {
      return await waitFor(
        async () => {
          const o = await this.obs('control');
          const list = o.events.slice(since).filter((e) => e.type === type);
          return predicate ? list.find(predicate) : list[0];
        },
        { timeout, message: `событие ${type}` },
      );
    } catch (e) {
      throw await this.explain(e, context);
    }
  }

  /**
   * То же, что waitEvent, но только для событий, появившихся после вызова.
   * Если событие может прийти раньше ответа на команду, используйте
   * commandThenEvent или снимите метку заранее: await s.mark().
   */
  async waitNewEvent(type, opts = {}) {
    return this.waitEvent(type, { ...opts, since: await this.mark() });
  }

  async eventCount(type, predicate) {
    const o = await this.obs('control');
    return o.events.filter((e) => e.type === type && (!predicate || predicate(e))).length;
  }

  async waitStatus(status, { timeout = 15000 } = {}) {
    return waitFor(async () => (await this.debug())?.state.status === status, { timeout, message: `статус ${status}` });
  }

  /** Последние записи журнала команд и событий плеера (для диагностики). */
  async journal(limit = 14) {
    try {
      const log = (await this.debug()).commands.slice(-limit);
      return log.map((e) => `${e.type}[${e.before}→${e.after} @${e.pos}${e.note ? ` ${e.note}` : ''}]`).join(' ');
    } catch {
      return '';
    }
  }

  async position() {
    return (await this.debug())?.snap.position ?? 0;
  }

  /**
   * Номер кадра, который реально находится на экране: снимок окна плеера
   * и чтение двоичной полосы из пикселей.
   */
  async screenFrame() {
    const page = this.driver.playerPage;
    const rect = await page.evaluate(() => {
      const vids = [...document.querySelectorAll('video')];
      const top = vids.find((v) => v.style.zIndex === '2') ?? vids[0];
      const r = top.getBoundingClientRect();
      const blackout = document.getElementById('blackout');
      return {
        left: r.left,
        top: r.top,
        width: r.width,
        height: r.height,
        blackout: blackout ? getComputedStyle(blackout).display !== 'none' : false,
        blackoutColor: blackout ? getComputedStyle(blackout).backgroundColor : '',
      };
    });
    const png = await page.screenshot({ type: 'png' });
    const img = decodePng(png);
    return { frame: readFrameNumber(img, rect), rect, img };
  }

  /** Текст элемента пульта (или null, если элемента нет). */
  async text(selector, which = 'control') {
    const page = which === 'player' ? this.driver.playerPage : this.driver.controlPage;
    return page.$eval(selector, (el) => el.textContent ?? '').catch(() => null);
  }

  /** Текст элемента по data-testid. */
  async textById(testId, which = 'control') {
    return this.text(`[data-testid="${testId}"]`, which);
  }

  async exists(selector, which = 'control') {
    const page = which === 'player' ? this.driver.playerPage : this.driver.controlPage;
    return (await page.$(selector)) !== null;
  }

  async click(testId, which = 'control') {
    const page = which === 'player' ? this.driver.playerPage : this.driver.controlPage;
    await page.click(`[data-testid="${testId}"]`);
  }

  /** Скрыть сообщения консоли (для сценариев с намеренными нарушениями CSP). */
  muteConsole(on = true) {
    this.driver.consoleMuted = on;
  }

  async close() {
    await this.driver.close();
  }
}

/**
 * Номер кадра из изображения пульта (data URL): декодирование выполняется в
 * браузере, поскольку JPEG без декодера в Node не прочитать.
 */
export async function readImageFrame(page, selector) {
  return page.evaluate(async (sel) => {
    const img = document.querySelector(sel);
    if (!img || !img.src.startsWith('data:image/')) return null;
    const bmp = await createImageBitmap(img);
    const w = 480;
    const h = 270;
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    // Геометрия полосы та же, что в lib/png.mjs (исходные координаты 1280×720).
    const ref = { width: 1280, height: 720, x0: 32, y0: 32, size: 32, pitch: 40, blocks: 16 };
    const sx = w / ref.width;
    const sy = h / ref.height;
    const side = Math.max(2, Math.round(ref.size * sx * 0.4));
    const half = Math.floor(side / 2);
    let frame = 0;
    for (let i = 0; i < ref.blocks; i++) {
      const cx = Math.round((ref.x0 + i * ref.pitch + ref.size / 2) * sx);
      const cy = Math.round((ref.y0 + ref.size / 2) * sy);
      let sum = 0;
      let n = 0;
      for (let y = Math.max(0, cy - half); y <= Math.min(h - 1, cy + half); y++) {
        for (let x = Math.max(0, cx - half); x <= Math.min(w - 1, cx + half); x++) {
          const k = (y * w + x) * 4;
          sum += 0.2126 * data[k] + 0.7152 * data[k + 1] + 0.0722 * data[k + 2];
          n++;
        }
      }
      frame = frame * 2 + (sum / n > 128 ? 1 : 0);
    }
    return { frame, width: bmp.width, height: bmp.height, kind: img.src.slice(5, img.src.indexOf(';')) };
  }, selector);
}

export async function openSession(ctx, { project = null, dialogScript = {}, dir = null, seed = true, controlViewport } = {}) {
  const userDataDir = dir ?? makeTempDir();
  if (project && seed) seedProject(userDataDir, project);
  const driver = ctx.makeDriver();
  await driver.launch({ userDataDir, dialogScript, recorderScript: RECORDER_SCRIPT, controlViewport });
  const session = new Session(driver, userDataDir);
  ctx.lastSession = session;
  await session.openControl();
  return session;
}

export { RECORDER_SCRIPT };
