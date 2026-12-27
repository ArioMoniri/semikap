/**
 * Box detectors end to end without a runtime: the manifests, the run over the
 * slices of a real CT (with the saved outputs of a real RF-DETR model, see
 * tests/boxes-detr.test.ts), the pathology tile walk with its seam merge, and
 * the export read back by the box import.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../src/lib/inference/manifest';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { runSliceDetector } from '../src/lib/boxes/slice-run';
import { sliceBoxRecords, slideBoxRecords, boxCornersAsIndices } from '../src/lib/boxes/coords';
import { mergeTileBoxes } from '../src/lib/boxes/merge';
import { runTileInference } from '../src/lib/pathology/tile-inference';
import { parseBoxesJson } from '../src/lib/datasets/boxes';
import { readNifti } from '../src/lib/ohif/volume-readers';
import type { PathologyManifest } from '../src/types';

const COCO_SLOTS = Object.fromEntries(Array.from({ length: 91 }, (_, i) => [i, `class ${i}`]));

const radiology = (over: Record<string, unknown> = {}, output: Record<string, unknown> = {}) => ({
  name: 'RF-DETR Nano',
  version: '1.14.1',
  license: 'Apache-2.0',
  modality: 'CT',
  normalization: { type: 'window', level: 40, width: 400 },
  inference: { type: 'slice', inputSize: [384, 384], resize: 'stretch' },
  output: { type: 'detection', decoder: 'rf-detr', boxFormat: 'cxcywh-normalized', labels: COCO_SLOTS, scoreThreshold: 0.05, topK: 300, ...output },
  ...over,
});

const pathology = (output: Record<string, unknown> = {}) => ({
  name: 'Cell boxes',
  version: '1',
  license: 'Apache-2.0',
  mpp: 0.5,
  patch: [100, 100],
  stride: [60, 60],
  channelOrder: 'rgb',
  normalization: { type: 'imagenet', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
  output: { type: 'detection', decoder: 'rf-detr', boxFormat: 'cxcywh-normalized', labels: { 0: 'cell' }, scoreThreshold: 0.3, topK: 10, ...output },
});

describe('box detector manifests', () => {
  it('reads a radiology RF-DETR manifest, ImageNet by default, no spacing needed', () => {
    const m = parseManifest(radiology());
    expect(m.output).toMatchObject({ type: 'detection', decoder: 'rf-detr', topK: 300, scoreThreshold: 0.05 });
    expect(m.inference).toEqual({ type: 'slice', inputSize: [384, 384], resize: 'stretch', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] });
  });

  it('says what is wrong, field by field', () => {
    const bad: [Record<string, unknown>, Record<string, unknown>, RegExp][] = [
      [{}, { decoder: 'yolo' }, /"output.decoder" must be one of rf-detr\|deformable-detr\|detr/],
      [{}, { boxFormat: 'xyxy' }, /"output.boxFormat" must be "cxcywh-normalized"/],
      [{}, { scoreThreshold: 1 }, /"output.scoreThreshold"/],
      [{}, { topK: 0 }, /"output.topK"/],
      [{}, { outputs: { boxes: 'dets' } }, /"output.outputs"/],
      [{ inference: { type: 'slice' } }, {}, /"inference.inputSize" must be \[width, height\]/],
      [{ inference: { type: 'slice', inputSize: [384, 384], resize: 'crop' } }, {}, /"inference.resize"/],
      [{ inference: { type: 'whole' } }, {}, /needs "inference": \{"type": "slice"/],
      [{ normalization: { type: 'zscore', mean: 0, std: 1 } }, {}, /window or minmax/],
      [{ orientation: 'RAS' }, {}, /"orientation"/],
      [{}, { decoder: undefined }, /"output.decoder" is missing/],
    ];
    for (const [over, out, msg] of bad) expect(() => parseManifest(radiology(over, out)), String(msg)).toThrow(msg);
    // A segmentation model cannot ask for slices.
    expect(() =>
      parseManifest({ ...radiology(), spacing: [1, 1, 1], output: { type: 'segmentation', labels: { 0: 'bg', 1: 'x' } } })
    ).toThrow(/"slice" is for 2D image models: box detectors/);
  });

  it('reads a pathology box detector, and keeps point detectors as they were', () => {
    const m = parsePathologyManifest(pathology());
    expect(m.output).toMatchObject({ type: 'detection', decoder: 'rf-detr', mergeOverlap: 0.5 });
    const points = parsePathologyManifest({ ...pathology(), output: { type: 'detection', labels: { 0: 'mitosis' } } });
    expect(points.output).toEqual({ type: 'detection', labels: { 0: 'mitosis' } });
    expect(() => parsePathologyManifest(pathology({ mergeOverlap: 0 }))).toThrow(/"output.mergeOverlap"/);
    expect(() => parsePathologyManifest({ ...pathology(), activation: 'sigmoid' })).toThrow(/no "activation"/);
  });
});

describe('a box detector on the slices of the real chest CT', () => {
  const ref = JSON.parse(readFileSync('tests/fixtures/rfdetr/rfdetr-reference.json', 'utf8')) as {
    images: { ct: { sigmoid: { threshold: number; topK: number; boxes: { query: number; label: number; score: number; xyxy: number[] }[] }[] } };
  };
  const f32 = (name: string) => {
    const b = readFileSync(`tests/fixtures/rfdetr/${name}`);
    return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  };

  it('gives rfdetr boxes on image 21, named by its instance, and exports what the box import reads', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    const manifest = parseManifest(radiology());
    const dims = vol.dims as [number, number, number];
    const runs: number[][] = [];
    const findings = await runSliceDetector({
      voxels: vol.voxels,
      dims,
      manifest,
      model: { name: 'RF-DETR Nano', version: '1.14.1', sha256: 'f'.repeat(64) },
      sopInstanceUids: Array.from({ length: dims[2] }, (_, k) => `1.2.3.${k}`),
      slices: [20],
      async run(_input, d) {
        runs.push(d);
        return { dets: { data: f32('ct.dets.f32'), dims: [1, 300, 4] }, labels: { data: f32('ct.labels.f32'), dims: [1, 300, 91] } };
      },
    });
    expect(runs).toEqual([[1, 3, 384, 384]]);
    const want = ref.images.ct.sigmoid[0]!.boxes;
    expect(findings).toHaveLength(want.length);
    findings.forEach((f, i) => {
      expect(f.image).toEqual({ kind: 'dicom-instance', sopInstanceUid: '1.2.3.20' });
      expect(f.slice).toBe(20);
      expect(f.labelIndex).toBe(want[i]!.label);
      expect(f.score).toBeCloseTo(want[i]!.score, 6);
      expect(f.shape.x0).toBeCloseTo(want[i]!.xyxy[0]!, 2);
      expect(f.shape.y1).toBeCloseTo(want[i]!.xyxy[3]!, 2);
      expect(f.shape.x0).toBeLessThan(f.shape.x1);
      expect(f.product).toBe('TAMIAS run of RF-DETR Nano 1.14.1');
    });
    const back = parseBoxesJson(JSON.stringify(sliceBoxRecords('case-1', findings)));
    expect(back).toHaveLength(findings.length);
    expect(back[0]).toMatchObject({ caseId: 'case-1', z: 20, d: 1, label: findings[0]!.label });
    expect(back[0]!.x + back[0]!.w).toBeCloseTo(findings[0]!.shape.x1, 6);
    // No instance UID in the export.
    expect(JSON.stringify(sliceBoxRecords('case-1', findings))).not.toContain('1.2.3');
  });

  it('draws a box from the corners of its pixels', () => {
    // The whole first pixel: its corners are half a pixel around its centre (index 0).
    expect(boxCornersAsIndices({ kind: 'box2d', x0: 0, y0: 0, x1: 1, y1: 1 })).toEqual([
      [-0.5, -0.5],
      [0.5, -0.5],
      [-0.5, 0.5],
      [0.5, 0.5],
    ]);
  });
});

describe('pathology tiles and the seam merge', () => {
  const box = (x0: number, y0: number, x1: number, y1: number, score: number, labelIndex = 0) => ({
    shape: { kind: 'box2d' as const, x0, y0, x1, y1 },
    label: 'cell',
    labelIndex,
    score,
  });

  it('keeps one box for an object two tiles both see, the one not cut by its tile', () => {
    const region = { x0: 0, y0: 0, x1: 200, y1: 100 };
    const tiles = [
      // The left tile sees the object cut at its right edge (x = 120).
      { tile: { x0: 0, y0: 0, x1: 120, y1: 100 }, boxes: [box(90, 40, 120, 60, 0.9)] },
      // The right tile sees all of it.
      { tile: { x0: 80, y0: 0, x1: 200, y1: 100 }, boxes: [box(90, 40, 130, 60, 0.8), box(150, 10, 170, 30, 0.7)] },
    ];
    const merged = mergeTileBoxes(tiles, region, 0.5);
    expect(merged.map((b) => [b.shape.x0, b.shape.x1, b.score])).toEqual([
      [90, 130, 0.8],
      [150, 170, 0.7],
    ]);
    // Another class at the same place is another object; the same tile never merges with itself.
    expect(mergeTileBoxes([{ ...tiles[0]!, boxes: [box(90, 40, 120, 60, 0.9, 1)] }, tiles[1]!], region, 0.5)).toHaveLength(3);
    expect(mergeTileBoxes([{ tile: region, boxes: [box(10, 10, 30, 30, 0.9), box(12, 12, 30, 30, 0.8)] }], region, 0.5)).toHaveLength(2);
  });

  it('walks the tiles at the model µm/px and gives level-0 boxes within 1 px', async () => {
    const manifest = parsePathologyManifest(pathology()) as PathologyManifest;
    // One object at level 0 (slide 0.25 µm/px, model 0.5: a tile is 200 level-0 px).
    const obj = { x0: 180, y0: 60, x1: 260, y1: 120 };
    const scale = 0.5;
    const origins: number[][] = [];
    const out = await runTileInference({
      loader: {
        async readRegion(x, y, w, h, ow, oh) {
          origins.push([x, y, w, h]);
          return { rgba: new Uint8ClampedArray(ow * oh * 4).fill(255), width: ow, height: oh };
        },
      },
      manifest,
      roi: { x: 0, y: 0, width: 320, height: 200 },
      slideMpp: 0.25,
      runPatch: () => Promise.reject(new Error('not used')),
      async runPatchOutputs() {
        const [x, y] = origins[origins.length - 1]!;
        // The object as this tile sees it, cut to the tile (0..100 tile px).
        const c = (v: number) => Math.min(100, Math.max(0, v));
        const tx0 = c((obj.x0 - x!) * scale);
        const tx1 = c((obj.x1 - x!) * scale);
        const ty0 = c((obj.y0 - y!) * scale);
        const ty1 = c((obj.y1 - y!) * scale);
        const seen = tx1 > tx0 && ty1 > ty0;
        const b = seen ? [(tx0 + tx1) / 200, (ty0 + ty1) / 200, (tx1 - tx0) / 100, (ty1 - ty0) / 100] : [0.5, 0.5, 0.1, 0.1];
        return { dets: { data: Float32Array.from(b), dims: [1, 1, 4] }, labels: { data: Float32Array.from([seen ? 5 : -5]), dims: [1, 1, 1] } };
      },
    });
    // 160 × 100 px at the model µm/px: two 100 px patches, 60 apart, sharing 40.
    expect(origins.length).toBe(2);
    expect(out.patches).toHaveLength(1);
    const p = out.patches![0]!;
    expect(Math.abs(p.x - obj.x0)).toBeLessThan(1);
    expect(Math.abs(p.y - obj.y0)).toBeLessThan(1);
    expect(Math.abs(p.x + p.width - obj.x1)).toBeLessThan(1);
    expect(Math.abs(p.y + p.height - obj.y1)).toBeLessThan(1);
    // Drawn as an outline at the model µm/px (result pixels = level 0 × 0.5): the edge painted, the inside clear.
    expect(out.buffer[Math.round(30 * 0.5 + 1) * out.resultWidth + Math.round(180 * 0.5)]).toBe(255);
    expect(out.buffer[Math.round(60 * 0.5) * out.resultWidth + Math.round(200 * 0.5)]).toBe(0);
    expect(out.buffer[Math.round(90 * 0.5) * out.resultWidth + Math.round(220 * 0.5)]).toBe(255);
    const rows = slideBoxRecords('slide-1', out.patches!.map((q) => ({ shape: { kind: 'box2d', x0: q.x, y0: q.y, x1: q.x + q.width, y1: q.y + q.height }, label: 'cell', score: q.score })), 0.25);
    expect(parseBoxesJson(JSON.stringify(rows))[0]).toMatchObject({ caseId: 'slide-1', label: 'cell' });
    expect(rows[0]!.mpp).toBe(0.25);
  });
});

describe('boxes as locked viewer rectangles', () => {
  it('puts the corners on the image plane, half a pixel before the first pixel centre', async () => {
    const { boxAnnotations } = await import('../src/lib/ohif/bridge-core');
    const plane = {
      imagePositionPatient: [10, 20, 30] as [number, number, number],
      rowCosines: [1, 0, 0] as [number, number, number],
      columnCosines: [0, 1, 0] as [number, number, number],
      rowPixelSpacing: 2,
      columnPixelSpacing: 0.5,
      rows: 4,
      columns: 4,
      frameOfReferenceUID: '1.2.3',
    };
    const [a] = boxAnnotations([{ slice: 1, x0: 0, y0: 0, x1: 2, y1: 1, label: 'nodule 0.90' }], ['a', 'b'], (id) => (id === 'b' ? plane : undefined), (n) => `box-${n}`);
    expect(a).toMatchObject({ annotationUID: 'box-0', isLocked: true, metadata: { toolName: 'RectangleROI', referencedImageId: 'b', FrameOfReferenceUID: '1.2.3' } });
    const points = (a!.data as { handles: { points: number[][] } }).handles.points;
    // x 0 → column -0.5 → 10 - 0.25 mm; y 1 → row 0.5 → 20 + 1 mm.
    expect(points).toEqual([
      [9.75, 19, 30],
      [10.75, 19, 30],
      [9.75, 21, 30],
      [10.75, 21, 30],
    ]);
    // An image with no geometry (DX) is drawn on the plain pixel grid.
    const [flat] = boxAnnotations([{ slice: 0, x0: 1, y0: 1, x1: 2, y1: 2, label: 'x' }], ['a'], () => undefined, () => 'u');
    expect((flat!.data as { handles: { points: number[][] } }).handles.points[0]).toEqual([0.5, 0.5, 0]);
  });
});
