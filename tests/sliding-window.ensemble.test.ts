/**
 * Ensemble sliding window with mirror test-time augmentation (ported from v0.16.2, commit
 * 3caeff8; issue #192, slice S8), on stand-in models whose outputs a formula gives.
 *
 * The volumes are MADE UP and tiny: the tests count runs and releases and check the
 * aggregation and the flipping arithmetic. The same code on real images and real ONNX models
 * is in sliding-window.ensemble-parity.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  flipPatch,
  preloadedMembers,
  sequentialMembers,
  slidingWindowEnsembleInference,
  slidingWindowEnsembleScores,
  slidingWindowInference,
  slidingWindowScores,
} from '../src/lib/inference/sliding-window';

type Feeds = Record<string, { data: Float32Array; dims: number[]; dispose?: () => void }>;

/**
 * Stand-in model: C logits per voxel from `f(value, c, px, py, pz)` (patch coordinates).
 * A pointwise f (no px, py, pz) gives the flipped output for a flipped input.
 */
function fakeSession(C: number, f: (v: number, c: number, px: number, py: number, pz: number) => number) {
  const stats = { runs: 0, inputsDisposed: 0, outputsDisposed: 0, released: 0 };
  const session = {
    inputNames: ['x'],
    outputNames: ['y'],
    run: async (feeds: Feeds) => {
      stats.runs++;
      const inp = feeds.x!;
      const own = inp.dispose?.bind(inp);
      inp.dispose = () => {
        stats.inputsDisposed++;
        own?.();
      };
      const [, , Z, Y, X] = inp.dims as [number, number, number, number, number];
      const n = X * Y * Z;
      const out = new Float32Array(C * n);
      for (let pz = 0; pz < Z; pz++)
        for (let py = 0; py < Y; py++)
          for (let px = 0; px < X; px++) {
            const i = px + X * (py + Y * pz);
            for (let c = 0; c < C; c++) out[c * n + i] = f(inp.data[i]!, c, px, py, pz);
          }
      return { y: { data: out, dims: [1, C, Z, Y, X], dispose: () => stats.outputsDisposed++ } };
    },
    release: async () => {
      stats.released++;
    },
  };
  return { session, stats };
}

const pointwise = (v: number, c: number) => Math.sin(v * 5 + c * 1.7) * (1 + c * 0.3);
/** Depends on where the voxel sits in the patch: mirroring changes its output. */
const positional = (v: number, c: number, px: number, py: number, pz: number) => v * (c + 1) + (c === 1 ? px * 0.7 - py * 0.4 + pz : 0);

function volume(dims: [number, number, number]) {
  const v = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let i = 0; i < v.length; i++) v[i] = Math.sin(i * 12.9898) * 0.5 + 0.5;
  return v;
}

const dims: [number, number, number] = [9, 7, 12];
const patch: [number, number, number] = [4, 4, 5];

describe('slidingWindowEnsembleInference', () => {
  it('identical members give the single-model mask (logit-mean and softmax-mean)', async () => {
    const vol = volume(dims);
    const single = await slidingWindowInference(fakeSession(3, pointwise).session as never, vol, dims, { patch, overlap: 0.5 });
    for (const aggregation of ['logit-mean', 'softmax-mean'] as const) {
      const members = Array.from({ length: 5 }, () => fakeSession(3, pointwise).session);
      const ens = await slidingWindowEnsembleInference(preloadedMembers(members as never), vol, dims, { patch, overlap: 0.5, aggregation });
      expect(ens.numClasses).toBe(3);
      expect(Array.from(ens.mask)).toEqual(Array.from(single.mask));
    }
  });

  it('mirror TTA on a flip-symmetric model gives the plain mask, with 8 runs per member per patch', async () => {
    const vol = volume(dims);
    const single = await slidingWindowInference(fakeSession(3, pointwise).session as never, vol, dims, { patch, overlap: 0.5 });
    const fakes = [fakeSession(3, pointwise), fakeSession(3, pointwise)];
    const ens = await slidingWindowEnsembleInference(preloadedMembers(fakes.map((f) => f.session) as never), vol, dims, {
      patch,
      overlap: 0.5,
      aggregation: 'logit-mean',
      tta: 'mirror',
    });
    expect(Array.from(ens.mask)).toEqual(Array.from(single.mask));
    // Patches start at x 0, 2, 4, 5; y 0, 2, 3; z 0, 2, 4, 6, 7: 60 patches.
    for (const f of fakes) {
      expect(f.stats.runs).toBe(60 * 8);
      expect(f.stats.inputsDisposed).toBe(60 * 8);
      expect(f.stats.outputsDisposed).toBe(60 * 8);
      expect(f.stats.released).toBe(0); // preloaded sessions belong to the caller
    }
  });

  it.each(['logit-mean', 'softmax-mean'] as const)(
    'mirror TTA flips each output back before averaging (%s, a position-dependent model, one patch)',
    async (aggregation) => {
      const d: [number, number, number] = [3, 4, 2];
      const [X, Y, Z] = d;
      const vol = volume(d);
      const n = X * Y * Z;
      // The mean over the 8 flips of the model's output at the mirrored position.
      const expected = new Float64Array(2 * n);
      for (let flip = 0; flip < 8; flip++) {
        for (let z = 0; z < Z; z++)
          for (let y = 0; y < Y; y++)
            for (let x = 0; x < X; x++) {
              const mx = flip & 1 ? X - 1 - x : x;
              const my = flip & 2 ? Y - 1 - y : y;
              const mz = flip & 4 ? Z - 1 - z : z;
              // Voxel (x, y, z) sits at (mx, my, mz) in the flipped input.
              const v = vol[x + X * (y + Y * z)]!;
              const l0 = positional(v, 0, mx, my, mz);
              const l1 = positional(v, 1, mx, my, mz);
              const i = x + X * (y + Y * z);
              if (aggregation === 'logit-mean') {
                expected[i] += l0 / 8;
                expected[n + i] += l1 / 8;
              } else {
                const m = Math.max(l0, l1);
                const e0 = Math.exp(l0 - m);
                const e1 = Math.exp(l1 - m);
                expected[i] += e0 / (e0 + e1) / 8;
                expected[n + i] += e1 / (e0 + e1) / 8;
              }
            }
      }
      const opts = { patch: d, overlap: 0.5, aggregation, tta: 'mirror' } as const;
      const r = await slidingWindowEnsembleInference(preloadedMembers([fakeSession(2, positional).session] as never), vol, d, opts);
      const s = await slidingWindowEnsembleScores(preloadedMembers([fakeSession(2, positional).session] as never), vol, d, opts);
      const plain = await slidingWindowInference(fakeSession(2, positional).session as never, vol, d, { patch: d, overlap: 0.5 });
      let differsFromPlain = 0;
      for (let i = 0; i < n; i++) {
        expect(r.mask[i]).toBe(expected[n + i]! > expected[i]! ? 1 : 0);
        for (let c = 0; c < 2; c++) expect(s.sums[c * n + i]! / s.weights[i]!).toBeCloseTo(expected[c * n + i]!, 5);
        if (r.mask[i] !== plain.mask[i]) differsFromPlain++;
      }
      // The model is not flip-symmetric, so TTA must matter here.
      expect(differsFromPlain).toBeGreaterThan(0);
    }
  );

  it('logit-mean: the ensemble scores are the mean of each member’s own blended scores', async () => {
    const vol = volume(dims);
    const fs = [0, 1, 2].map((k) => (v: number, c: number, px: number) => Math.cos(v * (3 + k) + c) + 0.1 * k * px);
    const ens = await slidingWindowEnsembleScores(preloadedMembers(fs.map((f) => fakeSession(3, f).session) as never), vol, dims, {
      patch,
      overlap: 0.5,
      aggregation: 'logit-mean',
    });
    const each = await Promise.all(fs.map((f) => slidingWindowScores(fakeSession(3, f).session as never, vol, dims, { patch, overlap: 0.5 })));
    const n = dims[0] * dims[1] * dims[2];
    expect(Array.from(ens.weights)).toEqual(Array.from(each[0]!.weights));
    for (let i = 0; i < 3 * n; i++) {
      const mean = (each[0]!.sums[i]! + each[1]!.sums[i]! + each[2]!.sums[i]!) / 3;
      expect(ens.sums[i]).toBeCloseTo(mean, 5);
    }
  });

  it('sequential members create and release one session per member per patch', async () => {
    const d: [number, number, number] = [8, 8, 8];
    const vol = volume(d);
    const created: Array<ReturnType<typeof fakeSession>> = [];
    const src = sequentialMembers(3, async () => {
      const f = fakeSession(2, pointwise);
      created.push(f);
      return f.session as never;
    });
    const r = await slidingWindowEnsembleInference(src, vol, d, { patch: [4, 4, 4], overlap: 0, aggregation: 'logit-mean' });
    expect(created).toHaveLength(8 * 3);
    expect(created.every((c) => c.stats.released === 1 && c.stats.runs === 1)).toBe(true);
    const single = await slidingWindowInference(fakeSession(2, pointwise).session as never, vol, d, { patch: [4, 4, 4], overlap: 0 });
    expect(Array.from(r.mask)).toEqual(Array.from(single.mask));
  });

  it('a sequential member is released also when its run fails', async () => {
    let released = 0;
    const src = sequentialMembers(2, async () => ({
      inputNames: ['x'],
      outputNames: ['y'],
      run: async () => {
        throw new Error('run failed');
      },
      release: async () => {
        released++;
      },
    }) as never);
    await expect(
      slidingWindowEnsembleInference(src, volume([4, 4, 4]), [4, 4, 4], { patch: [4, 4, 4], overlap: 0, aggregation: 'logit-mean' })
    ).rejects.toThrow(/run failed/);
    expect(released).toBe(1);
  });

  it('refuses members with different class counts, and disposes their tensors', async () => {
    const vol = volume(dims);
    const a = fakeSession(3, pointwise);
    const b = fakeSession(2, pointwise);
    await expect(
      slidingWindowEnsembleInference(preloadedMembers([a.session, b.session] as never), vol, dims, { patch, overlap: 0.5, aggregation: 'logit-mean' })
    ).rejects.toThrow(/classes/);
    expect(b.stats.outputsDisposed).toBe(b.stats.runs);
    expect(b.stats.inputsDisposed).toBe(b.stats.runs);
  });

  it('refuses an ensemble without members', () => {
    expect(() => preloadedMembers([])).toThrow(/at least one/);
    expect(() => sequentialMembers(0, async () => null as never)).toThrow(/at least one/);
  });

  it('pads a volume smaller than the patch as the single model does', async () => {
    const d: [number, number, number] = [9, 7, 3];
    const vol = volume(d);
    const single = await slidingWindowInference(fakeSession(3, positional).session as never, vol, d, { patch, overlap: 0.5 });
    const ens = await slidingWindowEnsembleInference(preloadedMembers([fakeSession(3, positional).session] as never), vol, d, {
      patch,
      overlap: 0.5,
      aggregation: 'logit-mean',
    });
    expect(Array.from(ens.mask)).toEqual(Array.from(single.mask));
  });
});

describe('flipPatch', () => {
  it('is its own inverse for every flip, and flips x as the first bit', () => {
    const P: [number, number, number] = [3, 2, 4];
    const src = Float32Array.from({ length: 24 }, (_, i) => i);
    for (let flip = 0; flip < 8; flip++) {
      const once = flipPatch(src, new Float32Array(24), ...P, flip);
      const twice = flipPatch(once, new Float32Array(24), ...P, flip);
      expect(Array.from(twice)).toEqual(Array.from(src));
      if (flip) expect(Array.from(once)).not.toEqual(Array.from(src));
    }
    // x flip of the first row [0, 1, 2] gives [2, 1, 0]; y flip swaps the two rows; z flip the slices.
    expect(Array.from(flipPatch(src, new Float32Array(24), ...P, 1).subarray(0, 3))).toEqual([2, 1, 0]);
    expect(Array.from(flipPatch(src, new Float32Array(24), ...P, 2).subarray(0, 6))).toEqual([3, 4, 5, 0, 1, 2]);
    expect(Array.from(flipPatch(src, new Float32Array(24), ...P, 4).subarray(0, 6))).toEqual([18, 19, 20, 21, 22, 23]);
  });
});

describe('summation order (the byte-for-byte claim against v0.16.2)', () => {
  // Member by member, each member's mirror variants in the order 0..7, in float32, then one
  // multiply by 1 / (members × variants). The values are chosen so that float32 rounding gives
  // another sum for the variants reversed and for the members reversed.
  const P: [number, number, number] = [3, 3, 2];
  const V = [
    [2 ** 26, 3, -(2 ** 26), 5, 7, 1, 9, 2],
    [1, 2 ** 25, 3, -(2 ** 25), 11, 1, 13, 1],
  ];
  const sum = (members: number[], variants: number[]) => {
    let a = 0;
    for (const m of members) for (const v of variants) a = Math.fround(a + V[m]![v]!);
    return a;
  };
  const ORDER = [0, 1, 2, 3, 4, 5, 6, 7];
  // The volume is the patch, voxel i holding i: the first voxel a model is given says which flip it got.
  const vol = Float32Array.from({ length: P[0] * P[1] * P[2] }, (_, i) => i);
  const flipOf = (first: number) => ORDER.find((f) => (f & 1 ? 2 : 0) + 3 * ((f & 2 ? 2 : 0) + 3 * (f & 4 ? 1 : 0)) === first)!;

  it('is member by member, then mirror variant 0..7, as v0.16.2 adds them', async () => {
    const expected = sum([0, 1], ORDER);
    expect(expected).not.toBe(sum([0, 1], [...ORDER].reverse()));
    expect(expected).not.toBe(sum([1, 0], ORDER));
    const seen: number[][] = [[], []];
    const members = [0, 1].map(() => fakeSession(2, () => 0).session).map((s, m) => ({
      ...s,
      run: async (feeds: Feeds) => {
        const flip = flipOf(feeds.x!.data[0]!);
        seen[m]!.push(flip);
        const n = vol.length;
        return { y: { data: new Float32Array(2 * n).fill(V[m]![flip]!), dims: [1, 2, P[2], P[1], P[0]] } };
      },
    }));
    const ens = await slidingWindowEnsembleScores(preloadedMembers(members as never), vol, P, { patch: P, overlap: 0, aggregation: 'logit-mean', tta: 'mirror' });
    expect(seen).toEqual([ORDER, ORDER]);
    // The same blend of one model whose output is that sum / 16 (exact: a power of two).
    const one = fakeSession(2, () => expected / 16).session;
    const single = await slidingWindowScores(one as never, vol, P, { patch: P, overlap: 0 });
    expect(Array.from(ens.sums)).toEqual(Array.from(single.sums));
    expect(Array.from(ens.weights)).toEqual(Array.from(single.weights));
  });
});
