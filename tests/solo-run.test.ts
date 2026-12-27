/**
 * SOLO-family models end to end without a runtime: the manifests, a run over
 * an image (the real H&E example, with the saved outputs of the real SOLOv2,
 * tests/solo.test.ts), the findings in the canonical mask format, the label
 * map the viewer gets (one segment per instance), and the pathology tile walk
 * with its seam merge and outlines.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../src/lib/inference/manifest';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import { runSliceInstances } from '../src/lib/instances/slice-run';
import { decodeSolo } from '../src/lib/instances/solo';
import { inputTransform } from '../src/lib/boxes/preprocess';
import { instanceLabelmap, maskRle, rleMask } from '../src/lib/boxes/coords';
import { runTileInference } from '../src/lib/pathology/tile-inference';
import { decodeRasterImage } from '../src/lib/pathology/tilesources/raster';
import type { PathologyManifest } from '../src/types';

const COCO = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [i, `class ${i}`]));
const radiology = (output: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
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
    labels: COCO,
    scoreThreshold: 0.03,
    nms: { type: 'matrix', filterThreshold: 0.02 },
    ...output,
  },
  ...over,
});

describe('instance segmentation manifests', () => {
  it('reads one with mmdetection defaults, fit resize for SOLO', () => {
    const m = parseManifest(radiology());
    expect(m.inference).toMatchObject({ type: 'slice', inputSize: [192, 96], resize: 'fit' });
    expect(m.output).toMatchObject({
      type: 'instance-segmentation',
      decoder: 'solov2',
      export: 'raw-heads',
      maskThreshold: 0.5,
      maxInstances: 100,
      nms: { type: 'matrix', kernel: 'gaussian', sigma: 2, preTopK: 500, filterThreshold: 0.02 },
      grids: [40, 36, 24, 16, 12],
      strides: [8, 8, 16, 32, 32],
    });
  });

  it('refuses an unknown decoder, layout or NMS, field by field', () => {
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ decoder: 'yolact' }, /"output.decoder" must be one of solo\|decoupled-solo\|solov2/],
      [{ export: 'mmdeploy' }, /"output.export" must be "raw-heads".*or "post-processed".*Other ONNX layouts are not read/],
      [{ nms: { type: 'soft' } }, /"output.nms.type"/],
      [{ nms: { type: 'matrix', kernel: 'box' } }, /"output.nms.kernel"/],
      [{ grids: [40, 36], strides: [8] }, /one entry per level/],
      [{ maskThreshold: 2 }, /"output.maskThreshold"/],
    ];
    for (const [out, msg] of bad) expect(() => parseManifest(radiology(out)), String(msg)).toThrow(msg);
    const p = parsePathologyManifest({
      name: 'Nuclei',
      version: '1',
      license: 'Apache-2.0',
      mpp: 0.5,
      patch: [192, 96],
      stride: [160, 96],
      channelOrder: 'rgb',
      normalization: { type: 'imagenet', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
      output: { type: 'instance-segmentation', decoder: 'solo', export: 'post-processed', labels: { 0: 'nucleus' } },
    });
    expect(p.output).toMatchObject({ type: 'instance-segmentation', decoder: 'solo', export: 'post-processed', mergeOverlap: 0.5 });
  });
});

describe('SOLOv2 on the real H&E example', () => {
  it('gives the instances as mask findings on the image, and a label map with one segment each, the better kept where two overlap', async () => {
    // The saved SOLOv2 outputs (tests/solo.test.ts reads them the same way).
    const ref = JSON.parse(readFileSync('tests/fixtures/solo/solo-reference.json', 'utf8'));
    const { tensors } = await import('./solo-fixtures');
    const image = await decodeRasterImage(new Uint8Array(readFileSync('examples/pathology/colon_he_cptac_coad.jpg')), 'jpeg', 'example');
    const grey = new Float32Array(image.width * image.height);
    for (let i = 0; i < grey.length; i++) grey[i] = image.rgba[i * 4 + 1]!;
    const manifest = parseManifest(radiology());
    let shape: number[] = [];
    const found = await runSliceInstances({
      voxels: grey,
      dims: [image.width, image.height, 1],
      manifest,
      model: { name: 'SOLOv2 R50', version: '3.3.0', sha256: 'a'.repeat(64) },
      sopInstanceUids: ['1.2.3'],
      async run(_input, dims) {
        shape = dims;
        return tensors('solov2');
      },
    });
    expect(shape).toEqual([1, 3, 96, 192]);
    const want = ref.variants.solov2.instances as { label: number; score: number; area: number; bbox: number[] }[];
    expect(found.map((f) => f.labelIndex)).toEqual(want.map((w) => w.label));
    found.forEach((f, i) => {
      expect(f.image).toEqual({ kind: 'dicom-instance', sopInstanceUid: '1.2.3' });
      expect(f.shape.kind).toBe('mask');
      const b = f.shape.bbox;
      expect(b.x0).toBeLessThan(b.x1);
      expect(f.shape.rle.size).toEqual([b.y1 - b.y0, b.x1 - b.x0]);
      // The bbox is the mask's: within a pixel of mmdet's.
      want[i]!.bbox.forEach((v, j) => expect(Math.abs([b.x0, b.y0, b.x1, b.y1][j]! - v)).toBeLessThanOrEqual(1));
    });
    const W = image.width;
    const labels = instanceLabelmap(found, [W, image.height, 1]);
    // Segment n + 1 holds instance n's pixels that no better instance holds.
    const taken = new Uint8Array(labels.length);
    const inMapOf = new Map<number, number>();
    for (const v of labels) inMapOf.set(v, (inMapOf.get(v) ?? 0) + 1);
    found.forEach((f, n) => {
      const b = f.shape.bbox;
      const [mh, mw] = f.shape.rle.size;
      const m = rleMask(f.shape.rle.counts, mw, mh);
      let own = 0;
      for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) {
        const i = (b.y0 + y) * W + b.x0 + x;
        if (m[y * mw + x] && !taken[i]) {
          taken[i] = 1;
          own++;
        }
      }
      expect(inMapOf.get(n + 1) ?? 0, `instance ${n}`).toBe(own);
    });
  }, 60_000);

  it('keeps masks as COCO run lengths of the crop', () => {
    const m = Uint8Array.from([0, 1, 1, 0, 1, 0]); // 3 × 2, row-major
    const counts = maskRle(m, 3, 2);
    // Column by column: [0, 0], [1, 1], [1, 0] → two 0s, three 1s, one 0.
    expect(counts).toEqual([2, 3, 1]);
    expect([...rleMask(counts, 3, 2)]).toEqual([...m]);
  });
});

describe('instances on pathology tiles', () => {
  it('two patches that both see one nucleus give one instance, drawn as an outline', async () => {
    const manifest = parsePathologyManifest({
      name: 'Nuclei',
      version: '1',
      license: 'Apache-2.0',
      mpp: 0.5,
      patch: [64, 32],
      stride: [40, 32],
      channelOrder: 'rgb',
      normalization: { type: 'imagenet', mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225] },
      output: { type: 'instance-segmentation', decoder: 'solo', export: 'post-processed', labels: { 0: 'nucleus' }, scoreThreshold: 0.1 },
    }) as PathologyManifest;
    // One object at the model µm/px, result pixels x 56..68, y 10..20 (level 0 at 0.25 µm/px: twice that).
    const obj = { x0: 56, y0: 10, x1: 68, y1: 20 };
    const origins: [number, number][] = [];
    const out = await runTileInference({
      loader: {
        async readRegion(x, y, _w, _h, ow, oh) {
          origins.push([x, y]);
          return { rgba: new Uint8ClampedArray(ow * oh * 4).fill(255), width: ow, height: oh };
        },
      },
      manifest,
      roi: { x: 0, y: 0, width: 208, height: 64 },
      slideMpp: 0.25,
      runPatch: () => Promise.reject(new Error('not used')),
      async runPatchOutputs() {
        const [x] = origins[origins.length - 1]!;
        const ox = x * 0.5;
        const masks = new Float32Array(64 * 32);
        for (let yy = obj.y0; yy < obj.y1; yy++) for (let xx = obj.x0; xx < obj.x1; xx++) if (xx - ox >= 0 && xx - ox < 64) masks[yy * 64 + (xx - ox)] = 0.9;
        const seen = masks.some((v) => v > 0);
        return {
          masks: { data: masks, dims: [1, 1, 32, 64] },
          scores: { data: Float32Array.from([seen ? (ox === 0 ? 0.8 : 0.7) : 0]), dims: [1, 1] },
          labels: { data: Float32Array.from([0]), dims: [1, 1] },
        };
      },
    });
    // 104 × 32 px at the model µm/px: patches at 0 and 40 (both see the object, the first cut at its edge, x 64).
    expect(origins.map((o) => o[0])).toEqual([0, 80]);
    expect(out.kind).toBe('instance-segmentation');
    expect(out.instances).toHaveLength(1);
    const inst = out.instances![0]!;
    // The patch that saw it whole is kept, in level-0 pixels.
    expect([inst.x0, inst.y0, inst.x1, inst.y1]).toEqual([112, 20, 136, 40]);
    expect(inst.score).toBeCloseTo(0.7, 6);
    expect(inst.mask.width * inst.mask.height).toBe(12 * 10);
    expect(rleMask(inst.mask.counts, inst.mask.width, inst.mask.height).every((v) => v === 1)).toBe(true);
    // Outline only: the edge painted, the inside clear.
    expect(out.buffer[10 * out.resultWidth + 56]).toBe(0);
    expect(out.buffer[15 * out.resultWidth + 62]).toBe(255);
    expect(out.patches).toEqual([{ x: 112, y: 20, width: 24, height: 20, label: 0, score: inst.score }]);
  });

  it('decodes the post-processed layout through the same transform as raw heads', () => {
    const t = inputTransform({ width: 64, height: 32 }, { width: 64, height: 32 }, 'fit');
    const masks = new Float32Array(64 * 32);
    masks[5 * 64 + 7] = 1;
    const got = decodeSolo(
      { masks: { data: masks, dims: [1, 1, 32, 64] }, scores: { data: Float32Array.from([0.9]), dims: [1, 1] }, labels: { data: Float32Array.from([2]), dims: [1, 1] } },
      { decoder: 'solov2', export: 'post-processed', scoreThreshold: 0.1, maskThreshold: 0.5, maxInstances: 10, nms: { type: 'mask', iou: 0.5, preTopK: 0 }, grids: [], strides: [] },
      t
    );
    expect(got).toEqual([{ label: 2, score: Math.fround(0.9), x0: 7, y0: 5, x1: 8, y1: 6, mask: Uint8Array.from([1]) }]);
  });
});
