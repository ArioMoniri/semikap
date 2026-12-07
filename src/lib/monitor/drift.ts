/**
 * Drift detection for monitoring records, in three layers:
 *
 *  - Input drift: has what the model sees changed? Per DICOM field, the
 *    baseline window is compared with the monitoring window: chi-square test
 *    of homogeneity, PSI and new-category alerts for categorical fields
 *    (scanner, software version, kernel, ...); two-sample KS and PSI for
 *    numeric fields (kVp, slice thickness).
 *  - Output drift: has what the model says changed? The AI positive rate is
 *    tracked exam by exam with Bernoulli CUSUM and Page–Hinkley detectors
 *    against the baseline rate, upwards and downwards; the score distribution
 *    is compared with KS. Optionally per stratum (e.g. per scanner).
 *  - Performance drift: has agreement with the reference changed? Uses the
 *    labels that have arrived (reads, or adjudicated truth): agreement in each
 *    window with a two-proportion z-test, Bernoulli CUSUM on discordance, and
 *    the label lag.
 *
 * Default parameters are in {@link DRIFT_DEFAULTS} and explained in
 * docs/MONITORING.md. Alarms are reported at onset: the first exam at which a
 * statistic crosses its limit, once per excursion. Pure functions.
 */

import { binaryPairs, proportion, type Proportion, type ReferenceKind } from './concordance';
import type { MonitorRecord } from './schema';
import {
  chiSquareHomogeneity,
  ksTwoSample,
  numericPsi,
  psiFromCounts,
  twoProportionZ,
  type ChiSquareResult,
  type KsResult,
  type TwoProportionResult,
} from './stats';

/** Documented defaults. See docs/MONITORING.md, "Drift alarms". */
export const DRIFT_DEFAULTS = {
  /** Share of exams (earliest first) used as baseline when no dates are given. */
  baselineFraction: 1 / 3,
  /** Significance level for chi-square and KS input-drift tests. */
  alpha: 0.01,
  /** PSI at or above this raises an alarm; at or above `psiWarning`, a warning. */
  psiAlarm: 0.25,
  psiWarning: 0.1,
  /** Minimum exams in each window before an input or score test is run. */
  minSamples: 30,
  /** Minimum baseline exams in a stratum before its own CUSUM is run. */
  minStratumBaseline: 15,
  /** Shift of interest for the positive rate and discordance: p1 = p0 × ratio (up) or p0 / ratio (down). */
  shiftRatio: 1.5,
  /** Bernoulli CUSUM decision interval h (log-likelihood units). */
  cusumH: 4,
  /** Page–Hinkley tolerance δ = (p1 − p0) / 2 and threshold λ = phLambdaSigmas × √(p0(1 − p0)). */
  phLambdaSigmas: 20,
} as const;

export type DriftParameters = typeof DRIFT_DEFAULTS;

// ---------------------------------------------------------------------------
// SPC primitives
// ---------------------------------------------------------------------------

/** Indices where a statistic first exceeds `limit` in each excursion. */
function onsets(series: readonly number[], limit: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < series.length; i++) {
    if (series[i]! > limit && (i === 0 || series[i - 1]! <= limit)) out.push(i);
  }
  return out;
}

export interface TabularCusumResult {
  upper: number[];
  lower: number[];
  alarms: { index: number; direction: 'up' | 'down' }[];
}

/**
 * Two-sided tabular CUSUM: S⁺ₜ = max(0, S⁺ₜ₋₁ + xₜ − μ₀ − k),
 * S⁻ₜ = max(0, S⁻ₜ₋₁ + μ₀ − xₜ − k); alarm when either exceeds h.
 */
export function tabularCusum(x: readonly number[], p: { mu0: number; k: number; h: number }): TabularCusumResult {
  const upper: number[] = [];
  const lower: number[] = [];
  let su = 0;
  let sl = 0;
  for (const v of x) {
    su = Math.max(0, su + v - p.mu0 - p.k);
    sl = Math.max(0, sl + p.mu0 - v - p.k);
    upper.push(su);
    lower.push(sl);
  }
  const alarms = [
    ...onsets(upper, p.h).map((index) => ({ index, direction: 'up' as const })),
    ...onsets(lower, p.h).map((index) => ({ index, direction: 'down' as const })),
  ].sort((a, b) => a.index - b.index);
  return { upper, lower, alarms };
}

export interface BernoulliCusumResult {
  s: number[];
  alarms: number[];
  weights: { positive: number; negative: number };
}

/**
 * Bernoulli CUSUM (Reynolds & Stoumbos) for a shift p0 → p1: each 1 adds
 * ln(p1/p0), each 0 adds ln((1−p1)/(1−p0)); Sₜ = max(0, Sₜ₋₁ + w); alarm when
 * Sₜ > h. Works for upward (p1 > p0) and downward (p1 < p0) shifts.
 */
export function bernoulliCusum(seq: readonly (0 | 1)[], p: { p0: number; p1: number; h: number }): BernoulliCusumResult {
  const wPos = Math.log(p.p1 / p.p0);
  const wNeg = Math.log((1 - p.p1) / (1 - p.p0));
  const s: number[] = [];
  let acc = 0;
  for (const v of seq) {
    acc = Math.max(0, acc + (v === 1 ? wPos : wNeg));
    s.push(acc);
  }
  return { s, alarms: onsets(s, p.h), weights: { positive: wPos, negative: wNeg } };
}

export interface PageHinkleyResult {
  ph: number[];
  alarms: number[];
}

/**
 * Page–Hinkley test for an upward shift in the mean: mₜ = Σ(xᵢ − x̄ᵢ − δ),
 * Mₜ = min mᵢ, PHₜ = mₜ − Mₜ; alarm when PHₜ > λ. With `mean` given, x̄ᵢ is that
 * fixed reference (the baseline); otherwise it is the running mean including
 * the current sample. Apply to −x for a downward shift.
 */
export function pageHinkley(
  x: readonly number[],
  p: { delta: number; lambda: number; mean?: number },
): PageHinkleyResult {
  const ph: number[] = [];
  let m = 0;
  let minM = 0;
  let total = 0;
  x.forEach((v, i) => {
    total += v;
    const ref = p.mean ?? total / (i + 1);
    m += v - ref - p.delta;
    minM = Math.min(minM, m);
    ph.push(m - minM);
  });
  return { ph, alarms: onsets(ph, p.lambda) };
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

export interface WindowRange {
  /** Inclusive lower bound (ISO date or date-time). */
  from?: string;
  /** Exclusive upper bound. */
  to?: string;
}

export interface WindowConfig {
  baseline?: WindowRange;
  monitoring?: WindowRange;
  /** Used when `baseline` is not given: earliest share of exams as baseline. */
  baselineFraction?: number;
}

/** Which timestamp orders and windows the records. */
export type TimeIndex = 'exam' | 'label';

export interface Windows {
  baseline: MonitorRecord[];
  monitoring: MonitorRecord[];
  /** Records with no timestamp for the chosen index (e.g. reads still pending). */
  unplaced: MonitorRecord[];
  indexBy: TimeIndex;
  config: WindowConfig;
}

function timeOf(r: MonitorRecord, by: TimeIndex): number {
  if (by === 'exam') return Date.parse(r.examDateTime);
  return r.read?.labelDateTime ? Date.parse(r.read.labelDateTime) : NaN;
}

function inRange(t: number, range: WindowRange): boolean {
  if (range.from !== undefined && t < Date.parse(range.from)) return false;
  if (range.to !== undefined && t >= Date.parse(range.to)) return false;
  return true;
}

/**
 * Split records into a baseline and a monitoring window, both sorted by time.
 * With explicit date ranges, a missing monitoring range means "everything from
 * the end of the baseline on". Without them, the earliest
 * `baselineFraction` (default one third) of exams is the baseline.
 */
export function splitWindows(records: readonly MonitorRecord[], cfg: WindowConfig = {}, indexBy: TimeIndex = 'exam'): Windows {
  const placed: { r: MonitorRecord; t: number }[] = [];
  const unplaced: MonitorRecord[] = [];
  for (const r of records) {
    const t = timeOf(r, indexBy);
    if (Number.isFinite(t)) placed.push({ r, t });
    else unplaced.push(r);
  }
  placed.sort((a, b) => a.t - b.t);
  if (cfg.baseline) {
    const base = cfg.baseline;
    const mon: WindowRange = cfg.monitoring ?? (base.to !== undefined ? { from: base.to } : {});
    return {
      baseline: placed.filter((p) => inRange(p.t, base)).map((p) => p.r),
      monitoring: placed.filter((p) => inRange(p.t, mon)).map((p) => p.r),
      unplaced,
      indexBy,
      config: { baseline: base, monitoring: mon },
    };
  }
  const fraction = cfg.baselineFraction ?? DRIFT_DEFAULTS.baselineFraction;
  const cut = Math.floor(placed.length * fraction);
  return {
    baseline: placed.slice(0, cut).map((p) => p.r),
    monitoring: placed.slice(cut).map((p) => p.r),
    unplaced,
    indexBy,
    config: { baselineFraction: fraction },
  };
}

// ---------------------------------------------------------------------------
// Alarms
// ---------------------------------------------------------------------------

export type DriftLayer = 'input' | 'output' | 'performance';

export interface DriftAlarm {
  layer: DriftLayer;
  severity: 'alarm' | 'warning';
  method: 'chi-square' | 'ks' | 'psi' | 'new-category' | 'bernoulli-cusum' | 'page-hinkley' | 'two-proportion-z';
  field?: string;
  stratum?: string;
  direction?: 'up' | 'down';
  statistic: number;
  threshold: number;
  /** Exam at which the alarm started, when the method is sequential. */
  examId?: string;
  at?: string;
  message: string;
}

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}

function fmtP(p: number): string {
  return p < 0.001 ? '< 0.001' : p.toFixed(3);
}

// ---------------------------------------------------------------------------
// Input drift
// ---------------------------------------------------------------------------

export const CATEGORICAL_FIELDS = [
  'site',
  'manufacturer',
  'scannerModel',
  'stationName',
  'softwareVersion',
  'convolutionKernel',
  'modality',
  'bodyPart',
  'sex',
  'ageBand',
] as const;
export const NUMERIC_FIELDS = ['kvp', 'sliceThicknessMm'] as const;

type CategoricalField = (typeof CATEGORICAL_FIELDS)[number];
type NumericField = (typeof NUMERIC_FIELDS)[number];

export interface FieldDrift {
  field: CategoricalField | NumericField;
  kind: 'categorical' | 'numeric';
  status: 'tested' | 'insufficient-data';
  nBaseline: number;
  nMonitoring: number;
  chi2?: ChiSquareResult;
  ks?: KsResult;
  psi: number;
  categories?: { value: string; baseline: number; monitoring: number }[];
  newCategories: string[];
  alarm: boolean;
  warning: boolean;
}

export interface InputDriftResult {
  fields: FieldDrift[];
  alarms: DriftAlarm[];
}

const MISSING = '(missing)';

/**
 * Compare each DICOM field between the windows. Missing values count as their
 * own category so a field that stops being populated is visible.
 */
export function inputDrift(w: Windows, params: Partial<DriftParameters> = {}): InputDriftResult {
  const p = { ...DRIFT_DEFAULTS, ...params };
  const fields: FieldDrift[] = [];
  const alarms: DriftAlarm[] = [];
  const enough = w.baseline.length >= p.minSamples && w.monitoring.length >= p.minSamples;

  for (const field of CATEGORICAL_FIELDS) {
    const count = (rs: MonitorRecord[]) => {
      const m = new Map<string, number>();
      for (const r of rs) {
        const v = r[field] ?? MISSING;
        m.set(v, (m.get(v) ?? 0) + 1);
      }
      return m;
    };
    const cb = count(w.baseline);
    const cm = count(w.monitoring);
    const values = [...new Set([...cb.keys(), ...cm.keys()])].sort();
    if (values.length === 1 && values[0] === MISSING) continue; // field never populated
    const base = values.map((v) => cb.get(v) ?? 0);
    const mon = values.map((v) => cm.get(v) ?? 0);
    const categories = values.map((value, i) => ({ value, baseline: base[i]!, monitoring: mon[i]! }));
    const newCategories = enough ? values.filter((v, i) => base[i] === 0 && mon[i]! > 0 && v !== MISSING) : [];
    const chi2 = enough ? chiSquareHomogeneity(base, mon) : undefined;
    const psi = enough ? psiFromCounts(base, mon) : NaN;
    const alarm = enough && ((chi2!.df > 0 && chi2!.p < p.alpha) || psi >= p.psiAlarm || newCategories.length > 0);
    const warning = enough && !alarm && psi >= p.psiWarning;
    fields.push({
      field,
      kind: 'categorical',
      status: enough ? 'tested' : 'insufficient-data',
      nBaseline: w.baseline.length,
      nMonitoring: w.monitoring.length,
      ...(chi2 ? { chi2 } : {}),
      psi,
      categories,
      newCategories,
      alarm,
      warning,
    });
    if (!enough) continue;
    for (const v of newCategories) {
      const first = w.monitoring.find((r) => (r[field] ?? MISSING) === v)!;
      alarms.push({
        layer: 'input',
        severity: 'alarm',
        method: 'new-category',
        field,
        statistic: cm.get(v) ?? 0,
        threshold: 0,
        examId: first.examId,
        at: first.examDateTime,
        message: `${field}: new value "${v}" first seen ${first.examDateTime.slice(0, 10)} (${cm.get(v)} exams in the monitoring window, none in baseline).`,
      });
    }
    if (chi2 && chi2.df > 0 && chi2.p < p.alpha) {
      alarms.push({
        layer: 'input',
        severity: 'alarm',
        method: 'chi-square',
        field,
        statistic: chi2.chi2,
        threshold: p.alpha,
        message: `${field}: distribution changed between windows (chi-square ${fmt(chi2.chi2, 2)}, df ${chi2.df}, p ${fmtP(chi2.p)}; PSI ${fmt(psi, 2)}).`,
      });
    } else if (psi >= p.psiWarning) {
      alarms.push({
        layer: 'input',
        severity: psi >= p.psiAlarm ? 'alarm' : 'warning',
        method: 'psi',
        field,
        statistic: psi,
        threshold: psi >= p.psiAlarm ? p.psiAlarm : p.psiWarning,
        message: `${field}: population stability index ${fmt(psi, 2)} between windows.`,
      });
    }
  }

  for (const field of NUMERIC_FIELDS) {
    const xb = w.baseline.map((r) => r[field]).filter((v): v is number => v !== undefined);
    const xm = w.monitoring.map((r) => r[field]).filter((v): v is number => v !== undefined);
    if (xb.length === 0 && xm.length === 0) continue;
    const ok = xb.length >= p.minSamples && xm.length >= p.minSamples;
    const ks = ok ? ksTwoSample(xb, xm) : undefined;
    const psi = ok ? numericPsi(xb, xm) : NaN;
    const alarm = ok && (ks!.p < p.alpha || psi >= p.psiAlarm);
    fields.push({
      field,
      kind: 'numeric',
      status: ok ? 'tested' : 'insufficient-data',
      nBaseline: xb.length,
      nMonitoring: xm.length,
      ...(ks ? { ks } : {}),
      psi,
      newCategories: [],
      alarm,
      warning: ok && !alarm && psi >= p.psiWarning,
    });
    if (ks && alarm) {
      alarms.push({
        layer: 'input',
        severity: 'alarm',
        method: 'ks',
        field,
        statistic: ks.d,
        threshold: p.alpha,
        message: `${field}: distribution changed between windows (KS D ${fmt(ks.d)}, p ${fmtP(ks.p)}; PSI ${fmt(psi, 2)}).`,
      });
    }
  }
  return { fields, alarms };
}

// ---------------------------------------------------------------------------
// Output drift
// ---------------------------------------------------------------------------

type StratumField = CategoricalField;

export interface OutputDriftResult {
  stratum?: string;
  baselineRate: number;
  monitoringRate: number;
  nBaseline: number;
  nMonitoring: number;
  cusumUp: BernoulliCusumResult;
  cusumDown: BernoulliCusumResult;
  phUp: PageHinkleyResult;
  phDown: PageHinkleyResult;
  phLambda: number;
  scoreKs?: KsResult;
  scorePsi?: number;
  /** Per-stratum results when `stratifyBy` was given. */
  strata?: OutputDriftResult[];
  alarms: DriftAlarm[];
  note?: string;
}

function binaryAi(rs: readonly MonitorRecord[]): MonitorRecord[] {
  return rs.filter((r) => r.ai.result === 'positive' || r.ai.result === 'negative');
}

function emptySeq(): { cusum: BernoulliCusumResult; ph: PageHinkleyResult } {
  return { cusum: { s: [], alarms: [], weights: { positive: NaN, negative: NaN } }, ph: { ph: [], alarms: [] } };
}

/** Sequential detectors on a 0/1 sequence against baseline rate p0, both directions. */
function rateDetectors(
  seq: readonly (0 | 1)[],
  p0: number,
  p: DriftParameters,
): Pick<OutputDriftResult, 'cusumUp' | 'cusumDown' | 'phUp' | 'phDown' | 'phLambda'> {
  if (!(p0 > 0 && p0 < 1)) {
    const e = emptySeq();
    return { cusumUp: e.cusum, cusumDown: e.cusum, phUp: e.ph, phDown: e.ph, phLambda: NaN };
  }
  const p1Up = Math.min(0.99, p0 * p.shiftRatio);
  const p1Down = p0 / p.shiftRatio;
  const lambda = p.phLambdaSigmas * Math.sqrt(p0 * (1 - p0));
  return {
    cusumUp: bernoulliCusum(seq, { p0, p1: p1Up, h: p.cusumH }),
    cusumDown: bernoulliCusum(seq, { p0, p1: p1Down, h: p.cusumH }),
    phUp: pageHinkley(seq, { mean: p0, delta: (p1Up - p0) / 2, lambda }),
    phDown: pageHinkley(
      seq.map((v) => -v),
      { mean: -p0, delta: (p0 - p1Down) / 2, lambda },
    ),
    phLambda: lambda,
  };
}

function outputForSet(base: MonitorRecord[], mon: MonitorRecord[], p: DriftParameters, stratum?: string): OutputDriftResult {
  const b = binaryAi(base);
  const m = binaryAi(mon);
  const p0 = b.length > 0 ? b.filter((r) => r.ai.result === 'positive').length / b.length : NaN;
  const seq = m.map((r) => (r.ai.result === 'positive' ? 1 : 0) as 0 | 1);
  const det = rateDetectors(seq, p0, p);
  const res: OutputDriftResult = {
    ...(stratum !== undefined ? { stratum } : {}),
    baselineRate: p0,
    monitoringRate: m.length > 0 ? seq.reduce<number>((s, v) => s + v, 0) / m.length : NaN,
    nBaseline: b.length,
    nMonitoring: m.length,
    ...det,
    alarms: [],
  };
  if (!(p0 > 0 && p0 < 1)) {
    res.note = `baseline positive rate is ${fmt(p0, 2)}; rate detectors need a baseline rate strictly between 0 and 1`;
  }
  const where = stratum !== undefined ? ` (${stratum})` : '';
  const push = (method: 'bernoulli-cusum' | 'page-hinkley', direction: 'up' | 'down', idx: number[], stat: number[], threshold: number) => {
    for (const i of idx) {
      const r = m[i]!;
      const word = direction === 'up' ? 'rose' : 'fell';
      alarms.push({
        layer: 'output',
        severity: 'alarm',
        method,
        direction,
        ...(stratum !== undefined ? { stratum } : {}),
        statistic: stat[i]!,
        threshold,
        examId: r.examId,
        at: r.examDateTime,
        message: `AI positive rate${where} ${word}: ${method === 'bernoulli-cusum' ? 'Bernoulli CUSUM' : 'Page-Hinkley'} crossed its limit on ${r.examDateTime.slice(0, 10)} (baseline ${fmt(p0, 2)}, monitoring window ${fmt(res.monitoringRate, 2)}).`,
      });
    }
  };
  const alarms = res.alarms;
  push('bernoulli-cusum', 'up', det.cusumUp.alarms, det.cusumUp.s, p.cusumH);
  push('bernoulli-cusum', 'down', det.cusumDown.alarms, det.cusumDown.s, p.cusumH);
  push('page-hinkley', 'up', det.phUp.alarms, det.phUp.ph, det.phLambda);
  push('page-hinkley', 'down', det.phDown.alarms, det.phDown.ph, det.phLambda);

  const sb = b.map((r) => r.ai.score).filter((v): v is number => v !== undefined);
  const sm = m.map((r) => r.ai.score).filter((v): v is number => v !== undefined);
  if (sb.length >= p.minSamples && sm.length >= p.minSamples) {
    res.scoreKs = ksTwoSample(sb, sm);
    res.scorePsi = numericPsi(sb, sm);
    if (res.scoreKs.p < p.alpha) {
      alarms.push({
        layer: 'output',
        severity: 'alarm',
        method: 'ks',
        field: 'ai.score',
        ...(stratum !== undefined ? { stratum } : {}),
        statistic: res.scoreKs.d,
        threshold: p.alpha,
        message: `AI score distribution${where} changed between windows (KS D ${fmt(res.scoreKs.d)}, p ${fmtP(res.scoreKs.p)}).`,
      });
    }
  }
  return res;
}

/**
 * Output drift: AI positive rate (Bernoulli CUSUM and Page–Hinkley, both
 * directions) and score distribution (KS, PSI), overall or per stratum.
 * When `stratifyBy` is set, each stratum is compared with its own baseline
 * rate, and strata with fewer than `minStratumBaseline` baseline exams are
 * skipped.
 */
export function outputDrift(
  w: Windows,
  opts: { stratifyBy?: StratumField; params?: Partial<DriftParameters> } = {},
): OutputDriftResult {
  const p = { ...DRIFT_DEFAULTS, ...opts.params };
  const overall = outputForSet(w.baseline, w.monitoring, p);
  if (!opts.stratifyBy) return overall;
  const field = opts.stratifyBy;
  const keys = [...new Set([...w.baseline, ...w.monitoring].map((r) => r[field] ?? MISSING))].sort();
  const strata: OutputDriftResult[] = [];
  for (const key of keys) {
    const b = w.baseline.filter((r) => (r[field] ?? MISSING) === key);
    if (binaryAi(b).length < p.minStratumBaseline) continue;
    strata.push(outputForSet(b, w.monitoring.filter((r) => (r[field] ?? MISSING) === key), p, key));
  }
  return { ...overall, strata, alarms: strata.flatMap((s) => s.alarms) };
}

// ---------------------------------------------------------------------------
// Performance drift
// ---------------------------------------------------------------------------

export interface LabelLag {
  labelled: number;
  pending: number;
  medianDays: number;
  p90Days: number;
}

export interface PerformanceDriftResult {
  reference: ReferenceKind;
  indexBy: TimeIndex;
  baseline: { agreement: Proportion; discordanceRate: number };
  monitoring: { agreement: Proportion };
  /** Baseline vs monitoring agreement (pooled two-proportion z). */
  test: TwoProportionResult;
  /** Bernoulli CUSUM on discordance (1 = AI and reference disagree). */
  cusum: BernoulliCusumResult;
  labelLag: LabelLag;
  alarms: DriftAlarm[];
}

/** Quantile with linear interpolation (numpy default). */
function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function labelLag(records: readonly MonitorRecord[], reference: ReferenceKind): LabelLag {
  const lags: number[] = [];
  let pending = 0;
  for (const r of records) {
    const label = reference === 'read' ? r.read : r.truth;
    if (!label) {
      pending++;
      continue;
    }
    if (label.labelDateTime) lags.push((Date.parse(label.labelDateTime) - Date.parse(r.examDateTime)) / 86_400_000);
  }
  lags.sort((a, b) => a - b);
  return { labelled: records.length - pending, pending, medianDays: quantile(lags, 0.5), p90Days: quantile(lags, 0.9) };
}

/**
 * Performance drift against labels as they arrive. Compares agreement in the
 * baseline and monitoring windows and runs a Bernoulli CUSUM on discordance
 * (p1 = p0 × shiftRatio) through the monitoring window, in exam order or in
 * label-arrival order (`indexBy: "label"`, with windows built the same way).
 */
export function performanceDrift(
  w: Windows,
  opts: { reference?: ReferenceKind; indexBy?: TimeIndex; params?: Partial<DriftParameters> } = {},
): PerformanceDriftResult {
  const p = { ...DRIFT_DEFAULTS, ...opts.params };
  const reference = opts.reference ?? 'read';
  const indexBy = opts.indexBy ?? w.indexBy;
  const pb = binaryPairs(w.baseline, reference).pairs;
  const pm = binaryPairs(w.monitoring, reference).pairs;
  const agreeB = pb.filter((x) => x.ai === x.ref).length;
  const agreeM = pm.filter((x) => x.ai === x.ref).length;
  const q0 = pb.length > 0 ? 1 - agreeB / pb.length : NaN;
  const seq = pm.map((x) => (x.ai === x.ref ? 0 : 1) as 0 | 1);
  const cusum =
    q0 > 0 && q0 < 1
      ? bernoulliCusum(seq, { p0: q0, p1: Math.min(0.99, q0 * p.shiftRatio), h: p.cusumH })
      : emptySeq().cusum;
  const test = twoProportionZ(agreeB, pb.length, agreeM, pm.length);
  const alarms: DriftAlarm[] = [];
  const refWord = reference === 'read' ? 'the radiologist read' : 'adjudicated truth';
  for (const i of cusum.alarms) {
    const r = pm[i]!.record;
    alarms.push({
      layer: 'performance',
      severity: 'alarm',
      method: 'bernoulli-cusum',
      direction: 'up',
      statistic: cusum.s[i]!,
      threshold: p.cusumH,
      examId: r.examId,
      at: r.examDateTime,
      message: `Discordance with ${refWord} rose: Bernoulli CUSUM crossed its limit on ${r.examDateTime.slice(0, 10)} (baseline discordance ${fmt(q0, 2)}).`,
    });
  }
  if (Number.isFinite(test.p) && test.p < p.alpha) {
    alarms.push({
      layer: 'performance',
      severity: 'alarm',
      method: 'two-proportion-z',
      statistic: test.z,
      threshold: p.alpha,
      message: `Agreement with ${refWord} changed between windows: ${fmt(test.p1, 2)} to ${fmt(test.p2, 2)} (z ${fmt(test.z, 2)}, p ${fmtP(test.p)}).`,
    });
  } else if (Number.isFinite(test.p) && test.p < 0.05) {
    alarms.push({
      layer: 'performance',
      severity: 'warning',
      method: 'two-proportion-z',
      statistic: test.z,
      threshold: 0.05,
      message: `Agreement with ${refWord} ${test.p2 < test.p1 ? 'fell' : 'rose'} between windows: ${fmt(test.p1, 2)} to ${fmt(test.p2, 2)} (z ${fmt(test.z, 2)}, p ${fmtP(test.p)}).`,
    });
  }
  return {
    reference,
    indexBy,
    baseline: { agreement: proportion(agreeB, pb.length), discordanceRate: q0 },
    monitoring: { agreement: proportion(agreeM, pm.length) },
    test,
    cusum,
    labelLag: labelLag([...w.baseline, ...w.monitoring, ...w.unplaced], reference),
    alarms,
  };
}

// ---------------------------------------------------------------------------
// All layers
// ---------------------------------------------------------------------------

export interface MonitorDriftResult {
  windows: { baseline: number; monitoring: number; baselineEnd?: string; monitoringStart?: string; config: WindowConfig };
  input: InputDriftResult;
  output: OutputDriftResult;
  performance: PerformanceDriftResult;
  alarms: DriftAlarm[];
  parameters: DriftParameters;
}

/** Run all three layers and return their alarms, alarms before warnings, then by date. */
export function monitorDrift(
  records: readonly MonitorRecord[],
  opts: {
    windows?: WindowConfig;
    stratifyBy?: StratumField;
    reference?: ReferenceKind;
    params?: Partial<DriftParameters>;
  } = {},
): MonitorDriftResult {
  const parameters: DriftParameters = { ...DRIFT_DEFAULTS, ...opts.params };
  const w = splitWindows(records, opts.windows);
  const input = inputDrift(w, parameters);
  const overall = outputDrift(w, { params: parameters });
  const stratified = opts.stratifyBy ? outputDrift(w, { stratifyBy: opts.stratifyBy, params: parameters }) : undefined;
  const output: OutputDriftResult = stratified ? { ...overall, strata: stratified.strata, alarms: [...overall.alarms, ...stratified.alarms] } : overall;
  const performance = performanceDrift(w, { reference: opts.reference ?? 'read', params: parameters });
  const alarms = [...input.alarms, ...output.alarms, ...performance.alarms].sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'alarm' ? -1 : 1;
    return (a.at ?? '9999').localeCompare(b.at ?? '9999');
  });
  return {
    windows: {
      baseline: w.baseline.length,
      monitoring: w.monitoring.length,
      ...(w.baseline.length ? { baselineEnd: w.baseline[w.baseline.length - 1]!.examDateTime } : {}),
      ...(w.monitoring.length ? { monitoringStart: w.monitoring[0]!.examDateTime } : {}),
      config: w.config,
    },
    input,
    output,
    performance,
    alarms,
    parameters,
  };
}
