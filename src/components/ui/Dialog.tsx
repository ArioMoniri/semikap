import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../../lib/ui/cn';
import { Button } from './Button';
import { ModalHost } from './ModalHost';
import { CONFIRM_ARM_MS, confirmArmed, onModalKey, useModalLayer } from './modal';

/**
 * Centred dialog (UX spec §7.4), for a confirmation or a short explainer
 * ("Keyboard shortcuts"). The same modal layer as Sheet (ui/modal.ts): the
 * page behind is inert, Tab stays inside, Esc, the close button and a click
 * outside close it, and focus goes back to what opened it.
 */
export function Dialog({
  title,
  description,
  onClose,
  footer,
  children,
  initialFocus,
  alert = false,
  questionId,
  className,
}: {
  title: string;
  description?: ReactNode;
  onClose(): void;
  footer?: ReactNode;
  children?: ReactNode;
  /** What gets focus on open; the first focusable element by default (the close button). */
  initialFocus?: () => HTMLElement | null | undefined;
  /** A confirmation that interrupts (role alertdialog, narrower). */
  alert?: boolean;
  /** Names the question (data-question), for tests. */
  questionId?: string;
  className?: string;
}) {
  const ids = { title: useId(), desc: useId() };
  const panelRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useModalLayer(hostRef, panelRef, initialFocus);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    onModalKey(e, panelRef.current, () => close.current());
  }

  if (typeof document === 'undefined') return null;
  hostRef.current ??= document.createElement('div');
  const host = hostRef.current;

  return createPortal(
    <ModalHost host={host}>
      <div
        className="fixed inset-0 z-[80] flex items-center justify-center bg-canvas/60 p-4"
        onMouseDown={() => close.current()}
      >
        <div
          ref={panelRef}
          role={alert ? 'alertdialog' : 'dialog'}
          aria-modal="true"
          aria-labelledby={ids.title}
          aria-describedby={description ? ids.desc : undefined}
          tabIndex={-1}
          onKeyDown={onKey}
          onMouseDown={(e) => e.stopPropagation()}
          data-dialog=""
          data-question={questionId}
          className={cn(
            'flex max-h-full w-full flex-col rounded-sm border border-line glass-float text-fg outline-none',
            alert ? 'max-w-[440px]' : 'max-w-[560px]',
            className
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0">
              <h2 id={ids.title} className="text-title font-semibold text-fg">
                {title}
              </h2>
              {description && (
                <p id={ids.desc} className="mt-0.5 text-body-sm text-muted">
                  {description}
                </p>
              )}
            </div>
            <Button variant="ghost" size="xs" onClick={() => close.current()} aria-label="Close" title="Close">
              <X />
            </Button>
          </div>
          {children != null && <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">{children}</div>}
          {/* With no body the footer follows the header's rule directly: a second rule would leave an empty band. */}
          {footer && <div className={cn('flex justify-end gap-2 px-4 py-3', children != null && 'border-t border-line')}>{footer}</div>}
        </div>
      </div>
    </ModalHost>,
    host
  );
}

/**
 * A confirmation (§7.4) on the same modal layer: Tab stays inside, Esc and
 * Cancel close it, and focus goes back to the button that opened it. Cancel
 * has focus first, so Enter never confirms by accident. The confirm button
 * does nothing for CONFIRM_ARM_MS after the dialog opens (ui/modal.ts; it is
 * aria-disabled meanwhile), so a click or key press meant for the dialog
 * before, as in a double-click, never confirms this one (#234 review).
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  onClose,
  children,
  confirmDisabled = false,
  questionId,
  confirmVariant = 'danger',
}: {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm(): void;
  onClose(): void;
  children?: ReactNode;
  /** The confirm button waits (for example until the dialog has read what it needs to say). */
  confirmDisabled?: boolean;
  /** Names the question (data-question on the dialog), for tests. */
  questionId?: string;
  /** `danger` (the default) for a step that removes or discards; `primary` for one that records, such as locking a plan. */
  confirmVariant?: 'danger' | 'primary';
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  // A click or key press within CONFIRM_ARM_MS of opening was meant for what was there before.
  const openedAt = useRef(Number.POSITIVE_INFINITY);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    openedAt.current = performance.now();
    const t = window.setTimeout(() => setArmed(true), CONFIRM_ARM_MS);
    return () => window.clearTimeout(t);
  }, []);
  const confirm = () => {
    if (confirmArmed(openedAt.current, performance.now())) onConfirm();
  };
  return (
    <Dialog
      alert
      questionId={questionId}
      title={title}
      description={description}
      onClose={onClose}
      initialFocus={() => cancel.current}
      footer={
        <>
          <Button ref={cancel} onClick={onClose} data-answer="cancel">
            {cancelLabel}
          </Button>
          <Button
            variant={confirmVariant}
            onClick={confirm}
            disabled={confirmDisabled}
            aria-disabled={armed ? undefined : true}
            data-answer="confirm"
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
