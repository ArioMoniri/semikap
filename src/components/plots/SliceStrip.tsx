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
 *   const range: [number, number] = [0, 119];
 *   <ChartFrame title="Slice map" caption="…" table={sliceStripTable(rows, { rowTitle: 'Label' }, range)}>
 *     <SliceStrip rows={rows} range={range} current={52} onSelect={(index) => goTo(index)}
 *       markTitles={{ solid: 'Drawn', outline: 'Gap', hatch: 'To check' }}
 *       summary="Where each label is drawn: 3 labels, slices 42 to 98." />
 *   </ChartFrame>
 *
 * Slice numbers. Indexes in the data start at 0, as the viewer stores them:
 * `cells[].index`, `range`, `current`, and the index `onSelect` is called
 * with. What a person reads starts at 1, as the viewer shows it ("78/154" is
 * index 77): ticks, the playhead, tooltips, accessible names, the table and
 * the CSV all print `sliceNumber(index)`. Write the numbers in `summary`,
 * captions and notes the same way. Pass `indexLabel` only for an axis that is
 * not slices.
 *
 * Width. `width` is the widest the strip is drawn (default 640 px). The
 * strip measures the room it has and lays itself out at that width; it is
 * never scaled, so text is 11 or 12 px at every width. Under 240 px it keeps
 * that width and scrolls sideways in its own box.
 *
 * Many slices. When a slice would get less than 3 px, slices share columns
 * of 4 px or more, and a note under the strip says how many ("1 column = 12
 * slices (the last one 15); the table lists each slice."; the last column
 * takes the slices left over). A column is drawn as the slice in it that
 * most needs a look: hollow over hatched over solid, so one gap among
 * hundreds of slices still shows. A column of value bars is drawn at its
 * lowest value (`combine`). Marks, the keyboard and tooltips then go by
 * column, and a column names the slice to look at ("gap on slice 2502"; for
 * several, the first and how many more). A click on a column and Enter on it
 * both go to that slice. The table and the CSV always list every slice.
 *
 * Slices without a cell. A row may list only the slices it is on. With one
 * slice a column, a slice that has no cell is simply not drawn: the track
 * shows through. Once slices share columns that hole would be lost, so
 * between a row's first and last cell a slice without a cell counts like a
 * cell marked `outline`: its column is drawn hollow and says "nothing on
 * slice 79", and the key calls the shape `markTitles.outline`, or the first
 * note of a hollow cell, or "Nothing there". Slices before the row's first
 * cell and after its last are not holes.
 *
 * - `summary` is the chart's accessible name. `empty` is the line shown when
 *   there are no rows.
 * - A cell's `mark` is its shape (solid, outline, hatch, dot): the shape
 *   carries the meaning, and every row is drawn in one colour. Give a cell
 *   that is not solid a `note`; it is where the meaning is said in words
 *   (tooltip, accessible name, table). `markTitles` are the words for the key
 *   under the strip; without them a shape's first note is used, and solid has
 *   no entry. The key is part of the drawing, so the image has it too.
 * - Cells with a `value` make the rows taller and draw bars on a value axis
 *   (`valueDomain`, default 0 to 1), with an optional dashed `reference` line.
 *   A value outside the axis is drawn to the edge with a small triangle and
 *   "Off scale" in the key (judged as the value is printed, so -0.0001 that
 *   reads "0.00" is on an axis from 0); a value that is not a finite number is left out
 *   and counted in a note. A reference outside the axis is named, not drawn.
 * - Row `id`s must be unique, and a row should have one cell per index. Two
 *   cells on one index are drawn as one (worst wins) and listed twice in the table.
 * - `range` may be given either way round. Cells outside it are not drawn and
 *   not in the table when the table is given the same range.
 * - `current` draws the playhead; outside `range`, a note says where it is.
 *   With `onSelect`, a click anywhere on a row and Enter or Space on a cell
 *   call it with the index (from 0) and the row id. On a column of several
 *   slices both give the same index: the slice the column names, or its
 *   first slice when all are alike. A click from a screen reader on a cell
 *   does the same as Enter.
 * - Keyboard: the strip is one Tab stop; Left and Right move along a row,
 *   Up and Down change row, Home and End go to the row's ends. Focus and
 *   hover show the same tooltip.
 */
import { useMemo, type MouseEvent } from 'react';
import {
  axisTicks,
  fitLabel,
  flowItems,
  formatValue,
  hatchPath,
  offRange,
  offScalePath,
  orderedRange,
  sliceColumns,
  sliceNumber,
  sliceSlots,
  spacedTicks,
  tipText,
  wrapText,
  type MarkTip,
  type Measure,
  type SliceColumn,
  type SliceMark,
  type SliceStripRow,
  type SliceStripTitles,
} from '../../lib/plots/kit';
import {
  AXIS,
  ChartEmpty,
  ChartKey,
  ChartSurface,
  EDGE,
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
  REF_FILL,
  TICK,
  type KeyEntry,
  type KeyShape,
  type MarkBox,
} from './ChartParts';
import { markProps, useChartWidth, useMarks, useMeasure } from './useMarks';
import { maxOf } from '../../lib/stats/extent';

export interface SliceStripProps extends SliceStripTitles {
  /** The chart's accessible name: what it shows, in one sentence. */
  summary: string;
  /** Row ids must be unique. */
  rows: SliceStripRow[];
  /** First and last index on the axis, both included, counted from 0. */
  range: [number, number];
  /** The index the playhead marks (the slice on screen), counted from 0. */
  current?: number;
  /** Called on a click on a row and on Enter or Space on a cell, with the index counted from 0. */
  onSelect?: (index: number, rowId: string) => void;
  /** The range of cell values. Default 0 to 1. */
  valueDomain?: [number, number];
  /** How a cell value is written. Default: two decimals. */
  format?: (value: number) => string;
  /** A dashed line across value rows, with its name ("mean 0.82"). */
  reference?: { value: number; label: string };
  /** Which value a column of several slices is drawn at. Default 'lowest'. */
  combine?: 'lowest' | 'highest';
  /** Words for the key under the strip: what each shape means ("Drawn", "Gap", "To check"). */
  markTitles?: Partial<Record<SliceMark, string>>;
  /** What the triangle on a value outside the axis means. Default "Off scale". */
  offScaleTitle?: string;
  /** The widest the strip is drawn, in px; it lays out at the room it has, up to this. Default 640. */
  width?: number;
  /** The line shown when there are no rows. */
  empty?: string;
  className?: string;
}

const TOP = 18;
const ROW_GAP = 6;
const AXIS_H = 24;
const MIN_WIDTH = 240;
/** A slice narrower than this shares a column with its neighbours; a shared column is at least `COLUMN` wide. */
const NARROW = 3;
const COLUMN = 4;
const UNIT: [number, number] = [0, 1];
const NO_TITLES: Partial<Record<SliceMark, string>> = {};
const KEY_ORDER: SliceMark[] = ['solid', 'outline', 'hatch', 'dot'];
const KEY_SHAPE: Record<SliceMark, KeyShape> = { solid: 'solid', outline: 'outline', hatch: 'hatch', dot: 'none' };
const defaultIndexLabel = (index: number) => String(sliceNumber(index));
/** What the key calls a hollow column that stands for slices without a cell, when the caller has no word for it. */
const NOTHING_THERE = 'Nothing there';

interface StripMark {
  key: string;
  r: number;
  column: SliceColumn;
  box: MarkBox;
  tip: MarkTip;
  /** The value is outside the value axis: below (-1) or above (1). */
  off: -1 | 0 | 1;
  /** A neighbour that touches on that side closes the cell there, so a hollow cell needs no edge of its own. */
  joinLeft: boolean;
  joinRight: boolean;
}

/** A hollow cell: its top and bottom edges, and the side edges that no neighbour closes. */
function outlinePath(box: MarkBox, joinLeft: boolean, joinRight: boolean): string {
  const [l, r, t, b] = [box.x, box.x + box.width, box.y + 0.5, box.y + box.height - 0.5];
  return [
    `M${l} ${t}H${r}M${l} ${b}H${r}`,
    joinLeft ? '' : `M${l + 0.5} ${t}V${b}`,
    joinRight ? '' : `M${r - 0.5} ${t}V${b}`,
  ].join('');
}

type LayoutInput = Required<
  Pick<SliceStripProps, 'rows' | 'range' | 'valueDomain' | 'format' | 'combine' | 'markTitles' | 'offScaleTitle' | 'indexTitle' | 'indexLabel'>
> &
  Pick<SliceStripProps, 'current' | 'reference' | 'indexPlural'>;

/** Everything the strip draws, placed for a room of `room` px. */
function layOut(p: LayoutInput, room: number, measure: Measure) {
  const { rows, format, indexTitle, indexLabel, reference } = p;
  const [first, last] = orderedRange(p.range);
  const span = Math.max(1, last - first + 1);
  const [v0, v1] = p.valueDomain;
  /** Below, on or above the value axis, judged as the value is printed: -0.0001 reads "0.00" and is on an axis from 0. */
  const offAxis = (v: number) => {
    const printed = Number(format(v));
    return offRange(Number.isFinite(printed) ? printed : v, p.valueDomain);
  };

  // What can be drawn: cells inside the range whose value, if they have one, is a number.
  let notNumbers = 0;
  const drawable = rows.map((row) =>
    row.cells
      .filter((c) => c.index >= first && c.index <= last)
      .filter((c) => {
        const ok = c.value === undefined || Number.isFinite(c.value);
        if (!ok) notNumbers++;
        return ok;
      })
      .sort((a, b) => a.index - b.index)
  );
  const hasValues = drawable.some((cells) => cells.some((c) => c.value !== undefined));
  const rowH = hasValues ? 48 : 16;
  const hasSwatch = rows.some((r) => r.swatch);
  const swatchW = hasSwatch ? 14 : 0;

  const labelWant = Math.max(measure(indexTitle, TICK), maxOf(rows.map((r) => measure(r.label, LABEL) + swatchW))) + 12;
  const labelW = Math.round(Math.min(150, labelWant, Math.max(64, room * 0.3)));
  const refOff = hasValues && reference ? offAxis(reference.value) : 0;
  const refText = hasValues && reference ? (refOff ? `${reference.label}, ${p.offScaleTitle.toLowerCase()}` : reference.label) : '';
  // Notes at the end of a row get a capped column; a longer one is cut.
  const noteWant = Math.max(0, maxOf([...rows.map((r) => r.note ?? ''), refText].map((n) => (n ? measure(n, TICK) : 0))));
  const noteW = noteWant ? Math.ceil(Math.min(noteWant, Math.max(48, Math.min(120, room * 0.22)))) : 0;
  const valueAxisW = hasValues ? Math.ceil(Math.max(measure(format(v0), TICK), measure(format(v1), TICK))) + 8 : 0;
  const x0 = labelW + valueAxisW;
  const stripW = Math.max(40, Math.round(room - x0 - (noteW ? noteW + 8 : EDGE)));
  const width = x0 + stripW + (noteW ? noteW + 8 : EDGE);

  const cellW = stripW / span;
  const per = cellW >= NARROW ? 1 : Math.ceil(COLUMN / cellW);
  // Neighbouring cells of a label join into one band; bars keep a sliver of air when there is room.
  const gap = per > 1 ? 0 : hasValues ? (cellW >= 10 ? 2 : cellW >= 4 ? 1 : 0) : cellW >= 12 ? 2 : 0;
  const rowY = (r: number) => TOP + r * (rowH + ROW_GAP);
  const bottom = TOP + rows.length * rowH + (rows.length - 1) * ROW_GAP;
  // Column edges sit on whole pixels (when columns are wide enough), so a band has no seams.
  const edge = (index: number) => {
    const x = x0 + (index - first) * cellW;
    return cellW * per >= 2 ? Math.round(x) : x;
  };
  const centre = (index: number) => x0 + (index - first + 0.5) * cellW;
  const barH = (v: number) => Math.max(2, Math.round(((Math.min(v1, Math.max(v0, v)) - v0) / (v1 - v0 || 1)) * rowH));
  const where = (c: SliceColumn) =>
    per === 1 ? `${indexTitle} ${indexLabel(c.pick)}` : `${indexTitle} ${indexLabel(c.from)} to ${indexLabel(c.to)}`;
  const one = indexTitle.toLowerCase();
  const many = p.indexPlural ?? `${one}s`;

  const marks: StripMark[] = [];
  const rowStart: number[] = [];
  const rowCount: number[] = [];
  const slotMark = rows.map(() => new Map<number, number>());
  drawable.forEach((cells, r) => {
    const row = rows[r]!;
    const columns = sliceColumns(cells, first, per, p.combine, last);
    rowStart.push(marks.length);
    rowCount.push(columns.length);
    columns.forEach((column, n) => {
      const bar = column.value !== undefined && column.mark !== 'dot';
      const off = bar ? offAxis(column.value!) : 0;
      const h = bar ? barH(column.value!) : column.mark === 'dot' && hasValues ? 8 : rowH;
      const x = edge(column.from);
      const box = { x, y: rowY(r) + rowH - h, width: Math.max(1, edge(column.to + 1) - x - gap), height: h };

      // What the column's cells say in words; for several slices, on which one (the first, and how many more).
      // What the column is drawn as is said first: it is the slice a click or Enter goes to.
      const said = new Map<string, { first: number; n: number; drawn: boolean }>();
      const say = (note: string, index: number, mark: SliceMark) => {
        const was = said.get(note);
        if (was) was.n++;
        else said.set(note, { first: index, n: 1, drawn: mark === column.mark });
      };
      for (const c of column.cells) if (c.note) say(c.note, c.index, c.mark ?? 'solid');
      for (const index of column.absent) say('nothing', index, 'outline');
      const notes = [...said]
        .sort((a, b) => Number(b[1].drawn) - Number(a[1].drawn))
        .map(([note, on]) => (per === 1 ? note : `${note} on ${one} ${indexLabel(on.first)}${on.n > 1 ? ` and ${on.n - 1} more` : ''}`));
      if (off) notes.push(p.offScaleTitle.toLowerCase());
      const note = notes.join(', ') || undefined;
      const several = column.cells.filter((c) => c.value !== undefined).length > 1;
      const tip: MarkTip = bar
        ? { value: `${several ? `${p.combine} ` : ''}${format(column.value!)}`, label: `${row.label} · ${where(column)}`, note }
        : { value: where(column), label: row.label, note };

      const touches = (other: SliceColumn | undefined, step: number) =>
        gap === 0 && !!other && other.slot === column.slot + step && (other.mark === 'outline' || other.mark === 'solid');
      slotMark[r]!.set(column.slot, marks.length);
      marks.push({
        key: `${row.id}:${column.slot}`,
        r,
        column,
        box,
        tip,
        off,
        joinLeft: touches(columns[n - 1], -1),
        joinRight: touches(columns[n + 1], 1),
      });
    });
  });

  // Ticks on the numbers a person reads: with slices counted from 1, at 25, 50, 75 and not at 24, 49, 74.
  const shownAs = (index: number) => Number(indexLabel(index));
  const shift = shownAs(first) - first;
  const numbered = Number.isFinite(shift) && shownAs(last) - last === shift;
  const tickCount = Math.min(8, Math.max(2, Math.floor(stripW / 70)));
  const tickAt = axisTicks('linear', numbered ? [first + shift, last + shift] : [first, last], tickCount)
    .filter(Number.isInteger)
    .map((t) => (numbered ? t - shift : t));
  // The tick line is over its slice. The number is centred on it where it fits, and moved in where it would be cut at an edge.
  // Numbers on the axis are set with figures of one width, each as wide as "0": measured as written, "150" comes out too narrow.
  const numberW = (text: string, weight?: number) => measure(text.replace(/\d/g, '0'), TICK, weight);
  const inside = (x: number, text: string, weight?: number) => {
    const half = Math.ceil(numberW(text, weight) / 2) + 1;
    return Math.max(half, Math.min(x, width - half));
  };
  const ticks = spacedTicks(
    tickAt.map((t) => ({ line: centre(t), x: inside(centre(t), indexLabel(t)), text: indexLabel(t) })),
    (t) => t.x,
    (t) => numberW(t.text)
  );

  // The key: what each shape that is drawn means, in the caller's words or in the first note that says it.
  const drawn = new Set(marks.map((m) => m.column.mark));
  const noteOf = (mark: SliceMark) => marks.find((m) => m.column.mark === mark)?.column.cells.find((c) => (c.mark ?? 'solid') === mark)?.note;
  const holes = marks.some((m) => m.column.absent.length > 0);
  const titled = KEY_ORDER.filter((mark) => drawn.has(mark)).flatMap((mark) => {
    const label = p.markTitles[mark] ?? noteOf(mark) ?? (mark === 'outline' && holes ? NOTHING_THERE : undefined);
    return label ? [{ shape: KEY_SHAPE[mark], label }] : [];
  });
  if (marks.some((m) => m.off)) titled.push({ shape: 'off', label: p.offScaleTitle });
  const places = flowItems(
    titled.map((t) => KEY_SWATCH + measure(t.label, TICK)),
    width,
    KEY_GAP
  );
  const key: KeyEntry[] = titled.map((t, i) => ({ ...t, ...places[i]! }));
  const keyLines = key.length ? maxOf(key.map((k) => k.line)) + 1 : 0;

  const slots = sliceSlots(first, last, per);
  const said: string[] = [];
  if (per > 1) {
    // The last column takes the slices left over; say so when it holds more than the others.
    const lastHolds = span - (slots - 1) * per;
    const columnIs = `1 column = ${per} ${many}${lastHolds === per ? '' : ` (the last one ${lastHolds})`}`;
    said.push(`${columnIs}${hasValues ? `, drawn at its ${p.combine} value` : ''}; the table lists each ${one}.`);
  }
  if (notNumbers) said.push(`${notNumbers} ${notNumbers === 1 ? 'value' : 'values'} cannot be drawn (not a number or infinite).`);
  const playing = p.current !== undefined && p.current >= first && p.current <= last;
  if (p.current !== undefined && !playing) {
    said.push(`${indexTitle} ${indexLabel(p.current)} is ${p.current < first ? 'before' : 'after'} the ${many} shown here.`);
  }
  // A note too long for one line breaks after its semicolon when that takes no more lines: no line is left with a single word.
  const notes = said.flatMap((s) => {
    const whole = wrapText(s, width, TICK, measure);
    const parts = s.split('; ');
    if (whole.length === 1 || parts.length === 1) return whole;
    const atSemicolon = parts.flatMap((part, i) => wrapText(i < parts.length - 1 ? `${part};` : part, width, TICK, measure));
    return atSemicolon.length <= whole.length ? atSemicolon : whole;
  });
  const keyY = bottom + AXIS_H;

  return {
    width,
    height: keyY + (keyLines + notes.length) * KEY_LINE + (keyLines + notes.length ? 2 : 0),
    first,
    last,
    span,
    per,
    slots,
    x0,
    stripW,
    rowH,
    bottom,
    hasValues,
    hasSwatch,
    marks,
    rowStart,
    rowCount,
    slotMark,
    rowLabels: rows.map((row, r) => ({
      y: rowY(r),
      text: fitLabel(row.label, labelW - swatchW - 6, LABEL, measure),
      note: row.note ? fitLabel(row.note, noteW, TICK, measure) : '',
    })),
    valueEnds: [format(v0), format(v1)] as const,
    reference:
      hasValues && reference
        ? { text: fitLabel(refText, noteW, TICK, measure), up: refOff ? null : barH(reference.value), above: refOff > 0 }
        : null,
    ticks,
    indexTitle,
    playhead: playing
      ? {
          x: centre(p.current!),
          // The number stays over the strip, and inside the drawing where the strip ends at its edge.
          textX: inside(Math.min(Math.max(centre(p.current!), x0 + 12), x0 + stripW - 12), indexLabel(p.current!), 600),
          text: indexLabel(p.current!),
        }
      : null,
    key,
    keyY,
    notes,
  };
}

export function SliceStrip({
  summary,
  rows,
  range,
  current,
  onSelect,
  indexTitle = 'Slice',
  indexPlural,
  indexLabel = defaultIndexLabel,
  valueDomain = UNIT,
  format = formatValue,
  reference,
  combine = 'lowest',
  markTitles = NO_TITLES,
  offScaleTitle = 'Off scale',
  width: maxWidth = 640,
  empty = 'Nothing to show yet.',
  className,
}: SliceStripProps) {
  const { box, width: room, ready } = useChartWidth(maxWidth, MIN_WIDTH);
  const measure = useMeasure();
  const L = useMemo(
    () =>
      layOut(
        { rows, range, current, valueDomain, format, reference, combine, markTitles, offScaleTitle, indexTitle, indexPlural, indexLabel },
        room,
        measure
      ),
    [rows, range, current, valueDomain, format, reference, combine, markTitles, offScaleTitle, indexTitle, indexPlural, indexLabel, room, measure]
  );
  const { marks: flat, rowStart, rowCount } = L;

  /** The mark of row `r` nearest to `index`, or null for a row without marks. */
  const nearestIn = (r: number, index: number): number | null => {
    if (!rowCount[r]) return null;
    const far = (i: number) => Math.max(0, flat[i]!.column.from - index, index - flat[i]!.column.to);
    let best = rowStart[r]!;
    for (let i = best; i < rowStart[r]! + rowCount[r]!; i++) if (far(i) < far(best)) best = i;
    return best;
  };

  const marks = useMarks({
    count: flat.length,
    layout: L,
    move(from, key) {
      const { r, column } = flat[from]!;
      const [start, end] = [rowStart[r]!, rowStart[r]! + rowCount[r]! - 1];
      if (key === 'ArrowLeft') return from > start ? from - 1 : null;
      if (key === 'ArrowRight') return from < end ? from + 1 : null;
      if (key === 'Home') return start;
      if (key === 'End') return end;
      const step = key === 'ArrowUp' ? -1 : 1;
      for (let next = r + step; next >= 0 && next < rows.length; next += step) {
        const hit = nearestIn(next, column.pick);
        if (hit !== null) return hit;
      }
      return null;
    },
    onActivate: onSelect ? (i) => onSelect(flat[i]!.column.pick, rows[flat[i]!.r]!.id) : undefined,
  });

  const canSelect = !!onSelect;
  // The drawing depends on the layout alone: moving the pointer or the keyboard does not draw the cells again.
  const drawing = useMemo(() => {
    // Until the box has been measured there is nothing to draw: see `useChartWidth`.
    if (!ready) return null;
    const { x0, stripW, rowH, bottom } = L;
    return (
      <>
        {L.rowLabels.map((label, r) => {
          const row = rows[r]!;
          const y = label.y;
          return (
            <g key={row.id} aria-hidden="true">
              {row.swatch && (
                <rect x={0} y={y + rowH / 2 - 4} width={8} height={8} rx={2} style={{ fill: row.swatch }} className="forced-colors:hidden" />
              )}
              <text x={L.hasSwatch ? 14 : 0} y={y + rowH / 2} dominantBaseline="central" fontSize={LABEL} className={INK}>
                {label.text}
              </text>
              {/* The row's track: where a cell could be. */}
              <rect x={x0} y={y} width={stripW} height={rowH} rx={2} className="fill-raised forced-colors:fill-[Canvas]" />
              {L.hasValues && (
                <g fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
                  <text x={x0 - 6} y={y + 4} textAnchor="end" dominantBaseline="central">
                    {L.valueEnds[1]}
                  </text>
                  <text x={x0 - 6} y={y + rowH - 4} textAnchor="end" dominantBaseline="central">
                    {L.valueEnds[0]}
                  </text>
                  <line x1={x0} x2={x0 + stripW} y1={y + rowH} y2={y + rowH} className={AXIS} strokeWidth={1} />
                </g>
              )}
              {label.note && (
                <text x={x0 + stripW + 8} y={y + rowH / 2} dominantBaseline="central" fontSize={TICK} className={INK_MUTED}>
                  {label.note}
                </text>
              )}
            </g>
          );
        })}
        {L.marks.map((m, i) => {
          const { box } = m;
          const mark = m.column.mark;
          return (
            <g
              key={m.key}
              {...markProps(i)}
              role={canSelect ? 'button' : 'img'}
              aria-label={tipText(m.tip)}
              data-kind={mark}
              className="outline-none"
              shapeRendering={mark === 'dot' ? undefined : 'crispEdges'}
            >
              {mark === 'solid' && <rect {...box} className={MARK_FILL} />}
              {mark === 'outline' && <path d={outlinePath(box, m.joinLeft, m.joinRight)} fill="none" strokeWidth={1} className={MARK_STROKE} />}
              {mark === 'hatch' && (
                <>
                  <rect {...box} fillOpacity={0.22} className={MARK_FILL} />
                  <path d={hatchPath(box.x, box.y, box.width, box.height, 4)} fill="none" strokeWidth={1} className={MARK_STROKE} />
                </>
              )}
              {mark === 'dot' && (
                <>
                  <rect {...box} className={REF_FILL} />
                  <circle cx={box.x + box.width / 2} cy={box.y - 5} r={Math.min(3, Math.max(1.5, box.width / 2))} className={REF_FILL} />
                </>
              )}
              {m.off !== 0 && (
                <path
                  data-off-scale=""
                  shapeRendering="auto"
                  d={offScalePath(box.x + box.width / 2, m.off > 0 ? box.y - 3 : box.y + box.height + 3, m.off > 0 ? 'up' : 'down', 2.5)}
                  className={INK}
                />
              )}
            </g>
          );
        })}
        {L.reference &&
          L.rowLabels.map((label, r) => {
            const ref = L.reference!;
            const y = ref.up === null ? (ref.above ? label.y + 4 : label.y + rowH - 4) : label.y + rowH - ref.up;
            return (
              <g key={rows[r]!.id} aria-hidden="true" data-testid="slice-reference">
                {ref.up !== null && (
                  <>
                    {/* A band of the surface colour under the line, so it reads across bars of any height. */}
                    <line x1={x0} x2={x0 + stripW} y1={y} y2={y} strokeWidth={3.5} className="stroke-panel forced-colors:stroke-[color:Canvas]" />
                    <line
                      x1={x0}
                      x2={x0 + stripW}
                      y1={y}
                      y2={y}
                      strokeWidth={1.5}
                      strokeDasharray="6 4"
                      className="stroke-fg forced-colors:stroke-[color:CanvasText]"
                    />
                  </>
                )}
                <text x={x0 + stripW + 8} y={y} dominantBaseline="central" fontSize={TICK} className={INK_MUTED}>
                  {ref.text}
                </text>
              </g>
            );
          })}
        <g aria-hidden="true" fontSize={TICK} className={INK_MUTED} style={{ fontVariantNumeric: 'tabular-nums' }}>
          <text x={0} y={bottom + 14}>
            {L.indexTitle}
          </text>
          {L.ticks.map((t) => (
            <g key={t.text} data-testid="slice-tick">
              <line x1={t.line} x2={t.line} y1={bottom + 1} y2={bottom + 4} className={GRID} strokeWidth={1} />
              <text x={t.x} y={bottom + 14} textAnchor="middle">
                {t.text}
              </text>
            </g>
          ))}
        </g>
        {L.playhead && (
          <g aria-hidden="true" data-testid="slice-playhead">
            <line
              x1={L.playhead.x}
              x2={L.playhead.x}
              y1={TOP - 4}
              y2={bottom + 2}
              strokeWidth={1.5}
              className="stroke-fg forced-colors:stroke-[color:Highlight]"
            />
            <text
              x={L.playhead.textX}
              y={TOP - 8}
              textAnchor="middle"
              fontSize={TICK}
              fontWeight={600}
              className={INK}
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {L.playhead.text}
            </text>
          </g>
        )}
        <ChartKey entries={L.key} notes={L.notes} y={L.keyY} />
      </>
    );
  }, [L, rows, canSelect, ready]);

  if (rows.length === 0) return <ChartEmpty summary={summary}>{empty}</ChartEmpty>;

  const shown = marks.shown === null ? null : flat[marks.shown];
  const ringed = marks.ringed === null ? null : flat[marks.ringed];
  const hovered = shown && shown !== ringed ? shown : null;

  /** The index under the pointer, and the mark there if the row has one. */
  const at = (e: MouseEvent<SVGRectElement>, r: number) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const index = Math.min(L.last, Math.max(L.first, L.first + Math.floor(((e.clientX - rect.left) / rect.width) * L.span)));
    return { index, mark: L.slotMark[r]!.get(Math.min(L.slots - 1, Math.floor((index - L.first) / L.per))) ?? null };
  };

  return (
    <ChartSurface
      box={box}
      width={L.width}
      height={L.height}
      maxWidth={maxWidth}
      summary={summary}
      hint={onSelect ? 'Arrow keys move between cells. Enter goes to the slice.' : 'Arrow keys move between cells.'}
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
      {hovered && <MarkRing box={hovered.box} focus={false} radius={0} />}
      {ringed && <MarkRing box={ringed.box} focus radius={0} />}
      {/* One pointer target per row: the pointer only has to be over the slice, not on a thin cell. */}
      {L.rowLabels.map((label, r) => (
        <rect
          key={rows[r]!.id}
          data-export="skip"
          data-testid="slice-row-target"
          x={L.x0}
          y={label.y - ROW_GAP / 2}
          width={L.stripW}
          height={L.rowH + ROW_GAP}
          fill="transparent"
          className={onSelect ? 'cursor-pointer' : undefined}
          onPointerMove={(e) => marks.hover(at(e, r).mark)}
          onPointerLeave={() => marks.hover(null)}
          onClick={(e) => {
            const hit = at(e, r);
            if (hit.mark !== null) marks.select(hit.mark);
            // On a column of several slices a click goes where Enter goes: to the slice the column names.
            const column = hit.mark === null || L.per === 1 ? null : flat[hit.mark]!.column;
            onSelect?.(column ? column.pick : hit.index, rows[r]!.id);
          }}
        />
      ))}
    </ChartSurface>
  );
}
