// One compressed frame of a DICOM whole-slide image, decoded to RGBA.
// JPEG goes through the browser's image decoder (createImageBitmap; in Node,
// which the unit tests use, geotiff's JavaScript decoder), JPEG 2000 through
// OpenJPEG. In the slide view this runs in the tile decode workers (#285,
// tiff-decode.worker.ts); in the inference worker and in Node it runs where
// it is called.

import { decodeJp2k } from './jp2k';
import type { RgbaImage } from './mosaic';
import { decodeRasterImage } from './raster';

export type FrameFormat = 'jpeg' | 'j2k';

export interface FrameDecodeOptions {
  /** JPEG 2000 only: the samples are YCbCr without a component transform. */
  ycbcr?: boolean;
}

export async function decodeFrameImage(
  format: FrameFormat,
  bytes: Uint8Array,
  opts: FrameDecodeOptions = {}
): Promise<RgbaImage> {
  if (format === 'jpeg') return decodeRasterImage(bytes, 'jpeg', 'DICOM whole-slide image');
  const img = await decodeJp2k(bytes, {
    allowSubsampled: true,
    ...(opts.ycbcr ? { ycbcr: true } : {}),
  });
  if (img.bitDepth > 8)
    throw new Error(
      `a JPEG 2000 frame holds ${img.bitDepth}-bit samples; only 8-bit samples are read`
    );
  const n = img.width * img.height;
  const c = img.components;
  const s = img.data;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (c < 3) {
      rgba[o] = rgba[o + 1] = rgba[o + 2] = s[i * c]!;
    } else {
      rgba[o] = s[i * c]!;
      rgba[o + 1] = s[i * c + 1]!;
      rgba[o + 2] = s[i * c + 2]!;
    }
    rgba[o + 3] = 255;
  }
  return { width: img.width, height: img.height, rgba };
}
