import { useId, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from './Button';
import { ModalHost } from './ModalHost';
import { onModalKey, useModalLayer } from './modal';

/**
 * Right-side sheet (UX spec §7.4): 480 px, for a create or edit flow that is
 * not the page's main job ("Create stop rule"). A modal dialog: the page
 * behind is inert, Tab stays inside, Esc and the close button close it, and
 * focus goes back to what opened it. Cancel and the primary action go in
 * `footer`. Rendered into <body> so no page layout clips it. A confirmation
 * or a short explainer is a centred Dialog (ui/Dialog.tsx) on the same modal
 * layer instead.
 */
export function Sheet({
  title,
  description,
  onClose,
  footer,
  children,
  initialFocus,
  keepOnOutsideClick = false,
  wide = false,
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
  /** 880 px, for a sheet that shows results (a table, image tiles) next to its choices. */
  wide?: boolean;
}) {
  const ids = { title: useId(), desc: useId() };
  const panelRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const keep = useRef(keepOnOutsideClick);
  keep.current = keepOnOutsideClick;

  // The page behind is inert while the sheet is open; focus returns on close.
  useModalLayer(hostRef, panelRef, initialFocus);

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    onModalKey(e, panelRef.current, () => close.current());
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
    <ModalHost host={host}>
      <div className="fixed inset-0 z-[80] flex justify-end bg-canvas/60" onMouseDown={onOutside}>
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={ids.title}
          aria-describedby={description ? ids.desc : undefined}
          tabIndex={-1}
          onKeyDown={onKey}
          onMouseDown={(e) => e.stopPropagation()}
          data-sheet=""
          className={`flex h-full w-full ${wide ? 'max-w-[880px]' : 'max-w-[480px]'} flex-col border-l border-line bg-panel text-fg shadow-overlay outline-none`}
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
          {children != null && <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">{children}</div>}
          <div className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>
        </div>
      </div>
    </ModalHost>,
    host
  );
}
