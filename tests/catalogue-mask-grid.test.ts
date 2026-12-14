/**
 * The mask comparison grid's pure parts (src/lib/catalogue/mask-grid.ts;
 * ported from v0.16.2's src/lib/benchmark/mask-compare.ts, #192 S9): the key
 * slice of a case (most reference voxels), shown in radiological view
 * (patient right on the image's left, anterior up) whatever the voxel order;
 * outlines by erosion, fast on a full 512 × 512 slice; the reference kept
 * run-length coded so masks imported later can be scored volumetrically, with
 * the same Dice the batch gives.
 *
 * Images are the repo's real CTs (chest CT stored LPS, CT_AVM stored RAS); the
 * reference and predictions are regions of them (thresholds), not drawings.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';
import { axisCodes } from '../src/lib/inference/orientation';
import { affineSpacing } from '../src/lib/inference/orientation';
import { scoreLiverTumourCase, groupsForModelLabels } from '../src/lib/metrics/label-groups';
import {
  buildCaseSlices,
  composeTile,
  decodeRle,
  encodeRle,
  importedMaskScores,
  parseMaskFileName,
  planMaskImport,
  labelsByMaskName,
  predictionTile,
  TILE_MAX,
} from '../src/lib/catalogue/mask-grid';

let chest: ScalarVolume;
let avm: ScalarVolume;
const regions = (v: ScalarVolume, lo: number, hi: number, tlo: number, thi: number) => {
  const m = new Uint8Array(v.voxels.length);
  for (let i = 0; i < m.length; i++) {
    const x = v.voxels[i]!;
    m[i] = x >= tlo && x <= thi ? 2 : x >= lo && x <= hi ? 1 : 0;
  }
  return m;
};

beforeAll(async () => {
  chest = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
  avm = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
});

describe('buildCaseSlices', () => {
  it('chooses the slice with the most reference voxels and keeps it small', () => {
    const ref = regions(chest, 0, 100, 40, 60);
    const plane = chest.dims[0] * chest.dims[1];
    let best = -1;
    let bestN = -1;
    // The chest CT is stored LPS: the radiological slice order is its own.
    expect(axisCodes(chest.affineRas)).toBe('LPS');
    for (let k = 0; k < chest.dims[2]; k++) {
      let n = 0;
      for (let p = 0; p < plane; p++) if (ref[k * plane + p]) n++;
      if (n > bestN) [best, bestN] = [k, n];
    }
    const s = buildCaseSlices(chest, ref);
    expect(s.z).toBe(best);
    expect(Math.max(s.width, s.height)).toBeLessThanOrEqual(TILE_MAX);
    expect(s.ct.length).toBe(s.width * s.height);
    expect(s.reference.length).toBe(s.width * s.height);
  });

  it('shows a RAS-stored image radiologically: its x and y flipped', () => {
    expect(axisCodes(avm.affineRas)).toBe('RAS');
    const ref = regions(avm, 100, 200, 300, 600);
    const s = buildCaseSlices(avm, ref);
    const [nx, ny] = avm.dims;
    const f = Math.ceil(Math.max(nx, ny) / TILE_MAX);
    expect(f).toBe(1);
    // Pixel (x, y) of the tile is voxel (nx-1-x, ny-1-y) of the same axial slice (S stays S).
    for (const [x, y] of [[0, 0], [10, 37], [nx - 1, ny - 1], [123, 200]] as const) {
      const src = s.sliceIndex * nx * ny + (ny - 1 - y) * nx + (nx - 1 - x);
      expect(s.reference[y * s.width + x]).toBe(ref[src]);
    }
  });

  it('a prediction tile: the whole-liver fill on the key slice and its Dice on that slice', () => {
    const ref = regions(chest, 0, 100, 40, 60);
    const pred = regions(chest, 10, 100, 45, 60);
    const s = buildCaseSlices(chest, ref);
    const t = predictionTile(s, chest, pred, [1, 2]);
    expect(t.mask.length).toBe(s.width * s.height);
    // Slice Dice at full resolution, whole liver = labels 1 and 2.
    const plane = chest.dims[0] * chest.dims[1];
    let inter = 0;
    let a = 0;
    let b = 0;
    for (let p = 0; p < plane; p++) {
      const r = ref[s.sliceIndex * plane + p] ? 1 : 0;
      const q = pred[s.sliceIndex * plane + p] ? 1 : 0;
      inter += r & q;
      a += r;
      b += q;
    }
    expect(t.sliceDice).toBeCloseTo((2 * inter) / (a + b), 12);
  });
});

describe('composeTile', () => {
  it('outlines a region by its edge only (erosion), the tumour over the liver', () => {
    const w = 40;
    const h = 30;
    const ct = new Uint8Array(w * h).fill(100);
    const ref = new Uint8Array(w * h);
    for (let y = 5; y < 25; y++) for (let x = 5; x < 35; x++) ref[y * w + x] = 1;
    for (let y = 10; y < 15; y++) for (let x = 10; x < 15; x++) ref[y * w + x] = 2;
    const px = composeTile(ct, ref, null, w, h, 2);
    const rgb = (x: number, y: number) => [px[(y * w + x) * 4]!, px[(y * w + x) * 4 + 1]!, px[(y * w + x) * 4 + 2]!];
    expect(rgb(5, 5)).toEqual([235, 104, 52]); // liver edge
    expect(rgb(6, 6)).toEqual([235, 104, 52]); // within 2 px of the edge
    expect(rgb(20, 20)).toEqual([100, 100, 100]); // inside, not outlined
    expect(rgb(10, 10)).toEqual([250, 204, 21]); // tumour edge
    expect(rgb(12, 12)).toEqual([100, 100, 100]); // inside the tumour
    expect(rgb(2, 2)).toEqual([100, 100, 100]); // outside
  });

  it('a 512 × 512 slice with thick outlines takes milliseconds, not seconds', () => {
    const w = 512;
    const ct = new Uint8Array(w * w).map((_, i) => i & 255);
    const ref = new Uint8Array(w * w).map((_, i) => ((i % w) > 100 && (i % w) < 400 && i > w * 80 && i < w * 450 ? 1 : 0));
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) composeTile(ct, ref, ref, w, w, 4);
    expect((performance.now() - t0) / 5).toBeLessThan(250);
  });
});

describe('run-length reference', () => {
  it('decodes to the same mask', () => {
    const ref = regions(avm, 100, 200, 300, 600);
    const r = encodeRle(ref);
    expect(r.byteLength).toBeLessThan(ref.byteLength / 4);
    const back = decodeRle(r, ref.length);
    for (let i = 0; i < ref.length; i++) if (back[i] !== ref[i]) throw new Error(`voxel ${i}`);
  });
});

describe('imported masks', () => {
  const CASES = ['hcc-tace-seg-003', 'crlm-010', 'crlm-011'];
  it.each([
    ['nnU-Net fold 0__hcc-tace-seg-003.nii.gz', { model: 'nnU-Net fold 0', caseId: 'hcc-tace-seg-003' }],
    ['dir/m__crlm-010.nii', { model: 'm', caseId: 'crlm-010' }],
    // The case is what follows the last "__": a model name may hold "__" itself.
    ['my__model__crlm-011.nii.gz', { model: 'my__model', caseId: 'crlm-011' }],
    ['LiverNet 2.0 (+mirror TTA)__crlm-010.NII.GZ', { model: 'LiverNet 2.0 (+mirror TTA)', caseId: 'crlm-010' }],
  ])('%s', (name, want) => expect(parseMaskFileName(name, CASES)).toEqual(want));

  it.each([
    ['no-separator.nii.gz', /not named <model>__<case>\.nii\.gz/],
    ['m__crlm-010.png', /not a NIfTI file/],
    ['m__crlm-010.nii.gz.nii.gz', /doubled extension/],
    ['m__crlm-010.nii.nii', /doubled extension/],
    ['m___crlm-010.nii.gz', /underscore/],
    ['__crlm-010.nii.gz', /no model name/],
    ['m__crlm-01.nii.gz', /names a case this run does not have/],
    ['m__CRLM-010.nii.gz', /names a case this run does not have/],
  ])('%s is refused with a plain reason', (name, want) => {
    const got = parseMaskFileName(name, CASES);
    expect(got).toHaveProperty('problem');
    expect((got as { problem: string }).problem).toMatch(want);
  });

  it('one import keeps the last file of each model and case, says so, and lists the rest by number', () => {
    const plan = planMaskImport(['a__crlm-010.nii.gz', 'b__crlm-010.nii.gz', 'x.png', 'a__crlm-010.nii', 'a__crlm-011.nii.gz'], CASES);
    expect(plan.files).toEqual([
      { file: 2, model: 'b', caseId: 'crlm-010' },
      { file: 4, model: 'a', caseId: 'crlm-010' },
      { file: 5, model: 'a', caseId: 'crlm-011' },
    ]);
    expect(plan.notes).toEqual([
      'File 3 is not a NIfTI file (.nii or .nii.gz); it was skipped.',
      'Files 1 and 4 are both a on case crlm-010; file 4, the last, is used.',
    ]);
  });

  it('find a run model’s labels by any name a file may give it, the run’s own name included', () => {
    const liver = { 0: 'background', 1: 'liver' };
    const both = { 0: 'background', 1: 'liver', 2: 'liver tumour' };
    const names = labelsByMaskName(
      [
        { hash: 'h1', name: 'Band', version: '1.0', labels: liver },
        { hash: 'h2', name: 'Ens', version: '2.0', labels: both },
      ],
      [{ modelHash: 'h2', model: { name: 'Ens (+mirror TTA)', version: '2.0' } }]
    );
    expect(names.get('Band')).toBe(liver);
    expect(names.get('Band 1.0')).toBe(liver);
    expect(names.get('Ens (+mirror TTA)')).toBe(both);
    expect(names.get('Ens (+mirror TTA) 2.0')).toBe(both);
    expect(names.has('Other')).toBe(false);
  });

  it('are scored as the batch scores a prediction', () => {
    const ref = regions(chest, 0, 100, 40, 60);
    const pred = regions(chest, 10, 100, 45, 60);
    const labels = { 0: 'background', 1: 'liver', 2: 'liver tumour' };
    const groups = groupsForModelLabels(labels);
    const want = scoreLiverTumourCase(ref, pred, chest.dims, affineSpacing(chest.affineRas), groups, { surface: false });
    const got = importedMaskScores(encodeRle(ref), chest, pred, labels);
    expect(got.liver).toBe(want.segmentation.find((m) => m.label === 1)!.dice);
    expect(got.tumour).toBe(want.segmentation.find((m) => m.label === 2)!.dice);
  });
});
