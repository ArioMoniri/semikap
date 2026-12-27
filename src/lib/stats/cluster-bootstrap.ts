/**
 * Generic patient-cluster bootstrap for ratio estimators (#258 slice S1).
 *
 * Units (exams, slides) from the same patient are not independent, so the
 * bootstrap resamples whole patients: K patients drawn with replacement out of
 * K, all their units enter together, and the statistic is recomputed from the
 * pooled sums. Sensitivity is ΣTP / Σ(reference positive), not the mean of
 * per-patient sensitivities; false alarms per mm² is ΣFP / Σ(tissue area).
 *
 * Rules:
 * - Seeded (mulberry32), so the same data and seed give the same interval.
 * - Order-independent: patients are taken in code-point order of their NFC
 *   ids, and each patient's values are summed in sorted order, so shuffled
 *   rows give the identical interval.
 * - Optional strata (for example site): patients are resampled within each
 *   stratum, keeping its patient count.
 * - A draw whose statistic is not a finite number (for example no reference
 *   positives drawn, 0/0) is degenerate: it is dropped and counted.
 * - Percentile interval with the nearest-rank convention of paired-tests.ts.
 * - A bootstrap p-value of 0 is reported as "below 1/(valid draws)".
 * - Fewer than 2 patients is not estimable; fewer than MIN_RELIABLE_CLUSTERS
 *   gives the #259 warning.
 */

import { byCodePoint } from '../plan/canonical';
import { fewClustersNote, mulberry32 } from './paired-tests';

/** Share of degenerate draws above which the interval is flagged. */
export const MAX_DEGENERATE_FRACTION = 0.01;

export interface ClusterBootstrapOptions<T> {
  /** Patient (cluster) id of a unit. Must be non-empty; give a unit without a patient its own id. */
  clusterOf: (row: T) => string;
  /** Optional stratum of a unit, for example the site. All units of one patient must share it. */
  stratumOf?: (row: T) => string;
  /** Number of bootstrap draws (default 2000). */
  B?: number;
  /** PRNG seed, a whole number (stored with the result). */
  seed: number;
  /** Two-sided level 1 − α (default 0.05). */
  alpha?: number;
  /** If given, a two-sided bootstrap p-value for "statistic = nullValue" is reported. */
  nullValue?: number;
}

export interface ClusterBootstrapStat {
  /** The statistic on the data as observed. NaN when not estimable. */
  estimate: number;
  /** Percentile limits. NaN when not estimable. */
  low: number;
  high: number;
  alpha: number;
  B: number;
  seed: number;
  prng: 'mulberry32';
  /** Units (rows) and patients (clusters) used. */
  units: number;
  clusters: number;
  /** Number of strata, or null when unstratified. */
  strata: number | null;
  /** Draws with a finite statistic, and draws dropped as degenerate. */
  validDraws: number;
  degenerateDraws: number;
  degenerateFraction: number;
  /**
   * Two-sided bootstrap p-value against `nullValue`, or null when none was asked.
   * When no valid draw falls on the other side, this is 1/validDraws and `pBelow` is true:
   * read it as "p < 1/validDraws".
   */
  pValue: number | null;
  pBelow: boolean;
  estimable: boolean;
  /** Why the result is not estimable, or null. */
  reason: string | null;
  /** Notes to show next to the interval (few patients, degenerate draws, a single-value interval). */
  warnings: string[];
}

interface Cluster {
  stratum: string;
  sums: number[];
  units: number;
}

/** Sum each component of the given vectors, adding values in ascending order. */
function sortedSums(vectors: readonly (readonly number[])[], width: number): number[] {
  const out = new Array<number>(width).fill(0);
  for (let j = 0; j < width; j++) {
    const col = vectors.map((v) => v[j]!).sort((x, y) => x - y);
    let s = 0;
    for (const v of col) s += v;
    out[j] = s;
  }
  return out;
}

/**
 * Patient-cluster bootstrap of any statistic of pooled sums.
 *
 * @param rows the units.
 * @param components the numbers a unit adds to the pooled sums, for example
 *   `[tp, positive]`. Every unit must give the same number of components.
 * @param statistic the estimator from the pooled sums, for example `s => s[0] / s[1]`.
 *   Return NaN (or any non-finite number) when it is undefined for a draw.
 */
export function clusterBootstrap<T>(
  rows: readonly T[],
  components: (row: T) => readonly number[],
  statistic: (sums: readonly number[]) => number,
  opts: ClusterBootstrapOptions<T>
): ClusterBootstrapStat {
  const B = opts.B ?? 2000;
  const alpha = opts.alpha ?? 0.05;
  if (!Number.isInteger(B) || B < 1)
    throw new RangeError('clusterBootstrap: B must be a whole number ≥ 1.');
  if (!Number.isInteger(opts.seed))
    throw new RangeError('clusterBootstrap: seed must be a whole number.');
  if (!(alpha > 0 && alpha < 1))
    throw new RangeError('clusterBootstrap: alpha must be between 0 and 1.');

  // Group units by patient.
  const byCluster = new Map<string, { stratum: string; vectors: (readonly number[])[] }>();
  let width = -1;
  for (const row of rows) {
    const raw = opts.clusterOf(row);
    if (typeof raw !== 'string' || raw === '') {
      throw new Error(
        'clusterBootstrap: every unit needs a patient id. Give a unit without one its own id.'
      );
    }
    const id = raw.normalize('NFC');
    const stratum = opts.stratumOf ? opts.stratumOf(row).normalize('NFC') : '';
    const v = components(row);
    if (width < 0) width = v.length;
    if (v.length !== width || width === 0)
      throw new Error('clusterBootstrap: every unit must give the same number of components.');
    for (const x of v)
      if (!Number.isFinite(x))
        throw new Error('clusterBootstrap: components must be finite numbers.');
    const c = byCluster.get(id);
    if (!c) byCluster.set(id, { stratum, vectors: [v] });
    else {
      if (c.stratum !== stratum)
        throw new Error('clusterBootstrap: one patient has units in two strata.');
      c.vectors.push(v);
    }
  }
  const ids = [...byCluster.keys()].sort(byCodePoint);
  const clusters: Cluster[] = ids.map((id) => {
    const c = byCluster.get(id)!;
    return { stratum: c.stratum, sums: sortedSums(c.vectors, width), units: c.vectors.length };
  });
  const k = clusters.length;

  const strataNames = opts.stratumOf
    ? [...new Set(clusters.map((c) => c.stratum))].sort(byCodePoint)
    : null;
  const groups: Cluster[][] = strataNames
    ? strataNames.map((s) => clusters.filter((c) => c.stratum === s))
    : [clusters];

  const warnings: string[] = [];
  const base = {
    alpha,
    B,
    seed: opts.seed,
    prng: 'mulberry32' as const,
    units: rows.length,
    clusters: k,
    strata: strataNames ? strataNames.length : null,
  };
  const notEstimable = (
    reason: string,
    estimate = NaN,
    extra: Partial<ClusterBootstrapStat> = {}
  ): ClusterBootstrapStat => ({
    ...base,
    estimate,
    low: NaN,
    high: NaN,
    validDraws: 0,
    degenerateDraws: 0,
    degenerateFraction: 0,
    pValue: null,
    pBelow: false,
    estimable: false,
    reason,
    warnings,
    ...extra,
  });

  if (k === 0) return notEstimable('Not estimable: no patients.');
  if (k === 1)
    return notEstimable('Not estimable: one patient. A patient-level bootstrap needs at least 2.');
  const few = fewClustersNote(k);
  if (few) warnings.push(few);
  if (groups.some((g) => g.length === 1)) {
    warnings.push('A stratum has only one patient, so it adds no spread to the interval.');
  }

  const observed = statistic(
    sortedSums(
      clusters.map((c) => c.sums),
      width
    )
  );
  if (!Number.isFinite(observed))
    return notEstimable('Not estimable: the denominator is 0 in the data.');

  const rng = mulberry32(opts.seed);
  const values: number[] = [];
  let degenerate = 0;
  const acc = new Array<number>(width);
  for (let b = 0; b < B; b++) {
    acc.fill(0);
    for (const g of groups) {
      const m = g.length;
      for (let j = 0; j < m; j++) {
        const s = g[(rng() * m) | 0]!.sums;
        for (let t = 0; t < width; t++) acc[t]! += s[t]!;
      }
    }
    const v = statistic(acc);
    if (Number.isFinite(v)) values.push(v);
    else degenerate++;
  }
  const valid = values.length;
  const degenerateFraction = degenerate / B;
  if (valid === 0) {
    return notEstimable('Not estimable: every bootstrap draw had a zero denominator.', observed, {
      degenerateDraws: degenerate,
      degenerateFraction,
    });
  }
  if (degenerateFraction > MAX_DEGENERATE_FRACTION) {
    warnings.push(
      `${degenerate} of ${B} bootstrap draws had a zero denominator and were left out: too few patients in the denominator for a reliable interval.`
    );
  }

  let pValue: number | null = null;
  let pBelow = false;
  if (opts.nullValue !== undefined) {
    let leq = 0;
    let geq = 0;
    for (const v of values) {
      if (v <= opts.nullValue) leq++;
      if (v >= opts.nullValue) geq++;
    }
    pValue = Math.min(1, (2 * Math.min(leq, geq)) / valid);
    if (pValue === 0) {
      pValue = 1 / valid;
      pBelow = true;
    }
  }

  values.sort((x, y) => x - y);
  const q = (p: number): number =>
    values[Math.min(valid - 1, Math.max(0, Math.round(p * (valid - 1))))]!;
  const low = q(alpha / 2);
  const high = q(1 - alpha / 2);
  if (low === high) {
    warnings.push(
      'Every bootstrap draw gave the same value, so this interval has no width. Show the Wilson interval beside it.'
    );
  }
  return {
    ...base,
    estimate: observed,
    low,
    high,
    validDraws: valid,
    degenerateDraws: degenerate,
    degenerateFraction,
    pValue,
    pBelow,
    estimable: true,
    reason: null,
    warnings,
  };
}

/**
 * Patient-cluster bootstrap of a ratio of sums Σnumerator / Σdenominator,
 * for example sensitivity (ΣTP / Σpositives), specificity, false alarms per
 * exam (ΣFP / Σ1) or per mm² (ΣFP / Σarea). A draw with Σdenominator = 0 is degenerate.
 */
export function clusterRatioBootstrap<T>(
  rows: readonly T[],
  numerator: (row: T) => number,
  denominator: (row: T) => number,
  opts: ClusterBootstrapOptions<T>
): ClusterBootstrapStat {
  return clusterBootstrap(
    rows,
    (r) => [numerator(r), denominator(r)],
    (s) => (s[1]! === 0 ? NaN : s[0]! / s[1]!),
    opts
  );
}
