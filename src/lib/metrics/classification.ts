/**
 * Binary-classification evaluation metrics for radiology benchmarking.
 *
 * The engine is task-agnostic (segmentation is wired to the UI first) but the
 * classification metrics are ready so a CXR-classification benchmark is a thin
 * follow-up. All functions are pure.
 *
 * Inputs:
 *  - `labels`: ground-truth 0/1 per case.
 *  - `scores`: model probability in [0,1] per case (same length).
 *  - Threshold metrics use a decision threshold (default 0.5).
 */

export interface ThresholdMetrics {
  threshold: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  /** Cases with no finite score: left out of every count above, not called negative. */
  noOutput: number;
  accuracy: number;
  sensitivity: number; // recall / TPR
  specificity: number; // TNR
  ppv: number; // precision
  npv: number;
  f1: number;
}

function checkPair(labels: readonly number[], scores: readonly number[]): void {
  if (labels.length !== scores.length) {
    throw new Error(`classification: length mismatch ${labels.length} vs ${scores.length}.`);
  }
  if (labels.length === 0) throw new Error('classification: empty input.');
}

/**
 * Stricter check for the threshold sweeps: every score finite and every label
 * exactly 0 or 1. A NaN score would otherwise never compare equal to itself and
 * stall the sweep in {@link youdenOptimal}.
 */
function checkBinaryFinite(labels: readonly number[], scores: readonly number[]): void {
  checkPair(labels, scores);
  for (let i = 0; i < labels.length; i++) {
    if (!Number.isFinite(scores[i])) throw new Error(`classification: score ${scores[i]} at case ${i} is not a finite number.`);
    if (labels[i] !== 0 && labels[i] !== 1) throw new Error(`classification: label ${labels[i]} at case ${i} is not 0 or 1.`);
  }
}

/** Confusion-derived metrics at a fixed decision threshold. */
export function thresholdMetrics(
  labels: readonly number[],
  scores: readonly number[],
  threshold = 0.5
): ThresholdMetrics {
  checkPair(labels, scores);
  let tp = 0;
  let fp = 0;
  let fn = 0;
  let tn = 0;
  let noOutput = 0;
  for (let i = 0; i < labels.length; i++) {
    // A missing (non-finite) score is no output, not a negative call.
    if (!Number.isFinite(scores[i])) {
      noOutput++;
      continue;
    }
    const positive = scores[i]! >= threshold;
    const actual = labels[i]! === 1;
    if (positive && actual) tp++;
    else if (positive && !actual) fp++;
    else if (!positive && actual) fn++;
    else tn++;
  }
  const total = tp + fp + fn + tn;
  const accuracy = total === 0 ? NaN : (tp + tn) / total;
  const sensitivity = tp + fn === 0 ? NaN : tp / (tp + fn);
  const specificity = tn + fp === 0 ? NaN : tn / (tn + fp);
  const ppv = tp + fp === 0 ? NaN : tp / (tp + fp);
  const npv = tn + fn === 0 ? NaN : tn / (tn + fn);
  const f1 =
    Number.isNaN(ppv) || Number.isNaN(sensitivity) || ppv + sensitivity === 0
      ? NaN
      : (2 * ppv * sensitivity) / (ppv + sensitivity);
  return { threshold, tp, fp, fn, tn, noOutput, accuracy, sensitivity, specificity, ppv, npv, f1 };
}

/**
 * Area under the ROC curve via the rank-sum (Mann–Whitney U) statistic, which
 * handles tied scores correctly by averaging ranks. Returns NaN when one class
 * is absent (AUROC undefined). Cases without a finite score are left out.
 */
export function auroc(allLabels: readonly number[], allScores: readonly number[]): number {
  checkPair(allLabels, allScores);
  // Cases without a finite score have no output: leave them out (NaN would sort unpredictably).
  const keep = allScores.map((s, i) => (Number.isFinite(s) ? i : -1)).filter((i) => i >= 0);
  const labels = keep.length === allScores.length ? allLabels : keep.map((i) => allLabels[i]!);
  const scores = keep.length === allScores.length ? allScores : keep.map((i) => allScores[i]!);
  const n = labels.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[a]! - scores[b]!);
  // Assign fractional (average) ranks 1..n to handle ties.
  const ranks = new Float64Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && scores[idx[j + 1]!]! === scores[idx[i]!]!) j++;
    const avgRank = (i + 1 + (j + 1)) / 2; // ranks are 1-based
    for (let k = i; k <= j; k++) ranks[idx[k]!] = avgRank;
    i = j + 1;
  }
  let nPos = 0;
  let sumRankPos = 0;
  for (let k = 0; k < n; k++) {
    if (labels[k]! === 1) {
      nPos++;
      sumRankPos += ranks[k]!;
    }
  }
  const nNeg = n - nPos;
  if (nPos === 0 || nNeg === 0) return NaN;
  const u = sumRankPos - (nPos * (nPos + 1)) / 2;
  return u / (nPos * nNeg);
}

/**
 * Area under the precision–recall curve (average precision), computed as the
 * sum of precision·Δrecall over score thresholds. NaN when there are no positives.
 */
export function auprc(labels: readonly number[], scores: readonly number[]): number {
  checkPair(labels, scores);
  const n = labels.length;
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => scores[b]! - scores[a]!);
  const totalPos = labels.reduce((s, v) => s + (v === 1 ? 1 : 0), 0);
  if (totalPos === 0) return NaN;
  let tp = 0;
  let fp = 0;
  let prevRecall = 0;
  let ap = 0;
  let k = 0;
  while (k < n) {
    // Consume all entries with equal score together (correct handling of ties).
    const s = scores[order[k]!]!;
    while (k < n && scores[order[k]!]! === s) {
      if (labels[order[k]!]! === 1) tp++;
      else fp++;
      k++;
    }
    const recall = tp / totalPos;
    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    ap += precision * (recall - prevRecall);
    prevRecall = recall;
  }
  return ap;
}

/** Mean squared error between probability and outcome. */
export function brierScore(labels: readonly number[], scores: readonly number[]): number {
  checkPair(labels, scores);
  let sum = 0;
  for (let i = 0; i < labels.length; i++) {
    const d = scores[i]! - labels[i]!;
    sum += d * d;
  }
  return sum / labels.length;
}

/**
 * Expected Calibration Error over `bins` equal-width probability bins:
 * Σ (|bin| / N) · |accuracy(bin) − confidence(bin)|.
 */
export function expectedCalibrationError(
  labels: readonly number[],
  scores: readonly number[],
  bins = 10
): number {
  checkPair(labels, scores);
  const n = labels.length;
  const binCount = new Array<number>(bins).fill(0);
  const binConf = new Array<number>(bins).fill(0);
  const binAcc = new Array<number>(bins).fill(0);
  for (let i = 0; i < n; i++) {
    const s = scores[i]!;
    let b = Math.floor(s * bins);
    if (b >= bins) b = bins - 1;
    if (b < 0) b = 0;
    binCount[b]!++;
    binConf[b]! += s;
    binAcc[b]! += labels[i]! === 1 ? 1 : 0;
  }
  let ece = 0;
  for (let b = 0; b < bins; b++) {
    const c = binCount[b]!;
    if (c === 0) continue;
    const conf = binConf[b]! / c;
    const acc = binAcc[b]! / c;
    ece += (c / n) * Math.abs(acc - conf);
  }
  return ece;
}

/** One row of a threshold table: the confusion metrics plus Youden's J = sensitivity + specificity − 1. */
export interface ThresholdRow extends ThresholdMetrics {
  youdenJ: number;
}

/** Thresholds the table uses when none are given. */
const DEFAULT_TABLE_THRESHOLDS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

function withYouden(m: ThresholdMetrics): ThresholdRow {
  return { ...m, youdenJ: m.sensitivity + m.specificity - 1 };
}

/**
 * Confusion metrics at each threshold, in the order given (default 0.1 to 0.9 in
 * steps of 0.1). A case is positive when its score is at or above the threshold,
 * as in {@link thresholdMetrics} and scikit-learn's `roc_curve`.
 */
export function thresholdTable(
  labels: readonly number[],
  scores: readonly number[],
  thresholds: readonly number[] = DEFAULT_TABLE_THRESHOLDS
): ThresholdRow[] {
  checkBinaryFinite(labels, scores);
  for (const t of thresholds) {
    if (!(t >= 0 && t <= 1)) throw new Error(`classification: threshold ${t} is outside [0, 1].`);
  }
  return thresholds.map((t) => withYouden(thresholdMetrics(labels, scores, t)));
}

/**
 * The operating point that maximises Youden's J over the observed scores (each
 * distinct score is a candidate threshold). Ties go to the highest threshold, as
 * `argmax(tpr − fpr)` over scikit-learn's `roc_curve` does. When one class is
 * absent J is undefined: the row at the highest score is returned with J = NaN.
 * Throws when a score is not finite or a label is not 0 or 1.
 */
export function youdenOptimal(labels: readonly number[], scores: readonly number[]): ThresholdRow {
  checkBinaryFinite(labels, scores);
  const order = Array.from({ length: labels.length }, (_, i) => i).sort((a, b) => scores[b]! - scores[a]!);
  const pos = labels.reduce((s, v) => s + (v === 1 ? 1 : 0), 0);
  const neg = labels.length - pos;
  let best = scores[order[0]!]!;
  let bestJ = -Infinity;
  let tp = 0;
  let fp = 0;
  let k = 0;
  // Sweep the scores from high to low; after consuming a run of equal scores,
  // the cumulative counts are those of "score >= that value".
  while (k < order.length) {
    const s = scores[order[k]!]!;
    while (k < order.length && scores[order[k]!]! === s) {
      if (labels[order[k]!]! === 1) tp++;
      else fp++;
      k++;
    }
    if (pos === 0 || neg === 0) continue;
    const j = tp / pos - fp / neg;
    if (j > bestJ) {
      bestJ = j;
      best = s;
    }
  }
  return withYouden(thresholdMetrics(labels, scores, best));
}

export interface ClassificationMetrics extends ThresholdMetrics {
  auroc: number;
  auprc: number;
  brier: number;
  ece: number;
  n: number;
  positives: number;
}

/** Full classification metric set at a decision threshold (default 0.5). */
export function classificationMetrics(
  labels: readonly number[],
  scores: readonly number[],
  threshold = 0.5,
  eceBins = 10
): ClassificationMetrics {
  const t = thresholdMetrics(labels, scores, threshold);
  return {
    ...t,
    auroc: auroc(labels, scores),
    auprc: auprc(labels, scores),
    brier: brierScore(labels, scores),
    ece: expectedCalibrationError(labels, scores, eceBins),
    n: labels.length,
    positives: labels.reduce((s, v) => s + (v === 1 ? 1 : 0), 0),
  };
}
