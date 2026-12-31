/**
 * Stain normalisation (#C4): two published methods, written from their
 * papers.
 *
 * - Macenko et al., "A method for normalizing histology slides for
 *   quantitative analysis", ISBI 2009: the optical density (OD) of tissue
 *   pixels lies near a plane spanned by the two stain vectors. The plane is
 *   the top two eigenvectors of the OD covariance; the stain vectors are the
 *   robust extremes (1st and 99th percentile) of the pixels' angles in it.
 *   Each pixel's two stain amounts are mapped so the 99th percentile of each
 *   meets the target's, and the pixel is drawn again with the target's
 *   vectors.
 * - Reinhard et al., "Color transfer between images", IEEE CG&A 2001: in the
 *   lαβ colour space each channel's mean and standard deviation over the
 *   tissue are moved to the target's.
 *
 * A fit is made once per slide (or region) from a low-power picture of its
 * tissue and applied to every tile, so tiles agree with one another. The
 * default target is the fit of the example section that comes with the app
 * (CPTAC-COAD via NCI IDC, CC BY 4.0).
 *
 * Pure: no DOM, no storage, no network.
 */
import { od, type Vec3 } from './deconvolution';

export interface MacenkoFit {
  method: 'macenko';
  /** Unit OD vectors of haematoxylin then eosin (or DAB). */
  vectors: [Vec3, Vec3];
  /** 99th percentile of each stain's amount, OD units. */
  maxC: [number, number];
}

export interface ReinhardFit {
  method: 'reinhard';
  /** Mean and standard deviation of l, α and β over the tissue. */
  mean: Vec3;
  std: Vec3;
}

export type StainFit = MacenkoFit | ReinhardFit;
export type StainMethod = StainFit['method'];

/** A normalisation: the slide's own fit and the target to map it to. */
export interface StainNorm {
  source: StainFit;
  target: StainFit;
}

/**
 * The fits of the example section (examples/pathology/colon_he_cptac_coad.jpg),
 * the default targets; tests/pathology.baseline-stain.test.ts checks them.
 */
export const EXAMPLE_TARGETS: { macenko: MacenkoFit; reinhard: ReinhardFit } = {
  macenko: { method: 'macenko', vectors: [[0.584, 0.6131, 0.532], [0.3779, 0.8108, 0.4469]], maxC: [0.7822, 0.9911] },
  reinhard: { method: 'reinhard', mean: [-0.5915, -0.0345, 0.0172], std: [0.2255, 0.0264, 0.0106] },
};

const BETA = 0.15;
const ALPHA = 1;

/** Tissue pixels for fitting: no channel's OD below BETA (glass) and opaque. */
function tissueOd(rgba: Uint8ClampedArray | Uint8Array, maxPixels = 250_000): Float64Array {
  const n = rgba.length / 4;
  const step = Math.max(1, Math.floor(n / maxPixels));
  const out: number[] = [];
  for (let p = 0; p < n; p += step) {
    if (rgba[p * 4 + 3]! < 128) continue;
    const r = od(rgba[p * 4]!);
    const g = od(rgba[p * 4 + 1]!);
    const b = od(rgba[p * 4 + 2]!);
    if (r < BETA || g < BETA || b < BETA) continue;
    out.push(r, g, b);
  }
  return Float64Array.from(out);
}

/** Eigenvalues and eigenvectors of a symmetric 3 × 3 matrix (Jacobi rotations), largest first. */
function eig3(a: number[][]): { values: number[]; vectors: Vec3[] } {
  const m = a.map((r) => [...r]);
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = 0;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) off += m[i]![j]! ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(m[p]![q]!) < 1e-30) continue;
        const theta = (m[q]![q]! - m[p]![p]!) / (2 * m[p]![q]!);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const mkp = m[k]![p]!;
          const mkq = m[k]![q]!;
          m[k]![p] = c * mkp - s * mkq;
          m[k]![q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < 3; k++) {
          const mpk = m[p]![k]!;
          const mqk = m[q]![k]!;
          m[p]![k] = c * mpk - s * mqk;
          m[q]![k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k]![p]!;
          const vkq = v[k]![q]!;
          v[k]![p] = c * vkp - s * vkq;
          v[k]![q] = s * vkp + c * vkq;
        }
      }
  }
  const order = [0, 1, 2].sort((i, j) => m[j]![j]! - m[i]![i]!);
  return { values: order.map((i) => m[i]![i]!), vectors: order.map((i) => [v[0]![i]!, v[1]![i]!, v[2]![i]!] as Vec3) };
}

function percentile(values: Float64Array, q: number): number {
  const s = Float64Array.from(values).sort();
  if (!s.length) return 0;
  const i = Math.min(s.length - 1, Math.max(0, Math.round((q / 100) * (s.length - 1))));
  return s[i]!;
}

const unit = (v: Vec3): Vec3 => {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
};

/** The 2 × 3 pseudo-inverse of the 3 × 2 matrix whose columns are a and b. */
function pinv(a: Vec3, b: Vec3): [Vec3, Vec3] {
  const aa = a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
  const bb = b[0] * b[0] + b[1] * b[1] + b[2] * b[2];
  const ab = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const det = aa * bb - ab * ab;
  if (Math.abs(det) < 1e-12) throw new Error('The two stain vectors are parallel.');
  const r0: Vec3 = [(bb * a[0] - ab * b[0]) / det, (bb * a[1] - ab * b[1]) / det, (bb * a[2] - ab * b[2]) / det];
  const r1: Vec3 = [(aa * b[0] - ab * a[0]) / det, (aa * b[1] - ab * a[1]) / det, (aa * b[2] - ab * a[2]) / det];
  return [r0, r1];
}

/** Macenko's fit of a picture's tissue. Throws when there is too little tissue. */
export function fitMacenko(rgba: Uint8ClampedArray | Uint8Array): MacenkoFit {
  const odv = tissueOd(rgba);
  const n = odv.length / 3;
  if (n < 100) throw new Error('Too little tissue to fit the stains (fewer than 100 stained pixels).');
  const mean = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) mean[c]! += odv[i * 3 + c]! / n;
  const cov = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < n; i++)
    for (let r = 0; r < 3; r++) for (let c = r; c < 3; c++) cov[r]![c]! += ((odv[i * 3 + r]! - mean[r]!) * (odv[i * 3 + c]! - mean[c]!)) / (n - 1);
  cov[1]![0] = cov[0]![1]!;
  cov[2]![0] = cov[0]![2]!;
  cov[2]![1] = cov[1]![2]!;
  const { vectors } = eig3(cov);
  // Point both plane vectors into positive OD.
  const e1 = vectors[0]!.every((x) => x <= 0) || vectors[0]![0] + vectors[0]![1] + vectors[0]![2] < 0 ? (vectors[0]!.map((x) => -x) as unknown as Vec3) : vectors[0]!;
  const e2 = vectors[1]![0] + vectors[1]![1] + vectors[1]![2] < 0 ? (vectors[1]!.map((x) => -x) as unknown as Vec3) : vectors[1]!;
  const phi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = odv[i * 3]! * e1[0] + odv[i * 3 + 1]! * e1[1] + odv[i * 3 + 2]! * e1[2];
    const y = odv[i * 3]! * e2[0] + odv[i * 3 + 1]! * e2[1] + odv[i * 3 + 2]! * e2[2];
    phi[i] = Math.atan2(y, x);
  }
  const lo = percentile(phi, ALPHA);
  const hi = percentile(phi, 100 - ALPHA);
  const vLo = unit([e1[0] * Math.cos(lo) + e2[0] * Math.sin(lo), e1[1] * Math.cos(lo) + e2[1] * Math.sin(lo), e1[2] * Math.cos(lo) + e2[2] * Math.sin(lo)]);
  const vHi = unit([e1[0] * Math.cos(hi) + e2[0] * Math.sin(hi), e1[1] * Math.cos(hi) + e2[1] * Math.sin(hi), e1[2] * Math.cos(hi) + e2[2] * Math.sin(hi)]);
  // Haematoxylin first: the one that absorbs more red.
  const [h, e] = vLo[0] > vHi[0] ? [vLo, vHi] : [vHi, vLo];
  const inv = pinv(h, e);
  const c0 = new Float64Array(n);
  const c1 = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o0 = odv[i * 3]!;
    const o1 = odv[i * 3 + 1]!;
    const o2 = odv[i * 3 + 2]!;
    c0[i] = inv[0][0] * o0 + inv[0][1] * o1 + inv[0][2] * o2;
    c1[i] = inv[1][0] * o0 + inv[1][1] * o1 + inv[1][2] * o2;
  }
  return { method: 'macenko', vectors: [h, e], maxC: [percentile(c0, 99), percentile(c1, 99)] };
}

// Reinhard's colour space: RGB to LMS (his matrix), log10, then lαβ.
const RGB2LMS = [
  [0.3811, 0.5783, 0.0402],
  [0.1967, 0.7244, 0.0782],
  [0.0241, 0.1288, 0.8444],
];
const LMS2RGB = [
  [4.4679, -3.5873, 0.1193],
  [-1.2186, 2.3809, -0.1624],
  [0.0497, -0.2439, 1.2045],
];
const S3 = 1 / Math.sqrt(3);
const S6 = 1 / Math.sqrt(6);
const S2 = 1 / Math.sqrt(2);

function toLab(r: number, g: number, b: number, out: number[]): void {
  const x = [r / 255, g / 255, b / 255];
  const lms = RGB2LMS.map((row) => Math.log10(Math.max(1e-4, row[0]! * x[0]! + row[1]! * x[1]! + row[2]! * x[2]!)));
  out[0] = S3 * (lms[0]! + lms[1]! + lms[2]!);
  out[1] = S6 * (lms[0]! + lms[1]! - 2 * lms[2]!);
  out[2] = S2 * (lms[0]! - lms[1]!);
}

function fromLab(l: number, a: number, b: number, out: Uint8ClampedArray | Uint8Array, at: number): void {
  // Inverse of the lαβ rotation.
  const L = S3 * l + S6 * a + S2 * b;
  const M = S3 * l + S6 * a - S2 * b;
  const S = S3 * l - 2 * S6 * a;
  const lms = [10 ** L, 10 ** M, 10 ** S];
  for (let c = 0; c < 3; c++) out[at + c] = Math.round(255 * (LMS2RGB[c]![0]! * lms[0]! + LMS2RGB[c]![1]! * lms[1]! + LMS2RGB[c]![2]! * lms[2]!));
}

/** Reinhard's fit: lαβ mean and standard deviation over tissue pixels. Throws when there is too little tissue. */
export function fitReinhard(rgba: Uint8ClampedArray | Uint8Array): ReinhardFit {
  const n = rgba.length / 4;
  const step = Math.max(1, Math.floor(n / 250_000));
  const s = [0, 0, 0];
  const s2 = [0, 0, 0];
  let k = 0;
  const lab = [0, 0, 0];
  for (let p = 0; p < n; p += step) {
    if (rgba[p * 4 + 3]! < 128) continue;
    const r = rgba[p * 4]!;
    const g = rgba[p * 4 + 1]!;
    const b = rgba[p * 4 + 2]!;
    if (od(r) < BETA || od(g) < BETA || od(b) < BETA) continue;
    toLab(r, g, b, lab);
    for (let c = 0; c < 3; c++) {
      s[c]! += lab[c]!;
      s2[c]! += lab[c]! ** 2;
    }
    k++;
  }
  if (k < 100) throw new Error('Too little tissue to fit the colours (fewer than 100 stained pixels).');
  const mean = s.map((v) => v / k) as unknown as Vec3;
  const std = s2.map((v, c) => Math.sqrt(Math.max(1e-12, v / k - mean[c]! ** 2))) as unknown as Vec3;
  return { method: 'reinhard', mean, std };
}

export function fitStains(rgba: Uint8ClampedArray | Uint8Array, method: StainMethod): StainFit {
  return method === 'macenko' ? fitMacenko(rgba) : fitReinhard(rgba);
}

/** Normalise RGBA pixels in place; alpha is kept. */
export function applyStainNorm(rgba: Uint8ClampedArray | Uint8Array, norm: StainNorm): void {
  const { source, target } = norm;
  if (source.method !== target.method) throw new Error('The fit and the target are of different methods.');
  const n = rgba.length / 4;
  if (source.method === 'macenko' && target.method === 'macenko') {
    const inv = pinv(source.vectors[0], source.vectors[1]);
    const k0 = target.maxC[0] / (source.maxC[0] || 1);
    const k1 = target.maxC[1] / (source.maxC[1] || 1);
    const [t0, t1] = target.vectors;
    const lut = new Float64Array(256);
    for (let v = 0; v < 256; v++) lut[v] = od(v);
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      const o0 = lut[rgba[i]!]!;
      const o1 = lut[rgba[i + 1]!]!;
      const o2 = lut[rgba[i + 2]!]!;
      const c0 = Math.max(0, inv[0][0] * o0 + inv[0][1] * o1 + inv[0][2] * o2) * k0;
      const c1 = Math.max(0, inv[1][0] * o0 + inv[1][1] * o1 + inv[1][2] * o2) * k1;
      rgba[i] = 255 * 10 ** -(c0 * t0[0] + c1 * t1[0]);
      rgba[i + 1] = 255 * 10 ** -(c0 * t0[1] + c1 * t1[1]);
      rgba[i + 2] = 255 * 10 ** -(c0 * t0[2] + c1 * t1[2]);
    }
    return;
  }
  if (source.method === 'reinhard' && target.method === 'reinhard') {
    const lab = [0, 0, 0];
    for (let p = 0; p < n; p++) {
      const i = p * 4;
      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;
      // Glass stays glass: only stained pixels move.
      if (od(r) < BETA && od(g) < BETA && od(b) < BETA) continue;
      toLab(r, g, b, lab);
      const l = ((lab[0]! - source.mean[0]) / source.std[0]) * target.std[0] + target.mean[0];
      const a = ((lab[1]! - source.mean[1]) / source.std[1]) * target.std[1] + target.mean[1];
      const bb = ((lab[2]! - source.mean[2]) / source.std[2]) * target.std[2] + target.mean[2];
      fromLab(l, a, bb, rgba, i);
    }
  }
}

/** The record of a normalisation for a run's or a figure's provenance: method, target and the slide's own fit, rounded. */
export function stainNormRecord(norm: StainNorm): { method: StainMethod; target: StainFit; fit: StainFit } {
  const r = (v: number) => Number(v.toFixed(4));
  const round = (f: StainFit): StainFit =>
    f.method === 'macenko'
      ? { method: 'macenko', vectors: f.vectors.map((v) => v.map(r)) as unknown as MacenkoFit['vectors'], maxC: f.maxC.map(r) as [number, number] }
      : { method: 'reinhard', mean: f.mean.map(r) as unknown as Vec3, std: f.std.map(r) as unknown as Vec3 };
  return { method: norm.source.method, target: round(norm.target), fit: round(norm.source) };
}
