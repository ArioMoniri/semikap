import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/ui/cn';

export interface TabItem<T extends string> {
  id: T;
  label: ReactNode;
  /** Accessible name when the label is not plain text. */
  ariaLabel?: string;
}

function moveFocus(
  e: KeyboardEvent<HTMLDivElement>,
  onSelect: ((i: number) => void) | null,
  count: number,
  selected: number
) {
  const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  // From the focused tab (manual activation moves focus without selecting).
  const focused = buttons.findIndex((b) => b === document.activeElement);
  const current = focused >= 0 ? focused : selected;
  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
  let next = step ? (current + step + count) % count : -1;
  if (e.key === 'Home') next = 0;
  if (e.key === 'End') next = count - 1;
  if (next < 0) return;
  e.preventDefault();
  onSelect?.(next);
  buttons[next]?.focus();
}

/**
 * Page tabs (spec 5.5): 13px text, 2px accent underline on the active tab,
 * muted inactive. Arrow keys move between tabs (WAI-ARIA tabs pattern): with
 * `activation="manual"` they move focus only, and Enter or Space opens the
 * focused tab (for tabs that change the address or are slow to draw).
 * The caller renders the matching tabpanel with `tabPanelProps`.
 */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
  idBase,
  className,
  activation = 'automatic',
}: {
  items: readonly TabItem<T>[];
  value: T;
  onChange(id: T): void;
  label: string;
  idBase: string;
  className?: string;
  activation?: 'automatic' | 'manual';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const current = Math.max(0, items.findIndex((t) => t.id === value));
  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={label}
      // 4 px above the tabs, so the 2 px focus ring is not cut by the panel's top edge (#270).
      className={cn('flex h-8 shrink-0 items-stretch gap-4 border-b border-line px-3 pt-1', className)}
      onKeyDown={(e) =>
        moveFocus(e, activation === 'manual' ? null : (i) => onChange(items[i]!.id), items.length, current)
      }
    >
      {items.map((t) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${idBase}-tab-${t.id}`}
            aria-selected={selected}
            aria-controls={`${idBase}-panel-${t.id}`}
            aria-label={t.ariaLabel}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cn(
              '-mb-px inline-flex min-w-6 items-center justify-center gap-1.5 border-b-2 text-body transition-colors',
              selected ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function tabPanelProps(idBase: string, id: string, active: boolean) {
  return {
    role: 'tabpanel' as const,
    id: `${idBase}-panel-${id}`,
    'aria-labelledby': `${idBase}-tab-${id}`,
    hidden: !active,
  };
}

/**
 * Segmented control (spec 5.5) for 2–4 mutually exclusive view options.
 * A radio group: arrow keys move the selection.
 *
 * Each segment is 26 px high (24 px target size, WCAG 2.5.8) with 2 px
 * between segments. The selected one has the control border, at 3:1 or
 * more against the track in both themes (WCAG 1.4.11; #270): the line border
 * it had was only 1.0–1.2:1. Not the accent fill: that is the primary
 * button's, one per panel. Unselected segments have no fill or
 * border, so the selected state is the only one marked. `fill` stretches the
 * control across its row, every segment taking the same share of the spare
 * room (the viewers' source controls).
 */
export function Segmented<T extends string>({
  items,
  value,
  onChange,
  label,
  className,
  fill = false,
}: {
  items: readonly TabItem<T>[];
  value: T;
  onChange(id: T): void;
  label: string;
  className?: string;
  fill?: boolean;
}) {
  const current = Math.max(0, items.findIndex((t) => t.id === value));
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn(
        'inline-flex h-8 shrink-0 items-stretch gap-0.5 rounded-sm border border-line bg-raised p-0.5',
        fill && 'flex w-full',
        className
      )}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = (current + step + items.length) % items.length;
        onChange(items[next]!.id);
        e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
      }}
    >
      {items.map((t) => {
        const selected = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={t.ariaLabel}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.id)}
            className={cn(
              'min-w-6 whitespace-nowrap rounded-[3px] border px-2 text-body-sm transition-colors',
              fill && 'flex-auto',
              selected
                ? 'border-line-control bg-panel font-medium text-fg'
                : 'border-transparent text-muted hover:text-fg'
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
