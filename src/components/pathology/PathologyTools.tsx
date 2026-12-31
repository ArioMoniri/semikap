import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  Hand,
  Ruler,
  Maximize2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Brush,
  Eraser,
  Undo2,
  Trash2,
  RotateCcwSquare,
  RotateCwSquare,
  FlipHorizontal2,
  Search,
  Scan,
} from 'lucide-react';
import { Button } from '../ui/Button';
import { cn } from '../../lib/ui/cn';
import type { DragMode, OsdViewer } from '../../lib/pathology/osd-viewer';
import {
  ORIENTATION_KEYS,
  UPRIGHT,
  orientationText,
  type Orientation,
} from '../../lib/pathology/view-transform';
import { LENS_KEY } from '../../lib/pathology/lens';
import { BRUSH_NAME_MAX, BRUSH_PALETTE, cleanBrushName } from '../../lib/pathology/layers';

interface Props {
  viewer(): OsdViewer | null;
  dragMode: DragMode;
  onDragMode(mode: DragMode): void;
  brushLabel: number;
  onBrushLabel(label: number): void;
  /** Each brush label's name as typed, label 1 first (#287 PV2). */
  brushNames?: readonly string[];
  onBrushName?(label: number, name: string): void;
  brushRadius: number;
  onBrushRadius(r: number): void;
  /** How the slide is shown now (turned, mirrored). */
  orientation?: Orientation;
  /** The magnifier lens (#368): on or off, and its switch (Z on the slide too). */
  lens?: { on: boolean; toggle(): void };
  /** A mark tool has the mouse (#287 PV3): no drag tool shows as active. */
  noneActive?: boolean;
}

interface Tool {
  id: string;
  label: string;
  icon: ReactNode;
  title?: string;
  /** A drag mode: the button shows whether it is the active tool. */
  mode?: DragMode;
  /** A toggle that is not a drag mode, such as Mirror. */
  pressed?: boolean;
  /** aria-keyshortcuts, for the keys the slide takes when focused. */
  keys?: string;
  onClick?(): void;
}

const ICON = 'h-3.5 w-3.5 stroke-[1.5]';

/**
 * The slide's tools as a small floating bar over the viewer (UX spec §7.3):
 * pan, measure, brush and eraser; zoom, fit and slide pixels; turn left, turn right
 * and mirror (with [, ] and M on the focused slide); then reset, last. Settings for
 * the active tool (the brush label and radius, the ruler hint) open in a
 * popover under the bar. One Tab stop (WAI-ARIA toolbar): Left and Right move
 * between tools, Home and End jump, Enter or Space uses the tool. RGB slides
 * have no window/level; slides with more than 8 bits per sample get a display
 * window under Open.
 */
export function PathologyTools({
  viewer,
  dragMode,
  onDragMode,
  brushLabel,
  onBrushLabel,
  brushNames = [],
  onBrushName,
  brushRadius,
  onBrushRadius,
  orientation = UPRIGHT,
  lens,
  noneActive = false,
}: Props) {
  const bar = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState(0);
  // Z on the focused slide switches the lens (#368), as [, ] and M turn and mirror it.
  const lensToggle = useRef(lens?.toggle);
  lensToggle.current = lens?.toggle;
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key.toLowerCase() !== LENS_KEY || e.ctrlKey || e.metaKey || e.altKey || t?.getAttribute('aria-label') !== 'Slide') return;
      lensToggle.current?.();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const groups: Tool[][] = [
    [
      { id: 'pan', label: 'Pan', icon: <Hand className={ICON} />, mode: 'pan' },
      { id: 'measure', label: 'Measure', icon: <Ruler className={ICON} />, mode: 'distance' },
      { id: 'brush', label: 'Brush', icon: <Brush className={ICON} />, mode: 'brush' },
      { id: 'eraser', label: 'Eraser', icon: <Eraser className={ICON} />, mode: 'eraser' },
    ],
    [
      { id: 'zoom-in', label: 'Zoom in', icon: <ZoomIn className={ICON} />, onClick: () => viewer()?.zoomBy(1.25) },
      { id: 'zoom-out', label: 'Zoom out', icon: <ZoomOut className={ICON} />, onClick: () => viewer()?.zoomBy(0.8) },
      { id: 'fit', label: 'Fit', icon: <Maximize2 className={ICON} />, onClick: () => viewer()?.fit() },
      {
        id: 'one-to-one',
        // "1:1" said nothing about what is one to one (#287 PV4).
        label: 'Slide pixels',
        title: 'Slide pixels: one slide pixel per screen pixel',
        icon: <Scan className={ICON} />,
        onClick: () => viewer()?.oneToOne(),
      },
      ...(lens
        ? [{ id: 'lens', label: 'Magnifier lens', title: `Magnifier lens (${LENS_KEY.toUpperCase()})`, keys: LENS_KEY.toUpperCase(), pressed: lens.on, icon: <Search className={ICON} />, onClick: lens.toggle }]
        : []),
    ],
    [
      {
        id: 'turn-left',
        label: 'Turn left',
        title: `Turn the slide 90° anticlockwise (${ORIENTATION_KEYS.turnLeft})`,
        keys: ORIENTATION_KEYS.turnLeft,
        icon: <RotateCcwSquare className={ICON} />,
        onClick: () => viewer()?.turn(-1),
      },
      {
        id: 'turn-right',
        label: 'Turn right',
        title: `Turn the slide 90° clockwise (${ORIENTATION_KEYS.turnRight})`,
        keys: ORIENTATION_KEYS.turnRight,
        icon: <RotateCwSquare className={ICON} />,
        onClick: () => viewer()?.turn(1),
      },
      {
        id: 'mirror',
        label: 'Mirror',
        title: 'Mirror the slide left to right (M)',
        keys: 'M',
        pressed: orientation.mirrored,
        icon: <FlipHorizontal2 className={ICON} />,
        onClick: () => viewer()?.mirror(),
      },
    ],
    // Reset last: back to the start, upright and fitted.
    [
      {
        id: 'reset',
        label: 'Reset',
        title: 'Fit the slide, turn it upright and clear the measurement. Overlays stay.',
        icon: <RotateCcw className={ICON} />,
        onClick: () => viewer()?.reset(),
      },
    ],
  ];
  const turned = orientation.rotation !== 0 || orientation.mirrored;
  const tools = groups.flat();

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const n = tools.length;
    let next: number;
    if (e.key === 'ArrowRight') next = (focus + 1) % n;
    else if (e.key === 'ArrowLeft') next = (focus - 1 + n) % n;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = n - 1;
    else return;
    e.preventDefault();
    setFocus(next);
    bar.current?.querySelectorAll<HTMLButtonElement>('[data-tool]')[next]?.focus();
  };

  const painting = dragMode === 'brush' || dragMode === 'eraser';
  let index = 0;

  return (
    <div className="pointer-events-none absolute left-1/2 top-2 z-30 flex -translate-x-1/2 flex-col items-center gap-1">
      <div
        ref={bar}
        role="toolbar"
        aria-label="Slide tools"
        aria-orientation="horizontal"
        onKeyDown={onKeyDown}
        data-pathology-toolbar=""
        className="pointer-events-auto flex items-center gap-0.5 rounded-md border border-line bg-panel p-0.5 shadow-overlay"
      >
        {groups.map((group, g) => (
          <div key={g} className="flex items-center gap-0.5">
            {g > 0 && <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-line" />}
            {group.map((t) => {
              const i = index++;
              const active = t.mode !== undefined ? !noneActive && dragMode === t.mode : t.pressed === true;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-tool={t.id}
                  aria-label={t.label}
                  title={t.title ?? t.label}
                  aria-pressed={t.mode !== undefined || t.pressed !== undefined ? active : undefined}
                  aria-keyshortcuts={t.keys}
                  tabIndex={i === focus ? 0 : -1}
                  onFocus={() => setFocus(i)}
                  onClick={() => (t.mode !== undefined ? onDragMode(t.mode) : t.onClick?.())}
                  className={cn(
                    'grid h-7 min-w-7 place-items-center rounded-sm px-1 transition-colors motion-reduce:transition-none',
                    active
                      ? 'bg-accent-soft text-accent forced-colors:outline forced-colors:outline-1 forced-colors:[outline-color:Highlight]'
                      : 'text-muted hover:bg-hover hover:text-fg'
                  )}
                >
                  {t.icon}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {turned ? (
        <p
          role="status"
          aria-label="Slide orientation"
          className="pointer-events-auto rounded-sm border border-line bg-panel px-2 py-1 text-caption text-muted shadow-overlay"
        >
          {orientationText(orientation)}
        </p>
      ) : null}
      {dragMode === 'distance' ? (
        <p className="pointer-events-auto rounded-sm border border-line bg-panel px-2 py-1 text-caption text-muted shadow-overlay">
          Drag across the slide to measure. The line stays until the next measurement or Reset.
        </p>
      ) : null}
      {painting ? (
        <div
          role="group"
          aria-label={dragMode === 'brush' ? 'Brush settings' : 'Eraser settings'}
          className="pointer-events-auto w-72 space-y-2 rounded-md border border-line bg-panel p-2 shadow-overlay"
        >
          <div>
            <div className="mb-1 text-caption text-muted">Label</div>
            {/* Labels go by name; the colour is a second cue only (#287 PV2). */}
            <div className="grid grid-cols-3 gap-1">
              {BRUSH_PALETTE.map((c) => {
                const name = cleanBrushName(brushNames[c.label - 1] ?? '', c.label);
                const on = brushLabel === c.label;
                return (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => onBrushLabel(c.label)}
                    aria-pressed={on}
                    data-brush-label={c.label}
                    className={cn(
                      'flex h-6 min-w-0 items-center gap-1 rounded-sm border px-1 text-left text-caption transition-colors motion-reduce:transition-none',
                      on ? 'border-accent bg-accent-soft text-fg' : 'border-line text-muted hover:bg-hover hover:text-fg'
                    )}
                  >
                    <span aria-hidden="true" className="h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: c.hex }} />
                    <span className="truncate">{name}</span>
                  </button>
                );
              })}
            </div>
            {dragMode === 'brush' && onBrushName ? (
              <label className="mt-1 flex items-center gap-2 text-caption text-muted">
                <span className="shrink-0">Name of this label</span>
                <input
                  type="text"
                  value={brushNames[brushLabel - 1] ?? ''}
                  maxLength={BRUSH_NAME_MAX}
                  placeholder={`Label ${brushLabel}`}
                  onChange={(e) => onBrushName(brushLabel, e.target.value)}
                  className="h-6 min-w-0 flex-1 rounded-sm border border-line-control bg-raised px-1.5 text-caption text-fg"
                />
              </label>
            ) : null}
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between text-caption text-muted">
              <span>Radius</span>
              <span className="tabular-nums text-fg">{brushRadius} px</span>
            </div>
            <input
              type="range"
              min={1}
              max={256}
              value={brushRadius}
              onChange={(e) => onBrushRadius(Number(e.target.value))}
              className="w-full"
              aria-label="Brush radius"
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-caption" onClick={() => viewer()?.undoBrush()}>
              <Undo2 className={ICON} />
              Undo stroke
            </Button>
            <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-caption" onClick={() => viewer()?.clearBrush()}>
              <Trash2 className={ICON} />
              Clear all
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
