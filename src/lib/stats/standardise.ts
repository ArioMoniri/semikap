/**
 * Direct standardisation of a proportion over case-mix strata, and the
 * Mantel-Haenszel risk difference with the Sato variance as a cross-check
 * (#258 slice S5; evaluation review §2.4; strict review T10).
 *
 * - {@link standardWeights}: w_k = N_k / N from the counts of a standard
 *   population (pooled over all sites, or one named site).
 * - {@link standardisedProportion}: P = Σ_k w_k · x_k / n_k, with the
 *   delta-method variance Σ_k w_k² · p̂_k (1 − p̂_k) / n_k and its Wald
 *   interval. The weights are fixed, so they add no variance.
 * - {@link standardisedDifference}: P_A − P_B of two sites standardised to the
 *   same weights, Var_A + Var_B.
 * - {@link mhRiskDifference}: the Mantel-Haenszel risk difference with the
 *   Sato (1989, Biometrics 45:1323) variance. Its weights n₁n₀/N come from
 *   the data, not from the plan, so it is a cross-check only.
 *
 * A stratum with weight above 0 and no units makes the standardised value not
 * estimable (NaN), and is named by index: it is never imputed or dropped. A
 * stratum one of two sites has no units in adds nothing to the Mantel-Haenszel
 * sums and is named too. Wald limits are clipped to [0, 1] for a proportion
 * and [−1, 1] for a difference.
 *
 * Pure, no DOM. Strata are summed in the order given; callers give them in
 * code-point order of their key, so the sums do not depend on input order.
 */

import { zForAlpha } from './proportions';

export interface StratumCount {
  /** Units with the outcome (true positives, for sensitivity). */
  x: number;
  /** Units in the denominator (reference positives, for sensitivity). */
  n: number;
}

export interface StandardisedValue {
  /** Σ w_k p̂_k; NaN when a stratum with weight above 0 is empty. */
  estimate: number;
  /** Delta-method standard error; NaN when not estimable. */
  se: number;
  /** Wald limits, clipped. NaN when not estimable. */
  low: number;
  high: number;
  /** Indices of strata with weight above 0 and no units. */
  emptyStrata: number[];
}

function checkCount(c: StratumCount, what: string): void {
  if (!Number.isInteger(c.n) || c.n < 0 || !Number.isInteger(c.x) || c.x < 0 || c.x > c.n)
    throw new RangeError(`${what}: each stratum needs whole numbers 0 ≤ x ≤ n.`);
}

/** The standard's weights: each stratum's count over the total. Refuses a total of 0. */
export function standardWeights(counts: readonly number[]): number[] {
  for (const n of counts)
    if (!Number.isFinite(n) || n < 0) throw new RangeError('standardWeights: counts must be finite and at least 0.');
  let total = 0;
  for (const n of counts) total += n;
  if (!(total > 0)) throw new RangeError('standardWeights: the standard population has no units.');
  return counts.map((n) => n / total);
}

function checkWeights(cells: readonly StratumCount[], weights: readonly number[], what: string): void {
  if (weights.length !== cells.length) throw new RangeError(`${what}: one weight per stratum.`);
  let s = 0;
  for (const w of weights) {
    if (!Number.isFinite(w) || w < 0) throw new RangeError(`${what}: weights must be finite and at least 0.`);
    s += w;
  }
  if (Math.abs(s - 1) > 1e-9) throw new RangeError(`${what}: weights must sum to 1.`);
  cells.forEach((c) => checkCount(c, what));
}

const clip = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Σ w_k p̂_k and its delta-method variance; NaN when a weighted stratum is empty. */
function sumOver(cells: readonly StratumCount[], weights: readonly number[]): { estimate: number; variance: number; emptyStrata: number[] } {
  const emptyStrata: number[] = [];
  cells.forEach((c, k) => {
    if (weights[k]! > 0 && c.n === 0) emptyStrata.push(k);
  });
  if (emptyStrata.length > 0) return { estimate: NaN, variance: NaN, emptyStrata };
  let estimate = 0;
  let variance = 0;
  for (let k = 0; k < cells.length; k++) {
    const w = weights[k]!;
    if (w === 0) continue;
    const { x, n } = cells[k]!;
    const p = x / n;
    estimate += w * p;
    variance += (w * w * p * (1 - p)) / n;
  }
  return { estimate, variance, emptyStrata };
}

/** The directly standardised proportion with its Wald (delta-method) interval at level 1 − α. */
export function standardisedProportion(cells: readonly StratumCount[], weights: readonly number[], alpha = 0.05): StandardisedValue {
  checkWeights(cells, weights, 'standardisedProportion');
  const z = zForAlpha(alpha);
  const s = sumOver(cells, weights);
  // One stratum of weight 1: exactly the crude proportion.
  const se = Math.sqrt(s.variance);
  return { estimate: s.estimate, se, low: clip(s.estimate - z * se, 0, 1), high: clip(s.estimate + z * se, 0, 1), emptyStrata: s.emptyStrata };
}

export interface StandardisedDifference {
  /** P_A − P_B; NaN when either is not estimable. */
  estimate: number;
  se: number;
  low: number;
  high: number;
  emptyStrataA: number[];
  emptyStrataB: number[];
}

/** P_A − P_B, both standardised to `weights`, with the Wald interval (Var_A + Var_B). */
export function standardisedDifference(
  a: readonly StratumCount[],
  b: readonly StratumCount[],
  weights: readonly number[],
  alpha = 0.05
): StandardisedDifference {
  checkWeights(a, weights, 'standardisedDifference');
  checkWeights(b, weights, 'standardisedDifference');
  const z = zForAlpha(alpha);
  const sa = sumOver(a, weights);
  const sb = sumOver(b, weights);
  const estimate = sa.estimate - sb.estimate;
  const se = Math.sqrt(sa.variance + sb.variance);
  return {
    estimate,
    se,
    low: clip(estimate - z * se, -1, 1),
    high: clip(estimate + z * se, -1, 1),
    emptyStrataA: sa.emptyStrata,
    emptyStrataB: sb.emptyStrata,
  };
}

export interface MhStratum {
  /** Outcomes and units of the first site (A) in this stratum. */
  a: number;
  n1: number;
  /** Outcomes and units of the second site (B) in this stratum. */
  c: number;
  n0: number;
}

export interface MhRiskDifference {
  /** RD_MH of A − B; NaN when no stratum has units from both sites. */
  estimate: number;
  /** Sato (1989) variance. */
  variance: number;
  low: number;
  high: number;
  /** Indices of the strata that entered the sums. */
  used: number[];
  /** Indices of strata where one site (or both) has no units: they add nothing. */
  oneSided: number[];
}

/**
 * Mantel-Haenszel risk difference p_A − p_B over strata, with the Sato
 * variance (evaluation review §2.4):
 *   RD = Σ (a n₀ − c n₁)/N ÷ Σ n₁n₀/N,
 *   Var = (RD·P + Q) / (Σ n₁n₀/N)², with
 *   P = Σ (n₁²c − n₀²a + n₁n₀(n₀ − n₁)/2)/N² and Q = Σ (a(n₀ − c) + c(n₁ − a))/(2N),
 * and the Wald interval at level 1 − α, clipped to [−1, 1].
 */
export function mhRiskDifference(strata: readonly MhStratum[], alpha = 0.05): MhRiskDifference {
  const z = zForAlpha(alpha);
  let num = 0;
  let den = 0;
  let P = 0;
  let Q = 0;
  const used: number[] = [];
  const oneSided: number[] = [];
  strata.forEach((s, k) => {
    checkCount({ x: s.a, n: s.n1 }, 'mhRiskDifference');
    checkCount({ x: s.c, n: s.n0 }, 'mhRiskDifference');
    if (s.n1 === 0 || s.n0 === 0) {
      oneSided.push(k);
      return;
    }
    used.push(k);
    const { a, n1, c, n0 } = s;
    const N = n1 + n0;
    num += (a * n0 - c * n1) / N;
    den += (n1 * n0) / N;
    P += (n1 * n1 * c - n0 * n0 * a + (n1 * n0 * (n0 - n1)) / 2) / (N * N);
    Q += (a * (n0 - c) + c * (n1 - a)) / (2 * N);
  });
  if (used.length === 0) return { estimate: NaN, variance: NaN, low: NaN, high: NaN, used, oneSided };
  const estimate = num / den;
  const variance = (estimate * P + Q) / (den * den);
  const se = Math.sqrt(variance);
  return { estimate, variance, low: clip(estimate - z * se, -1, 1), high: clip(estimate + z * se, -1, 1), used, oneSided };
}
