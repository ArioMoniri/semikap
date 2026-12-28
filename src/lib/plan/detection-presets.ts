/**
 * Plan presets for pathology detection metrics (#258 H1). A preset fills
 * plan fields only; once locked they are ordinary plan fields, and changing
 * one is an amendment.
 */
import type { DetectionPlan, MatchingPlan } from './plan';

/**
 * CAMELYON16-style FROC for metastasis detection (Ehteshami Bejnordi et al.,
 * JAMA 2017;318:2199; sprint-patho-eval §4.4): a detection is a point with a
 * score, a hit when it falls in a tumour region dilated by 75 µm; several
 * hits on one region count once, at the highest score, and the others are
 * neither true nor false positives (`duplicates: ignore`); regions labelled
 * `itc` (isolated tumour cells) are left out, and hits on them are neither;
 * sensitivity is read at 1/4, 1/2, 1, 2, 4 and 8 false positives per slide
 * by linear interpolation, and the score is their mean.
 *
 * The ITC rule here is by label: the reference marks the regions that are
 * isolated tumour cells. The challenge's script also measures each region's
 * longest diameter (275 µm on the dilated mask); that is not done here. The
 * tissue source is `none` (false positives per slide only) until the plan
 * names one.
 */
export function camelyon16Froc(mpp: { x: number; y: number; source: 'file' | 'sidecar' | 'manual' }): { matching: MatchingPlan; detection: DetectionPlan } {
  return {
    matching: {
      criterion: 'point-in-dilated-polygon',
      threshold: 75,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: { x: mpp.x, y: mpp.y, source: mpp.source },
      ignoreLabels: ['itc'],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection: {
      tissue: { source: 'none', modelSha256: null, modelThreshold: null },
      areaMm2: 1,
      froc: { fpAxis: 'per-slide', rates: [0.25, 0.5, 1, 2, 4, 8], reader: 'linear' },
      counts: null,
    },
  };
}
