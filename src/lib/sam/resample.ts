// Bilinear sampling positions on pixel centres, as SAM 2.1 resizes its input
// image and up-samples its masks: PyTorch `F.interpolate(..., mode='bilinear',
// align_corners=False)` (sam2's SAM2Transforms and postprocess_masks).
//
// Output pixel i of `outSize` reads source position (i + 0.5) * in / out - 0.5,
// clamped at 0, between source pixels i0 and i1 with weight t on i1. Sampling
// at i * in / out instead (corner alignment) shifts the image the encoder sees
// against the prompt coordinates; see #236.

export interface Taps {
  i0: Int32Array;
  i1: Int32Array;
  t: Float32Array;
}

export function bilinearTaps(inSize: number, outSize: number): Taps {
  const i0 = new Int32Array(outSize);
  const i1 = new Int32Array(outSize);
  const t = new Float32Array(outSize);
  const scale = inSize / outSize;
  for (let i = 0; i < outSize; i++) {
    const src = Math.max(0, (i + 0.5) * scale - 0.5);
    const a = Math.min(Math.floor(src), inSize - 1);
    i0[i] = a;
    i1[i] = Math.min(a + 1, inSize - 1);
    t[i] = src - a;
  }
  return { i0, i1, t };
}

// Resize weights for the SAM image encoder input, as SAM 2.1's SAM2Transforms
// resizes it: torchvision `Resize`, which is `F.interpolate(..., mode='bilinear',
// align_corners=False, antialias=True)`.
//
// Enlarging (in <= out) is the plain bilinear above. Shrinking (in > out)
// widens the triangle filter to the scale, so each output pixel averages every
// source pixel it covers, not only the 4 nearest; otherwise fine structure
// aliases (#249). Same arithmetic as PyTorch's CPU kernel
// (_compute_indices_min_size_weights_aa in aten UpSampleKernel.cpp):
//   center = scale * (i + 0.5), support = scale,
//   first = max(trunc(center - support + 0.5), 0),
//   count = min(trunc(center + support + 0.5), in) - first,
//   w_j = max(0, 1 - |first + j - center + 0.5| / scale), normalised to sum 1.
// The divisions by scale are products with 1 / scale, as in PyTorch.
//
// Output pixel i reads `count[i]` source pixels from `start[i]`, with weights
// `w[i * stride + j]`.

export interface Kernel {
  start: Int32Array;
  count: Int32Array;
  stride: number;
  w: Float32Array;
}

export function resizeKernel(inSize: number, outSize: number): Kernel {
  const start = new Int32Array(outSize);
  const count = new Int32Array(outSize);
  if (inSize <= outSize) {
    const { i0, i1, t } = bilinearTaps(inSize, outSize);
    const w = new Float32Array(outSize * 2);
    for (let i = 0; i < outSize; i++) {
      start[i] = i0[i]!;
      if (i1[i] === i0[i]) {
        count[i] = 1;
        w[i * 2] = 1;
      } else {
        count[i] = 2;
        w[i * 2] = 1 - t[i]!;
        w[i * 2 + 1] = t[i]!;
      }
    }
    return { start, count, stride: 2, w };
  }
  // PyTorch does this in float32 for a float32 image; so do we (Math.fround),
  // or the centres drift by up to 1e-4 of a pixel on a 2560-px axis.
  const f = Math.fround;
  const scale = f(inSize / outSize);
  const support = scale;
  const invscale = f(1 / scale);
  const stride = Math.ceil(support) * 2 + 1;
  const w = new Float32Array(outSize * stride);
  for (let i = 0; i < outSize; i++) {
    const center = f(scale * (i + 0.5));
    const first = Math.max(Math.trunc(f(center - support) + 0.5), 0);
    const n = Math.min(Math.trunc(f(center + support) + 0.5), inSize) - first;
    let total = 0;
    for (let j = 0; j < n; j++) {
      const x = Math.abs(f((f(first + j - center) + 0.5) * invscale));
      const v = x < 1 ? f(1 - x) : 0;
      w[i * stride + j] = v;
      total = f(total + v);
    }
    if (total > 0) for (let j = 0; j < n; j++) w[i * stride + j] = w[i * stride + j]! / total;
    start[i] = first;
    count[i] = n;
  }
  return { start, count, stride, w };
}

/**
 * Resize one image plane to outW × outH with `resizeKernel` along each axis,
 * width first like PyTorch. Source value (x, y) is `src[(y * srcW + x) * step +
 * offset]`, so one channel of interleaved RGBA can be read in place.
 */
export function resizePlane(
  src: ArrayLike<number>,
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
  step = 1,
  offset = 0
): Float32Array {
  const kx = resizeKernel(srcW, outW);
  const ky = resizeKernel(srcH, outH);
  // Width: each output pixel is a weighted sum of a few neighbours in its row.
  const { start: xStart, count: xCount, stride: xStride, w: xw } = kx;
  const rows = new Float32Array(srcH * outW);
  for (let y = 0; y < srcH; y++) {
    const rowBase = y * srcW * step + offset;
    const dst = y * outW;
    for (let x = 0; x < outW; x++) {
      const n = xCount[x]!;
      let k = rowBase + xStart[x]! * step;
      let wi = x * xStride;
      let acc = 0;
      for (let j = 0; j < n; j++, k += step, wi++) acc += src[k]! * xw[wi]!;
      rows[dst + x] = acc;
    }
  }
  // Height: each output row is a weighted sum of a few of those rows.
  const out = new Float32Array(outW * outH);
  for (let y = 0; y < outH; y++) {
    const s = ky.start[y]!;
    const n = ky.count[y]!;
    const dst = y * outW;
    for (let j = 0; j < n; j++) {
      const wj = ky.w[y * ky.stride + j]!;
      const from = (s + j) * outW;
      for (let x = 0; x < outW; x++) out[dst + x] = out[dst + x]! + rows[from + x]! * wj;
    }
  }
  return out;
}
