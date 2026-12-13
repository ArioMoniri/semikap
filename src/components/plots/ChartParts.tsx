/**
 * Pieces shared by the chart kit (HeatGrid, SliceStrip, DotStrip): the frame
 * that scales the drawing, the tooltip, the focus ring and the empty line.
 * Not for use outside the kit.
 */
import type { ReactNode, SVGProps, Ref } from 'react';
import { cn } from '../../lib/ui/cn';
import type { MarkTip } from '../../lib/plots/kit';

/** A box in the drawing's own units. */
export interface MarkBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Text sizes inside a chart: the type scale's caption and body-sm. */
export const TICK = 11;
export const LABEL = 12;

/** Text classes: primary and secondary ink, system colours in forced-colours mode. */
export const INK = 'fill-fg forced-colors:fill-[CanvasText]';
export const INK_MUTED = 'fill-muted forced-colors:fill-[CanvasText]';
/** A mark in the first series colour (the hue of the ramp). */
export const MARK_FILL = 'fill-data-1 forced-colors:fill-[CanvasText]';
export const MARK_STROKE = 'stroke-data-1 forced-colors:stroke-[color:CanvasText]';
/** Hairlines: grid and axis. */
export const GRID = 'stroke-line forced-colors:stroke-[color:CanvasText] forced-colors:[stroke-opacity:0.4]';
export const AXIS = 'stroke-line-strong forced-colors:stroke-[color:CanvasText]';

/**
 * The chart's box: an SVG that shrinks with a narrow panel but never grows
 * past its natural width, with the tooltip laid over it. The SVG is a group
 * named by `summary`; its marks are the focusable children.
 */
export function ChartSurface({
  width,
  height,
  summary,
  tip,
  svgRef,
  svgProps,
  className,
  children,
}: {
  width: number;
  height: number;
  summary: string;
  tip: { box: MarkBox; tip: MarkTip } | null;
  svgRef: Ref<SVGSVGElement>;
  svgProps?: SVGProps<SVGSVGElement>;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn('relative w-full', className)} style={{ maxWidth: width }}>
      <svg
        {...svgProps}
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        className="block h-auto w-full overflow-visible"
        role="group"
        aria-label={summary}
        data-chart=""
      >
        {children}
      </svg>
      {tip && <ChartTip box={tip.box} tip={tip.tip} width={width} height={height} />}
    </div>
  );
}

/** The tooltip for the hovered or focused mark: the value first, then what it belongs to. */
function ChartTip({ box, tip, width, height }: { box: MarkBox; tip: MarkTip; width: number; height: number }) {
  const cx = box.x + box.width / 2;
  const below = box.y < 48;
  const side = cx < width * 0.25 ? 'left' : cx > width * 0.75 ? 'right' : 'middle';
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
      style={{
        left: `${((side === 'left' ? box.x : side === 'right' ? box.x + box.width : cx) / width) * 100}%`,
        top: below ? `calc(${((box.y + box.height) / height) * 100}% + 6px)` : `calc(${(box.y / height) * 100}% - 6px)`,
      }}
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

/** A chart with nothing to draw: one quiet line, still named by the summary. */
export function ChartEmpty({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={summary} data-chart-empty="" className="py-1 text-body text-muted">
      {children}
    </div>
  );
}
