/**
 * Scored endpoints of a locked plan (#288 E1): a reference and product
 * outputs on a continuous scale (Ki-67 %, H-score, TPS) or an ordinal one
 * (HER2 0/1+/2+/3+, Grade Group 1–5), with the declared cut-offs and the
 * locked scoring region, and the immunostain facts a result depends on:
 * the antibody clone, the platform, the tissue, global or hot-spot scoring,
 * and the guideline with its year.
 *
 * A plan holds this as its optional `scoring` field. A yes/no (binary)
 * endpoint has no `scoring` key at all, so every binary plan hashes exactly
 * as it did before scored endpoints existed.
 *
 * Pure module: no DOM, no storage, no network.
 */

/** What is scored. */
export type ScoreMarker = 'ki67' | 'er' | 'pr' | 'her2' | 'pd-l1' | 'gleason' | 'lymph-node' | 'other';

/** The quantity of a continuous scale; each has a fixed range. */
export type ContinuousMeasure = 'percent-positive-cells' | 'h-score' | 'tps' | 'cps';

/**
 * A cut-off on a continuous scale. `equalGoes` says on which side a value
 * equal to the cut-off is: `upper` for "30 % or more", `lower` for "5 % or
 * less".
 */
export interface ContinuousCutoff {
  value: number;
  equalGoes: 'upper' | 'lower';
}

export interface ContinuousScale {
  kind: 'continuous';
  measure: ContinuousMeasure;
  /** The scale's range, as the measure defines it (0 to 100, or 0 to 300 for the H-score). */
  min: number;
  max: number;
  /** In ascending order, each once. */
  cutoffs: ContinuousCutoff[];
}

export interface OrdinalScale {
  kind: 'ordinal';
  /** The levels from lowest to highest, as the files write them (case is ignored when reading). */
  levels: string[];
  /**
   * Each cut-off is a level other than the lowest: it splits the levels
   * below it from it and the levels above (`1+` is "0 against 1+ or more").
   * In ascending order, each once.
   */
  cutoffs: string[];
}

export type ScoreScale = ContinuousScale | OrdinalScale;

/** The closed list of guidelines a plan can name. */
export type GuidelineId = 'asco-cap-her2' | 'asco-cap-er-pr' | 'ikwg-ki67' | 'isup-gleason' | 'gups-gleason' | 'ajcc-8-lymph-node';

/**
 * The region the reference and the products scored in, locked with the plan.
 * `whole-slide`: the whole section. `annotated-region`: one region of an
 * annotation file named by its SHA-256 and the region's label.
 */
export interface ScoringRegion {
  source: 'whole-slide' | 'annotated-region';
  label: string | null;
  annotationSha256: string | null;
}

export interface ScoringPlan {
  marker: ScoreMarker;
  /** The primary antibody of an immunostain; null for an H&E grade or a lymph-node category. */
  antibody: { clone: string } | null;
  /** The staining platform and protocol, as the laboratory names it. */
  platform: string;
  /** The tissue and specimen scored, for example "breast, invasive carcinoma, core biopsy". */
  tissue: string;
  /** `global`: the whole region is scored. `hotspot`: the area of highest expression. */
  method: 'global' | 'hotspot';
  /** The guideline the scale and cut-offs follow, or null for none. */
  guideline: { id: GuidelineId; year: number } | null;
  scale: ScoreScale;
  /** Index of the primary cut-off in `scale.cutoffs`. */
  primaryCutoff: number;
  region: ScoringRegion;
}

/** Problems with a plan's `scoring`, as plan-field messages; empty when there are none. */
export function validateScoring(_s: ScoringPlan): string[] {
  return [];
}

/** One cell of a scored file, read against the plan's scale. */
export type ScoreCell = { ok: true; value: number } | { ok: false };

/** Read one non-empty cell against the scale. */
export function readScoreCell(_text: string, _scale: ScoreScale, _decimalComma: boolean): ScoreCell {
  return { ok: false };
}
