/**
 * Decoding of DETR-family detector outputs into boxes on the image.
 *
 * A DETR-family model (RF-DETR, DETR, Deformable DETR and their relatives)
 * gives, for each of Q queries, one box and one score per class:
 *   boxes   [1, Q, 4]  centre x, centre y, width, height, each 0..1 of the
 *                      model input (normalised cxcywh)
 *   logits  [1, Q, C]  raw class scores
 * There is no non-maximum suppression: the queries already compete in the model.
 *
 *   sigmoid  (RF-DETR, Deformable DETR): every class score through a sigmoid;
 *            the best `topK` query-and-class pairs over all Q × C, then those
 *            above `scoreThreshold`. One query can give two classes. This is
 *            rfdetr's decode_detections (rfdetr/export/_runtime/decode.py).
 *   softmax  (DETR): softmax over the classes, the last class is "no object"
 *            and is dropped; the best class of each query; the best `topK`
 *            queries, then those above `scoreThreshold`. This is the
 *            PostProcess of facebookresearch/detr.
 *
 * Ties go to the lower query (and class) index, as in rfdetr. Boxes are
 * mapped from the model input to the image with the preprocessing transform
 * (src/lib/boxes/preprocess.ts) and clipped to the image. Pure.
 */
import type { InputTransform } from './preprocess';

export interface DetrTensor {
  data: Float32Array;
  dims: readonly number[];
}

export type DetrActivation = 'sigmoid' | 'softmax';

export interface DetrDecodeSpec {
  activation: DetrActivation;
  scoreThreshold: number;
  topK: number;
}

/** One decoded box, in pixels of the image the model was run on (x right, y down, the image's top-left corner at 0, 0). */
export interface DecodedBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Class index in the model's output (the manifest's labels key). */
  label: number;
  score: number;
  /** The query the box came from. */
  query: number;
}

/** Output names exporters give the two tensors. */
const BOX_NAMES = ['dets', 'pred_boxes', 'boxes'];
const LOGIT_NAMES = ['labels', 'pred_logits', 'logits', 'scores'];

/**
 * Which outputs hold the boxes and the class scores: the names the manifest
 * gives, else the RF-DETR names (dets, labels), else the DETR names
 * (pred_boxes, logits / pred_logits). Shapes are checked; errors say what was found.
 */
export function findDetrOutputs(
  outputs: Record<string, { dims: readonly number[] }>,
  named?: { boxes: string; logits: string }
): { boxes: string; logits: string } {
  const have = Object.keys(outputs);
  const pick = (want: string | undefined, known: string[], what: string): string => {
    if (want !== undefined) {
      if (!(want in outputs)) throw new Error(`The model has no output named "${want}" (${what}). Its outputs are: ${have.join(', ')}.`);
      return want;
    }
    const found = known.find((n) => n in outputs);
    if (!found) {
      throw new Error(
        `The model has no output with the ${what} (looked for ${known.join(', ')}; it has ${have.join(', ')}). Name it in the manifest's "output.outputs".`
      );
    }
    return found;
  };
  const boxes = pick(named?.boxes, BOX_NAMES, 'boxes');
  const logits = pick(named?.logits, LOGIT_NAMES, 'class scores');
  checkShapes(outputs[boxes]!.dims, outputs[logits]!.dims);
  return { boxes, logits };
}

function checkShapes(b: readonly number[], l: readonly number[]): void {
  if (b.length !== 3 || b[2] !== 4) {
    throw new Error(`The boxes output is [${b.join(', ')}]; a DETR model gives [1, queries, 4]: 4 numbers per box.`);
  }
  if (l.length !== 3) {
    throw new Error(`The class scores output is [${l.join(', ')}]; a DETR model gives [1, queries, classes].`);
  }
  if (b[0] !== 1 || l[0] !== 1) throw new Error('The model must take and give one image at a time (batch size 1).');
  if (b[1] !== l[1]) throw new Error(`The model gives ${b[1]} boxes but ${l[1]} rows of class scores; they must match.`);
}

/** float32 sigmoid, rounded as rfdetr's NumPy decode rounds it (logits clipped to ±88). */
function sigmoid32(v: number): number {
  const x = Math.max(-88, Math.min(88, v));
  return Math.fround(1 / Math.fround(1 + Math.fround(Math.exp(Math.fround(-x)))));
}

export function decodeDetr(boxes: DetrTensor, logits: DetrTensor, spec: DetrDecodeSpec, transform: InputTransform): DecodedBox[] {
  checkShapes(boxes.dims, logits.dims);
  const Q = boxes.dims[1]!;
  const C = logits.dims[2]!;
  if (boxes.data.length !== Q * 4 || logits.data.length !== Q * C) throw new Error('The model outputs are shorter than their shapes say.');
  const topK = Math.max(0, Math.floor(spec.topK));

  // Candidates: (score, query, class), best first, ties to the lower flat index.
  let picked: { score: number; query: number; label: number }[];
  if (spec.activation === 'sigmoid') {
    const n = Q * C;
    const scores = new Float32Array(n);
    for (let i = 0; i < n; i++) scores[i] = sigmoid32(logits.data[i]!);
    picked = topIndices(scores, topK).map((i) => ({ score: scores[i]!, query: Math.floor(i / C), label: i % C }));
  } else {
    if (C < 2) throw new Error('Softmax decoding needs at least one class besides "no object".');
    const best = new Float64Array(Q);
    const bestLabel = new Int32Array(Q);
    for (let q = 0; q < Q; q++) {
      const row = q * C;
      let max = -Infinity;
      for (let c = 0; c < C; c++) max = Math.max(max, logits.data[row + c]!);
      let denom = 0;
      for (let c = 0; c < C; c++) denom += Math.exp(logits.data[row + c]! - max);
      let b = -Infinity;
      let bl = 0;
      for (let c = 0; c < C - 1; c++) {
        const p = Math.exp(logits.data[row + c]! - max) / denom;
        if (p > b) {
          b = p;
          bl = c;
        }
      }
      best[q] = b;
      bestLabel[q] = bl;
    }
    picked = topIndices(best, topK).map((q) => ({ score: best[q]!, query: q, label: bestLabel[q]! }));
  }

  const out: DecodedBox[] = [];
  for (const p of picked) {
    if (!(p.score > spec.scoreThreshold)) continue;
    const o = p.query * 4;
    const cx = boxes.data[o]!;
    const cy = boxes.data[o + 1]!;
    const w = boxes.data[o + 2]!;
    const h = boxes.data[o + 3]!;
    const [x0, y0] = inputToImage(transform, cx - w / 2, cy - h / 2);
    const [x1, y1] = inputToImage(transform, cx + w / 2, cy + h / 2);
    out.push({ x0, y0, x1, y1, label: p.label, score: p.score, query: p.query });
  }
  return out;
}

/** Indices of the `k` largest values, largest first, ties to the lower index (NaN counts as largest, as in rfdetr). */
function topIndices(values: ArrayLike<number>, k: number): number[] {
  const key = (i: number) => (Number.isNaN(values[i]!) ? Infinity : values[i]!);
  const idx = Array.from({ length: values.length }, (_, i) => i);
  idx.sort((a, b) => key(b) - key(a) || a - b);
  return idx.slice(0, k);
}

/** A point given as 0..1 of the model input → pixels of the image, clipped to the image. */
function inputToImage(t: InputTransform, nx: number, ny: number): [number, number] {
  const x = (nx * t.inputWidth - t.padX) / t.scaleX;
  const y = (ny * t.inputHeight - t.padY) / t.scaleY;
  return [Math.min(t.imageWidth, Math.max(0, x)), Math.min(t.imageHeight, Math.max(0, y))];
}
