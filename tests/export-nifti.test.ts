import { describe, expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { gzipBytes, niftiQuaternion, writeNifti1Uint8 } from '../src/lib/export/nifti';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { quaternionAffine, type Affine } from '../src/lib/ohif/geometry';

type Row4 = [number, number, number, number];

/**
 * Reference qform fields computed with nibabel 5.5 (`Nifti1Header.set_qform(affine)`)
 * for the affines below (rows 0..2 of the voxel→RAS matrix).
 */
const NIBABEL: Record<string, { affine: Row4[]; quatern: [number, number, number]; qfac: number; qform: Row4[] }> = {
  // OHIF display grid of a RAS file: x and y flipped, k reversed (det < 0).
  lps_display_neg_k: {
    affine: [[-0.72, 0, 0, 110.2], [0, -0.721, 0, 104.6], [0, 0, -1, 88.9]],
    quatern: [0, 0, 1],
    qfac: -1,
    qform: [[-0.720000029, 0, 0, 110.199997], [0, -0.721000016, 0, 104.599998], [0, 0, -1, 88.9000015]],
  },
  ras_identity: {
    affine: [[0.72, 0, 0, -73.398], [0, 0.721, 0, -69.694], [0, 0, 1, -64.11]],
    quatern: [0, 0, 0],
    qfac: 1,
    qform: [[0.720000029, 0, 0, -73.3980026], [0, 0.721000016, 0, -69.6940002], [0, 0, 1, -64.1100006]],
  },
  flip_x_only: {
    affine: [[-1, 0, 0, 90], [0, 1, 0, -126], [0, 0, 2.5, -72]],
    quatern: [0, 1, 0],
    qfac: -1,
    qform: [[-1, 0, 0, 90], [0, 1, 0, -126], [0, 0, 2.5, -72]],
  },
  permuted_sagittal: {
    affine: [[0, 0, -1.2, 80], [0.9, 0, 0, -120], [0, -0.9, 0, 100]],
    quatern: [-0.5, -0.5, 0.5],
    qfac: 1,
    qform: [[0, 0, -1.20000005, 80], [0.899999976, 0, 0, -120], [0, -0.899999976, 0, 100]],
  },
  oblique: {
    affine: [
      [0.770317617, -0.215303659, 0.0299474035, -12.5],
      [0.190018573, 0.704226535, 0.616067848, 33.25],
      [-0.102487612, -0.312584903, 1.36731985, -40],
    ],
    quatern: [-0.206801414, 0.0382085852, 0.130734816],
    qfac: 1,
    qform: [
      [0.77031763, -0.215303656, 0.0299474009, -12.5],
      [0.190018569, 0.704226543, 0.616067867, 33.25],
      [-0.102487612, -0.312584918, 1.36731984, -40],
    ],
  },
  oblique_flipped: {
    affine: [
      [0.419218069, -0.106929062, -1.54511422, 5],
      [-0.103955845, -0.58688856, 0, 6],
      [-0.251891629, 0.0642494622, -2.5715019, 7],
    ],
    quatern: [0.958351612, -0.100726813, -0.265774429],
    qfac: 1,
    qform: [
      [0.419218062, -0.106929412, -1.5451137, 5],
      [-0.103955568, -0.586888655, 6.14066186e-6, 6],
      [-0.251891755, 0.0642482413, -2.57150222, 7],
    ],
  },
};

function header(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const f = (o: number) => v.getFloat32(o, true);
  return {
    qformCode: v.getInt16(252, true),
    sformCode: v.getInt16(254, true),
    qfac: f(76),
    pixdim: [f(80), f(84), f(88)] as [number, number, number],
    quatern: [f(256), f(260), f(264)] as [number, number, number],
    qoffset: [f(268), f(272), f(276)] as [number, number, number],
    srow: [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => f(280 + 16 * r + 4 * c))),
  };
}

function expectAffineClose(a: number[][], b: number[][], tol: number) {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) expect(Math.abs(a[r]![c]! - b[r]![c]!)).toBeLessThan(tol);
}

describe('writeNifti1Uint8 qform', () => {
  for (const [name, ref] of Object.entries(NIBABEL)) {
    it(`matches nibabel's qform for ${name}`, () => {
      const [x, y, z] = ref.affine;
      const bytes = writeNifti1Uint8({ mask: new Uint8Array(4 * 5 * 6), dims: [4, 5, 6], spacing: [1, 1, 1], srowX: x!, srowY: y!, srowZ: z! });
      const h = header(bytes);
      expect(h.qformCode).toBe(1);
      expect(h.sformCode).toBe(1);
      expect(h.qfac).toBe(ref.qfac);
      // q and -q are the same rotation; NIfTI keeps a >= 0, which leaves the
      // sign free only when a == 0 (180° rotations).
      const sign = h.quatern.reduce((s, v, i) => s + v * ref.quatern[i]!, 0) < 0 ? -1 : 1;
      h.quatern.forEach((v, i) => expect(v * sign).toBeCloseTo(ref.quatern[i]!, 5));
      // The qform affine a reader rebuilds equals nibabel's and the sform.
      const q = quaternionAffine({ b: h.quatern[0], c: h.quatern[1], d: h.quatern[2], qfac: h.qfac, pixdim: h.pixdim, offset: h.qoffset });
      expectAffineClose(q, ref.qform, 1e-4);
      expectAffineClose(q, h.srow, 1e-4);
      expectAffineClose(h.srow, ref.affine, 1e-5);
    });
  }

  it('a reader that only uses the qform places voxels where the sform does', async () => {
    const ref = NIBABEL.lps_display_neg_k!;
    const [x, y, z] = ref.affine;
    const bytes = writeNifti1Uint8({ mask: new Uint8Array(4 * 5 * 6), dims: [4, 5, 6], spacing: [1, 1, 1], srowX: x!, srowY: y!, srowZ: z! });
    const viaSform = (await readNifti(bytes)).affineRas;
    const qOnly = bytes.slice();
    new DataView(qOnly.buffer).setInt16(254, 0, true);
    const viaQform = (await readNifti(qOnly)).affineRas;
    expectAffineClose(viaQform, viaSform, 1e-4);
  });

  it('without srow rows writes spacing on the diagonal and an identity rotation', () => {
    const h = header(writeNifti1Uint8({ mask: new Uint8Array(8), dims: [2, 2, 2], spacing: [0.5, 0.6, 2], origin: [1, 2, 3] }));
    expect(h.quatern).toEqual([0, 0, 0]);
    expect(h.qfac).toBe(1);
    expect(h.pixdim.map((v) => +v.toFixed(5))).toEqual([0.5, 0.6, 2]);
    expect(h.qoffset).toEqual([1, 2, 3]);
  });

  it('niftiQuaternion keeps a >= 0 and unit length', () => {
    const r: Affine = [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    const q = niftiQuaternion(r);
    const a = Math.sqrt(Math.max(0, 1 - q.b * q.b - q.c * q.c - q.d * q.d));
    expect(a).toBeGreaterThanOrEqual(0);
    expect(q.d).toBeCloseTo(Math.SQRT1_2, 6);
    expect(q.qfac).toBe(1);
  });
});

describe('gzipBytes', () => {
  it('writes a gzip stream any reader can inflate (.nii.gz)', async () => {
    const nii = writeNifti1Uint8({ mask: new Uint8Array(24).fill(1), dims: [2, 3, 4], spacing: [1, 1, 1] });
    const gz = await gzipBytes(nii);
    expect([gz[0], gz[1]]).toEqual([0x1f, 0x8b]);
    expect(new Uint8Array(gunzipSync(gz))).toEqual(nii);
    expect((await readNifti(gz)).dims).toEqual([2, 3, 4]);
  });
});
