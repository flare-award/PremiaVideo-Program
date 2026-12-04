/** Быстрая проверка: пульт и плеер запускаются, видео загружается и воспроизводится. */

import { Checks, openSession, waitFor } from '../lib/util.mjs';

export async function run(ctx) {
  const c = new Checks('smoke', 'Запуск приложения и загрузка видео');
  // Плеер открывается кнопкой пульта — проверяем и состояние до открытия окна.
  const project = ctx.makeProject({ video: ctx.media.video, settings: { openPlayerOnStart: false } });
  const s = await openSession(ctx, { project });
  try {
    const control = s.control;
    c.ok(await control.evaluate(() => Boolean(document.querySelector('.app'))), 'пульт отрисован');
    const title = await control.title();
    c.ok(title.includes('FLARE Player'), 'заголовок окна пульта', title);
    const ui = await control.evaluate(() => ({
      continue: Boolean(document.querySelector('[data-testid="continue"]')),
      timeline: Boolean(document.querySelector('[data-testid="timeline"]')),
      next: Boolean(document.querySelector('.next')),
      preview: Boolean(document.querySelector('.preview img')),
    }));
    c.ok(ui.continue && ui.timeline && ui.next && ui.preview, 'главные элементы пульта на месте', JSON.stringify(ui));
    const status = (await s.text('.chips')) ?? '';
    c.ok(/НЕТ ВИДЕО/.test(status), 'до открытия плеера: «НЕТ ВИДЕО»', status);

    await s.openPlayer({ viaUi: true });
    c.ok(await s.player.evaluate(() => document.querySelectorAll('video').length === 2), 'в окне плеера два видеоэлемента');
    const d = await s.debug();
    c.eq(d.state.status, 'paused', 'видео загружено и остановлено');
    c.near(d.snap.duration, 90, 0.1, 'длительность видео 90 с');
    c.eq(d.snap.frameRate > 0, true, 'частота кадров определена');

    // Скорость измеряется на участке после старта: задержка запуска (инициализация
    // декодера, загрузка данных) к скорости воспроизведения отношения не имеет.
    await s.commandOk({ type: 'play' });
    await waitFor(async () => (await s.position()) > 0.5, { message: 'воспроизведение' });
    const t1 = Date.now();
    const p1 = await s.position();
    await waitFor(async () => (await s.position()) > 2.5, { message: 'воспроизведение' });
    const pos = await s.position();
    const speed = (pos - p1) / ((Date.now() - t1) / 1000);
    c.near(speed, 1, 0.25, 'скорость воспроизведения близка к реальному времени');
    const screen = await s.screenFrame();
    c.near(screen.frame / 30, pos, 0.5, 'на экране кадр, соответствующий позиции');
    // Превью во время воспроизведения: первый кадр сразу и обновление следом.
    // Частота превью ограничивается его стоимостью (на стенде без GPU — около 1 кадра/с),
    // поэтому проверяем именно факт обновления, а не количество кадров.
    await waitFor(async () => (await s.obs('control')).previews >= 2, { timeout: 6000, message: 'кадры превью' });
    await s.commandOk({ type: 'pause' });
    c.eq((await s.debug()).state.status, 'paused', 'пауза по команде');

    const obsCtl = await s.obs('control');
    const obsPlayer = await s.obs('player');
    c.eq(obsCtl.pageErrors.length + obsPlayer.pageErrors.length, 0, 'нет ошибок страниц', JSON.stringify([...obsCtl.pageErrors, ...obsPlayer.pageErrors]));
    c.ok(obsCtl.previews >= 2, 'пульт получает кадры превью', `кадров: ${obsCtl.previews}`);
  } finally {
    await s.close();
  }
  return c;
}

export default { id: 'smoke', title: 'Запуск приложения и загрузка видео', run };
