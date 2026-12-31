/**
 * The compare layouts' state (#368): the layout, the panes besides the
 * first (this slide on its loader, or another slide), and where the first
 * pane sits. The layouts are drawn by PathologyCompareArea.tsx.
 */
import { useCallback, useState, type CSSProperties } from 'react';
import type { CompareSource } from './PathologyCompare';
import { useSlideChooser } from './useSlideChooser';
import type { TileLoader } from '../../types';

export type CompareMode = 'side' | 'grid' | 'swipe' | 'flicker';

/** Panes besides the first that a layout holds. */
export const PANES_IN: Record<CompareMode, number> = { side: 1, grid: 3, swipe: 1, flicker: 1 };

export interface Compare {
  mode: CompareMode;
  panes: CompareSource[];
  error: string | null;
  setMode(m: CompareMode): void;
  /** Add this slide, on its loader, as the next pane. */
  addSame(): void;
  /** Choose another slide for the next pane. */
  addOther(): void;
  closePane(index: number): void;
  closeAll(): void;
  /** Where the first pane sits in the slide area. */
  firstPane: CSSProperties;
}

/** The compare layouts' state. `loader` gives the open slide's tile loader. */
export function useCompare(loader: () => TileLoader | null): Compare {
  const [mode, setModeState] = useState<CompareMode>('side');
  const [panes, setPanes] = useState<CompareSource[]>([]);
  const [error, setError] = useState<string | null>(null);
  const add = useCallback(
    (s: CompareSource) => {
      setError(null);
      // A full layout: the last pane is replaced.
      setPanes((p) => (p.length >= PANES_IN[mode] ? [...p.slice(0, PANES_IN[mode] - 1), s] : [...p, s]));
    },
    [mode],
  );
  const { pick } = useSlideChooser({ onPicked: (s) => add({ kind: 'other', slide: s }), onError: setError });
  const setMode = useCallback((m: CompareMode) => {
    setModeState(m);
    setPanes((p) => p.slice(0, PANES_IN[m]));
  }, []);
  // Stable: the shell closes the panes before another slide opens.
  const closeAll = useCallback(() => setPanes([]), []);
  const n = panes.length;
  const firstPane: CSSProperties =
    n === 0 || mode === 'swipe' || mode === 'flicker' ? { inset: 0 } : mode === 'grid' ? { left: 0, top: 0, right: '50%', bottom: '50%' } : { left: 0, top: 0, bottom: 0, right: '50%' };
  return {
    mode,
    panes,
    error,
    setMode,
    addSame: () => {
      const l = loader();
      if (l) add({ kind: 'same', loader: l });
    },
    addOther: () => void pick(),
    closePane: (i) => setPanes((p) => p.filter((_, k) => k !== i)),
    closeAll,
    firstPane,
  };
}

