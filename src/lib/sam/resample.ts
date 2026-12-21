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
