// A slide's embedded ICC colour profile (#286), whatever file it came from:
// TIFF tag 34675 (ome-tiff.ts) or the ICC Profile attribute (0028,2000) of a
// DICOM whole-slide image (dicom-wsi.ts). The conversion to sRGB runs on the
// tile decode pool when there is one, else in the calling thread.

import type { ColourProfileInfo } from '../../../types';
import { createSrgbTransform, readIccInfo, type SrgbTransform } from '../colour-profile';
import type { TiffDecodePool } from './tiff-decode-pool';

export interface SlideColourProfile {
  info: ColourProfileInfo;
  /** Convert RGBA to sRGB: on the decode pool when there is one, else here. */
  toSrgb(
    rgba: Uint8ClampedArray,
    pool: TiffDecodePool | null,
    signal: AbortSignal | undefined
  ): Promise<Uint8ClampedArray>;
}

/** The profile in `bytes`, if it is one TAMIAS can read. The bytes stay with the loader. */
export function slideColourProfile(bytes: Uint8Array): SlideColourProfile | null {
  const info = readIccInfo(bytes);
  if (!info) return null;
  const key = `icc-${bytes.length}-${fnv1a(bytes)}`;
  let local: Promise<SrgbTransform> | null = null;
  return {
    info,
    async toSrgb(rgba, pool, signal) {
      if (pool) return pool.transformColour({ key, bytes }, rgba, signal);
      local ??= createSrgbTransform(bytes);
      return (await local).apply(rgba);
    },
  };
}

/** FNV-1a, 32 bits: names a profile for the decode workers' cache. */
function fnv1a(b: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i]!, 0x01000193);
  return (h >>> 0).toString(16);
}
