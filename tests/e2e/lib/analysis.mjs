/**
 * Анализ записей наблюдателя: плавность изменения усиления, кадры на экране.
 */

/**
 * Проверка плавного перехода усиления (direction: +1 — рост, −1 — спад).
 * Длительность измеряется по аудио-часам и сравнивается с длительностью
 * косинусной кривой, построенной по фактическим значениям усиления.
 */
export function analyseRamp(samples, direction, from, to, T) {
  let monotonic = true;
  let maxRate = 0;
  let maxGapMs = 0;
  for (let i = 1; i < samples.length; i++) {
    const dt = (samples[i].at - samples[i - 1].at) / 1000;
    const d = (samples[i].v - samples[i - 1].v) * direction;
    if (d < -0.004) monotonic = false;
    maxGapMs = Math.max(maxGapMs, samples[i].at - samples[i - 1].at);
    // Скорость изменения усиления (в секунду) считается на интервалах не короче
    // 40 мс: на коротких интервалах мешает квантование значения AudioParam.
    if (dt >= 0.04) maxRate = Math.max(maxRate, Math.abs(d) / dt);
  }
  const span = to - from;
  const xOf = (v) => {
    const k = Math.min(1, Math.max(0, (v - from) / span));
    return Math.acos(1 - 2 * k) / Math.PI;
  };
  const i1 = samples.findIndex((s) => (direction > 0 ? s.v > from + 0.01 : s.v < from - 0.01));
  const i2 = samples.findIndex((s) => (direction > 0 ? s.v >= to - 0.01 : s.v <= to + 0.01));
  let duration = null;
  let expected = null;
  if (i1 >= 0 && i2 > i1) {
    duration = samples[i2].ctx - samples[i1].ctx;
    expected = T * (xOf(samples[i2].v) - xOf(samples[i1].v));
  }
  return { monotonic, maxRate, maxGapMs, duration, expected, samples: samples.length };
}

/**
 * Кадры, которые реально находились на экране.
 * Видеоэлементы лежат друг на друге; видим тот, у которого z-index = 2.
 * Кадр считается показанным, если интервал его показа пересекается с интервалом,
 * когда его элемент был верхним (подготовленный заранее кадр может быть
 * декодирован заранее и показан позже — в момент переключения слоёв).
 */
export function visibleFrames(frames, zLog) {
  const byEl = new Map();
  for (const f of frames) {
    if (!byEl.has(f.el)) byEl.set(f.el, []);
    byEl.get(f.el).push(f);
  }
  const result = [];
  for (const [el, list] of byEl) {
    list.sort((x, y) => x.at - y.at);
    const tops = [];
    let cur = null;
    for (const e of zLog.filter((x) => x.el === el)) {
      if (e.z === '2') {
        if (!cur) cur = { a: e.at, b: Infinity };
      } else if (cur) {
        cur.b = e.at;
        tops.push(cur);
        cur = null;
      }
    }
    if (cur) tops.push(cur);
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      const end = i + 1 < list.length ? list[i + 1].at : Infinity;
      const hit = tops.find((iv) => iv.a < end && iv.b > f.at);
      if (hit) result.push({ ...f, shownAt: Math.max(f.at, hit.a) });
    }
  }
  result.sort((x, y) => x.shownAt - y.shownAt);
  return result;
}

/** Кадры, показанные строго внутри интервала (a, b). */
export function framesInside(frames, a, b) {
  return frames.filter((f) => f.t > a && f.t < b);
}

/** Максимальный разрыв между соседними видимыми кадрами одного элемента (в кадрах). */
export function continuity(frames, fps, zLog) {
  const vis = visibleFrames(frames, zLog);
  let maxGap = 0;
  for (let i = 1; i < vis.length; i++) {
    if (vis[i].el !== vis[i - 1].el) continue;
    const gap = Math.round((vis[i].t - vis[i - 1].t) * fps);
    if (gap > maxGap) maxGap = gap;
  }
  return { maxGap, frames: vis.length };
}

/**
 * Кадры, показанные внутри пропускаемого участка паузы (кроме удерживаемого
 * кадра начала и кадра конца паузы, который является первым после пропуска).
 */
export function skippedFrames(obs, pause, fps = 30) {
  const hold = pause.start + 1 / fps + 0.002;
  return visibleFrames(obs.frames, obs.z).filter((f) => f.t > hold && f.t < pause.end - 0.002);
}

/** Подробности о кадрах-нарушителях: элемент, время кадра, момент показа, предыдущие кадры и смена слоёв рядом. */
export function describeFrames(frames, obs) {
  const all = [...obs.frames].sort((a, b) => a.at - b.at);
  return frames
    .slice(0, 4)
    .map((f) => {
      const idx = all.findIndex((x) => x.el === f.el && x.at === f.at && x.t === f.t);
      const prev = all
        .slice(Math.max(0, idx - 5), idx)
        .map((x) => `${x.el}:${x.t.toFixed(3)}@${x.at.toFixed(0)}`)
        .join(' ');
      const z = obs.z
        .filter((e) => Math.abs(e.at - f.shownAt) < 250)
        .map((e) => `${e.el}→${e.z}@${e.at.toFixed(0)}`)
        .join(' ');
      return `${f.el}:${f.t.toFixed(4)}@${f.shownAt.toFixed(0)} [предыдущие: ${prev}] [слои: ${z}]`;
    })
    .join('; ');
}

/** Проверка «пропускаемый участок паузы ни разу не показывался» с подробностями при нарушении. */
export async function checkSkipped(c, s, obs, pause, fps = 30) {
  const bad = skippedFrames(obs, pause, fps);
  let detail = describeFrames(bad, obs);
  if (bad.length) {
    // Журнал автомата помогает понять, почему остановка на паузе запоздала.
    try {
      const dbg = await s.debug();
      const log = dbg.commands.slice(-30);
      detail += ` | журнал: ${log.map((e) => `${e.type}[${e.before}→${e.after} @${e.pos}${e.note ? ` ${e.note}` : ''}]`).join(' ')}`;
      const st = dbg.state;
      detail += ` | запас ${st.lead.toFixed(2)} кадра, разрывы кадров [${st.frameGaps.map((g) => g.toFixed(0)).join(', ')}] мс, простои потока [${st.tickGaps.slice(-8).map((g) => `${g.gap}@${g.at}`).join(' ')}] мс`;
      detail += ` | кадры: ${dbg.frames.slice(-14).map((f) => `${f.t.toFixed(4)}@${f.at}(+${f.gap}, часы ${f.clock.toFixed(4)})`).join(' ')}`;
    } catch {
      /* журнал недоступен */
    }
  }
  c.ok(bad.length === 0, `участок паузы ${pause.start}–${pause.end} с не показывался ни разу`, detail);
}
