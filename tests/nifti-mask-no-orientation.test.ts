/**
 * Masks of a NIfTI file with no orientation (sform_code and qform_code both
 * 0, issue #176 review). The image is the real example chest CT with only
 * those two header fields set to 0.
 *
 * Such a mask is written as the image is: codes 0, the image's dims and
 * voxel size, no transform. Every tool then reads image and mask the same
 * way round (FSL and nibabel by the Analyze rule, ITK and Slicer by theirs),
 * where a mask with an sform would be read one way and its image another.
 * A mask that an earlier version saved from such a file (an sform of the old
 * guess: RAS at the origin) is not taken as an Evaluate reference silently.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { writeNifti1Uint8 } from '../src/lib/export/nifti';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { affineSpacing } from '../src/lib/inference/orientation';
import { ORIENTATION_UNKNOWN_DESCRIP, descripWithOrientationNote } from '../src/lib/ohif/orientation-note';
import { legacyNoOrientationMaskProblem } from '../src/lib/datasets/seg-reference';

const chest = gunzipSync(readFileSync('examples/real/chest_ct.nii.gz'));

function withoutOrientation(): Uint8Array {
  const raw = Buffer.from(chest);
  raw.writeInt16LE(0, 252);
  raw.writeInt16LE(0, 254);
  return new Uint8Array(gzipSync(raw));
}

const header = (bytes: Uint8Array) => {
  const b = Buffer.from(bytes[0] === 0x1f ? gunzipSync(bytes) : bytes);
  return {
    dims: [b.readInt16LE(42), b.readInt16LE(44), b.readInt16LE(46)],
    pixdim: [b.readFloatLE(80), b.readFloatLE(84), b.readFloatLE(88)],
    qformCode: b.readInt16LE(252),
    sformCode: b.readInt16LE(254),
    descrip: b.subarray(148, 228).toString('latin1').replace(/\0+$/, ''),
  };
};

const rows = (a: number[][]) => [0, 1, 2].map((r) => [a[r]![0]!, a[r]![1]!, a[r]![2]!, a[r]![3]!] as [number, number, number, number]);

async function maskOf(image: Awaited<ReturnType<typeof readNifti>>, orientationUnknown: boolean) {
  const mask = new Uint8Array(image.voxels.length);
  // A block on the image's right-hand half in file order (x below the middle).
  for (let i = 0; i < mask.length; i++) if (i % image.dims[0] < image.dims[0] / 4) mask[i] = 1;
  const [x, y, z] = rows(image.affineRas);
  return writeNifti1Uint8({ mask, dims: image.dims, spacing: affineSpacing(image.affineRas), srowX: x!, srowY: y!, srowZ: z!, orientationUnknown });
}

describe('masks of a NIfTI file with no orientation (#176 review)', () => {
  it('are written with qform and sform codes 0 and the image’s dims and voxel size', async () => {
    const bytes = withoutOrientation();
    const image = await readNifti(bytes);
    expect(image.orientationUnknown).toBe(true);
    const mask = await maskOf(image, true);
    const h = header(mask);
    const src = header(bytes);
    expect([h.qformCode, h.sformCode]).toEqual([0, 0]);
    expect(h.dims).toEqual(src.dims);
    expect(h.pixdim.map((v) => Math.abs(v))).toEqual(src.pixdim.map((v) => Math.abs(v)));
    // Read back, it lies exactly where the image does, and says it has no orientation either.
    const back = await readNifti(mask);
    expect(back.orientationUnknown).toBe(true);
    expect(back.affineRas).toEqual(image.affineRas);
    expect(back.dims).toEqual(image.dims);
  });

  it('keep “TAMIAS label mask” in the description, then the note, within 79 characters', async () => {
    const image = await readNifti(withoutOrientation());
    const h = header(await maskOf(image, true));
    expect(h.descrip).toBe(`TAMIAS label mask; ${ORIENTATION_UNKNOWN_DESCRIP}`);
    const long = descripWithOrientationNote('TAMIAS label mask; model A very long model name that goes on and on 12.4.0-beta');
    expect(long.length).toBeLessThanOrEqual(79);
    expect(long.startsWith('TAMIAS label mask; model A very long')).toBe(true);
    expect(long.endsWith(`; ${ORIENTATION_UNKNOWN_DESCRIP}`)).toBe(true);
  });

  it('a file that says how it is oriented keeps its sform and qform (codes 1)', async () => {
    const image = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    expect(image.orientationUnknown).toBeUndefined();
    const h = header(await maskOf(image, false));
    expect([h.qformCode, h.sformCode]).toEqual([1, 1]);
    expect(h.descrip).toBe('TAMIAS label mask');
    expect((await readNifti(await maskOf(image, false))).affineRas).toEqual(image.affineRas);
  });
});

describe('an Evaluate reference saved by an earlier version from such a file', () => {
  /** What earlier versions wrote: an sform (code 1) of the old guess, RAS at the origin. */
  async function legacyMask(image: Awaited<ReturnType<typeof readNifti>>) {
    const s = affineSpacing(image.affineRas);
    const mask = new Uint8Array(image.voxels.length);
    return writeNifti1Uint8({ mask, dims: image.dims, spacing: s, srowX: [s[0], 0, 0, 0], srowY: [0, s[1], 0, 0], srowZ: [0, 0, s[2], 0] });
  }

  it('is recognised and explained, not used silently', async () => {
    const image = await readNifti(withoutOrientation());
    const ref = await readNifti(await legacyMask(image));
    const problem = legacyNoOrientationMaskProblem(ref, image);
    expect(problem).toMatch(/earlier version/);
    expect(problem).toMatch(/mirrored/);
  });

  it('passes a mask saved by this version, and any mask of an image that says how it is oriented', async () => {
    const image = await readNifti(withoutOrientation());
    expect(legacyNoOrientationMaskProblem(await readNifti(await maskOf(image, true)), image)).toBeNull();
    const oriented = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    expect(legacyNoOrientationMaskProblem(await readNifti(await legacyMask(oriented)), oriented)).toBeNull();
    // No image open (the Evaluate panel without a study): nothing to compare.
    expect(legacyNoOrientationMaskProblem(await readNifti(await legacyMask(image)), null)).toBeNull();
  });
});
