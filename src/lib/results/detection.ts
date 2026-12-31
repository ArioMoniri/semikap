/**
 * Finding-level detection metrics on pathology slides for the results
 * engine (#258 slice H1; sprint-patho-eval §4.3 to §4.5; strict review T5).
 *
 * Per product with findings, and per failure rule (the plan's primary rule,
 * and the other as a labelled sensitivity analysis when the plan asks):
 * - finding sensitivity, false positives per slide and false positives per
 *   `areaMm2` mm² of analysed tissue, at the product's operating point, each
 *   as a pooled ratio of sums with a cluster bootstrap interval; per area
 *   also the per-slide median and the Garwood exact Poisson interval as a
 *   check (it assumes Poisson and is too narrow when false positives cluster
 *   on some slides, so it is never the primary interval);
 * - the FROC curve, sensitivity against false positives per slide or per
 *   area, read at the plan's rates with its reader, and the mean of those
 *   sensitivities, with a cluster bootstrap of that score;
 * - count agreement per slide (reference objects against the product's
 *   findings at the operating point): Bland-Altman bias and limits with the
 *   Student-t and Bland & Altman (1999) intervals, and Lin's CCC with its
 *   Fisher-z interval, each also with a cluster bootstrap.
 *
 * Rules:
 * - Matching is the plan's (`geometry/match.ts`). The FROC uses the same rule
 *   with every finding kept; greedy matching by score (which the plan must
 *   use with a FROC) makes the match at a threshold independent of the
 *   findings below it, so one matching gives the whole curve. Duplicates the
 *   plan ignores and hits on areas to ignore are neither true nor false
 *   positives, here as in the matcher.
 * - The denominator of a rate per area is each slide's analysed tissue
 *   (`EvalUnit.tissue`), measured from the slide's own µm per pixel along x
 *   and y (`maskAreaMm2`), from the source the plan locks. A mask from
 *   another source, tissue model or threshold is refused (T5).
 * - Slides with no usable reference (no reference at all, or a positive
 *   reference without its objects) are left out and counted. A slide whose
 *   product score is `null` has no output: under intention-to-diagnose all of
 *   its reference objects are missed and it adds no false positive (its
 *   count is 0); under exclusion it is left out.
 * - Intervals resample what the plan says: whole patients (`bootstrap.cluster:
 *   patient`), or single counted units, with the plan's B, seed and α, so the
 *   numbers are the same for the same plan seed. Slides are taken in NFC id
 *   order, so shuffled slides or findings give identical numbers.
 *
 * Pure: no DOM, no storage, no network, no platform branch.
 */
import { continuousAgreement } from '../agreement/continuous';
import type { CellClassPlan } from '../plan/cell-classes';
import { cellClassAnalysis, matchCells, slideCells, type CellClassResults, type CellRow, type SlideCells } from './cell-classes';
import { matchCase, matchRule, type CaseOutcome, type MatchRule } from '../geometry/match';
import type { Finding } from '../geometry/types';
import { maskAreaMm2 } from '../pathology/mpp-source';
import { byCodePoint } from '../plan/canonical';
import type { AnalysisPlan, DetectionPlan, ProductRef, ThresholdRule } from '../plan/plan';
import { clusterRatioBootstrap, clusterRowsBootstrap } from '../stats/cluster-bootstrap';
import { bootInterval } from './boot-interval';
import { frocEnvelope, readFroc, type FrocEnvelopePoint, type FrocEvent } from '../stats/froc';
import { garwoodInterval } from '../stats/poisson';
import type { EvalUnit } from '../study/eval-unit';
import type { AnalysisRole, BootstrapInterval, FailureRule } from './engine';

/** Detection data that do not fit the plan. The engine re-throws it as its `ResultsInputError`. */
export class DetectionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DetectionInputError';
  }
}

/** An interval with the method that made it. Null bounds are never shown as 0. */
export interface MethodInterval {
  method: 'student-t' | 'bland-altman-1999' | 'fisher-z-lin' | 'garwood-exact-poisson' | 'f-mcgraw-wong' | 'asymptotic-kappa' | 'wilson' | 'gwet-linearised';
  low: number | null;
  high: number | null;
  /** What the method assumes, when it matters for reading it. */
  note: string | null;
}

/** A pooled ratio of sums: finding sensitivity, or false positives per slide or per area. */
export interface DetectionRate {
  kind: 'rate';
  metric: 'finding-sensitivity' | 'false-positives-per-slide' | 'false-positives-per-area';
  label: string;
  /** The unit of the estimate, for example "false positives per 2 mm² of tissue". */
  unit: string;
  /** Slides, and the clusters the bootstrap resampled. */
  n: number;
  clusters: number;
  numerator: number;
  /** Reference objects, slides, or mm² of tissue. */
  denominator: number;
  denominatorLabel: string;
  /** The estimate is numerator / denominator × scale (the plan's area for a rate per area, else 1). */
  scale: number;
  estimate: number | null;
  /** Median over slides of each slide's own rate (per area only), else null. */
  perSlideMedian: number | null;
  bootstrap: BootstrapInterval;
  /** Garwood exact Poisson interval (per area only), else null. */
  poisson: MethodInterval | null;
  primaryInterval: 'cluster-bootstrap';
  reason: string | null;
}

export interface FrocResult {
  kind: 'froc';
  label: string;
  fpAxis: 'per-slide' | 'per-area';
  /** The unit of the x axis and of the rates. */
  fpUnit: string;
  reader: 'linear' | 'step';
  rates: number[];
  n: number;
  clusters: number;
  /** Reference regions (the sensitivity denominator) and false positives over all thresholds. */
  regions: number;
  falsePositives: number;
  /** The curve's upper envelope, from (0, sensitivity at 0 false positives). */
  points: FrocEnvelopePoint[];
  /** Sensitivity at each rate; null when not estimable. */
  sensitivities: number[] | null;
  /** Mean of `sensitivities`. */
  score: number | null;
  /** Cluster bootstrap of `score` (the whole curve recomputed per draw). */
  bootstrap: BootstrapInterval;
  reason: string | null;
}

export interface CountAgreement {
  kind: 'count-agreement';
  label: string;
  scale: 'linear' | 'log';
  normalise: 'count' | 'per-area';
  /** What is counted per slide, for example "objects per slide". */
  unit: string;
  /** What a difference is in: the unit, or the log of (count + 0.5). */
  differenceUnit: string;
  n: number;
  clusters: number;
  bias: { estimate: number | null; interval: MethodInterval | null; bootstrap: BootstrapInterval };
  /** Standard deviation of the differences. */
  sd: number | null;
  /** The normal quantile of the limits (1.959964 at α = 0.05). */
  z: number;
  loaLow: { estimate: number | null; interval: MethodInterval | null; bootstrap: BootstrapInterval };
  loaHigh: { estimate: number | null; interval: MethodInterval | null; bootstrap: BootstrapInterval };
  /** On the log scale: exp of the bias and limits, a ratio of product to reference (each + 0.5). Else null. */
  ratio: { bias: number; loaLow: number; loaHigh: number } | null;
  ccc: { estimate: number | null; pearson: number | null; interval: MethodInterval | null; bootstrap: BootstrapInterval; reason: string | null };
  reason: string | null;
}

export interface DetectionAnalysis {
  failureRule: FailureRule;
  role: AnalysisRole;
  label: string;
  slides: number;
  clusters: number;
  /** At the product's operating point. */
  totals: { referenceObjects: number; tp: number; fn: number; fp: number; duplicates: number; absorbed: number; belowThreshold: number };
  /** Analysed tissue of these slides, mm²; null without a tissue source. */
  tissueAreaMm2: number | null;
  findingSensitivity: DetectionRate;
  falsePositivesPerSlide: DetectionRate;
  /** Null when the plan has no tissue source (false positives per slide only, T5). */
  falsePositivesPerArea: DetectionRate | null;
  /** Null when the plan asks for no FROC. */
  froc: FrocResult | null;
  /** Null when the plan asks for no count agreement. */
  counts: CountAgreement | null;
  /**
   * By cell class (#288 E5): per-class detection, the class confusion of the
   * matched cells and the per-slide index. The key is absent when the plan
   * has no cell classes, so those results are as before, to the byte.
   */
  classes?: CellClassResults;
}

export interface DetectionProduct {
  productId: string;
  name: string;
  version: string;
  /** The plan's threshold for the product; null keeps every finding. */
  operatingPoint: { threshold: number; positiveWhen: ThresholdRule['positiveWhen'] } | null;
  /** Slides with a usable reference and no output from this product. */
  failedSlides: number;
  /** The primary analysis first; empty when `reason` says why nothing was computed. */
  analyses: DetectionAnalysis[];
  reason: string | null;
}

export interface DetectionResults {
  /** The plan's denominator source, as locked (T5). */
  tissue: DetectionPlan['tissue'];
  areaMm2: number;
  matching: { criterion: string; threshold: number; unit: string; assignment: string; duplicates: string; ignoreLabels: string[] };
  slides: { total: number; noReference: number; withReference: number };
  products: DetectionProduct[];
}

// ---------------------------------------------------------------------------

interface Row {
  id: string;
  cluster: string;
  refs: number;
  tp: number;
  fn: number;
  fp: number;
  duplicates: number;
  absorbed: number;
  below: number;
  /** Product findings counted at the operating point: true and false positives and duplicates. */
  count: number;
  /** Analysed tissue, mm²; NaN without a tissue source. */
  area: number;
  failed: boolean;
  events: FrocEvent[];
  /** Counts by cell class (#288 E5); null when the plan has no cell classes. */
  cells: SlideCells | null;
}

interface Ctx {
  d: DetectionPlan;
  /** The plan's cell classes (#288 E5), or null. */
  cellClasses: CellClassPlan | null;
  alpha: number;
  B: number;
  seed: number;
  resampled: 'patient' | 'unit';
  clusterOf: (r: Row) => string;
  areaText: string;
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);

/** The key a product is listed under in a record: its plan id or its name (as the engine's scores). */
function keyOf(p: ProductRef, records: readonly (Record<string, unknown> | undefined)[]): string | null {
  const seen = (k: string) => records.some((r) => r !== undefined && Object.prototype.hasOwnProperty.call(r, k));
  const name = p.name.trim().normalize('NFC');
  if (seen(p.id)) return p.id;
  return name !== p.id && seen(name) ? name : null;
}

function tissueArea(u: EvalUnit, d: DetectionPlan, plan: AnalysisPlan): number {
  const t = u.tissue;
  const src = d.tissue.source;
  if (!t) throw new DetectionInputError(`A slide has no tissue area. The plan counts false positives per area of tissue from ${src === 'tissue-model' ? 'a tissue model' : 'the reference annotation'}; give every slide its mask.`);
  if (src === 'tissue-model' && (t.source !== 'tissue-model' || t.sha256 !== d.tissue.modelSha256 || t.threshold !== d.tissue.modelThreshold)) {
    throw new DetectionInputError('A slide’s tissue mask was not made by the tissue model the plan locks (its SHA-256 and threshold). Make the masks again with that model, or amend the plan.');
  }
  if (src === 'reference-annotation' && t.source !== 'reference-annotation') {
    throw new DetectionInputError('A slide’s tissue mask is not the reference annotation the plan locks.');
  }
  const mpp = plan.matching?.mpp;
  if (mpp && (Math.abs(t.mpp.x - mpp.x) > 0.01 * mpp.x || Math.abs(t.mpp.y - mpp.y) > 0.01 * mpp.y)) {
    throw new DetectionInputError('A slide’s µm per pixel for its tissue mask differs from the plan by more than 1 %. Check the slide, or amend the plan.');
  }
  const a = maskAreaMm2(t.maskPixels, t.mpp, t.downsample);
  if (!(a > 0)) throw new DetectionInputError('A slide’s tissue area is not a positive number (check its mask pixels, µm per pixel and downsample).');
  return a;
}

/** One slide's matching; with cell classes (#288 E5), under the plan's class rule. */
function matched(caseId: string, refs: readonly Finding[], preds: readonly Finding[], rule: MatchRule, cells: CellClassPlan | null = null): CaseOutcome {
  try {
    return cells ? matchCells(caseId, refs, preds, rule, cells) : matchCase({ caseId, refs, preds }, rule);
  } catch (e) {
    throw new DetectionInputError((e as Error).message);
  }
}

function rowOf(u: EvalUnit, cluster: string, refs: readonly Finding[], preds: readonly Finding[], failed: boolean, area: number, op: MatchRule, all: MatchRule, cellPlan: CellClassPlan | null): Row {
  const id = u.unitId.normalize('NFC');
  const a = matched(id, refs, preds, op, cellPlan);
  const b = matched(id, refs, preds, all, cellPlan);
  let cells: SlideCells | null = null;
  if (cellPlan) {
    try {
      cells = slideCells(a, refs, preds, op, cellPlan);
    } catch (e) {
      throw new DetectionInputError((e as Error).message);
    }
  }
  const score = new Map(preds.map((f) => [f.id, f.score ?? 1]));
  const events: FrocEvent[] = [...b.tp.map((p) => ({ score: score.get(p.pred)!, truePositive: true })), ...b.fp.map((f) => ({ score: score.get(f)!, truePositive: false }))];
  return {
    id,
    cluster,
    refs: a.tp.length + a.fn.length,
    tp: a.tp.length,
    fn: a.fn.length,
    fp: a.fp.length,
    duplicates: a.duplicates.length,
    absorbed: a.absorbed.length,
    below: a.belowThreshold.length,
    count: a.tp.length + a.fp.length + a.duplicates.length,
    area,
    failed,
    events,
    cells,
  };
}

function rate(
  c: Ctx,
  rows: readonly Row[],
  metric: DetectionRate['metric'],
  num: (r: Row) => number,
  den: (r: Row) => number,
  scale: number,
  text: { label: string; unit: string; denominatorLabel: string },
  emptyReason: string
): DetectionRate {
  let x = 0;
  let y = 0;
  for (const r of rows) {
    x += num(r);
    y += den(r);
  }
  const boot = clusterRatioBootstrap(rows, num, den, { clusterOf: c.clusterOf, B: c.B, seed: c.seed, alpha: c.alpha });
  return {
    kind: 'rate',
    metric,
    ...text,
    n: rows.length,
    clusters: new Set(rows.map(c.clusterOf)).size,
    numerator: x,
    denominator: y,
    scale,
    estimate: y === 0 ? null : (x / y) * scale,
    perSlideMedian: null,
    bootstrap: bootInterval(boot, c.resampled, scale),
    poisson: null,
    primaryInterval: 'cluster-bootstrap',
    reason: y === 0 ? emptyReason : null,
  };
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function frocScore(rows: readonly Row[], f: NonNullable<DetectionPlan['froc']>, areaMm2: number): { points: FrocEnvelopePoint[] | null; sens: number[] | null; score: number } {
  let regions = 0;
  let area = 0;
  const events: FrocEvent[] = [];
  for (const r of rows) {
    regions += r.refs;
    area += r.area;
    for (const e of r.events) events.push(e);
  }
  const den = f.fpAxis === 'per-slide' ? rows.length : area / areaMm2;
  const points = frocEnvelope(events, regions, den);
  if (!points) return { points: null, sens: null, score: NaN };
  const sens = readFroc(points, f.rates, f.reader);
  let s = 0;
  for (const v of sens) s += v;
  return { points, sens, score: s / sens.length };
}

function froc(c: Ctx, rows: readonly Row[], scored: boolean): FrocResult {
  const f = c.d.froc!;
  const fpUnit = f.fpAxis === 'per-slide' ? 'false positives per slide' : `false positives per ${c.areaText} of tissue`;
  const obs = frocScore(rows, f, c.d.areaMm2);
  const boot = clusterRowsBootstrap(rows, (draw) => (scored ? frocScore(draw, f, c.d.areaMm2).score : NaN), {
    clusterOf: c.clusterOf,
    unitKey: (r) => r.id,
    B: c.B,
    seed: c.seed,
    alpha: c.alpha,
  });
  const regions = rows.reduce((s, r) => s + r.refs, 0);
  const reason = !scored
    ? 'Not computed: the FROC curve needs a score on every product finding.'
    : rows.length === 0
      ? 'Not estimable: no slides.'
      : regions === 0
        ? 'Not estimable: no reference objects on these slides, so sensitivity has no denominator.'
        : null;
  const ok = scored && obs.points !== null;
  return {
    kind: 'froc',
    label: 'FROC',
    fpAxis: f.fpAxis,
    fpUnit,
    reader: f.reader,
    rates: [...f.rates],
    n: rows.length,
    clusters: new Set(rows.map(c.clusterOf)).size,
    regions,
    falsePositives: rows.reduce((s, r) => s + r.events.filter((e) => !e.truePositive).length, 0),
    points: ok ? obs.points! : [],
    sensitivities: ok ? obs.sens : null,
    score: ok ? finite(obs.score) : null,
    bootstrap: bootInterval(boot, c.resampled),
    reason,
  };
}

function counts(c: Ctx, rows: readonly Row[]): CountAgreement {
  const k = c.d.counts!;
  const perArea = k.normalise === 'per-area';
  const val = (r: Row, x: number) => (perArea ? (x / r.area) * c.d.areaMm2 : x);
  // The shared continuous-agreement engine (#288 E2), with H1's log offset of 0.5 count.
  const a = continuousAgreement(rows, {
    ref: (r) => val(r, r.refs),
    prod: (r) => val(r, r.count),
    differences: k.scale === 'log' ? { scale: 'log', offset: 0.5 } : { scale: 'linear' },
    alpha: c.alpha,
    bootstrap: { clusterOf: c.clusterOf, unitKey: (r) => r.id, B: c.B, seed: c.seed },
    icc: false,
  });
  const ba = a.limits;
  const z = ba.z;
  const ci = (method: MethodInterval['method'], v: [number, number] | null, note: string | null = null): MethodInterval | null =>
    v ? { method, low: finite(v[0]), high: finite(v[1]), note } : null;
  const cc = a.ccc;
  const cccBoot = bootInterval(a.boot.ccc, c.resampled);
  const n = rows.length;
  const cccReason =
    n < 3
      ? 'Lin’s Fisher-z interval needs at least 3 slides.'
      : !Number.isFinite(cc.estimate)
        ? 'Not estimable: the reference and the product counts are one same constant.'
        : !Number.isFinite(cc.pearson)
          ? 'The reference or the product counts do not vary, so the Pearson correlation in Lin’s standard error is undefined: no Fisher-z interval.'
          : Math.abs(cc.estimate) >= 1
            ? 'Perfect agreement: the Fisher-z interval is not defined at ±1.'
            : null;
  const unit = perArea ? `objects per ${c.areaText} of tissue` : 'objects per slide';
  return {
    kind: 'count-agreement',
    label: 'Count agreement',
    scale: k.scale,
    normalise: k.normalise,
    unit,
    differenceUnit: k.scale === 'linear' ? unit : 'log of (count + 0.5)',
    n,
    clusters: new Set(rows.map(c.clusterOf)).size,
    bias: { estimate: finite(ba.bias), interval: ci('student-t', ba.biasCi), bootstrap: bootInterval(a.boot.bias, c.resampled) },
    sd: finite(ba.sd),
    z,
    loaLow: {
      estimate: finite(ba.loaLow),
      interval: ci('bland-altman-1999', ba.loaLowCi, 'Approximate: SE ≈ SD·√(1/n + z²/(2(n − 1))), with t on n − 1 degrees of freedom.'),
      bootstrap: bootInterval(a.boot.loaLow, c.resampled),
    },
    loaHigh: {
      estimate: finite(ba.loaHigh),
      interval: ci('bland-altman-1999', ba.loaHighCi, 'Approximate: SE ≈ SD·√(1/n + z²/(2(n − 1))), with t on n − 1 degrees of freedom.'),
      bootstrap: bootInterval(a.boot.loaHigh, c.resampled),
    },
    ratio: k.scale === 'log' && Number.isFinite(ba.sd) ? { bias: Math.exp(ba.bias), loaLow: Math.exp(ba.loaLow), loaHigh: Math.exp(ba.loaHigh) } : null,
    ccc: {
      estimate: finite(cc.estimate),
      pearson: finite(cc.pearson),
      interval: Number.isFinite(cc.low) ? { method: 'fisher-z-lin', low: cc.low, high: cc.high, note: null } : null,
      bootstrap: cccBoot,
      reason: cccReason,
    },
    reason: n < 2 ? 'Not estimable: count agreement needs at least 2 slides.' : null,
  };
}

function analysisOf(c: Ctx, rows: readonly Row[], rule: FailureRule, role: AnalysisRole, scored: boolean): DetectionAnalysis {
  const sum = (f: (r: Row) => number) => rows.reduce((s, r) => s + f(r), 0);
  const withArea = c.d.tissue.source !== 'none';
  let area = 0;
  for (const r of rows) area += r.area;
  const head = role === 'primary' ? 'Primary analysis' : 'Sensitivity analysis';
  const body =
    rule === 'intention-to-diagnose'
      ? 'intention-to-diagnose: a slide with no output from the product has every reference object on it missed, and no false positive'
      : 'slides with no output left out';
  let perArea: DetectionRate | null = null;
  if (withArea) {
    const t = c.d.tissue;
    perArea = rate(
      c,
      rows,
      'false-positives-per-area',
      (r) => r.fp,
      (r) => r.area,
      c.d.areaMm2,
      {
        label: `False positives per ${c.areaText} of tissue`,
        unit: `false positives per ${c.areaText} of tissue`,
        denominatorLabel: t.source === 'tissue-model' ? `mm² of tissue (tissue model ${t.modelSha256!.slice(0, 12)}…, threshold ${t.modelThreshold})` : 'mm² of tissue (reference annotation)',
      },
      'Not estimable: no slides.'
    );
    const g = garwoodInterval(perArea.numerator, c.alpha);
    perArea.perSlideMedian = median(rows.map((r) => (r.fp / r.area) * c.d.areaMm2));
    perArea.poisson =
      area > 0
        ? {
            method: 'garwood-exact-poisson',
            low: (g.low / area) * c.d.areaMm2,
            high: (g.high / area) * c.d.areaMm2,
            note: 'Assumes the false positives are Poisson; they cluster on some slides, so this is narrower than the cluster bootstrap. A check only.',
          }
        : null;
  }
  return {
    failureRule: rule,
    role,
    label: `${head}, ${body}.`,
    slides: rows.length,
    clusters: new Set(rows.map(c.clusterOf)).size,
    totals: {
      referenceObjects: sum((r) => r.refs),
      tp: sum((r) => r.tp),
      fn: sum((r) => r.fn),
      fp: sum((r) => r.fp),
      duplicates: sum((r) => r.duplicates),
      absorbed: sum((r) => r.absorbed),
      belowThreshold: sum((r) => r.below),
    },
    tissueAreaMm2: withArea ? area : null,
    findingSensitivity: rate(
      c,
      rows,
      'finding-sensitivity',
      (r) => r.tp,
      (r) => r.refs,
      1,
      { label: 'Finding sensitivity', unit: 'proportion of reference objects', denominatorLabel: 'reference objects' },
      'Not estimable: no reference objects on these slides.'
    ),
    falsePositivesPerSlide: rate(
      c,
      rows,
      'false-positives-per-slide',
      (r) => r.fp,
      () => 1,
      1,
      { label: 'False positives per slide', unit: 'false positives per slide', denominatorLabel: 'slides' },
      'Not estimable: no slides.'
    ),
    falsePositivesPerArea: perArea,
    froc: c.d.froc ? froc(c, rows, scored) : null,
    counts: c.d.counts ? counts(c, rows) : null,
    ...(c.cellClasses ? { classes: classesOf(c, c.cellClasses, rows) } : {}),
  };
}

function classesOf(c: Ctx, plan: CellClassPlan, rows: readonly Row[]): CellClassResults {
  const t = c.d.tissue;
  const cellRows: CellRow[] = rows.map((r) => ({ id: r.id, cluster: r.cluster, area: r.area, failed: r.failed, cells: r.cells! }));
  const keyOfRow = new Map(rows.map((r, i) => [cellRows[i]!, c.clusterOf(r)]));
  return cellClassAnalysis(
    {
      alpha: c.alpha,
      B: c.B,
      seed: c.seed,
      resampled: c.resampled,
      clusterOf: (r) => keyOfRow.get(r)!,
      areaMm2: c.d.areaMm2,
      areaText: c.areaText,
      withArea: t.source !== 'none',
      tissueLabel: t.source === 'tissue-model' ? `mm² of tissue (tissue model ${t.modelSha256!.slice(0, 12)}…, threshold ${t.modelThreshold})` : 'mm² of tissue (reference annotation)',
    },
    plan,
    cellRows,
  );
}

/**
 * The detection results of one locked plan, or null when the plan asks for
 * none. `units` are the study's slide units (before any aggregation).
 * `caseOf` gives a slide's part (case) key; it is needed only when the plan
 * resamples single units and combines slides into cases.
 */
export function detectionResults(plan: AnalysisPlan, units: readonly EvalUnit[], opts: { caseOf?: (slideId: string) => string } = {}): DetectionResults | null {
  const d = plan.detection;
  if (!d) return null;
  const m = plan.matching;
  if (!m) throw new DetectionInputError('The plan asks for detection metrics but has no matching rule.');
  if (m.region === 'annotated-rois') {
    throw new DetectionInputError('Detection metrics on annotated regions only are not computed yet: the slides do not carry their regions. Amend the plan to score whole slides.');
  }
  const resampled = plan.bootstrap.cluster;
  const agg = plan.aggregation;
  let clusterOf: (r: Row) => string;
  if (resampled === 'patient' || agg?.to === 'patient') clusterOf = (r) => r.cluster;
  else if (agg?.to === 'case') {
    const caseOf = opts.caseOf;
    if (!caseOf) throw new DetectionInputError('The plan resamples cases: the slide list is needed to group the slides into cases.');
    clusterOf = (r) => caseOf(r.id);
  } else clusterOf = (r) => r.id;

  const ids = new Set<string>();
  const sorted = [...units].sort((a, b) => byCodePoint(a.unitId.normalize('NFC'), b.unitId.normalize('NFC')));
  for (const u of sorted) {
    if (u.level !== 'slide') throw new DetectionInputError('Detection metrics are per slide, but a unit is not a slide.');
    const id = u.unitId.normalize('NFC');
    if (ids.has(id)) throw new DetectionInputError('A slide id appears twice. Each slide must be one unit.');
    ids.add(id);
    if (typeof u.clusterId !== 'string' || u.clusterId === '') throw new DetectionInputError('A slide has no patient id. Give a slide without one its own id.');
  }
  const usable = sorted.filter((u) => u.reference.positive !== null && u.reference.positive !== undefined && !(u.reference.positive === true && u.reference.findings === undefined));
  const areas = new Map<EvalUnit, number>();
  for (const u of usable) areas.set(u, d.tissue.source === 'none' ? NaN : tissueArea(u, d, plan));

  const areaText = d.areaMm2 === 1 ? 'mm²' : `${d.areaMm2} mm²`;
  // `in`, not a read: a plan without cell classes has no key, and the strict view throws on it.
  const cellPlan = 'cellClasses' in d ? d.cellClasses! : null;
  const c: Ctx = { d, cellClasses: cellPlan, alpha: plan.alpha, B: plan.bootstrap.resamples, seed: plan.bootstrap.seed, resampled, clusterOf, areaText };
  const fh = plan.failureHandling;
  const runs: { rule: FailureRule; role: AnalysisRole }[] = [{ rule: fh.primary, role: 'primary' }];
  if (fh.sensitivityAnalysis !== 'none') runs.push({ rule: fh.primary === 'exclude' ? 'intention-to-diagnose' : 'exclude', role: 'sensitivity-analysis' });

  const products: DetectionProduct[] = plan.products.map((p) => {
    const t = plan.thresholds.find((x) => x.productId === p.id);
    const base = { productId: p.id, name: p.name, version: p.version, operatingPoint: t ? { threshold: t.threshold, positiveWhen: t.positiveWhen } : null };
    const fkey = keyOf(
      p,
      usable.map((u) => u.findings)
    );
    if (fkey === null) return { ...base, failedSlides: 0, analyses: [], reason: 'No findings from this product on these slides.' };
    const skey = keyOf(
      p,
      usable.map((u) => u.scores)
    );
    let rule: MatchRule;
    try {
      rule = matchRule(plan, p.id);
    } catch (e) {
      throw new DetectionInputError((e as Error).message);
    }
    const op: MatchRule = { ...rule, unitFromFindings: null };
    const all: MatchRule = { ...op, operatingPoint: null };
    let withScore = 0;
    let total = 0;
    const rows = usable.map((u) => {
      const failed = skey !== null && u.scores[skey] === null;
      const preds = failed ? [] : (u.findings?.[fkey] ?? []);
      for (const f of preds) {
        total++;
        if (f.score !== undefined) {
          if (typeof f.score !== 'number' || !Number.isFinite(f.score)) throw new DetectionInputError('A product finding’s score is not a finite number.');
          withScore++;
        }
      }
      return rowOf(u, u.clusterId.normalize('NFC'), u.reference.findings ?? [], preds, failed, areas.get(u)!, op, all, cellPlan);
    });
    if (withScore > 0 && withScore < total) {
      throw new DetectionInputError(`${total - withScore} of ${total} product findings have no score. Give every finding a score, or none, so they can be ranked.`);
    }
    if (t && withScore < total) throw new DetectionInputError('The plan gives the product an operating point, but its findings have no scores.');
    const scored = withScore === total;
    return {
      ...base,
      failedSlides: rows.filter((r) => r.failed).length,
      analyses: runs.map(({ rule: fr, role }) =>
        analysisOf(
          c,
          fr === 'exclude' ? rows.filter((r) => !r.failed) : rows,
          fr,
          role,
          scored
        )
      ),
      reason: null,
    };
  });

  return {
    tissue: { source: d.tissue.source, modelSha256: d.tissue.modelSha256, modelThreshold: d.tissue.modelThreshold },
    areaMm2: d.areaMm2,
    matching: { criterion: m.criterion, threshold: m.threshold, unit: m.unit, assignment: m.assignment, duplicates: m.duplicates, ignoreLabels: [...m.ignoreLabels] },
    slides: { total: units.length, noReference: sorted.length - usable.length, withReference: usable.length },
    products,
  };
}

/** One slide's unmatched findings for one product at its operating point: the review queue's finding-level items. */
export interface SlideFindingOutcome {
  unitId: string;
  clusterId: string;
  /** The product gave no output for the slide: under intention-to-diagnose every reference object is missed. */
  failed: boolean;
  /** Reference findings no product finding matched (ids), the slide's finding-level false negatives. */
  missed: string[];
  /** Product findings that matched nothing (ids), the slide's finding-level false positives. */
  falseAlarms: string[];
}

/**
 * The finding-level misses and false alarms behind each product's primary
 * detection analysis ({@link detectionResults}): the same slides, matching
 * rule, operating point and failure rule, so their counts are the analysis'
 * `totals.fn` and `totals.fp` exactly. Null when the plan asks for no
 * detection metrics. Products with no findings or no operating point are
 * left out.
 */
export function findingOutcomes(plan: AnalysisPlan, units: readonly EvalUnit[]): { productId: string; slides: SlideFindingOutcome[] }[] | null {
  if (!plan.detection) return null;
  if (!plan.matching) throw new DetectionInputError('The plan asks for detection metrics but has no matching rule.');
  const sorted = [...units].sort((a, b) => byCodePoint(a.unitId.normalize('NFC'), b.unitId.normalize('NFC')));
  const usable = sorted.filter((u) => u.reference.positive !== null && u.reference.positive !== undefined && !(u.reference.positive === true && u.reference.findings === undefined));
  const out: { productId: string; slides: SlideFindingOutcome[] }[] = [];
  const cellPlan = 'cellClasses' in plan.detection ? plan.detection.cellClasses! : null;
  for (const p of plan.products) {
    const t = plan.thresholds.find((x) => x.productId === p.id);
    const fkey = keyOf(
      p,
      usable.map((u) => u.findings),
    );
    if (!t || fkey === null) continue;
    const skey = keyOf(
      p,
      usable.map((u) => u.scores),
    );
    let rule: MatchRule;
    try {
      rule = matchRule(plan, p.id);
    } catch (e) {
      throw new DetectionInputError((e as Error).message);
    }
    const op: MatchRule = { ...rule, unitFromFindings: null };
    const slides: SlideFindingOutcome[] = [];
    for (const u of usable) {
      const failed = skey !== null && u.scores[skey] === null;
      if (failed && plan.failureHandling.primary === 'exclude') continue;
      const id = u.unitId.normalize('NFC');
      const a = matched(id, u.reference.findings ?? [], failed ? [] : (u.findings?.[fkey] ?? []), op, cellPlan);
      slides.push({ unitId: id, clusterId: u.clusterId.normalize('NFC'), failed, missed: [...a.fn], falseAlarms: [...a.fp] });
    }
    out.push({ productId: p.id, slides });
  }
  return out;
}

/**
 * What the agreement map needs for one slide and one product (#287 PV7):
 * the slide's reference and product findings, and the locked rule at the
 * product's operating point, chosen exactly as {@link findingOutcomes}
 * chooses them, so a map of a slide shows the misses and false alarms the
 * locked result counts for it. `reason` says why there is none.
 */
export type SlideMatchInput =
  | { refs: readonly Finding[]; preds: readonly Finding[]; rule: MatchRule; cells: CellClassPlan | null; failed: boolean }
  | { reason: string };

/** `findingKey`: the key of the product's findings in the units (the review session's `findingKeys`). */
export function slideMatchInput(plan: AnalysisPlan, unit: EvalUnit, productId: string, findingKey: string | null): SlideMatchInput {
  if (!plan.detection) return { reason: 'The plan counts no findings, so it has no match rule for them.' };
  if (!plan.matching) return { reason: 'The plan has no matching rule.' };
  const p = plan.products.find((x) => x.id === productId);
  if (!p) return { reason: 'The plan has no such product.' };
  const r = unit.reference;
  if (r.positive === null || r.positive === undefined || (r.positive === true && r.findings === undefined)) {
    return { reason: 'This slide has no reference findings, so it is not in the finding results.' };
  }
  const t = plan.thresholds.find((x) => x.productId === p.id);
  if (!t) return { reason: 'The plan gives this product no operating point, so its misses and false alarms are not counted.' };
  if (findingKey === null) return { reason: 'This product has no findings in the study.' };
  const skey = keyOf(p, [unit.scores]);
  const failed = skey !== null && unit.scores[skey] === null;
  if (failed && plan.failureHandling.primary === 'exclude') return { reason: 'The product gave no output for this slide, and the plan leaves such slides out.' };
  let rule: MatchRule;
  try {
    rule = matchRule(plan, p.id);
  } catch (e) {
    return { reason: (e as Error).message };
  }
  const cells = 'cellClasses' in plan.detection ? plan.detection.cellClasses! : null;
  return { refs: r.findings ?? [], preds: failed ? [] : (unit.findings?.[findingKey] ?? []), rule: { ...rule, unitFromFindings: null }, cells, failed };
}
