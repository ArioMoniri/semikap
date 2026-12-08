/**
 * Metrics checked against reference implementations.
 *
 * The expected numbers were computed once in a scratch Python venv and are
 * hard-coded here, so the test needs no Python:
 *  - classification: scikit-learn 1.9.1 (`roc_auc_score`, `average_precision_score`,
 *    `brier_score_loss`, `confusion_matrix`, `precision_recall_fscore_support`,
 *    `roc_curve`, `calibration_curve`), NumPy 2.5.3.
 *
 * Each block names the call that produced its numbers.
 */

import { describe, expect, it } from 'vitest';
import {
  auprc,
  auroc,
  brierScore,
  expectedCalibrationError,
  thresholdMetrics,
  thresholdTable,
  youdenOptimal,
} from '../src/lib/metrics/classification';

// 40 cases, 18 positive, with tied scores (0.55 and 0.67 occur twice, across classes).
const LABELS = [
  1, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0,
];
const SCORES = [
  0.91, 0.12, 0.67, 0.55, 0.33, 0.08, 0.72, 0.47, 0.88, 0.21, 0.55, 0.63, 0.18, 0.39, 0.97, 0.44, 0.27, 0.81, 0.62, 0.05,
  0.74, 0.36, 0.29, 0.58, 0.71, 0.49, 0.86, 0.14, 0.42, 0.67, 0.23, 0.52, 0.38, 0.31, 0.93, 0.17, 0.66, 0.45, 0.79, 0.26,
];

describe('classification metrics against scikit-learn 1.9.1', () => {
  it('AUROC = roc_auc_score', () => {
    expect(auroc(LABELS, SCORES)).toBeCloseTo(0.9103535353535354, 12);
  });

  it('AUPRC = average_precision_score (step-wise, no interpolation)', () => {
    expect(auprc(LABELS, SCORES)).toBeCloseTo(0.8994147123676111, 12);
  });

  it('Brier = brier_score_loss', () => {
    expect(brierScore(LABELS, SCORES)).toBeCloseTo(0.1368775, 12);
  });

  it('ECE over 10 equal-width bins = the calibration_curve bins weighted by bin size', () => {
    // NumPy: sum(|bin|/n * |mean(y in bin) - mean(p in bin)|), bins from
    // calibration_curve(y, p, n_bins=10, strategy="uniform"). No score lies on a bin edge,
    // where the two binning rules could differ.
    expect(expectedCalibrationError(LABELS, SCORES, 10)).toBeCloseTo(0.11575, 12);
  });

  it.each([
    // t, tp, fp, fn, tn, accuracy, sensitivity, specificity, ppv, npv, f1
    [0.3, 18, 11, 0, 11, 0.725, 1.0, 0.5, 0.6206896551724138, 1.0, 0.7659574468085106],
    [0.5, 14, 5, 4, 17, 0.775, 0.7777777777777778, 0.7727272727272727, 0.7368421052631579, 0.8095238095238095, 0.7567567567567568],
    [0.7, 9, 1, 9, 21, 0.75, 0.5, 0.9545454545454546, 0.9, 0.7, 0.6428571428571429],
  ])('threshold %s = confusion_matrix and precision_recall_fscore_support (score >= t is positive)', (t, tp, fp, fn, tn, acc, sens, spec, ppv, npv, f1) => {
    const m = thresholdMetrics(LABELS, SCORES, t);
    expect([m.tp, m.fp, m.fn, m.tn]).toEqual([tp, fp, fn, tn]);
    expect(m.accuracy).toBeCloseTo(acc, 12);
    expect(m.sensitivity).toBeCloseTo(sens, 12);
    expect(m.specificity).toBeCloseTo(spec, 12);
    expect(m.ppv).toBeCloseTo(ppv, 12);
    expect(m.npv).toBeCloseTo(npv, 12);
    expect(m.f1).toBeCloseTo(f1, 12);
  });

  it('Youden point = argmax(tpr - fpr) over roc_curve thresholds', () => {
    // roc_curve -> threshold 0.44, J 0.6717171717171717, tpr 0.9444444444444444, fpr 0.2727272727272727.
    const y = youdenOptimal(LABELS, SCORES);
    expect(y.threshold).toBe(0.44);
    expect(y.youdenJ).toBeCloseTo(0.6717171717171717, 12);
    expect(y.sensitivity).toBeCloseTo(0.9444444444444444, 12);
    expect(1 - y.specificity).toBeCloseTo(0.2727272727272727, 12);
  });
});

describe('thresholdTable', () => {
  it('has one row per threshold, in the order given, with Youden J', () => {
    const rows = thresholdTable(LABELS, SCORES, [0.7, 0.3, 0.5]);
    expect(rows.map((r) => r.threshold)).toEqual([0.7, 0.3, 0.5]);
    expect(rows[1]!.youdenJ).toBeCloseTo(1.0 + 0.5 - 1, 12);
    expect(rows[2]!.tp).toBe(14);
  });

  it('defaults to 0.1 to 0.9 in steps of 0.1', () => {
    const rows = thresholdTable(LABELS, SCORES);
    expect(rows.map((r) => r.threshold)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]);
  });

  it('rejects thresholds outside [0, 1]', () => {
    expect(() => thresholdTable(LABELS, SCORES, [1.5])).toThrow(/threshold/i);
  });

  it('Youden J is NaN when one class is absent', () => {
    const y = youdenOptimal([1, 1, 1], [0.2, 0.5, 0.9]);
    expect(Number.isNaN(y.youdenJ)).toBe(true);
  });
});

/**
 * Segmentation, from scratch Python scripts (SciPy 1.18.1, SimpleITK 2.5.8):
 *  - HD95 and ASSD: MONAI's `compute_hausdorff_distance(percentile=95)` and
 *    `compute_average_surface_distance(symmetric=True)` written out in SciPy (MONAI needs
 *    torch, which was not installed): edges = mask XOR `binary_erosion(mask)` (6-connected,
 *    border_value 0), distances from `distance_transform_edt(~edges_other, sampling=spacing)`
 *    at the edge voxels, `np.percentile` with linear interpolation.
 *  - Dice, Jaccard and volume similarity: `sitk.LabelOverlapMeasuresImageFilter`. SimpleITK's
 *    volume similarity is 2(|R| − |P|)/(|R| + |P|); ours is 1 − |P − R|/(P + R), i.e.
 *    1 − |sitk|/2.
 *  - Bland-Altman: NumPy mean and `std(ddof=1)`; Pearson: `scipy.stats.pearsonr`.
 */
describe('segmentation metrics against MONAI (in SciPy) and SimpleITK', () => {
  const NX = 12;
  const NY = 10;
  const NZ = 6;
  const SPACING: [number, number, number] = [0.8, 1.1, 2.5];
  const ref = new Uint8Array(NX * NY * NZ);
  const pred = new Uint8Array(NX * NY * NZ);
  for (let z = 0; z < NZ; z++) {
    for (let y = 0; y < NY; y++) {
      for (let x = 0; x < NX; x++) {
        const i = z * NX * NY + y * NX + x;
        ref[i] = (x - 6) ** 2 + (y - 5) ** 2 + 4 * (z - 3) ** 2 <= 16 ? 1 : 0;
        pred[i] = x >= 3 && x <= 9 && y >= 2 && y <= 7 && z >= 1 && z <= 4 ? 1 : 0;
      }
    }
  }
  pred[5 * NX * NY + 9 * NX + 11] = 1; // stray voxel in the far corner

  it('matches every reference number', async () => {
    const { segmentationMetrics } = await import('../src/lib/metrics/segmentation');
    const m = segmentationMetrics(ref, pred, [NX, NY, NZ], SPACING, 1);
    expect(m.refVoxels).toBe(125);
    expect(m.predVoxels).toBe(169);
    expect(m.hd95Mm).toBeCloseTo(2.6248809496813377, 10);
    expect(m.assdMm).toBeCloseTo(0.7032194581110427, 10);
    expect(m.dice).toBeCloseTo(0.7414965986394557, 8);
    expect(m.iou).toBeCloseTo(0.5891891891891892, 8);
    expect(m.volumetricSimilarity).toBeCloseTo(1 - Math.abs(-0.29931972789115646) / 2, 8);
    expect(m.volumeDiffMl).toBeCloseTo(0.0968, 10);
    expect(m.refVolumeMl).toBeCloseTo(125 * 0.0022, 10);
    expect(m.predVolumeMl).toBeCloseTo(169 * 0.0022, 10);
  });

  it('Bland-Altman and Pearson on volumes in mL', async () => {
    const { blandAltman, pearson } = await import('../src/lib/plots/agreement');
    const refs = [12.4, 30.1, 7.9, 55.0, 21.3];
    const preds = [13.0, 28.7, 9.1, 57.2, 20.1];
    const pairs = refs.map((r, i) => ({ ref: r, pred: preds[i]! }));
    const ba = blandAltman(pairs);
    expect(ba.bias).toBeCloseTo(0.28, 12);
    expect(ba.sdDiff).toBeCloseTo(1.5530614926653754, 12);
    expect(ba.loaLow).toBeCloseTo(-2.7640005256241356, 12);
    expect(ba.loaHigh).toBeCloseTo(3.324000525624136, 12);
    expect(pearson(pairs)).toBeCloseTo(0.9970080581440507, 12);
  });
});

/**
 * Detection, from an independent NumPy implementation (scratch script): per image,
 * predictions in descending score order take the unmatched reference with the highest
 * IoU >= 0.3; AP is `voc_ap(use_07_metric=False)` from the VOC devkit (py-faster-rcnn);
 * the FROC summary (CPM) is the mean sensitivity at 1/8, 1/4, 1/2, 1, 2, 4 and 8 false
 * positives per image, read with the step rule (best sensitivity at or below each rate,
 * the curve starting at 0 FP and sensitivity 0). Checked by hand from the operating
 * points: (0, 1/6) (0, 2/6) (0, 3/6) (0.25, 3/6) (0.5, 3/6) (0.75, 3/6) (0.75, 4/6)
 * (0.75, 5/6) (1, 5/6), so 0.5 at 1/8 to 1/2 and 5/6 from 1 on; CPM = (1.5 + 4·5/6)/7.
 */
describe('detection metrics against a NumPy reference', () => {
  const box = (caseId: string, x: number, y: number, w: number, h: number, score?: number) => ({
    caseId,
    x,
    y,
    w,
    h,
    ...(score === undefined ? {} : { score }),
  });
  const refs = [
    box('a', 10, 10, 20, 20),
    box('a', 60, 60, 10, 10),
    box('b', 5, 5, 30, 30),
    box('c', 40, 40, 15, 15),
    box('c', 80, 10, 10, 10),
    box('c', 0, 0, 8, 8),
  ];
  const preds = [
    box('a', 12, 11, 20, 20, 0.95),
    box('a', 61, 59, 10, 10, 0.4),
    box('a', 30, 70, 10, 10, 0.55),
    box('b', 5, 6, 28, 30, 0.85),
    box('b', 50, 50, 5, 5, 0.2),
    box('c', 42, 41, 15, 15, 0.7),
    box('c', 79, 12, 10, 10, 0.35),
    box('c', 100, 100, 5, 5, 0.6),
    box('d', 20, 20, 10, 10, 0.5),
  ];

  it('TP/FP/FN, lesion sensitivity, FP per image, AP, localisation error and CPM', async () => {
    const { detectionMetrics, frocSummary } = await import('../src/lib/metrics/detection');
    const r = detectionMetrics(preds, refs, ['a', 'b', 'c', 'd'], 0.3);
    expect([r.tp, r.fp, r.fn]).toEqual([5, 4, 1]);
    expect(r.lesionSensitivity).toBeCloseTo(0.8333333333333334, 12);
    expect(r.fpPerImage).toBeCloseTo(1.0, 12);
    expect(r.meanAp).toBeCloseTo(0.7083333333333334, 12);
    expect(r.localizationErrorMean).toBeCloseTo(1.9073262114491119, 12);
    expect(r.missed).toEqual([refs[5]]);
    const f = frocSummary(r.froc);
    expect(f.rates).toEqual([0.125, 0.25, 0.5, 1, 2, 4, 8]);
    expect(f.sensitivities.map((v) => Number(v.toFixed(12)))).toEqual([0.5, 0.5, 0.5, 0.833333333333, 0.833333333333, 0.833333333333, 0.833333333333]);
    expect(f.cpm).toBeCloseTo(0.6904761904761905, 12);
  });

  it('frocSummary of an empty curve is NaN', async () => {
    const { frocSummary } = await import('../src/lib/metrics/detection');
    expect(Number.isNaN(frocSummary([]).cpm)).toBe(true);
  });
});

describe('youdenOptimal input checks', () => {
  /**
   * Run youdenOptimal in a worker thread that is killed after `ms`: a synchronous
   * infinite loop cannot be stopped by a test timeout in the same thread.
   */
  async function youdenInWorker(labels: number[], scores: number[], ms = 3000): Promise<{ error?: string; timedOut?: boolean }> {
    const { readFileSync } = await import('node:fs');
    const { stripTypeScriptTypes } = (await import('node:module')) as unknown as { stripTypeScriptTypes(code: string): string };
    const { Worker } = await import('node:worker_threads');
    // classification.ts has no imports, so with its types stripped it runs as an ES module on its own.
    const code =
      `${stripTypeScriptTypes(readFileSync('src/lib/metrics/classification.ts', 'utf8'))}\n` +
      `import { parentPort, workerData } from 'node:worker_threads';\n` +
      `try { youdenOptimal(workerData.labels, workerData.scores); parentPort.postMessage({}); }\n` +
      `catch (e) { parentPort.postMessage({ error: e.message }); }`;
    const w = new Worker(new URL(`data:text/javascript,${encodeURIComponent(code)}`), { workerData: { labels, scores } });
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve({ timedOut: true }), ms);
        w.once('message', (m: { error?: string }) => {
          clearTimeout(timer);
          resolve(m);
        });
        w.once('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
      });
    } finally {
      await w.terminate();
    }
  }

  it('rejects a NaN score instead of looping forever', async () => {
    const out = await youdenInWorker([1, 0, 1, 0], [0.9, NaN, 0.4, 0.1]);
    expect(out.timedOut).toBeUndefined();
    expect(out.error).toMatch(/finite/);
  }, 10_000);

  it('rejects labels other than 0 and 1, and infinite scores', () => {
    expect(() => youdenOptimal([1, 2, 0], [0.9, 0.5, 0.1])).toThrow(/0 or 1/);
    expect(() => youdenOptimal([1, 0], [Infinity, 0.1])).toThrow(/finite/);
    expect(() => thresholdTable([1, 0], [NaN, 0.1])).toThrow(/finite/);
  });
});
