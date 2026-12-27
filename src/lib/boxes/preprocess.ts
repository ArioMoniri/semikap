/**
 * The input of a 2D image detector: an image (a windowed slice, grey 0..1, or
 * an RGB tile) resized to the model's input size and normalised per channel.
 *
 *   stretch    each side resized to the input (RF-DETR's own resize)
 *   letterbox  one scale for both sides, the image centred, the rest 0
 *              (black) before normalisation
 *   fit        one scale for both sides, the image at the top left, the
 *              rest 0 after normalisation (mmdetection's keep-ratio resize
 *              and pad, as SOLO models are trained)
 *
 * The resize is bilinear with half-pixel centres and no antialiasing, as
 * torchvision's resize(antialias=False) that RF-DETR's predict() and export
 * use. `InputTransform` maps boxes back (src/lib/boxes/detr.ts). Pure.
 */

export const IMAGENET_MEAN: readonly [number, number, number] = [0.485, 0.456, 0.406];
export const IMAGENET_STD: readonly [number, number, number] = [0.229, 0.224, 0.225];

export type ResizeMode = 'stretch' | 'letterbox' | 'fit';

/** How image pixels sit in the model input: input = image × scale + pad. */
export interface InputTransform {
  imageWidth: number;
  imageHeight: number;
  inputWidth: number;
  inputHeight: number;
  scaleX: number;
  scaleY: number;
  padX: number;
  padY: number;
  /** The padding is 0 after normalisation (fit), not black before it. */
  padNormalised?: boolean;
}

export function inputTransform(
  image: { width: number; height: number },
  input: { width: number; height: number },
  mode: ResizeMode
): InputTransform {
  const base = { imageWidth: image.width, imageHeight: image.height, inputWidth: input.width, inputHeight: input.height };
  if (mode === 'stretch') return { ...base, scaleX: input.width / image.width, scaleY: input.height / image.height, padX: 0, padY: 0 };
  const s = Math.min(input.width / image.width, input.height / image.height);
  if (mode === 'fit') return { ...base, scaleX: s, scaleY: s, padX: 0, padY: 0, padNormalised: true };
  return { ...base, scaleX: s, scaleY: s, padX: (input.width - image.width * s) / 2, padY: (input.height - image.height * s) / 2 };
}

/** A grey image (0..1, one value per pixel, rows top to bottom) or an RGB image (0..1, three planes). */
export type DetectorImage =
  | { grey: Float32Array; width: number; height: number }
  | { rgb: [Float32Array, Float32Array, Float32Array]; width: number; height: number };

/** The model input, [3, inputHeight, inputWidth] flattened (CHW), normalised with `mean` and `std`. */
export function imageToInput(
  image: DetectorImage,
  t: InputTransform,
  mean: readonly number[] = IMAGENET_MEAN,
  std: readonly number[] = IMAGENET_STD
): Float32Array {
  const W = t.inputWidth;
  const H = t.inputHeight;
  const out = new Float32Array(3 * W * H);
  // Part of the input the image covers (all of it for stretch).
  const dw = Math.round(image.width * t.scaleX);
  const dh = Math.round(image.height * t.scaleY);
  const ox = Math.round(t.padX);
  const oy = Math.round(t.padY);
  const planes = 'grey' in image ? [image.grey, image.grey, image.grey] : image.rgb;
  const done: Float32Array[] = [];
  for (let c = 0; c < 3; c++) {
    const src = planes[c]!;
    // A grey image is resized once and copied.
    const resized = c > 0 && src === planes[0] ? done[0]! : resizeBilinear(src, image.width, image.height, dw, dh);
    done.push(resized);
    const m = mean[c]!;
    const s = std[c]!;
    const plane = c * W * H;
    out.fill(t.padNormalised ? 0 : (0 - m) / s, plane, plane + W * H);
    for (let y = 0; y < dh; y++) {
      const row = plane + (y + oy) * W + ox;
      for (let x = 0; x < dw; x++) out[row + x] = (resized[y * dw + x]! - m) / s;
    }
  }
  return out;
}

/** Bilinear resize, half-pixel centres, no antialiasing (torch's interpolate, align_corners=False). */
function resizeBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (sw === dw && sh === dh) return src;
  const out = new Float32Array(dw * dh);
  const fx = sw / dw;
  const fy = sh / dh;
  const x0s = new Int32Array(dw);
  const x1s = new Int32Array(dw);
  const lx = new Float32Array(dw);
  for (let x = 0; x < dw; x++) {
    const sx = Math.max(0, (x + 0.5) * fx - 0.5);
    const x0 = Math.min(Math.floor(sx), sw - 1);
    x0s[x] = x0;
    x1s[x] = Math.min(x0 + 1, sw - 1);
    lx[x] = sx - x0;
  }
  for (let y = 0; y < dh; y++) {
    const sy = Math.max(0, (y + 0.5) * fy - 0.5);
    const y0 = Math.min(Math.floor(sy), sh - 1);
    const y1 = Math.min(y0 + 1, sh - 1);
    const ly = sy - y0;
    const r0 = y0 * sw;
    const r1 = y1 * sw;
    for (let x = 0; x < dw; x++) {
      const a = src[r0 + x0s[x]!]!;
      const b = src[r0 + x1s[x]!]!;
      const c = src[r1 + x0s[x]!]!;
      const d = src[r1 + x1s[x]!]!;
      const l = lx[x]!;
      out[y * dw + x] = (1 - ly) * ((1 - l) * a + l * b) + ly * ((1 - l) * c + l * d);
    }
  }
  return out;
}
