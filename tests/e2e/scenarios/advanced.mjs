/**
 * Дополнительные сценарии: часовое видео, резервный видеоэлемент, звук,
 * настройки запуска, восстановление после сбоев и безопасность.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkSkipped } from '../lib/analysis.mjs';
import { LONG_FPS, LONG_SEGMENT_FRAMES, longFrameTimes } from '../lib/media.mjs';
import { Checks, makeTempDir, openSession, readImageFrame, seedProject, sleep, waitFor } from '../lib/util.mjs';

const FPS = 30;
const frameOf = (t, fps = FPS) => Math.floor(t * fps + 1e-6);
const musicState = async (s) => (await s.debug()).snap.music.state;
const toasts = (s) => s.control.$$eval('[data-testid="toast"]', (els) => els.map((e) => e.textContent ?? ''));

// ─────────────────────────────────────────────────────────────────────────────

export async function longVideo(ctx) {
  const c = new Checks('long-video', 'Часовое видео: дальние переходы, пауза в середине, конец файла');
  const fps = LONG_FPS;
  const pts = await longFrameTimes(ctx.media.video1h);
  /** Номер кадра, текущего в момент t (сетка кадров часового файла неравномерна). */
  const frameAt = (t) => {
    let lo = 0;
    let hi = pts.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (pts[m] <= t) lo = m;
      else hi = m - 1;
    }
    return lo;
  };
  /** Что показывает полоса в кадре: номер кадра внутри минутного сегмента. */
  const stripAt = (t) => frameAt(t) % LONG_SEGMENT_FRAMES;
  const track = { id: 'trk-long', path: ctx.media.musicLong, name: 'music-12min.mp3' };
  const pauses = [
    { id: 'pau-mid', name: 'Середина', start: 1800, end: 1805, musicId: 'trk-long', volume: 0.7, fadeIn: 1, fadeOut: 1 },
    { id: 'pau-end', name: 'Перед концом', start: 3590, end: 3594 },
  ];
  // Удержание кадра выключено: сценарий проверяет видимый переход на остановленном видео.
  const project = ctx.makeProject({ video: ctx.media.video1h, tracks: [track], pauses, settings: { holdFrameOnPause: false } });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer();
    await s.clearObs('player');
    const d0 = await s.debug();
    c.ok(d0.snap.duration > 3599 && d0.snap.duration < 3603, 'длительность видео — около часа', `${d0.snap.duration.toFixed(2)} с`);
    c.eq(d0.state.status, 'paused', 'видео загружено и остановлено');

    const t0 = Date.now();
    await s.commandOk({ type: 'seek', time: 1795 });
    const seekMs = Date.now() - t0;
    c.near(await s.position(), 1795, 0.05, 'переход на 29:55 с');
    c.eq((await s.screenFrame()).frame, stripAt(1795), `на экране кадр ${frameAt(1795)} — проверено по пикселям`);
    c.info('время дальнего перехода', `${seekMs} мс`);
    c.ok(s.driver.server.stats.partial > 0, 'файл отдаётся частями (Range), без чтения целиком', JSON.stringify(s.driver.server.stats));

    const ev = await s.commandThenEvent({ type: 'play' }, 'pauseTriggered', { timeout: 20000 });
    await sleep(300);
    const d1 = await s.debug();
    c.eq(ev.pauseId, 'pau-mid', 'сработала пауза в середине файла');
    c.ok(ev.exactFrame === true, 'остановка на точном кадре');
    c.near(ev.frameTime, 1800, 0.05, 'удерживается кадр 30:00');
    c.eq((await s.screenFrame()).frame, stripAt(1800.001), `на экране кадр ${frameAt(1800.001)} — последний перед паузой`);
    c.near(d1.snap.frameRate, fps, 0.6, 'частота кадров определена как 15 кадр/с');

    await waitFor(async () => (await s.debug()).snap.music.state === 'playing', { timeout: 8000, message: 'музыка паузы' });
    const d2 = await s.debug();
    c.eq(d2.music.backend, 'element', 'длинный трек (12 мин) воспроизводится потоково, без загрузки в память');
    c.near(d2.snap.music.gain, 0.7, 0.01, 'громкость музыки по настройке паузы');

    const res = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    c.eq(res.to, 1805, 'продолжение с конца паузы');
    c.ok(res.frameTime >= 1805 - 1e-4 && res.frameTime < 1805 + 1 / fps + 0.01, 'продолжение с первого кадра после паузы', res.frameTime.toFixed(4));
    await sleep(300);
    c.ok((await s.position()) >= 1805, 'позиция сразу за концом паузы');
    c.eq((await s.debug()).snap.nextPauseId, 'pau-end', 'следующая пауза — перед концом файла');

    const ev2 = await s.commandThenEvent({ type: 'seek', time: 3588, play: true }, 'pauseTriggered', { timeout: 12000 });
    c.eq(ev2.pauseId, 'pau-end', 'сработала пауза перед концом файла');
    c.near(ev2.frameTime, 3590, 0.05, 'удерживается кадр 59:50');
    c.eq((await s.screenFrame()).frame, stripAt(3590.001), `на экране кадр ${frameAt(3590.001)} — последний перед паузой`);

    const res2 = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    c.ok(res2.frameTime >= 3594 - 1e-4 && res2.frameTime < 3594 + 1 / fps + 0.01, 'продолжение с первого кадра после паузы', res2.frameTime.toFixed(4));
    await s.waitNewEvent('videoEnded', { timeout: 20000 });
    await sleep(400);
    const d3 = await s.debug();
    c.eq(d3.state.status, 'ended', 'видео доиграло до конца');
    c.near(d3.snap.position, d3.snap.duration, 0.1, 'позиция в конце файла');
    c.eq((await s.screenFrame()).frame, (pts.length - 1) % LONG_SEGMENT_FRAMES, `на экране последний кадр (№${pts.length - 1})`);

    const obsP = await s.obs('player');
    for (const p of pauses) await checkSkipped(c, s, obsP, p, fps);
    c.eq(obsP.pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function standby(ctx) {
  const c = new Checks('standby', 'Резервный видеоэлемент: чередование, длинный GOP, короткое упреждение');
  const pauses = [
    { id: 'pau-1', name: 'П-1', start: 43, end: 47 },
    { id: 'pau-2', name: 'П-2', start: 73, end: 76 },
  ];
  // Удержание кадра выключено: сценарий следит за чередованием видеоэлементов.
  const project = ctx.makeProject({ video: ctx.media.videoLongGop, pauses, settings: { holdFrameOnPause: false } });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer();
    await s.clearObs('player');
    const d0 = await s.debug();
    c.eq(d0.state.topIndex, 0, 'исходно сверху первый видеоэлемент');

    const mark = await s.mark();
    await s.commandOk({ type: 'seek', time: 38, play: true });
    // Резервный элемент готовится заранее — наблюдаем по телеметрии.
    const states = [];
    const tStart = Date.now();
    while (Date.now() - tStart < 6000) {
      const st = (await s.debug()).snap.standby;
      if (states[states.length - 1] !== st) states.push(st);
      if (st === 'ready') break;
      await sleep(60);
    }
    c.ok(states.includes('ready'), 'резервный элемент подготовлен заранее (за 5 с до паузы)', states.join(' → '));
    const ev = await s.waitEvent('pauseTriggered', { timeout: 15000, since: mark });
    await sleep(300);
    const d1 = await s.debug();
    c.eq(ev.pauseId, 'pau-1', 'сработала первая пауза');
    c.ok(ev.exactFrame === true, 'точный кадр подготовлен заранее даже при длинном GOP (10 с между ключевыми кадрами)');
    c.near(ev.frameTime, 43, 0.02, 'удерживается кадр 43,000 с');
    c.eq((await s.screenFrame()).frame, frameOf(43), 'на экране кадр №1290');
    c.eq(d1.state.topIndex, 1, 'слои переключены на резервный элемент');
    const top = d1.channels[d1.state.topIndex];
    const idle = d1.channels[1 - d1.state.topIndex];
    c.ok(top.paused && idle.paused, 'оба видеоэлемента остановлены');
    c.near(top.currentTime, 43, 0.08, 'верхний элемент стоит на начале паузы');
    c.near(idle.currentTime, 47, 0.08, 'нижний элемент заранее переведён к кадру продолжения', idle.currentTime.toFixed(4));
    const ready = await waitFor(
      async () => {
        const r = (await s.debug()).channels.map((ch) => ch.readyState);
        return r.every((v) => v >= 2) ? r : false;
      },
      { timeout: 8000, message: 'готовность обоих видеоэлементов' },
    );
    c.ok(ready.every((v) => v >= 2), 'оба элемента готовы', ready.join(', '));

    const res = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    await sleep(300);
    const d2 = await s.debug();
    c.eq(res.to, 47, 'продолжение с конца паузы');
    c.eq(d2.state.topIndex, 0, 'после продолжения сверху снова первый элемент');
    c.ok((await s.position()) >= 47, 'позиция за концом паузы');

    // Короткое упреждение: до паузы остаётся меньше секунды.
    const ev2 = await s.commandThenEvent({ type: 'seek', time: 72.2, play: true }, 'pauseTriggered', { timeout: 12000 });
    await sleep(300);
    const d3 = await s.debug();
    c.eq(ev2.pauseId, 'pau-2', 'сработала вторая пауза');
    c.ok(ev2.exactFrame === true, 'точный кадр подготовлен срочно (до паузы оставалось 0,8 с)');
    c.near(ev2.frameTime, 73, 0.02, 'удерживается кадр 73,000 с');
    c.eq(d3.state.topIndex, 1, 'слои снова переключены');
    c.eq((await s.screenFrame()).frame, frameOf(73), 'на экране кадр №2190');
    c.eq(await s.eventCount('warning'), 0, 'нет предупреждений о неточном кадре');
    c.info('резервный элемент и события', `состояние: ${d3.snap.standby}; standbyLate: ${await s.eventCount('standbyLate')}`);

    await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    const obsP = await s.obs('player');
    for (const p of pauses) await checkSkipped(c, s, obsP, p);
    c.ok(!obsP.telemetry.some((t) => t.standby === 'error'), 'резервный элемент ни разу не перешёл в состояние ошибки');
    c.eq(obsP.pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function audioRouting(ctx) {
  const c = new Checks('audio-routing', 'Звук: музыка через Web Audio, громкость видео, ошибки треков');
  const tracks = [
    { id: 'trk-10', path: ctx.media.music10s, name: 'music-10s.mp3' },
    { id: 'trk-long', path: ctx.media.musicLong, name: 'music-12min.mp3' },
    { id: 'trk-missing', path: path.join(path.dirname(ctx.media.music10s), 'нет-такого-файла.mp3'), name: 'missing.mp3' },
  ];
  const pauses = [
    { id: 'pau-1', name: 'С музыкой', start: 10, end: 20, musicId: 'trk-10', volume: 0.5, fadeIn: 1, fadeOut: 1 },
    { id: 'pau-2', name: 'Без музыки', start: 30, end: 35 },
    { id: 'pau-3', name: 'Нет файла', start: 50, end: 55, musicId: 'trk-missing', fadeIn: 0.5, fadeOut: 0.5 },
    { id: 'pau-4', name: 'Длинный трек', start: 70, end: 75, musicId: 'trk-long', volume: 0.9, fadeIn: 0.5, fadeOut: 0.5 },
  ];
  // Удержание кадра выключено: сценарий проверяет звук, а не удержание.
  const project = ctx.makeProject({ video: ctx.media.video, tracks, pauses, settings: { holdFrameOnPause: false } });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer();
    await s.clearObs('player');
    const d0 = await s.debug();
    c.ok(d0.channels.every((ch) => ch.volume === d0.snap.volume && ch.muted === d0.snap.muted), 'громкость видеоэлементов соответствует настройке проекта', `${d0.snap.volume}`);
    await s.commandOk({ type: 'setVolume', volume: 0.35 });
    const d1 = await s.debug();
    c.near(d1.snap.volume, 0.35, 1e-6, 'команда setVolume меняет громкость видео');
    c.ok(d1.channels.every((ch) => Math.abs(ch.volume - 0.35) < 1e-6), 'громкость применена к обоим видеоэлементам');
    await s.commandOk({ type: 'setMuted', muted: true });
    const d2 = await s.debug();
    c.ok(d2.snap.muted === true && d2.channels.every((ch) => ch.muted === true), 'команда setMuted выключает звук видео');
    await s.commandOk({ type: 'setMuted', muted: false });
    await s.commandOk({ type: 'setVolume', volume: 1 });

    // 1. Пауза с музыкой: декодированный буфер Web Audio.
    await s.commandThenEvent({ type: 'seek', time: 7, play: true }, 'pauseTriggered', { timeout: 12000 });
    await waitFor(async () => (await musicState(s)) === 'playing', { timeout: 8000, message: 'музыка паузы' });
    const obs1 = await s.obs('player');
    const d3 = await s.debug();
    c.eq(d3.music.backend, 'buffer', 'короткий трек воспроизводится из декодированного буфера');
    c.eq(obs1.audioContexts, 1, 'создан ровно один AudioContext');
    c.eq(obs1.mediaElementSources, 2, 'звук музыки не идёт через отдельный аудиоэлемент (к цепочке подключены только два видеоэлемента)');
    c.eq(d3.audio.mode, 'worklet', 'звук видео выравнивается регулятором громкости (AudioWorklet)');
    c.eq(d3.audio.routed, 2, 'оба видеоэлемента подключены к цепочке выравнивания');
    c.eq(obs1.workletModules, 1, 'модуль регулятора загружен один раз');
    c.eq(d3.snap.music.trackId, 'trk-10', 'играет трек, указанный в паузе');
    c.near(d3.snap.music.gain, 0.5, 0.01, 'громкость музыки соответствует настройке паузы (50 %)');

    await s.commandThenEvent({ type: 'stopMusic' }, 'musicStopped', { timeout: 5000 });
    c.ok(['stopped', 'off'].includes(await musicState(s)), 'команда stopMusic останавливает музыку');
    const again = await s.command({ type: 'stopMusic' });
    c.ok(again.ok === false && /не воспроизводится/i.test(again.error ?? ''), 'повторная остановка музыки отклонена', again.error ?? '');

    // Громкость оператора и выключение звука работают поверх выравнивания громкости.
    await s.commandOk({ type: 'setVolume', volume: 0.35 });
    await waitFor(async () => Math.abs((await s.debug()).audio.outGain - 0.35) < 0.01, { timeout: 3000, message: 'громкость на выходе цепочки' });
    c.ok(true, 'громкость оператора применяется после выравнивания');
    await s.commandOk({ type: 'setMuted', muted: true });
    await waitFor(async () => (await s.debug()).audio.outGain < 0.01, { timeout: 3000, message: 'выключение звука' });
    c.ok(true, 'выключение звука работает после выравнивания');
    await s.commandOk({ type: 'setMuted', muted: false });
    await s.commandOk({ type: 'setVolume', volume: 1 });

    // 2. Пауза без музыки.
    await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    const ev2 = await s.commandThenEvent({ type: 'seek', time: 28, play: true }, 'pauseTriggered', { timeout: 12000 });
    await sleep(700);
    c.eq(ev2.pauseId, 'pau-2', 'сработала пауза без музыки');
    c.eq(await musicState(s), 'off', 'пауза без трека — музыка не включается');
    c.eq(await s.eventCount('musicError'), 0, 'нет ошибок музыки');

    // 3. Трек, файл которого отсутствует.
    await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    // Ошибка музыки может прийти раньше события паузы — ждём оба от одной метки.
    const mark3 = await s.mark();
    await s.commandOk({ type: 'seek', time: 47, play: true });
    const ev3 = await s.waitEvent('pauseTriggered', { timeout: 12000, since: mark3 });
    c.eq(ev3.pauseId, 'pau-3', 'сработала пауза с отсутствующим треком');
    const err = await s.waitEvent('musicError', { timeout: 12000, since: mark3 });
    await sleep(200);
    const d4 = await s.debug();
    const sourcesBefore = (await s.obs('player')).mediaElementSources;
    c.ok(typeof err.message === 'string' && err.message.length > 0, 'плеер сообщил об ошибке музыки', err.message ?? '');
    c.eq(d4.snap.music.state, 'error', 'состояние музыки — ошибка');
    c.eq(d4.snap.activePauseId, 'pau-3', 'пауза удерживается несмотря на ошибку музыки');
    c.eq((await s.screenFrame()).frame, frameOf(50), 'на экране кадр начала паузы');
    const uiToasts = await toasts(s);
    c.ok(uiToasts.some((t) => /Музыка/.test(t)), 'пульт показывает сообщение об ошибке музыки', uiToasts.join(' | '));

    // 4. Длинный трек: потоковое воспроизведение через тот же AudioContext.
    await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    const ev4 = await s.commandThenEvent({ type: 'seek', time: 67, play: true }, 'pauseTriggered', { timeout: 12000 });
    await waitFor(async () => (await musicState(s)) === 'playing', { timeout: 8000, message: 'длинный трек' });
    const obs4 = await s.obs('player');
    const d5 = await s.debug();
    c.eq(ev4.pauseId, 'pau-4', 'сработала пауза с длинным треком');
    c.eq(d5.music.backend, 'element', 'длинный трек воспроизводится потоково');
    // Неудачная попытка запустить отсутствующий трек уже создала один источник —
    // для длинного трека должен появиться ровно один новый.
    c.eq(obs4.mediaElementSources - sourcesBefore, 1, 'потоковый трек подключён к общей цепочке Web Audio');
    c.eq(obs4.audioContexts, 1, 'по-прежнему используется один AudioContext');
    c.near(d5.snap.music.gain, 0.9, 0.01, 'громкость музыки соответствует настройке паузы (90 %)');

    await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    const obsP = await s.obs('player');
    for (const p of pauses) await checkSkipped(c, s, obsP, p);
    c.eq(obsP.pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function audioLeveling(ctx) {
  const c = new Checks('audio-leveling', 'Выравнивание громкости: громкий звук опускается, тихий поднимается');
  const audio = async (s) => (await s.debug()).audio;
  const TARGET = -18;
  /** Ждёт, пока регулятор установит усиление по измеренной громкости. */
  const settled = (s, predicate, message) =>
    waitFor(
      async () => {
        const a = await audio(s);
        if (a.mode !== 'worklet' || !predicate(a)) return false;
        const expected = Math.min(15, Math.max(-12, TARGET - a.loudness));
        return Math.abs(a.gainDb - expected) < 1 ? a : false;
      },
      { timeout: 15000, message },
    );

  // 1. Обычный ролик: звук около цели, регулятор почти не вмешивается.
  let s = await openSession(ctx, { project: ctx.makeProject({ video: ctx.media.video }) });
  try {
    await s.openPlayer();
    c.eq((await audio(s)).attached, false, 'до запуска видео цепочка выравнивания не создаётся');
    await s.commandOk({ type: 'play' });
    const a = await settled(s, (x) => x.loudness > -24 && x.loudness < -14, 'измерение громкости');
    c.ok(a.loudness > -24 && a.loudness < -14, 'измерена громкость звука видео', `${a.loudness.toFixed(1)} LUFS`);
    c.near(a.gainDb, TARGET - a.loudness, 1, 'усиление равно разности цели и измеренной громкости');
    const obs = await s.obs('player');
    c.eq(obs.workletModules, 1, 'модуль регулятора загружен один раз');
    c.eq(obs.workletNodes, 1, 'создан один узел регулятора');
    c.eq(obs.csp.length, 0, 'загрузка модуля регулятора не нарушает CSP', obs.csp.join(' | '));

    // Настройка выключается на ходу — звук идёт мимо регулятора.
    await s.click('tab-files');
    const status = (await s.textById('leveler-status')) ?? '';
    c.ok(/Регулятор работает/.test(status), 'пульт показывает состояние регулятора', status);
    await s.control.click('[data-testid="setting-audioLeveling"]');
    await waitFor(async () => (await s.obs('control')).leveler?.mode === 'off', { timeout: 5000, message: 'выравнивание выключено' });
    c.ok(true, 'настройка выключает выравнивание без перезапуска');
    await s.control.click('[data-testid="setting-audioLeveling"]');
    await waitFor(async () => (await s.obs('control')).leveler?.mode === 'worklet', { timeout: 5000, message: 'выравнивание включено' });
    c.ok(true, 'настройка включает выравнивание обратно');
    c.eq((await s.obs('player')).pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }

  // 2. Громкий ролик (+18 дБ): регулятор опускает звук до нижней границы.
  s = await openSession(ctx, { project: ctx.makeProject({ video: ctx.media.videoLoud }) });
  try {
    await s.openPlayer();
    await s.commandOk({ type: 'play' });
    const a = await settled(s, (x) => x.loudness > -10, 'ослабление громкого сигнала');
    c.ok(a.loudness > -10, 'измерена громкость громкого сигнала', `${a.loudness.toFixed(1)} LUFS`);
    c.near(a.gainDb, -12, 1, 'громкий звук опущен до нижней границы (−12 дБ)');
  } finally {
    await s.close();
  }

  // 3. Тихий ролик (−26 дБ): регулятор поднимает звук до верхней границы.
  s = await openSession(ctx, { project: ctx.makeProject({ video: ctx.media.videoQuiet }) });
  try {
    await s.openPlayer();
    await s.commandOk({ type: 'play' });
    const a = await settled(s, (x) => x.loudness < -40, 'усиление тихого сигнала');
    c.ok(a.loudness < -40, 'измерена громкость тихого сигнала', `${a.loudness.toFixed(1)} LUFS`);
    c.near(a.gainDb, 15, 1, 'тихий звук поднят до верхней границы (+15 дБ)');
    c.eq((await s.obs('player')).pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }

  // 4. Выравнивание выключено: звук идёт напрямую через видеоэлементы.
  s = await openSession(ctx, { project: ctx.makeProject({ video: ctx.media.video, settings: { audioLeveling: false } }) });
  try {
    await s.openPlayer();
    await s.commandOk({ type: 'play' });
    await waitFor(async () => (await s.position()) > 1, { timeout: 8000, message: 'воспроизведение' });
    c.eq((await audio(s)).attached, false, 'при выключенной настройке цепочка не создаётся');
    c.eq((await s.obs('player')).mediaElementSources, 0, 'звук видео не подключается к Web Audio');
    await s.commandOk({ type: 'setVolume', volume: 0.35 });
    const d = await s.debug();
    c.ok(d.channels.every((ch) => Math.abs(ch.volume - 0.35) < 1e-6), 'громкость применяется к видеоэлементам напрямую');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function startupSettings(ctx) {
  const c = new Checks('startup-settings', 'Настройки запуска: плеер при старте, полный экран, превью «что дальше», громкость');
  const project = ctx.makeProject({
    video: ctx.media.video,
    settings: { openPlayerOnStart: true, fullscreenOnOpen: true, previewEnabled: true, videoVolume: 0.4 },
  });
  const s = await openSession(ctx, { project });
  try {
    // Плеер открывается сам, без действий оператора.
    await waitFor(() => s.driver.playerPage, { message: 'плеер открыт при запуске', timeout: 15000 });
    await s.openPlayer();
    const boot = await s.control.evaluate(async () => window.flare.getBootstrap());
    c.ok(boot.player.open && boot.player.fullscreen, 'плеер открыт при запуске в полноэкранном режиме', JSON.stringify(boot.player));
    const chips = (await s.text('.chips')) ?? '';
    c.ok(!/НЕТ ВИДЕО/.test(chips), 'пульт видит открытый плеер', chips);
    const d0 = await s.debug();
    c.ok(d0.channels.every((ch) => Math.abs(ch.volume - 0.4) < 1e-6), 'громкость видео взята из настроек проекта (40 %)');
    // Превью «что дальше»: кадр на 10 секунд впереди текущей позиции.
    await waitFor(() => s.exists('[data-testid="preview-img"]'), { timeout: 15000, message: 'кадр превью' });
    const previewTime = await s.control.$eval('[data-testid="preview"]', (el) => Number(el.getAttribute('data-preview-time')));
    c.near(previewTime, 10, 0.01, 'превью показывает позицию на 10 с впереди');
    const frame0 = await readImageFrame(s.control, '[data-testid="preview-img"]');
    c.eq(frame0?.frame, frameOf(10), 'в превью кадр №300 (00:10) — проверено по пикселям');
    await s.commandOk({ type: 'play' });
    const src1 = await s.control.$eval('[data-testid="preview-img"]', (el) => el.getAttribute('src'));
    await waitFor(
      async () => Number(await s.control.$eval('[data-testid="preview"]', (el) => el.getAttribute('data-preview-time'))) > 11,
      { timeout: 8000, message: 'превью следует за позицией' },
    );
    await waitFor(async () => (await s.control.$eval('[data-testid="preview-img"]', (el) => el.getAttribute('src'))) !== src1, { timeout: 8000, message: 'обновление кадра превью' });
    c.ok(true, 'во время воспроизведения превью обновляется');
    await s.commandOk({ type: 'pause' });

    // Полноэкранный режим переключается кнопкой пульта.
    await s.click('toggle-fullscreen');
    await waitFor(async () => (await s.control.evaluate(async () => (await window.flare.getBootstrap()).player.fullscreen)) === false, { timeout: 5000, message: 'обычный режим' });
    c.ok(true, 'кнопка полноэкранного режима работает');

    // Превью отключается настройкой.
    await s.click('tab-files');
    await s.control.click('[data-testid="setting-previewEnabled"]');
    await waitFor(async () => (await s.control.evaluate(async () => (await window.flare.getBootstrap()).project.settings.previewEnabled)) === false, { timeout: 5000, message: 'превью выключено' });
    await waitFor(async () => !(await s.exists('[data-testid="preview-img"]')), { timeout: 5000, message: 'кадр превью убран' });
    const overlay = (await s.text('.preview-overlay')) ?? '';
    c.ok(/отключено/.test(overlay), 'пульт сообщает, что превью отключено', overlay);
    await s.commandOk({ type: 'play' });
    await sleep(1500);
    c.ok(!(await s.exists('[data-testid="preview-img"]')), 'после отключения настройки кадры превью не снимаются');
    await s.commandOk({ type: 'pause' });

    // Закрытие плеера: позиция сохраняется, окно можно открыть снова.
    await s.commandOk({ type: 'seek', time: 33.5 });
    await sleep(1400);
    await s.click('close-player');
    await waitFor(() => s.driver.playerPage === null, { message: 'закрытие плеера', timeout: 10000 });
    await waitFor(async () => /ПЛЕЕР ЗАКРЫТ/.test((await s.text('.chips')) ?? ''), { timeout: 5000, message: 'пульт: плеер закрыт' });
    c.ok(await s.exists('[data-testid="open-player"]'), 'пульт предлагает открыть плеер');
    // Горячая клавиша при закрытом плеере не уходит в плеер, а показывает подсказку.
    await s.control.bringToFront();
    await s.control.keyboard.press('Space');
    await waitFor(async () => (await toasts(s)).some((t) => /Окно плеера закрыто/.test(t)), { timeout: 4000, message: 'подсказка о закрытом плеере' });
    c.ok(true, 'горячая клавиша при закрытом плеере показывает подсказку');
    const closed = await s.command({ type: 'play' });
    c.ok(closed.ok === false, 'команды плееру при закрытом окне отклоняются', closed.error ?? '');

    await s.click('open-player');
    await s.openPlayer();
    c.near(await s.position(), 33.5, 0.05, 'после повторного открытия позиция восстановлена');
    c.eq((await s.debug()).state.status, 'paused', 'видео остановлено');

    // Настройка «открывать при запуске» сохраняется в проекте и на диске.
    await s.click('tab-files');
    await s.control.click('[data-testid="setting-openPlayerOnStart"]');
    await waitFor(async () => (await s.control.evaluate(async () => (await window.flare.getBootstrap()).project.settings.openPlayerOnStart)) === false, { timeout: 5000, message: 'настройка изменена' });
    await waitFor(
      () => {
        try {
          return JSON.parse(fs.readFileSync(path.join(s.dir, 'project.json'), 'utf8')).settings.openPlayerOnStart === false;
        } catch {
          return false;
        }
      },
      { timeout: 5000, message: 'сохранение проекта на диск' },
    );
    c.ok(true, 'изменение настройки сохранено в файле проекта');
    c.eq((await s.obs('control')).pageErrors.length, 0, 'нет ошибок в пульте');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function recovery(ctx) {
  const c = new Checks('recovery', 'Восстановление: сеанс, активная пауза, резервная копия проекта');
  const dir = makeTempDir();
  const track = { id: 'trk-10', path: ctx.media.music10s, name: 'music-10s.mp3' };
  const p1 = { id: 'pau-1', name: 'Первая', start: 10, end: 20, musicId: 'trk-10', fadeIn: 0.5, fadeOut: 0.5 };
  const project = ctx.makeProject({ video: ctx.media.video, tracks: [track], pauses: [p1] });
  seedProject(dir, project);
  const writeSession = (data) => fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ updatedAt: Date.now(), ...data }), 'utf8');

  // 1. Нештатное завершение: позиция восстановлена, пульт предупреждает.
  writeSession({ position: 12.5, status: 'paused', activePauseId: null, cleanExit: false });
  let s = await openSession(ctx, { dir, seed: false });
  try {
    const boot = await s.control.evaluate(async () => window.flare.getBootstrap());
    c.eq(boot.recovery.uncleanShutdown, true, 'признак нештатного завершения передан в пульт');
    const ui = await toasts(s);
    c.ok(ui.some((t) => /нештатно/.test(t)), 'пульт сообщает о нештатном завершении', ui.join(' | '));
    await s.openPlayer();
    c.near(await s.position(), 12.5, 0.05, 'позиция восстановлена из сеанса');
    c.eq((await s.debug()).state.status, 'paused', 'видео остановлено');
  } finally {
    await s.close();
  }

  // 2. Сеанс с активной паузой.
  writeSession({ position: 10, status: 'pauseActive', activePauseId: 'pau-1', cleanExit: true });
  s = await openSession(ctx, { dir, seed: false });
  try {
    await s.openPlayer();
    const d = await s.debug();
    c.eq(d.state.status, 'pauseActive', 'плеер восстановил активную паузу');
    c.near(d.snap.holdFrameTime, 10, 0.02, 'удерживается кадр начала паузы');
    c.eq((await s.screenFrame()).frame, frameOf(10), 'на экране кадр №300');
    await waitFor(async () => (await musicState(s)) === 'playing', { timeout: 8000, message: 'музыка паузы' });
    c.ok(true, 'музыка паузы включилась');
    const res = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    c.eq(res.to, 20, 'продолжение с конца паузы');
  } finally {
    await s.close();
  }

  // 3. Сеанс с ручной паузой и удержанием кадра: на экране зала остаётся кадр
  //    остановки, точка продолжения восстановлена.
  writeSession({ position: 80, status: 'paused', activePauseId: null, resumeTarget: 80, holdFrameTime: 71.5, cleanExit: true });
  s = await openSession(ctx, { dir, seed: false });
  try {
    await s.openPlayer();
    const d = await s.debug();
    c.eq(d.state.status, 'paused', 'плеер восстановил ручную паузу');
    c.near(d.snap.resumeTarget, 80, 0.02, 'точка продолжения восстановлена из сеанса');
    c.near(d.snap.holdFrameTime, 71.5, 0.05, 'удерживаемый кадр восстановлен из сеанса');
    c.near(d.snap.position, 80, 0.02, 'текущая позиция — выбранная точка');
    c.eq((await s.screenFrame()).frame, frameOf(71.5), 'на экране зала кадр остановки, а не выбранная точка');
    c.ok(await s.exists('[data-testid="hall-marker"]'), 'на шкале показана метка «ЗАЛ»');
    const res = await s.commandThenEvent({ type: 'play' }, 'holdResumed', { timeout: 8000 });
    c.near(res.to, 80, 0.02, 'запуск с восстановленной точки');
    await sleep(300);
    c.ok((await s.position()) >= 80, 'воспроизведение идёт от выбранной точки');
  } finally {
    await s.close();
  }

  // 4. Повреждённый файл проекта: восстановление из резервной копии.
  fs.writeFileSync(path.join(dir, 'project.json'), '{ "version": 1, "name": "повреждён', 'utf8');
  fs.writeFileSync(path.join(dir, 'project.bak.json'), JSON.stringify({ ...project, name: 'Из резервной копии' }, null, 2), 'utf8');
  writeSession({ position: 0, status: 'paused', activePauseId: null, cleanExit: true });
  s = await openSession(ctx, { dir, seed: false });
  try {
    const boot = await s.control.evaluate(async () => window.flare.getBootstrap());
    c.eq(boot.recovery.recoveredFromBackup, true, 'проект восстановлен из резервной копии');
    c.eq(boot.project.name, 'Из резервной копии', 'использован проект из резервной копии');
    const ui = await toasts(s);
    c.ok(ui.some((t) => /резервной копии/.test(t)), 'пульт сообщает о восстановлении', ui.join(' | '));
    await s.openPlayer();
    c.eq((await s.debug()).state.status, 'paused', 'плеер открыт с восстановленным проектом');
  } finally {
    await s.close();
  }

  // 5. Сеанс во время воспроизведения: показ продолжается автоматически.
  writeSession({ position: 22.5, status: 'playing', activePauseId: null, cleanExit: true });
  s = await openSession(ctx, { dir, seed: false });
  try {
    await s.openPlayer();
    await waitFor(async () => (await s.debug()).state.status === 'playing' && (await s.position()) > 23, { timeout: 10000, message: 'автозапуск' });
    const d = await s.debug();
    c.eq(d.state.status, 'playing', 'видео запустилось автоматически после восстановления сеанса');
    c.ok(d.snap.position > 22.5, 'воспроизведение продолжено с сохранённой позиции', d.snap.position.toFixed(2));

    // Закрытие и повторное открытие окна плеера — показ продолжается.
    await s.click('close-player');
    await waitFor(() => s.driver.playerPage === null, { message: 'закрытие плеера', timeout: 10000 });
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8'));
    c.eq(saved.status, 'playing', 'в сеансе сохранён статус воспроизведения');
    await s.click('open-player');
    await s.openPlayer();
    await waitFor(async () => (await s.debug()).state.status === 'playing' && (await s.position()) > saved.position, { timeout: 10000, message: 'автозапуск после повторного открытия' });
    c.ok(true, 'после повторного открытия плеера показ продолжается автоматически');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function security(ctx) {
  const c = new Checks('security', 'Безопасность: CSP, доступ к файлам, роли окон');
  const project = ctx.makeProject({ video: ctx.media.video, settings: { openPlayerOnStart: false } });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer({ viaUi: true });
    await sleep(500);
    const obsC = await s.obs('control');
    const obsP = await s.obs('player');
    c.eq(obsC.csp.length + obsP.csp.length, 0, 'при обычной работе приложения нарушений CSP нет', [...obsC.csp, ...obsP.csp].join(' | '));

    // Дальше намеренно нарушаем политику — сообщения браузера об этом ожидаемы.
    s.muteConsole(true);

    // Встроенный скрипт запрещён политикой (eval через CDP не проверяется: отладочный
    // протокол выполняет код в обход CSP).
    const inline = await s.control.evaluate(
      () =>
        new Promise((resolve) => {
          const before = window.__obs.csp.length;
          const el = document.createElement('script');
          el.textContent = 'window.__inlineRan = true';
          document.head.appendChild(el);
          setTimeout(() => resolve({ ran: window.__inlineRan === true, violations: window.__obs.csp.slice(before) }), 250);
        }),
    );
    c.ok(inline.ran === false && inline.violations.length >= 1, 'CSP запрещает встроенные скрипты', inline.violations.join(' | '));
    // Внешние запросы запрещены.
    const ext = await s.control.evaluate(async () => {
      try {
        await fetch('https://example.com/');
        return 'ok';
      } catch (e) {
        return String(e);
      }
    });
    c.ok(ext !== 'ok', 'внешний сетевой запрос заблокирован', ext);

    // Медиафайлы отдаются только из проекта.
    const status = (p) =>
      s.control.evaluate(async (u) => {
        const r = await fetch(u);
        const st = r.status;
        await r.body?.cancel();
        return st;
      }, p);
    const inside = await status(`/__media__?p=${encodeURIComponent(ctx.media.video)}`);
    const outside = await status(`/__media__?p=${encodeURIComponent(path.join(os.tmpdir(), 'secret.txt'))}`);
    const repo = await status(`/__media__?p=${encodeURIComponent(path.resolve(process.cwd(), 'package.json'))}`);
    const traversal = await status(`/__media__?p=${encodeURIComponent(`${ctx.media.video}/../../../package.json`)}`);
    c.eq(inside, 200, 'файл видео из проекта доступен');
    c.ok(outside === 403 && repo === 403 && traversal === 403, 'файлы вне проекта недоступны (403)', `${outside}, ${repo}, ${traversal}`);
    const stat = await status('/..%2f..%2fpackage.json');
    c.eq(stat, 403, 'выход за пределы каталога сборки запрещён');

    // Роли окон: плеер не может управлять проектом и пультом.
    const role = await s.player.evaluate(async () => {
      const out = {};
      const calls = {
        openPlayer: () => window.flare.openPlayer(),
        closePlayer: () => window.flare.closePlayer(),
        updateProject: () => window.flare.updateProject({ name: 'взлом' }),
        newProject: () => window.flare.newProject(),
        pickVideo: () => window.flare.pickVideo(),
        command: () => window.flare.command({ type: 'play' }),
      };
      for (const [name, fn] of Object.entries(calls)) {
        try {
          await fn();
          out[name] = 'ok';
        } catch (e) {
          out[name] = String(e?.message ?? e);
        }
      }
      return out;
    });
    c.ok(Object.values(role).every((v) => /Только пульт/.test(v)), 'плеер не может вызывать команды пульта', JSON.stringify(role));
    const unchanged = await s.control.evaluate(async () => (await window.flare.getBootstrap()).project.name);
    c.eq(unchanged, 'E2E', 'проект не изменён');

    // В окнах нет Node-интеграции.
    const node = await s.player.evaluate(() => ({ require: typeof window.require, process: typeof window.process, module: typeof window.module }));
    c.ok(node.require === 'undefined' && node.process === 'undefined' && node.module === 'undefined', 'в окнах нет доступа к Node.js', JSON.stringify(node));

    c.eq((await s.obs('control')).pageErrors.length + (await s.obs('player')).pageErrors.length, 0, 'нет ошибок страниц');
  } finally {
    await s.close();
  }
  return c;
}

export default [
  { id: 'long-video', title: 'Часовое видео: дальние переходы, пауза в середине, конец файла', run: longVideo },
  { id: 'standby', title: 'Резервный видеоэлемент: чередование, длинный GOP, короткое упреждение', run: standby },
  { id: 'audio-routing', title: 'Звук: музыка через Web Audio, громкость видео, ошибки треков', run: audioRouting },
  { id: 'audio-leveling', title: 'Выравнивание громкости: громкий звук опускается, тихий поднимается', run: audioLeveling },
  { id: 'startup-settings', title: 'Настройки запуска: плеер при старте, полный экран, превью, громкость', run: startupSettings },
  { id: 'recovery', title: 'Восстановление: сеанс, активная пауза, резервная копия проекта', run: recovery },
  { id: 'security', title: 'Безопасность: CSP, доступ к файлам, роли окон', run: security },
];
