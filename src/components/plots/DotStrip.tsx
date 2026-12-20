/**
 * DotStrip: one row of dots per group on a shared axis, with a tick at the
 * median and a thin bar for the spread.
 *
 * Usage (plain data in; put it inside a ChartFrame for the table view and
 * the downloads):
 *
 *   const values = cases.map((c) => c.volume);
 *   const rows: DotStripRow[] = [
 *     { id: 'liver', label: 'Liver',
 *       median: quantile(values, 0.5), spread: [quantile(values, 0.1), quantile(values, 0.9)],
 *       points: [
 *         { id: 'c01', label: 'Case 01', value: 1422 },
 *         { id: 'c07', label: 'Case 07', value: 2950, outlier: true },   // hollow ring
 *       ] },
 *   ];
 *   const titles = { rowTitle: 'Label', pointTitle: 'Case', valueTitle: 'Volume (mL)',
 *     spreadTitle: '10th to 90th percentile', outlierTitle: 'Outlier (1.5 × IQR)' };
 *   <ChartFrame title="Volume by label" caption="…" table={dotStripTable(rows, titles)}>
 *     <DotStrip rows={rows} {...titles} scale="log" summary="Volume of each label across 40 cases; 2 outliers." />
 *   </ChartFrame>
 *
 * Width. `width` is the widest the strip is drawn (default 560 px). The
 * strip measures the room it has and lays itself out at that width; it is
 * never scaled, so text is 11 or 12 px at every width. Under 240 px it keeps
 * that width and scrolls sideways in its own box.
 *
 * - `summary` is the chart's accessible name. `empty` is the line shown when
 *   there are no rows.
 * - The caller works out `median`, `spread` and which points are `outlier`;
 *   the strip only draws them. Use `quantile` from the kit for the first two,
 *   and say the outlier rule in `outlierTitle` or in the caption. An outlier
 *   is a hollow ring, so it does not rely on colour, and the key under the
 *   axis names each shape.
 * - Row ids must be unique, and point ids unique within a row.
 * - The end of each row says how many points it has ("21 cases"). Dots with
 *   close values step onto lanes above and below the centre line. When there
 *   are more than the lanes hold, dots land on each other: a note under the
 *   key says how many, and a dot's tooltip says how many more share its
 *   place. Every point stays reachable with the keyboard and is in the table.
 * - `scale="log"` needs positive values; `domain` defaults to the range of
 *   the data with a little room. A value outside the axis (zero or less on a
 *   log axis, or outside a `domain` you set) is drawn as a triangle at that
 *   end, with "Off scale" in the key and the tooltip. A value that is not a
 *   finite number is left out and counted in a note. A spread that runs past
 *   an axis end is cut there and ends in the same triangle, so a cut bar is
 *   not read as the whole spread; a median outside the axis is not drawn.
 * - Dots of one value are drawn in the order given, outliers last, so a
 *   ring is never under a dot of the same value.
 * - Keyboard: the strip is one Tab stop; Left and Right move along a row in
 *   value order, Up and Down change row, Home and End go to the row's ends.
 *   Focus and hover show the same tooltip; the pointer picks the dot whose
 *   centre is nearest. With `onSelect`, a click, Enter or Space on a dot
 *   calls it with the point id and the row id; so does a click that a screen
 *   reader sends to the dot itself.
 */
import { useMemo, type MouseEvent } from 'react';
import {
  axisScale,
  axisTicks,
  fitLabel,
  flowItems,
  offRange,
  offScalePath,
  paddedDomain,
  placeDots,
  spacedTicks,
  tickLabel,
  tipText,
  wrapText,
  type AxisScale,
  type DotStripPoint,
  type DotStripRow,
  type DotStripTitles,
  type MarkTip,
  type Measure,
} from '../../lib/plots/kit';
import {
  AXIS,
  ChartEmpty,
  ChartKey,
  ChartSurface,
  GRID,
  INK,
  INK_MUTED,
  KEY_GAP,
  KEY_LINE,
  KEY_SWATCH,
  LABEL,
  MARK_FILL,
  MARK_STROKE,
  MarkRing,
  TICK,
  type KeyEntry,
  type KeyShape,
  type MarkBox,
} from './ChartParts';
import { markProps, useChartWidth, useMarks, useMeasure } from './useMarks';
import { maxOf } from '../../lib/stats/extent';

export interface DotStripProps extends DotStripTitles {
  /** The chart's accessible name: what it shows, in one sentence. */
  summary: string;
  /** Row ids must be unique, and point ids unique within a row. */
  rows: DotStripRow[];
  scale?: AxisScale;
  /** The axis range. Default: the range of the data, with a little room. */
  domain?: [number, number];
  /** How a value is written in the tooltip. Default: up to 2 decimals. */
  format?: (value: number) => string;
  /** Called on a click, Enter or Space on a dot. */
  onSelect?: (pointId: string, rowId: string) => void;
  /** The widest the strip is drawn, in px; it lays out at the room it has, up to this. Default 560. */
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
const AXIS_H = 40;
const R = 4;
/** Dots closer than this do not share a lane: one steps above or below the centre line. */
const CROWD = R * 2 + 1;
/** How far from a dot's centre the pointer still means that dot. */
const REACH = 10;
const MIN_WIDTH = 240;
/** Half the size of the triangle on a spread bar that is cut at an axis end. */
const CUT = 3;

interface DotMark {
  key: string;
  r: number;
  point: DotStripPoint;
  x: number;
  y: number;
  box: MarkBox;
  tip: MarkTip;
  /** The value is off the axis: below (-1) or above (1). */
  off: -1 | 0 | 1;
}

type LayoutInput = Required<
  Pick<DotStripProps, 'rows' | 'scale' | 'format' | 'pointTitle' | 'valueTitle' | 'spreadTitle' | 'medianTitle' | 'outlierTitle' | 'offScaleTitle'>
> &
  Pick<DotStripProps, 'domain' | 'pointPlural'>;

/** Everything the strip draws, placed for a room of `room` px. */
function layOut(p: LayoutInput, room: number, measure: Measure) {
  const { rows, scale, format } = p;
  const one = p.pointTitle.toLowerCase();
  const many = p.pointPlural ?? `${one}s`;
  // How many points a row has, at its end. Words too long for that narrow column are left to the key; the number stays.
  const worded = rows.map((row) => `${row.points.length} ${row.points.length === 1 ? one : many}`);
  const wordsFit = Math.max(0, maxOf(worded.map((c) => measure(c, TICK)))) <= Math.max(72, Math.min(110, room * 0.25));
  const counted = wordsFit ? worded : rows.map((row) => String(row.points.length));

  const labelWant = Math.max(40, maxOf(rows.map((r) => measure(r.label, LABEL)))) + 16;
  const labelW = Math.round(Math.min(150, labelWant, Math.max(64, room * 0.3)));
  const countW = Math.ceil(Math.max(0, maxOf(counted.map((c) => measure(c, TICK))))) + 10;
  const x0 = labelW;
  const x1 = Math.max(x0 + 60, room - countW);
  const width = x1 + countW;
  const [lowX, highX] = [x0 + R + 2, x1 - R - 2];

  const finite = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);
  const all = rows.flatMap((r) => [...r.points.map((pt) => pt.value), r.median, ...(r.spread ?? [])]).filter(finite);
  const dom = p.domain ?? paddedDomain(all, scale);
  const sx = axisScale(scale, dom, [lowX, highX]);
  /** Where a value is on the axis; a value with no place on it sits at the end it lies beyond. */
  const place = (v: number) => {
    const off = scale === 'log' && v <= 0 ? -1 : offRange(v, dom);
    return { off, x: off < 0 ? lowX : off > 0 ? highX : sx(v) };
  };
  const rowTop = (r: number) => TOP + r * ROW_H;

  // Marks in reading order: row by row, by value. Crowded dots step to a lane above or below the centre line.
  let notNumbers = 0;
  let covered = 0;
  const marks: DotMark[] = [];
  const rowStart: number[] = [];
  const rowCount: number[] = [];
  rows.forEach((row, r) => {
    // By value; among equal values the outliers come last, so a ring is drawn over the dots it shares a place with.
    const points = row.points
      .filter((pt) => Number.isFinite(pt.value))
      .sort((a, b) => a.value - b.value || Number(!!a.outlier) - Number(!!b.outlier));
    notNumbers += row.points.length - points.length;
    const placed = points.map((pt) => place(pt.value));
    const lanes = placeDots(placed.map((pl) => pl.x), CROWD);
    // Dots that land on the very same spot: each says how many more are there.
    const spot = (n: number) => `${Math.round(placed[n]!.x * 2)}:${lanes[n]!.lane}`;
    const sharing = new Map<string, number>();
    points.forEach((_, n) => sharing.set(spot(n), (sharing.get(spot(n)) ?? 0) + 1));
    rowStart.push(marks.length);
    rowCount.push(points.length);
    points.forEach((point, n) => {
      const { off, x } = placed[n]!;
      const y = rowTop(r) + DOTS_Y + lanes[n]!.lane;
      if (lanes[n]!.covered) covered++;
      const more = sharing.get(spot(n))! - 1;
      const notes = [
        point.outlier ? p.outlierTitle : '',
        off ? p.offScaleTitle.toLowerCase() : '',
        more ? `${more} more at this place` : '',
      ].filter(Boolean);
      marks.push({
        key: `${row.id}:${point.id}`,
        r,
        point,
        x,
        y,
        box: { x: x - R, y: y - R, width: R * 2, height: R * 2 },
        tip: { value: format(point.value), label: `${row.label} · ${point.label}`, note: notes.join(', ') || undefined },
        off,
      });
    });
  });

  const bottom = TOP + rows.length * ROW_H;
  const tickAt = axisTicks(scale, dom, Math.max(2, Math.floor((x1 - x0) / 90)));
  const tickLabels = spacedTicks(
    tickAt.map((t) => ({ x: sx(t), text: tickLabel(t) })),
    (t) => t.x,
    (t) => measure(t.text, TICK)
  );
  const axisTitle = fitLabel(scale === 'log' ? `${p.valueTitle}, log scale` : p.valueTitle, width, LABEL, measure);

  const rowLabels = rows.map((row, r) => {
    // The part of the spread that is on the axis, and which of its ends were cut there.
    const [from, to] = row.spread && finite(row.spread[0]) && finite(row.spread[1]) ? [place(row.spread[0]), place(row.spread[1])] : [null, null];
    const spread = from && to && to.off >= 0 && from.off <= 0 ? { x1: from.x, x2: to.x, cutLow: from.off < 0, cutHigh: to.off > 0 } : null;
    return {
      y: rowTop(r),
      text: fitLabel(row.label, labelW - 12, LABEL, measure),
      count: counted[r]!,
      spread,
      median: finite(row.median) && place(row.median).off === 0 ? sx(row.median) : null,
    };
  });

  // The key names each shape that is drawn, so no meaning rests on colour.
  const shapes: { shape: KeyShape; label: string }[] = [
    { shape: 'dot', label: p.pointTitle },
    ...(marks.some((m) => m.point.outlier) ? [{ shape: 'ring' as const, label: p.outlierTitle }] : []),
    ...(marks.some((m) => m.off) || rowLabels.some((r) => r.spread?.cutLow || r.spread?.cutHigh)
      ? [{ shape: 'off' as const, label: p.offScaleTitle }]
      : []),
    ...(rowLabels.some((r) => r.median !== null) ? [{ shape: 'median' as const, label: p.medianTitle ?? 'Median' }] : []),
    ...(rowLabels.some((r) => r.spread) ? [{ shape: 'spread' as const, label: p.spreadTitle }] : []),
  ];
  const titled = shapes.map((t) => ({ ...t, label: fitLabel(t.label, width - KEY_SWATCH, TICK, measure) }));
  const places = flowItems(
    titled.map((t) => KEY_SWATCH + measure(t.label, TICK)),
    width,
    KEY_GAP
  );
  const key: KeyEntry[] = titled.map((t, i) => ({ ...t, ...places[i]! }));
  const keyLines = maxOf(key.map((k) => k.line)) + 1;

  const said: string[] = [];
  if (covered) {
    said.push(`${covered} ${covered === 1 ? `${one} is` : `${many} are`} drawn on top of another. The table lists every one.`);
  }
  if (notNumbers) said.push(`${notNumbers} ${notNumbers === 1 ? 'value' : 'values'} cannot be drawn (not a number or infinite).`);
  const notes = said.flatMap((s) => wrapText(s, width, TICK, measure));
  const keyY = bottom + AXIS_H;

  return {
    width,
    height: keyY + (keyLines + notes.length) * KEY_LINE + 2,
    x0,
    x1,
    bottom,
    marks,
    rowStart,
    rowCount,
    grid: tickAt.map((t) => sx(t)),
    tickLabels,
    axisTitle,
    rowLabels,
    key,
    keyY,
    notes,
  };
}

export function DotStrip({
  summary,
  rows,
  pointTitle = 'Point',
  pointPlural,
  valueTitle,
  spreadTitle = 'Spread',
  medianTitle = 'Median',
  outlierTitle = 'Outlier',
  offScaleTitle = 'Off scale',
  scale = 'linear',
  domain,
  format = tickLabel,
  onSelect,
  width: maxWidth = 560,
  empty = 'Nothing to show yet.',
  className,
}: DotStripProps) {
  const { box, width: room, ready } = useChartWidth(maxWidth, MIN_WIDTH);
  const measure = useMeasure();
  const L = useMemo(
    () => layOut({ rows, scale, domain, format, pointTitle, pointPlural, valueTitle, spreadTitle, medianTitle, outlierTitle, offScaleTitle }, room, measure),
    [rows, scale, domain, format, pointTitle, pointPlural, valueTitle, spreadTitle, medianTitle, outlierTitle, offScaleTitle, room, measure]
  );
  const { marks: flat, rowStart, rowCount } = L;

  const marks = useMarks({
    count: flat.length,
    layout: L,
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
    onActivate: onSelect ? (i) => onSelect(flat[i]!.point.id, rows[flat[i]!.r]!.id) : undefined,
  });

  const canSelect = !!onSelect;
  // The drawing depends on the layout alone: moving the pointer or the keyboard does not draw the dots again.
  const drawing = useMemo(() => {
    // Until the box has been measured there is nothing to draw: see `useChartWidth`.
    if (!ready) return null;
    const { x0, x1, bottom } = L;
    return (
      <>
        <g aria-hidden="true">
          {L.grid.map((x) => (
            <line key={x} x1={x} x2={x} y1={TOP} y2={bottom} className={GRID} strokeWidth={1} />
          ))}
          <line x1={x0} x2={x1} y1={bottom} y2={bottom} className={AXIS} strokeWidth={1} />
          <g fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {L.tickLabels.map((t) => (
              <text key={t.text} x={t.x} y={bottom + 14} textAnchor="middle">
                {t.text}
              </text>
            ))}
          </g>
          <text x={(x0 + x1) / 2} y={bottom + 30} textAnchor="middle" fontSize={LABEL} className={INK_MUTED}>
            {L.axisTitle}
          </text>
          {L.rowLabels.map((label, r) => (
            <g key={rows[r]!.id}>
              <text x={0} y={label.y + DOTS_Y} dominantBaseline="central" fontSize={LABEL} className={INK}>
                {label.text}
              </text>
              <text
                data-testid="dot-count"
                x={L.width}
                y={label.y + DOTS_Y}
                textAnchor="end"
                dominantBaseline="central"
                fontSize={TICK}
                className={INK_MUTED}
                style={{ fontVariantNumeric: 'tabular-nums' }}
              >
                {label.count}
              </text>
              {label.spread && (
                <line
                  x1={label.spread.x1}
                  x2={label.spread.x2}
                  y1={label.y + SPREAD_Y}
                  y2={label.y + SPREAD_Y}
                  strokeWidth={2}
                  strokeLinecap="round"
                  className="stroke-muted forced-colors:stroke-[color:CanvasText]"
                />
              )}
              {/* A spread that goes on past the axis ends in the off-scale triangle, pointing the way it goes on. */}
              {label.spread?.cutLow && (
                <path data-testid="dot-spread-off" data-side="low" d={offScalePath(label.spread.x1 - 1, label.y + SPREAD_Y, 'left', CUT)} className={INK} />
              )}
              {label.spread?.cutHigh && (
                <path data-testid="dot-spread-off" data-side="high" d={offScalePath(label.spread.x2 + 1, label.y + SPREAD_Y, 'right', CUT)} className={INK} />
              )}
            </g>
          ))}
        </g>
        {L.marks.map((m, i) => {
          const common = {
            ...markProps(i),
            role: canSelect ? 'button' : 'img',
            'aria-label': tipText(m.tip),
          };
          if (m.off) {
            return <path key={m.key} {...common} data-kind="off" d={offScalePath(m.x, m.y, m.off < 0 ? 'left' : 'right')} className={`outline-none ${INK}`} />;
          }
          return m.point.outlier ? (
            <circle
              key={m.key}
              {...common}
              data-kind="ring"
              cx={m.x}
              cy={m.y}
              r={R - 0.75}
              strokeWidth={1.5}
              className={`outline-none fill-panel forced-colors:fill-[Canvas] ${MARK_STROKE}`}
            />
          ) : (
            <circle
              key={m.key}
              {...common}
              data-kind="dot"
              cx={m.x}
              cy={m.y}
              r={R}
              strokeWidth={1}
              className={`outline-none ${MARK_FILL} stroke-panel forced-colors:stroke-[color:Canvas]`}
            />
          );
        })}
        <g aria-hidden="true" pointerEvents="none">
          {L.rowLabels.map(
            (label, r) =>
              label.median !== null && (
                <line
                  key={rows[r]!.id}
                  data-testid="dot-median"
                  x1={label.median}
                  x2={label.median}
                  y1={label.y + 2}
                  y2={label.y + SPREAD_Y + 3}
                  strokeWidth={2}
                  className="stroke-fg forced-colors:stroke-[color:CanvasText]"
                />
              )
          )}
        </g>
        <ChartKey entries={L.key} notes={L.notes} y={L.keyY} />
      </>
    );
  }, [L, rows, canSelect, ready]);

  if (rows.length === 0) return <ChartEmpty summary={summary}>{empty}</ChartEmpty>;

  const shown = marks.shown === null ? null : flat[marks.shown];
  const ringed = marks.ringed === null ? null : flat[marks.ringed];
  const hovered = shown && shown !== ringed ? shown : null;

  /**
   * The dot of row `r` whose centre is nearest the pointer, within reach.
   * Dots are in value order, so in x order: a search finds the neighbourhood
   * and only the dots within reach on either side are compared.
   */
  const nearest = (e: MouseEvent<SVGRectElement>, r: number): number | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = L.x0 + (e.clientX - rect.left);
    const py = L.rowLabels[r]!.y + (e.clientY - rect.top);
    let [lo, hi] = [rowStart[r]!, rowStart[r]! + rowCount[r]!];
    const end = hi;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (flat[mid]!.x < px - REACH) lo = mid + 1;
      else hi = mid;
    }
    let best: number | null = null;
    let bestD = REACH * REACH;
    for (let i = lo; i < end && flat[i]!.x <= px + REACH; i++) {
      const d = (flat[i]!.x - px) ** 2 + (flat[i]!.y - py) ** 2;
      // On a tie the later dot wins: it is the one drawn on top.
      if (d <= bestD) [best, bestD] = [i, d];
    }
    return best;
  };

  return (
    <ChartSurface
      box={box}
      width={L.width}
      height={L.height}
      maxWidth={maxWidth}
      summary={summary}
      hint={onSelect ? 'Arrow keys move between dots. Enter selects one.' : 'Arrow keys move between dots.'}
      tip={shown ? { box: shown.box, tip: shown.tip } : null}
      svgRef={marks.rootProps.ref}
      svgProps={{
        onFocus: marks.rootProps.onFocus,
        onBlur: marks.rootProps.onBlur,
        onKeyDown: marks.rootProps.onKeyDown,
        onClick: marks.rootProps.onClick,
      }}
      className={className}
    >
      {drawing}
      {hovered && <MarkRing box={hovered.box} focus={false} radius={R} />}
      {ringed && <MarkRing box={ringed.box} focus radius={R} />}
      {/* One pointer target per row: it finds the dot whose centre is nearest, so close dots do not steal each other's pointer. */}
      {L.rowLabels.map((label, r) => (
        <rect
          key={rows[r]!.id}
          data-export="skip"
          data-testid="dot-row-target"
          x={L.x0}
          y={label.y}
          width={L.x1 - L.x0}
          height={ROW_H}
          fill="transparent"
          className={onSelect && marks.shown !== null ? 'cursor-pointer' : undefined}
          onPointerMove={(e) => marks.hover(nearest(e, r))}
          onPointerLeave={() => marks.hover(null)}
          onClick={(e) => {
            const hit = nearest(e, r);
            if (hit === null) return;
            marks.select(hit);
            onSelect?.(flat[hit]!.point.id, rows[r]!.id);
          }}
        />
      ))}
    </ChartSurface>
  );
}
