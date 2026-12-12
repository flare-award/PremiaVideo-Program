/**
 * Скрипт-наблюдатель, который выполняется в каждом окне до загрузки приложения.
 * Он не меняет поведение, а только записывает то, что происходит на экране:
 *  - каждый кадр, показанный видеоэлементами (requestVideoFrameCallback);
 *  - текущее значение усиления музыки (AudioParam);
 *  - события и телеметрию, приходящие в пульт;
 *  - факты создания аудиоконтекстов, аудиоэлементов и модулей AudioWorklet
 *    (для проверки маршрутизации звука).
 */

export const RECORDER_SCRIPT = `(() => {
  const obs = {
    frames: [], gain: [], z: [], events: [], telemetry: [], leveler: null,
    audioContexts: 0, audioElements: 0, mediaElementSources: 0, workletModules: 0, workletNodes: 0, csp: [], pageErrors: [],
  };
  document.addEventListener('securitypolicyviolation', (e) => obs.csp.push(e.violatedDirective + ': ' + (e.blockedURI || e.sourceFile || '')));
  window.__obs = obs;
  window.addEventListener('error', (e) => obs.pageErrors.push(String(e.message || e.error)));
  window.addEventListener('unhandledrejection', (e) => obs.pageErrors.push('unhandledrejection: ' + String(e.reason)));
  try {
    const f = window.flare;
    if (f) {
      f.on('flare:evt:player-event', (e) => obs.events.push({ at: Date.now(), ...e }));
      f.on('flare:evt:telemetry', (t) => {
        obs.telemetry.push({
          at: Date.now(), status: t.status, position: t.position, duration: t.duration,
          music: t.music.state, musicLevel: t.music.level, loopCount: t.music.loopCount,
          activePauseId: t.activePauseId, nextPauseId: t.nextPauseId, seeking: t.seeking,
          test: t.test, blackout: t.blackout, dropped: t.droppedFrames, standby: t.standby,
          holdFrameTime: t.holdFrameTime, frameRate: t.frameRate, resumeTarget: t.resumeTarget,
        });
        obs.leveler = t.leveler ? { ...t.leveler } : null;
        if (obs.telemetry.length > 40000) obs.telemetry.splice(0, 20000);
      });
    }
  } catch (e) { /* ignore */ }

  const AC = window.AudioContext;
  if (AC) {
    window.AudioContext = class extends AC {
      constructor(...args) { super(...args); obs.audioContexts += 1; }
    };
    // Музыка через аудиоэлемент подключается к цепочке Web Audio — считаем такие подключения.
    const createSource = AC.prototype.createMediaElementSource;
    AC.prototype.createMediaElementSource = function (el) {
      obs.mediaElementSources += 1;
      return createSource.call(this, el);
    };
  }
  // Регулятор громкости — модуль AudioWorklet: считаем его загрузку и создание узлов.
  if (window.AudioWorklet && AudioWorklet.prototype.addModule) {
    const addModule = AudioWorklet.prototype.addModule;
    AudioWorklet.prototype.addModule = function (url, options) {
      obs.workletModules += 1;
      return addModule.call(this, url, options);
    };
  }
  const NativeWorkletNode = window.AudioWorkletNode;
  if (NativeWorkletNode) {
    window.AudioWorkletNode = class extends NativeWorkletNode {
      constructor(...args) { super(...args); obs.workletNodes += 1; }
    };
  }
  const NativeAudio = window.Audio;
  if (NativeAudio) {
    window.Audio = class extends NativeAudio {
      constructor(...args) { super(...args); obs.audioElements += 1; }
    };
  }
  const createElement = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const el = createElement.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === 'audio') obs.audioElements += 1;
    return el;
  };

  const hook = (video, idx) => {
    const loop = (_now, meta) => {
      // Время фиксируем в момент вызова: метка кадра (now) может отставать.
      obs.frames.push({ el: idx, t: meta.mediaTime, at: performance.now(), w: meta.width, h: meta.height });
      video.requestVideoFrameCallback(loop);
    };
    video.requestVideoFrameCallback(loop);
    // Журнал смены слоёв: по нему определяется, какие кадры реально были на экране.
    obs.z.push({ at: performance.now(), el: idx, z: video.style.zIndex || '1' });
    new MutationObserver(() => {
      obs.z.push({ at: performance.now(), el: idx, z: video.style.zIndex || '1' });
    }).observe(video, { attributes: true, attributeFilter: ['style'] });
  };
  const install = () => {
    const a = document.getElementById('video-a');
    const b = document.getElementById('video-b');
    if (a) hook(a, 0);
    if (b) hook(b, 1);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();

  setInterval(() => {
    const d = window.__FLARE_PLAYER__;
    if (!d) return;
    const m = d.music();
    if (!m.ctx || !m.master) return;
    const snap = d.snapshot();
    obs.gain.push({ at: performance.now(), ctx: m.ctx.currentTime, v: m.master.gain.value, state: snap.music.state, level: snap.music.level });
    if (obs.gain.length > 60000) obs.gain.splice(0, 30000);
  }, 16);
})();`;
