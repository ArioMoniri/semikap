/**
 * The evaluation unit of a locked-plan study (#258): one exam (radiology) or
 * one slide (pathology), the thing sensitivity and specificity are counted
 * over. Types only; the results engine comes in slice S2.
 */
import type { Finding, MppSource, Point2D, Polygon } from '../geometry/types';

/** What one unit is. The plan fixes this for the whole study. */
export type EvalUnitLevel = 'exam' | 'slide';

/**
 * The reference standard for one unit. `positive: null` means the unit has no
 * usable reference (indeterminate or missing); the plan says how such units
 * are handled, they are never silently counted as negative.
 */
export interface EvalReference {
  positive: boolean | null;
  /**
   * A scored plan's reference score (#288 E1): a number on a continuous
   * scale, or the rank of an ordinal level (0 for the lowest); null when the
   * slide has no reference score. `positive` is then null: the plan's
   * cut-offs say what is above and below. Absent for a yes/no reference.
   */
  score?: number | null;
  /** Reference boxes, points, polygons or masks, when the reference has them. */
  findings?: Finding[];
}

/**
 * The analysed tissue of a slide, the denominator of false positives per mm²
 * (#258 H1, strict review T5). The area is `maskPixels` × (mpp.x ×
 * downsample.x) × (mpp.y × downsample.y) µm², so pixels that are not square
 * are measured as they are.
 */
export interface TissueArea {
  /** Tissue (or analysed ROI) pixels of the mask, at the mask's resolution. */
  maskPixels: number;
  /** The slide's level-0 µm per pixel along x and y. */
  mpp: { x: number; y: number; source: MppSource };
  /** Level-0 pixels per mask pixel along x and y (1 for a level-0 mask). */
  downsample: { x: number; y: number };
  /** Where the mask came from: the reference's tissue or ROI annotation, or a tissue model. */
  source: 'reference-annotation' | 'tissue-model';
  /** SHA-256 of the annotation file, or of the tissue model. */
  sha256: string;
  /** The tissue model's threshold; null for an annotation. */
  threshold: number | null;
}

/** One evaluation unit. All identifiers are pseudonymous and stay on the device. */
export interface EvalUnit {
  /** Pseudonymous exam or slide key. Unique within a study. */
  unitId: string;
  /**
   * The cluster the unit belongs to, normally the pseudonymous patient key.
   * Units of one cluster are not independent: the bootstrap resamples whole
   * clusters, so a patient with three exams moves as one.
   */
  clusterId: string;
  level: EvalUnitLevel;
  /**
   * Stratum and subgroup values by plan field name, for example
   * `{ site: 'A', scanner: 'S1', sex: 'F' }`. Only fields the plan declares count.
   */
  strata: Record<string, string>;
  reference: EvalReference;
  /**
   * Each product's unit-level score, by product id. `null` means the product
   * gave no output for this unit (a technical failure), which the plan's
   * failure rule handles; it is not a negative.
   */
  scores: Record<string, number | null>;
  /** Each product's findings on this unit, by product id, when it emits any. */
  findings?: Record<string, Finding[]>;
  /** The slide's analysed tissue, when the plan counts false positives per area (pathology). */
  tissue?: TissueArea;
  /**
   * The slide's locked scoring region (#288 E6): the polygons of the plan's
   * region label in the locked annotation file, in level-0 pixels (none when
   * the file draws no region on this slide), and the slide's µm per pixel
   * from the slide list. Absent when the plan scores the whole slide.
   */
  scoringRegion?: { polygons: Polygon[]; mpp: { x: number; y: number } | null };
  /**
   * Where the reference and the products scored on this slide (#288 E6), in
   * level-0 pixels: one point per scored item. A source with no positions
   * file is absent; one whose file has nothing on this slide has [].
   */
  scoredPositions?: { reference?: Point2D[]; products: Record<string, Point2D[]> };
  /**
   * The plan's readers' scores of this slide (#288 E4), by reader id, on the
   * plan's scale; null where a reader gave none. Absent when the plan compares
   * no readers.
   */
  readerScores?: Record<string, number | null>;
  /**
   * The slide's QC flags (#288 E7): what the study's QC reference and each
   * QC product (by its `slideQc` id) assessed on this slide, per whole slide
   * or per tile. Null for a source whose file has no line for the slide (not
   * assessed; for a product, no output). Absent when the plan evaluates no
   * slide-QC product.
   */
  slideQc?: { reference: QcAssessed[] | null; products: Record<string, QcAssessed[] | null> };
}

/** One slide or tile a slide-QC file assessed, and the flag classes it was given (#288 E7). */
export interface QcAssessed {
  /** The tile's top-left corner in level-0 pixels; null for a whole slide. */
  tile: { x: number; y: number } | null;
  /** The plan's flag classes it was given, in the plan's order; empty when it was not flagged. */
  flags: string[];
}
