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
 * docs/MONITORING.md. Sequential alarms are reported at onset: the first exam
 * at which a statistic crosses its limit. The detector then re-arms only
 * after the statistic has returned to zero, so one sustained shift gives one
 * alarm rather than a new alarm every time the statistic dips under the limit
 * and climbs back. Pure functions.
 */

import { binaryPairs, periodKey, proportion, type PeriodUnit, type Proportion, type ReferenceKind } from './concordance';
import type { MonitorRecord } from './schema';
// Holm step-down adjustment shared with the paired model comparison.
import { holmAdjust } from '../stats/paired-t';
import { fieldLabel, formatP } from '../ui/format';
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
  /** Categories with an expected count below this are pooled before the chi-square test. */
  minExpected: 5,
  /** A value new in the monitoring window needs this many exams to raise an alarm (fewer: warning). */
  minNewCategory: 5,
  /** Minimum baseline exams in a stratum before its own CUSUM is run. */
  minStratumBaseline: 15,
  /** Shift of interest for the positive rate and discordance: p1 = p0 × ratio (up) or p0 / ratio (down). */
  shiftRatio: 1.5,
  /** Bernoulli CUSUM decision interval h (log-likelihood units). */
  cusumH: 4,
  /** Page–Hinkley tolerance δ = (p1 − p0) / 2 and threshold λ = phLambdaSigmas × √(p0(1 − p0)). */
  phLambdaSigmas: 20,
} as const;

/** The parameters as numbers (DRIFT_DEFAULTS holds literal types). */
export type DriftParameters = { -readonly [K in keyof typeof DRIFT_DEFAULTS]: number };

// ---------------------------------------------------------------------------
// SPC primitives
// ---------------------------------------------------------------------------

/**
 * Alarm onsets: indices where a non-negative statistic first exceeds `limit`.
 * After an alarm the detector is re-armed only once the statistic is back at
 * zero (the CUSUM / Page–Hinkley reset), not merely below the limit.
 */
function onsets(series: readonly number[], limit: number): number[] {
  const out: number[] = [];
  let armed = true;
  for (let i = 0; i < series.length; i++) {
    const v = series[i]!;
    if (armed && v > limit) {
      out.push(i);
      armed = false;
    } else if (!armed && v <= 0) {
      armed = true;
    }
  }
  return out;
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
 * Page–Hinkley test for an upward shift in the mean against a fixed reference
 * mean μ₀ (the baseline): mₜ = Σ(xᵢ − μ₀ − δ), Mₜ = min(0, mᵢ), PHₜ = mₜ − Mₜ;
 * alarm when PHₜ > λ. Apply to −x (and −μ₀) for a downward shift.
 */
export function pageHinkley(x: readonly number[], p: { mean: number; delta: number; lambda: number }): PageHinkleyResult {
  const ph: number[] = [];
  let m = 0;
  let minM = 0;
  for (const v of x) {
    m += v - p.mean - p.delta;
    minM = Math.min(minM, m);
    ph.push(m - minM);
  }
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

/** Baseline and monitoring exams, each sorted by exam date-time. */
export interface Windows {
  baseline: MonitorRecord[];
  monitoring: MonitorRecord[];
  config: WindowConfig;
}

function checkRange(range: WindowRange, name: string): void {
  for (const key of ['from', 'to'] as const) {
    const v = range[key];
    if (v !== undefined && Number.isNaN(Date.parse(v))) throw new Error(`${name} window: "${v}" is not a date`);
  }
  if (range.from !== undefined && range.to !== undefined && Date.parse(range.from) >= Date.parse(range.to)) {
    throw new Error(`${name} window starts after it ends (${range.from} to ${range.to})`);
  }
}

function inRange(t: number, range: WindowRange): boolean {
  if (range.from !== undefined && t < Date.parse(range.from)) return false;
  if (range.to !== undefined && t >= Date.parse(range.to)) return false;
  return true;
}

/**
 * Split records into a baseline and a monitoring window, both sorted by exam
 * date-time. With an explicit baseline range, a missing monitoring range means
 * "everything from the end of the baseline on", so the baseline then needs an
 * end date (`to`); a baseline with only `from` and no monitoring range is
 * refused rather than silently monitoring everything. Without a baseline
 * range, the earliest `baselineFraction` (default one third) of exams is the
 * baseline.
 */
export function splitWindows(records: readonly MonitorRecord[], cfg: WindowConfig = {}): Windows {
  const placed = records.map((r) => ({ r, t: Date.parse(r.examDate) })).sort((a, b) => a.t - b.t);
  if (cfg.baseline) {
    const base = cfg.baseline;
    checkRange(base, 'baseline');
    if (cfg.monitoring) checkRange(cfg.monitoring, 'monitoring');
    if (!cfg.monitoring && base.to === undefined) {
      throw new Error('baseline window needs an end date ("to") unless a monitoring window is given');
    }
    const mon: WindowRange = cfg.monitoring ?? { from: base.to! };
    return {
      baseline: placed.filter((p) => inRange(p.t, base)).map((p) => p.r),
      monitoring: placed.filter((p) => inRange(p.t, mon)).map((p) => p.r),
      config: { baseline: base, monitoring: mon },
    };
  }
  const fraction = cfg.baselineFraction ?? DRIFT_DEFAULTS.baselineFraction;
  const cut = Math.floor(placed.length * fraction);
  return {
    baseline: placed.slice(0, cut).map((p) => p.r),
    monitoring: placed.slice(cut).map((p) => p.r),
    config: { baselineFraction: fraction },
  };
}

// ---------------------------------------------------------------------------
// Alarms
// ---------------------------------------------------------------------------

/** `embedding`: image-embedding drift from `embedding-drift.ts`, merged in by the report. */
export type DriftLayer = 'input' | 'output' | 'performance' | 'embedding';

export interface DriftAlarm {
  layer: DriftLayer;
  severity: 'alarm' | 'warning';
  method:
    | 'chi-square'
    | 'ks'
    | 'psi'
    | 'new-category'
    | 'bernoulli-cusum'
    | 'page-hinkley'
    | 'two-proportion-z'
    | 'mmd'
    | 'domain-classifier'
    | 'ks-pca';
  field?: string;
  stratum?: string;
  direction?: 'up' | 'down';
  statistic: number;
  /** The limit the alarm compares with: on the scale of `statistic`, or α when `compared` is "p-value". */
  threshold: number;
  /**
   * What was compared with `threshold`: the statistic itself (CUSUM,
   * Page–Hinkley, PSI, new-category count; the default) or the p-value of a
   * window test (KS, chi-square, z-test), for which `threshold` is α.
   */
  compared?: 'statistic' | 'p-value';
  /** The p-value compared with α (adjusted when `pAdjustment` is set). */
  pValue?: number;
  /** The p-value before multiple-testing adjustment, when it was adjusted. */
  pUnadjusted?: number;
  pAdjustment?: 'holm' | 'bonferroni';
  /** Name of `statistic` for display: "KS D", "chi-square", "z". */
  statisticName?: string;
  /**
   * When `compared` is "statistic" and the alarm also needs a p-value below α
   * (the embedding domain classifier: AUC at its bar and p < α), that α.
   */
  alpha?: number;
  /** Exam at which the alarm started, when the method is sequential. */
  accessionNumber?: string;
  at?: string;
  message: string;
}

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}


// ---------------------------------------------------------------------------
// Input drift
// ---------------------------------------------------------------------------

const CATEGORICAL_FIELDS = [
  'site',
  'manufacturer',
  'modelName',
  'stationName',
  'softwareVersion',
  'convolutionKernel',
  'modality',
  'bodyPartExamined',
  'sex',
  'ageBand',
] as const;
const NUMERIC_FIELDS = ['kvp', 'sliceThickness'] as const;

type CategoricalField = (typeof CATEGORICAL_FIELDS)[number];
type NumericField = (typeof NUMERIC_FIELDS)[number];

export interface FieldDrift {
  field: CategoricalField | NumericField;
  kind: 'categorical' | 'numeric';
  status: 'tested' | 'insufficient-data';
  nBaseline: number;
  nMonitoring: number;
  /** Chi-square on the table after pooling sparse categories. */
  chi2?: ChiSquareResult;
  ks?: KsResult;
  /** Holm-adjusted p-value across the fields tested in this run. */
  pAdjusted?: number;
  psi: number;
  categories?: { value: string; baseline: number; monitoring: number }[];
  /** Categories pooled into "(other)" because an expected count was below `minExpected`. */
  pooled?: string[];
  /** Some expected count is below `minExpected` even after pooling: results can only warn. */
  sparse?: boolean;
  newCategories: string[];
  alarm: boolean;
  warning: boolean;
}

export interface InputDriftResult {
  fields: FieldDrift[];
  alarms: DriftAlarm[];
}

const MISSING = '(missing)';
const OTHER = '(other)';

/**
 * Pool categories whose expected count in either window is below `minExpected`
 * into one "(other)" category. Returns the pooled table, the pooled names and
 * whether any expected count is still below the minimum.
 */
function poolSparse(
  values: readonly string[],
  base: readonly number[],
  mon: readonly number[],
  minExpected: number,
): { base: number[]; mon: number[]; pooled: string[]; sparse: boolean } {
  const nb = base.reduce((a, b) => a + b, 0);
  const nm = mon.reduce((a, b) => a + b, 0);
  const n = nb + nm;
  const minExp = (t: number) => (Math.min(nb, nm) * t) / n;
  const keepB: number[] = [];
  const keepM: number[] = [];
  const pooled: string[] = [];
  let ob = 0;
  let om = 0;
  values.forEach((v, i) => {
    const t = base[i]! + mon[i]!;
    if (t === 0) return;
    if (minExp(t) < minExpected) {
      pooled.push(v);
      ob += base[i]!;
      om += mon[i]!;
    } else {
      keepB.push(base[i]!);
      keepM.push(mon[i]!);
    }
  });
  if (pooled.length > 0) {
    keepB.push(ob);
    keepM.push(om);
  }
  const sparse = keepB.some((b, i) => minExp(b + keepM[i]!) < minExpected);
  return { base: keepB, mon: keepM, pooled, sparse };
}

/**
 * Compare each DICOM field between the windows. Missing values count as their
 * own category so a field that stops being populated is visible.
 *
 * Categorical fields: categories with an expected count below `minExpected`
 * are pooled into "(other)" before the chi-square test and PSI; if an expected
 * count is still below the minimum, the field can raise warnings only. A value
 * new in the monitoring window raises an alarm when seen on at least
 * `minNewCategory` exams, otherwise a warning. Numeric fields: two-sample KS
 * and decile PSI. The chi-square and KS p-values of all tested fields are
 * Holm-adjusted together before comparing with `alpha`.
 */
export function inputDrift(w: Windows, params: Partial<DriftParameters> = {}): InputDriftResult {
  const p = { ...DRIFT_DEFAULTS, ...params };
  const fields: FieldDrift[] = [];
  const enough = w.baseline.length >= p.minSamples && w.monitoring.length >= p.minSamples;
  const extra = new Map<FieldDrift, { newCounts: Map<string, number> }>();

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
    const f: FieldDrift = {
      field,
      kind: 'categorical',
      status: enough ? 'tested' : 'insufficient-data',
      nBaseline: w.baseline.length,
      nMonitoring: w.monitoring.length,
      psi: NaN,
      categories,
      newCategories,
      alarm: false,
      warning: false,
    };
    if (enough) {
      const pooled = poolSparse(values, base, mon, p.minExpected);
      f.chi2 = chiSquareHomogeneity(pooled.base, pooled.mon);
      f.psi = psiFromCounts(pooled.base, pooled.mon);
      if (pooled.pooled.length > 0) f.pooled = pooled.pooled;
      f.sparse = pooled.sparse;
    }
    fields.push(f);
    extra.set(f, { newCounts: cm });
  }

  for (const field of NUMERIC_FIELDS) {
    const xb = w.baseline.map((r) => r[field]).filter((v): v is number => v !== undefined);
    const xm = w.monitoring.map((r) => r[field]).filter((v): v is number => v !== undefined);
    if (xb.length === 0 && xm.length === 0) continue;
    const ok = xb.length >= p.minSamples && xm.length >= p.minSamples;
    fields.push({
      field,
      kind: 'numeric',
      status: ok ? 'tested' : 'insufficient-data',
      nBaseline: xb.length,
      nMonitoring: xm.length,
      ...(ok ? { ks: ksTwoSample(xb, xm) } : {}),
      psi: ok ? numericPsi(xb, xm) : NaN,
      newCategories: [],
      alarm: false,
      warning: false,
    });
  }

  // Holm across every field with a test result (chi-square with df > 0, or KS).
  const testedFields = fields.filter((f) => (f.chi2 && f.chi2.df > 0) || f.ks);
  const adjusted = holmAdjust(testedFields.map((f) => (f.ks ? f.ks.p : f.chi2!.p)));
  testedFields.forEach((f, i) => (f.pAdjusted = adjusted[i]));

  const alarms: DriftAlarm[] = [];
  for (const f of fields) {
    if (f.status !== 'tested') continue;
    const field = f.field;
    const name = fieldLabel(field);
    const sig = f.pAdjusted !== undefined && f.pAdjusted < p.alpha;
    const pText = (raw: number) => `p ${formatP(raw)}, Holm-adjusted p ${formatP(f.pAdjusted!)}`;
    if (f.kind === 'numeric') {
      f.alarm = sig || f.psi >= p.psiAlarm;
      f.warning = !f.alarm && f.psi >= p.psiWarning;
      if (f.alarm || f.warning) {
        alarms.push({
          layer: 'input',
          severity: f.alarm ? 'alarm' : 'warning',
          method: sig ? 'ks' : 'psi',
          field,
          statistic: sig ? f.ks!.d : f.psi,
          threshold: sig ? p.alpha : f.alarm ? p.psiAlarm : p.psiWarning,
          ...(sig
            ? { compared: 'p-value' as const, pValue: f.pAdjusted!, pUnadjusted: f.ks!.p, pAdjustment: 'holm' as const, statisticName: 'KS D' }
            : { compared: 'statistic' as const, statisticName: 'PSI' }),
          message: `${name}: distribution changed between windows (KS D ${fmt(f.ks!.d)}, ${pText(f.ks!.p)}; PSI ${fmt(f.psi, 2)}).`,
        });
      }
      continue;
    }
    const newCounts = extra.get(f)!.newCounts;
    const sparseNote = f.sparse ? ` Some expected counts are below ${p.minExpected} even after pooling, so this is a warning only.` : '';
    const pooledNote = f.pooled ? ` Pooled as ${OTHER}: ${f.pooled.join(', ')}.` : '';
    let alarm = false;
    let warning = false;
    for (const v of f.newCategories) {
      const n = newCounts.get(v) ?? 0;
      const first = w.monitoring.find((r) => (r[field] ?? MISSING) === v)!;
      const severity = n >= p.minNewCategory ? 'alarm' : 'warning';
      if (severity === 'alarm') alarm = true;
      else warning = true;
      alarms.push({
        layer: 'input',
        severity,
        method: 'new-category',
        field,
        statistic: n,
        threshold: p.minNewCategory,
        compared: 'statistic',
        accessionNumber: first.accessionNumber,
        at: first.examDate,
        message: `${name}: new value "${v}" first seen ${first.examDate.slice(0, 10)} (${n} exam${n === 1 ? '' : 's'} in the monitoring window, none in baseline${n < p.minNewCategory ? `; fewer than ${p.minNewCategory}, so a warning` : ''}).`,
      });
    }
    if (sig) {
      const severity = f.sparse ? 'warning' : 'alarm';
      if (severity === 'alarm') alarm = true;
      else warning = true;
      alarms.push({
        layer: 'input',
        severity,
        method: 'chi-square',
        field,
        statistic: f.chi2!.chi2,
        threshold: p.alpha,
        compared: 'p-value',
        pValue: f.pAdjusted!,
        pUnadjusted: f.chi2!.p,
        pAdjustment: 'holm',
        statisticName: 'chi-square',
        message: `${name}: distribution changed between windows (chi-square ${fmt(f.chi2!.chi2, 2)}, df ${f.chi2!.df}, ${pText(f.chi2!.p)}; PSI ${fmt(f.psi, 2)}).${pooledNote}${sparseNote}`,
      });
    } else if (f.psi >= p.psiWarning) {
      const severity = f.psi >= p.psiAlarm && !f.sparse ? 'alarm' : 'warning';
      if (severity === 'alarm') alarm = true;
      else warning = true;
      alarms.push({
        layer: 'input',
        severity,
        method: 'psi',
        field,
        statistic: f.psi,
        threshold: f.psi >= p.psiAlarm ? p.psiAlarm : p.psiWarning,
        compared: 'statistic',
        statisticName: 'PSI',
        message: `${name}: population stability index ${fmt(f.psi, 2)} between windows.${pooledNote}${sparseNote}`,
      });
    }
    f.alarm = alarm;
    f.warning = !alarm && warning;
  }
  return { fields, alarms };
}

/** A DICOM field the input checks compare. */
export type InputField = FieldDrift['field'];

/** The reference (baseline) period: first and last exam, and how many exams. */
export interface ReferencePeriod {
  from: string;
  to: string;
  n: number;
}

/** Share of each main value of a field per period, for the Inputs chart. */
export interface FieldShares {
  field: InputField;
  /** Main values, most common first; the rest pooled as "Other values" (last). */
  values: string[];
  /** Periods in order; `shares` follows `values` and sums to 1 when n > 0. */
  periods: { key: string; n: number; shares: number[] }[];
  reference: ReferencePeriod | null;
}

const OTHER_VALUES = 'Other values';

/** A record's value for an input field, as text: "(missing)" when absent. */
export function inputValue(r: MonitorRecord, field: InputField): string {
  const v = r[field];
  return v === undefined || v === null ? MISSING : String(v);
}

/** The baseline window's first and last exam (null when it is empty). */
export function referencePeriod(records: readonly MonitorRecord[], windows: WindowConfig = {}): ReferencePeriod | null {
  const base = splitWindows(records, windows).baseline;
  return base.length ? { from: base[0]!.examDate, to: base[base.length - 1]!.examDate, n: base.length } : null;
}

/**
 * Share of each of a field's main values per period. The `maxValues` most
 * common values over all the records given are kept; the rest are pooled as
 * "Other values". The reference period comes from `splitWindows` over the
 * same records unless `reference` is given (for a chart that shows fewer
 * records than the checks used). Display only: no test reads this.
 */
export function fieldSharesByPeriod(
  records: readonly MonitorRecord[],
  field: InputField,
  unit: PeriodUnit,
  opts: { windows?: WindowConfig; maxValues?: number; reference?: ReferencePeriod | null; values?: readonly string[] } = {},
): FieldShares {
  const maxValues = opts.maxValues ?? 4;
  let values: string[];
  if (opts.values) {
    // Given (ranked over more records): keep them; "Other values" only if a record needs it.
    values = [...opts.values];
    const known = new Set(values);
    if (!known.has(OTHER_VALUES) && records.some((r) => !known.has(inputValue(r, field)))) values.push(OTHER_VALUES);
  } else {
    const totals = new Map<string, number>();
    for (const r of records) {
      const v = inputValue(r, field);
      totals.set(v, (totals.get(v) ?? 0) + 1);
    }
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
    const main = ranked.length > maxValues + 1 ? ranked.slice(0, maxValues) : ranked;
    values = main.length < ranked.length ? [...main, OTHER_VALUES] : main;
  }
  const main = values.filter((v) => v !== OTHER_VALUES);
  const index = new Map(main.map((v, i) => [v, i]));
  const byPeriod = new Map<string, number[]>();
  for (const r of records) {
    const key = periodKey(r.examDate, unit);
    let counts = byPeriod.get(key);
    if (!counts) byPeriod.set(key, (counts = values.map(() => 0)));
    const i = index.get(inputValue(r, field));
    if (i !== undefined) counts[i]! += 1;
    else counts[values.length - 1]! += 1;
  }
  const periods = [...byPeriod.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, counts]) => {
      const n = counts.reduce((a, b) => a + b, 0);
      return { key, n, shares: counts.map((c) => (n > 0 ? c / n : 0)) };
    });
  const reference = opts.reference !== undefined ? opts.reference : referencePeriod(records, opts.windows);
  return { field, values, periods, reference };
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
  return rs.filter((r) => r.aiResult.result === 'positive' || r.aiResult.result === 'negative');
}

function emptySeq(): { cusum: BernoulliCusumResult; ph: PageHinkleyResult } {
  return { cusum: { s: [], alarms: [], weights: { positive: NaN, negative: NaN } }, ph: { ph: [], alarms: [] } };
}

/**
 * Upward target rate p1 = p0 × ratio, capped at 0.99. Returns null when the
 * cap leaves p1 at or below p0 (p0 ≥ 0.99): an "upward" CUSUM would then
 * accumulate on negatives and alarm on a falling rate.
 */
function upperShift(p0: number, ratio: number): number | null {
  const p1 = Math.min(0.99, p0 * ratio);
  return p1 > p0 ? p1 : null;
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
  const p1Up = upperShift(p0, p.shiftRatio);
  const p1Down = p0 / p.shiftRatio;
  const lambda = p.phLambdaSigmas * Math.sqrt(p0 * (1 - p0));
  const e = emptySeq();
  return {
    cusumUp: p1Up !== null ? bernoulliCusum(seq, { p0, p1: p1Up, h: p.cusumH }) : e.cusum,
    cusumDown: bernoulliCusum(seq, { p0, p1: p1Down, h: p.cusumH }),
    phUp: p1Up !== null ? pageHinkley(seq, { mean: p0, delta: (p1Up - p0) / 2, lambda }) : e.ph,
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
  const p0 = b.length > 0 ? b.filter((r) => r.aiResult.result === 'positive').length / b.length : NaN;
  const seq = m.map((r) => (r.aiResult.result === 'positive' ? 1 : 0) as 0 | 1);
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
  } else if (upperShift(p0, p.shiftRatio) === null) {
    res.note = `baseline positive rate is ${fmt(p0, 3)}; no room to rise, so only the downward detectors run`;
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
        compared: 'statistic',
        accessionNumber: r.accessionNumber,
        at: r.examDate,
        // Plain names, as Alerts uses them; the page shows the technical name in a Term.
        message: `AI positive rate${where} ${word}: ${method === 'bernoulli-cusum' ? 'running-total limit passed' : 'gradual shift check fired'} on ${r.examDate.slice(0, 10)} (baseline ${fmt(p0, 2)}, monitoring window ${fmt(res.monitoringRate, 2)}).`,
      });
    }
  };
  const alarms = res.alarms;
  push('bernoulli-cusum', 'up', det.cusumUp.alarms, det.cusumUp.s, p.cusumH);
  push('bernoulli-cusum', 'down', det.cusumDown.alarms, det.cusumDown.s, p.cusumH);
  push('page-hinkley', 'up', det.phUp.alarms, det.phUp.ph, det.phLambda);
  push('page-hinkley', 'down', det.phDown.alarms, det.phDown.ph, det.phLambda);

  const sb = b.map((r) => r.aiResult.score).filter((v): v is number => v !== undefined);
  const sm = m.map((r) => r.aiResult.score).filter((v): v is number => v !== undefined);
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
        compared: 'p-value',
        pValue: res.scoreKs.p,
        statisticName: 'KS D',
        message: `AI score distribution${where} changed between windows (KS D ${fmt(res.scoreKs.d)}, p ${formatP(res.scoreKs.p)}).`,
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
    if (label.labelDateTime) lags.push((Date.parse(label.labelDateTime) - Date.parse(r.examDate)) / 86_400_000);
  }
  lags.sort((a, b) => a - b);
  return { labelled: records.length - pending, pending, medianDays: quantile(lags, 0.5), p90Days: quantile(lags, 0.9) };
}

/**
 * Performance drift against labels as they arrive. Compares agreement in the
 * baseline and monitoring windows and runs a Bernoulli CUSUM on discordance
 * (p1 = p0 × shiftRatio) through the labelled monitoring exams in exam order.
 * Exams whose label has not arrived are skipped and counted in the label lag.
 */
export function performanceDrift(
  w: Windows,
  opts: { reference?: ReferenceKind; params?: Partial<DriftParameters> } = {},
): PerformanceDriftResult {
  const p = { ...DRIFT_DEFAULTS, ...opts.params };
  const reference = opts.reference ?? 'read';
  const pb = binaryPairs(w.baseline, reference).pairs;
  const pm = binaryPairs(w.monitoring, reference).pairs;
  const agreeB = pb.filter((x) => x.ai === x.ref).length;
  const agreeM = pm.filter((x) => x.ai === x.ref).length;
  const q0 = pb.length > 0 ? 1 - agreeB / pb.length : NaN;
  const seq = pm.map((x) => (x.ai === x.ref ? 0 : 1) as 0 | 1);
  const q1 = q0 > 0 && q0 < 1 ? upperShift(q0, p.shiftRatio) : null;
  const cusum = q1 !== null ? bernoulliCusum(seq, { p0: q0, p1: q1, h: p.cusumH }) : emptySeq().cusum;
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
      compared: 'statistic',
      accessionNumber: r.accessionNumber,
      at: r.examDate,
      message: `Discordance with ${refWord} rose: running-total limit passed on ${r.examDate.slice(0, 10)} (baseline discordance ${fmt(q0, 2)}).`,
    });
  }
  if (Number.isFinite(test.p) && test.p < p.alpha) {
    alarms.push({
      layer: 'performance',
      severity: 'alarm',
      method: 'two-proportion-z',
      statistic: test.z,
      threshold: p.alpha,
      compared: 'p-value',
      pValue: test.p,
      statisticName: 'z',
      message: `Agreement with ${refWord} changed between windows: ${fmt(test.p1, 2)} to ${fmt(test.p2, 2)} (z ${fmt(test.z, 2)}, p ${formatP(test.p)}).`,
    });
  } else if (Number.isFinite(test.p) && test.p < 0.05) {
    alarms.push({
      layer: 'performance',
      severity: 'warning',
      method: 'two-proportion-z',
      statistic: test.z,
      threshold: 0.05,
      compared: 'p-value',
      pValue: test.p,
      statisticName: 'z',
      message: `Agreement with ${refWord} ${test.p2 < test.p1 ? 'fell' : 'rose'} between windows: ${fmt(test.p1, 2)} to ${fmt(test.p2, 2)} (z ${fmt(test.z, 2)}, p ${formatP(test.p)}).`,
    });
  }
  return {
    reference,
    baseline: { agreement: proportion(agreeB, pb.length), discordanceRate: q0 },
    monitoring: { agreement: proportion(agreeM, pm.length) },
    test,
    cusum,
    labelLag: labelLag([...w.baseline, ...w.monitoring], reference),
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
      ...(w.baseline.length ? { baselineEnd: w.baseline[w.baseline.length - 1]!.examDate } : {}),
      ...(w.monitoring.length ? { monitoringStart: w.monitoring[0]!.examDate } : {}),
      config: w.config,
    },
    input,
    output,
    performance,
    alarms,
    parameters,
  };
}
