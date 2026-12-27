/**
 * The SOLO-family decoder against mmdetection 3.3.0's own post-processing, on
 * the outputs of three real models (SOLO, Decoupled SOLO, SOLOv2; ResNet-50
 * FPN, COCO, Apache-2.0) run on the real CPTAC H&E example, fitted to a
 * 192 × 96 input. tests/fixtures/solo/ holds the outputs and what mmdet's
 * predict_by_feat and mask_matrix_nms made of them
 * (scripts/build_solo_reference.py); no weights are in the repository.
 *
 * COCO classes mean nothing on a slide: what is checked is that the same
 * numbers give the same instances, in the same order, the same scores, and
 * masks on the 2560 × 1024 image with an IoU of at least 0.99.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkSoloOutputs, decodeSolo, matrixNms, maskNms, type SoloDecodeSpec, type SoloDecoder, type SoloTensor } from '../src/lib/instances/solo';
import { inputTransform } from '../src/lib/boxes/preprocess';

const DIR = 'tests/fixtures/solo';
interface RefInstance {
  label: number;
  score: number;
  area: number;
  bbox: [number, number, number, number];
  rle: string;
}
interface RefOutput {
  file: string;
  dims: number[];
  layout: 'dense' | 'sparse' | 'channels' | 'cells';
  fill?: number;
  count?: number;
  indexFile?: string;
  channels?: number[];
  cells?: number[];
}
const REF = JSON.parse(readFileSync(`${DIR}/solo-reference.json`, 'utf8')) as {
  input: { size: [number, number]; imageShape: [number, number]; oriShape: [number, number] };
  testCfg: { nms_pre: number; score_thr: number; mask_thr: number; filter_thr: number; sigma: number; max_per_img: number };
  grids: number[];
  strides: number[];
  variants: Record<SoloDecoder, { outputs: Record<string, RefOutput>; instances: RefInstance[] }>;
  postProcessed: { masks: { file: string; dims: number[] }; scores: number[]; labels: number[]; instances: RefInstance[] };
};

/** IEEE half → number. */
function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const f = h & 0x3ff;
  if (e === 0) return s * 2 ** -14 * (f / 1024);
  if (e === 31) return f ? NaN : s * Infinity;
  return s * 2 ** (e - 15) * (1 + f / 1024);
}
function f16(file: string): Float32Array {
  const b = readFileSync(`${DIR}/${file}`);
  const out = new Float32Array(b.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = half(b.readUInt16LE(i * 2));
  return out;
}

/** The stored tensors, back to their full shape. */
function tensors(variant: SoloDecoder): Record<string, SoloTensor> {
  const out: Record<string, SoloTensor> = {};
  for (const [name, o] of Object.entries(REF.variants[variant].outputs)) {
    const size = o.dims.reduce((a, b) => a * b, 1);
    const data = new Float32Array(size);
    const v = f16(o.file);
    if (o.layout === 'dense') data.set(v);
    else if (o.layout === 'sparse') {
      data.fill(o.fill!);
      const b = readFileSync(`${DIR}/${o.indexFile}`);
      for (let i = 0; i < o.count!; i++) data[b.readInt32LE(i * 4)] = v[i]!;
    } else if (o.layout === 'channels') {
      const per = o.dims[2]! * o.dims[3]!;
      o.channels!.forEach((c, i) => data.set(v.subarray(i * per, (i + 1) * per), c * per));
    } else {
      // cells: one kernel of E values per cell, for the cells listed.
      const E = o.dims[1]!;
      const plane = o.dims[2]! * o.dims[3]!;
      o.cells!.forEach((cell, i) => {
        for (let e = 0; e < E; e++) data[e * plane + cell] = v[i * E + e]!;
      });
    }
    out[name] = { data, dims: o.dims };
  }
  return out;
}

/** A reference mask (column-major run lengths of the mask cropped to its box) as a set of image pixel indices. */
function refPixels(r: RefInstance, width: number): Set<number> {
  const bytes = Buffer.from(r.rle, 'base64');
  const runs: number[] = [];
  for (let i = 0, n = 0, shift = 0; i < bytes.length; i++) {
    n |= (bytes[i]! & 0x7f) << shift;
    if (bytes[i]! & 0x80) shift += 7;
    else {
      runs.push(n);
      n = 0;
      shift = 0;
    }
  }
  const [x0, y0, x1, y1] = r.bbox;
  const h = y1 - y0;
  const set = new Set<number>();
  let p = 0;
  runs.forEach((len, k) => {
    if (k % 2 === 1) for (let q = p; q < p + len; q++) set.add((y0 + (q % h)) * width + x0 + Math.floor(q / h));
    p += len;
  });
  expect(set.size).toBe(r.area);
  return set;
}

function expectSameInstances(got: ReturnType<typeof decodeSolo>, want: RefInstance[], width: number) {
  expect(got.map((g) => g.label)).toEqual(want.map((w) => w.label));
  got.forEach((g, i) => {
    const w = want[i]!;
    expect(Math.abs(g.score - w.score)).toBeLessThan(1e-6);
    const ref = refPixels(w, width);
    let inter = 0;
    let area = 0;
    const mw = g.x1 - g.x0;
    for (let y = 0; y < g.y1 - g.y0; y++) {
      for (let x = 0; x < mw; x++) {
        if (!g.mask[y * mw + x]) continue;
        area++;
        if (ref.has((y + g.y0) * width + x + g.x0)) inter++;
      }
    }
    const iou = inter / (area + ref.size - inter);
    expect(iou, `instance ${i} (class ${w.label})`).toBeGreaterThanOrEqual(0.99);
  });
}

const [IW, IH] = [REF.input.oriShape[1], REF.input.oriShape[0]];
const transform = inputTransform({ width: IW, height: IH }, { width: REF.input.size[0], height: REF.input.size[1] }, 'fit');
const spec = (decoder: SoloDecoder, exp: SoloDecodeSpec['export'] = 'raw-heads'): SoloDecodeSpec => ({
  decoder,
  export: exp,
  scoreThreshold: REF.testCfg.score_thr,
  maskThreshold: REF.testCfg.mask_thr,
  maxInstances: REF.testCfg.max_per_img,
  nms: { type: 'matrix', kernel: 'gaussian', sigma: REF.testCfg.sigma, preTopK: REF.testCfg.nms_pre, filterThreshold: REF.testCfg.filter_thr },
  grids: REF.grids,
  strides: REF.strides,
});

describe('SOLO decoding on real models, against mmdetection', () => {
  it('fits the slide into the input the way mmdet does: 192 × 77 at the top, padding below', () => {
    expect(transform).toMatchObject({ scaleX: 0.075, scaleY: 0.075, padX: 0, padY: 0 });
    expect(Math.round(IH * transform.scaleY)).toBe(REF.input.imageShape[0]);
  });

  for (const decoder of ['solo', 'decoupled-solo', 'solov2'] as const) {
    it(`${decoder}: the instances, scores and order of mmdet, masks IoU ≥ 0.99 on the image`, () => {
      const want = REF.variants[decoder].instances;
      expect(want.length).toBeGreaterThan(5);
      expectSameInstances(decodeSolo(tensors(decoder), spec(decoder), transform), want, IW);
    });
  }

  it('post-processed layout: masks at the input, cut and resized to the image', () => {
    const p = REF.postProcessed;
    const b = readFileSync(`${DIR}/${p.masks.file}`);
    const masks = Float32Array.from(b, (v) => v / 255);
    const out = decodeSolo(
      {
        masks: { data: masks, dims: p.masks.dims },
        scores: { data: Float32Array.from(p.scores), dims: [1, p.scores.length] },
        labels: { data: Float32Array.from(p.labels), dims: [1, p.labels.length] },
      },
      // The graph's scores are final (after Matrix NMS): keep all of them here.
      { ...spec('solo', 'post-processed'), scoreThreshold: 0 },
      transform
    );
    expectSameInstances(out, p.instances, IW);
  });

  it('refuses outputs that are not the declared layout, and lists what the model has', () => {
    const t = tensors('solov2');
    expect(() => checkSoloOutputs(t, spec('solo'))).toThrow(/not the solo raw-heads layout.*missing mask_preds_0.*kernel_preds_0/);
    expect(() => checkSoloOutputs({ dets: { dims: [1, 100, 5] } }, spec('solov2', 'post-processed'))).toThrow(/missing masks, scores, labels.*dets/);
    const bad = { ...t, cls_preds_2: { data: new Float32Array(0), dims: [1, 80, 20, 20] } };
    expect(() => checkSoloOutputs(bad, spec('solov2'))).toThrow(/cls_preds_2 is \[1, 80, 20, 20\].*\[1, classes, 24, 24\]/);
  });
});

describe('instance NMS on hand-made masks', () => {
  // Three 1 × 10 masks of one class: B overlaps A by 4 of 6 (IoU 0.5), C is apart.
  const m = (from: number, to: number) => Uint8Array.from({ length: 10 }, (_, i) => (i >= from && i < to ? 1 : 0));
  const items = [
    { c: { label: 0 }, bin: m(0, 5), area: 5, score: 0.9 },
    { c: { label: 0 }, bin: m(1, 6), area: 5, score: 0.8 },
    { c: { label: 0 }, bin: m(7, 10), area: 3, score: 0.7 },
    { c: { label: 1 }, bin: m(0, 5), area: 5, score: 0.6 },
  ];
  it('Matrix NMS decays B by exp(-2 × (4/6)²), leaves C and the other class', () => {
    const out = matrixNms(items, { type: 'matrix', kernel: 'gaussian', sigma: 2, preTopK: 0, filterThreshold: 0 }, 0);
    expect(out.map((o) => o.i)).toEqual([0, 2, 3, 1]);
    expect(out[3]!.score).toBeCloseTo(0.8 * Math.exp(-2 * (4 / 6) ** 2), 6);
    const linear = matrixNms(items, { type: 'matrix', kernel: 'linear', sigma: 2, preTopK: 0, filterThreshold: 0.3 }, 0);
    // Linear decay 1 - 4/6: 0.8 × 1/3 = 0.267, under the filter.
    expect(linear.map((o) => o.i)).toEqual([0, 2, 3]);
  });
  it('the original mask NMS drops B at IoU 0.5 and keeps it at 0.7', () => {
    expect(maskNms(items, { type: 'mask', iou: 0.5, preTopK: 0 }, 0).map((o) => o.i)).toEqual([0, 2, 3]);
    expect(maskNms(items, { type: 'mask', iou: 0.7, preTopK: 0 }, 0).map((o) => o.i)).toEqual([0, 1, 2, 3]);
  });
});
