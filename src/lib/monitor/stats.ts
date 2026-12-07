/**
 * Statistical helpers used by monitoring that `src/lib/stats` does not
 * provide: chi-square survival and 2×k homogeneity test, two-sample
 * Kolmogorov–Smirnov with an exact p-value, population stability index (PSI),
 * pooled two-proportion z-test, and t-based mean intervals. Pure functions,
 * checked against SciPy/statsmodels reference values in tests.
 */

import { logGamma, studentTCdf } from '../stats/corrected-tests';
import { normalTwoTailedP } from '../stats/normal';

/** Regularised lower incomplete gamma P(a, x) (series / continued fraction). */
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const lnPre = -x + a * Math.log(x) - logGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    for (let n = 1; n < 1000; n++) {
      term *= x / (a + n);
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * 1e-16) break;
    }
    return sum * Math.exp(lnPre);
  }
  return 1 - gammaQContinuedFraction(a, x, lnPre);
}

/** Upper incomplete gamma Q(a, x) by Lentz's continued fraction (x ≥ a+1). */
function gammaQContinuedFraction(a: number, x: number, lnPre: number): number {
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return Math.exp(lnPre) * h;
}

/** Chi-square survival function P(X ≥ x) with `df` degrees of freedom. */
export function chi2Sf(x: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(x)) return NaN;
  if (x <= 0) return 1;
  const a = df / 2;
  const half = x / 2;
  if (half < a + 1) return 1 - gammaP(a, half);
  return gammaQContinuedFraction(a, half, -half + a * Math.log(half) - logGamma(a));
}

export interface ChiSquareResult {
  chi2: number;
  df: number;
  p: number;
}

/**
 * Pearson chi-square test of homogeneity for two count vectors over the same
 * categories (2×k table, no continuity correction, as
 * `scipy.stats.chi2_contingency(..., correction=False)`). Categories that are
 * empty in both rows are dropped. Returns p = 1 and df = 0 when fewer than two
 * categories remain.
 */
export function chiSquareHomogeneity(a: readonly number[], b: readonly number[]): ChiSquareResult {
  if (a.length !== b.length) throw new Error('chiSquareHomogeneity: count vectors differ in length');
  const cols: [number, number][] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i]! + b[i]! > 0) cols.push([a[i]!, b[i]!]);
  }
  const na = cols.reduce((s, c) => s + c[0], 0);
  const nb = cols.reduce((s, c) => s + c[1], 0);
  const n = na + nb;
  if (cols.length < 2 || na === 0 || nb === 0) return { chi2: 0, df: 0, p: 1 };
  let chi2 = 0;
  for (const [x, y] of cols) {
    const col = x + y;
    const ea = (na * col) / n;
    const eb = (nb * col) / n;
    chi2 += (x - ea) ** 2 / ea + (y - eb) ** 2 / eb;
  }
  const df = cols.length - 1;
  return { chi2, df, p: chi2Sf(chi2, df) };
}

/**
 * Asymptotic Kolmogorov distribution survival Q(x) = P(K > x), as
 * `scipy.stats.kstwobign.sf`.
 */
export function kolmogorovSf(x: number): number {
  if (x <= 0) return 1;
  if (x < 1) {
    // P(K ≤ x) = √(2π)/x · Σ exp(−(2k−1)²π²/(8x²)) converges fast for small x.
    let s = 0;
    for (let k = 1; k <= 20; k++) s += Math.exp(-((2 * k - 1) ** 2) * Math.PI ** 2 / (8 * x * x));
    return 1 - (Math.sqrt(2 * Math.PI) / x) * s;
  }
  let s = 0;
  for (let k = 1; k <= 100; k++) {
    const term = Math.exp(-2 * k * k * x * x);
    s += (k % 2 === 1 ? 1 : -1) * term;
    if (term < 1e-18) break;
  }
  return Math.min(1, Math.max(0, 2 * s));
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

export interface KsResult {
  /** Largest absolute difference between the two empirical CDFs. */
  d: number;
  p: number;
  method: 'exact' | 'asymptotic';
}

/** Largest m·n for which the exact lattice-path p-value is computed. */
const KS_EXACT_MAX_CELLS = 1_000_000;

/**
 * Two-sided two-sample Kolmogorov–Smirnov test. The p-value is exact (the
 * probability that a uniformly random lattice path from (0,0) to (m,n)
 * touches the band |i/m − j/n| ≥ D) when m·n ≤ 10⁶, matching
 * `scipy.stats.ks_2samp(method="exact")`; otherwise it uses the asymptotic
 * Kolmogorov distribution at √(mn/(m+n))·D.
 */
export function ksTwoSample(x: readonly number[], y: readonly number[]): KsResult {
  const xs = x.filter(Number.isFinite).slice().sort((p, q) => p - q);
  const ys = y.filter(Number.isFinite).slice().sort((p, q) => p - q);
  const m = xs.length;
  const n = ys.length;
  if (m === 0 || n === 0) return { d: NaN, p: NaN, method: 'exact' };
  let i = 0;
  let j = 0;
  let d = 0;
  while (i < m || j < n) {
    const v = Math.min(i < m ? xs[i]! : Infinity, j < n ? ys[j]! : Infinity);
    while (i < m && xs[i]! <= v) i++;
    while (j < n && ys[j]! <= v) j++;
    d = Math.max(d, Math.abs(i / m - j / n));
  }
  if (m * n > KS_EXACT_MAX_CELLS) {
    const en = (m * n) / (m + n);
    return { d, p: kolmogorovSf(Math.sqrt(en) * d), method: 'asymptotic' };
  }
  const g = gcd(m, n);
  const lcm = (m / g) * n;
  const h = Math.round(d * lcm);
  if (h === 0) return { d, p: 1, method: 'exact' };
  const stepX = n / g;
  const stepY = m / g;
  // Forward pass over the lattice; mass that first reaches the band exits.
  let cur = new Float64Array(n + 1);
  cur[0] = 1;
  let exit = 0;
  for (let a = 0; a <= m; a++) {
    const next = new Float64Array(n + 1);
    for (let b = 0; b <= n; b++) {
      const mass = cur[b]!;
      if (mass === 0) continue;
      if (Math.abs(a * stepX - b * stepY) >= h) {
        exit += mass;
        continue;
      }
      const rem = m - a + (n - b);
      if (rem === 0) continue;
      if (a < m) next[b]! += (mass * (m - a)) / rem;
      if (b < n) cur[b + 1]! += (mass * (n - b)) / rem;
    }
    cur = next;
  }
  return { d, p: Math.min(1, exit), method: 'exact' };
}

/**
 * Population stability index Σ (cᵢ − rᵢ)·ln(cᵢ/rᵢ) over matching bins of the
 * reference (r) and current (c) proportions. Zero proportions are replaced by
 * `eps` (default 1e-4) so a new or vanished bin gives a large, finite value.
 */
export function psi(ref: readonly number[], cur: readonly number[], eps = 1e-4): number {
  if (ref.length !== cur.length) throw new Error('psi: bin vectors differ in length');
  let s = 0;
  for (let i = 0; i < ref.length; i++) {
    const r = Math.max(ref[i]!, eps);
    const c = Math.max(cur[i]!, eps);
    s += (c - r) * Math.log(c / r);
  }
  return s;
}

/** PSI from raw counts (each vector normalised to proportions first). */
export function psiFromCounts(ref: readonly number[], cur: readonly number[], eps = 1e-4): number {
  const sr = ref.reduce((s, v) => s + v, 0);
  const sc = cur.reduce((s, v) => s + v, 0);
  if (sr === 0 || sc === 0) return NaN;
  return psi(
    ref.map((v) => v / sr),
    cur.map((v) => v / sc),
    eps,
  );
}

/**
 * PSI for a numeric variable: bins are the reference deciles (or `bins`
 * quantiles), shared by both windows.
 */
export function numericPsi(ref: readonly number[], cur: readonly number[], bins = 10): number {
  const r = ref.filter(Number.isFinite).slice().sort((a, b) => a - b);
  const c = cur.filter(Number.isFinite);
  if (r.length === 0 || c.length === 0) return NaN;
  const edges: number[] = [];
  for (let k = 1; k < bins; k++) {
    const e = r[Math.min(r.length - 1, Math.floor((k * r.length) / bins))]!;
    if (edges.length === 0 || e > edges[edges.length - 1]!) edges.push(e);
  }
  const bucket = (v: number): number => {
    let idx = 0;
    while (idx < edges.length && v >= edges[idx]!) idx++;
    return idx;
  };
  const rc = new Array<number>(edges.length + 1).fill(0);
  const cc = new Array<number>(edges.length + 1).fill(0);
  for (const v of r) rc[bucket(v)]!++;
  for (const v of c) cc[bucket(v)]!++;
  return psiFromCounts(rc, cc);
}

export interface TwoProportionResult {
  p1: number;
  p2: number;
  diff: number;
  z: number;
  p: number;
}

/**
 * Pooled two-proportion z-test of x1/n1 vs x2/n2 (as statsmodels
 * `proportions_ztest`). Returns NaN statistics when either n is 0 or the
 * pooled proportion is 0 or 1.
 */
export function twoProportionZ(x1: number, n1: number, x2: number, n2: number): TwoProportionResult {
  const p1 = n1 > 0 ? x1 / n1 : NaN;
  const p2 = n2 > 0 ? x2 / n2 : NaN;
  const pooled = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  const z = se > 0 && Number.isFinite(se) ? (p1 - p2) / se : NaN;
  return { p1, p2, diff: p1 - p2, z, p: Number.isFinite(z) ? normalTwoTailedP(z) : NaN };
}

/** Upper 97.5% quantile of Student's t (bisection on the CDF). */
export function tQuantile975(df: number): number {
  if (!(df > 0)) return NaN;
  let lo = 0;
  let hi = 1000;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (studentTCdf(mid, df) < 0.975) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface Estimate {
  estimate: number;
  low: number;
  high: number;
}

/** Sample mean with a two-sided 95% t interval (NaN bounds when n < 2). */
export function meanCI(values: readonly number[]): Estimate {
  const v = values.filter(Number.isFinite);
  const n = v.length;
  if (n === 0) return { estimate: NaN, low: NaN, high: NaN };
  const mean = v.reduce((s, x) => s + x, 0) / n;
  if (n < 2) return { estimate: mean, low: NaN, high: NaN };
  const sd = Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1));
  const half = tQuantile975(n - 1) * (sd / Math.sqrt(n));
  return { estimate: mean, low: mean - half, high: mean + half };
}
