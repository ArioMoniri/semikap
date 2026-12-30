/**
 * The plan form's changes to a plan's kind (#258): a pathology or radiology
 * plan, a yes/no or a scored endpoint, readers, cell detection with classes,
 * and a slide-QC product. Each returns a whole new plan with the fields the
 * kind needs and with the fields it cannot be locked with cleared, so what
 * the form builds is what {@link validatePlan} accepts once the boxes are
 * filled in. The form never invents a field: every value here is a field
 * of `tamias.plan.v1`, and the defaults are what the e2e and unit fixtures
 * use.
 *
 * Pure module: no DOM, no storage, no network.
 */
import { draftPlan, type AnalysisPlan, type DetectionPlan, type MatchingPlan, type ProductRef, type SlideQcPlan } from './plan';
import type { CellClassPlan } from './cell-classes';
import { guidelineChoices, guidelineScale, isImmunostain, isOrdinalOnly, type ReaderComparisonPlan, type ScoreMarker, type ScoringPlan } from './scoring';

/** A plan for the other domain, keeping what does not depend on it: the text fields, the products and the bootstrap. */
export function withDomain(plan: AnalysisPlan, domain: AnalysisPlan['domain']): AnalysisPlan {
  if (plan.domain === domain) return plan;
  const next = draftPlan({ title: plan.title, domain, intendedUse: plan.intendedUse, population: plan.population, products: plan.products, productUnderTest: plan.productUnderTest });
  return { ...next, notes: plan.notes, bootstrap: { ...plan.bootstrap }, alpha: plan.alpha, delongMinPerClass: plan.delongMinPerClass, failureHandling: { ...plan.failureHandling } };
}

/** The plan's products with one more, named `Product <id>`, under the first free letter. */
export function withProductAdded(plan: AnalysisPlan): AnalysisPlan {
  const used = new Set([...plan.products.map((p) => p.id), ...(plan.slideQc?.products.map((p) => p.id) ?? []), ...(plan.scoring?.readers?.readers.map((r) => r.id) ?? [])]);
  let i = 0;
  const idAt = (n: number) => (n < 26 ? String.fromCharCode(65 + n) : `${String.fromCharCode(65 + (n % 26))}${Math.floor(n / 26) + 1}`);
  while (used.has(idAt(i))) i++;
  const id = idAt(i);
  const products: ProductRef[] = [...plan.products, { id, name: `Product ${id}`, version: '' }];
  return { ...plan, products, productUnderTest: plan.products.length === 0 ? id : plan.productUnderTest };
}

/** The plan without one product, and without everything that measured it. */
export function withProductRemoved(plan: AnalysisPlan, id: string): AnalysisPlan {
  const products = plan.products.filter((p) => p.id !== id);
  if (products.length === plan.products.length || products.length === 0) return plan;
  const put = plan.productUnderTest === id ? products[0]!.id : plan.productUnderTest;
  const move = <T extends { productId: string }>(e: T): T => (e.productId === id ? { ...e, productId: put } : e);
  return {
    ...plan,
    products,
    productUnderTest: put,
    endpoints: { primary: move(plan.endpoints.primary), secondary: plan.endpoints.secondary.filter((e) => e.productId !== id) },
    thresholds: plan.thresholds.filter((t) => t.productId !== id),
    vendorPairs: plan.vendorPairs.filter((v) => v.a !== id && v.b !== id),
    subgroup: plan.subgroup ? move(plan.subgroup) : null,
    caseMix: plan.caseMix ? move(plan.caseMix) : null,
  };
}

/**
 * The scored endpoint a marker starts from: its guideline's scale and
 * cut-offs when it has one (Ki-67 IKWG 2021: 5% and 30%, the 30% primary;
 * HER2 ASCO/CAP 2018: 0, 1+, 2+, 3+), the whole slide as the region, and
 * the antibody clone, platform and tissue to fill in.
 */
export function scoringFor(marker: ScoreMarker, keep?: Pick<ScoringPlan, 'platform' | 'tissue' | 'method' | 'antibody'>): ScoringPlan {
  const g = guidelineChoices(marker).at(-1) ?? null;
  const fromGuideline = g ? guidelineScale(g.id, g.year) : null;
  const scale =
    fromGuideline ??
    (isOrdinalOnly(marker)
      ? { kind: 'ordinal' as const, levels: ['1', '2', '3'], cutoffs: ['2'], weights: 'quadratic' as const }
      : { kind: 'continuous' as const, measure: 'percent-positive-cells' as const, min: 0, max: 100, cutoffs: [{ value: 50, equalGoes: 'upper' as const }], differences: { kind: 'absolute' as const, logOffset: null } });
  const ki67 = marker === 'ki67' && scale.kind === 'continuous' && scale.cutoffs.length === 2;
  return {
    marker,
    antibody: isImmunostain(marker) ? (keep?.antibody ?? { clone: '' }) : null,
    platform: keep?.platform ?? '',
    tissue: keep?.tissue ?? '',
    method: keep?.method ?? 'global',
    guideline: g ? { id: g.id, year: g.year } : null,
    scale,
    // Ki-67: the 30 % cut-off is the one most studies report against.
    primaryCutoff: ki67 ? 1 : 0,
    region: { source: 'whole-slide', label: null, annotationSha256: null },
  };
}

/**
 * The plan with a scored endpoint, or back to a yes/no one (`null`). A
 * scored plan reads its cut-offs, so it has no thresholds, box matching,
 * slide aggregation, vendor pairs, subgroup or case mix, and its endpoints
 * are sensitivity and specificity at the primary cut-off.
 */
export function withScoring(plan: AnalysisPlan, scoring: ScoringPlan | null): AnalysisPlan {
  const { scoring: _old, ...rest } = plan;
  if (!scoring) return rest;
  const atCutoff = (m: string) => m === 'sensitivity' || m === 'specificity';
  const primary = atCutoff(plan.endpoints.primary.metric) ? plan.endpoints.primary : { ...plan.endpoints.primary, metric: 'sensitivity' as const, target: null };
  return {
    ...rest,
    thresholds: [],
    matching: null,
    detection: null,
    aggregation: null,
    vendorPairs: [],
    subgroup: null,
    caseMix: null,
    endpoints: { primary, secondary: plan.endpoints.secondary.filter((e) => atCutoff(e.metric)) },
    scoring,
  };
}

/** A scored endpoint with readers (at least two) or without (`null`). The comparison follows the scale: CCC on a continuous one, weighted kappa on an ordinal one. */
export function withReaders(scoring: ScoringPlan, readers: { id: string; name: string }[] | null, comparison?: ReaderComparisonPlan['comparison']): ScoringPlan {
  const { readers: _old, ...rest } = scoring;
  if (!readers) return rest;
  const fit = scoring.scale.kind === 'ordinal' ? 'weighted-kappa' : comparison && comparison !== 'weighted-kappa' ? comparison : (scoring.readers?.comparison === 'icc-a1' ? 'icc-a1' : 'ccc');
  return { ...rest, readers: { readers, comparison: fit } };
}

/** Reader ids are R1, R2, …: never a product id, and never a person's name. */
export function readerList(n: number, old: readonly { id: string; name: string }[] = []): { id: string; name: string }[] {
  return Array.from({ length: n }, (_, i) => old[i] ?? { id: `R${i + 1}`, name: `Reader ${i + 1}` });
}

/** The cell classes a Ki-67 or ER point file from QuPath starts from: its class names, read class-blind, with the index agreement primary. */
const DEFAULT_CELL_CLASSES: CellClassPlan = {
  property: 'classification.name',
  values: { positive: ['Positive'], negative: ['Negative'], excluded: [] },
  matching: 'class-blind',
  index: 'positive-of-positive-and-negative',
  primary: 'index-agreement',
};

/**
 * The matching rule and detection settings cell detection starts from:
 * a product cell matches a reference cell whose centre is within 8 µm,
 * greedy by score, duplicates ignored, the whole slide scored, false
 * positives per slide (no tissue area), no FROC and no count agreement,
 * and the cell classes of {@link DEFAULT_CELL_CLASSES}: in this version
 * slide findings come from cell point files, which carry a class.
 * The slides' µm per pixel is left to fill in (null until it is).
 */
export function cellDetection(): { matching: MatchingPlan; detection: DetectionPlan } {
  return {
    matching: {
      criterion: 'centre-distance',
      threshold: 8,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: null,
      ignoreLabels: [],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection: { tissue: { source: 'none', modelSha256: null, modelThreshold: null }, areaMm2: 1, froc: null, counts: null, cellClasses: structuredClone(DEFAULT_CELL_CLASSES) },
  };
}

/** The plan with cell detection (and optionally cell classes), or without it (`null`). Detection is for yes/no pathology plans. */
export function withDetection(plan: AnalysisPlan, on: { matching: MatchingPlan; detection: DetectionPlan } | null): AnalysisPlan {
  if (!on) return { ...plan, matching: null, detection: null };
  return { ...plan, matching: on.matching, detection: on.detection };
}

/** The slide-QC section a plan starts from: one QC product, blur flagged per slide, the main endpoint read on all slides. */
export function slideQcFor(plan: AnalysisPlan): SlideQcPlan {
  const used = new Set(plan.products.map((p) => p.id));
  const id = ['Q', 'Q2', 'Q3', 'Q4', 'Q5'].find((x) => !used.has(x)) ?? 'Q9';
  return { products: [{ id, name: 'QC product', version: '' }], flagClasses: ['blur'], unit: 'slide', tileSizePx: null, reference: { description: '' }, mainEndpoint: { primary: 'all-slides' } };
}

/** The plan with a slide-QC section, or without it (the key left out). */
export function withSlideQc(plan: AnalysisPlan, qc: SlideQcPlan | null): AnalysisPlan {
  const { slideQc: _old, ...rest } = plan;
  return qc ? { ...rest, slideQc: qc } : rest;
}
