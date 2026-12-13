import { useCallback, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

/** Where an arrow key, Home or End takes the keyboard from mark `from`; null to stay. */
export type MarkMove = (from: number, key: string, ctrl: boolean) => number | null;

const MOVE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

/**
 * Keyboard and pointer state shared by the chart kit's marks (cells, dots).
 *
 * The chart is one Tab stop (a roving tabindex): Tab lands on the mark last
 * used, the arrow keys, Home and End move between marks, Enter or Space
 * activates one, and Esc hides the tooltip. The tooltip is the same on
 * keyboard focus and on hover; while both apply, the pointer wins.
 *
 * Marks carry `data-mark={i}`; spread `markProps(i)` on each and `rootProps`
 * on the element that holds them.
 */
export function useMarks<E extends Element = SVGSVGElement>({
  count,
  move,
  onActivate,
}: {
  count: number;
  move: MarkMove;
  onActivate?: (index: number) => void;
}) {
  const root = useRef<E>(null);
  const [activeRaw, setActive] = useState(0);
  const [focused, setFocused] = useState<number | null>(null);
  const [ring, setRing] = useState(false);
  const [hovered, setHovered] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const active = Math.min(activeRaw, Math.max(0, count - 1));

  const markOf = (target: EventTarget): number | null => {
    const el = (target as Element).closest?.('[data-mark]');
    const i = el ? Number(el.getAttribute('data-mark')) : NaN;
    return Number.isInteger(i) && i >= 0 && i < count ? i : null;
  };

  const focusMark = useCallback((i: number) => {
    root.current?.querySelector<SVGElement | HTMLElement>(`[data-mark="${i}"]`)?.focus();
  }, []);

  const hover = useCallback((i: number | null) => {
    setHovered(i);
    setDismissed(false);
  }, []);

  const rootProps = {
    ref: root,
    onFocus(e: FocusEvent<E>) {
      const i = markOf(e.target);
      if (i === null) return;
      setActive(i);
      setFocused(i);
      setDismissed(false);
      setRing((e.target as Element).matches(':focus-visible'));
    },
    onBlur() {
      setFocused(null);
      setRing(false);
    },
    onKeyDown(e: KeyboardEvent<E>) {
      const i = markOf(e.target);
      if (i === null) return;
      if (e.key === 'Escape') {
        if (!dismissed) e.stopPropagation();
        setDismissed(true);
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && onActivate) {
        e.preventDefault();
        onActivate(i);
        return;
      }
      if (!MOVE_KEYS.has(e.key)) return;
      e.preventDefault();
      const next = move(i, e.key, e.ctrlKey || e.metaKey);
      if (next !== null && next !== i && next >= 0 && next < count) focusMark(next);
    },
  };

  /** Roving tabindex: only the mark last used is in the Tab order. */
  const markProps = (i: number) => ({ 'data-mark': i, tabIndex: i === active ? 0 : -1 });

  const shown = dismissed ? null : (hovered ?? focused);

  return {
    rootProps,
    markProps,
    /** The mark whose tooltip shows: the hovered one, else the focused one. */
    shown,
    /** The mark with a keyboard focus ring, if focus arrived by keyboard. */
    ringed: ring ? focused : null,
    hover,
    /** Make a mark the current one and move focus to it (after a click). */
    select: focusMark,
  };
}
