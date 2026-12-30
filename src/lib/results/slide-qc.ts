/**
 * Slide-QC flag evaluation (#288 E7): how well a QC product's flags agree
 * with the study's QC reference, and the main endpoint with and without the
 * slides the QC reference flags.
 *
 * TAMIAS flags nothing itself. Per QC product, per flag class and for any
 * flag, it counts the product's flags against the reference's:
 * - sensitivity: flagged by both, of the units the reference flags;
 * - specificity: flagged by neither, of the units the reference does not flag;
 * - PPV: flagged by both, of the units the product flags;
 * each with its n and two intervals, the cluster bootstrap first (the plan's
 * B, seed and α) and the Wilson interval second.
 *
 * Levels:
 * - `slide`: one unit per slide. A slide carries a class when the file flags
 *   the slide, or (tile flags) any of its tiles, with it. Resampled as the
 *   plan says: whole patients, or single slides.
 * - `tile` (a plan that flags tiles): one unit per tile the QC reference
 *   assessed. The tiles of a slide are resampled together (clustered by
 *   slide), so a slide with many flagged tiles cannot narrow the interval.
 *   The product's flag for a tile is the one at the same level-0 position.
 *
 * What is left out, and counted: a slide or tile the reference has no line
 * for (not assessed), one the product has no line for (no output; never read
 * as "no flag"), and the product's tiles that are not among the reference's.
 *
 * The main endpoint is computed by the results engine itself, twice: on every
 * slide, and on the slides the QC reference does not flag (with any class, on
 * any tile). The plan's `slideQc.mainEndpoint.primary` names which is primary;
 * the verdict is read from that one. A plan with cell classes (#288 E5) gets
 * its results by cell class in each view as well, from the same engine run.
 *
 * Pure: no DOM, no storage, no network.
 */
import type { ReaderComparison } from './scored-readers';
import { byCodePoint } from '../plan/canonical';
import type { AnalysisPlan, SlideQcPlan } from '../plan/plan';
import { clusterRatioBootstrap } from '../stats/cluster-bootstrap';
import { wilson } from '../stats/proportions';
import type { EvalUnit, QcAssessed } from '../study/eval-unit';
import { bootInterval } from './boot-interval';
import type { CellClassResults } from './cell-classes';
import type { EndpointResult, ProportionMeasure, StudyResults } from './engine';

/** Sensitivity, specificity and PPV of one QC product's flags for one class (null: any flag). */
export interface QcClassResult {
  /** A plan flag class, or null for any flag. */
  flagClass: string | null;
  sensitivity: ProportionMeasure;
  specificity: ProportionMeasure;
  ppv: ProportionMeasure;
}

export interface QcLevelResult {
  level: 'slide' | 'tile';
  /** What the bootstrap resamples: patients or single slides (slide level, from the plan), or slides (tile level). */
  resampled: 'patient' | 'unit' | 'slide';
  /** Units counted: assessed by the reference, with an output from the product. */
  units: number;
  clusters: number;
  /** Units the reference assessed that the product has no line for: left out. */
  noOutput: number;
  /** Any flag first, then each plan class in the plan's order. */
  classes: QcClassResult[];
}

export interface QcProductResult {
  productId: string;
  name: string;
  version: string;
  /** Tiles the product lists that the reference did not assess (tile flags only; 0 for whole slides). */
  tilesNotInReference: number;
  /** Slide level first, then tile level when the plan flags tiles. */
  levels: QcLevelResult[];
}

/** The plan's main endpoint, on one set of slides. */
export interface QcMainEndpointView {
  view: 'all-slides' | 'without-flagged';
  /** The plan names this view primary. */
  primary: boolean;
  /** Slides given to the engine. */
  slides: number;
  /** The engine's unit counts for this view. */
  units: StudyResults['units'];
  /** The plan's primary endpoint, as the engine computes it on these slides; null when no slide is left. */
  endpoint: EndpointResult | null;
  /**
   * With cell classes (#288 E5): each product's results by cell class on
   * these slides, from the primary analysis, so the plan's primary class
   * result is reported with and without the flagged slides too. Absent when
   * the plan has no cell classes.
   */
  cellClasses?: { productId: string; name: string; version: string; classes: CellClassResults }[];
  /**
   * With readers on a scored plan (#288 E4): readers against the product on
   * these slides, by the same engine run, so the comparison is reported with
   * and without the flagged slides too. Absent when the plan compares no readers.
   */
  readers?: ReaderComparison[];
  reason: string | null;
}

export interface SlideQcResults {
  unit: SlideQcPlan['unit'];
  tileSizePx: number | null;
  flagClasses: string[];
  /** Who made the QC reference, from the plan. */
  referenceDescription: string;
  reference: {
    /** Slides in the study. */
    slides: number;
    /** Slides the reference has a line for. */
    assessedSlides: number;
    /** Tiles the reference assessed; null for whole-slide flags. */
    tiles: number | null;
    /** Slides (and tiles) the reference flags: with any flag first, then per class. */
    flagged: { flagClass: string | null; slides: number; tiles: number | null }[];
  };
  products: QcProductResult[];
  mainEndpoint: {
    primary: SlideQcPlan['mainEndpoint']['primary'];
    /** Slides the QC reference flags, left out of the `without-flagged` view. */
    flaggedSlides: number;
    /** Every slide first, then without the flagged slides. */
    views: QcMainEndpointView[];
  };
}

/** One counted unit: its cluster, and the reference's and the product's classes. */
interface QcRow {
  id: string;
  cluster: string;
  ref: readonly string[];
  out: readonly string[];
}

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);
const flagsOf = (list: readonly QcAssessed[]): string[] => [...new Set(list.flatMap((a) => a.flags))];
const tileKey = (a: QcAssessed) => (a.tile ? `${a.tile.x},${a.tile.y}` : '');

interface Ctx {
  alpha: number;
  B: number;
  seed: number;
  resampled: QcLevelResult['resampled'];
  level: 'slide' | 'tile';
  /** Some cluster has more than one unit: Wilson then assumes independence it does not have. */
  several: boolean;
}

function measure(c: Ctx, rows: readonly QcRow[], metric: 'sensitivity' | 'specificity' | 'ppv', flagClass: string | null, num: (r: QcRow) => number, den: (r: QcRow) => number): ProportionMeasure {
  const u = c.level;
  const what = flagClass === null ? '' : ` for ${flagClass}`;
  const denominatorLabel = {
    sensitivity: `${u}s the QC reference flags${what}`,
    specificity: `${u}s the QC reference does not flag${what}`,
    ppv: `${u}s the product flags${what}`,
  }[metric];
  let x = 0;
  let n = 0;
  for (const r of rows) {
    x += num(r);
    n += den(r);
  }
  const w = wilson(x, n, c.alpha);
  const boot = clusterRatioBootstrap(rows, num, den, { clusterOf: (r) => r.cluster, B: c.B, seed: c.seed, alpha: c.alpha });
  const by = c.level === 'tile' ? 'slides have more than one tile' : 'some patients have more than one slide';
  return {
    kind: 'proportion',
    metric,
    label: { sensitivity: 'Sensitivity', specificity: 'Specificity', ppv: 'PPV' }[metric],
    denominatorLabel,
    unit: u,
    scale: 1,
    numerator: x,
    denominator: n,
    estimate: n === 0 ? null : x / n,
    wilson: { method: 'wilson', low: finite(w.low), high: finite(w.high), note: c.several ? `Assumes the ${u}s are independent; ${by}.` : null },
    bootstrap: bootInterval(boot, c.resampled),
    primaryInterval: 'cluster-bootstrap',
    reason: n === 0 ? `Not estimable: no ${denominatorLabel}.` : null,
  };
}

function level(c: Ctx, rows: readonly QcRow[], noOutput: number, classes: readonly string[]): QcLevelResult {
  const per = new Map<string, number>();
  for (const r of rows) per.set(r.cluster, (per.get(r.cluster) ?? 0) + 1);
  const ctx = { ...c, several: [...per.values()].some((n) => n > 1) };
  return {
    level: c.level,
    resampled: c.resampled,
    units: rows.length,
    clusters: per.size,
    noOutput,
    classes: [null, ...classes].map((k) => {
      const ref = (r: QcRow) => (k === null ? r.ref.length > 0 : r.ref.includes(k));
      const out = (r: QcRow) => (k === null ? r.out.length > 0 : r.out.includes(k));
      return {
        flagClass: k,
        sensitivity: measure(ctx, rows, 'sensitivity', k, (r) => (ref(r) && out(r) ? 1 : 0), (r) => (ref(r) ? 1 : 0)),
        specificity: measure(ctx, rows, 'specificity', k, (r) => (!ref(r) && !out(r) ? 1 : 0), (r) => (ref(r) ? 0 : 1)),
        ppv: measure(ctx, rows, 'ppv', k, (r) => (ref(r) && out(r) ? 1 : 0), (r) => (out(r) ? 1 : 0)),
      };
    }),
  };
}

/** True when the QC reference flags the slide with any class, on the slide or on any tile. */
function referenceFlagsSlide(u: Pick<EvalUnit, 'slideQc'>): boolean {
  return (u.slideQc?.reference ?? []).some((a) => a.flags.length > 0);
}

/**
 * The slide-QC results of a plan with a `slideQc` section, on its slide
 * units. `all` is the engine's result on every slide, and `engine` the
 * results engine on a set of slides (the same locked analysis): together they
 * give the main endpoint of each view.
 */
export function slideQcResults(plan: AnalysisPlan, units: readonly EvalUnit[], all: StudyResults, engine: (slides: readonly EvalUnit[]) => StudyResults): SlideQcResults {
  const qc = plan.slideQc!;
  const sorted = [...units].sort((a, b) => byCodePoint(a.unitId.normalize('NFC'), b.unitId.normalize('NFC')));
  const classes = [...qc.flagClasses];
  const tiles = qc.unit === 'tile';
  const base = { alpha: plan.alpha, B: plan.bootstrap.resamples, seed: plan.bootstrap.seed, several: false };
  const slideCluster = (u: EvalUnit) => (plan.bootstrap.cluster === 'patient' ? u.clusterId.normalize('NFC') : u.unitId.normalize('NFC'));

  const products: QcProductResult[] = qc.products.map((p) => {
    const slideRows: QcRow[] = [];
    let slideNoOutput = 0;
    const tileRows: QcRow[] = [];
    let tileNoOutput = 0;
    let notInRef = 0;
    for (const u of sorted) {
      const ref = u.slideQc?.reference ?? null;
      const out = u.slideQc?.products[p.id] ?? null;
      const id = u.unitId.normalize('NFC');
      if (ref) {
        if (out) slideRows.push({ id, cluster: slideCluster(u), ref: flagsOf(ref), out: flagsOf(out) });
        else slideNoOutput++;
      }
      if (!tiles) continue;
      const outTiles = new Map((out ?? []).map((a) => [tileKey(a), a]));
      const refKeys = new Set((ref ?? []).map(tileKey));
      for (const k of outTiles.keys()) if (!refKeys.has(k)) notInRef++;
      for (const a of ref ?? []) {
        const o = outTiles.get(tileKey(a));
        if (o) tileRows.push({ id: `${id}@${tileKey(a)}`, cluster: id, ref: a.flags, out: o.flags });
        else tileNoOutput++;
      }
    }
    const levels = [level({ ...base, level: 'slide', resampled: plan.bootstrap.cluster }, slideRows, slideNoOutput, classes)];
    if (tiles) levels.push(level({ ...base, level: 'tile', resampled: 'slide' }, tileRows, tileNoOutput, classes));
    return { productId: p.id, name: p.name, version: p.version, tilesNotInReference: notInRef, levels };
  });

  const assessed = sorted.filter((u) => u.slideQc?.reference);
  const refTiles = (u: EvalUnit) => u.slideQc?.reference ?? [];
  const flagged = [null, ...classes].map((k) => {
    const has = (a: QcAssessed) => (k === null ? a.flags.length > 0 : a.flags.includes(k));
    return {
      flagClass: k,
      slides: assessed.filter((u) => refTiles(u).some(has)).length,
      tiles: tiles ? assessed.reduce((n, u) => n + refTiles(u).filter(has).length, 0) : null,
    };
  });

  // The main endpoint, by the engine itself, on every slide and without the slides the reference flags.
  const kept = units.filter((u) => !referenceFlagsSlide(u));
  const primary = qc.mainEndpoint.primary;
  const view = (v: QcMainEndpointView['view'], slides: readonly EvalUnit[], given?: StudyResults): QcMainEndpointView => {
    if (slides.length === 0) {
      return {
        view: v,
        primary: primary === v,
        slides: 0,
        units: { total: 0, noReference: 0, withReference: 0, positive: 0, negative: 0, clusters: 0, severalUnitsPerCluster: false },
        endpoint: null,
        reason: 'Not computed: the QC reference flags every slide, so none is left.',
      };
    }
    const r = given ?? engine(slides);
    const cells = (r.detection?.products ?? []).flatMap((p) => {
      const a = p.analyses.find((x) => x.role === 'primary');
      return a?.classes ? [{ productId: p.productId, name: p.name, version: p.version, classes: a.classes }] : [];
    });
    return {
      view: v,
      primary: primary === v,
      slides: slides.length,
      units: r.units,
      endpoint: r.endpoints.find((e) => e.primary) ?? null,
      ...(cells.length > 0 ? { cellClasses: cells } : {}),
      ...(r.scored?.readers ? { readers: r.scored.readers.comparisons } : {}),
      reason: null,
    };
  };

  return {
    unit: qc.unit,
    tileSizePx: qc.tileSizePx,
    flagClasses: classes,
    referenceDescription: qc.reference.description,
    reference: { slides: sorted.length, assessedSlides: assessed.length, tiles: tiles ? assessed.reduce((n, u) => n + refTiles(u).length, 0) : null, flagged },
    products,
    mainEndpoint: { primary, flaggedSlides: units.length - kept.length, views: [view('all-slides', units, all), view('without-flagged', kept)] },
  };
}
