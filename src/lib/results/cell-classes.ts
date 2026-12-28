/**
 * Class-aware cell-level results of an immunostain detection plan (#288 E5):
 * each reference and product point is a cell of class `positive`,
 * `negative` or `excluded`, read from its label by the plan's
 * `detection.cellClasses` (`plan/cell-classes.ts`).
 *
 * Matching (`matchCells`):
 * - `class-blind` (default): the plan's matching rule on position alone,
 *   exactly as H1 (`geometry/match.ts`); classes are compared afterwards.
 * - `same-class`: a pair must also agree on class. Classes split both sides
 *   into disjoint sets, and with either assignment rule a product cell of
 *   one class never competes for a reference cell of another, so matching
 *   each class on its own is exactly matching with the class condition.
 *   Reference areas to ignore apply to every class.
 *
 * Per failure rule, at the product's operating point, on the slides of the
 * detection analysis (`cellClassAnalysis`):
 * - per class: detection sensitivity (reference cells of the class that are
 *   matched, of all reference cells of the class), PPV (product cells of the
 *   class that are matched, of the product's true and false positives of the
 *   class; duplicates the plan ignores and cells on areas to ignore are
 *   neither), and false positives of the class per `areaMm2` of tissue (per
 *   slide when the plan has no tissue source);
 * - among the matched pairs: the 3 × 3 table of the reference cell's class
 *   against the product cell's, and class agreement (pairs on the diagonal
 *   of all pairs). With same-class matching every pair agrees by
 *   construction, so it is not computed and the result says why;
 * - the index per slide, positive cells over positive and negative cells in
 *   percent, excluded cells left out, from the reference's cells and from the
 *   product's (its true and false positives and duplicates at the operating
 *   point, as H1 counts them), and their agreement on the continuous scale
 *   from the continuous agreement engine (Bland–Altman in percentage points,
 *   Lin's CCC, ICC(A,1); `scored.ts`'s `continuousAgreementResult`). A slide
 *   with no positive or negative reference cell, no output from the
 *   product, or no positive or negative product cell has no index pair: it
 *   is left out and counted.
 * Every proportion has a cluster bootstrap interval (primary; whole
 * patients or single slides as the plan says, with its B, seed and α) and a
 * Wilson interval beside it, which assumes independent cells; every rate per
 * area also the Garwood exact Poisson interval as a check.
 *
 * Pure: no DOM, no storage, no network.
 */
import { CELL_CLASSES, classOfValue, type CellClass, type CellClassPlan } from '../plan/cell-classes';
import { matchCase, type CaseOutcome, type MatchPair, type MatchRule } from '../geometry/match';
import type { Finding } from '../geometry/types';
import { clusterRatioBootstrap } from '../stats/cluster-bootstrap';
import { garwoodInterval } from '../stats/poisson';
import { wilson } from '../stats/proportions';
import { bootInterval } from './boot-interval';
import type { DetectionRate, MethodInterval } from './detection';
import type { BootstrapInterval } from './engine';
import { continuousAgreementResult, type AgreementWords, type ContinuousAgreementResult } from './scored';

/** Counts on one slide, each by class in {@link CELL_CLASSES} order. */
export interface SlideCells {
  /** Reference cells (areas to ignore are not cells). */
  ref: number[];
  /** Reference cells that are matched, by the reference cell's class. */
  refMatched: number[];
  /** Product true positives and false positives, by the product cell's class. */
  prodTp: number[];
  prodFp: number[];
  /** Product cells counted for the index: true and false positives and duplicates at the operating point. */
  prodCount: number[];
  /** Matched pairs: [reference class][product class]. */
  pairs: number[][];
}

/** A slide of the detection analysis with its cell counts. */
export interface CellRow {
  id: string;
  cluster: string;
  /** Analysed tissue, mm²; NaN without a tissue source. */
  area: number;
  failed: boolean;
  cells: SlideCells;
}

/** A proportion of cells or of matched pairs, with the cluster bootstrap first and Wilson beside it. */
export interface CellProportion {
  kind: 'cell-proportion';
  metric: 'detection-sensitivity' | 'ppv' | 'class-agreement';
  /** The class it is about; null for class agreement. */
  cellClass: CellClass | null;
  label: string;
  denominatorLabel: string;
  numerator: number;
  denominator: number;
  estimate: number | null;
  wilson: MethodInterval;
  bootstrap: BootstrapInterval;
  primaryInterval: 'cluster-bootstrap';
  reason: string | null;
}

export interface CellClassRow {
  cellClass: CellClass;
  referenceCells: number;
  /** The product's true and false positives of the class. */
  productCells: number;
  sensitivity: CellProportion;
  ppv: CellProportion;
  /** False positives of the class per `areaMm2` of tissue, or per slide without a tissue source. */
  falsePositives: DetectionRate;
}

export interface CellIndexAgreement {
  /** The index rule, as locked. */
  rule: CellClassPlan['index'];
  /** Slides left out of the index agreement, and why. */
  noReferenceIndex: number;
  noProductOutput: number;
  noProductIndex: number;
  /** On the slides with both indices, in percent; differences in percentage points. */
  agreement: ContinuousAgreementResult;
}

export interface CellClassResults {
  kind: 'cell-classes';
  property: string;
  values: CellClassPlan['values'];
  matching: CellClassPlan['matching'];
  primary: CellClassPlan['primary'];
  slides: number;
  clusters: number;
  /** In {@link CELL_CLASSES} order. */
  byClass: CellClassRow[];
  /** The matched pairs: rows the reference cell's class, columns the product cell's, in {@link CELL_CLASSES} order. */
  confusion: { counts: number[][]; pairs: number };
  /** Null with same-class matching (every pair agrees by construction); `classAgreementReason` says so. */
  classAgreement: CellProportion | null;
  classAgreementReason: string | null;
  index: CellIndexAgreement;
}

// ---------------------------------------------------------------------------
// Matching with classes
// ---------------------------------------------------------------------------

/** A finding's class by the plan, or why it has none. */
function classOf(f: Finding, cp: CellClassPlan, side: 'reference' | 'product'): CellClass {
  if (f.label === undefined) throw new Error(`A ${side} cell has no class. The plan reads the class from properties.${cp.property}; give every point one.`);
  const c = classOfValue(cp, f.label);
  if (c === null) throw new Error(`A ${side} cell’s class is not one the plan lists for positive, negative or excluded cells (properties.${cp.property}). Amend the plan, or correct the file.`);
  return c;
}

const isIgnored = (f: Finding, rule: MatchRule) => f.label !== undefined && rule.ignoreLabels.includes(f.label);

/** The class of every cell, by finding id, on each side; areas to ignore have none. */
export function cellClassMaps(refs: readonly Finding[], preds: readonly Finding[], rule: MatchRule, cp: CellClassPlan): { ref: Map<string, CellClass>; pred: Map<string, CellClass> } {
  const ref = new Map<string, CellClass>();
  for (const f of refs) if (!isIgnored(f, rule)) ref.set(f.id, classOf(f, cp, 'reference'));
  const pred = new Map<string, CellClass>();
  for (const f of preds) pred.set(f.id, classOf(f, cp, 'product'));
  return { ref, pred };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One slide's matching under the plan's class rule. Class-blind, it is the
 * matcher's own outcome; same-class, the union of each class matched alone
 * (with the areas to ignore in every class).
 */
export function matchCells(caseId: string, refs: readonly Finding[], preds: readonly Finding[], rule: MatchRule, cp: CellClassPlan): CaseOutcome {
  const maps = cellClassMaps(refs, preds, rule, cp);
  if (cp.matching === 'class-blind') return matchCase({ caseId, refs, preds }, rule);
  const ignored = refs.filter((f) => isIgnored(f, rule));
  const parts = CELL_CLASSES.map((c) =>
    matchCase(
      {
        caseId,
        refs: [...refs.filter((f) => maps.ref.get(f.id) === c), ...ignored],
        preds: preds.filter((f) => maps.pred.get(f.id) === c),
      },
      rule,
    ),
  );
  const all = <K extends 'fn' | 'fp' | 'duplicates' | 'absorbed' | 'belowThreshold'>(k: K) => parts.flatMap((p) => p[k]).sort(cmp);
  const tp: MatchPair[] = parts.flatMap((p) => p.tp).sort((a, b) => cmp(a.ref, b.ref));
  return {
    caseId,
    tp,
    fn: all('fn'),
    fp: all('fp'),
    duplicates: all('duplicates'),
    absorbed: all('absorbed'),
    belowThreshold: all('belowThreshold'),
    outside: { refs: [...new Set(parts.flatMap((p) => p.outside.refs))].sort(cmp), preds: parts.flatMap((p) => p.outside.preds).sort(cmp) },
    ignoredRefs: [...new Set(parts.flatMap((p) => p.ignoredRefs))].sort(cmp),
    unit: null,
  };
}

/** One slide's counts by class from its matching at the operating point. */
export function slideCells(o: CaseOutcome, refs: readonly Finding[], preds: readonly Finding[], rule: MatchRule, cp: CellClassPlan): SlideCells {
  const maps = cellClassMaps(refs, preds, rule, cp);
  const k = (c: CellClass) => CELL_CLASSES.indexOf(c);
  const zero = () => [0, 0, 0];
  const out: SlideCells = { ref: zero(), refMatched: zero(), prodTp: zero(), prodFp: zero(), prodCount: zero(), pairs: [zero(), zero(), zero()] };
  for (const f of refs) {
    const c = maps.ref.get(f.id);
    if (c !== undefined && !o.outside.refs.includes(f.id)) out.ref[k(c)]!++;
  }
  for (const p of o.tp) {
    const rc = k(maps.ref.get(p.ref)!);
    const pc = k(maps.pred.get(p.pred)!);
    out.refMatched[rc]!++;
    out.prodTp[pc]!++;
    out.prodCount[pc]!++;
    out.pairs[rc]![pc]!++;
  }
  for (const id of o.fp) {
    const pc = k(maps.pred.get(id)!);
    out.prodFp[pc]!++;
    out.prodCount[pc]!++;
  }
  for (const id of o.duplicates) out.prodCount[k(maps.pred.get(id)!)]!++;
  return out;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface CellCtx {
  alpha: number;
  B: number;
  seed: number;
  resampled: 'patient' | 'unit';
  /** What the bootstrap resamples: the slide's patient, case or the slide itself. */
  clusterOf: (r: CellRow) => string;
  areaMm2: number;
  /** "mm²", or "2 mm²". */
  areaText: string;
  /** The plan has a tissue source, so false positives are per area. */
  withArea: boolean;
  /** What the tissue area is, for the rate's denominator ("mm² of tissue (reference annotation)"). */
  tissueLabel: string;
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);

const CLASS_WORDS: Record<CellClass, string> = { positive: 'positive', negative: 'negative', excluded: 'excluded' };

const WILSON_NOTE = 'Assumes independent cells; cells on one slide, and the slides of one patient, are not.';

function proportion(
  c: CellCtx,
  rows: readonly CellRow[],
  metric: CellProportion['metric'],
  cellClass: CellClass | null,
  label: string,
  denominatorLabel: string,
  num: (r: CellRow) => number,
  den: (r: CellRow) => number,
): CellProportion {
  let x = 0;
  let n = 0;
  for (const r of rows) {
    x += num(r);
    n += den(r);
  }
  const w = wilson(x, n, c.alpha);
  const boot = clusterRatioBootstrap(rows, num, den, { clusterOf: c.clusterOf, B: c.B, seed: c.seed, alpha: c.alpha });
  return {
    kind: 'cell-proportion',
    metric,
    cellClass,
    label,
    denominatorLabel,
    numerator: x,
    denominator: n,
    estimate: n === 0 ? null : x / n,
    wilson: { method: 'wilson', low: finite(w.low), high: finite(w.high), note: WILSON_NOTE },
    bootstrap: bootInterval(boot, c.resampled),
    primaryInterval: 'cluster-bootstrap',
    reason: n === 0 ? `Not estimable: no ${denominatorLabel}.` : null,
  };
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** False positives of one class per area (with the per-slide median and Garwood), or per slide. */
function falsePositives(c: CellCtx, rows: readonly CellRow[], k: number, cls: CellClass): DetectionRate {
  const num = (r: CellRow) => r.cells.prodFp[k]!;
  const den = c.withArea ? (r: CellRow) => r.area : () => 1;
  const scale = c.withArea ? c.areaMm2 : 1;
  let x = 0;
  let y = 0;
  for (const r of rows) {
    x += num(r);
    y += den(r);
  }
  const boot = clusterRatioBootstrap(rows, num, den, { clusterOf: c.clusterOf, B: c.B, seed: c.seed, alpha: c.alpha });
  const what = `false positives among ${CLASS_WORDS[cls]} product cells`;
  const unit = c.withArea ? `${what} per ${c.areaText} of tissue` : `${what} per slide`;
  let poisson: MethodInterval | null = null;
  if (c.withArea && y > 0) {
    const g = garwoodInterval(x, c.alpha);
    poisson = {
      method: 'garwood-exact-poisson',
      low: (g.low / y) * scale,
      high: (g.high / y) * scale,
      note: 'Assumes the false positives are Poisson; they cluster on some slides, so this is narrower than the cluster bootstrap. A check only.',
    };
  }
  return {
    kind: 'rate',
    metric: c.withArea ? 'false-positives-per-area' : 'false-positives-per-slide',
    label: `False positives, ${CLASS_WORDS[cls]} cells, per ${c.withArea ? `${c.areaText} of tissue` : 'slide'}`,
    unit,
    n: rows.length,
    clusters: new Set(rows.map(c.clusterOf)).size,
    numerator: x,
    denominator: y,
    denominatorLabel: c.withArea ? c.tissueLabel : 'slides',
    scale,
    estimate: y === 0 ? null : (x / y) * scale,
    perSlideMedian: c.withArea ? median(rows.map((r) => (num(r) / r.area) * scale)) : null,
    bootstrap: bootInterval(boot, c.resampled, scale),
    poisson,
    primaryInterval: 'cluster-bootstrap',
    reason: y === 0 ? 'Not estimable: no slides.' : null,
  };
}

const INDEX_WORDS: AgreementWords = { both: 'slides with both indices', values: 'indices', value: 'index' };

/** A slide's index in percent: positive over positive and negative; null when it has neither. */
export function cellIndex(counts: readonly number[]): number | null {
  const pos = counts[0]!;
  const neg = counts[1]!;
  return pos + neg === 0 ? null : (100 * pos) / (pos + neg);
}

/** The class-aware results of one detection analysis (one product, one failure rule). */
export function cellClassAnalysis(c: CellCtx, cp: CellClassPlan, rows: readonly CellRow[]): CellClassResults {
  const byClass: CellClassRow[] = CELL_CLASSES.map((cls, k) => {
    const w = CLASS_WORDS[cls];
    const sensitivity = proportion(c, rows, 'detection-sensitivity', cls, `Detection sensitivity, ${w} cells`, `${w} reference cells`, (r) => r.cells.refMatched[k]!, (r) => r.cells.ref[k]!);
    const ppv = proportion(
      c,
      rows,
      'ppv',
      cls,
      `PPV, ${w} cells`,
      `${w} product cells (true and false positives)`,
      (r) => r.cells.prodTp[k]!,
      (r) => r.cells.prodTp[k]! + r.cells.prodFp[k]!,
    );
    return { cellClass: cls, referenceCells: sensitivity.denominator, productCells: ppv.denominator, sensitivity, ppv, falsePositives: falsePositives(c, rows, k, cls) };
  });

  const counts = [0, 1, 2].map((i) => [0, 1, 2].map((j) => rows.reduce((s, r) => s + r.cells.pairs[i]![j]!, 0)));
  const pairs = counts.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  const blind = cp.matching === 'class-blind';
  const diag = (r: CellRow) => r.cells.pairs[0]![0]! + r.cells.pairs[1]![1]! + r.cells.pairs[2]![2]!;
  const matchedPairs = (r: CellRow) => r.cells.pairs.reduce((s, row) => s + row.reduce((a, b) => a + b, 0), 0);
  const classAgreement = blind ? proportion(c, rows, 'class-agreement', null, 'Class agreement of matched cells', 'matched cell pairs', diag, matchedPairs) : null;

  // The index: slides with an index from both the reference and the product.
  let noReferenceIndex = 0;
  let noProductOutput = 0;
  let noProductIndex = 0;
  const pairsOfIndex: { id: string; cluster: string; ref: number; prod: number }[] = [];
  const bootKey = new Map<string, string>();
  for (const r of rows) {
    const ri = cellIndex(r.cells.ref);
    if (ri === null) {
      noReferenceIndex++;
      continue;
    }
    if (r.failed) {
      noProductOutput++;
      continue;
    }
    const pi = cellIndex(r.cells.prodCount);
    if (pi === null) {
      noProductIndex++;
      continue;
    }
    pairsOfIndex.push({ id: r.id, cluster: r.cluster, ref: ri, prod: pi });
    bootKey.set(r.id, c.clusterOf(r));
  }
  const agreement = continuousAgreementResult(
    { alpha: c.alpha, B: c.B, seed: c.seed, resampled: c.resampled, clusterOf: (r) => bootKey.get(r.id)! },
    pairsOfIndex,
    noReferenceIndex + noProductOutput + noProductIndex,
    { kind: 'absolute', logOffset: null },
    { value: '%', difference: 'percentage points' },
    INDEX_WORDS,
  );

  return {
    kind: 'cell-classes',
    property: cp.property,
    values: { positive: [...cp.values.positive], negative: [...cp.values.negative], excluded: [...cp.values.excluded] },
    matching: cp.matching,
    primary: cp.primary,
    slides: rows.length,
    clusters: new Set(rows.map(c.clusterOf)).size,
    byClass,
    confusion: { counts, pairs },
    classAgreement,
    classAgreementReason: blind ? null : 'Not computed: with same-class matching every matched pair has the same class, so class agreement is 100% by construction.',
    index: { rule: cp.index, noReferenceIndex, noProductOutput, noProductIndex, agreement },
  };
}
