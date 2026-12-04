/**
 * Список пауз и редактор паузы (название, начало, конец, трек, громкость,
 * длительности плавного включения и затухания) с проверкой корректности.
 */

import { type JSX, useEffect, useMemo, useState } from 'react';
import {
  MIN_PAUSE_GAP,
  getEffectivePauses,
  pauseLength,
  pauseVisualState,
  validatePauses,
  type PauseVisualState,
} from '../../shared/pauseMath';
import { formatDuration, formatSeconds, formatTimecode, parseTimecode } from '../../shared/timecode';
import type { PauseItem } from '../../shared/types';
import { isTypingTarget } from '../hooks';
import { useStore } from '../store';
import { IconCheck, IconClose, IconEdit, IconPlus, IconTarget, IconTest, IconTrash } from './Icons';

const STATE_LABEL: Record<PauseVisualState, string> = {
  active: 'АКТИВНА',
  next: 'СЛЕДУЮЩАЯ',
  passed: 'ПРОЙДЕНА',
  upcoming: 'ПРЕДСТОИТ',
  invalid: 'ОШИБКА',
};

const fmt = (v: number): string => formatTimecode(v, { ms: true });
const round3 = (v: number): number => Math.round(v * 1000) / 1000;

function parseNum(text: string): number | null {
  const raw = text.trim().replace(',', '.');
  if (!raw) return null;
  const v = Number(raw);
  return Number.isFinite(v) ? v : null;
}

export function PauseList(): JSX.Element {
  const project = useStore((s) => s.project);
  const telemetry = useStore((s) => s.telemetry);
  const draft = useStore((s) => s.draft);
  const openDraft = useStore((s) => s.openDraft);
  const deletePause = useStore((s) => s.deletePause);
  const deleteAllPauses = useStore((s) => s.deleteAllPauses);
  const addPauseAtPosition = useStore((s) => s.addPauseAtPosition);
  const run = useStore((s) => s.run);

  const duration = telemetry && telemetry.duration > 0 ? telemetry.duration : null;
  const position = telemetry?.position ?? 0;
  const activePauseId = telemetry?.activePauseId ?? null;
  const nextPauseId = telemetry?.nextPauseId ?? null;
  const ready = telemetry !== null && telemetry.status !== 'idle' && telemetry.status !== 'loading' && telemetry.status !== 'error';
  const testRunning = telemetry?.test ?? null;
  const pauseActive = telemetry?.status === 'pauseActive' || telemetry?.status === 'pausing' || telemetry?.status === 'resuming';

  const validation = useMemo(() => validatePauses(project.pauses, duration, project.tracks.map((t) => t.id)), [project.pauses, project.tracks, duration]);
  const effectiveIds = useMemo(() => new Set(getEffectivePauses(project.pauses, duration).map((p) => p.id)), [project.pauses, duration]);
  const trackName = (id: string | null): string => (id ? (project.tracks.find((t) => t.id === id)?.name ?? 'трек не найден') : 'без музыки');

  return (
    <div className="pauses">
      <div className="section-head">
        <div className="section-title">
          ПАУЗЫ <span className="count">{project.pauses.length}</span>
        </div>
        <div className="section-actions">
          <button type="button" className="btn btn-small btn-primary" onClick={addPauseAtPosition} data-testid="add-pause">
            <IconPlus size={15} /> Пауза в текущей позиции <kbd>N</kbd>
          </button>
          <button type="button" className="btn btn-small btn-danger-ghost" disabled={project.pauses.length === 0} onClick={deleteAllPauses} data-testid="delete-all">
            <IconTrash size={15} /> Удалить все
          </button>
        </div>
      </div>

      {project.pauses.length === 0 && (
        <div className="empty">
          Пауз пока нет. Нажмите <b>«Пауза в текущей позиции»</b> (или клавишу <kbd>N</kbd>), когда видео дойдёт до нужного места.
        </div>
      )}

      <div className="pause-rows">
        {project.pauses.map((p, i) => {
          const issues = validation.byPause[p.id] ?? [];
          const errors = issues.filter((x) => x.severity === 'error');
          const valid = errors.length === 0 && effectiveIds.has(p.id);
          const state = pauseVisualState(p, position, activePauseId, nextPauseId, valid);
          return (
            <div key={p.id} className={`pause-row state-${state}${draft?.id === p.id ? ' is-editing' : ''}`} data-pause-id={p.id} data-state={state}>
              <div className="pause-index">{i + 1}</div>
              <div className="pause-main">
                <div className="pause-name">{p.name || 'без названия'}</div>
                <div className="pause-meta">
                  <span className="mono">
                    {fmt(p.start)} – {fmt(p.end)}
                  </span>
                  <span>{formatDuration(pauseLength(p))}</span>
                  <span className="ellipsis" title={trackName(p.musicId)}>
                    {trackName(p.musicId)}
                  </span>
                  <span>{Math.round(p.volume * 100)} %</span>
                  <span>
                    вх. {formatSeconds(p.fadeIn)} · вых. {formatSeconds(p.fadeOut)}
                  </span>
                </div>
                {issues.length > 0 && (
                  <div className="pause-issues">
                    {issues.map((x, k) => (
                      <div key={k} className={x.severity === 'error' ? 'issue-error' : 'issue-warn'}>
                        {x.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <span className={`badge badge-${state}`}>{STATE_LABEL[state]}</span>
              <div className="pause-actions">
                <button
                  type="button"
                  className="btn btn-small btn-test"
                  disabled={!ready || pauseActive || (testRunning !== null && testRunning.pauseId !== p.id) || !valid}
                  onClick={() => void run({ type: 'startTest', pauseId: p.id })}
                  title="Проверить паузу: воспроизведение за 10 с до неё, автоматическая остановка, музыка и продолжение"
                  data-testid={`test-${p.id}`}
                >
                  <IconTest size={14} /> ТЕСТ
                </button>
                <button type="button" className="btn btn-small btn-ghost" disabled={!ready} onClick={() => void run({ type: 'gotoPause', pauseId: p.id, edge: 'start' })} title="Перейти к кадру начала паузы">
                  <IconTarget size={14} /> К началу
                </button>
                <button type="button" className="btn btn-small btn-ghost" disabled={!ready} onClick={() => void run({ type: 'gotoPause', pauseId: p.id, edge: 'end' })} title="Перейти к кадру конца паузы (сразу после неё)">
                  К концу
                </button>
                <button type="button" className="btn btn-small btn-ghost" onClick={() => openDraft({ ...p })} title="Изменить паузу" data-testid={`edit-${p.id}`}>
                  <IconEdit size={14} /> Изменить
                </button>
                <button type="button" className="btn btn-small btn-danger-ghost" onClick={() => deletePause(p.id)} title="Удалить паузу (можно отменить)" data-testid={`delete-${p.id}`}>
                  <IconTrash size={14} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function PauseEditor(): JSX.Element {
  const draft = useStore((s) => s.draft);
  const project = useStore((s) => s.project);
  const telemetry = useStore((s) => s.telemetry);
  const closeDraft = useStore((s) => s.closeDraft);
  const savePause = useStore((s) => s.savePause);
  const deletePause = useStore((s) => s.deletePause);

  const [name, setName] = useState(() => draft?.name ?? '');
  const [startText, setStartText] = useState(() => fmt(draft?.start ?? 0));
  const [endText, setEndText] = useState(() => fmt(draft?.end ?? 0));
  const [musicId, setMusicId] = useState(() => draft?.musicId ?? '');
  const [volume, setVolume] = useState(() => Math.round((draft?.volume ?? 0.8) * 100));
  const [fadeInText, setFadeInText] = useState(() => String(draft?.fadeIn ?? 1.5).replace('.', ','));
  const [fadeOutText, setFadeOutText] = useState(() => String(draft?.fadeOut ?? 1.5).replace('.', ','));
  const [saving, setSaving] = useState(false);

  const draftId = draft?.id ?? null;
  useEffect(() => {
    if (!draft) return;
    setName(draft.name);
    setStartText(fmt(draft.start));
    setEndText(fmt(draft.end));
    setMusicId(draft.musicId ?? '');
    setVolume(Math.round(draft.volume * 100));
    setFadeInText(String(draft.fadeIn).replace('.', ','));
    setFadeOutText(String(draft.fadeOut).replace('.', ','));
  }, [draftId, draft]);

  const duration = telemetry && telemetry.duration > 0 ? telemetry.duration : null;
  const position = telemetry?.position ?? 0;
  const isNew = project.pauses.every((p) => p.id !== draftId);

  const start = parseTimecode(startText);
  const end = parseTimecode(endText);
  const fadeIn = parseNum(fadeInText);
  const fadeOut = parseNum(fadeOutText);

  const fieldErrors: string[] = [];
  if (start === null) fieldErrors.push('Начало: укажите время в формате ЧЧ:ММ:СС (или секунды)');
  if (end === null) fieldErrors.push('Конец: укажите время в формате ЧЧ:ММ:СС (или секунды)');
  if (fadeIn === null) fieldErrors.push('Fade in: укажите число секунд');
  if (fadeOut === null) fieldErrors.push('Fade out: укажите число секунд');

  const candidate: PauseItem | null =
    draft && start !== null && end !== null && fadeIn !== null && fadeOut !== null
      ? {
          id: draft.id,
          name: name.trim(),
          start: round3(start),
          end: round3(end),
          musicId: musicId || null,
          volume: Math.min(1, Math.max(0, volume / 100)),
          fadeIn,
          fadeOut,
        }
      : null;

  const issues = useMemo(() => {
    if (!candidate) return [];
    const others = project.pauses.filter((p) => p.id !== candidate.id);
    const v = validatePauses([...others, candidate], duration, project.tracks.map((t) => t.id));
    return v.byPause[candidate.id] ?? [];
  }, [candidate, project.pauses, project.tracks, duration]);

  const errors = [...fieldErrors, ...issues.filter((i) => i.severity === 'error').map((i) => i.message)];
  const warnings = issues.filter((i) => i.severity === 'warning').map((i) => i.message);
  const canSave = candidate !== null && errors.length === 0 && !saving;

  const setFromCurrent = (which: 'start' | 'end'): void => {
    const text = fmt(round3(position));
    if (which === 'start') setStartText(text);
    else setEndText(text);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.altKey || e.metaKey || isTypingTarget(e.target)) return;
      if (e.code === 'KeyS') {
        e.preventDefault();
        setFromCurrent('start');
      } else if (e.code === 'KeyE') {
        e.preventDefault();
        setFromCurrent('end');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [position]);

  if (!draft) return <></>;

  const onSave = async (): Promise<void> => {
    if (!candidate || errors.length > 0) return;
    setSaving(true);
    try {
      await savePause(candidate);
    } finally {
      setSaving(false);
    }
  };

  const gap = candidate ? candidate.end - candidate.start : 0;

  return (
    <div className="editor card" data-testid="pause-editor">
      <div className="section-head">
        <div className="section-title">{isNew ? 'НОВАЯ ПАУЗА' : 'РЕДАКТИРОВАНИЕ ПАУЗЫ'}</div>
        <div className="section-actions">
          <button type="button" className="btn btn-small btn-ghost" onClick={closeDraft}>
            <IconClose size={14} /> Отмена
          </button>
        </div>
      </div>

      <div className="editor-grid">
        <label className="field field-wide">
          <span className="field-label">Название</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Например: Награждение — номинация 1" maxLength={120} data-testid="pause-name" />
        </label>

        <div className="field">
          <span className="field-label">
            Начало (остановка) <kbd>S</kbd>
          </span>
          <div className="field-row">
            <input
              className={`input mono${start === null ? ' is-invalid' : ''}`}
              value={startText}
              onChange={(e) => setStartText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              data-testid="pause-start"
            />
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setFromCurrent('start')} title="Взять текущую позицию видео" data-testid="set-start-now">
              Сейчас
            </button>
          </div>
        </div>

        <div className="field">
          <span className="field-label">
            Конец (куда перейти) <kbd>E</kbd>
          </span>
          <div className="field-row">
            <input
              className={`input mono${end === null ? ' is-invalid' : ''}`}
              value={endText}
              onChange={(e) => setEndText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              data-testid="pause-end"
            />
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setFromCurrent('end')} title="Взять текущую позицию видео" data-testid="set-end-now">
              Сейчас
            </button>
          </div>
        </div>

        <label className="field">
          <span className="field-label">Музыка</span>
          <select className="input" value={musicId} onChange={(e) => setMusicId(e.target.value)} data-testid="pause-music">
            <option value="">Без музыки</option>
            {musicId && !project.tracks.some((t) => t.id === musicId) && <option value={musicId}>Трек не найден (будет без музыки)</option>}
            {project.tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>

        <div className="field">
          <span className="field-label">Громкость музыки: {volume} %</span>
          <input type="range" min={0} max={100} step={1} value={volume} onChange={(e) => setVolume(Number(e.target.value))} className="range" data-testid="pause-volume" />
        </div>

        <label className="field">
          <span className="field-label">Fade in, с</span>
          <input className={`input mono${fadeIn === null ? ' is-invalid' : ''}`} value={fadeInText} onChange={(e) => setFadeInText(e.target.value)} inputMode="decimal" data-testid="pause-fade-in" />
        </label>

        <label className="field">
          <span className="field-label">Fade out, с</span>
          <input className={`input mono${fadeOut === null ? ' is-invalid' : ''}`} value={fadeOutText} onChange={(e) => setFadeOutText(e.target.value)} inputMode="decimal" data-testid="pause-fade-out" />
        </label>
      </div>

      <div className="editor-info">
        {candidate && gap >= MIN_PAUSE_GAP ? (
          <span>
            Будет пропущено <b>{formatDuration(gap)}</b> ({fmt(candidate.start)} – {fmt(candidate.end)}). На экране останется кадр начала паузы.
          </span>
        ) : (
          <span>Текущая позиция видео: {fmt(position)}</span>
        )}
      </div>

      {errors.length > 0 && (
        <div className="editor-messages">
          {errors.map((m, i) => (
            <div key={i} className="issue-error">
              {m}
            </div>
          ))}
        </div>
      )}
      {warnings.length > 0 && (
        <div className="editor-messages">
          {warnings.map((m, i) => (
            <div key={i} className="issue-warn">
              {m}
            </div>
          ))}
        </div>
      )}

      <div className="editor-actions">
        <button type="button" className="btn btn-primary" disabled={!canSave} onClick={() => void onSave()} data-testid="save-pause">
          <IconCheck size={16} /> {saving ? 'Сохранение…' : 'Сохранить паузу'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={closeDraft}>
          Отмена
        </button>
        {!isNew && (
          <button type="button" className="btn btn-danger-ghost" onClick={() => deletePause(draft.id)}>
            <IconTrash size={16} /> Удалить паузу
          </button>
        )}
        <span className="editor-hint">Клавиши S и E подставляют текущую позицию видео в начало и конец паузы.</span>
      </div>
    </div>
  );
}
