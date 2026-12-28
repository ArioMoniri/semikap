/**
 * Results of a scored endpoint (#288 E2, E3): one score per slide from the
 * reference and from each product, on a continuous scale (Ki-67 %, the
 * H-score, PD-L1 TPS or CPS) or an ordinal one (HER2 0 to 3+, Grade Groups,
 * lymph-node categories; a grade is its level's rank, 0 for the lowest).
 *
 * An ordinal cut-off is a level: the upper side is that level and the ones
 * above it ("1+ or higher" against "0"). Instead of the continuous scale's
 * statistics, an ordinal scale gets, as secondary, the confusion table over
 * all its levels, exact agreement, and weighted kappa with the plan's weights
 * (`scale.weights`) beside unweighted kappa, each with a cluster bootstrap
 * interval (primary) and the asymptotic interval (`stats/kappa.ts`,
 * Fleiss, Cohen & Everitt 1969; secondary).
 *
 * Primary, at the plan's primary cut-off (then, as secondary, at each other
 * cut-off), per failure rule: the 2 × 2 table of the reference's side of the
 * cut-off against the product's, and
 * - sensitivity: slides the product puts on the upper side, of the slides the
 *   reference puts there;
 * - specificity: the same for the lower side;
 * - overall agreement: slides both put on the same side, of all slides;
 * each with a cluster bootstrap interval (primary: whole patients, or single
 * slides, as the plan says) and a Wilson interval (secondary). The plan's
 * primary endpoint (sensitivity or specificity of a product) is read at the
 * primary cut-off, so the page's verdict comes from the plan's own rule and
 * nothing else.
 *
 * Secondary, on the continuous scale, per product, on the slides with both a
 * reference and a product score (`agreement/continuous.ts`, the same engine
 * as H1's count agreement):
 * - Bland–Altman bias with its Student-t interval, the limits of agreement
 *   with the Bland & Altman (1999) interval, absolute or on the log scale as
 *   the plan says (`scale.differences`);
 * - Lin's CCC with its Fisher-z interval;
 * - ICC(A,1) (two-way random effects, absolute agreement, single measure),
 *   with its F-based interval and its form stated;
 * each also with the cluster bootstrap.
 *
 * Rules, as in the results engine:
 * - A cut-off's `equalGoes` puts a score equal to it on its side.
 * - Slides with no reference score are left out and counted.
 * - A slide with no product score: under intention-to-diagnose it is put on
 *   the wrong side of every cut-off; under exclusion it is left out. It has
 *   no value on the continuous scale, so the continuous statistics always
 *   leave it out, and say how many.
 * - Order-independent: slides are sorted by their NFC id first.
 * - Combining slides into cases or patients, vendor pairs and a subgroup are
 *   not computed for a scored endpoint in this version: the engine refuses
 *   such a plan with the reason.
 *
 * Pure: no DOM, no storage, no network, no platform branch.
 */
import { continuousAgreement, iccA1, ICC_A1_FORM, linCcc } from '../agreement/continuous';
import { byCodePoint } from '../plan/canonical';
import type { AnalysisPlan, DeclaredPrevalence, Endpoint } from '../plan/plan';
import { scoreUnit, type ContinuousCutoff, type ContinuousScale, type OrdinalScale, type ScoreDifferences } from '../plan/scoring';
import { clusterRowsBootstrap } from '../stats/cluster-bootstrap';
import { cohenKappa, weightedKappa } from '../stats/kappa';
import { normalQuantile } from '../stats/normal';
import { clusterRatioBootstrap } from '../stats/cluster-bootstrap';
import { wilson } from '../stats/proportions';
import type { EvalUnit } from '../study/eval-unit';
import { bootInterval } from './boot-interval';
import { regionCheck, type RegionCheck } from './region-check';
import { interReader, readerComparisons, readerKey, type InterReaderAgreement, type ReaderComparison } from './scored-readers';
import type { MethodInterval } from './detection';
import { predictiveValues, type PredictiveValues } from './predictive';
import type { AnalysisRole, BootstrapInterval, FailureRule, NotComputedMeasure, ProportionMeasure } from './engine';

/** Scored data or a plan the scored results cannot use. The engine re-throws it as its `ResultsInputError`. */
export class ScoredInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScoredInputError';
  }
}

export interface CutoffTable {
  /** Reference on the upper side and product on the upper side, and so on. A failure is on the wrong side. */
  upperUpper: number;
  upperLower: number;
  lowerUpper: number;
  lowerLower: number;
  /** Slides with no product score, by the reference's side (inside the table under intention-to-diagnose). */
  failedUpper: number;
  failedLower: number;
  units: number;
  clusters: number;
}

export interface CutoffAnalysis {
  failureRule: FailureRule;
  role: AnalysisRole;
  label: string;
  table: CutoffTable;
  sensitivity: ProportionMeasure;
  specificity: ProportionMeasure;
  overallAgreement: ProportionMeasure;
  /**
   * PPV and NPV at this cut-off, in the study and at each prevalence the
   * plan declares (#288 E10); the upper side is "positive". Absent when the
   * plan declares none.
   */
  predictive?: PredictiveValues;
}

export interface CutoffResult {
  /** Index of the cut-off in the plan's `scale.cutoffs`. */
  index: number;
  /** The plan's primary cut-off: its agreement is the primary result. */
  primary: boolean;
  /** The cut-off value, or on an ordinal scale its level's rank (with `equalGoes` upper). */
  value: number;
  equalGoes: ContinuousCutoff['equalGoes'];
  /** The cut-off and its sides in words: "30%", "30% or more", "below 30%"; "1+", "1+ or higher", "0". */
  text: string;
  upper: string;
  lower: string;
  analyses: CutoffAnalysis[];
}

/** A statistic on the continuous scale, with its analytic interval (null when not estimable) and the bootstrap. */
export interface ContinuousStatistic {
  estimate: number | null;
  interval: MethodInterval | null;
  bootstrap: BootstrapInterval;
  /** Why the estimate or its analytic interval is not given; null when both are. */
  reason: string | null;
}

export interface ContinuousAgreementResult {
  /** Secondary to the cut-off agreement, always. */
  role: 'secondary';
  /** Slides with both scores, and their patients. */
  n: number;
  clusters: number;
  /** Slides with a reference score and no product score, left out here. */
  leftOut: number;
  /** The unit of a score ("%" or "") and what a difference is in. */
  scoreUnit: '%' | '';
  differenceUnit: string;
  differences: ScoreDifferences;
  /** Product − reference. */
  bias: ContinuousStatistic;
  /** Standard deviation of the differences. */
  sd: number | null;
  /** The normal quantile of the limits (1.959964 at α = 0.05). */
  z: number;
  loaLow: ContinuousStatistic;
  loaHigh: ContinuousStatistic;
  /** On the log scale: exp of the bias and the limits, the ratio product / reference (with the offset). */
  ratio: { bias: number; loaLow: number; loaHigh: number } | null;
  ccc: ContinuousStatistic & { pearson: number | null };
  icc: ContinuousStatistic & { form: 'A,1'; formText: string };
  reason: string | null;
}

/** Kappa with its two intervals: the cluster bootstrap (primary) and the asymptotic one (secondary). */
export interface KappaStatistic {
  /** The disagreement weights; `none` for Cohen's unweighted kappa. */
  weights: 'linear' | 'quadratic' | 'none';
  estimate: number | null;
  /** Asymptotic standard error (Fleiss, Cohen & Everitt 1969). */
  se: number | null;
  interval: MethodInterval | null;
  bootstrap: BootstrapInterval;
  primaryInterval: 'cluster-bootstrap';
  reason: string | null;
}

export interface OrdinalAgreementResult {
  /** Secondary to the cut-off agreement, always. */
  role: 'secondary';
  /** Slides with both grades, and their patients. */
  n: number;
  clusters: number;
  /** Slides with a reference grade and no product grade, left out here. */
  leftOut: number;
  /** The plan's levels, lowest first. */
  levels: string[];
  /** Counts of slides: rows the reference's grade, columns the product's, both in the order of `levels`. */
  table: number[][];
  /** The same grade from both, of the slides with both grades. */
  exactAgreement: ProportionMeasure;
  /** Kappa with the plan's weights. */
  weighted: KappaStatistic;
  unweighted: KappaStatistic;
}

export interface ScoredProduct {
  productId: string;
  name: string;
  version: string;
  /** Slides with a reference score and no product score. */
  failures: number;
  /** The primary cut-off first, then the others in the plan's order. */
  cutoffs: CutoffResult[];
  /** A continuous scale's agreement (#288 E2); absent on an ordinal scale. */
  continuous?: ContinuousAgreementResult;
  /** An ordinal scale's agreement over all its levels (#288 E3); absent on a continuous scale. */
  ordinal?: OrdinalAgreementResult;
}

export type ScoredResults =
  | {
      kind: 'continuous';
      measure: ContinuousScale['measure'];
      /** Index of the primary cut-off in the plan's `scale.cutoffs`. */
      primaryCutoff: number;
      products: ScoredProduct[];
      /** Did scoring stay inside the locked region? (#288 E6) */
      regionCheck: RegionCheck;
      /** Readers against the product (#288 E4); absent when the plan compares no readers. */
      readers?: ScoredReaders;
    }
  | {
      kind: 'ordinal';
      levels: string[];
      weights: OrdinalScale['weights'];
      primaryCutoff: number;
      products: ScoredProduct[];
      regionCheck: RegionCheck;
      readers?: ScoredReaders;
    };

/** One reader against the reference, as a product is (#288 E4). */
export interface ScoredReader {
  readerId: string;
  name: string;
  /** Slides with a reference and no score from this reader. */
  failures: number;
  /** Agreement at the primary cut-off, on the slides this reader scored. */
  atPrimaryCutoff: CutoffAnalysis;
  continuous?: ContinuousAgreementResult;
  ordinal?: OrdinalAgreementResult;
}

/** Readers against the product (#288 E4): each reader, the comparisons, and inter-reader agreement as context. */
export interface ScoredReaders {
  comparison: 'ccc' | 'icc-a1' | 'weighted-kappa';
  readers: ScoredReader[];
  /** Per product: at the primary cut-off (the plan's primary metric first), then the pre-specified comparison. */
  comparisons: ReaderComparison[];
  interReader: InterReaderAgreement;
}

interface Row {
  id: string;
  cluster: string;
  ref: number;
  scores: Record<string, number | null>;
}

interface Ctx {
  alpha: number;
  B: number;
  seed: number;
  resampled: 'patient' | 'unit';
  clusterOf: (r: { id: string; cluster: string }) => string;
  several: boolean;
  unit: string;
  /** The plan's declared prevalences (#288 E10); null when it declares none. */
  prevalences: readonly DeclaredPrevalence[] | null;
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);

/** "30%", "100": a cut-off value with the scale's unit. */
const valueText = (v: number, u: '%' | '') => `${v}${u}`;

/** A cut-off and its two sides in words: "30%", "30% or more", "below 30%". */
function sideWords(c: ContinuousCutoff, u: '%' | ''): { value: string; upper: string; lower: string } {
  const v = valueText(c.value, u);
  return c.equalGoes === 'upper' ? { value: v, upper: `${v} or more`, lower: `below ${v}` } : { value: v, upper: `above ${v}`, lower: `${v} or less` };
}

/** A side as a place: "at 30% or more", "below 30%", "above 5%", "at 5% or less". */
export const sideAt = (side: string) => (/^\d/.test(side) ? `at ${side}` : side);

const onUpper = (score: number, c: ContinuousCutoff) => (c.equalGoes === 'upper' ? score >= c.value : score > c.value);

function ruleLabel(rule: FailureRule, role: AnalysisRole): string {
  const head = role === 'primary' ? 'Primary analysis' : 'Sensitivity analysis';
  const body =
    rule === 'intention-to-diagnose'
      ? 'intention-to-diagnose: a slide with no product score counts on the wrong side of the cut-off'
      : 'slides with no product score left out';
  return `${head}, ${body}.`;
}

function runsOf(plan: AnalysisPlan): { failureRule: FailureRule; role: AnalysisRole }[] {
  const fh = plan.failureHandling;
  const out: { failureRule: FailureRule; role: AnalysisRole }[] = [{ failureRule: fh.primary, role: 'primary' }];
  if (fh.sensitivityAnalysis !== 'none') out.push({ failureRule: fh.primary === 'exclude' ? 'intention-to-diagnose' : 'exclude', role: 'sensitivity-analysis' });
  return out;
}

function proportion(
  c: Ctx,
  rows: readonly Row[],
  metric: ProportionMeasure['metric'],
  label: string,
  denominatorLabel: string,
  num: (r: Row) => number,
  den: (r: Row) => number,
): ProportionMeasure {
  let x = 0;
  let n = 0;
  for (const r of rows) {
    x += num(r);
    n += den(r);
  }
  const w = wilson(x, n, c.alpha);
  const boot = clusterRatioBootstrap(rows, num, den, { clusterOf: c.clusterOf, B: c.B, seed: c.seed, alpha: c.alpha });
  return {
    kind: 'proportion',
    metric,
    label,
    denominatorLabel,
    unit: 'slide',
    scale: 1,
    numerator: x,
    denominator: n,
    estimate: n === 0 ? null : x / n,
    wilson: {
      method: 'wilson',
      low: finite(w.low),
      high: finite(w.high),
      note: c.several ? `Assumes the ${c.unit}s are independent; some patients have more than one ${c.unit}.` : null,
    },
    bootstrap: bootInterval(boot, c.resampled),
    primaryInterval: 'cluster-bootstrap',
    reason: n === 0 ? `Not estimable: no ${denominatorLabel}.` : null,
  };
}

function cutoffAnalysis(c: Ctx, all: readonly Row[], pid: string, cut: ContinuousCutoff, words: { value: string; upper: string; lower: string }, rule: FailureRule, role: AnalysisRole): CutoffAnalysis {
  const rows = rule === 'intention-to-diagnose' ? [...all] : all.filter((r) => r.scores[pid] !== null);
  const refUp = (r: Row) => onUpper(r.ref, cut);
  // A failure (no product score) is the wrong side under intention-to-diagnose.
  const prodUp = (r: Row) => {
    const s = r.scores[pid];
    return s === null || s === undefined ? !refUp(r) : onUpper(s, cut);
  };
  const t: CutoffTable = { upperUpper: 0, upperLower: 0, lowerUpper: 0, lowerLower: 0, failedUpper: 0, failedLower: 0, units: rows.length, clusters: new Set(rows.map((r) => r.cluster)).size };
  for (const r of rows) {
    const a = refUp(r);
    const b = prodUp(r);
    if (a && b) t.upperUpper++;
    else if (a) t.upperLower++;
    else if (b) t.lowerUpper++;
    else t.lowerLower++;
    if (r.scores[pid] === null) {
      if (a) t.failedUpper++;
      else t.failedLower++;
    }
  }
  const at = `at the ${words.value} cut-off`;
  const u = `${c.unit}s`;
  return {
    failureRule: rule,
    role,
    label: ruleLabel(rule, role),
    table: t,
    sensitivity: proportion(c, rows, 'sensitivity', `Sensitivity ${at}`, `${u} ${sideAt(words.upper)} by the reference`, (r) => (refUp(r) && prodUp(r) ? 1 : 0), (r) => (refUp(r) ? 1 : 0)),
    specificity: proportion(c, rows, 'specificity', `Specificity ${at}`, `${u} ${sideAt(words.lower)} by the reference`, (r) => (!refUp(r) && !prodUp(r) ? 1 : 0), (r) => (refUp(r) ? 0 : 1)),
    overallAgreement: proportion(c, rows, 'overall-agreement', `Overall agreement ${at}`, `${u} with a reference score`, (r) => (refUp(r) === prodUp(r) ? 1 : 0), () => 1),
    ...(c.prevalences
      ? {
          predictive: predictiveValues(
            rows,
            refUp,
            prodUp,
            {
              alpha: c.alpha,
              B: c.B,
              seed: c.seed,
              clusterOf: c.clusterOf,
              resampled: c.resampled,
              several: c.several,
              primaryInterval: 'cluster-bootstrap',
              unit: 'slide',
              at: ` ${at}`,
              words: {
                positive: `${u} ${sideAt(words.upper)} by the reference`,
                negative: `${u} ${sideAt(words.lower)} by the reference`,
                calledPositive: `${u} ${sideAt(words.upper)} by the product`,
                calledNegative: `${u} ${sideAt(words.lower)} by the product`,
                positiveIs: `${sideAt(words.upper)} by the reference`,
              },
            },
            c.prevalences,
          ),
        }
      : {}),
  };
}

const BA_NOTE = 'Approximate: SE ≈ SD·√(1/n + z²/(2(n − 1))), with t on n − 1 degrees of freedom.';

function continuousResult(c: Ctx, all: readonly Row[], pid: string, sc: ContinuousScale): ContinuousAgreementResult {
  const rows = all.filter((r) => r.scores[pid] !== null);
  return continuousAgreementResult(
    c,
    rows.map((r) => ({ id: r.id, cluster: r.cluster, ref: r.ref, prod: r.scores[pid]! })),
    all.length - rows.length,
    sc.differences,
    scoreUnit(sc.measure),
    SCORE_WORDS,
  );
}

/** How {@link continuousAgreementResult} names the values in its reasons: a scored endpoint's scores, or (#288 E5) the per-slide index. */
export interface AgreementWords {
  /** "slides with both scores". */
  both: string;
  /** "scores", in "the reference and the product scores". */
  values: string;
  /** "score", in "log of (score + 1)". */
  value: string;
}

const SCORE_WORDS: AgreementWords = { both: 'slides with both scores', values: 'scores', value: 'score' };

/**
 * Agreement on a continuous scale of the given pairs, one per slide with
 * both values: Bland–Altman, Lin's CCC and ICC(A,1) from the continuous
 * agreement engine (`agreement/continuous.ts`), each with its analytic
 * interval and the cluster bootstrap. A scored endpoint (#288 E2) and the
 * cell-class index (#288 E5) both read it from here.
 */
export function continuousAgreementResult(
  c: Pick<Ctx, 'alpha' | 'B' | 'seed' | 'resampled' | 'clusterOf'>,
  rows: readonly { id: string; cluster: string; ref: number; prod: number }[],
  leftOut: number,
  d: ScoreDifferences,
  su: { value: '%' | ''; difference: string },
  words: AgreementWords,
): ContinuousAgreementResult {
  const a = continuousAgreement(rows, {
    ref: (r) => r.ref,
    prod: (r) => r.prod,
    differences: d.kind === 'log' ? { scale: 'log', offset: d.logOffset! } : { scale: 'linear' },
    alpha: c.alpha,
    bootstrap: { clusterOf: c.clusterOf, unitKey: (r) => r.id, B: c.B, seed: c.seed },
    icc: true,
  });
  const n = rows.length;
  const ba = a.limits;
  const ci = (method: MethodInterval['method'], v: [number, number] | null, note: string | null = null): MethodInterval | null =>
    v ? { method, low: finite(v[0]), high: finite(v[1]), note } : null;
  const few = (k: number, what: string) => (n < k ? `${what} needs at least ${k} ${words.both}.` : null);
  const stat = (estimate: number, interval: MethodInterval | null, boot: BootstrapInterval, reason: string | null): ContinuousStatistic => ({
    estimate: finite(estimate),
    interval,
    bootstrap: boot,
    reason,
  });
  const cc = a.ccc;
  const cccReason =
    n < 3
      ? `Lin’s Fisher-z interval needs at least 3 ${words.both}.`
      : !Number.isFinite(cc.estimate)
        ? `Not estimable: the reference and the product ${words.values} are one same constant.`
        : !Number.isFinite(cc.pearson)
          ? `The reference or the product ${words.values} do not vary, so the Pearson correlation in Lin’s standard error is undefined: no Fisher-z interval.`
          : Math.abs(cc.estimate) >= 1
            ? 'Perfect agreement: the Fisher-z interval is not defined at ±1.'
            : null;
  const icc = a.icc!;
  const iccInterval: MethodInterval | null = Number.isFinite(icc.low) && Number.isFinite(icc.high) ? { method: 'f-mcgraw-wong', low: icc.low, high: icc.high, note: null } : null;
  const iccReason = n < 2 ? `The ICC needs at least 2 ${words.both}.` : (icc.note ?? (Number.isFinite(icc.estimate) ? null : `Not estimable for these ${words.values}.`));
  return {
    role: 'secondary',
    n,
    clusters: new Set(rows.map((r) => r.cluster)).size,
    leftOut,
    scoreUnit: su.value,
    differenceUnit: d.kind === 'absolute' ? su.difference : `log of (${words.value} + ${d.logOffset})`,
    differences: { kind: d.kind, logOffset: d.logOffset },
    bias: stat(ba.bias, ci('student-t', ba.biasCi), bootInterval(a.boot.bias, c.resampled), few(2, 'The bias interval')),
    sd: finite(ba.sd),
    z: ba.z,
    loaLow: stat(ba.loaLow, ci('bland-altman-1999', ba.loaLowCi, BA_NOTE), bootInterval(a.boot.loaLow, c.resampled), few(3, 'The interval of a limit')),
    loaHigh: stat(ba.loaHigh, ci('bland-altman-1999', ba.loaHighCi, BA_NOTE), bootInterval(a.boot.loaHigh, c.resampled), few(3, 'The interval of a limit')),
    ratio: d.kind === 'log' && Number.isFinite(ba.sd) ? { bias: Math.exp(ba.bias), loaLow: Math.exp(ba.loaLow), loaHigh: Math.exp(ba.loaHigh) } : null,
    ccc: {
      ...stat(cc.estimate, Number.isFinite(cc.low) ? { method: 'fisher-z-lin', low: cc.low, high: cc.high, note: null } : null, bootInterval(a.boot.ccc, c.resampled), cccReason),
      pearson: finite(cc.pearson),
    },
    icc: { ...stat(icc.estimate, iccInterval, bootInterval(a.boot.icc!, c.resampled), iccReason), form: 'A,1', formText: ICC_A1_FORM },
    reason: n < 2 ? `Not estimable: agreement on the continuous scale needs at least 2 ${words.both}.` : null,
  };
}

/** The k × k table of the rows' grades: rows the reference, columns the product. */
function gradeTable(rows: readonly Row[], pid: string, k: number): number[][] {
  const t = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (const r of rows) t[r.ref]![r.scores[pid]!]!++;
  return t;
}

function kappaOf(t: readonly (readonly number[])[], w: KappaStatistic['weights']) {
  return w === 'none' ? cohenKappa(t) : weightedKappa(t, w);
}

function ordinalResult(c: Ctx, all: readonly Row[], pid: string, sc: OrdinalScale): OrdinalAgreementResult {
  const rows = all.filter((r) => r.scores[pid] !== null);
  const k = sc.levels.length;
  const table = gradeTable(rows, pid, k);
  const z = normalQuantile(1 - c.alpha / 2);
  const n = rows.length;
  const kappa = (w: KappaStatistic['weights']): KappaStatistic => {
    const e = kappaOf(table, w);
    const boot = clusterRowsBootstrap(rows, (draw) => kappaOf(gradeTable(draw, pid, k), w).kappa, {
      clusterOf: c.clusterOf,
      unitKey: (r) => r.id,
      B: c.B,
      seed: c.seed,
      alpha: c.alpha,
    });
    const est = finite(e.kappa);
    const se = finite(e.se);
    return {
      weights: w,
      estimate: est,
      se,
      // Kappa is at most 1 (and at least −1): an asymptotic bound past it is set to it, as psych's cohen.kappa does.
      interval:
        est !== null && se !== null
          ? {
              method: 'asymptotic-kappa',
              low: Math.max(-1, est - z * se),
              high: Math.min(1, est + z * se),
              note: est + z * se > 1 || est - z * se < -1 ? 'Asymptotic: kappa ± z·SE (Fleiss, Cohen & Everitt 1969), set to ±1 where it went past.' : 'Asymptotic: kappa ± z·SE (Fleiss, Cohen & Everitt 1969).',
            }
          : null,
      bootstrap: bootInterval(boot, c.resampled),
      primaryInterval: 'cluster-bootstrap',
      reason:
        n === 0
          ? 'Not estimable: no slides with both grades.'
          : est === null
            ? 'Not estimable: kappa needs grades that vary; these slides give one cell of the table only.'
            : se === null
              ? 'No asymptotic interval for these grades.'
              : null,
    };
  };
  return {
    role: 'secondary',
    n,
    clusters: new Set(rows.map((r) => r.cluster)).size,
    leftOut: all.length - n,
    levels: [...sc.levels],
    table,
    exactAgreement: proportion(c, rows, 'overall-agreement', 'Exact agreement (the same grade)', `${c.unit}s with both grades`, (r) => (r.ref === r.scores[pid] ? 1 : 0), () => 1),
    weighted: kappa(sc.weights),
    unweighted: kappa('none'),
  };
}

/** Which key of `EvalUnit.scores` holds a product: its plan id (the slide import), or its name. */
function scoreKey(id: string, name: string, units: readonly EvalUnit[]): string | null {
  const seen = (k: string) => units.some((u) => Object.prototype.hasOwnProperty.call(u.scores, k));
  if (seen(id)) return id;
  const n = name.trim().normalize('NFC');
  return seen(n) ? n : null;
}

export interface ScoredStudyParts {
  scored: ScoredResults;
  /** The plan's endpoints, read at the primary cut-off. */
  endpoints: { id: string; metric: Endpoint['metric']; productId: string; primary: boolean; analyses: { failureRule: FailureRule; role: AnalysisRole; label: string; measure: ProportionMeasure | NotComputedMeasure }[] }[];
  units: { total: number; noReference: number; withReference: number; positive: number; negative: number; clusters: number; severalUnitsPerCluster: boolean };
  intervalNote: string;
}

/**
 * The scored results of a continuous scale, and the plan's endpoints read at
 * its primary cut-off. `plan.scoring.scale` must be continuous.
 */
/**
 * The rows of a scored plan (one per slide with a reference score, by NFC id), its cut-offs in
 * words, and the slides the region rule leaves out of each product: what the results and the
 * review queue (`unitCalls`) both read, so they count the same calls.
 */
function prepareScored(plan: AnalysisPlan, units: readonly EvalUnit[]) {
  const s = plan.scoring!;
  const sc = s.scale;
  if (plan.aggregation !== null) throw new ScoredInputError('Combining slides into cases or patients is not computed for a scored endpoint yet. Amend the plan to count slides.');
  if (plan.vendorPairs.length > 0) throw new ScoredInputError('Vendor pairs are not computed for a scored endpoint yet. Amend the plan to leave them out.');
  if (plan.subgroup !== null) throw new ScoredInputError('A subgroup is not computed for a scored endpoint yet. Amend the plan to leave it out.');
  if (plan.caseMix !== null) throw new ScoredInputError('The site case-mix standardisation is not computed for a scored endpoint. Amend the plan to leave it out.');
  if (plan.unitLevel !== 'slide') throw new ScoredInputError('A scored endpoint is per slide.');

  // The plan's readers (#288 E4). `in`, not a read: a plan that compares no readers has no key.
  const readerPlan = 'readers' in s ? s.readers! : null;
  const declaredReaders = readerPlan?.readers ?? [];
  // A continuous score is a number in the scale's range; an ordinal one is a level's rank, 0 for the lowest.
  const onScale = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && (sc.kind === 'ordinal' ? Number.isInteger(v) && v >= 0 && v < sc.levels.length : v >= sc.min && v <= sc.max);
  const keys = new Map<string, string | null>();
  for (const p of plan.products) {
    const k = scoreKey(p.id, p.name, units);
    if (k === null && units.length > 0) throw new ScoredInputError(`No slide has scores for product "${p.name}" (id ${p.id}). Load its score file.`);
    keys.set(p.id, k);
  }
  const ids = new Set<string>();
  const rows: Row[] = [];
  let noReference = 0;
  for (const u of units) {
    if (u.level !== 'slide') throw new ScoredInputError('A scored endpoint is per slide, but a unit is not a slide.');
    if (typeof u.unitId !== 'string' || u.unitId === '') throw new ScoredInputError('A slide has no id.');
    if (typeof u.clusterId !== 'string' || u.clusterId === '') throw new ScoredInputError('A slide has no patient id. Give a slide without one its own id.');
    const id = u.unitId.normalize('NFC');
    if (ids.has(id)) throw new ScoredInputError('A slide id appears twice. Each slide must be one unit.');
    ids.add(id);
    const scores: Record<string, number | null> = {};
    for (const [pid, k] of keys) {
      const v = k === null ? null : (u.scores[k] ?? null);
      if (v !== null && !onScale(v)) throw new ScoredInputError(sc.kind === 'ordinal' ? 'A product score is not a level of the plan’s scale.' : 'A product score is not a number on the plan’s scale.');
      scores[pid] = v;
    }
    for (const r of declaredReaders) {
      const v = u.readerScores?.[r.id] ?? null;
      if (v !== null && !onScale(v)) throw new ScoredInputError(sc.kind === 'ordinal' ? 'A reader’s score is not a level of the plan’s scale.' : 'A reader’s score is not a number on the plan’s scale.');
      scores[readerKey(r.id)] = v;
    }
    const ref = u.reference.score;
    if (ref === null || ref === undefined) {
      noReference++;
      continue;
    }
    if (!onScale(ref)) throw new ScoredInputError(sc.kind === 'ordinal' ? 'A reference score is not a level of the plan’s scale.' : 'A reference score is not a number on the plan’s scale.');
    rows.push({ id, cluster: u.clusterId.normalize('NFC'), ref, scores });
  }
  rows.sort((a, b) => byCodePoint(a.id, b.id));
  const all: readonly Row[] = rows;
  // Each cut-off as a value with its side for a tie, and in words.
  const cuts: { cut: ContinuousCutoff; words: { value: string; upper: string; lower: string } }[] =
    sc.kind === 'continuous'
      ? sc.cutoffs.map((cut) => ({ cut, words: sideWords(cut, scoreUnit(sc.measure).value) }))
      : sc.cutoffs.map((level) => {
          const r = sc.levels.findIndex((l) => l.normalize('NFC').replace(/\s+/g, '').toLowerCase() === level.normalize('NFC').replace(/\s+/g, '').toLowerCase());
          const top = sc.levels.length - 1;
          return {
            cut: { value: r, equalGoes: 'upper' as const },
            words: { value: sc.levels[r]!, upper: r === top ? sc.levels[r]! : `${sc.levels[r]!} or higher`, lower: r === 1 ? sc.levels[0]! : `${sc.levels[r - 1]!} or lower` },
          };
        });
  // The region check (#288 E6). Only a plan that says `exclude-slide` leaves a slide out, of that product's results alone.
  const region = regionCheck(plan, units);
  const leftOut = new Map(region.sources.flatMap((x) => (x.source === 'reference' ? [] : [[x.source.productId, new Set(x.excludedFromResults)] as const])));
  return { s, sc, readerPlan, declaredReaders, rows, all, noReference, cuts, region, leftOut };
}

/** One product's calls at a scored plan's primary cut-off, for the review queue. */
export interface ScoredProductCalls {
  productId: string;
  /** The primary cut-off as the plan's side for a tie: a value (a level's rank on an ordinal scale) and `equalGoes`. */
  cutoff: ContinuousCutoff;
  /** The cut-off in words: "30% (30% or more)", "1+ (1+ or higher)". */
  cutoffText: string;
  calls: { unitId: string; clusterId: string; positive: boolean; score: number | null; scoreText: string | null; call: boolean }[];
}

/**
 * The calls behind each product's primary 2 × 2 table at the plan's primary
 * cut-off, under its primary failure rule, on the slides its results use (the
 * region rule's `exclude-slide` included): so the review queue holds exactly
 * the misses and false alarms the primary analysis counts (#288; UI test 2, #1).
 */
export function scoredUnitCalls(plan: AnalysisPlan, units: readonly EvalUnit[]): { noReference: number; products: ScoredProductCalls[] } {
  const { s, sc, all, noReference, cuts, leftOut } = prepareScored(plan, units);
  const { cut, words } = cuts[s.primaryCutoff]!;
  const unit = sc.kind === 'continuous' ? scoreUnit(sc.measure).value : '';
  const scoreText = (v: number) => (sc.kind === 'ordinal' ? sc.levels[v]! : `${v}${unit}`);
  const rule = plan.failureHandling.primary;
  return {
    noReference,
    products: plan.products.map((p) => {
      const out = leftOut.get(p.id);
      const rows = all.filter((r) => !out?.has(r.id) && (rule === 'intention-to-diagnose' || r.scores[p.id] !== null));
      return {
        productId: p.id,
        cutoff: { value: cut.value, equalGoes: cut.equalGoes },
        cutoffText: `${words.value} (${words.upper})`,
        calls: rows.map((r) => {
          const positive = onUpper(r.ref, cut);
          const v = r.scores[p.id] ?? null;
          // A slide with no product score is the wrong side under intention-to-diagnose, as in the table.
          return { unitId: r.id, clusterId: r.cluster, positive, score: v, scoreText: v === null ? null : scoreText(v), call: v === null ? !positive : onUpper(v, cut) };
        }),
      };
    }),
  };
}

export function scoredResults(plan: AnalysisPlan, units: readonly EvalUnit[]): ScoredStudyParts {
  const { s, sc, readerPlan, declaredReaders, rows, all, noReference, cuts, region, leftOut } = prepareScored(plan, units);

  const perCluster = new Map<string, number>();
  for (const r of rows) perCluster.set(r.cluster, (perCluster.get(r.cluster) ?? 0) + 1);
  const several = [...perCluster.values()].some((n) => n > 1);
  const resampled = plan.bootstrap.cluster;
  const c: Ctx = {
    alpha: plan.alpha,
    B: plan.bootstrap.resamples,
    seed: plan.bootstrap.seed,
    resampled,
    clusterOf: resampled === 'patient' ? (r) => r.cluster : (r) => r.id,
    several,
    unit: 'slide',
    // `in`, not a read: a plan that declares no prevalence has no key, and the strict view throws on it.
    prevalences: 'prevalences' in plan ? plan.prevalences! : null,
  };
  const runs = runsOf(plan);
  const order = [s.primaryCutoff, ...sc.cutoffs.map((_, i) => i).filter((i) => i !== s.primaryCutoff)];

  const products: ScoredProduct[] = plan.products.map((p) => scoredProduct(p, leftOut.get(p.id)));
  function scoredProduct(p: AnalysisPlan['products'][number], out: ReadonlySet<string> | undefined): ScoredProduct {
    const rows = out && out.size > 0 ? all.filter((r) => !out.has(r.id)) : all;
    return {
    productId: p.id,
    name: p.name,
    version: p.version,
    failures: rows.filter((r) => r.scores[p.id] === null).length,
    cutoffs: order.map((i) => {
      const { cut, words } = cuts[i]!;
      return {
        index: i,
        primary: i === s.primaryCutoff,
        value: cut.value,
        equalGoes: cut.equalGoes,
        text: words.value,
        upper: words.upper,
        lower: words.lower,
        analyses: runs.map((x) => cutoffAnalysis(c, rows, p.id, cut, words, x.failureRule, x.role)),
      };
    }),
    ...(sc.kind === 'continuous' ? { continuous: continuousResult(c, rows, p.id, sc) } : { ordinal: ordinalResult(c, rows, p.id, sc) }),
    };
  }

  // Readers against the product (#288 E4), with the same engines as the products.
  let readers: ScoredReaders | null = null;
  if (readerPlan) {
    const pc = cuts[s.primaryCutoff]!;
    const k = sc.kind === 'ordinal' ? sc.levels.length : 0;
    const stat = (rs: readonly Row[], key: string): number => {
      const ref = rs.map((r) => r.ref);
      const val = rs.map((r) => r.scores[key]!);
      if (readerPlan.comparison === 'ccc') return linCcc(ref, val);
      if (readerPlan.comparison === 'icc-a1') return iccA1(ref, val, c.alpha).estimate;
      return sc.kind === 'ordinal' ? kappaOf(gradeTable(rs, key, k), sc.weights).kappa : NaN;
    };
    const pm = plan.endpoints.primary.metric;
    readers = {
      comparison: readerPlan.comparison,
      readers: declaredReaders.map((r) => {
        const key = readerKey(r.id);
        return {
          readerId: r.id,
          name: r.name,
          failures: rows.filter((x) => x.scores[key] === null).length,
          atPrimaryCutoff: cutoffAnalysis(c, rows, key, pc.cut, pc.words, 'exclude', 'primary'),
          ...(sc.kind === 'continuous' ? { continuous: continuousResult(c, rows, key, sc) } : { ordinal: ordinalResult(c, rows, key, sc) }),
        };
      }),
      comparisons: plan.products.flatMap((p) =>
        readerComparisons(c, rows, p.id, declaredReaders, { comparison: readerPlan.comparison, primaryMetric: pm === 'specificity' ? 'specificity' : 'sensitivity' }, (v) => onUpper(v, pc.cut), stat),
      ),
      interReader: interReader(
        // In slide id order, so shuffled slides give the same numbers.
        [...units].sort((a, b) => byCodePoint(a.unitId.normalize('NFC'), b.unitId.normalize('NFC'))).map((u) => u.readerScores ?? {}),
        declaredReaders,
        sc.kind === 'ordinal' ? { kind: 'ordinal', levels: sc.levels } : { kind: 'continuous' },
        c.alpha,
      ),
    };
  }

  const endpoints = [{ e: plan.endpoints.primary, primary: true }, ...plan.endpoints.secondary.map((e) => ({ e, primary: false }))].map(({ e, primary }) => {
    const pr = products.find((p) => p.productId === e.productId);
    const at = pr?.cutoffs[0];
    return {
      id: e.id,
      metric: e.metric,
      productId: e.productId,
      primary,
      analyses: runs.map((x, i) => {
        const a = at?.analyses[i];
        const measure: ProportionMeasure | NotComputedMeasure =
          a && e.metric === 'sensitivity'
            ? a.sensitivity
            : a && e.metric === 'specificity'
              ? a.specificity
              : { kind: 'not-computed', metric: e.metric, reason: 'Not computed: a scored endpoint gives sensitivity and specificity at its primary cut-off.' };
        return { failureRule: x.failureRule, role: x.role, label: ruleLabel(x.failureRule, x.role), measure };
      }),
    };
  });

  const primaryCut = cuts[s.primaryCutoff]!.cut;
  const positive = rows.filter((r) => onUpper(r.ref, primaryCut)).length;
  const intervalNote =
    resampled === 'unit'
      ? 'Every interval on this block shows the slide bootstrap first (the plan resamples single slides): the Wilson interval beside it at the cut-offs, the analytic one (Student t, Fisher z, F-based) on the continuous scale.'
      : several
        ? 'Every interval on this block shows the patient bootstrap first, because some patients have more than one slide: the Wilson interval beside it at the cut-offs and the analytic one on the continuous scale assume independent slides.'
        : 'Every interval on this block shows the patient bootstrap first: the Wilson interval beside it at the cut-offs, the analytic one (Student t, Fisher z, F-based) on the continuous scale (one slide per patient).';
  return {
    scored:
      sc.kind === 'continuous'
        ? { kind: 'continuous', measure: sc.measure, primaryCutoff: s.primaryCutoff, products, regionCheck: region, ...(readers ? { readers } : {}) }
        : { kind: 'ordinal', levels: [...sc.levels], weights: sc.weights, primaryCutoff: s.primaryCutoff, products, regionCheck: region, ...(readers ? { readers } : {}) },
    endpoints,
    units: { total: units.length, noReference, withReference: rows.length, positive, negative: rows.length - positive, clusters: perCluster.size, severalUnitsPerCluster: several },
    intervalNote,
  };
}
