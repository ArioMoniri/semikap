/**
 * Colour difference for the viewer's colour checks: sRGB (D65) to CIELAB,
 * and CIEDE2000 (Sharma, Wu and Dalal 2005), checked against the paper's
 * test pairs in tests/colour-difference.test.ts. Used by the unit tests and
 * by the viewer self-test (e2e/pathology-self-test.spec.ts).
 */

export function srgbToLab(r: number, g: number, b: number): [number, number, number] {
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** CIEDE2000 colour difference (Sharma, Wu and Dalal 2005). */
export function deltaE00([L1, a1, b1]: number[], [L2, a2, b2]: number[]): number {
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1!, b1!);
  const C2 = Math.hypot(a2!, b2!);
  const Cb = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1!;
  const a2p = (1 + G) * a2!;
  const C1p = Math.hypot(a1p, b1!);
  const C2p = Math.hypot(a2p, b2!);
  const h = (b: number, a: number) => ((Math.atan2(b, a) / rad) % 360 + 360) % 360;
  const h1p = h(b1!, a1p);
  const h2p = h(b2!, a2p);
  const dLp = L2! - L1!;
  const dCp = C2p - C1p;
  let dh = h2p - h1p;
  if (C1p * C2p === 0) dh = 0;
  else if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dh / 2) * rad);
  const Lbp = (L1! + L2!) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp = h1p + h2p;
  if (C1p * C2p !== 0) hbp = Math.abs(h1p - h2p) <= 180 ? hbp / 2 : hbp < 360 ? (hbp + 360) / 2 : (hbp - 360) / 2;
  const T =
    1 - 0.17 * Math.cos((hbp - 30) * rad) + 0.24 * Math.cos(2 * hbp * rad) + 0.32 * Math.cos((3 * hbp + 6) * rad) - 0.2 * Math.cos((4 * hbp - 63) * rad);
  const dth = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(2 * dth * rad) * Rc;
  return Math.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh));
}

/** ΔE00 between two images of the same size, pixel by pixel: RGB or RGBA (`stride` 3 or 4) for each. */
export function deltaE00Pixels(a: ArrayLike<number>, strideA: 3 | 4, b: ArrayLike<number>, strideB: 3 | 4): Float64Array {
  const n = a.length / strideA;
  if (b.length / strideB !== n) throw new Error(`The images differ in size: ${n} and ${b.length / strideB} pixels.`);
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const i = k * strideA;
    const j = k * strideB;
    out[k] = deltaE00(srgbToLab(a[i]!, a[i + 1]!, a[i + 2]!), srgbToLab(b[j]!, b[j + 1]!, b[j + 2]!));
  }
  return out;
}

/** Mean, 95th and 99th percentile and largest of a set of differences. */
export function summarise(d: Float64Array): { mean: number; p95: number; p99: number; max: number } {
  const s = Float64Array.from(d).sort();
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))]!;
  let sum = 0;
  for (const v of s) sum += v;
  return { mean: sum / s.length, p95: at(0.95), p99: at(0.99), max: s[s.length - 1]! };
}

/** The mean RGB of each `block` × `block` square of an image (RGB or RGBA, `stride` 3 or 4), as RGB; a part block at the edge is left out. */
export function blockMeans(px: ArrayLike<number>, stride: 3 | 4, width: number, height: number, block: number): Float64Array {
  const bw = Math.floor(width / block);
  const bh = Math.floor(height / block);
  const out = new Float64Array(bw * bh * 3);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const o = (by * bw + bx) * 3;
      for (let y = by * block; y < (by + 1) * block; y++) {
        for (let x = bx * block; x < (bx + 1) * block; x++) {
          const i = (y * width + x) * stride;
          out[o] += px[i]!;
          out[o + 1] += px[i + 1]!;
          out[o + 2] += px[i + 2]!;
        }
      }
      for (let c = 0; c < 3; c++) out[o + c] /= block * block;
    }
  }
  return out;
}

/** Mean absolute difference of luma between horizontal neighbours: how sharp an image is (RGB or RGBA). */
export function sharpness(px: ArrayLike<number>, stride: 3 | 4, width: number, height: number): number {
  const l = (i: number) => 0.299 * px[i]! + 0.587 * px[i + 1]! + 0.114 * px[i + 2]!;
  let s = 0;
  for (let y = 0; y < height; y++) for (let x = 1; x < width; x++) s += Math.abs(l((y * width + x) * stride) - l((y * width + x - 1) * stride));
  return s / (height * (width - 1));
}
