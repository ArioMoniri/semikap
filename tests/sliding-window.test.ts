/**
 * Sliding-window inference when the volume is smaller than the patch (issue #148).
 *
 * Before the fix, a patch that extended past the volume was read and written with flat
 * indexes: on z, the part of the patch below the last slice was never filled (it kept
 * zeros, or the values of the tile before) and class c's output for it was added to the
 * first slices of class c + 1; on x and y the rows wrapped into the next row or slice.
 * A study with fewer voxels than the patch on an axis got a wrong mask and no warning.
 *
 * Now the volume is padded to the patch on such an axis, in the middle of it, and only the
 * positions that hold volume voxels are written back. What the padding holds is a manifest
 * setting: a constant, 0 by default (as MONAI's sliding_window_inference and nnU-Net pad),
 * or a copy of the nearest voxel of the volume ("edge"). Every case below is run in both.
 *
 * Every volume here is MADE UP and tiny, on purpose: the expected class scores, weights,
 * patches and masks are computed by hand (written out as literals, or given by a one-line
 * rule per voxel that the comments state), or, for the neighbourhood model, copied from an
 * independent numpy implementation of the definition (the reviewer's reference for PR #166),
 * which no real image allows. The models are stand-ins with a known answer. The same code on
 * real images, with the real ONNX runtime, is in tests/sliding-window-real-images.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import { slidingWindowInference, slidingWindowScores, type BlendMode, type PaddingSpec } from '../src/lib/inference/sliding-window';
import { slidingWindowBefore148 } from './fixtures/sliding-window-before-148';

// Everything here takes milliseconds; the margin is for a busy machine.
vi.setConfig({ testTimeout: 60_000 });

type Dims = [number, number, number];
/** Output of one class for one input value. */
type Score = (x: number) => number;

interface FakeRun {
  /** Copies of the patches the model was given, in order. */
  seen: Float32Array[];
}

/** A model that looks at one voxel at a time: output class c at a voxel is perClass[c](input there). */
function voxelModel(perClass: Score[], log?: FakeRun): Ort.InferenceSession {
  const session = {
    inputNames: ['voxels'],
    outputNames: ['seg'],
    async run(feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) {
      const { data, dims } = feeds.voxels!;
      log?.seen.push(Float32Array.from(data));
      const n = data.length;
      const out = new Float32Array(perClass.length * n);
      perClass.forEach((f, c) => {
        for (let i = 0; i < n; i++) out[c * n + i] = f(data[i]!);
      });
      return { seg: { data: out, dims: [1, perClass.length, dims[2]!, dims[3]!, dims[4]!] } };
    },
  };
  return session as unknown as Ort.InferenceSession;
}

/**
 * A model that looks at a neighbourhood: it averages each voxel with its neighbours inside
 * the patch (3 × 3 × 3 box, fewer at the patch border) and marks label 1 where `mark(mean)`.
 * Unlike a per-voxel model, what it says about a voxel depends on the padding next to it.
 */
function boxMeanModel(mark: (mean: number) => boolean): Ort.InferenceSession {
  const session = {
    inputNames: ['voxels'],
    outputNames: ['seg'],
    async run(feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) {
      const { data, dims } = feeds.voxels!;
      const [pz, py, px] = [dims[2]!, dims[3]!, dims[4]!];
      const n = px * py * pz;
      const out = new Float32Array(2 * n);
      for (let z = 0; z < pz; z++) {
        for (let y = 0; y < py; y++) {
          for (let x = 0; x < px; x++) {
            let sum = 0;
            let count = 0;
            for (let dz = -1; dz <= 1; dz++) {
              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  const [a, b, c] = [x + dx, y + dy, z + dz];
                  if (a < 0 || b < 0 || c < 0 || a >= px || b >= py || c >= pz) continue;
                  sum += data[c * px * py + b * px + a]!;
                  count++;
                }
              }
            }
            const i = z * px * py + y * px + x;
            const fg = mark(sum / count) ? 1 : 0;
            out[i] = 1 - fg;
            out[n + i] = fg;
          }
        }
      }
      return { seg: { data: out, dims: [1, 2, pz, py, px] } };
    },
  };
  return session as unknown as Ort.InferenceSession;
}

/**
 * Stand-in models with 1, 2 and 3 output classes. Each class score depends on the voxel's
 * own value only, so the right blended score at a voxel is that function of its value.
 *   1 class:   the value itself.
 *   2 classes: background 1 - x, foreground x: label 1 where x > 0.5.
 *   3 classes: 1 - |x - 0.2|, 1 - |x - 0.5|, 1 - |x - 0.8|: the label of the nearest centre.
 */
const MODELS: Record<1 | 2 | 3, Score[]> = {
  1: [(x) => x],
  2: [(x) => 1 - x, (x) => x],
  3: [(x) => 1 - Math.abs(x - 0.2), (x) => 1 - Math.abs(x - 0.5), (x) => 1 - Math.abs(x - 0.8)],
};

/**
 * A made-up volume in which no two voxels have the same value (so a value written to the
 * wrong voxel shows), all in (0, 1): voxel i holds ((389 i + 17) mod 1009) / 1009.
 */
function distinctVolume(dims: Dims): Float32Array {
  const out = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let i = 0; i < out.length; i++) out[i] = ((389 * i + 17) % 1009) / 1009;
  return out;
}

const voxels = (dims: Dims) => dims[0] * dims[1] * dims[2];
const bytes = (a: Float32Array | Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength);
const f = Math.fround;

/** The label a per-voxel model gives a value: the class with the highest score, the first on a tie. */
function labelOf(perClass: Score[], x: number): number {
  let best = 0;
  for (let c = 1; c < perClass.length; c++) if (Math.fround(perClass[c]!(x)) > Math.fround(perClass[best]!(x))) best = c;
  return best;
}

/**
 * The padding settings every case runs with. `option` is what the caller passes (none: the
 * default); `holds` is what a padded position must then hold, by the definition.
 */
interface Padding {
  name: string;
  option: PaddingSpec | undefined;
  holds: PaddingSpec;
}
const DEFAULT_PADDING: Padding = { name: 'default padding (constant 0)', option: undefined, holds: { mode: 'constant', value: 0 } };
const EDGE: Padding = { name: 'edge padding', option: { mode: 'edge' }, holds: { mode: 'edge' } };
const CONSTANT_QUARTER: Padding = { name: 'constant 0.25 padding', option: { mode: 'constant', value: 0.25 }, holds: { mode: 'constant', value: 0.25 } };
const PADDINGS: Padding[] = [DEFAULT_PADDING, EDGE, CONSTANT_QUARTER];
const withPadding = (p: Padding) => (p.option ? { padding: p.option } : {});

/**
 * One axis of a test case, with its tiling written out by hand.
 *   - `before`: padded patch positions before the volume. 0 unless the volume is shorter than
 *     the patch; then floor((patch - n) / 2), the volume in the middle, the odd one after.
 *   - `starts`: the volume index each tile starts at, for overlap 0 and for overlap 0.5. An
 *     axis no longer than the patch has one tile. A longer one has tiles every
 *     floor(patch · (1 - overlap)) voxels while they fit, plus one flush with the end:
 *       n = 5, patch 4: 0, 1 for both overlaps          (covered by 1 2 2 2 1 tiles)
 *       n = 6, patch 4: 0, 2 for both overlaps          (1 1 2 2 1 1)
 *       n = 7, patch 4: 0, 3 with overlap 0             (1 1 1 2 1 1 1)
 *                       0, 2, 3 with overlap 0.5        (1 1 2 3 2 2 1)
 */
interface Axis {
  n: number;
  patch: number;
  before: number;
  starts: { 0: number[]; 0.5: number[] };
}

/** An axis with a single tile: the volume is no longer than the patch. */
const one = (n: number, patch: number, before: number): Axis => ({ n, patch, before, starts: { 0: [0], 0.5: [0] } });
const A5: Axis = { n: 5, patch: 4, before: 0, starts: { 0: [0, 1], 0.5: [0, 1] } };
const A6: Axis = { n: 6, patch: 4, before: 0, starts: { 0: [0, 2], 0.5: [0, 2] } };
const A7: Axis = { n: 7, patch: 4, before: 0, starts: { 0: [0, 3], 0.5: [0, 2, 3] } };

interface Case {
  name: string;
  /** x, y, z. */
  axes: [Axis, Axis, Axis];
}

/** Volumes smaller than the patch on at least one axis. */
const SMALLER: Case[] = [
  { name: 'smaller along z only', axes: [one(3, 3, 0), one(3, 3, 0), one(2, 4, 1)] },
  { name: 'smaller along y only', axes: [one(3, 3, 0), one(2, 4, 1), one(3, 3, 0)] },
  { name: 'smaller along x only', axes: [one(2, 4, 1), one(3, 3, 0), one(3, 3, 0)] },
  { name: 'smaller along x and y', axes: [one(2, 4, 1), one(2, 4, 1), one(3, 3, 0)] },
  { name: 'smaller along x and z', axes: [one(2, 4, 1), one(3, 3, 0), one(2, 4, 1)] },
  { name: 'smaller along y and z', axes: [one(3, 3, 0), one(2, 4, 1), one(2, 4, 1)] },
  { name: 'smaller along all three axes', axes: [one(2, 4, 1), one(2, 4, 1), one(2, 4, 1)] },
  // 3 in 4: one padded column, floor(1 / 2) = 0 before. 1 in 4: three padded slices, 1 before.
  { name: 'an odd size, an odd number of padded positions', axes: [one(3, 4, 0), one(4, 4, 0), one(1, 4, 1)] },
  { name: 'a single voxel', axes: [one(1, 3, 1), one(1, 3, 1), one(1, 3, 1)] },
  { name: 'a thin slab: smaller along z, several tiles along x and y', axes: [A7, A6, one(2, 4, 1)] },
  { name: 'smaller along y, several tiles along x and z', axes: [A5, one(3, 4, 0), A6] },
  { name: 'smaller along x, several tiles along y and z', axes: [one(1, 4, 1), A7, A5] },
];

/** Volumes at least as large as the patch on every axis: nothing is padded. */
const NOT_SMALLER: Case[] = [
  { name: 'the patch equal to the volume', axes: [one(4, 4, 0), one(4, 4, 0), one(4, 4, 0)] },
  { name: 'the volume one voxel larger than the patch', axes: [A5, A5, A5] },
  { name: 'the volume larger than the patch, a different size on each axis', axes: [A7, A6, A5] },
  { name: 'equal on one axis, larger on the others', axes: [A6, one(4, 4, 0), A7] },
];

const CLASSES = [1, 2, 3] as const;
const OVERLAPS = [0, 0.5] as const;
const BLENDS: BlendMode[] = ['constant', 'gaussian'];

interface Variant {
  c: Case;
  dims: Dims;
  patch: Dims;
  classes: 1 | 2 | 3;
  overlap: 0 | 0.5;
  blend: BlendMode;
  padding: Padding;
  title: string;
}

function variants(cases: Case[], paddings: Padding[] = PADDINGS): Variant[] {
  const out: Variant[] = [];
  for (const c of cases) {
    const dims = c.axes.map((a) => a.n) as Dims;
    const patch = c.axes.map((a) => a.patch) as Dims;
    for (const classes of CLASSES) {
      for (const overlap of OVERLAPS) {
        for (const blend of BLENDS) {
          for (const padding of paddings) {
            const title = `${c.name} (${dims.join('×')} in ${patch.join('×')}), ${classes} class${classes > 1 ? 'es' : ''}, overlap ${overlap}, ${blend}, ${padding.name}`;
            out.push({ c, dims, patch, classes, overlap, blend, padding, title });
          }
        }
      }
    }
  }
  return out;
}

/**
 * The patch a tile must hand the model, from the definition: position (px, py, pz) of the
 * tile starting at (sx, sy, sz) holds volume voxel (s + p - before) on each axis when that
 * lies in the volume on every axis; otherwise, with a constant, the constant, and with edge,
 * the voxel at the nearest index inside the volume on each axis.
 */
function expectedPatch(v: Variant, volume: Float32Array, start: Dims): Float32Array {
  const [X, Y] = v.dims;
  const [PX, PY, PZ] = v.patch;
  const out = new Float32Array(PX * PY * PZ);
  const holds = v.padding.holds;
  for (let pz = 0; pz < PZ; pz++) {
    for (let py = 0; py < PY; py++) {
      for (let px = 0; px < PX; px++) {
        const at = [px, py, pz].map((p, a) => start[a]! + p - v.c.axes[a]!.before);
        const inside = at.every((i, a) => i >= 0 && i < v.dims[a]!);
        const clamped = at.map((i, a) => Math.min(v.dims[a]! - 1, Math.max(0, i)));
        out[pz * PX * PY + py * PX + px] =
          inside || holds.mode === 'edge' ? volume[clamped[2]! * X * Y + clamped[1]! * X + clamped[0]!]! : holds.value;
      }
    }
  }
  return out;
}

/** Tile starts in the order the tiles run: z outermost, x innermost. */
function tileStarts(v: Variant): Dims[] {
  const [sx, sy, sz] = v.c.axes.map((a) => a.starts[v.overlap]);
  const out: Dims[] = [];
  for (const z of sz!) for (const y of sy!) for (const x of sx!) out.push([x, y, z]);
  return out;
}

/**
 * The blending weight along one axis at patch position p, as the kernel defines it: 1 for
 * constant blending; for Gaussian, exp(-(p - centre)² / (2 sigma²)) with centre (patch - 1) / 2
 * and sigma patch / 8, divided by its value at the position nearest the centre.
 */
function axisKernel(blend: BlendMode, patch: number, p: number): number {
  if (blend === 'constant') return 1;
  const g = (q: number) => Math.exp(-((q - (patch - 1) / 2) ** 2) / (2 * (patch / 8) ** 2));
  return g(p) / g(Math.floor((patch - 1) / 2));
}

/**
 * Weight a voxel must have: the kernel is a product over the axes, so the sum over the tiles
 * that cover the voxel is the product, over the axes, of the sum over that axis's tiles. A
 * tile starting at s holds volume index i at patch position i - s + before.
 */
function expectedWeight(v: Variant, x: number, y: number, z: number): number {
  return [x, y, z].reduce((product, i, a) => {
    const axis = v.c.axes[a]!;
    let sum = 0;
    for (const s of axis.starts[v.overlap]) {
      const p = i - s + axis.before;
      if (p >= 0 && p < axis.patch) sum += axisKernel(v.blend, axis.patch, p);
    }
    return product * sum;
  }, 1);
}

/**
 * Where a result differs from what a per-voxel model must give, or null when it is right:
 *   - the weight of every voxel is the sum of the kernel over the tiles that cover it (for
 *     constant blending, exactly the number of tiles): a padded position written back to a
 *     voxel would change it;
 *   - for EVERY class, blended score / weight at a voxel is that class's score of the voxel's
 *     own value (each tile says the same about a voxel, so blending cannot change it, and
 *     whatever the padding holds is cropped);
 *   - the mask is the label of the voxel's own value, whatever the padding.
 */
function firstFault(
  v: Variant,
  volume: Float32Array,
  got: { sums: Float32Array; weights: Float32Array; mask: Uint8Array },
  /** False to look at the class scores and the mask only (any positive weight will do). */
  checkWeights = true
): string | null {
  const [X, Y, Z] = v.dims;
  const n = X * Y * Z;
  const perClass = MODELS[v.classes];
  if (got.sums.length !== v.classes * n) return `sums has ${got.sums.length} values, not ${v.classes * n}`;
  if (got.weights.length !== n || got.mask.length !== n) return 'weights or mask has the wrong length';
  for (let z = 0; z < Z; z++) {
    for (let y = 0; y < Y; y++) {
      for (let x = 0; x < X; x++) {
        const i = z * X * Y + y * X + x;
        const at = `voxel (${x}, ${y}, ${z})`;
        const w = got.weights[i]!;
        const wantW = expectedWeight(v, x, y, z);
        if (!(w > 0)) return `${at} has weight ${w}`;
        if (checkWeights && (v.blend === 'constant' ? w !== wantW : !(Math.abs(w - wantW) <= 1e-5 * wantW))) return `${at} has weight ${w}, expected ${wantW}`;
        for (let c = 0; c < v.classes; c++) {
          const want = perClass[c]!(volume[i]!);
          const score = got.sums[c * n + i]! / w;
          if (!(Math.abs(score - want) <= 1e-5)) return `${at} class ${c}: blended score ${score}, expected ${want}`;
        }
        const label = labelOf(perClass, volume[i]!);
        if (got.mask[i] !== label) return `${at}: label ${got.mask[i]}, expected ${label}`;
      }
    }
  }
  return null;
}

describe('volume smaller than the patch: hand-computed cases', () => {
  it('one slice in a three-slice patch, 2 classes: each class channel, the patch and the mask, in both padding modes', async () => {
    // 2 × 2 × 1 volume, x fastest. Background score 1 - x, foreground score x.
    const volume = Float32Array.from([0.9, 0.1, 0.4, 0.8]);
    const slice = [0.9, 0.1, 0.4, 0.8];
    // One tile. The slice sits in the middle of the patch: one padded slice before, one after.
    const patches = {
      default: [0, 0, 0, 0, ...slice, 0, 0, 0, 0],
      edge: [...slice, ...slice, ...slice],
    };
    for (const [name, padding] of [['default', undefined], ['edge', { mode: 'edge' }]] as const) {
      const log: FakeRun = { seen: [] };
      const opts = { patch: [2, 2, 3] as Dims, overlap: 0, blend: 'constant' as const, ...(padding ? { padding } : {}) };
      const scores = await slidingWindowScores(voxelModel(MODELS[2], log), volume, [2, 2, 1], opts);
      expect(scores.numClasses).toBe(2);
      expect([...scores.weights]).toEqual([1, 1, 1, 1]);
      expect([...scores.sums.subarray(0, 4)]).toEqual([f(1 - f(0.9)), f(1 - f(0.1)), f(1 - f(0.4)), f(1 - f(0.8))]);
      expect([...scores.sums.subarray(4, 8)]).toEqual([f(0.9), f(0.1), f(0.4), f(0.8)]);
      expect(log.seen).toHaveLength(1);
      expect([...log.seen[0]!], name).toEqual(patches[name].map(f));
      const { mask, dims, numClasses } = await slidingWindowInference(voxelModel(MODELS[2]), volume, [2, 2, 1], opts);
      expect([...mask]).toEqual([1, 0, 0, 1]);
      expect(dims).toEqual([2, 2, 1]);
      expect(numClasses).toBe(2);
    }
  });

  it('two rows in a four-row patch, 3 classes: each class channel and the mask', async () => {
    // 3 × 2 × 1 volume. Class scores 1 - |x - 0.2|, 1 - |x - 0.5|, 1 - |x - 0.8|.
    //   value   0.1  0.5  0.9  0.75  0.3  0.6
    //   label   0    1    2    2     0    1     (nearest of 0.2, 0.5, 0.8; 0.3 is 0.1 from 0.2)
    const volume = Float32Array.from([0.1, 0.5, 0.9, 0.75, 0.3, 0.6]);
    for (const padding of PADDINGS) {
      const opts = { patch: [3, 4, 1] as Dims, overlap: 0, blend: 'constant' as const, ...withPadding(padding) };
      const scores = await slidingWindowScores(voxelModel(MODELS[3]), volume, [3, 2, 1], opts);
      expect([...scores.weights]).toEqual([1, 1, 1, 1, 1, 1]);
      const want = [
        [0.9, 0.7, 0.3, 0.45, 0.9, 0.6], // 1 - |x - 0.2|
        [0.6, 1.0, 0.6, 0.75, 0.8, 0.9], // 1 - |x - 0.5|
        [0.3, 0.7, 0.9, 0.95, 0.5, 0.8], // 1 - |x - 0.8|
      ];
      want.forEach((row, c) => row.forEach((w, i) => expect(scores.sums[c * 6 + i], `${padding.name}, class ${c}, voxel ${i}`).toBeCloseTo(w, 6)));
      const { mask } = await slidingWindowInference(voxelModel(MODELS[3]), volume, [3, 2, 1], opts);
      expect([...mask], padding.name).toEqual([0, 1, 2, 2, 0, 1]);
    }
  });

  it('two columns in a four-column patch, 1 class: the class channel; a one-channel mask is all 0', async () => {
    // 2 × 2 × 2 volume, the model returns the value itself.
    const volume = Float32Array.from([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]);
    for (const padding of PADDINGS) {
      const opts = { patch: [4, 2, 2] as Dims, overlap: 0, blend: 'constant' as const, ...withPadding(padding) };
      const scores = await slidingWindowScores(voxelModel(MODELS[1]), volume, [2, 2, 2], opts);
      expect(scores.numClasses).toBe(1);
      expect([...scores.weights]).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
      expect([...scores.sums], padding.name).toEqual([...volume]);
      const { mask } = await slidingWindowInference(voxelModel(MODELS[1]), volume, [2, 2, 2], opts);
      expect([...mask]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    }
  });

  it('smaller on x and larger on z, with overlap: two tiles, each voxel on its own row', async () => {
    // 1 × 1 × 3 volume in a 2 × 1 × 2 patch. Along z: tiles start at 0 and at 1 (flush with
    // the end), so the middle slice is covered twice. Foreground score x, background 1 - x.
    // x is padded from 1 to 2 columns: floor(1 / 2) = 0 before, one padded column after.
    const volume = Float32Array.from([0.9, 0.2, 0.7]);
    const patches = {
      default: [
        [0.9, 0, 0.2, 0],
        [0.2, 0, 0.7, 0],
      ],
      edge: [
        [0.9, 0.9, 0.2, 0.2],
        [0.2, 0.2, 0.7, 0.7],
      ],
    };
    for (const [name, padding] of [['default', undefined], ['edge', { mode: 'edge' }]] as const) {
      const log: FakeRun = { seen: [] };
      const opts = { patch: [2, 1, 2] as Dims, overlap: 0.5, blend: 'constant' as const, ...(padding ? { padding } : {}) };
      const scores = await slidingWindowScores(voxelModel(MODELS[2], log), volume, [1, 1, 3], opts);
      expect(log.seen.map((p) => [...p]), name).toEqual(patches[name].map((p) => p.map(f)));
      expect([...scores.weights]).toEqual([1, 2, 1]);
      expect([...scores.sums.subarray(3, 6)]).toEqual([f(0.9), f(f(0.2) + f(0.2)), f(0.7)]);
      const { mask } = await slidingWindowInference(voxelModel(MODELS[2]), volume, [1, 1, 3], opts);
      expect([...mask]).toEqual([1, 0, 1]);
    }
  });
});

describe('volume smaller than the patch: every class channel, the weights, the patches and the mask', () => {
  it.each(variants(SMALLER))('$title', async (v) => {
    const volume = distinctVolume(v.dims);
    const perClass = MODELS[v.classes];
    const opts = { patch: v.patch, overlap: v.overlap, blend: v.blend, ...withPadding(v.padding) };
    const log: FakeRun = { seen: [] };
    const fractions: number[] = [];
    const scores = await slidingWindowScores(voxelModel(perClass, log), volume, v.dims, { ...opts, onProgress: (x) => fractions.push(x) });
    const { mask } = await slidingWindowInference(voxelModel(perClass), volume, v.dims, opts);
    expect(scores.numClasses).toBe(v.classes);
    // The mask is the direct argmax of each voxel's own value, whatever the padding holds.
    expect(firstFault(v, volume, { ...scores, mask })).toBeNull();

    // One model run per tile, and progress ends at 1.
    const starts = tileStarts(v);
    expect(log.seen).toHaveLength(starts.length);
    expect(fractions).toHaveLength(starts.length);
    expect(fractions[starts.length - 1]).toBe(1);
    // Every patch is full-sized and holds, position by position, what the definition says.
    starts.forEach((s, t) => {
      expect(log.seen[t]).toHaveLength(voxels(v.patch));
      expect(bytes(log.seen[t]!).equals(bytes(expectedPatch(v, volume, s))), `tile ${t} at ${s.join(',')}`).toBe(true);
    });
  });

  /**
   * The same cases through the code as it was (tests/fixtures/sliding-window-before-148.ts),
   * to show these tests tell the two apart. Weights are left out of the comparison here, so
   * that only a wrong class score or a wrong label counts. (The old code had no padding
   * setting; one setting is enough.)
   */
  it.each(variants(SMALLER, [DEFAULT_PADDING]).filter((v) => v.classes > 1))('the code before the fix got a class score or the mask wrong: $title', async (v) => {
    const volume = distinctVolume(v.dims);
    const opts = { patch: v.patch, overlap: v.overlap, blend: v.blend };
    const before = await slidingWindowBefore148(voxelModel(MODELS[v.classes]), volume, v.dims, opts);
    expect(firstFault(v, volume, before, false)).not.toBeNull();
  });

  it('with one class the old scores came out right for a per-voxel model, but the model was given a wrong patch', async () => {
    // Nothing lies behind the buffer of the only class, so the misplaced output fell off its
    // end. What the model saw was still wrong, which matters to any model that looks at more
    // than one voxel.
    // Two slices in a four-slice patch: the slices past the volume were left at zero.
    const z: FakeRun = { seen: [] };
    await slidingWindowBefore148(voxelModel(MODELS[1], z), Float32Array.from([0.3, 0.7]), [1, 1, 2], { patch: [1, 1, 4], overlap: 0 });
    expect([...z.seen[0]!]).toEqual([0.3, 0.7, 0, 0].map(f));
    // Two columns in a four-column patch: each patch row ran on into the next row of the volume.
    const x: FakeRun = { seen: [] };
    await slidingWindowBefore148(voxelModel(MODELS[1], x), Float32Array.from([0.1, 0.2, 0.3, 0.4]), [2, 2, 1], { patch: [4, 2, 1], overlap: 0 });
    expect([...x.seen[0]!]).toEqual([0.1, 0.2, 0.3, 0.4, 0.3, 0.4, 0, 0].map(f));
    // The code now: each row in the middle of its patch row, one padded column on each side,
    // holding 0 by default and the row's own edge voxel with edge padding.
    const now: FakeRun = { seen: [] };
    await slidingWindowScores(voxelModel(MODELS[1], now), Float32Array.from([0.1, 0.2, 0.3, 0.4]), [2, 2, 1], { patch: [4, 2, 1], overlap: 0 });
    expect([...now.seen[0]!]).toEqual([0, 0.1, 0.2, 0, 0, 0.3, 0.4, 0].map(f));
    const edge: FakeRun = { seen: [] };
    await slidingWindowScores(voxelModel(MODELS[1], edge), Float32Array.from([0.1, 0.2, 0.3, 0.4]), [2, 2, 1], { patch: [4, 2, 1], overlap: 0, padding: { mode: 'edge' } });
    expect([...edge.seen[0]!]).toEqual([0.1, 0.1, 0.2, 0.2, 0.3, 0.3, 0.4, 0.4].map(f));
  });
});

describe('volume at least as large as the patch: nothing changed, in every padding mode', () => {
  it.each(variants(NOT_SMALLER))('right, and the same bytes as before the fix: $title', async (v) => {
    const volume = distinctVolume(v.dims);
    const perClass = MODELS[v.classes];
    const opts = { patch: v.patch, overlap: v.overlap, blend: v.blend };
    const scores = await slidingWindowScores(voxelModel(perClass), volume, v.dims, { ...opts, ...withPadding(v.padding) });
    const { mask } = await slidingWindowInference(voxelModel(perClass), volume, v.dims, { ...opts, ...withPadding(v.padding) });
    expect(firstFault(v, volume, { ...scores, mask })).toBeNull();

    const before = await slidingWindowBefore148(voxelModel(perClass), volume, v.dims, opts);
    expect(bytes(scores.sums).equals(bytes(before.sums))).toBe(true);
    expect(bytes(scores.weights).equals(bytes(before.weights))).toBe(true);
    expect(bytes(mask).equals(bytes(before.mask))).toBe(true);
  });

  it.each([
    { dims: [24, 21, 19] as Dims, patch: [8, 8, 8] as Dims, overlap: 0.25 },
    { dims: [24, 21, 19] as Dims, patch: [8, 6, 4] as Dims, overlap: 0.5 },
    { dims: [21, 17, 30] as Dims, patch: [21, 16, 7] as Dims, overlap: 0.1 },
    { dims: [9, 9, 9] as Dims, patch: [9, 9, 9] as Dims, overlap: 0.25 },
  ])('a model that looks at a neighbourhood gives the same bytes as before: $dims in $patch, overlap $overlap', async ({ dims, patch, overlap }) => {
    // Not per-voxel: what this model says depends on where a voxel sits in the patch, so every
    // tile position and every blending weight has to match for the bytes to match.
    const volume = distinctVolume(dims);
    for (const blend of BLENDS) {
      const model = () => boxMeanModel((mean) => mean > 0.5);
      const before = await slidingWindowBefore148(model(), volume, dims, { patch, overlap, blend });
      for (const padding of PADDINGS) {
        const opts = { patch, overlap, blend, ...withPadding(padding) };
        const scores = await slidingWindowScores(model(), volume, dims, opts);
        const { mask } = await slidingWindowInference(model(), volume, dims, opts);
        expect(bytes(scores.sums).equals(bytes(before.sums)), padding.name).toBe(true);
        expect(bytes(scores.weights).equals(bytes(before.weights)), padding.name).toBe(true);
        expect(bytes(mask).equals(bytes(before.mask)), padding.name).toBe(true);
      }
      expect(before.mask.some((l) => l === 1)).toBe(true);
      expect(before.mask.some((l) => l === 0)).toBe(true);
    }
  });
});

describe('what the padding holds', () => {
  it('the volume sits in the middle of the patch; padding holds 0 by default, the constant asked for, or the nearest voxel', async () => {
    // 1 × 1 × 2 volume in a 1 × 1 × 4 patch: one padded slice before, one after.
    const want: Array<[PaddingSpec | undefined, number[]]> = [
      [undefined, [0, 0.3, 0.7, 0]],
      [{ mode: 'constant', value: 0 }, [0, 0.3, 0.7, 0]],
      [{ mode: 'constant', value: -1.5 }, [-1.5, 0.3, 0.7, -1.5]],
      [{ mode: 'edge' }, [0.3, 0.3, 0.7, 0.7]],
    ];
    for (const [padding, patch] of want) {
      const log: FakeRun = { seen: [] };
      await slidingWindowScores(voxelModel(MODELS[2], log), Float32Array.from([0.3, 0.7]), [1, 1, 2], { patch: [1, 1, 4], overlap: 0, ...(padding ? { padding } : {}) });
      expect([...log.seen[0]!], JSON.stringify(padding)).toEqual(patch.map(f));
    }
  });

  it('an odd number of padded positions: the extra one goes after the volume, as MONAI and nnU-Net put it', async () => {
    // 3 columns in a 4-column patch: floor(1 / 2) = 0 before, 1 after. 1 row in a 4-row patch:
    // floor(3 / 2) = 1 before, 2 after.
    const volume = Float32Array.from([0.1, 0.5, 0.9]);
    const constant: FakeRun = { seen: [] };
    await slidingWindowScores(voxelModel(MODELS[2], constant), volume, [3, 1, 1], { patch: [4, 4, 1], overlap: 0 });
    const pad = [0, 0, 0, 0];
    const row = [0.1, 0.5, 0.9, 0];
    expect([...constant.seen[0]!]).toEqual([...pad, ...row, ...pad, ...pad].map(f));
    // With edge padding every row is the same three values plus a copy of the last.
    const edge: FakeRun = { seen: [] };
    await slidingWindowScores(voxelModel(MODELS[2], edge), volume, [3, 1, 1], { patch: [4, 4, 1], overlap: 0, padding: { mode: 'edge' } });
    const edgeRow = [0.1, 0.5, 0.9, 0.9];
    expect([...edge.seen[0]!]).toEqual([...edgeRow, ...edgeRow, ...edgeRow, ...edgeRow].map(f));
  });

  it('with Gaussian blending the two slices of a centred volume get the same weight', async () => {
    // Patch of 4 slices: sigma = 4 / 8, centre 1.5. The kernel along z is
    // exp(-(z - 1.5)² / (2 · 0.5²)) = e^-4.5, e^-0.5, e^-0.5, e^-4.5, divided by its peak e^-0.5.
    // The volume holds patch slices 1 and 2: weights 1 and 1. (At slices 0 and 1 they would be
    // e^-4 and 1.)
    for (const padding of PADDINGS) {
      const scores = await slidingWindowScores(voxelModel(MODELS[2]), Float32Array.from([0.3, 0.7]), [1, 1, 2], { patch: [1, 1, 4], overlap: 0, ...withPadding(padding) });
      expect(scores.weights[0]).toBe(scores.weights[1]);
      expect(scores.weights[0]).toBeCloseTo(1, 6);
      [0.7, 0.3, 0.3, 0.7].forEach((want, i) => expect(scores.sums[i]).toBeCloseTo(want, 6));
    }
  });

  it('a patch buffer reused between tiles never carries values of the tile before', async () => {
    // 1 × 1 × 5 in a 2 × 1 × 4 patch, overlap 0: tiles at z = 0 and z = 1. Each must be built
    // from its own slices only; the padded column after the voxel holds the padding.
    const volume = Float32Array.from([0.11, 0.22, 0.33, 0.44, 0.55]);
    const constant: FakeRun = { seen: [] };
    await slidingWindowScores(voxelModel(MODELS[1], constant), volume, [1, 1, 5], { patch: [2, 1, 4], overlap: 0 });
    expect(constant.seen.map((p) => [...p])).toEqual([
      [0.11, 0, 0.22, 0, 0.33, 0, 0.44, 0].map(f),
      [0.22, 0, 0.33, 0, 0.44, 0, 0.55, 0].map(f),
    ]);
    const edge: FakeRun = { seen: [] };
    await slidingWindowScores(voxelModel(MODELS[1], edge), volume, [1, 1, 5], { patch: [2, 1, 4], overlap: 0, padding: { mode: 'edge' } });
    expect(edge.seen.map((p) => [...p])).toEqual([
      [0.11, 0.11, 0.22, 0.22, 0.33, 0.33, 0.44, 0.44].map(f),
      [0.22, 0.22, 0.33, 0.33, 0.44, 0.44, 0.55, 0.55].map(f),
    ]);
  });

  /**
   * What padding does to a model that looks at a neighbourhood, on a volume that is one value
   * u everywhere. The 3 × 3 × 3 mean of a voxel next to a padded position takes in at least a
   * third of padded positions (one of the three, or of the two, planes along that axis; more
   * at a corner, or when the volume is one voxel thick). So:
   *   - with edge padding the padding holds u too: the mean is u at every voxel;
   *   - with a constant c, the mean next to the padding is pulled at least a third of the way
   *     from u to c: from 0.6 to 0.4 or lower with c = 0, from 0.4 to 0.6 or higher with c = 1.
   * With the model's threshold at 0.5, a voxel next to the padding is marked exactly when c is
   * on the marked side of 0.5, and every other voxel exactly when u is.
   */
  const SLABS: Array<{ dims: Dims; patch: Dims }> = [
    { dims: [5, 5, 2], patch: [4, 4, 4] },
    { dims: [2, 5, 5], patch: [4, 4, 4] },
    { dims: [5, 2, 5], patch: [4, 4, 4] },
    { dims: [3, 3, 3], patch: [6, 6, 6] },
    { dims: [3, 3, 1], patch: [3, 3, 5] },
    { dims: [4, 3, 6], patch: [4, 6, 8] },
  ];
  /** Whether voxel (x, y, z) has a padded patch position among its 26 neighbours. */
  function nextToPadding(dims: Dims, patch: Dims, at: Dims): boolean {
    return at.some((i, a) => {
      const pad = Math.max(0, patch[a]! - dims[a]!);
      const before = Math.floor(pad / 2);
      return (i === 0 && before > 0) || (i === dims[a]! - 1 && pad - before > 0);
    });
  }
  function expectedUniform(dims: Dims, patch: Dims, u: number, padding: number | 'edge', marks: (m: number) => boolean): number[] {
    const out: number[] = [];
    for (let z = 0; z < dims[2]; z++) {
      for (let y = 0; y < dims[1]; y++) {
        for (let x = 0; x < dims[0]; x++) {
          const seesPadding = padding !== 'edge' && nextToPadding(dims, patch, [x, y, z]);
          out.push(marks(seesPadding ? (padding as number) : u) ? 1 : 0);
        }
      }
    }
    return out;
  }
  const SENSES = [
    { name: 'marks low values', marks: (m: number) => m < 0.5 },
    { name: 'marks high values', marks: (m: number) => m > 0.5 },
  ];
  const UNIFORM_PADDINGS: Array<{ name: string; option: PaddingSpec | undefined; c: number | 'edge' }> = [
    { name: 'default (constant 0)', option: undefined, c: 0 },
    { name: 'edge', option: { mode: 'edge' }, c: 'edge' },
    { name: 'constant 1', option: { mode: 'constant', value: 1 }, c: 1 },
  ];
  it.each(SLABS)('a uniform volume through a model that marks low or high values: $dims in $patch', async ({ dims, patch }) => {
    for (const u of [0.4, 0.6]) {
      for (const sense of SENSES) {
        for (const pad of UNIFORM_PADDINGS) {
          const want = expectedUniform(dims, patch, u, pad.c, sense.marks);
          for (const blend of BLENDS) {
            const opts = { patch, overlap: 0.25, blend, ...(pad.option ? { padding: pad.option } : {}) };
            const { mask } = await slidingWindowInference(boxMeanModel(sense.marks), new Float32Array(voxels(dims)).fill(u), dims, opts);
            expect([...mask], `${u}, ${sense.name}, ${pad.name}, ${blend}`).toEqual(want);
          }
        }
      }
    }
    // The rule is not empty: with c = 0 the low-marking model marks the voxels next to the
    // padding of a 0.6 volume, and nothing else; with edge it marks nothing.
    const low = expectedUniform(dims, patch, 0.6, 0, (m) => m < 0.5);
    expect(low.some((l) => l === 1)).toBe(true);
    expect(expectedUniform(dims, patch, 0.6, 'edge', (m) => m < 0.5).every((l) => l === 0)).toBe(true);
  });

  /**
   * The neighbourhood model on volumes with no two equal values, against the independent
   * numpy reference of the definition (the reviewer's ref.py for PR #166, run with numpy;
   * masks copied here as literals, z slice after z slice, rows of x). The reference pads with
   * numpy.pad (mode "constant" with the value, or "edge"), floor((patch - n) / 2) before,
   * walks the tiles, blends the 0 / 1 output with the same kernel and takes the argmax.
   */
  const REFERENCE: Array<{ dims: Dims; patch: Dims; overlap: number; blend: BlendMode; masks: { c0: string; edge: string; c08: string } }> = [
    {
      dims: [6, 5, 2],
      patch: [4, 4, 4],
      overlap: 0.25,
      blend: 'gaussian',
      masks: {
        c0: '0'.repeat(60),
        edge: '000011000011110001100010110011110001111000110000111110111010',
        c08: '1'.repeat(60),
      },
    },
    {
      dims: [3, 7, 5],
      patch: [4, 4, 4],
      overlap: 0.5,
      blend: 'constant',
      masks: {
        c0: '000000100100110000010000000100110110010010000100100110110010010100100000000010010000100100000000010000000',
        edge: '001001100100110000011001001100110110011011000100100110111011011100100000000011011001100100000000011001001',
        c08: '001001101101111000011001001101111111011011001101101111111011011101101001001011011001101101000001011001001',
      },
    },
    {
      dims: [5, 3, 1],
      patch: [4, 4, 3],
      overlap: 0.25,
      blend: 'gaussian',
      masks: { c0: '000000000000000', edge: '010000100011000', c08: '111111111111111' },
    },
    {
      dims: [7, 4, 6],
      patch: [4, 6, 8],
      overlap: 0.25,
      blend: 'gaussian',
      masks: {
        c0: '000000000000000000000000000000000000011111000100000000000000000011110001100000000000000000011110100000000000000000000001111100101000000000000000000000000000000000000000',
        edge: '001010100111100111000011000011111010011111000100001000001111111011110001100000110000111001011110100000000101110011010101111100101000010100001100100110011000000000010000',
        c08: '111111111111111111111111111111111110011111000100011111111111111011110001100001111111111111111110100000000111111111111111111100101000011111111111111111111111111111111111',
      },
    },
  ];
  it.each(REFERENCE)('a neighbourhood model matches the reference for constant 0, edge and constant 0.8: $dims in $patch, overlap $overlap, $blend', async ({ dims, patch, overlap, blend, masks }) => {
    const volume = distinctVolume(dims);
    const run = async (padding?: PaddingSpec) =>
      (await slidingWindowInference(boxMeanModel((m) => m > 0.5), volume, dims, { patch, overlap, blend, ...(padding ? { padding } : {}) })).mask.join('');
    expect(await run()).toBe(masks.c0);
    expect(await run({ mode: 'constant', value: 0 })).toBe(masks.c0);
    expect(await run({ mode: 'edge' })).toBe(masks.edge);
    expect(await run({ mode: 'constant', value: 0.8 })).toBe(masks.c08);
  });

  it('per-voxel models that mark high and that mark low count exactly the voxels over and under the threshold, in every padding mode', async () => {
    // 3 × 2 × 2 in a 4 × 4 × 4 patch. Values over 0.5: 5 of 12 (0.9, 0.8, 0.7, 0.6, 0.51).
    const volume = Float32Array.from([0.9, 0.1, 0.8, 0.2, 0.7, 0.3, 0.6, 0.4, 0.51, 0.49, 0.05, 0.25]);
    for (const padding of PADDINGS) {
      const opts = { patch: [4, 4, 4] as Dims, overlap: 0.25, ...withPadding(padding) };
      const high = await slidingWindowInference(voxelModel([(x) => 0.5 - x, (x) => x - 0.5]), volume, [3, 2, 2], opts);
      const low = await slidingWindowInference(voxelModel([(x) => x - 0.5, (x) => 0.5 - x]), volume, [3, 2, 2], opts);
      expect([...high.mask], padding.name).toEqual([1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0]);
      expect([...low.mask], padding.name).toEqual([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1]);
    }
  });
});

/**
 * Label volumes through a model with one output per label: the three cases of the other fix
 * written for this bug (draft #159), on an 8³ patch with 3 and 4 classes. The volume holds
 * small whole numbers and the model answers 1 for the class of that number, 0 for the rest,
 * so the mask must be the volume itself, in both padding modes.
 */
describe('a label volume through a one-output-per-label model comes back unchanged', () => {
  const oneHot = (classes: number): Score[] =>
    Array.from({ length: classes }, (_, c) => (x: number) => (Math.min(classes - 1, Math.max(0, Math.round(x))) === c ? 1 : 0));
  function volumeOf(dims: Dims, value: (x: number, y: number, z: number) => number): Float32Array {
    const [X, Y, Z] = dims;
    const v = new Float32Array(X * Y * Z);
    for (let z = 0; z < Z; z++) for (let y = 0; y < Y; y++) for (let x = 0; x < X; x++) v[z * X * Y + y * X + x] = value(x, y, z);
    return v;
  }

  it('thinner than the patch along z, several tiles along x and y: first and last slices included', async () => {
    const dims: Dims = [12, 10, 5];
    // Label 2 in a block, 1 in one corner column, 3 on one edge of the last slice, background elsewhere.
    const volume = volumeOf(dims, (x, y, z) => (x >= 4 && x < 8 && y >= 3 && y < 7 ? 2 : x === 0 && y === 0 ? 1 : z === 4 && x === 11 ? 3 : 0));
    for (const edge of [false, true]) {
      const log: FakeRun = { seen: [] };
      const out = await slidingWindowInference(voxelModel(oneHot(4), log), volume, dims, { patch: [8, 8, 8], overlap: 0.25, ...(edge ? { padding: { mode: 'edge' } as const } : {}) });
      expect(out.dims).toEqual(dims);
      expect(out.numClasses).toBe(4);
      expect([...out.mask]).toEqual([...volume]);
      // Tiles start at x = 0, 4 and y = 0, 2. Five slices in an eight-slice patch: one padded
      // slice before, two after: all 0 by default, copies of the first and the last slice with
      // edge padding; never rows from elsewhere.
      expect(log.seen).toHaveLength(4);
      for (const patch of log.seen) {
        const slice = (pz: number) => [...patch.subarray(pz * 64, (pz + 1) * 64)];
        const zero = new Array(64).fill(0);
        expect(slice(0)).toEqual(edge ? slice(1) : zero);
        expect(slice(6)).toEqual(edge ? slice(5) : zero);
        expect(slice(7)).toEqual(edge ? slice(5) : zero);
      }
      const firstTile = log.seen[0]!;
      for (let z = 0; z < 5; z++) {
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) expect(firstTile[(z + 1) * 64 + y * 8 + x]).toBe(volume[z * 120 + y * 12 + x]);
        }
      }
    }
  });

  it('narrower than the patch on every axis: padded, not wrapped', async () => {
    const dims: Dims = [5, 6, 3];
    const volume = volumeOf(dims, (x, y, z) => (x + y + z) % 3);
    for (const padding of PADDINGS) {
      const out = await slidingWindowInference(voxelModel(oneHot(3)), volume, dims, { patch: [8, 8, 8], overlap: 0.5, ...withPadding(padding) });
      expect([...out.mask], padding.name).toEqual([...volume]);
    }
  });

  it('larger than the patch on every axis: as before the fix', async () => {
    const dims: Dims = [19, 17, 11];
    const volume = volumeOf(dims, (x, y, z) => (x * 7 + y * 3 + z) % 4);
    const opts = { patch: [8, 8, 8] as Dims, overlap: 0.25 };
    const before = await slidingWindowBefore148(voxelModel(oneHot(4)), volume, dims, opts);
    for (const padding of PADDINGS) {
      const out = await slidingWindowInference(voxelModel(oneHot(4)), volume, dims, { ...opts, ...withPadding(padding) });
      expect([...out.mask]).toEqual([...volume]);
      expect(bytes(out.mask).equals(bytes(before.mask)), padding.name).toBe(true);
    }
  });
});

describe('inputs the indexing cannot handle are refused', () => {
  const volume = distinctVolume([4, 4, 4]);
  /** A model that returns `dims` whatever it is given. */
  const fixedOutput = (dims: number[]) =>
    ({
      inputNames: ['voxels'],
      outputNames: ['seg'],
      run: async () => ({ seg: { data: new Float32Array(dims.reduce((a, b) => a * b, 1)), dims } }),
    }) as unknown as Ort.InferenceSession;

  it('a model whose output is not patch-sized: said in voxels, x × y × z', async () => {
    await expect(slidingWindowInference(fixedOutput([1, 2, 2, 2, 2]), volume, [4, 4, 4], { patch: [4, 4, 4], overlap: 0 })).rejects.toThrow(
      'The model returned 2 × 2 × 2 voxels for a 4 × 4 × 4 patch.'
    );
    const thin = distinctVolume([1, 1, 8]);
    await expect(slidingWindowInference(fixedOutput([1, 2, 4, 1, 1]), thin, [1, 1, 8], { patch: [1, 1, 8], overlap: 0 })).rejects.toThrow(
      'The model returned 1 × 1 × 4 voxels for a 1 × 1 × 8 patch.'
    );
  });

  it('a model whose output is not one image of class scores per voxel', async () => {
    await expect(slidingWindowInference(fixedOutput([2, 4, 4, 4]), volume, [4, 4, 4], { patch: [4, 4, 4], overlap: 0 })).rejects.toThrow(
      'The model output has 4 axes, not 5 (one image, the classes, then z, y and x).'
    );
    await expect(slidingWindowInference(fixedOutput([2, 2, 4, 4, 4]), volume, [4, 4, 4], { patch: [4, 4, 4], overlap: 0 })).rejects.toThrow(
      'The model output holds 2 images, not 1.'
    );
  });

  it('a volume whose length does not match its grid', async () => {
    await expect(slidingWindowInference(voxelModel(MODELS[2]), volume, [4, 4, 5], { patch: [4, 4, 4], overlap: 0 })).rejects.toThrow(
      'The volume has 64 voxels, not the 80 of a 4 × 4 × 5 grid.'
    );
  });

  it('a patch size that is not a whole number of at least 1', async () => {
    for (const patch of [[4, 4, 0], [4, 2.5, 4], [-4, 4, 4]] as Dims[]) {
      await expect(slidingWindowInference(voxelModel(MODELS[2]), volume, [4, 4, 4], { patch, overlap: 0 })).rejects.toThrow(/must be whole numbers of at least 1/);
    }
  });

  it('a class count other than the one asked for: what the model returns and what was expected', async () => {
    const opts = { patch: [4, 4, 4] as Dims, overlap: 0 };
    await expect(slidingWindowInference(voxelModel(MODELS[2]), volume, [4, 4, 4], { ...opts, numClasses: 3 })).rejects.toThrow(
      'The model returns 2 classes; 3 were expected.'
    );
    const ok = await slidingWindowInference(voxelModel(MODELS[2]), volume, [4, 4, 4], { ...opts, numClasses: 2 });
    expect(ok.numClasses).toBe(2);
  });

  it('a model that changes its class count from one patch to the next', async () => {
    let calls = 0;
    const drifting = {
      inputNames: ['voxels'],
      outputNames: ['seg'],
      run: async () => {
        const c = calls++ === 0 ? 3 : 2;
        return { seg: { data: new Float32Array(c * 64), dims: [1, c, 4, 4, 4] } };
      },
    } as unknown as Ort.InferenceSession;
    await expect(slidingWindowInference(drifting, distinctVolume([8, 4, 4]), [8, 4, 4], { patch: [4, 4, 4], overlap: 0 })).rejects.toThrow(
      'The model returned 3 classes for one patch and 2 for another.'
    );
  });

  it('more classes than a mask can hold (256: labels 0 to 255) is refused, not wrapped', async () => {
    // Class 260 would become label 260 - 256 = 4 in a one-byte mask.
    const many = (c: number) => {
      const scores: Score[] = Array.from({ length: c }, (_, k) => () => (k === c - 1 ? 1 : 0));
      return voxelModel(scores);
    };
    const small = distinctVolume([2, 2, 1]);
    const opts = { patch: [2, 2, 1] as Dims, overlap: 0 };
    await expect(slidingWindowInference(many(261), small, [2, 2, 1], opts)).rejects.toThrow(
      'The model returns 261 classes; a mask holds at most 256 (labels 0 to 255).'
    );
    await expect(slidingWindowInference(many(257), small, [2, 2, 1], opts)).rejects.toThrow(/returns 257 classes/);
    // 256 classes fit: the last class is label 255.
    const ok = await slidingWindowInference(many(256), small, [2, 2, 1], opts);
    expect([...ok.mask]).toEqual([255, 255, 255, 255]);
  });

  it('a padding setting it does not know', async () => {
    const opts = { patch: [4, 4, 8] as Dims, overlap: 0 };
    await expect(
      slidingWindowInference(voxelModel(MODELS[2]), volume, [4, 4, 4], { ...opts, padding: { mode: 'reflect' } as unknown as PaddingSpec })
    ).rejects.toThrow('Padding must be a constant or "edge".');
    await expect(
      slidingWindowInference(voxelModel(MODELS[2]), volume, [4, 4, 4], { ...opts, padding: { mode: 'constant', value: Number.NaN } })
    ).rejects.toThrow('The padding constant must be a finite number.');
  });
});
