/**
 * Раздел «Файлы и настройки»: видео, музыкальные треки, мониторы,
 * поведение плеера и параметры по умолчанию.
 */

import { type JSX, useEffect, useState } from 'react';
import { MAX_FADE } from '../../shared/pauseMath';
import type { LevelerSnapshot } from '../../shared/types';
import { useStore } from '../store';
import { IconFilm, IconMusic, IconTrash, IconUpload } from './Icons';

function formatSize(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1048576).toFixed(1)} МБ`;
  return `${(bytes / 1073741824).toFixed(2)} ГБ`;
}

/**
 * Числовое поле: значение и единица измерения в одной рамке. Стрелки ↑/↓
 * меняют значение на шаг, Enter или потеря фокуса фиксируют ввод, значение
 * удерживается в границах.
 */
function NumberSetting({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix: string;
  onCommit: (v: number) => void;
}): JSX.Element {
  const decimals = (String(step).split('.')[1] ?? '').length;
  const format = (v: number): string => String(v).replace('.', ',');
  const clamp = (v: number): number => Math.min(max, Math.max(min, v));
  const [text, setText] = useState(() => format(value));
  useEffect(() => setText(format(value)), [value]);
  const commit = (): void => {
    const v = Number(text.trim().replace(',', '.'));
    if (text.trim() !== '' && Number.isFinite(v)) {
      const next = clamp(v);
      setText(format(next));
      onCommit(next);
    } else setText(format(value));
  };
  const nudge = (dir: 1 | -1): void => {
    const parsed = Number(text.trim().replace(',', '.'));
    const base = text.trim() !== '' && Number.isFinite(parsed) ? clamp(parsed) : value;
    const next = clamp(Math.round((base + dir * step) * 10 ** decimals) / 10 ** decimals);
    setText(format(next));
    onCommit(next);
  };
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="num">
        <input
          className="num-input mono"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              nudge(e.key === 'ArrowUp' ? 1 : -1);
            }
          }}
          inputMode="decimal"
        />
        <span className="num-suffix">{suffix}</span>
      </span>
    </label>
  );
}

/**
 * Путь к файлу: при нехватке места обрезается середина, чтобы имя файла
 * в конце пути оставалось видимым.
 */
function FilePath({ path }: { path: string }): JSX.Element {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  const dir = cut >= 0 ? path.slice(0, cut + 1) : '';
  const name = cut >= 0 ? path.slice(cut + 1) : path;
  return (
    <div className="file-path" title={path}>
      {dir && <span className="file-path-dir">{dir}</span>}
      <span className="file-path-name">{name}</span>
    </div>
  );
}

/** Состояние выравнивания громкости звука видео. */
function levelerText(leveler: LevelerSnapshot | undefined): string {
  if (!leveler || leveler.mode === 'off') return 'Регулятор включится при запуске видео';
  if (leveler.mode === 'compressor') return 'Регулятор громкости недоступен — работает компрессор';
  const db = leveler.gainDb;
  return `Регулятор работает: усиление ${db > 0 ? '+' : ''}${db.toFixed(1).replace('.', ',')} дБ`;
}

export function FilesPanel(): JSX.Element {
  const project = useStore((s) => s.project);
  const fileStatus = useStore((s) => s.fileStatus);
  const displays = useStore((s) => s.displays);
  const telemetry = useStore((s) => s.telemetry);
  const run = useStore((s) => s.run);
  const pickVideo = useStore((s) => s.pickVideo);
  const removeVideo = useStore((s) => s.removeVideo);
  const addTracks = useStore((s) => s.addTracks);
  const replaceTrack = useStore((s) => s.replaceTrack);
  const removeTrack = useStore((s) => s.removeTrack);
  const setSetting = useStore((s) => s.setSetting);
  const setPlayerDisplay = useStore((s) => s.setPlayerDisplay);
  const moveControl = useStore((s) => s.moveControl);
  const refreshFiles = useStore((s) => s.refreshFiles);

  const settings = project.settings;
  const statusOf = (kind: 'video' | 'track', id: string) => fileStatus.find((f) => f.kind === kind && f.id === id);
  const videoStatus = statusOf('video', 'video');
  const volume = telemetry?.volume ?? settings.videoVolume;
  const muted = telemetry?.muted ?? false;

  return (
    <div className="files">
      <div className="files-grid">
        <div className="card files-card">
          <div className="section-head">
            <div className="section-title">
              <IconFilm size={16} /> ВИДЕО
            </div>
            <div className="section-actions">
              <button type="button" className="btn btn-small btn-ghost" onClick={() => void refreshFiles()} title="Проверить, что все файлы проекта существуют" data-testid="check-files">
                Проверить файлы
              </button>
              <button type="button" className="btn btn-small btn-primary" onClick={() => void pickVideo()} data-testid="pick-video">
                <IconUpload size={14} /> {project.video ? 'Заменить' : 'Выбрать видеофайл'}
              </button>
              {project.video && (
                <button type="button" className="btn btn-small btn-danger-ghost" onClick={() => void removeVideo()} data-testid="remove-video">
                  <IconTrash size={14} /> Убрать
                </button>
              )}
            </div>
          </div>
          {project.video ? (
            <div className={`file-row${videoStatus && !videoStatus.exists ? ' is-missing' : ''}`}>
              <div className="file-main">
                <div className="file-name" data-testid="video-name" title={project.video.name}>
                  {project.video.name}
                </div>
                <FilePath path={project.video.path} />
                <div className="file-status">
                  {videoStatus && !videoStatus.exists ? (
                    <span className="issue-error">Файл не найден — нажмите «Заменить» и укажите новое расположение</span>
                  ) : (
                    <span className="dim">
                      {formatSize(videoStatus?.size ?? null)}
                      {telemetry && telemetry.duration > 0 ? ` · ${Math.round(telemetry.duration / 60)} мин` : ''}
                    </span>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="empty">Видеофайл не выбран. Нажмите «Выбрать видеофайл» — откроется стандартное окно Windows.</div>
          )}
        </div>

        <div className="card files-card">
          <div className="section-head">
            <div className="section-title">
              <IconMusic size={16} /> МУЗЫКА <span className="count">{project.tracks.length}</span>
            </div>
            <div className="section-actions">
              <button type="button" className="btn btn-small btn-primary" onClick={() => void addTracks()} data-testid="add-tracks">
                <IconUpload size={14} /> Добавить треки
              </button>
            </div>
          </div>
          {project.tracks.length === 0 ? (
            <div className="empty">Треков нет. Добавьте один или несколько музыкальных файлов для пауз.</div>
          ) : (
            <div className="track-rows">
              {project.tracks.map((t) => {
                const st = statusOf('track', t.id);
                const missing = st ? !st.exists : false;
                const used = project.pauses.filter((p) => p.musicId === t.id).length;
                return (
                  <div key={t.id} className={`file-row${missing ? ' is-missing' : ''}`} data-track-id={t.id}>
                    <div className="file-main">
                      <div className="file-name" title={t.name}>
                        {t.name}
                      </div>
                      <FilePath path={t.path} />
                      <div className="file-status">
                        {missing ? <span className="issue-error">Файл не найден</span> : <span className="dim">{formatSize(st?.size ?? null)}</span>}
                        <span className="dim"> · пауз: {used}</span>
                      </div>
                    </div>
                    <div className="file-actions">
                      <button type="button" className="btn btn-small btn-ghost" onClick={() => void replaceTrack(t.id)} title="Указать другой файл для этого трека">
                        Заменить
                      </button>
                      <button type="button" className="btn btn-small btn-danger-ghost" onClick={() => void removeTrack(t.id)} title="Удалить трек из проекта">
                        <IconTrash size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className="files-grid">
        <div className="card files-card">
          <div className="section-head">
            <div className="section-title">МОНИТОРЫ И ОКНО ПЛЕЕРА</div>
          </div>
          <div className="settings-grid">
            <label className="field">
              <span className="field-label">Монитор плеера (экран зала)</span>
              <select className="input" value={settings.playerDisplayId ?? ''} onChange={(e) => setPlayerDisplay(Number(e.target.value))} data-testid="player-display">
                {displays.map((d, i) => (
                  <option key={d.id} value={d.id}>
                    {d.label || `Монитор ${i + 1}`} — {d.bounds.width}×{d.bounds.height}
                    {d.primary ? ' (основной)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Монитор пульта</span>
              <select className="input" value={settings.controlDisplayId ?? ''} onChange={(e) => moveControl(Number(e.target.value))} data-testid="control-display">
                {displays.map((d, i) => (
                  <option key={d.id} value={d.id}>
                    {d.label || `Монитор ${i + 1}`} — {d.bounds.width}×{d.bounds.height}
                    {d.primary ? ' (основной)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="check">
              <input type="checkbox" checked={settings.openPlayerOnStart} onChange={(e) => setSetting('openPlayerOnStart', e.target.checked)} data-testid="setting-openPlayerOnStart" />
              <span>Открывать плеер при запуске приложения</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={settings.fullscreenOnOpen} onChange={(e) => setSetting('fullscreenOnOpen', e.target.checked)} data-testid="setting-fullscreenOnOpen" />
              <span>Открывать плеер в полноэкранном режиме</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={settings.playerAlwaysOnTop} onChange={(e) => setSetting('playerAlwaysOnTop', e.target.checked)} />
              <span>Плеер поверх других окон (если пульт на другом мониторе)</span>
            </label>
            <label className="check">
              <input type="checkbox" checked={settings.previewEnabled} onChange={(e) => setSetting('previewEnabled', e.target.checked)} data-testid="setting-previewEnabled" />
              <span>Показывать в пульте кадр «что дальше» (на 10 секунд вперёд)</span>
            </label>
          </div>
        </div>

        <div className="card files-card">
          <div className="section-head">
            <div className="section-title">ВОСПРОИЗВЕДЕНИЕ</div>
          </div>
          <div className="settings-grid">
            <div className="field">
              <span className="field-label">Громкость звука видео: {Math.round(volume * 100)} %</span>
              <div className="field-row">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(volume * 100)}
                  className="range"
                  onChange={(e) => {
                    const v = Number(e.target.value) / 100;
                    void run({ type: 'setVolume', volume: v }, { quiet: true });
                    setSetting('videoVolume', v);
                  }}
                />
                <button type="button" className={`btn btn-small${muted ? ' btn-primary' : ' btn-ghost'}`} onClick={() => void run({ type: 'setMuted', muted: !muted })}>
                  {muted ? 'Включить звук' : 'Выключить звук'}
                </button>
              </div>
            </div>
            <label className="field">
              <span className="field-label">После окончания видео</span>
              <select className="input" value={settings.endBehavior} onChange={(e) => setSetting('endBehavior', e.target.value === 'black' ? 'black' : 'hold')} data-testid="end-behavior">
                <option value="hold">Оставить последний кадр</option>
                <option value="black">Чёрный экран</option>
              </select>
            </label>
            <NumberSetting label="Громкость музыки для новых пауз" value={Math.round(settings.defaultMusicVolume * 100)} min={0} max={100} step={1} suffix="%" onCommit={(v) => setSetting('defaultMusicVolume', v / 100)} />
            <NumberSetting label="Fade in по умолчанию" value={settings.defaultFadeIn} min={0} max={MAX_FADE} step={0.1} suffix="с" onCommit={(v) => setSetting('defaultFadeIn', v)} />
            <NumberSetting label="Fade out по умолчанию" value={settings.defaultFadeOut} min={0} max={MAX_FADE} step={0.1} suffix="с" onCommit={(v) => setSetting('defaultFadeOut', v)} />
            <label className="check">
              <input type="checkbox" checked={settings.audioLeveling} onChange={(e) => setSetting('audioLeveling', e.target.checked)} data-testid="setting-audioLeveling" />
              <span>Выравнивать громкость звука видео (речь и музыка на одном уровне)</span>
            </label>
            {settings.audioLeveling && (
              <div className="dim" data-testid="leveler-status">
                {levelerText(telemetry?.leveler)}
              </div>
            )}
            <div className="setting-with-hint">
              <label className="check">
                <input type="checkbox" checked={settings.holdFrameOnPause} onChange={(e) => setSetting('holdFrameOnPause', e.target.checked)} data-testid="setting-holdFrameOnPause" />
                <span>Не перематывать видео у зрителей во время паузы до нажатия «Продолжить»</span>
              </label>
              {settings.holdFrameOnPause && (
                <div className="dim" data-testid="hold-status">
                  Во время паузы зрители видят кадр остановки. Перемотка в пульте видна только вам — видео перейдёт на выбранную точку после «Продолжить».
                </div>
              )}
            </div>
            <div className="setting-with-hint">
              <label className="check">
                <input type="checkbox" checked={settings.screenShareMode} onChange={(e) => setSetting('screenShareMode', e.target.checked)} data-testid="setting-screenShareMode" />
                <span>Режим демонстрации экрана (Discord, Zoom, OBS)</span>
              </label>
              <div className="dim" data-testid="share-mode-status">
                {settings.screenShareMode
                  ? 'Видео рисуется в основной слой окна, а не в отдельный аппаратный слой поверх него: захват экрана передаёт картинку без размытия и «блоков». На экране плеера картинка не меняется.'
                  : 'Видео может рисоваться в отдельный аппаратный слой поверх окна: на экране плеера всё чисто, но захват экрана иногда передаёт такую картинку размытой или «блоками».'}
              </div>
            </div>
            <label className="check">
              <input type="checkbox" checked={settings.hardwareAcceleration} onChange={(e) => setSetting('hardwareAcceleration', e.target.checked)} data-testid="setting-hardwareAcceleration" />
              <span>Аппаратное ускорение видео (применится после перезапуска)</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
