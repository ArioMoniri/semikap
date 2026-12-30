/**
 * Catalogue batch runs (src/lib/catalogue/batch.ts; #192, S9): Library
 * models, an S8-style ensemble among them, over catalogue cases, case by
 * case, scored against each case's reference with the liver and tumour
 * groups.
 *
 *  - Parity: every case's numbers are the ones the same model gives on that
 *    case on its own, run alone through the batch, and scored directly from
 *    one inference run the way Review runs it.
 *  - A failing case (or model) is named by its number only and the run goes
 *    on; a cancel stops it at once; the inference worker, and with it every
 *    ORT session, is released at the end, on a failure and on a cancel.
 *
 * The cases are the repo's real CTs (examples/real/chest_ct.nii.gz,
 * examples/CT_AVM.nii.gz), their references regions of the same images
 * (thresholds). The models are small generated ONNX networks: the liver
 * vessel band example and the three ensemble folds of the S8 fixtures, with
 * manifests naming their outputs liver and liver tumour. Inference runs the
 * app's worker code with the real ONNX runtime (wasm) in this thread.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs, InferenceProgressEvent } from '../src/workers/inference.worker';
import type { ModelManifest } from '../src/types';
import type { ModelLoad } from '../src/lib/registry/library-actions';
import type { ModelRecord } from '../src/lib/state/store';
import type { ScalarVolume } from '../src/lib/ohif/volume-readers';
import type { LoadedCase } from '../src/lib/catalogue/case-loader';

const exposed: { api: InferenceApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
  transfer: <T>(x: T) => x,
  wrap: () => ({ run: (inputs: InferenceInputs, p: (e: InferenceProgressEvent) => void) => exposed.api!.run(inputs, p) }),
}));
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    return { session: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), provider: 'wasm', attempted: ['wasm'] };
  },
}));
const logged = vi.hoisted(() => [] as Array<{ ok: boolean; error?: string }>);
vi.mock('../src/lib/benchmark/runtime-log', () => ({ logRun: async (_p: string, _b: unknown, e: { ok: boolean; error?: string }) => void logged.push(e), logReadFailure: async () => {} }));

await import('../src/workers/inference.worker');
const { runCatalogueBatch, catalogueModelProblem } = await import('../src/lib/catalogue/batch');
const { inferOnImage, loadBatchModel } = await import('../src/lib/benchmark/batch-pair');
const { catalogueDataset, catalogueCaseId } = await import('../src/lib/catalogue/datasets');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { parseManifest } = await import('../src/lib/inference/manifest');
const { modelInput, axisCodes, reorientVolume, affineSpacing } = await import('../src/lib/inference/orientation');
const { modelRunInputs, modelRunIdentity } = await import('../src/lib/inference/run-inputs');
const { scoreLiverTumourCase, groupsForModelLabels } = await import('../src/lib/metrics/label-groups');

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const LABELS = { 0: 'background', 1: 'liver', 2: 'liver tumour' };

const single = new Uint8Array(readFileSync('examples/liver_vessel_band.onnx'));
const folds = [0, 1, 2].map((i) => new Uint8Array(readFileSync(`tests/fixtures/onnx/ens_fold${i}.onnx`)));
const SINGLE = sha(single);
const ENS = sha(`${folds.map(sha).join('\n')}\ntta=mirror`);
const manifests: Record<string, ModelManifest> = {
  [SINGLE]: parseManifest({
    name: 'Band model',
    version: '1.0.0',
    license: 'CC0-1.0',
    modality: 'CT',
    spacing: [4, 4, 4],
    orientation: 'RAS',
    normalization: { type: 'window', level: 175, width: 300 },
    inference: { type: 'sliding_window', patch: [32, 32, 32], overlap: 0.25 },
    output: { type: 'segmentation', labels: { 0: 'background', 1: 'liver' } },
    sha256: SINGLE,
  }),
  [ENS]: parseManifest({
    name: 'Toy ensemble',
    version: '1.0.0',
    license: 'CC0-1.0',
    modality: 'CT',
    spacing: [6, 6, 6],
    orientation: 'LPS',
    normalization: { type: 'zscore_volume' },
    inference: { type: 'sliding_window', patch: [16, 16, 16], overlap: 0.25 },
    output: { type: 'segmentation', labels: LABELS },
    ensemble: { members: folds.map((f, i) => ({ id: `f${i}`, sha256: sha(f) })), aggregation: 'logit-mean', tta: 'mirror' },
  }),
};
const record = (hash: string): ModelRecord => ({
  hash,
  bytes: (hash === ENS ? folds[0]! : single) as ModelRecord['bytes'],
  source: { name: 'm.onnx', size: 1 } as ModelRecord['source'],
  manifest: manifests[hash]!,
  ...(hash === ENS ? { members: folds as ModelRecord['bytes'][] } : {}),
});
// A second real model file, with the same input and classes: its key is its own SHA-256, as in the Library.
const second = new Uint8Array(readFileSync('examples/avm_vessel_bandpass.onnx'));
const SINGLE2 = sha(second);
const loadWithSecond = async (hash: string): Promise<ModelLoad<ModelRecord>> =>
  hash === SINGLE2
    ? { kind: 'loaded', model: { ...record(SINGLE), hash: SINGLE2, bytes: second as ModelRecord['bytes'], manifest: { ...manifests[SINGLE]!, name: 'Band model two' } } }
    : loadModel(hash);
const loadModel = async (hash: string): Promise<ModelLoad<ModelRecord>> => (manifests[hash] ? { kind: 'loaded', model: record(hash) } : { kind: 'missing' });

const regions = (v: ScalarVolume, lo: number, hi: number, tlo: number, thi: number) => {
  const m = new Uint8Array(v.voxels.length);
  for (let i = 0; i < m.length; i++) {
    const x = v.voxels[i]!;
    m[i] = x >= tlo && x <= thi ? 2 : x >= lo && x <= hi ? 1 : 0;
  }
  return m;
};

let cases: LoadedCase[] = [];
beforeAll(async () => {
  const chest = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
  const avm = await readNifti(new Uint8Array(readFileSync('examples/CT_AVM.nii.gz')));
  cases = [
    { image: chest, reference: regions(chest, 0, 120, 40, 60), labels: { 1: 'liver', 2: 'liver tumour' } },
    { image: avm, reference: regions(avm, 100, 250, 300, 600), labels: { 1: 'liver', 2: 'liver tumour' } },
    { image: chest, reference: regions(chest, -100, 80, 20, 50), labels: { 1: 'liver', 2: 'liver tumour' } },
  ];
});
beforeEach(() => vi.stubGlobal('__APP_VERSION__', 'test'));
afterEach(() => vi.unstubAllGlobals());

const dataset = catalogueDataset('hcc-tace-seg')!;
const caseLoader = (fail: number[] = []) => {
  const seen: number[] = [];
  return {
    seen,
    load: async (c: { index: number }) => {
      seen.push(c.index);
      if (fail.includes(c.index)) throw new Error('A download from the Imaging Data Commons bucket failed (HTTP 503).');
      return cases[c.index - 1]!;
    },
  };
};
const workers = () => {
  const made: Array<{ terminated: boolean }> = [];
  /** What each run asked the worker to keep (#162). */
  const reuse: Array<InferenceInputs['reuse']> = [];
  /** The model bytes each run sent, and whether it went as a run on a kept session. */
  const sent: Array<{ bytes: number; kept: boolean }> = [];
  return {
    made,
    reuse,
    sent,
    create: () => {
      const w = { terminated: false };
      made.push(w);
      const api = exposed.api!;
      return {
        api: {
          run: (i: InferenceInputs, p: (e: InferenceProgressEvent) => void) => (reuse.push(i.reuse), sent.push({ bytes: i.modelBytes.byteLength, kept: false }), api.run(i, p)),
          runKept: (i: InferenceInputs, p: (e: InferenceProgressEvent) => void) => (reuse.push(i.reuse), sent.push({ bytes: i.modelBytes.byteLength, kept: true }), api.runKept(i, p)),
          hasSession: (k: string, ep: string) => api.hasSession(k, ep),
        } as InferenceApi,
        terminate: () => void (w.terminated = true),
      };
    },
  };
};
const base = (over: Partial<Parameters<typeof runCatalogueBatch>[0]> = {}) => ({
  profileId: 'p1',
  backend: null,
  dataset,
  datasetName: 'HCC-TACE-Seg',
  cases: [1, 2],
  models: [SINGLE, ENS],
  surface: true,
  loadModel,
  ...over,
});

/** What a Review run gives for a model on an image, scored as the batch scores. */
async function scoredAlone(c: LoadedCase, hash: string, surface: boolean) {
  const m = record(hash);
  const asked = m.manifest.orientation!;
  const input = modelInput(c.image, asked);
  const res = await exposed.api!.run({ voxels: input.voxels, dims: input.dims, spacing: input.spacing, origin: input.origin, ...modelRunInputs(m) }, () => {});
  const back = reorientVolume({ voxels: res.mask, dims: input.dims, affineRas: input.affineRas }, axisCodes(c.image.affineRas), (n) => new Uint8Array(n));
  const groups = groupsForModelLabels(m.manifest.output.labels);
  return scoreLiverTumourCase(c.reference, back.voxels as Uint8Array, c.image.dims, affineSpacing(c.image.affineRas), groups, { surface });
}

describe('runCatalogueBatch', () => {
  it('gives every case the numbers the model gives on that case alone', async () => {
    const w = workers();
    const all = await runCatalogueBatch({ ...base(), loadCase: caseLoader().load, createWorker: w.create });
    expect(all.failures).toEqual([]);
    expect(all.cancelled).toBe(false);
    expect(all.records).toHaveLength(4);
    // Neither model's answer is empty, so equal numbers say something.
    for (const hash of [SINGLE, ENS]) expect(all.records.filter((r) => r.model.sha256 === hash).every((r) => r.segmentation![0]!.dice > 0)).toBe(true);
    const ens = await modelRunIdentity(record(ENS));
    for (const ci of [1, 2]) {
      const alone = await runCatalogueBatch({ ...base({ cases: [ci] }), loadCase: caseLoader().load, createWorker: workers().create });
      for (const [hash, ref] of [[SINGLE, { name: 'Band model', version: '1.0.0', sha256: SINGLE }], [ENS, ens]] as const) {
        const inBatch = all.records.find((r) => r.case.caseId === catalogueCaseId(dataset, ci) && r.model.sha256 === ref.sha256)!;
        const own = alone.records.find((r) => r.model.sha256 === ref.sha256)!;
        expect(inBatch.model).toEqual(ref);
        expect(inBatch.segmentation).toEqual(own.segmentation);
        expect(inBatch.lesions).toEqual(own.lesions);
        expect(inBatch.tumourInclusion).toEqual(own.tumourInclusion);
        const direct = await scoredAlone(cases[ci - 1]!, hash, true);
        expect(inBatch.segmentation).toEqual(direct.segmentation);
        expect(inBatch.lesions).toEqual(direct.lesions);
      }
    }
    // The worker is released at the end.
    expect(w.made.every((x) => x.terminated)).toBe(true);
  }, 600_000);

  it('records results Evaluate can bind to the Library dataset, naming nothing about the patient', async () => {
    const r = await runCatalogueBatch({ ...base({ models: [SINGLE], surface: false }), loadCase: caseLoader().load, createWorker: workers().create });
    expect(r.records.map((x) => x.case.caseId)).toEqual(['hcc-tace-seg-001', 'hcc-tace-seg-002']);
    for (const x of r.records) {
      expect(x).toMatchObject({ schema: 'tamias.benchmark.v1', profileId: 'p1', datasetName: 'HCC-TACE-Seg', task: 'segmentation', labelGroups: 'liver-tumour', importId: r.runId });
      expect(x.segmentation!.map((m) => m.label)).toEqual([1]);
    }
    expect(new Set(r.records.map((x) => x.id)).size).toBe(2);
    const text = JSON.stringify(r.records);
    for (const c of dataset.cases.slice(0, 2)) {
      expect(text).not.toContain(c.ct.uuid);
      expect(text).not.toContain(c.seg.uuid);
    }
  }, 300_000);

  it('goes on after a case that fails, naming it by its number', async () => {
    // The worker module is shared by this file's tests: no session is kept from an earlier one.
    await exposed.api!.releaseSessions();
    const loader = caseLoader([2]);
    const w = workers();
    const r = await runCatalogueBatch({ ...base({ cases: [1, 2, 3], models: [SINGLE], surface: false }), loadCase: loader.load, createWorker: w.create });
    expect(loader.seen).toEqual([1, 2, 3]);
    expect(r.failures).toEqual([{ caseIndex: 2, message: 'Case 2: A download from the Imaging Data Commons bucket failed (HTTP 503).' }]);
    expect(r.records.map((x) => x.case.caseId)).toEqual(['hcc-tace-seg-001', 'hcc-tace-seg-003']);
    expect(w.made.every((x) => x.terminated)).toBe(true);
    // One model: it keeps its session from case to case (#162), and the second case sends no model bytes.
    expect(w.reuse).toEqual([{ sessions: 1 }, { sessions: 1 }]);
    expect(w.sent).toEqual([
      { bytes: single.byteLength, kept: false },
      { bytes: 0, kept: true },
    ]);
  }, 300_000);

  it('a model that cannot be scored or loaded fails on its own; the others still run', async () => {
    const NO_LIVER = sha('no-liver');
    manifests[NO_LIVER] = { ...manifests[SINGLE]!, name: 'Vessels only', output: { type: 'segmentation', labels: { 0: 'background', 1: 'vessel' } } };
    const MISSING = sha('missing');
    try {
      const w = workers();
      const r = await runCatalogueBatch({ ...base({ cases: [1, 3], models: [NO_LIVER, MISSING, SINGLE], surface: false }), loadCase: caseLoader().load, createWorker: w.create });
      // Three models: more than the worker keeps, so no run asks to keep its session (#162).
      expect(w.reuse.length).toBeGreaterThan(0);
      expect(w.reuse.every((x) => x === undefined)).toBe(true);
      expect(r.records.map((x) => x.model.name)).toEqual(['Band model', 'Band model']);
      expect(r.failures.map((f) => [f.caseIndex, f.model])).toEqual([
        [1, 'Vessels only 1.0.0'],
        [1, 'A selected model'],
        [3, 'Vessels only 1.0.0'],
        [3, 'A selected model'],
      ]);
      expect(r.failures[0]!.message).toBe('Case 1, Vessels only 1.0.0: it has no label named liver, so it cannot be scored against the liver reference.');
    } finally {
      delete manifests[NO_LIVER];
    }
  }, 300_000);

  it('stops when cancelled, and releases the worker', async () => {
    const ac = new AbortController();
    const loader = caseLoader();
    const w = workers();
    const r = await runCatalogueBatch({
      ...base({ cases: [1, 2, 3], models: [SINGLE] }),
      loadCase: loader.load,
      createWorker: w.create,
      signal: ac.signal,
      onProgress: (p) => {
        if (p.stage === 'run') ac.abort();
      },
    });
    expect(r.cancelled).toBe(true);
    expect(r.records).toEqual([]);
    expect(r.failures).toEqual([]);
    expect(loader.seen).toEqual([1]);
    expect(w.made).toHaveLength(1);
    expect(w.made[0]!.terminated).toBe(true);
  }, 300_000);

  it('hands each case its tiles for the mask grid', async () => {
    const tiles: Array<{ index: number; models: string[] }> = [];
    await runCatalogueBatch({
      ...base({ cases: [1], models: [SINGLE, ENS], surface: false }),
      loadCase: caseLoader().load,
      createWorker: workers().create,
      onCase: (c) => {
        tiles.push({ index: c.index, models: c.tiles.map((t) => t.model.name) });
        // Each tile is keyed by the Library model and points at its record.
        expect(c.tiles.map((t) => t.modelHash)).toEqual([SINGLE, ENS]);
        expect(c.tiles.map((t) => t.recordId)).toEqual(c.records.map((x) => x.id));
      },
    });
    expect(tiles).toEqual([{ index: 1, models: ['Band model', 'Toy ensemble (+mirror TTA)'] }]);
  }, 300_000);

  it('a case whose reference has no liver is not scored, and says so', async () => {
    const empty = { ...cases[0]!, reference: cases[0]!.reference.map((v) => (v === 1 ? 0 : v)) };
    let runs = 0;
    const r = await runCatalogueBatch({
      ...base({ cases: [1, 3], models: [SINGLE], surface: false }),
      loadCase: async (c) => (c.index === 1 ? empty : cases[c.index - 1]!),
      createWorker: () => {
        const w = workers().create();
        return { ...w, api: { run: (i: InferenceInputs, p: (e: InferenceProgressEvent) => void) => (runs++, w.api.run(i, p)) } as InferenceApi };
      },
    });
    expect(r.failures).toEqual([{ caseIndex: 1, message: 'Case 1: the reference has no liver segment, so it was not scored.' }]);
    expect(r.records.map((x) => x.case.caseId)).toEqual(['hcc-tace-seg-003']);
    expect(runs).toBe(1);
  }, 300_000);

  it('a cancel keeps only finished cases: the case under way is dropped, and nothing is logged as failed', async () => {
    const ac = new AbortController();
    const done: number[] = [];
    logged.length = 0;
    const r = await runCatalogueBatch({
      ...base({ cases: [1, 3], models: [SINGLE, SINGLE2], surface: false }),
      loadModel: loadWithSecond,
      loadCase: caseLoader().load,
      createWorker: workers().create,
      signal: ac.signal,
      onCase: (c) => done.push(c.index),
      onProgress: (p) => {
        // Case 3's second model: case 1 is finished, case 3 half done.
        if (p.stage === 'run' && p.caseIndex === 3 && p.model === 'Band model two') ac.abort();
      },
    });
    expect(r.cancelled).toBe(true);
    expect(done).toEqual([1]);
    expect(r.records.map((x) => [x.case.caseId, x.model.name])).toEqual([
      ['hcc-tace-seg-001', 'Band model'],
      ['hcc-tace-seg-001', 'Band model two'],
    ]);
    expect(logged.filter((e) => !e.ok)).toEqual([]);
  }, 300_000);

  it('an inference that comes back as Stop is pressed is not recorded or logged', async () => {
    const ac = new AbortController();
    logged.length = 0;
    const done: number[] = [];
    const r = await runCatalogueBatch({
      ...base({ cases: [1], models: [SINGLE], surface: false }),
      loadCase: caseLoader().load,
      signal: ac.signal,
      onCase: (c) => done.push(c.index),
      createWorker: () => ({
        api: {
          run: async (i: InferenceInputs, p: (e: InferenceProgressEvent) => void) => {
            const out = await exposed.api!.run(i, p);
            // Stop pressed just as the result arrives.
            ac.abort();
            return out;
          },
        } as InferenceApi,
        terminate: () => {},
      }),
    });
    expect(r.cancelled).toBe(true);
    expect(r.records).toEqual([]);
    expect(done).toEqual([]);
    expect(logged).toEqual([]);
  }, 300_000);

  it('Stop during an inference ends the worker at once, without waiting for the inference', async () => {
    const ac = new AbortController();
    let terminatedAtStop: boolean | null = null;
    const w = { terminated: false };
    const pending = runCatalogueBatch({
      ...base({ cases: [1], models: [SINGLE], surface: false }),
      loadCase: caseLoader().load,
      signal: ac.signal,
      createWorker: () => ({
        // An inference that never ends by itself.
        api: { run: () => new Promise<never>(() => {}) } as unknown as InferenceApi,
        terminate: () => void (w.terminated = true),
      }),
      onProgress: (p) => {
        if (p.stage !== 'run') return;
        setTimeout(() => {
          ac.abort();
          terminatedAtStop = w.terminated;
        }, 20);
      },
    });
    const r = await pending;
    expect(r.cancelled).toBe(true);
    expect(terminatedAtStop).toBe(true);
  }, 60_000);

  it('inferOnImage: a result that arrives after Stop is not returned or logged', async () => {
    const ac = new AbortController();
    logged.length = 0;
    const m = await loadBatchModel('p1', SINGLE, loadModel);
    const api = {
      run: async (i: InferenceInputs, p: (e: InferenceProgressEvent) => void) => {
        const out = await exposed.api!.run(i, p);
        ac.abort();
        return out;
      },
    } as InferenceApi;
    const err = await inferOnImage(api, cases[0]!.image, m, { profileId: 'p1', backend: null, readMs: 0, signal: ac.signal }).catch((e: Error) => e);
    expect((err as Error).name).toBe('AbortError');
    expect(logged).toEqual([]);
  }, 300_000);

  it('says in plain words why a model cannot run on a catalogue dataset', () => {
    expect(catalogueModelProblem({ 0: 'background', 1: 'vessel' })).toBe('It has no label named liver, so it cannot be scored against the liver reference.');
    expect(catalogueModelProblem({ 0: 'background', 1: 'liver' })).toBeNull();
  });
});
