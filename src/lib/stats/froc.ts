/**
 * The FROC curve and its readers (#258 H1, sprint-patho-eval §4.4).
 *
 * Input: every product finding that is a true or a false positive, with its
 * score (duplicates on a found region and hits on an area to ignore are
 * neither, and are left out before), the number of reference regions, and
 * the false positive denominator (slides, or tissue area in the plan's
 * area unit). With greedy matching by score the status of a finding does
 * not depend on the findings below it, so the curve at a threshold t counts
 * the true and false positives scored at least t.
 *
 * The curve kept is its upper envelope: for each number of false positives,
 * the highest sensitivity reached with that many (the lowest threshold
 * before the next false positive), starting at (0, 0). Readers, at the
 * plan's false positive rates:
 * - `linear`: linear interpolation between envelope points, as
 *   `numpy.interp` (the CAMELYON16 evaluation reads its curve with it);
 *   beyond the last point the last sensitivity is held.
 * - `step`: the best sensitivity at or below the rate (`frocSummary` in
 *   metrics/detection.ts).
 *
 * Pure module.
 */

export interface FrocEvent {
  score: number;
  truePositive: boolean;
}

export interface FrocEnvelopePoint {
  /** False positives per denominator unit (per slide, or per the plan's area). */
  fp: number;
  /** Regions found over all regions. */
  sensitivity: number;
}

/**
 * The upper envelope of the FROC curve, by ascending `fp`. Null when there
 * is no region (sensitivity has no denominator) or the denominator is not a
 * positive number.
 */
export function frocEnvelope(events: readonly FrocEvent[], regions: number, denominator: number): FrocEnvelopePoint[] | null {
  if (!(regions > 0) || !(denominator > 0) || !Number.isFinite(denominator)) return null;
  const sorted = [...events].sort((a, b) => b.score - a.score);
  // The most true positives at each false positive count reached, walking the thresholds down; equal
  // scores enter together, so a count a tie skips is not an operating point.
  const best = new Map<number, number>([[0, 0]]);
  let tp = 0;
  let fp = 0;
  for (let i = 0; i < sorted.length; ) {
    const s = sorted[i]!.score;
    for (; i < sorted.length && sorted[i]!.score === s; i++) {
      if (sorted[i]!.truePositive) tp++;
      else fp++;
    }
    best.set(fp, Math.max(best.get(fp) ?? 0, tp));
  }
  return [...best.keys()].sort((a, b) => a - b).map((k) => ({ fp: k / denominator, sensitivity: best.get(k)! / regions }));
}

/** numpy.interp for one x on increasing xp, with its arithmetic, so the result agrees to the last digit. */
function interp(x: number, xp: readonly number[], yp: readonly number[]): number {
  const n = xp.length;
  if (x <= xp[0]!) return yp[0]!;
  if (x >= xp[n - 1]!) return yp[n - 1]!;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xp[mid]! <= x) lo = mid;
    else hi = mid;
  }
  if (xp[lo] === x) return yp[lo]!;
  const slope = (yp[lo + 1]! - yp[lo]!) / (xp[lo + 1]! - xp[lo]!);
  return slope * (x - xp[lo]!) + yp[lo]!;
}

/** The sensitivity at each rate, by the linear or the step reader. */
export function readFroc(points: readonly FrocEnvelopePoint[], rates: readonly number[], reader: 'linear' | 'step'): number[] {
  if (points.length === 0) return rates.map(() => NaN);
  if (reader === 'linear') {
    const xp = points.map((p) => p.fp);
    const yp = points.map((p) => p.sensitivity);
    return rates.map((r) => interp(r, xp, yp));
  }
  return rates.map((r) => points.reduce((best, p) => (p.fp <= r && p.sensitivity > best ? p.sensitivity : best), 0));
}
