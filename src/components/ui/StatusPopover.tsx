import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

const WIDTH = 320;
const MARGIN = 12;

/**
 * A small dialog that opens upward from a status-bar item, its right edge on
 * the item's (issue #138, pattern P1). It opens only because the user pressed
 * the item, so it is the one notice that may lie over the page. Esc and
 * "close" give focus back to the item; pressing outside it, moving focus out
 * of it or clicking in the viewer closes it without moving focus.
 */
export function StatusPopover({
  anchor,
  title,
  titleTooltip,
  onClose,
  children,
  className,
}: {
  /** The item the popover belongs to: it is placed above it, and focus returns to it. */
  anchor: () => HTMLElement | null;
  title: string;
  /** The full text, when `title` is a shortened one. */
  titleTooltip?: string | undefined;
  onClose(): void;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: 'hidden' });
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const update = () => {
      const a = anchor()?.getBoundingClientRect();
      if (!a) return;
      // Right edge on the item's, but never past the window's left edge (a narrow or zoomed window).
      const width = Math.min(WIDTH, window.innerWidth - 2 * MARGIN);
      const right = Math.max(MARGIN, Math.round(window.innerWidth - a.right));
      setPlace({
        right: Math.min(right, window.innerWidth - width - MARGIN),
        bottom: Math.round(window.innerHeight - a.top + 4),
      });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
    // Once, on open: the anchor getter is stable for the popover's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Focus moves in once the dialog is placed: a hidden element cannot take it.
  const placed = place.visibility !== 'hidden';
  useEffect(() => {
    if (placed) ref.current?.focus({ preventScroll: true });
  }, [placed]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (t && (ref.current?.contains(t) || anchor()?.contains(t))) return;
      close.current();
    };
    // A click inside the viewer's frame never reaches this document: the window loses focus instead.
    const blurred = () => close.current();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', blurred);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', blurred);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-status-popover
      style={{ ...place, width: `min(${WIDTH}px, 100vw - ${2 * MARGIN}px)`, maxHeight: '50vh' }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
        anchor()?.focus({ preventScroll: true });
      }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        // Focus went elsewhere in the page (Tab past the last control): the popover is done.
        if (next && !e.currentTarget.contains(next) && !anchor()?.contains(next)) onClose();
      }}
      className={cn(
        'fixed z-50 flex cursor-default flex-col overflow-y-auto [&>*]:shrink-0 whitespace-normal rounded-md border border-line-strong glass-float p-3 text-left text-body-sm font-normal text-fg shadow-overlay -outline-offset-2',
        className
      )}
    >
      <h2 id={titleId} title={titleTooltip} className="mb-1 text-title font-semibold text-fg">
        {title}
      </h2>
      {children}
    </div>
  );
}
