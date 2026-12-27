/**
 * The evaluation unit of a locked-plan study (#258): one exam (radiology) or
 * one slide (pathology), the thing sensitivity and specificity are counted
 * over. Types only; the results engine comes in slice S2.
 */
import type { Finding } from '../geometry/types';

/** What one unit is. The plan fixes this for the whole study. */
export type EvalUnitLevel = 'exam' | 'slide';

/**
 * The reference standard for one unit. `positive: null` means the unit has no
 * usable reference (indeterminate or missing); the plan says how such units
 * are handled, they are never silently counted as negative.
 */
export interface EvalReference {
  positive: boolean | null;
  /** Reference boxes, points, polygons or masks, when the reference has them. */
  findings?: Finding[];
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
}
