import { maxOf, minOf } from '../stats/extent';
/**
 * Chart kit, the pure part: the plain data shapes that HeatGrid, SliceStrip
 * and DotStrip draw, the table each one turns into (for ChartFrame's "Show as
 * table" and its CSV download), and the small helpers they share. No React,
 * no DOM and no store access, so every function here runs in a unit test.
 */

/* ------------------------------------------------------------------ */
/* Tables                                                              */
/* ------------------------------------------------------------------ */

/** One table cell: text, a number (kept exact in the CSV) or nothing. */
export type ChartCell = string | number | null;

export interface ChartColumn {
  label: string;
  /** Right-aligned with tabular figures. */
  numeric?: boolean;
  /** Decimals shown in the table view (the CSV keeps the full number). Default 3, trailing zeros dropped. */
  digits?: number;
  /** Significant digits this column's numbers are rounded to in the CSV. Default: none, every digit is written. */
  csvPrecision?: number;
}

/** The table behind a chart: what "Show as table" lists and "Download data (CSV)" writes. */
export interface ChartTable {
  columns: ChartColumn[];
  rows: ChartCell[][];
}

/** How a missing value is written wherever the kit prints one: an en dash. */
export const MISSING = '–';

/**
 * The one rule for a value that is not there. null, undefined, NaN and
 * ±Infinity are all "missing": a chart cell and the table view print "–",
 * the CSV leaves the field empty, and a strip leaves the mark out and counts
 * it in a note.
 */
export function isMissing(value: number | null | undefined): value is null | undefined {
  return value === null || value === undefined || !Number.isFinite(value);
}

/** A cell as the table view shows it: `digits` decimals at most, trailing zeros dropped; "–" when missing. */
export function formatCell(value: ChartCell, digits = 3): string {
  if (typeof value === 'string') return value;
  if (isMissing(value)) return MISSING;
  const text = String(Number(value.toFixed(digits)));
  return text === '-0' ? '0' : text;
}

/* ------------------------------------------------------------------ */
/* Heat grid                                                           */
/* ------------------------------------------------------------------ */

/** A cell drawn without ramp colour, with its own text: a diagonal that shows a count, say. */
export interface HeatGridPlainCell {
  row: number;
  column: number;
  text: string;
  /** Said after the cell's labels in the tooltip ("cases with this label"). */
  note?: string;
}

export interface HeatGridData {
  /** Row labels, top to bottom. */
  rows: string[];
  /** Column labels, left to right. */
  columns: string[];
  /** `values[row][column]`; null (or a value that is not a finite number) draws an empty outlined cell with "–". */
  values: (number | null)[][];
  /** What a row is ("Reader"); used in the table header. */
  rowTitle?: string;
  /** What a column is; used in the table header. */
  columnTitle?: string;
  /** What the number is ("Mean overlap (Dice)"); printed beside the scale and in the table header. */
  valueTitle?: string;
  plain?: HeatGridPlainCell[];
}

/** The ramp has five steps (`--ramp-1` … `--ramp-5` in src/index.css). */
export type RampStep = 1 | 2 | 3 | 4 | 5;

/**
 * The four values where one ramp step ends and the next begins: the domain
 * cut into five equal bins, lowest first. Worked out once from the ends of
 * the domain, so a bin edge such as 0.6 on [0.5, 1] is 0.6 and not
 * 0.6000000000000001. The order the domain is given in does not matter here.
 */
export function rampThresholds(domain: readonly [number, number]): [number, number, number, number] {
  const [lo, hi] = orderedRange(domain);
  const at = (k: number) => Number((lo + ((hi - lo) * k) / 5).toPrecision(12));
  return [at(1), at(2), at(3), at(4)];
}

/**
 * Which of the five ramp steps a value falls in; a value on a bin edge
 * belongs to the higher bin and the ends are clamped. With `digits`, the
 * value is first rounded as it is printed, so two cells that print the same
 * number always take the same colour.
 *
 * The first end of the domain is the ramp's low step. A domain given high
 * end first ([1, 0], for a measure where lower is better) therefore turns
 * the ramp round: 0 takes the top step. A domain with no width has no bins;
 * every value takes the middle step.
 */
export function rampStep(value: number, domain: readonly [number, number] = [0, 1], digits?: number): RampStep {
  const [lo, hi] = orderedRange(domain);
  if (!(hi > lo)) return 3;
  const printed = digits === undefined ? value : Number(value.toFixed(digits));
  // Turned round, a value is binned at its mirror in the domain.
  const v = domain[0] > domain[1] ? lo + hi - printed : printed;
  const slack = (hi - lo) * 1e-9;
  let step = 1;
  for (const t of rampThresholds(domain)) if (v >= t - slack) step++;
  return step as RampStep;
}

/** Whether a value lies below (-1), inside (0) or above (1) a range. */
export function offRange(value: number, range: readonly [number, number]): -1 | 0 | 1 {
  return value < range[0] ? -1 : value > range[1] ? 1 : 0;
}

/** A range with its lower end first, whichever way round it was given. */
export function orderedRange(range: readonly [number, number]): [number, number] {
  return range[0] <= range[1] ? [range[0], range[1]] : [range[1], range[0]];
}

type Rgb = readonly [number, number, number];

/** WCAG relative luminance of an sRGB colour (0 to 255 per channel). */
export function relativeLuminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two colours. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The text colour for a cell, by the cell's lightness: of the two inks, the
 * one with the higher contrast against it. The `--ramp-ink-N` tokens hold
 * this choice for each ramp step; tests/plot-kit.test.tsx checks they agree.
 */
export function inkFor<T extends Rgb>(cell: Rgb, inks: readonly [T, T]): T {
  return contrastRatio(inks[0], cell) >= contrastRatio(inks[1], cell) ? inks[0] : inks[1];
}

/** Two decimals by default, trailing zeros kept, so a column of cells lines up ("0.80"); never "-0.00". */
export function formatValue(value: number, digits = 2): string {
  const text = value.toFixed(digits);
  return Number(text) === 0 ? text.replace('-', '') : text;
}

/** One table row per cell: row label, column label, value (a plain cell gives its text). */
export function heatGridTable(data: HeatGridData): ChartTable {
  const plain = new Map((data.plain ?? []).map((p) => [`${p.row}:${p.column}`, p.text]));
  const rows: ChartCell[][] = [];
  data.rows.forEach((row, r) =>
    data.columns.forEach((column, c) => {
      const v = data.values[r]?.[c];
      rows.push([row, column, plain.get(`${r}:${c}`) ?? (isMissing(v) ? null : v)]);
    })
  );
  return {
    columns: [
      { label: data.rowTitle ?? 'Row' },
      { label: data.columnTitle ?? 'Column' },
      { label: data.valueTitle ?? 'Value', numeric: true },
    ],
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* Slice strip                                                         */
/* ------------------------------------------------------------------ */

/**
 * How a cell is drawn. The shape carries the meaning, not the colour:
 * `solid` a filled cell, `outline` a hollow cell, `hatch` a cell with
 * diagonal lines, `dot` a short grey bar with a dot above it.
 */
export type SliceMark = 'solid' | 'outline' | 'hatch' | 'dot';

export interface SliceStripCell {
  /** Position on the index axis (a slice number). */
  index: number;
  /** Default `solid`. */
  mark?: SliceMark;
  /** With a value the cell is a bar of that height on the row's value axis; without, it fills the row. */
  value?: number;
  /** What an `outline`, `hatch` or `dot` cell means, in words ("gap", "to check"): tooltip and table. */
  note?: string;
}

export interface SliceStripRow {
  id: string;
  label: string;
  /** Any CSS colour, drawn as a small square before the label (a label's colour in the viewer). */
  swatch?: string;
  /** Short text at the right end of the row ("2 gaps"). */
  note?: string;
  cells: SliceStripCell[];
}

/**
 * The number a slice is known by: one more than its index, as the viewer
 * counts ("78/154" is index 77). Indexes in the kit's data (`cells[].index`,
 * `range`, `current`, what `onSelect` gets) start at 0; what a person reads
 * (ticks, the playhead, tooltips, the table, the CSV) starts at 1.
 */
export function sliceNumber(index: number): number {
  return index + 1;
}

/** Words for the strip's axes, shared by the chart and its table. */
export interface SliceStripTitles {
  /** What a row is ("Label"). Table header only. */
  rowTitle?: string;
  /** What the index is. Default "Slice". */
  indexTitle?: string;
  /** Its plural in lower case, for notes ("1 column = 4 slices"). Default: `indexTitle` in lower case with an s. */
  indexPlural?: string;
  /** What a cell's value is ("Lowest overlap (Dice)"). */
  valueTitle?: string;
  /** The text for an index. Default: its slice number, `sliceNumber(index)`, so the first slice reads 1. */
  indexLabel?: (index: number) => string;
}

/**
 * One table row per cell the chart can draw: row label, slice number, value
 * (when any cell has one), note (when any has one). With `range`, cells
 * outside it are left out, as they are in the chart. A value that is not a
 * finite number is listed as missing.
 */
export function sliceStripTable(
  rows: readonly SliceStripRow[],
  titles: SliceStripTitles = {},
  range?: readonly [number, number]
): ChartTable {
  const [first, last] = range ? orderedRange(range) : [-Infinity, Infinity];
  const cells = rows.flatMap((r) =>
    r.cells
      .filter((c) => c.index >= first && c.index <= last)
      .sort((a, b) => a.index - b.index)
      .map((c) => ({ r, c }))
  );
  const hasValue = cells.some(({ c }) => c.value !== undefined);
  const hasNote = cells.some(({ c }) => c.note);
  const indexLabel = titles.indexLabel;
  return {
    columns: [
      { label: titles.rowTitle ?? 'Row' },
      { label: titles.indexTitle ?? 'Slice', numeric: true },
      ...(hasValue ? [{ label: titles.valueTitle ?? 'Value', numeric: true }] : []),
      ...(hasNote ? [{ label: 'Note' }] : []),
    ],
    rows: cells.map(({ r, c }) => [
      r.label,
      indexLabel ? indexLabel(c.index) : sliceNumber(c.index),
      ...(hasValue ? [isMissing(c.value) ? null : c.value] : []),
      ...(hasNote ? [c.note ?? ''] : []),
    ]),
  };
}

/** Which mark stands for a column of several cells: the one that most needs a look. */
const MARK_RANK: Record<SliceMark, number> = { solid: 0, dot: 1, hatch: 2, outline: 3 };

/** One drawn column of a strip row: a single cell, or several slices that share a few pixels. */
export interface SliceColumn {
  /** The column's place on the axis, counted from the first index in steps of `per`. */
  slot: number;
  /** First and last index the column covers. */
  from: number;
  to: number;
  /** The mark it is drawn with. Worst wins: hollow over hatched over dot over solid. */
  mark: SliceMark;
  /** The lowest (or highest) value among its cells, when any has one. */
  value?: number;
  /** The index a click or Enter goes to: the first one that has the column's mark. */
  pick: number;
  cells: SliceStripCell[];
  /**
   * Indexes of the column that have no cell although the row has cells before
   * and after them. Only worked out for columns of several indexes: there, a
   * hole would otherwise be lost among its neighbours.
   */
  absent: number[];
}

/** How many columns of `per` indexes the range from `first` to `last` has; what is left over joins the last one. */
export function sliceSlots(first: number, last: number, per: number): number {
  return Math.max(1, Math.floor((last - first + 1) / per));
}

/**
 * A row's cells as drawn columns of `per` indexes each. With `per` 1 every
 * cell is its own column, and an index without a cell has none: the track
 * shows through. With more, a column takes the mark that most needs a look,
 * so one hollow or hatched slice among many solid ones still shows; and an
 * index that has no cell, between the row's first and last cell, makes its
 * column hollow like a cell marked `outline` would (`absent` lists them).
 * `cells` must be sorted by index and lie inside the range that starts at
 * `first`. Give `last`, the range's last index, and the indexes left over at
 * the end join the last column, so no column is narrower than `per`.
 */
export function sliceColumns(
  cells: readonly SliceStripCell[],
  first: number,
  per: number,
  combine: 'lowest' | 'highest' = 'lowest',
  last?: number
): SliceColumn[] {
  const slots = last === undefined ? Infinity : sliceSlots(first, last, per);
  const slotOf = (index: number) => Math.min(slots - 1, Math.floor((index - first) / per));
  const column = (slot: number, mark: SliceMark, pick: number): SliceColumn => {
    const from = first + slot * per;
    return { slot, from, to: slot === slots - 1 ? last! : from + per - 1, mark, pick, cells: [], absent: [] };
  };
  const out: SliceColumn[] = [];
  let before: number | null = null;
  for (const cell of cells) {
    // The indexes skipped since the last cell: holes inside the run. They count only where slices share columns.
    for (let hole = (before ?? cell.index) + 1; per > 1 && hole < cell.index; hole++) {
      const slot = slotOf(hole);
      let col = out[out.length - 1];
      if (!col || col.slot !== slot) {
        col = column(slot, 'outline', hole);
        out.push(col);
      } else if (col.mark !== 'outline') {
        col.mark = 'outline';
        col.pick = hole;
      }
      col.absent.push(hole);
    }
    before = cell.index;
    const slot = slotOf(cell.index);
    const mark = cell.mark ?? 'solid';
    let col = out[out.length - 1];
    if (!col || col.slot !== slot) {
      col = column(slot, mark, cell.index);
      out.push(col);
    } else if (MARK_RANK[mark] > MARK_RANK[col.mark]) {
      col.mark = mark;
      col.pick = cell.index;
    }
    col.cells.push(cell);
    if (cell.value !== undefined) {
      col.value = col.value === undefined ? cell.value : combine === 'lowest' ? Math.min(col.value, cell.value) : Math.max(col.value, cell.value);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Dot strip                                                           */
/* ------------------------------------------------------------------ */

export interface DotStripPoint {
  id: string;
  /** What the point is (a case id). Tooltip and table. */
  label: string;
  value: number;
  /** Drawn as a hollow ring instead of a filled dot. */
  outlier?: boolean;
}

export interface DotStripRow {
  id: string;
  label: string;
  points: DotStripPoint[];
  /** A tick at this value. */
  median?: number;
  /** A thin bar from the first to the second value (10th to 90th percentile, say). */
  spread?: [number, number];
}

/** Words for the dot strip, shared by the chart and its table. */
export interface DotStripTitles {
  /** What a row is ("Label"). Table header only. */
  rowTitle?: string;
  /** What a dot is ("Case"). Legend and table header. */
  pointTitle?: string;
  /** Its plural in lower case, for the count at the end of a row ("21 cases"). Default: `pointTitle` in lower case with an s. */
  pointPlural?: string;
  /** The value with its unit ("Volume (mL)"). Axis title and table header. */
  valueTitle: string;
  /** What the thin bar spans ("10th to 90th percentile"). Legend and table header. */
  spreadTitle?: string;
  /** What the tick is, when it is not the median ("Mean difference"). Legend and table header. Default "Median". */
  medianTitle?: string;
  /** What a hollow ring means; say the rule ("Outlier (1.5 × IQR)"). Default "Outlier". */
  outlierTitle?: string;
  /** What a triangle at an end of the axis means. Default "Off scale". */
  offScaleTitle?: string;
}

/**
 * One table row per point: row label, point label, value; outlier, median and
 * spread columns when used. A value that is not a finite number is listed as missing.
 */
export function dotStripTable(rows: readonly DotStripRow[], titles: DotStripTitles): ChartTable {
  const hasOutlier = rows.some((r) => r.points.some((p) => p.outlier));
  const hasMedian = rows.some((r) => r.median !== undefined);
  const hasSpread = rows.some((r) => r.spread);
  const spread = titles.spreadTitle ?? 'Spread';
  return {
    columns: [
      { label: titles.rowTitle ?? 'Row' },
      { label: titles.pointTitle ?? 'Point' },
      { label: titles.valueTitle, numeric: true },
      ...(hasOutlier ? [{ label: titles.outlierTitle ?? 'Outlier' }] : []),
      ...(hasMedian ? [{ label: titles.medianTitle ?? 'Median', numeric: true }] : []),
      ...(hasSpread ? [{ label: `${spread}, low`, numeric: true }, { label: `${spread}, high`, numeric: true }] : []),
    ],
    rows: rows.flatMap((r) =>
      r.points.map((p) => [
        r.label,
        p.label,
        isMissing(p.value) ? null : p.value,
        ...(hasOutlier ? [p.outlier ? 'yes' : ''] : []),
        ...(hasMedian ? [isMissing(r.median) ? null : r.median] : []),
        ...(hasSpread ? [isMissing(r.spread?.[0]) ? null : r.spread[0], isMissing(r.spread?.[1]) ? null : r.spread[1]] : []),
      ])
    ),
  };
}

/** Where the lanes of a dot row lie, as offsets from its centre line: the middle first, then out, then between. */
const DOT_LANES: readonly number[] = [0, -8.5, 8.5, -4.25, 4.25];

/**
 * A lane for each dot of a row, so dots with close values do not hide each
 * other. `xs` are the dots' positions in px, lowest first. A dot takes the
 * first lane where the last dot is `crowd` px or more away; when no lane has
 * room, the one where the last dot is furthest, and of those the one with
 * the fewest dots. `covered` marks a dot that still lands within `same` px
 * of the dot before it in its lane. One pass.
 */
export function placeDots(
  xs: readonly number[],
  crowd: number,
  lanes: readonly number[] = DOT_LANES,
  same = 2.5
): { lane: number; covered: boolean }[] {
  const last = lanes.map(() => -Infinity);
  const held = lanes.map(() => 0);
  return xs.map((x) => {
    let pick = last.findIndex((at) => x - at >= crowd);
    if (pick < 0) {
      pick = 0;
      for (let l = 1; l < last.length; l++) {
        if (last[l]! < last[pick]! || (last[l] === last[pick] && held[l]! < held[pick]!)) pick = l;
      }
    }
    const covered = x - last[pick]! < same;
    last[pick] = x;
    held[pick]!++;
    return { lane: lanes[pick]!, covered };
  });
}

/**
 * The p-th quantile (p from 0 to 1) of the finite values, by linear
 * interpolation between the two nearest ranks: the same number numpy's
 * `quantile` and `percentile` give by default. NaN when there are no values.
 * Use it for a row's `median` (p = 0.5) and `spread`.
 */
export function quantile(values: readonly number[], p: number): number {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  const at = (sorted.length - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(at);
  const [a, b] = [sorted[lo]!, sorted[Math.min(sorted.length - 1, lo + 1)]!];
  const t = at - lo;
  // The two forms agree in exact arithmetic; each is the more accurate one near its end.
  return t >= 0.5 ? b - (b - a) * (1 - t) : a + (b - a) * t;
}

/* ------------------------------------------------------------------ */
/* Scales and layout                                                   */
/* ------------------------------------------------------------------ */

export type AxisScale = 'linear' | 'log';

/**
 * Maps a value in `domain` to a position in `range`. A log axis needs a
 * positive domain; a value at or below zero has no place on it and maps to
 * the low end. The charts mark such a value, and any value outside the
 * domain, as off scale rather than draw it as if it were there.
 */
export function axisScale(kind: AxisScale, domain: readonly [number, number], range: readonly [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const f = kind === 'log' ? (v: number) => Math.log10(Math.max(v, d0)) : (v: number) => v;
  const [a, b] = [f(d0), f(d1)];
  return (v: number) => r0 + (b === a ? 0.5 : (f(v) - a) / (b - a)) * (r1 - r0);
}

/** About `count` round tick values covering [lo, hi]. */
function niceTicks(lo: number, hi: number, count: number): number[] {
  const span = hi - lo || 1;
  const raw = span / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/**
 * Tick values inside the domain: round steps (linear) or 1, 2, 5 per decade
 * (log; decades only when there are many). `count` is about how many are
 * wanted; a linear axis always gets two or more, so a short axis still says
 * what its scale is.
 */
export function axisTicks(kind: AxisScale, domain: readonly [number, number], count = 5): number[] {
  const [lo, hi] = domain;
  if (kind === 'linear') {
    for (let n = count; ; n++) {
      const ticks = niceTicks(lo, hi, n).filter((t) => t >= lo - 1e-9 && t <= hi + 1e-9);
      if (ticks.length >= 2 || n >= count + 8) return ticks;
    }
  }
  const out: number[] = [];
  const decades = Math.log10(hi / lo);
  const mults = decades > 4 ? [1] : decades > 1.5 ? [1, 3] : [1, 2, 5];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const m of mults) {
      const t = Number((m * 10 ** e).toPrecision(12));
      if (t >= lo * (1 - 1e-9) && t <= hi * (1 + 1e-9)) out.push(t);
    }
  }
  return out;
}

/** A domain that covers the values with a little room; log domains stay positive. */
export function paddedDomain(values: readonly number[], kind: AxisScale): [number, number] {
  const finite = values.filter((v) => Number.isFinite(v) && (kind === 'linear' || v > 0));
  if (finite.length === 0) return kind === 'log' ? [1, 10] : [0, 1];
  const [lo, hi] = [minOf(finite), maxOf(finite)];
  if (kind === 'log') return lo === hi ? [lo / 2, hi * 2] : [lo / 1.25, hi * 1.25];
  const pad = lo === hi ? Math.abs(lo) * 0.1 || 1 : (hi - lo) * 0.05;
  return [lo >= 0 && lo - pad < 0 ? 0 : lo - pad, hi + pad];
}

/** A short tick label: up to 2 decimals, thousands as "12k", millions as "1.5M". */
export function tickLabel(v: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  if (Math.abs(v) >= 999_950) return `${Number((v / 1_000_000).toFixed(1))}M`;
  if (Math.abs(v) >= 10_000) return `${Number((v / 1000).toFixed(1))}k`;
  return String(Number(v.toFixed(Math.abs(v) < 1 ? 3 : 2)));
}

/** How wide a text is, in px, at a font size and weight. */
export type Measure = (text: string, fontPx: number, weight?: number) => number;

/**
 * Rough width of text in the UI face, in px (Inter averages about 0.56 em per
 * character). The charts measure real text in the browser
 * (src/lib/plots/measure.ts); this is what they fall back to where there is
 * no page, as on the server and in unit tests.
 */
export const textWidth: Measure = (text, fontPx) => Array.from(text).length * fontPx * 0.56;

/** The text as the pieces a reader sees as one character each, so a cut never splits an emoji or an accent. */
export function graphemes(text: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

/** The text, cut with an ellipsis when it would be wider than `maxPx`. */
export function fitLabel(text: string, maxPx: number, fontPx: number, measure: Measure = textWidth, weight?: number): string {
  if (measure(text, fontPx, weight) <= maxPx) return text;
  const parts = graphemes(text);
  const cut = (n: number) => `${parts.slice(0, n).join('').trimEnd()}…`;
  let [lo, hi] = [1, parts.length - 1];
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(cut(mid), fontPx, weight) <= maxPx) lo = mid;
    else hi = mid - 1;
  }
  return cut(Math.max(1, lo));
}

/** The text broken into lines no wider than `maxPx`, at spaces; a single word that is too wide is cut. */
export function wrapText(text: string, maxPx: number, fontPx: number, measure: Measure = textWidth): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (!line || measure(next, fontPx) <= maxPx) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => fitLabel(l, maxPx, fontPx, measure));
}

/**
 * Places for items of the given widths set in a row with `gap` between them,
 * starting a new line when the next would pass `maxPx`.
 */
export function flowItems(widths: readonly number[], maxPx: number, gap: number): { x: number; line: number }[] {
  let [x, line] = [0, 0];
  return widths.map((w) => {
    if (x > 0 && x + w > maxPx) {
      x = 0;
      line++;
    }
    const at = { x, line };
    x += w + gap;
    return at;
  });
}

/** The ticks whose labels fit side by side: a label that would touch the one before it is dropped. */
export function spacedTicks<T>(ticks: readonly T[], centre: (t: T) => number, width: (t: T) => number, air = 6): T[] {
  let edge = -Infinity;
  return ticks.filter((t) => {
    const half = width(t) / 2;
    if (centre(t) - half < edge + air) return false;
    edge = centre(t) + half;
    return true;
  });
}

/**
 * Path data for 45° hatch lines that stay inside the rectangle. The lines sit
 * on one grid for the whole drawing, so the hatching of two rectangles that
 * touch runs on from one into the other.
 */
export function hatchPath(x: number, y: number, w: number, h: number, gap = 4): string {
  const parts: string[] = [];
  const n = (v: number) => Number(v.toFixed(2));
  // A line is where (px - py) is a multiple of `gap`; `c` is its distance along the rectangle's edges.
  const first = (((y + h - x) % gap) + gap) % gap;
  for (let c = first; c < w + h; c += gap) {
    const u1 = Math.max(0, c - h);
    const u2 = Math.min(w, c);
    if (u2 - u1 < 0.5) continue;
    parts.push(`M${n(x + u1)} ${n(y + h - (c - u1))}L${n(x + u2)} ${n(y + h - (c - u2))}`);
  }
  return parts.join('');
}

/** A small triangle that points out of the plot: the mark for a value that is off the scale. */
export function offScalePath(cx: number, cy: number, towards: 'left' | 'right' | 'up' | 'down', size = 4): string {
  const s = size;
  if (towards === 'left') return `M${cx - s} ${cy}L${cx + s} ${cy - s}V${cy + s}Z`;
  if (towards === 'right') return `M${cx + s} ${cy}L${cx - s} ${cy - s}V${cy + s}Z`;
  if (towards === 'up') return `M${cx} ${cy - s}L${cx + s} ${cy + s}H${cx - s}Z`;
  return `M${cx} ${cy + s}L${cx + s} ${cy - s}H${cx - s}Z`;
}

/* ------------------------------------------------------------------ */
/* Tooltips                                                            */
/* ------------------------------------------------------------------ */

/** What a mark says on hover and on keyboard focus: the value first, then what it belongs to. */
export interface MarkTip {
  value: string;
  label: string;
  note?: string;
}

/** The same tooltip as one line, for a mark's accessible name. */
export function tipText(tip: MarkTip): string {
  return `${tip.label}: ${tip.value}${tip.note ? `, ${tip.note}` : ''}`;
}
