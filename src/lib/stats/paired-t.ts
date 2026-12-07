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
 *    difference is not significant.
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
}

/** Pair two per-case metric maps by case id; report everything that was dropped. */
export function alignByCase(
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): PairAlignment {
  const out: PairAlignment = { caseIds: [], a: [], b: [], onlyA: [], onlyB: [], nonFinite: [] };
  for (const [id, va] of a) {
    const vb = b.get(id);
    if (vb === undefined) {
      out.onlyA.push(id);
      continue;
    }
    if (!Number.isFinite(va) || !Number.isFinite(vb)) {
      out.nonFinite.push(id);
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
  alignment: { n: number; onlyA: string[]; onlyB: string[]; nonFinite: string[] };
  test: PairedTResult | null;
  /** Adjusted two-sided p (NaN when the test could not run). */
  pAdjusted: number;
  significant: boolean;
  tost?: TostResult;
  /** vs-baseline mode with a margin: is model `a` non-inferior to the baseline `b`? */
  nonInferiority?: NonInferiorityResult;
  /** Patient-level paired bootstrap of the mean difference (when patient ids are known). */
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
  /** Mean over the cases every model shares (NaN if there are none). Used for ordering. */
  meanCommon: number;
}

export interface Leaderboard {
  rows: LeaderboardRow[];
  comparisons: PairComparison[];
  /** Cases with a finite value for every model. */
  commonCases: number;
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
    alignment: { n: al.caseIds.length, onlyA: al.onlyA, onlyB: al.onlyB, nonFinite: al.nonFinite },
  };
  if (al.caseIds.length < 2) {
    return {
      ...base,
      test: null,
      pAdjusted: NaN,
      significant: false,
      error:
        al.caseIds.length === 0
          ? 'No cases are shared; at least 2 paired cases are needed.'
          : 'Only 1 case is shared; at least 2 paired cases are needed.',
    };
  }
  const test = pairedTTest(al.a, al.b, { alpha });
  const out: PairComparison = { ...base, test, pAdjusted: test.pTwoSided, significant: false };
  if (margin !== undefined && margin > 0) {
    out.tost = tostPaired(al.a, al.b, -margin, margin, alpha);
    if (orient === 'vs-baseline') out.nonInferiority = nonInferiorityPaired(al.a, al.b, margin, { higherIsBetter, alpha });
  }
  if (ctx.clusterOf) {
    const cl = al.caseIds.map((id) => ctx.clusterOf!(id) ?? `case:${id}`);
    const k = new Set(cl).size;
    if (k < cl.length && k >= 2) {
      const d = al.a.map((v, i) => v - al.b[i]!);
      out.clusterBootstrap = pairedClusterBootstrap(d, cl, alpha, ctx.bootstrap ?? {});
    }
  }
  return out;
}

function adjustFamily(comps: PairComparison[], method: Adjustment, alpha: number): void {
  const idx = comps.map((c, i) => (c.test ? i : -1)).filter((i) => i >= 0);
  const adj = adjust(
    idx.map((i) => comps[i]!.test!.pTwoSided),
    method,
  );
  idx.forEach((i, k) => {
    comps[i]!.pAdjusted = adj[k]!;
    comps[i]!.significant = adj[k]! < alpha;
  });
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
 * (their own mean if none are shared). Walking down that order, a model joins the
 * current rank group when its all-pairs adjusted comparison with the group's
 * leader is not significant; otherwise it starts a new group whose rank is its
 * position (competition ranking: 1, 1, 3). In vs-baseline mode the rank is still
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

  // Ordering on the cases every model shares.
  const common = [...(models[0]?.values.keys() ?? [])].filter((id) =>
    models.every((m) => Number.isFinite(m.values.get(id) ?? NaN)),
  );
  const stats = models.map((m) => {
    const v = finiteValues(m);
    const mu = v.length ? mean(v) : NaN;
    return {
      id: m.id,
      n: v.length,
      mean: mu,
      sd: v.length > 1 ? sd(v, mu) : NaN,
      meanCommon: common.length ? mean(common.map((id) => m.values.get(id)!)) : NaN,
    };
  });
  const key = (s: (typeof stats)[number]) => (common.length ? s.meanCommon : s.mean);
  stats.sort((x, y) => {
    const kx = key(x);
    const ky = key(y);
    const fx = Number.isFinite(kx);
    const fy = Number.isFinite(ky);
    if (!fx || !fy) return fx === fy ? 0 : fx ? -1 : 1;
    return higherIsBetter ? ky - kx : kx - ky;
  });

  const pairSig = (x: string, y: string): boolean => {
    const c = allPairs.find((p) => (p.a === x && p.b === y) || (p.a === y && p.b === x));
    return c?.significant ?? false;
  };
  const rows: LeaderboardRow[] = [];
  let leader = '';
  let groupRank = 0;
  stats.forEach((s, pos) => {
    if (pos === 0 || pairSig(leader, s.id)) {
      leader = s.id;
      groupRank = pos + 1;
    }
    rows.push({ ...s, rank: groupRank });
  });

  return {
    rows,
    comparisons,
    commonCases: common.length,
    adjust: method,
    alpha,
    higherIsBetter,
    rankFamilySize: allPairs.length,
    testedPairs: allPairs.filter((c) => c.test !== null).length,
  };
}
