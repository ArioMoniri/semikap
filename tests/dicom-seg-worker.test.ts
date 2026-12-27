import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';
import { readDicomReferenceInWorker, type DicomReferenceOutcome, type SegReadMessage, type SegReadRequest } from '../src/lib/datasets/dicom-seg-runner';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';
import { segReferenceProblem } from '../src/lib/datasets/seg-reference';
import { segFile, type SegFrameSpec } from './fixtures/dicom-seg-file';

/**
 * Issue #188: a DICOM-SEG reference is read in a worker. The worker module
 * (src/workers/dicom-seg.worker.ts) runs here behind a stand-in for the
 * worker boundary that passes every message through structuredClone with its
 * transfer list, as postMessage does. The mask it returns is the main-thread
 * reader's voxel for voxel, and so are the scores, on SEGs made from the two
 * real CTs in examples/: RLE LABELMAP on a finer grid than the CT (labels
 * sampled from the CT's own voxels over a level), as OHIF and TAMIAS write them.
 */

type V3 = [number, number, number];

/** The NIfTI's grid (LPS) and the voxels over the level. */
function load(path: string, threshold: (v: number) => boolean) {
  const raw = gunzipSync(readFileSync(path));
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)] as V3;
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  const slope = v.getFloat32(112, true) || 1;
  const inter = v.getFloat32(116, true);
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  const col = (c: number): V3 => [-srow[0]![c]!, -srow[1]![c]!, srow[2]![c]!];
  const len = (a: number[]) => Math.hypot(a[0]!, a[1]!, a[2]!);
  const unit = (a: V3): V3 => [a[0] / len(a), a[1] / len(a), a[2] / len(a)];
  const truth = new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (let o = 0; o < truth.length; o++) {
    const x = (datatype === 2 ? v.getUint8(off + o) : v.getInt16(off + 2 * o, true)) * slope + inter;
    if (threshold(x)) truth[o] = 1;
  }
  const geometry: VolumeGeometry = {
    dims,
    spacing: [len(col(0)), len(col(1)), len(col(2))],
    origin: col(3),
    direction: [...unit(col(0)), ...unit(col(1)), ...unit(col(2))],
  };
  return { geometry, truth };
}

/** The labels as an RLE LABELMAP SEG on a grid `f` times finer per axis over the same extent. */
function fineSeg(g: VolumeGeometry, truth: Uint8Array, f: V3): Uint8Array {
  const [nx, ny, nz] = g.dims;
  const fine = [nx * f[0], ny * f[1], nz * f[2]];
  const dir = (a: number) => g.direction.slice(3 * a, 3 * a + 3);
  const u0 = f.map((s) => -0.5 + 1 / (2 * s));
  const pos = (u: number[]) => [0, 1, 2].map((x) => g.origin[x]! + u.reduce((s, ui, a) => s + ui * g.spacing[a]! * dir(a)[x]!, 0));
  const src = (a: number, i: number, n: number) => Math.min(n - 1, Math.max(0, Math.round(u0[a]! + i / f[a]!)));
  const frames: SegFrameSpec[] = [];
  for (let kf = 0; kf < fine[2]!; kf++) {
    const k = src(2, kf, nz);
    const pixels = new Uint8Array(fine[0]! * fine[1]!);
    for (let jf = 0; jf < fine[1]!; jf++)
      for (let i = 0; i < fine[0]!; i++) pixels[jf * fine[0]! + i] = truth[src(0, i, nx) + nx * (src(1, jf, ny) + ny * k)]!;
    frames.push({ position: pos([u0[0]!, u0[1]!, u0[2]! + kf / f[2]]), pixels });
  }
  return segFile({
    type: 'LABELMAP',
    bits: 8,
    rle: true,
    rows: fine[1],
    columns: fine[0],
    frames,
    segments: [{ number: 1, label: 'bright_voxels' }],
    pixelSpacing: [g.spacing[1] / f[1], g.spacing[0] / f[0]],
    spacingBetweenSlices: g.spacing[2] / f[2],
    sharedOrientation: [...dir(0), ...dir(1)],
    referencedSeries: null,
  });
}

/** The same file with its Modality value ("SEG") replaced by `to` (same length). */
function modality(bytes: Uint8Array, to: string): Uint8Array {
  const out = new Uint8Array(bytes);
  // (0008,0060) CS, explicit little endian: tag, "CS", length 4, "SEG ".
  for (let i = 132; i < out.length - 12; i++) {
    if (out[i] === 0x08 && out[i + 1] === 0 && out[i + 2] === 0x60 && out[i + 3] === 0 && out[i + 4] === 0x43 && out[i + 5] === 0x53) {
      const v = (to + '    ').slice(0, out[i + 6]!);
      for (let k = 0; k < v.length; k++) out[i + 8 + k] = v.charCodeAt(k);
      return out;
    }
  }
  throw new Error('no Modality element');
}

function dice(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let x = 0;
  let y = 0;
  let both = 0;
  for (let i = 0; i < b.length; i++) {
    if (a[i]! > 0) x++;
    if (b[i]! > 0) y++;
    if (a[i]! > 0 && b[i]! > 0) both++;
  }
  return (2 * both) / (x + y);
}

const g = globalThis as unknown as { self?: unknown };
afterEach(() => {
  delete g.self;
});

/** Load the worker module in this realm behind a postMessage stand-in. */
async function fakeWorker() {
  const listeners: Record<string, Array<(e: { data: unknown }) => void>> = { message: [], error: [] };
  let terminated = false;
  const moved: ArrayBuffer[] = [];
  const scope: { onmessage?: (e: { data: SegReadRequest }) => void; postMessage: (m: SegReadMessage, t?: Transferable[]) => void } = {
    postMessage(m, transfer = []) {
      if (terminated) return;
      const copy = structuredClone(m, { transfer });
      moved.push(...(transfer as ArrayBuffer[]));
      for (const l of listeners.message!) l({ data: copy });
    },
  };
  g.self = scope;
  vi.resetModules();
  await import('../src/workers/dicom-seg.worker.ts');
  const worker = {
    addEventListener: (type: string, l: (e: { data: unknown }) => void) => listeners[type]?.push(l),
    removeEventListener: () => undefined,
    postMessage(m: SegReadRequest, transfer: Transferable[] = []) {
      const copy = structuredClone(m, { transfer });
      queueMicrotask(() => scope.onmessage!({ data: copy }));
    },
    terminate() {
      terminated = true;
    },
  } as unknown as Worker;
  return { worker, terminated: () => terminated, moved };
}

/** The SEG the outcome holds (fails the test for any other outcome). */
function segOf(o: DicomReferenceOutcome) {
  if (o.kind !== 'seg') throw new Error(`expected a SEG, got ${o.kind}`);
  return o.seg;
}

const CTS = [
  { name: 'chest_ct', path: 'examples/real/chest_ct.nii.gz', threshold: (v: number) => v > 150, fine: [2, 2, 3] as V3 },
  { name: 'CT_AVM', path: 'examples/CT_AVM.nii.gz', threshold: (v: number) => v / 255 > 0.5, fine: [2, 2, 2] as V3 },
];

describe('DICOM-SEG reference in a worker (#188)', () => {
  for (const ct of CTS) {
    it(`${ct.name}: the worker's mask is the main-thread reader's, voxel for voxel, and scores the same`, async () => {
      const { geometry, truth } = load(ct.path, ct.threshold);
      const bytes = fineSeg(geometry, truth, ct.fine);
      const page = readDicomSeg(bytes, geometry);
      const fw = await fakeWorker();
      const before = bytes.slice();
      const off = segOf(await readDicomReferenceInWorker(bytes, geometry, undefined, { makeWorker: () => fw.worker }));
      // The page keeps its own copy of the file.
      expect(bytes.byteLength).toBe(before.byteLength);
      expect(Buffer.from(bytes).equals(Buffer.from(before))).toBe(true);
      // The mask moved to the page, and the worker was ended.
      expect(fw.moved).toHaveLength(1);
      expect(fw.terminated()).toBe(true);
      expect(off.dims).toEqual(page.dims);
      expect(off.spacing).toEqual(page.spacing);
      expect(off.segmentNames).toEqual(page.segmentNames);
      expect(off.note).toEqual(page.note);
      expect(off.mask.length).toBe(page.mask.length);
      let differ = 0;
      for (let i = 0; i < page.mask.length; i++) if (off.mask[i] !== page.mask[i]) differ++;
      expect(differ).toBe(0);
      // Scores against the CT's own voxels: the same on both paths, and the SEG lands back on them.
      expect(dice(off.mask, truth)).toBe(dice(page.mask, truth));
      expect(dice(off.mask, truth)).toBe(1);
    }, 120_000);
  }

  it('a file the reader refuses: the same sentence from the worker', async () => {
    const { geometry, truth } = load(CTS[0]!.path, CTS[0]!.threshold);
    const whole = fineSeg(geometry, truth, [1, 1, 1]);
    // Cut short in the pixel data: the header reads, the frames do not.
    const bytes = whole.slice(0, whole.length - 2000);
    let inPage = '';
    try {
      readDicomSeg(bytes, geometry);
    } catch (e) {
      inPage = (e as Error).message;
    }
    expect(inPage).not.toBe('');
    const fw = await fakeWorker();
    await expect(readDicomReferenceInWorker(bytes, geometry, undefined, { makeWorker: () => fw.worker })).rejects.toThrow(inPage);
  });

  it('the worker says what the page said: a SEG of another series, and a file that is not a SEG', async () => {
    const { geometry, truth } = load(CTS[0]!.path, CTS[0]!.threshold);
    const ofSeries = segFile({
      type: 'LABELMAP',
      bits: 8,
      rle: true,
      rows: geometry.dims[1],
      columns: geometry.dims[0],
      frames: [{ position: [...geometry.origin], pixels: truth.subarray(0, geometry.dims[0] * geometry.dims[1]) }],
      segments: [{ number: 1, label: 'bright_voxels' }],
      pixelSpacing: [geometry.spacing[1], geometry.spacing[0]],
      sharedOrientation: geometry.direction.slice(0, 6),
      referencedSeries: '2.25.1',
    });
    const fw = await fakeWorker();
    const other = await readDicomReferenceInWorker(ofSeries, geometry, { seriesInstanceUID: '2.25.2' }, { makeWorker: () => fw.worker });
    expect(other.kind).toBe('problem');
    expect(other).toEqual({ kind: 'problem', message: segReferenceProblem(ofSeries, { seriesInstanceUID: '2.25.2' }) });
    // Same series: read.
    const fw2 = await fakeWorker();
    expect((await readDicomReferenceInWorker(ofSeries, geometry, { seriesInstanceUID: '2.25.1' }, { makeWorker: () => fw2.worker })).kind).toBe('seg');
    // A CT slice is DICOM but not a SEG: left to the page (RTSTRUCT and the rest).
    const ct = new Uint8Array(ofSeries);
    const fw3 = await fakeWorker();
    const notSeg = await readDicomReferenceInWorker(modality(ct, 'CT'), geometry, undefined, { makeWorker: () => fw3.worker });
    expect(notSeg).toEqual({ kind: 'not-seg' });
  });

  it('where no worker starts, the reader runs in the page', async () => {
    const { geometry, truth } = load(CTS[0]!.path, CTS[0]!.threshold);
    const bytes = fineSeg(geometry, truth, [1, 1, 1]);
    const out = segOf(await readDicomReferenceInWorker(bytes, geometry, undefined, { makeWorker: () => null }));
    expect(Buffer.from(out.mask).equals(Buffer.from(readDicomSeg(bytes, geometry).mask))).toBe(true);
  });
});
