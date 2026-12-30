/**
 * The blur test of the slide-QC evaluation (#288 E7): blurred copies of
 * regions of the example slide, made by a declared method, so the QC
 * reference's flags are known by construction. Used by
 * tests/pathology.slide-qc.test.ts (which pins the copies' SHA-256 in the
 * fixture's slide list) and by e2e/study-slide-qc.spec.ts (which opens one).
 * Nothing here is committed as an image: the copies are made when a test runs.
 *
 * The method (tests/fixtures/pathology-qc/README.md):
 * 1. Decode examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD via NCI
 *    IDC, CC BY 4.0) with jpeg-js to RGBA.
 * 2. Crop the slide's window, 1280 × 768 px, at its offset.
 * 3. On each listed tile (256 × 256 px, on a grid from the window's top-left
 *    corner), a Gaussian blur of σ = 4 px of the unblurred window: a
 *    separable kernel of radius ceil(3σ) = 12, weights exp(−d²/2σ²)
 *    normalised to sum 1, horizontal then vertical, edges of the window
 *    clamped (so a tile's border reads its unblurred neighbours), each
 *    channel rounded to the nearest integer after each pass. Only the tile's
 *    pixels change. Alpha stays 255.
 * 4. Encode with jpeg-js at quality 90.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import jpeg from 'jpeg-js';

export const QC_SOURCE = 'examples/pathology/colon_he_cptac_coad.jpg';
export const QC_TILE = 256;
export const QC_SIGMA = 4;
export const QC_WINDOW = { w: 1280, h: 768 } as const;
const QC_QUALITY = 90;

/** One slide of the QC study: its window of the example section and the tiles blurred on it (column, row of the window's tile grid). */
export interface QcSlideSpec {
  slideId: string;
  offset: { x: number; y: number };
  blurred: readonly (readonly [number, number])[];
}

export const QC_SLIDES: readonly QcSlideSpec[] = [
  { slideId: 'SL-0301', offset: { x: 1024, y: 0 }, blurred: [[1, 1], [2, 2], [4, 1]] },
  { slideId: 'SL-0302', offset: { x: 1280, y: 0 }, blurred: [] },
  { slideId: 'SL-0303', offset: { x: 768, y: 256 }, blurred: [[2, 1]] },
  { slideId: 'SL-0304', offset: { x: 1024, y: 256 }, blurred: [[0, 0], [3, 2]] },
  { slideId: 'SL-0305', offset: { x: 1280, y: 256 }, blurred: [] },
  { slideId: 'SL-0306', offset: { x: 512, y: 256 }, blurred: [[2, 0], [4, 1]] },
  { slideId: 'SL-0307', offset: { x: 768, y: 0 }, blurred: [] },
  { slideId: 'SL-0308', offset: { x: 512, y: 0 }, blurred: [] },
];

export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

let source: Rgba | null = null;

/** The example section, decoded once. */
export function exampleSection(): Rgba {
  if (!source) {
    const d = jpeg.decode(readFileSync(QC_SOURCE), { useTArray: true, formatAsRGBA: true });
    source = { width: d.width, height: d.height, data: new Uint8Array(d.data) };
  }
  return source;
}

/** The window of the section at `offset`. */
export function crop(img: Rgba, offset: { x: number; y: number }, w: number, h: number): Rgba {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) out.set(img.data.subarray(((offset.y + y) * img.width + offset.x) * 4, ((offset.y + y) * img.width + offset.x + w) * 4), y * w * 4);
  return { width: w, height: h, data: out };
}

/** The normalised Gaussian kernel of σ, radius ceil(3σ). */
export function gaussianKernel(sigma: number): Float64Array {
  const r = Math.ceil(3 * sigma);
  const k = new Float64Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) sum += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i]! /= sum;
  return k;
}

/** Blur the rectangle `x0..x0+w, y0..y0+h` of `img` in place: a 2-D Gaussian of the unblurred image there, computed separably (edges clamped). */
function blurRect(img: Rgba, x0: number, y0: number, w: number, h: number, sigma: number): void {
  const k = gaussianKernel(sigma);
  const r = (k.length - 1) / 2;
  const W = img.width;
  const H = img.height;
  const src = img.data.slice();
  const clamp = (v: number, hi: number) => (v < 0 ? 0 : v > hi ? hi : v);
  // Horizontal pass on the rows the vertical pass reads (the rectangle and r rows around it).
  const ya = clamp(y0 - r, H - 1);
  const yb = clamp(y0 + h - 1 + r, H - 1);
  const mid = src.slice();
  for (let y = ya; y <= yb; y++)
    for (let x = x0; x < x0 + w; x++)
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let i = -r; i <= r; i++) s += k[i + r]! * src[(y * W + clamp(x + i, W - 1)) * 4 + c]!;
        mid[(y * W + x) * 4 + c] = Math.round(s);
      }
  for (let y = y0; y < y0 + h; y++)
    for (let x = x0; x < x0 + w; x++)
      for (let c = 0; c < 3; c++) {
        let s = 0;
        for (let i = -r; i <= r; i++) s += k[i + r]! * mid[(clamp(y + i, H - 1) * W + x) * 4 + c]!;
        img.data[(y * W + x) * 4 + c] = Math.round(s);
      }
}

const made = new Map<string, Uint8Array>();

/** One slide of the QC study as JPEG bytes: its window, with its listed tiles blurred (made once per slide). */
export function blurredSlide(spec: QcSlideSpec): Uint8Array {
  const key = JSON.stringify(spec);
  let bytes = made.get(key);
  if (!bytes) {
    bytes = makeSlide(spec);
    made.set(key, bytes);
  }
  return bytes.slice();
}

function makeSlide(spec: QcSlideSpec): Uint8Array {
  const img = crop(exampleSection(), spec.offset, QC_WINDOW.w, QC_WINDOW.h);
  for (const [cx, cy] of spec.blurred) blurRect(img, cx * QC_TILE, cy * QC_TILE, QC_TILE, QC_TILE, QC_SIGMA);
  return new Uint8Array(jpeg.encode({ width: img.width, height: img.height, data: img.data }, QC_QUALITY).data);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * The variance of the 4-neighbour Laplacian of the luminance on one tile, a
 * plain sharpness measure. Only the test uses it, to check that the blurred
 * tiles are blurred: TAMIAS itself flags nothing.
 */
export function laplacianVariance(img: Rgba, x0: number, y0: number, w: number, h: number): number {
  const W = img.width;
  const lum = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    return 0.299 * img.data[i]! + 0.587 * img.data[i + 1]! + 0.114 * img.data[i + 2]!;
  };
  let n = 0;
  let s = 0;
  let s2 = 0;
  for (let y = y0 + 1; y < y0 + h - 1; y++)
    for (let x = x0 + 1; x < x0 + w - 1; x++) {
      const v = lum(x - 1, y) + lum(x + 1, y) + lum(x, y - 1) + lum(x, y + 1) - 4 * lum(x, y);
      n++;
      s += v;
      s2 += v * v;
    }
  return s2 / n - (s / n) ** 2;
}

/** Decode JPEG bytes to RGBA. */
export function decode(bytes: Uint8Array): Rgba {
  const d = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  return { width: d.width, height: d.height, data: new Uint8Array(d.data) };
}
