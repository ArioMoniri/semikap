import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { readNifti, readNrrd, readVolumeFile } from '../src/lib/ohif/volume-readers';

interface NiftiOpts {
  dims: [number, number, number];
  datatype?: number;
  values: number[];
  pixdim?: [number, number, number];
  sform?: number[][];
  qform?: { b: number; c: number; d: number; qfac: number; offset: [number, number, number] };
  slope?: number;
  inter?: number;
}

function buildNifti(o: NiftiOpts): Uint8Array {
  const dt = o.datatype ?? 4;
  const bpp = dt === 2 ? 1 : dt === 4 || dt === 512 ? 2 : 4;
  const off = 352;
  const buf = new Uint8Array(off + o.values.length * bpp);
  const v = new DataView(buf.buffer);
  v.setInt32(0, 348, true);
  v.setInt16(40, 3, true);
  o.dims.forEach((d, i) => v.setInt16(42 + 2 * i, d, true));
  v.setInt16(70, dt, true);
  v.setInt16(72, bpp * 8, true);
  const pd = o.pixdim ?? [1, 1, 1];
  v.setFloat32(76, o.qform?.qfac ?? 1, true);
  pd.forEach((p, i) => v.setFloat32(80 + 4 * i, p, true));
  v.setFloat32(108, off, true);
  v.setFloat32(112, o.slope ?? 1, true);
  v.setFloat32(116, o.inter ?? 0, true);
  if (o.qform) {
    v.setInt16(252, 1, true);
    v.setFloat32(256, o.qform.b, true);
    v.setFloat32(260, o.qform.c, true);
    v.setFloat32(264, o.qform.d, true);
    o.qform.offset.forEach((x, i) => v.setFloat32(268 + 4 * i, x, true));
  }
  if (o.sform) {
    v.setInt16(254, 2, true);
    o.sform.forEach((row, r) => row.forEach((x, c) => v.setFloat32(280 + 16 * r + 4 * c, x, true)));
  }
  buf.set([0x6e, 0x2b, 0x31, 0], 344);
  o.values.forEach((x, i) => {
    const p = off + i * bpp;
    if (dt === 2) v.setUint8(p, x);
    else if (dt === 4) v.setInt16(p, x, true);
    else if (dt === 512) v.setUint16(p, x, true);
    else if (dt === 16) v.setFloat32(p, x, true);
    else v.setInt32(p, x, true);
  });
  return buf;
}

describe('readNifti', () => {
  it('prefers the sform affine and keeps voxels', async () => {
    const sform = [
      [-0.5, 0, 0, 30],
      [0, 0.6, 0, -20],
      [0, 0, 2, 10],
    ];
    const vol = await readNifti(buildNifti({ dims: [2, 2, 2], values: [0, 1, 2, 3, 4, 5, 6, -7], sform }));
    expect(vol.dims).toEqual([2, 2, 2]);
    expect(Array.from(vol.voxels)).toEqual([0, 1, 2, 3, 4, 5, 6, -7]);
    expect(vol.voxels).toBeInstanceOf(Int16Array);
    vol.affineRas.slice(0, 3).flat().forEach((v, i) => expect(v).toBeCloseTo(sform.flat()[i]!, 5));
  });

  it('falls back to the qform quaternion (qfac -1 flips k)', async () => {
    const vol = await readNifti(
      buildNifti({
        dims: [1, 1, 2],
        values: [1, 2],
        pixdim: [1, 1, 3],
        qform: { b: 0, c: 0, d: 0, qfac: -1, offset: [5, 6, 7] },
      })
    );
    expect(vol.affineRas[2]).toEqual([0, 0, -3, 7]);
    expect(vol.affineRas[0]![3]).toBe(5);
  });

  it('applies scl_slope/scl_inter as Float32', async () => {
    const vol = await readNifti(
      buildNifti({ dims: [2, 1, 1], values: [10, 20], slope: 0.5, inter: -1, sform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] })
    );
    expect(vol.voxels).toBeInstanceOf(Float32Array);
    expect(Array.from(vol.voxels)).toEqual([4, 9]);
  });

  it('reads gzip-compressed files', async () => {
    const raw = buildNifti({ dims: [2, 1, 1], values: [3, 4], sform: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]] });
    const vol = await readNifti(new Uint8Array(gzipSync(raw)));
    expect(Array.from(vol.voxels)).toEqual([3, 4]);
  });

  it('decodes the bundled CT_AVM example', async () => {
    const bytes = new Uint8Array(readFileSync('examples/CT_AVM.nii.gz'));
    const vol = await readVolumeFile('CT_AVM.nii.gz', bytes);
    const [x, y, z] = vol.dims;
    expect(vol.voxels.length).toBe(x * y * z);
    expect(z).toBeGreaterThan(1);
  });
});

function nrrd(header: string, data: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(header + '\n\n');
  const out = new Uint8Array(head.length + data.length);
  out.set(head);
  out.set(data, head.length);
  return out;
}

describe('readNrrd', () => {
  it('raw little-endian short with LPS space directions', async () => {
    const data = new Uint8Array(new Int16Array([1, -2, 3, 4]).buffer);
    const vol = await readNrrd(
      nrrd(
        [
          'NRRD0004',
          'type: short',
          'dimension: 3',
          'space: left-posterior-superior',
          'sizes: 2 2 1',
          'space directions: (0.5,0,0) (0,0.7,0) (0,0,2)',
          'kinds: domain domain domain',
          'endian: little',
          'encoding: raw',
          'space origin: (10,20,30)',
        ].join('\n'),
        data
      )
    );
    expect(vol.dims).toEqual([2, 2, 1]);
    expect(Array.from(vol.voxels)).toEqual([1, -2, 3, 4]);
    // Stored as RAS: x/y negated.
    expect(vol.affineRas[0]).toEqual([-0.5, 0, 0, -10]);
    expect(vol.affineRas[1]).toEqual([0, -0.7, 0, -20]);
    expect(vol.affineRas[2]).toEqual([0, 0, 2, 30]);
  });

  it('gzip float in RAS space', async () => {
    const data = new Uint8Array(new Float32Array([1.5, 2.5]).buffer);
    const vol = await readNrrd(
      nrrd(
        [
          'NRRD0004',
          'type: float',
          'dimension: 3',
          'space: RAS',
          'sizes: 1 1 2',
          'space directions: (1,0,0) (0,1,0) (0,0,1)',
          'encoding: gzip',
          'space origin: (1,2,3)',
        ].join('\n'),
        new Uint8Array(gzipSync(data))
      )
    );
    expect(Array.from(vol.voxels)).toEqual([1.5, 2.5]);
    expect(vol.affineRas[0]).toEqual([1, 0, 0, 1]);
  });

  it('rejects detached data files with a clear message', async () => {
    await expect(
      readNrrd(nrrd(['NRRD0004', 'type: short', 'dimension: 3', 'sizes: 1 1 1', 'encoding: raw', 'data file: x.raw'].join('\n'), new Uint8Array()))
    ).rejects.toThrow(/detached/i);
  });
});
