/**
 * Шкала времени: позиция, паузы и их состояния, перемотка кликом и перетаскиванием.
 */

import { type JSX, useMemo, useRef, useState } from 'react';
import { getEffectivePauses, pauseVisualState, validatePauses } from '../../shared/pauseMath';
import { clamp, formatTimecode } from '../../shared/timecode';
import { useStore } from '../store';

const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

function pickStep(duration: number): number {
  for (const s of TICK_STEPS) if (duration / s <= 12) return s;
  return 3600;
}

export function Timeline(): JSX.Element {
  const project = useStore((s) => s.project);
  const telemetry = useStore((s) => s.telemetry);
  const run = useStore((s) => s.run);

  const duration = telemetry?.duration ?? 0;
  const position = telemetry?.position ?? 0;
  const activePauseId = telemetry?.activePauseId ?? null;
  const nextPauseId = telemetry?.nextPauseId ?? null;

  const pauses = useMemo(() => getEffectivePauses(project.pauses, duration > 0 ? duration : null), [project.pauses, duration]);
  const invalidIds = useMemo(() => {
    const v = validatePauses(
      project.pauses,
      duration > 0 ? duration : null,
      project.tracks.map((t) => t.id),
    );
    return new Set(v.issues.filter((i) => i.severity === 'error').map((i) => i.pauseId));
  }, [project.pauses, project.tracks, duration]);

  const trackRef = useRef<HTMLDivElement>(null);
  const lastSent = useRef(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);

  const timeAt = (clientX: number): number => {
    const el = trackRef.current;
    if (!el || duration <= 0) return 0;
    const r = el.getBoundingClientRect();
    return clamp((clientX - r.left) / Math.max(1, r.width), 0, 1) * duration;
  };

  const seek = (time: number, force = false): void => {
    const now = performance.now();
    if (!force && now - lastSent.current < 120) return;
    lastSent.current = now;
    void run({ type: 'seek', time: Math.round(time * 1000) / 1000, mode: 'absolute' });
  };

  const shown = drag ?? position;
  const step = duration > 0 ? pickStep(duration) : 60;
  const ticks: number[] = [];
  if (duration > 0) for (let t = 0; t <= duration + 1e-6; t += step) ticks.push(t);
  const showHours = duration >= 3600;

  const flags = pauses.filter((p) => p.id === activePauseId || p.id === nextPauseId);

  return (
    <div className="timeline card">
      <div className="timeline-head">
        <div className="timeline-title">ШКАЛА ВРЕМЕНИ</div>
        <div className="timeline-legend">
          <span className="lg lg-active">активна</span>
          <span className="lg lg-next">следующая</span>
          <span className="lg lg-upcoming">предстоит</span>
          <span className="lg lg-passed">пройдена</span>
        </div>
      </div>

      <div className="timeline-body">
        <div className="tl-ruler">
          {duration > 0 &&
            ticks.map((t) => (
              <span key={t} className="tl-tick" style={{ left: `${(t / duration) * 100}%` }}>
                {formatTimecode(t, { hours: showHours })}
              </span>
            ))}
        </div>

        <div
          ref={trackRef}
          className={`tl-track${duration > 0 ? '' : ' is-empty'}`}
          data-testid="timeline"
          onPointerDown={(e) => {
            if (duration <= 0 || e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const t = timeAt(e.clientX);
            setDrag(t);
            seek(t);
          }}
          onPointerMove={(e) => {
            if (duration <= 0) return;
            const t = timeAt(e.clientX);
            setHover(t);
            if (drag !== null) {
              setDrag(t);
              seek(t);
            }
          }}
          onPointerUp={(e) => {
            if (drag === null) return;
            const t = timeAt(e.clientX);
            setDrag(null);
            seek(t, true);
          }}
          onPointerCancel={() => setDrag(null)}
          onPointerLeave={() => setHover(null)}
        >
          {duration > 0 && <div className="tl-progress" style={{ width: `${clamp((shown / duration) * 100, 0, 100)}%` }} />}

          {duration > 0 &&
            pauses.map((p) => {
              const state = pauseVisualState(p, position, activePauseId, nextPauseId, !invalidIds.has(p.id));
              const left = (p.start / duration) * 100;
              const width = ((p.end - p.start) / duration) * 100;
              return (
                <div
                  key={p.id}
                  className={`tl-pause tl-${state}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={`${p.name || 'без названия'}: ${formatTimecode(p.start)} – ${formatTimecode(p.end)}`}
                  data-pause-id={p.id}
                  data-state={state}
                />
              );
            })}

          {duration > 0 &&
            flags.map((p) => {
              const left = (p.start / duration) * 100;
              const align = left < 8 ? 'left' : left > 92 ? 'right' : 'center';
              return (
                <div key={`flag-${p.id}`} className={`tl-flag tl-flag-${p.id === activePauseId ? 'active' : 'next'} align-${align}`} style={{ left: `${left}%` }}>
                  {p.id === activePauseId ? 'ПАУЗА: ' : 'ДАЛЕЕ: '}
                  {p.name || 'без названия'}
                </div>
              );
            })}

          {duration > 0 && (
            <div className="tl-head" style={{ left: `${clamp((shown / duration) * 100, 0, 100)}%` }} data-testid="playhead">
              <span className="tl-head-label">{formatTimecode(shown)}</span>
            </div>
          )}

          {duration <= 0 && <div className="tl-empty">Выберите видеофайл — шкала появится после загрузки</div>}

          {hover !== null && duration > 0 && drag === null && (
            <div className="tl-hover" style={{ left: `${clamp((hover / duration) * 100, 0, 100)}%` }}>
              <span>{formatTimecode(hover, { ms: true })}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
