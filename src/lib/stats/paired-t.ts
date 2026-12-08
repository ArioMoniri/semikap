/**
 * Paired comparison of models evaluated on the same cases.
 *
 *  - {@link pairedTTest}: the classic paired (dependent-samples) t-test on per-case
 *    metric differences, with two- and one-sided p-values, a (1 − α) confidence
 *    interval for the mean difference, Cohen's d_z and Hedges' g_av.
 *  - {@link tostPaired} / {@link nonInferiorityPaired}: two one-sided tests for
 *    equivalence within a user margin, and the one-sided non-inferiority test.
 *  - {@link holmAdjust} / {@link bhAdjust}: Holm (FWER) and Benjamini–Hochberg (FDR)
 *    adjusted p-values for a family of comparisons.
 *  - {@link pairedLeaderboard}: all pairwise (or vs-baseline) paired t-tests across
 *    several models, multiplicity-adjusted, with a rank that ties models whose
 *    difference is not significant. With several cases per patient the tests run
 *    on per-patient mean differences.
 *
 * Cases are aligned by case id ({@link alignByCase}); unpaired and non-finite cases
 * are dropped and reported, never silently imputed.
 *
 * Use this when every case is an independent test case (one score per case per
 * model). For fold-level results from cross-validation use the corrected tests in
 * ./corrected-tests instead: there the folds share training data and the plain
 * paired t is anti-conservative. Formulas and references: docs/EVALUATION.md.
 *
 * Pure, dependency-free; reuses the Student-t CDF from ./corrected-tests.
 */

import { studentTCdf } from './corrected-tests';
import { pairedClusterBootstrap, type ClusterBootstrapResult } from './paired-tests';

export type Alternative = 'two-sided' | 'greater' | 'less';

// --- Student-t quantile ---------------------------------------------------

/**
 * Student-t quantile (inverse CDF) for probability `p` ∈ (0, 1) and `df` > 0.
 * Bracketing + bisection on {@link studentTCdf}; agrees with scipy.stats.t.ppf to
 * better than 1e-9 on the tested grid (tests/paired-t.test.ts).
 */
export function studentTQuantile(p: number, df: number): number {
  if (!(p > 0 && p < 1)) throw new Error('studentTQuantile: p must be in (0, 1).');
  if (!(df > 0)) throw new Error('studentTQuantile: df must be > 0.');
  if (p === 0.5) return 0;
  if (p < 0.5) return -studentTQuantile(1 - p, df);
  let lo = 0;
  let hi = 1;
  while (studentTCdf(hi, df) < p) {
    lo = hi;
    hi *= 2;
    if (hi > 1e12) return Infinity;
  }
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (studentTCdf(mid, df) < p) lo = mid;
    else hi = mid;
    if (hi - lo <= 1e-15 * Math.max(1, hi)) break;
  }
  return 0.5 * (lo + hi);
}

// --- Case alignment -------------------------------------------------------

export interface PairAlignment {
  /** Case ids present (and finite) in both inputs, in A's insertion order. */
  caseIds: string[];
  a: number[];
  b: number[];
  /** Case ids present only in A. */
  onlyA: string[];
  /** Case ids present only in B. */
  onlyB: string[];
  /** Case ids present in both but with a non-finite value on either side. */
  nonFinite: string[];
  /** Of `nonFinite`, the ids whose A value is non-finite (an empty prediction gives no HD95). */
  nonFiniteA: string[];
  /** Of `nonFinite`, the ids whose B value is non-finite. */
  nonFiniteB: string[];
}

/** Pair two per-case metric maps by case id; report everything that was dropped. */
export function alignByCase(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): PairAlignment {
  const out: PairAlignment = { caseIds: [], a: [], b: [], onlyA: [], onlyB: [], nonFinite: [], nonFiniteA: [], nonFiniteB: [] };
  for (const [id, va] of a) {
    const vb = b.get(id);
    if (vb === undefined) {
      out.onlyA.push(id);
      continue;
    }
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      out.nonFinite.push(id);
      if (!Number.isFinite(va)) out.nonFiniteA.push(id);
      if (!Number.isFinite(vb)) out.nonFiniteB.push(id);
      continue;
    }
    out.caseIds.push(id);
    out.a.push(va);
    out.b.push(vb);
  }
  for (const id of b.keys()) if (!a.has(id)) out.onlyB.push(id);
  return out;
}

// --- Paired t -------------------------------------------------------------

export interface PairedTResult {
  n: number;
  df: number;
  meanA: number;
  meanB: number;
  /** mean(A − B). */
  meanDiff: number;
  /** Sample SD of the differences (n − 1 denominator). */
  sdDiff: number;
  /** Standard error of the mean difference. */
  se: number;
  t: number;
  pTwoSided: number;
  /** One-sided p for H1: mean(A − B) > 0. */
  pGreater: number;
  /** One-sided p for H1: mean(A − B) < 0. */
  pLess: number;
  alternative: Alternative;
  /** p-value for the requested alternative. */
  pValue: number;
  alpha: number;
  /** Two-sided (1 − α) CI for the mean difference. */
  ciLow: number;
  ciHigh: number;
  /** Cohen's d_z = mean(d) / sd(d). */
  dz: number;
  /** Hedges' g_av = mean(d) / ((sd_A + sd_B)/2) · (1 − 3/(4·2n − 9)) (Lakens 2013). */
  gav: number;
  significant: boolean;
}

function mean(x: readonly number[]): number {
  let s = 0;
  for (const v of x) s += v;
  return s / x.length;
}
function sd(x: readonly number[], m = mean(x)): number {
  let s = 0;
  for (const v of x) s += (v - m) * (v - m);
  return Math.sqrt(s / (x.length - 1));
}

function checkPaired(a: readonly number[], b: readonly number[]): void {
  if (a.length !== b.length) throw new Error('Paired test: A and B must have the same length.');
  if (a.length < 2) throw new Error('Paired test: need at least 2 paired cases.');
  if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) {
    throw new Error('Paired test: all values must be finite.');
  }
}

/** t statistic with the zero-variance cases made explicit (no NaN). */
function tStat(num: number, se: number): number {
  if (se === 0) return num === 0 ? 0 : num > 0 ? Infinity : -Infinity;
  return num / se;
}
/** P(T ≤ t) that also accepts ±Infinity. */
function cdf(t: number, df: number): number {
  if (t === Infinity) return 1;
  if (t === -Infinity) return 0;
  return studentTCdf(t, df);
}

/** Paired t-test on A − B. */
export function pairedTTest(
  a: readonly number[],
  b: readonly number[],
  opts: { alpha?: number; alternative?: Alternative } = {},
): PairedTResult {
  checkPaired(a, b);
  const alpha = opts.alpha ?? 0.05;
  const alternative = opts.alternative ?? 'two-sided';
  const n = a.length;
  const df = n - 1;
  const d = a.map((v, i) => v - b[i]!);
  const md = mean(d);
  const sdd = sd(d, md);
  const se = sdd / Math.sqrt(n);
  const t = tStat(md, se);
  const pLess = cdf(t, df);
  const pGreater = cdf(-t, df);
  const pTwoSided = t === 0 ? 1 : Math.min(1, 2 * Math.min(pLess, pGreater));
  const pValue = alternative === 'two-sided' ? pTwoSided : alternative === 'greater' ? pGreater : pLess;
  const q = studentTQuantile(1 - alpha / 2, df);
  const meanA = mean(a);
  const meanB = mean(b);
  const sdAv = (sd(a, meanA) + sd(b, meanB)) / 2;
  const j = 1 - 3 / (4 * (2 * n) - 9);
  return {
    n,
    df,
    meanA,
    meanB,
    meanDiff: md,
    sdDiff: sdd,
    se,
    t,
    pTwoSided,
    pGreater,
    pLess,
    alternative,
    pValue,
    alpha,
    ciLow: md - q * se,
    ciHigh: md + q * se,
    dz: sdd === 0 ? (md === 0 ? 0 : NaN) : md / sdd,
    gav: sdAv === 0 ? NaN : (md / sdAv) * j,
    significant: pValue < alpha,
  };
}

// --- Equivalence / non-inferiority -----------------------------------------

export interface TostResult {
  low: number;
  high: number;
  df: number;
  meanDiff: number;
  /** Lower arm: H0 mean ≤ low, t1 = (mean − low)/se, p1 = P(T ≥ t1). */
  t1: number;
  p1: number;
  /** Upper arm: H0 mean ≥ high, t2 = (mean − high)/se, p2 = P(T ≤ t2). */
  t2: number;
  p2: number;
  /** max(p1, p2). */
  pValue: number;
  alpha: number;
  /** (1 − 2α) CI; equivalence ⇔ it lies inside (low, high). */
  ciLow: number;
  ciHigh: number;
  equivalent: boolean;
}

/** Two one-sided tests (Schuirmann) for equivalence of A and B within (low, high). */
export function tostPaired(
  a: readonly number[],
  b: readonly number[],
  low: number,
  high: number,
  alpha = 0.05,
): TostResult {
  checkPaired(a, b);
  if (!(low < high)) throw new Error('TOST: the margin must satisfy low < high.');
  const n = a.length;
  const df = n - 1;
  const d = a.map((v, i) => v - b[i]!);
  const md = mean(d);
  const se = sd(d, md) / Math.sqrt(n);
  const t1 = tStat(md - low, se);
  const t2 = tStat(md - high, se);
  const p1 = cdf(-t1, df);
  const p2 = cdf(t2, df);
  const pValue = Math.max(p1, p2);
  const q = studentTQuantile(1 - alpha, df);
  return {
    low,
    high,
    df,
    meanDiff: md,
    t1,
    p1,
    t2,
    p2,
    pValue,
    alpha,
    ciLow: md - q * se,
    ciHigh: md + q * se,
    equivalent: pValue < alpha,
  };
}

export interface NonInferiorityResult {
  margin: number;
  higherIsBetter: boolean;
  meanDiff: number;
  t: number;
  df: number;
  pValue: number;
  alpha: number;
  /** One-sided (1 − α) confidence bound for mean(new − reference). */
  bound: number;
  nonInferior: boolean;
}

/**
 * One-sided non-inferiority test of `candidate` against `reference` with margin Δ > 0.
 * Higher is better: H0 mean(c − r) ≤ −Δ. Lower is better: H0 mean(c − r) ≥ +Δ.
 */
export function nonInferiorityPaired(
  candidate: readonly number[],
  reference: readonly number[],
  margin: number,
  opts: { higherIsBetter?: boolean; alpha?: number } = {},
): NonInferiorityResult {
  checkPaired(candidate, reference);
  if (!(margin > 0)) throw new Error('Non-inferiority: margin must be > 0.');
  const higherIsBetter = opts.higherIsBetter ?? true;
  const alpha = opts.alpha ?? 0.05;
  const n = candidate.length;
  const df = n - 1;
  const d = candidate.map((v, i) => v - reference[i]!);
  const md = mean(d);
  const se = sd(d, md) / Math.sqrt(n);
  const q = studentTQuantile(1 - alpha, df);
  if (higherIsBetter) {
    const t = tStat(md + margin, se);
    const pValue = cdf(-t, df);
    return { margin, higherIsBetter, meanDiff: md, t, df, pValue, alpha, bound: md - q * se, nonInferior: pValue < alpha };
  }
  const t = tStat(md - margin, se);
  const pValue = cdf(t, df);
  return { margin, higherIsBetter, meanDiff: md, t, df, pValue, alpha, bound: md + q * se, nonInferior: pValue < alpha };
}

// --- Multiplicity ---------------------------------------------------------

function checkP(p: readonly number[]): void {
  if (p.some((v) => !(v >= 0 && v <= 1))) throw new Error('Multiplicity adjustment: p-values must be numbers in [0, 1].');
}

/** Holm step-down adjusted p-values (same order as the input). */
export function holmAdjust(p: readonly number[]): number[] {
  checkP(p);
  const m = p.length;
  const order = p.map((_, i) => i).sort((i, j) => p[i]! - p[j]!);
  const out = new Array<number>(m);
  let running = 0;
  order.forEach((idx, k) => {
    running = Math.max(running, Math.min(1, (m - k) * p[idx]!));
    out[idx] = running;
  });
  return out;
}

/** Benjamini–Hochberg step-up adjusted p-values (same order as the input). */
export function bhAdjust(p: readonly number[]): number[] {
  checkP(p);
  const m = p.length;
  const order = p.map((_, i) => i).sort((i, j) => p[j]! - p[i]!); // descending
  const out = new Array<number>(m);
  let running = 1;
  order.forEach((idx, k) => {
    const rank = m - k;
    running = Math.min(running, (m / rank) * p[idx]!);
    out[idx] = Math.min(1, running);
  });
  return out;
}

export type Adjustment = 'holm' | 'bh' | 'none';

function adjust(p: readonly number[], method: Adjustment): number[] {
  if (method === 'holm') return holmAdjust(p);
  if (method === 'bh') return bhAdjust(p);
  return [...p];
}

// --- Leaderboard ----------------------------------------------------------

export interface LeaderboardModel {
  id: string;
  /** caseId → metric value. */
  values: ReadonlyMap<string, number>;
}

export interface LeaderboardOptions {
  mode?: 'all-pairs' | 'vs-baseline';
  /** Required for vs-baseline mode. */
  baseline?: string;
  /** Default true (Dice, AUROC). Set false for HD95, ASSD, loss-type metrics. */
  higherIsBetter?: boolean;
  alpha?: number;
  /** Default 'holm'. */
  adjust?: Adjustment;
  /**
   * When > 0, also run TOST with margin ±equivalenceMargin on every pair, and in
   * vs-baseline mode a non-inferiority test of each model against the baseline.
   */
  equivalenceMargin?: number;
  /**
   * Patient (cluster) id of a case. When given and some patient has several cases,
   * each comparison also gets a patient-level paired bootstrap CI.
   */
  clusterOf?: (caseId: string) => string | undefined;
  /** Bootstrap settings for the patient-level CI. */
  bootstrap?: { samples?: number; seed?: number };
}

export interface PairComparison {
  /** The better-scoring model of the pair (by mean on the paired cases), or the non-baseline model. */
  a: string;
  b: string;
  alignment: {
    n: number;
    onlyA: string[];
    onlyB: string[];
    nonFinite: string[];
    /** Of `nonFinite`: A's value is missing (e.g. no HD95 for an empty prediction). */
    nonFiniteA: string[];
    nonFiniteB: string[];
  };
  /**
   * The paired t-test on the cases. When some patient has several cases this
   * ignores that they are correlated, so it is detail only: `inference` decides.
   */
  test: PairedTResult | null;
  /**
   * What the decision is made on: 'patient' when some patient has several of the
   * shared cases (the test then runs on each patient's mean difference), else 'case'.
   */
  unit: 'case' | 'patient';
  /** Independent units: patients for unit 'patient', else cases. */
  units: number;
  /**
   * The test the significance, the adjustment and the rank use: the paired t-test
   * on patient means (df = patients − 1) for unit 'patient', else `test`. Null when
   * it could not run (fewer than 2 cases, or all cases from 1 patient).
   */
  inference: PairedTResult | null;
  /** Largest |A − B| over the paired cases (NaN when none). */
  maxAbsDiff: number;
  /** Adjusted two-sided p of `inference` (NaN when it could not run). */
  pAdjusted: number;
  significant: boolean;
  /** TOST on the same unit as `inference`. */
  tost?: TostResult;
  /** vs-baseline mode with a margin: is model `a` non-inferior to the baseline `b`? (same unit as `inference`) */
  nonInferiority?: NonInferiorityResult;
  /** Patient-level paired bootstrap of the mean difference (when patient ids are known); detail only. */
  clusterBootstrap?: ClusterBootstrapResult;
  error?: string;
}

export interface LeaderboardRow {
  id: string;
  /** Competition rank (1, 1, 3 …); tied models are not significantly different from the group leader. */
  rank: number;
  /** Number of finite cases for this model. */
  n: number;
  mean: number;
  sd: number;
  /** Mean over the cases every model shares (NaN if there are none). */
  meanCommon: number;
  /**
   * What the rows are ordered by: on the cases every model shares, the mean of
   * the patients' averages when some patient has several of them (each patient
   * weighted equally, as the paired tests weight them), else the case mean
   * (meanCommon); the model's own mean when no case is shared.
   */
  meanOrder: number;
  /**
   * Left out of the shared cases the rows are ordered on: too few cases shared
   * with the others (Leaderboard.unordered). Listed after the others by its own
   * mean, which is then `meanOrder`.
   */
  unordered?: true;
}

export interface Leaderboard {
  rows: LeaderboardRow[];
  comparisons: PairComparison[];
  /** Cases with a finite value for every ordered model (every model not in `unordered`). */
  commonCases: number;
  /**
   * Models left out of the shared cases the order uses: with them, fewer than
   * MIN_RANK_UNITS patients or cases are shared (see orderingSet). Empty when
   * every model is in.
   */
  unordered: string[];
  /**
   * How `meanOrder` weights the shared cases: 'patient' when some patient has
   * several of them, 'case' otherwise, 'own' when no case is shared.
   */
  orderUnit: 'case' | 'patient' | 'own';
  /** Patients among the shared cases when orderUnit is 'patient'; else the shared cases. */
  orderUnits: number;
  adjust: Adjustment;
  alpha: number;
  higherIsBetter: boolean;
  /** Size of the all-pairs family that the ranks are based on (in either mode). */
  rankFamilySize: number;
  /**
   * All-pairs comparisons a paired test actually ran on (enough shared cases).
   * With 0 no ranking or significance statement can be made.
   */
  testedPairs: number;
}

/**
 * Fewest independent units (patients, or cases) for a comparison to move a
 * model down the ranking: as for a verdict, a test on fewer settles nothing.
 */
export const MIN_RANK_UNITS = 10;

function finiteValues(m: LeaderboardModel): number[] {
  return [...m.values.values()].filter(Number.isFinite);
}

interface CompareCtx {
  higherIsBetter: boolean;
  alpha: number;
  margin: number | undefined;
  clusterOf: LeaderboardOptions['clusterOf'];
  bootstrap: LeaderboardOptions['bootstrap'];
}

function compare(x: LeaderboardModel, y: LeaderboardModel, orient: 'better-first' | 'vs-baseline', ctx: CompareCtx): PairComparison {
  const { higherIsBetter, alpha, margin } = ctx;
  let al = alignByCase(x.values, y.values);
  let first = x;
  let second = y;
  if (orient === 'better-first' && al.a.length > 0) {
    const md = mean(al.a) - mean(al.b);
    if (higherIsBetter ? md < 0 : md > 0) {
      first = y;
      second = x;
      al = alignByCase(y.values, x.values);
    }
  }
  const base = {
    a: first.id,
    b: second.id,
    alignment: {
      n: al.caseIds.length,
      onlyA: al.onlyA,
      onlyB: al.onlyB,
      nonFinite: al.nonFinite,
      nonFiniteA: al.nonFiniteA,
      nonFiniteB: al.nonFiniteB,
    },
    maxAbsDiff: al.a.reduce((m, v, i) => Math.max(m, Math.abs(v - al.b[i]!)), al.a.length ? 0 : NaN),
  };
  if (al.caseIds.length < 2) {
    return {
      ...base,
      test: null,
      unit: 'case',
      units: al.caseIds.length,
      inference: null,
      pAdjusted: NaN,
      significant: false,
      error:
        al.caseIds.length === 0
          ? 'No cases are shared; at least 2 paired cases are needed.'
          : 'Only 1 case is shared; at least 2 paired cases are needed.',
    };
  }
  const test = pairedTTest(al.a, al.b, { alpha });
  const cl = ctx.clusterOf ? al.caseIds.map((id) => ctx.clusterOf!(id) ?? `case:${id}`) : null;
  const patients = cl ? patientMeans(al.a, al.b, cl) : null;
  const clustered = patients !== null && patients.a.length < al.caseIds.length;
  if (clustered && patients.a.length < 2) {
    return {
      ...base,
      test,
      unit: 'patient',
      units: patients.a.length,
      inference: null,
      pAdjusted: NaN,
      significant: false,
      error: `All ${al.caseIds.length} shared cases come from 1 patient; at least 2 patients are needed.`,
    };
  }
  // With several cases per patient the patient is the independent unit (cases of one patient are correlated).
  const ua = clustered ? patients.a : al.a;
  const ub = clustered ? patients.b : al.b;
  const inference = clustered ? pairedTTest(ua, ub, { alpha }) : test;
  const out: PairComparison = {
    ...base,
    test,
    unit: clustered ? 'patient' : 'case',
    units: ua.length,
    inference,
    pAdjusted: inference.pTwoSided,
    significant: false,
  };
  if (margin !== undefined && margin > 0) {
    out.tost = tostPaired(ua, ub, -margin, margin, alpha);
    if (orient === 'vs-baseline') out.nonInferiority = nonInferiorityPaired(ua, ub, margin, { higherIsBetter, alpha });
  }
  if (cl) {
    const k = new Set(cl).size;
    if (k < cl.length && k >= 2) {
      const d = al.a.map((v, i) => v - al.b[i]!);
      out.clusterBootstrap = pairedClusterBootstrap(d, cl, alpha, ctx.bootstrap ?? {});
    }
  }
  return out;
}

/**
 * The better model of a comparison by its inference (patient means when clustered),
 * or null when there is no test or no difference.
 */
export function betterOf(c: PairComparison, higherIsBetter: boolean): string | null {
  const d = c.inference?.meanDiff;
  if (d === undefined || d === 0 || Number.isNaN(d)) return null;
  return (higherIsBetter ? d > 0 : d < 0) ? c.a : c.b;
}

/** Each patient's mean of A and of B over its cases, in first-seen order. */
function patientMeans(a: readonly number[], b: readonly number[], cluster: readonly string[]): { a: number[]; b: number[] } {
  const acc = new Map<string, { a: number; b: number; n: number }>();
  cluster.forEach((c, i) => {
    const s = acc.get(c) ?? { a: 0, b: 0, n: 0 };
    s.a += a[i]!;
    s.b += b[i]!;
    s.n += 1;
    acc.set(c, s);
  });
  const v = [...acc.values()];
  return { a: v.map((s) => s.a / s.n), b: v.map((s) => s.b / s.n) };
}

function adjustFamily(comps: PairComparison[], method: Adjustment, alpha: number): void {
  const idx = comps.map((c, i) => (c.inference ? i : -1)).filter((i) => i >= 0);
  const adj = adjust(
    idx.map((i) => comps[i]!.inference!.pTwoSided),
    method,
  );
  idx.forEach((i, k) => {
    comps[i]!.pAdjusted = adj[k]!;
    comps[i]!.significant = adj[k]! < alpha;
  });
}

/** Case ids with a finite value for a model. */
function finiteIds(m: LeaderboardModel): string[] {
  return [...m.values].filter(([, v]) => Number.isFinite(v)).map(([id]) => id);
}

/**
 * The models the leaderboard orders on their shared cases. When all of them
 * share fewer than MIN_RANK_UNITS patients or cases, the model with the fewest
 * is left out, then the next, until the rest share enough (at least two stay).
 * If no such set exists, every model is kept: then nothing is settled anyway.
 */
function orderingSet<M>(
  models: readonly M[],
  sharedUnits: (ms: readonly M[]) => number,
  ownUnits: (m: M) => number
): M[] {
  if (models.length <= 2 || sharedUnits(models) >= MIN_RANK_UNITS) return [...models];
  const fewestFirst = [...models].sort((x, y) => ownUnits(x) - ownUnits(y));
  let kept = [...models];
  for (const m of fewestFirst) {
    if (kept.length <= 2) break;
    kept = kept.filter((k) => k !== m);
    if (sharedUnits(kept) >= MIN_RANK_UNITS) return kept;
  }
  return [...models];
}

/**
 * Paired t-test leaderboard across models scored on (mostly) the same cases.
 *
 * Each pair is aligned on its own shared cases, so a case missing for one model
 * only drops out of the comparisons that involve that model. The family of
 * p-values (all pairs, or every model vs the baseline) is adjusted by Holm or
 * Benjamini–Hochberg.
 *
 * Rank: models are ordered by their mean over the cases every model shares
 * (their own mean if none are shared); when some patient has several of those
 * cases, by the mean of the patients' averages, the quantity the clustered tests
 * use. A model that would leave fewer than MIN_RANK_UNITS shared is left out of
 * those cases (`unordered`, orderingSet) and listed after the others, by its own
 * mean. Walking down that order, a model joins the
 * current rank group unless its all-pairs adjusted comparison shows the group's
 * leader significantly better on the cases they share, on at least
 * MIN_RANK_UNITS patients or cases; then it starts a new group
 * whose rank is its position (competition ranking: 1, 1, 3). A significant result
 * the other way (possible when models are scored on different cases) keeps them
 * tied rather than contradict the ordering.
 *
 * Patients: when `clusterOf` is given and some patient has several of a pair's
 * shared cases, that pair's test (and so its adjusted p, significance and the rank)
 * runs on the patients' mean differences, df = patients − 1. Cases of one patient
 * are correlated, so testing them as independent overstates the evidence; the
 * case-level test and the patient-level bootstrap stay on the comparison as detail. In vs-baseline mode the rank is still
 * based on the all-pairs family (its size is returned as `rankFamilySize` so the UI
 * can say so), because a baseline-only family cannot order two non-baseline models.
 */
export function pairedLeaderboard(models: readonly LeaderboardModel[], opts: LeaderboardOptions = {}): Leaderboard {
  const mode = opts.mode ?? 'all-pairs';
  const higherIsBetter = opts.higherIsBetter ?? true;
  const alpha = opts.alpha ?? 0.05;
  const method = opts.adjust ?? 'holm';
  if (!(alpha > 0 && alpha < 0.5)) throw new Error(`Leaderboard: α must be between 0 and 0.5 (got ${alpha}).`);
  const ctx: CompareCtx = {
    higherIsBetter,
    alpha,
    margin: opts.equivalenceMargin,
    clusterOf: opts.clusterOf,
    bootstrap: opts.bootstrap,
  };
  const ids = new Set(models.map((m) => m.id));
  if (ids.size !== models.length) throw new Error('Leaderboard: model ids must be unique.');

  const allPairs: PairComparison[] = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      allPairs.push(compare(models[i]!, models[j]!, 'better-first', ctx));
    }
  }
  adjustFamily(allPairs, method, alpha);

  let comparisons: PairComparison[];
  if (mode === 'vs-baseline') {
    const base = models.find((m) => m.id === opts.baseline);
    if (!base) throw new Error(`Leaderboard: baseline "${opts.baseline ?? ''}" is not one of the models.`);
    comparisons = models
      .filter((m) => m !== base)
      .map((m) => compare(m, base, 'vs-baseline', ctx));
    adjustFamily(comparisons, method, alpha);
  } else {
    comparisons = allPairs;
  }

  // Ordering on the cases every model shares. A model with too few cases shared
  // with the others is left out of that set, so a handful of cases never sets
  // the order of the rest; it is listed after them, by its own mean.
  const clusterKey = (id: string) => opts.clusterOf?.(id) ?? `case:${id}`;
  const unitsOf = (ids: readonly string[]) => (opts.clusterOf ? new Set(ids.map(clusterKey)).size : ids.length);
  const sharedBy = (ms: readonly LeaderboardModel[]) =>
    [...(ms[0]?.values.keys() ?? [])].filter((id) => ms.every((m) => Number.isFinite(m.values.get(id) ?? NaN)));
  const orderedModels = orderingSet(models, (ms) => unitsOf(sharedBy(ms)), (m) => unitsOf(finiteIds(m)));
  const unordered = new Set(models.filter((m) => !orderedModels.includes(m)).map((m) => m.id));
  const common = sharedBy(orderedModels);
  // With several shared cases from one patient, each patient counts once, as in the tests.
  const clusterOfCommon = opts.clusterOf ? common.map(clusterKey) : null;
  const patients = clusterOfCommon ? new Set(clusterOfCommon).size : common.length;
  const orderUnit: Leaderboard['orderUnit'] = common.length === 0 ? 'own' : patients < common.length ? 'patient' : 'case';
  const sharedMean = (m: LeaderboardModel): number => {
    const v = common.map((id) => m.values.get(id)!);
    if (orderUnit !== 'patient') return mean(v);
    return mean(patientMeans(v, v, clusterOfCommon!).a);
  };
  const stats = models.map((m) => {
    const v = finiteValues(m);
    const mu = v.length ? mean(v) : NaN;
    const outside = unordered.has(m.id);
    const meanCommon = common.length && !outside ? mean(common.map((id) => m.values.get(id)!)) : NaN;
    return {
      id: m.id,
      n: v.length,
      mean: mu,
      sd: v.length > 1 ? sd(v, mu) : NaN,
      meanCommon,
      meanOrder: outside || orderUnit === 'own' ? mu : orderUnit === 'case' ? meanCommon : sharedMean(m),
      ...(outside ? { unordered: true as const } : {}),
    };
  });
  const key = (s: (typeof stats)[number]) => s.meanOrder;
  stats.sort((x, y) => {
    if (!!x.unordered !== !!y.unordered) return x.unordered ? 1 : -1;
    const kx = key(x);
    const ky = key(y);
    const fx = Number.isFinite(kx);
    const fy = Number.isFinite(ky);
    if (!fx || !fy) return fx === fy ? 0 : fx ? -1 : 1;
    return higherIsBetter ? ky - kx : kx - ky;
  });

  // A model drops below the group leader only when the leader is significantly better
  // on the cases they share. When the shared cases say the opposite of the ordering
  // (models scored on different cases), the two stay tied rather than contradict.
  // A test on fewer than MIN_RANK_UNITS patients or cases never moves a model down.
  const leaderClearlyBetter = (leader: string, y: string): boolean => {
    const c = allPairs.find((p) => (p.a === leader && p.b === y) || (p.a === y && p.b === leader));
    return c !== undefined && c.significant && c.units >= MIN_RANK_UNITS && betterOf(c, higherIsBetter) === leader;
  };
  const rows: LeaderboardRow[] = [];
  let leader = '';
  let groupRank = 0;
  stats.forEach((s, pos) => {
    if (pos === 0 || leaderClearlyBetter(leader, s.id)) {
      leader = s.id;
      groupRank = pos + 1;
    }
    rows.push({ ...s, rank: groupRank });
  });

  return {
    rows,
    comparisons,
    commonCases: common.length,
    unordered: [...unordered],
    orderUnit,
    orderUnits: orderUnit === 'own' ? 0 : patients,
    adjust: method,
    alpha,
    higherIsBetter,
    rankFamilySize: allPairs.length,
    testedPairs: allPairs.filter((c) => c.inference !== null).length,
  };
}
