/**
 * Evaluate's batch path (the Batch tool and New comparison › Run on images,
 * src/lib/benchmark/batch-pair.ts) gives the labels a single run in Review
 * gives, voxel for voxel, on the image's own grid (#167), and applies the
 * model's saved label mapping as Review does (#170).
 *
 * Review › Run on a dropped NIfTI file (src/components/InferencePanel.tsx):
 * the file read by the viewer's reader, `modelInput` for the manifest's
 * orientation, the inference worker, the labels mapped onto the viewer's
 * display grid (`resampleLabelsToGeometry`) and, under a saved mapping,
 * `applyMapping`. Here that display grid is the geometry of the DICOM series
 * the file is converted to (nifti-to-dicom), and Review's labels are brought
 * back to the file's own voxel order (an exact permutation) and written as
 * the case's reference mask. The batch run then scores the same model on the
 * same file against it: every label with no false positive and no false
 * negative is the same mask, voxel for voxel.
 *
 * Both are run through the app's own worker code and the real ONNX runtime,
 * on both real CTs: the chest CT stored LPS (examples/real/chest_ct.nii.gz,
 * IDC, CC BY 4.0) and the head and neck CT stored RAS (examples/CT_AVM.nii.gz,
 * an interim test image). Models: tests/fixtures/onnx/rising_x.onnx, a
 * stand-in whose answer depends on the voxel order (label 1 where the value
 * rises along the network's x axis), asking for RAS and for LPS input; the
 * threshold example asking for RAS input; and, under the Brain AVM example
 * list with a saved mapping, the five-label vessel bands model.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ProfileData from '../src/lib/state/profile-data';
import type { InferenceApi, InferenceInputs, InferenceProgressEvent } from '../src/workers/inference.worker';
import type { VolumeGeometry, ImagePlane, Vec3 } from '../src/lib/ohif/geometry';
import type { ScalarVolume } from '../src/lib/ohif/volume-readers';
import type { ModelManifest } from '../src/types';
import type { ModelLoad } from '../src/lib/registry/library-actions';
import type { ModelRecord } from '../src/lib/state/store';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type { LabelList } from '../src/lib/labels/lists';
import type { MappingRow } from '../src/lib/labels/mapping';

const exposed: { api: InferenceApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
  // The batch path's worker: the same worker code, in this thread.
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
vi.mock('../src/lib/benchmark/runtime-log', () => ({ logRun: async () => {}, logReadFailure: async () => {} }));
vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: { clearViewer: () => undefined, isOpening: () => false } }));
vi.mock('../src/lib/foundation/runtime', () => ({ startedFoundationRuntime: () => ({ unload: async () => undefined }) }));
// The profile's stored data (saved mappings among it) in memory.
vi.mock('../src/lib/state/profile-data', async (importOriginal) => {
  const real = await importOriginal<typeof ProfileData>();
  const store = real.memoryKV();
  return { ...real, profileDataKV: () => store };
});

const { parseManifest } = await import('../src/lib/inference/manifest');
const { modelInput, affineSpacing, lpsAffineToRas } = await import('../src/lib/inference/orientation');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { volumeToDicomSeries } = await import('../src/lib/ohif/nifti-to-dicom');
const { geometryFromImagePlanes, geometryToAffine, affineRasToLps } = await import('../src/lib/ohif/geometry');
const { resampleLabelsToGeometry } = await import('../src/lib/ohif/bridge-core');
const { applyMapping, draftMapping, loadMapping, namedRows, saveMapping, setRowLabels, suggestMapping } = await import('../src/lib/labels/mapping');
const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { parseLabelSchema } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { writeNifti1Uint8 } = await import('../src/lib/export/nifti');
const { runModelPair } = await import('../src/lib/benchmark/batch-pair');

class FakeWorker {
  addEventListener(): void {}
  removeEventListener(): void {}
  postMessage(): void {}
  terminate(): void {}
}
beforeAll(async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('__APP_VERSION__', 'test');
  await import('../src/workers/inference.worker');
});
afterAll(() => vi.unstubAllGlobals());

const IMAGES = { 'chest CT (stored LPS)': 'examples/real/chest_ct.nii.gz', 'head and neck CT (stored RAS)': 'examples/CT_AVM.nii.gz' } as const;
const PROFILE = 'p-parity';

interface TestModel {
  hash: string;
  bytes: Uint8Array;
  manifest: ModelManifest;
}
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
function model(onnxFile: string, manifest: Record<string, unknown>): TestModel {
  const bytes = new Uint8Array(readFileSync(onnxFile));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  // Two manifests of one file are two Library entries: the hash keeps them apart here.
  const hash = createHash('sha256').update(sha256).update(JSON.stringify(manifest)).digest('hex');
  return { hash, bytes, manifest: parseManifest({ ...manifest, sha256 }) };
}

/** The stand-in that depends on voxel order, asking for `orientation`, on the image's own voxel size. */
const rising = (orientation: string, spacing: Vec3) =>
  model('tests/fixtures/onnx/rising_x.onnx', {
    name: `Rising along x, ${orientation} (stand-in)`,
    version: '1.0.0',
    license: 'CC0-1.0',
    modality: 'CT',
    spacing,
    orientation,
    normalization: { type: 'none' },
    inference: { type: 'whole' },
    output: { type: 'segmentation', labels: { 0: 'background', 1: 'rising' } },
  });
const threshold = (spacing: Vec3) =>
  model('examples/threshold_seg.onnx', { ...json('examples/threshold_seg.json'), name: 'Threshold, RAS input', orientation: 'RAS', spacing, normalization: { type: 'window', level: 150, width: 100 } });
/** Model B of each pair: cheap and orientation-free; its own record is not looked at. */
const partner = (spacing: Vec3) => ({ ...rising('native', spacing), hash: 'f'.repeat(64) });

/** The viewer's grid for a converted file: its slices' planes in instance order. */
function displayGeometry(vol: ScalarVolume): VolumeGeometry {
  let n = 0;
  const series = volumeToDicomSeries(vol, { name: 'x', modality: 'CT', uid: () => `2.25.${++n}` });
  const planes: ImagePlane[] = series.instances.map(({ metadata: m }) => {
    const iop = m.ImageOrientationPatient as number[];
    const ps = m.PixelSpacing as [number, number];
    return {
      imagePositionPatient: m.ImagePositionPatient as Vec3,
      rowCosines: iop.slice(0, 3) as Vec3,
      columnCosines: iop.slice(3, 6) as Vec3,
      rowPixelSpacing: ps[0],
      columnPixelSpacing: ps[1],
      rows: m.Rows as number,
      columns: m.Columns as number,
    };
  });
  return geometryFromImagePlanes(planes);
}

/** The file's own grid as a viewer geometry (LPS). */
function fileGeometry(vol: ScalarVolume): VolumeGeometry {
  const lps = affineRasToLps(vol.affineRas);
  const spacing = affineSpacing(vol.affineRas);
  const direction: number[] = [];
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) direction.push(lps[r]![c]! / spacing[c]!);
  return { dims: vol.dims, spacing, origin: [lps[0]![3]!, lps[1]![3]!, lps[2]![3]!], direction };
}

interface Mapping {
  rows: MappingRow[];
  list: LabelList;
}

/** Review › Run (InferencePanel.handleRun), its labels then put back in the file's voxel order. */
async function reviewRun(vol: ScalarVolume, m: TestModel, mapping: Mapping | null): Promise<Uint8Array> {
  const display = displayGeometry(vol);
  const input = modelInput({ voxels: vol.voxels, dims: vol.dims, affineRas: vol.affineRas }, m.manifest.orientation ?? 'native');
  const res = await exposed.api!.run(
    { voxels: input.voxels, dims: input.dims, spacing: input.spacing, origin: input.origin, modelBytes: m.bytes as InferenceInputs['modelBytes'], manifest: m.manifest },
    () => {}
  );
  const shown = resampleLabelsToGeometry({ labels: res.mask, dims: res.dims, affineRas: input.affineRas }, display);
  const labels = mapping ? applyMapping(shown, mapping.rows, mapping.list, m.manifest.output.labels).labels : shown;
  return resampleLabelsToGeometry({ labels, dims: display.dims, affineRas: lpsAffineToRas(geometryToAffine(display)) }, fileGeometry(vol)) as Uint8Array;
}

/** A mask in the file's voxel order, as a NIfTI file with the image's grid. */
function maskFile(name: string, mask: Uint8Array, vol: ScalarVolume): File {
  const a = vol.affineRas;
  const row = (r: number) => [a[r]![0]!, a[r]![1]!, a[r]![2]!, a[r]![3]!] as [number, number, number, number];
  const bytes = writeNifti1Uint8({ mask, dims: vol.dims, spacing: affineSpacing(a), origin: [a[0]![3]!, a[1]![3]!, a[2]![3]!], srowX: row(0), srowY: row(1), srowZ: row(2) });
  return new File([bytes], name);
}

/** The batch run of `m` (paired with a cheap model B) on the file, scored against `reference`. */
async function batchRun(file: string, m: TestModel, b: TestModel, reference: File, labelList: LabelList | null = null) {
  const byHash = new Map([m, b].map((x) => [x.hash, x]));
  const loadModel = async (hash: string): Promise<ModelLoad<ModelRecord>> => {
    const x = byHash.get(hash)!;
    return { kind: 'loaded', model: { hash, bytes: x.bytes, manifest: x.manifest, source: { name: 'model.onnx', size: x.bytes.length } } as unknown as ModelRecord };
  };
  const image = new File([readFileSync(file)], 'image.nii.gz');
  const out = await runModelPair({
    profileId: PROFILE,
    backend: null,
    images: [image],
    masks: [reference],
    cases: [{ caseId: 'case', imageName: image.name, referenceName: reference.name }],
    modelA: { hash: m.hash },
    modelB: { hash: b.hash },
    surface: false,
    loadModel,
    labelList,
  } as Parameters<typeof runModelPair>[0]);
  return out;
}

/** Voxels where the batch result and the reference differ, read from the record (0 exactly when no label has a false positive or negative). */
function differing(rec: BenchmarkRecord | undefined): number {
  expect(rec, 'the batch run scored the case').toBeDefined();
  return rec!.segmentation!.reduce((s, l) => s + l.fp + l.fn, 0);
}

const counts = (a: ArrayLike<number>) => {
  const c: Record<number, number> = {};
  for (let i = 0; i < a.length; i++) c[a[i]!] = (c[a[i]!] ?? 0) + 1;
  return c;
};

describe.each(Object.entries(IMAGES))('%s', (_study, file) => {
  const bytes = new Uint8Array(readFileSync(file));
  const models = {
    'the stand-in asking for RAS input': (s: Vec3) => rising('RAS', s),
    'the stand-in asking for LPS input': (s: Vec3) => rising('LPS', s),
    'the threshold model asking for RAS input': (s: Vec3) => threshold(s),
  };

  it.each(Object.entries(models))('%s: the batch mask is the single run’s, voxel for voxel, in file space', async (name, make) => {
    const vol = await readNifti(bytes);
    const spacing = affineSpacing(vol.affineRas);
    const m = make(spacing);
    const review = await reviewRun(vol, m, null);
    expect(counts(review)[1] ?? 0).toBeGreaterThan(1000);
    const out = await batchRun(file, m, partner(spacing), maskFile('ref.nii', review, vol));
    expect(out.outcomes[0]).not.toHaveProperty('error');
    const rec = out.records.find((r) => r.model.name === m.manifest.name);
    const d = differing(rec);
    process.stderr.write(`[parity] ${_study} × ${name}: ${d} voxels differ (batch vs single run)\n`);
    expect(d).toBe(0);
    for (const l of rec!.segmentation!) expect(l.dice).toBeCloseTo(1, 6);
  }, 900_000);
});

describe('under a saved label mapping (five model labels, the Brain AVM example list)', () => {
  const file = IMAGES['head and neck CT (stored RAS)'];
  const bands = () => model('examples/label-mapping/vessel_bands.onnx', json('examples/label-mapping/vessel_bands.json'));
  const avmList = () => {
    const schema = EXAMPLE_LABEL_SCHEMAS.find((s) => s.name === 'Brain AVM (CT angiography)')!;
    return lists.addList(lists.emptyLists(), parseLabelSchema(schema), { id: 'll-000000000001', at: '2026-12-13T09:00:00.000Z' }).lists[0]!;
  };

  it('merges two model labels, leaves one list label empty and two model labels out, as Review does; the record says so', async () => {
    const m = bands();
    const list = avmList();
    const labels = m.manifest.output.labels;
    // As in e2e/label-mapping.spec.ts: arteries and veins into Vessels, nidus to AVM nidus, Haemorrhage left empty.
    const value = (n: string) => list.schema.labels.find((l) => l.name === n)!.value;
    let rows = suggestMapping(labels, list).rows as MappingRow[];
    rows = setRowLabels(rows, value('Vessels'), [3, 2]);
    rows = setRowLabels(rows, value('Haemorrhage'), []);
    await saveMapping(PROFILE, m.hash, list.id, { rows: namedRows(rows, labels, list), model: { ...labels } });
    const draft = draftMapping(labels, list, await loadMapping(PROFILE, m.hash, list.id));
    expect(draft.saved && !draft.stale).toBe(true);

    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const review = await reviewRun(vol, m, { rows: draft.rows, list });
    expect(Object.keys(counts(review)).sort()).toEqual(['0', String(value('Vessels')), String(value('AVM nidus'))]);
    const out = await batchRun(file, m, partner(affineSpacing(vol.affineRas)), maskFile('ref.nii', review, vol), list);
    const rec = out.records.find((r) => r.model.name === m.manifest.name);
    const d = differing(rec);
    process.stderr.write(`[parity] head and neck CT (stored RAS) × vessel bands under its saved mapping: ${d} voxels differ (batch vs single run)\n`);
    expect(d).toBe(0);
    // Scored as the list's labels: Vessels (the merged pair) and AVM nidus; nothing under the model's own values.
    expect(rec!.segmentation!.map((l) => l.label)).toEqual([value('Vessels'), value('AVM nidus')]);
    expect(rec!.labelListId).toBe(list.id);
    expect(rec!.labelMapping).toEqual({
      list: 'Brain AVM (CT angiography)',
      rows: [
        { label: 'Vessels', from: ['arteries', 'veins'] },
        { label: 'AVM nidus', from: ['nidus'] },
        { label: 'Haemorrhage', from: [] },
      ],
      leftOut: ['small_vessels', 'bleed'],
    });
  }, 900_000);

  it('a mapping saved before the model’s labels changed is not applied: the run stops and says why in one sentence', async () => {
    const list = avmList();
    const was = bands();
    const labels = was.manifest.output.labels;
    // Saved for the model's labels as they were; the model now names label 2 "venous".
    const m = { ...was, manifest: { ...was.manifest, output: { ...was.manifest.output, labels: { ...labels, 2: 'venous' } } } };
    await saveMapping(PROFILE, m.hash, list.id, { rows: namedRows(suggestMapping(labels, list).rows, labels, list), model: { ...labels } });
    expect(draftMapping(m.manifest.output.labels, list, await loadMapping(PROFILE, m.hash, list.id)).stale).toBe(true);
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const empty = maskFile('ref.nii', new Uint8Array(vol.voxels.length), vol);
    await expect(batchRun(file, m, partner(affineSpacing(vol.affineRas)), empty, list)).rejects.toThrow(
      'Vessel bands (label mapping test) 1.0.0: the label mapping saved for Brain AVM (CT angiography) is out of date, so it was not used. Check it in Review › Run, then try again.'
    );
  }, 900_000);
});
