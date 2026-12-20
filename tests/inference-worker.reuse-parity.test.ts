/**
 * A kept session gives the labels a fresh one gives, voxel for voxel (#162), on the real
 * example CT (examples/real/chest_ct.nii.gz, IDC, CC BY 4.0) with the example threshold
 * model, through the app's own worker code and the real ONNX runtime (WASM): repeat runs,
 * runs after another model, after a run that failed in the worker and after a model that
 * could not be loaded.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({ api: null as unknown as InferenceApi, created: 0 }));
vi.mock('comlink', () => ({ expose: (a: InferenceApi) => (h.api = a) }));
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    // The app's WASM options (src/lib/inference/ort.ts).
    const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false });
    h.created++;
    return { session, provider: 'wasm', attempted: ['wasm'] };
  },
}));

await import('../src/workers/inference.worker');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { modelInput } = await import('../src/lib/inference/orientation');
const { parseManifest } = await import('../src/lib/inference/manifest');

const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
const manifest = parseManifest(JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')));
const bytes = new Uint8Array(readFileSync('examples/threshold_seg.onnx'));
const input = modelInput(vol, manifest.orientation ?? 'native');
const other = new Uint8Array(readFileSync('examples/liver_vessel_band.onnx'));
const otherManifest = parseManifest(JSON.parse(readFileSync('examples/liver_vessel_band.json', 'utf8')));

const run = (extra: Partial<InferenceInputs> = {}, m = { modelBytes: bytes, manifest }) =>
  h.api.run({ voxels: input.voxels, dims: input.dims, spacing: input.spacing, origin: input.origin, ...m, ...extra }, () => {});
const digest = (mask: Uint8Array) => createHash('sha256').update(mask).digest('hex');
const reuse = { reuse: { sessions: 1 } };

describe('inference worker: kept session, real example CT', () => {
  it('every run with a kept session gives the labels of a fresh session', { timeout: 300_000 }, async () => {
    const fresh = await run();
    expect(fresh.labelCounts[1]).toBeGreaterThan(0);
    const want = digest(fresh.mask);

    await h.api.releaseSessions();
    h.created = 0;
    const got: Array<{ reused: boolean | undefined; same: boolean }> = [];
    const check = async () => {
      const r = await run(reuse);
      got.push({ reused: r.sessionReused, same: digest(r.mask) === want });
    };
    await check();
    await check();
    await check();
    // Another model in between, then this one again.
    await run(reuse, { modelBytes: other, manifest: otherManifest });
    await check();
    await check();
    // A run that fails in the worker (an infinite value in the image), then a repeat run.
    // (NaN no longer fails a run: it is filled as background, #218.)
    const bad = Float32Array.from(input.voxels as ArrayLike<number>);
    bad[0] = Number.POSITIVE_INFINITY;
    await expect(run({ ...reuse, voxels: bad })).rejects.toThrow();
    await check();
    // A model that cannot be loaded, then this one again.
    await expect(run(reuse, { modelBytes: new Uint8Array([1, 2, 3]), manifest })).rejects.toThrow();
    await check();
    await check();
    await h.api.releaseSessions();

    expect(got).toEqual([
      { reused: false, same: true },
      { reused: true, same: true },
      { reused: true, same: true },
      { reused: false, same: true },
      { reused: true, same: true },
      { reused: true, same: true },
      { reused: false, same: true },
      { reused: true, same: true },
    ]);
    // This model loaded three times (first run, after the other model, after the bad file), the other once.
    expect(h.created).toBe(4);
  });
});
