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
}

/** The table behind a chart: what "Show as table" lists and "Download data (CSV)" writes. */
export interface ChartTable {
  columns: ChartColumn[];
  rows: ChartCell[][];
}

/** A number as the table view shows it: `digits` decimals at most, trailing zeros dropped. */
export function formatCell(value: ChartCell, digits = 3): string {
  if (value === null) return '';
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toFixed(digits)));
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
  /** `values[row][column]`; null draws an empty outlined cell. */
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

/** Which of the five ramp steps a value falls in: equal bins over the domain, ends clamped. */
export function rampStep(value: number, domain: readonly [number, number] = [0, 1]): RampStep {
  const [lo, hi] = domain;
  const t = hi > lo ? (value - lo) / (hi - lo) : 0;
  const step = Math.floor(Math.min(1, Math.max(0, t)) * 5) + 1;
  return Math.min(5, step) as RampStep;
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

/** Two decimals, trailing zeros kept, so a column of cells lines up ("0.80"). */
export function formatValue(value: number): string {
  return value.toFixed(2);
}

/** One table row per cell: row label, column label, value (a plain cell gives its text). */
export function heatGridTable(data: HeatGridData): ChartTable {
  const plain = new Map((data.plain ?? []).map((p) => [`${p.row}:${p.column}`, p.text]));
  const rows: ChartCell[][] = [];
  data.rows.forEach((row, r) =>
    data.columns.forEach((column, c) => {
      rows.push([row, column, plain.get(`${r}:${c}`) ?? data.values[r]?.[c] ?? null]);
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

/** Words for the strip's axes, shared by the chart and its table. */
export interface SliceStripTitles {
  /** What a row is ("Label"). Table header only. */
  rowTitle?: string;
  /** What the index is. Default "Slice". */
  indexTitle?: string;
  /** What a cell's value is ("Lowest overlap (Dice)"). */
  valueTitle?: string;
  /** The text for an index. Default: the number itself. */
  indexLabel?: (index: number) => string;
}

/** One table row per drawn cell: row label, index, value (when any cell has one), note (when any has one). */
export function sliceStripTable(rows: readonly SliceStripRow[], titles: SliceStripTitles = {}): ChartTable {
  const cells = rows.flatMap((r) => r.cells.map((c) => ({ r, c })));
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
    rows: cells
      .slice()
      .sort((a, b) => rows.indexOf(a.r) - rows.indexOf(b.r) || a.c.index - b.c.index)
      .map(({ r, c }) => [
        r.label,
        indexLabel ? indexLabel(c.index) : c.index,
        ...(hasValue ? [c.value ?? null] : []),
        ...(hasNote ? [c.note ?? ''] : []),
      ]),
  };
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
  /** The value with its unit ("Volume (mL)"). Axis title and table header. */
  valueTitle: string;
  /** What the thin bar spans ("10th to 90th percentile"). Legend and table header. */
  spreadTitle?: string;
  /** What a hollow ring means. Default "Outlier". */
  outlierTitle?: string;
}

/** One table row per dot: row label, point label, value; outlier, median and spread columns when used. */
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
      ...(hasMedian ? [{ label: 'Median', numeric: true }] : []),
      ...(hasSpread ? [{ label: `${spread}, low`, numeric: true }, { label: `${spread}, high`, numeric: true }] : []),
    ],
    rows: rows.flatMap((r) =>
      r.points.map((p) => [
        r.label,
        p.label,
        p.value,
        ...(hasOutlier ? [p.outlier ? 'yes' : ''] : []),
        ...(hasMedian ? [r.median ?? null] : []),
        ...(hasSpread ? [r.spread?.[0] ?? null, r.spread?.[1] ?? null] : []),
      ])
    ),
  };
}

/* ------------------------------------------------------------------ */
/* Scales and layout                                                   */
/* ------------------------------------------------------------------ */

export type AxisScale = 'linear' | 'log';

/** Maps a value in `domain` to a position in `range`; log needs a positive domain and clamps below it. */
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

/** Tick values inside the domain: round steps (linear) or 1, 2, 5 per decade (log; decades only when there are many). */
export function axisTicks(kind: AxisScale, domain: readonly [number, number], count = 5): number[] {
  const [lo, hi] = domain;
  if (kind === 'linear') return niceTicks(lo, hi, count).filter((t) => t >= lo - 1e-9 && t <= hi + 1e-9);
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
  const [lo, hi] = [Math.min(...finite), Math.max(...finite)];
  if (kind === 'log') return lo === hi ? [lo / 2, hi * 2] : [lo / 1.25, hi * 1.25];
  const pad = lo === hi ? Math.abs(lo) * 0.1 || 1 : (hi - lo) * 0.05;
  return [lo >= 0 && lo - pad < 0 ? 0 : lo - pad, hi + pad];
}

/** A short tick label: up to 2 decimals, thousands as "12k". */
export function tickLabel(v: number): string {
  if (Math.abs(v) < 1e-12) return '0';
  if (Math.abs(v) >= 10_000) return `${Number((v / 1000).toFixed(1))}k`;
  return String(Number(v.toFixed(Math.abs(v) < 1 ? 3 : 2)));
}

/** Rough width of text in the UI face, in px (Inter averages about 0.56 em per character). */
export function textWidth(text: string, fontPx: number): number {
  return text.length * fontPx * 0.56;
}

/** The text, cut with an ellipsis when it would be wider than `maxPx`. */
export function fitLabel(text: string, maxPx: number, fontPx: number): string {
  if (textWidth(text, fontPx) <= maxPx) return text;
  const keep = Math.max(1, Math.floor(maxPx / (fontPx * 0.56)) - 1);
  return `${text.slice(0, keep).trimEnd()}…`;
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
