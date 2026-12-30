/**
 * The analysis plan of a locked-plan study, `tamias.plan.v1` (#258, decision 1).
 *
 * Every parameter a result depends on is a field here, and the whole plan is
 * hashed with {@link canonicalV2}, so a parameter cannot change without the
 * hash changing. A field that does not apply is `null`, never missing, and a
 * key the schema does not know is refused. The exceptions are `scoring`
 * (#288 E1): a scored endpoint's scale and immunostain fields, left out of a
 * yes/no plan altogether so that every yes/no plan hashes as it did before;
 * `prevalences` (#288 E10), left out of a plan that declares none, so
 * those plans hash as before too; and `slideQc` (#288 E7), left out of a
 * plan that evaluates no slide-QC product, for the same reason. The
 * results engine only ever sees a locked plan through `gate.ts`, which throws
 * when a results function reads a field that is not in the plan.
 *
 * One schema table ({@link PLAN_SCHEMA_TABLE}) drives validation, the list of
 * fields and the amendment rules, so they cannot drift apart.
 *
 * Pure module: no DOM, no storage, no network.
 */
import type { EvalUnitLevel } from '../study/eval-unit';
import type { ToleranceUnit } from '../geometry/types';
import { GUIDELINE_IDS, validateScoring, type ScoringPlan } from './scoring';
import { validateCellClasses, type CellClassPlan } from './cell-classes';

export const PLAN_SCHEMA = 'tamias.plan.v1' as const;

/**
 * What changing a field means once the plan is locked (decision 1).
 * - `new-study`: the change needs a new study, linked to this one.
 * - `amendment`: a new locked version with a written reason.
 * - `administrative`: an amendment that changes no analysis parameter (text only).
 * - `fixed`: set by TAMIAS at lock (the schema id).
 */
export type ChangeClass = 'new-study' | 'amendment' | 'administrative' | 'fixed';

export interface ProductRef {
  /** Short id used by the other plan fields, for example `A`. */
  id: string;
  /** Product name as the vendor gives it. */
  name: string;
  /** Product version under test. */
  version: string;
}

export type EndpointMetric =
  /** True positives over reference-positive units. */
  | 'sensitivity'
  /** True negatives over reference-negative units. */
  | 'specificity'
  /** False alarms per reference-negative unit (1 − specificity, counted). */
  | 'false-alarm-rate'
  /** False alarms per 100 units, all units. */
  | 'false-alarms-per-100'
  /** Area under the ROC curve of the unit-level score. */
  | 'auc'
  /** Matched reference findings over all reference findings. */
  | 'finding-sensitivity'
  /** Unmatched product findings per unit. */
  | 'false-findings-per-unit';

export interface Endpoint {
  /** Unique within the plan, for example `primary`. */
  id: string;
  metric: EndpointMetric;
  /** The product the endpoint is measured on. */
  productId: string;
  /**
   * The pre-specified target, or null for none (medical review §2.6). For
   * sensitivity, specificity and the AUC the target is a floor: met when the
   * whole interval is at or above it. For false alarms it is a ceiling: met
   * when the whole interval is at or below it. A proportion from 0 to 1;
   * false alarms per 100 units from 0 to 100. The results page words the
   * verdict from it; with no target it gives none.
   */
  target: number | null;
}

export interface ThresholdRule {
  productId: string;
  /** The operating point on the product's unit-level score. */
  threshold: number;
  /** When a unit counts as positive. */
  positiveWhen: 'score>=threshold' | 'score>threshold';
}

export interface FailureHandling {
  /**
   * The primary rule for a unit with no product output (a technical failure).
   * `intention-to-diagnose` (default): the failure counts against the product,
   * as a miss on a reference-positive unit and a false alarm on a
   * reference-negative one. `exclude`: the unit is left out.
   */
  primary: 'intention-to-diagnose' | 'exclude';
  /** Also report the other rule, labelled as a sensitivity analysis. */
  sensitivityAnalysis: 'exclude' | 'none';
  /** Units with no usable reference are always left out and counted. */
  missingReference: 'exclude';
}

export interface SubgroupPlan {
  /** The stratum field the subgroup is read from, for example `sex`. */
  field: string;
  groupA: string;
  groupB: string;
  metric: 'sensitivity' | 'specificity';
  productId: string;
  /** Non-inferiority margin δ, as a proportion (0.05 = 5 points). */
  margin: number;
  /**
   * The fixed verdict rule. `newcombe-lower-above-minus-margin`: group B is not
   * worse than group A when the lower bound of the (B − A) interval is above −δ.
   */
  verdictRule: 'newcombe-lower-above-minus-margin';
  /** How the (B − A) interval is computed. */
  interval: 'newcombe-independent' | 'cluster-bootstrap';
  /** Fewest units per group (in the metric's denominator) before a verdict is given. */
  minN: number;
}

/**
 * Site case-mix standardisation (#258 slice S5; evaluation review §2.4,
 * strict review T10, medical review §4 and P6). Declared before the lock:
 * changing any part of it afterwards is an amendment.
 */
export interface CaseMixPlan {
  /** The case-list column whose values are the sites, for example `site`. */
  siteField: string;
  /** The case-mix column standardised over (for example `lesion_size`), or a cross of two. */
  strata: string[];
  /**
   * The standard case mix: `pooled` (all sites together, in the measure's
   * denominator) or `site`, the case mix of the one site named in `standardSite`.
   */
  standard: 'pooled' | 'site';
  /** The site whose case mix is the standard when `standard` is `site`; null otherwise. */
  standardSite: string | null;
  metric: 'sensitivity' | 'specificity';
  productId: string;
  method: 'direct-standardisation';
  /**
   * The primary interval: a patient-cluster bootstrap that resamples patients
   * within site × stratum, the standard weights held fixed. The Wald
   * (delta-method) interval is shown beside it as secondary.
   */
  interval: 'cluster-bootstrap';
  /** Two sites whose standardised values are compared (a − b), or null for none. */
  comparison: { a: string; b: string } | null;
  /** The Mantel-Haenszel risk difference with the Sato variance, as a cross-check of the comparison. */
  crossCheck: 'mantel-haenszel' | 'none';
}

export interface VendorPair {
  a: string;
  b: string;
  tests: ('mcnemar-exact' | 'delong-paired')[];
}

export interface MatchingPlan {
  criterion: 'iou' | 'centre-in-box' | 'centre-distance' | 'point-in-dilated-polygon';
  /** IoU threshold (unit `ratio`) or distance (unit mm, um or px). */
  threshold: number;
  unit: 'ratio' | ToleranceUnit;
  assignment: 'greedy-score' | 'max-cardinality';
  tieBreak: 'score-desc-then-iou-desc-then-id';
  duplicates: 'false-alarm' | 'ignore';
  /** Slide resolution used for µm tolerances; required when unit is `um`, else null. */
  mpp: { x: number; y: number; source: 'file' | 'sidecar' | 'manual' } | null;
  /**
   * Reference labels that mark an area to ignore ("ignore", "uncertain"): a
   * product finding that meets the rule with one counts as neither a true
   * nor a false positive, and the area is never a miss (sprint-patho-eval §4.2).
   */
  ignoreLabels: string[];
  /**
   * `whole-image`: every finding is scored. `annotated-rois`: only findings
   * whose centre lies in one of the image's annotated regions (partial
   * annotation); the regions are part of the study's data.
   */
  region: 'whole-image' | 'annotated-rois';
  /**
   * When product findings make a unit (exam or slide) positive: at least
   * `minFindings` findings at the operating point, on at least `minImages`
   * different images (2 for "seen on CC and MLO"). Null when the unit result
   * does not come from the findings.
   */
  unitFromFindings: { minFindings: number; minImages: number } | null;
}

/**
 * Finding-level detection metrics on pathology slides (#258 slice H1;
 * sprint-patho-eval §4.3 to §4.5, strict review T5): false positives per
 * area of analysed tissue, the FROC curve and count agreement. They use the
 * plan's `matching` rule; null when the plan asks for none.
 */
export interface DetectionPlan {
  /**
   * Where the analysed tissue area of each slide comes from (strict review
   * T5: the denominator is locked). `reference-annotation`: tissue or ROI
   * masks given with the reference. `tissue-model`: a tissue model named by
   * its SHA-256 and threshold; a slide whose mask was made by another model
   * or threshold is refused. `none`: no area, so false positives are given
   * per slide only.
   */
  tissue: { source: 'reference-annotation' | 'tissue-model' | 'none'; modelSha256: string | null; modelThreshold: number | null };
  /** False positives (and counts) are given per this many mm², for example 1, or 2 for mitotic counts. Never an HPF. */
  areaMm2: number;
  /**
   * The FROC curve: sensitivity against false positives per slide or per
   * `areaMm2` mm² of tissue, read at the pre-specified rates (ascending) with
   * the linear (CAMELYON16, `np.interp`) or the step reader. Null for none.
   */
  froc: { fpAxis: 'per-slide' | 'per-area'; rates: number[]; reader: 'linear' | 'step' } | null;
  /**
   * Count agreement per slide (reference objects against product findings
   * at the operating point): Bland-Altman on the counts (`linear`) or on
   * log(count + 0.5) (`log`, a ratio when back-transformed), and Lin's CCC.
   * `per-area` divides each count by the slide's tissue area first. Null for none.
   */
  counts: { scale: 'linear' | 'log'; normalise: 'count' | 'per-area' } | null;
  /**
   * Cell classes of an immunostain (#288 E5): each point is a positive,
   * negative or excluded cell, read from the point files as the plan says,
   * with per-class detection, class agreement and the per-slide index. Left
   * out (never null) when the points have no class, so such a plan hashes
   * as before.
   */
  cellClasses?: CellClassPlan;
}

/**
 * How slide results make one result per case (part) or per patient
 * (pathology). Null in the plan when the analysis stays at slide level.
 */
export interface AggregationPlan {
  /** What the slides are combined into: each part (case) or each patient. */
  to: 'case' | 'patient';
  /**
   * How the slide scores become one score. `max`: the highest slide score.
   * `mean`: the mean slide score. `any-positive`: the group is positive when
   * any of its slides is positive at the product's threshold (its score is
   * the highest slide score, so it gives the same calls as `max`).
   */
  rule: 'max' | 'mean' | 'any-positive';
}

/**
 * How slides are tied to patients (pathology, review T3 and T6). Null for
 * radiology.
 */
export interface SlideIdPlan {
  /**
   * `global`: patient ids are the department's own pseudonyms, the same at
   * every site, so one patient at two sites is one cluster (and is listed).
   * `per-site`: an id is only unique within its site, so `P1` at two sites
   * is two patients.
   */
  patientIdScope: 'global' | 'per-site';
  /**
   * A slide with no patient id: `refuse` keeps the plan from being locked;
   * `own-cluster` counts the slide as its own patient, and the data check
   * says how many slides were.
   */
  slidesWithoutPatient: 'refuse' | 'own-cluster';
}

/**
 * A prevalence declared in the plan (#288 E10), for example "screening" at
 * 0.005 from a cancer registry. PPV and NPV are reported at it, from the
 * study's sensitivity and specificity, as secondary results. It is never
 * estimated from the study.
 */
export interface DeclaredPrevalence {
  /** A short name, for example `screening` or `referral clinic`. */
  label: string;
  /** The prevalence, a proportion strictly between 0 and 1 (0.005 is 0.5%). */
  value: number;
  /** Where the value comes from, in free text: a registry, a paper, the department's own audit. */
  source: string;
}

/**
 * The evaluation of a slide-QC product's flags (#288 E7): which products,
 * which flag classes, on whole slides or on tiles, against the study's QC
 * reference file, and how slides the reference flags are handled for the
 * main endpoint. TAMIAS flags nothing itself: it compares the products' flags
 * with the reference's. Both files are part of the locked data.
 */
export interface SlideQcPlan {
  /** The QC products under test, each with an id of its own (not one of `products`). */
  products: ProductRef[];
  /**
   * The flag classes the products may give, for example `blur`, `fold`,
   * `pen-mark`, `tissue-missing`: lower-case words joined by hyphens. A flag
   * of another class in a file refuses the file.
   */
  flagClasses: string[];
  /**
   * `slide`: one flag set per slide. `tile`: flags per tile, the tiles of a
   * slide resampled together (clustered by slide); a slide then carries a
   * class when any of its tiles does, so slide-level results are given too.
   */
  unit: 'slide' | 'tile';
  /** The tile edge in level-0 pixels (tiles on a grid from the slide's top-left corner); null for whole slides. */
  tileSizePx: number | null;
  /** Who made the QC reference file, in words, for example "two pathologists, consensus". */
  reference: { description: string };
  /**
   * The main endpoint is reported on every slide and again without the slides
   * the QC reference flags, side by side; `primary` names the one the verdict
   * is read from.
   */
  mainEndpoint: { primary: 'all-slides' | 'without-flagged' };
}

/**
 * How slides are shown to readers during the study (pathology, #286): with
 * the slide's embedded colour profile applied or not. Display only: model
 * input and every export are the stored pixels either way. Slides opened from
 * a locked study use this setting, and the viewer's switch is locked to it.
 * Null for radiology.
 */
export interface SlideDisplayPlan {
  colourProfile: 'applied' | 'not-applied';
}

export interface BootstrapPlan {
  /** Number of resamples, B. */
  resamples: number;
  /** Seed of the resampling generator (unsigned 32-bit). */
  seed: number;
  /** What is resampled: whole patients (default) or single units. */
  cluster: 'patient' | 'unit';
}

export interface AnalysisPlan {
  schema: typeof PLAN_SCHEMA;
  title: string;
  /** Free text. Never patient identifiers. */
  notes: string;
  domain: 'radiology' | 'pathology';
  unitLevel: EvalUnitLevel;
  intendedUse: string;
  population: { description: string; sites: string[] };
  /** Id of the product under test, one of `products`. */
  productUnderTest: string;
  products: ProductRef[];
  endpoints: { primary: Endpoint; secondary: Endpoint[] };
  thresholds: ThresholdRule[];
  failureHandling: FailureHandling;
  /** The one pre-specified subgroup comparison, or none. */
  subgroup: SubgroupPlan | null;
  caseMix: CaseMixPlan | null;
  vendorPairs: VendorPair[];
  matching: MatchingPlan | null;
  detection: DetectionPlan | null;
  aggregation: AggregationPlan | null;
  slideIds: SlideIdPlan | null;
  slideDisplay: SlideDisplayPlan | null;
  bootstrap: BootstrapPlan;
  /**
   * Fewest reference-positive and fewest reference-negative units for a
   * DeLong interval or test (strict review T7 suggests 10). Below it the AUCs
   * are given without a DeLong test.
   */
  delongMinPerClass: number;
  /** Two-sided alpha; intervals are (1 − alpha) intervals. */
  alpha: number;
  /** TAMIAS version the plan was locked with. Null in a draft; set at lock. */
  appVersion: string | null;
  /** `STATS_MODULE_VERSION` the plan was locked with. Null in a draft; set at lock. */
  statsVersion: string | null;
  /** SHA-256 of the data fingerprint (`fingerprint.ts`). Null in a draft; set at lock. */
  dataSha256: string | null;
  /**
   * A scored endpoint (#288 E1): the reference and the products' outputs are
   * continuous or ordinal scores, read against this scale, with these
   * cut-offs, in this region. Left out (never null) for a yes/no endpoint,
   * so a yes/no plan hashes as before. With it, the cut-offs are the
   * operating points and the plan has no thresholds.
   */
  scoring?: ScoringPlan;
  /**
   * Prevalences declared before the lock (#288 E10), at which PPV and NPV are
   * reported beside the study's own. Left out (never null or empty) when the
   * plan declares none, so such a plan hashes as before.
   */
  prevalences?: DeclaredPrevalence[];
  /**
   * A slide-QC product's flags, evaluated against the study's QC reference
   * (#288 E7). Left out (never null) when the plan evaluates none, so such a
   * plan hashes as before.
   */
  slideQc?: SlideQcPlan;
}

// ---------------------------------------------------------------------------
// Schema table
// ---------------------------------------------------------------------------

type Spec =
  | { t: 'string'; nonEmpty?: boolean }
  | { t: 'number'; min?: number; max?: number; int?: boolean; above?: number; below?: number }
  | { t: 'enum'; values: readonly string[] }
  | { t: 'sha256' }
  | { t: 'array'; of: Spec; min?: number; max?: number }
  | { t: 'object'; fields: Record<string, Field> }
  | { t: 'nullable'; of: Spec }
  /** One of several object shapes, told apart by the enum field `tag`. */
  | { t: 'union'; tag: string; of: Record<string, Record<string, Field>> };

/** A field: its value spec and what changing it means after the lock. */
interface Field {
  spec: Spec;
  change: ChangeClass;
  /** The key may be left out (only `scoring`, `prevalences`, `scoring.region.outside`, `slideQc` and `detection.cellClasses`; null is refused). */
  optional?: true;
  /** What to do instead of null, for an optional field. */
  absent?: string;
}

/** At most this many declared prevalences, each with a label and a source note of at most these lengths (#288 E10). */
const MAX_PREVALENCES = 5;
const MAX_PREVALENCE_LABEL = 40;
const MAX_PREVALENCE_SOURCE = 300;

/** At most this many slide-QC products and flag classes (#288 E7). */
const MAX_QC_PRODUCTS = 5;
const MAX_QC_CLASSES = 12;
/** A flag class: lower-case words joined by hyphens, as `blur` or `pen-mark`. */
const QC_CLASS = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const str = (nonEmpty = true): Spec => ({ t: 'string', nonEmpty });
const en = (...values: string[]): Spec => ({ t: 'enum', values });
const obj = (fields: Record<string, Field>): Spec => ({ t: 'object', fields });
const f = (spec: Spec, change: ChangeClass): Field => ({ spec, change });
/** Fields inside an object take their parent's class. */
const inner = (spec: Spec): Field => ({ spec, change: 'amendment' });

const endpointSpec = obj({
  id: inner(str()),
  metric: inner(en('sensitivity', 'specificity', 'false-alarm-rate', 'false-alarms-per-100', 'auc', 'finding-sensitivity', 'false-findings-per-unit')),
  productId: inner(str()),
  target: inner({ t: 'nullable', of: { t: 'number', min: 0 } }),
});

const scaleCommon = (cutoff: Spec): Record<string, Field> => ({ cutoffs: inner({ t: 'array', of: cutoff, min: 1 }) });

const scoringSpec = obj({
  marker: inner(en('ki67', 'er', 'pr', 'her2', 'pd-l1', 'gleason', 'lymph-node', 'other')),
  antibody: inner({ t: 'nullable', of: obj({ clone: inner(str()) }) }),
  platform: inner(str()),
  tissue: inner(str()),
  method: inner(en('global', 'hotspot')),
  guideline: inner({ t: 'nullable', of: obj({ id: inner(en(...GUIDELINE_IDS)), year: inner({ t: 'number', int: true, min: 1900, max: 2100 }) }) }),
  scale: inner({
    t: 'union',
    tag: 'kind',
    of: {
      continuous: {
        kind: inner(en('continuous')),
        measure: inner(en('percent-positive-cells', 'h-score', 'tps', 'cps')),
        min: inner({ t: 'number' }),
        max: inner({ t: 'number' }),
        ...scaleCommon(obj({ value: inner({ t: 'number' }), equalGoes: inner(en('upper', 'lower')) })),
        differences: inner(obj({ kind: inner(en('absolute', 'log')), logOffset: inner({ t: 'nullable', of: { t: 'number', min: 0 } }) })),
      },
      ordinal: {
        kind: inner(en('ordinal')),
        levels: inner({ t: 'array', of: str(), min: 2, max: 20 }),
        ...scaleCommon(str()),
        weights: inner(en('linear', 'quadratic')),
      },
    },
  }),
  primaryCutoff: inner({ t: 'number', int: true, min: 0 }),
  region: inner(
    obj({
      source: inner(en('whole-slide', 'annotated-region')),
      label: inner({ t: 'nullable', of: str() }),
      annotationSha256: inner({ t: 'nullable', of: { t: 'sha256' } }),
      // #288 E6: left out when the plan states no rule, so older plans hash as before.
      outside: { spec: obj({ maxItems: inner({ t: 'number', int: true, min: 0 }), handling: inner(en('report', 'exclude-slide')) }), change: 'amendment', optional: true, absent: 'leave it out when the plan states no rule (the default applies)' },
    }),
  ),
  // #288 E4: readers against the product; left out when the plan compares none, so other plans hash as before.
  readers: {
    spec: obj({
      readers: inner({ t: 'array', of: obj({ id: inner(str()), name: inner(str()) }), min: 2, max: 20 }),
      comparison: inner(en('ccc', 'icc-a1', 'weighted-kappa')),
    }),
    change: 'amendment',
    optional: true,
    absent: 'leave it out when the plan compares no readers',
  },
});

/**
 * The plan schema. Top-level fields carry the change class; nested fields
 * belong to their top-level field. `products` is classified per product in
 * `lock.ts`: a changed name or version of a declared product is a new study,
 * adding or removing another product is an amendment.
 */
export const PLAN_SCHEMA_TABLE: Readonly<Record<keyof AnalysisPlan, Field>> = {
  schema: f(en(PLAN_SCHEMA), 'fixed'),
  title: f(str(), 'administrative'),
  notes: f(str(false), 'administrative'),
  domain: f(en('radiology', 'pathology'), 'new-study'),
  unitLevel: f(en('exam', 'slide'), 'new-study'),
  intendedUse: f(str(), 'new-study'),
  population: f(obj({ description: inner(str()), sites: inner({ t: 'array', of: str(), min: 1 }) }), 'new-study'),
  productUnderTest: f(str(), 'new-study'),
  products: f({ t: 'array', of: obj({ id: inner(str()), name: inner(str()), version: inner(str()) }), min: 1 }, 'amendment'),
  endpoints: f(obj({ primary: f(endpointSpec, 'new-study'), secondary: f({ t: 'array', of: endpointSpec }, 'amendment') }), 'amendment'),
  thresholds: f(
    {
      t: 'array',
      of: obj({ productId: inner(str()), threshold: inner({ t: 'number' }), positiveWhen: inner(en('score>=threshold', 'score>threshold')) }),
    },
    'amendment',
  ),
  failureHandling: f(
    obj({
      primary: inner(en('intention-to-diagnose', 'exclude')),
      sensitivityAnalysis: inner(en('exclude', 'none')),
      missingReference: inner(en('exclude')),
    }),
    'amendment',
  ),
  subgroup: f(
    {
      t: 'nullable',
      of: obj({
        field: inner(str()),
        groupA: inner(str()),
        groupB: inner(str()),
        metric: inner(en('sensitivity', 'specificity')),
        productId: inner(str()),
        margin: inner({ t: 'number', min: 0, below: 1 }),
        verdictRule: inner(en('newcombe-lower-above-minus-margin')),
        interval: inner(en('newcombe-independent', 'cluster-bootstrap')),
        minN: inner({ t: 'number', int: true, min: 1 }),
      }),
    },
    'amendment',
  ),
  caseMix: f(
    {
      t: 'nullable',
      of: obj({
        siteField: inner(str()),
        strata: inner({ t: 'array', of: str(), min: 1, max: 2 }),
        standard: inner(en('pooled', 'site')),
        standardSite: inner({ t: 'nullable', of: str() }),
        metric: inner(en('sensitivity', 'specificity')),
        productId: inner(str()),
        method: inner(en('direct-standardisation')),
        interval: inner(en('cluster-bootstrap')),
        comparison: inner({ t: 'nullable', of: obj({ a: inner(str()), b: inner(str()) }) }),
        crossCheck: inner(en('mantel-haenszel', 'none')),
      }),
    },
    'amendment',
  ),
  vendorPairs: f(
    { t: 'array', of: obj({ a: inner(str()), b: inner(str()), tests: inner({ t: 'array', of: en('mcnemar-exact', 'delong-paired'), min: 1 }) }) },
    'amendment',
  ),
  matching: f(
    {
      t: 'nullable',
      of: obj({
        criterion: inner(en('iou', 'centre-in-box', 'centre-distance', 'point-in-dilated-polygon')),
        threshold: inner({ t: 'number', min: 0 }),
        unit: inner(en('ratio', 'mm', 'um', 'px')),
        assignment: inner(en('greedy-score', 'max-cardinality')),
        tieBreak: inner(en('score-desc-then-iou-desc-then-id')),
        duplicates: inner(en('false-alarm', 'ignore')),
        mpp: inner({
          t: 'nullable',
          of: obj({ x: inner({ t: 'number', above: 0 }), y: inner({ t: 'number', above: 0 }), source: inner(en('file', 'sidecar', 'manual')) }),
        }),
        ignoreLabels: inner({ t: 'array', of: str() }),
        region: inner(en('whole-image', 'annotated-rois')),
        unitFromFindings: inner({
          t: 'nullable',
          of: obj({ minFindings: inner({ t: 'number', int: true, min: 1 }), minImages: inner({ t: 'number', int: true, min: 1 }) }),
        }),
      }),
    },
    'amendment',
  ),
  detection: f(
    {
      t: 'nullable',
      of: obj({
        tissue: inner(
          obj({
            source: inner(en('reference-annotation', 'tissue-model', 'none')),
            modelSha256: inner({ t: 'nullable', of: { t: 'sha256' } }),
            modelThreshold: inner({ t: 'nullable', of: { t: 'number' } }),
          }),
        ),
        areaMm2: inner({ t: 'number', above: 0 }),
        froc: inner({
          t: 'nullable',
          of: obj({
            fpAxis: inner(en('per-slide', 'per-area')),
            rates: inner({ t: 'array', of: { t: 'number', above: 0 }, min: 1, max: 20 }),
            reader: inner(en('linear', 'step')),
          }),
        }),
        counts: inner({ t: 'nullable', of: obj({ scale: inner(en('linear', 'log')), normalise: inner(en('count', 'per-area')) }) }),
        // #288 E5: left out when the points have no class, so older plans hash as before.
        cellClasses: {
          spec: obj({
            property: inner(str()),
            values: inner(
              obj({
                positive: inner({ t: 'array', of: str(), max: 20 }),
                negative: inner({ t: 'array', of: str(), max: 20 }),
                excluded: inner({ t: 'array', of: str(), max: 20 }),
              }),
            ),
            matching: inner(en('class-blind', 'same-class')),
            index: inner(en('positive-of-positive-and-negative')),
            primary: inner(en('index-agreement', 'class-agreement', 'detection-by-class')),
          }),
          change: 'amendment',
          optional: true,
          absent: 'leave it out when the points have no class',
        },
      }),
    },
    'amendment',
  ),
  aggregation: f({ t: 'nullable', of: obj({ to: inner(en('case', 'patient')), rule: inner(en('max', 'mean', 'any-positive')) }) }, 'amendment'),
  slideIds: f(
    { t: 'nullable', of: obj({ patientIdScope: inner(en('global', 'per-site')), slidesWithoutPatient: inner(en('refuse', 'own-cluster')) }) },
    'amendment',
  ),
  slideDisplay: f({ t: 'nullable', of: obj({ colourProfile: inner(en('applied', 'not-applied')) }) }, 'amendment'),
  bootstrap: f(
    obj({
      resamples: inner({ t: 'number', int: true, min: 1, max: 1_000_000 }),
      seed: inner({ t: 'number', int: true, min: 0, max: 0xffffffff }),
      cluster: inner(en('patient', 'unit')),
    }),
    'amendment',
  ),
  delongMinPerClass: f({ t: 'number', int: true, min: 2, max: 100_000 }, 'amendment'),
  alpha: f({ t: 'number', above: 0, max: 0.5 }, 'amendment'),
  appVersion: f({ t: 'nullable', of: str() }, 'amendment'),
  statsVersion: f({ t: 'nullable', of: str() }, 'amendment'),
  dataSha256: f({ t: 'nullable', of: { t: 'sha256' } }, 'new-study'),
  scoring: { spec: scoringSpec, change: 'amendment', optional: true, absent: 'leave it out for a yes/no endpoint' },
  prevalences: {
    spec: {
      t: 'array',
      of: obj({ label: inner(str()), value: inner({ t: 'number', above: 0, below: 1 }), source: inner(str()) }),
      min: 1,
      max: MAX_PREVALENCES,
    },
    change: 'amendment',
    optional: true,
    absent: 'leave it out when the plan declares no prevalence',
  },
  slideQc: {
    spec: obj({
      products: inner({ t: 'array', of: obj({ id: inner(str()), name: inner(str()), version: inner(str()) }), min: 1, max: MAX_QC_PRODUCTS }),
      flagClasses: inner({ t: 'array', of: str(), min: 1, max: MAX_QC_CLASSES }),
      unit: inner(en('slide', 'tile')),
      tileSizePx: inner({ t: 'nullable', of: { t: 'number', int: true, min: 16, max: 8192 } }),
      reference: inner(obj({ description: inner(str()) })),
      mainEndpoint: inner(obj({ primary: inner(en('all-slides', 'without-flagged')) })),
    }),
    change: 'amendment',
    optional: true,
    absent: 'leave it out when the plan evaluates no slide-QC product',
  },
};

/** Top-level plan fields that may be left out: absent in a yes/no plan. */
export const OPTIONAL_PLAN_FIELDS: readonly (keyof AnalysisPlan)[] = (Object.keys(PLAN_SCHEMA_TABLE) as (keyof AnalysisPlan)[]).filter((k) => PLAN_SCHEMA_TABLE[k].optional);

/** The change class of a nested path, for fields whose parts differ (only `endpoints`). */
export function changeClassOfPath(path: readonly string[]): ChangeClass {
  const top = PLAN_SCHEMA_TABLE[path[0] as keyof AnalysisPlan];
  if (!top) return 'new-study';
  if (top.spec.t === 'object' && path.length > 1) {
    const sub = top.spec.fields[path[1]!];
    if (sub && sub.change !== 'amendment') return sub.change;
  }
  return top.change;
}

/**
 * Every field path the schema allows, with `[]` for array elements, for
 * example `subgroup.margin`, `thresholds[].threshold`. A results function may
 * read only these.
 */
export function planFieldPaths(): string[] {
  const out: string[] = [];
  const walk = (spec: Spec, path: string) => {
    if (spec.t === 'nullable') return walk(spec.of, path);
    if (spec.t === 'union') {
      out.push(path);
      const seen = new Set<string>();
      for (const fields of Object.values(spec.of)) {
        for (const [k, fl] of Object.entries(fields)) {
          if (seen.has(k)) continue;
          seen.add(k);
          walk(fl.spec, `${path}.${k}`);
        }
      }
      return;
    }
    if (spec.t === 'array') {
      out.push(path);
      return walk(spec.of, `${path}[]`);
    }
    if (spec.t === 'object') {
      if (path) out.push(path);
      for (const [k, fl] of Object.entries(spec.fields)) walk(fl.spec, path ? `${path}.${k}` : k);
      return;
    }
    out.push(path);
  };
  walk(obj(PLAN_SCHEMA_TABLE as Record<string, Field>), '');
  return out;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const SHA256 = /^[0-9a-f]{64}$/;

function checkSpec(spec: Spec, v: unknown, path: string, out: string[], draft = false): void {
  switch (spec.t) {
    case 'nullable':
      if (v !== null) checkSpec(spec.of, v, path, out, draft);
      return;
    case 'string':
      if (typeof v !== 'string') out.push(`${path} must be text`);
      else if (spec.nonEmpty && !draft && v.trim() === '') out.push(`${path} must not be empty`);
      return;
    case 'sha256':
      if (typeof v !== 'string' || !SHA256.test(v)) out.push(`${path} must be a SHA-256 hex digest`);
      return;
    case 'enum':
      if (typeof v !== 'string' || !spec.values.includes(v)) out.push(`${path} must be one of ${spec.values.join(', ')}`);
      return;
    case 'number': {
      if (typeof v !== 'number' || !Number.isFinite(v)) {
        out.push(`${path} must be a finite number`);
        return;
      }
      if (spec.int && !Number.isInteger(v)) out.push(`${path} must be a whole number`);
      if (spec.min !== undefined && v < spec.min) out.push(`${path} must be at least ${spec.min}`);
      if (spec.max !== undefined && v > spec.max) out.push(`${path} must be at most ${spec.max}`);
      if (spec.above !== undefined && !(v > spec.above)) out.push(`${path} must be above ${spec.above}`);
      if (spec.below !== undefined && !(v < spec.below)) out.push(`${path} must be below ${spec.below}`);
      return;
    }
    case 'array':
      if (!Array.isArray(v)) {
        out.push(`${path} must be a list`);
        return;
      }
      if (spec.min !== undefined && !draft && v.length < spec.min) out.push(`${path} needs at least ${spec.min} item${spec.min === 1 ? '' : 's'}`);
      if (spec.max !== undefined && v.length > spec.max) out.push(`${path} allows at most ${spec.max} items`);
      v.forEach((x, i) => checkSpec(spec.of, x, `${path}[${i}]`, out, draft));
      return;
    case 'union': {
      const tag = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>)[spec.tag] : undefined;
      const fields = typeof tag === 'string' && Object.hasOwn(spec.of, tag) ? spec.of[tag]! : null;
      if (!fields) {
        out.push(`${path}.${spec.tag} must be one of ${Object.keys(spec.of).join(', ')}`);
        return;
      }
      checkSpec({ t: 'object', fields }, v, path, out, draft);
      return;
    }
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) {
        out.push(`${path} must be an object`);
        return;
      }
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) {
        if (!(k in spec.fields)) out.push(`${path ? `${path}.` : ''}${k} is not a plan field`);
      }
      for (const [k, fl] of Object.entries(spec.fields)) {
        const p = path ? `${path}.${k}` : k;
        if (fl.optional && (!(k in o) || o[k] === undefined)) continue;
        if (fl.optional && o[k] === null) out.push(`${p}: ${fl.absent ?? 'leave it out'}`);
        else if (!(k in o) || o[k] === undefined) out.push(`${p} is missing (use null when it does not apply)`);
        else checkSpec(fl.spec, o[k], p, out, draft);
      }
    }
  }
}

/**
 * Problems with a plan's shape only: every key the schema has, of the right
 * type and in range, and no other key. With `draft`, an empty text or an
 * empty list is allowed, as a draft still being filled in holds them; the
 * lock still refuses both ({@link validatePlan}). A plan file is read with
 * this (`plan-file.ts`), so a saved draft loads again as it was.
 */
export function planShapeProblems(plan: unknown, opts: { draft?: boolean } = {}): string[] {
  const out: string[] = [];
  checkSpec(obj(PLAN_SCHEMA_TABLE as Record<string, Field>), plan, '', out, opts.draft ?? false);
  return out;
}

const FINDING_LEVEL: ReadonlySet<EndpointMetric> = new Set(['finding-sensitivity', 'false-findings-per-unit']);

const dupes = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);

/**
 * Problems that keep a plan from being locked; empty when it can be. With
 * `locked`, the fields TAMIAS fills at lock (versions, data hash) must be set.
 * Messages name plan fields, never data values.
 */
export function validatePlan(plan: unknown, opts: { locked?: boolean } = {}): string[] {
  const out: string[] = [];
  checkSpec(obj(PLAN_SCHEMA_TABLE as Record<string, Field>), plan, '', out);
  if (out.length > 0) return out;
  const p = plan as AnalysisPlan;
  const ids = p.products.map((x) => x.id);
  const has = (id: string) => ids.includes(id);
  for (const d of new Set(dupes(ids))) out.push(`products: the id ${JSON.stringify(d)} is used twice`);
  if (!has(p.productUnderTest)) out.push('productUnderTest must be one of products');
  const endpoints = [p.endpoints.primary, ...p.endpoints.secondary];
  for (const d of new Set(dupes(endpoints.map((e) => e.id)))) out.push(`endpoints: the id ${JSON.stringify(d)} is used twice`);
  if (p.endpoints.primary.productId !== p.productUnderTest) out.push('endpoints.primary must be measured on the product under test');
  endpoints.forEach((e) => {
    if (!has(e.productId)) out.push(`endpoints: ${JSON.stringify(e.id)} names a product that is not in products`);
    const top = e.metric === 'false-alarms-per-100' ? 100 : 1;
    if (e.target !== null && e.target > top) out.push(`endpoints: the target of ${JSON.stringify(e.id)} must be between 0 and ${top}`);
  });
  const thresholdIds = p.thresholds.map((t) => t.productId);
  for (const d of new Set(dupes(thresholdIds))) out.push(`thresholds: product ${JSON.stringify(d)} has two thresholds`);
  thresholdIds.forEach((id) => {
    if (!has(id)) out.push(`thresholds: product ${JSON.stringify(id)} is not in products`);
  });
  const sc = p.scoring;
  const scored = new Set<string>();
  if (sc) {
    out.push(...validateScoring(sc));
    if (p.domain !== 'pathology') out.push('scoring is for pathology slides in this version; leave it out');
    if (p.thresholds.length > 0) out.push('thresholds: a scored endpoint uses its cut-offs; set no thresholds');
    if (p.matching) out.push('matching: a scored endpoint has no box matching; set it to null');
    if (endpoints.some((e) => FINDING_LEVEL.has(e.metric))) out.push('endpoints: finding-level endpoints do not apply to a scored endpoint');
    for (const r of sc.readers?.readers ?? []) if (has(r.id)) out.push(`scoring.readers: ${JSON.stringify(r.id)} is a product id; give each reader its own id`);
    // What the results engine computes for a scored endpoint (#288 E2, E3): per slide, sensitivity and
    // specificity at the primary cut-off. A plan asking for more could be locked and then never give its
    // results, so it is refused here, before the lock. S5 standardises a yes/no measure at the product's
    // threshold, which a scored endpoint has none of.
    if (p.aggregation) out.push('aggregation: combining slides into cases or patients is for yes/no endpoints at a threshold; set it to null for a scored endpoint');
    if (p.vendorPairs.length > 0) out.push('vendorPairs: paired tests are for yes/no endpoints at a threshold; leave them out for a scored endpoint');
    if (p.subgroup) out.push('subgroup: the pre-specified subgroup comparison is for yes/no endpoints at a threshold; set it to null for a scored endpoint');
    if (p.caseMix) out.push('caseMix: the site case-mix standardisation is for yes/no endpoints at a threshold; set it to null for a scored endpoint');
    const notAtCutoff = [...new Set(endpoints.map((e) => e.metric).filter((m) => m !== 'sensitivity' && m !== 'specificity' && !FINDING_LEVEL.has(m)))];
    for (const m of notAtCutoff) out.push(`endpoints: ${m} is for yes/no endpoints at a threshold; use sensitivity or specificity for a scored endpoint`);
  }
  for (const id of productsNeedingThreshold(p)) scored.add(id);
  for (const id of scored) if (!thresholdIds.includes(id)) out.push(`thresholds: product ${JSON.stringify(id)} needs a threshold`);
  if (p.subgroup) {
    if (!has(p.subgroup.productId)) out.push('subgroup.productId is not in products');
    if (p.subgroup.groupA === p.subgroup.groupB) out.push('subgroup.groupA and subgroup.groupB must differ');
  }
  p.vendorPairs.forEach((v, i) => {
    if (!has(v.a) || !has(v.b)) out.push(`vendorPairs[${i}] names a product that is not in products`);
    if (v.a === v.b) out.push(`vendorPairs[${i}] compares a product with itself`);
    if (dupes(v.tests).length) out.push(`vendorPairs[${i}].tests lists a test twice`);
  });
  const cm = p.caseMix;
  if (cm) {
    if (dupes(cm.strata).length) out.push('caseMix.strata lists a field twice');
    if (cm.strata.includes(cm.siteField)) out.push('caseMix.strata must not include the site field');
    if (!has(cm.productId)) out.push('caseMix.productId is not in products');
    if ((cm.standard === 'site') !== (cm.standardSite !== null && cm.standardSite.trim() !== ''))
      out.push('caseMix.standardSite names the standard site when caseMix.standard is site, and is null otherwise');
    if (cm.comparison && cm.comparison.a === cm.comparison.b) out.push('caseMix.comparison compares a site with itself');
    if (cm.crossCheck === 'mantel-haenszel' && !cm.comparison) out.push('caseMix.crossCheck: the Mantel-Haenszel cross-check needs a comparison of two sites');
  }
  const m = p.matching;
  if (m) {
    if ((m.criterion === 'iou') !== (m.unit === 'ratio')) out.push('matching: an IoU threshold uses unit ratio, and a distance uses mm, um or px');
    if (m.unit === 'ratio' && m.threshold > 1) out.push('matching.threshold: an IoU threshold is at most 1');
    if (m.unit === 'um' && !m.mpp) out.push('matching.mpp is required for a tolerance in µm');
    if (m.unit !== 'um' && m.mpp) out.push('matching.mpp is only used for a tolerance in µm; set it to null');
    if (m.criterion === 'centre-in-box' && m.threshold !== 0) out.push('matching.threshold: centre-in-box has no tolerance; set it to 0');
    if (dupes(m.ignoreLabels).length) out.push('matching.ignoreLabels lists a label twice');
    if (m.unitFromFindings && m.unitFromFindings.minFindings < m.unitFromFindings.minImages) out.push('matching.unitFromFindings: minFindings must be at least minImages');
  }
  const d = p.detection;
  if (d) {
    if (p.domain !== 'pathology') out.push('detection is for pathology slides; set it to null');
    if (!m) out.push('detection needs a matching rule (matching)');
    const model = d.tissue.source === 'tissue-model';
    if (model !== (d.tissue.modelSha256 !== null) || model !== (d.tissue.modelThreshold !== null)) {
      out.push('detection.tissue: a tissue model needs its SHA-256 and threshold, and only a tissue model has them');
    }
    const area = d.tissue.source !== 'none';
    if (d.froc?.fpAxis === 'per-area' && !area) out.push('detection.froc: false positives per area need a tissue source');
    if (d.counts?.normalise === 'per-area' && !area) out.push('detection.counts: counts per area need a tissue source');
    if (d.froc && d.froc.rates.some((r, i) => i > 0 && !(r > d.froc!.rates[i - 1]!))) out.push('detection.froc.rates must be in ascending order, each once');
    if (d.froc && m && m.assignment !== 'greedy-score') out.push('detection.froc needs greedy matching by score (matching.assignment greedy-score), so the curve nests');
    if (d.cellClasses) out.push(...validateCellClasses(d.cellClasses, m?.ignoreLabels ?? []));
  }
  if (p.prevalences) out.push(...prevalenceProblems(p, thresholdIds));
  if (p.slideQc) out.push(...slideQcProblems(p));
  if (p.domain === 'pathology' && p.unitLevel !== 'slide') out.push('unitLevel must be slide for pathology');
  if (p.domain === 'radiology' && p.unitLevel !== 'exam') out.push('unitLevel must be exam for radiology');
  if (p.domain === 'radiology' && p.aggregation) out.push('aggregation is for pathology; set it to null');
  if (p.domain === 'radiology' && p.slideIds) out.push('slideIds is for pathology; set it to null');
  if (p.domain === 'pathology' && !p.slideIds) out.push('slideIds is required for pathology: say whether patient ids are global or per site');
  if (p.domain === 'radiology' && p.slideDisplay) out.push('slideDisplay is for pathology; set it to null');
  if (p.domain === 'pathology' && !p.slideDisplay) out.push("slideDisplay is required for pathology: say whether the slide's colour profile is applied");
  if (opts.locked) {
    if (p.appVersion === null) out.push('appVersion is set when the plan is locked');
    if (p.statsVersion === null) out.push('statsVersion is set when the plan is locked');
    if (p.dataSha256 === null) out.push('dataSha256 is set when the plan is locked');
  }
  return out;
}

/**
 * The products the plan needs a threshold for: those an endpoint (but an AUC
 * or a finding-level one), the subgroup, the site case mix or an exact
 * McNemar pair reads at a threshold. Any other product's threshold is
 * optional (the plan form marks it so). None for a scored endpoint, whose
 * cut-offs are its operating points.
 */
export function productsNeedingThreshold(p: Pick<AnalysisPlan, 'endpoints' | 'subgroup' | 'caseMix' | 'vendorPairs'> & { scoring?: unknown }): Set<string> {
  const out = new Set<string>();
  if ('scoring' in p && p.scoring) return out;
  for (const e of [p.endpoints.primary, ...p.endpoints.secondary]) if (e.metric !== 'auc' && e.metric !== 'finding-sensitivity' && e.metric !== 'false-findings-per-unit') out.add(e.productId);
  if (p.subgroup) out.add(p.subgroup.productId);
  if (p.caseMix) out.add(p.caseMix.productId);
  for (const v of p.vendorPairs) if (v.tests.includes('mcnemar-exact')) [v.a, v.b].forEach((id) => out.add(id));
  return out;
}

/** Problems with the plan's declared prevalences (#288 E10), in plain words. */
function prevalenceProblems(p: AnalysisPlan, thresholdIds: readonly string[]): string[] {
  const out: string[] = [];
  const list = p.prevalences ?? [];
  list.forEach((d, i) => {
    if (d.label.trim().length > MAX_PREVALENCE_LABEL) out.push(`prevalences[${i}].label: keep the label short, ${MAX_PREVALENCE_LABEL} characters at most`);
    if (d.source.trim().length > MAX_PREVALENCE_SOURCE) out.push(`prevalences[${i}].source: ${MAX_PREVALENCE_SOURCE} characters at most`);
  });
  for (const d of new Set(dupes(list.map((d) => d.label.trim().normalize('NFC'))))) out.push(`prevalences: the label ${JSON.stringify(d)} is used twice`);
  if (!p.scoring && thresholdIds.length === 0) out.push('prevalences: PPV and NPV at a declared prevalence need a product with a threshold; set one, or leave prevalences out');
  return out;
}

/** Problems with the plan's slide-QC section (#288 E7), in plain words. */
function slideQcProblems(p: AnalysisPlan): string[] {
  const q = p.slideQc!;
  const out: string[] = [];
  if (p.domain !== 'pathology') out.push('slideQc is for pathology slides; leave it out');
  const ids = q.products.map((x) => x.id);
  for (const d of new Set(dupes(ids))) out.push(`slideQc.products: the id ${JSON.stringify(d)} is used twice`);
  for (const id of ids) if (p.products.some((x) => x.id === id)) out.push(`slideQc.products: the id ${JSON.stringify(id)} is already a product of the main endpoint; give the QC product its own id`);
  q.flagClasses.forEach((c, i) => {
    if (!QC_CLASS.test(c)) out.push(`slideQc.flagClasses[${i}]: use lower-case words joined by hyphens, for example blur or pen-mark`);
    else if (c === 'none' || c === 'any') out.push(`slideQc.flagClasses[${i}]: ${c} is not a flag class (a row with no class means no flag)`);
  });
  for (const d of new Set(dupes(q.flagClasses))) out.push(`slideQc.flagClasses: ${JSON.stringify(d)} is listed twice`);
  if ((q.unit === 'tile') !== (q.tileSizePx !== null)) out.push('slideQc.tileSizePx: tiles need their size in level-0 pixels, and whole slides have none (null)');
  return out;
}

/** The DeLong minimum per class unless the plan says otherwise (strict review T7). */
const DEFAULT_DELONG_MIN_PER_CLASS = 10;

/** Failure handling unless the plan says otherwise: intention-to-diagnose, with exclusion as a sensitivity analysis. */
const DEFAULT_FAILURE_HANDLING: FailureHandling = { primary: 'intention-to-diagnose', sensitivityAnalysis: 'exclude', missingReference: 'exclude' };

/**
 * A new draft with the defaults filled in: sensitivity on the product under
 * test as the primary endpoint and specificity as a secondary one,
 * intention-to-diagnose, 2000 patient-cluster resamples, alpha 0.05, a DeLong
 * minimum of 10 per class, no targets, and for
 * pathology global patient ids with slides without a patient refused. The
 * thresholds are left empty on purpose: the plan cannot be locked until each
 * scored product has one.
 */
export function draftPlan(init: Pick<AnalysisPlan, 'title' | 'domain' | 'intendedUse' | 'population' | 'products' | 'productUnderTest'>): AnalysisPlan {
  return {
    schema: PLAN_SCHEMA,
    title: init.title,
    notes: '',
    domain: init.domain,
    unitLevel: init.domain === 'pathology' ? 'slide' : 'exam',
    intendedUse: init.intendedUse,
    population: structuredClone(init.population),
    productUnderTest: init.productUnderTest,
    products: structuredClone(init.products),
    endpoints: {
      primary: { id: 'primary', metric: 'sensitivity', productId: init.productUnderTest, target: null },
      secondary: [{ id: 'specificity', metric: 'specificity', productId: init.productUnderTest, target: null }],
    },
    thresholds: [],
    failureHandling: { ...DEFAULT_FAILURE_HANDLING },
    subgroup: null,
    caseMix: null,
    vendorPairs: [],
    matching: null,
    detection: null,
    aggregation: null,
    slideIds: init.domain === 'pathology' ? { patientIdScope: 'global', slidesWithoutPatient: 'refuse' } : null,
    // Slides as stored, the viewer's default; the plan can say otherwise.
    slideDisplay: init.domain === 'pathology' ? { colourProfile: 'not-applied' } : null,
    bootstrap: { resamples: 2000, seed: 20261227, cluster: 'patient' },
    delongMinPerClass: DEFAULT_DELONG_MIN_PER_CLASS,
    alpha: 0.05,
    appVersion: null,
    statsVersion: null,
    dataSha256: null,
  };
}
