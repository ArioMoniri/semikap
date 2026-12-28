/**
 * How far apart two colours look, for people with normal colour vision and
 * for people with red-green colour blindness (#258, slice V1; viewer review
 * M5). Colours are simulated with the Machado, Oliveira and Fernandes (2009)
 * matrices at full severity, applied to linear sRGB, and compared as the
 * CIE 1976 colour difference (ΔE*ab, Euclidean distance in CIELAB, D65
 * white). This is the model colorspacious (`sRGB1+CVD`, severity 100) uses;
 * tests/overlay-styles.test.ts checks against its values. Pure.
 */

export type Vision = 'normal' | 'deuteranopia' | 'protanopia';

type Mat3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

/**
 * Machado et al. 2009, "A physiologically-based model for simulation of
 * color vision deficiency", IEEE TVCG 15(6), table of matrices, severity 1.0.
 */
const MACHADO: Record<Exclude<Vision, 'normal'>, Mat3> = {
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
};

/** Linear sRGB to CIE XYZ (scaled so white has Y = 100), IEC 61966-2-1. */
const SRGB_TO_XYZ: Mat3 = [
  [41.24, 35.76, 18.05],
  [21.26, 71.52, 7.22],
  [1.93, 11.92, 95.05],
];
/** D65 white in the same scale. */
const WHITE = [95.047, 100, 108.883] as const;

const apply = (m: Mat3, v: readonly number[]): [number, number, number] =>
  [0, 1, 2].map((r) => m[r]![0] * v[0]! + m[r]![1] * v[1]! + m[r]![2] * v[2]!) as [number, number, number];

/** "#rrggbb" to sRGB components in 0..1. */
function parseHex(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Not a #rrggbb colour: ${hex}`);
  return [m[1]!, m[2]!, m[3]!].map((c) => parseInt(c, 16) / 255) as [number, number, number];
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** CIELAB L*, a*, b* of a colour as seen with the given vision. */
export function labOf(hex: string, vision: Vision = 'normal'): [number, number, number] {
  let lin = parseHex(hex).map(toLinear);
  if (vision !== 'normal') lin = apply(MACHADO[vision], lin);
  const xyz = apply(SRGB_TO_XYZ, lin);
  const f = (t: number) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29);
  const [fx, fy, fz] = xyz.map((v, i) => f(v / WHITE[i]!)) as [number, number, number];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** ΔE*ab (CIE 1976) between two colours as seen with the given vision. */
export function deltaE(a: string, b: string, vision: Vision = 'normal'): number {
  const p = labOf(a, vision);
  const q = labOf(b, vision);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}
