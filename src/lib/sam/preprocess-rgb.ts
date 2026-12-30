// RGB preprocessor for SAM in Pathology mode.
//
// Whole-slide-image patches are already RGB (no contrast windowing — the
// stain colours ARE the signal), so the radiology preprocessor's
// auto-window step would corrupt them. This RGB variant only does:
//
//   1. Bilinear resize from (srcW, srcH) → (1024, 1024), on pixel centres
//      like SAM 2.1's own transforms (resample.ts, #236), antialiased when
//      the patch is larger than the input (#249).
//   2. Per-channel ImageNet normalise:
//         (x/255 - mean) / std
//      with mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225].
//   3. Each channel plane into the [1, 3, 1024, 1024] CHW output tensor.
//
// Input is a flat RGBA Uint8ClampedArray (4 bytes per pixel) — that's
// what `TileLoader.readRegion` returns. The alpha channel is dropped.

import { resizePlane } from './resample';

const SAM_INPUT_HW = 1024;
const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

export interface SamRgbPreprocessResult {
  /** 1×3×1024×1024 float32 tensor data. */
  data: Float32Array;
  scaleX: number;
  scaleY: number;
  srcW: number;
  srcH: number;
}

/**
 * Preprocess an RGBA pathology patch for the SAM image encoder.
 *
 * @param rgba   Flat RGBA pixels in row-major order (length = srcW*srcH*4).
 * @param srcW   Width of the patch (level-0 pixels rescaled by readRegion).
 * @param srcH   Height of the patch.
 */
/*
 * v0.8.13 — same `targetHW` parameter as the gray version. Pathology
 * SAM 3 will need 1008 too once the SAM 3 worker honours it; the
 * current pathology path uses the regular SAM panel which goes
 * through this function. Default 1024 keeps v0.7.x behaviour for
 * any caller that hasn't been updated.
 */
export function preprocessRgbPatchForSam(
  rgba: Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  targetHW: number = SAM_INPUT_HW
): SamRgbPreprocessResult {
  const T = targetHW;
  const out = new Float32Array(3 * T * T);
  const channelStride = T * T;
  for (let c = 0; c < 3; c++) {
    // One channel of the RGBA bytes, resized in place (antialiased when
    // shrinking, like SAM 2.1, #249); divide by 255 and normalise here.
    const v = resizePlane(rgba, srcW, srcH, T, T, 4, c);
    const mean = IMAGENET_MEAN[c]!;
    const std = IMAGENET_STD[c]!;
    const base = c * channelStride;
    for (let i = 0; i < channelStride; i++) out[base + i] = (v[i]! / 255 - mean) / std;
  }

  return { data: out, scaleX: T / srcW, scaleY: T / srcH, srcW, srcH };
}
