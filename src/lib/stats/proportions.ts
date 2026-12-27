/**
 * Intervals for proportions and rates (#258 slice S1).
 *
 * - {@link wilsonInterval}: the Wilson score interval the app has used since
 *   Phase 2, moved here from benchmark/concordance.ts unchanged (same default
 *   z, same numbers). benchmark/concordance.ts re-exports it.
 * - {@link wilson}: the same interval for counts, with the level given as α.
 * - {@link newcombeDiff}: difference of two independent proportions, Newcombe
 *   1998a method 10 (hybrid score).
 * - {@link newcombePairedDiff}: difference of two paired proportions,
 *   Newcombe 1998b method 10 (score intervals, continuity-corrected φ).
 * - {@link poissonRate}: exact (Garwood) interval for a count of false alarms
 *   per unit of exposure: per exam, per slide or per mm² of tissue.
 *
 * Pure, no DOM. A proportion with an empty denominator is "not estimable":
 * every function returns NaN for it, never 0.
 */

import { normalQuantile } from './normal';
import { gammaP, gammaQ } from './gamma';

/** Two-sided z for 95% that the app has always used (kept so stored numbers do not move). */
const Z_95 = 1.959964;

/** Clamp `x` into the closed unit interval [0, 1]. */
function clamp01(x: number): number {
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

/**
 * Wilson score interval for `successes` out of `n` (default 95%). Returns
 * NaN bounds when n is 0. Shared by the monitoring analytics.
 */
export function wilsonInterval(
  successes: number,
  n: number,
  z = Z_95
): { low: number; high: number } {
  if (n <= 0) return { low: NaN, high: NaN };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const margin = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: clamp01(center - margin), high: clamp01(center + margin) };
}

/** A point estimate with a two-sided interval. All three are NaN when not estimable. */
export interface Interval {
  estimate: number;
  low: number;
  high: number;
}

const NOT_ESTIMABLE: Interval = Object.freeze({ estimate: NaN, low: NaN, high: NaN });

/** z = Φ⁻¹(1 − α/2) for a two-sided interval at level 1 − α. */
export function zForAlpha(alpha: number): number {
  if (!(alpha > 0 && alpha < 1)) throw new RangeError('alpha must be between 0 and 1.');
  return normalQuantile(1 - alpha / 2);
}

function checkCount(x: number, n: number, what: string): void {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`${what}: n must be a whole number ≥ 0.`);
  if (!Number.isInteger(x) || x < 0 || x > n)
    throw new RangeError(`${what}: x must be a whole number from 0 to n.`);
}

/**
 * Wilson score interval for x successes out of n at level 1 − α.
 * n = 0 is not estimable (NaN). x = 0 gives low = 0 and x = n gives high = 1.
 * Reference: statsmodels `proportion_confint(method='wilson')`.
 */
export function wilson(x: number, n: number, alpha = 0.05): Interval {
  checkCount(x, n, 'wilson');
  if (n === 0) return NOT_ESTIMABLE;
  const { low, high } = wilsonInterval(x, n, zForAlpha(alpha));
  // The closed-form bounds at x = 0 and x = n are 0 and 1 up to rounding; make them exact.
  return { estimate: x / n, low: x === 0 ? 0 : low, high: x === n ? 1 : high };
}

/**
 * Difference p₁ − p₂ of two independent proportions with Newcombe's hybrid
 * score interval (Newcombe 1998a, Stat Med 17:873, method 10):
 *   L = D − √((p₁ − l₁)² + (u₂ − p₂)²),  U = D + √((u₁ − p₁)² + (p₂ − l₂)²)
 * where (lᵢ, uᵢ) are the Wilson limits. Not estimable if either n is 0.
 * Reference: statsmodels `confint_proportions_2indep(method='newcomb')`.
 */
export function newcombeDiff(
  x1: number,
  n1: number,
  x2: number,
  n2: number,
  alpha = 0.05
): Interval {
  checkCount(x1, n1, 'newcombeDiff');
  checkCount(x2, n2, 'newcombeDiff');
  if (n1 === 0 || n2 === 0) return NOT_ESTIMABLE;
  const a = wilson(x1, n1, alpha);
  const b = wilson(x2, n2, alpha);
  const p1 = a.estimate;
  const p2 = b.estimate;
  const d = p1 - p2;
  const low = d - Math.hypot(p1 - a.low, b.high - p2);
  const high = d + Math.hypot(a.high - p1, p2 - b.low);
  return { estimate: d, low: Math.max(-1, low), high: Math.min(1, high) };
}

/**
 * Difference of two paired proportions with Newcombe's method 10 (Newcombe
 * 1998b, Stat Med 17:2635). The 2×2 table of pairs is
 *   a = both positive, b = first positive only, c = second positive only, d = both negative,
 * so p₁ = (a + b)/n, p₂ = (a + c)/n and D = (b − c)/n. φ is the 2×2 correlation
 * (ad − bc)/√((a+b)(c+d)(a+c)(b+d)), with ad − bc reduced to max(ad − bc − n/2, 0)
 * when it is positive, and φ = 0 when any margin is 0. Then
 *   L = D − √(dl₁² − 2φ·dl₁·du₂ + du₂²),  U = D + √(du₁² − 2φ·du₁·dl₂ + dl₂²)
 * with dl₁ = p₁ − l₁, du₁ = u₁ − p₁, dl₂ = p₂ − l₂, du₂ = u₂ − p₂ from the Wilson limits.
 * Not estimable when n = 0. Pinned to Newcombe 1998b Table III (method 10).
 */
export function newcombePairedDiff(
  a: number,
  b: number,
  c: number,
  d: number,
  alpha = 0.05
): Interval {
  for (const v of [a, b, c, d]) {
    if (!Number.isInteger(v) || v < 0)
      throw new RangeError('newcombePairedDiff: cell counts must be whole numbers ≥ 0.');
  }
  const n = a + b + c + d;
  if (n === 0) return NOT_ESTIMABLE;
  const w1 = wilson(a + b, n, alpha);
  const w2 = wilson(a + c, n, alpha);
  const p1 = w1.estimate;
  const p2 = w2.estimate;
  const diff = p1 - p2;
  const den = (a + b) * (c + d) * (a + c) * (b + d);
  let phi = 0;
  if (den > 0) {
    let num = a * d - b * c;
    if (num > 0) num = Math.max(num - n / 2, 0);
    phi = num / Math.sqrt(den);
  }
  const dl1 = p1 - w1.low;
  const du1 = w1.high - p1;
  const dl2 = p2 - w2.low;
  const du2 = w2.high - p2;
  const low = diff - Math.sqrt(Math.max(0, dl1 * dl1 - 2 * phi * dl1 * du2 + du2 * du2));
  const high = diff + Math.sqrt(Math.max(0, du1 * du1 - 2 * phi * du1 * dl2 + dl2 * dl2));
  return { estimate: diff, low: Math.max(-1, low), high: Math.min(1, high) };
}

/** Find x in [lo, hi] with f(x) = target for an increasing f, by bisection. */
function solveIncreasing(f: (x: number) => number, target: number, lo: number, hi: number): number {
  for (let i = 0; i < 400; i++) {
    const mid = 0.5 * (lo + hi);
    if (mid === lo || mid === hi) break;
    if (f(mid) < target) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Exact (Garwood) two-sided interval for a Poisson mean given an observed
 * count k: [χ²(α/2; 2k)/2, χ²(1 − α/2; 2k + 2)/2], with 0 as the lower limit
 * when k = 0. Reference: scipy.stats.chi2.ppf.
 */
export function poissonExact(k: number, alpha = 0.05): Interval {
  if (!Number.isInteger(k) || k < 0)
    throw new RangeError('poissonExact: k must be a whole number ≥ 0.');
  if (!(alpha > 0 && alpha < 1)) throw new RangeError('alpha must be between 0 and 1.');
  const tail = alpha / 2;
  // Upper limit U: P(X ≤ k | U) = α/2, i.e. Q(k + 1, U) = α/2. Q falls as U rises.
  let hi = k + 10;
  while (gammaQ(k + 1, hi) > tail) hi *= 2;
  const high = solveIncreasing((u) => -gammaQ(k + 1, u), -tail, 0, hi);
  // Lower limit L: P(X ≥ k | L) = α/2, i.e. P(k, L) = α/2.
  const low = k === 0 ? 0 : solveIncreasing((l) => gammaP(k, l), tail, 0, Math.max(k, high));
  return { estimate: k, low, high };
}

/** A false-alarm rate per unit of exposure, with its exact Poisson interval. */
export interface RateInterval extends Interval {
  count: number;
  exposure: number;
}

/**
 * False alarms per unit of exposure: count / exposure, where exposure is the
 * number of exams or slides, or the tissue area in mm² (rescale yourself for
 * "per 100 exams" or "per 2 mm²"). The interval is the Garwood exact Poisson
 * interval divided by the exposure. It assumes false alarms are independent
 * (Poisson); when they cluster within patients or slides it is too narrow, so
 * report the patient-cluster bootstrap of the same ratio as the primary interval.
 * Exposure 0 is not estimable.
 */
export function poissonRate(count: number, exposure: number, alpha = 0.05): RateInterval {
  if (!Number.isInteger(count) || count < 0)
    throw new RangeError('poissonRate: count must be a whole number ≥ 0.');
  if (!(exposure >= 0) || !Number.isFinite(exposure))
    throw new RangeError('poissonRate: exposure must be a finite number ≥ 0.');
  if (exposure === 0) return { ...NOT_ESTIMABLE, count, exposure };
  const k = poissonExact(count, alpha);
  return {
    estimate: count / exposure,
    low: k.low / exposure,
    high: k.high / exposure,
    count,
    exposure,
  };
}
