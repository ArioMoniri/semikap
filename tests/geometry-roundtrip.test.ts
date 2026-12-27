/**
 * TAMIAS's own detectors through the importers and the validator (#258,
 * decision 3 acceptance 6, decision 4 acceptance 5; slice G1).
 *
 * The decoders run on their saved real outputs, as tests/boxes-run.test.ts
 * and tests/solo-run.test.ts run them: RF-DETR on slice 21 of the shipped
 * chest CT (256 × 196), SOLOv2 on the example colon slide (2560 × 1024 at
 * 4.0 µm per pixel). Their findings pass the validator with zero errors,
 * and the box JSON they export (boxes/coords.ts) comes back through the
 * TAMIAS v2 reader to the same corners once the frame is declared.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { sliceBoxRecords, slideBoxRecords, type SliceBoxFinding } from '../src/lib/boxes/coords';
import { runSliceDetector } from '../src/lib/boxes/slice-run';
import { GeometryImportError } from '../src/lib/geometry/issues';
import type { ReaderOptions, SlideContext } from '../src/lib/geometry/reader';
import { readTamiasBoxes } from '../src/lib/geometry/tamias';
import type { Box2D } from '../src/lib/geometry/types';
import { validateFindings, type ImportedFinding } from '../src/lib/geometry/validate';
import { parseManifest } from '../src/lib/inference/manifest';
import { runSliceInstances } from '../src/lib/instances/slice-run';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';

const SALT = 'c'.repeat(64);
const COCO_SLOTS = Object.fromEntries(Array.from({ length: 91 }, (_, i) => [i, `class ${i}`]));
const radiology = () => ({
  name: 'RF-DETR Nano',
  version: '1.14.1',
  license: 'Apache-2.0',
  modality: 'CT',
  normalization: { type: 'window', level: 40, width: 400 },
  inference: { type: 'slice', inputSize: [384, 384], resize: 'stretch' },
  output: { type: 'detection', decoder: 'rf-detr', boxFormat: 'cxcywh-normalized', labels: COCO_SLOTS, scoreThreshold: 0.05, topK: 300 },
});
const soloManifest = () => ({
  name: 'SOLOv2 R50',
  version: '3.3.0',
  license: 'Apache-2.0',
  modality: 'Other',
  normalization: { type: 'minmax', min: 0, max: 255 },
  inference: { type: 'slice', inputSize: [192, 96] },
  output: {
    type: 'instance-segmentation',
    decoder: 'solov2',
    export: 'raw-heads',
    labels: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [i, `class ${i}`])),
    scoreThreshold: 0.03,
    nms: { type: 'matrix', filterThreshold: 0.02 },
  },
});
const f32 = (name: string) => {
  const b = readFileSync(`tests/fixtures/rfdetr/${name}`);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
};
const opts = (extra: Partial<ReaderOptions> = {}): ReaderOptions => ({
  file: 'Boxes of TAMIAS run',
  pseudonymise: (kind, raw) => pseudonym(SALT, kind, raw),
  product: 'TAMIAS run',
  version: '1',
  fileSha256: 'e'.repeat(64),
  ...extra,
});
const asImported = (fs: readonly { shape: unknown }[], f = (k: number) => fs[k]) =>
  fs.map((_, k) => ({ finding: f(k), row: k + 1, caseKey: 'case-1' }) as ImportedFinding);
const corners = (b: Box2D) => [b.x0, b.y0, b.x1, b.y1];

async function rfdetrOnCt(): Promise<SliceBoxFinding[]> {
  const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
  const dims = vol.dims as [number, number, number];
  return runSliceDetector({
    voxels: vol.voxels,
    dims,
    manifest: parseManifest(radiology()),
    model: { name: 'RF-DETR Nano', version: '1.14.1', sha256: 'f'.repeat(64) },
    sopInstanceUids: Array.from({ length: dims[2] }, (_, k) => `1.2.3.${k}`),
    slices: [20],
    run: async () => ({ dets: { data: f32('ct.dets.f32'), dims: [1, 300, 4] }, labels: { data: f32('ct.labels.f32'), dims: [1, 300, 91] } }),
  });
}

describe('RF-DETR on the real chest CT', () => {
  it('passes the validator with zero errors on its image', async () => {
    const found = await rfdetrOnCt();
    expect(found.length).toBeGreaterThan(0);
    const v = validateFindings(asImported(found), { file: 'run', images: new Map([['1.2.3.20', { dims: [256, 196] as const }]]) });
    expect(v.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(v.findings).toHaveLength(found.length);
  });

  it('exports a list the reader refuses until the frame is declared, then reads to the same corners', async () => {
    const found = await rfdetrOnCt();
    const exported = JSON.stringify(sliceBoxRecords('case-1', found));
    const refused = await readTamiasBoxes(exported, true, { ...opts(), examFields: ['caseId'] }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(GeometryImportError);
    expect((refused as Error).message).toContain('Add the frame around the list: {"frame": {"units": "px", "order": "xywh"}, "boxes": [');
    const wrapped = `{"frame": {"units": "px", "order": "xywh"}, "image_width": 256, "image_height": 196, "boxes": ${exported}}`;
    const back = await readTamiasBoxes(wrapped, true, { ...opts(), examFields: ['caseId'] });
    expect(back.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(back.findings).toHaveLength(found.length);
    back.findings.forEach((f, k) => {
      const want = corners(found[k]!.shape);
      corners(f.finding.shape as Box2D).forEach((v, j) => expect(Math.abs(v - want[j]!)).toBeLessThan(1e-9));
      expect(f.finding).toMatchObject({ label: found[k]!.label, score: found[k]!.score, image: { kind: 'image-file', dims: [256, 196] } });
    });
    // One image for the slice, named by a pseudonym of the case and slice: no UID.
    expect(new Set(back.findings.map((f) => JSON.stringify(f.finding.image))).size).toBe(1);
    expect(JSON.stringify(back.findings)).not.toContain('1.2.3');
  });
});

describe('SOLOv2 on the example colon slide', () => {
  const sidecar = JSON.parse(readFileSync('examples/pathology/colon_he_cptac_coad.json', 'utf8')) as { mpp: number };

  async function solo() {
    const { tensors } = await import('./solo-fixtures');
    const image = await decodeRasterImage(new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')), 'jpeg', 'example');
    const grey = new Float32Array(image.width * image.height);
    for (let i = 0; i < grey.length; i++) grey[i] = image.rgba[i * 4 + 1]!;
    const found = await runSliceInstances({
      voxels: grey,
      dims: [image.width, image.height, 1],
      manifest: parseManifest(soloManifest()),
      model: { name: 'SOLOv2 R50', version: '3.3.0', sha256: 'a'.repeat(64) },
      sopInstanceUids: ['1.2.3'],
      run: async () => tensors('solov2'),
    });
    return { found, dims: [image.width, image.height] as const };
  }

  it('gives mask findings that pass the validator with zero errors', async () => {
    const { found, dims } = await solo();
    expect(found.length).toBeGreaterThan(0);
    const v = validateFindings(asImported(found), { file: 'run', images: new Map([['1.2.3', { dims }]]) });
    expect(v.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(v.findings).toHaveLength(found.length);
  }, 60_000);

  it('exports the instances’ boxes with the slide’s mpp, read back on the slide’s level-0 frame', async () => {
    const { found, dims } = await solo();
    const rows = slideBoxRecords('slide-1', found.map((f) => ({ shape: f.shape.bbox, label: f.label, score: f.score })), sidecar.mpp);
    const slide: SlideContext = { slideKey: 'slide-colon', dims, mppX: sidecar.mpp, mppY: sidecar.mpp, mppSource: 'sidecar', format: 'jpeg' };
    const wrapped = JSON.stringify({ frame: { units: 'px', order: 'xywh' }, boxes: rows });
    const back = await readTamiasBoxes(wrapped, true, { ...opts({ plan: { toleranceUnit: 'um' } }), examFields: ['caseId'], slide });
    expect(back.issues).toEqual([]);
    back.findings.forEach((f, k) => {
      expect(f.finding.image).toMatchObject({ kind: 'slide-level0', mppX: 4, reader: 'tamias' });
      expect(corners(f.finding.shape as Box2D)).toEqual(corners(found[k]!.shape.bbox));
    });
    // An export made at another resolution is refused row by row (decision 3, error 9).
    const other = JSON.stringify({ frame: { units: 'px', order: 'xywh' }, boxes: slideBoxRecords('slide-1', [{ shape: found[0]!.shape.bbox, label: 'x', score: 0.5 }], 0.25) });
    const wrong = await readTamiasBoxes(other, true, { ...opts(), examFields: ['caseId'], slide });
    expect(wrong.issues.map((i) => i.code)).toEqual(['mpp-differs']);
  }, 60_000);
});
