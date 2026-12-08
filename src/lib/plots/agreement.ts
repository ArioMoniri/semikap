/**
 * Agreement plots for segmentation volumes (doc §5).
 *
 * Provides Bland-Altman analysis and Pearson volume correlation over paired
 * reference/predicted measurements (e.g. lesion or organ volumes in mL). All
 * functions are pure — no DOM, network, or global state.
 *
 * Convention: for each pair the difference is `pred - ref` and the plotting
 * abscissa is the pair mean `(ref + pred) / 2`.
 */

/** A single reference/prediction measurement pair (e.g. volume in mL). */
export interface Pair {
  ref: number;
  pred: number;
}

/** Bland-Altman summary: per-pair points plus bias and 95% limits of agreement. */
export interface BlandAltman {
  points: { mean: number; diff: number }[];
  bias: number;
  sdDiff: number;
  loaLow: number;
  loaHigh: number;
}

const LOA_Z = 1.96;

/**
 * Compute a Bland-Altman summary: diff = pred-ref, mean = (ref+pred)/2, bias =
 * mean(diff), sdDiff = sample SD (n-1), LoA = bias ± 1.96·sdDiff.
 */
export function blandAltman(pairs: readonly Pair[]): BlandAltman {
  const n = pairs.length;
  const points = pairs.map((p) => ({
    mean: (p.ref + p.pred) / 2,
    diff: p.pred - p.ref,
  }));

  if (n === 0) {
    return { points, bias: NaN, sdDiff: NaN, loaLow: NaN, loaHigh: NaN };
  }

  let sum = 0;
  for (let i = 0; i < n; i++) sum += points[i]!.diff;
  const bias = sum / n;

  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = points[i]!.diff - bias;
    sq += d * d;
  }
  const sdDiff = n < 2 ? NaN : Math.sqrt(sq / (n - 1));

  return {
    points,
    bias,
    sdDiff,
    loaLow: bias - LOA_Z * sdDiff,
    loaHigh: bias + LOA_Z * sdDiff,
  };
}

/**
 * Pearson correlation coefficient of `ref` vs `pred`; NaN if fewer than two
 * pairs or either side has zero variance.
 */
export function pearson(pairs: readonly Pair[]): number {
  const n = pairs.length;
  if (n < 2) return NaN;

  let sumRef = 0;
  let sumPred = 0;
  for (let i = 0; i < n; i++) {
    sumRef += pairs[i]!.ref;
    sumPred += pairs[i]!.pred;
  }
  const meanRef = sumRef / n;
  const meanPred = sumPred / n;

  let cov = 0;
  let varRef = 0;
  let varPred = 0;
  for (let i = 0; i < n; i++) {
    const dr = pairs[i]!.ref - meanRef;
    const dp = pairs[i]!.pred - meanPred;
    cov += dr * dp;
    varRef += dr * dr;
    varPred += dp * dp;
  }

  if (varRef === 0 || varPred === 0) return NaN;
  return cov / Math.sqrt(varRef * varPred);
}

/** Voxel counts and, on newer records, volumes in mL of one scored label. */
export interface VolumeSource {
  refVoxels: number;
  predVoxels: number;
  refVolumeMl?: number;
  predVolumeMl?: number;
}

/**
 * Reference/prediction pairs for volume agreement. Volumes in mL when every
 * label with finite counts carries them, otherwise voxel counts, so one plot
 * never mixes units. Imported (metric-only) labels have NaN counts and are dropped.
 */
export function volumePairs(labels: readonly VolumeSource[]): { unit: 'mL' | 'voxels'; pairs: Pair[] } {
  const usable = labels.filter((s) => Number.isFinite(s.refVoxels) && Number.isFinite(s.predVoxels));
  const inMl =
    usable.length > 0 && usable.every((s) => Number.isFinite(s.refVolumeMl) && Number.isFinite(s.predVolumeMl));
  return inMl
    ? { unit: 'mL', pairs: usable.map((s) => ({ ref: s.refVolumeMl!, pred: s.predVolumeMl! })) }
    : { unit: 'voxels', pairs: usable.map((s) => ({ ref: s.refVoxels, pred: s.predVoxels })) };
}
