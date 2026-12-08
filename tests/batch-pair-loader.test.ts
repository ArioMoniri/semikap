import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runModelPair, type ModelPairRun } from '../src/lib/benchmark/batch-pair';
import type { ModelLoad } from '../src/lib/registry/library-actions';
import type { ModelRecord } from '../src/lib/state/store';

/** The run starts a worker; these runs stop before it is used, or run no case. */
class FakeWorker {
  addEventListener(): void {}
  removeEventListener(): void {}
  postMessage(): void {}
  terminate(): void {}
}

beforeEach(() => vi.stubGlobal('Worker', FakeWorker));
afterEach(() => vi.unstubAllGlobals());

const run = (loadModel: ModelPairRun['loadModel']) =>
  runModelPair({
    profileId: 'p1',
    backend: null,
    images: [],
    masks: [],
    cases: [],
    modelA: { hash: 'a'.repeat(64) },
    modelB: { hash: 'b'.repeat(64) },
    surface: false,
    loadModel,
  });

describe('New comparison runs its models through the Library loader', () => {
  it('a model whose file is not in this browser stops the run and says so', async () => {
    await expect(run(async () => ({ kind: 'missing' }))).rejects.toThrow(
      'A selected model: the model file is not in this browser. Add it again in Library.'
    );
  });

  it('a model whose settings need confirming for this profile stops the run and says so', async () => {
    await expect(run(async () => ({ kind: 'confirm', file: new File([], 'm.onnx') }))).rejects.toThrow(
      'this model’s settings need to be confirmed for this profile'
    );
  });

  it('loaded models run, each with the manifest the loader gives', async () => {
    const asked: string[] = [];
    const loaded = async (hash: string): Promise<ModelLoad<ModelRecord>> => {
      asked.push(hash);
      return {
        kind: 'loaded',
        model: {
          hash,
          bytes: new Uint8Array(4),
          source: { name: `${hash[0]}.onnx`, size: 4 } as ModelRecord['source'],
          manifest: { name: `M${hash[0]}`, version: '1' } as ModelRecord['manifest'],
        },
      };
    };
    const r = await run(loaded);
    expect(asked).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
    expect(r.records).toEqual([]);
  });
});
