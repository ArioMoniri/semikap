/**
 * Low-resolution images for serial-section registration (issue #375): a
 * single-channel float image of "how much stain" per pixel, which reads the
 * same on H&E and on IHC (both are dark tissue on bright glass), smoothed,
 * plus the helpers the optimisers need. Pure; runs in the registration
 * worker and in Node for tests.
 */

export interface GrayImage {
  width: number;
  height: number;
  data: Float32Array;
}

/**
 * Stain density of an RGBA image: 1 − luminance (Rec. 709), 0 on glass and
 * transparent pixels, then scaled so the 99th percentile is 1.
 */
export function stainDensity(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): GrayImage {
  const n = width * height;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3]! / 255;
    const y = (0.2126 * rgba[i * 4]! + 0.7152 * rgba[i * 4 + 1]! + 0.0722 * rgba[i * 4 + 2]!) / 255;
    data[i] = Math.max(0, 1 - y) * a;
  }
  const sorted = Float32Array.from(data).sort();
  const p99 = sorted[Math.min(n - 1, Math.floor(n * 0.99))]! || 1;
  for (let i = 0; i < n; i++) data[i] = Math.min(1, data[i]! / p99);
  return { width, height, data };
}

/** Separable Gaussian blur, edges clamped. */
export function blur(img: GrayImage, sigma: number): GrayImage {
  if (sigma <= 0) return { ...img, data: Float32Array.from(img.data) };
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) s += k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
  for (let i = 0; i < k.length; i++) k[i]! /= s;
  const { width: w, height: h } = img;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += k[i + r]! * img.data[y * w + Math.min(w - 1, Math.max(0, x + i))]!;
      tmp[y * w + x] = v;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += k[i + r]! * tmp[Math.min(h - 1, Math.max(0, y + i)) * w + x]!;
      out[y * w + x] = v;
    }
  return { width: w, height: h, data: out };
}

/** Half size, 2 × 2 mean. */
export function halve(img: GrayImage): GrayImage {
  const w = Math.max(1, img.width >> 1);
  const h = Math.max(1, img.height >> 1);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(img.width - 1, 2 * x);
      const y0 = Math.min(img.height - 1, 2 * y);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const y1 = Math.min(img.height - 1, y0 + 1);
      out[y * w + x] = (img.data[y0 * img.width + x0]! + img.data[y0 * img.width + x1]! + img.data[y1 * img.width + x0]! + img.data[y1 * img.width + x1]!) / 4;
    }
  return { width: w, height: h, data: out };
}

/** Bilinear sample; 0 outside. */
export function sample(img: GrayImage, x: number, y: number): number {
  if (!(x >= 0 && y >= 0 && x <= img.width - 1 && y <= img.height - 1)) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const d = img.data;
  const w = img.width;
  return (d[y0 * w + x0]! * (1 - fx) + d[y0 * w + x1]! * fx) * (1 - fy) + (d[y1 * w + x0]! * (1 - fx) + d[y1 * w + x1]! * fx) * fy;
}

/** Normalised cross-correlation of two equal-size images over pixels where `mask` (or either image) is non-zero. */
export function ncc(a: GrayImage, b: GrayImage, mask?: Uint8Array): number {
  let n = 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < a.data.length; i++) {
    if (mask ? !mask[i] : a.data[i] === 0 && b.data[i] === 0) continue;
    n++;
    sa += a.data[i]!;
    sb += b.data[i]!;
  }
  if (n < 2) return 0;
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < a.data.length; i++) {
    if (mask ? !mask[i] : a.data[i] === 0 && b.data[i] === 0) continue;
    const da = a.data[i]! - ma;
    const db = b.data[i]! - mb;
    num += da * db;
    va += da * da;
    vb += db * db;
  }
  return va > 0 && vb > 0 ? num / Math.sqrt(va * vb) : 0;
}
