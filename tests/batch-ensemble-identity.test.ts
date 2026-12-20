/**
 * The Batch tool and Evaluate › Run on images record an ensemble under its run identity
 * (issue #192, slice S8): the scored record and the runtime log name the same model, so an
 * ensemble with its mirror TTA is never counted as the same model as its folds or as the
 * ensemble without TTA. The worker gets every member.
 *
 * The worker is a stand-in (an all-background mask) and the member bytes are MADE UP: only
 * what is recorded is checked. The image and the reference are the real head and neck CT
 * (examples/CT_AVM.nii.gz, niivue-demo-images), as e2e/library.spec.ts uses it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceInputs } from '../src/workers/inference.worker';
import type { ModelManifest } from '../src/types';
import type { ModelPairRun } from '../src/lib/benchmark/batch-pair';
import type { ModelLoad } from '../src/lib/registry/library-actions';
import type { ModelRecord } from '../src/lib/state/store';

const h = vi.hoisted(() => ({ inputs: [] as InferenceInputs[], logged: [] as Array<{ model: unknown }> }));

vi.mock('comlink', () => ({
  expose: () => {},
  proxy: <T>(x: T) => x,
  wrap: () => ({
    run: async (inputs: InferenceInputs) => {
      h.inputs.push(inputs);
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
vi.mock('../src/lib/benchmark/runtime-log', () => ({
  logRun: async (_p: string, _b: unknown, s: { model: unknown }) => void h.logged.push(s),
  logReadFailure: async () => {},
}));

class FakeWorker {
  addEventListener(): void {}
  removeEventListener(): void {}
  postMessage(): void {}
  terminate(): void {}
}

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const members = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
const memberSha = members.map(sha);
const ENS = sha(`${memberSha.join('\n')}\ntta=mirror`);
const SINGLE = memberSha[0]!;

const base = {
  version: '1.0.0',
  license: 'CC-BY-4.0',
  modality: 'CT',
  spacing: [1, 1, 1],
  orientation: 'native',
  normalization: { type: 'none' },
  inference: { type: 'sliding_window', patch: [8, 8, 8], overlap: 0 },
  output: { type: 'segmentation', labels: { 0: 'background', 1: 'vessel' } },
};
const manifests: Record<string, ModelManifest> = {
  [ENS]: {
    ...base,
    name: 'Toy ensemble',
    ensemble: { members: memberSha.map((s, i) => ({ id: `f${i}`, sha256: s })), aggregation: 'logit-mean', tta: 'mirror' },
  } as ModelManifest,
  [SINGLE]: { ...base, name: 'Toy fold 0' } as ModelManifest,
};

beforeEach(() => {
  h.inputs.length = 0;
  h.logged.length = 0;
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('__APP_VERSION__', 'test');
});
afterEach(() => vi.unstubAllGlobals());

describe('a batch run of an ensemble', () => {
  it('records and logs it under its run identity, apart from its fold 0', async () => {
    const { runModelPair } = await import('../src/lib/benchmark/batch-pair');
    const ct = readFileSync('examples/CT_AVM.nii.gz');
    const loadModel: ModelPairRun['loadModel'] = async (hash): Promise<ModelLoad<ModelRecord>> => ({
      kind: 'loaded',
      model: {
        hash,
        bytes: members[0]! as ModelRecord['bytes'],
        source: { name: 'm.onnx', size: 2 } as ModelRecord['source'],
        manifest: manifests[hash]!,
        ...(hash === ENS ? { members: members as ModelRecord['bytes'][] } : {}),
      },
    });
    const r = await runModelPair({
      profileId: 'p1',
      backend: null,
      images: [new File([ct], 'CT_AVM.nii.gz')],
      masks: [new File([ct], 'CT_AVM_mask.nii.gz')],
      cases: [{ caseId: 'avm', imageName: 'CT_AVM.nii.gz', referenceName: 'CT_AVM_mask.nii.gz' }],
      modelA: { hash: ENS },
      modelB: { hash: SINGLE },
      surface: false,
      loadModel,
    });
    const ens = { name: 'Toy ensemble (+mirror TTA)', version: '1.0.0', sha256: ENS };
    const fold = { name: 'Toy fold 0', version: '1.0.0', sha256: SINGLE };
    expect(r.outcomes).toMatchObject([{ caseId: 'avm', scored: true }]);
    expect(r.records.map((x) => x.model)).toEqual([ens, fold]);
    expect(h.logged.map((x) => x.model)).toEqual([ens, fold]);
    expect(h.inputs[0]!.memberBytes).toEqual(members);
  }, 60_000);
});
