/**
 * Корневой компонент пульта оператора.
 */

import { type JSX, useEffect } from 'react';
import { FilesPanel } from './components/FilesPanel';
import { MainControls } from './components/MainControls';
import { ConfirmDialog, Toasts } from './components/Overlays';
import { PauseEditor, PauseList } from './components/PauseList';
import { ProjectPanel } from './components/ProjectPanel';
import { SeekBar } from './components/SeekBar';
import { MusicCard, NextPauseCard, PausePreview, Preview, TestBanner } from './components/SidePanels';
import { Timeline } from './components/Timeline';
import { Banners, TopBar } from './components/TopBar';
import { useHotkeys } from './hooks';
import { useStore, type Tab } from './store';

const TABS: { id: Tab; label: string }[] = [
  { id: 'pauses', label: 'Паузы' },
  { id: 'files', label: 'Файлы и настройки' },
  { id: 'project', label: 'Проект' },
];

export function App(): JSX.Element {
  const ready = useStore((s) => s.ready);
  const bootError = useStore((s) => s.bootError);
  const tab = useStore((s) => s.tab);
  const draft = useStore((s) => s.draft);
  const pauseCount = useStore((s) => s.project.pauses.length);
  const missingFiles = useStore((s) => s.fileStatus.filter((f) => !f.exists).length);
  const init = useStore((s) => s.init);
  const subscribe = useStore((s) => s.subscribe);
  const setTab = useStore((s) => s.setTab);

  useHotkeys();

  useEffect(() => {
    const off = subscribe();
    void init();
    return off;
  }, [init, subscribe]);

  if (bootError) {
    return (
      <div className="fatal">
        <div className="fatal-card">
          <div className="fatal-title">Не удалось запустить пульт управления</div>
          <pre className="fatal-detail">{bootError}</pre>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Повторить
          </button>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="splash">
        <div className="splash-text">Загрузка пульта…</div>
      </div>
    );
  }

  return (
    <div className="app">
      <TopBar />
      <div className="layout">
        <section className="left">
          <Banners />
          <TestBanner />
          <MainControls />
          <Timeline />
          <SeekBar />
          <nav className="tabs" aria-label="Разделы">
            {TABS.map((t) => (
              <button key={t.id} type="button" className={`tab${tab === t.id ? ' is-active' : ''}`} onClick={() => setTab(t.id)} data-testid={`tab-${t.id}`}>
                {t.label}
                {t.id === 'pauses' && <span className="count">{pauseCount}</span>}
                {t.id === 'files' && missingFiles > 0 && <span className="count count-warn">{missingFiles}</span>}
              </button>
            ))}
            <span className="tabs-hint">Пробел — продолжить / пауза · ←/→ ±5 с · Shift+←/→ ±10 с · F — полный экран · N — пауза</span>
          </nav>
          <div className="tab-content">
            {tab === 'pauses' && (
              <>
                {draft && <PauseEditor />}
                <PauseList />
              </>
            )}
            {tab === 'files' && <FilesPanel />}
            {tab === 'project' && <ProjectPanel />}
          </div>
        </section>
        <aside className="right">
          <Preview />
          <PausePreview />
          <NextPauseCard />
          <MusicCard />
        </aside>
      </div>
      <ConfirmDialog />
      <Toasts />
    </div>
  );
}
