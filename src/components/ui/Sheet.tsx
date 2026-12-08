import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from './Button';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Right-side sheet (UX spec §7.4): 480 px, for a create or edit flow that is
 * not the page's main job ("Create stop rule"). A modal dialog: the page
 * behind is inert, Tab stays inside, Esc and the close button close it, and
 * focus goes back to what opened it. Cancel and the primary action go in
 * `footer`. Rendered into <body> so no page layout clips it.
 */
export function Sheet({
  title,
  description,
  onClose,
  footer,
  children,
  initialFocus,
  keepOnOutsideClick = false,
  dialog = false,
}: {
  title: string;
  description?: ReactNode;
  onClose(): void;
  footer: ReactNode;
  children?: ReactNode;
  /** What gets focus on open; the first field by default. */
  initialFocus?: () => HTMLElement | null | undefined;
  /** A click outside does not close it (a changed draft) and keeps focus in it; Esc, Close and Cancel still close it. */
  keepOnOutsideClick?: boolean;
  /** A centred confirmation dialog (§7.4: "Dialogs are only for confirmation") instead of a side sheet. */
  dialog?: boolean;
}) {
  const ids = { title: useId(), desc: useId() };
  const panelRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const opener = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const close = useRef(onClose);
  close.current = onClose;
  const keep = useRef(keepOnOutsideClick);
  keep.current = keepOnOutsideClick;
  const first = useRef(initialFocus);

  // The page behind is inert while the sheet is open; focus returns on close.
  useEffect(() => {
    const host = hostRef.current;
    const behind = Array.from(document.body.children).filter((el) => el !== host && !el.hasAttribute('inert'));
    for (const el of behind) el.setAttribute('inert', '');
    const panel = panelRef.current;
    const target = first.current?.() ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
    (target ?? panel)?.focus({ preventScroll: true });
    const from = opener.current;
    return () => {
      for (const el of behind) el.removeAttribute('inert');
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, []);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key !== 'Tab') return;
    const els = Array.from(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(
      (el) => el.getClientRects().length > 0
    );
    if (!els.length) return;
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.shiftKey && i <= 0) {
      e.preventDefault();
      els[els.length - 1]!.focus();
    } else if (!e.shiftKey && i === els.length - 1) {
      e.preventDefault();
      els[0]!.focus();
    }
  }

  /** A click on the overlay closes the sheet, or, while it is kept, leaves focus where it was. */
  function onOutside(e: MouseEvent<HTMLDivElement>) {
    if (keep.current) e.preventDefault();
    else close.current();
  }

  if (typeof document === 'undefined') return null;
  hostRef.current ??= document.createElement('div');
  const host = hostRef.current;

  return createPortal(
    <SheetHost host={host}>
      <div
        className={`fixed inset-0 z-[80] flex bg-canvas/60 ${dialog ? 'items-center justify-center p-4' : 'justify-end'}`}
        onMouseDown={onOutside}
      >
        <div
          ref={panelRef}
          role={dialog ? 'alertdialog' : 'dialog'}
          aria-modal="true"
          aria-labelledby={ids.title}
          aria-describedby={description ? ids.desc : undefined}
          tabIndex={-1}
          onKeyDown={onKey}
          onMouseDown={(e) => e.stopPropagation()}
          data-sheet=""
          className={
            dialog
              ? 'flex max-h-full w-full max-w-[440px] flex-col rounded-sm border border-line bg-panel text-fg shadow-overlay outline-none'
              : 'flex h-full w-full max-w-[480px] flex-col border-l border-line bg-panel text-fg shadow-overlay outline-none'
          }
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
            <Button variant="ghost" size="xs" onClick={() => close.current()} aria-label="Close">
              <X />
            </Button>
          </div>
          {children != null && <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">{children}</div>}
          <div className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>
        </div>
      </div>
    </SheetHost>,
    host
  );
}

/**
 * Puts the portal's host element in <body> while the sheet is open. Its
 * effect runs before the sheet's own, so the sheet can focus its content.
 */
function SheetHost({ host, children }: { host: HTMLElement; children: ReactNode }) {
  useEffect(() => {
    document.body.appendChild(host);
    return () => host.remove();
  }, [host]);
  return <>{children}</>;
}

/**
 * A confirmation (§7.4) on the same modal as the sheet: Tab stays inside,
 * Esc and Cancel close it, and focus goes back to the button that opened it.
 * Cancel has focus first, so Enter never confirms by accident.
 */
export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancel',
  onConfirm,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  onConfirm(): void;
  onClose(): void;
  children?: ReactNode;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Sheet
      dialog
      title={title}
      description={description}
      onClose={onClose}
      initialFocus={() => cancel.current}
      footer={
        <>
          <Button ref={cancel} onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button variant="danger" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Sheet>
  );
}
