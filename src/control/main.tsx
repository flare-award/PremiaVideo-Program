/**
 * Точка входа пульта управления.
 */

import { createRoot } from 'react-dom/client';
import { App } from './App';
import { reportError } from './bridge';
import { ErrorBoundary } from './components/ErrorBoundary';
import './styles.css';

// Ошибки вне React-дерева тоже не должны «ронять» пульт: записываем их в журнал.
window.addEventListener('error', (e) => reportError('window', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => reportError('promise', e.reason));

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}
