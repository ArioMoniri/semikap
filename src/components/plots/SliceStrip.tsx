/**
 * SliceStrip: rows of cells along an index axis (slices), with a line at
 * the current index.
 *
 * Usage (plain data in; put it inside a ChartFrame for the table view and
 * the downloads):
 *
 *   const rows: SliceStripRow[] = [
 *     { id: 'liver', label: 'Liver', swatch: 'rgb(220 80 60)', note: '1 gap', cells: [
 *       { index: 41 }, { index: 42 },
 *       { index: 43, mark: 'outline', note: 'gap' },      // hollow cell
 *       { index: 44, mark: 'hatch', note: 'to check' },   // hatched cell
 *     ] },
 *   ];
 *   <ChartFrame title="Slice map" caption="…" table={sliceStripTable(rows, { rowTitle: 'Label' })}>
 *     <SliceStrip rows={rows} range={[0, 119]} current={52} onSelect={(slice) => goTo(slice)}
 *       summary="Where each label is drawn: 3 labels, slices 41 to 97." />
 *   </ChartFrame>
 *
 * - `summary` is the chart's accessible name. `empty` is the line shown when
 *   there are no rows.
 * - A cell's `mark` is its shape (solid, outline, hatch, dot): the shape
 *   carries the meaning, and every row is drawn in one colour. Hollow or
 *   hatched cells that touch draw as one run. Give a cell
 *   that is not solid a `note`; it is where the meaning is said in words
 *   (tooltip, accessible name, table).
 * - Cells with a `value` make the rows taller and draw bars on a value axis
 *   (`valueDomain`, default 0 to 1), with an optional dashed `reference` line.
 * - `current` draws the playhead. With `onSelect`, a click anywhere on a row
 *   and Enter or Space on a cell call it with the index and the row id.
 * - Keyboard: the strip is one Tab stop; Left and Right move along a row,
 *   Up and Down change row, Home and End go to the row's ends. Focus and
 *   hover show the same tooltip.
 */
import {
  axisTicks,
  fitLabel,
  formatValue,
  hatchPath,
  textWidth,
  tipText,
  type MarkTip,
  type SliceStripCell,
  type SliceStripRow,
  type SliceStripTitles,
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

export interface SliceStripProps extends SliceStripTitles {
  /** The chart's accessible name: what it shows, in one sentence. */
  summary: string;
  rows: SliceStripRow[];
  /** First and last index on the axis, both included. */
  range: [number, number];
  /** The index the playhead marks (the slice on screen). */
  current?: number;
  /** Called on a click on a row and on Enter or Space on a cell. */
  onSelect?: (index: number, rowId: string) => void;
  /** The range of cell values. Default 0 to 1. */
  valueDomain?: [number, number];
  /** How a cell value is written. Default: two decimals. */
  format?: (value: number) => string;
  /** A dashed line across value rows, with its name ("mean 0.82"). */
  reference?: { value: number; label: string };
  /** Natural width in px; the strip shrinks with a narrower panel. Default 640. */
  width?: number;
  /** The line shown when there are no rows. */
  empty?: string;
  className?: string;
}

const TOP = 18;
const ROW_GAP = 6;
const AXIS_H = 22;

/** A hollow cell: its top and bottom edges, and the side edges that do not touch another hollow cell. */
function outlinePath(box: MarkBox, joinLeft: boolean, joinRight: boolean): string {
  const [l, r, t, b] = [box.x, box.x + box.width, box.y + 0.5, box.y + box.height - 0.5];
  return [
    `M${l} ${t}H${r}M${l} ${b}H${r}`,
    joinLeft ? '' : `M${l + 0.5} ${t}V${b}`,
    joinRight ? '' : `M${r - 0.5} ${t}V${b}`,
  ].join('');
}

export function SliceStrip({
  summary,
  rows,
  range,
  current,
  onSelect,
  indexTitle = 'Slice',
  indexLabel = String,
  valueDomain = [0, 1],
  format = formatValue,
  reference,
  width = 640,
  empty = 'Nothing to show yet.',
  className,
}: SliceStripProps) {
  const [first, last] = range;
  const span = Math.max(1, last - first + 1);
  const inRange = (c: SliceStripCell) => c.index >= first && c.index <= last;
  // Marks in reading order: row by row, left to right.
  const flat = rows.flatMap((row, r) =>
    row.cells
      .filter(inRange)
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((cell) => ({ row, r, cell }))
  );
  const rowStart = rows.map((_, r) => flat.findIndex((m) => m.r === r));
  const rowCount = rows.map((_, r) => flat.filter((m) => m.r === r).length);

  /** The mark of row `r` nearest to `index`, or null for a row without marks. */
  const nearestIn = (r: number, index: number): number | null => {
    if (!rowCount[r]) return null;
    let best = rowStart[r]!;
    for (let i = best; i < rowStart[r]! + rowCount[r]!; i++) {
      if (Math.abs(flat[i]!.cell.index - index) < Math.abs(flat[best]!.cell.index - index)) best = i;
    }
    return best;
  };

  const marks = useMarks({
    count: flat.length,
    move(from, key) {
      const { r, cell } = flat[from]!;
      const [start, end] = [rowStart[r]!, rowStart[r]! + rowCount[r]! - 1];
      if (key === 'ArrowLeft') return from > start ? from - 1 : null;
      if (key === 'ArrowRight') return from < end ? from + 1 : null;
      if (key === 'Home') return start;
      if (key === 'End') return end;
      const step = key === 'ArrowUp' ? -1 : 1;
      for (let next = r + step; next >= 0 && next < rows.length; next += step) {
        const hit = nearestIn(next, cell.index);
        if (hit !== null) return hit;
      }
      return null;
    },
    onActivate: onSelect ? (i) => onSelect(flat[i]!.cell.index, flat[i]!.row.id) : undefined,
  });

  if (rows.length === 0) return <ChartEmpty summary={summary}>{empty}</ChartEmpty>;

  const hasValues = flat.some((m) => m.cell.value !== undefined);
  const rowH = hasValues ? 48 : 16;
  const notes = rows.map((r) => r.note ?? '');
  const refText = hasValues && reference ? reference.label : '';
  const noteW = Math.max(0, ...[...notes, refText].map((n) => (n ? textWidth(n, TICK) + 10 : 0)));
  const hasSwatch = rows.some((r) => r.swatch);
  const valueAxisW = hasValues ? Math.max(textWidth(format(valueDomain[0]), TICK), textWidth(format(valueDomain[1]), TICK)) + 8 : 0;
  const labelW = Math.round(
    Math.min(150, Math.max(textWidth(indexTitle, TICK), ...rows.map((r) => textWidth(r.label, LABEL) + (hasSwatch ? 14 : 0))) + 12)
  );
  const x0 = labelW + Math.round(valueAxisW);
  const stripW = Math.max(40, Math.round(width - x0 - noteW - 8));
  const cellW = stripW / span;
  // Neighbouring cells of a label join into one band; bars keep a sliver of air when there is room.
  const gap = hasValues ? (cellW >= 10 ? 2 : cellW >= 4 ? 1 : 0) : cellW >= 12 ? 2 : 0;
  const height = TOP + rows.length * rowH + (rows.length - 1) * ROW_GAP + AXIS_H;
  const rowY = (r: number) => TOP + r * (rowH + ROW_GAP);
  // Cell edges sit on whole pixels (when cells are wide enough), so a band has no seams.
  const edge = (index: number) => {
    const x = x0 + (index - first) * cellW;
    return cellW >= 2 ? Math.round(x) : x;
  };
  const cellX = (index: number) => x0 + (index - first) * cellW;
  const [v0, v1] = valueDomain;
  const barH = (v: number) => Math.max(2, Math.round(((Math.min(v1, Math.max(v0, v)) - v0) / (v1 - v0 || 1)) * rowH));

  const boxOf = ({ r, cell }: (typeof flat)[number]): MarkBox => {
    const h = cell.value !== undefined ? barH(cell.value) : cell.mark === 'dot' && hasValues ? 8 : rowH;
    const x = edge(cell.index);
    return { x, y: rowY(r) + rowH - h, width: Math.max(1, edge(cell.index + 1) - x - gap), height: h };
  };
  const tipOf = ({ row, cell }: (typeof flat)[number]): MarkTip => {
    const where = `${indexTitle} ${indexLabel(cell.index)}`;
    return cell.value !== undefined
      ? { value: format(cell.value), label: `${row.label} · ${where}`, note: cell.note }
      : { value: where, label: row.label, note: cell.note };
  };

  /** Whether mark `i` and its neighbour on that side are hollow cells that touch: they draw as one hollow run. */
  const joins = (i: number, side: -1 | 1) => {
    const [m, other] = [flat[i]!, flat[i + side]];
    return gap === 0 && !!other && other.r === m.r && other.cell.index === m.cell.index + side && other.cell.mark === 'outline';
  };

  const shown = marks.shown === null ? null : flat[marks.shown];
  const ringed = marks.ringed === null ? null : flat[marks.ringed];
  const hovered = shown && shown !== ringed ? shown : null;

  /** The index under the pointer, and the mark there if the row has one. */
  const at = (e: { clientX: number; currentTarget: Element }, r: number) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const index = Math.min(last, Math.max(first, first + Math.floor(((e.clientX - rect.left) / rect.width) * span)));
    const hit = nearestIn(r, index);
    return { index, mark: hit !== null && flat[hit]!.cell.index === index ? hit : null };
  };

  const ticks = axisTicks('linear', [first, last], Math.min(8, Math.max(2, Math.floor(stripW / 70)))).filter(Number.isInteger);
  const playX = current !== undefined && current >= first && current <= last ? cellX(current) + cellW / 2 : null;
  const bottom = TOP + rows.length * rowH + (rows.length - 1) * ROW_GAP;

  return (
    <ChartSurface
      width={width}
      height={height}
      summary={summary}
      tip={shown ? { box: boxOf(shown), tip: tipOf(shown) } : null}
      svgRef={marks.rootProps.ref}
      svgProps={{ onFocus: marks.rootProps.onFocus, onBlur: marks.rootProps.onBlur, onKeyDown: marks.rootProps.onKeyDown }}
      className={className}
    >
      {rows.map((row, r) => {
        const y = rowY(r);
        return (
          <g key={row.id} aria-hidden="true">
            {row.swatch && (
              <rect x={0} y={y + rowH / 2 - 4} width={8} height={8} rx={2} style={{ fill: row.swatch }} className="forced-colors:hidden" />
            )}
            <text x={hasSwatch ? 14 : 0} y={y + rowH / 2} dominantBaseline="central" fontSize={LABEL} className={INK}>
              {fitLabel(row.label, labelW - (hasSwatch ? 14 : 0) - 6, LABEL)}
            </text>
            {/* The row's track: where a cell could be. */}
            <rect x={x0} y={y} width={stripW} height={rowH} rx={2} className="fill-raised forced-colors:fill-[Canvas]" />
            {hasValues && (
              <g fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
                <text x={x0 - 6} y={y + 4} textAnchor="end" dominantBaseline="central">
                  {format(v1)}
                </text>
                <text x={x0 - 6} y={y + rowH - 4} textAnchor="end" dominantBaseline="central">
                  {format(v0)}
                </text>
                <line x1={x0} x2={x0 + stripW} y1={y + rowH} y2={y + rowH} className={AXIS} strokeWidth={1} />
              </g>
            )}
            {row.note && (
              <text x={x0 + stripW + 8} y={y + rowH / 2} dominantBaseline="central" fontSize={TICK} className={INK_MUTED}>
                {row.note}
              </text>
            )}
          </g>
        );
      })}
      {flat.map((m, i) => {
        const box = boxOf(m);
        const mark = m.cell.mark ?? 'solid';
        return (
          <g
            key={`${m.row.id}:${m.cell.index}`}
            {...marks.markProps(i)}
            role={onSelect ? 'button' : 'img'}
            aria-label={tipText(tipOf(m))}
            data-kind={mark}
            className="outline-none"
            shapeRendering={mark === 'dot' ? undefined : 'crispEdges'}
          >
            {mark === 'solid' && <rect {...box} className={MARK_FILL} />}
            {mark === 'outline' && (
              <path d={outlinePath(box, joins(i, -1), joins(i, 1))} fill="none" strokeWidth={1} className={MARK_STROKE} />
            )}
            {mark === 'hatch' && (
              <>
                <rect {...box} fillOpacity={0.22} className={MARK_FILL} />
                <path d={hatchPath(box.x, box.y, box.width, box.height, 4)} fill="none" strokeWidth={1} className={MARK_STROKE} />
              </>
            )}
            {mark === 'dot' && (
              <>
                <rect {...box} className="fill-data-ref forced-colors:fill-[CanvasText]" />
                <circle
                  cx={box.x + box.width / 2}
                  cy={box.y - 5}
                  r={Math.min(3, Math.max(1.5, box.width / 2))}
                  className="fill-data-ref forced-colors:fill-[CanvasText]"
                />
              </>
            )}
          </g>
        );
      })}
      {hasValues &&
        reference &&
        rows.map((row, r) => {
          const y = rowY(r) + rowH - barH(reference.value);
          return (
            <g key={row.id} aria-hidden="true">
              <line
                x1={x0}
                x2={x0 + stripW}
                y1={y}
                y2={y}
                strokeWidth={1.5}
                strokeDasharray="6 4"
                className="stroke-muted forced-colors:stroke-[color:CanvasText]"
              />
              <text x={x0 + stripW + 8} y={y} dominantBaseline="central" fontSize={TICK} className={INK_MUTED}>
                {reference.label}
              </text>
            </g>
          );
        })}
      <g aria-hidden="true" fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
        <text x={0} y={bottom + 14}>
          {indexTitle}
        </text>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={cellX(t) + cellW / 2} x2={cellX(t) + cellW / 2} y1={bottom + 1} y2={bottom + 4} className={GRID} strokeWidth={1} />
            <text x={cellX(t) + cellW / 2} y={bottom + 14} textAnchor="middle">
              {indexLabel(t)}
            </text>
          </g>
        ))}
      </g>
      {playX !== null && (
        <g aria-hidden="true" data-testid="slice-playhead">
          <line x1={playX} x2={playX} y1={TOP - 4} y2={bottom + 2} strokeWidth={1.5} className="stroke-fg forced-colors:stroke-[color:Highlight]" />
          <text
            x={Math.min(Math.max(playX, x0 + 12), x0 + stripW - 12)}
            y={TOP - 8}
            textAnchor="middle"
            fontSize={TICK}
            fontWeight={600}
            className={INK}
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            {indexLabel(current!)}
          </text>
        </g>
      )}
      {hovered && <MarkRing box={boxOf(hovered)} focus={false} radius={0} />}
      {ringed && <MarkRing box={boxOf(ringed)} focus radius={0} />}
      {/* One pointer target per row: the pointer only has to be over the slice, not on a thin cell. */}
      {rows.map((row, r) => (
        <rect
          key={row.id}
          data-export="skip"
          data-testid="slice-row-target"
          x={x0}
          y={rowY(r) - ROW_GAP / 2}
          width={stripW}
          height={rowH + ROW_GAP}
          fill="transparent"
          className={onSelect ? 'cursor-pointer' : undefined}
          onPointerMove={(e) => marks.hover(at(e, r).mark)}
          onPointerLeave={() => marks.hover(null)}
          onClick={(e) => {
            const hit = at(e, r);
            if (hit.mark !== null) marks.select(hit.mark);
            onSelect?.(hit.index, row.id);
          }}
        />
      ))}
    </ChartSurface>
  );
}
