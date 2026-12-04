/**
 * Точка входа пульта управления.
 */

import { createRoot } from 'react-dom/client';
import { App } from './App';
import { bridge, reportError } from './bridge';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles.css';

// Ошибки вне React-дерева тоже не должны «ронять» пульт: записываем их в журнал.
window.addEventListener('error', (e) => reportError('window', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));

const root = document.getElementById('root');
if (root && !bridge) {
  // Preload-скрипт не выполнился: без моста к основному процессу пульт работать не может.
  root.innerHTML = `
    <div class="fatal">
      <div class="fatal-card">
        <div class="fatal-title">Нет связи с основным процессом</div>
        <div class="fatal-text">
          Preload-скрипт не загрузился, поэтому пульт не может управлять плеером.
          Перезапустите приложение; если ошибка повторяется, сообщите разработчику.
        </div>
      </div>
    </div>`;
} else if (root) {
  createRoot(root).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}
