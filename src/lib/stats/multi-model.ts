/**
 * Multi-model comparison on the same cases (k models × N cases) and
 * between-dataset comparison — what a benchmarking platform reports when
 * more than two models or more than one data source are involved:
 *
 *  - Friedman χ² omnibus test (tie-corrected) + mean ranks (Demšar 2006)
 *  - Nemenyi critical difference for the mean-rank diagram
 *  - Pairwise Wilcoxon signed-rank with Holm step-down correction
 *  - Mann-Whitney U (unpaired) for dataset A vs dataset B of one model
 *
 * Pure, dependency-free; pinned against SciPy in tests/multi-model.test.ts.
 * Ported from the released line (v0.16.2). The Holm adjustment is the one the
 * paired t leaderboard already uses (./paired-t holmAdjust), not a second copy.
 */

import { ibeta, logGamma } from './corrected-tests';
import { normalTwoTailedP } from './normal';
import { wilcoxonSignedRank } from './paired-tests';
import { holmAdjust } from './paired-t';

/** Regularized lower incomplete gamma P(a, x). */
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  const gln = logGamma(a);
  if (x < a + 1) {
    let sum = 1 / a;
    let del = sum;
    let ap = a;
    for (let n = 0; n < 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-15) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - gln);
  }
  // continued fraction for Q, return 1 - Q
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - gln) * h;
}

/** Survival function of the χ² distribution. */
export function chi2Sf(x: number, df: number): number {
  return Math.max(0, Math.min(1, 1 - gammaP(df / 2, x / 2)));
}

/** Average ranks within one row (1 = smallest). */
function rankRow(row: readonly number[]): number[] {
  const idx = row.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(row.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const r = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) ranks[idx[t]![1]] = r;
    i = j + 1;
  }
  return ranks;
}

function validate(m: readonly (readonly number[])[]): number {
  if (m.length === 0) throw new Error('need at least one case');
  const k = m[0]!.length;
  for (const r of m) {
    if (r.length !== k) throw new Error('every case must have one score per model');
    if (r.some((v) => !Number.isFinite(v))) throw new Error('scores must be finite');
  }
  return k;
}

export interface FriedmanResult {
  statistic: number;
  df: number;
  pValue: number;
  /** Mean rank per model, 1 = best (highest score). */
  meanRanks: number[];
  n: number;
  k: number;
}

/** Friedman test on a cases × models matrix of "higher is better" scores. */
export function friedmanTest(matrix: readonly (readonly number[])[], higherIsBetter = true): FriedmanResult {
  const k = validate(matrix);
  const n = matrix.length;
  if (k < 2) throw new Error('need at least two models');
  const sums = new Array<number>(k).fill(0);
  let ties = 0;
  const bestSums = new Array<number>(k).fill(0);
  for (const row of matrix) {
    const r = rankRow(row);
    r.forEach((v, j) => (sums[j]! += v));
    const rb = rankRow(row.map((v) => (higherIsBetter ? -v : v)));
    rb.forEach((v, j) => (bestSums[j]! += v));
    const counts = new Map<number, number>();
    for (const v of row) counts.set(v, (counts.get(v) ?? 0) + 1);
    for (const t of counts.values()) ties += t ** 3 - t;
  }
  const ssbn = sums.reduce((s, v) => s + v * v, 0);
  let chi2 = (12 / (n * k * (k + 1))) * ssbn - 3 * n * (k + 1);
  const c = 1 - ties / (k * (k * k - 1) * n);
  chi2 = c > 0 ? chi2 / c : 0;
  return { statistic: chi2, df: k - 1, pValue: chi2Sf(chi2, k - 1), meanRanks: bestSums.map((s) => s / n), n, k };
}

export interface ImanDavenportResult {
  statistic: number;
  df1: number;
  df2: number;
  pValue: number;
}

/**
 * Iman-Davenport F from a Friedman result (Iman & Davenport 1980; Demšar 2006,
 * eq. 3): F = (N−1)χ² / (N(k−1) − χ²) on k−1 and (k−1)(N−1) degrees of freedom.
 * Less conservative than the χ² approximation, which Demšar recommends it over.
 */
export function imanDavenport(fr: FriedmanResult): ImanDavenportResult {
  const { statistic: chi2, n, k } = fr;
  const df1 = k - 1;
  const df2 = (k - 1) * (n - 1);
  const denom = n * (k - 1) - chi2;
  if (df2 <= 0) return { statistic: NaN, df1, df2, pValue: NaN };
  // Every case ranks the models the same way: F is infinite and its F-distribution p means nothing
  // (it read as p < 0.001 before the second review of #196); use friedmanExactP instead.
  if (denom <= 1e-12 * n * k) return { statistic: Infinity, df1, df2, pValue: NaN };
  const f = ((n - 1) * chi2) / denom;
  // P(F > f) = I_{df2/(df2 + df1·f)}(df2/2, df1/2)
  const pValue = f <= 0 ? 1 : ibeta(df2 / (df2 + df1 * f), df2 / 2, df1 / 2);
  return { statistic: f, df1, df2, pValue };
}

/** The omnibus test that gates the Nemenyi post-hoc (Demšar 2006), as the report and the page both read it. */
export interface FriedmanOmnibus {
  friedman: FriedmanResult;
  imanDavenport: ImanDavenportResult;
  /** Exact permutation p when it can be enumerated (./friedmanExactP), else null. */
  exactP: number | null;
  /** The p that decides: the exact one when there is one, else Iman-Davenport's (NaN when neither is estimable). */
  p: number;
  method: 'exact' | 'iman-davenport';
  /** Whether the omnibus test rejects at 0.05, so the Nemenyi post-hoc is applied. */
  rejects: boolean;
}

/** Friedman, Iman-Davenport and the exact permutation p of a cases × models matrix, and whether they reject. */
export function friedmanOmnibus(matrix: readonly (readonly number[])[], higherIsBetter = true): FriedmanOmnibus {
  const friedman = friedmanTest(matrix, higherIsBetter);
  const id = imanDavenport(friedman);
  const exactP = friedmanExactP(matrix);
  const p = exactP ?? id.pValue;
  return { friedman, imanDavenport: id, exactP, p, method: exactP !== null ? 'exact' : 'iman-davenport', rejects: p < 0.05 };
}

/** Most rank configurations {@link friedmanExactP} enumerates. */
const FRIEDMAN_EXACT_CAP = 1_000_000;

/**
 * Exact permutation p of the Friedman test: under the null each case's ranks
 * are permuted independently, so all (k!)^N configurations are equally likely;
 * p is the share whose Σ R_j² (the statistic up to constants, ties kept as
 * observed) is at least the observed one. When every case ranks the models
 * the same strict way (Iman-Davenport F = ∞), only the k! configurations with
 * all rows equal reach that maximum, so p = (k!)^(1−N) at any N. Otherwise
 * null when (k!)^N exceeds 10^6.
 */
export function friedmanExactP(matrix: readonly (readonly number[])[]): number | null {
  const k = validate(matrix);
  const n = matrix.length;
  let kFact = 1;
  for (let i = 2; i <= k; i++) kFact *= i;
  const ranked = matrix.map(rankRow);
  const first = ranked[0]!.join(',');
  // A tie lowers Σ R² below its maximum, so concordance needs distinct ranks.
  if (new Set(ranked[0]).size === k && ranked.every((r) => r.join(',') === first)) return kFact ** (1 - n);
  if (kFact ** n > FRIEDMAN_EXACT_CAP) return null;
  const perms: number[][] = [];
  const build = (prefix: number[], rest: number[]) => {
    if (!rest.length) perms.push(prefix);
    rest.forEach((v, i) => build([...prefix, v], [...rest.slice(0, i), ...rest.slice(i + 1)]));
  };
  build([], Array.from({ length: k }, (_, i) => i));
  // Doubled ranks keep average ranks of ties integer.
  const rows = ranked.map((r) => r.map((v) => Math.round(2 * v)));
  const observed = rows.reduce((acc, r) => acc.map((s, j) => s + r[j]!), new Array<number>(k).fill(0)).reduce((s, v) => s + v * v, 0);
  // Distribution of the column rank sums, row by row.
  let states = new Map<string, { sums: number[]; w: number }>([['', { sums: new Array<number>(k).fill(0), w: 1 }]]);
  for (const row of rows) {
    const next = new Map<string, { sums: number[]; w: number }>();
    for (const { sums, w } of states.values())
      for (const p of perms) {
        const s2 = sums.map((v, j) => v + row[p[j]!]!);
        const key = s2.join(',');
        const e = next.get(key);
        if (e) e.w += w;
        else next.set(key, { sums: s2, w });
      }
    states = next;
  }
  let hit = 0;
  for (const { sums, w } of states.values()) if (sums.reduce((s, v) => s + v * v, 0) >= observed - 1e-9) hit += w;
  return hit / kFact ** n;
}

/** Largest sample (pairs for the signed-rank test, each group for Mann-Whitney) given an exact p. */
const EXACT_MAX_N = 25;

/** Which null distribution a p-value comes from. */
export type PMethod = 'exact' | 'normal';

/** Values equal to 12 significant digits count as tied (so 0.91 − 0.85 and 0.94 − 0.88 tie). */
function hasTies(xs: readonly number[]): boolean {
  const seen = new Set<string>();
  for (const v of xs) {
    const k = v === 0 ? '0' : v.toPrecision(12);
    if (seen.has(k)) return true;
    seen.add(k);
  }
  return false;
}

/** Number of subsets of {1..n} with each rank sum s = 0..n(n+1)/2. */
function signedRankCounts(n: number): number[] {
  const max = (n * (n + 1)) / 2;
  const c = new Array<number>(max + 1).fill(0);
  c[0] = 1;
  for (let r = 1; r <= n; r++) for (let s = (r * (r + 1)) / 2; s >= r; s--) c[s]! += c[s - r]!;
  return c;
}

/**
 * Two-sided Wilcoxon signed-rank test on paired differences. Exact null
 * distribution (as R's wilcox.test and scipy.stats.wilcoxon) when there are no
 * zero differences, no tied |d| and at most {@link EXACT_MAX_N} pairs; otherwise
 * the normal approximation with tie and continuity correction (./paired-tests),
 * zeros dropped. Throws on a difference that is not a finite number.
 */
export function signedRankTest(d: readonly number[]): { pValue: number; method: PMethod } {
  if (d.some((v) => !Number.isFinite(v))) throw new RangeError('signed-rank differences must be finite numbers');
  const n = d.length;
  const abs = d.map((v) => Math.abs(v));
  if (n >= 1 && n <= EXACT_MAX_N && !d.some((v) => v === 0) && !hasTies(abs)) {
    const order = abs.map((v, i) => [v, i] as const).sort((x, y) => x[0] - y[0]);
    let rPlus = 0;
    order.forEach(([, i], r) => {
      if (d[i]! > 0) rPlus += r + 1;
    });
    const t = Math.min(rPlus, (n * (n + 1)) / 2 - rPlus);
    const c = signedRankCounts(n);
    let le = 0;
    for (let s = 0; s <= t; s++) le += c[s]!;
    return { pValue: Math.min(1, (2 * le) / 2 ** n), method: 'exact' };
  }
  // Normal approximation; p is capped at 1 for the Holm step.
  return { pValue: Math.min(1, wilcoxonSignedRank(d).pValue), method: 'normal' };
}

export interface PairwiseResult {
  a: string;
  b: string;
  /** mean(a − b) */
  meanDiff: number;
  pRaw: number;
  method: PMethod;
  /** Differences that are not zero: the n of the test (zero differences are dropped). */
  nonZero: number;
  pHolm: number;
  significant: boolean;
}

/** All-pairs Wilcoxon signed-rank on a cases × models matrix, Holm-corrected. */
export function pairwiseWilcoxonHolm(
  matrix: readonly (readonly number[])[],
  names: readonly string[],
  alpha = 0.05
): PairwiseResult[] {
  const k = validate(matrix);
  if (names.length !== k) throw new Error('one name per model column');
  const pairs: Omit<PairwiseResult, 'pHolm' | 'significant'>[] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const d = matrix.map((r) => r[i]! - r[j]!);
      const nonZero = d.filter((v) => v !== 0).length;
      const t = nonZero ? signedRankTest(d) : { pValue: 1, method: 'exact' as const };
      pairs.push({
        a: names[i]!,
        b: names[j]!,
        meanDiff: d.reduce((s, v) => s + v, 0) / d.length,
        pRaw: t.pValue,
        method: t.method,
        nonZero,
      });
    }
  }
  const adj = holmAdjust(pairs.map((p) => p.pRaw));
  return pairs.map((p, i) => ({ ...p, pHolm: adj[i]!, significant: adj[i]! < alpha }));
}

export interface MannWhitneyResult {
  statistic: number;
  pValue: number;
  method: PMethod;
  medianA: number;
  medianB: number;
  /** Rank-biserial effect size (−1..1), positive when A tends to be larger. */
  effectSize: number;
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Frequencies of U = 0..n1·n2 under the null: the coefficients of the Gaussian
 * binomial [n1+n2 choose n1]_q, built as ∏ (1 − q^(n2+i)) / (1 − q^i), i = 1..n1.
 */
function mannWhitneyCounts(n1: number, n2: number): number[] {
  const max = n1 * n2;
  const c = new Array<number>(max + 1).fill(0);
  c[0] = 1;
  for (let i = 1; i <= n1; i++) {
    const m = n2 + i;
    for (let u = max; u >= m; u--) c[u]! -= c[u - m]!;
    for (let u = i; u <= max; u++) c[u]! += c[u - i]!;
  }
  return c;
}

/**
 * Two-sided Mann-Whitney U. Exact null distribution (as R's wilcox.test and
 * scipy.stats.mannwhitneyu method="exact") when there are no ties and each group
 * has at most {@link EXACT_MAX_N} values; otherwise the normal approximation
 * with tie and continuity correction. Throws on a value that is not a finite number.
 */
export function mannWhitneyU(a: readonly number[], b: readonly number[]): MannWhitneyResult {
  const n1 = a.length;
  const n2 = b.length;
  if (!n1 || !n2) throw new Error('both samples need values');
  if ([...a, ...b].some((v) => !Number.isFinite(v))) throw new RangeError('Mann-Whitney values must be finite numbers');
  const ranks = rankRow([...a, ...b]);
  const r1 = ranks.slice(0, n1).reduce((s, v) => s + v, 0);
  const u1 = r1 - (n1 * (n1 + 1)) / 2;
  const counts = new Map<number, number>();
  for (const v of [...a, ...b]) counts.set(v, (counts.get(v) ?? 0) + 1);
  let tie = 0;
  for (const t of counts.values()) tie += t ** 3 - t;
  const n = n1 + n2;
  const mu = (n1 * n2) / 2;
  const sigma = Math.sqrt(((n1 * n2) / 12) * (n + 1 - tie / (n * (n - 1))));
  const u = Math.max(u1, n1 * n2 - u1);
  let pValue: number;
  let method: PMethod;
  if (n1 <= EXACT_MAX_N && n2 <= EXACT_MAX_N && !hasTies([...a, ...b])) {
    const c = mannWhitneyCounts(n1, n2);
    let ge = 0;
    for (let k = Math.round(u); k <= n1 * n2; k++) ge += c[k]!;
    let total = 0;
    for (const v of c) total += v;
    pValue = Math.min(1, (2 * ge) / total);
    method = 'exact';
  } else {
    const z = sigma === 0 ? 0 : Math.max(0, u - mu - 0.5) / sigma;
    pValue = sigma === 0 ? 1 : Math.min(1, normalTwoTailedP(z));
    method = 'normal';
  }
  return {
    statistic: u1,
    pValue,
    method,
    medianA: median(a),
    medianB: median(b),
    effectSize: (2 * u1) / (n1 * n2) - 1,
  };
}

// Studentized range / √2, α = 0.05 (Demšar 2006, Table 5a), k = 2..10.
const Q05 = [0, 0, 1.96, 2.343, 2.569, 2.728, 2.85, 2.949, 3.031, 3.102, 3.164];

/** Nemenyi critical difference of mean ranks at α = 0.05. */
export function nemenyiCriticalDifference(k: number, n: number): number {
  const q = Q05[k];
  if (!q) throw new Error('Nemenyi CD table covers k = 2..10 models');
  return q * Math.sqrt((k * (k + 1)) / (6 * n));
}
