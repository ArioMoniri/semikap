import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * Independent reading, cutting and thresholding of the real example CTs for
 * the "Label a folder" tests (unit: tests/prelabel-*.test.ts; browser:
 * e2e/prelabel.spec.ts). None of this calls the app's code: the NIfTI header
 * is read by hand here, and the threshold model's labels are worked out from
 * the voxels with the steps the manifest documents (docs/MODEL_LOADING.md):
 * voxel order, trilinear resampling to the model spacing, the window, a cut
 * at 0.5, nearest neighbour back to the image grid.
 */

export type Dims = [number, number, number];

export interface NodeNifti {
  dims: Dims;
  datatype: number;
  /** sform rows (voxel → RAS mm). */
  srow: number[][];
  /** Voxel values with scl_slope / scl_inter applied. */
  values: Float64Array;
}

const raw = (buf: Buffer | Uint8Array) => {
  const b = Buffer.from(buf);
  return b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b;
};

/** Read a NIfTI-1 file (uint8, int16 or float32) by hand. */
export function readNodeNifti(buf: Buffer | Uint8Array): NodeNifti {
  const b = raw(buf);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getInt32(0, true) !== 348) throw new Error('not a little-endian NIfTI-1 file');
  const dims: Dims = [v.getInt16(42, true), v.getInt16(44, true), v.getInt16(46, true)];
  const datatype = v.getInt16(70, true);
  const off = v.getFloat32(108, true);
  let slope = v.getFloat32(112, true);
  const inter = v.getFloat32(116, true);
  if (!slope) slope = 1;
  const n = dims[0] * dims[1] * dims[2];
  const values = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x =
      datatype === 2 ? v.getUint8(off + i) : datatype === 4 ? v.getInt16(off + 2 * i, true) : datatype === 16 ? v.getFloat32(off + 4 * i, true) : NaN;
    // As float32, the way the app keeps scaled voxels.
    values[i] = slope === 1 && inter === 0 ? x : Math.fround(x * Math.fround(slope) + Math.fround(inter));
  }
  const srow = [0, 1, 2].map((r) => [0, 1, 2, 3].map((c) => v.getFloat32(280 + 16 * r + 4 * c, true)));
  return { dims, datatype, srow, values };
}


/**
 * Slices `from` … `from + count - 1` of a NIfTI-1 file with no extensions,
 * written with the affine that puts them where they were: the sform's and
 * the qform's offsets move `from` slices along the third column.
 */
export function cutSlices(buf: Buffer | Uint8Array, from: number, count: number): Buffer {
  const b = raw(buf);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const [nx, ny] = [v.getInt16(42, true), v.getInt16(44, true)];
  const bytesPer = { 2: 1, 4: 2, 16: 4 }[v.getInt16(70, true)];
  if (!bytesPer || v.getFloat32(108, true) !== 352) throw new Error('unexpected NIfTI layout');
  const per = nx * ny * bytesPer;
  const out = Buffer.concat([b.subarray(0, 352), b.subarray(352 + from * per, 352 + (from + count) * per)]);
  const o = new DataView(out.buffer, out.byteOffset, out.byteLength);
  o.setInt16(46, count, true);
  const shift = [0, 1, 2].map((r) => from * o.getFloat32(280 + 16 * r + 8, true));
  for (let r = 0; r < 3; r++) o.setFloat32(280 + 16 * r + 12, o.getFloat32(280 + 16 * r + 12, true) + shift[r]!, true);
  // qoffset is the RAS position of voxel 0 as well: the same shift.
  for (let r = 0; r < 3; r++) o.setFloat32(268 + 4 * r, o.getFloat32(268 + 4 * r, true) + shift[r]!, true);
  return gzipSync(out);
}

/** The threshold model of the test kit as a manifest gives it. */
export interface ThresholdModel {
  /** 'native' or 'RAS'. */
  orientation: 'native' | 'RAS';
  spacing: [number, number, number];
  window: { level: number; width: number };
}

/** |det| of the affine's 3 × 3 part, in mm³: the volume of one voxel. */
export function voxelMm3(srow: number[][]): number {
  const m = srow;
  return Math.abs(
    m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) -
      m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) +
      m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!)
  );
}

/**
 * The labels the threshold model must give on the image's own grid:
 * label 1 where the windowed, resampled value is over 0.5.
 *
 * Voxel order: for RAS, model axis a is the image axis whose affine column
 * points mostly along world axis a, read backwards when it points the other
 * way. The images here are axis-aligned.
 */
export function thresholdLabels(img: NodeNifti, model: ThresholdModel, onModelGrid?: (windowed: Float32Array, dims: Dims) => void): Uint8Array {
  const [nx, ny, nz] = img.dims;
  const n = [nx, ny, nz];
  // Model axis a reads image axis src[a], flipped when flip[a].
  const src = [0, 1, 2];
  const flip = [false, false, false];
  if (model.orientation === 'RAS') {
    for (let c = 0; c < 3; c++) {
      const col = [0, 1, 2].map((r) => img.srow[r]![c]!);
      const world = col.map(Math.abs).indexOf(Math.max(...col.map(Math.abs)));
      src[world] = c;
      flip[world] = col[world]! < 0;
    }
  }
  const md = src.map((s) => n[s]!) as Dims;
  const mSpacing = src.map((s) => Math.hypot(img.srow[0]![s]!, img.srow[1]![s]!, img.srow[2]![s]!));
  // Image voxel index of model voxel (i, j, k).
  const imageIndex = (m: number[]) => {
    const p = [0, 0, 0];
    for (let a = 0; a < 3; a++) p[src[a]!] = flip[a] ? md[a]! - 1 - m[a]! : m[a]!;
    return p[0]! + nx * (p[1]! + ny * p[2]!);
  };
  const at = (i: number, j: number, k: number) => img.values[imageIndex([i, j, k])]!;

  // Resampled grid: the same physical extent at the model's spacing.
  const rd = [0, 1, 2].map((a) => Math.max(1, Math.round((md[a]! * mSpacing[a]!) / model.spacing[a]!)));
  const step = [0, 1, 2].map((a) => (md[a]! - 1) / Math.max(1, rd[a]! - 1));
  const lo = model.window.level - model.window.width / 2;
  const width = Math.max(1e-6, model.window.width);
  const marked = new Uint8Array(rd[0]! * rd[1]! * rd[2]!);
  const windowed = new Float32Array(rd[0]! * rd[1]! * rd[2]!);
  for (let k = 0; k < rd[2]!; k++) {
    for (let j = 0; j < rd[1]!; j++) {
      for (let i = 0; i < rd[0]!; i++) {
        const f = [i * step[0]!, j * step[1]!, k * step[2]!];
        const b = f.map(Math.floor);
        const t = f.map((x, a) => x - b[a]!);
        const u = b.map((x, a) => Math.min(x + 1, md[a]! - 1));
        // Along x, then y, then z.
        const lerp = (p: number, q: number, s: number) => p * (1 - s) + q * s;
        const x0 = (j0: number, k0: number) => lerp(at(b[0]!, j0, k0), at(u[0]!, j0, k0), t[0]!);
        const y0 = (k0: number) => lerp(x0(b[1]!, k0), x0(u[1]!, k0), t[1]!);
        const value = lerp(y0(b[2]!), y0(u[2]!), t[2]!);
        const x = Math.min(1, Math.max(0, (Math.fround(value) - lo) / width));
        marked[i + rd[0]! * (j + rd[1]! * k)] = Math.fround(x) > 0.5 ? 1 : 0;
        windowed[i + rd[0]! * (j + rd[1]! * k)] = x;
      }
    }
  }
  onModelGrid?.(windowed, rd as Dims);
  // Nearest neighbour back to the model grid, then to the image's voxel order.
  const out = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < md[2]!; k++) {
    const sk = Math.min(rd[2]! - 1, Math.floor(((k + 0.5) * rd[2]!) / md[2]!));
    for (let j = 0; j < md[1]!; j++) {
      const sj = Math.min(rd[1]! - 1, Math.floor(((j + 0.5) * rd[1]!) / md[1]!));
      for (let i = 0; i < md[0]!; i++) {
        const si = Math.min(rd[0]! - 1, Math.floor(((i + 0.5) * rd[0]!) / md[0]!));
        out[imageIndex([i, j, k])] = marked[si + rd[0]! * (sj + rd[1]! * sk)]!;
      }
    }
  }
  return out;
}

/** Voxels with label 1. */
export const countOnes = (labels: ArrayLike<number>) => {
  let n = 0;
  for (let i = 0; i < labels.length; i++) if (labels[i] === 1) n++;
  return n;
};

/**
 * The margin between the top two class scores the threshold model must give (#135). The
 * graph outputs (0.5 - x, x - 0.5) for its input x, so a voxel it marks (x > 0.5) has margin
 * 2x - 1. Per slice of the resampled grid the model ran on: [sum, voxels]; and the case mean.
 */
export function thresholdMargins(img: NodeNifti, model: ThresholdModel): { mean: number; voxels: number; slices: Array<[number, number]> } {
  let slices: Array<[number, number]> = [];
  thresholdLabels(img, model, (w, [rx, ry, rz]) => {
    slices = Array.from({ length: rz }, () => [0, 0] as [number, number]);
    for (let k = 0; k < rz; k++) {
      for (let i = k * rx * ry; i < (k + 1) * rx * ry; i++) {
        if (w[i]! > 0.5) {
          slices[k]![0] += 2 * w[i]! - 1;
          slices[k]![1]++;
        }
      }
    }
  });
  const sum = slices.reduce((a, s) => a + s[0], 0);
  const voxels = slices.reduce((a, s) => a + s[1], 0);
  return { mean: sum / voxels, voxels, slices };
}
