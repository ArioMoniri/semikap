/**
 * Reader agreement slice by slice: on which slices do the readers differ,
 * and which pair differs most there. Pure; runs in the page or in the
 * metrics worker.
 *
 * Slices. A slice is one plane of the readers' shared grid (x fastest, then
 * y, then z), cut across `axis` (0, 1 or 2 of that grid). Indexes start at
 * 0, as the chart kit stores them; people read `sliceNumber(index)`, from 1.
 * The grid is the masks' own: nothing here knows how a viewer turns or
 * orders the image on screen.
 *
 * Conventions (Dice is 2|A∩B| / (|A|+|B|) on the voxels of one slice):
 * - A pair where neither reader drew on the slice agrees by absence, as in
 *   `segmentationAgreement`; it is left out of the slice's lowest value.
 * - A pair where one reader drew and the other did not has Dice 0.
 * - A slice nobody drew on is absent from the result.
 * - A slice exactly one reader drew on is kept with `oneReader: true`; its
 *   lowest value is 0 (that reader against another), and charts show it as
 *   its own mark ("one reader only"), not as a bar of 0.
 * - With more than two readers a slice gets the lowest Dice over its pairs
 *   and the pair it came from; on a tie the first pair in reader order.
 * - "All labels" is, for each pair, the mean of its Dice over the labels
 *   either reader drew (as `pairMacro`, on the slice or on the whole
 *   volume), so the whole-volume "all labels" mean is the mean pairwise Dice
 *   the panel reports. With one label this is that label's Dice.
 *
 * The whole volume is read once, one slice at a time; for every slice the
 * work is one pass over that slice in every mask.
 */
import {
  formatValue,
  heatGridTable,
  sliceNumber,
  type ChartTable,
  type HeatGridData,
} from '../plots/kit';
import type { ReaderMask } from './segmentation';
import { maxOf } from '../stats/extent';

export type SliceAxis = 0 | 1 | 2;

/** One slice someone drew on. */
export interface SliceRow {
  /** Index along the axis, from 0. */
  slice: number;
  /** Readers who drew on the slice (the chosen label, or any label), in reader order. */
  drew: string[];
  /** Lowest Dice over the pairs where at least one reader drew; 0 when only one reader drew. */
  lowest: number;
  /** The pair `lowest` came from. */
  pair: [string, string];
  /** Exactly one reader drew on the slice. */
  oneReader: boolean;
}

/** The slices of one label (or of all labels together). */
export interface SliceTrack {
  /** Drawn slices, in index order. */
  rows: SliceRow[];
  /**
   * Whole-volume Dice averaged over the pairs where at least one reader drew:
   * for a label, `segmentationAgreement`'s mean for it; for all labels, the
   * mean of `pairMacro`'s values. NaN when nobody drew.
   */
  mean: number;
}

export interface SliceAgreementResult {
  readers: string[];
  axis: SliceAxis;
  /** Slices along the axis. */
  slices: number;
  /** Every label any reader used, sorted. */
  labels: number[];
  /** All labels together. */
  all: SliceTrack;
  /** Label value → its slices. */
  byLabel: Record<number, SliceTrack>;
}

const LABELS = 256;

/** Every slice of every label in one read of the volume. */
export function sliceAgreementAll(
  masks: readonly ReaderMask[],
  dims: readonly [number, number, number],
  axis: SliceAxis
): SliceAgreementResult {
  if (masks.length < 2) throw new Error('Agreement needs at least two readers.');
  const [nx, ny, nz] = dims;
  const size = nx * ny * nz;
  for (const m of masks) {
    if (m.mask.length !== size)
      throw new Error(`The mask of "${m.reader}" is not on the shared grid (${dims.join('×')}).`);
  }
  const readers = masks.map((m) => m.reader);
  const R = masks.length;
  const P = (R * (R - 1)) / 2;
  const pa: number[] = [];
  const pb: number[] = [];
  for (let a = 0; a < R; a++)
    for (let b = a + 1; b < R; b++) {
      pa.push(a);
      pb.push(b);
    }

  // A slice is `n2` lines of `n1` voxels: voxel (t, o) of slice k is base(k) + t·s1 + o·s2.
  const plane =
    axis === 2
      ? { slices: nz, n1: nx, s1: 1, n2: ny, s2: nx, step: nx * ny }
      : axis === 1
        ? { slices: ny, n1: nx, s1: 1, n2: nz, s2: nx * ny, step: nx }
        : { slices: nx, n1: ny, s1: nx, n2: nz, s2: nx * ny, step: 1 };

  const data = masks.map((m) => m.mask);
  const vals = new Int32Array(R);
  const cnt = new Uint32Array(R * LABELS);
  const inter = new Uint32Array(P * LABELS);
  const seen = new Uint8Array(LABELS);
  const totCnt = new Float64Array(R * LABELS);
  const totInter = new Float64Array(P * LABELS);
  const rowsAll: SliceRow[] = [];
  const rowsBy = new Map<number, SliceRow[]>();

  /** Dice of pair `p` from counts, or null when neither reader drew. */
  const diceOf = (a: number, b: number, both: number): number | null =>
    a + b === 0 ? null : (2 * both) / (a + b);
  /** Pair `p`'s Dice averaged over `labels` where either reader drew (as pairMacro), or null when neither drew any. */
  const macro = (
    p: number,
    labels: readonly number[],
    c: (r: number, v: number) => number,
    x: (p: number, v: number) => number
  ): number | null => {
    let sum = 0;
    let n = 0;
    for (const v of labels) {
      const d = diceOf(c(pa[p]!, v), c(pb[p]!, v), x(p, v));
      if (d === null) continue;
      sum += d;
      n++;
    }
    return n ? sum / n : null;
  };

  /** The slice's row from who drew and each pair's Dice (null: neither drew), or null when nobody drew. */
  const rowOf = (
    k: number,
    drewR: (r: number) => boolean,
    pairDice: (p: number) => number | null
  ): SliceRow | null => {
    const drew: string[] = [];
    for (let r = 0; r < R; r++) if (drewR(r)) drew.push(readers[r]!);
    if (drew.length === 0) return null;
    let lowest = Infinity;
    let at = 0;
    for (let p = 0; p < P; p++) {
      const d = pairDice(p);
      if (d === null) continue;
      if (d < lowest) {
        lowest = d;
        at = p;
      }
    }
    return {
      slice: k,
      drew,
      lowest,
      pair: [readers[pa[at]!]!, readers[pb[at]!]!],
      oneReader: drew.length === 1,
    };
  };

  /** Mean over the pairs that have a value. */
  const meanOver = (pairDice: (p: number) => number | null) => {
    let sum = 0;
    let n = 0;
    for (let p = 0; p < P; p++) {
      const d = pairDice(p);
      if (d === null) continue;
      sum += d;
      n++;
    }
    return n ? sum / n : NaN;
  };

  for (let k = 0; k < plane.slices; k++) {
    const touched: number[] = [];
    const base = k * plane.step;
    for (let o = 0; o < plane.n2; o++) {
      let i = base + o * plane.s2;
      for (let t = 0; t < plane.n1; t++, i += plane.s1) {
        // Most voxels are background in every mask: find that before anything is stored.
        let r0 = 0;
        while (r0 < R && data[r0]![i] === 0) r0++;
        if (r0 === R) continue;
        for (let r = 0; r < R; r++) vals[r] = data[r]![i]!;
        for (let r = 0; r < R; r++) {
          const v = vals[r]!;
          if (v === 0) continue;
          if (v < 0 || v >= LABELS)
            throw new Error(
              `"${readers[r]}" has label value ${v}; labels must be whole numbers from 1 to ${LABELS - 1}.`
            );
          cnt[r * LABELS + v]++;
          if (!seen[v]) {
            seen[v] = 1;
            touched.push(v);
          }
        }
        for (let p = 0; p < P; p++) {
          const v = vals[pa[p]!]!;
          if (v !== 0 && v === vals[pb[p]!]) inter[p * LABELS + v]++;
        }
      }
    }
    if (touched.length === 0) continue;
    touched.sort((a, b) => a - b);
    for (const v of touched) {
      for (let r = 0; r < R; r++) totCnt[r * LABELS + v]! += cnt[r * LABELS + v]!;
      for (let p = 0; p < P; p++) totInter[p * LABELS + v]! += inter[p * LABELS + v]!;
      const row = rowOf(
        k,
        (r) => cnt[r * LABELS + v]! > 0,
        (p) => diceOf(cnt[pa[p]! * LABELS + v]!, cnt[pb[p]! * LABELS + v]!, inter[p * LABELS + v]!)
      );
      if (row) {
        const list = rowsBy.get(v) ?? [];
        list.push(row);
        rowsBy.set(v, list);
      }
    }
    const all = rowOf(
      k,
      (r) => touched.some((v) => cnt[r * LABELS + v]! > 0),
      (p) =>
        macro(
          p,
          touched,
          (r, v) => cnt[r * LABELS + v]!,
          (q, v) => inter[q * LABELS + v]!
        )
    );
    if (all) rowsAll.push(all);
    // Clear only what this slice used.
    for (const v of touched) {
      seen[v] = 0;
      for (let r = 0; r < R; r++) cnt[r * LABELS + v] = 0;
      for (let p = 0; p < P; p++) inter[p * LABELS + v] = 0;
    }
  }

  const labels = [...rowsBy.keys()].sort((a, b) => a - b);
  const byLabel: Record<number, SliceTrack> = {};
  for (const v of labels) {
    byLabel[v] = {
      rows: rowsBy.get(v)!,
      mean: meanOver((p) =>
        diceOf(
          totCnt[pa[p]! * LABELS + v]!,
          totCnt[pb[p]! * LABELS + v]!,
          totInter[p * LABELS + v]!
        )
      ),
    };
  }
  return {
    readers,
    axis,
    slices: plane.slices,
    labels,
    all: {
      rows: rowsAll,
      mean: meanOver((p) =>
        macro(
          p,
          labels,
          (r, v) => totCnt[r * LABELS + v]!,
          (q, v) => totInter[q * LABELS + v]!
        )
      ),
    },
    byLabel,
  };
}

/**
 * Per drawn slice along `axis`: who drew, the lowest pairwise Dice and its
 * pair, for one label or (without `label`) all labels together. Slices
 * nobody drew on are absent.
 */
export function sliceAgreement(
  masks: readonly ReaderMask[],
  dims: readonly [number, number, number],
  axis: SliceAxis,
  label?: number
): SliceRow[] {
  const r = sliceAgreementAll(masks, dims, axis);
  return label === undefined ? r.all.rows : (r.byLabel[label]?.rows ?? []);
}

/** A run of slices with the lowest agreement. */
export interface LowestRange {
  /** First and last index, from 0. */
  from: number;
  to: number;
  /** The lowest value in the run, and its pair. */
  value: number;
  pair: [string, string];
}

/**
 * Where agreement is lowest: the worst slice drawn by two or more readers,
 * widened over its neighbours (next index, also drawn by two or more) while
 * they stay under the whole-volume mean. When no slice is under the mean,
 * the run is the worst slice and its neighbours with the same value. Slices
 * drawn by one reader only are not part of a run; they are counted apart.
 * Null when no slice was drawn by two readers.
 */
export function lowestRange(track: SliceTrack): LowestRange | null {
  const rows = track.rows.filter((r) => !r.oneReader);
  if (rows.length === 0) return null;
  let w = 0;
  for (let i = 1; i < rows.length; i++) if (rows[i]!.lowest < rows[w]!.lowest - 1e-12) w = i;
  const worst = rows[w]!;
  const dips = Number.isFinite(track.mean) && worst.lowest < track.mean - 1e-12;
  const inRun = (r: SliceRow) =>
    dips ? r.lowest < track.mean - 1e-12 : Math.abs(r.lowest - worst.lowest) <= 1e-12;
  let a = w;
  while (a > 0 && rows[a - 1]!.slice === rows[a]!.slice - 1 && inRun(rows[a - 1]!)) a--;
  let b = w;
  while (b < rows.length - 1 && rows[b + 1]!.slice === rows[b]!.slice + 1 && inRun(rows[b + 1]!))
    b++;
  return { from: rows[a]!.slice, to: rows[b]!.slice, value: worst.lowest, pair: worst.pair };
}

/** "slice 7" or "slices 7 to 12", numbered from 1. */
function sliceSpan(from: number, to: number): string {
  return from === to
    ? `slice ${sliceNumber(from)}`
    : `slices ${sliceNumber(from)} to ${sliceNumber(to)}`;
}

/** A pair as people read it. */
export const pairText = (pair: readonly [string, string]) => `${pair[0]} and ${pair[1]}`;

/** The words a slice drawn by one reader carries in the chart and the table. */
export const ONE_READER = 'one reader only';

/** The table behind the strip: slice, readers who drew, lowest Dice, pair, note. */
export function sliceTable(track: SliceTrack): ChartTable {
  return {
    columns: [
      { label: 'Slice', numeric: true },
      { label: 'Readers who drew' },
      { label: 'Lowest Dice', numeric: true },
      { label: 'Pair' },
      { label: 'Note' },
    ],
    rows: track.rows.map((r) => [
      sliceNumber(r.slice),
      r.drew.join('; '),
      r.lowest,
      pairText(r.pair),
      r.oneReader ? ONE_READER : '',
    ]),
  };
}

/**
 * The pair grid's table: reader, other reader, mean Dice. The diagonal (a
 * reader with itself) has no value: empty in the CSV, "–" in the table view.
 */
export function pairGridTable(data: HeatGridData): ChartTable {
  return heatGridTable({ ...data, plain: undefined });
}

/** Readers at or under this many get a grid; more get a ranked table of pairs. */
export const GRID_READERS = 8;

export type PairView =
  | { kind: 'grid'; data: HeatGridData }
  | { kind: 'ranked'; pairs: Array<{ a: string; b: string; value: number }> };

/**
 * The reader-by-reader view of `pairMacro`'s values (mean pairwise Dice over
 * the labels either reader drew): a symmetric grid with the reader itself on
 * the diagonal, or, above {@link GRID_READERS} readers, the pairs ranked from
 * the lowest. A pair with nothing drawn by either reader has no value.
 */
export function pairView(
  readers: readonly string[],
  pairs: ReadonlyArray<{ a: string; b: string; value: number }>
): PairView {
  if (readers.length > GRID_READERS) {
    return {
      kind: 'ranked',
      pairs: [...pairs].sort(
        (x, y) => x.value - y.value || readers.indexOf(x.a) - readers.indexOf(y.a)
      ),
    };
  }
  const at = new Map(readers.map((r, i) => [r, i]));
  const values: (number | null)[][] = readers.map(() => readers.map(() => null));
  for (const p of pairs) {
    const [i, j] = [at.get(p.a), at.get(p.b)];
    if (i === undefined || j === undefined) continue;
    values[i]![j] = p.value;
    values[j]![i] = p.value;
  }
  return {
    kind: 'grid',
    data: {
      rows: [...readers],
      columns: [...readers],
      values,
      rowTitle: 'Reader',
      columnTitle: 'Other reader',
      valueTitle: 'Mean Dice',
      plain: readers.map((_, i) => ({
        row: i,
        column: i,
        text: MISSING_SELF,
        note: 'same reader',
      })),
    },
  };
}

const MISSING_SELF = '–';

/**
 * Each reader's mean over its pairs, lowest first: the first is the reader
 * who agrees least with the others. Readers with no pair value are left out.
 */
export function readerMeans(
  readers: readonly string[],
  pairs: ReadonlyArray<{ a: string; b: string; value: number }>
) {
  return readers
    .map((r) => {
      const mine = pairs.filter((p) => p.a === r || p.b === r).map((p) => p.value);
      return {
        reader: r,
        mean: mine.length ? mine.reduce((s, v) => s + v, 0) / mine.length : NaN,
        pairs: mine.length,
      };
    })
    .filter((m) => m.pairs > 0)
    .sort((x, y) => x.mean - y.mean || readers.indexOf(x.reader) - readers.indexOf(y.reader));
}

/** The collapsed row's words for a track: where agreement is lowest, and how many slices only one reader drew. */
export function trackSummary(track: SliceTrack): string {
  const one = track.rows.filter((r) => r.oneReader).length;
  const range = lowestRange(track);
  const parts: string[] = [];
  if (range)
    parts.push(
      `lowest on ${sliceSpan(range.from, range.to)} (Dice ${formatValue(range.value)}, ${pairText(range.pair)})`
    );
  else if (track.rows.length) parts.push('no slice drawn by two readers');
  else parts.push('nothing drawn');
  if (one) parts.push(`${one} ${one === 1 ? 'slice' : 'slices'} drawn by ${ONE_READER}`);
  return parts.join('; ');
}

/**
 * What the grid's third axis (k) is closest to in the patient: its direction
 * is the last row of the row-major `direction`. Null when the direction is
 * unknown. Only names the axis; the slice numbers stay the grid's own.
 */
export function sliceOrientation(
  direction: readonly number[] | undefined
): 'axial' | 'coronal' | 'sagittal' | null {
  if (!direction || direction.length < 9) return null;
  const k = direction.slice(6, 9).map(Math.abs);
  if (!k.every(Number.isFinite) || maxOf(k) === 0) return null;
  const major = k.indexOf(maxOf(k));
  return major === 0 ? 'sagittal' : major === 1 ? 'coronal' : 'axial';
}

/** The collapsed row's short words: where agreement is lowest. */
export function rowSummary(track: SliceTrack): string {
  const range = lowestRange(track);
  if (range) return `lowest on ${sliceSpan(range.from, range.to)}`;
  return track.rows.length ? 'no slice drawn by two readers' : 'nothing drawn';
}
