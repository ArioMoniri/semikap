import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readDicomSeg } from '../src/lib/datasets/dicom-seg-import';
import type { VolumeGeometry } from '../src/lib/ohif/geometry';
import { segFile, type SegFrameSpec } from './fixtures/dicom-seg-file';

/**
 * Review of PR #183 (H2, M5) on the two real CTs in examples/: SEGs on other
 * grids than the open series (coarser, finer, tilted, sparse) are read into
 * exactly what an independent nearest-neighbour resampling, written here,
 * gives. The reference region is the voxels the threshold test model labels,
 * cut to one octant so no flip or transpose maps it onto itself.
 */

type V3 = [number, number, number];
interface Grid {
  dims: V3;
  spacing: V3;
  origin: V3;
  r: V3;
  c: V3;
  n: V3;
}
const toVG = (g: Grid): VolumeGeometry => ({ dims: g.dims, spacing: g.spacing, origin: g.origin, direction: [...g.r, ...g.c, ...g.n] });
const dot = (a: number[], b: number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const unit = (a: number[]): V3 => {
  const l = Math.hypot(a[0]!, a[1]!, a[2]!);
  return [a[0]! / l, a[1]! / l, a[2]! / l];
};
const centre = (g: Grid, i: number, j: number, k: number): V3 =>
  [0, 1, 2].map((a) => g.origin[a]! + i * g.spacing[0] * g.r[a]! + j * g.spacing[1] * g.c[a]! + k * g.spacing[2] * g.n[a]!) as V3;

/** The NIfTI's own grid (LPS) and the region: threshold, one octant. */
function load(path: string, threshold: (v: number) => boolean): { grid: Grid; truth: Uint8Array } {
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
  const grid: Grid = { dims, spacing: [len(col(0)), len(col(1)), len(col(2))], origin: col(3), r: unit(col(0)), c: unit(col(1)), n: unit(col(2)) };
  const [nx, ny, nz] = dims;
  const truth = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const o = i + nx * (j + ny * k);
        const x = (datatype === 2 ? v.getUint8(off + o) : v.getInt16(off + 2 * o, true)) * slope + inter;
        if (threshold(x) && i < nx * 0.6 && j < ny * 0.6 && k > nz * 0.35) truth[o] = 1;
      }
  return { grid, truth };
}

/** Labels on `src` sampled at the voxel centres of `dst`, nearest neighbour, ties floor(x + 0.5). */
function nn(src: Grid, labels: ArrayLike<number>, dst: Grid): Uint8Array {
  const out = new Uint8Array(dst.dims[0] * dst.dims[1] * dst.dims[2]);
  const [sx, sy, sz] = src.dims;
  let o = 0;
  for (let k = 0; k < dst.dims[2]; k++)
    for (let j = 0; j < dst.dims[1]; j++)
      for (let i = 0; i < dst.dims[0]; i++, o++) {
        const p = centre(dst, i, j, k);
        const d = [p[0] - src.origin[0], p[1] - src.origin[1], p[2] - src.origin[2]];
        const u = Math.floor(dot(d, src.r) / src.spacing[0] + 0.5);
        const w = Math.floor(dot(d, src.c) / src.spacing[1] + 0.5);
        const z = Math.floor(dot(d, src.n) / src.spacing[2] + 0.5);
        if (u >= 0 && w >= 0 && z >= 0 && u < sx && w < sy && z < sz) out[o] = labels[u + sx * (w + sy * z)]!;
      }
  return out;
}

/** One frame per slice of `g` (slices with no voxel left out unless `keepEmpty`), positions from `g`. */
function frames(g: Grid, labels: ArrayLike<number>, keepEmpty: boolean, keep: (k: number) => boolean = () => true): SegFrameSpec[] {
  const [nx, ny, nz] = g.dims;
  const out: SegFrameSpec[] = [];
  for (let k = 0; k < nz; k++) {
    if (!keep(k)) continue;
    const px = Array.from(labels.slice(k * nx * ny, (k + 1) * nx * ny) as ArrayLike<number>);
    if (!keepEmpty && !px.some(Boolean)) continue;
    out.push({ segment: 1, position: centre(g, 0, 0, k), pixels: px });
  }
  return out;
}

function seg(g: Grid, fr: SegFrameSpec[], spacingBetweenSlices?: number): Uint8Array {
  return segFile({
    type: 'BINARY',
    rows: g.dims[1],
    columns: g.dims[0],
    pixelSpacing: [g.spacing[1], g.spacing[0]],
    sharedOrientation: [...g.r, ...g.c],
    ...(spacingBetweenSlices !== undefined ? { spacingBetweenSlices } : {}),
    // Reversed: frame order never decides the slice.
    frames: [...fr].reverse(),
  });
}

function compare(app: ArrayLike<number>, want: ArrayLike<number>): { dice: number; differ: number; voxels: number } {
  let a = 0;
  let b = 0;
  let both = 0;
  let differ = 0;
  for (let i = 0; i < want.length; i++) {
    const x = app[i]! > 0;
    const y = want[i]! > 0;
    if (x) a++;
    if (y) b++;
    if (x && y) both++;
    if (x !== y) differ++;
  }
  return { dice: a + b ? (2 * both) / (a + b) : 1, differ, voxels: b };
}

const CTS = [
  { name: 'chest_ct', path: 'examples/real/chest_ct.nii.gz', threshold: (v: number) => v > 150 },
  { name: 'CT_AVM', path: 'examples/CT_AVM.nii.gz', threshold: (v: number) => v / 255 > 0.5 },
];

for (const ct of CTS) {
  describe(`DICOM-SEG on other grids than the open series: ${ct.name}`, () => {
    const { grid: T, truth } = load(ct.path, ct.threshold);
    const [nx, ny, nz] = T.dims;
    const open = toVG(T);
    const at = (a: number, f: [number, number, number]) => T.origin[a]! + f[0] * T.spacing[0] * T.r[a]! + f[1] * T.spacing[1] * T.c[a]! + f[2] * T.spacing[2] * T.n[a]!;
    const shifted = (f: [number, number, number]) => [0, 1, 2].map((a) => at(a, f)) as V3;
    const results: string[] = [];
    const check = (name: string, bytes: Uint8Array, want: Uint8Array, note?: RegExp) => {
      const out = readDicomSeg(bytes, open);
      const r = compare(out.mask, want);
      results.push(`${ct.name} | ${name} | Dice ${r.dice.toFixed(4)} | differing ${r.differ} of ${r.voxels}`);
      if (r.differ) console.log(results.join('\n'));
      expect(r.voxels).toBeGreaterThan(500);
      expect(r.differ).toBe(0);
      if (note) expect(out.note).toMatch(note);
      return out;
    };

    it('coarser SEG (half in-plane, double slice step): placed as nearest-neighbour resampling places it (H2)', () => {
      const H: Grid = {
        ...T,
        dims: [Math.floor(nx / 2), Math.floor(ny / 2), Math.floor(nz / 2)],
        spacing: [T.spacing[0] * 2, T.spacing[1] * 2, T.spacing[2] * 2],
        origin: shifted([0.5, 0.5, 0.5]),
      };
      const s = nn(T, truth, H);
      const want = nn(H, s, T);
      check('coarse, all frames, Spacing Between Slices given', seg(H, frames(H, s, true), H.spacing[2]), want);
      check('coarse, all frames, no Spacing Between Slices', seg(H, frames(H, s, true)), want, /taken as .* from the positions of its frames/);
      check('coarse, empty frames left out, Spacing Between Slices given', seg(H, frames(H, s, false), H.spacing[2]), want);
      // Frames on every other slice of the open series, pixels twice as large: a coarser stack, not a sparse one.
      const H2: Grid = { ...H, origin: shifted([0.5, 0.5, 0]) };
      const s2 = nn(T, truth, H2);
      check('coarse, frames on every other open slice, no Spacing Between Slices', seg(H2, frames(H2, s2, true)), nn(H2, s2, T), /taken as/);
      console.log(results.splice(0).join('\n'));
    }, 120_000);

    it('sparse SEG on the open grid (every other slice drawn): the slices between stay empty', () => {
      const keep = (k: number) => k % 2 === 0;
      const want = new Uint8Array(truth);
      for (let k = 0; k < nz; k++) if (!keep(k)) want.fill(0, k * nx * ny, (k + 1) * nx * ny);
      check('sparse, Spacing Between Slices = series step', seg(T, frames(T, truth, false, keep), T.spacing[2]), want);
      check('sparse, no Spacing Between Slices', seg(T, frames(T, truth, false, keep)), want, /slices between them were read as empty/);
      console.log(results.splice(0).join('\n'));
    }, 120_000);

    it('finer SEG and tilted SEG with no Spacing Between Slices: the step from the frame positions (M5)', () => {
      // About twice as many slices over the same span, 101 × 101 pixels, moved by a fraction of a voxel
      // so that no voxel centre of the open series lies halfway between two of its pixels.
      const nzF = Math.round(nz * 1.95);
      const F: Grid = {
        ...T,
        dims: [101, 101, nzF],
        origin: shifted([0.37, 0.29, 0.41]),
        spacing: [(T.spacing[0] * nx) / 101, (T.spacing[1] * ny) / 101, (T.spacing[2] * (nz - 1)) / (nzF - 1)],
      };
      const sf = nn(T, truth, F);
      check('finer, no Spacing Between Slices', seg(F, frames(F, sf, true)), nn(F, sf, T), /taken as/);

      // Slices tilted 3 degrees about the column axis.
      const th = (3 * Math.PI) / 180;
      const r3 = unit([0, 1, 2].map((a) => Math.cos(th) * T.r[a]! + Math.sin(th) * T.n[a]!));
      const n3 = unit([0, 1, 2].map((a) => -Math.sin(th) * T.r[a]! + Math.cos(th) * T.n[a]!));
      const G: Grid = { ...T, r: r3, n: n3 };
      const sg = nn(T, truth, G);
      // Every other slice drawn, Spacing Between Slices given: the slices between are empty.
      const keep = (k: number) => k % 2 === 0;
      const sparse = new Uint8Array(sg);
      for (let k = 0; k < nz; k++) if (!keep(k)) sparse.fill(0, k * nx * ny, (k + 1) * nx * ny);
      check('tilted 3 degrees, every other slice drawn, Spacing Between Slices given', seg(G, frames(G, sg, false, keep), T.spacing[2]), nn(G, sparse, T));
      // The same frames with no Spacing Between Slices describe a stack twice as far apart: read as that, and said.
      const G2: Grid = { ...G, dims: [nx, ny, Math.ceil(nz / 2)], spacing: [T.spacing[0], T.spacing[1], 2 * T.spacing[2]] };
      const s2 = new Uint8Array(nx * ny * G2.dims[2]);
      for (let k = 0; k < G2.dims[2]; k++) s2.set(sg.subarray(2 * k * nx * ny, (2 * k + 1) * nx * ny), k * nx * ny);
      const kept = frames(G, sg, false, keep);
      const lo = Math.min(...kept.map((f) => dot(f.position!, G.n)));
      const G2o: Grid = { ...G2, origin: kept.find((f) => dot(f.position!, G.n) === lo)!.position as V3 };
      const k0 = Math.round((lo - dot(G.origin, G.n)) / (2 * T.spacing[2]));
      const s2o = s2.slice(k0 * nx * ny);
      const G2c: Grid = { ...G2o, dims: [nx, ny, G2.dims[2] - k0] };
      check('tilted 3 degrees, every other slice drawn, no Spacing Between Slices', seg(G, kept), nn(G2c, s2o, T), /taken as/);
      console.log(results.splice(0).join('\n'));
    }, 120_000);

    it('Spacing Between Slices 0.1 % off on the open series\u2019 slices: the frames\u2019 own step is used, and it says so', () => {
      const rounded = /^The file gives its Spacing Between Slices as [\d.]+ mm, but its frames lie [\d.]+ mm apart; [\d.]+ mm was used\.$/;
      // The open series' own slices, every frame kept, the spacing written 0.1 % too large.
      check('open grid, Spacing Between Slices 0.1 % too large', seg(T, frames(T, truth, true), T.spacing[2] * 1.001), truth, rounded);
      console.log(results.splice(0).join('\n'));
    }, 120_000);

    it('Spacing Between Slices printed to 3 decimals on 300 thin slices: the frames\u2019 own step is used, and it says so', () => {
      const rounded = /^The file gives its Spacing Between Slices as [\d.]+ mm, but its frames lie [\d.]+ mm apart; [\d.]+ mm was used\.$/;
      // 300 thinner slices over the same span, 101 × 101 pixels, moved off half-voxel ties; spacing printed to 3 decimals.
      const F: Grid = {
        ...T,
        dims: [101, 101, 300],
        origin: shifted([0.37, 0.29, 0.41]),
        spacing: [(T.spacing[0] * nx) / 101, (T.spacing[1] * ny) / 101, (T.spacing[2] * (nz - 1)) / 299],
      };
      const sf = nn(T, truth, F);
      const printed = Number(F.spacing[2].toFixed(3));
      expect(printed).not.toBe(F.spacing[2]);
      check(`300 slices, Spacing Between Slices ${printed} for ${F.spacing[2].toFixed(5)}`, seg(F, frames(F, sf, true), printed), nn(F, sf, T), rounded);
      console.log(results.splice(0).join('\n'));
    }, 120_000);

    it('Spacing Between Slices 1 % or 10 % off the frame positions is still refused', () => {
      for (const f of [1.01, 1.1, 0.99, 0.9]) {
        expect(() => readDicomSeg(seg(T, frames(T, truth, true), T.spacing[2] * f), open)).toThrow(
          /^The frame positions in this DICOM-SEG do not match its Spacing Between Slices, so it cannot be placed on the image\./
        );
      }
    }, 120_000);
  });
}
