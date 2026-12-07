/**
 * Decision-aware scoring of probabilistic predictions.
 *
 * A probability c is only useful through the decision it drives. At a decision
 * threshold t ∈ (0, 1) ("treat / test if c ≥ t") the elementary cost-weighted loss is
 *
 *     ℓ_t(c, y) = (1 − t) · 1{y = 1, c < t}  +  t · 1{y = 0, c ≥ t}
 *
 * i.e. a missed positive costs (1 − t) and a false alarm costs t (the threshold is
 * the cost ratio FP / (FP + FN)). Averaging over a distribution ν of thresholds gives
 * the threshold-weighted proper scoring rule (Schervish 1989; Gneiting & Ranjan 2011)
 *
 *     S_ν(c, y) = ∫_0^1 ℓ_t(c, y) dν(t).
 *
 * With ν uniform, S_ν(c, y) = (c − y)² / 2: exactly half the Brier score. Choosing ν
 * concentrated near the thresholds at which clinicians actually act (a test, a
 * treatment) scores a model on the decisions that matter instead of on the whole
 * probability scale.
 *
 * Also here: decision curve analysis (net benefit, Vickers & Elkin 2006) and a
 * paired comparison of S_ν between two models on the same cases.
 *
 * Numerical accuracy: uniform and Beta(a, b) weights use closed forms through the
 * regularised incomplete beta (≈1e-12). Kernel mixtures use composite 20-point
 * Gauss–Legendre quadrature with break points at c and at every kernel centre
 * ± j·σ (j = 1…8); against scipy.integrate.quad this agrees to < 1e-11 absolute on
 * the tested grid (tests/eval-decision.test.ts). See docs/EVALUATION.md.
 *
 * Pure, deterministic, dependency-free.
 */

import { ibeta, logGamma } from '../stats/corrected-tests';
import { bootstrapDiffCI } from '../stats/paired-tests';
import { pairedTTest, type PairedTResult } from '../stats/paired-t';

/** Distribution ν over decision thresholds. */
export type ThresholdWeight =
  | { kind: 'uniform' }
  | { kind: 'beta'; a: number; b: number }
  | {
      kind: 'kernels';
      /** Clinical decision thresholds, each in (0, 1). */
      centers: number[];
      /** Kernel SD (shared). */
      width: number;
      /** Optional per-kernel SDs overriding `width`. */
      widths?: number[];
      /** Optional mixture weights (normalised to sum 1; default equal). */
      weights?: number[];
    };

/** ℓ_t(c, y): cost-weighted 0/1 loss of the decision "positive iff c ≥ t". */
export function elementaryLoss(t: number, c: number, y: number): number {
  if (y === 1) return c < t ? 1 - t : 0;
  return c >= t ? t : 0;
}

function checkCase(c: number, y: number): void {
  if (!(c >= 0 && c <= 1)) throw new Error(`Score must be a probability in [0, 1]; got ${c}.`);
  if (y !== 0 && y !== 1) throw new Error(`Outcome label must be 0 or 1; got ${y}.`);
}

interface Kernel {
  mu: number;
  sigma: number;
  weight: number;
  /** ∫_0^1 N(t; μ, σ) dt, for truncation to [0, 1]. */
  z: number;
}

function validate(nu: ThresholdWeight): void {
  if (nu.kind === 'beta') {
    if (!(nu.a > 0) || !(nu.b > 0)) throw new Error('Beta threshold weight needs a > 0 and b > 0.');
  } else if (nu.kind === 'kernels') {
    if (nu.centers.length === 0) throw new Error('Kernel threshold weight needs at least one center.');
    for (const c of nu.centers) {
      if (!(c > 0 && c < 1)) throw new Error(`Kernel center ${c} must lie in (0, 1).`);
    }
    const widths = nu.widths ?? nu.centers.map(() => nu.width);
    if (widths.length !== nu.centers.length) throw new Error('Kernel widths must match the number of centers.');
    for (const w of widths) if (!(w > 0)) throw new Error('Kernel width must be > 0.');
    if (nu.weights) {
      if (nu.weights.length !== nu.centers.length) throw new Error('Kernel weights must match the number of centers.');
      if (nu.weights.some((w) => !(w >= 0)) || nu.weights.reduce((a, b) => a + b, 0) <= 0) {
        throw new Error('Kernel weights must be non-negative and not all zero.');
      }
    }
  }
}

// --- Gauss–Legendre quadrature -------------------------------------------

const GL_N = 20;
const GL = (() => {
  const x = new Array<number>(GL_N);
  const w = new Array<number>(GL_N);
  for (let i = 0; i < GL_N; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (GL_N + 0.5));
    let dp = 0;
    for (let it = 0; it < 100; it++) {
      let p0 = 1;
      let p1 = z;
      for (let k = 2; k <= GL_N; k++) {
        const p2 = ((2 * k - 1) * z * p1 - (k - 1) * p0) / k;
        p0 = p1;
        p1 = p2;
      }
      dp = (GL_N * (z * p1 - p0)) / (z * z - 1);
      const dz = p1 / dp;
      z -= dz;
      if (Math.abs(dz) < 1e-16) break;
    }
    x[i] = z;
    w[i] = 2 / ((1 - z * z) * dp * dp);
  }
  return { x, w };
})();

function glSegment(f: (t: number) => number, a: number, b: number, panels = 4): number {
  if (b <= a) return 0;
  const h = (b - a) / panels;
  let s = 0;
  for (let p = 0; p < panels; p++) {
    const lo = a + p * h;
    const mid = lo + h / 2;
    for (let i = 0; i < GL_N; i++) s += GL.w[i]! * f(mid + (h / 2) * GL.x[i]!);
  }
  return (s * h) / 2;
}

function integrate(f: (t: number) => number, a: number, b: number, breaks: readonly number[]): number {
  const pts = [a, b, ...breaks.filter((v) => v > a && v < b)].sort((x, y) => x - y);
  let s = 0;
  for (let i = 0; i + 1 < pts.length; i++) s += glSegment(f, pts[i]!, pts[i + 1]!);
  return s;
}

// --- Weight densities ------------------------------------------------------

const INV_SQRT_2PI = 1 / Math.sqrt(2 * Math.PI);
function gauss(t: number, mu: number, sigma: number): number {
  const z = (t - mu) / sigma;
  return (INV_SQRT_2PI / sigma) * Math.exp(-0.5 * z * z);
}

function kernelBreaks(ks: readonly Kernel[] | { mu: number; sigma: number }[]): number[] {
  const out: number[] = [];
  for (const k of ks) for (let j = -8; j <= 8; j++) out.push(k.mu + j * k.sigma);
  return out;
}

function kernels(nu: Extract<ThresholdWeight, { kind: 'kernels' }>): Kernel[] {
  const widths = nu.widths ?? nu.centers.map(() => nu.width);
  const raw = nu.weights ?? nu.centers.map(() => 1);
  const total = raw.reduce((a, b) => a + b, 0);
  return nu.centers.map((mu, i) => {
    const sigma = widths[i]!;
    const z = integrate((t) => gauss(t, mu, sigma), 0, 1, kernelBreaks([{ mu, sigma }]));
    return { mu, sigma, weight: raw[i]! / total, z };
  });
}

/** Density of ν on [0, 1] (for plotting and numeric integration). */
export function weightDensity(nu: ThresholdWeight): (t: number) => number {
  validate(nu);
  if (nu.kind === 'uniform') return (t) => (t >= 0 && t <= 1 ? 1 : 0);
  if (nu.kind === 'beta') {
    const logB = logGamma(nu.a) + logGamma(nu.b) - logGamma(nu.a + nu.b);
    return (t) =>
      t <= 0 || t >= 1 ? 0 : Math.exp((nu.a - 1) * Math.log(t) + (nu.b - 1) * Math.log(1 - t) - logB);
  }
  const ks = kernels(nu);
  return (t) => {
    if (t < 0 || t > 1) return 0;
    let s = 0;
    for (const k of ks) s += (k.weight * gauss(t, k.mu, k.sigma)) / k.z;
    return s;
  };
}

// --- Threshold-weighted score ---------------------------------------------

/**
 * S_ν(c, y) = ∫ ℓ_t(c, y) dν(t). Lower is better; 0 is perfect.
 * `method: 'numeric'` forces quadrature even when a closed form exists (for checks).
 */
export function thresholdWeightedScore(
  c: number,
  y: number,
  nu: ThresholdWeight,
  opts: { method?: 'auto' | 'numeric' } = {},
): number {
  checkCase(c, y);
  validate(nu);
  const numeric = opts.method === 'numeric';
  if (!numeric && nu.kind === 'uniform') return ((c - y) * (c - y)) / 2;
  if (!numeric && nu.kind === 'beta') {
    const { a, b } = nu;
    // y = 0: ∫_0^c t·Beta(t; a, b) dt = a/(a+b) · I_c(a+1, b)
    // y = 1: ∫_c^1 (1−t)·Beta(t; a, b) dt = b/(a+b) · (1 − I_c(a, b+1))
    return y === 0 ? (a / (a + b)) * ibeta(c, a + 1, b) : (b / (a + b)) * (1 - ibeta(c, a, b + 1));
  }
  const w = weightDensity(nu);
  const breaks = nu.kind === 'kernels' ? kernelBreaks(kernels(nu)) : [0.25, 0.5, 0.75];
  if (y === 0) return integrate((t) => t * w(t), 0, c, breaks);
  return integrate((t) => (1 - t) * w(t), c, 1, breaks);
}

/** Mean S_ν over cases. */
export function meanThresholdWeightedScore(
  scores: readonly number[],
  labels: readonly number[],
  nu: ThresholdWeight,
): number {
  if (scores.length !== labels.length) throw new Error('Scores and labels must have the same length.');
  if (scores.length === 0) throw new Error('Need at least one case.');
  let s = 0;
  for (let i = 0; i < scores.length; i++) s += thresholdWeightedScore(scores[i]!, labels[i]!, nu);
  return s / scores.length;
}

// --- Decision curve analysis -----------------------------------------------

export interface DecisionCurvePoint {
  threshold: number;
  tp: number;
  fp: number;
  /** TP/n − FP/n · t/(1 − t). */
  netBenefit: number;
  /** prevalence − (1 − prevalence) · t/(1 − t). */
  treatAll: number;
  treatNone: 0;
  /** netBenefit / prevalence (NaN when prevalence is 0). */
  standardizedNetBenefit: number;
}

/** Inclusive threshold grid from..to by step; endpoints must lie in (0, 1). */
export function thresholdGrid(from: number, to: number, step: number): number[] {
  if (!(from > 0 && to < 1 && from <= to && step > 0)) {
    throw new Error('Threshold grid needs 0 < from ≤ to < 1 and step > 0.');
  }
  const out: number[] = [];
  const n = Math.floor((to - from) / step + 1e-9);
  for (let i = 0; i <= n; i++) out.push(from + i * step);
  return out;
}

/** Net benefit of "treat if score ≥ t" at each threshold (Vickers & Elkin 2006). */
export function decisionCurve(
  scores: readonly number[],
  labels: readonly number[],
  thresholds: readonly number[],
): DecisionCurvePoint[] {
  if (scores.length !== labels.length) throw new Error('Scores and labels must have the same length.');
  const n = scores.length;
  if (n === 0) throw new Error('Need at least one case.');
  scores.forEach((c, i) => checkCase(c, labels[i]!));
  const prev = labels.reduce((a, b) => a + b, 0) / n;
  return thresholds.map((t) => {
    if (!(t > 0 && t < 1)) throw new Error(`Threshold ${t} must lie in (0, 1).`);
    let tp = 0;
    let fp = 0;
    for (let i = 0; i < n; i++) {
      if (scores[i]! >= t) {
        if (labels[i] === 1) tp++;
        else fp++;
      }
    }
    const odds = t / (1 - t);
    const nb = tp / n - (fp / n) * odds;
    return {
      threshold: t,
      tp,
      fp,
      netBenefit: nb,
      treatAll: prev - (1 - prev) * odds,
      treatNone: 0,
      standardizedNetBenefit: prev > 0 ? nb / prev : NaN,
    };
  });
}

// --- Paired comparison of S_ν ----------------------------------------------

export interface ScoreComparison {
  n: number;
  /** Mean S_ν of model A and B (lower is better). */
  scoreA: number;
  scoreB: number;
  /** mean(S_ν,A − S_ν,B); negative means A is better. */
  meanDiff: number;
  /** Percentile bootstrap CI of the mean difference. */
  ciLow: number;
  ciHigh: number;
  bootstrapP: number;
  /** Paired t on the per-case score differences, for reference. */
  t: PairedTResult;
}

/** Paired difference of S_ν between two models on the same cases, with a bootstrap CI. */
export function compareThresholdWeightedScores(
  scoresA: readonly number[],
  scoresB: readonly number[],
  labels: readonly number[],
  nu: ThresholdWeight,
  opts: { alpha?: number; samples?: number; seed?: number } = {},
): ScoreComparison {
  if (scoresA.length !== labels.length || scoresB.length !== labels.length) {
    throw new Error('Scores A, scores B and labels must have the same length.');
  }
  const sA = labels.map((y, i) => thresholdWeightedScore(scoresA[i]!, y, nu));
  const sB = labels.map((y, i) => thresholdWeightedScore(scoresB[i]!, y, nu));
  const d = sA.map((v, i) => v - sB[i]!);
  const alpha = opts.alpha ?? 0.05;
  const boot = bootstrapDiffCI(d, alpha, { samples: opts.samples ?? 2000, seed: opts.seed ?? 12345 });
  const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
  return {
    n: labels.length,
    scoreA: mean(sA),
    scoreB: mean(sB),
    meanDiff: boot.meanDiff,
    ciLow: boot.ciLow,
    ciHigh: boot.ciHigh,
    bootstrapP: boot.pValue,
    t: pairedTTest(sA, sB, { alpha }),
  };
}
