/**
 * The finding matcher (#258, slice G2): match rules, greedy and
 * maximum-cardinality assignment, the grid index, ignore regions, the
 * operating point, the exam-positive-from-findings rule and per-case outcomes.
 *
 * External references (tests/fixtures/match/refs.json, written by
 * `python3 scripts/match_refs_g2.py`):
 * - IoU of boxes and greedy IoU matching: pycocotools 2.0.11 (mask.iou, COCOeval.evaluateImg).
 * - Maximum-cardinality matching and plain Hungarian: scipy.optimize.linear_sum_assignment (SciPy 1.18.1).
 * - Point in a dilated polygon (with holes, anisotropic µm per pixel): Shapely 2.2 distance and covers.
 * Real images: lung boxes on three slices of the shipped chest CT
 * (examples/real/chest_ct.nii.gz, via tests/fixtures/geometry/coco-chest-ct.json) and points and
 * tissue regions on the example colon slide (examples/pathology/colon_he_cptac_coad.jpg, via
 * tests/fixtures/geometry/geojson-colon.geojson). The hand-made boxes below are tiny numeric fixtures
 * with hand-computed answers (sprint-eval §2.6, sprint-patho-eval §4.2).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import type { Box } from '../src/lib/datasets/boxes';
import { readCoco } from '../src/lib/geometry/coco';
import { readGeoJson } from '../src/lib/geometry/geojson';
import {
  eligiblePairs,
  matchCase,
  matchCases,
  matchRule,
  pointPolygonDistance,
  type CaseOutcome,
  type MatchCaseInput,
  type MatchContext,
  type MatchRule,
} from '../src/lib/geometry/match';
import { runMatch } from '../src/lib/geometry/match-runner';
import { boxIou } from '../src/lib/geometry/shapes';
import type { Affine4x4, Box2D, Finding, ImageRef, Polygon, Shape } from '../src/lib/geometry/types';
import { detectionMetrics } from '../src/lib/metrics/detection';
import { hungarianMax } from '../src/lib/metrics/lesions';
import { draftPlan, type AnalysisPlan, type MatchingPlan } from '../src/lib/plan/plan';
import { PlanParameterError, strictPlan } from '../src/lib/plan/study';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const REFS = JSON.parse(readFileSync('tests/fixtures/match/refs.json', 'utf8')) as any;

const IMG: ImageRef = { kind: 'image-file', imageKey: 'img-1', dims: [256, 196] };
const SRC = { format: 'tamias-json' as const, fileSha256: '0'.repeat(64), index: 0 };
const box = (x0: number, y0: number, x1: number, y1: number): Box2D => ({ kind: 'box2d', x0, y0, x1, y1 });
const pt = (x: number, y: number): Shape => ({ kind: 'point', x, y });
const fnd = (id: string, shape: Shape, extra: Partial<Finding> = {}): Finding => ({ id, image: IMG, shape, product: 'A', version: '1', source: SRC, ...extra });
const ref = (id: string, shape: Shape, extra: Partial<Finding> = {}) => fnd(id, shape, { product: 'reference', ...extra });
const pad = (n: number) => String(n).padStart(3, '0');

const rule = (over: Partial<MatchRule> = {}): MatchRule => ({
  criterion: 'iou',
  threshold: 0.3,
  unit: 'ratio',
  assignment: 'greedy-score',
  duplicates: 'false-alarm',
  mpp: null,
  ignoreLabels: [],
  region: 'whole-image',
  operatingPoint: null,
  unitFromFindings: null,
  ...over,
});

const pairsOf = (o: CaseOutcome) => o.tp.map((p) => [p.pred, p.ref]).sort();

/** A seeded generator (mulberry32), so every random set is the same on every run. */
function rand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(xs: readonly T[], r: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

// ---------------------------------------------------------------------------
// External references: IoU, Hungarian, point in dilated polygon
// ---------------------------------------------------------------------------

describe('external references', () => {
  it('box IoU equals pycocotools mask.iou on 63 pairs', () => {
    for (const { a, b, iou } of REFS.iou as { a: number[]; b: number[]; iou: number }[]) {
      expect(boxIou(box(a[0]!, a[1]!, a[2]!, a[3]!), box(b[0]!, b[1]!, b[2]!, b[3]!))).toBeCloseTo(iou, 12);
    }
  });

  it('hungarianMax (exported from lesions.ts) gives scipy linear_sum_assignment’s assignment', () => {
    for (const { weights, pairs, total } of REFS.hungarian as { weights: number[][]; pairs: number[][]; total: number }[]) {
      const rows = weights.length;
      const cols = weights[0]!.length;
      const t = rows > cols;
      const got = hungarianMax(t ? cols : rows, t ? rows : cols, (i, j) => (t ? weights[j]![i]! : weights[i]![j]!)).map(([i, j]) => (t ? [j, i] : [i, j]));
      got.sort((x, y) => x[0]! - y[0]!);
      expect(got).toEqual(pairs);
      expect(got.reduce((s, [i, j]) => s + weights[i!]![j!]!, 0)).toBeCloseTo(total, 9);
    }
  });

  it('point to polygon distance on an anisotropic slide (0.25 × 0.5 µm/px, one hole) equals Shapely', () => {
    const a = REFS.anisotropic as { outer: number[][]; hole: number[][]; mppX: number; mppY: number; radiusUm: number; points: number[][]; distanceUm: number[]; hit: number[]; inside: number[] };
    const poly: Polygon = { kind: 'polygon', rings: [new Float32Array(a.outer.flat()), new Float32Array(a.hole.flat())] };
    a.points.forEach(([x, y], k) => {
      const d = pointPolygonDistance(x!, y!, poly.rings, a.mppX, a.mppY);
      expect(d, `point ${k}`).toBeCloseTo(a.distanceUm[k]!, 6);
      expect(d <= a.radiusUm ? 1 : 0, `point ${k}`).toBe(a.hit[k]);
      expect(d === 0 ? 1 : 0, `point ${k}`).toBe(a.inside[k]);
    });
  });
});

// ---------------------------------------------------------------------------
// The sprint fixtures (RE §2.6, PE §4.2)
// ---------------------------------------------------------------------------

describe('sprint-eval §2.6 fixtures', () => {
  // refs [0,0,10,10] and [6,0,10,10]; preds [3,0,10,10] s=.9 and [0,0,9,10] s=.8, all x, y, w, h.
  const c: MatchCaseInput = {
    caseId: 'c1',
    refs: [ref('r1', box(0, 0, 10, 10)), ref('r2', box(6, 0, 16, 10))],
    preds: [fnd('p1', box(3, 0, 13, 10), { score: 0.9 }), fnd('p2', box(0, 0, 9, 10), { score: 0.8 })],
  };

  it('greedy gives TP 1, FP 1, FN 1', () => {
    const o = matchCase(c, rule());
    expect(pairsOf(o)).toEqual([['p1', 'r1']]);
    expect([o.tp.length, o.fp.length, o.fn.length]).toEqual([1, 1, 1]);
    expect(o.fp).toEqual(['p2']);
    expect(o.fn).toEqual(['r2']);
    expect(o.tp[0]!.value).toBeCloseTo(70 / 130, 12);
  });

  it('maximum-cardinality gives TP 2, FP 0, FN 0', () => {
    const o = matchCase(c, rule({ assignment: 'max-cardinality' }));
    expect(pairsOf(o)).toEqual([['p1', 'r2'], ['p2', 'r1']]);
    expect([o.tp.length, o.fp.length, o.fn.length]).toEqual([2, 0, 0]);
  });

  it('centre-in-box: a centre exactly on the box edge counts (closed interval)', () => {
    const r = [ref('r1', box(0, 0, 10, 10))];
    const onEdge = matchCase({ caseId: 'c', refs: r, preds: [fnd('p1', box(8, 2, 12, 6), { score: 0.5 })] }, rule({ criterion: 'centre-in-box', threshold: 0, unit: 'px' }));
    expect(pairsOf(onEdge)).toEqual([['p1', 'r1']]);
    const corner = matchCase({ caseId: 'c', refs: r, preds: [fnd('p1', pt(10, 10), { score: 0.5 })] }, rule({ criterion: 'centre-in-box', threshold: 0, unit: 'px' }));
    expect(corner.tp).toHaveLength(1);
    const outside = matchCase({ caseId: 'c', refs: r, preds: [fnd('p1', pt(10.0001, 5), { score: 0.5 })] }, rule({ criterion: 'centre-in-box', threshold: 0, unit: 'px' }));
    expect(outside.tp).toHaveLength(0);
  });

  it('an empty image with no predictions has 0 false alarms and is still a case', () => {
    const all = matchCases([{ caseId: 'empty', refs: [], preds: [] }, c], rule());
    expect(all.cases.map((x) => x.caseId)).toEqual(['c1', 'empty']);
    expect(all.cases.find((x) => x.caseId === 'empty')).toMatchObject({ tp: [], fp: [], fn: [] });
    expect(all.totals.units).toBe(2);
    expect(all.totals.fp / all.totals.units).toBe(0.5);
  });

  it('no references at all: finding sensitivity is not estimable (NaN)', () => {
    const all = matchCases([{ caseId: 'a', refs: [], preds: [fnd('p1', box(0, 0, 1, 1), { score: 0.4 })] }], rule());
    expect(all.totals.findingSensitivity).toBeNaN();
    expect(all.totals.fp).toBe(1);
  });

  it('duplicates: false-alarm counts the extra box as a false alarm, ignore counts it as neither', () => {
    const d: MatchCaseInput = { caseId: 'd', refs: [ref('r1', box(0, 0, 10, 10))], preds: [fnd('p1', box(0, 0, 10, 10), { score: 0.9 }), fnd('p2', box(1, 0, 10, 10), { score: 0.8 })] };
    expect(matchCase(d, rule()).fp).toEqual(['p2']);
    const ig = matchCase(d, rule({ duplicates: 'ignore' }));
    expect(ig.fp).toEqual([]);
    expect(ig.duplicates).toEqual(['p2']);
    expect(ig.tp).toHaveLength(1);
  });
});

describe('sprint-patho-eval §4.2 fixtures', () => {
  it('pin: two 0.9 predictions, one exact and one offset (1, 1) px, one reference: the exact one matches in both orders', () => {
    const r = [ref('r1', box(100, 100, 120, 120))];
    // The offset prediction has the lower id, so an id-only rule would pick it: the IoU rule decides first.
    const exact = fnd('p2', box(100, 100, 120, 120), { score: 0.9 });
    const offset = fnd('p1', box(101, 101, 121, 121), { score: 0.9 });
    for (const preds of [[exact, offset], [offset, exact]]) {
      for (const assignment of ['greedy-score', 'max-cardinality'] as const) {
        const o = matchCase({ caseId: 'c', refs: r, preds }, rule({ assignment, threshold: 0.5 }));
        expect(pairsOf(o), assignment).toEqual([['p2', 'r1']]);
        expect(o.tp[0]!.value).toBe(1);
        expect(o.fp).toEqual(['p1']);
      }
    }
    // Same for points by distance: the closer one wins, whatever the order.
    const rp = [ref('r1', pt(50, 50))];
    const near = fnd('p2', pt(50, 50), { score: 0.9 });
    const far = fnd('p1', pt(51, 51), { score: 0.9 });
    for (const preds of [[near, far], [far, near]]) {
      const o = matchCase({ caseId: 'c', refs: rp, preds }, rule({ criterion: 'centre-distance', threshold: 3, unit: 'px' }));
      expect(pairsOf(o)).toEqual([['p2', 'r1']]);
    }
  });

  it('equal scores and equal IoU: the lower prediction id goes first, then the lower reference id', () => {
    const r = [ref('rB', box(0, 0, 10, 10)), ref('rA', box(0, 0, 10, 10))];
    const preds = [fnd('pB', box(0, 0, 10, 10), { score: 0.7 }), fnd('pA', box(0, 0, 10, 10), { score: 0.7 })];
    const o = matchCase({ caseId: 'c', refs: r, preds: [preds[0]!] }, rule());
    expect(pairsOf(o)).toEqual([['pB', 'rA']]);
    const both = matchCase({ caseId: 'c', refs: [r[0]!], preds }, rule());
    expect(pairsOf(both)).toEqual([['pA', 'rB']]);
  });

  it('reference objects labelled ignore or uncertain absorb matching predictions: neither TP nor FP, and never missed', () => {
    const c: MatchCaseInput = {
      caseId: 'c',
      refs: [ref('r1', box(0, 0, 10, 10)), ref('r2', box(50, 50, 60, 60), { label: 'uncertain' })],
      preds: [fnd('p1', box(0, 0, 10, 10), { score: 0.9 }), fnd('p2', box(50, 50, 60, 60), { score: 0.8 }), fnd('p3', box(90, 90, 99, 99), { score: 0.7 })],
    };
    const o = matchCase(c, rule({ ignoreLabels: ['ignore', 'uncertain'] }));
    expect(pairsOf(o)).toEqual([['p1', 'r1']]);
    expect(o.absorbed).toEqual(['p2']);
    expect(o.fp).toEqual(['p3']);
    expect(o.fn).toEqual([]);
    expect(o.ignoredRefs).toEqual(['r2']);
  });

  it('a reference to ignore never takes a prediction from a real reference', () => {
    const c: MatchCaseInput = {
      caseId: 'c',
      refs: [ref('r1', box(0, 0, 10, 10)), ref('r0', box(0, 0, 10, 10), { label: 'ignore' })],
      preds: [fnd('p1', box(0, 0, 10, 10), { score: 0.9 })],
    };
    expect(pairsOf(matchCase(c, rule({ ignoreLabels: ['ignore'] })))).toEqual([['p1', 'r1']]);
  });

  it('predictions and references outside the evaluated regions (partial annotation) are left out and listed', () => {
    const c: MatchCaseInput = {
      caseId: 'c',
      refs: [ref('r1', box(0, 0, 10, 10)), ref('r2', box(200, 0, 210, 10))],
      preds: [fnd('p1', box(0, 0, 10, 10), { score: 0.9 }), fnd('p2', box(150, 150, 160, 160), { score: 0.8 })],
    };
    const rois: MatchContext['rois'] = new Map([['img-1', [box(0, 0, 100, 100)]]]);
    const o = matchCase(c, rule({ region: 'annotated-rois' }), { rois });
    expect(pairsOf(o)).toEqual([['p1', 'r1']]);
    expect(o.fp).toEqual([]);
    expect(o.fn).toEqual([]);
    expect(o.outside).toEqual({ refs: ['r2'], preds: ['p2'] });
    expect(() => matchCase(c, rule({ region: 'annotated-rois' }), { rois: new Map() })).toThrow(/evaluated region/);
  });

  it('two predictions on one dilated region: one hit, the other a duplicate (CAMELYON style with duplicates ignore)', () => {
    const region: Polygon = { kind: 'polygon', rings: [new Float32Array([0, 0, 100, 0, 100, 100, 0, 100])] };
    const slide: ImageRef = { kind: 'slide-level0', slideKey: 's', dims: [1000, 1000], mppX: 0.5, mppY: 0.5, mppSource: 'file', reader: 'tamias' };
    const c: MatchCaseInput = {
      caseId: 'c',
      refs: [ref('r1', region, { image: slide })],
      preds: [fnd('p1', pt(50, 50), { score: 0.9, image: slide }), fnd('p2', pt(140, 50), { score: 0.8, image: slide }), fnd('p3', pt(260, 50), { score: 0.7, image: slide })],
    };
    // 75 µm at 0.5 µm/px is 150 px: p2 (40 px = 20 µm outside) hits, p3 (160 px = 80 µm) does not.
    const o = matchCase(c, rule({ criterion: 'point-in-dilated-polygon', threshold: 75, unit: 'um', mpp: { x: 0.5, y: 0.5 }, duplicates: 'ignore' }));
    expect(pairsOf(o)).toEqual([['p1', 'r1']]);
    expect(o.duplicates).toEqual(['p2']);
    expect(o.fp).toEqual(['p3']);
  });
});

// ---------------------------------------------------------------------------
// Units, spacing and the operating point
// ---------------------------------------------------------------------------

describe('units and the operating point', () => {
  const slide = (mpp = 0.25): ImageRef => ({ kind: 'slide-level0', slideKey: 's', dims: [1000, 1000], mppX: mpp, mppY: mpp, mppSource: 'file', reader: 'tamias' });
  const pts = (image: ImageRef): MatchCaseInput => ({
    caseId: 'c',
    refs: [ref('r1', pt(100, 100), { image })],
    preds: [fnd('p1', pt(120, 100), { score: 0.9, image })],
  });

  it('µm uses the plan’s mpp: 20 px at 0.25 µm/px is 5 µm', () => {
    const o = matchCase(pts(slide()), rule({ criterion: 'centre-distance', threshold: 7.5, unit: 'um', mpp: { x: 0.25, y: 0.25 } }));
    expect(o.tp[0]!.value).toBeCloseTo(5, 12);
    expect(matchCase(pts(slide()), rule({ criterion: 'centre-distance', threshold: 4.9, unit: 'um', mpp: { x: 0.25, y: 0.25 } })).tp).toHaveLength(0);
  });

  it('µm refuses a slide whose mpp differs from the plan by more than 1 %, and an image that is not a slide', () => {
    expect(() => matchCase(pts(slide(0.26)), rule({ criterion: 'centre-distance', threshold: 7.5, unit: 'um', mpp: { x: 0.25, y: 0.25 } }))).toThrow(/differs from the plan/);
    expect(() => matchCase(pts(IMG), rule({ criterion: 'centre-distance', threshold: 7.5, unit: 'um', mpp: { x: 0.25, y: 0.25 } }))).toThrow(/µm/);
  });

  it('mm needs the pixel spacing, and px is refused where a physical spacing exists', () => {
    const r = rule({ criterion: 'centre-distance', threshold: 10, unit: 'mm' });
    expect(() => matchCase(pts(IMG), r)).toThrow(/pixel spacing/);
    const o = matchCase(pts(IMG), r, { pixelSpacingMm: new Map([['img-1', { x: 0.4, y: 0.4 }]]) });
    expect(o.tp[0]!.value).toBeCloseTo(8, 12);
    expect(() => matchCase(pts(slide()), rule({ criterion: 'centre-distance', threshold: 10, unit: 'px' }))).toThrow(/µm/);
  });

  it('3D: box IoU by volume and centre distance in mm through the series affine', () => {
    // 0.5 × 0.8 × 2.5 mm voxels, axes flipped as LPS often has them.
    const affine: Affine4x4 = [-0.5, 0, 0, 10, 0, -0.8, 0, 20, 0, 0, 2.5, -30, 0, 0, 0, 1];
    const series: ImageRef = { kind: 'dicom-series', seriesInstanceUid: '1.2.3', affineIjkToLps: affine, dims: [64, 64, 20] };
    const b = (i0: number, j0: number, k0: number, i1: number, j1: number, k1: number): Shape => ({ kind: 'box3d', i0, j0, k0, i1, j1, k1 });
    const c: MatchCaseInput = { caseId: 'c', refs: [ref('r1', b(0, 0, 0, 10, 10, 4), { image: series })], preds: [fnd('p1', b(5, 0, 0, 15, 10, 4), { score: 0.6, image: series })] };
    expect(matchCase(c, rule()).tp[0]!.value).toBeCloseTo(200 / 600, 12);
    // Centres differ by 5 voxels along i: 2.5 mm.
    const d = matchCase(c, rule({ criterion: 'centre-distance', threshold: 2.5, unit: 'mm' }));
    expect(d.tp[0]!.value).toBeCloseTo(2.5, 12);
    const p3: MatchCaseInput = { caseId: 'c', refs: [ref('r1', { kind: 'point3d', i: 1, j: 1, k: 1 }, { image: series })], preds: [fnd('p1', { kind: 'point3d', i: 4, j: 5, k: 2 }, { score: 0.6, image: series })] };
    expect(matchCase(p3, rule({ criterion: 'centre-distance', threshold: 10, unit: 'mm' })).tp[0]!.value).toBeCloseTo(Math.hypot(1.5, 3.2, 2.5), 12);
  });

  it('the operating point drops predictions below it before matching; > and >= differ at the threshold', () => {
    const c: MatchCaseInput = { caseId: 'c', refs: [ref('r1', box(0, 0, 10, 10))], preds: [fnd('p1', box(0, 0, 10, 10), { score: 0.5 }), fnd('p2', box(50, 50, 60, 60), { score: 0.2 })] };
    const ge = matchCase(c, rule({ operatingPoint: { threshold: 0.5, positiveWhen: 'score>=threshold' } }));
    expect(pairsOf(ge)).toEqual([['p1', 'r1']]);
    expect(ge.belowThreshold).toEqual(['p2']);
    expect(ge.fp).toEqual([]);
    const gt = matchCase(c, rule({ operatingPoint: { threshold: 0.5, positiveWhen: 'score>threshold' } }));
    expect(gt.tp).toEqual([]);
    expect(gt.fn).toEqual(['r1']);
    expect(gt.belowThreshold).toEqual(['p1', 'p2']);
  });

  it('refuses a mix of scored and unscored predictions, a duplicate id, and IoU on shapes that are not boxes', () => {
    expect(() => matchCases([{ caseId: 'c', refs: [], preds: [fnd('p1', box(0, 0, 1, 1), { score: 0.5 }), fnd('p2', box(0, 0, 1, 1))] }], rule())).toThrow(/no score/);
    expect(() => matchCase({ caseId: 'c', refs: [ref('r1', box(0, 0, 1, 1)), ref('r1', box(0, 0, 1, 1))], preds: [] }, rule())).toThrow(/twice/);
    expect(() => matchCase({ caseId: 'c', refs: [ref('r1', pt(1, 1))], preds: [fnd('p1', pt(1, 1), { score: 1 })] }, rule())).toThrow(/boxes/);
  });
});

describe('exam positive from findings', () => {
  const cc: ImageRef = { kind: 'dicom-instance', sopInstanceUid: '1.1' };
  const mlo: ImageRef = { kind: 'dicom-instance', sopInstanceUid: '1.2' };
  const c: MatchCaseInput = {
    caseId: 'exam',
    refs: [ref('r1', box(0, 0, 10, 10), { image: cc })],
    preds: [fnd('p1', box(0, 0, 10, 10), { score: 0.8, image: cc }), fnd('p2', box(5, 5, 9, 9), { score: 0.6, image: cc }), fnd('p3', box(0, 0, 5, 5), { score: 0.3, image: mlo })],
  };
  const op = { threshold: 0.5, positiveWhen: 'score>=threshold' as const };

  it('one finding on any image: the exam score is the highest finding score', () => {
    const o = matchCase(c, rule({ operatingPoint: op, unitFromFindings: { minFindings: 1, minImages: 1 } }));
    expect(o.unit).toEqual({ referencePositive: true, productScore: 0.8, productPositive: true });
  });

  it('a finding on two images (CC and MLO): the score is the best reached on both views', () => {
    const o = matchCase(c, rule({ operatingPoint: op, unitFromFindings: { minFindings: 2, minImages: 2 } }));
    expect(o.unit).toEqual({ referencePositive: true, productScore: 0.3, productPositive: false });
  });

  it('two findings on any images', () => {
    const o = matchCase(c, rule({ operatingPoint: op, unitFromFindings: { minFindings: 2, minImages: 1 } }));
    expect(o.unit).toEqual({ referencePositive: true, productScore: 0.6, productPositive: true });
  });

  it('no finding: no score, negative; no plan rule: no exam outcome', () => {
    const none = matchCase({ caseId: 'n', refs: [], preds: [] }, rule({ operatingPoint: op, unitFromFindings: { minFindings: 1, minImages: 1 } }));
    expect(none.unit).toEqual({ referencePositive: false, productScore: null, productPositive: false });
    expect(matchCase(c, rule()).unit).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The plan: the rule is read through strictPlan
// ---------------------------------------------------------------------------

describe('the rule comes from the locked plan', () => {
  const plan = (): AnalysisPlan => {
    const p = draftPlan({
      title: 't',
      domain: 'pathology',
      intendedUse: 'u',
      population: { description: 'd', sites: ['s'] },
      products: [{ id: 'A', name: 'Product A', version: '1' }],
      productUnderTest: 'A',
    });
    const matching: MatchingPlan = {
      criterion: 'centre-distance',
      threshold: 7.5,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'false-alarm',
      mpp: { x: 0.252, y: 0.252, source: 'file' },
      ignoreLabels: ['ignore'],
      region: 'annotated-rois',
      unitFromFindings: { minFindings: 1, minImages: 1 },
    };
    return { ...p, thresholds: [{ productId: 'A', threshold: 0.4, positiveWhen: 'score>threshold' }], matching };
  };

  it('reads every matching field and the product’s threshold', () => {
    expect(matchRule(strictPlan(plan()), 'A')).toEqual({
      criterion: 'centre-distance',
      threshold: 7.5,
      unit: 'um',
      assignment: 'greedy-score',
      duplicates: 'false-alarm',
      mpp: { x: 0.252, y: 0.252 },
      ignoreLabels: ['ignore'],
      region: 'annotated-rois',
      operatingPoint: { threshold: 0.4, positiveWhen: 'score>threshold' },
      unitFromFindings: { minFindings: 1, minImages: 1 },
    });
    expect(matchRule(strictPlan({ ...plan(), thresholds: [] }), 'A').operatingPoint).toBeNull();
  });

  it('a plan without a matching field the matcher reads is refused by the gate', () => {
    const p = plan();
    const { region: _r, ...old } = p.matching!;
    void _r;
    expect(() => matchRule(strictPlan({ ...p, matching: old as MatchingPlan }), 'A')).toThrow(PlanParameterError);
    expect(() => matchRule(strictPlan({ ...p, matching: null }), 'A')).toThrow(/no matching rule/);
  });
});

// ---------------------------------------------------------------------------
// Real images
// ---------------------------------------------------------------------------

const SALT = 'b'.repeat(64);
const readerOpts = (file: string) => ({
  file: 'Reference',
  pseudonymise: (kind: 'case' | 'image', raw: string) => pseudonym(SALT, kind, raw),
  product: 'reference',
  version: '1',
  fileSha256: createHash('sha256').update(readFileSync(`tests/fixtures/geometry/${file}`)).digest('hex'),
});

describe('boxes on the shipped chest CT (lung boxes from coco-chest-ct.json)', async () => {
  const coco = await readCoco(JSON.parse(readFileSync('tests/fixtures/geometry/coco-chest-ct.json', 'utf8')), readerOpts('coco-chest-ct.json'));
  const ct = REFS.chestCt as {
    spacingMm: number;
    images: { refs: number[][]; preds: number[][]; scores: number[] }[];
    iou: Record<string, { greedy: number[][]; maxCardinality: number[][]; iou: number[][] }[]>;
    centreDistanceMm: Record<string, { greedy: number[][]; maxCardinality: number[][] }[]>;
    centreInBox: { eligible: number[][] }[];
  };
  const lungs = coco.findings.filter((f) => f.finding.label === 'lung');
  const imageKeys = [...new Set(lungs.map((f) => (f.finding.image as { imageKey: string }).imageKey))];
  const cases: MatchCaseInput[] = ct.images.map((im, n) => {
    const refs = lungs.filter((f) => (f.finding.image as { imageKey: string }).imageKey === imageKeys[n]).map((f, j) => {
      // The lung's COCO box (the bbox of its run-length mask, as pycocotools gives it).
      const s = f.finding.shape;
      return { ...f.finding, id: `r${pad(j)}`, shape: s.kind === 'mask' ? s.bbox : s };
    });
    const image = refs[0]!.image;
    return {
      caseId: `case-${n}`,
      refs,
      preds: im.preds.map((b, i) => fnd(`p${pad(i)}`, box(b[0]!, b[1]!, b[2]!, b[3]!), { score: im.scores[i]!, image })),
    };
  });
  const asIdx = (o: CaseOutcome) => o.tp.map((p) => [Number(p.pred.slice(1)), Number(p.ref.slice(1))]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);
  const spacing: MatchContext = { pixelSpacingMm: new Map(imageKeys.map((k) => [k, { x: ct.spacingMm, y: ct.spacingMm }])) };

  it('the reader’s lung boxes are the fixture’s boxes', () => {
    cases.forEach((c, n) => expect(c.refs.map((r) => { const s = r.shape as Box2D; return [s.x0, s.y0, s.x1, s.y1]; })).toEqual(ct.images[n]!.refs));
  });

  for (const t of ['0.3', '0.5', '0.7']) {
    it(`IoU ≥ ${t}: greedy pairs equal COCOeval, maximum-cardinality pairs equal scipy, IoUs equal pycocotools`, () => {
      cases.forEach((c, n) => {
        const exp = ct.iou[t]![n]!;
        const g = matchCase(c, rule({ threshold: Number(t) }));
        expect(asIdx(g), `image ${n}`).toEqual(exp.greedy);
        for (const p of g.tp) expect(p.value).toBeCloseTo(exp.iou[Number(p.pred.slice(1))]![Number(p.ref.slice(1))]!, 12);
        expect(asIdx(matchCase(c, rule({ threshold: Number(t), assignment: 'max-cardinality' }))), `image ${n}`).toEqual(exp.maxCardinality);
      });
    });
  }

  for (const r of ['10.0', '20.0']) {
    it(`centre distance ≤ ${r} mm (pixel spacing ${ct.spacingMm} mm from the NIfTI header)`, () => {
      cases.forEach((c, n) => {
        const exp = ct.centreDistanceMm[r]![n]!;
        expect(asIdx(matchCase(c, rule({ criterion: 'centre-distance', threshold: Number(r), unit: 'mm' }), spacing))).toEqual(exp.greedy);
        expect(asIdx(matchCase(c, rule({ criterion: 'centre-distance', threshold: Number(r), unit: 'mm', assignment: 'max-cardinality' }), spacing))).toEqual(exp.maxCardinality);
      });
    });
  }

  it('centre-in-box eligibility equals the closed-interval test', () => {
    cases.forEach((c, n) => {
      const got = eligiblePairs(c.preds, c.refs, rule({ criterion: 'centre-in-box', threshold: 0, unit: 'mm' }), spacing).map((e) => [Number(e.pred.slice(1)), Number(e.ref.slice(1))]);
      const exp: number[][] = [];
      ct.centreInBox[n]!.eligible.forEach((row, i) => row.forEach((v, j) => v && exp.push([i, j])));
      expect(got.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)).toEqual(exp);
    });
  });
});

describe('points and regions on the example colon slide (geojson-colon.geojson, 4.0 µm/px)', async () => {
  const sidecar = JSON.parse(readFileSync('examples/pathology/colon_he_cptac_coad.json', 'utf8')) as { mpp: number; width: number; height: number };
  const geo = await readGeoJson(JSON.parse(readFileSync('tests/fixtures/geometry/geojson-colon.geojson', 'utf8')), {
    ...readerOpts('geojson-colon.geojson'),
    fileName: 'colon.geojson',
    slide: { slideKey: 'slide-colon', dims: [sidecar.width, sidecar.height], mppX: sidecar.mpp, mppY: sidecar.mpp, mppSource: 'sidecar', format: 'jpeg' },
    plan: { toleranceUnit: 'um' },
  });
  const slide = geo.findings[0]!.finding.image;
  const mpp = { x: sidecar.mpp, y: sidecar.mpp };
  const asIdx = (o: CaseOutcome) => o.tp.map((p) => [Number(p.pred.slice(1)), Number(p.ref.slice(1))]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

  it('mitoses: centre distance ≤ 7.5 µm, greedy and maximum-cardinality', () => {
    const P = REFS.colon.points as { refs: number[][]; preds: number[][]; scores: number[]; greedy: number[][]; maxCardinality: number[][]; distanceUm: number[][] };
    const refs = geo.findings.filter((f) => f.finding.label === 'Mitosis').map((f, j) => ({ ...f.finding, id: `r${pad(j)}` }));
    expect(refs.map((r) => { const s = r.shape as { x: number; y: number }; return [s.x, s.y]; })).toEqual(P.refs);
    const c: MatchCaseInput = { caseId: 'slide', refs, preds: P.preds.map(([x, y], i) => fnd(`p${pad(i)}`, pt(x!, y!), { score: P.scores[i]!, image: slide })) };
    const r = rule({ criterion: 'centre-distance', threshold: 7.5, unit: 'um', mpp });
    const g = matchCase(c, r);
    expect(asIdx(g)).toEqual(P.greedy);
    for (const p of g.tp) expect(p.value).toBeCloseTo(P.distanceUm[Number(p.pred.slice(1))]![Number(p.ref.slice(1))]!, 4);
    expect(asIdx(matchCase(c, { ...r, assignment: 'max-cardinality' }))).toEqual(P.maxCardinality);
    expect(g.tp).toHaveLength(12);
  });

  it('tissue regions dilated by 75 µm (one with a hole): eligibility equals Shapely, and the greedy hits', () => {
    const D = REFS.colon.dilated as { regions: { id: string }[]; points: number[][]; scores: number[]; eligible: number[][]; distanceUm: number[][]; greedy: number[][]; bufferAgrees: boolean };
    expect(D.bufferAgrees).toBe(true);
    const refs = geo.findings.filter((f) => f.finding.label === 'Tissue' && f.finding.shape.kind === 'polygon').map((f, j) => ({ ...f.finding, id: `r${pad(j)}` }));
    expect(refs).toHaveLength(D.regions.length);
    const preds = D.points.map(([x, y], i) => fnd(`p${pad(i)}`, pt(x!, y!), { score: D.scores[i]!, image: slide }));
    const r = rule({ criterion: 'point-in-dilated-polygon', threshold: 75, unit: 'um', mpp, duplicates: 'ignore' });
    const got = eligiblePairs(preds, refs, r).map((e) => [Number(e.pred.slice(1)), Number(e.ref.slice(1)), e.value] as const);
    const exp: number[][] = [];
    D.eligible.forEach((row, i) => row.forEach((v, j) => v && exp.push([i, j])));
    expect(got.map(([i, j]) => [i, j]).sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!)).toEqual(exp);
    for (const [i, j, v] of got) expect(v).toBeCloseTo(D.distanceUm[i]![j]!, 3);
    const o = matchCase({ caseId: 'slide', refs, preds }, r);
    expect(asIdx(o)).toEqual(D.greedy);
    expect(o.tp.length + o.duplicates.length).toBe(new Set(exp.map((e) => e[0])).size);
    expect(o.fp.length).toBe(preds.length - new Set(exp.map((e) => e[0])).size);
  });
});

// ---------------------------------------------------------------------------
// Properties: grid equals brute force, shuffles change nothing
// ---------------------------------------------------------------------------

type Crit = MatchRule['criterion'];

/** A random case of one criterion's shapes, on one or two images, with fixed seed. */
function randomCase(r: () => number, crit: Crit, nRef: number, nPred: number, caseId = 'c'): MatchCaseInput {
  const slide = (k: string): ImageRef => ({ kind: 'slide-level0', slideKey: k, dims: [400, 400], mppX: 0.5, mppY: 0.25, mppSource: 'file', reader: 'tamias' });
  const images = [slide('s1'), slide('s2')];
  const im = () => images[r() < 0.8 ? 0 : 1]!;
  const rbox = (cx: number, cy: number) => {
    const w = 4 + r() * 30;
    const h = 4 + r() * 30;
    return box(+(cx - w / 2).toFixed(2), +(cy - h / 2).toFixed(2), +(cx + w / 2).toFixed(2), +(cy + h / 2).toFixed(2));
  };
  const rpoly = (cx: number, cy: number): Polygon => {
    const n = 3 + Math.floor(r() * 5);
    const ring: number[] = [];
    for (let k = 0; k < n; k++) {
      const a = (2 * Math.PI * k) / n;
      const rad = 5 + r() * 25;
      ring.push(+(cx + rad * Math.cos(a)).toFixed(2), +(cy + rad * Math.sin(a)).toFixed(2));
    }
    return { kind: 'polygon', rings: [new Float32Array(ring)] };
  };
  const refs: Finding[] = [];
  for (let j = 0; j < nRef; j++) {
    const cx = r() * 400;
    const cy = r() * 400;
    const shape = crit === 'centre-distance' ? pt(+cx.toFixed(2), +cy.toFixed(2)) : crit === 'point-in-dilated-polygon' ? (r() < 0.7 ? rpoly(cx, cy) : rbox(cx, cy)) : rbox(cx, cy);
    refs.push(ref(`r${pad(j)}`, shape, { image: im(), label: r() < 0.1 ? 'ignore' : 'lesion' }));
  }
  const preds: Finding[] = [];
  for (let i = 0; i < nPred; i++) {
    const near = refs.length > 0 && r() < 0.7 ? refs[Math.floor(r() * refs.length)]! : null;
    const base = near ? (near.shape.kind === 'point' ? near.shape : near.shape.kind === 'box2d' ? { x: (near.shape.x0 + near.shape.x1) / 2, y: (near.shape.y0 + near.shape.y1) / 2 } : { x: near.shape.rings[0]![0]!, y: near.shape.rings[0]![1]! }) : { x: r() * 400, y: r() * 400 };
    const cx = base.x + (r() - 0.5) * 16;
    const cy = base.y + (r() - 0.5) * 16;
    const shape = crit === 'iou' ? rbox(cx, cy) : r() < 0.5 ? pt(+cx.toFixed(2), +cy.toFixed(2)) : rbox(cx, cy);
    // Coarse scores so that ties happen.
    preds.push(fnd(`p${pad(i)}`, shape, { image: near && r() < 0.9 ? near.image : im(), score: Math.round(r() * 10) / 10 }));
  }
  return { caseId, refs, preds };
}

const RULES: Record<Crit, MatchRule> = {
  iou: rule({ threshold: 0.2 }),
  'centre-in-box': rule({ criterion: 'centre-in-box', threshold: 0, unit: 'um', mpp: { x: 0.5, y: 0.25 } }),
  'centre-distance': rule({ criterion: 'centre-distance', threshold: 3, unit: 'um', mpp: { x: 0.5, y: 0.25 } }),
  'point-in-dilated-polygon': rule({ criterion: 'point-in-dilated-polygon', threshold: 2, unit: 'um', mpp: { x: 0.5, y: 0.25 } }),
};

describe('properties (fixed seeds)', () => {
  for (const crit of Object.keys(RULES) as Crit[]) {
    it(`${crit}: the grid index gives exactly the brute-force pairs and outcomes`, () => {
      const r = rand(258 + crit.length);
      for (let n = 0; n < 40; n++) {
        const c = randomCase(r, crit, Math.floor(r() * 60), Math.floor(r() * 80));
        const ru = { ...RULES[crit], ignoreLabels: ['ignore'] };
        const key = (e: { pred: string; ref: string; value: number }) => `${e.pred}|${e.ref}|${e.value}`;
        expect(eligiblePairs(c.preds, c.refs, ru, { index: 'grid' }).map(key).sort()).toEqual(eligiblePairs(c.preds, c.refs, ru, { index: 'brute' }).map(key).sort());
        for (const assignment of ['greedy-score', 'max-cardinality'] as const) {
          for (const duplicates of ['false-alarm', 'ignore'] as const) {
            const x = { ...ru, assignment, duplicates };
            expect(matchCase(c, x, { index: 'grid' })).toEqual(matchCase(c, x, { index: 'brute' }));
          }
        }
      }
    });

    it(`${crit}: shuffling predictions and references never changes any outcome (200 cases)`, () => {
      const r = rand(2026 + crit.length);
      const cases = Array.from({ length: 200 }, (_, k) => randomCase(r, crit, Math.floor(r() * 12), Math.floor(r() * 16), `c${pad(k)}`));
      for (const assignment of ['greedy-score', 'max-cardinality'] as const) {
        const x = { ...RULES[crit], assignment, ignoreLabels: ['ignore'], duplicates: 'ignore' as const };
        const base = matchCases(cases, x);
        const mixed = shuffle(cases, r).map((c) => ({ ...c, refs: shuffle(c.refs, r), preds: shuffle(c.preds, r) }));
        expect(matchCases(mixed, x)).toEqual(base);
      }
    });
  }

  it('without contention (each prediction near at most one reference and back), greedy and maximum-cardinality agree', () => {
    const r = rand(7);
    let checked = 0;
    for (let n = 0; n < 300; n++) {
      const c = randomCase(r, 'iou', 1 + Math.floor(r() * 10), 1 + Math.floor(r() * 10));
      const e = eligiblePairs(c.preds, c.refs, RULES.iou);
      const deg = (k: 'pred' | 'ref') => Math.max(0, ...Object.values(e.reduce<Record<string, number>>((m, x) => ({ ...m, [x[k]]: (m[x[k]] ?? 0) + 1 }), {})));
      if (deg('pred') > 1 || deg('ref') > 1) continue;
      checked++;
      expect(matchCase(c, { ...RULES.iou, assignment: 'max-cardinality' })).toEqual(matchCase(c, RULES.iou));
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('IoU and greedy give the results of the existing detectionMetrics (matchCase in detection.ts) on 300 random cases', () => {
    const r = rand(259);
    const preds: Box[] = [];
    const refs: Box[] = [];
    const cases: MatchCaseInput[] = [];
    const caseIds: string[] = [];
    for (let k = 0; k < 300; k++) {
      const c = randomCase(r, 'iou', Math.floor(r() * 6), Math.floor(r() * 8), `c${pad(k)}`);
      // Distinct scores: the old tie-break (by position) and the plan’s (by id) differ only on equal scores.
      const one = { ...c, preds: c.preds.map((p) => ({ ...p, image: IMG, score: r() })), refs: c.refs.map((x) => ({ ...x, image: IMG, label: 'lesion' })) };
      cases.push(one);
      caseIds.push(one.caseId);
      const toBox = (f: Finding): Box => { const s = f.shape as Box2D; return { caseId: one.caseId, x: s.x0, y: s.y0, w: s.x1 - s.x0, h: s.y1 - s.y0, ...(f.score !== undefined ? { score: f.score } : {}) }; };
      preds.push(...one.preds.map(toBox));
      refs.push(...one.refs.map(toBox));
    }
    const old = detectionMetrics(preds, refs, caseIds, 0.3);
    const now = matchCases(cases, rule({ threshold: 0.3 }));
    expect([now.totals.tp, now.totals.fp, now.totals.fn]).toEqual([old.tp, old.fp, old.fn]);
    // Every reference was found by the same prediction (its score).
    const scoreOf = new Map(cases.flatMap((c) => c.preds.map((p) => [`${c.caseId}/${p.id}`, p.score!] as const)));
    const detectedAt = now.cases.flatMap((o) => {
      const c = cases.find((x) => x.caseId === o.caseId)!;
      const by = new Map(o.tp.map((p) => [p.ref, scoreOf.get(`${o.caseId}/${p.pred}`)]));
      return c.refs.map((x) => by.get(x.id));
    });
    expect(detectedAt).toEqual(old.lesions.map((l) => l.detectedAt));
  });
});

// ---------------------------------------------------------------------------
// The worker runner
// ---------------------------------------------------------------------------

describe('runMatch', () => {
  it('without a worker (node) runs in the page with the same result', async () => {
    const r = rand(1);
    const cases = Array.from({ length: 20 }, (_, k) => randomCase(r, 'iou', 5, 7, `c${k}`));
    expect(await runMatch({ cases, rule: RULES.iou, context: {} })).toEqual(matchCases(cases, RULES.iou));
  });
});
