/**
 * Диалог подтверждения опасных действий и всплывающие уведомления.
 */

import { type JSX, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { IconAlert, IconClose } from './Icons';

export function ConfirmDialog(): JSX.Element | null {
  const confirm = useStore((s) => s.confirm);
  const closeConfirm = useStore((s) => s.closeConfirm);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirm) cancelRef.current?.focus();
  }, [confirm]);

  if (!confirm) return null;

  const run = (fn: (() => void | Promise<void>) | undefined): void => {
    closeConfirm();
    if (fn) void fn();
  };

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && closeConfirm()}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-label={confirm.title} data-testid="confirm-dialog">
        <div className="modal-head">
          <IconAlert size={22} />
          <span>{confirm.title}</span>
        </div>
        <div className="modal-body">
          <div className="modal-message">{confirm.message}</div>
          {confirm.detail && <div className="modal-detail">{confirm.detail}</div>}
        </div>
        <div className="modal-actions">
          <button ref={cancelRef} type="button" className="btn btn-ghost" onClick={closeConfirm} data-testid="confirm-cancel">
            {confirm.cancelLabel ?? 'Отмена'}
          </button>
          {confirm.extraLabel && confirm.onExtra && (
            <button type="button" className="btn btn-ghost" onClick={() => run(confirm.onExtra)} data-testid="confirm-extra">
              {confirm.extraLabel}
            </button>
          )}
          <button type="button" className={`btn ${confirm.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => run(confirm.onConfirm)} data-testid="confirm-ok">
            {confirm.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Toasts(): JSX.Element {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} data-testid="toast">
          <span className="toast-text">{t.text}</span>
          {t.actionLabel && t.onAction && (
            <button
              type="button"
              className="btn btn-small btn-ghost"
              onClick={() => {
                t.onAction?.();
                dismiss(t.id);
              }}
            >
              {t.actionLabel}
            </button>
          )}
          <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Закрыть">
            <IconClose size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
