/**
 * Additional paired model-comparison tests (complement the corrected t-tests):
 *  - McNemar's test        — paired binary correct/incorrect on the same cases.
 *  - Wilcoxon signed-rank  — non-parametric paired test (normal approximation).
 *  - Permutation (sign-flip) test — exact for small n, seeded Monte-Carlo otherwise.
 *  - Bootstrap CI          — percentile CI + p-value for a mean paired difference.
 *
 * Pure + deterministic (permutation/bootstrap take a fixed seed). No dependencies.
 */

import { normalTwoTailedP } from './normal';
import { logGamma } from './corrected-tests';

// --- seeded PRNG (mulberry32) for reproducible resampling and sampling ---
/** Seeded uniform [0, 1) generator (mulberry32); the same seed gives the same sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- McNemar --------------------------------------------------------------

export interface McNemarResult {
  b: number; // A correct, B wrong
  c: number; // A wrong, B correct
  chi2: number; // with continuity correction
  pValueChi2: number;
  pValueExact: number;
  /**
   * The p used for `significant`: the exact binomial p, unless `method: 'auto'`
   * was asked for and there are 25 or more discordant pairs (then chi²).
   */
  pValue: number;
  /** Which p `pValue` is. */
  method: 'exact' | 'chi-squared';
  significant: boolean;
  alpha: number;
}

function logChoose(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/** Two-sided exact binomial p for k successes of `n` at p=0.5 (McNemar exact). */
function binomTwoSidedHalf(k: number, n: number): number {
  if (n === 0) return 1;
  let tail = 0;
  const kk = Math.min(k, n - k);
  for (let i = 0; i <= kk; i++) tail += Math.exp(logChoose(n, i) + n * Math.log(0.5));
  return Math.min(1, 2 * tail);
}

/**
 * McNemar's test on two binary correctness vectors (1 = correct). Exact by
 * default, for any number of discordant pairs (the exact binomial is valid at
 * every size and cheap here). `method: 'auto'` keeps the older rule: exact
 * below 25 discordant pairs, continuity-corrected chi² from 25.
 */
export function mcNemarTest(
  correctA: readonly number[],
  correctB: readonly number[],
  alpha = 0.05,
  opts: { method?: 'exact' | 'auto' } = {},
): McNemarResult {
  if (correctA.length !== correctB.length) throw new Error('mcNemarTest: vectors must be equal length.');
  if (correctA.length === 0) throw new Error('mcNemarTest: empty input.');
  let b = 0;
  let c = 0;
  for (let i = 0; i < correctA.length; i++) {
    const a = correctA[i] ? 1 : 0;
    const bb = correctB[i] ? 1 : 0;
    if (a === 1 && bb === 0) b++;
    else if (a === 0 && bb === 1) c++;
  }
  const nDisc = b + c;
  const chi2 = nDisc === 0 ? 0 : (Math.abs(b - c) - 1) ** 2 / nDisc;
  const pValueChi2 = nDisc === 0 ? 1 : normalTwoTailedP(Math.sqrt(chi2));
  const pValueExact = binomTwoSidedHalf(Math.min(b, c), nDisc);
  const method = opts.method === 'auto' && nDisc >= 25 ? 'chi-squared' : 'exact';
  const pValue = method === 'exact' ? pValueExact : pValueChi2;
  return { b, c, chi2, pValueChi2, pValueExact, pValue, method, significant: pValue < alpha, alpha };
}

/**
 * Exact McNemar on paired sensitivity and paired specificity, run separately:
 * on reference-positive cases "correct" is a positive call, on reference-negative
 * cases it is no call. `b` counts cases only A got right, `c` only B. A class
 * with no cases gives null.
 *
 * @param labels reference label per case (1 positive, 0 negative).
 * @param callA model A's call per case (1 positive, 0 negative); same for callB.
 */
export function mcNemarSensSpec(
  labels: readonly number[],
  callA: readonly number[],
  callB: readonly number[],
  alpha = 0.05,
): { sensitivity: McNemarResult | null; specificity: McNemarResult | null } {
  if (labels.length !== callA.length || labels.length !== callB.length) {
    throw new Error('mcNemarSensSpec: labels and both call vectors must be the same length.');
  }
  const pos: [number[], number[]] = [[], []];
  const neg: [number[], number[]] = [[], []];
  for (let i = 0; i < labels.length; i++) {
    const a = callA[i] ? 1 : 0;
    const b = callB[i] ? 1 : 0;
    if (labels[i] === 1) {
      pos[0].push(a);
      pos[1].push(b);
    } else if (labels[i] === 0) {
      neg[0].push(1 - a);
      neg[1].push(1 - b);
    } else throw new Error('mcNemarSensSpec: labels must be 0 or 1.');
  }
  const run = ([a, b]: [number[], number[]]) => (a.length === 0 ? null : mcNemarTest(a, b, alpha, { method: 'exact' }));
  return { sensitivity: run(pos), specificity: run(neg) };
}

/** num / 2^n as a double, for a non-negative bigint `num`, without overflow or underflow on the way. */
function overPow2(num: bigint, n: number): number {
  const bits = num === 0n ? 0 : num.toString(2).length;
  const shift = Math.max(0, bits - 64);
  let v = Number(num >> BigInt(shift));
  let e = shift - n;
  // Scale in steps so no intermediate power of two overflows or underflows.
  while (e < -1000) {
    v *= 2 ** -1000;
    e += 1000;
  }
  while (e > 1000) {
    v *= 2 ** 1000;
    e -= 1000;
  }
  return v * 2 ** e;
}

/**
 * Two-sided mid-p of the exact McNemar test (Fagerland, Lydersen & Laake 2013):
 * min(1, 2·P(X ≤ k) − P(X = k)) for X ~ Binomial(b + c, ½) and k = min(b, c),
 * computed with exact whole-number arithmetic, so every JavaScript engine gives
 * the same double. A secondary value next to the exact p (medical review P5);
 * b + c = 0 gives 1. Reference: SciPy `2·binom.cdf(k, n, .5) − binom.pmf(k, n, .5)`.
 */
export function mcNemarMidP(b: number, c: number): number {
  if (!Number.isInteger(b) || !Number.isInteger(c) || b < 0 || c < 0) throw new RangeError('mcNemarMidP: b and c must be whole numbers ≥ 0.');
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let term = 1n; // C(n, 0)
  let tail = 0n;
  for (let i = 0; i <= k; i++) {
    tail += term;
    if (i < k) term = (term * BigInt(n - i)) / BigInt(i + 1);
  }
  // `term` is now C(n, k).
  return Math.min(1, overPow2(2n * tail - term, n));
}

// --- Wilcoxon signed-rank (normal approximation, tie + continuity corr.) --

export interface WilcoxonResult {
  statistic: number; // min(W+, W-)
  z: number;
  pValue: number;
  n: number; // non-zero differences
  significant: boolean;
  alpha: number;
}

function midranks(x: readonly number[]): number[] {
  const n = x.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => x[a]! - x[b]!);
  const t = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && x[order[j]!]! === x[order[i]!]!) j++;
    const rank = 0.5 * (i + j - 1) + 1;
    for (let m = i; m < j; m++) t[order[m]!] = rank;
    i = j;
  }
  return t;
}

/** Wilcoxon signed-rank test on paired differences (zeros dropped). */
export function wilcoxonSignedRank(d: readonly number[], alpha = 0.05): WilcoxonResult {
  for (let i = 0; i < d.length; i++) {
    // NaN never equals itself, so the tie loop in midranks would never end.
    if (!Number.isFinite(d[i])) throw new Error(`wilcoxonSignedRank: difference ${d[i]} at case ${i} is not a finite number.`);
  }
  const nz = d.filter((v) => v !== 0);
  const n = nz.length;
  if (n < 1) throw new Error('wilcoxonSignedRank: need at least one non-zero difference.');
  const abs = nz.map((v) => Math.abs(v));
  const ranks = midranks(abs);
  let rPlus = 0;
  let rMinus = 0;
  for (let i = 0; i < n; i++) {
    if (nz[i]! > 0) rPlus += ranks[i]!;
    else rMinus += ranks[i]!;
  }
  const T = Math.min(rPlus, rMinus);
  const mn = (n * (n + 1)) / 4;
  // tie correction on the |d| ranks
  const counts = new Map<number, number>();
  for (const a of abs) counts.set(a, (counts.get(a) ?? 0) + 1);
  let tieTerm = 0;
  for (const t of counts.values()) tieTerm += t ** 3 - t;
  const se = Math.sqrt((n * (n + 1) * (2 * n + 1)) / 24 - tieTerm / 48);
  const corr = 0.5 * Math.sign(T - mn);
  const z = se === 0 ? 0 : (T - mn - corr) / se;
  const pValue = se === 0 ? 1 : normalTwoTailedP(z);
  return { statistic: T, z, pValue, n, significant: pValue < alpha, alpha };
}

// --- Permutation (sign-flip) test ----------------------------------------

export interface PermutationResult {
  meanDiff: number;
  pValue: number;
  method: 'exact' | 'monte-carlo';
  iterations: number;
  significant: boolean;
  alpha: number;
}

/** Two-sided sign-flip permutation test for a mean paired difference. */
export function permutationTest(
  d: readonly number[],
  alpha = 0.05,
  /** `onProgress` hears how many Monte Carlo samples are done; it changes no result. */
  opts: { maxExactN?: number; mcSamples?: number; seed?: number; onProgress?: (done: number, total: number) => void } = {}
): PermutationResult {
  const n = d.length;
  if (n < 1) throw new Error('permutationTest: empty input.');
  const maxExactN = opts.maxExactN ?? 18;
  const observed = Math.abs(d.reduce((s, v) => s + v, 0)) / n;
  const absMeanFrom = (signs: (i: number) => number): number => {
    let s = 0;
    for (let i = 0; i < n; i++) s += signs(i) * d[i]!;
    return Math.abs(s) / n;
  };

  if (n <= maxExactN) {
    const total = 2 ** n;
    let ge = 0;
    for (let mask = 0; mask < total; mask++) {
      const val = absMeanFrom((i) => ((mask >> i) & 1 ? -1 : 1));
      if (val >= observed - 1e-12) ge++;
    }
    return { meanDiff: d.reduce((s, v) => s + v, 0) / n, pValue: ge / total, method: 'exact', iterations: total, significant: ge / total < alpha, alpha };
  }

  const samples = opts.mcSamples ?? 10000;
  const rng = mulberry32(opts.seed ?? 12345);
  let ge = 1; // include observed (add-one correction)
  const every = Math.max(1, Math.floor(samples / 50));
  for (let s = 0; s < samples; s++) {
    const val = absMeanFrom(() => (rng() < 0.5 ? -1 : 1));
    if (val >= observed - 1e-12) ge++;
    if (opts.onProgress && (s + 1) % every === 0) opts.onProgress(s + 1, samples);
  }
  const p = ge / (samples + 1);
  return { meanDiff: d.reduce((s, v) => s + v, 0) / n, pValue: p, method: 'monte-carlo', iterations: samples, significant: p < alpha, alpha };
}

// --- Bootstrap CI for a mean paired difference ---------------------------

export interface BootstrapResult {
  meanDiff: number;
  ciLow: number;
  ciHigh: number;
  /** Bootstrap two-sided p ≈ 2·min(frac ≤ 0, frac ≥ 0). */
  pValue: number;
  iterations: number;
  significant: boolean;
  alpha: number;
}

/** Percentile bootstrap CI + p-value for the mean of paired differences. */
export function bootstrapDiffCI(
  d: readonly number[],
  alpha = 0.05,
  opts: { samples?: number; seed?: number } = {}
): BootstrapResult {
  const n = d.length;
  if (n < 2) throw new Error('bootstrapDiffCI: need at least 2 differences.');
  const samples = opts.samples ?? 2000;
  const rng = mulberry32(opts.seed ?? 12345);
  const means = new Array<number>(samples);
  let leq = 0;
  let geq = 0;
  for (let s = 0; s < samples; s++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += d[(rng() * n) | 0]!;
    const m = sum / n;
    means[s] = m;
    if (m <= 0) leq++;
    if (m >= 0) geq++;
  }
  means.sort((a, b) => a - b);
  const q = (p: number): number => {
    const idx = Math.min(samples - 1, Math.max(0, Math.round(p * (samples - 1))));
    return means[idx]!;
  };
  const observed = d.reduce((s, v) => s + v, 0) / n;
  const pValue = Math.min(1, 2 * Math.min(leq / samples, geq / samples));
  return {
    meanDiff: observed,
    ciLow: q(alpha / 2),
    ciHigh: q(1 - alpha / 2),
    pValue,
    iterations: samples,
    significant: pValue < alpha,
    alpha,
  };
}

// --- Patient-level (cluster) paired bootstrap ----------------------------

export interface ClusterBootstrapResult extends BootstrapResult {
  /** Number of cases (paired differences). */
  n: number;
  /** Number of patients (clusters). */
  clusters: number;
}

/** Below this many patients a patient-cluster bootstrap interval is flagged as unreliable. */
export const MIN_RELIABLE_CLUSTERS = 10;

/**
 * The warning to show next to a patient-cluster bootstrap, or null when there
 * are enough patients (the bootstrap itself still runs from 2 patients).
 */
export function fewClustersNote(clusters: number): string | null {
  return clusters < MIN_RELIABLE_CLUSTERS
    ? `Only ${clusters} patients: a patient-level bootstrap needs at least ${MIN_RELIABLE_CLUSTERS} to be reliable, so read this interval with care.`
    : null;
}

/**
 * Percentile bootstrap CI for the mean paired difference when several cases come
 * from the same patient. Patients are resampled with replacement (all of a drawn
 * patient's cases enter together), so within-patient correlation widens the CI as
 * it should. Patients are taken in sorted id order, so row order never changes the
 * result. With one case per patient this has the same distribution as
 * {@link bootstrapDiffCI}, and the very same numbers when the ids sort in row order.
 *
 * @param d per-case differences (A − B). @param cluster patient id per case.
 */
export function pairedClusterBootstrap(
  d: readonly number[],
  cluster: readonly string[],
  alpha = 0.05,
  opts: { samples?: number; seed?: number } = {}
): ClusterBootstrapResult {
  if (d.length !== cluster.length) throw new Error('pairedClusterBootstrap: d and cluster must have the same length.');
  const byPatient = new Map<string, number[]>();
  d.forEach((v, i) => {
    const c = cluster[i]!;
    const vals = byPatient.get(c);
    if (vals) vals.push(v);
    else byPatient.set(c, [v]);
  });
  // Patients in a fixed order and each patient's cases summed in a fixed order,
  // not row order, so the same data in shuffled rows gives the same interval.
  const ids = [...byPatient.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const k = ids.length;
  if (k < 2) throw new Error('pairedClusterBootstrap: need at least 2 patients.');
  const s = ids.map((c) => [...byPatient.get(c)!].sort((x, y) => x - y).reduce((a, v) => a + v, 0));
  const m = ids.map((c) => byPatient.get(c)!.length);
  const samples = opts.samples ?? 2000;
  const rng = mulberry32(opts.seed ?? 12345);
  const means = new Array<number>(samples);
  let leq = 0;
  let geq = 0;
  for (let b = 0; b < samples; b++) {
    let tot = 0;
    let n = 0;
    for (let j = 0; j < k; j++) {
      const idx = (rng() * k) | 0;
      tot += s[idx]!;
      n += m[idx]!;
    }
    const mean = tot / n;
    means[b] = mean;
    if (mean <= 0) leq++;
    if (mean >= 0) geq++;
  }
  means.sort((x, y) => x - y);
  const q = (p: number): number => means[Math.min(samples - 1, Math.max(0, Math.round(p * (samples - 1))))]!;
  const pValue = Math.min(1, 2 * Math.min(leq / samples, geq / samples));
  return {
    meanDiff: d.reduce((a, b) => a + b, 0) / d.length,
    ciLow: q(alpha / 2),
    ciHigh: q(1 - alpha / 2),
    pValue,
    iterations: samples,
    significant: pValue < alpha,
    alpha,
    n: d.length,
    clusters: k,
  };
}
