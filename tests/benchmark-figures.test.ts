import { describe, expect, it } from 'vitest';
import {
  bootstrapRanks,
  covariatePoints,
  availableCovariates,
  kendallW,
  kruskalWallis,
  lesionStrips,
  minDetectableDiff,
  nemenyiCliques,
  nForDelta,
  pairedTPower,
  postprocessComparison,
  powerAnalysis,
  runtimeGroups,
  segRecords,
  spearman,
  tQuantile,
  tumourInclusionPoints,
  crossDatasetFigures,
} from '../src/lib/benchmark/figures';
import { setPngDpi } from '../src/lib/ui/figure-export';
import { crc32 } from '../src/lib/export/zip';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { SegMetrics } from '../src/lib/metrics/segmentation';

// Ported from the released line (v0.16.2, tests/benchmark-figures.test.ts): the statistics behind
// the Many models figures, checked against R / scipy values in the comments, and the record →
// figure-data helpers on made-up records. Changed with the port: model names, colours and the †
// marker are gone (no catalogue on this line), one record counts per dataset, model and case (the
// latest), and no dataset is paired with its own post-processed copy across datasets.

describe('rank uncertainty + concordance', () => {
  const values = [
    [0.9, 0.8, 0.7],
    [0.91, 0.85, 0.6],
    [0.7, 0.9, 0.65],
    [0.95, 0.8, 0.75],
    [0.88, 0.86, 0.87],
  ];
  it('bootstrap ranks are deterministic for a fixed seed and bracket the observed rank', () => {
    const a = bootstrapRanks(values, true, 500, 7);
    const b = bootstrapRanks(values, true, 500, 7);
    expect(a).toEqual(b);
    expect(a.observed).toEqual([1, 2, 3]);
    for (let j = 0; j < 3; j++) {
      expect(a.lo[j]!).toBeLessThanOrEqual(a.observed[j]!);
      expect(a.hi[j]!).toBeGreaterThanOrEqual(a.observed[j]!);
      expect(a.freq[j]!.reduce((s, v) => s + v, 0)).toBeCloseTo(1, 9);
    }
    expect(bootstrapRanks(values, true, 500, 8)).not.toEqual(a);
    // lower-is-better flips the ranking
    expect(bootstrapRanks(values, false, 10).observed).toEqual([3, 2, 1]);
  });
  it("Kendall's W: 1 for perfect agreement, known textbook value otherwise", () => {
    expect(kendallW([[3, 2, 1], [3, 2, 1], [3, 2, 1]], true)).toBeCloseTo(1, 12);
    // 3 raters × 4 objects, ranks [1,2,3,4] [2,3,1,4] [1,3,4,2] → sums 4, 8, 8, 10, S = 19, W = 12·19 / (9·60) = 0.4222
    expect(kendallW([[-1, -2, -3, -4], [-2, -3, -1, -4], [-1, -3, -3.5, -2.5]], true)).toBeCloseTo((12 * 19) / (9 * 60), 10);
  });
});

describe('Demšar critical-difference cliques', () => {
  it('groups consecutive models whose rank span ≤ CD, maximal groups only', () => {
    expect(nemenyiCliques([1, 1.5, 2.2, 4, 4.3, 6], 1.3)).toEqual([
      [0, 2],
      [3, 4],
    ]);
    expect(nemenyiCliques([1, 2, 3, 4], 1.5)).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
    expect(nemenyiCliques([1, 5, 9], 1)).toEqual([]);
    expect(nemenyiCliques([1, 2, 3], 5)).toEqual([[0, 2]]);
  });
});

describe('power (paired t, noncentral)', () => {
  it('t quantile matches tables', () => {
    expect(tQuantile(0.975, 9)).toBeCloseTo(2.262157, 4);
    expect(tQuantile(0.975, 1000)).toBeCloseTo(1.962339, 3);
  });
  it('matches pwr.t.test(n = 20, d = 0.5, type = "paired") = 0.5645', () => {
    expect(pairedTPower(0.5, 1, 20, 0.05)).toBeCloseTo(0.5645, 3);
    expect(pairedTPower(0.8, 1, 15, 0.05)).toBeCloseTo(0.8213, 2); // pwr: 0.8213
  });
  it('MDD and n-for-Δ are inverse of each other', () => {
    const sd = 0.02;
    const alpha = 0.05 / 45;
    const n = nForDelta(0.01, sd, alpha);
    expect(pairedTPower(0.01, sd, n, alpha)).toBeGreaterThanOrEqual(0.8);
    expect(pairedTPower(0.01, sd, n - 1, alpha)).toBeLessThan(0.8);
    expect(minDetectableDiff(sd, n, alpha)).toBeLessThanOrEqual(0.01 + 1e-9);
  });
  it('MDD scales linearly with the SD (same bisection as on the raw SD)', () => {
    const alpha = 0.05 / 45;
    // reference: the plain bisection on the given SD
    const ref = (sd: number, n: number) => {
      let lo = 0;
      let hi = 50 * sd;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (pairedTPower(mid, sd, n, alpha) < 0.8) lo = mid;
        else hi = mid;
      }
      return hi;
    };
    for (const [sd, n] of [
      [0.02, 50],
      [0.137, 82],
      [7.5, 10],
      [0.001, 3],
    ] as const) {
      expect(minDetectableDiff(sd, n, alpha)).toBeCloseTo(ref(sd, n), 12);
      expect(minDetectableDiff(sd, n, alpha) / sd).toBeCloseTo(minDetectableDiff(1, n, alpha), 12);
    }
    expect(minDetectableDiff(0, 10, alpha)).toBeNaN();
    expect(minDetectableDiff(1, 1, alpha)).toBeNaN();
  });
  it('powerAnalysis over many same-shape matrices stays fast (report re-renders)', () => {
    const t0 = performance.now();
    for (let d = 0; d < 12; d++) {
      const v = Array.from({ length: 50 + d }, (_, i) => Array.from({ length: 10 }, (_, j) => 0.9 + (((i * 7 + j * 3 + d) % 11) - 5) * 0.003 * (1 + d)));
      expect(powerAnalysis(v)!.curve.length).toBeGreaterThan(10);
    }
    // was ≈ 3 s (40 bisection steps × 400-point integration per curve point, per SD, per dataset)
    expect(performance.now() - t0).toBeLessThan(1500);
  });
  it('powerAnalysis summarises pairwise SDs with Bonferroni α', () => {
    const v = Array.from({ length: 10 }, (_, i) => [0.9 + (i % 3) * 0.01, 0.9 + (i % 2) * 0.02, 0.85 + (i % 4) * 0.01]);
    const pa = powerAnalysis(v)!;
    expect(pa.pairs).toBe(3);
    expect(pa.alpha).toBeCloseTo(0.05 / 3, 12);
    expect(pa.sdQ25).toBeLessThanOrEqual(pa.sdMedian);
    expect(pa.curve.some((c) => c.n === 10)).toBe(true);
    const c = pa.curve;
    for (let i = 1; i < c.length; i++) expect(c[i]!.mdd).toBeLessThanOrEqual(c[i - 1]!.mdd + 1e-9);
  });
});

describe('association tests', () => {
  it('Spearman ρ on a monotone pair = 1, reversed = −1', () => {
    expect(spearman([1, 2, 3, 4, 5], [2, 4, 8, 16, 32]).rho).toBeCloseTo(1, 12);
    expect(spearman([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]).rho).toBeCloseTo(-1, 12);
    const s = spearman([1, 2, 3, 4, 5, 6, 7, 8], [2, 1, 4, 3, 6, 5, 8, 7]);
    expect(s.rho).toBeCloseTo(0.9048, 3); // scipy.stats.spearmanr
    expect(s.p).toBeCloseTo(0.002, 3);
  });
  it('Kruskal–Wallis matches scipy (H = 7.2, p ≈ 0.0273)', () => {
    const r = kruskalWallis([
      [1, 2, 3],
      [4, 5, 6],
      [7, 8, 9],
    ]);
    expect(r.h).toBeCloseTo(7.2, 6);
    expect(r.p).toBeCloseTo(0.0273, 3);
  });
});

describe('record → figure data', () => {
  function seg(label: number, dice: number, extra: Partial<SegMetrics> = {}): SegMetrics {
    return { label, dice, iou: dice, precision: dice, recall: dice, f1: dice, tp: 0, fp: 0, fn: 0, refVoxels: 0, predVoxels: 0, volumeDiffMl: 0, volumetricSimilarity: 1, hd95Mm: 10, assdMm: 1, ...extra };
  }
  let seq = 0;
  function rec(p: { model: string; caseId: string; dataset?: string; segs: SegMetrics[]; post?: string[]; inferMs?: number; extra?: Partial<BenchmarkRecord> }): BenchmarkRecord {
    return {
      schema: 'tamias.benchmark.v1',
      id: `r${seq++}`,
      profileId: 'p',
      datasetName: p.dataset ?? 'hcc-tace-seg',
      task: 'segmentation',
      model: { name: p.model, version: '1.0.0', sha256: 'x' },
      case: { caseId: p.caseId, imageName: p.caseId, meta: { sliceThicknessMm: p.caseId.endsWith('1') ? 1 : 5 } },
      runtime: { provider: 'cpu', inferMs: p.inferMs ?? 1000, totalMs: 1000 },
      segmentation: p.segs,
      labelGroups: 'liver-tumour',
      ...(p.post ? { postprocess: p.post } : {}),
      createdAt: '',
      appVersion: 't',
      ...p.extra,
    };
  }
  const recs: BenchmarkRecord[] = [];
  for (const [m, base] of [
    ['UNet', 0.9],
    ['nnU-Net', 0.95],
  ] as const)
    for (let c = 1; c <= 4; c++) {
      const ref = 1500 + c * 100;
      const pred = ref + (m === 'nnU-Net' ? 10 : -50) * c;
      recs.push(
        rec({
          model: m,
          caseId: `case-${c}`,
          segs: [seg(1, base - c * 0.02, { refVolumeMl: ref, predVolumeMl: pred, hd95Mm: c * 20 }), ...(m === 'nnU-Net' ? [seg(2, 0.6, { refVolumeMl: c * 10, predVolumeMl: c * 9 })] : [])],
          inferMs: c * 1000,
          extra: {
            tumourInclusion: m === 'nnU-Net' ? 1 : 0.2 * c,
            ...(m === 'nnU-Net'
              ? { lesions: { minVolumeMl: 0.5, refLesions: 2, tp: 1, fn: 1, fpComponents: 0, refComponents: [{ volumeMl: 12, detected: true }, { volumeMl: 0.8, detected: false }, { volumeMl: 0.1, detected: false }] } }
              : {}),
          },
        })
      );
      recs.push(rec({ model: m, caseId: `case-${c}`, post: ['lcc'], segs: [seg(1, base - c * 0.02 + 0.01, { hd95Mm: c * 10 })] }));
    }

  it('one record per dataset, model and case: a re-run replaces the earlier one', () => {
    const again = rec({ model: 'UNet', caseId: 'case-1', segs: [seg(1, 0.5)] });
    const s = segRecords([...recs, again]);
    expect(s).toHaveLength(recs.length);
    expect(s.find((r) => r.model.name === 'UNet' && r.case.caseId === 'case-1' && !r.postprocess)).toBe(again);
  });
  it('tumour inclusion points carry whole-liver Dice (liver/tumour records only)', () => {
    const pts = tumourInclusionPoints(recs);
    expect(pts).toHaveLength(8);
    const u3 = pts.find((p) => p.model === 'UNet@1.0.0' && p.caseId === 'case-3')!;
    expect(u3.inclusion).toBeCloseTo(0.6, 9);
    expect(u3.dice).toBeCloseTo(0.84, 9);
    expect(tumourInclusionPoints(recs.map(({ labelGroups: _g, ...r }) => r))).toEqual([]);
  });
  it('lesion strips expose every reference component and flag unscored ones', () => {
    const s = lesionStrips(recs);
    expect(s).toHaveLength(1);
    expect(s[0]!.lesions).toHaveLength(12);
    expect(s[0]!.lesions.filter((l) => !l.scored)).toHaveLength(4);
    expect(s[0]!.tp).toBe(4);
    expect(s[0]!.refLesions).toBe(8);
  });
  it('post-processing comparison pairs raw vs variant per model (exact signed-rank p)', () => {
    const b = postprocessComparison(recs, 1, 'hd95Mm');
    expect(b).toHaveLength(1);
    expect(b[0]!.variants).toEqual(['lcc']);
    const row = b[0]!.rows.find((r) => r.model === 'nnU-Net@1.0.0')!;
    expect(row.raw).toBe(50);
    expect(row.variants[0]!.median).toBe(25);
    expect(row.variants[0]!.n).toBe(4);
    // Differences −10, −20, −30, −40: all negative, exact two-sided p = 2/2^4.
    expect(row.variants[0]!.p).toBeCloseTo(0.125, 12);
  });
  it('runtime groups one inference per case (variants share it)', () => {
    const g = runtimeGroups(recs);
    expect(g).toHaveLength(2);
    expect(g.every((x) => x.seconds.length === 4)).toBe(true);
    expect(g[0]!.seconds.map((x) => x.s).sort()).toEqual([1, 2, 3, 4]);
  });
  it('covariates: the case attributes that vary and the reference volume of the label', () => {
    const cov = availableCovariates(recs, 1);
    expect(cov.map((c) => c.id)).toEqual(['refMl', 'meta.sliceThicknessMm']);
    const pts = covariatePoints(recs, cov.find((c) => c.id === 'meta.sliceThicknessMm')!, 1, 'dice');
    expect(pts.length).toBe(16);
    expect(new Set(pts.map((p) => p.x))).toEqual(new Set([1, 5]));
    // Dates and station names are never offered as covariates.
    const dated = recs.map((r, i) => ({ ...r, case: { ...r.case, meta: { studyDate: `2020010${i % 9}`, stationName: `st${i}` } } }));
    expect(availableCovariates(dated, 2).map((c) => c.id)).toEqual(['refMl']);
  });
  it('across datasets: raw datasets pair with raw ones; a dataset never with its own post-processed copy', () => {
    const other = recs.map((r) => ({ ...r, id: `${r.id}b`, datasetName: 'msd-task03-liver' }));
    const f = crossDatasetFigures([...recs, ...other], { label: 1, metric: 'dice', datasets: ['hcc-tace-seg', 'hcc-tace-seg [lcc]', 'msd-task03-liver', 'msd-task03-liver [lcc]'] });
    expect(f.map((x) => x.pair)).toEqual([
      ['hcc-tace-seg', 'msd-task03-liver'],
      ['hcc-tace-seg [lcc]', 'msd-task03-liver [lcc]'],
    ]);
    expect(f[0]!.rows.map((r) => r.model)).toEqual(['UNet@1.0.0', 'nnU-Net@1.0.0']);
  });
});

describe('PNG dpi tag', () => {
  it('inserts a 300-dpi pHYs chunk after IHDR (replacing one already there)', () => {
    const chunk = (type: string, data: number[]) => {
      const b = new Uint8Array(12 + data.length);
      const dv = new DataView(b.buffer);
      dv.setUint32(0, data.length);
      b.set([...type].map((c) => c.charCodeAt(0)), 4);
      b.set(data, 8);
      dv.setUint32(8 + data.length, crc32(b.subarray(4, 8 + data.length)));
      return [...b];
    };
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunk('IHDR', new Array(13).fill(0)), ...chunk('pHYs', new Array(9).fill(1)), ...chunk('IEND', [])]);
    const out = setPngDpi(png, 300);
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    const at = 8 + 25;
    expect(String.fromCharCode(...out.subarray(at + 4, at + 8))).toBe('pHYs');
    expect(dv.getUint32(at + 8)).toBe(Math.round(300 / 0.0254));
    expect(out[at + 16]).toBe(1);
    expect(dv.getUint32(at + 17)).toBe(crc32(out.subarray(at + 4, at + 17)));
    // One pHYs only; IEND last.
    expect(out.length).toBe(png.length);
    expect(String.fromCharCode(...out.subarray(out.length - 8, out.length - 4))).toBe('IEND');
  });
});
