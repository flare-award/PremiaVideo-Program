/**
 * Перехват ошибок рендеринга: пульт не должен падать целиком из-за сбоя
 * одного компонента. Оператор видит сообщение и может перезагрузить пульт,
 * не прерывая показ (окно плеера продолжает работать).
 */

import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '../bridge';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    reportError('render', error);
    // eslint-disable-next-line no-console
    console.error(error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="fatal">
        <div className="fatal-card">
          <div className="fatal-title">Произошла ошибка в интерфейсе пульта</div>
          <div className="fatal-text">
            Окно плеера продолжает работать. Вы можете перезагрузить пульт — проект, паузы и позиция воспроизведения сохранены.
          </div>
          <pre className="fatal-detail">{error.message}</pre>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Перезагрузить пульт
          </button>
        </div>
      </div>
    );
  }
}
