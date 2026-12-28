/**
 * The margin between the top two class scores, per slice and per label (#135), from the
 * sliding-window step.
 *
 * Every volume here is MADE UP and tiny, on purpose: the margins are worked out by hand from
 * a one-line rule per voxel that the comments state. The models are stand-ins that look at
 * one voxel at a time, so the blended score of a voxel is its own score whatever the tiles and
 * weights (sum / weight gives it back), and the expected margin is the difference of two
 * numbers the test chooses. The same step on a real CT is in
 * tests/sliding-window.margins-real.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import {
  slidingWindowEnsembleInference,
  slidingWindowInference,
  preloadedMembers,
  sliceMarginMean,
  type SlidingWindowOptions,
} from '../src/lib/inference/sliding-window';

vi.setConfig({ testTimeout: 60_000 });

type Dims = [number, number, number];
type Score = (x: number) => number;

/** Output class c at a voxel is perClass[c](input there). */
function voxelModel(perClass: Score[]): Ort.InferenceSession {
  const session = {
    inputNames: ['voxels'],
    outputNames: ['seg'],
    async run(feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) {
      const { data, dims } = feeds.voxels!;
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

function volumeOf(dims: Dims, value: (x: number, y: number, z: number) => number): Float32Array {
  const [X, Y, Z] = dims;
  const v = new Float32Array(X * Y * Z);
  for (let z = 0; z < Z; z++) for (let y = 0; y < Y; y++) for (let x = 0; x < X; x++) v[z * X * Y + y * X + x] = value(x, y, z);
  return v;
}

// 10 × 5 × 3: larger than the patch along x (two overlapping tiles), smaller along y and z
// (padded, #148), so every path of the window is used.
const DIMS: Dims = [10, 5, 3];
const OPTS: SlidingWindowOptions = { patch: [6, 8, 4], overlap: 0.5 };

describe('margin between the top two class scores, per slice and label', () => {
  it('two classes: the mean margin of the foreground voxels of each slice, background left out', async () => {
    // Class 0 scores 0, class 1 scores the voxel's value. Left half (x < 5): value -1, so
    // background (margin 1, not counted). Right half: value 0.5 · (z + 1) on slice z, plus
    // 0.1 on row y = 0, so slice z holds 5 × 5 foreground voxels of margin 0.5 (z + 1) and
    // 5 of margin 0.5 (z + 1) + 0.1: mean 0.5 (z + 1) + 0.02.
    const model = voxelModel([() => 0, (x) => x]);
    const vol = volumeOf(DIMS, (x, y, z) => (x < 5 ? -1 : 0.5 * (z + 1) + (y === 0 ? 0.1 : 0)));
    const res = await slidingWindowInference(model, vol, DIMS, { ...OPTS, margins: true });
    const m = res.margins!;
    expect(m).toBeTruthy();
    expect(m.numClasses).toBe(2);
    expect(m.slices).toBe(3);
    for (let z = 0; z < 3; z++) {
      expect(m.count[z * 2 + 0]).toBe(0);
      expect(m.count[z * 2 + 1]).toBe(25);
      expect(sliceMarginMean(m, z, 1)).toBeCloseTo(0.5 * (z + 1) + 0.02, 5);
      expect(sliceMarginMean(m, z, 0)).toBeNull();
      expect(sliceMarginMean(m, z)).toBeCloseTo(0.5 * (z + 1) + 0.02, 5);
    }
    // The mask is the argmax as before.
    expect([...res.mask]).toEqual([...vol].map((v) => (v > 0 ? 1 : 0)));
  });

  it('three classes: per label, the gap between the best and the second best of all classes', async () => {
    // Class 0 scores 0.5, class 1 the value v, class 2 3 - v. Value 2 → label 1, margin 1
    // (2 against 1); 2.5 → label 1, margin 2 (2.5 against 0.5); 1 → label 2, margin 1;
    // 0.25 → label 2, margin 2.25 (2.75 against 0.5).
    const model = voxelModel([() => 0.5, (v) => v, (v) => 3 - v]);
    const values = [2, 2.5, 1, 0.25];
    // Slice z: column x takes values[(x + z) % 4]; every row the same.
    const vol = volumeOf(DIMS, (x, _y, z) => values[(x + z) % 4]!);
    const res = await slidingWindowInference(model, vol, DIMS, { ...OPTS, margins: true });
    const m = res.margins!;
    const margin = [1, 2, 1, 2.25];
    const label = [1, 1, 2, 2];
    for (let z = 0; z < 3; z++) {
      const per = { 1: [] as number[], 2: [] as number[] };
      for (let x = 0; x < 10; x++) {
        const k = (x + z) % 4;
        for (let y = 0; y < 5; y++) per[label[k] as 1 | 2].push(margin[k]!);
      }
      const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
      expect(m.count[z * 3 + 1]).toBe(per[1].length);
      expect(m.count[z * 3 + 2]).toBe(per[2].length);
      expect(sliceMarginMean(m, z, 1)).toBeCloseTo(mean(per[1]), 5);
      expect(sliceMarginMean(m, z, 2)).toBeCloseTo(mean(per[2]), 5);
      expect(sliceMarginMean(m, z)).toBeCloseTo(mean([...per[1], ...per[2]]), 5);
    }
  });

  it('a slice with no foreground has no mean', async () => {
    const model = voxelModel([() => 0, (x) => x]);
    // Slice 1 is all background.
    const vol = volumeOf(DIMS, (_x, _y, z) => (z === 1 ? -2 : 0.75));
    const m = (await slidingWindowInference(model, vol, DIMS, { ...OPTS, margins: true })).margins!;
    expect(sliceMarginMean(m, 1)).toBeNull();
    expect(sliceMarginMean(m, 0)).toBeCloseTo(0.75, 5);
    expect(sliceMarginMean(m, 2)).toBeCloseTo(0.75, 5);
  });

  it('a model with one output channel has no second score: margins null (not available)', async () => {
    const model = voxelModel([(x) => x]);
    const vol = volumeOf(DIMS, () => 1);
    const res = await slidingWindowInference(model, vol, DIMS, { ...OPTS, margins: true });
    expect(res.margins).toBeNull();
  });

  it('an ensemble gives the margin of its averaged output', async () => {
    // Two members: (0, v) and (0, 3v); averaged (0, 2v): margin 2v on foreground.
    const a = voxelModel([() => 0, (x) => x]);
    const b = voxelModel([() => 0, (x) => 3 * x]);
    const vol = volumeOf(DIMS, (_x, _y, z) => 0.25 * (z + 1));
    const res = await slidingWindowEnsembleInference(preloadedMembers([a, b]), vol, DIMS, { ...OPTS, aggregation: 'logit-mean', margins: true });
    for (let z = 0; z < 3; z++) expect(sliceMarginMean(res.margins!, z)).toBeCloseTo(0.5 * (z + 1), 5);
  });

  it('with the option off the result has no margins and the mask is the same bytes', async () => {
    const model = voxelModel([() => 0.5, (v) => v, (v) => 3 - v]);
    const vol = volumeOf(DIMS, (x, y, z) => ((x * 7 + y * 3 + z * 5) % 11) / 3);
    const plain = await slidingWindowInference(model, vol, DIMS, OPTS);
    const off = await slidingWindowInference(model, vol, DIMS, { ...OPTS, margins: false });
    const on = await slidingWindowInference(model, vol, DIMS, { ...OPTS, margins: true });
    expect('margins' in plain).toBe(false);
    expect('margins' in off).toBe(false);
    expect(on.margins).toBeTruthy();
    expect(Buffer.from(off.mask).equals(Buffer.from(plain.mask))).toBe(true);
    expect(Buffer.from(on.mask).equals(Buffer.from(plain.mask))).toBe(true);
  });
});
