/**
 * The manifest's padding setting reaches the sliding window on every path that runs a
 * sliding-window model (issue #148):
 *   - the inference worker, which every radiology run goes through (Review's single run, the
 *     Batch tool and Evaluate › New comparison › Run on images): it passes the setting on;
 *   - the Batch tool and Run on images (src/lib/benchmark/batch-pair.ts): they hand the
 *     worker the manifest the Library gives, padding included.
 * Review's single run hands the worker the model's manifest as added; the browser test
 * e2e/sliding-window-thin-slab.spec.ts runs it there on the real chest CT.
 *
 * The volume is MADE UP and tiny (1 × 1 × 2 in a 1 × 1 × 4 patch) so the patch the model is
 * given can be written out by hand: one padded slice before the volume, one after.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';
import type { ModelManifest } from '../src/types';
import type { ModelPairRun } from '../src/lib/benchmark/batch-pair';
import type { ModelLoad } from '../src/lib/registry/library-actions';
import type { ModelRecord } from '../src/lib/state/store';

const seen: Float32Array[] = [];
const exposed: { api: InferenceApi | null } = { api: null };
const wrapped: { inputs: InferenceInputs[] } = { inputs: [] };

vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => {
    exposed.api = api;
  },
  proxy: <T>(x: T) => x,
  // The batch path's view of the worker: record what it is asked to run.
  wrap: () => ({
    run: async (inputs: InferenceInputs) => {
      wrapped.inputs.push(inputs);
      const n = inputs.dims[0] * inputs.dims[1] * inputs.dims[2];
      return {
        mask: new Uint8Array(n),
        dims: inputs.dims,
        spacing: inputs.spacing,
        origin: inputs.origin,
        labelCounts: { 0: n },
        elapsedMs: 1,
        provider: 'wasm',
        attempted: ['wasm'],
        timings: { preprocessMs: 0, loadMs: 0, inferMs: 0, postprocessMs: 0 },
        // The worker gives back the run id it was given (#162).
        ...(inputs.runId !== undefined ? { runId: inputs.runId } : {}),
      };
    },
  }),
}));

// A stand-in session: records each patch, answers background 1 - x, foreground x.
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async () => ({
    provider: 'wasm',
    attempted: ['wasm'],
    session: {
      inputNames: ['voxels'],
      outputNames: ['seg'],
      async run(feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) {
        const { data, dims } = feeds.voxels!;
        seen.push(Float32Array.from(data));
        const out = new Float32Array(2 * data.length);
        data.forEach((x, i) => {
          out[i] = 1 - x;
          out[data.length + i] = x;
        });
        return { seg: { data: out, dims: [1, 2, dims[2]!, dims[3]!, dims[4]!] } };
      },
    },
  }),
}));

vi.mock('../src/lib/benchmark/runtime-log', () => ({ logRun: async () => {}, logReadFailure: async () => {} }));

const manifest = (padding?: unknown): ModelManifest =>
  ({
    name: 'Pad-Test',
    version: '1',
    license: 'CC0-1.0',
    modality: 'Other',
    spacing: [1, 1, 1],
    orientation: 'native',
    normalization: { type: 'none' },
    inference: { type: 'sliding_window', patch: [1, 1, 4], overlap: 0, ...(padding ? { padding } : {}) },
    output: { type: 'segmentation', labels: { 0: 'background', 1: 'bright' } },
  }) as ModelManifest;

describe('the inference worker passes the manifest padding to the sliding window', () => {
  beforeEach(async () => {
    seen.length = 0;
    await import('../src/workers/inference.worker');
  });

  const f = Math.fround;
  it.each([
    { name: 'no padding setting: the constant 0', padding: undefined, patch: [0, 0.3, 0.7, 0] },
    { name: '"edge": copies of the first and the last slice', padding: { mode: 'edge' }, patch: [0.3, 0.3, 0.7, 0.7] },
    { name: 'a constant 0.25', padding: { mode: 'constant', value: 0.25 }, patch: [0.25, 0.3, 0.7, 0.25] },
  ])('$name', async ({ padding, patch }) => {
    const res = await exposed.api!.run(
      {
        voxels: Float32Array.from([0.3, 0.7]),
        dims: [1, 1, 2],
        spacing: [1, 1, 1],
        origin: [0, 0, 0],
        modelBytes: new Uint8Array(4) as InferenceInputs['modelBytes'],
        manifest: manifest(padding),
      },
      () => {}
    );
    expect(seen.map((p) => [...p])).toEqual([patch.map(f)]);
    // Per voxel, the label of the voxel's own value: 0.3 background, 0.7 foreground.
    expect([...res.mask]).toEqual([0, 1]);
  });
});

/** The Batch tool and Run on images: the worker gets the manifest the Library loader gives. */
describe('Batch and Run on images hand the worker the manifest with its padding', () => {
  class FakeWorker {
    addEventListener(): void {}
    removeEventListener(): void {}
    postMessage(): void {}
    terminate(): void {}
  }
  beforeEach(() => {
    wrapped.inputs.length = 0;
    vi.stubGlobal('Worker', FakeWorker);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('both models of the pair run with their own padding setting', async () => {
    const { runModelPair } = await import('../src/lib/benchmark/batch-pair');
    // A real image (examples/real/chest_ct.nii.gz, IDC, CC BY 4.0); only its grid matters here.
    const image = new File([readFileSync('examples/real/chest_ct.nii.gz')], 'chest_ct.nii.gz');
    const pads: Record<string, unknown> = { ['a'.repeat(64)]: { mode: 'edge' }, ['b'.repeat(64)]: undefined };
    const loadModel: ModelPairRun['loadModel'] = async (hash): Promise<ModelLoad<ModelRecord>> => ({
      kind: 'loaded',
      model: {
        hash,
        bytes: new Uint8Array(4),
        source: { name: `${hash[0]}.onnx`, size: 4 } as ModelRecord['source'],
        manifest: { ...manifest(pads[hash]), name: `M${hash[0]}` } as ModelRecord['manifest'],
      },
    });
    const r = await runModelPair({
      profileId: 'p1',
      backend: null,
      images: [image],
      masks: [],
      cases: [{ caseId: 'chest', imageName: 'chest_ct.nii.gz' }],
      modelA: { hash: 'a'.repeat(64) },
      modelB: { hash: 'b'.repeat(64) },
      surface: false,
      loadModel,
    });
    expect(r.outcomes).toHaveLength(1);
    expect(r.outcomes[0]).toMatchObject({ caseId: 'chest', scored: false });
    expect(r.outcomes[0]).not.toHaveProperty('error');
    expect(wrapped.inputs.map((i) => i.manifest.name)).toEqual(['Ma', 'Mb']);
    expect(wrapped.inputs.map((i) => i.manifest.inference)).toEqual([
      { type: 'sliding_window', patch: [1, 1, 4], overlap: 0, padding: { mode: 'edge' } },
      { type: 'sliding_window', patch: [1, 1, 4], overlap: 0 },
    ]);
    expect(wrapped.inputs[0]!.dims).toEqual([256, 196, 41]);
  });
});
