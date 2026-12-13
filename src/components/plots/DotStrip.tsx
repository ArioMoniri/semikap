/**
 * DotStrip: one row of dots per group on a shared axis, with a tick at the
 * median and a thin bar for the spread.
 *
 * Usage (plain data in; put it inside a ChartFrame for the table view and
 * the downloads):
 *
 *   const rows: DotStripRow[] = [
 *     { id: 'liver', label: 'Liver', median: 1480, spread: [1210, 1830], points: [
 *       { id: 'c01', label: 'Case 01', value: 1422 },
 *       { id: 'c07', label: 'Case 07', value: 2950, outlier: true },   // hollow ring
 *     ] },
 *   ];
 *   const titles = { rowTitle: 'Label', pointTitle: 'Case', valueTitle: 'Volume (mL)', spreadTitle: '10th to 90th percentile' };
 *   <ChartFrame title="Volume by label" caption="…" table={dotStripTable(rows, titles)}>
 *     <DotStrip rows={rows} {...titles} scale="log" summary="Volume of each label across 40 cases; 2 outliers." />
 *   </ChartFrame>
 *
 * - `summary` is the chart's accessible name. `empty` is the line shown when
 *   there are no rows.
 * - The caller works out `median`, `spread` and which points are `outlier`;
 *   the strip only draws them. An outlier is a hollow ring, so it does not
 *   rely on colour, and the legend under the axis names each shape.
 * - `scale="log"` needs positive values; `domain` defaults to the range of
 *   the data with a little room.
 * - Keyboard: the strip is one Tab stop; Left and Right move along a row in
 *   value order, Up and Down change row, Home and End go to the row's ends.
 *   Focus and hover show the same tooltip. With `onSelect`, a click, Enter
 *   or Space on a dot calls it with the point id and the row id.
 */
import {
  axisScale,
  axisTicks,
  fitLabel,
  paddedDomain,
  textWidth,
  tickLabel,
  tipText,
  type AxisScale,
  type DotStripRow,
  type DotStripTitles,
  type MarkTip,
} from '../../lib/plots/kit';
import {
  AXIS,
  ChartEmpty,
  ChartSurface,
  GRID,
  INK,
  INK_MUTED,
  LABEL,
  MARK_FILL,
  MARK_STROKE,
  MarkRing,
  TICK,
  type MarkBox,
} from './ChartParts';
import { useMarks } from './useMarks';

export interface DotStripProps extends DotStripTitles {
  /** The chart's accessible name: what it shows, in one sentence. */
  summary: string;
  rows: DotStripRow[];
  scale?: AxisScale;
  /** The axis range. Default: the range of the data, with a little room. */
  domain?: [number, number];
  /** How a value is written in the tooltip. Default: up to 2 decimals. */
  format?: (value: number) => string;
  /** Called on a click, Enter or Space on a dot. */
  onSelect?: (pointId: string, rowId: string) => void;
  /** Natural width in px; the strip shrinks with a narrower panel. Default 560. */
  width?: number;
  /** The line shown when there are no rows. */
  empty?: string;
  className?: string;
}

const TOP = 6;
const ROW_H = 38;
/** Within a row: the dots' centre line, and the spread bar under them. */
const DOTS_Y = 15;
const SPREAD_Y = 32;
const AXIS_H = 38;
const LEGEND_H = 22;
const R = 4;
/** Dots closer than this do not share a lane: one steps above or below the centre line. */
const CROWD = R * 2 + 1;
const LANES = [0, -8.5, 8.5];

export function DotStrip({
  summary,
  rows,
  pointTitle = 'Point',
  valueTitle,
  spreadTitle = 'Spread',
  outlierTitle = 'Outlier',
  scale = 'linear',
  domain,
  format = tickLabel,
  onSelect,
  width = 560,
  empty = 'Nothing to show yet.',
  className,
}: DotStripProps) {
  const labelW = Math.round(Math.min(150, Math.max(40, ...rows.map((r) => textWidth(r.label, LABEL))) + 16));
  const x0 = labelW;
  const x1 = width - 12;
  const all = rows.flatMap((r) => [...r.points.map((p) => p.value), ...(r.median !== undefined ? [r.median] : []), ...(r.spread ?? [])]);
  const dom = domain ?? paddedDomain(all, scale);
  const sx = axisScale(scale, dom, [x0 + R + 2, x1 - R - 2]);
  const rowTop = (r: number) => TOP + r * ROW_H;

  // Marks in reading order: row by row, by value. Crowded dots step to a lane above or below the centre line.
  const flat = rows.flatMap((row, r) => {
    const placed: { x: number; lane: number }[] = [];
    return row.points
      .slice()
      .sort((a, b) => a.value - b.value)
      .map((point) => {
        const x = sx(point.value);
        // The first lane with room; when all three are taken, the one where the overlap is smallest.
        const room = (l: number) => Math.min(...placed.filter((p) => p.lane === l).map((p) => Math.abs(p.x - x)));
        const lane = LANES.find((l) => room(l) >= CROWD) ?? LANES.slice().sort((a, b) => room(b) - room(a))[0]!;
        placed.push({ x, lane });
        return { row, r, point, x, y: rowTop(r) + DOTS_Y + lane };
      });
  });
  const rowStart = rows.map((_, r) => flat.findIndex((m) => m.r === r));
  const rowCount = rows.map((_, r) => flat.filter((m) => m.r === r).length);

  const marks = useMarks({
    count: flat.length,
    move(from, key) {
      const { r, x } = flat[from]!;
      const [start, end] = [rowStart[r]!, rowStart[r]! + rowCount[r]! - 1];
      if (key === 'ArrowLeft') return from > start ? from - 1 : null;
      if (key === 'ArrowRight') return from < end ? from + 1 : null;
      if (key === 'Home') return start;
      if (key === 'End') return end;
      const step = key === 'ArrowUp' ? -1 : 1;
      for (let next = r + step; next >= 0 && next < rows.length; next += step) {
        if (!rowCount[next]) continue;
        let best = rowStart[next]!;
        for (let i = best; i < rowStart[next]! + rowCount[next]!; i++) {
          if (Math.abs(flat[i]!.x - x) < Math.abs(flat[best]!.x - x)) best = i;
        }
        return best;
      }
      return null;
    },
    onActivate: onSelect ? (i) => onSelect(flat[i]!.point.id, flat[i]!.row.id) : undefined,
  });

  if (rows.length === 0) return <ChartEmpty summary={summary}>{empty}</ChartEmpty>;

  const bottom = TOP + rows.length * ROW_H;
  const height = bottom + AXIS_H + LEGEND_H;
  const ticks = axisTicks(scale, dom, Math.max(3, Math.floor((x1 - x0) / 90)));
  const hasOutlier = flat.some((m) => m.point.outlier);
  const hasMedian = rows.some((r) => r.median !== undefined);
  const hasSpread = rows.some((r) => r.spread);

  const boxOf = (m: (typeof flat)[number]): MarkBox => ({ x: m.x - R, y: m.y - R, width: R * 2, height: R * 2 });
  const tipOf = ({ row, point }: (typeof flat)[number]): MarkTip => ({
    value: format(point.value),
    label: `${row.label} · ${point.label}`,
    note: point.outlier ? outlierTitle : undefined,
  });
  const shown = marks.shown === null ? null : flat[marks.shown];
  const ringed = marks.ringed === null ? null : flat[marks.ringed];
  const hovered = shown && shown !== ringed ? shown : null;

  // The legend names each shape, so no meaning rests on colour.
  const legend: { key: 'dot' | 'ring' | 'median' | 'spread'; label: string }[] = [
    { key: 'dot', label: pointTitle },
    ...(hasOutlier ? [{ key: 'ring' as const, label: outlierTitle }] : []),
    ...(hasMedian ? [{ key: 'median' as const, label: 'Median' }] : []),
    ...(hasSpread ? [{ key: 'spread' as const, label: spreadTitle }] : []),
  ];
  let legendX = 0;
  const legendY = bottom + AXIS_H + 8;

  return (
    <ChartSurface
      width={width}
      height={height}
      summary={summary}
      tip={shown ? { box: boxOf(shown), tip: tipOf(shown) } : null}
      svgRef={marks.rootProps.ref}
      svgProps={{
        onFocus: marks.rootProps.onFocus,
        onBlur: marks.rootProps.onBlur,
        onKeyDown: marks.rootProps.onKeyDown,
        onPointerLeave: () => marks.hover(null),
      }}
      className={className}
    >
      <g aria-hidden="true">
        {ticks.map((t) => (
          <line key={t} x1={sx(t)} x2={sx(t)} y1={TOP} y2={bottom} className={GRID} strokeWidth={1} />
        ))}
        <line x1={x0} x2={x1} y1={bottom} y2={bottom} className={AXIS} strokeWidth={1} />
        <g fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {ticks.map((t) => (
            <text key={t} x={sx(t)} y={bottom + 14} textAnchor="middle">
              {tickLabel(t)}
            </text>
          ))}
        </g>
        <text x={(x0 + x1) / 2} y={bottom + 30} textAnchor="middle" fontSize={LABEL} className={INK_MUTED}>
          {scale === 'log' ? `${valueTitle}, log scale` : valueTitle}
        </text>
        {rows.map((row, r) => (
          <g key={row.id}>
            <text x={0} y={rowTop(r) + DOTS_Y} dominantBaseline="central" fontSize={LABEL} className={INK}>
              {fitLabel(row.label, labelW - 12, LABEL)}
            </text>
            {row.spread && (
              <line
                x1={sx(row.spread[0])}
                x2={sx(row.spread[1])}
                y1={rowTop(r) + SPREAD_Y}
                y2={rowTop(r) + SPREAD_Y}
                strokeWidth={2}
                strokeLinecap="round"
                className="stroke-muted forced-colors:stroke-[color:CanvasText]"
              />
            )}
          </g>
        ))}
      </g>
      {flat.map((m, i) => (
        <g
          key={`${m.row.id}:${m.point.id}`}
          {...marks.markProps(i)}
          role={onSelect ? 'button' : 'img'}
          aria-label={tipText(tipOf(m))}
          data-kind={m.point.outlier ? 'ring' : 'dot'}
          className={onSelect ? 'cursor-pointer outline-none' : 'outline-none'}
          onPointerEnter={() => marks.hover(i)}
          onClick={() => {
            marks.select(i);
            onSelect?.(m.point.id, m.row.id);
          }}
        >
          {/* A pointer target larger than the dot. */}
          <circle data-export="skip" cx={m.x} cy={m.y} r={9} fill="transparent" />
          {m.point.outlier ? (
            <circle cx={m.x} cy={m.y} r={R - 0.75} strokeWidth={1.5} className={`fill-panel forced-colors:fill-[Canvas] ${MARK_STROKE}`} />
          ) : (
            <circle cx={m.x} cy={m.y} r={R} strokeWidth={1} className={`${MARK_FILL} stroke-panel forced-colors:stroke-[color:Canvas]`} />
          )}
        </g>
      ))}
      <g aria-hidden="true" pointerEvents="none">
        {rows.map(
          (row, r) =>
            row.median !== undefined && (
              <line
                key={row.id}
                data-testid="dot-median"
                x1={sx(row.median)}
                x2={sx(row.median)}
                y1={rowTop(r) + 2}
                y2={rowTop(r) + SPREAD_Y + 3}
                strokeWidth={2}
                className="stroke-fg forced-colors:stroke-[color:CanvasText]"
              />
            )
        )}
      </g>
      <g aria-hidden="true" fontSize={TICK} className={INK_MUTED}>
        {legend.map((item) => {
          const x = legendX;
          legendX += 22 + textWidth(item.label, TICK) + 14;
          return (
            <g key={item.key}>
              {item.key === 'dot' && <circle cx={x + 8} cy={legendY} r={R} className={MARK_FILL} />}
              {item.key === 'ring' && (
                <circle cx={x + 8} cy={legendY} r={R - 0.75} strokeWidth={1.5} className={`fill-panel forced-colors:fill-[Canvas] ${MARK_STROKE}`} />
              )}
              {item.key === 'median' && (
                <line x1={x + 8} x2={x + 8} y1={legendY - 6} y2={legendY + 6} strokeWidth={2} className="stroke-fg forced-colors:stroke-[color:CanvasText]" />
              )}
              {item.key === 'spread' && (
                <line
                  x1={x}
                  x2={x + 16}
                  y1={legendY}
                  y2={legendY}
                  strokeWidth={2}
                  strokeLinecap="round"
                  className="stroke-muted forced-colors:stroke-[color:CanvasText]"
                />
              )}
              <text x={x + 22} y={legendY} dominantBaseline="central">
                {item.label}
              </text>
            </g>
          );
        })}
      </g>
      {hovered && <MarkRing box={boxOf(hovered)} focus={false} radius={R} />}
      {ringed && <MarkRing box={boxOf(ringed)} focus radius={R} />}
    </ChartSurface>
  );
}
