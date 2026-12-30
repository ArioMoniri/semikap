/**
 * "Label a folder" gives the same labels as Review › Run, voxel for voxel
 * (#133, and the orientation gap of #167 for this path).
 *
 * Review › Run on a dropped NIfTI file (src/components/InferencePanel.tsx):
 * the file read by the viewer's reader, `modelInput` for the manifest's
 * orientation, the inference worker, then the labels mapped onto the
 * viewer's display grid (`resampleLabelsToGeometry`) and, under a saved
 * label mapping, `applyMapping`. The display grid is the geometry of the
 * DICOM series the file is converted to (nifti-to-dicom), stacked as the
 * viewer stacks it; both stacking orders are checked, so the result does not
 * hang on how the viewer sorts slices.
 *
 * The folder run writes the mask on the file's own grid. Mapped onto the
 * same display grid it must be Review's labels exactly. Both are run here
 * through the app's own worker code and the real ONNX runtime, on both real
 * CTs: the chest CT stored LPS and the head and neck CT stored RAS, with a
 * model that asks for RAS input (the LPS file is reoriented), the bundled
 * example model ("native", resampled to 3.5 × 3.5 × 4.5 mm), and a
 * five-label model under the example list "Brain AVM (CT angiography)"
 * with its saved mapping.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { InferenceApi } from '../src/workers/inference.worker';
import type { VolumeGeometry, ImagePlane, Vec3 } from '../src/lib/ohif/geometry';
import type { ScalarVolume } from '../src/lib/ohif/volume-readers';
import type { PrelabelMapping, PrelabelModel } from '../src/lib/prelabel/label-case';

const exposed: { api: InferenceApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
}));
/** Marks the stand-in "rising along x" model (no ONNX file): see `directional` below. */
const RISING = 'rising-along-x';
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    if (new TextDecoder().decode(bytes) === RISING) {
      // Label 1 where the input rises by more than 0.01 from the previous voxel along the network's x
      // axis: a model whose answer depends on the voxel order it is given.
      const session = {
        inputNames: ['x'],
        outputNames: ['y'],
        async run(feeds: Record<string, { data: Float32Array; dims: readonly number[] }>) {
          const { data, dims } = feeds.x!;
          const X = dims[4]!;
          const out = new Float32Array(2 * data.length);
          for (let i = 0; i < data.length; i++) out[data.length + i] = i % X === 0 ? -1 : data[i]! - data[i - 1]! - 0.01;
          return { y: { data: out, dims: [1, 2, dims[2]!, dims[3]!, X] } };
        },
      };
      return { session, provider: 'wasm', attempted: ['wasm'] };
    }
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    return { session: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), provider: 'wasm', attempted: ['wasm'] };
  },
}));
vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: { clearViewer: () => undefined, isOpening: () => false } }));
vi.mock('../src/lib/foundation/runtime', () => ({ startedFoundationRuntime: () => ({ unload: async () => undefined }) }));

const { parseManifest } = await import('../src/lib/inference/manifest');
const { modelInput, affineSpacing } = await import('../src/lib/inference/orientation');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { volumeToDicomSeries } = await import('../src/lib/ohif/nifti-to-dicom');
const { geometryFromImagePlanes } = await import('../src/lib/ohif/geometry');
const { resampleLabelsToGeometry } = await import('../src/lib/ohif/bridge-core');
const { applyMapping, draftMapping, loadMapping, namedRows, saveMapping, suggestMapping } = await import('../src/lib/labels/mapping');
const { memoryKV } = await import('../src/lib/state/profile-data');
const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { parseLabelSchema } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { labelCase } = await import('../src/lib/prelabel/label-case');
const { displayReorders } = await import('../src/lib/ohif/nifti-to-dicom');
const { segmentSpecsFromManifest } = await import('../src/lib/ohif/bridge-core');
const { gridOnSource, labelStats, measuredGrid } = await import('../src/lib/export/stats');
const { maskForExport } = await import('../src/lib/export/mask-grid');
const { buildLabelsSidecar, labelDetails, labelsSidecarJson } = await import('../src/lib/export/labels-sidecar');
const { sliceSpacingWarning } = await import('../src/lib/ohif/geometry');

const IMAGES = { 'chest CT (LPS)': 'examples/real/chest_ct.nii.gz', 'head and neck CT (RAS)': 'examples/CT_AVM.nii.gz' } as const;

function model(onnxFile: string, manifest: Record<string, unknown>): PrelabelModel {
  const bytes = new Uint8Array(readFileSync(onnxFile));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { hash: sha256, bytes: bytes as PrelabelModel['bytes'], manifest: parseManifest({ ...manifest, sha256 }) };
}
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;

/** The viewer's grid for a converted file: its slices' planes, stacked in instance order or the other way. */
function displayGeometry(vol: ScalarVolume, reversed: boolean): VolumeGeometry {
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
  return geometryFromImagePlanes(reversed ? planes.reverse() : planes);
}

/** Review › Run: worker, then the display grid, then the mapping (InferencePanel.handleRun). */
async function reviewRun(vol: ScalarVolume, m: PrelabelModel, display: VolumeGeometry, mapping: PrelabelMapping | null): Promise<Uint8Array> {
  const input = modelInput({ voxels: vol.voxels, dims: vol.dims, affineRas: vol.affineRas }, m.manifest.orientation ?? 'native');
  const res = await exposed.api!.run(
    { voxels: input.voxels, dims: input.dims, spacing: input.spacing, origin: input.origin, modelBytes: m.bytes, manifest: m.manifest },
    () => {}
  );
  const labels = resampleLabelsToGeometry({ labels: res.mask, dims: res.dims, affineRas: input.affineRas }, display);
  return mapping ? applyMapping(labels, mapping.rows, mapping.list, m.manifest.output.labels).labels : (labels as Uint8Array);
}

/** The folder run: the mask file it writes, read back, put on the same display grid. */
async function folderRun(bytes: Uint8Array, m: PrelabelModel, display: VolumeGeometry, mapping: PrelabelMapping | null): Promise<Uint8Array> {
  const out = await labelCase(bytes, m, mapping, (inputs) => exposed.api!.run(inputs, () => {}), 'test');
  const mask = await readNifti(out.maskFile);
  return resampleLabelsToGeometry({ labels: mask.voxels, dims: mask.dims, affineRas: mask.affineRas }, display) as Uint8Array;
}

const counts = (a: Uint8Array) => {
  const c: Record<number, number> = {};
  for (const v of a) c[v] = (c[v] ?? 0) + 1;
  return c;
};

beforeAll(async () => {
  await import('../src/workers/inference.worker');
});

const chestVol = await readNifti(new Uint8Array(readFileSync(IMAGES['chest CT (LPS)'])));
const models = {
  'threshold, RAS input at the chest CT’s voxel size': () =>
    model('examples/threshold_seg.onnx', { ...json('examples/threshold_seg.json'), orientation: 'RAS', spacing: affineSpacing(chestVol.affineRas), normalization: { type: 'window', level: 150, width: 100 } }),
  'the bundled example model (native, 3.5 × 3.5 × 4.5 mm)': () => model('examples/threshold_seg.onnx', json('examples/offline/threshold_demo.json')),
};

describe.each(Object.entries(IMAGES))('%s', (_, file) => {
  const bytes = new Uint8Array(readFileSync(file));

  it.each(Object.entries(models))('%s: the folder mask is Review’s, voxel for voxel, in both stacking orders', async (_name, make) => {
    const m = make();
    const vol = await readNifti(bytes);
    // Since #171 Review shows a file in display order: the RAS file is turned round for the viewer, the LPS one is not.
    expect(displayReorders(vol.affineRas)).toBe(file === IMAGES['head and neck CT (RAS)']);
    for (const reversed of [false, true]) {
      const display = displayGeometry(vol, reversed);
      expect(display.dims[0] * display.dims[1] * display.dims[2]).toBe(vol.dims[0] * vol.dims[1] * vol.dims[2]);
      const review = await reviewRun(vol, m, display, null);
      const folder = await folderRun(bytes, m, display, null);
      expect(counts(review)[1] ?? 0).toBeGreaterThan(1000);
      expect(counts(folder)).toEqual(counts(review));
      expect(Buffer.from(folder).equals(Buffer.from(review))).toBe(true);
    }
  }, 600_000);
});

describe('a model whose answer depends on the voxel order (catches the batch gap of #167)', () => {
  const rising = (): PrelabelModel => ({
    // The Library's key: the file's SHA-256.
    hash: createHash('sha256').update(new TextEncoder().encode(RISING)).digest('hex'),
    bytes: new TextEncoder().encode(RISING) as PrelabelModel['bytes'],
    manifest: parseManifest({
      ...json('examples/threshold_seg.json'),
      name: 'Rising along x (stand-in)',
      orientation: 'RAS',
      spacing: affineSpacing(chestVol.affineRas),
      normalization: { type: 'window', level: 150, width: 100 },
    }),
  });

  it('on the LPS chest CT the folder mask is Review’s; fed in file order without reorienting (as the batch path does) it would not be', async () => {
    const bytes = new Uint8Array(readFileSync(IMAGES['chest CT (LPS)']));
    const m = rising();
    const vol = await readNifti(bytes);
    const display = displayGeometry(vol, false);
    const review = await reviewRun(vol, m, display, null);
    const folder = await folderRun(bytes, m, display, null);
    expect(counts(review)[1] ?? 0).toBeGreaterThan(1000);
    expect(Buffer.from(folder).equals(Buffer.from(review))).toBe(true);
    // The same model given the file's own voxel order: another mask (x runs right to left in this file).
    const fileOrder = await reviewRun(vol, { ...m, manifest: { ...m.manifest, orientation: 'native' } }, display, null);
    let differ = 0;
    for (let i = 0; i < review.length; i++) if (review[i] !== fileOrder[i]) differ++;
    expect(differ).toBeGreaterThan(1000);
  }, 600_000);
});

describe('under a saved label mapping (five model labels, the Brain AVM example list)', () => {
  it('the folder mask is Review’s mapped labels, voxel for voxel, on the head and neck CT', async () => {
    const bytes = new Uint8Array(readFileSync(IMAGES['head and neck CT (RAS)']));
    const m = model('examples/label-mapping/vessel_bands.onnx', json('examples/label-mapping/vessel_bands.json'));
    const schema = EXAMPLE_LABEL_SCHEMAS.find((s) => s.name === 'Brain AVM (CT angiography)')!;
    const list = lists.addList(lists.emptyLists(), parseLabelSchema(schema), { id: 'll-000000000001', at: '2026-12-13T09:00:00.000Z' }).lists[0]!;
    // The mapping as Review keeps it once confirmed, read back by name as both runs read it.
    const labels = m.manifest.output.labels;
    const store = memoryKV();
    await saveMapping('p1', m.hash, list.id, { rows: namedRows(suggestMapping(labels, list).rows, labels, list), model: { ...labels } }, store);
    const draft = draftMapping(labels, list, await loadMapping('p1', m.hash, list.id, store));
    expect(draft.saved && !draft.stale).toBe(true);
    const mapping = { rows: draft.rows, list };
    const vol = await readNifti(bytes);
    const display = displayGeometry(vol, false);
    const review = await reviewRun(vol, m, display, mapping);
    const folder = await folderRun(bytes, m, display, mapping);
    expect(Object.keys(counts(review)).length).toBeGreaterThan(2);
    expect(counts(folder)).toEqual(counts(review));
    expect(Buffer.from(folder).equals(Buffer.from(review))).toBe(true);
  }, 600_000);
});

/**
 * The viewer's own order (OHIF, public/ohif `sortImagesByPatientPosition`):
 * slices sorted by their position along row × column, the furthest first.
 * Written here from the DICOM the file is converted to, apart from the app's
 * code for the folder run.
 */
function viewerOrder(vol: ScalarVolume): { geometry: VolumeGeometry; warning: string | null } {
  let n = 0;
  const series = volumeToDicomSeries(vol, { name: 'x', modality: 'CT', uid: () => `2.25.${++n}` });
  const planes: ImagePlane[] = series.instances.map(({ metadata: md }) => {
    const iop = md.ImageOrientationPatient as number[];
    const ps = md.PixelSpacing as [number, number];
    return {
      imagePositionPatient: md.ImagePositionPatient as Vec3,
      rowCosines: iop.slice(0, 3) as Vec3,
      columnCosines: iop.slice(3, 6) as Vec3,
      rowPixelSpacing: ps[0],
      columnPixelSpacing: ps[1],
      rows: md.Rows as number,
      columns: md.Columns as number,
    };
  });
  const [r, c] = [planes[0]!.rowCosines, planes[0]!.columnCosines];
  const normal = [r[1] * c[2] - r[2] * c[1], r[2] * c[0] - r[0] * c[2], r[0] * c[1] - r[1] * c[0]];
  const ref = planes[0]!.imagePositionPatient;
  const d = (p: ImagePlane) => normal.reduce((s, v, i) => s + v * (p.imagePositionPatient[i]! - ref[i]!), 0);
  const sorted = [...planes].sort((a, b) => d(b) - d(a));
  return { geometry: geometryFromImagePlanes(sorted), warning: sliceSpacingWarning(sorted.map((p) => p.imagePositionPatient)) };
}

describe('the labels file is the one Review › Export writes for the same mask (M4)', () => {
  it.each(Object.entries(IMAGES))('%s: field by field', async (_name, file) => {
    const bytes = new Uint8Array(readFileSync(file));
    const m = models['the bundled example model (native, 3.5 × 3.5 × 4.5 mm)']();
    const vol = await readNifti(bytes);
    const { geometry, warning } = viewerOrder(vol);
    // Review: the run's labels on the viewer's grid, then Export's table and labels file (ExportPanel).
    const input = modelInput({ voxels: vol.voxels, dims: vol.dims, affineRas: vol.affineRas }, m.manifest.orientation ?? 'native');
    const res = await exposed.api!.run(
      { voxels: input.voxels, dims: input.dims, spacing: input.spacing, origin: input.origin, modelBytes: m.bytes, manifest: m.manifest },
      () => {}
    );
    const labels = resampleLabelsToGeometry({ labels: res.mask, dims: res.dims, affineRas: input.affineRas }, geometry) as Uint8Array;
    const segments = segmentSpecsFromManifest(m.manifest, res.labelCounts);
    const grid = gridOnSource(measuredGrid(geometry, warning), vol);
    const rows = labelStats(labels, grid, segments);
    const out = maskForExport({ ...geometry, labels }, vol);
    const onMask = labelStats(out.labels, { dims: out.dims, spacing: null }, segments);
    const algorithm = { name: m.manifest.name, version: m.manifest.version };
    const review = buildLabelsSidecar({
      appVersion: 'test',
      grid,
      stats: rows,
      mask: { dims: out.dims, stats: onMask },
      origins: new Map(rows.map((row) => [row.index, { type: 'AUTOMATIC' as const, algorithm }])),
      details: labelDetails(segments, { schema: null, lists: [], refs: new Map(), ...(m.manifest.output.colors ? { colors: m.manifest.output.colors } : {}) }),
    });

    const folder = await labelCase(bytes, m, null, (inputs) => exposed.api!.run(inputs, () => {}), 'test');
    const theirs = JSON.parse(labelsSidecarJson(review)) as typeof review;
    const ours = JSON.parse(folder.labelsFile) as typeof review;
    expect(ours.grid).toEqual(theirs.grid);
    expect(ours.mask).toEqual(theirs.mask);
    expect(ours.labels.length).toBeGreaterThan(0);
    for (const [i, label] of theirs.labels.entries()) expect(ours.labels[i], label.name).toEqual(label);
    expect(ours).toEqual(theirs);
    // Both files run feet to head; the viewer lists them head first (e2e/label-volumes.spec.ts).
    expect(ours.grid.sliceDirection).toEqual([0, 0, -1]);
    const l = ours.labels[0]!;
    expect(l.firstSlice! + l.mask.lastSlice!).toBe(vol.dims[2] + 1);
  }, 600_000);
});
