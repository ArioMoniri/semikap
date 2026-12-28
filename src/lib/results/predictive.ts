/**
 * Predictive values (#288 E10): PPV and NPV in the study, and at each
 * prevalence the plan declares.
 *
 * In the study, at the study's own prevalence:
 * - PPV = TP / (TP + FP), NPV = TN / (TN + FN), each a proportion of units
 *   with a Wilson interval and the plan's cluster bootstrap, the primary one
 *   chosen as for sensitivity and specificity.
 *
 * At a prevalence p declared in the plan (never estimated from the study),
 * from the study's sensitivity Se and specificity Sp (Bayes' theorem):
 * - PPV = Se·p / (Se·p + (1 − Sp)(1 − p)),
 * - NPV = Sp(1 − p) / (Sp(1 − p) + (1 − Se)·p),
 * with two intervals:
 * - primary: the plan's cluster bootstrap (whole patients, or single units),
 *   transforming each resample's Se and Sp by the same formula;
 * - second: the logit interval of Mercaldo, Lau & Zhou (2007, Stat Med
 *   26:2170), logit(PPV) = log(Se·p / ((1 − Sp)(1 − p))) with
 *   Var = (1 − Se)/(Se·n₁) + Sp/((1 − Sp)·n₀), and logit(NPV) =
 *   log(Sp(1 − p) / ((1 − Se)·p)) with Var = Se/((1 − Se)·n₁) +
 *   (1 − Sp)/(Sp·n₀), n₁ and n₀ the reference-positive and -negative units.
 *   When a count of the 2 × 2 table is 0 it is their adjusted logit
 *   interval: Se and Sp become (x + z²/2)/(n + z²) and n becomes n + z².
 *   This is the rule of the R package bdpv (`BDtest`), the reference.
 *
 * Pure: no DOM, no storage, no network.
 */
import type { DeclaredPrevalence } from '../plan/plan';
import { clusterBootstrap, clusterRatioBootstrap } from '../stats/cluster-bootstrap';
import { wilson, zForAlpha } from '../stats/proportions';
import { bootInterval } from './boot-interval';
import type { BootstrapInterval, ProportionMeasure, ResultUnit } from './engine';

/** The 2 × 2 table at the operating point: product call against the reference. */
export interface PredictiveTable {
  tp: number;
  fn: number;
  fp: number;
  tn: number;
}

/** The logit interval of Mercaldo, Lau & Zhou (2007); `adjusted-logit` when a count of the table is 0. */
export interface LogitInterval {
  method: 'logit' | 'adjusted-logit';
  low: number | null;
  high: number | null;
  /** Set when some patients have more than one unit: the interval then assumes independence it does not have. */
  note: string | null;
}

/** PPV or NPV at one declared prevalence. */
export interface DeclaredPredictiveValue {
  metric: 'ppv' | 'npv';
  /** Null when the formula is 0/0 (no call of that kind can be made at this Se and Sp). */
  estimate: number | null;
  /** Primary: each resample's sensitivity and specificity, transformed. */
  bootstrap: BootstrapInterval;
  /** Second: the logit interval; null bounds when the table has no reference-positive or no reference-negative unit. */
  logit: LogitInterval;
  primaryInterval: 'cluster-bootstrap';
  reason: string | null;
}

export interface DeclaredPrevalenceResult {
  /** Index of the prevalence in the plan's `prevalences`. */
  index: number;
  label: string;
  /** The declared prevalence, from the plan. */
  prevalence: number;
  source: string;
  ppv: DeclaredPredictiveValue;
  npv: DeclaredPredictiveValue;
}

export interface PredictiveValues {
  /** Declared in the plan; never estimated from the study. */
  prevalenceSource: 'plan';
  unit: ResultUnit;
  table: PredictiveTable;
  /** The sensitivity and specificity every declared value comes from, as x of n. */
  sensitivity: { numerator: number; denominator: number; denominatorLabel: string };
  specificity: { numerator: number; denominator: number; denominatorLabel: string };
  /** The study's own prevalence: reference-positive units of all units in the table. */
  studyPrevalence: { numerator: number; denominator: number; estimate: number | null };
  /** What a positive unit is, in words: "reference-positive", "at 30% or more by the reference". */
  positiveIs: string;
  /** In this study, at its own prevalence. */
  ppv: ProportionMeasure;
  npv: ProportionMeasure;
  /** At each declared prevalence, in the plan's order. Secondary. */
  declared: DeclaredPrevalenceResult[];
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);

/** PPV at prevalence p; NaN when 0/0. */
export function ppvAt(se: number, sp: number, p: number): number {
  const a = se * p;
  const d = a + (1 - sp) * (1 - p);
  return d === 0 ? NaN : a / d;
}

/** NPV at prevalence p; NaN when 0/0. */
export function npvAt(se: number, sp: number, p: number): number {
  const a = sp * (1 - p);
  const d = a + (1 - se) * p;
  return d === 0 ? NaN : a / d;
}

const expit = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * The logit interval for PPV or NPV at a declared prevalence p (Mercaldo,
 * Lau & Zhou 2007), adjusted when a count of the table is 0, as bdpv's
 * `BDtest` does. Not estimable (null bounds) with no reference-positive or no
 * reference-negative unit.
 */
export function logitPredictiveInterval(t: PredictiveTable, p: number, metric: 'ppv' | 'npv', alpha: number): { method: LogitInterval['method']; low: number | null; high: number | null } {
  const n1 = t.tp + t.fn;
  const n0 = t.fp + t.tn;
  const adjusted = t.tp === 0 || t.fn === 0 || t.fp === 0 || t.tn === 0;
  const method = adjusted ? 'adjusted-logit' : 'logit';
  if (n1 === 0 || n0 === 0) return { method, low: null, high: null };
  const z = zForAlpha(alpha);
  const k = adjusted ? z * z : 0;
  const m1 = n1 + k;
  const m0 = n0 + k;
  const se = (t.tp + k / 2) / m1;
  const sp = (t.tn + k / 2) / m0;
  const center = metric === 'ppv' ? Math.log((se * p) / ((1 - sp) * (1 - p))) : Math.log((sp * (1 - p)) / ((1 - se) * p));
  const v = metric === 'ppv' ? (1 - se) / se / m1 + sp / (1 - sp) / m0 : se / (1 - se) / m1 + (1 - sp) / sp / m0;
  const h = z * Math.sqrt(v);
  return { method, low: finite(expit(center - h)), high: finite(expit(center + h)) };
}

export interface PredictiveContext<R> {
  alpha: number;
  B: number;
  seed: number;
  clusterOf: (r: R) => string;
  resampled: 'patient' | 'unit';
  /** Some patient has more than one unit. */
  several: boolean;
  /** Which interval of the study's PPV and NPV is shown first (as for sensitivity and specificity). */
  primaryInterval: ProportionMeasure['primaryInterval'];
  unit: ResultUnit;
  /** Added to the study rows' labels, for example " at the 30% cut-off"; empty for a yes/no endpoint. */
  at: string;
  /** What the denominators count: "reference-positive exams", "exams called positive by the product", and so on. */
  words: { positive: string; negative: string; calledPositive: string; calledNegative: string; positiveIs: string };
}

/**
 * PPV and NPV in the study and at each declared prevalence, on the units of
 * one analysis. `positive` is the reference, `call` the product's call (a
 * failure already counted as the plan's failure rule says).
 */
export function predictiveValues<R>(
  rows: readonly R[],
  positive: (r: R) => boolean,
  call: (r: R) => boolean,
  c: PredictiveContext<R>,
  prevalences: readonly DeclaredPrevalence[],
): PredictiveValues {
  const tpOf = (r: R) => (positive(r) && call(r) ? 1 : 0);
  const fnOf = (r: R) => (positive(r) && !call(r) ? 1 : 0);
  const fpOf = (r: R) => (!positive(r) && call(r) ? 1 : 0);
  const tnOf = (r: R) => (!positive(r) && !call(r) ? 1 : 0);
  const t: PredictiveTable = { tp: 0, fn: 0, fp: 0, tn: 0 };
  for (const r of rows) {
    t.tp += tpOf(r);
    t.fn += fnOf(r);
    t.fp += fpOf(r);
    t.tn += tnOf(r);
  }
  const opts = { clusterOf: c.clusterOf, B: c.B, seed: c.seed, alpha: c.alpha };
  const indep = c.several ? `Assumes the ${c.unit}s are independent; some patients have more than one ${c.unit}.` : null;

  const study = (metric: 'ppv' | 'npv', num: (r: R) => number, den: (r: R) => number, x: number, n: number, denominatorLabel: string): ProportionMeasure => {
    const w = wilson(x, n, c.alpha);
    return {
      kind: 'proportion',
      metric,
      label: `${metric === 'ppv' ? 'PPV' : 'NPV'}${c.at} in this study`,
      denominatorLabel,
      unit: c.unit,
      scale: 1,
      numerator: x,
      denominator: n,
      estimate: n === 0 ? null : x / n,
      wilson: { method: 'wilson', low: finite(w.low), high: finite(w.high), note: indep },
      bootstrap: bootInterval(clusterRatioBootstrap(rows, num, den, opts), c.resampled),
      primaryInterval: c.primaryInterval,
      reason: n === 0 ? `Not estimable: no ${denominatorLabel}.` : null,
    };
  };

  const declared = prevalences.map((d, index): DeclaredPrevalenceResult => {
    const one = (metric: 'ppv' | 'npv'): DeclaredPredictiveValue => {
      const f = metric === 'ppv' ? ppvAt : npvAt;
      const n1 = t.tp + t.fn;
      const n0 = t.fp + t.tn;
      const est = n1 === 0 || n0 === 0 ? NaN : f(t.tp / n1, t.tn / n0, d.value);
      const boot = clusterBootstrap(
        rows,
        (r) => [tpOf(r), positive(r) ? 1 : 0, tnOf(r), positive(r) ? 0 : 1],
        (s) => (s[1] === 0 || s[3] === 0 ? NaN : f(s[0]! / s[1]!, s[2]! / s[3]!, d.value)),
        opts,
      );
      const logit = logitPredictiveInterval(t, d.value, metric, c.alpha);
      const reason =
        n1 === 0 || n0 === 0
          ? `Not estimable: needs reference-positive and reference-negative ${c.unit}s.`
          : !Number.isFinite(est)
            ? metric === 'ppv'
              ? 'Not estimable: sensitivity is 0 and specificity is 1, so the product calls nothing positive.'
              : 'Not estimable: sensitivity is 1 and specificity is 0, so the product calls nothing negative.'
            : null;
      return {
        metric,
        estimate: finite(est),
        bootstrap: bootInterval(boot, c.resampled),
        logit: { ...logit, note: indep },
        primaryInterval: 'cluster-bootstrap',
        reason,
      };
    };
    return { index, label: d.label, prevalence: d.value, source: d.source, ppv: one('ppv'), npv: one('npv') };
  });

  const n = t.tp + t.fn + t.fp + t.tn;
  return {
    prevalenceSource: 'plan',
    unit: c.unit,
    table: t,
    sensitivity: { numerator: t.tp, denominator: t.tp + t.fn, denominatorLabel: c.words.positive },
    specificity: { numerator: t.tn, denominator: t.fp + t.tn, denominatorLabel: c.words.negative },
    studyPrevalence: { numerator: t.tp + t.fn, denominator: n, estimate: n === 0 ? null : (t.tp + t.fn) / n },
    positiveIs: c.words.positiveIs,
    ppv: study('ppv', tpOf, (r) => (call(r) ? 1 : 0), t.tp, t.tp + t.fp, c.words.calledPositive),
    npv: study('npv', tnOf, (r) => (call(r) ? 0 : 1), t.tn, t.tn + t.fn, c.words.calledNegative),
    declared,
  };
}
