/**
 * Режим удержания кадра на паузе: зрители видят кадр остановки, перемотка
 * оператора видна только в пульте, а видео переходит на выбранную точку
 * после «Продолжить».
 */

import { checkSkipped } from '../lib/analysis.mjs';
import { Checks, openSession, readImageFrame, sleep, waitFor } from '../lib/util.mjs';

const FPS = 30;
const frameOf = (t) => Math.floor(t * FPS + 1e-6);

export async function run(ctx) {
  const c = new Checks('hold-pause', 'Пауза с удержанием кадра: перемотка видна только в пульте');
  const track = { id: 'trk-10', path: ctx.media.music10s, name: 'music-10s.mp3' };
  const pauses = [
    { id: 'pau-1', name: 'П-1', start: 10, end: 20, musicId: 'trk-10', fadeIn: 0.3, fadeOut: 0.3 },
    { id: 'pau-2', name: 'П-2', start: 60, end: 65, musicId: 'trk-10' },
  ];
  const project = ctx.makeProject({ video: ctx.media.video, tracks: [track], pauses });
  const s = await openSession(ctx, { project });
  const channel = async (z) => (await s.debug()).channels.find((ch) => ch.zIndex === z);
  const previewFrame = () => readImageFrame(s.control, '[data-testid="pause-preview-img"]');
  /** Кадр в карточке паузы, снятый на позиции t (допускается предыдущий кадр). */
  const previewShows = async (t) => {
    const f = (await previewFrame())?.frame;
    return f === frameOf(t) || f === frameOf(t) - 1;
  };
  /** Щелчок мышью по ползунку в карточке паузы на доле шкалы (0…1). */
  const clickSlider = async (fraction) => {
    const sel = '[data-testid="pause-preview-seek"]';
    await s.control.$eval(sel, (el) => el.scrollIntoView({ block: 'center' }));
    const box = await (await s.control.$(sel)).boundingBox();
    await s.control.mouse.click(box.x + box.width * fraction, box.y + box.height / 2);
  };
  try {
    await s.openPlayer();
    await s.clearObs('player');
    await s.clearObs('control');

    // 1. Пауза срабатывает, зрители видят кадр её начала.
    await s.commandOk({ type: 'seek', time: 6, play: true });
    await s.waitEvent('pauseTriggered', { timeout: 15000 });
    await sleep(400);
    let d = await s.debug();
    c.eq(d.state.status, 'pauseActive', 'статус «пауза активна»');
    c.eq(d.state.holdMode, true, 'режим удержания кадра включён по умолчанию');
    c.near(d.snap.holdFrameTime, 10, 0.02, 'удерживается кадр начала паузы');
    c.eq(d.snap.resumeTarget, null, 'точка продолжения не выбрана — по умолчанию конец паузы');
    c.eq((await s.screenFrame()).frame, frameOf(10), 'на экране зала кадр №300 (10,000 с)');
    c.ok(await s.exists('[data-testid="pause-preview"]'), 'в пульте появилась карточка «сейчас на паузе»');
    await waitFor(async () => previewShows(10), { timeout: 15000, message: 'превью кадра остановки' });
    c.ok(true, 'превью в пульте показывает кадр остановки');
    c.ok(!(await s.exists('[data-testid="hall-marker"]')), 'метки «ЗАЛ» на шкале нет, пока точка не сдвинута');
    await waitFor(async () => (await s.debug()).snap.music.state === 'playing', { timeout: 6000, message: 'музыка паузы' });

    // 2. Перемотка назад во время паузы: зрители видят прежний кадр.
    await s.commandOk({ type: 'seek', time: 4 });
    await sleep(300);
    d = await s.debug();
    c.eq(d.state.status, 'pauseActive', 'пауза остаётся активной после перемотки');
    c.eq(d.snap.activePauseId, 'pau-1', 'активна та же пауза');
    c.near(d.snap.position, 4, 0.02, 'текущая позиция — выбранная точка продолжения (4 с)');
    c.near(d.snap.resumeTarget, 4, 0.02, 'точка продолжения 4 с');
    c.near(d.snap.holdFrameTime, 10, 0.02, 'удерживаемый кадр не изменился');
    c.near((await channel('2')).currentTime, 10, 0.02, 'видимый элемент остался на кадре остановки');
    c.eq((await s.screenFrame()).frame, frameOf(10), 'на экране зала по-прежнему кадр №300');
    c.ok(['playing', 'fadingIn'].includes(d.snap.music.state), 'музыка паузы продолжается', d.snap.music.state);
    await waitFor(async () => previewShows(4), { timeout: 15000, message: 'превью точки продолжения' });
    c.ok(true, 'превью в пульте показывает кадр выбранной точки (4 с)');
    c.ok(await s.exists('[data-testid="hall-marker"]'), 'на шкале появилась метка «ЗАЛ»');
    const note = (await s.textById('pause-preview-note')) ?? '';
    c.ok(note.includes('00:00:10'), 'превью подписано кадром на экране зала', note);
    const sub = (await s.text('.continue-sub')) ?? '';
    c.ok(sub.includes('00:00:04'), 'кнопка «Продолжить» показывает точку перехода', sub);
    c.eq(await s.textById('resume-from'), '00:00:04', 'в карточке паузы показана точка продолжения');

    // 3. «Продолжить»: видео переходит на выбранную точку и играет.
    const res = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    c.near(res.to, 4, 0.02, 'продолжение с выбранной точки (4 с)');
    c.near(res.from, 10, 0.02, 'из паузы, начавшейся на 10 с');
    await sleep(200);
    d = await s.debug();
    c.eq(d.state.status, 'playing', 'видео воспроизводится');
    c.ok(d.snap.position > 4 && d.snap.position < 6, 'воспроизведение идёт от 4 с', d.snap.position.toFixed(2));
    c.ok(!(await s.exists('[data-testid="pause-preview"]')), 'превью паузы скрыто после продолжения');

    // 4. Та же пауза срабатывает снова; перемотка вперёд ползунком в карточке
    //    тоже не видна зрителям.
    const ev2 = await s.waitNewEvent('pauseTriggered', { timeout: 15000 });
    c.eq(ev2.pauseId, 'pau-1', 'пауза сработала повторно');
    await sleep(300);
    await clickSlider(50 / 90);
    await waitFor(
      async () => {
        const t = (await s.debug()).snap.resumeTarget;
        return t !== null && Math.abs(t - 50) < 3;
      },
      { timeout: 5000, message: 'точка продолжения около 50 с' },
    );
    d = await s.debug();
    const target = d.snap.resumeTarget;
    c.ok(Math.abs(target - 50) < 3, 'ползунок в карточке перемотал точку продолжения к 50 с', target.toFixed(2));
    c.eq(d.state.status, 'pauseActive', 'пауза активна');
    c.eq((await s.screenFrame()).frame, frameOf(10), 'перемотка вперёд не видна зрителям');
    await waitFor(async () => previewShows(target), { timeout: 15000, message: 'превью выбранной точки' });
    c.ok(true, `превью в пульте показывает кадр выбранной точки (${target.toFixed(1)} с)`);
    const res2 = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    c.near(res2.to, target, 0.02, 'продолжение с выбранной точки');
    await sleep(300);
    d = await s.debug();
    c.ok(d.snap.position >= target && d.snap.position < target + 2, 'после «Продолжить» видео на выбранной точке', d.snap.position.toFixed(2));

    // 5. Перемотка во время «Продолжить» (пока затихает музыка) оставляет паузу активной.
    const ev3 = await s.commandThenEvent({ type: 'seek', time: 57, play: true }, 'pauseTriggered', { timeout: 12000 });
    c.eq(ev3.pauseId, 'pau-2', 'сработала вторая пауза');
    await sleep(300);
    const before = await s.eventCount('pauseResumed');
    await s.commandOk({ type: 'continue' });
    await s.commandOk({ type: 'seek', time: 54 });
    await sleep(300);
    d = await s.debug();
    c.eq(d.state.status, 'pauseActive', 'перемотка при продолжении вернула паузу');
    c.near(d.snap.resumeTarget, 54, 0.02, 'точка продолжения 54 с');
    c.eq(await s.eventCount('pauseResumed'), before, 'продолжение отменено — события pauseResumed не было');
    c.eq(await s.eventCount('resumeCancelled'), 1, 'событие resumeCancelled');
    c.eq((await s.screenFrame()).frame, frameOf(60), 'на экране зала кадр начала П-2 (№1800)');
    await waitFor(async () => (await s.debug()).snap.music.state === 'playing', { timeout: 8000, message: 'музыка после отмены' });
    c.ok(true, 'музыка паузы включилась заново');
    const res3 = await s.commandThenEvent({ type: 'continue' }, 'pauseResumed', { timeout: 8000 });
    c.near(res3.to, 54, 0.02, 'продолжение с 54 с');
    await s.waitNewEvent('pauseTriggered', { timeout: 15000, predicate: (e) => e.pauseId === 'pau-2' });
    await sleep(300);

    // 6. Настройка выключена: перемотка во время паузы сразу видна зрителям и снимает паузу.
    await s.click('tab-files');
    await s.click('setting-holdFrameOnPause');
    await waitFor(async () => (await s.debug()).state.holdMode === false, { timeout: 5000, message: 'настройка выключена' });
    c.ok(true, 'настройка выключается на ходу');
    await s.commandOk({ type: 'seek', time: 30 });
    await sleep(400);
    d = await s.debug();
    c.eq(d.state.status, 'paused', 'без удержания перемотка снимает паузу');
    c.eq(d.snap.activePauseId, null, 'активной паузы нет');
    c.eq((await s.screenFrame()).frame, frameOf(30), 'на экране зала кадр №900 (30,000 с)');

    const obsP = await s.obs('player');
    for (const p of pauses) await checkSkipped(c, s, obsP, p);
    c.eq(obsP.pageErrors.length, 0, 'нет ошибок в плеере');
    c.eq((await s.obs('control')).pageErrors.length, 0, 'нет ошибок в пульте');
  } finally {
    await s.close();
  }
  return c;
}

export default { id: 'hold-pause', title: 'Пауза с удержанием кадра: перемотка видна только в пульте', run };
