import { describe, expect, it } from 'vitest';
import type { Box } from '../src/lib/datasets/boxes';
import { detectionMetrics, iouBox } from '../src/lib/metrics/detection';

const b = (caseId: string, x: number, y: number, w: number, h: number, score?: number): Box => ({
  caseId,
  x,
  y,
  w,
  h,
  ...(score === undefined ? {} : { score }),
});

describe('iouBox', () => {
  it('two half-overlapping unit boxes → IoU = 1/3', () => {
    // a=[0,1]x[0,1], b=[0.5,1.5]x[0,1]: inter = 0.5*1 = 0.5, union = 1+1-0.5 = 1.5.
    const a = b('c', 0, 0, 1, 1);
    const c = b('c', 0.5, 0, 1, 1);
    expect(iouBox(a, c)).toBeCloseTo(1 / 3, 12);
  });

  it('identical boxes → IoU = 1', () => {
    expect(iouBox(b('c', 2, 3, 4, 5), b('c', 2, 3, 4, 5))).toBe(1);
  });

  it('disjoint boxes → 0', () => {
    expect(iouBox(b('c', 0, 0, 1, 1), b('c', 5, 5, 1, 1))).toBe(0);
  });

  it('edge-touching (no area overlap) → 0', () => {
    expect(iouBox(b('c', 0, 0, 1, 1), b('c', 1, 0, 1, 1))).toBe(0);
  });

  it('3-D IoU uses z & d when both boxes carry them', () => {
    // Two unit cubes half-overlapping along x only: inter = 0.5, union = 1+1-0.5 = 1.5.
    const a: Box = { caseId: 'c', x: 0, y: 0, z: 0, w: 1, h: 1, d: 1 };
    const c: Box = { caseId: 'c', x: 0.5, y: 0, z: 0, w: 1, h: 1, d: 1 };
    expect(iouBox(a, c)).toBeCloseTo(1 / 3, 12);
  });

  it('falls back to 2-D when only one box is 3-D', () => {
    const a: Box = { caseId: 'c', x: 0, y: 0, z: 0, w: 1, h: 1, d: 1 };
    const c: Box = { caseId: 'c', x: 0, y: 0, w: 1, h: 1 }; // no z/d
    expect(iouBox(a, c)).toBe(1); // identical footprints → 2-D IoU = 1
  });
});

describe('detectionMetrics', () => {
  it('two perfectly-matched boxes over two cases → sensitivity 1, fp 0, ap 1', () => {
    const preds = [b('c1', 0, 0, 10, 10, 0.9), b('c2', 0, 0, 10, 10, 0.8)];
    const refs = [b('c1', 0, 0, 10, 10), b('c2', 0, 0, 10, 10)];
    const r = detectionMetrics(preds, refs, ['c1', 'c2']);
    expect(r.tp).toBe(2);
    expect(r.fp).toBe(0);
    expect(r.fn).toBe(0);
    expect(r.lesionSensitivity).toBe(1);
    expect(r.fpPerImage).toBe(0);
    expect(r.meanAp).toBeCloseTo(1, 12);
    expect(r.localizationErrorMean).toBe(0);
  });

  it('a spurious high-score box → fpPerImage > 0', () => {
    const preds = [
      b('c1', 0, 0, 10, 10, 0.9),
      b('c2', 0, 0, 10, 10, 0.8),
      b('c2', 90, 90, 5, 5, 0.99), // matches nothing
    ];
    const refs = [b('c1', 0, 0, 10, 10), b('c2', 0, 0, 10, 10)];
    const r = detectionMetrics(preds, refs, ['c1', 'c2']);
    expect(r.tp).toBe(2);
    expect(r.fp).toBe(1);
    expect(r.fpPerImage).toBeGreaterThan(0);
    expect(r.fpPerImage).toBe(0.5); // 1 FP over 2 images
    expect(r.lesionSensitivity).toBe(1);
  });

  it('a missed reference → sensitivity 0.5', () => {
    // Two refs in c1, only one predicted.
    const preds = [b('c1', 0, 0, 10, 10, 0.9)];
    const refs = [b('c1', 0, 0, 10, 10), b('c1', 50, 50, 10, 10)];
    const r = detectionMetrics(preds, refs, ['c1']);
    expect(r.tp).toBe(1);
    expect(r.fn).toBe(1);
    expect(r.fp).toBe(0);
    expect(r.lesionSensitivity).toBe(0.5);
  });

  it('localization error = center distance for an offset TP', () => {
    // Pred shifted (+3,+4) but still overlapping enough to match at IoU 0.3.
    const pred = b('c1', 3, 4, 10, 10, 0.9); // IoU with ref = 42 / (100+100-42) ≈ 0.266... too low
    // Use a smaller offset so it still matches.
    const predClose = b('c1', 1, 0, 10, 10, 0.9); // inter=9*10=90, union=110, IoU≈0.818
    const refs = [b('c1', 0, 0, 10, 10)];
    const r = detectionMetrics([predClose], refs, ['c1']);
    expect(r.tp).toBe(1);
    expect(r.localizationErrorMean).toBeCloseTo(1, 12); // centers differ by (1,0)
    void pred;
  });

  it('no references → sensitivity not estimable (NaN), the rest zeros', () => {
    const r = detectionMetrics([b('c1', 0, 0, 10, 10, 0.9)], [], ['c1']);
    expect(r.tp).toBe(0);
    expect(r.fn).toBe(0);
    expect(r.fp).toBe(1);
    expect(r.lesionSensitivity).toBeNaN();
    expect(r.meanAp).toBe(0);
    expect(r.localizationErrorMean).toBe(0);
    expect(r.fpPerImage).toBe(1);
  });

  it('FROC is ascending in fpPerImage and spans full recall at threshold 0', () => {
    const preds = [
      b('c1', 0, 0, 10, 10, 0.9),
      b('c2', 0, 0, 10, 10, 0.4),
      b('c1', 80, 80, 5, 5, 0.6), // FP
    ];
    const refs = [b('c1', 0, 0, 10, 10), b('c2', 0, 0, 10, 10)];
    const r = detectionMetrics(preds, refs, ['c1', 'c2']);
    // ascending fpPerImage
    for (let i = 1; i < r.froc.length; i++) {
      expect(r.froc[i]!.fpPerImage).toBeGreaterThanOrEqual(r.froc[i - 1]!.fpPerImage);
    }
    // last point (threshold 0) counts all preds → full sensitivity here (both refs found).
    const last = r.froc[r.froc.length - 1]!;
    expect(last.scoreThreshold).toBe(0);
    expect(last.sensitivity).toBe(1);
    expect(last.fpPerImage).toBe(0.5);
  });

  it('mean AP degrades when a false positive outranks a true positive', () => {
    // c1: FP score 0.9, TP score 0.5. Only one ref.
    const preds = [b('c1', 80, 80, 5, 5, 0.9), b('c1', 0, 0, 10, 10, 0.5)];
    const refs = [b('c1', 0, 0, 10, 10)];
    const r = detectionMetrics(preds, refs, ['c1']);
    expect(r.tp).toBe(1);
    expect(r.fp).toBe(1);
    // PR curve: after FP → prec 0, rec 0; after TP → prec 0.5, rec 1.
    // All-points AP = 0.5.
    expect(r.meanAp).toBeCloseTo(0.5, 12);
  });
});

describe('frocSummary', () => {
  it('starts the curve at (0 FP, 0 sensitivity) and reads it with the step rule', async () => {
    const { frocSummary } = await import('../src/lib/metrics/detection');
    // One image, one lesion: a false positive at 0.9 and the true positive at 0.8.
    const r = detectionMetrics([b('a', 50, 50, 5, 5, 0.9), b('a', 0, 0, 10, 10, 0.8)], [b('a', 0, 0, 10, 10)], ['a']);
    const f = frocSummary(r.froc);
    // Below 1 FP per image no threshold detects the lesion; at 1 and above it is found.
    expect(f.sensitivities).toEqual([0, 0, 0, 1, 1, 1, 1]);
    expect(f.cpm).toBeCloseTo(4 / 7, 12);
    expect(f.cpm).not.toBe(1);
  });

  it('uses the best sensitivity reached at or below each rate', async () => {
    const { frocSummary } = await import('../src/lib/metrics/detection');
    const froc = [
      { scoreThreshold: 0.9, sensitivity: 0.5, fpPerImage: 0.1 },
      { scoreThreshold: 0.5, sensitivity: 0.75, fpPerImage: 0.3 },
      { scoreThreshold: 0, sensitivity: 1, fpPerImage: 3 },
    ];
    expect(frocSummary(froc).sensitivities).toEqual([0.5, 0.5, 0.75, 0.75, 0.75, 1, 1]);
  });
});

describe('detectionMetrics: lesions in cases not listed', () => {
  it('counts them as missed false negatives', () => {
    const refs = [b('a', 0, 0, 10, 10), b('z', 0, 0, 10, 10)];
    const r = detectionMetrics([b('a', 0, 0, 10, 10, 0.9), b('z', 0, 0, 10, 10, 0.9)], refs, ['a']);
    expect([r.tp, r.fp, r.fn]).toEqual([1, 0, 1]);
    expect(r.missed).toEqual([refs[1]]);
    expect(r.lesionSensitivity).toBe(0.5);
    expect(r.froc.at(-1)!.sensitivity).toBe(0.5);
  });
});

describe('missedLesionsAt', () => {
  it('lists the lesions not found at a score threshold', async () => {
    const { missedLesionsAt } = await import('../src/lib/metrics/detection');
    const refs = [b('a', 0, 0, 10, 10), b('a', 50, 50, 10, 10), b('b', 0, 0, 10, 10)];
    const r = detectionMetrics([b('a', 0, 0, 10, 10, 0.9), b('a', 50, 50, 10, 10, 0.4)], refs, ['a', 'b']);
    expect(missedLesionsAt(r, 0)).toEqual([refs[2]]);
    expect(missedLesionsAt(r, 0.5)).toEqual([refs[1], refs[2]]);
    expect(missedLesionsAt(r, 0.95)).toEqual(refs);
    expect(r.missed).toEqual(missedLesionsAt(r, 0));
  });
});
