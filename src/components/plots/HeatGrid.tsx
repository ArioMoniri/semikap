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
 * Width. `width` is the widest the grid is drawn (default 720 px). The grid
 * measures the room it has and lays itself out at that width; it is never
 * scaled, so cell values and labels are 12 px at every width. A cell is
 * never narrower than its printed value. When the columns do not fit at that
 * least cell width, the grid keeps it and scrolls sideways in its own box.
 * The value is therefore printed in every cell at every width.
 *
 * - `summary` is the chart's accessible name: say what it shows and the one
 *   thing to notice. `empty` is the line shown when there are no rows.
 * - Colour is five steps of one hue over `domain` (default 0 to 1), low to
 *   high. A value is rounded to `digits` decimals (default 2) before it is
 *   printed and before it is coloured, so cells that print the same number
 *   have the same colour. With your own `format`, set `digits` to match it.
 *   The printed number carries the value; the colour only helps the eye find
 *   the high and low cells. Text is dark or light by the step, 4.5:1 or more
 *   in both themes.
 * - A value outside `domain` keeps its own printed number and takes the end
 *   colour; the scale under the grid then reads "≤" or "≥" at that end.
 * - `domain` may be given high end first, for a measure where lower is
 *   better (a distance): `[1, 0]` puts 0 on the strongest step. The ramp is
 *   turned round, and the scale reads in the order given, "1.00" first.
 * - A `domain` whose two ends are equal has no steps to tell apart: every
 *   value takes the middle step, and the scale shows that one step with its
 *   number and no "≤" or "≥".
 * - null, and any value that is not a finite number, is a missing value: an
 *   outlined cell with "–", "No value" in the tooltip, "–" in the table.
 * - `plain` cells take no ramp colour and print their own text (a diagonal
 *   that shows a count).
 * - Row and column labels need not be unique, but a reader cannot tell two
 *   equal labels apart: give each its own.
 * - Keyboard: the grid is one Tab stop; arrow keys move between cells, Home
 *   and End go to the ends of a row, Ctrl+Home and Ctrl+End to the corners.
 *   Focus and hover show the same tooltip. Long labels are cut with an
 *   ellipsis in the drawing; the tooltip and the table have them in full.
 */
import { useMemo, type PointerEvent } from 'react';
import {
  fitLabel,
  formatValue,
  isMissing,
  MISSING,
  offRange,
  orderedRange,
  rampStep,
  tipText,
  wrapText,
  type HeatGridData,
  type HeatGridPlainCell,
  type MarkTip,
  type Measure,
  type RampStep,
} from '../../lib/plots/kit';
import {
  ChartEmpty,
  ChartSurface,
  EDGE,
  INK,
  INK_MUTED,
  LABEL,
  MarkRing,
  TICK,
  type MarkBox,
} from './ChartParts';
import { markProps, useChartWidth, useMarks, useMeasure } from './useMarks';
import { maxOf } from '../../lib/stats/extent';

export interface HeatGridProps extends HeatGridData {
  /** The chart's accessible name: what it shows, in one sentence. */
  summary: string;
  /** The value range the ramp covers. Default 0 to 1. */
  domain?: [number, number];
  /** Decimals a value is rounded to before it is printed and coloured. Default 2. */
  digits?: number;
  /** The text printed in a cell. Default: `digits` decimals. With your own, set `digits` to match. */
  format?: (value: number) => string;
  /** The line shown when there are no rows or no columns. */
  empty?: string;
  /** The widest the grid is drawn, in px; it lays out at the room it has, up to this. Default 720. */
  width?: number;
  /** A fixed cell width in px. Default: as wide as the room allows, from the width of the printed value up to 96. */
  cellWidth?: number;
  /** Cell height in px. Default 28. */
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
const FORCED_CELL =
  'forced-colors:fill-[Canvas] forced-colors:stroke-[color:CanvasText] forced-colors:[stroke-width:1]';

const GAP = 2;
/** Height of one line of column labels, and the space under them. */
const HEAD_LINE = 14;
const HEAD_GAP = 8;
const SWATCH = 22;
/** Defaults that keep their identity between renders, so the layout is not worked out again for nothing. */
const UNIT: [number, number] = [0, 1];
const NO_PLAIN: HeatGridPlainCell[] = [];

interface Cell {
  key: string;
  box: MarkBox;
  text: string;
  tip: MarkTip;
  step: RampStep | null;
}

/** Everything the grid draws, placed for a room of `room` px. */
function layOut(
  p: Required<
    Pick<
      HeatGridProps,
      'rows' | 'columns' | 'values' | 'plain' | 'domain' | 'digits' | 'format' | 'cellHeight'
    >
  > &
    Pick<HeatGridProps, 'valueTitle' | 'cellWidth'>,
  room: number,
  measure: Measure
) {
  const { rows, columns, values, domain, format, cellHeight } = p;
  const nCols = columns.length;
  const plainAt = new Map(p.plain.map((c) => [`${c.row}:${c.column}`, c]));
  const ordered = orderedRange(domain);
  let [below, above] = [false, false];
  const texts = rows.map((_, r) =>
    columns.map((_, c) => {
      const plain = plainAt.get(`${r}:${c}`);
      const raw = values[r]?.[c];
      const v = isMissing(raw) ? null : raw;
      if (!plain && v !== null) {
        const off = offRange(Number(v.toFixed(p.digits)), ordered);
        if (off < 0) below = true;
        if (off > 0) above = true;
      }
      return { plain, v, text: plain ? plain.text : v === null ? MISSING : format(v) };
    })
  );

  // A cell is never narrower than the widest value printed in it.
  const widestText = Math.max(0, maxOf(texts.flat().map((t) => measure(t.text, LABEL, 500))));
  const least = Math.max(30, Math.ceil(widestText) + 6);
  const natural = Math.min(
    96,
    Math.max(48, least, Math.ceil(Math.max(0, maxOf(columns.map((c) => measure(c, LABEL))))) + 10)
  );
  // A row label gets the room it measures (whole pixels, rounded up, so the fit below never cuts it), up to a share of the width.
  const labelWant = Math.ceil(Math.max(40, maxOf(rows.map((r) => measure(r, LABEL))))) + 10;
  const labelW = Math.min(labelWant, Math.round(Math.max(56, room * 0.35)));
  const fits = Math.floor((room - labelW - EDGE - (nCols - 1) * GAP) / Math.max(1, nCols));
  const cellW = p.cellWidth ?? Math.max(least, Math.min(natural, fits));
  // A column label that does not fit on one line takes a second; what is still too long is cut.
  const heads = columns.map((label) => {
    const lines = wrapText(label, cellW + GAP - 2, LABEL, measure);
    return lines.length <= 2
      ? lines
      : [lines[0]!, fitLabel(lines.slice(1).join(' '), cellW + GAP - 2, LABEL, measure)];
  });
  const HEAD = Math.max(1, maxOf(heads.map((h) => h.length))) * HEAD_LINE + HEAD_GAP;
  const gridW = nCols * cellW + (nCols - 1) * GAP;
  const gridH = rows.length * cellHeight + (rows.length - 1) * GAP;
  const bodyW = labelW + gridW + EDGE;

  const cells: Cell[] = texts.flatMap((line, r) =>
    line.map(({ plain, v, text }, c) => ({
      key: `${r}:${c}`,
      box: {
        x: labelW + c * (cellW + GAP),
        y: HEAD + r * (cellHeight + GAP),
        width: cellW,
        height: cellHeight,
      },
      text,
      tip: {
        value: plain ? plain.text : v === null ? 'No value' : format(v),
        label: rows[r] === columns[c] ? rows[r]! : `${rows[r]} · ${columns[c]}`,
        note: plain?.note,
      },
      step: plain || v === null ? null : rampStep(v, domain, p.digits),
    }))
  );

  // The scale under the grid: the domain's first end, the five steps, its other end, what the number is.
  // A domain given high end first reads that way round: values beyond its first end are then the ones above it.
  const turned = domain[0] > domain[1];
  const flat = ordered[0] === ordered[1];
  const steps: RampStep[] = flat ? [3] : STEPS;
  const scaleW = steps.length * SWATCH + (steps.length - 1) * GAP;
  const lo = flat ? format(domain[0]) : `${turned ? (above ? '≥ ' : '') : below ? '≤ ' : ''}${format(domain[0])}`;
  const hi = flat ? '' : `${turned ? (below ? '≤ ' : '') : above ? '≥ ' : ''}${format(domain[1])}`;
  const loW = measure(lo, TICK) + 8;
  const hiX = loW + scaleW + (hi ? 8 : 0);
  const endX = hiX + (hi ? measure(hi, TICK) : 0);
  const titleW = p.valueTitle ? measure(p.valueTitle, TICK) : 0;
  const view = Math.max(room, bodyW);
  const oneLine = endX + 12 + titleW <= view;
  const scaleY = HEAD + gridH + 14;
  return {
    width: Math.ceil(Math.max(bodyW, oneLine && p.valueTitle ? endX + 12 + titleW : endX)),
    height: HEAD + gridH + (oneLine || !p.valueTitle ? 34 : 50),
    cellW,
    cells,
    // Label lines sit on the grid: a one-line label is on the lowest line.
    columnLabels: heads.flatMap((lines, c) =>
      lines.map((text, n) => ({
        x: labelW + c * (cellW + GAP) + cellW / 2,
        y: HEAD - HEAD_GAP - (lines.length - 1 - n) * HEAD_LINE,
        text,
      }))
    ),
    rowLabels: rows.map((label, r) => ({
      y: HEAD + r * (cellHeight + GAP) + cellHeight / 2,
      text: fitLabel(label, labelW - 10, LABEL, measure),
      full: label,
    })),
    labelW,
    scale: {
      y: scaleY,
      lo,
      hi,
      x: loW,
      hiX,
      steps,
      title: p.valueTitle
        ? oneLine
          ? { x: endX + 12, y: scaleY + 6, text: p.valueTitle }
          : { x: 0, y: scaleY + 26, text: fitLabel(p.valueTitle, view, TICK, measure) }
        : null,
    },
  };
}

export function HeatGrid({
  summary,
  rows,
  columns,
  values,
  valueTitle,
  plain = NO_PLAIN,
  domain = UNIT,
  digits = 2,
  format: formatProp,
  empty = 'Nothing to show yet.',
  width: maxWidth = 720,
  cellWidth,
  cellHeight = 28,
  className,
}: HeatGridProps) {
  const nCols = columns.length;
  const count = rows.length * nCols;
  const { box, width: room, ready } = useChartWidth(maxWidth, 160);
  const measure = useMeasure();
  const L = useMemo(() => {
    const format = formatProp ?? ((v: number) => formatValue(v, digits));
    return layOut(
      { rows, columns, values, plain, domain, digits, format, cellHeight, valueTitle, cellWidth },
      room,
      measure
    );
  }, [
    rows,
    columns,
    values,
    plain,
    domain,
    digits,
    formatProp,
    cellHeight,
    valueTitle,
    cellWidth,
    room,
    measure,
  ]);

  const marks = useMarks({
    count,
    layout: L,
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

  // The drawing depends on the layout alone: moving the pointer or the keyboard does not draw the cells again.
  // Until the box has been measured there is nothing to draw: see `useChartWidth`.
  const drawing = useMemo(
    () =>
      ready && (
        <>
          <g fontSize={LABEL} className={INK_MUTED} aria-hidden="true">
            {L.columnLabels.map((label, c) => (
              <text key={c} x={label.x} y={label.y} textAnchor="middle">
                {label.text}
              </text>
            ))}
            {L.rowLabels.map((label, r) => (
              <text
                key={r}
                x={L.labelW - 8}
                y={label.y}
                textAnchor="end"
                dominantBaseline="central"
              >
                {label.text}
                {label.text !== label.full && <title>{label.full}</title>}
              </text>
            ))}
          </g>
          {L.cells.map((cell, i) => (
            <g
              key={cell.key}
              {...markProps(i)}
              role="img"
              aria-label={tipText(cell.tip)}
              className="outline-none"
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
                x={cell.box.x + cell.box.width / 2}
                y={cell.box.y + cell.box.height / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={LABEL}
                fontWeight={500}
                style={{ fontVariantNumeric: 'tabular-nums' }}
                className={
                  cell.step ? `${STEP_INK[cell.step]} forced-colors:fill-[CanvasText]` : INK_MUTED
                }
              >
                {cell.text}
              </text>
            </g>
          ))}
          <g
            aria-hidden="true"
            fontSize={TICK}
            style={{ fontVariantNumeric: 'tabular-nums' }}
            data-chart-key=""
          >
            <text x={0} y={L.scale.y + 6} dominantBaseline="central" className={INK_MUTED}>
              {L.scale.lo}
            </text>
            {/* In forced colours the steps would all be the same box: the two numbers say the range. */}
            {L.scale.steps.map((s, i) => (
              <rect
                key={s}
                x={L.scale.x + i * (SWATCH + GAP)}
                y={L.scale.y}
                width={SWATCH}
                height={12}
                rx={2}
                className={`${STEP_FILL[s]} forced-colors:hidden`}
              />
            ))}
            {L.scale.hi && (
              <text
                x={L.scale.hiX}
                y={L.scale.y + 6}
                dominantBaseline="central"
                className={INK_MUTED}
              >
                {L.scale.hi}
              </text>
            )}
            {L.scale.title && (
              <text
                x={L.scale.title.x}
                y={L.scale.title.y}
                dominantBaseline="central"
                className={INK}
              >
                {L.scale.title.text}
              </text>
            )}
          </g>
        </>
      ),
    [L, ready]
  );

  if (count === 0) return <ChartEmpty summary={summary}>{empty}</ChartEmpty>;

  const shown = marks.shown === null ? null : L.cells[marks.shown];
  const ringed = marks.ringed === null ? null : L.cells[marks.ringed];
  const hovered = shown && shown !== ringed ? shown : null;
  const over = (e: PointerEvent<SVGSVGElement>) => {
    const mark = (e.target as Element).closest('[data-mark]');
    marks.hover(mark ? Number(mark.getAttribute('data-mark')) : null);
  };

  return (
    <ChartSurface
      box={box}
      width={L.width}
      height={L.height}
      maxWidth={maxWidth}
      summary={summary}
      hint="Arrow keys move between cells."
      tip={shown ? { box: shown.box, tip: shown.tip } : null}
      svgRef={marks.rootProps.ref}
      svgProps={{
        onFocus: marks.rootProps.onFocus,
        onBlur: marks.rootProps.onBlur,
        onKeyDown: marks.rootProps.onKeyDown,
        onPointerMove: over,
        onPointerLeave: () => marks.hover(null),
      }}
      className={className}
    >
      {drawing}
      {hovered && <MarkRing box={hovered.box} focus={false} />}
      {ringed && <MarkRing box={ringed.box} focus />}
    </ChartSurface>
  );
}
