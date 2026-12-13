/**
 * HeatGrid: a matrix of numbers on a one-hue ramp, the value printed in
 * every cell.
 *
 * Usage (plain data in; put it inside a ChartFrame for the table view and
 * the downloads):
 *
 *   const data: HeatGridData = {
 *     rows: ['Reader 1', 'Reader 2'],
 *     columns: ['Reader 1', 'Reader 2'],
 *     values: [[null, 0.82], [0.82, null]],   // values[row][column]; null = empty cell
 *     rowTitle: 'Reader', columnTitle: 'Other reader', valueTitle: 'Mean overlap (Dice)',
 *   };
 *   <ChartFrame title="Agreement between readers" caption="…" table={heatGridTable(data)}>
 *     <HeatGrid {...data} summary="Mean overlap for each pair of readers; lowest 0.71, Reader 2 with Reader 4." />
 *   </ChartFrame>
 *
 * - `summary` is the chart's accessible name: say what it shows and the one
 *   thing to notice. `empty` is the line shown when there are no rows.
 * - Colour is five steps of one hue over `domain` (default 0 to 1), low to
 *   high. The printed number carries the value; the colour only helps the eye
 *   find the high and low cells. Text is dark or light by the step, 4.5:1 or
 *   more in both themes.
 * - `plain` cells take no ramp colour and print their own text (a diagonal
 *   that shows a count).
 * - Keyboard: the grid is one Tab stop; arrow keys move between cells, Home
 *   and End go to the ends of a row, Ctrl+Home and Ctrl+End to the corners.
 *   Focus and hover show the same tooltip. Long labels are cut with an
 *   ellipsis in the drawing; the tooltip and the table have them in full.
 */
import {
  fitLabel,
  formatValue,
  rampStep,
  textWidth,
  tipText,
  type HeatGridData,
  type MarkTip,
  type RampStep,
} from '../../lib/plots/kit';
import { ChartEmpty, ChartSurface, INK, INK_MUTED, LABEL, MarkRing, TICK, type MarkBox } from './ChartParts';
import { useMarks } from './useMarks';

export interface HeatGridProps extends HeatGridData {
  /** The chart's accessible name: what it shows, in one sentence. */
  summary: string;
  /** The value range the ramp covers. Default 0 to 1. */
  domain?: [number, number];
  /** The text printed in a cell. Default: two decimals. */
  format?: (value: number) => string;
  /** The line shown when there are no rows or no columns. */
  empty?: string;
  /** Cell size in px at natural width. Default: 28 high, and 48 to 96 wide to fit the column labels. */
  cellWidth?: number;
  cellHeight?: number;
  className?: string;
}

/** Cell fill and the text colour on it, per ramp step (literal class names, for Tailwind). */
const STEP_FILL: Record<RampStep, string> = {
  1: 'fill-[rgb(var(--ramp-1))]',
  2: 'fill-[rgb(var(--ramp-2))]',
  3: 'fill-[rgb(var(--ramp-3))]',
  4: 'fill-[rgb(var(--ramp-4))]',
  5: 'fill-[rgb(var(--ramp-5))]',
};
const STEP_INK: Record<RampStep, string> = {
  1: 'fill-[rgb(var(--ramp-ink-1))]',
  2: 'fill-[rgb(var(--ramp-ink-2))]',
  3: 'fill-[rgb(var(--ramp-ink-3))]',
  4: 'fill-[rgb(var(--ramp-ink-4))]',
  5: 'fill-[rgb(var(--ramp-ink-5))]',
};
const STEPS: RampStep[] = [1, 2, 3, 4, 5];

/** Forced colours drop the ramp: every cell is an outlined box with its number. */
const FORCED_CELL = 'forced-colors:fill-[Canvas] forced-colors:stroke-[color:CanvasText] forced-colors:[stroke-width:1]';

const GAP = 2;
const HEAD = 22;
const SCALE_H = 34;

export function HeatGrid({
  summary,
  rows,
  columns,
  values,
  valueTitle,
  plain = [],
  domain = [0, 1],
  format = formatValue,
  empty = 'Nothing to show yet.',
  cellWidth: cellWidthProp,
  cellHeight = 28,
  className,
}: HeatGridProps) {
  const nCols = columns.length;
  const count = rows.length * nCols;
  const marks = useMarks({
    count,
    move(from, key, ctrl) {
      const [r, c] = [Math.floor(from / nCols), from % nCols];
      if (key === 'ArrowLeft') return c > 0 ? from - 1 : null;
      if (key === 'ArrowRight') return c < nCols - 1 ? from + 1 : null;
      if (key === 'ArrowUp') return r > 0 ? from - nCols : null;
      if (key === 'ArrowDown') return r < rows.length - 1 ? from + nCols : null;
      if (key === 'Home') return ctrl ? 0 : r * nCols;
      return ctrl ? count - 1 : r * nCols + nCols - 1;
    },
  });

  if (count === 0) return <ChartEmpty summary={summary}>{empty}</ChartEmpty>;

  // Wide enough for the longest column label, within what the column count leaves room for.
  const widest = Math.max(...columns.map((c) => textWidth(c, LABEL))) + 10;
  const cellWidth = cellWidthProp ?? Math.round(Math.max(48, Math.min(widest, 96, 720 / nCols)));

  const labelW = Math.min(148, Math.max(40, ...rows.map((r) => textWidth(r, LABEL))) + 10);
  const gridW = nCols * cellWidth + (nCols - 1) * GAP;
  const gridH = rows.length * cellHeight + (rows.length - 1) * GAP;
  const scaleW = 5 * 22 + 4 * GAP;
  const scaleText = `${format(domain[0])}${format(domain[1])}${valueTitle ?? ''}`;
  const width = Math.ceil(Math.max(labelW + gridW, scaleW + textWidth(scaleText, TICK) + 32));
  const height = HEAD + gridH + SCALE_H;

  const plainAt = new Map(plain.map((p) => [`${p.row}:${p.column}`, p]));
  const cells = rows.flatMap((row, r) =>
    columns.map((column, c) => {
      const p = plainAt.get(`${r}:${c}`);
      const v = values[r]?.[c] ?? null;
      const box: MarkBox = {
        x: labelW + c * (cellWidth + GAP),
        y: HEAD + r * (cellHeight + GAP),
        width: cellWidth,
        height: cellHeight,
      };
      const text = p ? p.text : v === null ? '–' : format(v);
      const tip: MarkTip = {
        value: p ? p.text : v === null ? 'No value' : format(v),
        label: row === column ? row : `${row} · ${column}`,
        note: p?.note,
      };
      return { key: `${r}:${c}`, box, text, tip, step: p || v === null ? null : rampStep(v, domain) };
    })
  );
  const shown = marks.shown === null ? null : cells[marks.shown];
  const ringed = marks.ringed === null ? null : cells[marks.ringed];
  const hovered = shown && shown !== ringed ? shown : null;

  // The scale under the grid: lowest value, the five steps, highest value, what the number is.
  const scaleY = HEAD + gridH + 14;
  const scaleX = textWidth(format(domain[0]), TICK) + 8;

  return (
    <ChartSurface
      width={width}
      height={height}
      summary={summary}
      tip={shown ? { box: shown.box, tip: shown.tip } : null}
      svgRef={marks.rootProps.ref}
      svgProps={{
        onFocus: marks.rootProps.onFocus,
        onBlur: marks.rootProps.onBlur,
        onKeyDown: marks.rootProps.onKeyDown,
        onPointerLeave: () => marks.hover(null),
      }}
      className={className}
    >
      <g fontSize={LABEL} className={INK_MUTED} aria-hidden="true">
        {columns.map((column, c) => (
          <text key={c} x={labelW + c * (cellWidth + GAP) + cellWidth / 2} y={HEAD - 8} textAnchor="middle">
            {fitLabel(column, cellWidth + GAP - 2, LABEL)}
          </text>
        ))}
        {rows.map((row, r) => (
          <text key={r} x={labelW - 8} y={HEAD + r * (cellHeight + GAP) + cellHeight / 2} textAnchor="end" dominantBaseline="central">
            {fitLabel(row, labelW - 10, LABEL)}
          </text>
        ))}
      </g>
      {cells.map((cell, i) => (
        <g
          key={cell.key}
          {...marks.markProps(i)}
          role="img"
          aria-label={tipText(cell.tip)}
          className="outline-none"
          onPointerEnter={() => marks.hover(i)}
        >
          <rect
            {...cell.box}
            rx={2}
            className={
              cell.step
                ? `${STEP_FILL[cell.step]} ${FORCED_CELL}`
                : 'fill-transparent stroke-line-strong forced-colors:stroke-[color:CanvasText]'
            }
            strokeWidth={cell.step ? 0 : 1}
          />
          <text
            data-cell-text=""
            x={cell.box.x + cellWidth / 2}
            y={cell.box.y + cellHeight / 2}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={LABEL}
            fontWeight={500}
            style={{ fontVariantNumeric: 'tabular-nums' }}
            className={cell.step ? `${STEP_INK[cell.step]} forced-colors:fill-[CanvasText]` : INK_MUTED}
          >
            {cell.text}
          </text>
        </g>
      ))}
      <g aria-hidden="true" fontSize={TICK} style={{ fontVariantNumeric: 'tabular-nums' }}>
        <text x={0} y={scaleY + 6} dominantBaseline="central" className={INK_MUTED}>
          {format(domain[0])}
        </text>
        {STEPS.map((s, i) => (
          <rect key={s} x={scaleX + i * (22 + GAP)} y={scaleY} width={22} height={12} rx={2} className={`${STEP_FILL[s]} ${FORCED_CELL}`} />
        ))}
        <text x={scaleX + scaleW + 8} y={scaleY + 6} dominantBaseline="central" className={INK_MUTED}>
          {format(domain[1])}
        </text>
        {valueTitle && (
          <text
            x={scaleX + scaleW + 8 + textWidth(format(domain[1]), TICK) + 12}
            y={scaleY + 6}
            dominantBaseline="central"
            className={INK}
          >
            {valueTitle}
          </text>
        )}
      </g>
      {hovered && <MarkRing box={hovered.box} focus={false} />}
      {ringed && <MarkRing box={ringed.box} focus />}
    </ChartSurface>
  );
}
