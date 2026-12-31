/**
 * Compare layouts (#368), on the two-pane compare view of #287 PV6
 * (PathologyCompare.tsx):
 *
 * - **Side by side**: the first pane on the left half, a second on the right.
 * - **Four panes**: a 2 × 2 grid, the first pane top left and up to three
 *   more, each with this slide or another one, all moving together (each
 *   follows the first pane, and whichever was used last leads).
 * - **Swipe**: a second slide laid over the first, shown right of a handle
 *   that is dragged or moved with the arrow keys; left of it, the first.
 * - **Flicker**: the second slide laid over the first, shown and hidden at a
 *   chosen rate, or each time Switch is pressed. It stops when the window
 *   loses focus or is hidden, and with reduced motion it never flickers on
 *   its own.
 *
 * Laid over the first pane, the second slide moves with it through the same
 * link (in µm when both resolutions are known), so the two stay registered.
 */
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Columns2, Grid2x2, Pause, Play, Repeat, SplitSquareHorizontal } from 'lucide-react';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/Tabs';
import { PathologyComparePane, type CompareLayer } from './PathologyCompare';
import { PANES_IN, type Compare, type CompareMode } from './useCompare';
import type { OsdViewer } from '../../lib/pathology/osd-viewer';
import type { PaneMpp } from '../../lib/pathology/compare';

/** Flicker rates, Hz. */
const FLICKER_RATES = [0.5, 1, 2, 4] as const;

const PANE_NAMES = ['Second pane', 'Third pane', 'Fourth pane'];

/** Grid places for panes 2, 3 and 4: top right, bottom left, bottom right. */
const GRID_PLACES: CSSProperties[] = [
  { left: '50%', right: 0, top: 0, bottom: '50%', borderLeftWidth: 1, borderBottomWidth: 1 },
  { left: 0, right: '50%', top: '50%', bottom: 0, borderTopWidth: 1, borderRightWidth: 1 },
  { left: '50%', right: 0, top: '50%', bottom: 0, borderLeftWidth: 1, borderTopWidth: 1 },
];

/** The Compare section of the Open step. */
export function CompareSection({ compare, lens }: { compare: Compare; lens?: React.ReactNode }) {
  const { mode, panes } = compare;
  const full = panes.length >= PANES_IN[mode];
  const hint: Record<CompareMode, string> = {
    side: 'Two panes side by side, moving together. Turn that off in the second pane to move one alone.',
    grid: 'Up to four panes in a grid, each with this slide or another one, all moving together.',
    swipe: 'A second slide over this one: drag the handle, or move it with the arrow keys, to show more of either.',
    flicker: 'A second slide over this one, shown and hidden in turn, to see what differs.',
  };
  return (
    <div className="space-y-2 text-body-sm">
      <Segmented<CompareMode>
        label="Compare layout"
        items={[
          { id: 'side', label: 'Side by side' },
          { id: 'grid', label: 'Four panes' },
          { id: 'swipe', label: 'Swipe' },
          { id: 'flicker', label: 'Flicker' },
        ]}
        value={mode}
        onChange={compare.setMode}
      />
      <p className="text-muted">{hint[mode]}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" className="gap-1.5" onClick={compare.addSame} disabled={mode === 'grid' && full}>
          {mode === 'grid' ? <Grid2x2 className="h-3.5 w-3.5" /> : mode === 'side' ? <Columns2 className="h-3.5 w-3.5" /> : <SplitSquareHorizontal className="h-3.5 w-3.5" />}
          {mode === 'side' ? 'This slide twice' : 'This slide again'}
        </Button>
        <Button size="sm" variant="secondary" onClick={compare.addOther} disabled={mode === 'grid' && full}>
          Another slide…
        </Button>
        {panes.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={compare.closeAll}>
            {panes.length > 1 ? 'Close the other panes' : mode === 'swipe' || mode === 'flicker' ? 'Close the second slide' : 'Close the second pane'}
          </Button>
        ) : null}
      </div>
      {mode === 'grid' ? <p className="text-caption text-subtle">{`${panes.length + 1} of 4 panes open.`}</p> : null}
      {compare.error ? (
        <p role="alert" className="text-caption text-danger">
          {compare.error}
        </p>
      ) : null}
      {lens}
    </div>
  );
}

/** The panes besides the first, laid out for the mode, with the swipe handle or the flicker controls. */
export function CompareArea({
  compare,
  primary,
  mppA,
  layers,
  layersVersion,
}: {
  compare: Compare;
  primary(): OsdViewer | null;
  mppA: PaneMpp | null;
  layers: readonly CompareLayer[];
  layersVersion: unknown;
}) {
  const { mode, panes } = compare;
  const [swipe, setSwipe] = useState(50);
  const [showB, setShowB] = useState(true);
  if (panes.length === 0) return null;
  if (mode === 'swipe' || mode === 'flicker') {
    const s = panes[0]!;
    const place: CSSProperties =
      mode === 'swipe' ? { inset: 0, clipPath: `inset(0 0 0 ${swipe}%)` } : { inset: 0, opacity: showB ? 1 : 0 };
    const nameB = s.kind === 'same' ? 'This slide again' : 'Second slide';
    return (
      <>
        <div className="absolute inset-0" data-testid="compare-layer" data-compare-mode={mode} data-swipe={mode === 'swipe' ? swipe.toFixed(1) : undefined} data-shown={mode === 'flicker' ? (showB ? 'second' : 'first') : undefined}>
          <PathologyComparePane primary={primary} source={s} mppA={mppA} layers={[]} layersVersion={null} onClose={compare.closeAll} label="Second slide" place={place} overlay />
        </div>
        {mode === 'swipe' ? <SwipeHandle value={swipe} onValue={setSwipe} nameA="This slide" nameB={nameB} /> : <FlickerControls shownB={showB} onShowB={setShowB} nameB={nameB} />}
      </>
    );
  }
  return (
    <>
      {panes.map((s, i) => (
        <PathologyComparePane
          key={i}
          primary={primary}
          source={s}
          mppA={mppA}
          layers={layers}
          layersVersion={layersVersion}
          onClose={() => compare.closePane(i)}
          label={PANE_NAMES[i]!}
          place={mode === 'grid' ? GRID_PLACES[i] : undefined}
        />
      ))}
    </>
  );
}

/** The swipe handle: a line the width of the area, dragged, or moved with the arrow keys (Home, End, Page Up and Page Down too). */
function SwipeHandle({ value, onValue, nameA, nameB }: { value: number; onValue(v: number): void; nameA: string; nameB: string }) {
  const track = useRef<HTMLDivElement | null>(null);
  const drag = useRef(false);
  const set = (v: number) => onValue(Math.max(0, Math.min(100, Math.round(v * 10) / 10)));
  const fromPointer = (e: ReactPointerEvent) => {
    const r = track.current?.getBoundingClientRect();
    if (r && r.width > 0) set(((e.clientX - r.left) / r.width) * 100);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -2, ArrowRight: 2, PageDown: -10, PageUp: 10 }[e.key];
    if (step !== undefined) set(value + step);
    else if (e.key === 'Home') set(0);
    else if (e.key === 'End') set(100);
    else return;
    e.preventDefault();
  };
  return (
    <div ref={track} className="pointer-events-none absolute inset-0 z-20">
      <div className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white/90 shadow-overlay" style={{ left: `${value}%` }} aria-hidden="true" />
      <div className="absolute top-14 flex -translate-x-full items-center pr-3 text-caption text-fg" style={{ left: `${value}%` }} aria-hidden="true">
        <span className="rounded-sm border border-line bg-viewer px-1.5 py-0.5">{`◀ ${nameA}`}</span>
      </div>
      <div className="absolute top-14 flex items-center pl-3 text-caption text-fg" style={{ left: `${value}%` }} aria-hidden="true">
        <span className="rounded-sm border border-line bg-viewer px-1.5 py-0.5">{`${nameB} ▶`}</span>
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label="Swipe position"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={`${value.toFixed(0)} % of the width shows ${nameA.toLowerCase()}`}
        data-testid="swipe-handle"
        className="pointer-events-auto absolute top-1/2 flex h-10 w-6 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize items-center justify-center rounded-md border border-line bg-panel text-fg shadow-overlay focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        style={{ left: `${value}%` }}
        onKeyDown={onKey}
        onPointerDown={(e) => {
          drag.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          e.stopPropagation();
        }}
        onPointerMove={(e) => drag.current && fromPointer(e)}
        onPointerUp={(e) => {
          drag.current = false;
          e.currentTarget.releasePointerCapture(e.pointerId);
        }}
      >
        <span aria-hidden="true" className="text-caption">⇔</span>
      </div>
    </div>
  );
}

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Flicker: a rate, play and pause, and Switch to show the other slide. Under the slide tools, clear of them. */
function FlickerControls({ shownB, onShowB, nameB }: { shownB: boolean; onShowB(b: boolean | ((b: boolean) => boolean)): void; nameB: string }) {
  const [rate, setRate] = useState<number>(1);
  const [playing, setPlaying] = useState(false);
  const [still] = useState(reducedMotion);
  useEffect(() => {
    if (!playing || still) return;
    const t = setInterval(() => onShowB((b) => !b), 1000 / (2 * rate));
    // It stops when the window loses focus or is hidden.
    const stop = () => setPlaying(false);
    const hidden = () => document.hidden && stop();
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      clearInterval(t);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [playing, rate, still, onShowB]);
  return (
    <div className="absolute left-1/2 top-14 z-20 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-md border border-line bg-panel px-2 py-1 text-caption text-fg shadow-overlay" role="group" aria-label="Flicker">
      <span className="font-medium" data-testid="flicker-showing">{`Showing ${shownB ? nameB.toLowerCase() : 'this slide'}`}</span>
      <Button size="xs" variant="secondary" className="gap-1" onClick={() => onShowB((b) => !b)}>
        <Repeat className="h-3.5 w-3.5" />
        Switch
      </Button>
      {still ? (
        <span className="text-muted">Reduced motion is on: press Switch to change slides.</span>
      ) : (
        <>
          <Button size="xs" variant="ghost" className="gap-1" aria-pressed={playing} onClick={() => setPlaying((p) => !p)}>
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {playing ? 'Pause' : 'Flicker'}
          </Button>
          <Segmented<string>
            label="Flicker rate"
            items={FLICKER_RATES.map((r) => ({ id: String(r), label: `${r} Hz` }))}
            value={String(rate)}
            onChange={(id) => setRate(Number(id))}
          />
        </>
      )}
    </div>
  );
}
