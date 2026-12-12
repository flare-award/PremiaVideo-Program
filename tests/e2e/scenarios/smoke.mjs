/** Быстрая проверка: пульт и плеер запускаются, видео загружается и воспроизводится. */

import { Checks, openSession, readImageFrame, waitFor } from '../lib/util.mjs';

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
      preview: Boolean(document.querySelector('[data-testid="preview"]')),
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
    // Лента кадров на шкале времени и превью «что дальше» снимаются пультом
    // самостоятельно: проверяем, что кадры появляются и соответствуют позиции.
    const strip = await waitFor(
      async () => {
        const n = await control.evaluate(() => document.querySelectorAll('.tl-frame img').length);
        const slots = await control.evaluate(() => document.querySelectorAll('.tl-frame').length);
        return n > 0 && n === slots ? n : false;
      },
      { timeout: 20000, message: 'лента кадров шкалы' },
    );
    c.ok(strip >= 4, 'на шкале времени появилась лента кадров', `кадров: ${strip}`);
    const lastTime = await control.$eval('.tl-frame img:last-of-type', (el) => Number(el.getAttribute('data-frame-time')));
    const thumb = await readImageFrame(control, '.tl-frame img:last-of-type');
    c.eq(thumb?.frame, Math.floor(lastTime * 30 + 1e-6), `миниатюра соответствует позиции ${lastTime.toFixed(2)} с — проверено по пикселям`);

    const preview = await readImageFrame(control, '[data-testid="preview-img"]');
    c.ok(preview?.kind === 'image/jpeg', 'пульт показывает кадр «что дальше»', `${preview?.kind}, ${preview?.width}×${preview?.height}`);
    // Позиция превью — на 10 с впереди текущей; кадр сверяется со временем, на котором он снят.
    const ahead = await control.evaluate(() => Number(document.querySelector('[data-testid="preview"]').getAttribute('data-preview-time')));
    const now = await s.position();
    c.ok(ahead - now > 9.5 && ahead - now < 10.3, 'превью показывает позицию на 10 с впереди текущей', `${ahead.toFixed(2)} − ${now.toFixed(2)}`);
    const frameTime = await waitFor(
      async () => {
        const v = await control.$eval('[data-testid="preview-img"]', (el) => Number(el.getAttribute('data-frame-time')));
        return v > 10.5 ? v : false;
      },
      { timeout: 10000, message: 'обновление превью при воспроизведении' },
    );
    const fresh = await readImageFrame(control, '[data-testid="preview-img"]');
    c.eq(fresh?.frame, Math.floor(frameTime * 30 + 1e-6), `в превью кадр на ${frameTime.toFixed(1)} с — проверено по пикселям`);

    await s.commandOk({ type: 'pause' });
    c.eq((await s.debug()).state.status, 'paused', 'пауза по команде');

    const obsCtl = await s.obs('control');
    const obsPlayer = await s.obs('player');
    c.eq(obsCtl.pageErrors.length + obsPlayer.pageErrors.length, 0, 'нет ошибок страниц', JSON.stringify([...obsCtl.pageErrors, ...obsPlayer.pageErrors]));
  } finally {
    await s.close();
  }
  return c;
}

export default { id: 'smoke', title: 'Запуск приложения и загрузка видео', run };
