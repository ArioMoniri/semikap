/**
 * Colour deconvolution (#C2), after Ruifrok and Johnston, "Quantification
 * of histochemical staining by color deconvolution", Anal Quant Cytol
 * Histol 2001: each pixel's optical density (OD) per colour channel is the
 * sum of each stain's OD vector times that stain's amount. With three unit
 * vectors (the third the cross product of the first two when only two
 * stains are used) the amounts are the OD times the inverse of the matrix.
 *
 * The stain vectors are the ones published in that paper for haematoxylin,
 * eosin and DAB. They are a starting point: scanners and labs differ, and
 * the vectors can be set from the slide (stain-norm.ts estimates them).
 *
 * Pure: no DOM, no storage.
 */

export type Vec3 = readonly [number, number, number];

export interface StainSet {
  /** Short name, for records. */
  id: 'he' | 'hdab' | 'custom';
  names: readonly [string, string, string];
  /** Unit OD vectors (R, G, B) of the stains, one per row. */
  vectors: readonly [Vec3, Vec3, Vec3];
}

const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

const cross = (a: Vec3, b: Vec3): Vec3 => unit([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]);

/** A stain set from two (or three) OD vectors; the third, when not given, is orthogonal to both. */
export function stainSet(id: StainSet['id'], names: readonly [string, string, string], a: Vec3, b: Vec3, c?: Vec3): StainSet {
  const ua = unit(a);
  const ub = unit(b);
  return { id, names, vectors: [ua, ub, c ? unit(c) : cross(ua, ub)] };
}

/** Haematoxylin and eosin (Ruifrok and Johnston 2001). */
export const HE: StainSet = stainSet('he', ['Haematoxylin', 'Eosin', 'Residual'], [0.65, 0.704, 0.286], [0.072, 0.99, 0.105]);
/** Haematoxylin and DAB (Ruifrok and Johnston 2001). */
export const HDAB: StainSet = stainSet('hdab', ['Haematoxylin', 'DAB', 'Residual'], [0.65, 0.704, 0.286], [0.268, 0.57, 0.776]);

/** OD of an 8-bit channel value, with the background (glass) at 255: −log10(max(v, 1) / 255). */
export const od = (v: number): number => -Math.log10(Math.max(v, 1) / 255);

function invert3(m: readonly [Vec3, Vec3, Vec3]): number[] {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-9) throw new Error('The stain vectors are not independent.');
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

export interface Deconvolved {
  width: number;
  height: number;
  /** The amount of each stain per pixel, in OD units (row-major). */
  stains: [Float32Array, Float32Array, Float32Array];
  /** The total OD per pixel (sum over R, G, B), for telling glass from tissue. */
  total: Float32Array;
}

/** Each pixel's amount of each stain of `set`. Transparent pixels read as glass (0). */
export function deconvolve(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, set: StainSet): Deconvolved {
  const n = width * height;
  const inv = invert3(set.vectors);
  const s0 = new Float32Array(n);
  const s1 = new Float32Array(n);
  const s2 = new Float32Array(n);
  const total = new Float32Array(n);
  const lut = new Float32Array(256);
  for (let v = 0; v < 256; v++) lut[v] = od(v);
  for (let p = 0; p < n; p++) {
    if (rgba[p * 4 + 3]! < 128) continue;
    const r = lut[rgba[p * 4]!]!;
    const g = lut[rgba[p * 4 + 1]!]!;
    const b = lut[rgba[p * 4 + 2]!]!;
    // C = OD · M⁻¹ (OD as a row vector, stains as rows of M).
    s0[p] = r * inv[0]! + g * inv[3]! + b * inv[6]!;
    s1[p] = r * inv[1]! + g * inv[4]! + b * inv[7]!;
    s2[p] = r * inv[2]! + g * inv[5]! + b * inv[8]!;
    total[p] = r + g + b;
  }
  return { width, height, stains: [s0, s1, s2], total };
}

/**
 * One stain's amount drawn as that stain alone would look: each channel
 * 255 · 10^(−amount · vector). For showing a stain channel on the slide.
 */
export function stainImage(d: Deconvolved, set: StainSet, index: 0 | 1 | 2): Uint8ClampedArray {
  const v = set.vectors[index];
  const out = new Uint8ClampedArray(d.width * d.height * 4);
  const a = d.stains[index];
  for (let p = 0; p < a.length; p++) {
    const c = Math.max(0, a[p]!);
    out[p * 4] = 255 * 10 ** (-c * v[0]);
    out[p * 4 + 1] = 255 * 10 ** (-c * v[1]);
    out[p * 4 + 2] = 255 * 10 ** (-c * v[2]);
    out[p * 4 + 3] = 255;
  }
  return out;
}
