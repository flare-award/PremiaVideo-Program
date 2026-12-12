/**
 * Сценарии 1–6, 10 и 13: остановка на нужном кадре, музыка, пропуск, следующая пауза,
 * ручная перемотка, тестовый режим, окончание видео.
 */

import { analyseRamp, checkSkipped, continuity, skippedFrames, visibleFrames } from '../lib/analysis.mjs';
import { Checks, openSession, sleep, waitFor } from '../lib/util.mjs';

const FPS = 30;
const near = (a, b, eps) => Math.abs(a - b) <= eps;
const frameOf = (t) => Math.floor(t * FPS + 1e-6);

// ─────────────────────────────────────────────────────────────────────────────

/** Диагностика решения об остановке и вывода кадров: журнал, разрывы, кадры. */
function dumpStop(d) {
  const frames = d.frames
    .slice(-16)
    .map((f) => `${f.t.toFixed(4)}@${f.at}(+${f.gap}, часы ${f.clock.toFixed(4)})`)
    .join(' ');
  const log = d.commands
    .slice(-6)
    .map((x) => `${x.at}:${x.type}[${x.before}→${x.after} @${x.pos}${x.note ? ` ${x.note}` : ''}]`)
    .join(' ');
  return `шаг кадра ${(d.state.frameDur * 1000).toFixed(1)} мс, запас ${d.state.lead.toFixed(2)}, разрывы [${d.state.frameGaps.map((g) => g.toFixed(0)).join(', ')}] мс, простои потока [${d.state.tickGaps
    .slice(-6)
    .map((g) => `${g.gap}@${g.at}`)
    .join(', ')}] мс | кадры: ${frames} | журнал: ${log}`;
}

export async function firstPause(ctx) {
  const c = new Checks('first-pause', 'Пауза №1: точный кадр, музыка, зацикливание, продолжение и пропуск');
  const track = { id: 'trk-short', path: ctx.media.musicShort, name: 'music-3s.wav' };
  const p1 = { id: 'pau-1', name: 'Первая пауза', start: 10, end: 20, musicId: 'trk-short', volume: 0.8, fadeIn: 1.5, fadeOut: 1.5 };
  // Превью отключено: на стенде без GPU кодирование превью занимает программный
  // рендерер и сбивает вывод кадров, а сценарий проверяет точность расписания пауз.
  // Работа пауз при включённом превью проверяется в next-pause, seeking и long-video.
  // Удержание кадра выключено: сценарий измеряет видимый подход к паузе.
  const project = ctx.makeProject({
    video: ctx.media.video,
    tracks: [track],
    pauses: [p1],
    settings: { openPlayerOnStart: false, previewEnabled: false, holdFrameOnPause: false },
  });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer({ viaUi: true });
    await s.clearObs('player');
    await s.clearObs('control');
    // Пять секунд до паузы: стартовый рывок декодера успевает пройти, и к паузе
    // плеер подходит с установившимся выводом кадров.
    await s.commandOk({ type: 'seek', time: 5, play: true });

    // 1. Остановка на правильном кадре
    const ev = await s.waitEvent('pauseTriggered', { timeout: 15000 });
    await sleep(300);
    const d = await s.debug();
    c.eq(ev.pauseId, 'pau-1', 'событие pauseTriggered для первой паузы');
    c.ok(ev.exactFrame === true, 'остановка на точном кадре (подготовлен заранее)', `exactFrame=${ev.exactFrame}`);
    c.near(ev.frameTime, 10, 0.02, 'время удерживаемого кадра = начало паузы (10,000 с)');
    c.eq(d.state.status, 'pauseActive', 'статус «пауза активна»');
    c.eq(d.snap.activePauseId, 'pau-1', 'активна первая пауза');
    const obsBefore = await s.obs('player');
    const beforeResume = visibleFrames(obsBefore.frames, obsBefore.z);
    const overshoot = skippedFrames(obsBefore, p1);
    c.ok(overshoot.length === 0, 'нет ни одного кадра за началом паузы до переключения', overshoot.map((f) => `${f.el}:${f.t.toFixed(4)}@${f.shownAt.toFixed(0)}`).join(', '));
    const lastBefore = Math.max(...beforeResume.filter((f) => f.t < 10 - 0.001).map((f) => f.t));
    // Решение об остановке принимает плеер: по кадру, либо по защите от задержки
    // кадров, либо по медиа-часам, если кадры не приходят вовсе. Проверяем именно
    // то решение, которое он принял, сверяя его с независимой записью кадров браузера.
    const stop = d.lastStop;
    c.ok(stop !== null && stop.pauseId === 'pau-1', 'плеер зафиксировал остановку перед паузой', stop ? `причина: ${stop.reason}` : 'записи нет');
    const recBefore = stop ? obsBefore.frames.filter((f) => f.el === stop.topIndex && f.at <= stop.at) : [];
    const lastRec = recBefore.length ? recBefore[recBefore.length - 1] : null;
    const realGap = lastRec ? stop.at - lastRec.at : Infinity;
    const frameMs = stop ? stop.frameDur * 1000 : NaN;
    if (stop?.reason === 'frame') {
      const limit = stop.target - stop.lead * stop.frameDur - 0.002;
      c.ok(
        lastBefore >= limit && lastBefore < 10 - 0.001,
        'остановка на первом кадре, достигшем расчётного запаса',
        `${lastBefore.toFixed(4)} с ≥ ${limit.toFixed(4)} с (запас ${stop.lead.toFixed(2)} кадра по ${frameMs.toFixed(1)} мс)`,
      );
    } else if (stop?.reason === 'stall') {
      // Защита от задержки кадра: элемент намеренно останавливается раньше, чтобы
      // после простоя декодер не показал кадр из паузы.
      const threshold = frameMs + Math.max(12, frameMs * 0.5);
      c.ok(realGap > threshold, 'защита от задержки кадра сработала обоснованно', `кадр показан за ${realGap.toFixed(0)} мс до остановки (порог ${threshold.toFixed(0)} мс)`);
      c.ok(stop.clock >= stop.target - stop.frameDur * 2 - 0.002, 'медиа-часы подошли к началу паузы', `${stop.clock.toFixed(4)} с при цели ${stop.target.toFixed(4)} с`);
      c.info('остановка по защите от задержки кадра', `последний кадр ${lastBefore.toFixed(4)} с, простой ${realGap.toFixed(0)} мс, до паузы ${(10 - lastBefore).toFixed(3)} с`);
      console.log(`    [остановка] защита от задержки кадра: ${dumpStop(d)}`);
    } else if (stop?.reason === 'clock') {
      c.ok(!stop.frameCurrent || realGap >= 500, 'остановка по часам обоснована отсутствием кадров', `кадр показан за ${realGap.toFixed(0)} мс до остановки`);
      c.info('остановка по медиа-часам', `последний кадр ${lastBefore.toFixed(4)} с, простой ${realGap.toFixed(0)} мс, до паузы ${(10 - lastBefore).toFixed(3)} с`);
      console.log(`    [остановка] по медиа-часам: ${dumpStop(d)}`);
    }
    c.info('последний кадр перед паузой', `${lastBefore.toFixed(4)} с (кадр ${Math.round(lastBefore * FPS)}), до паузы ${(10 - lastBefore).toFixed(3)} с`);
    const scr1 = await s.screenFrame();
    c.eq(scr1.frame, frameOf(10), 'на экране зала кадр №300 (10,000 с) — проверено по пикселям');
    c.ok(!scr1.rect.blackout, 'нет чёрного экрана');
    c.ok(d.channels.every((ch) => ch.readyState >= 2), 'оба видеоэлемента готовы (нет декодированной задержки)');
    c.info('частота кадров по оценке плеера', `${d.snap.frameRate} кадр/с, запас ${d.state.guardDur.toFixed(4)} с, упреждение ${d.state.lookahead.toFixed(1)} с`);

    // 2. Плавное включение музыки
    await waitFor(async () => (await s.debug()).snap.music.state === 'playing', { timeout: 8000, message: 'музыка играет' });
    const gainIn = (await s.obs('player')).gain;
    const ramp = analyseRamp(gainIn, 1, 0, 0.8, 1.5);
    c.eq((await s.debug()).music.backend, 'buffer', 'музыка воспроизводится из декодированного буфера Web Audio');
    c.eq((await s.debug()).music.ctx, 'running', 'AudioContext запущен');
    c.ok(ramp.monotonic, 'усиление растёт монотонно, без скачков вниз', `выборок: ${ramp.samples}`);
    // Максимальная скорость косинусного перехода: (π/2)·ΔV/T.
    const maxRateIn = (Math.PI / 2) * (0.8 / 1.5);
    c.ok(ramp.maxRate <= maxRateIn * 1.5, 'усиление меняется плавно, без скачков', `макс. скорость ${ramp.maxRate.toFixed(3)}/с при допустимой ${maxRateIn.toFixed(3)}/с (пауза между выборками до ${ramp.maxGapMs.toFixed(0)} мс)`);
    c.ok(ramp.duration !== null && Math.abs(ramp.duration - ramp.expected) <= 0.2, 'длительность и форма fade-in соответствуют настройке 1,5 с', `измерено ${ramp.duration?.toFixed(2)} с, ожидалось ${ramp.expected?.toFixed(2)} с`);
    c.near(gainIn[gainIn.length - 1].v, 0.8, 0.02, 'усиление достигло заданной громкости 80 %');
    c.eq(await s.eventCount('musicError'), 0, 'нет ошибок музыки');

    // 3. Зацикливание короткого трека
    await waitFor(async () => (await s.debug()).snap.music.loopCount >= 2, { timeout: 15000, message: 'два повтора трека' });
    const loops = await s.eventCount('musicLoop');
    c.ok(loops >= 2, 'короткий трек (3 с) зациклился автоматически', `повторов: ${loops}`);
    const playing = (await s.obs('player')).gain.filter((g) => g.state === 'playing');
    const levels = playing.map((g) => g.level);
    c.ok(levels.length > 50 && levels.reduce((a, b) => a + b, 0) / levels.length > 0.02, 'сигнал музыки присутствует (анализатор)', `выборок ${levels.length}, средний уровень ${(levels.reduce((a, b) => a + b, 0) / Math.max(1, levels.length)).toFixed(3)}`);
    const minV = Math.min(...playing.map((g) => g.v));
    const maxV = Math.max(...playing.map((g) => g.v));
    c.ok(minV >= 0.77 && maxV <= 0.83, 'громкость не проваливается в момент повтора', `мин ${minV.toFixed(3)}, макс ${maxV.toFixed(3)}`);
    const scr2 = await s.screenFrame();
    c.eq(scr2.frame, frameOf(10), 'после 8+ секунд паузы на экране всё тот же кадр №300');
    c.near((await s.debug()).snap.position, 10, 0.02, 'позиция не смещается во время паузы');
    const ui = await s.text('[data-testid="active-pause"]');
    c.ok(ui && ui.includes('Первая пауза'), 'пульт показывает активную паузу', ui ?? '');
    c.ok((await s.textById('music-track')) === 'music-3s.wav', 'пульт показывает имя текущего трека');

    // 4. «Продолжить»: плавное затухание
    const tPress = await s.player.evaluate(() => performance.now());
    await s.control.keyboard.press('Space');
    const resumed = await s.waitEvent('pauseResumed', { timeout: 8000, context: `нажатие на ${tPress.toFixed(0)} мс` });
    const gainOut = (await s.obs('player')).gain.filter((g) => g.at >= tPress);
    const rampOut = analyseRamp(gainOut, -1, 0.8, 0, 1.5);
    c.ok(rampOut.monotonic, 'усиление убывает монотонно, без скачков вверх');
    c.ok(rampOut.maxRate <= maxRateIn * 1.5, 'затухание плавное, без скачков', `макс. скорость ${rampOut.maxRate.toFixed(3)}/с`);
    c.ok(rampOut.duration !== null && Math.abs(rampOut.duration - rampOut.expected) <= 0.2, 'длительность и форма fade-out соответствуют настройке 1,5 с', `измерено ${rampOut.duration?.toFixed(2)} с, ожидалось ${rampOut.expected?.toFixed(2)} с`);
    c.eq((await s.debug()).snap.music.state, 'off', 'музыка остановлена после затухания');

    // 5. Полный пропуск без показа пропущенных кадров
    c.eq(resumed.from, 10, 'переход с начала паузы');
    c.eq(resumed.to, 20, 'переход к концу паузы');
    const obsP = await s.obs('player');
    const after = await s.debug();
    const tNow = await s.now();
    c.eq(after.state.status, 'playing', 'воспроизведение продолжено');
    const skipped = skippedFrames(obsP, p1);
    c.ok(skipped.length === 0, 'ни один кадр из пропускаемого участка 10–20 с не был показан', skipped.slice(0, 5).map((f) => `${f.el}:${f.t.toFixed(4)}@${f.shownAt.toFixed(0)}`).join(', '));
    const vis = visibleFrames(obsP.frames, obsP.z);
    const idx = vis.findIndex((f) => near(f.t, 10, 0.02));
    const firstAfter = idx >= 0 ? vis.slice(idx + 1).find((f) => !near(f.t, 10, 0.02)) : null;
    c.ok(firstAfter && firstAfter.t >= 20 - 0.002 && firstAfter.t < 20.2, 'первый кадр после паузы — кадр конца паузы', firstAfter ? `${firstAfter.t.toFixed(3)} с` : 'не найден');
    const elapsed = firstAfter ? (tNow - firstAfter.shownAt) / 1000 : NaN;
    c.near(after.snap.position, 20 + elapsed, 0.4, 'позиция растёт в реальном времени сразу после конца паузы');
    c.info('задержка между показом кадра конца паузы и проверкой', `${elapsed.toFixed(2)} с`);
    const posBeforeShot = await s.position();
    const scr3 = await s.screenFrame();
    c.near(scr3.frame / FPS, posBeforeShot, 0.4, 'на экране кадр, соответствующий текущей позиции');
    c.ok(scr3.frame >= frameOf(20), 'показан кадр после конца паузы', `кадр ${scr3.frame}`);
    const afterFrames = vis.filter((f) => firstAfter && f.el === firstAfter.el && f.at >= firstAfter.at);
    const cont = continuity(afterFrames, FPS, obsP.z);
    c.ok(cont.maxGap <= 3, 'после перехода кадры идут без пропусков', `макс. разрыв ${cont.maxGap} кадр(а) на ${cont.frames} кадрах`);
    if (cont.maxGap > 3) {
      console.log(
        `    [продолжение] разрыв ${cont.maxGap}: ${afterFrames.map((f) => `${f.t.toFixed(4)}@${f.at.toFixed(0)}`).join(' ')} | ${dumpStop(after)}`,
      );
    }
    c.eq(after.snap.nextPauseId, null, 'следующей паузы нет');
    const obsCtl = await s.obs('control');
    c.eq(obsCtl.pageErrors.length, 0, 'нет ошибок в пульте', obsCtl.pageErrors.join(' | '));
    c.eq((await s.obs('player')).pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function nextPause(ctx) {
  const c = new Checks('next-pause', 'Следующая пауза срабатывает точно, обратный отсчёт в пульте');
  const tracks = [
    { id: 'trk-short', path: ctx.media.musicShort, name: 'music-3s.wav' },
    { id: 'trk-10', path: ctx.media.music10s, name: 'music-10s.mp3' },
  ];
  const pauses = [
    { id: 'pau-1', name: 'Первая пауза', start: 10, end: 20, musicId: 'trk-short' },
    { id: 'pau-2', name: 'Вторая пауза', start: 30, end: 35, musicId: 'trk-10', volume: 0.6, fadeIn: 1, fadeOut: 1 },
  ];
  // Удержание кадра выключено: сценарий проверяет видимый переход к паузе.
  const project = ctx.makeProject({ video: ctx.media.video, tracks, pauses, settings: { holdFrameOnPause: false } });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer();
    await s.clearObs('player');
    await s.clearObs('control');
    await s.commandOk({ type: 'seek', time: 25, play: true });
    await sleep(600);
    const name = await s.textById('next-pause-name');
    c.eq(name, 'Вторая пауза', 'пульт показывает имя следующей паузы');
    const cd1 = await s.textById('countdown');
    await sleep(1200);
    const cd2 = await s.textById('countdown');
    const toSec = (t) => {
      const parts = t.split(':').map(Number);
      return parts.reduce((a, b) => a * 60 + b, 0);
    };
    c.ok(cd1 && cd2 && toSec(cd2) < toSec(cd1), 'обратный отсчёт идёт в реальном времени', `${cd1} → ${cd2}`);
    const clock = await s.textById('start-clock');
    c.ok(/^\d{2}:\d{2}:\d{2}$/.test(clock ?? ''), 'показано расчётное время начала паузы', clock ?? '');
    const states = await s.control.$$eval('[data-testid="timeline"] [data-pause-id]', (els) => els.map((e) => [e.dataset.pauseId, e.dataset.state]));
    c.ok(states.some(([id, st]) => id === 'pau-2' && st === 'next') && states.some(([id, st]) => id === 'pau-1' && st === 'passed'), 'на шкале: первая пауза пройдена, вторая — следующая', JSON.stringify(states));

    const ev = await s.waitEvent('pauseTriggered', { timeout: 12000 });
    await sleep(250);
    c.eq(ev.pauseId, 'pau-2', 'сработала вторая пауза');
    c.ok(ev.exactFrame === true, 'остановка на точном кадре');
    c.near(ev.frameTime, 30, 0.02, 'удерживается кадр 30,000 с');
    const scr = await s.screenFrame();
    c.eq(scr.frame, frameOf(30), 'на экране кадр №900');
    await waitFor(async () => (await s.debug()).snap.music.state === 'playing', { timeout: 6000, message: 'музыка паузы' });
    c.near((await s.debug()).snap.music.gain, 0.6, 0.01, 'громкость музыки соответствует настройке паузы (60 %)');
    c.eq(await s.eventCount('pauseTriggered'), 1, 'первая пауза не сработала повторно');
    const obsP = await s.obs('player');
    c.eq(skippedFrames(obsP, pauses[0]).length + skippedFrames(obsP, pauses[1]).length, 0, 'пропущенные участки не показывались');

    await s.click('continue');
    await s.waitEvent('pauseResumed', { timeout: 8000 });
    await sleep(500);
    const d = await s.debug();
    c.eq(d.state.status, 'playing', 'после «Продолжить» воспроизведение идёт');
    c.ok(d.snap.position >= 35 && d.snap.position < 37.5, 'позиция сразу после конца второй паузы', d.snap.position.toFixed(3));
    c.eq(d.snap.nextPauseId, null, 'следующей паузы больше нет');
    await waitFor(async () => (await s.text('.next'))?.includes('Все паузы пройдены'), { timeout: 5000, message: 'пульт: все паузы пройдены' });
    c.ok(true, 'пульт сообщает, что все паузы пройдены');
    const scr2 = await s.screenFrame();
    c.ok(scr2.frame >= frameOf(35), 'на экране кадр после конца паузы', `кадр ${scr2.frame}`);
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function seeking(ctx) {
  const c = new Checks('seeking', 'Ручная перемотка не нарушает порядок пауз');
  const pauses = [
    { id: 'pau-1', name: 'П-1', start: 10, end: 20 },
    { id: 'pau-2', name: 'П-2', start: 30, end: 35 },
    { id: 'pau-3', name: 'П-3', start: 50, end: 55 },
  ];
  const project = ctx.makeProject({ video: ctx.media.video, pauses });
  const s = await openSession(ctx, { project });
  const pos = async () => (await s.debug()).snap.position;
  const next = async () => (await s.debug()).snap.nextPauseId;
  try {
    await s.openPlayer();
    await s.clearObs('player');
    await s.clearObs('control');

    await s.commandOk({ type: 'seek', time: 28 });
    c.near(await pos(), 28, 0.02, 'переход на 28 с');
    c.eq(await next(), 'pau-2', 'следующая пауза после 28 с — П-2');
    c.eq((await s.debug()).state.status, 'paused', 'после перемотки видео остановлено');

    await s.commandOk({ type: 'nextPause' });
    c.near(await pos(), 27, 0.05, '«Следующая пауза»: за 3 с до П-2');
    await s.commandOk({ type: 'prevPause' });
    c.near(await pos(), 7, 0.05, '«Предыдущая пауза»: за 3 с до П-1');
    c.eq(await next(), 'pau-1', 'после перехода назад следующая — П-1');

    await s.commandOk({ type: 'seek', time: 32 });
    c.near(await pos(), 30, 0.02, 'клик внутрь паузы (32 с) привязан к ближайшей границе — началу (30 с)');
    c.eq(await next(), 'pau-2', 'следующая пауза — П-2');
    const ev2 = await s.commandThenEvent({ type: 'play' }, 'pauseTriggered', { timeout: 8000 });
    c.eq(ev2.pauseId, 'pau-2', 'воспроизведение с начала паузы сразу вызывает её');
    c.near(ev2.frameTime, 30, 0.02, 'кадр начала П-2');
    await s.commandOk({ type: 'continue' });
    await s.waitEvent('pauseResumed', { timeout: 8000 });
    await sleep(300);
    c.ok((await pos()) >= 35, 'продолжение с конца П-2');

    // Дальше проверяем привязку к границам пауз — для определённости видео стоит на паузе.
    await s.commandOk({ type: 'pause' });
    await s.commandOk({ type: 'seek', time: 32, mode: 'forward' });
    c.near(await pos(), 35, 0.02, 'перемотка вперёд изнутри паузы — к её концу (35 с)');
    c.eq(await next(), 'pau-3', 'следующая пауза — П-3');

    await s.commandOk({ type: 'seek', time: 60 });
    c.eq(await next(), null, 'после 60 с следующей паузы нет');
    await s.commandOk({ type: 'play' });
    await sleep(1500);
    c.eq(await s.eventCount('pauseTriggered'), 1, 'пройденные паузы не срабатывают повторно');
    c.ok((await pos()) > 61, 'воспроизведение идёт после 60 с', (await pos()).toFixed(2));
    const states = await s.control.$$eval('[data-testid="timeline"] [data-pause-id]', (els) => els.map((e) => e.dataset.state));
    c.ok(states.every((st) => st === 'passed'), 'на шкале все паузы отмечены как пройденные', states.join(','));

    await s.commandOk({ type: 'seek', time: 45 });
    c.eq(await next(), 'pau-3', 'переход назад на 45 с: следующая — П-3');
    const ev3 = await s.commandThenEvent({ type: 'play' }, 'pauseTriggered', { timeout: 8000 });
    c.eq(ev3.pauseId, 'pau-3', 'П-3 срабатывает после перехода назад');
    c.near(ev3.frameTime, 50, 0.02, 'кадр начала П-3');
    c.eq((await s.screenFrame()).frame, frameOf(50), 'на экране кадр №1500');
    await s.commandOk({ type: 'continue' });
    await s.waitEvent('pauseResumed', { timeout: 8000 });
    await sleep(300);

    // Привязка к границам пауз проверяется на остановленном видео.
    await s.commandOk({ type: 'pause' });
    await s.commandOk({ type: 'seek', time: 53 });
    c.near(await pos(), 55, 0.02, 'клик ближе к концу паузы (53 с) — к её концу (55 с)');
    await s.commandOk({ type: 'seek', time: 52 });
    c.near(await pos(), 50, 0.02, 'клик ближе к началу паузы (52 с) — к её началу (50 с)');
    await s.commandOk({ type: 'skip', delta: 3 });
    c.near(await pos(), 55, 0.02, 'шаг +3 с изнутри паузы — к её концу');
    await s.commandOk({ type: 'skip', delta: -3 });
    c.near(await pos(), 50, 0.02, 'шаг −3 с изнутри паузы — к её началу');
    await s.commandOk({ type: 'skip', delta: 10 });
    c.near(await pos(), 60, 0.05, 'шаг +10 с от 50 с (через паузу) — к 60 с');
    c.eq(await next(), null, 'после 60 с следующей паузы нет');

    await s.commandOk({ type: 'seek', time: 0 });
    c.eq(await next(), 'pau-1', 'с начала видео следующая — П-1');
    const obsP = await s.obs('player');
    for (const p of pauses) await checkSkipped(c, s, obsP, p);
    c.eq((await s.obs('player')).pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function testMode(ctx) {
  const c = new Checks('test-mode', 'Тестовый режим проверяет любую паузу без просмотра всего видео');
  const tracks = [{ id: 'trk-10', path: ctx.media.music10s, name: 'music-10s.mp3' }];
  const pauses = [
    { id: 'pau-1', name: 'Ранняя', start: 5, end: 8, musicId: 'trk-10' },
    { id: 'pau-2', name: 'Поздняя', start: 50, end: 55, musicId: 'trk-10', fadeIn: 0.5, fadeOut: 0.5 },
  ];
  const project = ctx.makeProject({ video: ctx.media.video, tracks, pauses });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer();
    await s.clearObs('player');
    await s.clearObs('control');
    await s.commandOk({ type: 'seek', time: 20 });
    const before = await s.position();

    await s.click('test-pau-2');
    await waitFor(async () => (await s.debug()).snap.test?.phase === 'playing', { timeout: 8000, message: 'тест: воспроизведение' });
    const d1 = await s.debug();
    c.ok(d1.snap.position >= 40 && d1.snap.position < 42, 'тест стартует за 10 с до начала паузы', d1.snap.position.toFixed(2));
    c.eq(d1.snap.test.pauseId, 'pau-2', 'тестируется выбранная пауза');
    c.ok(await s.exists('[data-testid="test-banner"]'), 'в пульте виден баннер тестового режима');
    await s.waitNewEvent('pauseTriggered', { timeout: 15000 });
    await sleep(300);
    const d2 = await s.debug();
    c.eq(d2.state.status, 'pauseActive', 'видео автоматически остановилось на паузе');
    c.near(d2.snap.holdFrameTime, 50, 0.02, 'удерживается кадр начала паузы');
    c.eq(d2.snap.test.phase, 'pause', 'фаза теста: пауза');
    await waitFor(async () => (await s.debug()).snap.music.state === 'playing', { timeout: 6000, message: 'музыка в тесте' });
    c.ok(true, 'музыка включилась');
    c.eq((await s.screenFrame()).frame, frameOf(50), 'на экране кадр начала паузы');
    const ui = await s.text('[data-testid="test-banner"]');
    c.ok(ui && ui.includes('Поздняя'), 'баннер показывает имя паузы', ui ?? '');

    await s.click('continue');
    await s.waitEvent('pauseResumed', { timeout: 8000 });
    await sleep(400);
    const d3 = await s.debug();
    c.eq(d3.snap.test.phase, 'resumed', 'фаза теста: продолжение');
    c.ok(d3.snap.position >= 55 && d3.snap.position < 57, 'видео перешло к концу паузы и продолжилось', d3.snap.position.toFixed(2));
    const fin = await s.waitNewEvent('testFinished', { timeout: 15000 });
    await sleep(300);
    const d4 = await s.debug();
    c.eq(d4.snap.test, null, 'тест завершён автоматически');
    c.near(d4.snap.position, before, 0.05, 'позиция возвращена к месту до теста', fin.restoredPosition.toFixed(3));
    c.eq(d4.state.status, 'paused', 'управление вернулось в обычный режим');
    c.ok(!(await s.exists('[data-testid="test-banner"]')), 'баннер теста скрыт');

    // Пауза в самом начале (до неё меньше 10 секунд)
    await s.click('test-pau-1');
    await waitFor(async () => (await s.debug()).snap.test?.phase === 'playing', { timeout: 8000, message: 'тест ранней паузы' });
    c.ok((await s.position()) < 1, 'тест ранней паузы стартует с начала видео', (await s.position()).toFixed(2));
    await s.waitNewEvent('pauseTriggered', { timeout: 12000, predicate: (e) => e.pauseId === 'pau-1' });
    await sleep(250);
    c.near((await s.debug()).snap.holdFrameTime, 5, 0.02, 'ранняя пауза: кадр 5,000 с');
    // Быстрый выход из теста клавишей T
    const markT = await s.mark();
    await s.control.keyboard.press('KeyT');
    await s.waitEvent('testFinished', { timeout: 8000, since: markT });
    const d5 = await s.debug();
    const journal = await s.journal();
    c.near(d5.snap.position, before, 0.05, 'после выхода из теста позиция восстановлена', journal);
    c.eq(d5.state.status, 'paused', 'видео остановлено после выхода из теста', journal);

    const obsP = await s.obs('player');
    for (const p of pauses) await checkSkipped(c, s, obsP, p);
    c.eq((await s.obs('player')).pageErrors.length, 0, 'нет ошибок в плеере');
  } finally {
    await s.close();
  }
  return c;
}

// ─────────────────────────────────────────────────────────────────────────────

export async function videoEnd(ctx) {
  const c = new Checks('video-end', 'Окончание видео: последний кадр или чёрный экран');
  const project = ctx.makeProject({ video: ctx.media.video, settings: { endBehavior: 'hold', holdFrameOnPause: false } });
  const s = await openSession(ctx, { project });
  try {
    await s.openPlayer();
    await s.clearObs('player');
    await s.clearObs('control');
    await s.commandOk({ type: 'seek', time: 87, play: true });
    await s.waitEvent('videoEnded', { timeout: 10000 });
    await sleep(400);
    const d = await s.debug();
    c.eq(d.state.status, 'ended', 'статус «видео завершено»');
    c.near(d.snap.position, d.snap.duration, 0.05, 'позиция в конце видео');
    const scr = await s.screenFrame();
    c.eq(scr.frame, 2699, 'на экране последний кадр (№2699)');
    c.ok(!d.snap.blackout, 'экран не затемнён (режим «последний кадр»)');
    const chips = (await s.text('.chips')) ?? '';
    c.ok(chips.includes('ВИДЕО ЗАВЕРШЕНО'), 'пульт показывает статус завершения', chips);

    await s.click('tab-files');
    await s.control.select('[data-testid="end-behavior"]', 'black');
    await waitFor(async () => (await s.debug()).snap.blackout === true, { timeout: 5000, message: 'затемнение' });
    const scr2 = await s.screenFrame();
    c.ok(scr2.rect.blackout, 'включён чёрный экран');
    const d2 = await s.debug();
    c.ok(d2.channels.some((ch) => ch.paused), 'видео остановлено');

    await s.control.select('[data-testid="end-behavior"]', 'hold');
    await waitFor(async () => (await s.debug()).snap.blackout === false, { timeout: 5000, message: 'последний кадр' });
    c.eq((await s.screenFrame()).frame, 2699, 'после возврата настройки снова виден последний кадр');

    await s.commandOk({ type: 'play' });
    await sleep(600);
    const d3 = await s.debug();
    c.eq(d3.state.status, 'playing', 'Play после окончания запускает видео заново');
    c.ok(d3.snap.position < 3, 'воспроизведение начато с начала', d3.snap.position.toFixed(2));
    c.eq(await s.eventCount('videoError'), 0, 'нет ошибок видео');
  } finally {
    await s.close();
  }
  return c;
}

export default [
  { id: 'first-pause', title: 'Пауза №1: точный кадр, музыка, зацикливание, продолжение и пропуск', run: firstPause },
  { id: 'next-pause', title: 'Следующая пауза срабатывает точно, обратный отсчёт в пульте', run: nextPause },
  { id: 'seeking', title: 'Ручная перемотка не нарушает порядок пауз', run: seeking },
  { id: 'test-mode', title: 'Тестовый режим проверяет любую паузу без просмотра всего видео', run: testMode },
  { id: 'video-end', title: 'Окончание видео: последний кадр или чёрный экран', run: videoEnd },
];
