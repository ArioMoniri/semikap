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
const { modelInput, affineSpacing, lpsAffineToRas, reorientVolume } = await import('../src/lib/inference/orientation');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { volumeToDicomSeries } = await import('../src/lib/ohif/nifti-to-dicom');
const { geometryFromImagePlanes, geometryToAffine, affineRasToLps } = await import('../src/lib/ohif/geometry');
const { resampleLabelsToGeometry } = await import('../src/lib/ohif/bridge-core');
const { applyMapping, draftMapping, loadMapping, namedRows, saveMapping, setRowLabels, suggestMapping } = await import('../src/lib/labels/mapping');
const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { parseLabelSchema } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { writeNifti1Uint8 } = await import('../src/lib/export/nifti');
const { runModelPair, scoringPrediction } = await import('../src/lib/benchmark/batch-pair');
const { alignToLabelSchema } = await import('../src/lib/benchmark/label-names');
const { scoreSegmentation } = await import('../src/lib/metrics/score');
const { noValueCasesNote, noValueWarning } = await import('../src/lib/inference/non-finite');
const { outsideBody } = await import('../e2e/fixtures/nan-background');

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
  // The Library keys a model by its file's SHA-256, and the worker keeps sessions by that key
  // (#162). Two manifests of one network are two Library entries here, so each gets its own
  // file: the network as read, with the manifest's digest in a field ONNX does not use (field
  // 99, which ONNX Runtime skips), so the network and its output are unchanged.
  const net = new Uint8Array(readFileSync(onnxFile));
  const tag = new TextEncoder().encode(createHash('sha256').update(JSON.stringify(manifest)).digest('hex'));
  const bytes = new Uint8Array([...net, 0x9a, 0x06, tag.length, ...tag]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { hash: sha256, bytes, manifest: parseManifest({ ...manifest, sha256 }) };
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
const partner = (spacing: Vec3) => rising('native', spacing);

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
function maskFile(name: string, mask: Uint8Array, vol: Pick<ScalarVolume, 'dims' | 'affineRas'>): File {
  const a = vol.affineRas;
  const row = (r: number) => [a[r]![0]!, a[r]![1]!, a[r]![2]!, a[r]![3]!] as [number, number, number, number];
  const bytes = writeNifti1Uint8({ mask, dims: vol.dims, spacing: affineSpacing(a), origin: [a[0]![3]!, a[1]![3]!, a[2]![3]!], srowX: row(0), srowY: row(1), srowZ: row(2) });
  return new File([bytes], name);
}

/** The batch run of `m` (paired with a cheap model B) on the file, scored against `reference`. */
async function batchRun(file: string | File, m: TestModel, b: TestModel, reference: File, labelList: LabelList | null = null) {
  const byHash = new Map([m, b].map((x) => [x.hash, x]));
  const loadModel = async (hash: string): Promise<ModelLoad<ModelRecord>> => {
    const x = byHash.get(hash)!;
    return { kind: 'loaded', model: { hash, bytes: x.bytes, manifest: x.manifest, source: { name: 'model.onnx', size: x.bytes.length } } as unknown as ModelRecord };
  };
  const image = typeof file === 'string' ? new File([readFileSync(file)], 'image.nii.gz') : file;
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

/** A mask re-stored in another voxel order (`code`), with the affine that keeps it where it was. */
function maskStored(name: string, mask: Uint8Array, vol: ScalarVolume, code: string): File {
  const back = reorientVolume({ voxels: mask, dims: vol.dims, affineRas: vol.affineRas }, code, (n) => new Uint8Array(n));
  return maskFile(name, back.voxels as Uint8Array, back);
}

/** An image as a float32 NIfTI-1 file with its affine as the sform (to re-store a real CT in another voxel order). */
function imageFile(name: string, vol: { voxels: ArrayLike<number>; dims: Vec3; affineRas: number[][] }): File {
  const n = vol.dims[0] * vol.dims[1] * vol.dims[2];
  const buf = new ArrayBuffer(352 + 4 * n);
  const v = new DataView(buf);
  v.setInt32(0, 348, true);
  [3, ...vol.dims, 1, 1, 1, 1].forEach((d, i) => v.setInt16(40 + 2 * i, d, true));
  v.setInt16(70, 16, true);
  v.setInt16(72, 32, true);
  const sp = affineSpacing(vol.affineRas);
  [1, ...sp, 1, 1, 1, 1].forEach((d, i) => v.setFloat32(76 + 4 * i, d, true));
  v.setFloat32(108, 352, true);
  v.setFloat32(112, 1, true);
  v.setInt16(254, 1, true);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) v.setFloat32(280 + 16 * r + 4 * c, vol.affineRas[r]![c]!, true);
  [0x6e, 0x2b, 0x31, 0].forEach((b, i) => v.setUint8(344 + i, b));
  for (let i = 0; i < n; i++) v.setFloat32(352 + 4 * i, vol.voxels[i]!, true);
  return new File([buf], name);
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
        // `value` (the label's value in the scored mask) is kept since the second review of #196.
        { label: 'Vessels', from: ['arteries', 'veins'], value: value('Vessels') },
        { label: 'AVM nidus', from: ['nidus'], value: value('AVM nidus') },
        { label: 'Haemorrhage', from: [], value: value('Haemorrhage') },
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

describe('a reference mask stored in another voxel order is read through its affine', () => {
  it.each([
    ['chest CT (stored LPS)', 'RAS', 'PIR'],
    ['head and neck CT (stored RAS)', 'LPS', 'LAS'],
  ] as const)('%s, a model asking for %s, the reference re-stored %s: the same score as the original', async (study, orientation, code) => {
    const file = IMAGES[study];
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const spacing = affineSpacing(vol.affineRas);
    const m = rising(orientation, spacing);
    const review = await reviewRun(vol, m, null);
    const out = await batchRun(file, m, partner(spacing), maskStored('ref.nii', review, vol, code));
    expect(out.outcomes[0]).not.toHaveProperty('error');
    const d = differing(out.records.find((r) => r.model.name === m.manifest.name));
    process.stderr.write(`[parity] ${study} × stand-in ${orientation}, reference stored ${code}: ${d} voxels differ\n`);
    expect(d).toBe(0);
  }, 900_000);

  it('a reference on another grid is not scored: the case says why in one sentence', async () => {
    const file = IMAGES['chest CT (stored LPS)'];
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const spacing = affineSpacing(vol.affineRas);
    const m = rising('RAS', spacing);
    // The same voxels, written with twice the voxel size: the mask no longer lies on the image.
    const wide = { dims: vol.dims, affineRas: vol.affineRas.map((row, r) => (r < 3 ? [row[0]! * 2, row[1]! * 2, row[2]! * 2, row[3]!] : row)) };
    const out = await batchRun(file, m, partner(spacing), maskFile('ref.nii', new Uint8Array(vol.voxels.length), wide));
    expect(out.outcomes[0]!.error).toBe('The reference mask does not lie on the image’s grid (another size, spacing or position), so this case was not scored. Save it on the image’s grid and run again.');
    expect(out.records).toEqual([]);
  }, 900_000);
});

describe('voxel orders that swap axes, with resampling to an uneven voxel size', () => {
  it('chest CT, a model asking for ILA input at 2.5 × 1 × 1.5 mm: the batch mask is the single run’s', async () => {
    const file = IMAGES['chest CT (stored LPS)'];
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const m = rising('ILA', [2.5, 1, 1.5]);
    const review = await reviewRun(vol, m, null);
    expect(counts(review)[1] ?? 0).toBeGreaterThan(1000);
    const out = await batchRun(file, m, partner(affineSpacing(vol.affineRas)), maskFile('ref.nii', review, vol));
    const d = differing(out.records.find((r) => r.model.name === m.manifest.name));
    process.stderr.write(`[parity] chest CT (stored LPS) × stand-in ILA at 2.5 × 1 × 1.5 mm: ${d} voxels differ\n`);
    expect(d).toBe(0);
  }, 900_000);

  it('chest CT re-stored PIR, a model asking for RAS input at 1 × 1.5 × 2.25 mm: the batch mask is the single run’s', async () => {
    const src = await readNifti(new Uint8Array(readFileSync(IMAGES['chest CT (stored LPS)'])));
    const pir = reorientVolume({ voxels: src.voxels, dims: src.dims, affineRas: src.affineRas }, 'PIR');
    const file = imageFile('image.nii', pir);
    const vol = await readNifti(new Uint8Array(await file.arrayBuffer()));
    expect(vol.dims).toEqual([196, 41, 256]);
    const m = rising('RAS', [1, 1.5, 2.25]);
    const review = await reviewRun(vol, m, null);
    expect(counts(review)[1] ?? 0).toBeGreaterThan(1000);
    const out = await batchRun(file, m, partner(affineSpacing(vol.affineRas)), maskFile('ref.nii', review, vol));
    const d = differing(out.records.find((r) => r.model.name === m.manifest.name));
    process.stderr.write(`[parity] chest CT re-stored PIR × stand-in RAS at 1 × 1.5 × 2.25 mm: ${d} voxels differ\n`);
    expect(d).toBe(0);
  }, 900_000);
});

describe('two models of several labels under the Brain AVM list', () => {
  const file = IMAGES['head and neck CT (stored RAS)'];
  const bands = (name: string) => model('examples/label-mapping/vessel_bands.onnx', { ...json('examples/label-mapping/vessel_bands.json'), name });
  const avmList = () => {
    const schema = EXAMPLE_LABEL_SCHEMAS.find((s) => s.name === 'Brain AVM (CT angiography)')!;
    return lists.addList(lists.emptyLists(), parseLabelSchema(schema), { id: 'll-000000000001', at: '2026-12-13T09:00:00.000Z' }).lists[0]!;
  };
  /** Arteries and veins into Vessels, nidus to AVM nidus, Haemorrhage left empty; returns the mapping as both runs read it. */
  async function saveStandard(m: TestModel, list: LabelList): Promise<Mapping> {
    const labels = m.manifest.output.labels;
    const value = (n: string) => list.schema.labels.find((l) => l.name === n)!.value;
    let rows = suggestMapping(labels, list).rows as MappingRow[];
    rows = setRowLabels(rows, value('Vessels'), [3, 2]);
    rows = setRowLabels(rows, value('Haemorrhage'), []);
    await saveMapping(PROFILE, m.hash, list.id, { rows: namedRows(rows, labels, list), model: { ...labels } });
    return { rows: draftMapping(labels, list, await loadMapping(PROFILE, m.hash, list.id)).rows, list };
  }
  /** Reference in the list's values from the file's stored numbers: Vessels (1) 100 to 199, AVM nidus (2) 220 and above. */
  const slope = 2.208627462387085;
  const reference = (vol: ScalarVolume) => Uint8Array.from(vol.voxels, (v) => {
    const s = Math.round(v / slope);
    return s >= 220 ? 2 : s >= 100 && s < 200 ? 1 : 0;
  });
  const dice = (p: ArrayLike<number>, r: ArrayLike<number>, label: number) => {
    let tp = 0;
    let np = 0;
    let nr = 0;
    for (let i = 0; i < p.length; i++) {
      if (p[i] === label) np++;
      if (r[i] === label) nr++;
      if (p[i] === label && r[i] === label) tp++;
    }
    return (2 * tp) / (np + nr);
  };

  it('a mapped model is scored on its list’s labels only, whatever labels model B brings', async () => {
    const list = avmList();
    const a = bands('Vessel bands, mapped');
    const b = bands('Vessel bands, not mapped');
    const mapping = await saveStandard(a, list);
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const ref = reference(vol);
    const pred = await reviewRun(vol, a, mapping);
    const expected = [dice(pred, ref, 1), dice(pred, ref, 2)];
    const out = await batchRun(file, a, b, maskFile('ref.nii', ref, vol), list);
    const rec = out.records.find((r) => r.model.name === a.manifest.name)!;
    const mean = rec.segmentation!.reduce((s, l) => s + l.dice, 0) / rec.segmentation!.length;
    process.stderr.write(`[mapping] mapped model paired with an unmapped one: labels ${rec.segmentation!.map((l) => l.label).join(',')}, mean Dice ${mean.toFixed(3)} (expected ${((expected[0]! + expected[1]!) / 2).toFixed(3)})\n`);
    expect(rec.segmentation!.map((l) => l.label)).toEqual([1, 2]);
    rec.segmentation!.forEach((l, i) => expect(l.dice).toBeCloseTo(expected[i]!, 6));
    expect(mean).toBeCloseTo((expected[0]! + expected[1]!) / 2, 6);
  }, 900_000);

  it('with no mapping saved, the batch scores as Score cases does (labels matched to the list by name) and says the same line', async () => {
    const list = avmList();
    const m = bands('Vessel bands, nothing saved');
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const ref = reference(vol);
    const review = await reviewRun(vol, m, null);
    // Score cases: the reference brought onto the list when it is loaded (adoptReference), then the
    // model's result and the reference together (BenchmarkWorkspace onScore).
    const prep = await scoringPrediction(PROFILE, m, list, review);
    const [loaded] = alignToLabelSchema([{ mask: ref }], list.schema);
    const [p, r] = alignToLabelSchema([{ mask: prep.mask, names: prep.names }, { mask: loaded!.mask, names: loaded!.names }], list.schema);
    const labels = [...new Set([...p!.mask, ...r!.mask])].filter((v) => v !== 0).sort((x, y) => x - y);
    const grid = { dims: vol.dims, spacing: affineSpacing(vol.affineRas) };
    const scoreCases = scoreSegmentation({ refMask: r!.mask, refGrid: grid, predMask: p!.mask, predGrid: grid, labels, options: { surface: false } });
    const out = await batchRun(file, m, partner(affineSpacing(vol.affineRas)), maskFile('ref.nii', ref, vol), list);
    const rec = out.records.find((x) => x.model.name === m.manifest.name)!;
    process.stderr.write(`[mapping] no mapping saved: batch labels ${rec.segmentation!.map((l) => `${l.label}:${l.dice.toFixed(3)}`).join(' ')}; Score cases ${scoreCases.perLabel.map((l) => `${l.label}:${l.dice.toFixed(3)}`).join(' ')}\n`);
    expect(rec.segmentation!.map((l) => [l.label, l.tp, l.fp, l.fn])).toEqual(scoreCases.perLabel.map((l) => [l.label, l.tp, l.fp, l.fn]));
    const line = 'Vessel bands, nothing saved 1.0.0 has no saved label mapping for Brain AVM (CT angiography), so its labels are matched to the list by name. Match them in Review › Run.';
    expect(prep.note).toBe(line);
    expect(out.notes).toEqual([line]);
  }, 900_000);

  it('model B’s saved mapping is applied, and a stale one for model B stops the run', async () => {
    const list = avmList();
    const vol = await readNifti(new Uint8Array(readFileSync(file)));
    const a = partner(affineSpacing(vol.affineRas));
    const b = bands('Vessel bands, model B');
    const mapping = await saveStandard(b, list);
    const review = await reviewRun(vol, b, mapping);
    const out = await batchRun(file, a, b, maskFile('ref.nii', review, vol), list);
    const rec = out.records.find((r) => r.model.name === b.manifest.name)!;
    expect(rec.labelMapping?.list).toBe('Brain AVM (CT angiography)');
    const d = differing(rec);
    process.stderr.write(`[parity] head and neck CT × vessel bands as model B under its saved mapping: ${d} voxels differ\n`);
    expect(d).toBe(0);

    // The model's label 2 renamed since: the mapping saved for B is out of date.
    const labels = b.manifest.output.labels;
    const stale = { ...b, manifest: { ...b.manifest, output: { ...b.manifest.output, labels: { ...labels, 2: 'venous' } } } };
    await expect(batchRun(file, a, stale, maskFile('ref.nii', review, vol), list)).rejects.toThrow(
      'Vessel bands, model B 1.0.0: the label mapping saved for Brain AVM (CT angiography) is out of date, so it was not used. Check it in Review › Run, then try again.'
    );
  }, 900_000);
});

describe('the real chest CT with no value (NaN) outside the body (#218)', () => {
  it('runs in the batch as in Review, with the warning on the case and the count on the record', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    const outside = outsideBody(vol.voxels, vol.dims);
    const n = outside.reduce((s, v) => s + v, 0);
    // A new array per run: the worker fills its own copy in place (in this thread there is no copy).
    const withNaN = () => ({ ...vol, voxels: Float32Array.from(vol.voxels as ArrayLike<number>, (x, i) => (outside[i] ? NaN : x)) });
    const lowest = withNaN().voxels.reduce((a, x) => (x < a ? x : a), Infinity);
    const withLowest = () => ({ ...vol, voxels: Float32Array.from(vol.voxels as ArrayLike<number>, (x, i) => (outside[i] ? lowest : x)) });
    const m = threshold(affineSpacing(vol.affineRas));
    // Review's labels on the image with NaN replaced by its lowest value are the reference.
    const ref = maskFile('ref.nii', await reviewRun(withLowest(), m, null), vol);
    expect(await reviewRun(withNaN(), m, null)).toEqual(await reviewRun(withLowest(), m, null));
    const out = await batchRun(imageFile('nan.nii', withNaN()), m, partner(affineSpacing(vol.affineRas)), ref);
    const o = out.outcomes[0]!;
    expect(o.error).toBeUndefined();
    expect(o.warning).toBe(noValueWarning(n));
    const rec = out.records.find((r) => r.model.name === m.manifest.name);
    expect(differing(rec)).toBe(0);
    expect(rec!.noValueVoxels).toBe(n);
    // Evaluate's summary of a comparison made from these records: the case counts once, not once per model.
    expect(noValueCasesNote(out.records)).toBe(`In 1 case the image had voxels with no value (NaN): ${n.toLocaleString('en-US')} voxels in all, filled with the image's lowest value, as background.`);
  }, 300_000);
});
