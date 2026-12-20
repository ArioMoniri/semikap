import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { REFERENCE_HU, thresholdMask } from '../src/lib/benchmark/image-example';
import { caseMaskLabels, caseMasksFor, keepCaseMasks } from '../src/lib/benchmark/case-masks';
import { parseManifest } from '../src/lib/inference/manifest';

/**
 * #155: the example comparison is made from the real chest CT that ships
 * with the app (examples/real/chest_ct.nii.gz). Its reference is the voxels
 * at or over 200 HU, counted here from the file itself; the second model is
 * the kit's band-pass graph, set for this CT. The masks of a case are kept
 * for the session and come back exactly.
 */

const CT = 'examples/real/chest_ct.nii.gz';

function hu(path: string): { header: Buffer; values: Float64Array } {
  const raw = gunzipSync(readFileSync(path));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const n = v.getInt16(42, true) * v.getInt16(44, true) * v.getInt16(46, true);
  const off = v.getFloat32(108, true);
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) values[i] = v.getInt16(off + 2 * i, true) * slope + inter;
  return { header: Buffer.from(raw.subarray(0, 348)), values };
}

describe('the example comparison from real images (#155)', () => {
  it('makes the reference from the CT: the voxels at or over 200 HU, on the CT’s own grid', async () => {
    const ct = hu(CT);
    const expected = ct.values.reduce((n, x) => n + (x >= REFERENCE_HU ? 1 : 0), 0);
    const mask = gunzipSync(await thresholdMask(new Uint8Array(readFileSync(CT)), REFERENCE_HU));
    const v = new DataView(mask.buffer, mask.byteOffset, mask.byteLength);
    // Same grid and affine as the CT (dims, pixdim, qform and sform), stored as uint8 from byte 352.
    expect(Buffer.from(mask.subarray(40, 56))).toEqual(ct.header.subarray(40, 56));
    expect(Buffer.from(mask.subarray(76, 108))).toEqual(ct.header.subarray(76, 108));
    expect(Buffer.from(mask.subarray(252, 348))).toEqual(ct.header.subarray(252, 348));
    expect(v.getInt16(70, true)).toBe(2);
    expect(v.getFloat32(108, true)).toBe(352);
    const voxels = mask.subarray(352);
    expect(voxels.length).toBe(ct.values.length);
    let n = 0;
    for (let i = 0; i < voxels.length; i++) {
      if (voxels[i]) n++;
      if ((voxels[i] === 1) !== ct.values[i]! >= REFERENCE_HU) throw new Error(`voxel ${i} differs`);
    }
    expect(n).toBe(expected);
    // A real share of the CT (bone and contrast), not an empty or full mask.
    expect(n).toBeGreaterThan(10_000);
    expect(n).toBeLessThan(ct.values.length / 4);
  });

  it('runs the kit’s band-pass graph, unchanged, on the CT’s own spacing', () => {
    const kit = JSON.parse(readFileSync('examples/liver_vessel_band.json', 'utf8'));
    const m = parseManifest(JSON.parse(readFileSync('examples/offline/vessel_band_demo_chest.json', 'utf8')));
    expect(m.sha256).toBe(kit.sha256);
    expect(m.normalization).toEqual(kit.normalization);
    expect(m.spacing).toEqual(parseManifest(JSON.parse(readFileSync('examples/offline/threshold_demo_chest.json', 'utf8'))).spacing);
    expect(m.name).toBe('Example model: vessel band-pass');
  });

  it('keeps a case’s masks for the session under its records’ ids, and gives them back exactly', async () => {
    const a = new Uint8Array(1000).map((_, i) => (i % 7 === 0 ? 1 : 0));
    const b = new Uint8Array(1000).map((_, i) => (i % 5 === 0 ? 2 : 0));
    const image = new File([new Uint8Array([1, 2, 3])], 'case1.nii.gz');
    expect(caseMasksFor(['rec-a', 'rec-b'])).toBeNull();
    await keepCaseMasks(['rec-a', 'rec-b'], {
      caseId: 'case1',
      image,
      dims: [10, 10, 10],
      affineRas: [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
        [0, 0, 1, 0],
        [0, 0, 0, 1],
      ],
      models: [
        { id: 'A@1', name: 'A', mask: a, names: { 1: 'lesion' } },
        { id: 'B@1', name: 'B', mask: b, names: { 2: 'lesion' } },
      ],
    });
    const kept = caseMasksFor(['other', 'rec-b'])!;
    expect(kept.caseId).toBe('case1');
    expect(kept.image).toBe(image);
    expect(kept.models.map((m) => m.name)).toEqual(['A', 'B']);
    expect(kept.models[0]!.labels.length).toBeLessThan(a.length);
    expect(await caseMaskLabels(kept.models[0]!)).toEqual(a);
    expect(await caseMaskLabels(kept.models[1]!)).toEqual(b);
    // Nothing for records it was not made from (imported scores).
    expect(caseMasksFor(['imported-1'])).toBeNull();
  });
});
