/**
 * Agreement between two or more readers' segmentations of the same case:
 * for every label, every pair of readers, a list of pair metrics (Dice and
 * IoU by default), with the mean, minimum and maximum over pairs, and each
 * reader's volume of the label.
 *
 * The metric list is open: a {@link PairMetric} takes two binary masks of
 * one label on a shared grid and returns a number, so surface distances
 * (HD95, ASSD) can be added to {@link DEFAULT_PAIR_METRICS} or passed per
 * call without changing this module.
 *
 * Masks must share one grid (x fastest, then y, then z). A pair in which
 * neither reader drew the label agrees by absence (Dice 1, as in
 * src/lib/metrics/segmentation.ts); such pairs are counted but left out of
 * the mean, minimum and maximum, which describe the pairs that drew
 * something. Pure.
 */
import { confusionCounts } from '../metrics/segmentation';
import { maxOf, minOf } from '../stats/extent';

export interface PairGrid {
  dims: readonly [number, number, number];
  /** Voxel size in mm. */
  spacing: readonly [number, number, number];
}

export interface PairMetric {
  id: string;
  label: string;
  /** True for overlap scores, false for distances. */
  higherIsBetter: boolean;
  /** Two binary (0/1) masks of one label on the same grid. */
  compute(a: Uint8Array, b: Uint8Array, grid: PairGrid): number;
}

const overlap = (a: Uint8Array, b: Uint8Array) => {
  const { tp, fp, fn } = confusionCounts(a, b);
  return { tp, fp, fn, empty: tp + fp + fn === 0 };
};

export const DICE: PairMetric = {
  id: 'dice',
  label: 'Dice',
  higherIsBetter: true,
  compute(a, b) {
    const { tp, fp, fn, empty } = overlap(a, b);
    return empty ? 1 : (2 * tp) / (2 * tp + fp + fn);
  },
};

export const IOU: PairMetric = {
  id: 'iou',
  label: 'IoU',
  higherIsBetter: true,
  compute(a, b) {
    const { tp, fp, fn, empty } = overlap(a, b);
    return empty ? 1 : tp / (tp + fp + fn);
  },
};

/** The pair metrics used when a call names none. */
export const DEFAULT_PAIR_METRICS: readonly PairMetric[] = [DICE, IOU];

export interface ReaderMask {
  reader: string;
  /** Label values on the shared grid; 0 is background. */
  mask: ArrayLike<number>;
}

export interface PairValues {
  a: string;
  b: string;
  /** Metric id → value. */
  values: Record<string, number>;
  /** Neither reader drew the label. */
  bothEmpty: boolean;
}

export interface Spread {
  mean: number;
  min: number;
  max: number;
  /** Pairs the spread is over (pairs where at least one reader drew the label). */
  n: number;
}

export interface LabelAgreement {
  label: number;
  pairs: PairValues[];
  /** Metric id → spread over pairs. */
  summary: Record<string, Spread>;
  /** Reader → volume of the label in mL. */
  volumesMl: Record<string, number>;
}

export interface SegmentationAgreement {
  readers: string[];
  metrics: Array<{ id: string; label: string; higherIsBetter: boolean }>;
  labels: LabelAgreement[];
}

/** Mean, minimum and maximum of finite values (NaN when there are none). */
export function spread(values: readonly number[]): Spread {
  const v = values.filter(Number.isFinite);
  if (v.length === 0) return { mean: NaN, min: NaN, max: NaN, n: 0 };
  return { mean: v.reduce((s, x) => s + x, 0) / v.length, min: minOf(v), max: maxOf(v), n: v.length };
}

/** Every label value any reader used, sorted. */
function labelsIn(readers: readonly ReaderMask[]): number[] {
  const set = new Set<number>();
  for (const r of readers) for (let i = 0; i < r.mask.length; i++) if (r.mask[i] !== 0) set.add(r.mask[i]!);
  return [...set].sort((a, b) => a - b);
}

/** Pairwise agreement per label between two or more readers' masks on one grid. */
export function segmentationAgreement(
  readers: readonly ReaderMask[],
  grid: PairGrid,
  opts: { labels?: readonly number[]; metrics?: readonly PairMetric[] } = {}
): SegmentationAgreement {
  if (readers.length < 2) throw new Error('Agreement needs at least two readers.');
  const size = grid.dims[0] * grid.dims[1] * grid.dims[2];
  for (const r of readers) {
    if (r.mask.length !== size) throw new Error(`The mask of "${r.reader}" is not on the shared grid (${grid.dims.join('×')}).`);
  }
  const names = readers.map((r) => r.reader);
  if (new Set(names).size !== names.length) throw new Error('Each reader needs a distinct name.');
  const metrics = opts.metrics ?? DEFAULT_PAIR_METRICS;
  const labels = opts.labels ?? labelsIn(readers);
  const voxelMl = (grid.spacing[0] * grid.spacing[1] * grid.spacing[2]) / 1000;

  const out: LabelAgreement[] = [];
  for (const label of labels) {
    const bins = readers.map((r) => {
      const b = new Uint8Array(size);
      for (let i = 0; i < size; i++) if (r.mask[i] === label) b[i] = 1;
      return b;
    });
    const counts = bins.map((b) => b.reduce((s, x) => s + x, 0));
    const pairs: PairValues[] = [];
    for (let i = 0; i < readers.length; i++) {
      for (let j = i + 1; j < readers.length; j++) {
        const values: Record<string, number> = {};
        for (const m of metrics) values[m.id] = m.compute(bins[i]!, bins[j]!, grid);
        pairs.push({ a: names[i]!, b: names[j]!, values, bothEmpty: counts[i] === 0 && counts[j] === 0 });
      }
    }
    const drawn = pairs.filter((p) => !p.bothEmpty);
    const summary: Record<string, Spread> = {};
    for (const m of metrics) summary[m.id] = spread(drawn.map((p) => p.values[m.id]!));
    const volumesMl: Record<string, number> = {};
    names.forEach((n, i) => (volumesMl[n] = counts[i]! * voxelMl));
    out.push({ label, pairs, summary, volumesMl });
  }
  return { readers: names, metrics: metrics.map(({ id, label, higherIsBetter }) => ({ id, label, higherIsBetter })), labels: out };
}

/**
 * Per pair of readers, one value of a metric averaged over the labels either
 * reader drew (a macro average, as the benchmark's mean Dice).
 */
export function pairMacro(agreement: SegmentationAgreement, metricId = 'dice'): Array<{ a: string; b: string; value: number }> {
  const byPair = new Map<string, { a: string; b: string; sum: number; n: number }>();
  for (const l of agreement.labels) {
    for (const p of l.pairs) {
      if (p.bothEmpty) continue;
      const key = `${p.a}\u0000${p.b}`;
      const e = byPair.get(key) ?? { a: p.a, b: p.b, sum: 0, n: 0 };
      e.sum += p.values[metricId]!;
      e.n++;
      byPair.set(key, e);
    }
  }
  return [...byPair.values()].map((e) => ({ a: e.a, b: e.b, value: e.sum / e.n }));
}
