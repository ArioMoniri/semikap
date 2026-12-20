/**
 * The computations behind the figures of Evaluate › Many models, from
 * `tamias.benchmark.v1` records. Ported from the released line (v0.16.2,
 * src/lib/benchmark/figures.ts) and changed to follow the current app:
 *
 *  - Models are keyed as the paired comparison keys them (recordModelKey), and
 *    one record counts per dataset key, model and case: the latest
 *    (./compare latestByDatasetModel).
 *  - No model palette, no catalogue names and no † marker: colours come from
 *    the theme's chart tokens, model names from the records, and the
 *    catalogue is not on this line.
 *  - Cross-dataset pairs are ./compare crossDatasetPairs only: a dataset is
 *    never tested against its own post-processed copy (the same cases).
 *  - The post-processing test is the exact signed-rank test where it applies
 *    (../stats/multi-model signedRankTest).
 *  - Covariates are the case's own attributes and the reference volume of the
 *    structure on screen (v0.16.2 also offered liver-only volumes).
 *
 * Pure, no DOM. tests/benchmark-figures.test.ts.
 */
import type { BenchmarkRecord } from './types';
import { baseDatasetId, crossDatasetPairs, crossDatasetSummary, datasetKey, latestByDatasetModel, postprocessLabel, type CrossDatasetRow, type SegMetricKey } from './compare';
import { volumesMl } from './report-tables';
import { recordModelKey } from '../eval/compare-records';
import { logGamma, studentTCdf } from '../stats/corrected-tests';
import { normalCdf } from '../stats/normal';
import { chi2Sf, mannWhitneyU, signedRankTest } from '../stats/multi-model';
import { mulberry32 } from '../stats/paired-tests';
import { maxOf } from '../stats/extent';

/* ------------------------------------------------------------------ */
/* Small stats helpers                                                 */
/* ------------------------------------------------------------------ */

/** Linear-interpolated quantile (numpy default) of an ascending-sorted array. */
function quantileSorted(s: readonly number[], p: number): number {
  if (!s.length) return NaN;
  const r = p * (s.length - 1);
  const lo = Math.floor(r);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (r - lo);
}

function median(xs: readonly number[]): number {
  return quantileSorted([...xs].sort((a, b) => a - b), 0.5);
}

/** Average ranks (1 = smallest), ties averaged. */
function averageRanks(xs: readonly number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    for (let t = i; t <= j; t++) out[idx[t]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

/** Ranks with 1 = best. */
function bestRanks(xs: readonly number[], higherIsBetter: boolean): number[] {
  return averageRanks(xs.map((v) => (higherIsBetter ? -v : v)));
}

export interface Correlation {
  rho: number;
  p: number;
  n: number;
}

/** Spearman rank correlation with the t-approximation p-value (n − 2 df). */
export function spearman(x: readonly number[], y: readonly number[]): Correlation {
  const n = x.length;
  if (n < 3) return { rho: NaN, p: NaN, n };
  const rx = averageRanks(x);
  const ry = averageRanks(y);
  const mx = rx.reduce((a, b) => a + b, 0) / n;
  const my = ry.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (rx[i]! - mx) * (ry[i]! - my);
    sxx += (rx[i]! - mx) ** 2;
    syy += (ry[i]! - my) ** 2;
  }
  if (!sxx || !syy) return { rho: NaN, p: NaN, n };
  const rho = sxy / Math.sqrt(sxx * syy);
  if (Math.abs(rho) >= 1) return { rho, p: 0, n };
  const t = rho * Math.sqrt((n - 2) / (1 - rho * rho));
  return { rho, p: 2 * (1 - studentTCdf(Math.abs(t), n - 2)), n };
}

/** Kruskal–Wallis H (tie-corrected) with χ²(g − 1) p-value. */
export function kruskalWallis(groups: readonly (readonly number[])[]): { h: number; df: number; p: number } {
  const gs = groups.filter((g) => g.length);
  const all = gs.flat();
  const n = all.length;
  if (gs.length < 2 || n < 3) return { h: NaN, df: gs.length - 1, p: NaN };
  const r = averageRanks(all);
  let off = 0;
  let s = 0;
  for (const g of gs) {
    const sum = r.slice(off, off + g.length).reduce((a, b) => a + b, 0);
    s += (sum * sum) / g.length;
    off += g.length;
  }
  let h = (12 / (n * (n + 1))) * s - 3 * (n + 1);
  const counts = new Map<number, number>();
  for (const v of all) counts.set(v, (counts.get(v) ?? 0) + 1);
  let ties = 0;
  for (const t of counts.values()) ties += t ** 3 - t;
  const c = 1 - ties / (n ** 3 - n);
  h = c > 0 ? h / c : 0;
  return { h, df: gs.length - 1, p: chi2Sf(h, gs.length - 1) };
}

export function fmtP(p: number): string {
  return !Number.isFinite(p) ? 'p not estimable' : p < 0.001 ? 'p < 0.001' : `p = ${p.toFixed(3)}`;
}

/* ------------------------------------------------------------------ */
/* Record access                                                       */
/* ------------------------------------------------------------------ */

/** Segmentation records, one per dataset key, model and case: the latest. */
export function segRecords(records: readonly BenchmarkRecord[]): BenchmarkRecord[] {
  return [...latestByDatasetModel(records).values()].flat();
}

/** Finite metric of a record's label, or NaN. */
export function metricValue(r: BenchmarkRecord, label: number, metric: SegMetricKey): number {
  const v = r.segmentation?.find((s) => s.label === label)?.[metric];
  return typeof v === 'number' && Number.isFinite(v) ? v : NaN;
}

/** Reference volume (mL) of a label per `${datasetKey}/${caseId}`, from any record that scored it. */
function caseRefVolumes(records: readonly BenchmarkRecord[], label: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of records) {
    const m = r.segmentation?.find((s) => s.label === label);
    const v = m ? volumesMl(m) : null;
    if (v && Number.isFinite(v.ref)) out.set(`${datasetKey(r)}/${r.case.caseId}`, v.ref);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Tumour inclusion (liver/tumour records)                             */
/* ------------------------------------------------------------------ */

export interface InclusionPoint {
  dataset: string;
  model: string;
  caseId: string;
  inclusion: number;
  /** Whole-liver Dice (label 1 of the liver/tumour groups). */
  dice: number;
}

export function tumourInclusionPoints(records: readonly BenchmarkRecord[]): InclusionPoint[] {
  const out: InclusionPoint[] = [];
  for (const r of segRecords(records)) {
    if (r.labelGroups !== 'liver-tumour' || typeof r.tumourInclusion !== 'number' || !Number.isFinite(r.tumourInclusion)) continue;
    const dice = metricValue(r, 1, 'dice');
    if (!Number.isFinite(dice)) continue;
    out.push({ dataset: datasetKey(r), model: recordModelKey(r), caseId: r.case.caseId, inclusion: r.tumourInclusion, dice });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Lesion detection                                                    */
/* ------------------------------------------------------------------ */

export interface LesionStrip {
  dataset: string;
  model: string;
  cases: number;
  minVolumeMl: number;
  /** Per reference component (when the records carry them). */
  lesions: { caseId: string; index: number; volumeMl: number; detected: boolean; scored: boolean }[];
  tp: number;
  refLesions: number;
  fpPerCase: number;
}

export function lesionStrips(records: readonly BenchmarkRecord[]): LesionStrip[] {
  const out: LesionStrip[] = [];
  for (const [k, all] of latestByDatasetModel(records)) {
    const recs = all.filter((r) => r.lesions);
    if (!recs.length) continue;
    const [dataset, model] = JSON.parse(k) as [string, string];
    out.push({
      dataset,
      model,
      cases: recs.length,
      minVolumeMl: maxOf(recs.map((r) => r.lesions!.minVolumeMl)),
      lesions: recs.flatMap((r) =>
        (r.lesions!.refComponents ?? []).map((c, index) => ({
          caseId: r.case.caseId,
          index,
          volumeMl: c.volumeMl,
          detected: c.detected,
          scored: c.volumeMl >= r.lesions!.minVolumeMl - 1e-12,
        }))
      ),
      tp: recs.reduce((a, r) => a + r.lesions!.tp, 0),
      refLesions: recs.reduce((a, r) => a + r.lesions!.refLesions, 0),
      fpPerCase: recs.reduce((a, r) => a + r.lesions!.fpComponents, 0) / recs.length,
    });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Bootstrap rank uncertainty, concordance, critical difference        */
/* ------------------------------------------------------------------ */

export interface RankUncertainty {
  observed: number[];
  median: number[];
  lo: number[];
  hi: number[];
  /** freq[j][r − 1] = share of resamples in which model j had (rounded) rank r. */
  freq: number[][];
  reps: number;
}

/**
 * Rank of each model by its mean score, recomputed on `reps` bootstrap
 * resamples of the cases (mulberry32, fixed seed → deterministic).
 * `values` is cases × models.
 */
export function bootstrapRanks(values: readonly (readonly number[])[], hib: boolean, reps = 2000, seed = 1): RankUncertainty {
  const n = values.length;
  const k = values[0]?.length ?? 0;
  const meanRanks = (rows: readonly (readonly number[])[]) => {
    const m = new Array<number>(k).fill(0);
    for (const r of rows) for (let j = 0; j < k; j++) m[j]! += r[j]!;
    return bestRanks(m, hib);
  };
  const observed = meanRanks(values);
  const rnd = mulberry32(seed);
  const all: number[][] = Array.from({ length: k }, () => []);
  const freq = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const sample: (readonly number[])[] = new Array(n);
  for (let b = 0; b < reps; b++) {
    for (let i = 0; i < n; i++) sample[i] = values[Math.floor(rnd() * n)]!;
    const r = meanRanks(sample);
    for (let j = 0; j < k; j++) {
      all[j]!.push(r[j]!);
      freq[j]![Math.min(k, Math.max(1, Math.round(r[j]!))) - 1]! += 1 / reps;
    }
  }
  const sorted = all.map((a) => a.sort((x, y) => x - y));
  return {
    observed,
    median: sorted.map((s) => quantileSorted(s, 0.5)),
    lo: sorted.map((s) => quantileSorted(s, 0.025)),
    hi: sorted.map((s) => quantileSorted(s, 0.975)),
    freq,
    reps,
  };
}

/**
 * Kendall's coefficient of concordance W over cases (raters) ranking the
 * models (objects): W = 12·S / (n²(k³ − k)), no tie correction.
 */
export function kendallW(values: readonly (readonly number[])[], hib: boolean): number {
  const n = values.length;
  const k = values[0]?.length ?? 0;
  if (n < 1 || k < 2) return NaN;
  const sums = new Array<number>(k).fill(0);
  for (const row of values) bestRanks(row, hib).forEach((r, j) => (sums[j]! += r));
  const mean = (n * (k + 1)) / 2;
  const s = sums.reduce((a, v) => a + (v - mean) ** 2, 0);
  return (12 * s) / (n * n * (k ** 3 - k));
}

/**
 * Maximal groups [i, j] (indices into ascending mean ranks) whose rank span is
 * ≤ CD — models not significantly different by Nemenyi (Demšar 2006, Fig. 1).
 */
export function nemenyiCliques(sortedRanks: readonly number[], cd: number): [number, number][] {
  const k = sortedRanks.length;
  const out: [number, number][] = [];
  for (let i = 0; i < k; i++) {
    let j = i;
    while (j + 1 < k && sortedRanks[j + 1]! - sortedRanks[i]! <= cd + 1e-12) j++;
    if (j > i && !out.some(([a, b]) => a <= i && j <= b)) out.push([i, j]);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Power / sample size                                                 */
/* ------------------------------------------------------------------ */

/** Student-t quantile by bisection on the CDF. */
export function tQuantile(p: number, df: number): number {
  let lo = -1e3;
  let hi = 1e3;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (studentTCdf(mid, df) < p) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-10) break;
  }
  return (lo + hi) / 2;
}

const T_CRIT = new Map<string, number>();

/**
 * Power of the two-sided paired t-test (exact, noncentral t): δ = Δ/(sd/√n),
 * P(|T'| > t_{1−α/2,n−1}), integrating over the scaled χ distribution.
 */
export function pairedTPower(delta: number, sd: number, n: number, alpha: number): number {
  if (!(sd > 0) || n < 2) return NaN;
  const df = n - 1;
  const nc = delta / (sd / Math.sqrt(n));
  const tcKey = `${df}|${alpha}`;
  let tc = T_CRIT.get(tcKey);
  if (tc === undefined) {
    tc = tQuantile(1 - alpha / 2, df);
    T_CRIT.set(tcKey, tc);
  }
  // s = sqrt(V/df), V ~ χ²_df → f(s) = 2·df·s·f_χ²(df·s²)
  const logC = Math.log(2 * df) - (df / 2) * Math.log(2) - logGamma(df / 2);
  const fS = (s: number) => {
    if (s <= 0) return 0;
    const v = df * s * s;
    return Math.exp(logC + Math.log(s) + (df / 2 - 1) * Math.log(v) - v / 2);
  };
  const sMax = 1 + 10 / Math.sqrt(2 * df) + 2;
  const m = 400;
  const h = sMax / m;
  let acc = 0;
  for (let i = 0; i <= m; i++) {
    const s = i * h;
    const w = i === 0 || i === m ? 1 : i % 2 ? 4 : 2;
    const g = 1 - normalCdf(tc * s - nc) + normalCdf(-tc * s - nc);
    acc += w * fS(s) * g;
  }
  return Math.min(1, Math.max(0, (acc * h) / 3));
}

const UNIT_MDD = new Map<string, number>();

/**
 * Smallest mean paired difference detectable with the given power. Power depends on Δ/sd only,
 * so the MDD is sd × the MDD at sd = 1, cached per (n, α, power).
 */
export function minDetectableDiff(sd: number, n: number, alpha: number, power = 0.8): number {
  if (!(sd > 0) || n < 2) return NaN;
  const key = `${n}|${alpha}|${power}`;
  let unit = UNIT_MDD.get(key);
  if (unit === undefined) {
    let lo = 0;
    let hi = 50;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (pairedTPower(mid, 1, n, alpha) < power) lo = mid;
      else hi = mid;
    }
    unit = hi;
    UNIT_MDD.set(key, unit);
  }
  return sd * unit;
}

/** Smallest n (≥ 3) reaching `power` for a mean paired difference Δ, or NaN beyond `maxN`. */
export function nForDelta(delta: number, sd: number, alpha: number, power = 0.8, maxN = 20000): number {
  if (!(sd > 0)) return NaN;
  if (pairedTPower(delta, sd, maxN, alpha) < power) return NaN;
  let lo = 2;
  let hi = maxN;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pairedTPower(delta, sd, mid, alpha) >= power) hi = mid;
    else lo = mid;
  }
  return Math.max(3, hi);
}

export interface PowerAnalysis {
  n: number;
  k: number;
  pairs: number;
  alpha: number;
  sdMedian: number;
  sdQ25: number;
  sdQ75: number;
  mddAtN: number;
  curve: { n: number; mdd: number; lo: number; hi: number }[];
  nFor: { delta: number; n: number; nLo: number; nHi: number }[];
}

/** Power from the SDs of all pairwise paired differences (cases × models), Bonferroni α = 0.05 / pairs. */
export function powerAnalysis(values: readonly (readonly number[])[], deltas = [0.01, 0.02], power = 0.8): PowerAnalysis | null {
  const n = values.length;
  const k = values[0]?.length ?? 0;
  if (n < 3 || k < 2) return null;
  const sds: number[] = [];
  for (let a = 0; a < k; a++)
    for (let b = a + 1; b < k; b++) {
      const d = values.map((r) => r[a]! - r[b]!);
      const m = d.reduce((x, y) => x + y, 0) / n;
      sds.push(Math.sqrt(d.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1)));
    }
  const s = sds.filter((v) => v > 0).sort((x, y) => x - y);
  if (!s.length) return null;
  const pairs = (k * (k - 1)) / 2;
  const alpha = 0.05 / pairs;
  const sdMedian = quantileSorted(s, 0.5);
  const sdQ25 = quantileSorted(s, 0.25);
  const sdQ75 = quantileSorted(s, 0.75);
  const ns: number[] = [];
  for (let v = 3; v <= 1000; v = Math.max(v + 1, Math.round(v * 1.15))) ns.push(v);
  if (!ns.includes(n)) ns.push(n);
  ns.sort((a, b) => a - b);
  return {
    n,
    k,
    pairs,
    alpha,
    sdMedian,
    sdQ25,
    sdQ75,
    mddAtN: minDetectableDiff(sdMedian, n, alpha, power),
    curve: ns.map((v) => ({
      n: v,
      mdd: minDetectableDiff(sdMedian, v, alpha, power),
      lo: minDetectableDiff(sdQ25, v, alpha, power),
      hi: minDetectableDiff(sdQ75, v, alpha, power),
    })),
    nFor: deltas.map((d) => ({
      delta: d,
      n: nForDelta(d, sdMedian, alpha, power),
      nLo: nForDelta(d, sdQ25, alpha, power),
      nHi: nForDelta(d, sdQ75, alpha, power),
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Runtime                                                             */
/* ------------------------------------------------------------------ */

export interface RuntimeGroup {
  model: string;
  dataset: string;
  seconds: { caseId: string; s: number }[];
}

/**
 * Inference seconds per model × base dataset, one per case: post-processing
 * variants share the inference, so the latest raw record's time is used, or
 * a variant's where the case has no raw record.
 */
export function runtimeGroups(records: readonly BenchmarkRecord[]): RuntimeGroup[] {
  const g = new Map<string, Map<string, { s: number; raw: boolean }>>();
  for (const r of records) {
    if (r.task !== 'segmentation' || !(Number.isFinite(r.runtime?.inferMs) && r.runtime.inferMs > 0)) continue;
    const k = JSON.stringify([recordModelKey(r), baseDatasetId(datasetKey(r))]);
    const m = g.get(k) ?? new Map<string, { s: number; raw: boolean }>();
    const raw = !postprocessLabel(r);
    if (raw || !m.get(r.case.caseId)?.raw) m.set(r.case.caseId, { s: r.runtime.inferMs / 1000, raw });
    g.set(k, m);
  }
  return [...g]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, m]) => {
      const [model, dataset] = JSON.parse(k) as [string, string];
      return { model, dataset, seconds: [...m].map(([caseId, v]) => ({ caseId, s: v.s })) };
    });
}

/* ------------------------------------------------------------------ */
/* Case covariates                                                     */
/* ------------------------------------------------------------------ */

export interface Covariate {
  id: string;
  label: string;
  kind: 'numeric' | 'categorical';
}

/**
 * The case attributes that may become a figure, and their names. An allow-list: a key a
 * results file brings that is not here (an accession number, a free-text note) is never
 * shown or exported, nor are its values.
 */
const META_LABEL: Record<string, string> = {
  sliceThicknessMm: 'Slice thickness (mm)',
  modality: 'Modality',
  bodyPart: 'Body part',
  ageYears: 'Age (years)',
  contrast: 'Contrast',
  manufacturer: 'Scanner manufacturer',
  modelName: 'Scanner model',
  sex: 'Sex',
  phase: 'Contrast phase',
};


/** Case attributes that vary across the cases (≥ 2 distinct values), and the reference volume of `label`. */
export function availableCovariates(records: readonly BenchmarkRecord[], label: number): Covariate[] {
  const seg = segRecords(records);
  const out: Covariate[] = [];
  if (new Set(caseRefVolumes(seg, label).values()).size >= 2) out.push({ id: 'refMl', label: 'Reference volume (mL)', kind: 'numeric' });
  const values = new Map<string, Set<string>>();
  const kinds = new Map<string, Set<string>>();
  for (const r of seg) {
    for (const [k, v] of Object.entries((r.case.meta ?? {}) as Record<string, unknown>)) {
      if (!Object.hasOwn(META_LABEL, k) || v === undefined || v === null || typeof v === 'object') continue;
      (values.get(k) ?? values.set(k, new Set()).get(k)!).add(String(v));
      (kinds.get(k) ?? kinds.set(k, new Set()).get(k)!).add(typeof v);
    }
  }
  for (const [k, vs] of [...values].sort(([a], [b]) => a.localeCompare(b))) {
    if (vs.size < 2) continue;
    const numeric = [...kinds.get(k)!].every((t) => t === 'number');
    if (!numeric && vs.size > 12) continue;
    out.push({ id: `meta.${k}`, label: META_LABEL[k]!, kind: numeric ? 'numeric' : 'categorical' });
  }
  return out;
}

export interface CovariatePoint {
  dataset: string;
  model: string;
  caseId: string;
  x: number | string;
  y: number;
}

export function covariatePoints(records: readonly BenchmarkRecord[], cov: Covariate, label: number, metric: SegMetricKey): CovariatePoint[] {
  const seg = segRecords(records);
  const ref = caseRefVolumes(seg, label);
  const out: CovariatePoint[] = [];
  for (const r of seg) {
    const y = metricValue(r, label, metric);
    if (!Number.isFinite(y)) continue;
    let x: number | string | undefined;
    if (cov.id === 'refMl') x = ref.get(`${datasetKey(r)}/${r.case.caseId}`);
    else if (cov.id.startsWith('meta.')) {
      const key = cov.id.slice(5);
      const v = Object.hasOwn(META_LABEL, key) ? (r.case.meta as Record<string, unknown> | undefined)?.[key] : undefined;
      if (v !== undefined && v !== null && typeof v !== 'object') x = cov.kind === 'numeric' ? Number(v) : String(v);
    }
    if (x === undefined || (typeof x === 'number' && !Number.isFinite(x))) continue;
    out.push({ dataset: datasetKey(r), model: recordModelKey(r), caseId: r.case.caseId, x, y });
  }
  return out;
}

/** Association test for one dataset's covariate points: Spearman (numeric), Mann-Whitney (2 groups) or Kruskal–Wallis. */
export function covariateTest(points: readonly CovariatePoint[], kind: Covariate['kind']): string {
  if (kind === 'numeric') {
    const c = spearman(
      points.map((p) => p.x as number),
      points.map((p) => p.y)
    );
    return Number.isFinite(c.rho) ? `Spearman ρ = ${c.rho.toFixed(2)} (${fmtP(c.p)}), n = ${c.n}` : `n = ${c.n}; ρ undefined`;
  }
  const cats = [...new Set(points.map((p) => String(p.x)))].sort();
  const groups = cats.map((c) => points.filter((p) => String(p.x) === c).map((p) => p.y));
  if (groups.length === 2 && groups[0]!.length && groups[1]!.length) {
    const mw = mannWhitneyU(groups[0]!, groups[1]!);
    return `Mann-Whitney ${fmtP(mw.pValue)} (${cats[0]} vs ${cats[1]}), n = ${points.length}`;
  }
  const kw = kruskalWallis(groups);
  return Number.isFinite(kw.h) ? `Kruskal–Wallis H(${kw.df}) = ${kw.h.toFixed(2)} (${fmtP(kw.p)}), n = ${points.length}` : `n = ${points.length}`;
}

/* ------------------------------------------------------------------ */
/* Post-processing effect                                              */
/* ------------------------------------------------------------------ */

export interface PostprocessRow {
  model: string;
  raw: number;
  n: number;
  variants: { variant: string; median: number; rawMedian: number; n: number; p: number }[];
}
export interface PostprocessBlock {
  base: string;
  variants: string[];
  rows: PostprocessRow[];
}

/** Paired raw vs post-processed medians per model, for every dataset that has variants. */
export function postprocessComparison(records: readonly BenchmarkRecord[], label: number, metric: SegMetricKey): PostprocessBlock[] {
  const seg = segRecords(records);
  const byBase = new Map<string, Set<string>>();
  for (const r of seg) {
    const b = baseDatasetId(datasetKey(r));
    (byBase.get(b) ?? byBase.set(b, new Set()).get(b)!).add(postprocessLabel(r));
  }
  const out: PostprocessBlock[] = [];
  for (const [base, vs] of [...byBase].sort(([a], [b]) => a.localeCompare(b))) {
    if (!vs.has('') || vs.size < 2) continue;
    const variants = [...vs].filter(Boolean).sort();
    const val = new Map<string, number>(); // variant|model|case
    const inBase = seg.filter((r) => baseDatasetId(datasetKey(r)) === base);
    for (const r of inBase) {
      const y = metricValue(r, label, metric);
      if (Number.isFinite(y)) val.set(JSON.stringify([postprocessLabel(r), recordModelKey(r), r.case.caseId]), y);
    }
    const models = [...new Set(inBase.map(recordModelKey))].sort();
    const rows: PostprocessRow[] = [];
    for (const model of models) {
      const rawCases = inBase.filter((r) => !postprocessLabel(r) && recordModelKey(r) === model).map((r) => r.case.caseId);
      const rawVals = rawCases.map((c) => val.get(JSON.stringify(['', model, c]))).filter((v): v is number => v !== undefined);
      if (!rawVals.length) continue;
      const vrows = variants
        .map((variant) => {
          const pairs = rawCases
            .map((c) => [val.get(JSON.stringify(['', model, c])), val.get(JSON.stringify([variant, model, c]))] as const)
            .filter((p): p is readonly [number, number] => p[0] !== undefined && p[1] !== undefined);
          if (!pairs.length) return null;
          const d = pairs.map(([a, b]) => b - a);
          const p = d.some((x) => x !== 0) ? signedRankTest(d.filter((x) => x !== 0)).pValue : 1;
          return { variant, median: median(pairs.map((q) => q[1])), rawMedian: median(pairs.map((q) => q[0])), n: pairs.length, p };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (!vrows.length) continue;
      rows.push({ model, raw: median(rawVals), n: rawVals.length, variants: vrows });
    }
    if (rows.length) out.push({ base, variants, rows });
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Across datasets                                                     */
/* ------------------------------------------------------------------ */

/** Per dataset pair (./compare crossDatasetPairs), the models scored on either dataset; pairs with none are left out. */
export function crossDatasetFigures(
  records: readonly BenchmarkRecord[],
  q: { label: number; metric: SegMetricKey; datasets: readonly string[] }
): { pair: [string, string]; rows: CrossDatasetRow[] }[] {
  return crossDatasetPairs(q.datasets)
    .map((pair) => ({
      pair,
      rows: crossDatasetSummary(records, { label: q.label, metric: q.metric, datasets: pair }).filter((r) => r.n.some((x) => x > 0)),
    }))
    .filter((x) => x.rows.length > 0);
}
