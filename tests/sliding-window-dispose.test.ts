/**
 * The sliding window frees each patch's tensors as soon as the patch is blended in
 * (ported from the released line, v0.16.2 commit cde97b3). On WebGPU an output tensor
 * holds a GPU buffer until it is disposed, and JavaScriptCore (the WebKit engine of
 * Safari and the Linux and macOS desktop app) collects late, so without this a long
 * run kept every patch's tensors alive at once.
 *
 * The volumes are MADE UP and tiny: the tests count tensors and check the mask a
 * stand-in model gives, which a hand rule states (label 1 where the voxel is 1).
 */
import { describe, expect, it, vi } from 'vitest';
import { slidingWindowInference } from '../src/lib/inference/sliding-window';

interface FakeTensor {
  data: Float32Array;
  dims: readonly number[];
  dispose?: () => void;
}

/** Two classes: logit(foreground) = voxel - 0.5, logit(background) = 0.5 - voxel. Counts disposals. */
function countingSession() {
  const disposed = { inputs: 0, outputs: 0 };
  const run = vi.fn(async (feeds: Record<string, FakeTensor>) => {
    const inp = feeds.x!;
    const own = inp.dispose?.bind(inp);
    inp.dispose = () => {
      disposed.inputs++;
      own?.();
    };
    const [, , Z, Y, X] = inp.dims as [number, number, number, number, number];
    const n = X * Y * Z;
    const data = new Float32Array(2 * n);
    for (let i = 0; i < n; i++) {
      data[i] = 0.5 - inp.data[i]!;
      data[n + i] = inp.data[i]! - 0.5;
    }
    return { y: { data, dims: [1, 2, Z, Y, X], dispose: () => disposed.outputs++ } };
  });
  return { session: { inputNames: ['x'], outputNames: ['y'], run }, disposed, run };
}

describe('sliding window: per-patch tensors are disposed', () => {
  it('disposes every patch input and output tensor once', async () => {
    const { session, disposed, run } = countingSession();
    await slidingWindowInference(session as never, new Float32Array(512), [8, 8, 8], { patch: [4, 4, 4], overlap: 0 });
    expect(run).toHaveBeenCalledTimes(8);
    expect(disposed.inputs).toBe(8);
    expect(disposed.outputs).toBe(8);
  });

  it('disposes after the patch is blended in: the mask is still right (x fastest)', async () => {
    const dims: [number, number, number] = [10, 8, 6];
    const vol = new Float32Array(10 * 8 * 6);
    for (let z = 0; z < 6; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 10; x++) vol[x + 10 * (y + 8 * z)] = x >= 5 ? 1 : 0;
    const { session, disposed, run } = countingSession();
    const r = await slidingWindowInference(session as never, vol, dims, { patch: [4, 4, 4], overlap: 0.5 });
    expect(r.numClasses).toBe(2);
    expect(Array.from(r.mask)).toEqual(Array.from(vol));
    expect(disposed.outputs).toBe(run.mock.calls.length);
    expect(disposed.inputs).toBe(run.mock.calls.length);
  });

  it('disposes the padded patch of a volume smaller than the patch (#148 path)', async () => {
    const { session, disposed, run } = countingSession();
    const vol = Float32Array.from([0, 1, 1, 0]);
    const r = await slidingWindowInference(session as never, vol, [4, 1, 1], { patch: [4, 4, 4], overlap: 0.5 });
    expect(Array.from(r.mask)).toEqual([0, 1, 1, 0]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(disposed).toEqual({ inputs: 1, outputs: 1 });
  });

  it('disposes the patch tensors when the output is refused (wrong shape, or a class count that changes)', async () => {
    // A model that returns 4 axes instead of 5: refused at the first patch.
    const wrongShape = countingSession();
    wrongShape.run.mockImplementationOnce(async (feeds: Record<string, FakeTensor>) => {
      const inp = feeds.x!;
      const own = inp.dispose?.bind(inp);
      inp.dispose = () => {
        wrongShape.disposed.inputs++;
        own?.();
      };
      return { y: { data: new Float32Array(64), dims: [2, 4, 4, 4], dispose: () => wrongShape.disposed.outputs++ } };
    });
    await expect(
      slidingWindowInference(wrongShape.session as never, new Float32Array(64), [4, 4, 4], { patch: [4, 4, 4], overlap: 0 })
    ).rejects.toThrow(/4 axes, not 5/);
    expect(wrongShape.disposed).toEqual({ inputs: 1, outputs: 1 });

    // Two classes at the first patch, three at the second: refused at the second.
    const changing = countingSession();
    const first = changing.run.getMockImplementation()!;
    changing.run.mockImplementationOnce(first).mockImplementationOnce(async (feeds: Record<string, FakeTensor>) => {
      const out = await first(feeds);
      const [, , Z, Y, X] = out.y.dims as number[];
      return { y: { ...out.y, data: new Float32Array(3 * X! * Y! * Z!), dims: [1, 3, Z!, Y!, X!] } };
    });
    await expect(
      slidingWindowInference(changing.session as never, new Float32Array(512), [8, 8, 8], { patch: [4, 4, 4], overlap: 0 })
    ).rejects.toThrow(/2 classes for one patch and 3 for another/);
    expect(changing.run).toHaveBeenCalledTimes(2);
    expect(changing.disposed).toEqual({ inputs: 2, outputs: 2 });
  });
});
