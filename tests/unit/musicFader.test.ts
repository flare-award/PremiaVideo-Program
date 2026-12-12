import { describe, expect, it } from 'vitest';
import { ParamFader } from '../../src/player/engine/MusicEngine';

/** Событие автоматизации параметра в тестовом двойнике. */
type Ev =
  | { kind: 'set'; value: number; time: number }
  | { kind: 'curve'; values: Float32Array; time: number; dur: number }
  | { kind: 'linear'; value: number; time: number };

/**
 * Двойник AudioParam с правилом Chromium: событие не может попасть внутрь
 * кривой setValueCurveAtTime (включая её границы).
 */
class FakeParam {
  value = 0;
  events: Ev[] = [];
  readonly calls: string[] = [];
  /** Сдвиг времени аудиопотока, происходящий при планировании кривой. */
  advanceOnCurve = 0;
  curveFails = false;
  tailFails = false;

  cancelScheduledValues(time: number): void {
    this.calls.push(`cancel(${time})`);
    this.events = this.events.filter((e) => e.time < time);
  }

  cancelAndHoldAtTime(time: number): void {
    this.calls.push(`hold(${time})`);
    this.events = this.events.filter((e) => e.time < time);
  }

  setValueAtTime(value: number, time: number): void {
    this.calls.push(`set(${value},${time})`);
    const inside = this.events.some((e) => e.kind === 'curve' && time >= e.time && time <= e.time + e.dur);
    if (inside) throw new Error('setValueAtTime overlaps setValueCurveAtTime');
    if (this.tailFails) throw new Error('хвост отклонён');
    this.events.push({ kind: 'set', value, time });
  }

  setValueCurveAtTime(values: Float32Array, time: number, dur: number): void {
    this.calls.push(`curve(${time},${dur})`);
    if (this.curveFails) throw new Error('кривая отклонена');
    const overlap = this.events.some((e) => e.time > time && e.time < time + dur);
    if (overlap) throw new Error('setValueCurveAtTime overlaps');
    this.events.push({ kind: 'curve', values, time, dur });
    // Chromium сдвигает начало кривой вперёд до фактического времени аудиопотока.
    this.owner.now += this.advanceOnCurve;
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.calls.push(`linear(${value},${time})`);
    this.events.push({ kind: 'linear', value, time });
  }

  constructor(readonly owner: { now: number }) {}
}

function makeFader(now = 10, value = 0) {
  // currentTime читается как свойство, чтобы тест мог сдвигать время аудиопотока.
  const ctx = {
    now,
    get currentTime(): number {
      return this.now;
    },
  };
  const param = new FakeParam(ctx);
  param.value = value;
  const fader = new ParamFader(ctx as unknown as AudioContext, param as unknown as AudioParam);
  return { ctx, param, fader };
}

describe('ParamFader.rampTo', () => {
  it('ставит косинусную кривую от текущего значения к цели и хвост с запасом', () => {
    const { param, fader } = makeFader(10, 0);
    fader.rampTo(0.8, 1.5);
    const curve = param.events.find((e) => e.kind === 'curve');
    expect(curve).toBeDefined();
    if (!curve || curve.kind !== 'curve') return;
    expect(curve.time).toBe(10);
    expect(curve.dur).toBe(1.5);
    expect(curve.values[0]).toBe(0);
    // Последняя точка кривой — Float32, поэтому сравниваем с допуском.
    expect(curve.values[curve.values.length - 1]).toBeCloseTo(0.8, 6);
    // Все точки кривой лежат на косинусоиде от 0 до 0,8.
    for (let i = 0; i < curve.values.length; i++) {
      const expected = 0.8 * (1 - Math.cos((Math.PI * i) / (curve.values.length - 1))) / 2;
      expect(curve.values[i]).toBeCloseTo(expected, 6);
    }
    const tail = param.events.find((e) => e.kind === 'set' && e.value === 0.8);
    expect(tail?.time).toBeCloseTo(11.52, 6);
    expect(fader.error).toBeNull();
  });

  it('ставит хвост после кривой, даже если аудиопоток ушёл вперёд', () => {
    const { param, fader } = makeFader(10, 0);
    param.advanceOnCurve = 0.3;
    fader.rampTo(0.8, 1.5);
    const tail = param.events.find((e) => e.kind === 'set' && e.value === 0.8);
    expect(tail?.time).toBeCloseTo(11.82, 6);
    expect(param.events.some((e) => e.kind === 'linear')).toBe(false);
  });

  it('не отменяет кривую, если хвостовое событие отклонено', () => {
    const { param, fader } = makeFader(10, 0);
    param.tailFails = true;
    fader.rampTo(0.8, 1.5);
    expect(param.events.some((e) => e.kind === 'curve')).toBe(true);
    expect(param.events.some((e) => e.kind === 'linear')).toBe(false);
    expect(param.calls.filter((c) => c.startsWith('cancel')).length).toBe(0);
    expect(fader.error).toBeNull();
  });

  it('переходит на линейное изменение, если кривая отклонена', () => {
    const { param, fader } = makeFader(10, 0.2);
    param.curveFails = true;
    fader.rampTo(0.8, 1.5);
    expect(param.events.some((e) => e.kind === 'curve')).toBe(false);
    const linear = param.events.find((e) => e.kind === 'linear');
    expect(linear?.time).toBeCloseTo(11.5, 6);
    expect(fader.error).toContain('кривая');
  });

  it('ограничивает длительность снизу', () => {
    const { param, fader } = makeFader(10, 0);
    fader.rampTo(0.8, 0);
    const curve = param.events.find((e) => e.kind === 'curve');
    expect(curve && curve.kind === 'curve' ? curve.dur : 0).toBeCloseTo(0.005, 6);
  });

  it('начинает кривую с текущего значения при повторном переходе', () => {
    const { param, fader } = makeFader(10, 0.3);
    fader.rampTo(0, 1);
    const curve = param.events.find((e) => e.kind === 'curve');
    expect(curve && curve.kind === 'curve' ? curve.values[0] : -1).toBeCloseTo(0.3, 6);
  });
});

describe('ParamFader.set', () => {
  it('снимает расписание и ставит значение в текущий момент', () => {
    const { param, fader } = makeFader(10, 0.5);
    fader.rampTo(0.8, 1.5);
    fader.set(0);
    expect(param.events).toEqual([{ kind: 'set', value: 0, time: 10 }]);
  });
});
