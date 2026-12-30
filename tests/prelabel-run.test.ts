/**
 * "Label a folder" (#133) on real images, through the app's own inference
 * worker code and the real ONNX runtime (WASM, in Node).
 *
 * The folder:
 *   - examples/real/chest_ct.nii.gz: a real chest CT from the public archive
 *     IDC (CC BY 4.0), 256 × 196 × 41, stored LPS (x and y run backwards);
 *   - examples/CT_AVM.nii.gz: a real head and neck CT angiogram, 256 × 242 ×
 *     154, stored RAS, uint8 with a scale factor;
 *   - chest_upper20.nii.gz: the chest CT's upper 20 slices (21 to 40), cut
 *     here and written with the affine that keeps them where they were;
 *   - broken.nii.gz: the chest CT's first 4,000 bytes, a file that cannot be read.
 *
 * The model is the test kit's threshold graph (examples/threshold_seg.onnx:
 * label 1 where the input is over 0.5) with a manifest that asks for RAS
 * input, the chest CT's own voxel size and a 150 / 100 HU window, so the
 * LPS file is reoriented on the way in and its mask must come back on its
 * own grid; the head and neck CT is resampled to the chest's voxel size and
 * back. Every expected label is worked out here, independently of the app
 * (e2e/fixtures/prelabel.ts): the masks must equal it voxel for voxel.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';
import type { PrelabelRecord } from '../src/lib/prelabel/report';
import type { PrelabelModel } from '../src/lib/prelabel/label-case';
import { countOnes, cutSlices, readNodeNifti, thresholdLabels, thresholdMargins, voxelMm3, type NodeNifti, type ThresholdModel } from '../e2e/fixtures/prelabel';
import { outsideBody } from '../e2e/fixtures/nan-background';

const exposed: { api: InferenceApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
}));
// The worker's session: the real ONNX runtime, with its binary handed over (Node cannot fetch it).
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async (bytes: Uint8Array) => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    return { session: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }), provider: 'wasm', attempted: ['wasm'] };
  },
}));
vi.mock('../src/lib/ohif/instance', () => ({ ohifBridge: { clearViewer: () => undefined, isOpening: () => false } }));
vi.mock('../src/lib/foundation/runtime', () => ({ startedFoundationRuntime: () => ({ unload: async () => undefined }) }));

const { parseManifest } = await import('../src/lib/inference/manifest');
const { prelabelCases, PRELABEL_FILE } = await import('../src/lib/prelabel/cases');
const { runPrelabel } = await import('../src/lib/prelabel/run');
const { folderSink, outputFolderState, ZipSink } = await import('../src/lib/prelabel/sinks');
const { planOutput, earlierFilesOf } = await import('../src/lib/prelabel/cases');
const { namedRows, suggestMapping } = await import('../src/lib/labels/mapping');
const { EXAMPLE_LABEL_SCHEMAS } = await import('../src/lib/labels/examples');
const { parseLabelSchema } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { labelCase } = await import('../src/lib/prelabel/label-case');
const { readNifti } = await import('../src/lib/ohif/volume-readers');
const { parseLabelsSidecar } = await import('../src/lib/export/labels-sidecar');
const { readZip } = await import('../src/lib/export/zip');

const CHEST = 'examples/real/chest_ct.nii.gz';
const HEAD = 'examples/CT_AVM.nii.gz';
const ONNX = 'examples/threshold_seg.onnx';

const chestBytes = readFileSync(CHEST);
const files: Record<string, Buffer> = {
  'chest_ct.nii.gz': chestBytes,
  'CT_AVM.nii.gz': readFileSync(HEAD),
  'chest_upper20.nii.gz': cutSlices(chestBytes, 21, 20),
  'broken.nii.gz': chestBytes.subarray(0, 4000),
};
const images: Record<string, NodeNifti> = {
  'chest_ct.nii.gz': readNodeNifti(files['chest_ct.nii.gz']!),
  'CT_AVM.nii.gz': readNodeNifti(files['CT_AVM.nii.gz']!),
  'chest_upper20.nii.gz': readNodeNifti(files['chest_upper20.nii.gz']!),
};

const chest = images['chest_ct.nii.gz']!;
/** The chest CT's own voxel size, from its affine. */
const chestSpacing = [0, 1, 2].map((c) => Math.hypot(chest.srow[0]![c]!, chest.srow[1]![c]!, chest.srow[2]![c]!)) as [number, number, number];
const THRESHOLD: ThresholdModel = { orientation: 'RAS', spacing: chestSpacing, window: { level: 150, width: 100 } };

const onnx = new Uint8Array(readFileSync(ONNX));
const sha = createHash('sha256').update(onnx).digest('hex');
const rawManifest = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
function thresholdModel(over: Record<string, unknown> = {}): PrelabelModel {
  const manifest = parseManifest({
    ...rawManifest,
    name: 'Threshold 150 HU (test)',
    orientation: 'RAS',
    spacing: chestSpacing,
    normalization: { type: 'window', level: 150, width: 100 },
    ...over,
    sha256: sha,
  });
  return { hash: sha, bytes: onnx as PrelabelModel['bytes'], manifest };
}

const infer = (inputs: InferenceInputs) => exposed.api!.run(inputs, () => {});

/** An in-memory folder (the File System Access handle's shape), with the order things were done in. */
function memoryFolder(log: string[] = []) {
  const written = new Map<string, Uint8Array>();
  const dir = {
    async getFileHandle(name: string) {
      return {
        async createWritable() {
          let data = new Uint8Array();
          return {
            write: async (d: Uint8Array) => void (data = new Uint8Array(d)),
            close: async () => {
              written.set(name, data);
              log.push(`write ${name}`);
            },
          };
        },
      };
    },
  };
  return { written, sink: folderSink(dir), log };
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const sameAffine = (a: number[][], b: number[][]) => a.slice(0, 3).every((row, r) => row.every((v, c) => Math.abs(v - b[r]![c]!) < 1e-4));

beforeAll(async () => {
  await import('../src/workers/inference.worker');
});

describe('a folder of three real CTs and one broken file (criteria 2, 3, 4, 6)', () => {
  const log: string[] = [];
  const folder = memoryFolder(log);
  let record: PrelabelRecord;
  const rss: number[] = [];
  const heap: number[] = [];
  const expected = new Map(Object.entries(images).map(([name, img]) => [name, thresholdLabels(img, THRESHOLD)]));

  beforeAll(async () => {
    const cases = prelabelCases(Object.keys(files));
    rss.push(process.memoryUsage().rss);
    heap.push(process.memoryUsage().heapUsed + process.memoryUsage().arrayBuffers);
    const res = await runPrelabel({
      cases,
      read: async (c) => {
        log.push(`read ${c.imageName}`);
        return new Uint8Array(files[c.imageName]!);
      },
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      infer,
      sink: folder.sink,
      appVersion: 'test',
      onProgress: () => {
        // With node --expose-gc, collect first, so the figures show what is still held.
        (globalThis as { gc?: () => void }).gc?.();
        const u = process.memoryUsage();
        rss.push(u.rss);
        heap.push(u.heapUsed + u.arrayBuffers);
      },
    });
    record = res.record;
  }, 600_000);

  afterAll(() => {
    const mb = (x: number) => Math.round(x / 2 ** 20);
    console.log(`[prelabel] RSS before the run ${mb(rss[0]!)} MB, peak during it ${mb(Math.max(...rss))} MB, after ${mb(rss[rss.length - 1]!)} MB; JS heap + array buffers ${mb(heap[0]!)} MB before, peak ${mb(Math.max(...heap))} MB, after ${mb(heap[heap.length - 1]!)} MB; per step ${heap.map(mb).join(", ")}`);
  });

  it('writes three masks, their labels files and one prelabel.json', () => {
    expect([...folder.written.keys()].filter((n) => n !== PRELABEL_FILE).sort()).toEqual([
      'CT_AVM.seg.labels.json',
      'CT_AVM.seg.nii.gz',
      'chest_ct.seg.labels.json',
      'chest_ct.seg.nii.gz',
      'chest_upper20.seg.labels.json',
      'chest_upper20.seg.nii.gz',
    ]);
    expect(folder.written.has(PRELABEL_FILE)).toBe(true);
  });

  it('one case at a time: each image is read only after the previous case was written', () => {
    const reads = log.filter((l) => l.startsWith('read'));
    expect(reads).toEqual(['read broken.nii.gz', 'read chest_ct.nii.gz', 'read chest_upper20.nii.gz', 'read CT_AVM.nii.gz']);
    expect(log.indexOf('read chest_upper20.nii.gz')).toBeGreaterThan(log.indexOf('write chest_ct.seg.labels.json'));
    expect(log.indexOf('read CT_AVM.nii.gz')).toBeGreaterThan(log.indexOf('write chest_upper20.seg.labels.json'));
  });

  it.each(Object.keys(images))('%s: the mask has the image’s grid and affine, read back with the app’s NIfTI reader', async (name) => {
    const stem = name.replace('.nii.gz', '');
    const mask = await readNifti(folder.written.get(`${stem}.seg.nii.gz`)!);
    const image = await readNifti(new Uint8Array(files[name]!));
    expect(mask.dims).toEqual(image.dims);
    expect(sameAffine(mask.affineRas, image.affineRas)).toBe(true);
    // And by hand: the sform rows are the image's, bit for bit.
    const byHand = readNodeNifti(folder.written.get(`${stem}.seg.nii.gz`)!);
    expect(byHand.srow).toEqual(images[name]!.srow);
    expect(byHand.datatype).toBe(2);
  });

  it.each(Object.keys(images))('%s: the mask is the threshold of the image, voxel for voxel', (name) => {
    const stem = name.replace('.nii.gz', '');
    const labels = readNodeNifti(folder.written.get(`${stem}.seg.nii.gz`)!).values;
    const want = expected.get(name)!;
    let differ = 0;
    for (let i = 0; i < want.length; i++) if (labels[i] !== want[i]) differ++;
    expect(differ).toBe(0);
    expect(countOnes(want)).toBeGreaterThan(1000);
  });

  it('the chest CT (LPS) and its cut: no resampling, so the mask is exactly "over 150 HU" on the file grid', () => {
    for (const name of ['chest_ct.nii.gz', 'chest_upper20.nii.gz']) {
      const img = images[name]!;
      const want = expected.get(name)!;
      expect(want.every((l, i) => l === (img.values[i]! > 150 ? 1 : 0)), name).toBe(true);
    }
    // The cut is the chest CT's slices 21 to 40, voxel for voxel.
    const per = chest.dims[0] * chest.dims[1];
    const whole = expected.get('chest_ct.nii.gz')!;
    const cut = expected.get('chest_upper20.nii.gz')!;
    expect(Buffer.from(cut).equals(Buffer.from(whole.subarray(21 * per, 41 * per)))).toBe(true);
  });

  it('prelabel.json: the model, its file hash, per case per label voxels and mL, and the failed case with its reason', () => {
    const r = JSON.parse(text(folder.written.get(PRELABEL_FILE)!)) as PrelabelRecord;
    expect(r).toEqual(record);
    expect(r.model).toEqual({ name: 'Threshold 150 HU (test)', version: '1.0.0', sha256: sha });
    expect(r.labelList).toBeNull();
    expect(r.counts).toEqual({ done: 3, failed: 1, notStarted: 0 });
    expect(r.endedAt).not.toBeNull();
    const broken = r.cases.find((c) => c.image === 'broken.nii.gz')!;
    expect(broken.status).toBe('failed');
    expect(broken.reason).toBe('The file could not be read as a NIfTI image: it is damaged or cut short.');
    expect(broken.mask).toBeUndefined();
    for (const [name, img] of Object.entries(images)) {
      const c = r.cases.find((x) => x.image === name)!;
      const voxels = countOnes(expected.get(name)!);
      expect(c.status).toBe('done');
      expect(c.labels).toHaveLength(1);
      expect(c.labels![0]).toMatchObject({ value: 1, name: 'bright_voxels', voxels });
      expect(c.labels![0]!.volumeMl).toBeCloseTo((voxels * voxelMm3(img.srow)) / 1000, 6);
    }
    expect(JSON.stringify(r)).not.toMatch(/examples|\/home|PatientName|PatientID/);
  });

  it('each labels file (tamias.labels.v1) names the label and gives the same voxels', () => {
    for (const name of Object.keys(images)) {
      const stem = name.replace('.nii.gz', '');
      const side = parseLabelsSidecar(JSON.parse(text(folder.written.get(`${stem}.seg.labels.json`)!)));
      expect(side.labels.map((l) => [l.value, l.name, l.voxels, l.origin])).toEqual([[1, 'bright_voxels', countOnes(expected.get(name)!), 'automatic']]);
      expect(side.mask.size).toEqual(images[name]!.dims);
    }
  });
});

describe('Cancel (criterion 5)', () => {
  it('stops after the case under way; its files stay; the summary lists done, failed and not started', async () => {
    const folder = memoryFolder();
    let started = 0;
    const res = await runPrelabel({
      cases: prelabelCases(['broken.nii.gz', 'chest_upper20.nii.gz', 'chest_ct.nii.gz', 'CT_AVM.nii.gz']),
      read: async (c) => {
        started++;
        return new Uint8Array(files[c.imageName]!);
      },
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      infer,
      sink: folder.sink,
      appVersion: 'test',
      // Cancel is pressed while the second case runs.
      shouldCancel: () => started >= 2,
    });
    expect(started).toBe(2);
    expect(res.entries.map((e) => [e.case.imageName, e.status])).toEqual([
      ['broken.nii.gz', 'failed'],
      ['chest_ct.nii.gz', 'done'],
      ['chest_upper20.nii.gz', 'not started'],
      ['CT_AVM.nii.gz', 'not started'],
    ]);
    expect([...folder.written.keys()].sort()).toEqual(['chest_ct.seg.labels.json', 'chest_ct.seg.nii.gz', PRELABEL_FILE]);
    expect(res.record.cancelled).toBe(true);
    expect(res.record.counts).toEqual({ done: 1, failed: 1, notStarted: 2 });
  }, 300_000);
});

describe('cases that fail with a plain reason while the run goes on', () => {
  /** A tiny float32 NIfTI-1 (MADE UP, 2 × 2 × 2) with one voxel that is infinite and one with no value. */
  function infImage(): Uint8Array {
    const b = new Uint8Array(352 + 8 * 4);
    const v = new DataView(b.buffer);
    v.setInt32(0, 348, true);
    [3, 2, 2, 2, 1, 1, 1, 1].forEach((d, i) => v.setInt16(40 + 2 * i, d, true));
    v.setInt16(70, 16, true);
    v.setInt16(72, 32, true);
    [1, 1, 1, 1].forEach((p, i) => v.setFloat32(76 + 4 * i, p, true));
    v.setFloat32(108, 352, true);
    [0, 200, 300, Infinity, NaN, 0, 400, 0].forEach((x, i) => v.setFloat32(352 + 4 * i, x, true));
    return b;
  }

  it('an image with an infinite value is not run; the next case is', async () => {
    const folder = memoryFolder();
    const all: Record<string, Uint8Array> = { 'a_inf.nii': infImage(), 'b.nii.gz': new Uint8Array(files['chest_upper20.nii.gz']!) };
    const res = await runPrelabel({ cases: prelabelCases(Object.keys(all)), read: async (c) => all[c.imageName]!, model: thresholdModel(), mapping: null, labelList: null, infer, sink: folder.sink, appVersion: 'test' });
    expect(res.entries.map((e) => [e.status, e.reason])).toEqual([
      ['failed', 'The image has infinite values in 1 voxel, so the model did not run. Check the image file.'],
      ['done', undefined],
    ]);
  }, 300_000);

  it('a model that names labels above 255: every case fails with the reason, and the run ends', async () => {
    const folder = memoryFolder();
    const model = thresholdModel({ output: { type: 'segmentation', labels: { 0: 'background', 1: 'a', 300: 'b' } } });
    const res = await runPrelabel({ cases: prelabelCases(['x.nii.gz', 'y.nii.gz']), read: async () => new Uint8Array(files['chest_upper20.nii.gz']!), model, mapping: null, labelList: null, infer, sink: folder.sink, appVersion: 'test' });
    expect(res.entries.map((e) => e.reason)).toEqual([
      'The model names label 300; a mask file holds labels 0 to 255 only.',
      'The model names label 300; a mask file holds labels 0 to 255 only.',
    ]);
    expect(res.record.counts).toEqual({ done: 0, failed: 2, notStarted: 0 });
  });

  it('a model that returns more than 256 classes (refused by the sliding window): the case fails with the reason, the next one runs', async () => {
    const folder = memoryFolder();
    let n = 0;
    const flaky = async (inputs: InferenceInputs) => {
      if (n++ === 0) throw new Error('The model returns 300 classes; a mask holds at most 256 (labels 0 to 255).');
      return infer(inputs);
    };
    const res = await runPrelabel({ cases: prelabelCases(['x.nii.gz', 'y.nii.gz']), read: async () => new Uint8Array(files['chest_upper20.nii.gz']!), model: thresholdModel(), mapping: null, labelList: null, infer: flaky, sink: folder.sink, appVersion: 'test' });
    expect(res.entries.map((e) => [e.status, e.reason])).toEqual([
      ['failed', 'The model returns 300 classes; a mask holds at most 256 (labels 0 to 255).'],
      ['done', undefined],
    ]);
  }, 300_000);
});

describe('time left (criterion 7)', () => {
  it('is empty until the first mask is written, then the time per case times the cases left', async () => {
    let t = 0;
    const seen: string[] = [];
    const all: Record<string, Uint8Array> = {
      'a_broken.nii.gz': new Uint8Array(files['broken.nii.gz']!),
      'b.nii.gz': new Uint8Array(files['chest_upper20.nii.gz']!),
      'c.nii.gz': new Uint8Array(files['chest_upper20.nii.gz']!),
      'd.nii.gz': new Uint8Array(files['chest_upper20.nii.gz']!),
    };
    await runPrelabel({
      cases: prelabelCases(Object.keys(all)),
      // Each image takes two minutes to read on this clock.
      read: async (c) => ((t += 120_000), all[c.imageName]!),
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      infer,
      sink: memoryFolder().sink,
      appVersion: 'test',
      clock: () => t,
      onProgress: (p) => seen.push(`${p.current === null ? '-' : p.current} ${p.timeLeft}`),
    });
    expect(seen).toEqual([
      '- ',
      '0 ',
      // The broken file failed: no estimate from it.
      '- ',
      '1 ',
      '- about 4 min left',
      '2 about 4 min left',
      '- about 2 min left',
      '3 about 2 min left',
      '- ',
      '- ',
    ]);
  }, 300_000);
});

describe('the zip, when the browser cannot write to a folder (criterion 2)', () => {
  it('holds the same masks, labels files and record as a folder would', async () => {
    const zip = new ZipSink();
    const res = await runPrelabel({
      cases: prelabelCases(['chest_upper20.nii.gz', 'broken.nii.gz']),
      read: async (c) => new Uint8Array(files[c.imageName]!),
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      infer,
      sink: zip,
      appVersion: 'test',
    });
    const entries = await readZip(new Uint8Array(await zip.finish().arrayBuffer()));
    expect([...entries.keys()]).toEqual(['chest_upper20.seg.nii.gz', 'chest_upper20.seg.labels.json', PRELABEL_FILE]);
    expect(JSON.parse(text(entries.get(PRELABEL_FILE)!))).toEqual(res.record);
    const labels = readNodeNifti(entries.get('chest_upper20.seg.nii.gz')!).values;
    const want = thresholdLabels(images['chest_upper20.nii.gz']!, THRESHOLD);
    expect(labels.every((l, i) => l === want[i])).toBe(true);
  }, 300_000);
});

describe('one case, alone', () => {
  it('labelCase on the LPS chest CT keeps the file’s grid and gives the labels and their table', async () => {
    const r = await labelCase(new Uint8Array(chestBytes), thresholdModel(), null, infer, 'test');
    expect(r.dims).toEqual([256, 196, 41]);
    expect(r.stats.map((s) => [s.index, s.voxels])).toEqual([[1, countOnes(thresholdLabels(chest, THRESHOLD))]]);
    // L8: the mask says where it came from (NIfTI descrip, 80 bytes at 148): the model, nothing of the image.
    const descrip = gunzipSync(Buffer.from(r.maskFile)).subarray(148, 228).toString('latin1').replace(/\0+$/, '');
    expect(descrip).toBe('TAMIAS label mask; model Threshold 150 HU (test) 1.0.0');
  }, 300_000);

  it('a file with no orientation gets a mask with none either, and the note in its description (#176 review)', async () => {
    const raw = gunzipSync(chestBytes);
    raw.writeInt16LE(0, 252);
    raw.writeInt16LE(0, 254);
    const r = await labelCase(new Uint8Array(gzipSync(raw)), thresholdModel(), null, infer, 'test');
    const mask = gunzipSync(Buffer.from(r.maskFile));
    expect([mask.readInt16LE(252), mask.readInt16LE(254)]).toEqual([0, 0]);
    expect([42, 44, 46].map((o) => mask.readInt16LE(o))).toEqual([42, 44, 46].map((o) => raw.readInt16LE(o)));
    expect([80, 84, 88].map((o) => mask.readFloatLE(o))).toEqual([80, 84, 88].map((o) => Math.abs(raw.readFloatLE(o))));
    const descrip = mask.subarray(148, 228).toString('latin1').replace(/\0+$/, '');
    expect(descrip.startsWith('TAMIAS label mask; model Threshold')).toBe(true);
    expect(descrip.endsWith('; no orientation, read as FSL/nibabel do')).toBe(true);
    expect(descrip.length).toBeLessThanOrEqual(79);
    // Read back, it lies where the image does.
    const image = await readNifti(new Uint8Array(gzipSync(raw)));
    const back = await readNifti(new Uint8Array(r.maskFile));
    expect(back.orientationUnknown).toBe(true);
    expect(back.affineRas).toEqual(image.affineRas);
  }, 300_000);
});

/**
 * A folder with file times, `values()` and `removeEntry`, as Chromium's
 * handle has them: getFileHandle({ create: true }) makes an empty file at
 * once, and a file's time is when it was last saved (no later). `fail(name,
 * nth)` makes a write throw a DOMException; `failRemove` makes removeEntry throw.
 */
function datedFolder(initial: Record<string, Uint8Array> = {}, fail?: (name: string, nth: number) => string | null, failRemove = false) {
  let clock = 1_000_000;
  const files = new Map<string, { data: Uint8Array; at: number }>(Object.entries(initial).map(([n, d]) => [n, { data: d, at: clock }]));
  let writes = 0;
  const removed: string[] = [];
  const asFile = (name: string) => {
    const f = files.get(name)!;
    return new File([f.data as Uint8Array<ArrayBuffer>], name, { lastModified: f.at });
  };
  const dir = {
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!o?.create) throw new DOMException('not found', 'NotFoundError');
        files.set(name, { data: new Uint8Array(), at: (clock += 1) });
      }
      return {
        async createWritable() {
          const why = fail?.(name, writes++);
          if (why) throw new DOMException('raw words', why);
          let data = new Uint8Array();
          return {
            write: async (d: Uint8Array) => void (data = new Uint8Array(d)),
            close: async () => void files.set(name, { data, at: (clock += 1000) }),
            abort: async () => undefined,
          };
        },
        getFile: async () => asFile(name),
      };
    },
    async removeEntry(name: string) {
      if (failRemove) throw new DOMException('raw words', 'NoModificationAllowedError');
      removed.push(name);
      files.delete(name);
    },
    async *values() {
      for (const name of [...files.keys()]) yield { kind: 'file', name, getFile: async () => asFile(name) };
    },
  };
  /** A person saves a file now: its time is the clock's, as a real save's is. */
  const touch = (name: string, data: Uint8Array) => files.set(name, { data, at: (clock += 1) });
  return { dir, files, removed, touch, sink: folderSink(dir) };
}

describe('a person’s own mask in the output folder is never written over (H1)', () => {
  // The person's own reference mask: a real mask of the chest CT (made here from its voxels, 300 HU and up).
  const own = Buffer.from(gzipSync(ownMask()));
  function ownMask(): Buffer {
    const raw = gunzipSync(chestBytes);
    const off = raw.readFloatLE(108);
    const head = Buffer.from(raw.subarray(0, off));
    head.writeInt16LE(2, 70);
    head.writeInt16LE(8, 72);
    head.writeFloatLE(1, 112);
    head.writeFloatLE(0, 116);
    const values = chest.values.map((v) => (v >= 300 ? 1 : 0));
    return Buffer.concat([head, Buffer.from(Uint8Array.from(values))]);
  }

  it('chest_ct.seg.nii.gz is kept byte for byte; the run writes chest_ct-2, and says so; a second run replaces only its own', async () => {
    const folder = datedFolder({ 'chest_ct.nii.gz': new Uint8Array(chestBytes), 'chest_ct.seg.nii.gz': new Uint8Array(own) });
    const cases = prelabelCases(['chest_ct.nii.gz']);
    const first = planOutput(cases, await outputFolderState(folder.dir));
    expect(first.kept).toEqual(['chest_ct.seg.nii.gz']);
    expect(first.replaces).toEqual([]);
    expect(first.cases[0]!.maskName).toBe('chest_ct-2.seg.nii.gz');
    const res = await runPrelabel({ cases: first.cases, read: async () => new Uint8Array(chestBytes), model: thresholdModel(), mapping: null, labelList: null, infer, sink: folder.sink, recordName: first.recordName, appVersion: 'test' });
    expect(res.entries[0]!.status).toBe('done');
    expect(Buffer.from(folder.files.get('chest_ct.seg.nii.gz')!.data).equals(own)).toBe(true);
    expect(res.record.cases[0]!.mask).toBe('chest_ct-2.seg.nii.gz');
    const mask = readNodeNifti(Buffer.from(folder.files.get('chest_ct-2.seg.nii.gz')!.data));
    const want = thresholdLabels(chest, THRESHOLD);
    expect(mask.values.every((v, i) => v === want[i])).toBe(true);

    // Run again: its own files are replaced (and named), the person's still kept.
    const second = planOutput(cases, await outputFolderState(folder.dir));
    expect(second.cases[0]!.maskName).toBe('chest_ct-2.seg.nii.gz');
    expect(second.replaces).toEqual(['chest_ct-2.seg.nii.gz', 'chest_ct-2.seg.labels.json', 'prelabel.json']);
    expect(second.kept).toEqual(['chest_ct.seg.nii.gz']);

    // The person corrects the run's mask and saves it over: from then on it is theirs, and kept.
    folder.touch('chest_ct-2.seg.nii.gz', new Uint8Array(own));
    const third = planOutput(cases, await outputFolderState(folder.dir));
    expect(third.cases[0]!.maskName).toBe('chest_ct-3.seg.nii.gz');
    // Its labels file describes the run's mask, not theirs: kept with it.
    expect(third.kept.sort()).toEqual(['chest_ct-2.seg.labels.json', 'chest_ct-2.seg.nii.gz', 'chest_ct.seg.nii.gz']);
  }, 300_000);
});

describe('a folder that does not take files (M2)', () => {
  it('read-only: found before any model time is spent; nothing is said to be there', async () => {
    let runs = 0;
    const folder = datedFolder({}, () => 'NoModificationAllowedError');
    const res = await runPrelabel({
      cases: prelabelCases(['a.nii.gz', 'b.nii.gz']),
      read: async () => new Uint8Array(chestBytes),
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      infer: (i) => (runs++, infer(i)),
      sink: folder.sink,
      appVersion: 'test',
    });
    expect(runs).toBe(0);
    expect(res.outputProblem).toBe('the folder or the file is read-only');
    expect(res.recordWritten).toBe(false);
    expect(res.entries.map((e) => e.status)).toEqual(['not started', 'not started']);
    expect(folder.files.size).toBe(0);
  }, 300_000);

  it('full after the first case: the run stops at the first failed write, no mask is left without its labels file', async () => {
    // Writes: the record (0), a's mask (1), a's labels (2), the record (3), b's mask (4), then the disk is full.
    const folder = datedFolder({}, (_name, nth) => (nth >= 5 ? 'QuotaExceededError' : null));
    let runs = 0;
    const res = await runPrelabel({
      cases: prelabelCases(['a.nii.gz', 'b.nii.gz', 'c.nii.gz']),
      read: async () => new Uint8Array(files['chest_upper20.nii.gz']!),
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      infer: (i) => (runs++, infer(i)),
      sink: folder.sink,
      appVersion: 'test',
    });
    expect(runs).toBe(2);
    expect(res.entries.map((e) => [e.status, e.reason])).toEqual([
      ['done', undefined],
      ['failed', 'The mask could not be written: the disk or the browser’s storage is full.'],
      ['not started', undefined],
    ]);
    expect(res.outputProblem).toBe('the disk or the browser’s storage is full');
    expect(res.recordWritten).toBe(false);
    // The empty labels file the failed write made, then the mask without its labels file.
    expect(folder.removed).toEqual(['b.seg.labels.json', 'b.seg.nii.gz']);
    // On disk: a's files and the record of after a (done 1, nothing else claimed).
    expect([...folder.files.keys()].sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'prelabel.json']);
    const onDisk = JSON.parse(text(folder.files.get('prelabel.json')!.data)) as PrelabelRecord;
    expect(onDisk.counts).toEqual({ done: 1, failed: 0, notStarted: 2 });
  }, 300_000);
});

describe('a correction saved while a run is going is the person’s (H1, by hash)', () => {
  const theirs = () => new Uint8Array(gzipSync(Buffer.from(readNodeNiftiRaw())));
  /** Their own mask of the cut: its header with every voxel over 300 HU (a real image's voxels). */
  function readNodeNiftiRaw(): Buffer {
    const raw = gunzipSync(files['chest_upper20.nii.gz']!);
    const off = raw.readFloatLE(108);
    const head = Buffer.from(raw.subarray(0, off));
    head.writeInt16LE(2, 70);
    head.writeInt16LE(8, 72);
    head.writeFloatLE(1, 112);
    head.writeFloatLE(0, 116);
    return Buffer.concat([head, Buffer.from(Uint8Array.from(images['chest_upper20.nii.gz']!.values, (v) => (v >= 300 ? 1 : 0)))]);
  }
  const base = { model: thresholdModel(), mapping: null, labelList: null, infer, appVersion: 'test' } as const;

  it('saved over a’s mask while b runs: the next run keeps it (and a’s old labels file) and writes a-2', async () => {
    const folder = datedFolder();
    const own = theirs();
    const res = await runPrelabel({
      ...base,
      cases: prelabelCases(['a.nii.gz', 'b.nii.gz']),
      read: async (c) => {
        if (c.imageName === 'b.nii.gz') folder.touch('a.seg.nii.gz', own);
        return new Uint8Array(files['chest_upper20.nii.gz']!);
      },
      sink: folder.sink,
    });
    expect(res.entries.map((e) => e.status)).toEqual(['done', 'done']);
    // The record was written after the edit, so it is newer than their file.
    expect(folder.files.get('prelabel.json')!.at).toBeGreaterThan(folder.files.get('a.seg.nii.gz')!.at);
    const next = planOutput(prelabelCases(['a.nii.gz', 'b.nii.gz']), await outputFolderState(folder.dir));
    expect(next.kept.sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz']);
    expect(next.replaces).not.toContain('a.seg.nii.gz');
    expect(next.cases.map((c) => c.maskName)).toEqual(['a-2.seg.nii.gz', 'b.seg.nii.gz']);
    await runPrelabel({ ...base, cases: next.cases, read: async () => new Uint8Array(files['chest_upper20.nii.gz']!), sink: folder.sink, recordName: next.recordName, earlierFiles: earlierFilesOf(await outputFolderState(folder.dir), next) });
    expect(Buffer.from(folder.files.get('a.seg.nii.gz')!.data).equals(Buffer.from(own))).toBe(true);
  }, 300_000);

  it('an earlier run’s file carried into a newer record, then saved over during that run: kept', async () => {
    const folder = datedFolder();
    await runPrelabel({ ...base, cases: prelabelCases(['a.nii.gz']), read: async () => new Uint8Array(files['chest_upper20.nii.gz']!), sink: folder.sink });
    const own = theirs();
    // Run 2 on b only: a's files are carried as an earlier run's.
    const state = await outputFolderState(folder.dir);
    const plan = planOutput(prelabelCases(['b.nii.gz']), state);
    const carried = earlierFilesOf(state, plan);
    expect(carried.map((f) => f.name).sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz']);
    await runPrelabel({
      ...base,
      cases: plan.cases,
      read: async () => (folder.touch('a.seg.nii.gz', own), new Uint8Array(files['chest_upper20.nii.gz']!)),
      sink: folder.sink,
      earlierFiles: carried,
    });
    const after = await outputFolderState(folder.dir);
    expect([...after.ours].sort()).toEqual(['b.seg.labels.json', 'b.seg.nii.gz', 'prelabel.json']);
  }, 300_000);
});

describe('the record that could not be written (M2 leftovers)', () => {
  const base = { model: thresholdModel(), mapping: null, labelList: null, infer, appVersion: 'test', read: async () => new Uint8Array(files['chest_upper20.nii.gz']!) } as const;

  it('the record after case 1 keeps failing: on disk it lists a as not started, and the next run keeps a’s files', async () => {
    // Writes: the record (0), a's mask (1), a's labels (2), then every record write fails.
    const folder = datedFolder({}, (name, nth) => (name === 'prelabel.json' && nth >= 3 ? 'QuotaExceededError' : null));
    const res = await runPrelabel({ ...base, cases: prelabelCases(['a.nii.gz', 'b.nii.gz']), sink: folder.sink });
    expect(res.entries.map((e) => e.status)).toEqual(['done', 'not started']);
    const onDisk = JSON.parse(text(folder.files.get('prelabel.json')!.data)) as PrelabelRecord;
    expect(onDisk.cases[0]!.status).toBe('not started');
    const next = planOutput(prelabelCases(['a.nii.gz', 'b.nii.gz']), await outputFolderState(folder.dir));
    expect(next.kept.sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz']);
    expect(next.cases[0]!.maskName).toBe('a-2.seg.nii.gz');
  }, 300_000);

  it('only the last record write fails: every case is written, and the result says it is the record', async () => {
    // Writes: record, a mask, a labels, record, b mask, b labels, record, then the final record (7) fails.
    const folder = datedFolder({}, (_name, nth) => (nth === 7 ? 'QuotaExceededError' : null));
    const res = await runPrelabel({ ...base, cases: prelabelCases(['a.nii.gz', 'b.nii.gz']), sink: folder.sink });
    expect(res.entries.map((e) => e.status)).toEqual(['done', 'done']);
    expect(res.outputProblem).toBeNull();
    expect(res.recordWritten).toBe(false);
    expect(res.recordProblem).toBe('the disk or the browser’s storage is full');
    // The record of after b is still there: the next run knows both cases for its own.
    const next = planOutput(prelabelCases(['a.nii.gz', 'b.nii.gz']), await outputFolderState(folder.dir));
    expect(next.kept).toEqual([]);
    expect(next.replaces.sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'b.seg.labels.json', 'b.seg.nii.gz', 'prelabel.json']);
  }, 300_000);

  it('the first mask write fails: no empty mask is left', async () => {
    const folder = datedFolder({}, (name) => (name === 'a.seg.nii.gz' ? 'QuotaExceededError' : null));
    const res = await runPrelabel({ ...base, cases: prelabelCases(['a.nii.gz']), sink: folder.sink });
    expect(res.entries[0]!.status).toBe('failed');
    expect([...folder.files.keys()]).toEqual(['prelabel.json']);
    expect(res.leftBehind).toEqual([]);
  }, 300_000);

  it('the labels file fails and nothing can be removed: the result names what is left behind', async () => {
    const folder = datedFolder({}, (name) => (name === 'a.seg.labels.json' ? 'QuotaExceededError' : null), true);
    const res = await runPrelabel({ ...base, cases: prelabelCases(['a.nii.gz']), sink: folder.sink });
    expect(res.entries[0]!.status).toBe('failed');
    expect(res.leftBehind.sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz']);
    // Not ours to the next run (the record does not name them): kept.
    const next = planOutput(prelabelCases(['a.nii.gz']), await outputFolderState(folder.dir));
    expect(next.kept.sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz']);
  }, 300_000);
});

describe('leaving the sheet during a run (M5)', () => {
  it('the case under way is dropped, no case starts after it, and the record says so', async () => {
    const folder = datedFolder();
    const controller = new AbortController();
    const reads: string[] = [];
    const res = await runPrelabel({
      cases: prelabelCases(['a.nii.gz', 'b.nii.gz', 'c.nii.gz']),
      read: async (c) => (reads.push(c.imageName), new Uint8Array(files['chest_upper20.nii.gz']!)),
      model: thresholdModel(),
      mapping: null,
      labelList: null,
      // The sheet goes while b is in the model.
      infer: async (i) => {
        const r = await infer(i);
        if (reads.length === 2) controller.abort();
        return r;
      },
      sink: folder.sink,
      signal: controller.signal,
      appVersion: 'test',
    });
    expect(reads).toEqual(['a.nii.gz', 'b.nii.gz']);
    expect(res.entries.map((e) => e.status)).toEqual(['done', 'not started', 'not started']);
    expect([...folder.files.keys()].sort()).toEqual(['a.seg.labels.json', 'a.seg.nii.gz', 'prelabel.json']);
    const onDisk = JSON.parse(text(folder.files.get('prelabel.json')!.data)) as PrelabelRecord;
    expect(onDisk.cancelled).toBe(true);
    expect(onDisk.endedAt).not.toBeNull();
    expect(onDisk.counts).toEqual({ done: 1, failed: 0, notStarted: 2 });
  }, 300_000);
});

describe('the run layer never applies a stale mapping (M7)', () => {
  const vessel = () => {
    const bytes = new Uint8Array(readFileSync('examples/label-mapping/vessel_bands.onnx'));
    const hash = createHash('sha256').update(bytes).digest('hex');
    const manifest = parseManifest({ ...JSON.parse(readFileSync('examples/label-mapping/vessel_bands.json', 'utf8')), sha256: hash });
    return { hash, bytes: bytes as PrelabelModel['bytes'], manifest };
  };
  const schema = EXAMPLE_LABEL_SCHEMAS.find((x) => x.name === 'Brain AVM (CT angiography)')!;
  const list = lists.addList(lists.emptyLists(), parseLabelSchema(schema), { id: 'll-000000000001', at: '2026-12-13T09:00:00.000Z' }).lists[0]!;

  it('a mapping saved before the model’s labels changed stops the run before any image is read', async () => {
    const m = vessel();
    const labels = m.manifest.output.labels;
    const saved = { rows: namedRows(suggestMapping(labels, list).rows, labels, list), model: { ...labels, 2: 'other_name' }, savedAt: 'x' };
    delete (saved.model as Record<number, string>)[0];
    const reads: string[] = [];
    await expect(
      runPrelabel({ cases: prelabelCases(['a.nii.gz']), read: async (c) => (reads.push(c.imageName), new Uint8Array(files['CT_AVM.nii.gz']!)), model: m, labelList: list, mapping: { list, saved }, infer, sink: datedFolder().sink, appVersion: 'test' })
    ).rejects.toThrow('The saved label mapping is out of date: check it again first.');
    await expect(
      runPrelabel({ cases: prelabelCases(['a.nii.gz']), read: async (c) => (reads.push(c.imageName), new Uint8Array(files['CT_AVM.nii.gz']!)), model: m, labelList: list, mapping: null, infer, sink: datedFolder().sink, appVersion: 'test' })
    ).rejects.toThrow('Check the label mapping to Brain AVM (CT angiography) first.');
    expect(reads).toEqual([]);
  });
});

describe('the real chest CT with no value (NaN) outside the body (#218)', () => {
  /** The chest CT as a float32 NIfTI-1, its header kept, with `value` for each voxel. */
  function float32Chest(value: (x: number, i: number) => number): Uint8Array {
    const head = Buffer.from(gunzipSync(chestBytes).subarray(0, 352));
    const v = new DataView(head.buffer, head.byteOffset, 352);
    v.setInt16(70, 16, true);
    v.setInt16(72, 32, true);
    v.setFloat32(112, 1, true);
    v.setFloat32(116, 0, true);
    const body = new Float32Array(chest.values.length);
    chest.values.forEach((x, i) => (body[i] = value(x, i)));
    return gzipSync(Buffer.concat([head, Buffer.from(body.buffer)]));
  }

  it('runs, writes the mask of the image filled with its lowest value, and says how many voxels on the row and in the record', async () => {
    const outside = outsideBody(chest.values, chest.dims);
    const n = outside.reduce((s, x) => s + x, 0);
    let lowest = Infinity;
    chest.values.forEach((x, i) => {
      if (!outside[i] && Math.fround(x) < lowest) lowest = Math.fround(x);
    });
    expect(lowest).toBeLessThan(-900);
    const all: Record<string, Uint8Array> = {
      'chest_nan.nii.gz': float32Chest((x, i) => (outside[i] ? NaN : x)),
      'chest_low.nii.gz': float32Chest((x, i) => (outside[i] ? lowest : x)),
    };
    const folder = memoryFolder();
    const res = await runPrelabel({ cases: prelabelCases(Object.keys(all)), read: async (c) => all[c.imageName]!, model: thresholdModel(), mapping: null, labelList: null, infer, sink: folder.sink, appVersion: 'test' });
    expect(res.entries.map((e) => [e.case.imageName, e.status, e.noValueVoxels])).toEqual([
      ['chest_low.nii.gz', 'done', undefined],
      ['chest_nan.nii.gz', 'done', n],
    ]);
    const nanMask = readNodeNifti(folder.written.get('chest_nan.seg.nii.gz')!).values;
    const lowMask = readNodeNifti(folder.written.get('chest_low.seg.nii.gz')!).values;
    expect(Buffer.from(nanMask.buffer).equals(Buffer.from(lowMask.buffer))).toBe(true);
    // Worked out independently of the app, on the image with NaN replaced by its lowest value.
    const low = { ...chest, values: Float64Array.from(chest.values, (x, i) => (outside[i] ? lowest : x)) };
    expect([...nanMask]).toEqual([...thresholdLabels(low, THRESHOLD)]);
    const record = JSON.parse(text(folder.written.get(PRELABEL_FILE)!)) as PrelabelRecord;
    expect(record.cases.map((c) => [c.image, c.noValueVoxels])).toEqual([
      ['chest_low.nii.gz', undefined],
      ['chest_nan.nii.gz', n],
    ]);
  }, 300_000);

  it('an infinite value, or more than 90 % NaN, stops the case before the model is run', async () => {
    const outside = outsideBody(chest.values, chest.dims);
    const per = chest.dims[0] * chest.dims[1];
    const all: Record<string, Uint8Array> = {
      'a_inf.nii.gz': float32Chest((x, i) => (i === 20 * per + 100 ? Infinity : outside[i] ? NaN : x)),
      'b_mostly.nii.gz': float32Chest((x, i) => (i < 4 * per ? x : NaN)),
    };
    let calls = 0;
    const counted = async (inputs: InferenceInputs) => {
      calls++;
      return infer(inputs);
    };
    const folder = memoryFolder();
    const res = await runPrelabel({ cases: prelabelCases(Object.keys(all)), read: async (c) => all[c.imageName]!, model: thresholdModel(), mapping: null, labelList: null, infer: counted, sink: folder.sink, appVersion: 'test' });
    expect(res.entries.map((e) => [e.status, e.reason])).toEqual([
      ['failed', 'The image has infinite values in 1 voxel, so the model did not run. Check the image file.'],
      ['failed', `More than 90 % of the image (${(37 * per).toLocaleString('en-US')} voxels) has no value (NaN), so the model did not run. Check the image file.`],
    ]);
    expect(calls).toBe(0);
  }, 300_000);
});

describe('with the margin option (#135): prelabel.json gains per-case and per-slice scores; the masks are the same bytes', () => {
  const names = ['chest_ct.nii.gz', 'CT_AVM.nii.gz', 'chest_upper20.nii.gz'];
  const on = memoryFolder();
  const off = memoryFolder();
  let record: PrelabelRecord;

  beforeAll(async () => {
    const run = (folder: ReturnType<typeof memoryFolder>, margins: boolean) =>
      runPrelabel({ cases: prelabelCases(names), read: async (c) => new Uint8Array(files[c.imageName]!), model: thresholdModel(), mapping: null, labelList: null, infer, sink: folder.sink, appVersion: 'test', margins });
    await run(off, false);
    await run(on, true);
    record = JSON.parse(text(on.written.get(PRELABEL_FILE)!)) as PrelabelRecord;
  }, 600_000);

  it('the masks and labels files are the same bytes as without the option; without it the record has no scores', () => {
    for (const name of [...off.written.keys()].filter((n) => n !== PRELABEL_FILE)) {
      expect(Buffer.from(on.written.get(name)!).equals(Buffer.from(off.written.get(name)!)), name).toBe(true);
    }
    const plain = JSON.parse(text(off.written.get(PRELABEL_FILE)!)) as PrelabelRecord;
    expect('margins' in plain).toBe(false);
    expect(plain.cases.some((c) => 'margin' in c)).toBe(false);
  });

  it.each(names)('%s: the case mean is the threshold graph’s margin 2x - 1 over the voxels it marks, worked out here', (name) => {
    const want = thresholdMargins(images[name]!, THRESHOLD);
    const got = record.cases.find((c) => c.image === name)!.margin!;
    if (!got.available) throw new Error(got.reason);
    expect(got.voxels).toBe(want.voxels);
    expect(got.mean!).toBeCloseTo(want.mean, 4);
    expect(got.labels).toEqual([{ value: 1, name: 'bright_voxels', mean: got.mean, voxels: want.voxels }]);
    // Per slice: the least sure slice is the one with the lowest mean.
    const slices = got.slices!;
    expect(slices.length).toBeGreaterThan(0);
    const lowest = slices.reduce((a, b) => (b.mean < a.mean ? b : a));
    expect(got.leastSureSlice).toBe(lowest.slice);
  });

  it('chest CT: the image’s 41 slices are the model’s, so the per-slice means are those worked out here, slice by slice along the viewer’s stack', () => {
    const want = thresholdMargins(chest, THRESHOLD);
    const got = record.cases.find((c) => c.image === 'chest_ct.nii.gz')!.margin!;
    if (!got.available) throw new Error(got.reason);
    // The record numbers slices from 1 along the viewer's stack; the model ran in RAS order
    // (inferior first), the viewer stacks the axial series head first: slice z of the model is
    // slice 41 - z of the viewer.
    const byHand = want.slices.map(([sum, n], z) => (n ? { slice: 41 - z, mean: sum / n, voxels: n } : null)).filter((x) => x !== null).reverse();
    expect(got.slices!.map((s) => [s.slice, s.voxels])).toEqual(byHand.map((s) => [s.slice, s.voxels]));
    got.slices!.forEach((s, i) => expect(s.mean, `slice ${s.slice}`).toBeCloseTo(byHand[i]!.mean, 4));
    expect(record.margins!.description).toMatch(/^Mean margin between the top two class scores/);
  });
});
