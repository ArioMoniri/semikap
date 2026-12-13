import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { Measure } from '../../lib/plots/kit';
import { currentMeasure, subscribeFonts } from '../../lib/plots/measure';

/** Where an arrow key, Home or End takes the keyboard from mark `from`; null to stay. */
export type MarkMove = (from: number, key: string, ctrl: boolean) => number | null;

const MOVE_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);

/** Layout effects do nothing on the server, and React says so loudly; there, a plain effect (which never runs) is the same. */
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/**
 * What a ChartFrame adds to the keyboard hint of the chart inside it
 * ("Table view in the menu."). Empty outside a frame.
 */
export const ChartHintContext = createContext('');

/**
 * The width a chart lays itself out at: the room its box has, up to `max`
 * and never under `min`. Put `box` on the element whose width is the room.
 *
 * Where nothing can be measured (the server, a unit test) the width is `max`
 * and `ready` is true from the start. In a page the first pass only puts the
 * box there: `ready` is false and the chart draws no marks. The box is
 * measured before the browser paints and the marks are then drawn once, at
 * the real width, instead of once at `max` and again at the room. A box that
 * is hidden measures 0: it keeps the width it had, or `max`.
 */
export function useChartWidth(max: number, min: number) {
  const box = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<{ room: number | null; ready: boolean }>({ room: null, ready: typeof window === 'undefined' });
  useIsoLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => {
      const w = Math.floor(el.clientWidth);
      setSeen((was) => {
        const room = w > 0 ? w : was.room;
        return was.ready && was.room === room ? was : { room, ready: true };
      });
    };
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { box, width: Math.max(min, Math.min(max, seen.room ?? max)), ready: seen.ready };
}

/**
 * The function a chart measures its text with. It is replaced when a web
 * font has loaded, so a layout that lists it as a dependency is worked out
 * again with the real widths.
 */
export function useMeasure(): Measure {
  return useSyncExternalStore(subscribeFonts, currentMeasure, currentMeasure);
}

/**
 * Keyboard and pointer state shared by the chart kit's marks (cells, dots).
 *
 * The chart is one Tab stop (a roving tabindex): Tab lands on the mark last
 * used, the arrow keys, Home and End move between marks, Enter or Space
 * activates one, and Esc hides the tooltip. A click that lands on a mark
 * itself activates it too: that is what a screen reader sends for a mark
 * with the button role. (A chart whose pointer targets lie over its marks
 * handles the pointer there; such a click never lands on a mark.) The tooltip is the same on
 * keyboard focus and on hover; while both apply, the pointer wins.
 *
 * Marks carry `data-mark={i}`; spread `markProps(i)` on each and `rootProps`
 * on the element that holds them.
 *
 * Nothing a mark is drawn with depends on this state. Which mark is hovered
 * or focused is used only for the ring and the tooltip, which are drawn apart
 * from the marks, and the Tab stop is moved in the page itself. So a chart
 * can keep its list of marks as it is between key presses, however many
 * there are. `layout` is any value that changes when the marks do.
 */
export function useMarks<E extends Element = SVGSVGElement>({
  count,
  move,
  onActivate,
  layout,
}: {
  count: number;
  move: MarkMove;
  onActivate?: (index: number) => void;
  layout: unknown;
}) {
  const root = useRef<E>(null);
  const active = useRef(0);
  const [focusedRaw, setFocused] = useState<number | null>(null);
  const [ring, setRing] = useState(false);
  const [hoveredRaw, setHovered] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // A layout with fewer marks can leave an index behind; it then means no mark.
  const focused = focusedRaw !== null && focusedRaw < count ? focusedRaw : null;
  const hovered = hoveredRaw !== null && hoveredRaw < count ? hoveredRaw : null;

  const markOf = (target: EventTarget): number | null => {
    const el = (target as Element).closest?.('[data-mark]');
    const i = el ? Number(el.getAttribute('data-mark')) : NaN;
    return Number.isInteger(i) && i >= 0 && i < count ? i : null;
  };

  /** Make mark `i` the chart's one Tab stop. */
  const setStop = useCallback((i: number) => {
    active.current = i;
    const el = root.current;
    if (!el) return;
    for (const stop of Array.from(el.querySelectorAll('[data-mark][tabindex="0"]'))) {
      if (stop.getAttribute('data-mark') !== String(i)) stop.setAttribute('tabindex', '-1');
    }
    el.querySelector(`[data-mark="${i}"]`)?.setAttribute('tabindex', '0');
  }, []);

  // New marks: keep one Tab stop, on the mark last used if it is still there.
  useIsoLayoutEffect(() => {
    setStop(Math.min(active.current, Math.max(0, count - 1)));
  }, [layout, count, setStop]);

  const focusMark = useCallback((i: number) => {
    root.current?.querySelector<SVGElement | HTMLElement>(`[data-mark="${i}"]`)?.focus();
  }, []);

  const hover = useCallback((i: number | null) => {
    setHovered(i);
    setDismissed(false);
  }, []);

  const shown = dismissed ? null : (hovered ?? focused);

  const rootProps = {
    ref: root,
    onFocus(e: FocusEvent<E>) {
      const i = markOf(e.target);
      if (i === null) return;
      setStop(i);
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
        // Esc closes the tooltip and stops there. With no tooltip open it is not ours: it goes on to whatever holds the chart.
        if (shown === null) return;
        e.stopPropagation();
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
    onClick(e: MouseEvent<E>) {
      const i = markOf(e.target);
      if (i !== null) onActivate?.(i);
    },
  };

  return {
    rootProps,
    /** The mark whose tooltip shows: the hovered one, else the focused one. */
    shown,
    /** The mark with a keyboard focus ring, if focus arrived by keyboard. */
    ringed: ring ? focused : null,
    hover,
    /** Make a mark the current one and move focus to it (after a click). */
    select: focusMark,
  };
}

/** What every mark carries: its number, and a place in the Tab order for the first one until the keyboard has been used. */
export function markProps(i: number) {
  return { 'data-mark': i, tabIndex: i === 0 ? 0 : -1 };
}
