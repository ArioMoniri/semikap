/**
 * Pieces shared by the chart kit (HeatGrid, SliceStrip, DotStrip): the box
 * the drawing sits in, the tooltip, the focus ring, the key under a chart and
 * the empty line. Not for use outside the kit.
 *
 * How a chart takes its width (the same for all three):
 *
 * - The drawing is never scaled. One unit in the SVG is one CSS pixel at
 *   every width, so text is always 11 px (ticks, notes) or 12 px (labels,
 *   cell values).
 * - A chart measures the room its box has (a ResizeObserver) and lays itself
 *   out again at that width. Its `width` prop is the widest it will be drawn;
 *   in a wider panel it stays that wide. Before it has measured (the server,
 *   a unit test) it lays out at `width`.
 * - Below the least width a chart can be read at, the drawing keeps that
 *   width and its box scrolls sideways; the page around it does not.
 */
import { useContext, useId, useRef, useState, type ReactNode, type RefObject, type SVGProps } from 'react';
import { cn } from '../../lib/ui/cn';
import { hatchPath, offScalePath, type MarkTip } from '../../lib/plots/kit';
import { ChartHintContext } from './useMarks';
import { maxOf } from '../../lib/stats/extent';

/** A box in the drawing's own units (CSS px). */
export interface MarkBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Text sizes inside a chart: the type scale's caption and body-sm. */
export const TICK = 11;
export const LABEL = 12;
/** Room kept free at the right edge, so a focus ring on the last mark is not cut. */
export const EDGE = 4;

/** Text classes: primary and secondary ink, system colours in forced-colours mode. */
export const INK = 'fill-fg forced-colors:fill-[CanvasText]';
export const INK_MUTED = 'fill-muted forced-colors:fill-[CanvasText]';
/** A mark in the first series colour (the hue of the ramp). */
export const MARK_FILL = 'fill-data-1 forced-colors:fill-[CanvasText]';
export const MARK_STROKE = 'stroke-data-1 forced-colors:stroke-[color:CanvasText]';
/** A mark that stands for "nothing measured here": the reference grey. */
export const REF_FILL = 'fill-data-ref forced-colors:fill-[CanvasText]';
/** Hairlines: grid and axis. */
export const GRID = 'stroke-line forced-colors:stroke-[color:CanvasText] forced-colors:[stroke-opacity:0.4]';
export const AXIS = 'stroke-line-strong forced-colors:stroke-[color:CanvasText]';

/**
 * The chart's box. The SVG is drawn at `width` by `height` CSS px, inside a
 * strip that scrolls sideways when the box is narrower than that. The SVG is
 * a group named by `summary` and described by `hint`; its marks are the
 * focusable children. The tooltip is laid over the box, outside the SVG.
 */
export function ChartSurface({
  box,
  width,
  height,
  maxWidth,
  summary,
  hint,
  tip,
  svgRef,
  svgProps,
  className,
  children,
}: {
  /** From `useChartWidth`: the element whose width is the room the chart has. */
  box: RefObject<HTMLDivElement>;
  width: number;
  height: number;
  /** The chart's `width` prop: the widest the box gets. */
  maxWidth: number;
  summary: string;
  /** How the keyboard moves in this chart, for the accessibility tree. */
  hint: string;
  tip: { box: MarkBox; tip: MarkTip } | null;
  svgRef: RefObject<SVGSVGElement>;
  svgProps?: SVGProps<SVGSVGElement>;
  className?: string;
  children: ReactNode;
}) {
  const strip = useRef<HTMLDivElement>(null);
  // Only the tooltip follows the scroll position; the drawing does not depend on it.
  const [scrolled, setScrolled] = useState(0);
  const hintId = useId();
  const frameHint = useContext(ChartHintContext);
  return (
    <div ref={box} className={cn('relative w-full', className)} style={{ maxWidth }}>
      {/* Zero wide for the layout around it, full width when laid out: a drawing wider than the box scrolls here and never widens the page. */}
      <div
        ref={strip}
        data-chart-scroll=""
        className="w-0 min-w-full overflow-x-auto overflow-y-hidden"
        onScroll={(e) => setScrolled(e.currentTarget.scrollLeft)}
      >
        <svg
          {...svgProps}
          ref={svgRef}
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block max-w-none"
          role="group"
          aria-label={summary}
          aria-describedby={hintId}
          data-chart=""
        >
          {children}
        </svg>
      </div>
      <span id={hintId} className="sr-only">
        {frameHint ? `${hint} ${frameHint}` : hint}
      </span>
      {tip && <ChartTip box={tip.box} tip={tip.tip} scrolled={scrolled} room={strip.current?.clientWidth ?? width} />}
    </div>
  );
}

/** The tooltip for the hovered or focused mark: the value first, then what it belongs to. */
function ChartTip({ box, tip, scrolled, room }: { box: MarkBox; tip: MarkTip; scrolled: number; room: number }) {
  const left = box.x - scrolled;
  const cx = left + box.width / 2;
  const below = box.y < 48;
  const side = cx < room * 0.25 ? 'left' : cx > room * 0.75 ? 'right' : 'middle';
  const at = side === 'left' ? left : side === 'right' ? left + box.width : cx;
  return (
    <div
      // The mark's own accessible name says the same; this is its visible form.
      aria-hidden="true"
      data-testid="chart-tip"
      className={cn(
        'pointer-events-none absolute z-10 w-max max-w-[240px] rounded-md border border-line bg-panel px-2 py-1 text-left text-body-sm shadow-overlay',
        side === 'middle' && '-translate-x-1/2',
        side === 'right' && '-translate-x-full',
        !below && '-translate-y-full'
      )}
      style={{ left: Math.min(room, Math.max(0, at)), top: below ? box.y + box.height + 6 : box.y - 6 }}
    >
      <span className="block font-semibold tabular-nums text-fg">{tip.value}</span>
      <span className="block text-muted">{tip.label}</span>
      {tip.note && <span className="block text-muted">{tip.note}</span>}
    </div>
  );
}

/**
 * The outline around the mark under the pointer (thin, text colour) or the
 * mark with keyboard focus (2px, focus colour). Left out of the PNG.
 */
export function MarkRing({ box, focus, radius = 2 }: { box: MarkBox; focus: boolean; radius?: number }) {
  const pad = focus ? 2 : 1;
  return (
    <rect
      data-export="skip"
      data-testid={focus ? 'chart-focus-ring' : 'chart-hover-ring'}
      x={box.x - pad}
      y={box.y - pad}
      width={box.width + pad * 2}
      height={box.height + pad * 2}
      rx={radius + pad}
      fill="none"
      strokeWidth={focus ? 2 : 1}
      pointerEvents="none"
      className={focus ? 'stroke-focus forced-colors:stroke-[color:Highlight]' : 'stroke-fg forced-colors:stroke-[color:Highlight]'}
    />
  );
}

/** What a key entry shows before its words. */
export type KeyShape = 'solid' | 'outline' | 'hatch' | 'none' | 'dot' | 'ring' | 'off' | 'median' | 'spread';

/** The little drawing of a key entry, 16 px wide, centred on `cy`. */
function KeySwatch({ shape, x, cy }: { shape: KeyShape; x: number; cy: number }) {
  const box = { x, y: cy - 5, width: 12, height: 10 };
  switch (shape) {
    case 'solid':
      return <rect {...box} className={MARK_FILL} />;
    case 'outline':
      return <rect x={x + 0.5} y={cy - 4.5} width={11} height={9} fill="none" strokeWidth={1} className={MARK_STROKE} />;
    case 'hatch':
      return (
        <>
          <rect {...box} fillOpacity={0.22} className={MARK_FILL} />
          <path d={hatchPath(box.x, box.y, box.width, box.height, 4)} fill="none" strokeWidth={1} className={MARK_STROKE} />
        </>
      );
    case 'none':
      return (
        <>
          <rect x={x + 3} y={cy} width={6} height={5} className={REF_FILL} />
          <circle cx={x + 6} cy={cy - 3} r={2} className={REF_FILL} />
        </>
      );
    case 'dot':
      return <circle cx={x + 6} cy={cy} r={4} className={MARK_FILL} />;
    case 'ring':
      return <circle cx={x + 6} cy={cy} r={3.25} strokeWidth={1.5} className={`fill-panel forced-colors:fill-[Canvas] ${MARK_STROKE}`} />;
    case 'off':
      return <path d={offScalePath(x + 6, cy, 'right')} className={INK} />;
    case 'median':
      return <line x1={x + 6} x2={x + 6} y1={cy - 6} y2={cy + 6} strokeWidth={2} className="stroke-fg forced-colors:stroke-[color:CanvasText]" />;
    case 'spread':
      return (
        <line x1={x} x2={x + 12} y1={cy} y2={cy} strokeWidth={2} strokeLinecap="round" className="stroke-muted forced-colors:stroke-[color:CanvasText]" />
      );
  }
}

/** Width of a key entry's drawing plus the gap before its words. */
export const KEY_SWATCH = 18;
/** Space between two key entries, and the height of a line of the key or of a note. */
export const KEY_GAP = 14;
export const KEY_LINE = 16;

/** One entry of a chart's key, already placed. */
export interface KeyEntry {
  shape: KeyShape;
  label: string;
  x: number;
  line: number;
}

/**
 * The key under a chart (what each shape means, in words) and the notes
 * under it, as part of the drawing: the screen, the image and forced colours
 * all carry them.
 */
export function ChartKey({ entries, notes, y }: { entries: readonly KeyEntry[]; notes: readonly string[]; y: number }) {
  const lines = entries.length ? maxOf(entries.map((e) => e.line)) + 1 : 0;
  return (
    <g aria-hidden="true" fontSize={TICK} className={INK_MUTED} data-chart-key="">
      {entries.map((e) => {
        const cy = y + e.line * KEY_LINE + KEY_LINE / 2;
        return (
          <g key={`${e.shape}:${e.label}`}>
            <KeySwatch shape={e.shape} x={e.x} cy={cy} />
            <text x={e.x + KEY_SWATCH} y={cy} dominantBaseline="central">
              {e.label}
            </text>
          </g>
        );
      })}
      {notes.map((note, i) => (
        <text key={i} data-chart-note="" x={0} y={y + (lines + i) * KEY_LINE + KEY_LINE / 2} dominantBaseline="central">
          {note}
        </text>
      ))}
    </g>
  );
}

/** A chart with nothing to draw: one quiet line, still named by the summary. */
export function ChartEmpty({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={summary} data-chart-empty="" className="py-1 text-body text-muted">
      {children}
    </div>
  );
}
