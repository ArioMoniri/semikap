/**
 * The DETR box decoder and the slice preprocessing against the official
 * RF-DETR code, on the outputs of a real RF-DETR Nano ONNX model (COCO
 * weights, Apache-2.0) run on two real public images: the CPTAC H&E example
 * and slice 20 of the chest CT. tests/fixtures/rfdetr/ holds the raw outputs
 * and what rfdetr 1.14.1's decode_detections made of them; the model itself is
 * not in the repository (scripts/build_rfdetr_reference.py says how to make it).
 *
 * The COCO model knows no tissue or anatomy, so its classes mean nothing on
 * these images; what is checked is that the same numbers give the same boxes.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeDetr, findDetrOutputs, type DetrTensor } from '../src/lib/boxes/detr';
import { imageToInput, inputTransform } from '../src/lib/boxes/preprocess';
import { readNifti } from '../src/lib/ohif/volume-readers';

const DIR = 'tests/fixtures/rfdetr';
interface RefBox {
  query: number;
  label: number;
  score: number;
  xyxy: [number, number, number, number];
}
interface RefSetting {
  threshold: number;
  topK: number;
  boxes: RefBox[];
}
interface RefImage {
  imageSize: [number, number];
  dets: number[];
  labels: number[];
  inputMean: number;
  inputSamples: [number, number, number, number][];
  sigmoid: RefSetting[];
  softmax: RefSetting[];
}
const REF = JSON.parse(readFileSync(`${DIR}/rfdetr-reference.json`, 'utf8')) as {
  model: { input: { shape: number[] }; outputs: string[] };
  images: Record<'he' | 'ct', RefImage>;
};

function tensor(file: string, dims: number[]): DetrTensor {
  const b = readFileSync(`${DIR}/${file}`);
  const data = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  return { data, dims: [1, ...dims] };
}

function expectSame(got: ReturnType<typeof decodeDetr>, want: RefBox[]) {
  expect(got.map((b) => [b.query, b.label])).toEqual(want.map((b) => [b.query, b.label]));
  got.forEach((b, i) => {
    const w = want[i]!;
    expect(b.score).toBeCloseTo(w.score, 6);
    expect(b.x0).toBeCloseTo(w.xyxy[0], 2);
    expect(b.y0).toBeCloseTo(w.xyxy[1], 2);
    expect(b.x1).toBeCloseTo(w.xyxy[2], 2);
    expect(b.y1).toBeCloseTo(w.xyxy[3], 2);
  });
}

describe('decodeDetr on a real RF-DETR model', () => {
  for (const key of ['he', 'ct'] as const) {
    const img = REF.images[key];
    const boxes = tensor(`${key}.dets.f32`, img.dets);
    const logits = tensor(`${key}.labels.f32`, img.labels);
    const [width, height] = img.imageSize;
    const t = inputTransform({ width, height }, { width: 384, height: 384 }, 'stretch');

    for (const s of img.sigmoid) {
      it(`${key}: sigmoid, top ${s.topK}, threshold ${s.threshold} gives rfdetr's ${s.boxes.length} boxes`, () => {
        const got = decodeDetr(boxes, logits, { activation: 'sigmoid', scoreThreshold: s.threshold, topK: s.topK }, t);
        expectSame(got, s.boxes);
      });
    }
    for (const s of img.softmax) {
      it(`${key}: softmax with a no-object class, top ${s.topK}, threshold ${s.threshold}`, () => {
        const got = decodeDetr(boxes, logits, { activation: 'softmax', scoreThreshold: s.threshold, topK: s.topK }, t);
        expectSame(got, s.boxes);
      });
    }
  }

  it('finds the outputs by their RF-DETR names, and by the DETR names', () => {
    const d = { dims: [1, 300, 4] };
    const l = { dims: [1, 300, 91] };
    expect(findDetrOutputs({ dets: d, labels: l })).toEqual({ boxes: 'dets', logits: 'labels' });
    expect(findDetrOutputs({ logits: l, pred_boxes: d })).toEqual({ boxes: 'pred_boxes', logits: 'logits' });
    expect(findDetrOutputs({ a: d, b: l }, { boxes: 'a', logits: 'b' })).toEqual({ boxes: 'a', logits: 'b' });
  });

  it('says plainly what is wrong with outputs of the wrong shape', () => {
    expect(() => findDetrOutputs({ dets: { dims: [1, 300, 4] } })).toThrow(/class scores/);
    expect(() => findDetrOutputs({ dets: { dims: [1, 300, 5] }, labels: { dims: [1, 300, 91] } })).toThrow(/\[1, 300, 5\].*4 numbers/);
    expect(() => findDetrOutputs({ dets: { dims: [1, 300, 4] }, labels: { dims: [1, 200, 91] } })).toThrow(/300 boxes but 200/);
    expect(() => findDetrOutputs({ x: { dims: [1, 300, 4] }, y: { dims: [1, 300, 91] } }, { boxes: 'dets', logits: 'labels' })).toThrow(
      /no output named "dets".*x, y/
    );
    const t = inputTransform({ width: 10, height: 10 }, { width: 384, height: 384 }, 'stretch');
    expect(() =>
      decodeDetr({ data: new Float32Array(8), dims: [2, 1, 4] }, { data: new Float32Array(4), dims: [2, 1, 2] }, { activation: 'sigmoid', scoreThreshold: 0.3, topK: 10 }, t)
    ).toThrow(/one image at a time/);
  });
});

describe('slice preprocessing matches RF-DETR', () => {
  it('chest CT slice 20, soft-tissue window, resized to 384 the way rfdetr resizes', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    const [w, h] = [vol.dims[0], vol.dims[1]];
    const grey = new Float32Array(w * h);
    const lo = 40 - 200;
    for (let i = 0; i < grey.length; i++) grey[i] = Math.min(1, Math.max(0, (Number(vol.voxels[20 * w * h + i]) - lo) / 400));
    const ref = REF.images.ct;
    const t = inputTransform({ width: w, height: h }, { width: 384, height: 384 }, 'stretch');
    const input = imageToInput({ grey, width: w, height: h }, t);
    expect(input.length).toBe(3 * 384 * 384);
    for (const [c, y, x, v] of ref.inputSamples) expect(input[c * 384 * 384 + y * 384 + x]).toBeCloseTo(v, 4);
    let sum = 0;
    for (const v of input) sum += v;
    expect(sum / input.length).toBeCloseTo(ref.inputMean, 4);
  });

  it('letterbox keeps the aspect ratio and maps boxes back onto the image', () => {
    const t = inputTransform({ width: 200, height: 100 }, { width: 400, height: 400 }, 'letterbox');
    // Scale 2, the 200 × 400 strip centred: 100 px above and below.
    expect(t).toMatchObject({ scaleX: 2, scaleY: 2, padX: 0, padY: 100 });
    const box = { cx: 0.5, cy: 0.5, w: 0.5, h: 0.25 };
    const boxes = { data: Float32Array.from([box.cx, box.cy, box.w, box.h]), dims: [1, 1, 4] };
    const logits = { data: Float32Array.from([10]), dims: [1, 1, 1] };
    const [b] = decodeDetr(boxes, logits, { activation: 'sigmoid', scoreThreshold: 0.3, topK: 1 }, t);
    // Input box 100..300 × 150..250 → image 50..150 × 25..75.
    expect([b!.x0, b!.y0, b!.x1, b!.y1]).toEqual([50, 25, 150, 75]);
  });
});
