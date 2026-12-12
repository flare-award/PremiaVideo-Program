/**
 * Раздел «Проект»: название, экспорт/импорт настроек, журнал событий, сведения о программе.
 */

import { type JSX, useEffect, useState } from 'react';
import { useStore } from '../store';
import { IconDownload, IconFolder, IconPlus, IconUpload } from './Icons';

function time(at: number): string {
  const d = new Date(at);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function ProjectPanel(): JSX.Element {
  const project = useStore((s) => s.project);
  const dirty = useStore((s) => s.dirty);
  const app = useStore((s) => s.app);
  const journal = useStore((s) => s.journal);
  const patch = useStore((s) => s.patch);
  const exportProject = useStore((s) => s.exportProject);
  const importProject = useStore((s) => s.importProject);
  const newProject = useStore((s) => s.newProject);
  const quit = useStore((s) => s.quit);

  const [name, setName] = useState(project.name);
  useEffect(() => setName(project.name), [project.name]);

  const commitName = (): void => {
    const next = name.trim();
    if (next && next !== project.name) void patch({ name: next });
    else setName(project.name);
  };

  return (
    <div className="project">
      <div className="files-grid">
        <div className="card files-card">
          <div className="section-head">
            <div className="section-title">ПРОЕКТ</div>
            <span className={`badge ${dirty ? 'badge-warn' : 'badge-dim'}`}>{dirty ? 'есть неэкспортированные изменения' : 'все изменения экспортированы'}</span>
          </div>
          <label className="field">
            <span className="field-label">Название проекта</span>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              maxLength={120}
            />
          </label>
          <div className="project-actions">
            <button type="button" className="btn btn-primary" onClick={() => void exportProject()} data-testid="export-project">
              <IconDownload size={16} /> Экспорт настроек (JSON)
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void importProject()} data-testid="import-project">
              <IconUpload size={16} /> Импорт настроек
            </button>
            <button type="button" className="btn btn-ghost" onClick={newProject} data-testid="new-project">
              <IconPlus size={16} /> Новый проект
            </button>
          </div>
          <div className="project-note">
            Проект, паузы, файлы и позиция воспроизведения сохраняются автоматически. Экспорт нужен, чтобы перенести настройки на другой компьютер
            или сохранить отдельную копию.
          </div>
          <div className="project-actions">
            <button type="button" className="btn btn-small btn-ghost" onClick={() => void window.flare.openLogs()}>
              <IconFolder size={14} /> Открыть папку с журналом
            </button>
            <button type="button" className="btn btn-small btn-danger-ghost" onClick={quit}>
              Выйти из приложения
            </button>
          </div>
          {app && (
            <div className="about">
              FLARE Player {app.version} · Electron {app.electron} · Chromium {app.chrome}
              <br />
              Работает полностью офлайн: файлы не передаются в сеть.
            </div>
          )}
        </div>

        <div className="card files-card">
          <div className="section-head">
            <div className="section-title">ЖУРНАЛ СОБЫТИЙ</div>
            <span className="count">{journal.length}</span>
          </div>
          <div className="journal" data-testid="journal">
            {journal.length === 0 && <div className="empty">Событий пока нет.</div>}
            {journal.map((e) => (
              <div key={e.id} className={`journal-row journal-${e.kind}`}>
                <span className="journal-time mono">{time(e.at)}</span>
                <span className="journal-text">{e.text}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
