/**
 * Режим демонстрации экрана: видео рисуется в основной слой окна, а не в
 * отдельный аппаратный слой поверх него. Захват экрана (Discord, Zoom, OBS)
 * передаёт при этом картинку без размытия и «блоков».
 */

import { Checks, openSession, sleep, waitFor } from '../lib/util.mjs';

const FPS = 30;
const frameOf = (t) => Math.floor(t * FPS + 1e-6);

export async function run(ctx) {
  const c = new Checks('share-mode', 'Режим демонстрации экрана: видео в основном слое окна');
  // Удержание кадра выключено: сценарий проверяет видимые переходы на экране.
  const project = ctx.makeProject({ video: ctx.media.video, settings: { holdFrameOnPause: false } });
  const s = await openSession(ctx, { project });
  /** Точка поверх видео и её положение относительно кадра. */
  const guard = () =>
    s.player.evaluate(() => {
      const el = document.getElementById('capture-guard');
      const stage = document.getElementById('stage');
      const videos = [...document.querySelectorAll('#stage video')];
      const top = videos.find((v) => getComputedStyle(v).zIndex === '2') ?? videos[0];
      const r = el.getBoundingClientRect();
      const sr = stage.getBoundingClientRect();
      const vr = top.getBoundingClientRect();
      return {
        cls: document.body.classList.contains('share-safe'),
        display: getComputedStyle(el).display,
        zIndex: getComputedStyle(el).zIndex,
        background: getComputedStyle(el).backgroundColor,
        width: r.width,
        height: r.height,
        insideVideo: r.left >= vr.left && r.top >= vr.top && r.right <= vr.right && r.bottom <= vr.bottom,
        centered: Math.abs(r.left - sr.width / 2) <= 1 && Math.abs(r.top - sr.height / 2) <= 1,
        videoZ: videos.map((v) => Number(getComputedStyle(v).zIndex)),
      };
    });
  const screenIs = async (t, title) => {
    await waitFor(async () => (await s.screenFrame()).frame === frameOf(t), { timeout: 8000, message: `кадр ${t} с` });
    c.eq((await s.screenFrame()).frame, frameOf(t), title);
  };
  try {
    await s.openPlayer();

    // 1. Включён по умолчанию: точка поверх видео есть и не видна на глаз.
    let g = await guard();
    c.eq(g.cls, true, 'режим демонстрации включён по умолчанию');
    c.eq(g.display, 'block', 'точка поверх видео показана');
    c.eq(g.zIndex, '3', 'точка находится над обоими видео (z-index 3)');
    c.ok(Math.min(...g.videoZ) === 1 && Math.max(...g.videoZ) === 2, 'видео остаются на своих слоях (1 и 2)', g.videoZ.join(','));
    c.ok(g.width <= 2 && g.height <= 2, 'точка размером не больше одного пикселя', `${g.width}×${g.height}`);
    c.ok(g.insideVideo, 'точка лежит внутри кадра видео');
    c.ok(g.centered, 'точка находится в центре окна');
    c.ok(/rgba\(0, 0, 0, 0\.0\d+\)/.test(g.background), 'точка почти прозрачна', g.background);

    // 2. Видео показывается и воспроизводится как обычно.
    await s.commandOk({ type: 'seek', time: 5 });
    await screenIs(5, 'на экране зала кадр №150 (5,000 с)');
    await s.commandOk({ type: 'play' });
    await s.waitStatus('playing', { timeout: 5000 });
    await sleep(1200);
    c.eq((await s.debug()).state.status, 'playing', 'видео воспроизводится с точкой поверх него');
    await s.commandOk({ type: 'pause' });
    await s.waitStatus('paused', { timeout: 5000 });

    // 3. Настройка выключается на ходу — точка убирается.
    await s.click('tab-files');
    c.ok(await s.exists('[data-testid="setting-screenShareMode"]'), 'в настройках есть переключатель режима');
    const onText = (await s.textById('share-mode-status')) ?? '';
    c.ok(/основной слой/.test(onText), 'пояснение при включённом режиме', onText);
    await s.click('setting-screenShareMode');
    await waitFor(async () => (await guard()).cls === false, { timeout: 5000, message: 'режим выключен' });
    g = await guard();
    c.eq(g.display, 'none', 'точка убрана');
    const offText = (await s.textById('share-mode-status')) ?? '';
    c.ok(/размытой/.test(offText), 'пояснение при выключенном режиме', offText);
    const boot = await s.control.evaluate(async () => window.flare.getBootstrap());
    c.eq(boot.project.settings.screenShareMode, false, 'настройка сохранена в проекте');

    // 4. Включается обратно — точка возвращается, видео на месте.
    await s.click('setting-screenShareMode');
    await waitFor(async () => (await guard()).cls === true, { timeout: 5000, message: 'режим включён' });
    g = await guard();
    c.eq(g.display, 'block', 'точка вернулась');
    await s.commandOk({ type: 'seek', time: 20 });
    await screenIs(20, 'после переключения на экране кадр №600 (20,000 с)');

    const obsP = await s.obs('player');
    c.eq(obsP.pageErrors.length, 0, 'нет ошибок в плеере');
    c.eq((await s.obs('control')).pageErrors.length, 0, 'нет ошибок в пульте');
  } finally {
    await s.close();
  }
  return c;
}

export default { id: 'share-mode', title: 'Режим демонстрации экрана: видео в основном слое окна', run };
