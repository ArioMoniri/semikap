/**
 * The results engine of a locked-plan study, `tamias.results.v1` (#258 slice
 * S2; medical review P2 and P5; strict review T5 to T7).
 *
 * Input: one locked version of a study, as the gate in `plan/study.ts` hands
 * it out ({@link LockedAnalysis}), and the study's units (`EvalUnit[]`, one
 * per exam or per slide, from `joinStudy(input).units` or the pathology slide
 * import). Output: plain JSON ({@link StudyResults}) with no rendering and no
 * verdict text; the results page (S3) words and shows it.
 *
 * What it computes, per product and per failure rule:
 * - the unit-level 2×2 table at the plan's threshold;
 * - sensitivity, specificity, false alarms per reference-negative unit and
 *   false alarms per 100 units, each with a Wilson interval and a
 *   patient-cluster bootstrap interval (plan B, seed and α);
 * - the AUC, when the plan has an AUC endpoint, with a DeLong interval and a
 *   patient-cluster bootstrap interval;
 * for the plan's one pre-specified subgroup, when it declares one (slice S4):
 * - the measure in group A and in group B, each with a Wilson interval, and
 *   the difference B − A with the Newcombe hybrid score interval for
 *   independent groups (method 10) and a patient-cluster bootstrap interval
 *   (stratified by group when no patient is in both); the plan's `interval`
 *   says which is primary. No verdict text: `format-subgroup.ts` applies the
 *   fixed rule. A plan without a subgroup gives results without the key;
 * and per vendor pair in the plan:
 * - exact McNemar on reference-positive units (paired sensitivity) and on
 *   reference-negative units (paired specificity) separately, never on
 *   accuracy, with the mid-p and the Newcombe paired difference;
 * - a guarded paired DeLong test, and a patient-cluster bootstrap of ΔAUC;
 * and, when the plan evaluates a slide-QC product (#288 E7, `slide-qc.ts`):
 * - the product's flags against the QC reference, and the primary endpoint
 *   computed again by this engine without the slides the reference flags.
 *
 * Rules:
 * - Every parameter comes from the locked plan (a {@link strictPlan} view
 *   throws on any other read), the DeLong minimum per class included
 *   (`delongMinPerClass`, strict review T7).
 * - Aggregation (pathology): when the plan combines slides into cases or
 *   patients, the slide units are combined first by the plan's rule
 *   (`aggregateSlides` in `pathology/eval/slide-study.ts`), and every count,
 *   interval and test is per case or per patient. The slides behind the units
 *   must be given (`opts.slides`, from `joinSlideStudy`).
 * - Failures (a unit a product gave no output for): the plan's primary rule,
 *   normally intention-to-diagnose (the failure counts against the product:
 *   a miss on a reference-positive unit, a false alarm on a reference-negative
 *   one, the lowest or the highest rank in an AUC), and the other rule as a
 *   labelled sensitivity analysis when the plan asks for one.
 * - Units with no usable reference are always left out, and counted.
 * - Order-independent: units are sorted by their NFC unit id first, so
 *   shuffled rows (and reordered score columns) give identical numbers.
 * - A number that cannot be estimated is `null`, with a reason, never 0.
 *
 * Pure: no DOM, no storage, no network, no platform branch. The bootstraps
 * cost B × units; run it in a worker for large studies.
 */
import { byCodePoint, canonicalV2 } from '../plan/canonical';
import { sha256Text } from '../plan/fingerprint';
import type {
  AnalysisPlan,
  DeclaredPrevalence,
  EndpointMetric,
  ProductRef,
  CaseMixPlan,
  ThresholdRule,
  SubgroupPlan,
  VendorPair,
} from '../plan/plan';
import {
  BuildChangedError,
  isLockedAnalysis,
  lockedAnalysis,
  NotLockedError,
  type LockedAnalysis,
  type Study,
  type VersionStatus,
} from '../plan/study';
import {
  clusterBootstrap,
  clusterRatioBootstrap,
  clusterRowsBootstrap,
} from '../stats/cluster-bootstrap';
import { mcNemarMidP, mcNemarSensSpec } from '../stats/paired-tests';
import { newcombeDiff, newcombePairedDiff, wilson } from '../stats/proportions';
import { deLongTest } from '../stats/roc-compare';
import {
  mhRiskDifference,
  standardisedDifference,
  standardisedProportion,
  standardWeights,
  type StratumCount,
} from '../stats/standardise';
import { DetectionInputError, detectionResults, type DetectionResults } from './detection';
import { bootInterval } from './boot-interval';
import { slideQcResults, type SlideQcResults } from './slide-qc';
import { ScoredInputError, scoredResults, scoredUnitCalls, type ScoredResults } from './scored';
import { predictiveValues, type PredictiveValues } from './predictive';
import { STATS_MODULE_VERSION } from '../stats/version';
import type { EvalUnit, EvalUnitLevel } from '../study/eval-unit';
import { aggregateSlides } from '../pathology/eval/slide-study';
import type { SlideRecord } from '../pathology/eval/slide-manifest';

export const RESULTS_SCHEMA = 'tamias.results.v1' as const;

/**
 * What one counted unit is: an exam or a slide, or, when the plan combines
 * slides, a case (part) or a patient; or a tile of a slide, for a slide-QC
 * product's tile flags (#288 E7).
 */
export type ResultUnit = EvalUnitLevel | 'case' | 'patient' | 'tile';

export type FailureRule = 'intention-to-diagnose' | 'exclude';
export type AnalysisRole = 'primary' | 'sensitivity-analysis';

/** A results input the plan does not allow, or units that do not fit the plan. */
export class ResultsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResultsInputError';
  }
}

/** A patient-cluster (or unit) bootstrap interval. Null bounds when not estimable. */
export interface BootstrapInterval {
  method: 'cluster-bootstrap';
  /** What was resampled, from the plan: whole patients, or single units; whole slides for tiles (#288 E7). */
  resampled: 'patient' | 'unit' | 'slide';
  low: number | null;
  high: number | null;
  B: number;
  seed: number;
  prng: 'mulberry32';
  alpha: number;
  clusters: number;
  units: number;
  validDraws: number;
  degenerateDraws: number;
  /** Two-sided bootstrap p against 0 (ΔAUC only), else null. With `pBelow`, read it as "p < pValue". */
  pValue: number | null;
  pBelow: boolean;
  estimable: boolean;
  reason: string | null;
  warnings: string[];
}

export interface WilsonInterval {
  method: 'wilson';
  low: number | null;
  high: number | null;
  /** Set when some patients have more than one unit: Wilson then assumes independence it does not have. */
  note: string | null;
}

export type ProportionMetric =
  | 'sensitivity'
  | 'specificity'
  | 'false-alarm-rate'
  | 'false-alarms-per-100';

/** A proportion of units, scaled (×100 for false alarms per 100 units). */
export interface ProportionMeasure {
  kind: 'proportion';
  /**
   * `overall-agreement` (#288 E2): units on the same side of a scored endpoint's cut-off by product and
   * reference, of all units. `ppv` and `npv` (#288 E10): the study's own predictive values.
   */
  metric: ProportionMetric | 'overall-agreement' | 'ppv' | 'npv';
  /** For example "Sensitivity", "False alarms per 100 exams". */
  label: string;
  /** What the denominator counts, for example "reference-positive exams". */
  denominatorLabel: string;
  unit: ResultUnit;
  scale: 1 | 100;
  numerator: number;
  denominator: number;
  /** numerator / denominator × scale; null when the denominator is 0. */
  estimate: number | null;
  wilson: WilsonInterval;
  bootstrap: BootstrapInterval;
  /** Which interval to show first: the cluster bootstrap when some patient has more than one unit. */
  primaryInterval: 'wilson' | 'cluster-bootstrap';
  /** Why the estimate is null, else null. */
  reason: string | null;
}

export interface AucMeasure {
  kind: 'auc';
  metric: 'auc';
  label: 'AUC';
  unit: ResultUnit;
  positives: number;
  negatives: number;
  /** Mann-Whitney AUC of the unit-level score; null when a class is empty. */
  estimate: number | null;
  /** DeLong interval; null below the plan's `delongMinPerClass` per class (see `delongReason`). */
  delong: { low: number; high: number; se: number } | null;
  delongReason: string | null;
  bootstrap: BootstrapInterval;
  primaryInterval: 'delong' | 'cluster-bootstrap';
  reason: string | null;
}

/** An endpoint this engine does not compute (finding-level endpoints need box matching). */
export interface NotComputedMeasure {
  kind: 'not-computed';
  metric: EndpointMetric;
  reason: string;
}

export interface ConfusionTable {
  tp: number;
  fn: number;
  fp: number;
  tn: number;
  /** Units in the table, and their patients. */
  units: number;
  clusters: number;
  /**
   * Units with no output from the product, by reference. Under
   * intention-to-diagnose they are inside fn (positive) and fp (negative);
   * when failures are excluded they are 0 here, and counted in `ProductResults.failures`.
   */
  failedPositive: number;
  failedNegative: number;
}

export interface ProductAnalysis {
  failureRule: FailureRule;
  role: AnalysisRole;
  label: string;
  /** Null when the plan gives the product no threshold. */
  table: ConfusionTable | null;
  sensitivity: ProportionMeasure | null;
  specificity: ProportionMeasure | null;
  falseAlarmRate: ProportionMeasure | null;
  falseAlarmsPer100: ProportionMeasure | null;
  /** Null unless the plan has an AUC endpoint on this product. */
  auc: AucMeasure | null;
  /**
   * PPV and NPV in the study and at each prevalence the plan declares (#288
   * E10). The key is absent when the plan declares none, or gives this
   * product no threshold, so those results are as before, to the byte.
   */
  predictive?: PredictiveValues;
}

export interface ProductResults {
  productId: string;
  name: string;
  version: string;
  threshold: { value: number; positiveWhen: ThresholdRule['positiveWhen'] } | null;
  /** Units with a usable reference and no output from this product, by reference. */
  failures: { positive: number; negative: number };
  /** The primary analysis first, then the sensitivity analysis when the plan asks for one. */
  analyses: ProductAnalysis[];
}

export interface EndpointResult {
  id: string;
  metric: EndpointMetric;
  productId: string;
  primary: boolean;
  analyses: {
    failureRule: FailureRule;
    role: AnalysisRole;
    label: string;
    measure: ProportionMeasure | AucMeasure | NotComputedMeasure;
  }[];
}

/** One side of the paired comparison: reference-positive units (sensitivity) or reference-negative (specificity). */
export interface McNemarSide {
  population: 'reference-positive' | 'reference-negative';
  measure: 'sensitivity' | 'specificity';
  n: number;
  /** The 2×2 table of pairs: both right, only A right (b), only B right (c), both wrong. */
  bothCorrect: number;
  onlyA: number;
  onlyB: number;
  neither: number;
  discordant: number;
  /** Exact two-sided binomial p on the discordant pairs (always exact, never chi-squared). */
  pExact: number;
  /** Mid-p, a secondary value. */
  pMid: number;
  /** "No discordant pairs" when b + c = 0, else null. */
  note: string | null;
  /** A − B of the proportion right, Newcombe 1998b method 10 for paired data. */
  difference: { estimate: number | null; low: number | null; high: number | null };
}

export interface PairedAuc {
  positives: number;
  negatives: number;
  aucA: number | null;
  aucB: number | null;
  /** aucA − aucB. */
  difference: number | null;
  /** Null below the plan's `delongMinPerClass` per class; `pValue` null when the variance is 0. */
  delong: { low: number; high: number; se: number; z: number | null; pValue: number | null } | null;
  delongReason: string | null;
  /** Patient-cluster bootstrap of aucA − aucB, with a bootstrap p against 0. */
  bootstrap: BootstrapInterval;
  primaryInterval: 'delong' | 'cluster-bootstrap';
}

export interface PairAnalysis {
  failureRule: FailureRule;
  role: AnalysisRole;
  label: string;
  /** Units in the comparison (with a usable reference; with outputs from both when failures are excluded). */
  units: number;
  /** Null when the plan does not ask for McNemar on this pair. */
  mcnemar: { positives: McNemarSide | null; negatives: McNemarSide | null } | null;
  /** Null when the plan does not ask for DeLong on this pair. */
  auc: PairedAuc | null;
}

export interface PairResults {
  a: string;
  b: string;
  tests: VendorPair['tests'];
  analyses: PairAnalysis[];
}

/** One group of the pre-specified subgroup comparison. */
export interface SubgroupGroupResult {
  /** The plan's value of the subgroup field for this group. */
  value: string;
  /** Units in the group, and their patients. */
  units: number;
  clusters: number;
  /** The measure's numerator and denominator (true positives of reference-positive units, for sensitivity). */
  numerator: number;
  denominator: number;
  /** numerator / denominator; null when the denominator is 0. */
  estimate: number | null;
  wilson: { method: 'wilson'; low: number | null; high: number | null; note: string | null };
}

export interface SubgroupAnalysis {
  failureRule: FailureRule;
  role: AnalysisRole;
  label: string;
  /** Units in this analysis (with a usable reference; with an output when failures are left out). */
  units: number;
  /** Units in neither group: another value of the field, or no value. Left out of both. */
  otherUnits: number;
  /** Patients with units in both groups. */
  clustersInBothGroups: number;
  groupA: SubgroupGroupResult;
  groupB: SubgroupGroupResult;
  /** The difference B − A. */
  difference: {
    /** pB − pA; null when a group's denominator is 0. */
    estimate: number | null;
    /** Newcombe 1998 method 10, which treats the two groups' units as independent. */
    newcombe: { method: 'newcombe-independent'; low: number | null; high: number | null; note: string | null };
    /** Patient-cluster (or unit) bootstrap of pB − pA. */
    bootstrap: BootstrapInterval;
    /** Patients were resampled within each group (true), or across both because some patient is in both (false). */
    stratifiedByGroup: boolean;
    /** The plan's interval, the one the verdict reads. */
    primaryInterval: SubgroupPlan['interval'];
  };
}

/** The plan's one pre-specified subgroup comparison, computed (no verdict text). */
export interface SubgroupResults {
  productId: string;
  field: string;
  groupA: string;
  groupB: string;
  metric: SubgroupPlan['metric'];
  margin: number;
  minN: number;
  interval: SubgroupPlan['interval'];
  verdictRule: SubgroupPlan['verdictRule'];
  unit: ResultUnit;
  /** What the measure's denominator counts, for example "reference-positive exams". */
  denominatorLabel: string;
  /** The primary analysis first, then the sensitivity analysis when the plan asks for one. */
  analyses: SubgroupAnalysis[];
}

/** One case-mix stratum: a value (or a pair of values) of the plan's stratum fields. */
export interface CaseMixStratum {
  /** The values, in the order of the plan's `strata` fields. */
  values: string[];
  /** For example "lesion_size = small", or "lesion_size = small, sex = F". */
  label: string;
  /** Units of the standard population in this stratum (in the measure's denominator). */
  standardCount: number;
  /** standardCount over the standard's total; 0 when the standard has none here. */
  weight: number;
}

/** The measure in one site and stratum, or in one site overall (crude). */
export interface CaseMixCell {
  numerator: number;
  denominator: number;
  /** null when the denominator is 0. */
  estimate: number | null;
  wilson: WilsonInterval;
}

/** One site: its crude measure, its strata and its directly standardised measure. */
export interface CaseMixSite {
  /** The site's value of the plan's site field. */
  site: string;
  /** Units of the site in the measure's denominator, and their patients. */
  units: number;
  clusters: number;
  crude: CaseMixCell;
  /** One per stratum, in the order of `CaseMixAnalysis.strata`. */
  cells: CaseMixCell[];
  /** Null when nothing is standardised (one site, or an empty standard): see `CaseMixAnalysis.reason`. */
  standardised: {
    /** Σ w_k p̂_k; null when a stratum with weight above 0 has no units here. */
    estimate: number | null;
    /** Delta-method (Wald) interval, secondary. */
    wald: { method: 'wald-delta'; se: number | null; low: number | null; high: number | null };
    /** The plan's primary interval; null when the estimate is null. */
    bootstrap: BootstrapInterval | null;
    /** Patients resampled within each stratum of the site, or across the site's strata (a patient is in two). */
    bootstrapStrata: 'site-and-stratum' | 'site';
    /** Labels of strata with weight above 0 that this site has no units in. Never dropped. */
    emptyStrata: string[];
    reason: string | null;
  } | null;
}

/** The plan's comparison of two sites' standardised measures, a − b. */
export interface CaseMixDifference {
  a: string;
  b: string;
  estimate: number | null;
  wald: { method: 'wald-delta'; se: number | null; low: number | null; high: number | null };
  bootstrap: BootstrapInterval | null;
  /** Patients resampled within site × stratum, within site, or across both sites (a patient is at both). */
  bootstrapStrata: 'site-and-stratum' | 'site' | 'none';
  reason: string | null;
}

/** The Mantel-Haenszel risk difference a − b with the Sato variance: a cross-check, its weights come from the data. */
export interface CaseMixMantelHaenszel {
  method: 'mantel-haenszel-sato';
  estimate: number | null;
  variance: number | null;
  low: number | null;
  high: number | null;
  /** Strata with units from both sites. */
  strataUsed: string[];
  /** Strata only one of the two sites has units in: they add nothing, and are named. */
  oneSidedStrata: string[];
  reason: string | null;
}

export interface CaseMixAnalysis {
  failureRule: FailureRule;
  role: AnalysisRole;
  label: string;
  /** Units in the measure's denominator in this analysis. */
  units: number;
  /** Of those, units without a site or stratum value: left out, and counted. */
  leftOut: number;
  strata: CaseMixStratum[];
  /** Units of the standard population. */
  standardTotal: number;
  sites: CaseMixSite[];
  /** Why nothing is standardised (one site, an empty standard), else null. */
  reason: string | null;
  /** Null when the plan compares no two sites. */
  difference: CaseMixDifference | null;
  /** Null when the plan asks for no cross-check. */
  mantelHaenszel: CaseMixMantelHaenszel | null;
}

/** The plan's site case-mix standardisation, computed, with no verdict (#258 S5). */
export interface CaseMixResults {
  productId: string;
  siteField: string;
  strata: string[];
  standard: CaseMixPlan['standard'];
  standardSite: string | null;
  metric: CaseMixPlan['metric'];
  interval: CaseMixPlan['interval'];
  unit: ResultUnit;
  /** What the measure's denominator counts, for example "reference-positive exams". */
  denominatorLabel: string;
  comparison: { a: string; b: string } | null;
  crossCheck: CaseMixPlan['crossCheck'];
  /** The primary analysis first, then the sensitivity analysis when the plan asks for one. */
  analyses: CaseMixAnalysis[];
}

export interface StudyResults {
  schema: typeof RESULTS_SCHEMA;
  studyId: string;
  version: number;
  lockSha256: string;
  planSha256: string;
  dataSha256: string;
  status: VersionStatus;
  build: LockedAnalysis['build'];
  /** The stats module that computed these numbers. */
  statsVersion: string;
  /** What each count counts: the plan's unit level, or the aggregation target. */
  unitLevel: ResultUnit;
  /** The plan's aggregation rule and the slides it combined; null when units are counted as given. */
  aggregation: { to: 'case' | 'patient'; rule: 'max' | 'mean' | 'any-positive'; slides: number } | null;
  /** The plan's DeLong minimum per class. */
  delongMinPerClass: number;
  alpha: number;
  bootstrap: { resamples: number; seed: number; cluster: 'patient' | 'unit'; prng: 'mulberry32' };
  units: {
    /** Units given. */
    total: number;
    /** Left out: no usable reference. */
    noReference: number;
    withReference: number;
    positive: number;
    negative: number;
    /** Patients among the units with a reference. */
    clusters: number;
    severalUnitsPerCluster: boolean;
  };
  /** Which interval is primary, and why, in one sentence. */
  intervalNote: string;
  products: ProductResults[];
  endpoints: EndpointResult[];
  vendorPairs: PairResults[];
  /**
   * Finding-level detection metrics on slides (#258 H1: false positives per
   * slide and per area of tissue, FROC, count agreement); null when the plan
   * has no `detection` settings.
   */
  detection: DetectionResults | null;
  /**
   * The plan's pre-specified subgroup comparison (#258 S4). The key is absent
   * when the plan declares none: no other subgroup is ever computed here.
   */
  subgroup?: SubgroupResults;
  /**
   * A scored endpoint on a continuous scale (#288 E2): agreement at the plan's
   * cut-offs (the primary one first) and on the continuous scale. The key is
   * absent for a yes/no plan, so its results are as before, to the byte.
   */
  scored?: ScoredResults;
  /**
   * The plan's site case-mix standardisation (#258 S5). The key is absent
   * when the plan declares none: nothing is standardised otherwise.
   */
  caseMix?: CaseMixResults;
  /**
   * A slide-QC product's flags against the QC reference, and the primary
   * endpoint with and without the slides the reference flags (#288 E7). The
   * key is absent when the plan evaluates no slide-QC product.
   */
  slideQc?: SlideQcResults;
}

// ---------------------------------------------------------------------------

/** A unit with a usable reference, its scores by plan product id. */
interface Row {
  id: string;
  cluster: string;
  positive: boolean;
  scores: Record<string, number | null>;
  /** Stratum and subgroup values by field, NFC. */
  strata: Record<string, string>;
}

interface Ctx {
  plan: AnalysisPlan;
  unit: ResultUnit;
  delongMin: number;
  clusterOf: (r: Row) => string;
  several: boolean;
  /**
   * The patient bootstrap is the primary interval (some patients have more
   * than one unit and the plan resamples patients); otherwise Wilson and
   * DeLong are. Decided on the whole study, and kept by the slide-QC view
   * without the flagged slides, so both views show the same primary first
   * (UI test 2, finding 3).
   */
  bootPrimary: boolean;
  B: number;
  seed: number;
  alpha: number;
  /** The plan's declared prevalences (#288 E10); null when it declares none. */
  prevalences: readonly DeclaredPrevalence[] | null;
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);
const plural = (unit: ResultUnit) => `${unit}s`;
const article = (unit: ResultUnit) => (unit === 'exam' ? 'an exam' : `a ${unit}`);

/** Which key of `EvalUnit.scores` holds a product: its plan id (pathology import) or its name (radiology import). */
function scoreKey(p: ProductRef, units: readonly { scores: Record<string, number | null> }[]): string | null {
  const seen = (k: string) => units.some((u) => Object.prototype.hasOwnProperty.call(u.scores, k));
  const name = p.name.trim().normalize('NFC');
  const byId = seen(p.id);
  const byName = name !== p.id && seen(name);
  if (byId && byName)
    throw new ResultsInputError(
      `The outputs name product "${p.name}" both by its id and by its name. Use one.`
    );
  return byId ? p.id : byName ? name : null;
}

/** The fields of a unit the engine reads: an {@link EvalUnit}, or a part or patient made from slides. */
interface UnitIn {
  unitId: string;
  clusterId: string;
  level: ResultUnit;
  reference: { positive: boolean | null };
  scores: Record<string, number | null>;
  strata?: Record<string, string>;
}

function prepare(
  plan: AnalysisPlan,
  level: ResultUnit,
  units: readonly UnitIn[],
  needed: ReadonlySet<string>
): { rows: Row[]; noReference: number } {
  const keys = new Map<string, string | null>();
  for (const p of plan.products) {
    const k = scoreKey(p, units);
    if (k === null && needed.has(p.id) && units.length > 0) {
      throw new ResultsInputError(
        `No unit has outputs for product "${p.name}" (id ${p.id}). Import its outputs, or check the product name.`
      );
    }
    keys.set(p.id, k);
  }
  const ids = new Set<string>();
  const rows: Row[] = [];
  let noReference = 0;
  for (const u of units) {
    if (u.level !== level)
      throw new ResultsInputError(`The plan counts per ${level}, but a unit is ${article(u.level)}.`);
    if (typeof u.unitId !== 'string' || u.unitId === '')
      throw new ResultsInputError('A unit has no id.');
    if (typeof u.clusterId !== 'string' || u.clusterId === '')
      throw new ResultsInputError('A unit has no patient id. Give a unit without one its own id.');
    const id = u.unitId.normalize('NFC');
    if (ids.has(id))
      throw new ResultsInputError(`A ${level} id appears twice. Each ${level} must be one unit.`);
    ids.add(id);
    const scores: Record<string, number | null> = {};
    for (const [pid, k] of keys) {
      const v = k === null ? null : (u.scores[k] ?? null);
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v)))
        throw new ResultsInputError('A score is not a finite number.');
      scores[pid] = v;
    }
    const pos = u.reference.positive;
    if (pos === null || pos === undefined) {
      noReference++;
      continue;
    }
    if (typeof pos !== 'boolean')
      throw new ResultsInputError('A reference is neither positive, negative nor missing.');
    const strata: Record<string, string> = {};
    for (const [k, v] of Object.entries(u.strata ?? {}))
      if (typeof v === 'string') strata[k.normalize('NFC')] = v.normalize('NFC');
    rows.push({ id, cluster: u.clusterId.normalize('NFC'), positive: pos, scores, strata });
  }
  rows.sort((a, b) => byCodePoint(a.id, b.id));
  return { rows, noReference };
}

function isPositiveCall(score: number, t: ThresholdRule): boolean {
  return t.positiveWhen === 'score>threshold' ? score > t.threshold : score >= t.threshold;
}

/** The product's call on a row under a failure rule; a failure under intention-to-diagnose is the wrong call. */
function callOf(r: Row, productId: string, t: ThresholdRule): boolean {
  const s = r.scores[productId];
  return s === null || s === undefined ? !r.positive : isPositiveCall(s, t);
}

function rowsFor(rows: readonly Row[], productIds: readonly string[], rule: FailureRule): Row[] {
  return rule === 'intention-to-diagnose'
    ? [...rows]
    : rows.filter((r) => productIds.every((p) => r.scores[p] !== null));
}

function proportion(
  c: Ctx,
  rows: readonly Row[],
  metric: ProportionMetric,
  num: (r: Row) => number,
  den: (r: Row) => number
): ProportionMeasure {
  const u = c.unit;
  const label = {
    sensitivity: 'Sensitivity',
    specificity: 'Specificity',
    'false-alarm-rate': `False alarms per negative ${u}`,
    'false-alarms-per-100': `False alarms per 100 ${plural(u)}`,
  }[metric];
  const denominatorLabel = {
    sensitivity: `reference-positive ${plural(u)}`,
    specificity: `reference-negative ${plural(u)}`,
    'false-alarm-rate': `reference-negative ${plural(u)}`,
    'false-alarms-per-100': plural(u),
  }[metric];
  const scale = metric === 'false-alarms-per-100' ? 100 : 1;
  let x = 0;
  let n = 0;
  for (const r of rows) {
    x += num(r);
    n += den(r);
  }
  const w = wilson(x, n, c.alpha);
  const boot = clusterRatioBootstrap(rows, num, den, {
    clusterOf: c.clusterOf,
    B: c.B,
    seed: c.seed,
    alpha: c.alpha,
  });
  return {
    kind: 'proportion',
    metric,
    label,
    denominatorLabel,
    unit: u,
    scale,
    numerator: x,
    denominator: n,
    estimate: n === 0 ? null : (x / n) * scale,
    wilson: {
      method: 'wilson',
      low: finite(w.low * scale),
      high: finite(w.high * scale),
      note: c.several
        ? `Assumes the ${plural(u)} are independent; some patients have more than one ${u}.`
        : null,
    },
    bootstrap: bootInterval(boot, c.plan.bootstrap.cluster, scale),
    primaryInterval:
      c.bootPrimary ? 'cluster-bootstrap' : 'wilson',
    reason: n === 0 ? `Not estimable: no ${denominatorLabel}.` : null,
  };
}

/** Mann-Whitney AUC with mid-ranks: (Σ positive ranks − m(m + 1)/2) / (m·n). NaN when a class is empty. */
function auc(labels: readonly boolean[], scores: readonly number[]): number {
  const n = scores.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[a]! - scores[b]!);
  const rank = new Array<number>(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && scores[order[j]!] === scores[order[i]!]) j++;
    for (let t = i; t < j; t++) rank[order[t]!] = 0.5 * (i + j - 1) + 1;
    i = j;
  }
  let m = 0;
  let sum = 0;
  for (let t = 0; t < n; t++) {
    if (labels[t]) {
      m++;
      sum += rank[t]!;
    }
  }
  const nn = n - m;
  if (m === 0 || nn === 0) return NaN;
  return (sum - (m * (m + 1)) / 2) / (m * nn);
}

/**
 * Scores for an AUC under a failure rule. Intention-to-diagnose: a failed
 * reference-positive unit ranks below every score and a failed
 * reference-negative unit above every score (the worst place for the product).
 * Only ranks matter, so any values outside the observed range give the same AUC.
 */
function aucScores(rows: readonly Row[], productId: string): number[] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rows) {
    const s = r.scores[productId];
    if (s !== null && s !== undefined) {
      if (s < lo) lo = s;
      if (s > hi) hi = s;
    }
  }
  if (lo === Infinity) return null;
  return rows.map((r) => r.scores[productId] ?? (r.positive ? lo - 1 : hi + 1));
}

function classCounts(rows: readonly { positive: boolean }[]): {
  positives: number;
  negatives: number;
} {
  let positives = 0;
  for (const r of rows) if (r.positive) positives++;
  return { positives, negatives: rows.length - positives };
}

function delongShortReason(c: Ctx, positives: number, negatives: number): string | null {
  const u = plural(c.unit);
  const min = c.delongMin;
  return positives < min || negatives < min
    ? `DeLong needs at least ${min} reference-positive and ${min} reference-negative ${u}; this has ${positives} and ${negatives}. The AUCs are given without a DeLong interval or test.`
    : null;
}

function aucMeasure(c: Ctx, rows: readonly Row[], productId: string): AucMeasure {
  const { positives, negatives } = classCounts(rows);
  const scores = aucScores(rows, productId);
  const labels = rows.map((r) => r.positive);
  const est = scores ? finite(auc(labels, scores)) : null;
  const scored = scores ? rows.map((r, i) => ({ ...r, s: scores[i]! })) : [];
  const boot = clusterRowsBootstrap(
    scored,
    (d) =>
      auc(
        d.map((r) => r.positive),
        d.map((r) => r.s)
      ),
    { clusterOf: c.clusterOf, unitKey: (r) => r.id, B: c.B, seed: c.seed, alpha: c.alpha }
  );
  let delong: AucMeasure['delong'] = null;
  let delongReason = delongShortReason(c, positives, negatives);
  if (scores && !delongReason) {
    const d = deLongTest(
      labels.map((p) => (p ? 1 : 0)),
      scores,
      scores,
      c.alpha,
      { minPerClass: c.delongMin }
    );
    delong = { low: d.auc1Ci[0], high: d.auc1Ci[1], se: d.auc1Se };
  }
  if (!scores) delongReason = 'No output from this product.';
  return {
    kind: 'auc',
    metric: 'auc',
    label: 'AUC',
    unit: c.unit,
    positives,
    negatives,
    estimate: est,
    delong,
    delongReason,
    bootstrap: bootInterval(boot, c.plan.bootstrap.cluster),
    primaryInterval:
      c.bootPrimary ? 'cluster-bootstrap' : 'delong',
    reason:
      est === null
        ? scores
          ? `Not estimable: needs reference-positive and reference-negative ${plural(c.unit)}.`
          : 'No output from this product.'
        : null,
  };
}

function ruleLabel(c: Ctx, rule: FailureRule, role: AnalysisRole): string {
  const head = role === 'primary' ? 'Primary analysis' : 'Sensitivity analysis';
  const body =
    rule === 'intention-to-diagnose'
      ? `intention-to-diagnose: ${article(c.unit)} with no output counts as a miss when the reference is positive, and as a false alarm when it is negative`
      : `${plural(c.unit)} with no output left out`;
  return `${head}, ${body}.`;
}

function analysesOf(plan: AnalysisPlan): { failureRule: FailureRule; role: AnalysisRole }[] {
  const fh = plan.failureHandling;
  const primary = fh.primary;
  const out: { failureRule: FailureRule; role: AnalysisRole }[] = [
    { failureRule: primary, role: 'primary' },
  ];
  // `sensitivityAnalysis` asks for the other rule, labelled as a sensitivity analysis.
  if (fh.sensitivityAnalysis !== 'none')
    out.push({
      failureRule: primary === 'exclude' ? 'intention-to-diagnose' : 'exclude',
      role: 'sensitivity-analysis',
    });
  return out;
}

function productAnalysis(
  c: Ctx,
  all: readonly Row[],
  p: ProductRef,
  t: ThresholdRule | undefined,
  wantAuc: boolean,
  rule: FailureRule,
  role: AnalysisRole
): ProductAnalysis {
  const rows = rowsFor(all, [p.id], rule);
  let table: ConfusionTable | null = null;
  let measures: Pick<
    ProductAnalysis,
    'sensitivity' | 'specificity' | 'falseAlarmRate' | 'falseAlarmsPer100'
  > = {
    sensitivity: null,
    specificity: null,
    falseAlarmRate: null,
    falseAlarmsPer100: null,
  };
  if (t) {
    const cell = rows.map((r) => ({ r, call: callOf(r, p.id, t) }));
    const count = (f: (x: { r: Row; call: boolean }) => boolean) => cell.filter(f).length;
    const failed = (pos: boolean) =>
      rows.filter((r) => r.positive === pos && r.scores[p.id] === null).length;
    table = {
      tp: count((x) => x.r.positive && x.call),
      fn: count((x) => x.r.positive && !x.call),
      fp: count((x) => !x.r.positive && x.call),
      tn: count((x) => !x.r.positive && !x.call),
      units: rows.length,
      clusters: new Set(rows.map(c.clusterOf)).size,
      failedPositive: failed(true),
      failedNegative: failed(false),
    };
    const pos = (r: Row) => (r.positive ? 1 : 0);
    const neg = (r: Row) => (r.positive ? 0 : 1);
    const tp = (r: Row) => (r.positive && callOf(r, p.id, t) ? 1 : 0);
    const tn = (r: Row) => (!r.positive && !callOf(r, p.id, t) ? 1 : 0);
    const fp = (r: Row) => (!r.positive && callOf(r, p.id, t) ? 1 : 0);
    measures = {
      sensitivity: proportion(c, rows, 'sensitivity', tp, pos),
      specificity: proportion(c, rows, 'specificity', tn, neg),
      falseAlarmRate: proportion(c, rows, 'false-alarm-rate', fp, neg),
      falseAlarmsPer100: proportion(c, rows, 'false-alarms-per-100', fp, () => 1),
    };
  }
  const u = plural(c.unit);
  const predictive =
    t && c.prevalences
      ? predictiveValues(
          rows,
          (r) => r.positive,
          (r) => callOf(r, p.id, t),
          {
            alpha: c.alpha,
            B: c.B,
            seed: c.seed,
            clusterOf: c.clusterOf,
            resampled: c.plan.bootstrap.cluster,
            several: c.several,
            primaryInterval:
              c.bootPrimary ? 'cluster-bootstrap' : 'wilson',
            unit: c.unit,
            at: '',
            words: {
              positive: `reference-positive ${u}`,
              negative: `reference-negative ${u}`,
              calledPositive: `${u} called positive by the product`,
              calledNegative: `${u} called negative by the product`,
              positiveIs: 'reference-positive',
            },
          },
          c.prevalences
        )
      : null;
  return {
    failureRule: rule,
    role,
    label: ruleLabel(c, rule, role),
    table,
    ...measures,
    auc: wantAuc ? aucMeasure(c, rows, p.id) : null,
    ...(predictive ? { predictive } : {}),
  };
}

function mcnemarSides(
  c: Ctx,
  rows: readonly Row[],
  pair: VendorPair,
  ta: ThresholdRule,
  tb: ThresholdRule
): PairAnalysis['mcnemar'] {
  const labels = rows.map((r) => (r.positive ? 1 : 0));
  const ca = rows.map((r) => (callOf(r, pair.a, ta) ? 1 : 0));
  const cb = rows.map((r) => (callOf(r, pair.b, tb) ? 1 : 0));
  const exact = mcNemarSensSpec(labels, ca, cb, c.alpha);
  const side = (positive: boolean): McNemarSide | null => {
    const res = positive ? exact.sensitivity : exact.specificity;
    if (!res) return null;
    let both = 0;
    let onlyA = 0;
    let onlyB = 0;
    let neither = 0;
    rows.forEach((r, i) => {
      if (r.positive !== positive) return;
      const okA = (ca[i] === 1) === positive;
      const okB = (cb[i] === 1) === positive;
      if (okA && okB) both++;
      else if (okA) onlyA++;
      else if (okB) onlyB++;
      else neither++;
    });
    const d = newcombePairedDiff(both, onlyA, onlyB, neither, c.alpha);
    return {
      population: positive ? 'reference-positive' : 'reference-negative',
      measure: positive ? 'sensitivity' : 'specificity',
      n: both + onlyA + onlyB + neither,
      bothCorrect: both,
      onlyA: res.b,
      onlyB: res.c,
      neither,
      discordant: res.b + res.c,
      pExact: res.pValueExact,
      pMid: mcNemarMidP(res.b, res.c),
      note:
        res.b + res.c === 0
          ? `No discordant pairs: the two products made the same call on every ${positive ? 'reference-positive' : 'reference-negative'} ${c.unit}, so the test cannot show a difference.`
          : null,
      difference: { estimate: finite(d.estimate), low: finite(d.low), high: finite(d.high) },
    };
  };
  return { positives: side(true), negatives: side(false) };
}

function pairedAuc(c: Ctx, rows: readonly Row[], pair: VendorPair): PairedAuc {
  const { positives, negatives } = classCounts(rows);
  const sa = aucScores(rows, pair.a);
  const sb = aucScores(rows, pair.b);
  const labels = rows.map((r) => r.positive);
  const aucA = sa ? finite(auc(labels, sa)) : null;
  const aucB = sb ? finite(auc(labels, sb)) : null;
  const scored = sa && sb ? rows.map((r, i) => ({ ...r, a: sa[i]!, b: sb[i]! })) : [];
  const boot = clusterRowsBootstrap(
    scored,
    (d) => {
      const l = d.map((r) => r.positive);
      return (
        auc(
          l,
          d.map((r) => r.a)
        ) -
        auc(
          l,
          d.map((r) => r.b)
        )
      );
    },
    {
      clusterOf: c.clusterOf,
      unitKey: (r) => r.id,
      B: c.B,
      seed: c.seed,
      alpha: c.alpha,
      nullValue: 0,
    }
  );
  let delong: PairedAuc['delong'] = null;
  let delongReason =
    sa && sb
      ? delongShortReason(c, positives, negatives)
      : 'A product gave no output on any of these units.';
  if (sa && sb && !delongReason) {
    const d = deLongTest(
      labels.map((p) => (p ? 1 : 0)),
      sa,
      sb,
      c.alpha,
      { minPerClass: c.delongMin }
    );
    const defined = d.variance > 0;
    delong = {
      low: d.ciLow,
      high: d.ciHigh,
      se: d.se,
      z: defined ? d.z : null,
      pValue: defined ? d.pValue : null,
    };
    if (!defined)
      delongReason =
        'The DeLong variance of the difference is 0 here, so the test is undefined: no p-value.';
  }
  return {
    positives,
    negatives,
    aucA,
    aucB,
    difference: aucA !== null && aucB !== null ? aucA - aucB : null,
    delong,
    delongReason,
    bootstrap: bootInterval(boot, c.plan.bootstrap.cluster),
    primaryInterval:
      c.bootPrimary ? 'cluster-bootstrap' : 'delong',
  };
}

/**
 * The pre-specified subgroup under one failure rule: the measure in each
 * group, and B − A with Newcombe (independent groups) and the cluster
 * bootstrap. Units outside both groups are counted and left out.
 */
function subgroupAnalysis(
  c: Ctx,
  all: readonly Row[],
  sg: SubgroupPlan,
  t: ThresholdRule,
  rule: FailureRule,
  role: AnalysisRole
): SubgroupAnalysis {
  const rows = rowsFor(all, [sg.productId], rule);
  const field = sg.field.normalize('NFC');
  const valueA = sg.groupA.normalize('NFC');
  const valueB = sg.groupB.normalize('NFC');
  const sens = sg.metric === 'sensitivity';
  const num = (r: Row) => (r.positive === sens && callOf(r, sg.productId, t) === sens ? 1 : 0);
  const den = (r: Row) => (r.positive === sens ? 1 : 0);
  const groupOf = (r: Row): 'a' | 'b' | null => {
    const v = r.strata[field];
    return v === valueA ? 'a' : v === valueB ? 'b' : null;
  };
  const inGroups = rows.filter((r) => groupOf(r) !== null);
  const groupsOfCluster = new Map<string, Set<'a' | 'b'>>();
  for (const r of inGroups) {
    const k = c.clusterOf(r);
    const g = groupsOfCluster.get(k) ?? new Set<'a' | 'b'>();
    g.add(groupOf(r)!);
    groupsOfCluster.set(k, g);
  }
  const inBoth = [...groupsOfCluster.values()].filter((g) => g.size > 1).length;
  const group = (which: 'a' | 'b', value: string): SubgroupGroupResult => {
    const rs = inGroups.filter((r) => groupOf(r) === which);
    let x = 0;
    let n = 0;
    for (const r of rs) {
      x += num(r);
      n += den(r);
    }
    const w = wilson(x, n, c.alpha);
    return {
      value,
      units: rs.length,
      clusters: new Set(rs.map(c.clusterOf)).size,
      numerator: x,
      denominator: n,
      estimate: n === 0 ? null : x / n,
      wilson: {
        method: 'wilson',
        low: finite(w.low),
        high: finite(w.high),
        note: c.several
          ? `Assumes the ${plural(c.unit)} are independent; some patients have more than one ${c.unit}.`
          : null,
      },
    };
  };
  const a = group('a', sg.groupA);
  const b = group('b', sg.groupB);
  const nc = newcombeDiff(b.numerator, b.denominator, a.numerator, a.denominator, c.alpha);
  const independenceNote =
    c.several || inBoth > 0
      ? `Assumes independent ${plural(c.unit)}; some patients have more than one ${c.unit}${inBoth > 0 ? `, and ${inBoth} ${inBoth === 1 ? 'patient is' : 'patients are'} in both groups` : ''}.`
      : null;
  // Resample within each group when every patient is in one; otherwise both groups move together.
  const stratified = inBoth === 0;
  const boot = clusterBootstrap(
    inGroups,
    (r) => (groupOf(r) === 'b' ? [num(r), den(r), 0, 0] : [0, 0, num(r), den(r)]),
    (s) => s[0]! / s[1]! - s[2]! / s[3]!,
    {
      clusterOf: c.clusterOf,
      ...(stratified ? { stratumOf: (r: Row) => groupOf(r)! } : {}),
      B: c.B,
      seed: c.seed,
      alpha: c.alpha,
    }
  );
  return {
    failureRule: rule,
    role,
    label: ruleLabel(c, rule, role),
    units: rows.length,
    otherUnits: rows.length - inGroups.length,
    clustersInBothGroups: inBoth,
    groupA: a,
    groupB: b,
    difference: {
      estimate: finite(nc.estimate),
      newcombe: {
        method: 'newcombe-independent',
        low: finite(nc.low),
        high: finite(nc.high),
        note: independenceNote,
      },
      bootstrap: bootInterval(boot, c.plan.bootstrap.cluster),
      stratifiedByGroup: stratified,
      primaryInterval: sg.interval,
    },
  };
}

function subgroupResults(
  c: Ctx,
  rows: readonly Row[],
  sg: SubgroupPlan,
  t: ThresholdRule | undefined,
  runs: readonly { failureRule: FailureRule; role: AnalysisRole }[]
): SubgroupResults {
  // validatePlan refuses a subgroup on a product without a threshold; a hand-built plan is refused here.
  if (!t)
    throw new ResultsInputError('The pre-specified subgroup needs a threshold for its product.');
  return {
    productId: sg.productId,
    field: sg.field,
    groupA: sg.groupA,
    groupB: sg.groupB,
    metric: sg.metric,
    margin: sg.margin,
    minN: sg.minN,
    interval: sg.interval,
    verdictRule: sg.verdictRule,
    unit: c.unit,
    denominatorLabel: `reference-${sg.metric === 'sensitivity' ? 'positive' : 'negative'} ${plural(c.unit)}`,
    analyses: runs.map((x) => subgroupAnalysis(c, rows, sg, t, x.failureRule, x.role)),
  };
}

/** The fields every result starts with: the version, its hashes, its status and build. */
function header(analysis: LockedAnalysis): Pick<StudyResults, 'schema' | 'studyId' | 'version' | 'lockSha256' | 'planSha256' | 'dataSha256' | 'status' | 'build' | 'statsVersion'> {
  return {
    schema: RESULTS_SCHEMA,
    studyId: analysis.studyId,
    version: analysis.version,
    lockSha256: analysis.lockSha256,
    planSha256: analysis.planSha256,
    dataSha256: analysis.dataSha256,
    status: { ...analysis.status },
    build: { ...analysis.build },
    statsVersion: STATS_MODULE_VERSION,
  };
}

/** "site = site-a". */
const fieldIs = (field: string, value: string) => `${field} = ${value}`;
const pct1 = (w: number) => `${(w * 100).toFixed(1)}%`;

/**
 * The plan's site case-mix standardisation under one failure rule (#258 S5;
 * evaluation review §2.4). Units are the measure's denominator (reference
 * positives for sensitivity); those without a site or stratum value are left
 * out and counted. The standard's weights are fixed from the data as
 * observed (pooled over all sites, or the named site) and held fixed in the
 * bootstrap, as in the Wald variance.
 */
function caseMixAnalysis(
  c: Ctx,
  all: readonly Row[],
  cm: CaseMixPlan,
  t: ThresholdRule,
  rule: FailureRule,
  role: AnalysisRole
): CaseMixAnalysis {
  const sens = cm.metric === 'sensitivity';
  const den = `reference-${sens ? 'positive' : 'negative'} ${plural(c.unit)}`;
  const rows = rowsFor(all, [cm.productId], rule).filter((r) => r.positive === sens);
  const siteField = cm.siteField.normalize('NFC');
  const fields = cm.strata.map((f) => f.normalize('NFC'));
  const hit = (r: Row) => (callOf(r, cm.productId, t) === sens ? 1 : 0);
  const valuesOf = (r: Row): string[] | null => {
    const out: string[] = [];
    for (const f of fields) {
      const v = r.strata[f];
      if (v === undefined || v === '') return null;
      out.push(v);
    }
    return out;
  };
  type In = { row: Row; site: string; key: string; values: string[] };
  const used: In[] = [];
  for (const r of rows) {
    const site = r.strata[siteField];
    const values = valuesOf(r);
    if (site === undefined || site === '' || values === null) continue;
    used.push({ row: r, site, key: JSON.stringify(values), values });
  }
  const keys = [...new Set(used.map((u) => u.key))].sort(byCodePoint);
  const valuesOfKey = (k: string) => JSON.parse(k) as string[];
  const stratumLabel = (values: readonly string[]) => values.map((v, i) => fieldIs(cm.strata[i]!, v)).join(', ');
  const labels = keys.map((k) => stratumLabel(valuesOfKey(k)));
  const standardSite = cm.standard === 'site' ? cm.standardSite!.normalize('NFC') : null;
  const counts = keys.map(
    (k) => used.filter((u) => u.key === k && (standardSite === null || u.site === standardSite)).length
  );
  const standardTotal = counts.reduce((a, b) => a + b, 0);
  const weights = standardTotal > 0 ? standardWeights(counts) : keys.map(() => 0);
  const strata: CaseMixStratum[] = keys.map((k, i) => ({
    values: valuesOfKey(k),
    label: labels[i]!,
    standardCount: counts[i]!,
    weight: weights[i]!,
  }));

  const siteNames = new Set(used.map((u) => u.site));
  const withUnits = siteNames.size;
  if (cm.comparison) [cm.comparison.a, cm.comparison.b].forEach((s) => siteNames.add(s.normalize('NFC')));
  if (standardSite !== null) siteNames.add(standardSite);
  const sites = [...siteNames].sort(byCodePoint);
  const reason =
    standardTotal === 0
      ? `Not estimable: the standard case mix (${standardSite === null ? 'all sites' : fieldIs(cm.siteField, standardSite)}) has no ${den}.`
      : withUnits < 2
        ? 'One site: standardisation compares sites, so only the crude value is given.'
        : null;

  const independenceNote = c.several
    ? `Assumes the ${plural(c.unit)} are independent; some patients have more than one ${c.unit}.`
    : null;
  const cell = (rs: readonly In[]): CaseMixCell => {
    let x = 0;
    for (const u of rs) x += hit(u.row);
    const n = rs.length;
    const w = wilson(x, n, c.alpha);
    return {
      numerator: x,
      denominator: n,
      estimate: n === 0 ? null : x / n,
      wilson: { method: 'wilson', low: finite(w.low), high: finite(w.high), note: independenceNote },
    };
  };
  const countsOf = (rs: readonly In[]): StratumCount[] =>
    keys.map((k) => {
      const inK = rs.filter((u) => u.key === k);
      let x = 0;
      for (const u of inK) x += hit(u.row);
      return { x, n: inK.length };
    });
  const emptyLabels = (idx: readonly number[]) => idx.map((k) => labels[k]!);
  const emptyReason = (empty: readonly number[]) =>
    empty.length === 1
      ? `Not estimable: no ${den} in ${labels[empty[0]!]}, which has weight ${pct1(weights[empty[0]!]!)} in the standard.`
      : `Not estimable: no ${den} in ${emptyLabels(empty).join(' or ')}, which have weight above 0 in the standard.`;

  /** Components of a unit: [x, n] in its (site, stratum) slot. */
  const slotsOf = (siteList: readonly string[]) => {
    const slot = new Map<string, number>();
    siteList.forEach((s, i) => keys.forEach((k, j) => slot.set(JSON.stringify([s, ...valuesOfKey(k)]), i * keys.length + j)));
    return slot;
  };
  const cellKey = (u: In) => JSON.stringify([u.site, ...u.values]);
  /** Σ w_k x_k / n_k of one site's slots; NaN when a weighted slot is empty. */
  const standardOf = (sums: readonly number[], i: number) => {
    let v = 0;
    for (let k = 0; k < keys.length; k++) {
      const w = weights[k]!;
      if (w === 0) continue;
      const n = sums[2 * (i * keys.length + k) + 1]!;
      if (n === 0) return NaN;
      v += w * (sums[2 * (i * keys.length + k)]! / n);
    }
    return v;
  };
  const strataMode = (rs: readonly In[]): 'site-and-stratum' | 'site' | 'none' => {
    const cellsOf = new Map<string, Set<string>>();
    const sitesOf = new Map<string, Set<string>>();
    for (const u of rs) {
      const k = c.clusterOf(u.row);
      (cellsOf.get(k) ?? cellsOf.set(k, new Set()).get(k)!).add(cellKey(u));
      (sitesOf.get(k) ?? sitesOf.set(k, new Set()).get(k)!).add(u.site);
    }
    if ([...cellsOf.values()].every((s) => s.size === 1)) return 'site-and-stratum';
    if ([...sitesOf.values()].every((s) => s.size === 1)) return 'site';
    return 'none';
  };
  const bootstrapOf = (rs: readonly In[], siteList: readonly string[], mode: 'site-and-stratum' | 'site' | 'none') => {
    const slot = slotsOf(siteList);
    const width = 2 * siteList.length * keys.length;
    const boot = clusterBootstrap(
      rs,
      (u) => {
        const v = new Array<number>(width).fill(0);
        const j = slot.get(cellKey(u))!;
        v[2 * j] = hit(u.row);
        v[2 * j + 1] = 1;
        return v;
      },
      (sums) => (siteList.length === 1 ? standardOf(sums, 0) : standardOf(sums, 0) - standardOf(sums, 1)),
      {
        clusterOf: (u) => c.clusterOf(u.row),
        ...(mode === 'site-and-stratum' ? { stratumOf: cellKey } : mode === 'site' ? { stratumOf: (u: In) => u.site } : {}),
        B: c.B,
        seed: c.seed,
        alpha: c.alpha,
      }
    );
    return bootInterval(boot, c.plan.bootstrap.cluster);
  };

  const bySite = new Map(sites.map((s) => [s, used.filter((u) => u.site === s)]));
  const siteResults: CaseMixSite[] = sites.map((s) => {
    const rs = bySite.get(s)!;
    const cells = keys.map((k) => cell(rs.filter((u) => u.key === k)));
    let standardised: CaseMixSite['standardised'] = null;
    if (reason === null) {
      const st = standardisedProportion(countsOf(rs), weights, c.alpha);
      const ok = st.emptyStrata.length === 0;
      const mode = strataMode(rs) === 'site-and-stratum' ? 'site-and-stratum' : 'site';
      standardised = {
        estimate: ok ? st.estimate : null,
        wald: { method: 'wald-delta', se: ok ? st.se : null, low: ok ? st.low : null, high: ok ? st.high : null },
        bootstrap: ok ? bootstrapOf(rs, [s], mode) : null,
        bootstrapStrata: mode,
        emptyStrata: emptyLabels(st.emptyStrata),
        reason: ok ? null : emptyReason(st.emptyStrata),
      };
    }
    return {
      site: s,
      units: rs.length,
      clusters: new Set(rs.map((u) => c.clusterOf(u.row))).size,
      crude: cell(rs),
      cells,
      standardised,
    };
  });

  let difference: CaseMixDifference | null = null;
  let mantelHaenszel: CaseMixMantelHaenszel | null = null;
  if (cm.comparison) {
    const a = cm.comparison.a.normalize('NFC');
    const b = cm.comparison.b.normalize('NFC');
    const ra = bySite.get(a)!;
    const rb = bySite.get(b)!;
    const both = [...ra, ...rb];
    const mode = strataMode(both);
    const none = { method: 'wald-delta' as const, se: null, low: null, high: null };
    if (reason !== null) {
      difference = { a: cm.comparison.a, b: cm.comparison.b, estimate: null, wald: none, bootstrap: null, bootstrapStrata: mode, reason };
    } else {
      const d = standardisedDifference(countsOf(ra), countsOf(rb), weights, c.alpha);
      const ok = d.emptyStrataA.length === 0 && d.emptyStrataB.length === 0;
      const why = [
        ...(d.emptyStrataA.length ? [`${fieldIs(cm.siteField, a)} has no ${den} in ${emptyLabels(d.emptyStrataA).join(' or ')}`] : []),
        ...(d.emptyStrataB.length ? [`${fieldIs(cm.siteField, b)} has no ${den} in ${emptyLabels(d.emptyStrataB).join(' or ')}`] : []),
      ];
      difference = {
        a: cm.comparison.a,
        b: cm.comparison.b,
        estimate: ok ? d.estimate : null,
        wald: ok ? { method: 'wald-delta', se: d.se, low: d.low, high: d.high } : none,
        bootstrap: ok ? bootstrapOf(both, [a, b], mode) : null,
        bootstrapStrata: mode,
        reason: ok ? null : `Not estimable: ${why.join('; ')}.`,
      };
    }
    if (cm.crossCheck === 'mantel-haenszel') {
      const ca = countsOf(ra);
      const cb = countsOf(rb);
      const m = mhRiskDifference(
        keys.map((_, k) => ({ a: ca[k]!.x, n1: ca[k]!.n, c: cb[k]!.x, n0: cb[k]!.n })),
        c.alpha
      );
      const ok = m.used.length > 0;
      mantelHaenszel = {
        method: 'mantel-haenszel-sato',
        estimate: ok ? m.estimate : null,
        variance: ok ? m.variance : null,
        low: ok ? finite(m.low) : null,
        high: ok ? finite(m.high) : null,
        strataUsed: emptyLabels(m.used),
        oneSidedStrata: emptyLabels(m.oneSided),
        reason: ok ? null : `Not estimable: no stratum has ${den} from both sites.`,
      };
    }
  }

  return {
    failureRule: rule,
    role,
    label: ruleLabel(c, rule, role),
    units: rows.length,
    leftOut: rows.length - used.length,
    strata,
    standardTotal,
    sites: siteResults,
    reason,
    difference,
    mantelHaenszel,
  };
}

function caseMixResults(
  c: Ctx,
  rows: readonly Row[],
  cm: CaseMixPlan,
  t: ThresholdRule | undefined,
  runs: readonly { failureRule: FailureRule; role: AnalysisRole }[]
): CaseMixResults {
  // validatePlan refuses a case mix on a product without a threshold; a hand-built plan is refused here.
  if (!t) throw new ResultsInputError('The case-mix standardisation needs a threshold for its product.');
  return {
    productId: cm.productId,
    siteField: cm.siteField,
    strata: [...cm.strata],
    standard: cm.standard,
    standardSite: cm.standardSite,
    metric: cm.metric,
    interval: cm.interval,
    unit: c.unit,
    denominatorLabel: `reference-${cm.metric === 'sensitivity' ? 'positive' : 'negative'} ${plural(c.unit)}`,
    comparison: cm.comparison ? { a: cm.comparison.a, b: cm.comparison.b } : null,
    crossCheck: cm.crossCheck,
    analyses: runs.map((x) => caseMixAnalysis(c, rows, cm, t, x.failureRule, x.role)),
  };
}

const FINDING_METRICS: ReadonlySet<EndpointMetric> = new Set([
  'finding-sensitivity',
  'false-findings-per-unit',
]);

/**
 * Compute every result of one locked version. `analysis` must come from the
 * gate (`lockedAnalysis` or `openResults` in `plan/study.ts`); anything else
 * is refused with {@link NotLockedError}. A build other than the one the plan
 * was locked with is refused with {@link BuildChangedError} unless
 * `acceptBuildChange` (after `openResults` recorded it). This function records
 * nothing: call `openResults` first, so `results.opened` is in the audit chain.
 */
export function computeResults(
  analysis: LockedAnalysis,
  units: readonly EvalUnit[],
  opts: ComputeOptions = {}
): StudyResults {
  const results = engineResults(analysis, units, opts);
  // Slide QC (#288 E7): the QC product's flags against the QC reference, and
  // the main endpoint again, by this same engine, without the flagged slides.
  // `in`, not a read: a plan without it has no `slideQc` key, and the strict
  // plan view throws on a read of a key it lacks.
  if (!('slideQc' in analysis.plan)) return results;
  return {
    ...results,
    slideQc: slideQcResults(analysis.plan, units, results, (slides) => engineResults(analysis, slides, opts, { bootPrimary: results.units.severalUnitsPerCluster && analysis.plan.bootstrap.cluster === 'patient' })),
  };
}

/** Every result of one locked version but the slide-QC block: the engine proper. */
function engineResults(
  analysis: LockedAnalysis,
  units: readonly EvalUnit[],
  opts: ComputeOptions,
  /** A slide-QC view: the whole study's choice of primary interval, kept on fewer slides. */
  inherit: { bootPrimary: boolean } | null = null
): StudyResults {
  if (!isLockedAnalysis(analysis)) throw new NotLockedError();
  const b = analysis.build;
  if (!b.buildMatches && !opts.acceptBuildChange)
    throw new BuildChangedError(
      { app: b.lockedApp, stats: b.lockedStats },
      { app: b.app, stats: b.stats }
    );
  const plan = analysis.plan;
  // A scored endpoint (#288 E2, E3), continuous or ordinal, is computed in
  // scored.ts. `in`, not a read: a yes/no plan has no `scoring` key, and the
  // strict plan view throws on a read of a key it lacks.
  if ('scoring' in plan) {
    let parts: ReturnType<typeof scoredResults>;
    try {
      parts = scoredResults(plan, units);
    } catch (e) {
      if (e instanceof ScoredInputError) throw new ResultsInputError(e.message);
      throw e;
    }
    return {
      ...header(analysis),
      unitLevel: 'slide',
      aggregation: null,
      delongMinPerClass: plan.delongMinPerClass,
      alpha: plan.alpha,
      bootstrap: { resamples: plan.bootstrap.resamples, seed: plan.bootstrap.seed, cluster: plan.bootstrap.cluster, prng: 'mulberry32' },
      units: parts.units,
      intervalNote: parts.intervalNote,
      products: [],
      endpoints: parts.endpoints,
      vendorPairs: [],
      detection: null,
      scored: parts.scored,
    };
  }
  const agg = plan.aggregation;
  const { counted, unit } = countedUnits(plan, units, opts);
  const endpoints = [
    { e: plan.endpoints.primary, primary: true },
    ...plan.endpoints.secondary.map((e) => ({ e, primary: false })),
  ];
  const thresholds = new Map<string, ThresholdRule>();
  for (const t of plan.thresholds) thresholds.set(t.productId, t);
  const aucProducts = new Set(
    endpoints.filter((x) => x.e.metric === 'auc').map((x) => x.e.productId)
  );
  const pairs = [...plan.vendorPairs];
  const sg = plan.subgroup;
  const needed = new Set<string>([
    ...thresholds.keys(),
    ...aucProducts,
    ...pairs.flatMap((p) => [p.a, p.b]),
    ...(sg ? [sg.productId] : []),
    ...(plan.caseMix ? [plan.caseMix.productId] : []),
  ]);

  const { rows, noReference } = prepare(plan, unit, counted, needed);
  const perCluster = new Map<string, number>();
  for (const r of rows) perCluster.set(r.cluster, (perCluster.get(r.cluster) ?? 0) + 1);
  const several = [...perCluster.values()].some((n) => n > 1);
  const resampled = plan.bootstrap.cluster;
  const c: Ctx = {
    plan,
    unit,
    delongMin: plan.delongMinPerClass,
    clusterOf: resampled === 'patient' ? (r) => r.cluster : (r) => r.id,
    several,
    bootPrimary: inherit ? inherit.bootPrimary : several && resampled === 'patient',
    B: plan.bootstrap.resamples,
    seed: plan.bootstrap.seed,
    alpha: plan.alpha,
    // `in`, not a read: a plan that declares no prevalence has no key, and the strict view throws on it.
    prevalences: 'prevalences' in plan ? plan.prevalences! : null,
  };
  const runs = analysesOf(plan);

  const products: ProductResults[] = plan.products.map((p) => {
    const t = thresholds.get(p.id);
    const failed = (pos: boolean) =>
      rows.filter((r) => r.positive === pos && r.scores[p.id] === null).length;
    return {
      productId: p.id,
      name: p.name,
      version: p.version,
      threshold: t ? { value: t.threshold, positiveWhen: t.positiveWhen } : null,
      failures: { positive: failed(true), negative: failed(false) },
      analyses: runs.map((x) =>
        productAnalysis(c, rows, p, t, aucProducts.has(p.id), x.failureRule, x.role)
      ),
    };
  });

  const endpointResults: EndpointResult[] = endpoints.map(({ e, primary }) => {
    const pr = products.find((p) => p.productId === e.productId)!;
    return {
      id: e.id,
      metric: e.metric,
      productId: e.productId,
      primary,
      analyses: pr.analyses.map((a) => {
        let measure: ProportionMeasure | AucMeasure | NotComputedMeasure | null;
        if (FINDING_METRICS.has(e.metric)) measure = null;
        else if (e.metric === 'auc') measure = a.auc;
        else
          measure = {
            sensitivity: a.sensitivity,
            specificity: a.specificity,
            'false-alarm-rate': a.falseAlarmRate,
            'false-alarms-per-100': a.falseAlarmsPer100,
          }[e.metric as ProportionMetric];
        return {
          failureRule: a.failureRule,
          role: a.role,
          label: a.label,
          measure: measure ?? {
            kind: 'not-computed' as const,
            metric: e.metric,
            reason: FINDING_METRICS.has(e.metric)
              ? 'Not computed: finding-level endpoints need box matching, which this results engine does not do.'
              : 'Not computed: the plan gives this product no threshold.',
          },
        };
      }),
    };
  });

  const vendorPairs: PairResults[] = pairs.map((pair) => {
    const tests = [...pair.tests];
    const ta = thresholds.get(pair.a);
    const tb = thresholds.get(pair.b);
    return {
      a: pair.a,
      b: pair.b,
      tests,
      analyses: runs.map(({ failureRule, role }) => {
        const rs = rowsFor(rows, [pair.a, pair.b], failureRule);
        return {
          failureRule,
          role,
          label: ruleLabel(c, failureRule, role),
          units: rs.length,
          mcnemar:
            tests.includes('mcnemar-exact') && ta && tb ? mcnemarSides(c, rs, pair, ta, tb) : null,
          auc: tests.includes('delong-paired') ? pairedAuc(c, rs, pair) : null,
        };
      }),
    };
  });

  const subgroup = sg ? subgroupResults(c, rows, sg, thresholds.get(sg.productId), runs) : null;
  const cm = plan.caseMix;
  const caseMix = cm ? caseMixResults(c, rows, cm, thresholds.get(cm.productId), runs) : null;

  let detection: DetectionResults | null;
  try {
    detection = detectionResults(plan, units);
  } catch (e) {
    if (e instanceof DetectionInputError) throw new ResultsInputError(e.message);
    throw e;
  }

  const positive = rows.filter((r) => r.positive).length;
  const u = plural(unit);
  const intervalNote =
    resampled === 'unit'
      ? `The plan resamples single ${u}, not patients, so the Wilson and DeLong intervals are primary.`
      : inherit && inherit.bootPrimary && !several
        ? `In the whole study some patients have more than one ${unit}, so the patient-level bootstrap interval is primary here too; Wilson and DeLong beside it.`
        : inherit && !inherit.bootPrimary && several
          ? `In the whole study each patient has one ${unit}, so the Wilson and DeLong intervals are primary here too; the patient bootstrap beside them.`
          : several
            ? `Some patients have more than one ${unit}, so the patient-level bootstrap interval is primary; Wilson and DeLong assume independent ${u}.`
            : `One ${unit} per patient, so the Wilson and DeLong intervals are primary.`;
  return {
    ...header(analysis),
    unitLevel: unit,
    aggregation: agg ? { to: agg.to, rule: agg.rule, slides: units.length } : null,
    delongMinPerClass: plan.delongMinPerClass,
    alpha: plan.alpha,
    bootstrap: {
      resamples: plan.bootstrap.resamples,
      seed: plan.bootstrap.seed,
      cluster: resampled,
      prng: 'mulberry32',
    },
    units: {
      total: counted.length,
      noReference,
      withReference: rows.length,
      positive,
      negative: rows.length - positive,
      clusters: perCluster.size,
      severalUnitsPerCluster: several,
    },
    intervalNote,
    products,
    endpoints: endpointResults,
    vendorPairs,
    detection,
    ...(subgroup ? { subgroup } : {}),
    ...(caseMix ? { caseMix } : {}),
  };
}

/** The units the plan counts: the study's units, or the cases or patients its aggregation rule makes of slides. */
function countedUnits(
  plan: AnalysisPlan,
  units: readonly EvalUnit[],
  opts: ComputeOptions
): { counted: readonly UnitIn[]; unit: ResultUnit } {
  const agg = plan.aggregation;
  if (agg === null) return { counted: units, unit: plan.unitLevel };
  if (plan.unitLevel !== 'slide')
    throw new ResultsInputError('Only slides can be combined into cases or patients.');
  if (!opts.slides)
    throw new ResultsInputError(
      'This plan combines slides into cases or patients: the slide list is needed to group them.'
    );
  const ids = new Set<string>();
  for (const u of units) {
    if (u.level !== 'slide')
      throw new ResultsInputError(`The plan counts slides, but a unit is ${article(u.level)}.`);
    if (ids.has(u.unitId))
      throw new ResultsInputError('A slide id appears twice. Each slide must be one unit.');
    ids.add(u.unitId);
  }
  try {
    return { counted: aggregateSlides(units, opts.slides, { to: agg.to, rule: agg.rule }), unit: agg.to };
  } catch (e) {
    throw new ResultsInputError((e as Error).message);
  }
}

/** One counted unit's call by one product at the plan's operating point, under the plan's primary failure rule. */
export interface UnitCall {
  unitId: string;
  clusterId: string;
  /** The reference: only units with a usable reference are listed. */
  positive: boolean;
  /** The product's score; null when it gave no output (a failure). */
  score: number | null;
  /** The call the locked analysis counts: a failure under intention-to-diagnose is the wrong call. */
  call: boolean;
  /** The slide units of a case or patient made from slides; null for a unit that is not combined. */
  slideIds: string[] | null;
  /** A scored plan's score in words ("29.5%", "1+"); absent for a yes/no plan (#288). */
  scoreText?: string;
}

export interface ProductCalls {
  productId: string;
  threshold: { value: number; positiveWhen: ThresholdRule['positiveWhen'] };
  /** A scored plan's primary cut-off in words ("30% (30% or more)"), in place of a threshold (#288). */
  cutoffText?: string;
  /** In the engine's order (by NFC unit id). Under exclusion, units without an output are left out, as in the table. */
  calls: UnitCall[];
}

/**
 * The per-unit calls behind each product's primary 2×2 table
 * ({@link ProductAnalysis.table}): the same units, aggregation, threshold and
 * failure rule as {@link computeResults}, so counting the wrong calls gives
 * the table's false negatives and false positives exactly. For the review
 * queue (`study/review-queue.ts`). Products the plan gives no threshold are
 * left out. Takes the plan only from the gate, as the engine does.
 */
export function unitCalls(
  analysis: LockedAnalysis,
  units: readonly EvalUnit[],
  opts: Pick<ComputeOptions, 'slides'> = {}
): { unit: ResultUnit; noReference: number; products: ProductCalls[] } {
  if (!isLockedAnalysis(analysis)) throw new NotLockedError();
  const plan = analysis.plan;
  // A scored plan (#288): the calls at its primary cut-off, from the scored engine's own rows. `in`, not a read.
  if ('scoring' in plan) {
    let sc: ReturnType<typeof scoredUnitCalls>;
    try {
      sc = scoredUnitCalls(plan, units);
    } catch (e) {
      if (e instanceof ScoredInputError) throw new ResultsInputError(e.message);
      throw e;
    }
    return {
      unit: 'slide',
      noReference: sc.noReference,
      products: sc.products.map((p) => ({
        productId: p.productId,
        threshold: { value: p.cutoff.value, positiveWhen: p.cutoff.equalGoes === 'upper' ? 'score>=threshold' : 'score>threshold' },
        cutoffText: p.cutoffText,
        calls: p.calls.map((c) => ({ unitId: c.unitId, clusterId: c.clusterId, positive: c.positive, score: c.score, call: c.call, slideIds: null, ...(c.scoreText !== null ? { scoreText: c.scoreText } : {}) })),
      })),
    };
  }
  const { counted, unit } = countedUnits(plan, units, opts);
  const thresholds = new Map<string, ThresholdRule>();
  for (const t of plan.thresholds) thresholds.set(t.productId, t);
  const { rows, noReference } = prepare(plan, unit, counted, new Set(thresholds.keys()));
  const members = new Map<string, string[]>();
  for (const u of counted) {
    const s = (u as { slideIds?: unknown }).slideIds;
    if (Array.isArray(s)) members.set(u.unitId.normalize('NFC'), [...(s as string[])]);
  }
  const rule = plan.failureHandling.primary;
  const products: ProductCalls[] = [];
  for (const p of plan.products) {
    const t = thresholds.get(p.id);
    if (!t) continue;
    products.push({
      productId: p.id,
      threshold: { value: t.threshold, positiveWhen: t.positiveWhen },
      calls: rowsFor(rows, [p.id], rule).map((r) => ({
        unitId: r.id,
        clusterId: r.cluster,
        positive: r.positive,
        score: r.scores[p.id] ?? null,
        call: callOf(r, p.id, t),
        slideIds: members.get(r.id) ?? null,
      })),
    });
  }
  return { unit, noReference, products };
}

export interface ComputeOptions {
  /** Compute under another build than the lock's (after `openResults` recorded it). */
  acceptBuildChange?: boolean;
  /** The slides behind slide units (from `joinSlideStudy`); needed when the plan aggregates. Only their keys are read. */
  slides?: readonly Pick<SlideRecord, 'slideKey' | 'partKey'>[];
}

/**
 * The gate and the engine in one call: throws {@link NotLockedError} when the
 * study has no locked version. `version` defaults to the primary one. Records
 * nothing (see {@link computeResults}).
 */
export function computeStudyResults(
  study: Study,
  units: readonly EvalUnit[],
  ctx: { appVersion: string; statsVersion: string; version?: number } & ComputeOptions
): StudyResults {
  return computeResults(lockedAnalysis(study, ctx), units, ctx);
}

/** SHA-256 of the canonical JSON of a result: equal digests mean equal numbers, to the last digit. */
export function resultsDigest(results: StudyResults): Promise<string> {
  return sha256Text(canonicalV2(results));
}
