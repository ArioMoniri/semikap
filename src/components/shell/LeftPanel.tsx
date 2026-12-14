import { useCallback, useRef, type ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

import { PANEL_MAX as MAX, PANEL_MIN as MIN, PANEL_DEFAULT as DEFAULT } from './usePanelWidth';

/**
 * The left panel of a workspace. With `onWidth` it has a resize handle: a
 * focusable separator you drag, or move with the arrow keys (Home resets).
 * Without it the panel is a fixed-width column (the Evaluate and Library
 * page lists) with a plain border, so it never changes the width other
 * workspaces share.
 *
 * `max` is the widest the handle goes in this window (its default: the widest
 * a panel ever is); the separator reports it as its maximum.
 *
 * Collapsed, the panel is removed, unless `keepMounted`: then it stays in
 * the tree, hidden, so its steps keep their state (a run in progress, a
 * typed value, the last result) until it is expanded again.
 */
export function LeftPanel({
  width,
  onWidth,
  max = MAX,
  collapsed,
  keepMounted = false,
  label,
  children,
  className,
  stackWhenNarrow = false,
}: {
  width: number;
  onWidth?(w: number): void;
  max?: number;
  collapsed: boolean;
  keepMounted?: boolean;
  label: string;
  children: ReactNode;
  className?: string;
  /** Below 1024 px, sit on top of the page at full width (see lib/ui/narrow). */
  stackWhenNarrow?: boolean;
}) {
  const dragging = useRef(false);
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!onWidth) return;
      e.preventDefault();
      dragging.current = true;
      const startX = e.clientX;
      const startW = width;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      const onMove = (ev: PointerEvent) => {
        if (dragging.current) onWidth(Math.max(MIN, Math.min(max, startW + ev.clientX - startX)));
      };
      const onUp = () => {
        dragging.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [width, onWidth, max]
  );

  if (collapsed && !keepMounted) return null;
  return (
    <>
      <aside
        aria-label={label}
        hidden={collapsed}
        className={cn('flex min-h-0 shrink-0 flex-col overflow-hidden bg-panel', !onWidth && 'border-r border-line', stackWhenNarrow && 'max-lg:!w-full max-lg:flex-none max-lg:border-b max-lg:border-r-0', className, collapsed && 'hidden')}
        style={{ width }}
      >
        {children}
      </aside>
      {onWidth && !collapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={`Resize ${label.toLowerCase()}`}
          aria-valuemin={MIN}
          aria-valuemax={max}
          aria-valuenow={width}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onDoubleClick={() => onWidth(DEFAULT)}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 40 : 10;
            if (e.key === 'ArrowLeft') onWidth(Math.max(MIN, width - step));
            else if (e.key === 'ArrowRight') onWidth(Math.min(max, width + step));
            else if (e.key === 'Home') onWidth(DEFAULT);
            else return;
            e.preventDefault();
          }}
          title="Drag to resize. Double-click to reset."
          className="relative w-px shrink-0 cursor-col-resize bg-line after:absolute after:inset-y-0 after:-left-1 after:-right-1 after:content-[''] hover:bg-accent focus-visible:bg-accent"
        />
      )}
    </>
  );
}
