/**
 * The margin between the top two class scores after the sliding-window step (#135): from the
 * model grid to the run's slices and the viewer's, the least sure slices, the words, the
 * record and the "least sure first" order. Tiny made-up sums and grids, worked out by hand.
 */
import { describe, expect, it } from 'vitest';
import type { SliceMargins } from '../src/lib/inference/sliding-window';
import {
  caseMargin,
  leastSure,
  leastSureLine,
  MARGIN_DESCRIPTION,
  marginUnavailable,
  ONE_CHANNEL_REASON,
  WHOLE_VOLUME_REASON,
  runMargins,
  sliceScoresOn,
  sliceScoresOfInput,
} from '../src/lib/inference/margins';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';
import { buildPrelabelRecord, type CaseEntry, type CaseMargin } from '../src/lib/prelabel/report';
import { canSortLeastSure, leastSureFirst, marginRowText } from '../src/lib/prelabel/summary';

/** Two classes, `per[z]` = [sum, count] of label 1 on slice z. */
function twoClass(per: Array<[number, number]>): SliceMargins {
  const sum = new Float64Array(per.length * 2);
  const count = new Uint32Array(per.length * 2);
  per.forEach(([s, n], z) => {
    sum[z * 2 + 1] = s;
    count[z * 2 + 1] = n;
  });
  return { numClasses: 2, slices: per.length, sum, count };
}

describe('marginUnavailable: known before the run', () => {
  it('a whole-volume model, or one that names one class: not available; a sliding window of two classes: available', () => {
    const labels = { 0: 'background', 1: 'lesion' };
    expect(marginUnavailable({ inference: { type: 'whole' }, output: { labels } })).toBe(WHOLE_VOLUME_REASON);
    expect(marginUnavailable({ inference: { type: 'sliding_window' }, output: { labels: { 1: 'lesion' } } })).toBe(ONE_CHANNEL_REASON);
    expect(marginUnavailable({ inference: { type: 'sliding_window' }, output: { labels } })).toBeNull();
  });
});

describe('runMargins', () => {
  it('a model with one output channel: not available', () => {
    expect(runMargins(null, 5)).toEqual({ available: false, reason: ONE_CHANNEL_REASON });
  });

  it('model slices back to the input grid by nearest neighbour; the case totals from the model grid', () => {
    // 2 model slices for 4 input slices: input 0, 1 read model 0; 2, 3 read model 1.
    const r = runMargins(twoClass([[3, 6], [1, 4]]), 4);
    if (!r.available) throw new Error('expected margins');
    expect([...r.slices.count]).toEqual([0, 6, 0, 6, 0, 4, 0, 4]);
    expect(sliceScoresOfInput(r.slices).map((s) => s.mean)).toEqual([0.5, 0.5, 0.25, 0.25]);
    // The case: (3 + 1) / (6 + 4), each voxel once.
    expect(caseMargin(r)).toEqual({ mean: 0.4, voxels: 10, labels: [{ value: 1, mean: 0.4, voxels: 10 }] });
  });
});

describe('sliceScoresOn: the run grid on the viewer stack', () => {
  // Input: 2 × 2 × 3 voxels of 1 mm, voxel → RAS identity.
  const input = { dims: [2, 2, 3] as [number, number, number], affineRas: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
  const m = twoClass([[1, 1], [0, 0], [3, 1]]);

  it('the same axis, the other way round: slice z of the input is slice 2 - z of the viewer', () => {
    // LPS: x and y flipped against RAS; the viewer stack starts at the top (z = 2), going down.
    const viewer: VolumeGeometry = { dims: [2, 2, 3], spacing: [1, 1, 1], origin: [-0, -0, 2], direction: [-1, 0, 0, 0, -1, 0, 0, 0, -1] };
    expect(sliceScoresOn(m, input, viewer)).toEqual([
      { index: 0, mean: 3, voxels: 1 },
      { index: 2, mean: 1, voxels: 1 },
    ]);
  });

  it('a third axis that is not the viewer slice axis: null', () => {
    // The viewer slices along x.
    const sideways: VolumeGeometry = { dims: [3, 2, 2], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [0, 0, 1, 0, -1, 0, -1, 0, 0] };
    expect(sliceScoresOn(m, input, sideways)).toBeNull();
  });
});

describe('leastSure', () => {
  const s = (index: number, mean: number) => ({ index, mean, voxels: 1 });

  it('the lowest tenth of the labelled slices (at least one), and the run around the lowest', () => {
    // 20 labelled slices: the 2 lowest are 7 and 8, next to each other.
    const scores = Array.from({ length: 20 }, (_, i) => s(i, i === 7 ? 0.1 : i === 8 ? 0.2 : 1 + i / 100));
    expect(leastSure(scores)).toEqual({ slice: s(7, 0.1), slices: [7, 8], from: 7, to: 8 });
  });

  it('apart: only the lowest one in the run; one slice is its own run; none labelled: null', () => {
    const scores = Array.from({ length: 20 }, (_, i) => s(i, i === 3 ? 0.1 : i === 15 ? 0.2 : 1));
    expect(leastSure(scores)).toEqual({ slice: s(3, 0.1), slices: [3, 15], from: 3, to: 3 });
    expect(leastSure([s(4, 0.5)])).toEqual({ slice: s(4, 0.5), slices: [4], from: 4, to: 4 });
    expect(leastSure([])).toBeNull();
  });

  it('says it in one line, slices numbered as the viewer shows them', () => {
    const l = leastSure(Array.from({ length: 20 }, (_, i) => s(i, i === 7 ? 0.1 : i === 8 ? 0.2 : 1)))!;
    expect(leastSureLine(l, (i) => i + 1)).toBe(
      'Least sure around slices 8 to 9: lowest mean margin between the top two class scores 0.10, on slice 8. It ranks slices of this model only.'
    );
    // A viewer numbering that runs the other way: the lower number first.
    expect(leastSureLine(l, (i) => 41 - i)).toMatch(/^Least sure around slices 33 to 34: .* on slice 34\./);
    expect(leastSureLine(leastSure([s(4, 0.05)])!, (i) => i + 1)).toMatch(/^Least sure around slice 5: lowest mean margin between the top two class scores 0\.050, on slice 5\./);
  });
});

describe('Label a folder with the margin option', () => {
  const kase = (n: string) => ({ imageName: `${n}.nii.gz`, maskName: `${n}.seg.nii.gz`, labelsName: `${n}.seg.labels.json` });
  const scored = (mean: number | null, slice: number | null): CaseMargin => ({
    available: true,
    mean,
    voxels: mean === null ? 0 : 10,
    labels: mean === null ? [] : [{ value: 1, name: 'over_150_HU', mean, voxels: 10 }],
    leastSureSlice: slice,
    slices: slice === null ? null : [{ slice, mean: mean ?? 0, voxels: 10 }],
  });
  const entries: CaseEntry[] = [
    { case: kase('a'), status: 'done', margin: scored(0.8, 3) },
    { case: kase('b'), status: 'failed', reason: 'broken' },
    { case: kase('c'), status: 'done', margin: scored(0.31234567, 12) },
    { case: kase('d'), status: 'done', margin: { available: false, reason: ONE_CHANNEL_REASON } },
    { case: kase('e'), status: 'done', margin: scored(null, null) },
    { case: kase('f'), status: 'done', margin: scored(0.8, 1) },
  ];

  it('least sure first: lowest mean first, ties in run order, then the rest in run order', () => {
    expect(leastSureFirst(entries).map((e) => e.case.imageName)).toEqual(['c.nii.gz', 'a.nii.gz', 'f.nii.gz', 'b.nii.gz', 'd.nii.gz', 'e.nii.gz']);
    expect(canSortLeastSure(entries)).toBe(true);
    // Nothing to sort by: sorting is off.
    expect(canSortLeastSure([entries[1]!, entries[3]!, entries[4]!])).toBe(false);
  });

  it('each row says the score and the least sure slice in words', () => {
    expect(entries.map(marginRowText)).toEqual([
      'margin 0.80, least sure on slice 3',
      '',
      'margin 0.31, least sure on slice 12',
      'margin not available',
      'nothing labelled, so no margin',
      'margin 0.80, least sure on slice 1',
    ]);
  });

  it('prelabel.json gains per-case and per-slice scores, and says what they are; without the option it is as before', () => {
    const base = { appVersion: '1', model: { name: 'M', version: '1', sha256: 'a' }, mapping: null, startedAt: 's', endedAt: 'e', cancelled: false, entries };
    const on = buildPrelabelRecord({ ...base, margins: true });
    expect(on.margins).toEqual({ description: MARGIN_DESCRIPTION });
    expect(on.cases.map((c) => c.margin)).toEqual([
      scored(0.8, 3),
      undefined,
      { ...scored(0.312346, 12), slices: [{ slice: 12, mean: 0.312346, voxels: 10 }], labels: [{ value: 1, name: 'over_150_HU', mean: 0.312346, voxels: 10 }] },
      { available: false, reason: ONE_CHANNEL_REASON },
      scored(null, null),
      scored(0.8, 1),
    ]);
    const off = buildPrelabelRecord(base);
    expect('margins' in off).toBe(false);
    expect(off.cases.every((c) => !('margin' in c))).toBe(true);
    expect(MARGIN_DESCRIPTION).not.toMatch(/confiden|validated|approved|certified|pre-registered|proves|guarantee/i);
  });
});
